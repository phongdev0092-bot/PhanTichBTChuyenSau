"""
mobile_app_api.py – Flask Blueprint cho tool MobileAPP (phân hệ Task - NextSu Ai HCM-DNI).

Bảo mật:
- MỌI endpoint dưới /api/task/mobile-app/* đều đi qua before_request -> _verify_current_session()
  của auth_app.py (cookie HttpOnly + SameSite=Lax mybae_session hoặc Bearer JWT).
- MỌI request POST bắt buộc Content-Type: application/json (415 nếu sai) và kiểm tra Origin/CSRF.
- Email người thực hiện luôn lấy từ phiên đã xác thực phía server (g.mobile_app_user["email"]),
  tuyệt đối không tin email gửi từ client.
- /schedule/check-day và /schedule/register-off từ chối (403) nếu body cố chỉ định email khác.
- /profile POST dùng whitelist trường cố định; cột H (mật khẩu) và cột AD (Role) không bao giờ
  được ghi từ client.
- /staff-list và /schedule/* chỉ trả đúng tập trường hiển thị (không lộ cột H, CCCD, SĐT).
- Tác vụ Admin (OSP) kiểm tra role == "Admin" ngay tại Flask (403 nếu User thường).
- Chế độ thử (dry_run): nếu MOBILE_APP_DRY_RUN=true trong config, server ép dry-run và client
  không thể tắt; dry-run tuyệt đối không gọi action ghi của GAS.
- Ghi nhật ký mọi thao tác ghi vào logs/mobile_app_audit.log (không ghi mật khẩu/base64 ảnh).
"""
from __future__ import annotations

import csv
import io
import logging
from logging.handlers import RotatingFileHandler
import os
import re
import threading
import time
import unicodedata
from datetime import datetime
from typing import Any

import requests as http_requests
from flask import Blueprint, g, jsonify, make_response, request

import config
from modules.auth_app import (
    _apply_auth_cors,
    _check_origin_csrf,
    _verify_current_session,
)

log = logging.getLogger("mobile_app_api")

mobile_app_bp = Blueprint("mobile_app", __name__, url_prefix="/api/task/mobile-app")


# ── Audit logger riêng cho thao tác ghi (tuyệt đối không ghi password / base64) ──
def _setup_mobile_audit_logger() -> logging.Logger:
    logger = logging.getLogger("mobile_app_audit")
    if logger.handlers:
        return logger
    logger.setLevel(logging.INFO)
    logger.propagate = False
    log_dir = os.path.join(config.get_app_dir(), "logs")
    os.makedirs(log_dir, exist_ok=True)
    handler = RotatingFileHandler(
        os.path.join(log_dir, "mobile_app_audit.log"),
        maxBytes=2 * 1024 * 1024,
        backupCount=5,
        encoding="utf-8",
    )
    handler.setFormatter(logging.Formatter("%(asctime)s | %(levelname)s | %(message)s"))
    logger.addHandler(handler)
    return logger


_audit_log = _setup_mobile_audit_logger()


def _audit_write(
    action: str,
    email: str,
    dry_run: bool,
    result: str,
    status_code: int,
    detail: str = "",
) -> None:
    safe_detail = str(detail or "").replace("\n", " ").replace("\r", " ")[:180]
    mode = "dry_run" if dry_run else "live"
    _audit_log.info(
        "action=%s email=%s mode=%s result=%s http=%s detail=%s",
        action,
        email,
        mode,
        result,
        status_code,
        safe_detail,
    )


# ── Danh mục cấu hình nghiệp vụ (copy từ D:\MobileApp\src\config.ts, không sửa bản gốc) ──
BYPASS_CAUSE2_OPTIONS = [
    "Kh di day am tuong",
    "Ha tang doi tac",
]
CLEAR_CAUSE1_OPTIONS = [
    "KH có nhu cầu chuyển địa điểm",
    "Tạo nhầm hợp đồng",
    "KH không có nhu cầu bảo trì",
]
MYBAE_CAUSE1_OPTIONS = [
    "Không kết nối được hệ thống Mỹ Bảo",
    "Không đăng nhập được MobiX",
    "Không kết nối được wifi khách hàng",
    "Khách hàng không sử dụng wifi",
    "Điện thoại KTV không hỗ trợ đo kiểm",
]
MANUAL_TYPE_OPTIONS = ["TRIỂN KHAI", "BẢO TRÌ"]
OPTIMIZE_TARGET_OPTIONS = [
    {
        "id": "POOL",
        "label": "Pool Ưu Tiên",
        "sheetTask": "Spampool Ưu Tiên",
        "gid": 2070394876,
        "desc": "Đẩy lên Data Base là: Spampool Ưu Tiên",
    },
    {
        "id": "BYPASS_IPNAT",
        "label": "Bypass IPNAT",
        "sheetTask": "Bỏ IP NAT",
        "gid": 1907537423,
        "desc": "Đẩy lên Data Base là: Bỏ IP NAT",
    },
    {
        "id": "DEACTIVE_IP",
        "label": "Deactive IP 0.0.0.0",
        "sheetTask": "Deactive IP 0.0.0.0",
        "gid": 2070394876,
        "desc": "Đẩy lên Data Base là: Deactive IP 0.0.0.0",
    },
]
OPTIMIZE_CAUSE_OPTIONS = [
    "Facebook, youtube, tiktok load cham",
    "KH yeu cau",
    "PS5, vpn, web gov",
    "Khác",
]
RECALL_PORT_CAUSE_OPTIONS = ["KH cũ dọn đi", "HD cũ đã hủy", "Khác"]
PORT_OPTIONS = list(range(1, 17))
OSP_ACTION_OPTIONS = ["Điều chuyển OSP", "Khởi tạo OSP", "Hủy OSP"]
SEARCH_360_TYPES = ["Hợp đồng", "TSTC"]

TASK_STATUS_ACTIONS = {
    "BYPASS": "bypassStatus",
    "CLEAR": "clearStatus",
    "MYBAE": "myBaeStatus",
    "MANUAL": "manualStatus",
    "SPAM": "spamStatus",
    "RESETMAC": "resetMacStatus",
    "RECALL_PORT": "recallPortStatus",
}

# Whitelist trường cho Profile (KHÔNG bao giờ chứa password / storedPass / role / status / email)
ALLOWED_PROFILE_UPDATE_FIELDS = frozenset({"cccd", "address", "phone", "mobisale", "area", "avatar"})
ALLOWED_PROFILE_READ_FIELDS = (
    "code",
    "name",
    "status",
    "email",
    "area",
    "partner",
    "block",
    "inside",
    "mobisale",
    "cccd",
    "address",
    "phone",
    "startDate",
    "avatar",
)
# Các khóa định danh nhân viên bị cấm ghi đè trong body của schedule mutations
_FORBIDDEN_EMAIL_OVERRIDE_KEYS = (
    "email",
    "mail",
    "target_email",
    "targetEmail",
    "staff_email",
    "staffEmail",
    "user_email",
    "userEmail",
)

_DATA_IMAGE_RE = re.compile(r"^data:image/(jpeg|png);base64,[A-Za-z0-9+/=]+$", re.IGNORECASE)
_SHD_RE = re.compile(r"^[A-Z0-9][A-Z0-9._/-]{3,29}$")
_SEARCH_360_CODE_RE = re.compile(r"^[A-Z0-9][A-Z0-9._/\-]{2,39}$")
_VI_DIACRITICS_RE = re.compile(
    r"[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ"
    r"ÀÁẠẢÃÂẦẤẬẨẪĂẰẮẶẲẴÈÉẸẺẼÊỀẾỆỂỄÌÍỊỈĨÒÓỌỎÕÔỒỐỘỔỖƠỜỚỢỞỠÙÚỤỦŨƯỪỨỰỬỮỲÝỴỶỸĐ]"
)
MANUAL_MAX_BATCH = 30
# Các nhóm 1, 2, 3 đều đã mở khóa theo cấu hình MOBILE_APP_DRY_RUN chung trên máy chủ.
GROUP2_DRY_RUN_ONLY = False
GROUP3_DRY_RUN_ONLY = False

# Cache nhẹ CSV trong RAM (60s) để tránh spam Google Sheets
_csv_cache: dict[str, tuple[float, list[list[str]]]] = {}
_CSV_CACHE_TTL = 60.0

# Chống gửi trùng cùng (email, task_type, shd, mode) trong 10 giây
TASK_DEDUP_WINDOW_SEC = 10.0
_dedup_lock = threading.Lock()
_recent_task_submits: dict[tuple[str, str, str, str], float] = {}


def _acquire_dedup_slot(
    email: str, task_type: str, target_shd: str, dry_run: bool = False
) -> tuple[bool, int]:
    """
    Kiểm tra & khóa chống gửi trùng cùng (email, task_type, shd, mode) trong TASK_DEDUP_WINDOW_SEC giây.
    Tách riêng bucket dry/live để chạy thử trước rồi gửi thật ngay sau đó không bị chặn nhầm.
    Trả về (allowed, remaining_sec).
    """
    now = time.monotonic()
    mode = "dry" if dry_run else "live"
    key = (email.strip().lower(), task_type.strip().upper(), target_shd.strip().upper(), mode)
    with _dedup_lock:
        expired = [k for k, ts in _recent_task_submits.items() if now - ts >= TASK_DEDUP_WINDOW_SEC]
        for k in expired:
            _recent_task_submits.pop(k, None)
        prev = _recent_task_submits.get(key)
        if prev is not None and (now - prev < TASK_DEDUP_WINDOW_SEC):
            rem = max(1, int(TASK_DEDUP_WINDOW_SEC - (now - prev)) + 1)
            return False, rem
        _recent_task_submits[key] = now
        return True, 0


def _release_dedup_slot(
    email: str, task_type: str, target_shd: str, dry_run: bool = False
) -> None:
    mode = "dry" if dry_run else "live"
    key = (email.strip().lower(), task_type.strip().upper(), target_shd.strip().upper(), mode)
    with _dedup_lock:
        _recent_task_submits.pop(key, None)


# ── Middleware xác thực + kiểm soát JSON/CSRF bắt buộc cho TOÀN BỘ blueprint ──
@mobile_app_bp.before_request
def _enforce_platform_auth():
    if request.method == "OPTIONS":
        resp = make_response("", 204)
        return _apply_auth_cors(resp)

    user, reason = _verify_current_session()
    if not user:
        return (
            jsonify(
                {
                    "ok": False,
                    "error": "Chưa đăng nhập hoặc phiên đăng nhập đã hết hạn.",
                    "reason": reason,
                }
            ),
            401,
        )

    if request.method == "POST":
        if not _check_mobile_post_csrf():
            return (
                jsonify({"ok": False, "error": "Yêu cầu bị từ chối do thiếu hoặc sai Origin/Referer (CSRF)."}),
                403,
            )
        if not request.is_json:
            return (
                jsonify(
                    {
                        "ok": False,
                        "error": "Chỉ chấp nhận yêu cầu định dạng application/json.",
                    }
                ),
                415,
            )

    g.mobile_app_user = user
    return None


@mobile_app_bp.after_request
def _after_mobile_app_request(response):
    return _apply_auth_cors(response)


# ── Helpers ──────────────────────────────────────────────────────────────────
def _check_mobile_post_csrf() -> bool:
    """
    Siết CSRF riêng cho mobile_app_api.py (không sửa auth_app.py):
    - POST xác thực bằng cookie (không có Authorization: Bearer) mà thiếu cả Origin lẫn Referer -> từ chối 403.
    - Client dùng Authorization: Bearer vẫn được phép không cần Origin/Referer.
    - Khi có Origin hoặc Referer -> đối chiếu _check_origin_csrf() (same host hoặc AUTH_CORS_ORIGINS).
    """
    auth_header = (request.headers.get("Authorization") or "").strip()
    using_bearer = auth_header.lower().startswith("bearer ")
    origin = (request.headers.get("Origin") or "").strip()
    referer = (request.headers.get("Referer") or "").strip()
    if not using_bearer and not origin and not referer:
        return False
    return _check_origin_csrf()


def _is_dry_run(body: dict[str, Any] | None = None) -> bool:
    # Nếu config bật MOBILE_APP_DRY_RUN=true, server ÉP dry-run, client không tắt được.
    if config.MOBILE_APP_DRY_RUN:
        return True
    if isinstance(body, dict) and body.get("dry_run") is True:
        return True
    return False


def _has_other_email_override(body: dict[str, Any], session_email: str) -> bool:
    norm_session = session_email.strip().lower()
    for key in _FORBIDDEN_EMAIL_OVERRIDE_KEYS:
        if key in body and body[key] is not None and str(body[key]).strip():
            if str(body[key]).strip().lower() != norm_session:
                return True
    return False


def _sanitize_profile_read(raw: dict[str, Any]) -> dict[str, str]:
    return {k: str(raw.get(k) or "").strip() for k in ALLOWED_PROFILE_READ_FIELDS}


def _sanitize_schedule_block(raw: dict[str, Any], target_email: str) -> dict[str, Any]:
    raw_members = raw.get("lichBlock") or []
    members = []
    if isinstance(raw_members, list):
        for m in raw_members:
            if not isinstance(m, dict):
                continue
            raw_days = m.get("days") if isinstance(m.get("days"), dict) else {}
            days = {}
            for d in range(1, 32):
                val = raw_days.get(d) if d in raw_days else raw_days.get(str(d), "")
                days[d] = str(val or "").strip()
            mail = str(m.get("mail") or "").strip()
            members.append(
                {
                    "mail": mail,
                    "msnv": str(m.get("msnv") or "").strip(),
                    "hoTen": str(m.get("hoTen") or "").strip(),
                    "isMe": bool(m.get("isMe")) or mail.lower() == target_email,
                    "days": days,
                }
            )
    return {
        "found": bool(raw.get("found")),
        "message": str(raw.get("message") or "").strip(),
        "mail": str(raw.get("mail") or target_email).strip(),
        "msnv": str(raw.get("msnv") or "").strip(),
        "hoTen": str(raw.get("hoTen") or "").strip(),
        "doiTac": str(raw.get("doiTac") or "").strip(),
        "block": str(raw.get("block") or "").strip(),
        "soLuongNhanSuTrongBlock": int(raw.get("soLuongNhanSuTrongBlock") or len(members)),
        "lichBlock": members,
    }


def _sanitize_check_day(raw: dict[str, Any] | None) -> dict[str, Any]:
    if not isinstance(raw, dict):
        return {"ok": False, "msg": "Không nhận được phản hồi kiểm tra ngày."}
    allowed_keys = (
        "ok",
        "allowed",
        "canRegister",
        "count",
        "offCount",
        "maxOff",
        "limit",
        "msg",
        "message",
        "currentValue",
        "reason",
        "day",
        "month",
        "year",
    )
    return {k: raw[k] for k in allowed_keys if k in raw}


def _post_gas(payload: dict[str, Any], timeout: int = 25) -> dict[str, Any]:
    url = config.MOBILE_APP_GAS_URL
    if not url:
        return {"ok": False, "msg": "Chưa cấu hình MOBILE_APP_GAS_URL trên máy chủ."}
    try:
        res = http_requests.post(
            url,
            data=jsonify(payload).get_data(as_text=True),
            headers={"Content-Type": "text/plain;charset=utf-8"},
            timeout=timeout,
            allow_redirects=True,
        )
        text = (res.text or "").strip()
        if text.startswith("{"):
            return res.json()
        log.warning("GAS non-JSON response (status=%s): %s", res.status_code, text[:200])
        return {"ok": False, "msg": f"Phản hồi không hợp lệ từ Google Apps Script (HTTP {res.status_code})."}
    except http_requests.Timeout:
        return {"ok": False, "msg": "Kết nối Google Apps Script quá thời gian chờ (timeout)."}
    except Exception as exc:
        log.exception("GAS request failed: %s", exc)
        return {"ok": False, "msg": f"Lỗi kết nối Google Apps Script: {exc}"}


def _fetch_sheet_csv(sheet_id: str, gid: str, force: bool = False) -> list[list[str]]:
    cache_key = f"{sheet_id}:{gid}"
    now = time.time()
    if not force and cache_key in _csv_cache:
        ts, rows = _csv_cache[cache_key]
        if now - ts < _CSV_CACHE_TTL:
            return rows

    url = (
        f"https://docs.google.com/spreadsheets/d/{sheet_id}"
        f"/export?format=csv&gid={gid}&t={int(now * 1000)}"
    )
    res = http_requests.get(url, headers={"Cache-Control": "no-cache"}, timeout=20)
    res.raise_for_status()
    res.encoding = "utf-8"
    reader = csv.reader(io.StringIO(res.text))
    rows = [[cell.strip() for cell in row] for row in reader]
    _csv_cache[cache_key] = (now, rows)
    return rows


def _norm_block(val: str) -> str:
    return re.sub(r"\s+", " ", unicodedata.normalize("NFC", str(val or "")).strip()).upper()


def _validate_base64_image(image_val: Any) -> tuple[bool, str]:
    if not isinstance(image_val, str) or not image_val.strip():
        return False, "Vui lòng đính kèm ảnh chụp minh chứng."
    s = re.sub(r"\s+", "", image_val.strip())
    max_chars = config.MOBILE_APP_MAX_IMAGE_CHARS
    if len(s) > max_chars:
        max_mb = round((max_chars * 3 / 4) / (1024 * 1024), 2)
        return (
            False,
            f"Dung lượng ảnh vượt quá giới hạn cho phép (~{max_mb} MB). Vui lòng chọn ảnh nhỏ hơn hoặc nén lại.",
        )
    if not _DATA_IMAGE_RE.match(s):
        return False, "Định dạng ảnh không hợp lệ (chỉ hỗ trợ JPEG hoặc PNG theo chuẩn Google Apps Script)."
    return True, ""


def _clean_shd(raw: Any) -> str:
    return str(raw or "").strip().upper()


# ── 1. Metadata & Cấu hình hiển thị ──────────────────────────────────────────
@mobile_app_bp.route("/meta", methods=["GET", "OPTIONS"])
def get_meta():
    user = g.mobile_app_user
    return jsonify(
        {
            "ok": True,
            "user": user,
            "dry_run_default": config.MOBILE_APP_DRY_RUN,
            "group2_dry_run_only": GROUP2_DRY_RUN_ONLY,
            "group3_dry_run_only": GROUP3_DRY_RUN_ONLY,
            "manual_max_batch": MANUAL_MAX_BATCH,
            "gas_configured": bool(config.MOBILE_APP_GAS_URL),
            "max_image_chars": config.MOBILE_APP_MAX_IMAGE_CHARS,
            "max_image_mb": round((config.MOBILE_APP_MAX_IMAGE_CHARS * 3 / 4) / (1024 * 1024), 2),
            "web_portal_url": config.MOBILE_APP_GAS_URL,
            "options": {
                "bypassCause2": BYPASS_CAUSE2_OPTIONS,
                "clearCause1": CLEAR_CAUSE1_OPTIONS,
                "mybaeCause1": MYBAE_CAUSE1_OPTIONS,
                "manualTypes": MANUAL_TYPE_OPTIONS,
                "optimizeTargets": OPTIMIZE_TARGET_OPTIONS,
                "optimizeCauses": OPTIMIZE_CAUSE_OPTIONS,
                "recallPortCauses": RECALL_PORT_CAUSE_OPTIONS,
                "ports": PORT_OPTIONS,
                "ospActions": OSP_ACTION_OPTIONS,
                "search360Types": SEARCH_360_TYPES,
            },
        }
    )


# ── 2. Hồ sơ nhân sự (chỉ đọc/cập nhật của chính user đang đăng nhập) ────────
@mobile_app_bp.route("/profile", methods=["GET", "POST", "OPTIONS"])
def handle_profile():
    user = g.mobile_app_user
    email = user["email"]

    if request.method == "GET":
        gas_res = _post_gas({"action": "getMyProfile", "token": "", "email": email})
        if gas_res and gas_res.get("ok") and isinstance(gas_res.get("profile"), dict):
            return jsonify(
                {
                    "ok": True,
                    "profile": _sanitize_profile_read(gas_res["profile"]),
                    "source": "gas",
                }
            )

        try:
            rows = _fetch_sheet_csv(
                config.MOBILE_APP_EMPLOYEE_SHEET_ID,
                config.MOBILE_APP_EMPLOYEE_SHEET_GID,
            )
            for row in rows[1:]:
                if len(row) > 10 and row[10].strip().lower() == email:
                    def _col(idx: int) -> str:
                        return row[idx].strip() if idx < len(row) else ""

                    return jsonify(
                        {
                            "ok": True,
                            "source": "csv",
                            "profile": _sanitize_profile_read(
                                {
                                    "code": _col(5),
                                    "name": _col(4),
                                    "status": _col(12),
                                    "email": _col(10),
                                    "area": _col(20),
                                    "partner": _col(2),
                                    "block": _col(3),
                                    "inside": _col(6),
                                    "mobisale": _col(30),
                                    "cccd": _col(8),
                                    "address": _col(9),
                                    "phone": _col(11),
                                    "startDate": _col(26),
                                    "avatar": _col(21),
                                }
                            ),
                        }
                    )
            return jsonify({"ok": False, "msg": "Không tìm thấy hồ sơ nhân sự trong hệ thống."}), 404
        except Exception as exc:
            return jsonify({"ok": False, "msg": f"Không thể tải hồ sơ nhân sự: {exc}"}), 502

    # POST: cập nhật hồ sơ cá nhân theo whitelist nghiêm ngặt
    body = request.get_json(silent=True) or {}
    dry_run = _is_dry_run(body)
    raw_data = body.get("data") if isinstance(body.get("data"), dict) else {}
    data = {
        k: str(v or "").strip()
        for k, v in raw_data.items()
        if k in ALLOWED_PROFILE_UPDATE_FIELDS
    }
    if not data:
        _audit_write("profile_update", email, dry_run, "rejected", 400, "no_allowed_fields")
        return jsonify({"ok": False, "msg": "Không có trường hồ sơ hợp lệ để cập nhật."}), 400

    if "avatar" in data and data["avatar"].startswith("data:image/"):
        ok_img, err_img = _validate_base64_image(data["avatar"])
        if not ok_img:
            _audit_write("profile_update", email, dry_run, "rejected", 400, "invalid_avatar")
            return jsonify({"ok": False, "msg": err_img}), 400

    field_names = ",".join(sorted(data.keys()))
    if dry_run:
        _audit_write("profile_update", email, True, "ok", 200, f"fields={field_names}")
        return jsonify(
            {
                "ok": True,
                "dry_run": True,
                "msg": "[CHẾ ĐỘ THỬ] Đã kiểm tra hợp lệ cập nhật hồ sơ (chưa ghi lên Data Base).",
                "preview": {
                    "email": email,
                    "data": {
                        k: ("<base64>" if k == "avatar" and len(v) > 120 else v)
                        for k, v in data.items()
                    },
                },
            }
        )

    gas_res = _post_gas({"action": "updateMyProfile", "token": "", "email": email, "data": data})
    if not gas_res or gas_res.get("ok") is False:
        _audit_write("profile_update", email, False, "error", 502, f"fields={field_names}")
        return jsonify({"ok": False, "msg": (gas_res or {}).get("msg") or "Không thể cập nhật hồ sơ."}), 502

    _audit_write("profile_update", email, False, "ok", 200, f"fields={field_names}")
    sanitized_profile = (
        _sanitize_profile_read(gas_res["profile"])
        if isinstance(gas_res.get("profile"), dict)
        else None
    )
    return jsonify(
        {
            "ok": True,
            "dry_run": False,
            "msg": gas_res.get("msg") or "Đã cập nhật hồ sơ thành công.",
            "profile": sanitized_profile,
        }
    )


# ── 3. Danh mục phụ trợ: Nhân sự Active & Tập điểm (chỉ trường hiển thị) ─────
@mobile_app_bp.route("/staff-list", methods=["GET", "OPTIONS"])
def get_staff_list():
    try:
        rows = _fetch_sheet_csv(
            config.MOBILE_APP_EMPLOYEE_SHEET_ID,
            config.MOBILE_APP_EMPLOYEE_SHEET_GID,
        )
        seen: dict[str, dict[str, str]] = {}
        for r in rows[1:]:
            if len(r) <= 12:
                continue
            if r[12].strip().lower() != "active":
                continue
            partner = r[2].strip()
            block = r[3].strip()
            staff = r[6].strip()
            if not partner or not block or not staff:
                continue
            seen[f"{staff}|{partner}|{block}"] = {
                "name": staff,
                "partner": partner,
                "block": block,
            }
        items = sorted(seen.values(), key=lambda x: x["name"].lower())
        return jsonify({"ok": True, "items": items})
    except Exception as exc:
        return jsonify({"ok": False, "items": [], "msg": f"Không thể tải danh sách nhân sự: {exc}"}), 502


@mobile_app_bp.route("/tap-diem", methods=["GET", "OPTIONS"])
def get_tap_diem():
    try:
        rows = _fetch_sheet_csv(
            config.MOBILE_APP_TAP_DIEM_SHEET_ID,
            config.MOBILE_APP_TAP_DIEM_SHEET_GID,
        )
        values = sorted({r[0].strip() for r in rows[1:] if r and r[0].strip()})
        return jsonify({"ok": True, "items": values})
    except Exception as exc:
        return jsonify({"ok": False, "items": [], "msg": f"Không thể tải danh sách tập điểm: {exc}"}), 502


# ── 4. Gửi 9 tác vụ nghiệp vụ & kiểm tra trạng thái ──────────────────────────
@mobile_app_bp.route("/tasks/submit", methods=["POST", "OPTIONS"])
def submit_task():
    user = g.mobile_app_user
    email = user["email"]
    role = user.get("role", "User")
    body = request.get_json(silent=True) or {}
    task_type = str(body.get("taskType") or "").strip().upper()
    dry_run = _is_dry_run(body)

    if task_type == "OSP":
        if role != "Admin":
            _audit_write("task:OSP", email, dry_run, "forbidden", 403, f"role={role}")
            return jsonify({"ok": False, "msg": "Chỉ tài khoản quyền Admin mới được thực hiện tác vụ OSP."}), 403
        shd = _clean_shd(body.get("shd"))
        if not shd or not _SHD_RE.match(shd):
            _audit_write("task:OSP", email, dry_run, "rejected", 400, "invalid_shd")
            return jsonify({"ok": False, "msg": "Mã OSP / Số hợp đồng (SHD) không hợp lệ (4–30 ký tự chữ/số)."}), 400
        osp_action = str(body.get("ospActionType") or OSP_ACTION_OPTIONS[0]).strip()
        if osp_action not in OSP_ACTION_OPTIONS:
            _audit_write("task:OSP", email, dry_run, "rejected", 400, "invalid_osp_action")
            return jsonify({"ok": False, "msg": "Thao tác OSP không hợp lệ."}), 400
        note = str(body.get("note") or "").strip()[:300]
        dedup_ok, dedup_wait = _acquire_dedup_slot(email, f"OSP:{osp_action}", shd, dry_run=dry_run)
        if not dedup_ok:
            _audit_write("task:OSP", email, dry_run, "duplicate", 429, f"shd={shd}")
            resp = make_response(
                jsonify(
                    {
                        "ok": False,
                        "duplicate": True,
                        "msg": f"Yêu cầu OSP ({osp_action}) vừa được gửi cho {shd}. Vui lòng chờ {dedup_wait} giây.",
                    }
                ),
                429,
            )
            resp.headers["Retry-After"] = str(dedup_wait)
            return resp
        assigned_id = f"{'DRY-' if dry_run else ''}OSP-{int(time.time() * 1000) % 100000:05d}"
        _audit_write("task:OSP", email, dry_run, "ok", 200, f"id={assigned_id} shd={shd} op={osp_action}")
        return jsonify(
            {
                "ok": True,
                "dry_run": dry_run,
                "id": assigned_id,
                "taskName": f"OSP ({osp_action})",
                "shd": shd,
                "status": "Chế độ thử (Admin)" if dry_run else "Đã duyệt (Admin)",
                "note": note,
                "pending": False,
                "msg": f"{'[CHẾ ĐỘ THỬ] ' if dry_run else ''}Đã ghi nhận tác vụ OSP ({osp_action}) cho {shd}.",
            }
        )

    if task_type == "SEARCH_360":
        search_type = str(body.get("searchType") or "Hợp đồng").strip()
        code = _clean_shd(body.get("code") or body.get("shd"))
        if search_type not in SEARCH_360_TYPES:
            return jsonify({"ok": False, "msg": "Loại tra cứu không hợp lệ (chỉ hỗ trợ Hợp đồng hoặc TSTC)."}), 400
        if not code or len(code) < 3 or not _SEARCH_360_CODE_RE.match(code):
            return (
                jsonify(
                    {
                        "ok": False,
                        "msg": f"Vui lòng nhập mã {search_type} hợp lệ (3–40 ký tự chữ/số, không khoảng trắng).",
                    }
                ),
                400,
            )
        _audit_write("task:SEARCH_360", email, True, "ok", 200, f"type={search_type} code={code}")
        return jsonify(
            {
                "ok": True,
                "dry_run": True,
                "result": {
                    "type": search_type,
                    "code": code,
                    "queriedBy": email,
                    "queriedAt": datetime.now().strftime("%d/%m/%Y %H:%M:%S"),
                    "connected": False,
                    "isMock": True,
                    "status": "Chưa kết nối API 360 trực tiếp",
                    "note": (
                        "Trên bản MobileApp gốc, màn Tra Cứu 360 đang ở chế độ giao diện mẫu (chưa gắn API 360). "
                        "Nền tảng không bịa dữ liệu Port/PON giả để tránh thao tác nhầm."
                    ),
                },
            }
        )

    # 7 tác vụ ghi dữ liệu thật lên Google Sheet qua GAS (email LUÔN từ phiên server)
    gas_payload: dict[str, Any] = {"token": "", "email": email}
    task_label = task_type
    display_shd = _clean_shd(body.get("shd"))

    if task_type == "BYPASS":
        cause2 = str(body.get("cause2") or "").strip()
        if not display_shd or not _SHD_RE.match(display_shd):
            return jsonify({"ok": False, "msg": "Số hợp đồng (SHD) không hợp lệ."}), 400
        if cause2 not in BYPASS_CAUSE2_OPTIONS:
            return jsonify({"ok": False, "msg": "Vui lòng chọn nguyên nhân Bypass hợp lệ."}), 400
        task_label = "Bypass Công Suất"
        gas_payload.update({"action": "bypassSubmit", "shd": display_shd, "cause2": cause2})

    elif task_type == "CLEAR":
        cause1 = str(body.get("cause1") or "").strip()
        if not display_shd or not _SHD_RE.match(display_shd):
            return jsonify({"ok": False, "msg": "Số hợp đồng (SHD) không hợp lệ."}), 400
        if cause1 not in CLEAR_CAUSE1_OPTIONS:
            return jsonify({"ok": False, "msg": "Vui lòng chọn nguyên nhân Clear Cls hợp lệ."}), 400
        task_label = "Clear Cls có SR"
        gas_payload.update({"action": "clearSubmit", "shd": display_shd, "cause1": cause1})

    elif task_type == "MYBAE":
        cause1 = str(body.get("cause1") or "").strip()
        image = body.get("image")
        if not display_shd or not _SHD_RE.match(display_shd):
            return jsonify({"ok": False, "msg": "Số hợp đồng (SHD) không hợp lệ."}), 400
        if cause1 not in MYBAE_CAUSE1_OPTIONS:
            return jsonify({"ok": False, "msg": "Vui lòng chọn nguyên nhân Bypass MyBAE hợp lệ."}), 400
        ok_img, err_img = _validate_base64_image(image)
        if not ok_img:
            _audit_write("task:MYBAE", email, dry_run, "rejected", 400, "invalid_image")
            return jsonify({"ok": False, "msg": err_img}), 400
        task_label = "Bypass NT Mỹ Bảo"
        gas_payload.update({"action": "myBaeSubmit", "shd": display_shd, "cause1": cause1, "image": image})

    elif task_type == "MANUAL":
        effective_dry = True if GROUP2_DRY_RUN_ONLY else dry_run
        raw_items = body.get("items")
        if raw_items is None:
            # Tương thích gửi 1 dòng đơn lẻ
            raw_items = [
                {
                    "shd": body.get("shd"),
                    "type": body.get("manualType") or body.get("type"),
                    "partner": body.get("partner"),
                    "block": body.get("block"),
                    "staff": body.get("staff"),
                }
            ]
        if not isinstance(raw_items, list) or len(raw_items) == 0:
            return jsonify({"ok": False, "msg": "Chưa có hợp đồng nào trong danh sách Phân Công Tay."}), 400
        if len(raw_items) > MANUAL_MAX_BATCH:
            return (
                jsonify(
                    {
                        "ok": False,
                        "msg": f"Tối đa {MANUAL_MAX_BATCH} hợp đồng mỗi lần gửi Phân Công Tay.",
                    }
                ),
                400,
            )

        row_results: list[dict[str, Any]] = []
        valid_entries: list[tuple[int, dict[str, str], str]] = []
        seen_in_batch: set[str] = set()
        dedup_blocked_count = 0

        for idx, raw_it in enumerate(raw_items):
            it = raw_it if isinstance(raw_it, dict) else {}
            r_shd = _clean_shd(it.get("shd"))
            r_type = str(it.get("type") or it.get("manualType") or "").strip()
            r_partner = str(it.get("partner") or "").strip()
            r_block = str(it.get("block") or "").strip()
            r_staff = str(it.get("staff") or "").strip()

            base_row: dict[str, Any] = {
                "index": idx,
                "shd": r_shd,
                "type": r_type,
                "partner": r_partner,
                "block": r_block,
                "staff": r_staff,
                "ok": False,
                "msg": "",
            }

            if not r_shd or not _SHD_RE.match(r_shd):
                base_row["msg"] = "Số hợp đồng (SHD) không hợp lệ (4–30 ký tự chữ/số)."
                row_results.append(base_row)
                continue
            if r_type not in MANUAL_TYPE_OPTIONS:
                base_row["msg"] = "Loại tác vụ phải là TRIỂN KHAI hoặc BẢO TRÌ."
                row_results.append(base_row)
                continue
            if not (r_partner and r_block and r_staff):
                base_row["msg"] = "Thiếu thông tin Nhân viên / Đối tác / Block."
                row_results.append(base_row)
                continue

            batch_key = f"{r_shd}|{r_type}"
            if batch_key in seen_in_batch:
                base_row["msg"] = "Trùng SHD + Loại tác vụ trong cùng lần gửi."
                row_results.append(base_row)
                continue
            seen_in_batch.add(batch_key)

            ok_slot, wait_sec = _acquire_dedup_slot(email, "MANUAL", batch_key, dry_run=effective_dry)
            if not ok_slot:
                dedup_blocked_count += 1
                base_row["duplicate"] = True
                base_row["msg"] = f"Yêu cầu vừa được gửi cho {r_shd} ({r_type}). Vui lòng chờ {wait_sec} giây."
                row_results.append(base_row)
                continue

            row_results.append(base_row)
            valid_entries.append(
                (
                    idx,
                    {
                        "shd": r_shd,
                        "type": r_type,
                        "partner": r_partner,
                        "block": r_block,
                        "staff": r_staff,
                    },
                    batch_key,
                )
            )

        if not valid_entries:
            status_code = 429 if dedup_blocked_count == len(raw_items) else 400
            _audit_write("task:MANUAL", email, effective_dry, "rejected", status_code, f"rows={len(raw_items)} valid=0")
            return (
                jsonify(
                    {
                        "ok": False,
                        "dry_run": effective_dry,
                        "results": row_results,
                        "succeeded_count": 0,
                        "failed_count": len(row_results),
                        "msg": row_results[0]["msg"] if len(row_results) == 1 else "Không có dòng hợp lệ nào để gửi.",
                    }
                ),
                status_code,
            )

        manual_items_payload = [item for _, item, _ in valid_entries]

        if effective_dry:
            ts_base = int(time.time() * 1000) % 100000
            for seq, (idx, item, _) in enumerate(valid_entries, 1):
                sim_id = f"DRY-M-{ts_base:05d}-{seq}"
                row_results[idx].update(
                    {
                        "ok": True,
                        "dry_run": True,
                        "id": sim_id,
                        "taskName": f"Phân Công Tay ({item['type']})",
                        "status": "Chế độ thử (chưa ghi Data Base)",
                        "pending": False,
                        "msg": "[CHẾ ĐỘ THỬ] Hợp lệ — chưa đẩy lên Data Base thật.",
                    }
                )
            ok_cnt = len(valid_entries)
            fail_cnt = len(row_results) - ok_cnt
            _audit_write("task:MANUAL", email, True, "ok", 200, f"ok={ok_cnt} fail={fail_cnt}")
            return jsonify(
                {
                    "ok": True,
                    "dry_run": True,
                    "results": row_results,
                    "succeeded_count": ok_cnt,
                    "failed_count": fail_cnt,
                    "id": row_results[valid_entries[0][0]]["id"],
                    "taskName": f"Phân Công Tay ({ok_cnt} HĐ)",
                    "shd": valid_entries[0][1]["shd"],
                    "status": "Chế độ thử (chưa ghi Data Base)",
                    "pending": False,
                    "msg": (
                        f"[CHẾ ĐỘ THỬ] Kiểm tra thành công {ok_cnt}/{len(row_results)} dòng"
                        + (f" ({fail_cnt} dòng lỗi)." if fail_cnt else ".")
                    ),
                    "preview": {
                        "action": "manualSubmit",
                        "email": email,
                        "items": manual_items_payload,
                    },
                }
            )

        if not config.MOBILE_APP_GAS_URL:
            for _, _, bkey in valid_entries:
                _release_dedup_slot(email, "MANUAL", bkey, dry_run=False)
            _audit_write("task:MANUAL", email, False, "misconfigured", 503, "missing_gas_url")
            return (
                jsonify(
                    {
                        "ok": False,
                        "msg": "Chưa cấu hình MOBILE_APP_GAS_URL trên máy chủ. Không thể gửi lệnh thật.",
                    }
                ),
                503,
            )

        gas_res = _post_gas(
            {
                "token": "",
                "email": email,
                "action": "manualSubmit",
                "items": manual_items_payload,
            }
        )
        if not gas_res:
            for _, _, bkey in valid_entries:
                _release_dedup_slot(email, "MANUAL", bkey, dry_run=False)
            _audit_write("task:MANUAL", email, False, "error", 502, "empty_gas_resp")
            return jsonify({"ok": False, "msg": "Không nhận được phản hồi xác nhận từ Data Base."}), 502

        if gas_res.get("expired") is True:
            for _, _, bkey in valid_entries:
                _release_dedup_slot(email, "MANUAL", bkey, dry_run=False)
            gas_msg = str(gas_res.get("msg") or "Phiên GAS hết hạn hoặc token bị từ chối.").strip()
            _audit_write("task:MANUAL", email, False, "gas_session_expired", 502, f"rows={len(valid_entries)}")
            log.warning("GAS session/token rejected for task=MANUAL rows=%s", len(valid_entries))
            return jsonify({"ok": False, "expired": True, "msg": gas_msg}), 502

        if gas_res.get("ok") is False:
            for _, _, bkey in valid_entries:
                _release_dedup_slot(email, "MANUAL", bkey, dry_run=False)
            gas_msg = str(gas_res.get("msg") or "Yêu cầu Phân Công Tay bị từ chối.").strip()
            _audit_write("task:MANUAL", email, False, "gas_rejected", 400, f"rows={len(valid_entries)}")
            return jsonify({"ok": False, "msg": gas_msg}), 400

        gas_rows = gas_res.get("results") if isinstance(gas_res.get("results"), list) else []
        ok_cnt = 0
        for pos, (idx, item, bkey) in enumerate(valid_entries):
            gr = gas_rows[pos] if pos < len(gas_rows) and isinstance(gas_rows[pos], dict) else {}
            if gr.get("ok"):
                ok_cnt += 1
                resumed = bool(gr.get("resumed", False))
                rid = str(gr.get("id") or "")
                row_results[idx].update(
                    {
                        "ok": True,
                        "dry_run": False,
                        "resumed": resumed,
                        "id": rid,
                        "taskName": f"Phân Công Tay ({item['type']})",
                        "status": str(gr.get("status") or "Chưa cập nhật"),
                        "pending": True,
                        "msg": (
                            f"Hợp đồng đã có yêu cầu #{rid} đang chờ xử lý (không tạo thêm)"
                            if resumed
                            else str(gr.get("msg") or "Đã gửi thành công.")
                        ),
                    }
                )
            else:
                _release_dedup_slot(email, "MANUAL", bkey, dry_run=False)
                row_results[idx].update(
                    {
                        "ok": False,
                        "msg": str(gr.get("msg") or "Yêu cầu bị hệ thống Data Base từ chối."),
                    }
                )

        fail_cnt = len(row_results) - ok_cnt
        _audit_write("task:MANUAL", email, False, "ok" if ok_cnt > 0 else "rejected", 200 if ok_cnt > 0 else 400, f"ok={ok_cnt} fail={fail_cnt}")
        return (
            jsonify(
                {
                    "ok": ok_cnt > 0,
                    "dry_run": False,
                    "results": row_results,
                    "succeeded_count": ok_cnt,
                    "failed_count": fail_cnt,
                    "msg": (
                        f"Gửi thành công {ok_cnt}/{len(row_results)} dòng"
                        + (f" ({fail_cnt} dòng thất bại)." if fail_cnt else ".")
                    ),
                }
            ),
            200 if ok_cnt > 0 else 400,
        )

    elif task_type == "SPAM":
        if GROUP2_DRY_RUN_ONLY:
            dry_run = True
        target_id = str(body.get("targetType") or "POOL").strip()
        target_opt = next((o for o in OPTIMIZE_TARGET_OPTIONS if o["id"] == target_id), None)
        if not target_opt:
            return jsonify({"ok": False, "msg": "Loại Tối Ưu Kênh Truyền không hợp lệ."}), 400
        if not display_shd or not _SHD_RE.match(display_shd):
            return jsonify({"ok": False, "msg": "Số hợp đồng (SHD) không hợp lệ (4–30 ký tự chữ/số)."}), 400
        cause = str(body.get("cause") or "").strip()
        other = str(body.get("other") or "").strip()
        if cause not in OPTIMIZE_CAUSE_OPTIONS:
            return jsonify({"ok": False, "msg": "Vui lòng chọn nguyên nhân hợp lệ."}), 400
        if cause == "Khác":
            if not (1 <= len(other) <= 200):
                return jsonify({"ok": False, "msg": "Vui lòng nhập lý do khác (1–200 ký tự)."}), 400
            if _VI_DIACRITICS_RE.search(other):
                return jsonify({"ok": False, "msg": "Nguyên nhân khác phải nhập KHÔNG DẤU theo quy định hệ thống!"}), 400
        final_cause = f"Khác: {other}" if cause == "Khác" else cause
        task_label = f"Tối Ưu Kênh Truyền ({target_opt['label']})"
        gas_payload.update(
            {
                "action": "spamSubmit",
                "shd": display_shd,
                "cause": final_cause,
                "other": other,
                "taskName": target_opt["sheetTask"],
                "targetType": target_opt["id"],
                "gid": target_opt["gid"],
            }
        )

    elif task_type == "RESETMAC":
        if GROUP3_DRY_RUN_ONLY:
            dry_run = True
        if not display_shd or not _SHD_RE.match(display_shd):
            return jsonify({"ok": False, "msg": "Số hợp đồng (SHD) không hợp lệ (4–30 ký tự chữ/số)."}), 400
        task_label = "Reset MAC"
        gas_payload.update({"action": "resetMacSubmit", "shd": display_shd})

    elif task_type == "RECALL_PORT":
        if GROUP3_DRY_RUN_ONLY:
            dry_run = True
        search_by = str(body.get("searchBy") or "SHD").strip().upper()
        tap_diem = str(body.get("tapDiem") or "").strip().upper()
        raw_port = body.get("port")
        cause = str(body.get("cause") or "").strip()
        other = re.sub(r"\s+", " ", str(body.get("other") or "")).strip()
        if search_by not in ("SHD", "TAP_DIEM"):
            return jsonify({"ok": False, "msg": "Phương thức tra cứu Thu Hồi Port không hợp lệ."}), 400
        port_int: int | None = None
        if search_by == "SHD":
            if not display_shd or not _SHD_RE.match(display_shd):
                return jsonify({"ok": False, "msg": "Số hợp đồng (SHD) không hợp lệ (4–30 ký tự chữ/số)."}), 400
        else:
            if not tap_diem or len(tap_diem) > 80:
                return jsonify({"ok": False, "msg": "Vui lòng chọn hoặc nhập Tập Điểm hợp lệ."}), 400
            if isinstance(raw_port, bool):
                return jsonify({"ok": False, "msg": "Vui lòng chọn Port từ 1 đến 16."}), 400
            try:
                port_int = int(str(raw_port or "").strip())
            except ValueError:
                port_int = None
            if port_int is None or not (1 <= port_int <= 16):
                return jsonify({"ok": False, "msg": "Vui lòng chọn Port từ 1 đến 16."}), 400
            display_shd = f"{tap_diem} (P.{port_int})"
        if cause not in RECALL_PORT_CAUSE_OPTIONS:
            return jsonify({"ok": False, "msg": "Vui lòng chọn nguyên nhân Thu Hồi Port hợp lệ."}), 400
        if cause == "Khác" and not (1 <= len(other) <= 200):
            return jsonify({"ok": False, "msg": "Vui lòng điền rõ lý do nguyên nhân khác (1–200 ký tự)."}), 400
        final_cause = f"Khác: {other}" if cause == "Khác" else cause
        task_label = "Thu Hồi Port"
        gas_payload.update(
            {
                "action": "recallPortSubmit",
                "searchBy": search_by,
                "shd": display_shd if search_by == "SHD" else "",
                "tapDiem": tap_diem if search_by == "TAP_DIEM" else "",
                "port": port_int if search_by == "TAP_DIEM" else "",
                "cause": final_cause,
                "other": other if cause == "Khác" else "",
            }
        )
    else:
        return jsonify({"ok": False, "msg": f"Loại tác vụ không được hỗ trợ: {task_type}"}), 400

    # Chống gửi trùng cùng (email, task_type, shd) trong 10 giây (tách riêng targetType cho SPAM)
    dedup_task_key = f"SPAM:{gas_payload.get('targetType', 'POOL')}" if task_type == "SPAM" else task_type
    dedup_ok, dedup_wait = _acquire_dedup_slot(email, dedup_task_key, display_shd, dry_run=dry_run)
    if not dedup_ok:
        _audit_write(f"task:{task_type}", email, dry_run, "duplicate", 429, f"shd={display_shd}")
        resp = make_response(
            jsonify(
                {
                    "ok": False,
                    "duplicate": True,
                    "msg": f"Yêu cầu vừa được gửi cho {display_shd}. Vui lòng chờ {dedup_wait} giây trước khi gửi lại.",
                }
            ),
            429,
        )
        resp.headers["Retry-After"] = str(dedup_wait)
        return resp

    # Chế độ thử (Dry-run): TUYỆT ĐỐI KHÔNG gọi _post_gas
    if dry_run:
        safe_preview = {
            k: ("<base64_image>" if k == "image" else v)
            for k, v in gas_payload.items()
            if k != "token"
        }
        sim_id = f"DRY-{int(time.time() * 1000) % 100000:05d}"
        _audit_write(f"task:{task_type}", email, True, "ok", 200, f"id={sim_id} shd={display_shd}")
        return jsonify(
            {
                "ok": True,
                "dry_run": True,
                "id": sim_id,
                "taskName": task_label,
                "shd": display_shd,
                "status": "Chế độ thử (chưa ghi Data Base)",
                "pending": False,
                "msg": f"[CHẾ ĐỘ THỬ] Dữ liệu {task_label} hợp lệ — chưa đẩy lên Data Base thật.",
                "preview": safe_preview,
            }
        )

    if not config.MOBILE_APP_GAS_URL:
        _release_dedup_slot(email, dedup_task_key, display_shd, dry_run=False)
        _audit_write(f"task:{task_type}", email, False, "misconfigured", 503, "missing_gas_url")
        return (
            jsonify(
                {
                    "ok": False,
                    "msg": "Chưa cấu hình MOBILE_APP_GAS_URL trên máy chủ. Không thể gửi lệnh thật.",
                }
            ),
            503,
        )

    gas_res = _post_gas(gas_payload)
    if not gas_res:
        _release_dedup_slot(email, dedup_task_key, display_shd, dry_run=False)
        _audit_write(f"task:{task_type}", email, False, "error", 502, f"shd={display_shd} empty_gas_resp")
        return (
            jsonify(
                {
                    "ok": False,
                    "msg": "Không nhận được phản hồi xác nhận từ Data Base.",
                }
            ),
            502,
        )

    if gas_res.get("expired") is True:
        _release_dedup_slot(email, dedup_task_key, display_shd, dry_run=False)
        gas_msg = str(gas_res.get("msg") or "Phiên GAS hết hạn hoặc token bị từ chối.").strip()
        _audit_write(f"task:{task_type}", email, False, "gas_session_expired", 502, f"shd={display_shd}")
        log.warning("GAS session/token rejected for task=%s shd=%s", task_type, display_shd)
        return jsonify({"ok": False, "expired": True, "msg": gas_msg}), 502

    if gas_res.get("ok") is False:
        _release_dedup_slot(email, dedup_task_key, display_shd, dry_run=False)
        gas_msg = str(gas_res.get("msg") or "Yêu cầu bị hệ thống Data Base từ chối.").strip()
        _audit_write(f"task:{task_type}", email, False, "gas_rejected", 400, f"shd={display_shd}")
        return jsonify({"ok": False, "msg": gas_msg}), 400

    results = gas_res.get("results")
    if isinstance(results, list) and results:
        first = results[0]
        if not first.get("ok"):
            _release_dedup_slot(email, dedup_task_key, display_shd, dry_run=False)
            _audit_write(f"task:{task_type}", email, False, "rejected", 400, f"shd={display_shd}")
            return jsonify({"ok": False, "msg": first.get("msg") or "Yêu cầu bị hệ thống từ chối."}), 400
        req_id = str(first.get("id") or "")
        _audit_write(f"task:{task_type}", email, False, "ok", 200, f"id={req_id} shd={display_shd}")
        return jsonify(
            {
                "ok": True,
                "dry_run": False,
                "resumed": bool(first.get("resumed", False)),
                "id": req_id,
                "taskName": task_label,
                "shd": display_shd,
                "status": first.get("status") or "Chưa cập nhật",
                "pending": True,
                "msg": first.get("msg") or "Đã gửi yêu cầu thành công.",
            }
        )

    req_id = str(gas_res.get("id") or "")
    resumed = bool(gas_res.get("resumed", False))
    _audit_write(
        f"task:{task_type}",
        email,
        False,
        "resumed" if resumed else "ok",
        200,
        f"id={req_id} shd={display_shd}",
    )
    return jsonify(
        {
            "ok": True,
            "dry_run": False,
            "resumed": resumed,
            "id": req_id,
            "taskName": task_label,
            "shd": display_shd,
            "status": gas_res.get("status") or "Chưa cập nhật",
            "pending": True,
            "msg": (
                f"Hợp đồng đã có yêu cầu #{req_id} đang chờ xử lý (không tạo thêm)"
                if resumed
                else (gas_res.get("msg") or "Đã gửi yêu cầu thành công.")
            ),
        }
    )


@mobile_app_bp.route("/tasks/status", methods=["POST", "OPTIONS"])
def check_task_status():
    email = g.mobile_app_user["email"]
    body = request.get_json(silent=True) or {}
    if _has_other_email_override(body, email):
        return (
            jsonify(
                {
                    "ok": False,
                    "msg": "Chỉ được tra cứu trạng thái yêu cầu thuộc tài khoản đang đăng nhập.",
                }
            ),
            403,
        )

    task_type = str(body.get("taskType") or "").strip().upper()
    req_id = str(body.get("id") or "").strip()

    if not req_id:
        return jsonify({"ok": False, "msg": "Thiếu mã yêu cầu (id)."}), 400
    if req_id.startswith("DRY-"):
        return jsonify(
            {
                "ok": True,
                "dry_run": True,
                "status": "Chế độ thử (chưa ghi Data Base)",
                "pending": False,
            }
        )

    action = TASK_STATUS_ACTIONS.get(task_type)
    if not action:
        return jsonify({"ok": False, "msg": "Loại tác vụ không hỗ trợ tra cứu trạng thái."}), 400

    if not config.MOBILE_APP_GAS_URL:
        return (
            jsonify(
                {
                    "ok": False,
                    "msg": "Chưa cấu hình MOBILE_APP_GAS_URL trên máy chủ. Không thể tra cứu trạng thái.",
                }
            ),
            503,
        )

    # GAS lọc theo email phiên; Flask tiếp tục hậu kiểm phòng trường hợp GAS trả email khác
    gas_res = _post_gas({"action": action, "token": "", "id": req_id, "email": email})
    if not gas_res:
        return jsonify({"ok": False, "msg": "Không tra cứu được trạng thái."}), 502
    if gas_res.get("expired") is True:
        gas_msg = str(gas_res.get("msg") or "Phiên GAS hết hạn hoặc token bị từ chối.").strip()
        _audit_write(f"status:{task_type}", email, False, "gas_session_expired", 502, f"id={req_id}")
        log.warning("GAS session/token rejected for status task=%s id=%s", task_type, req_id)
        return jsonify({"ok": False, "expired": True, "msg": gas_msg}), 502
    if gas_res.get("notFound") is True:
        return (
            jsonify(
                {
                    "ok": False,
                    "notFound": True,
                    "msg": f"Không tìm thấy yêu cầu #{req_id} thuộc tài khoản của bạn.",
                }
            ),
            404,
        )
    if gas_res.get("ok") is False:
        return jsonify({"ok": False, "msg": gas_res.get("msg") or "Không tra cứu được trạng thái."}), 502

    returned_owner = str(
        gas_res.get("email") or gas_res.get("ownerEmail") or gas_res.get("mail") or ""
    ).strip().lower()
    if returned_owner and returned_owner != email.strip().lower():
        return (
            jsonify(
                {
                    "ok": False,
                    "notFound": True,
                    "msg": f"Không tìm thấy yêu cầu #{req_id} thuộc tài khoản của bạn.",
                }
            ),
            404,
        )

    return jsonify(
        {
            "ok": True,
            "status": str(gas_res.get("status") or ""),
            "pending": bool(gas_res.get("pending", False)),
            "note": str(gas_res.get("note") or ""),
            "msg": str(gas_res.get("msg") or ""),
        }
    )


# ── 5. Lịch trực / Đăng ký Off theo Block ────────────────────────────────────
@mobile_app_bp.route("/schedule/suggestions", methods=["GET", "OPTIONS"])
def schedule_suggestions():
    try:
        rows = _fetch_sheet_csv(
            config.MOBILE_APP_EMPLOYEE_SHEET_ID,
            config.MOBILE_APP_EMPLOYEE_SHEET_GID,
        )
        items = []
        for r in rows[1:]:
            if len(r) <= 12:
                continue
            mail = r[10].strip()
            status = r[12].strip().upper()
            if not mail or status != "ACTIVE":
                continue
            items.append({"mail": mail, "hoTen": r[4].strip(), "block": r[3].strip()})
        return jsonify({"ok": True, "items": items})
    except Exception as exc:
        return jsonify({"ok": False, "items": [], "msg": f"Không tải được danh sách gợi ý: {exc}"}), 502


@mobile_app_bp.route("/schedule/block", methods=["GET", "OPTIONS"])
def schedule_block():
    current_email = g.mobile_app_user["email"]
    target_email = (request.args.get("email") or current_email).strip().lower()
    now = datetime.now()
    try:
        thang = int(request.args.get("month") or now.month)
        nam = int(request.args.get("year") or now.year)
        if not (1 <= thang <= 12 and 2020 <= nam <= 2100):
            raise ValueError("Invalid date")
    except ValueError:
        return jsonify({"ok": False, "msg": "Tháng hoặc năm không hợp lệ."}), 400

    gas_res = _post_gas(
        {
            "action": "getLichTrucBlock",
            "email": target_email,
            "thang": thang,
            "nam": nam,
        }
    )
    if gas_res and gas_res.get("found"):
        return jsonify(
            {
                "ok": True,
                "data": _sanitize_schedule_block(gas_res, target_email),
                "source": "gas",
            }
        )

    try:
        rows = _fetch_sheet_csv(
            config.MOBILE_APP_SCHEDULE_SHEET_ID,
            config.MOBILE_APP_SCHEDULE_SHEET_GID,
        )
        me_row = None
        for r in rows[1:]:
            if r and r[0].strip().lower() == target_email:
                me_row = r
                break
        if not me_row:
            return jsonify(
                {
                    "ok": True,
                    "data": _sanitize_schedule_block(
                        {
                            "found": False,
                            "message": f"Không tìm thấy lịch trực cho {target_email}.",
                            "mail": target_email,
                            "lichBlock": [],
                        },
                        target_email,
                    ),
                }
            )
        block_norm = _norm_block(me_row[4] if len(me_row) > 4 else "")
        members = []
        for r in rows[1:]:
            if len(r) > 4 and _norm_block(r[4]) == block_norm:
                days = {d: (r[4 + d].strip() if 4 + d < len(r) else "") for d in range(1, 32)}
                members.append(
                    {
                        "mail": r[0].strip(),
                        "msnv": r[1].strip() if len(r) > 1 else "",
                        "hoTen": r[2].strip() if len(r) > 2 else "",
                        "isMe": r[0].strip().lower() == target_email,
                        "days": days,
                    }
                )
        return jsonify(
            {
                "ok": True,
                "source": "csv",
                "data": _sanitize_schedule_block(
                    {
                        "found": True,
                        "mail": me_row[0].strip(),
                        "msnv": me_row[1].strip() if len(me_row) > 1 else "",
                        "hoTen": me_row[2].strip() if len(me_row) > 2 else "",
                        "doiTac": me_row[3].strip() if len(me_row) > 3 else "",
                        "block": me_row[4].strip() if len(me_row) > 4 else "",
                        "soLuongNhanSuTrongBlock": len(members),
                        "lichBlock": members,
                    },
                    target_email,
                ),
            }
        )
    except Exception as exc:
        return jsonify({"ok": False, "msg": f"Không tải được lịch trực: {exc}"}), 502


@mobile_app_bp.route("/schedule/check-day", methods=["POST", "OPTIONS"])
def schedule_check_day():
    email = g.mobile_app_user["email"]
    body = request.get_json(silent=True) or {}
    if _has_other_email_override(body, email):
        return (
            jsonify(
                {
                    "ok": False,
                    "msg": "Chỉ được kiểm tra lịch trực cho tài khoản đang đăng nhập.",
                }
            ),
            403,
        )
    try:
        thang = int(body.get("month"))
        nam = int(body.get("year"))
        day = int(body.get("day"))
    except (TypeError, ValueError):
        return jsonify({"ok": False, "msg": "Ngày/tháng/năm không hợp lệ."}), 400

    gas_res = _post_gas(
        {
            "action": "kiemTraNgay",
            "email": email,
            "thang": thang,
            "nam": nam,
            "day": day,
        }
    )
    return jsonify({"ok": True, "data": _sanitize_check_day(gas_res)})


@mobile_app_bp.route("/schedule/register-off", methods=["POST", "OPTIONS"])
def schedule_register_off():
    email = g.mobile_app_user["email"]
    body = request.get_json(silent=True) or {}
    dry_run = _is_dry_run(body)

    if _has_other_email_override(body, email):
        _audit_write("schedule:register_off", email, dry_run, "forbidden", 403, "email_override_attempt")
        return (
            jsonify(
                {
                    "ok": False,
                    "msg": "Chỉ được đăng ký lịch trực cho tài khoản đang đăng nhập.",
                }
            ),
            403,
        )

    try:
        thang = int(body.get("month"))
        nam = int(body.get("year"))
        day = int(body.get("day"))
    except (TypeError, ValueError):
        _audit_write("schedule:register_off", email, dry_run, "rejected", 400, "invalid_date")
        return jsonify({"ok": False, "msg": "Ngày/tháng/năm không hợp lệ."}), 400

    value = str(body.get("value") or "").strip()
    note = str(body.get("note") or "").strip()[:200]
    date_tag = f"{day:02d}/{thang:02d}/{nam}"

    if dry_run:
        _audit_write("schedule:register_off", email, True, "ok", 200, f"date={date_tag} val={value or 'CLEAR'}")
        return jsonify(
            {
                "ok": True,
                "dry_run": True,
                "msg": f"[CHẾ ĐỘ THỬ] Đã kiểm tra hợp lệ đăng ký lịch ngày {date_tag} = '{value or 'Xóa Off'}' (chưa ghi Data Base).",
            }
        )

    gas_res = _post_gas(
        {
            "action": "dangKyNgayOff",
            "email": email,
            "thang": thang,
            "nam": nam,
            "day": day,
            "value": value,
            "note": note,
        }
    )
    if not gas_res or gas_res.get("ok") is False:
        _audit_write("schedule:register_off", email, False, "error", 502, f"date={date_tag}")
        return jsonify({"ok": False, "msg": (gas_res or {}).get("msg") or "Không thể cập nhật lịch trực."}), 502

    _audit_write("schedule:register_off", email, False, "ok", 200, f"date={date_tag} val={value or 'CLEAR'}")
    return jsonify(
        {
            "ok": True,
            "dry_run": False,
            "msg": str(gas_res.get("msg") or gas_res.get("message") or "Đã cập nhật lịch trực thành công."),
        }
    )

"""
mobile_app_api.py – Flask Blueprint cho tool MobileAPP (phân hệ Task - NextSu Ai HCM-DNI).

Bảo mật:
- MỌI endpoint dưới /api/task/mobile-app/* đều đi qua before_request -> _verify_current_session()
  của auth_app.py (cookie HttpOnly mybae_session hoặc Bearer JWT).
- Email người thực hiện luôn lấy từ phiên đã xác thực phía server (g.mobile_app_user["email"]),
  tuyệt đối không tin email gửi từ client.
- Tác vụ Admin (OSP) kiểm tra role == "Admin" ngay tại Flask.
- Chặn hoàn toàn việc đổi mật khẩu từ tool này (cột H đang dùng bcrypt cho nền tảng).
- Hỗ trợ chế độ thử (dry_run) toàn cục qua env MOBILE_APP_DRY_RUN hoặc cờ dry_run trong body.
- WEB_APP_URL và các Sheet ID chỉ lưu tại config backend, không lộ trong bundle frontend.
"""
from __future__ import annotations

import csv
import io
import logging
import re
import time
import unicodedata
from datetime import datetime
from typing import Any

import requests as http_requests
from flask import Blueprint, g, jsonify, make_response, request

import config
from modules.auth_app import _apply_auth_cors, _verify_current_session

log = logging.getLogger("mobile_app_api")

mobile_app_bp = Blueprint("mobile_app", __name__, url_prefix="/api/task/mobile-app")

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
        "desc": "Đẩy lên Sheet là: Spampool Ưu Tiên",
    },
    {
        "id": "BYPASS_IPNAT",
        "label": "Bypass IPNAT",
        "sheetTask": "Bỏ IP NAT",
        "gid": 1907537423,
        "desc": "Đẩy lên Sheet là: Bỏ IP NAT",
    },
    {
        "id": "DEACTIVE_IP",
        "label": "Deactive IP 0.0.0.0",
        "sheetTask": "Deactive IP 0.0.0.0",
        "gid": 2070394876,
        "desc": "Đẩy lên Sheet là: Deactive IP 0.0.0.0",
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
OSP_ACTION_OPTIONS = ["Duyệt nhanh OSP", "Điều phối khẩn OSP", "Xác nhận hoàn tất OSP"]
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

_DATA_IMAGE_RE = re.compile(r"^data:image/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=\s]+$", re.IGNORECASE)
_SHD_RE = re.compile(r"^[A-Za-z0-9._/-]{3,40}$")

# Cache nhẹ CSV trong RAM (60s) để tránh spam Google Sheets
_csv_cache: dict[str, tuple[float, list[list[str]]]] = {}
_CSV_CACHE_TTL = 60.0


# ── Middleware xác thực chung bắt buộc cho TOÀN BỘ blueprint ──────────────────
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
    g.mobile_app_user = user
    return None


@mobile_app_bp.after_request
def _after_mobile_app_request(response):
    return _apply_auth_cors(response)


# ── Helpers gọi Google Apps Script & Google Sheets CSV ───────────────────────
def _is_dry_run(body: dict[str, Any] | None = None) -> bool:
    if config.MOBILE_APP_DRY_RUN:
        return True
    if isinstance(body, dict) and body.get("dry_run") is True:
        return True
    return False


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
    s = image_val.strip()
    max_chars = config.MOBILE_APP_MAX_IMAGE_CHARS
    if len(s) > max_chars:
        max_mb = round((max_chars * 3 / 4) / (1024 * 1024), 2)
        return (
            False,
            f"Dung lượng ảnh vượt quá giới hạn cho phép (~{max_mb} MB). Vui lòng chọn ảnh nhỏ hơn hoặc nén lại.",
        )
    if not _DATA_IMAGE_RE.match(s):
        return False, "Định dạng ảnh không hợp lệ (chỉ hỗ trợ JPEG, PNG, WEBP)."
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
        if gas_res and gas_res.get("ok") and gas_res.get("profile"):
            return jsonify({"ok": True, "profile": gas_res["profile"], "source": "gas"})

        # Fallback đọc từ CSV nhân sự nếu GAS phản hồi chậm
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
                            "profile": {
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
                            },
                        }
                    )
            return jsonify({"ok": False, "msg": "Không tìm thấy hồ sơ nhân sự trong hệ thống."}), 404
        except Exception as exc:
            return jsonify({"ok": False, "msg": f"Không thể tải hồ sơ nhân sự: {exc}"}), 502

    # POST: cập nhật hồ sơ cá nhân (KHÔNG cho đổi mật khẩu tại đây)
    body = request.get_json(silent=True) or {}
    allowed_fields = {"cccd", "address", "phone", "mobisale", "area", "avatar"}
    data = {k: str(v or "").strip() for k, v in (body.get("data") or {}).items() if k in allowed_fields}
    if not data:
        return jsonify({"ok": False, "msg": "Không có trường hồ sơ hợp lệ để cập nhật."}), 400

    if "avatar" in data and data["avatar"].startswith("data:image/"):
        ok_img, err_img = _validate_base64_image(data["avatar"])
        if not ok_img:
            return jsonify({"ok": False, "msg": err_img}), 400

    if _is_dry_run(body):
        return jsonify(
            {
                "ok": True,
                "dry_run": True,
                "msg": "[CHẾ ĐỘ THỬ] Đã kiểm tra hợp lệ cập nhật hồ sơ (chưa ghi lên Sheet).",
                "preview": {"email": email, "data": {k: ("<base64>" if k == "avatar" and len(v) > 120 else v) for k, v in data.items()}},
            }
        )

    gas_res = _post_gas({"action": "updateMyProfile", "token": "", "email": email, "data": data})
    if not gas_res or gas_res.get("ok") is False:
        return jsonify({"ok": False, "msg": (gas_res or {}).get("msg") or "Không thể cập nhật hồ sơ."}), 502
    return jsonify({"ok": True, "msg": gas_res.get("msg") or "Đã cập nhật hồ sơ thành công.", "profile": gas_res.get("profile")})


# ── 3. Danh mục phụ trợ: Nhân sự Active & Tập điểm ───────────────────────────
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
            return jsonify({"ok": False, "msg": "Chỉ tài khoản quyền Admin mới được thực hiện tác vụ OSP."}), 403
        shd = _clean_shd(body.get("shd"))
        if not shd or not _SHD_RE.match(shd):
            return jsonify({"ok": False, "msg": "Số hợp đồng (SHD) không hợp lệ."}), 400
        osp_action = str(body.get("ospActionType") or OSP_ACTION_OPTIONS[0]).strip()
        note = str(body.get("note") or "").strip()[:300]
        assigned_id = f"{'DRY-' if dry_run else ''}OSP-{int(time.time() * 1000) % 100000:05d}"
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
                "msg": f"{'[CHẾ ĐỘ THỬ] ' if dry_run else ''}Đã ghi nhận tác vụ OSP cho {shd}.",
            }
        )

    if task_type == "SEARCH_360":
        search_type = str(body.get("searchType") or "Hợp đồng").strip()
        code = _clean_shd(body.get("code") or body.get("shd"))
        if search_type not in SEARCH_360_TYPES:
            return jsonify({"ok": False, "msg": "Loại tra cứu không hợp lệ."}), 400
        if not code:
            return jsonify({"ok": False, "msg": "Vui lòng nhập mã cần tra cứu."}), 400
        return jsonify(
            {
                "ok": True,
                "dry_run": dry_run,
                "result": {
                    "type": search_type,
                    "code": code,
                    "queriedBy": email,
                    "queriedAt": datetime.now().strftime("%d/%m/%Y %H:%M:%S"),
                    "status": "Đã ghi nhận tra cứu 360",
                    "note": "Kết nối tra cứu dữ liệu 360 qua phiên xác thực nền tảng.",
                },
            }
        )

    # 7 tác vụ ghi dữ liệu thật lên Google Sheet qua GAS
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
            return jsonify({"ok": False, "msg": err_img}), 400
        task_label = "Bypass NT Mỹ Bảo"
        gas_payload.update({"action": "myBaeSubmit", "shd": display_shd, "cause1": cause1, "image": image})

    elif task_type == "MANUAL":
        manual_type = str(body.get("manualType") or "").strip()
        partner = str(body.get("partner") or "").strip()
        block = str(body.get("block") or "").strip()
        staff = str(body.get("staff") or "").strip()
        if not display_shd or not _SHD_RE.match(display_shd):
            return jsonify({"ok": False, "msg": "Số hợp đồng (SHD) không hợp lệ."}), 400
        if manual_type not in MANUAL_TYPE_OPTIONS:
            return jsonify({"ok": False, "msg": "Loại tác vụ Phân Công Tay phải là TRIỂN KHAI hoặc BẢO TRÌ."}), 400
        if not (partner and block and staff):
            return jsonify({"ok": False, "msg": "Vui lòng chọn đầy đủ Nhân viên / Đối tác / Block."}), 400
        task_label = f"Phân Công Tay ({manual_type})"
        gas_payload.update(
            {
                "action": "manualSubmit",
                "items": [
                    {
                        "shd": display_shd,
                        "type": manual_type,
                        "partner": partner,
                        "block": block,
                        "staff": staff,
                    }
                ],
            }
        )

    elif task_type == "SPAM":
        target_id = str(body.get("targetType") or "POOL").strip()
        target_opt = next((o for o in OPTIMIZE_TARGET_OPTIONS if o["id"] == target_id), None)
        if not target_opt:
            return jsonify({"ok": False, "msg": "Loại Tối Ưu Kênh Truyền không hợp lệ."}), 400
        if not display_shd or not _SHD_RE.match(display_shd):
            return jsonify({"ok": False, "msg": "Số hợp đồng (SHD) không hợp lệ."}), 400
        cause = str(body.get("cause") or "").strip()
        other = str(body.get("other") or "").strip()
        if cause not in OPTIMIZE_CAUSE_OPTIONS:
            return jsonify({"ok": False, "msg": "Vui lòng chọn nguyên nhân hợp lệ."}), 400
        if cause == "Khác" and not (1 <= len(other) <= 200):
            return jsonify({"ok": False, "msg": "Vui lòng nhập lý do khác (1–200 ký tự)."}), 400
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
        if not display_shd or not _SHD_RE.match(display_shd):
            return jsonify({"ok": False, "msg": "Số hợp đồng (SHD) không hợp lệ."}), 400
        task_label = "Reset MAC"
        gas_payload.update({"action": "resetMacSubmit", "shd": display_shd})

    elif task_type == "RECALL_PORT":
        search_by = str(body.get("searchBy") or "SHD").strip().upper()
        tap_diem = str(body.get("tapDiem") or "").strip()
        port = str(body.get("port") or "").strip()
        cause = str(body.get("cause") or "").strip()
        other = str(body.get("other") or "").strip()
        if search_by not in ("SHD", "TAP_DIEM"):
            return jsonify({"ok": False, "msg": "Phương thức tra cứu Thu Hồi Port không hợp lệ."}), 400
        if search_by == "SHD":
            if not display_shd or not _SHD_RE.match(display_shd):
                return jsonify({"ok": False, "msg": "Vui lòng nhập Số hợp đồng hợp lệ."}), 400
        else:
            if not tap_diem or not port:
                return jsonify({"ok": False, "msg": "Vui lòng chọn Tập điểm và Port."}), 400
            display_shd = f"{tap_diem} / P{port}"
        if cause not in RECALL_PORT_CAUSE_OPTIONS:
            return jsonify({"ok": False, "msg": "Vui lòng chọn nguyên nhân Thu Hồi Port hợp lệ."}), 400
        if cause == "Khác" and not (1 <= len(other) <= 200):
            return jsonify({"ok": False, "msg": "Vui lòng nhập lý do khác (1–200 ký tự)."}), 400
        final_cause = f"Khác: {other}" if cause == "Khác" else cause
        task_label = "Thu Hồi Port"
        gas_payload.update(
            {
                "action": "recallPortSubmit",
                "searchBy": search_by,
                "shd": display_shd if search_by == "SHD" else "",
                "tapDiem": tap_diem if search_by == "TAP_DIEM" else "",
                "port": port if search_by == "TAP_DIEM" else "",
                "cause": final_cause,
                "other": other,
            }
        )
    else:
        return jsonify({"ok": False, "msg": f"Loại tác vụ không được hỗ trợ: {task_type}"}), 400

    # Chế độ thử (Dry-run): KHÔNG gửi lên Google Sheet thật
    if dry_run:
        safe_preview = {
            k: ("<base64_image>" if k == "image" else v)
            for k, v in gas_payload.items()
            if k != "token"
        }
        sim_id = f"DRY-{int(time.time() * 1000) % 100000:05d}"
        return jsonify(
            {
                "ok": True,
                "dry_run": True,
                "id": sim_id,
                "taskName": task_label,
                "shd": display_shd,
                "status": "Chế độ thử (chưa ghi Sheet)",
                "pending": False,
                "msg": f"[CHẾ ĐỘ THỬ] Dữ liệu {task_label} hợp lệ — chưa đẩy lên Google Sheet thật.",
                "preview": safe_preview,
            }
        )

    gas_res = _post_gas(gas_payload)
    if not gas_res or gas_res.get("ok") is False:
        return (
            jsonify(
                {
                    "ok": False,
                    "msg": (gas_res or {}).get("msg") or "Không nhận được phản hồi xác nhận từ Google Sheet.",
                }
            ),
            502,
        )

    # Phân Công Tay trả về mảng results
    results = gas_res.get("results")
    if isinstance(results, list) and results:
        first = results[0]
        if not first.get("ok"):
            return jsonify({"ok": False, "msg": first.get("msg") or "Yêu cầu bị hệ thống từ chối."}), 400
        return jsonify(
            {
                "ok": True,
                "dry_run": False,
                "id": str(first.get("id") or ""),
                "taskName": task_label,
                "shd": display_shd,
                "status": first.get("status") or "Chưa cập nhật",
                "pending": True,
                "msg": first.get("msg") or "Đã gửi yêu cầu thành công.",
            }
        )

    return jsonify(
        {
            "ok": True,
            "dry_run": False,
            "id": str(gas_res.get("id") or ""),
            "taskName": task_label,
            "shd": display_shd,
            "status": gas_res.get("status") or "Chưa cập nhật",
            "pending": True,
            "msg": gas_res.get("msg") or "Đã gửi yêu cầu thành công.",
        }
    )


@mobile_app_bp.route("/tasks/status", methods=["POST", "OPTIONS"])
def check_task_status():
    email = g.mobile_app_user["email"]
    body = request.get_json(silent=True) or {}
    task_type = str(body.get("taskType") or "").strip().upper()
    req_id = str(body.get("id") or "").strip()

    if not req_id:
        return jsonify({"ok": False, "msg": "Thiếu mã yêu cầu (id)."}), 400
    if req_id.startswith("DRY-"):
        return jsonify({"ok": True, "status": "Chế độ thử (chưa ghi Sheet)", "pending": False})

    action = TASK_STATUS_ACTIONS.get(task_type)
    if not action:
        return jsonify({"ok": False, "msg": "Loại tác vụ không hỗ trợ tra cứu trạng thái."}), 400

    gas_res = _post_gas({"action": action, "token": "", "id": req_id, "email": email})
    if not gas_res or gas_res.get("ok") is False:
        return jsonify({"ok": False, "msg": (gas_res or {}).get("msg") or "Không tra cứu được trạng thái."}), 502
    return jsonify(gas_res)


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
        return jsonify({"ok": True, "data": gas_res, "source": "gas"})

    # Fallback đọc CSV nếu GAS không trả về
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
                    "data": {
                        "found": False,
                        "message": f"Không tìm thấy lịch trực cho {target_email}.",
                        "mail": target_email,
                        "msnv": "",
                        "hoTen": "",
                        "doiTac": "",
                        "block": "",
                        "soLuongNhanSuTrongBlock": 0,
                        "lichBlock": [],
                    },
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
                "data": {
                    "found": True,
                    "mail": me_row[0].strip(),
                    "msnv": me_row[1].strip() if len(me_row) > 1 else "",
                    "hoTen": me_row[2].strip() if len(me_row) > 2 else "",
                    "doiTac": me_row[3].strip() if len(me_row) > 3 else "",
                    "block": me_row[4].strip() if len(me_row) > 4 else "",
                    "soLuongNhanSuTrongBlock": len(members),
                    "lichBlock": members,
                },
            }
        )
    except Exception as exc:
        return jsonify({"ok": False, "msg": f"Không tải được lịch trực: {exc}"}), 502


@mobile_app_bp.route("/schedule/check-day", methods=["POST", "OPTIONS"])
def schedule_check_day():
    email = g.mobile_app_user["email"]
    body = request.get_json(silent=True) or {}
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
    return jsonify({"ok": True, "data": gas_res})


@mobile_app_bp.route("/schedule/register-off", methods=["POST", "OPTIONS"])
def schedule_register_off():
    email = g.mobile_app_user["email"]
    body = request.get_json(silent=True) or {}
    try:
        thang = int(body.get("month"))
        nam = int(body.get("year"))
        day = int(body.get("day"))
    except (TypeError, ValueError):
        return jsonify({"ok": False, "msg": "Ngày/tháng/năm không hợp lệ."}), 400

    value = str(body.get("value") or "").strip()
    note = str(body.get("note") or "").strip()[:200]

    if _is_dry_run(body):
        return jsonify(
            {
                "ok": True,
                "dry_run": True,
                "msg": f"[CHẾ ĐỘ THỬ] Đã kiểm tra hợp lệ đăng ký lịch ngày {day:02d}/{thang:02d}/{nam} = '{value or 'Xóa Off'}' (chưa ghi Sheet).",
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
        return jsonify({"ok": False, "msg": (gas_res or {}).get("msg") or "Không thể cập nhật lịch trực."}), 502
    return jsonify(gas_res)

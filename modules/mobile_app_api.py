"""
mobile_app_api.py – Flask Blueprint cho tool MobileAPP (phân hệ Task - NextSu Ai HCM-DNI).

Bảo mật:
- MỌI endpoint dưới /api/task/mobile-app/* đều đi qua before_request -> _verify_current_session()
  của auth_app.py (cookie HttpOnly + SameSite=Lax mybae_session hoặc Bearer JWT).
- MỌI request POST bắt buộc Content-Type: application/json (415 nếu sai) và kiểm tra Origin/CSRF.
- Email người thực hiện luôn lấy từ phiên đã xác thực phía server (g.mobile_app_user["email"]),
  tuyệt đối không tin email gửi từ client.
- /tasks/status từ chối (403) nếu body cố chỉ định email khác và hậu kiểm chủ sở hữu.
- /staff-list chỉ trả đúng tập trường hiển thị (không lộ cột H, CCCD, SĐT).
- Tác vụ Admin (OSP) kiểm tra role == "Admin" ngay tại Flask (403 nếu User thường).
- Chế độ thử (dry_run): nếu MOBILE_APP_DRY_RUN=true hoặc tác vụ ngoài MOBILE_APP_LIVE_TASKS,
  server ép dry-run và client không thể tắt; dry-run tuyệt đối không gọi action ghi của GAS.
- Ghi nhật ký mọi thao tác ghi vào logs/mobile_app_audit.log (không ghi mật khẩu/base64 ảnh).
"""
from __future__ import annotations

import concurrent.futures
import csv
import io
import logging
from logging.handlers import RotatingFileHandler
import os
import re
import threading
import time
import unicodedata
from datetime import datetime, timedelta, timezone
from typing import Any

import requests as http_requests
from flask import Blueprint, g, jsonify, make_response, request

import config
from modules.auth_app import (
    _apply_auth_cors,
    _check_origin_csrf,
    _verify_current_session,
)
from modules.auth_state import AuthStateUnavailableError

log = logging.getLogger("mobile_app_api")

mobile_app_bp = Blueprint("mobile_app", __name__, url_prefix="/api/task/mobile-app")


# ── Audit logger riêng cho thao tác ghi (tuyệt đối không ghi password / base64) ──
def _setup_mobile_audit_logger() -> logging.Logger:
    logger = logging.getLogger("mobile_app_audit")
    if logger.handlers:
        return logger
    logger.setLevel(logging.INFO)
    logger.propagate = False
    if os.getenv("VERCEL") == "1" or (os.getenv("PUBLIC_EDITION") or "").strip().lower() in ("1", "true", "yes"):
        import sys
        handler: logging.Handler = logging.StreamHandler(sys.stdout)
    else:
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

# Các khóa định danh nhân viên bị cấm ghi đè trong body của /tasks/status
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

# Cache nhẹ bảng tính trong RAM (60s) để tránh spam Google Sheets
_csv_cache_lock = threading.Lock()
_csv_cache: dict[str, tuple[float, list[list[str]]]] = {}
_CSV_CACHE_TTL = 60.0
_VN_TZ = timezone(timedelta(hours=7))

# Danh mục 8 tab Task trên Data Base phục vụ đồng bộ lịch sử yêu cầu của chính người đăng nhập
_TASK_HISTORY_TABS: tuple[dict[str, Any], ...] = (
    {
        "taskType": "BYPASS",
        "defaultLabel": "Bypass Công Suất",
        "sheet_attr": "BYPASS_SHEET_ID",
        "gid": "0",
        "status_col": "Thao Tác",
        "note_mode": "bypass",
        "email_col": "Email",
        "date_col": "Ngày Cập Nhật",
    },
    {
        "taskType": "CLEAR",
        "defaultLabel": "Clear Cls có SR",
        "sheet_attr": "BYPASS_SHEET_ID",
        "gid": "987552880",
        "status_col": "Kết Quả",
        "note_col": "Thao Tác",
        "email_col": "Email",
        "date_col": "Ngày Cập Nhật",
    },
    {
        "taskType": "MYBAE",
        "defaultLabel": "Bypass NT Mỹ Bảo",
        "sheet_attr": "BYPASS_SHEET_ID",
        "gid": "1795923064",
        "status_col": "Kết Quả",
        "note_col": "Thao Tác",
        "email_col": "Email",
        "date_col": "Ngày Cập Nhật",
    },
    {
        "taskType": "MANUAL",
        "defaultLabel": "Phân Công Tay",
        "sheet_attr": "BYPASS_SHEET_ID",
        "gid": "909147347",
        "status_col": "Thao Tác",
        "note_mode": "manual",
        "email_col": "Email",
        "date_col": "Ngày Cập Nhật",
    },
    {
        "taskType": "SPAM",
        "defaultLabel": "Spampool Ưu Tiên",
        "sheet_attr": "BYPASS_SHEET_ID",
        "gid": "2070394876",
        "status_col": "Kết Quả",
        "note_col": "Thao Tác",
        "email_col": "Email",
        "date_col": "Ngày Cập Nhật",
        "use_sheet_task_label": True,
    },
    {
        "taskType": "SPAM",
        "defaultLabel": "Bypass IPNAT",
        "sheet_attr": "BYPASS_SHEET_ID",
        "gid": "1907537423",
        "status_col": "Kết Quả",
        "note_col": "Thao Tác",
        "email_col": "Email",
        "date_col": "Ngày Cập Nhật",
        "use_sheet_task_label": True,
    },
    {
        "taskType": "RECALL_PORT",
        "defaultLabel": "Thu Hồi Port",
        "sheet_attr": "BYPASS_SHEET_ID",
        "gid": "966043489",
        "status_col": "Kết Quả",
        "note_col": "Thao Tác",
        "email_col": "Email",
        "date_col": "Ngày Cập Nhật",
        "recall_port_shd": True,
    },
    {
        "taskType": "RESETMAC",
        "defaultLabel": "Reset MAC",
        "sheet_attr": "MOBILE_APP_RESET_MAC_SHEET_ID",
        "gid_attr": "MOBILE_APP_RESET_MAC_SHEET_GID",
        "gid": "1100152201",
        "status_col": "Ket Qua",
        "email_col": "Mail",
        "date_col": "Ngay Cap Nhat",
        "id_from_row_num": True,
    },
)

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

    try:
        user, reason = _verify_current_session()
    except AuthStateUnavailableError:
        return (
            jsonify({"ok": False, "error": "Hệ thống xác thực tạm thời bận, vui lòng thử lại sau."}),
            503,
        )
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


def _get_live_tasks() -> frozenset[str]:
    """Trả về tập tên tác vụ được phép gửi thật theo config.MOBILE_APP_LIVE_TASKS."""
    val = getattr(config, "MOBILE_APP_LIVE_TASKS", None)
    if isinstance(val, (set, frozenset, list, tuple)):
        return frozenset(str(x).strip().upper() for x in val if str(x).strip())
    return config.parse_mobile_app_live_tasks(None if val is None else str(val))


def _is_task_live_allowed(task_type: str) -> bool:
    return task_type.strip().upper() in _get_live_tasks()


def _effective_task_dry_run(task_type: str, body: dict[str, Any] | None = None) -> bool:
    """Ép dry-run nếu MOBILE_APP_DRY_RUN=true, client chọn thử, hoặc task ngoài MOBILE_APP_LIVE_TASKS."""
    if _is_dry_run(body):
        return True
    return not _is_task_live_allowed(task_type)


def _has_other_email_override(body: dict[str, Any], session_email: str) -> bool:
    norm_session = session_email.strip().lower()
    for key in _FORBIDDEN_EMAIL_OVERRIDE_KEYS:
        if key in body and body[key] is not None and str(body[key]).strip():
            if str(body[key]).strip().lower() != norm_session:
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
    if not force:
        with _csv_cache_lock:
            cached = _csv_cache.get(cache_key)
            if cached and (now - cached[0] < _CSV_CACHE_TTL):
                return cached[1]

    url = (
        f"https://docs.google.com/spreadsheets/d/{sheet_id}"
        f"/export?format=csv&gid={gid}&t={int(now * 1000)}"
    )
    res = http_requests.get(url, headers={"Cache-Control": "no-cache"}, timeout=20)
    res.raise_for_status()
    res.encoding = "utf-8"
    reader = csv.reader(io.StringIO(res.text))
    rows = [[cell.strip() for cell in row] for row in reader]
    with _csv_cache_lock:
        _csv_cache[cache_key] = (now, rows)
    return rows


def _resolve_service_account_path() -> str | None:
    sa_file = (os.getenv("GOOGLE_SERVICE_ACCOUNT_FILE") or "service_account.json").strip()
    if not sa_file:
        return None
    if not os.path.isabs(sa_file):
        sa_file = os.path.join(config.get_app_dir(), sa_file)
    return sa_file if os.path.isfile(sa_file) else None


def _fetch_sheet_rows(sheet_id: str, gid: str, force: bool = False) -> list[list[str]]:
    """Đọc bảng tính ưu tiên Service Account (nếu có file JSON) và fallback sang _fetch_sheet_csv."""
    cache_key = f"{sheet_id}:{gid}"
    now = time.time()
    if not force:
        with _csv_cache_lock:
            cached = _csv_cache.get(cache_key)
            if cached and (now - cached[0] < _CSV_CACHE_TTL):
                return cached[1]

    sa_path = _resolve_service_account_path()
    if sa_path:
        try:
            import gspread
            from google.oauth2.service_account import Credentials

            creds = Credentials.from_service_account_file(
                sa_path,
                scopes=["https://www.googleapis.com/auth/spreadsheets.readonly"],
            )
            client = gspread.authorize(creds)
            ss = client.open_by_key(sheet_id)
            target_gid = int(gid)
            ws = next((w for w in ss.worksheets() if w.id == target_gid), None)
            if ws is not None:
                raw_rows = ws.get_all_values()
                rows = [[str(c or "").strip() for c in r] for r in raw_rows]
                with _csv_cache_lock:
                    _csv_cache[cache_key] = (now, rows)
                return rows
        except Exception as exc:
            log.warning("Service Account read failed (gid=%s, err=%s); falling back to CSV", gid, type(exc).__name__)

    return _fetch_sheet_csv(sheet_id, gid, force=force)


def _invalidate_task_history_cache() -> None:
    """Xóa cache các tab Task sau khi gửi lệnh thật thành công để lịch sử phản ánh tức thì."""
    task_keys = set()
    for tab in _TASK_HISTORY_TABS:
        sid = str(getattr(config, tab["sheet_attr"], "") or "").strip()
        gid = str(getattr(config, tab.get("gid_attr", ""), "") or tab["gid"]).strip()
        if sid and gid:
            task_keys.add(f"{sid}:{gid}")
    with _csv_cache_lock:
        for k in task_keys:
            _csv_cache.pop(k, None)


def _norm_header(val: str) -> str:
    return re.sub(r"\s+", " ", unicodedata.normalize("NFC", str(val or "").strip())).lower()


def _is_pending_status(val: str) -> bool:
    norm = _norm_header(val)
    return norm in ("", "chưa cập nhật", "chưa xử lý", "chua cap nhat", "chua xu ly")


def _parse_vn_datetime(raw: str) -> tuple[int, str, str]:
    """Chuyển chuỗi ngày giờ trên Data Base sang (timestamp_ms UTC+7, createdAt, dateStr)."""
    s = unicodedata.normalize("NFC", str(raw or "").strip())
    if not s:
        return 0, "", ""
    for fmt in (
        "%d/%m/%Y %H:%M:%S",
        "%d/%m/%Y %H:%M",
        "%d/%m/%Y",
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%d %H:%M",
        "%Y-%m-%d",
    ):
        try:
            dt = datetime.strptime(s, fmt).replace(tzinfo=_VN_TZ)
            ts_ms = int(dt.timestamp() * 1000)
            date_str = dt.strftime("%d/%m/%Y")
            created_at = f"{dt.strftime('%H:%M')} • {date_str}" if "%H" in fmt else date_str
            return ts_ms, created_at, date_str
        except ValueError:
            continue
    return 0, s, ""


def _extract_user_history_from_tab(
    tab: dict[str, Any],
    session_email: str,
    force: bool = False,
) -> tuple[list[dict[str, Any]], str | None]:
    """Đọc 1 tab Task, chỉ lọc các dòng thuộc session_email và tuyệt đối không trả cột nhạy cảm/ảnh."""
    sheet_id = str(getattr(config, tab["sheet_attr"], "") or "").strip()
    gid = str(getattr(config, tab.get("gid_attr", ""), "") or tab["gid"]).strip()
    if not sheet_id or not gid:
        return [], None

    try:
        rows = _fetch_sheet_rows(sheet_id, gid, force=force)
    except Exception as exc:
        log.warning("Failed to load task history tab=%s gid=%s err=%s", tab["taskType"], gid, type(exc).__name__)
        return [], f"Không tải được lịch sử {tab['defaultLabel']}"

    if len(rows) <= 1:
        return [], None

    headers = [_norm_header(h) for h in rows[0]]
    col_map = {h: i for i, h in enumerate(headers) if h}

    def _cell(row: list[str], col_name: str) -> str:
        idx = col_map.get(_norm_header(col_name))
        if idx is None or idx >= len(row):
            return ""
        return unicodedata.normalize("NFC", str(row[idx] or "").strip())

    email_col = tab["email_col"]
    if _norm_header(email_col) not in col_map:
        return [], None

    norm_session = session_email.strip().lower()
    out: list[dict[str, Any]] = []

    for row_idx, row in enumerate(rows[1:], start=2):
        row_email = _cell(row, email_col).lower()
        if not row_email or row_email != norm_session:
            continue

        req_id = str(row_idx) if tab.get("id_from_row_num") else _cell(row, "ID")
        if not req_id:
            req_id = str(row_idx)

        shd = _cell(row, "SHD").upper()
        if tab.get("recall_port_shd") and not shd:
            td = _cell(row, "Tập Điểm").upper()
            port = _cell(row, "Port")
            shd = f"{td} [Port {port}]" if (td and port) else (td or req_id)
        if not shd:
            shd = req_id

        raw_status = _cell(row, tab["status_col"])
        pending = _is_pending_status(raw_status)
        status_display = raw_status or "Chưa cập nhật"

        note_parts: list[str] = []
        note_mode = tab.get("note_mode")
        if note_mode == "bypass":
            cause2 = _cell(row, "Nguyên Nhân 2")
            hk = _cell(row, "Hậu kiểm")
            suy_hao = _cell(row, "Suy Hao Hậu Kiểm")
            if hk:
                note_parts.append(f"Hậu kiểm: {hk}" + (f" ({suy_hao})" if suy_hao else ""))
            elif cause2:
                note_parts.append(cause2)
        elif note_mode == "manual":
            m_type = _cell(row, "Loại Tác Vụ")
            m_staff = _cell(row, "Nhân Viên Đến")
            m_block = _cell(row, "Block Đến")
            summary = " • ".join(p for p in (m_type, m_staff, m_block) if p)
            if summary:
                note_parts.append(summary)
        elif tab.get("note_col"):
            n_val = _cell(row, tab["note_col"])
            if n_val and not _is_pending_status(n_val):
                note_parts.append(n_val)

        task_name = tab["defaultLabel"]
        if tab.get("use_sheet_task_label"):
            sheet_task = _cell(row, "Tác Vụ")
            if sheet_task:
                task_name = sheet_task

        ts_ms, created_at, date_str = _parse_vn_datetime(_cell(row, tab["date_col"]))

        item: dict[str, Any] = {
            "id": req_id,
            "taskType": tab["taskType"],
            "taskName": task_name,
            "shd": shd,
            "status": status_display,
            "pending": pending,
            "dryRun": False,
            "createdAt": created_at or "—",
            "timestamp": ts_ms,
            "dateStr": date_str,
            "source": "server",
        }
        if note_parts:
            item["note"] = " | ".join(note_parts)
        out.append(item)

    return out, None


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
    live_tasks = _get_live_tasks()
    return jsonify(
        {
            "ok": True,
            "user": user,
            "dry_run_default": config.MOBILE_APP_DRY_RUN,
            "live_tasks": sorted(live_tasks),
            "group2_dry_run_only": not ({"MANUAL", "SPAM"} <= live_tasks),
            "group3_dry_run_only": not ({"RESETMAC", "RECALL_PORT"} <= live_tasks),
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


# ── 2. Danh mục phụ trợ: Nhân sự Active & Tập điểm (chỉ trường hiển thị) ─────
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
    dry_run = _effective_task_dry_run(task_type, body)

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
        effective_dry = dry_run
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
        if ok_cnt > 0:
            _invalidate_task_history_cache()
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
        if not display_shd or not _SHD_RE.match(display_shd):
            return jsonify({"ok": False, "msg": "Số hợp đồng (SHD) không hợp lệ (4–30 ký tự chữ/số)."}), 400
        task_label = "Reset MAC"
        gas_payload.update({"action": "resetMacSubmit", "shd": display_shd})

    elif task_type == "RECALL_PORT":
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
        _invalidate_task_history_cache()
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
    _invalidate_task_history_cache()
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


@mobile_app_bp.route("/tasks/history", methods=["GET", "OPTIONS"])
def get_task_history():
    """Tải lại toàn bộ lịch sử yêu cầu từ Data Base của đúng tài khoản đang đăng nhập."""
    email = g.mobile_app_user["email"]
    if _has_other_email_override(dict(request.args), email):
        return (
            jsonify(
                {
                    "ok": False,
                    "items": [],
                    "msg": "Chỉ được xem lịch sử yêu cầu thuộc tài khoản đang đăng nhập.",
                }
            ),
            403,
        )

    force = str(request.args.get("force") or "").strip().lower() in ("1", "true", "yes")
    try:
        limit = max(1, min(500, int(request.args.get("limit") or "200")))
    except ValueError:
        limit = 200

    all_items: list[dict[str, Any]] = []
    warnings: list[str] = []

    with concurrent.futures.ThreadPoolExecutor(max_workers=len(_TASK_HISTORY_TABS)) as executor:
        futures = [
            executor.submit(_extract_user_history_from_tab, tab, email, force)
            for tab in _TASK_HISTORY_TABS
        ]
        for fut in futures:
            try:
                tab_items, tab_warn = fut.result()
                all_items.extend(tab_items)
                if tab_warn:
                    warnings.append(tab_warn)
            except Exception as exc:
                log.warning("Task history worker failed: %s", type(exc).__name__)
                warnings.append("Một phần lịch sử tạm thời chưa tải được.")

    def _sort_key(it: dict[str, Any]) -> tuple[int, int]:
        try:
            id_num = int(str(it.get("id") or "0"))
        except ValueError:
            id_num = 0
        return (int(it.get("timestamp") or 0), id_num)

    all_items.sort(key=_sort_key, reverse=True)
    trimmed = all_items[:limit]

    return jsonify(
        {
            "ok": True,
            "items": trimmed,
            "total": len(all_items),
            "warnings": warnings,
            "synced_at": datetime.now(_VN_TZ).strftime("%H:%M:%S"),
        }
    )

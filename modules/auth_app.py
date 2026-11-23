"""
auth_app.py – Xác thực người dùng ứng dụng (MYBAE Auto & NextSu Caption)
Đọc/ghi Google Sheet nhân sự qua Service Account, bcrypt (>=12), OTP email,
migrate-on-login cho ô legacy, cookie httpOnly + JWT Bearer (want_token).
"""
from __future__ import annotations

import hashlib
import hmac
import logging
from logging.handlers import RotatingFileHandler
import math
import os
import re
import secrets
import smtplib
import sys
import threading
import time
import unicodedata
from email.message import EmailMessage
from typing import Any
from urllib.parse import urlparse

import bcrypt
import gspread
import jwt
import requests as http_requests
from dotenv import load_dotenv
from flask import Blueprint, g, jsonify, make_response, request
from google.oauth2.service_account import Credentials

def _get_base_dir() -> str:
    if getattr(sys, "frozen", False):
        return os.path.dirname(os.path.abspath(sys.executable))
    return os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _load_env_files() -> None:
    candidates = [
        os.path.join(_get_base_dir(), ".env"),
    ]
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        candidates.append(os.path.join(meipass, ".env"))
    for p in candidates:
        if os.path.isfile(p):
            load_dotenv(dotenv_path=p, override=False)
    load_dotenv(override=False)


_load_env_files()

auth_bp = Blueprint("auth_app", __name__, url_prefix="/api/auth")

# ── Cấu hình từ .env ─────────────────────────────────────────────────────────
ALLOWED_DOMAINS = frozenset({"fpt.net", "fpt.com"})
ALLOWED_ROLES = frozenset({"User", "Admin"})
BCRYPT_PATTERN = re.compile(r"^\$2[aby]\$\d{2}\$")
COOKIE_NAME = "mybae_session"
CACHE_TTL_SEC = 60.0
OTP_TTL_SEC = 300.0
OTP_MAX_ATTEMPTS = 5
OTP_VERIFY_LOCK_SEC = 300.0       # Khóa xác minh OTP tự mở sau 5 phút
OTP_PER_EMAIL_PER_HOUR = 5        # Nới thoáng từ 3 -> 5 lần/giờ/email
LOGIN_MAX_FAILS = 10              # Nới thoáng từ 5 -> 10 lần sai/IP+email
LOGIN_LOCK_SEC = 300.0            # Khóa đăng nhập tự mở sau 5 phút
EMAIL_MAX_FAILS = 30              # Nới thoáng từ 20 -> 30 lần sai/giờ/email
EMAIL_LOCK_WINDOW_SEC = 3600.0
EMAIL_LOCK_SEC = 300.0            # Khóa theo email tự mở sau 5 phút (thay vì 30 phút)
IP_CHECK_LIMIT = 60               # Nới thoáng từ 15 -> 60 lượt/phút/IP cho NAT văn phòng
IP_CHECK_WINDOW_SEC = 60.0
SLIDING_RENEW_RATIO = 0.5         # Gia hạn cookie phiên khi còn dưới 50% thời hạn
KNOWN_IP_TTL_SEC = 30 * 86400.0   # Ghi nhớ IP đăng nhập thành công tối đa 30 ngày (trong RAM)
KNOWN_IP_MAX_PER_EMAIL = 20
MAX_PASSWORD_BYTES = 72
AUTH_DELAY_SEC = 0.35

# Dummy hash (cost 12) dùng để cân bằng thời gian phản hồi khi email không tồn tại
_DUMMY_BCRYPT_HASH = bcrypt.hashpw(b"dummy_timing_balance_secret", bcrypt.gensalt(rounds=12))

# ── Audit logger (file riêng, tuyệt đối không ghi password / OTP / cột H) ────
def _setup_audit_logger() -> logging.Logger:
    logger = logging.getLogger("auth_audit")
    if logger.handlers:
        return logger
    logger.setLevel(logging.INFO)
    logger.propagate = False
    log_dir = os.path.join(_get_base_dir(), "logs")
    os.makedirs(log_dir, exist_ok=True)
    handler = RotatingFileHandler(
        os.path.join(log_dir, "auth_audit.log"),
        maxBytes=2 * 1024 * 1024,
        backupCount=5,
        encoding="utf-8",
    )
    handler.setFormatter(logging.Formatter("%(asctime)s | %(levelname)s | %(message)s"))
    logger.addHandler(handler)
    return logger


_audit_log = _setup_audit_logger()


def _mask_email(email: str) -> str:
    if not email or "@" not in email:
        return "***"
    local, dom = email.split("@", 1)
    prefix = local[:2] if len(local) >= 2 else local[:1]
    return f"{prefix}***@{dom}"


def _audit(event: str, email: str, ip: str, detail: str = "") -> None:
    safe_email = _mask_email(email)
    _audit_log.info("event=%s email=%s ip=%s detail=%s", event, safe_email, ip, detail)


# ── Helpers cấu hình & môi trường ────────────────────────────────────────────
def _env(key: str, default: str = "") -> str:
    return (os.getenv(key) or default).strip()


def _get_secret_key() -> str:
    secret = os.getenv("AUTH_SECRET_KEY") or ""
    if len(secret.encode("utf-8")) < 32:
        _audit_log.error("config_error=AUTH_SECRET_KEY_INVALID")
        raise RuntimeError("AUTH_SECRET_KEY phải được cấu hình tối thiểu 32 byte trong .env")
    return secret


def _allow_legacy_login() -> bool:
    return _env("AUTH_ALLOW_LEGACY_LOGIN", "true").lower() in ("1", "true", "yes")


def _migrate_legacy_on_login() -> bool:
    return _env("AUTH_MIGRATE_LEGACY_ON_LOGIN", "false").lower() in ("1", "true", "yes")


def _get_bcrypt_rounds() -> int:
    try:
        return max(12, int(_env("BCRYPT_ROUNDS", "12")))
    except ValueError:
        return 12


def _get_cors_origins() -> set[str]:
    raw = _env("AUTH_CORS_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173")
    return {o.strip().rstrip("/") for o in raw.split(",") if o.strip() and o.strip() != "*"}


def _trust_proxy_headers() -> bool:
    return _env("AUTH_TRUST_PROXY_HEADERS", "false").lower() in ("1", "true", "yes")


def _get_login_ip_limit() -> int:
    try:
        return max(1, int(_env("AUTH_LOGIN_IP_LIMIT", "120") or "120"))
    except ValueError:
        return 120


def _get_login_ip_window_sec() -> float:
    try:
        return max(1.0, float(_env("AUTH_LOGIN_IP_WINDOW_SEC", "60") or "60"))
    except ValueError:
        return 60.0


def _get_otp_request_ip_limit() -> int:
    try:
        return max(1, int(_env("AUTH_OTP_REQUEST_IP_LIMIT", "20") or "20"))
    except ValueError:
        return 20


def _get_force_refresh_cooldown_sec() -> float:
    try:
        return max(0.0, float(_env("AUTH_FORCE_REFRESH_COOLDOWN_SEC", "15") or "15"))
    except ValueError:
        return 15.0


def _get_session_absolute_sec() -> int:
    """Hạn tuyệt đối tối đa của phiên (mặc định 168 giờ = 7 ngày), không vượt REMEMBER_DAYS."""
    try:
        abs_hours = max(1, int(_env("AUTH_SESSION_ABSOLUTE_HOURS", "168") or "168"))
    except ValueError:
        abs_hours = 168
    try:
        rem_days = max(1, int(_env("REMEMBER_DAYS", "14") or "14"))
    except ValueError:
        rem_days = 14
    return min(abs_hours * 3600, rem_days * 86400)


def _get_client_ip() -> str:
    remote = request.remote_addr or "0.0.0.0"
    if _trust_proxy_headers() and remote in ("127.0.0.1", "::1"):
        cf_ip = (request.headers.get("CF-Connecting-IP") or "").strip()
        if cf_ip:
            return cf_ip
        xff = (request.headers.get("X-Forwarded-For") or "").strip()
        if xff:
            # Lấy phần tử cuối do proxy tin cậy nối thêm, không lấy phần tử đầu do client tự gửi
            parts = [p.strip() for p in xff.split(",") if p.strip()]
            if parts:
                return parts[-1]
    return remote


def _is_https_request() -> bool:
    if request.is_secure:
        return True
    remote = request.remote_addr or ""
    if remote in ("127.0.0.1", "::1"):
        proto = (request.headers.get("X-Forwarded-Proto") or "").strip().lower()
        return proto == "https"
    return False


def _check_origin_csrf() -> bool:
    origin = (request.headers.get("Origin") or "").strip().rstrip("/")
    if not origin:
        referer = (request.headers.get("Referer") or "").strip()
        if not referer:
            # Cho phép non-browser API client (curl / test_client / server-to-server)
            return True
        parsed = urlparse(referer)
        origin = f"{parsed.scheme}://{parsed.netloc}".rstrip("/")

    expected_host = request.host_url.rstrip("/")
    if origin == expected_host:
        return True
    return origin in _get_cors_origins()


# ── Chuẩn hóa & Validate ─────────────────────────────────────────────────────
def normalize_email(raw: Any) -> str:
    return str(raw or "").strip().lower()


def is_valid_company_email(email: str) -> bool:
    if not email or email.count("@") != 1:
        return False
    local, domain = email.split("@", 1)
    if not local or not domain:
        return False
    return domain in ALLOWED_DOMAINS


def validate_password_rules(password: Any) -> tuple[bool, str]:
    if not isinstance(password, str) or not password:
        return False, "Vui lòng nhập mật khẩu"
    if len(password.encode("utf-8")) > MAX_PASSWORD_BYTES:
        return False, "Mật khẩu không được vượt quá 72 byte"
    if len(password) < 8:
        return False, "Mật khẩu phải có tối thiểu 8 ký tự"
    if not re.search(r"[A-Za-z]", password) or not re.search(r"\d", password):
        return False, "Mật khẩu phải bao gồm cả chữ cái và chữ số"
    return True, ""


def _map_branch(raw_region: str) -> str:
    norm = unicodedata.normalize("NFC", (raw_region or "").strip())
    if norm == "07.Hồ Chí Minh":
        return "SG01"
    return norm or "SG01"


def _map_role(raw_role: str) -> str:
    val = (raw_role or "").strip()
    return val if val in ALLOWED_ROLES else "User"


def _is_allowlisted(col_m: str, col_n: str) -> bool:
    m = unicodedata.normalize("NFC", (col_m or "").strip()).lower()
    n = unicodedata.normalize("NFC", (col_n or "").strip()).lower()
    return m == "active" and n == "bình thường"


def _classify_h_cell(val: str) -> str:
    s = (val or "").strip()
    if not s:
        return "empty"
    if BCRYPT_PATTERN.match(s):
        return "hash"
    return "legacy"


def _pwd_version(password_hash: str) -> str:
    return hashlib.sha256(password_hash.encode("utf-8")).hexdigest()[:16]


# ── Khóa theo email, Cache 60s, Rate Limit & OTP Store trong RAM ─────────────
_cache_lock = threading.Lock()
_directory_cache: dict[str, dict[str, Any]] = {}
_cache_loaded_at: float = 0.0
_last_force_refresh_at: float = 0.0

_email_locks_guard = threading.Lock()
_email_locks: dict[str, threading.Lock] = {}

_rate_lock = threading.Lock()
_login_failures: dict[str, list[float]] = {}       # key: f"{ip}|{email}"
_login_locked_until: dict[str, float] = {}
_email_failures: dict[str, list[float]] = {}       # key: email
_email_locked_until: dict[str, float] = {}
_email_warnings: dict[str, dict[str, Any]] = {}    # key: email -> {"until": ts, "fail_count": int, "last_ip": ip}
_known_good_ips: dict[str, dict[str, float]] = {}  # key: email -> {ip: last_ok_ts}
_ip_hits: dict[str, list[float]] = {}              # key: f"{bucket}:{ip}"
_ip_hit_windows: dict[str, float] = {}             # key: f"{bucket}:{ip}" -> window_sec
_last_rate_prune_at: float = 0.0

_otp_lock = threading.Lock()
_otp_store: dict[str, dict[str, Any]] = {}         # key: email
_otp_verify_locked_until: dict[str, float] = {}    # key: email -> monotonic ts
_otp_email_sends: dict[str, list[float]] = {}      # key: email -> timestamps
_otp_global_sends: list[float] = []


def _get_email_lock(email: str) -> threading.Lock:
    with _email_locks_guard:
        lk = _email_locks.get(email)
        if lk is None:
            lk = threading.Lock()
            _email_locks[email] = lk
        return lk


def _prune_ip_hits_locked(now: float, force: bool = False) -> None:
    """Dọn các mốc hết hạn trong _ip_hits để tránh phình bộ nhớ RAM."""
    global _last_rate_prune_at
    if not force and (now - _last_rate_prune_at < 60.0) and len(_ip_hits) < 256:
        return
    _last_rate_prune_at = now
    expired_keys: list[str] = []
    for fk, timestamps in _ip_hits.items():
        win = _ip_hit_windows.get(fk, IP_CHECK_WINDOW_SEC)
        kept = [t for t in timestamps if now - t < win]
        if kept:
            _ip_hits[fk] = kept
        else:
            expired_keys.append(fk)
    for fk in expired_keys:
        _ip_hits.pop(fk, None)
        _ip_hit_windows.pop(fk, None)


def _check_rate_window_ex(bucket: str, key: str, limit: int, window_sec: float) -> tuple[bool, int]:
    now = time.monotonic()
    full_key = f"{bucket}:{key}"
    with _rate_lock:
        _prune_ip_hits_locked(now)
        arr = [t for t in _ip_hits.get(full_key, []) if now - t < window_sec]
        if len(arr) >= limit:
            _ip_hits[full_key] = arr
            _ip_hit_windows[full_key] = window_sec
            retry_after = max(1, int(math.ceil(window_sec - (now - arr[0]))))
            return False, retry_after
        arr.append(now)
        _ip_hits[full_key] = arr
        _ip_hit_windows[full_key] = window_sec
        return True, 0


def _check_rate_window(bucket: str, key: str, limit: int, window_sec: float) -> bool:
    allowed, _ = _check_rate_window_ex(bucket, key, limit, window_sec)
    return allowed


def _rate_limited_response(retry_after: int):
    resp = make_response(
        jsonify({"success": False, "error": "Thao tác quá nhiều lần, vui lòng thử lại sau"}),
        429,
    )
    resp.headers["Retry-After"] = str(max(1, int(retry_after)))
    return resp


def _is_known_good_ip_locked(email: str, ip: str, now: float) -> bool:
    """Kiểm tra IP đã từng đăng nhập thành công cho email này chưa (gọi trong _rate_lock)."""
    if not email or not ip:
        return False
    ip_map = _known_good_ips.get(email)
    if not ip_map:
        return False
    # Dọn IP quá hạn
    expired = [k for k, ts in ip_map.items() if now - ts > KNOWN_IP_TTL_SEC]
    for k in expired:
        ip_map.pop(k, None)
    return ip in ip_map


def _record_known_good_ip(email: str, ip: str) -> None:
    """Ghi nhận IP đã đăng nhập thành công cho email để không bị chặn bởi email-wide flood từ IP lạ."""
    if not email or not ip:
        return
    now = time.monotonic()
    with _rate_lock:
        ip_map = _known_good_ips.setdefault(email, {})
        ip_map[ip] = now
        if len(ip_map) > KNOWN_IP_MAX_PER_EMAIL:
            oldest = min(ip_map.items(), key=lambda kv: kv[1])[0]
            ip_map.pop(oldest, None)


def _is_login_locked(ip: str, email: str) -> bool:
    """Khóa theo cặp (IP, email) là chính.
    Khóa toàn email (EMAIL_MAX_FAILS) KHÔNG chặn người dùng hợp lệ từ IP đã từng đăng nhập thành công.
    """
    now = time.monotonic()
    key = f"{ip}|{email}"
    with _rate_lock:
        until = _login_locked_until.get(key, 0.0)
        if until > now:
            return True
        if until:
            _login_locked_until.pop(key, None)
            _login_failures.pop(key, None)

        if email:
            e_until = _email_locked_until.get(email, 0.0)
            if e_until > now:
                # Nếu là IP quen đã từng đăng nhập thành công -> KHÔNG chặn!
                if _is_known_good_ip_locked(email, ip, now):
                    return False
                return True
            if e_until:
                _email_locked_until.pop(email, None)
                _email_failures.pop(email, None)
                _email_warnings.pop(email, None)
        return False


def _record_login_failure(ip: str, email: str) -> None:
    now = time.monotonic()
    key = f"{ip}|{email}"
    should_warn_audit = False
    fail_count = 0
    with _rate_lock:
        arr = [t for t in _login_failures.get(key, []) if now - t < LOGIN_LOCK_SEC]
        arr.append(now)
        _login_failures[key] = arr
        if len(arr) >= LOGIN_MAX_FAILS:
            _login_locked_until[key] = now + LOGIN_LOCK_SEC

        if email:
            e_arr = [t for t in _email_failures.get(email, []) if now - t < EMAIL_LOCK_WINDOW_SEC]
            e_arr.append(now)
            _email_failures[email] = e_arr
            if len(e_arr) >= EMAIL_MAX_FAILS:
                prev_warn = _email_warnings.get(email)
                _email_locked_until[email] = now + EMAIL_LOCK_SEC
                _email_warnings[email] = {
                    "until": now + EMAIL_LOCK_SEC,
                    "fail_count": len(e_arr),
                    "last_ip": ip,
                }
                fail_count = len(e_arr)
                if not prev_warn or (len(e_arr) == EMAIL_MAX_FAILS) or (len(e_arr) % 10 == 0):
                    should_warn_audit = True

    if should_warn_audit and email:
        _audit("email_attack_warning", email, ip, f"fails_1h={fail_count} known_ip_exempt=true")


def _clear_login_failures(ip: str, email: str) -> None:
    key = f"{ip}|{email}"
    with _rate_lock:
        _login_failures.pop(key, None)
        _login_locked_until.pop(key, None)
        if email:
            # Chỉ xóa lỗi của cặp (ip, email); nếu đang có cảnh báo flood từ IP lạ thì vẫn giữ log/cảnh báo cho Admin
            pass


def admin_unlock_locks(email: str = "", ip: str = "") -> dict[str, int]:
    """Admin mở khóa thủ công các khóa đăng nhập / OTP theo email và/hoặc IP."""
    norm_email = normalize_email(email)
    clean_ip = str(ip or "").strip()
    cleared_login = 0
    cleared_otp = 0
    cleared_ip_hits = 0

    with _rate_lock:
        if norm_email:
            for k in list(_login_locked_until.keys()):
                if k.endswith(f"|{norm_email}"):
                    _login_locked_until.pop(k, None)
                    cleared_login += 1
            for k in list(_login_failures.keys()):
                if k.endswith(f"|{norm_email}"):
                    _login_failures.pop(k, None)
            if _email_locked_until.pop(norm_email, None) is not None:
                cleared_login += 1
            _email_failures.pop(norm_email, None)
            _email_warnings.pop(norm_email, None)

        if clean_ip:
            prefix = f"{clean_ip}|"
            for k in list(_login_locked_until.keys()):
                if k.startswith(prefix):
                    _login_locked_until.pop(k, None)
                    cleared_login += 1
            for k in list(_login_failures.keys()):
                if k.startswith(prefix):
                    _login_failures.pop(k, None)
            for bucket in ("login_ip", "request_otp_ip", "check_email"):
                fk = f"{bucket}:{clean_ip}"
                if _ip_hits.pop(fk, None) is not None:
                    cleared_ip_hits += 1
                _ip_hit_windows.pop(fk, None)

    if norm_email:
        with _otp_lock:
            if _otp_verify_locked_until.pop(norm_email, None) is not None:
                cleared_otp += 1
            _otp_email_sends.pop(norm_email, None)
            _otp_store.pop(norm_email, None)

    return {
        "login_locks": cleared_login,
        "otp_locks": cleared_otp,
        "ip_buckets": cleared_ip_hits,
    }


def _list_active_locks() -> dict[str, list[dict[str, Any]]]:
    now = time.monotonic()
    login_locks: list[dict[str, Any]] = []
    email_locks: list[dict[str, Any]] = []
    email_warnings: list[dict[str, Any]] = []
    otp_locks: list[dict[str, Any]] = []

    with _rate_lock:
        for k, until in list(_login_locked_until.items()):
            if until > now:
                ip_part, _, mail_part = k.partition("|")
                login_locks.append(
                    {
                        "ip": ip_part,
                        "email": mail_part,
                        "remaining_sec": max(1, int(math.ceil(until - now))),
                    }
                )
            else:
                _login_locked_until.pop(k, None)
                _login_failures.pop(k, None)
        for mail, until in list(_email_locked_until.items()):
            if until > now:
                warn = _email_warnings.get(mail) or {}
                entry = {
                    "email": mail,
                    "remaining_sec": max(1, int(math.ceil(until - now))),
                    "fail_count": int(warn.get("fail_count") or len(_email_failures.get(mail, []))),
                    "last_ip": str(warn.get("last_ip") or ""),
                    "known_ip_exempt": True,
                }
                email_locks.append(entry)
                email_warnings.append(entry)
            else:
                _email_locked_until.pop(mail, None)
                _email_failures.pop(mail, None)
                _email_warnings.pop(mail, None)

    with _otp_lock:
        for mail, until in list(_otp_verify_locked_until.items()):
            if until > now:
                otp_locks.append(
                    {
                        "email": mail,
                        "remaining_sec": max(1, int(math.ceil(until - now))),
                    }
                )
            else:
                _otp_verify_locked_until.pop(mail, None)

    return {
        "login_locks": login_locks,
        "email_locks": email_locks,
        "email_warnings": email_warnings,
        "otp_locks": otp_locks,
    }


# ── Tầng truy cập Google Sheet (có thể mock khi test) ────────────────────────
class _GoogleSheetAdapter:
    """Đọc chỉ các cột B, E, F, H, K, M, N, AD và đọc/ghi từng ô H{row}."""

    SCOPES = ["https://www.googleapis.com/auth/spreadsheets"]

    def _get_worksheet(self):
        sheet_id = _env("SHEET_ID")
        gid_str = _env("SHEET_GID", "32204814")
        sa_file = _env("GOOGLE_SERVICE_ACCOUNT_FILE", "service_account.json")
        if not sheet_id:
            raise RuntimeError("Thiếu biến môi trường SHEET_ID")
        if not os.path.isabs(sa_file):
            sa_file = os.path.join(_get_base_dir(), sa_file)
        if not os.path.exists(sa_file):
            raise RuntimeError("Không tìm thấy file Service Account JSON")

        creds = Credentials.from_service_account_file(sa_file, scopes=self.SCOPES)
        client = gspread.authorize(creds)
        spreadsheet = client.open_by_key(sheet_id)
        gid = int(gid_str)
        for ws in spreadsheet.worksheets():
            if ws.id == gid:
                return ws
        raise RuntimeError(f"Không tìm thấy worksheet GID={gid}")

    def fetch_columns(self) -> dict[str, list[str]]:
        ws = self._get_worksheet()
        ranges = ["B:B", "E:E", "F:F", "H:H", "K:K", "M:M", "N:N", "AD:AD"]
        res = ws.batch_get(ranges, value_render_option="FORMATTED_VALUE")
        keys = ["B", "E", "F", "H", "K", "M", "N", "AD"]
        out: dict[str, list[str]] = {}
        for idx, k in enumerate(keys):
            col_vals = res[idx] if idx < len(res) else []
            out[k] = [str(row[0]) if row and row[0] is not None else "" for row in col_vals]
        return out

    def read_h_cell(self, row_index: int) -> str:
        ws = self._get_worksheet()
        res = ws.get(f"H{row_index}", value_render_option="FORMATTED_VALUE")
        val = res[0][0] if res and res[0] else ""
        return str(val) if val is not None else ""

    def write_h_cell(self, row_index: int, new_hash: str) -> None:
        ws = self._get_worksheet()
        ws.update(f"H{row_index}", [[new_hash]], value_input_option="RAW")


class _AppsScriptAdapter:
    """Đọc/ghi cột B,E,F,H,K,M,N,AD qua Google Apps Script Web App webhook."""

    def _call(self, payload: dict[str, Any], retries: int = 3) -> dict[str, Any]:
        url = _env("SHEET_WEBHOOK_URL")
        secret = os.getenv("SHEET_WEBHOOK_SECRET") or ""
        if not url or not secret:
            raise RuntimeError("Thiếu SHEET_WEBHOOK_URL hoặc SHEET_WEBHOOK_SECRET trong .env")
        body = {
            **payload,
            "secret": secret,
            "gid": int(_env("SHEET_GID", "32204814") or "32204814"),
        }
        attempts = max(1, int(retries))
        last_exc: Exception | None = None
        for attempt in range(attempts):
            try:
                r = http_requests.post(url, json=body, timeout=25)
                if r.status_code != 200:
                    raise RuntimeError(f"Webhook HTTP {r.status_code}")
                data = r.json()
                if not data.get("success"):
                    raise RuntimeError(data.get("error") or "Webhook error")
                return data
            except Exception as exc:
                last_exc = exc
                if attempt < attempts - 1:
                    time.sleep(0.8 * (attempt + 1))
        raise last_exc or RuntimeError("Webhook call failed")

    def fetch_columns(self) -> dict[str, list[str]]:
        data = self._call({"action": "fetch_columns"}, retries=3)
        cols = data.get("columns") or {}
        return {
            k: [str(v) if v is not None else "" for v in (cols.get(k) or [])]
            for k in ("B", "E", "F", "H", "K", "M", "N", "AD")
        }

    def read_h_cell(self, row_index: int) -> str:
        data = self._call({"action": "read_h", "row": row_index}, retries=3)
        val = data.get("value")
        return str(val) if val is not None else ""

    def write_h_cell(self, row_index: int, new_hash: str) -> None:
        # Không retry cho thao tác ghi để tránh ghi lặp khi timeout mạng
        self._call({"action": "write_h", "row": row_index, "value": new_hash}, retries=1)


_sheet_adapter: Any = None


def _active_sheet_adapter():
    if _sheet_adapter is not None:
        return _sheet_adapter
    if _env("SHEET_WEBHOOK_URL"):
        return _AppsScriptAdapter()
    return _GoogleSheetAdapter()


def _build_directory_from_columns(cols: dict[str, list[str]]) -> dict[str, dict[str, Any]]:
    col_k = cols.get("K", [])
    n_rows = len(col_k)

    def _cell(name: str, i: int) -> str:
        arr = cols.get(name, [])
        return (arr[i] if i < len(arr) else "") or ""

    kind_rank = {"empty": 0, "legacy": 1, "hash": 2}
    directory: dict[str, dict[str, Any]] = {}
    for i in range(1, n_rows):  # bỏ dòng tiêu đề (index 0)
        email = normalize_email(_cell("K", i))
        if not is_valid_company_email(email):
            continue
        if not _is_allowlisted(_cell("M", i), _cell("N", i)):
            continue
        h_raw = _cell("H", i)
        h_kind = _classify_h_cell(h_raw)
        row_num = i + 1  # 1-based row trên Google Sheet
        name_val = _cell("E", i).strip() or email.split("@", 1)[0]
        ma_nv_val = _cell("F", i).strip()
        branch_val = _map_branch(_cell("B", i))
        role_val = _map_role(_cell("AD", i))
        pw_hash_val = h_raw.strip() if h_kind == "hash" else None

        existing = directory.get(email)
        if existing is None:
            directory[email] = {
                "row_index": row_num,
                "row_indices": [row_num],
                "name": name_val,
                "ma_nv": ma_nv_val,
                "branch": branch_val,
                "role": role_val,
                "h_kind": h_kind,
                # TUYỆT ĐỐI không lưu giá trị legacy vào cache
                "password_hash": pw_hash_val,
            }
        else:
            existing["row_indices"].append(row_num)
            if not existing.get("ma_nv") and ma_nv_val:
                existing["ma_nv"] = ma_nv_val
            if kind_rank[h_kind] > kind_rank[existing["h_kind"]] or (
                kind_rank[h_kind] == kind_rank[existing["h_kind"]] and h_kind != "empty"
            ):
                existing["row_index"] = row_num
                existing["h_kind"] = h_kind
                existing["password_hash"] = pw_hash_val
    return directory


def _write_h_for_record(rec: dict[str, Any], new_hash: str) -> None:
    adapter = _active_sheet_adapter()
    primary_row = rec["row_index"]
    adapter.write_h_cell(primary_row, new_hash)
    for r_idx in rec.get("row_indices") or []:
        if r_idx != primary_row:
            try:
                adapter.write_h_cell(r_idx, new_hash)
            except Exception as exc:
                _audit_log.warning(
                    "event=secondary_row_write_failed primary_row=%s secondary_row=%s err=%s",
                    primary_row,
                    r_idx,
                    type(exc).__name__,
                )


def get_directory(force_refresh: bool = False) -> dict[str, dict[str, Any]]:
    global _directory_cache, _cache_loaded_at
    now = time.monotonic()
    with _cache_lock:
        if not force_refresh and _directory_cache and (now - _cache_loaded_at < CACHE_TTL_SEC):
            return _directory_cache
    cols = _active_sheet_adapter().fetch_columns()
    fresh = _build_directory_from_columns(cols)
    with _cache_lock:
        _directory_cache = fresh
        _cache_loaded_at = time.monotonic()
    return fresh


def _try_force_refresh_directory() -> tuple[dict[str, dict[str, Any]] | None, bool, int]:
    """
    Làm mới cache directory có cooldown toàn cục (AUTH_FORCE_REFRESH_COOLDOWN_SEC).
    Trả về (directory_or_none, cooldown_blocked, retry_after_sec).
    """
    global _last_force_refresh_at
    cooldown = _get_force_refresh_cooldown_sec()
    now = time.monotonic()
    with _cache_lock:
        if cooldown > 0 and _last_force_refresh_at > 0 and (now - _last_force_refresh_at < cooldown):
            retry_after = max(1, int(math.ceil(cooldown - (now - _last_force_refresh_at))))
            return None, True, retry_after
        _last_force_refresh_at = now
    return get_directory(force_refresh=True), False, 0


def _update_cache_after_hash_write(email: str, new_hash: str) -> None:
    with _cache_lock:
        if email in _directory_cache:
            _directory_cache[email]["h_kind"] = "hash"
            _directory_cache[email]["password_hash"] = new_hash


# ── OTP Email (gửi bất đồng bộ) ──────────────────────────────────────────────
def _hash_otp(email: str, otp: str, salt: str) -> str:
    return hashlib.sha256(f"{email}:{otp}:{salt}".encode("utf-8")).hexdigest()


def _send_otp_smtp(to_email: str, otp_code: str) -> None:
    host = _env("SMTP_HOST", "smtp.gmail.com")
    port = int(_env("SMTP_PORT", "587"))
    user = _env("SMTP_USER")
    password = os.getenv("SMTP_PASS") or ""
    sender = _env("SMTP_FROM") or user
    if not host or not user or not password or not sender:
        raise RuntimeError("Thiếu cấu hình SMTP trong .env")

    msg = EmailMessage()
    msg["Subject"] = "Mã xác nhận tạo mật khẩu - Hệ thống Phân Tích Bảo Trì"
    msg["From"] = sender
    msg["To"] = to_email
    msg.set_content(
        f"Mã xác nhận của bạn là: {otp_code}\n"
        "Mã có hiệu lực trong 5 phút và chỉ dùng một lần.\n"
        "Nếu bạn không yêu cầu thao tác này, vui lòng bỏ qua email."
    )

    with smtplib.SMTP(host, port, timeout=15) as server:
        server.starttls()
        server.login(user, password)
        server.send_message(msg)


def _send_otp_async(to_email: str, otp_code: str, ip: str) -> None:
    def _worker():
        try:
            _send_otp_smtp(to_email, otp_code)
            _audit("otp_sent", to_email, ip, "ok")
        except Exception as exc:
            _audit("otp_send_failed", to_email, ip, type(exc).__name__)

    threading.Thread(target=_worker, daemon=True).start()


def _consume_otp_email_quota(email: str, ip: str) -> bool:
    """Áp dụng cùng giới hạn OTP/giờ cho mọi email (kể cả email không tồn tại)."""
    now = time.monotonic()
    with _otp_lock:
        lock_until = _otp_verify_locked_until.get(email, 0.0)
        if lock_until > now:
            _audit("otp_issue_blocked_locked", email, ip)
            return False
        if lock_until:
            _otp_verify_locked_until.pop(email, None)
        email_sends = [t for t in _otp_email_sends.get(email, []) if now - t < 3600.0]
        if len(email_sends) >= OTP_PER_EMAIL_PER_HOUR:
            _otp_email_sends[email] = email_sends
            _audit("otp_blocked_email_limit", email, ip)
            return False
        email_sends.append(now)
        _otp_email_sends[email] = email_sends
        return True


def _issue_and_send_otp(email: str, ip: str, quota_consumed: bool = False) -> None:
    now = time.monotonic()
    try:
        max_per_hour = max(1, int(_env("OTP_MAX_PER_HOUR", "30")))
    except ValueError:
        max_per_hour = 30

    with _otp_lock:
        if _otp_verify_locked_until.get(email, 0.0) > now:
            _audit("otp_issue_blocked_locked", email, ip)
            return

        # Dọn mốc quá 1 giờ
        _otp_global_sends[:] = [t for t in _otp_global_sends if now - t < 3600.0]
        if len(_otp_global_sends) >= max_per_hour:
            _audit("otp_blocked_global_limit", email, ip)
            return

        if not quota_consumed:
            email_sends = [t for t in _otp_email_sends.get(email, []) if now - t < 3600.0]
            if len(email_sends) >= OTP_PER_EMAIL_PER_HOUR:
                _otp_email_sends[email] = email_sends
                _audit("otp_blocked_email_limit", email, ip)
                return
            email_sends.append(now)
            _otp_email_sends[email] = email_sends

        if not _env("SMTP_USER") or not (os.getenv("SMTP_PASS") or ""):
            _audit("otp_smtp_unconfigured", email, ip)
            return

        otp_code = f"{secrets.randbelow(1_000_000):06d}"
        salt = secrets.token_hex(16)
        _otp_store[email] = {
            "hash": _hash_otp(email, otp_code, salt),
            "salt": salt,
            "expires_at": now + OTP_TTL_SEC,
            "attempts": 0,
        }
        _otp_global_sends.append(now)

    _send_otp_async(email, otp_code, ip)


def _verify_otp(email: str, otp_input: str, ip: str = "") -> tuple[bool, str, bool]:
    """Trả về (ok, error_msg, is_locked)."""
    now = time.monotonic()
    lock_minutes = max(1, int(round(OTP_VERIFY_LOCK_SEC / 60.0)))
    with _otp_lock:
        lock_until = _otp_verify_locked_until.get(email, 0.0)
        if lock_until > now:
            _audit("otp_verify_blocked_locked", email, ip)
            return False, f"Nhập sai OTP quá nhiều lần. Vui lòng thử lại sau {lock_minutes} phút", True
        if lock_until:
            _otp_verify_locked_until.pop(email, None)

    otp_clean = str(otp_input or "").strip()
    if not re.fullmatch(r"\d{6}", otp_clean):
        return False, "Mã OTP phải gồm đúng 6 chữ số", False

    with _otp_lock:
        lock_until = _otp_verify_locked_until.get(email, 0.0)
        if lock_until > now:
            _audit("otp_verify_blocked_locked", email, ip)
            return False, f"Nhập sai OTP quá nhiều lần. Vui lòng thử lại sau {lock_minutes} phút", True
        if lock_until:
            _otp_verify_locked_until.pop(email, None)

        rec = _otp_store.get(email)
        if not rec or rec["expires_at"] < now:
            _otp_store.pop(email, None)
            return False, "Mã OTP không đúng hoặc đã hết hạn", False

        candidate_hash = _hash_otp(email, otp_clean, rec["salt"])
        if hmac.compare_digest(candidate_hash, rec["hash"]):
            _otp_store.pop(email, None)
            _otp_verify_locked_until.pop(email, None)
            return True, "", False

        rec["attempts"] += 1
        if rec["attempts"] >= OTP_MAX_ATTEMPTS:
            _otp_store.pop(email, None)
            _otp_verify_locked_until[email] = now + OTP_VERIFY_LOCK_SEC
            _audit("otp_verify_locked", email, ip, f"lock_sec={int(OTP_VERIFY_LOCK_SEC)}")
            return False, f"Nhập sai OTP quá {OTP_MAX_ATTEMPTS} lần, mã đã bị hủy và tạm khóa xác minh {lock_minutes} phút", True
        return False, "Mã OTP không đúng hoặc đã hết hạn", False


# ── JWT & Session Cookie ─────────────────────────────────────────────────────
def _issue_session_token(
    user_rec: dict[str, Any],
    email: str,
    remember: bool,
    *,
    abs_exp: int | None = None,
) -> tuple[str, int]:
    secret = _get_secret_key()
    hours = int(_env("SESSION_HOURS", "12") or "12")
    days = int(_env("REMEMBER_DAYS", "14") or "14")
    abs_sec = _get_session_absolute_sec()
    ttl_sec = min(days * 86400 if remember else hours * 3600, abs_sec)
    now_ts = int(time.time())
    effective_abs_exp = int(abs_exp) if abs_exp is not None else (now_ts + abs_sec)
    exp_ts = min(now_ts + ttl_sec, effective_abs_exp)
    cookie_max_age = max(1, exp_ts - now_ts)
    pwd_hash = user_rec.get("password_hash") or ""
    payload = {
        "sub": email,
        "name": user_rec["name"],
        "branch": user_rec["branch"],
        "role": user_rec["role"],
        "pwd_version": _pwd_version(pwd_hash) if pwd_hash else "",
        "remember": bool(remember),
        "ttl": int(ttl_sec),
        "abs_exp": effective_abs_exp,
        "iat": now_ts,
        "exp": exp_ts,
    }
    token = jwt.encode(payload, secret, algorithm="HS256")
    return token, cookie_max_age


def _public_user(user_rec: dict[str, Any], email: str) -> dict[str, str]:
    return {
        "email": email,
        "name": user_rec["name"],
        "branch": user_rec["branch"],
        "role": user_rec["role"],
    }


def _attach_session_cookie(resp, token: str, ttl_sec: int) -> None:
    resp.set_cookie(
        COOKIE_NAME,
        token,
        max_age=ttl_sec,
        httponly=True,
        secure=_is_https_request(),
        samesite="Lax",
        path="/",
    )


def _extract_request_token() -> str:
    auth_header = (request.headers.get("Authorization") or "").strip()
    if auth_header.lower().startswith("bearer "):
        return auth_header[7:].strip()
    return (request.cookies.get(COOKIE_NAME) or "").strip()


def _verify_current_session() -> tuple[dict[str, str] | None, str]:
    token = _extract_request_token()
    if not token:
        return None, ""
    try:
        secret = _get_secret_key()
        claims = jwt.decode(token, secret, algorithms=["HS256"])
    except Exception:
        return None, ""

    email = normalize_email(claims.get("sub"))
    if not is_valid_company_email(email):
        return None, ""
    try:
        directory = get_directory()
    except Exception:
        return None, ""

    user_rec = directory.get(email)
    if not user_rec:
        return None, ""

    current_pwd_hash = user_rec.get("password_hash") or ""
    expected_ver = _pwd_version(current_pwd_hash) if current_pwd_hash else ""
    if not hmac.compare_digest(str(claims.get("pwd_version") or ""), expected_ver):
        return None, ""

    now_ts = int(time.time())
    exp_ts = int(claims.get("exp") or 0)
    iat_ts = int(claims.get("iat") or 0)
    abs_exp_ts = int(claims.get("abs_exp") or 0)
    effective_abs_exp = abs_exp_ts if abs_exp_ts > 0 else (iat_ts + _get_session_absolute_sec() if iat_ts > 0 else 0)
    if effective_abs_exp > 0 and now_ts >= effective_abs_exp:
        return None, ""

    # Sliding session: tự động gia hạn cookie phiên khi người dùng đang hoạt động và đã qua 50% thời hạn,
    # nhưng TUYỆT ĐỐI không vượt quá hạn tuyệt đối abs_exp (AUTH_SESSION_ABSOLUTE_HOURS / REMEMBER_DAYS).
    auth_header = (request.headers.get("Authorization") or "").strip()
    using_cookie = not auth_header.lower().startswith("bearer ") and bool(request.cookies.get(COOKIE_NAME))
    if using_cookie:
        ttl_sec = int(claims.get("ttl") or max(0, exp_ts - iat_ts))
        remaining = exp_ts - now_ts
        if ttl_sec > 0 and remaining < int(ttl_sec * SLIDING_RENEW_RATIO) and exp_ts < effective_abs_exp:
            remember = bool(claims.get("remember", ttl_sec >= 86400))
            new_token, new_max_age = _issue_session_token(
                user_rec,
                email,
                remember,
                abs_exp=effective_abs_exp,
            )
            g._auth_sliding_cookie = (new_token, new_max_age)

    return _public_user(user_rec, email), email


def apply_sliding_session_cookie(response):
    """Đính kèm cookie phiên đã gia hạn (nếu _verify_current_session() đánh dấu cần gia hạn)."""
    pending = getattr(g, "_auth_sliding_cookie", None)
    if pending and response.status_code < 400:
        new_token, new_ttl = pending
        _attach_session_cookie(response, new_token, new_ttl)
        g._auth_sliding_cookie = None
    return response


# ── CORS riêng cho Blueprint xác thực ────────────────────────────────────────
@auth_bp.after_request
def _apply_auth_cors(response):
    apply_sliding_session_cookie(response)
    origin = (request.headers.get("Origin") or "").strip().rstrip("/")
    if origin and origin in _get_cors_origins():
        response.headers["Access-Control-Allow-Origin"] = origin
        response.headers["Access-Control-Allow-Credentials"] = "true"
        response.headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization"
        response.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
        response.headers["Vary"] = "Origin"
    return response


# ── Routes ───────────────────────────────────────────────────────────────────
@auth_bp.route("/check_email", methods=["POST", "OPTIONS"])
def check_email():
    if request.method == "OPTIONS":
        return make_response("", 204)
    if not _check_origin_csrf():
        return jsonify({"success": False, "error": "Origin không hợp lệ"}), 403

    ip = _get_client_ip()
    if not _check_rate_window("check_email", ip, IP_CHECK_LIMIT, IP_CHECK_WINDOW_SEC):
        return jsonify({"success": False, "error": "Thao tác quá nhanh, vui lòng thử lại sau"}), 429

    time.sleep(AUTH_DELAY_SEC)
    # Luôn trả cùng một status để không lộ email có tồn tại hay chưa có mật khẩu
    return jsonify({"success": True, "status": "needs_password"}), 200


@auth_bp.route("/request_otp", methods=["POST", "OPTIONS"])
def request_otp():
    if request.method == "OPTIONS":
        return make_response("", 204)
    if not _check_origin_csrf():
        return jsonify({"success": False, "error": "Origin không hợp lệ"}), 403

    ip = _get_client_ip()
    ok_ip, retry_after = _check_rate_window_ex(
        "request_otp_ip", ip, _get_otp_request_ip_limit(), 3600.0
    )
    if not ok_ip:
        _audit("request_otp_ip_limited", "", ip)
        return _rate_limited_response(retry_after)

    data = request.get_json(silent=True) or {}
    email = normalize_email(data.get("email"))
    if is_valid_company_email(email):
        # Áp dụng cùng giới hạn 3 lần/giờ cho cả email không tồn tại để chống dò tài khoản
        if _consume_otp_email_quota(email, ip):
            try:
                directory = get_directory()
                rec = directory.get(email)
                if rec:
                    _issue_and_send_otp(email, ip, quota_consumed=True)
                else:
                    _audit("request_otp_unknown_email", email, ip)
            except Exception as exc:
                _audit("request_otp_error", email, ip, type(exc).__name__)
    elif email:
        _audit("request_otp_invalid_domain", email, ip)

    time.sleep(AUTH_DELAY_SEC)
    return (
        jsonify(
            {
                "success": True,
                "message": "Nếu email hợp lệ, mã OTP 6 số đã được gửi tới hộp thư công ty của bạn.",
            }
        ),
        200,
    )


@auth_bp.route("/setup_password", methods=["POST", "OPTIONS"])
def setup_password():
    if request.method == "OPTIONS":
        return make_response("", 204)
    if not _check_origin_csrf():
        return jsonify({"success": False, "error": "Origin không hợp lệ"}), 403

    ip = _get_client_ip()
    try:
        _get_secret_key()
    except RuntimeError:
        return jsonify({"success": False, "error": "Hệ thống xác thực chưa sẵn sàng"}), 503

    ok_setup_ip, setup_retry = _check_rate_window_ex("setup_ip", ip, IP_CHECK_LIMIT, IP_CHECK_WINDOW_SEC)
    if not ok_setup_ip:
        return _rate_limited_response(setup_retry)

    data = request.get_json(silent=True) or {}
    email = normalize_email(data.get("email"))
    otp = data.get("otp")
    password = data.get("password")
    remember = bool(data.get("remember", False))
    want_token = bool(data.get("want_token", False))

    if not is_valid_company_email(email):
        return jsonify({"success": False, "error": "Email hoặc mật khẩu không đúng"}), 401

    ok_pw, pw_err = validate_password_rules(password)
    if not ok_pw:
        return jsonify({"success": False, "error": pw_err}), 400

    ok_otp, otp_err, otp_locked = _verify_otp(email, otp, ip=ip)
    if not ok_otp:
        _audit("setup_otp_failed", email, ip, "locked" if otp_locked else "")
        return jsonify({"success": False, "error": otp_err}), (429 if otp_locked else 401)

    try:
        directory = get_directory()
    except Exception as exc:
        _audit("sheet_error", email, ip, type(exc).__name__)
        return jsonify({"success": False, "error": "Hệ thống xác thực tạm thời bận, vui lòng thử lại sau"}), 503

    rec = directory.get(email)
    if not rec:
        return jsonify({"success": False, "error": "Email hoặc mật khẩu không đúng"}), 401

    lk = _get_email_lock(email)
    with lk:
        new_hash = bcrypt.hashpw(
            password.encode("utf-8"), bcrypt.gensalt(rounds=_get_bcrypt_rounds())
        ).decode("utf-8")
        try:
            _write_h_for_record(rec, new_hash)
        except Exception as exc:
            _audit("sheet_error", email, ip, type(exc).__name__)
            return jsonify({"success": False, "error": "Hệ thống xác thực tạm thời bận, vui lòng thử lại sau"}), 503

        _update_cache_after_hash_write(email, new_hash)
        rec["password_hash"] = new_hash
        rec["h_kind"] = "hash"

    _record_known_good_ip(email, ip)
    _audit("setup_password_ok", email, ip)
    token, ttl_sec = _issue_session_token(rec, email, remember)
    body: dict[str, Any] = {"success": True, "user": _public_user(rec, email)}
    if want_token:
        body["token"] = token
    resp = make_response(jsonify(body), 200)
    _attach_session_cookie(resp, token, ttl_sec)
    return resp


@auth_bp.route("/login", methods=["POST", "OPTIONS"])
def login():
    if request.method == "OPTIONS":
        return make_response("", 204)
    if not _check_origin_csrf():
        return jsonify({"success": False, "error": "Origin không hợp lệ"}), 403

    ip = _get_client_ip()
    ok_login_ip, login_retry_after = _check_rate_window_ex(
        "login_ip", ip, _get_login_ip_limit(), _get_login_ip_window_sec()
    )
    if not ok_login_ip:
        _audit("login_ip_limited", "", ip)
        return _rate_limited_response(login_retry_after)

    try:
        _get_secret_key()
    except RuntimeError:
        return jsonify({"success": False, "error": "Hệ thống xác thực chưa sẵn sàng"}), 503

    data = request.get_json(silent=True) or {}
    email = normalize_email(data.get("email"))
    password = data.get("password")
    remember = bool(data.get("remember", False))
    want_token = bool(data.get("want_token", False))

    if not isinstance(password, str) or not password:
        return jsonify({"success": False, "error": "Vui lòng nhập mật khẩu"}), 400
    if len(password.encode("utf-8")) > MAX_PASSWORD_BYTES:
        return jsonify({"success": False, "error": "Mật khẩu không được vượt quá 72 byte"}), 400

    if _is_login_locked(ip, email):
        _audit("login_locked", email, ip)
        return jsonify({"success": False, "error": "Đăng nhập sai quá nhiều lần. Vui lòng thử lại sau 5 phút"}), 429

    pw_bytes = password.encode("utf-8")

    if not is_valid_company_email(email):
        bcrypt.checkpw(pw_bytes, _DUMMY_BCRYPT_HASH)
        _record_login_failure(ip, email)
        time.sleep(AUTH_DELAY_SEC)
        _audit("login_invalid_domain", email, ip)
        return jsonify({"success": False, "error": "Email hoặc mật khẩu không đúng"}), 401

    try:
        directory = get_directory()
    except Exception as exc:
        _audit("sheet_error", email, ip, type(exc).__name__)
        return jsonify({"success": False, "error": "Hệ thống xác thực tạm thời bận, vui lòng thử lại sau"}), 503

    rec = directory.get(email)
    if not rec or rec["h_kind"] == "empty":
        try:
            refreshed_dir, cooldown_blocked, cooldown_retry = _try_force_refresh_directory()
            if cooldown_blocked:
                _audit("login_refresh_cooldown", email, ip)
                resp = make_response(
                    jsonify(
                        {
                            "success": False,
                            "error": "Hệ thống đang cập nhật dữ liệu, vui lòng thử lại sau ít giây",
                        }
                    ),
                    503,
                )
                resp.headers["Retry-After"] = str(cooldown_retry)
                return resp
            if refreshed_dir is not None:
                directory = refreshed_dir
                rec = directory.get(email)
        except Exception:
            pass

    if not rec or rec["h_kind"] == "empty":
        bcrypt.checkpw(pw_bytes, _DUMMY_BCRYPT_HASH)
        _record_login_failure(ip, email)
        time.sleep(AUTH_DELAY_SEC)
        _audit("login_failed_unknown_or_empty", email, ip)
        return jsonify({"success": False, "error": "Email hoặc mật khẩu không đúng"}), 401

    if rec["h_kind"] == "legacy" and not _allow_legacy_login():
        bcrypt.checkpw(pw_bytes, _DUMMY_BCRYPT_HASH)
        _record_login_failure(ip, email)
        time.sleep(AUTH_DELAY_SEC)
        _audit("login_legacy_disabled", email, ip)
        return jsonify({"success": False, "error": "Email hoặc mật khẩu không đúng"}), 401

    verified = False
    if rec["h_kind"] == "hash":
        stored_hash = (rec.get("password_hash") or "").strip().encode("utf-8")
        try:
            verified = bcrypt.checkpw(pw_bytes, stored_hash)
        except ValueError:
            verified = False
        if not verified:
            try:
                live_val = _active_sheet_adapter().read_h_cell(rec["row_index"]).strip()
                if _classify_h_cell(live_val) == "hash":
                    verified = bcrypt.checkpw(pw_bytes, live_val.encode("utf-8"))
                    if verified:
                        _update_cache_after_hash_write(email, live_val)
                        rec["password_hash"] = live_val
            except Exception:
                pass
    elif rec["h_kind"] == "legacy":
        lk = _get_email_lock(email)
        with lk:
            try:
                live_val = _active_sheet_adapter().read_h_cell(rec["row_index"])
            except Exception as exc:
                _audit("sheet_error", email, ip, type(exc).__name__)
                return jsonify({"success": False, "error": "Hệ thống xác thực tạm thời bận, vui lòng thử lại sau"}), 503

            live_kind = _classify_h_cell(live_val)
            if live_kind == "hash":
                verified = bcrypt.checkpw(pw_bytes, live_val.strip().encode("utf-8"))
                if verified:
                    _update_cache_after_hash_write(email, live_val.strip())
                    rec["password_hash"] = live_val.strip()
                    rec["h_kind"] = "hash"
            elif live_kind == "legacy":
                verified = hmac.compare_digest(live_val.encode("utf-8"), pw_bytes)
                if verified and _migrate_legacy_on_login():
                    new_hash = bcrypt.hashpw(
                        pw_bytes, bcrypt.gensalt(rounds=_get_bcrypt_rounds())
                    ).decode("utf-8")
                    # Đọc lại ngay trước khi ghi (chống race)
                    try:
                        recheck_val = _active_sheet_adapter().read_h_cell(rec["row_index"])
                        if hmac.compare_digest(recheck_val.encode("utf-8"), live_val.encode("utf-8")):
                            _write_h_for_record(rec, new_hash)
                            _update_cache_after_hash_write(email, new_hash)
                            rec["password_hash"] = new_hash
                            rec["h_kind"] = "hash"
                            _audit("legacy_migrated", email, ip)
                    except Exception as exc:
                        _audit("sheet_error", email, ip, type(exc).__name__)
                        return jsonify({"success": False, "error": "Hệ thống xác thực tạm thời bận, vui lòng thử lại sau"}), 503
                del live_val

    if not verified:
        _record_login_failure(ip, email)
        time.sleep(AUTH_DELAY_SEC)
        _audit("login_failed", email, ip)
        return jsonify({"success": False, "error": "Email hoặc mật khẩu không đúng"}), 401

    _clear_login_failures(ip, email)
    _record_known_good_ip(email, ip)
    _audit("login_ok", email, ip)
    token, ttl_sec = _issue_session_token(rec, email, remember)
    body: dict[str, Any] = {"success": True, "user": _public_user(rec, email)}
    if want_token:
        body["token"] = token
    resp = make_response(jsonify(body), 200)
    _attach_session_cookie(resp, token, ttl_sec)
    return resp


@auth_bp.route("/change_password", methods=["POST", "OPTIONS"])
def change_password():
    if request.method == "OPTIONS":
        return make_response("", 204)
    if not _check_origin_csrf():
        return jsonify({"success": False, "error": "Origin không hợp lệ"}), 403

    ip = _get_client_ip()
    user, email = _verify_current_session()
    if not user or not email:
        return jsonify({"success": False, "error": "Chưa đăng nhập"}), 401

    data = request.get_json(silent=True) or {}
    current_pw = data.get("current_password")
    new_pw = data.get("new_password")

    if not isinstance(current_pw, str) or not current_pw:
        return jsonify({"success": False, "error": "Vui lòng nhập mật khẩu hiện tại"}), 400
    if len(current_pw.encode("utf-8")) > MAX_PASSWORD_BYTES:
        return jsonify({"success": False, "error": "Mật khẩu hiện tại không đúng"}), 401

    ok_new, new_err = validate_password_rules(new_pw)
    if not ok_new:
        return jsonify({"success": False, "error": new_err}), 400

    try:
        directory = get_directory()
    except Exception as exc:
        _audit("sheet_error", email, ip, type(exc).__name__)
        return jsonify({"success": False, "error": "Hệ thống xác thực tạm thời bận, vui lòng thử lại sau"}), 503

    rec = directory.get(email)
    if not rec:
        return jsonify({"success": False, "error": "Chưa đăng nhập"}), 401

    lk = _get_email_lock(email)
    with lk:
        try:
            live_val = _active_sheet_adapter().read_h_cell(rec["row_index"])
        except Exception as exc:
            _audit("sheet_error", email, ip, type(exc).__name__)
            return jsonify({"success": False, "error": "Hệ thống xác thực tạm thời bận, vui lòng thử lại sau"}), 503

        live_kind = _classify_h_cell(live_val)
        cur_bytes = current_pw.encode("utf-8")
        if live_kind == "hash":
            ok_cur = bcrypt.checkpw(cur_bytes, live_val.strip().encode("utf-8"))
        elif live_kind == "legacy":
            ok_cur = hmac.compare_digest(live_val.encode("utf-8"), cur_bytes)
        else:
            ok_cur = False

        if not ok_cur:
            _audit("change_password_failed", email, ip)
            return jsonify({"success": False, "error": "Mật khẩu hiện tại không đúng"}), 401

        new_hash = bcrypt.hashpw(
            new_pw.encode("utf-8"), bcrypt.gensalt(rounds=_get_bcrypt_rounds())
        ).decode("utf-8")

        recheck_val = _active_sheet_adapter().read_h_cell(rec["row_index"])
        if not hmac.compare_digest(recheck_val.encode("utf-8"), live_val.encode("utf-8")):
            return jsonify({"success": False, "error": "Dữ liệu tài khoản vừa thay đổi, vui lòng thử lại"}), 409

        _write_h_for_record(rec, new_hash)
        _update_cache_after_hash_write(email, new_hash)
        rec["password_hash"] = new_hash
        rec["h_kind"] = "hash"
        del live_val

    _audit("change_password_ok", email, ip)
    token, ttl_sec = _issue_session_token(rec, email, False)
    resp = make_response(jsonify({"success": True, "message": "Đổi mật khẩu thành công"}), 200)
    _attach_session_cookie(resp, token, ttl_sec)
    return resp


@auth_bp.route("/logout", methods=["POST", "OPTIONS"])
def logout():
    if request.method == "OPTIONS":
        return make_response("", 204)
    if not _check_origin_csrf():
        return jsonify({"success": False, "error": "Origin không hợp lệ"}), 403

    ip = _get_client_ip()
    _, email = _verify_current_session()
    if email:
        _audit("logout", email, ip)

    resp = make_response(jsonify({"success": True}), 200)
    resp.delete_cookie(COOKIE_NAME, path="/", samesite="Lax")
    return resp


@auth_bp.route("/me", methods=["GET", "OPTIONS"])
def me():
    if request.method == "OPTIONS":
        return make_response("", 204)
    user, _ = _verify_current_session()
    if not user:
        return jsonify({"authenticated": False, "user": None}), 401
    return jsonify({"authenticated": True, "user": user}), 200


@auth_bp.route("/admin/locks", methods=["GET", "OPTIONS"])
def admin_list_locks():
    if request.method == "OPTIONS":
        return make_response("", 204)
    user, _ = _verify_current_session()
    if not user:
        return jsonify({"success": False, "error": "Chưa đăng nhập"}), 401
    if user.get("role") != "Admin":
        return jsonify({"success": False, "error": "Chỉ tài khoản quyền Admin mới được xem danh sách khóa"}), 403
    return jsonify({"success": True, "locks": _list_active_locks()}), 200


@auth_bp.route("/admin/unlock", methods=["POST", "OPTIONS"])
def admin_unlock():
    if request.method == "OPTIONS":
        return make_response("", 204)
    if not _check_origin_csrf():
        return jsonify({"success": False, "error": "Origin không hợp lệ"}), 403
    user, admin_email = _verify_current_session()
    if not user:
        return jsonify({"success": False, "error": "Chưa đăng nhập"}), 401
    if user.get("role") != "Admin":
        return jsonify({"success": False, "error": "Chỉ tài khoản quyền Admin mới được mở khóa thủ công"}), 403

    data = request.get_json(silent=True) or {}
    target_email = normalize_email(data.get("email"))
    target_ip = str(data.get("ip") or "").strip()
    if not target_email and not target_ip:
        return jsonify({"success": False, "error": "Vui lòng nhập email hoặc IP cần mở khóa"}), 400

    cleared = admin_unlock_locks(email=target_email, ip=target_ip)
    _audit(
        "admin_unlock",
        target_email or "-",
        _get_client_ip(),
        f"by={_mask_email(admin_email)} ip={target_ip or '-'} cleared={cleared}",
    )
    return jsonify({"success": True, "cleared": cleared, "message": "Đã mở khóa thành công"}), 200

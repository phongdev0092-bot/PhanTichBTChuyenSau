# ============================================================
#   CAU HINH MYBAE AUTO DASHBOARD / NextSu Ai HCM-DNI
#   Toàn bộ bí mật đọc từ biến môi trường / file .env đặt cạnh app/exe.
#   KHÔNG hardcode mật khẩu, token, hay chuỗi kết nối DB trong file này.
# ============================================================
import os
import sys

from dotenv import load_dotenv


def get_app_dir() -> str:
    """Thư mục chứa .exe (khi đóng gói PyInstaller) hoặc thư mục gốc dự án."""
    if getattr(sys, "frozen", False):
        return os.path.dirname(os.path.abspath(sys.executable))
    return os.path.dirname(os.path.abspath(__file__))


def _load_dotenv_once() -> None:
    env_path = os.path.join(get_app_dir(), ".env")
    if os.path.isfile(env_path):
        load_dotenv(dotenv_path=env_path, override=False)
    load_dotenv(override=False)


_load_dotenv_once()


def _env(key: str, default: str = "") -> str:
    return (os.getenv(key) or default).strip()


# === Tài khoản FPT (đọc từ .env, không có mật khẩu mặc định) ===
EMAIL = _env("FPT_EMAIL")
EMAIL_PASSWORD = _env("FPT_EMAIL_PASSWORD")

# === FPT Inside Account ===
INSIDE_ACCOUNT = _env("INSIDE_ACCOUNT")
INSIDE_PASSWORD = _env("INSIDE_PASSWORD")
INSIDE_FPT_LOGIN_URL = _env("INSIDE_FPT_LOGIN_URL", "http://inside.fpt.net")
INSIDE_FPT_URL = _env("INSIDE_FPT_URL", "http://inside.fpt.net")

# === Google Authenticator TOTP ===
TOTP_SECRET = _env("TOTP_SECRET")

# === URL hệ thống ===
MANAGEMENT_URL = _env("MANAGEMENT_URL", "https://management.mypt.vn")

# === IMAP Mail FPT (đọc OTP tự động) ===
IMAP_SERVER = _env("IMAP_SERVER", "mail.fpt.net")
IMAP_PORT = int(_env("IMAP_PORT", "993") or "993")

# === Google Sheet (Nguồn cũ) ===
SHEET_ID = _env("LEGACY_SHEET_ID", "17QLc9SlfpPPrR-d1R2BkBxA7DmCI5ZCuhmQffP5F6pY")
SHEET_GID = _env("LEGACY_SHEET_GID", "1109348771")

# === Supabase Database ===
SUPABASE_URL = _env("SUPABASE_URL")
SUPABASE_KEY = _env("SUPABASE_KEY")

# === PostgreSQL Database cho Data Bảo Trì ===
DEFAULT_DB_URL = _env("DEFAULT_DB_URL")
BT_DEFAULT_TABLE = _env("BT_DEFAULT_TABLE", "bt")
OTHER_UNIT_DB_URL = _env("OTHER_UNIT_DB_URL")
OTHER_UNIT_POOLER_URL = _env("OTHER_UNIT_POOLER_URL")
REALTIME_PROGRESS_DB_URL = _env("REALTIME_PROGRESS_DB_URL")

# === Flask ===
APP_HOST = _env("APP_HOST", "127.0.0.1")
FLASK_PORT = int(_env("FLASK_PORT", "5000") or "5000")
SECRET_KEY = _env("FLASK_SECRET_KEY") or _env("AUTH_SECRET_KEY")

# === Cache ===
SESSION_FILE = "session.pkl"

# === Google Sheet Bypass (Hậu Kiểm) & Lịch Trực ===
BYPASS_SHEET_ID = _env("BYPASS_SHEET_ID", "1Sw-qSbLzvVdcW4rj7ywEZBEzKI6w5M82EQeYJUpdx7M")
BYPASS_SHEET_GID = _env("BYPASS_SHEET_GID", "0")
BYPASS_WEBHOOK_URL = _env("BYPASS_WEBHOOK_URL")
GIAO_VIEC_SHEET_ID = _env("GIAO_VIEC_SHEET_ID", BYPASS_SHEET_ID)
GIAO_VIEC_GID = _env("GIAO_VIEC_GID", "144919615")
THONG_BAO_GID = _env("THONG_BAO_GID", "1123737105")
LICH_TRUC_SHEET_ID = _env("LICH_TRUC_SHEET_ID", "1qd8O1bqbtHmbPUO_HhZv07YS9c27bo1QMWh4yvmQr2U")
LICH_TRUC_SHEET_GID = _env("LICH_TRUC_SHEET_GID", "0")
LICH_TRUC_WEBHOOK_URL = _env("LICH_TRUC_WEBHOOK_URL")
LICH_TRUC_WEBHOOK_SECRET = _env("LICH_TRUC_WEBHOOK_SECRET")
KPI_DICH_VU_SHEET_ID = _env("KPI_DICH_VU_SHEET_ID", "1Uj4oO7cNIB-ha4FnDmL1_g0ziJXTWmqv_kyUCtTtn9Y")
KPI_DICH_VU_SHEET_GID = _env("KPI_DICH_VU_SHEET_GID", "673112371")

# === MobileAPP (Phân hệ Task — cấu hình backend, không đưa xuống bundle frontend) ===
MOBILE_APP_GAS_URL = _env("MOBILE_APP_GAS_URL")
MOBILE_APP_EMPLOYEE_SHEET_ID = _env(
    "MOBILE_APP_EMPLOYEE_SHEET_ID",
    "17QLc9SlfpPPrR-d1R2BkBxA7DmCI5ZCuhmQffP5F6pY",
)
MOBILE_APP_EMPLOYEE_SHEET_GID = _env("MOBILE_APP_EMPLOYEE_SHEET_GID", "32204814")
MOBILE_APP_TAP_DIEM_SHEET_ID = _env(
    "MOBILE_APP_TAP_DIEM_SHEET_ID",
    "17QLc9SlfpPPrR-d1R2BkBxA7DmCI5ZCuhmQffP5F6pY",
)
MOBILE_APP_TAP_DIEM_SHEET_GID = _env("MOBILE_APP_TAP_DIEM_SHEET_GID", "1396352881")
MOBILE_APP_RESET_MAC_SHEET_ID = _env(
    "MOBILE_APP_RESET_MAC_SHEET_ID",
    "1dXsWnon9myjDlcWM6BRLqDt_pxWBmTYFgb17k7R24vc",
)
MOBILE_APP_RESET_MAC_SHEET_GID = _env("MOBILE_APP_RESET_MAC_SHEET_GID", "1100152201")
MOBILE_APP_DRY_RUN = _env("MOBILE_APP_DRY_RUN", "false").lower() in ("1", "true", "yes")
DEFAULT_MOBILE_APP_LIVE_TASKS = "BYPASS,CLEAR,MYBAE,MANUAL,SPAM,RESETMAC,RECALL_PORT"


def parse_mobile_app_live_tasks(raw: str | None = None) -> frozenset[str]:
    """Đọc danh sách tác vụ được phép gửi thật từ biến môi trường MOBILE_APP_LIVE_TASKS.
    Mặc định bật chạy dữ liệu thật cho toàn bộ 7 tác vụ có GAS (BYPASS, CLEAR, MYBAE,
    MANUAL, SPAM, RESETMAC, RECALL_PORT). Có thể thu hẹp qua .env khi cần bảo trì.
    """
    if raw is None:
        env_val = os.getenv("MOBILE_APP_LIVE_TASKS")
        raw = DEFAULT_MOBILE_APP_LIVE_TASKS if env_val is None else env_val
    return frozenset(item.strip().upper() for item in str(raw).split(",") if item.strip())


MOBILE_APP_LIVE_TASKS: frozenset[str] = parse_mobile_app_live_tasks()
MOBILE_APP_MAX_IMAGE_CHARS = int(_env("MOBILE_APP_MAX_IMAGE_CHARS", "2800000") or "2800000")

# Các biến môi trường bắt buộc khi khởi động server
REQUIRED_STARTUP_ENV_VARS: tuple[str, ...] = (
    "AUTH_SECRET_KEY",
    "DEFAULT_DB_URL",
    "SUPABASE_URL",
    "SUPABASE_KEY",
)


def find_missing_required_env(required: tuple[str, ...] = REQUIRED_STARTUP_ENV_VARS) -> list[str]:
    """Trả về danh sách TÊN các biến môi trường bắt buộc đang thiếu (không trả giá trị)."""
    keys = list(required)
    is_dry_run = (os.getenv("MOBILE_APP_DRY_RUN") or "false").strip().lower() in ("1", "true", "yes")
    if not is_dry_run and "MOBILE_APP_GAS_URL" not in keys:
        keys.append("MOBILE_APP_GAS_URL")
    return [name for name in keys if not (os.getenv(name) or "").strip()]


def validate_required_env(required: tuple[str, ...] = REQUIRED_STARTUP_ENV_VARS) -> None:
    """Kiểm tra biến môi trường bắt buộc khi khởi động; in rõ TÊN biến thiếu và dừng."""
    missing = find_missing_required_env(required)
    if missing:
        env_path = os.path.join(get_app_dir(), ".env")
        print("=" * 64, file=sys.stderr)
        print("[LỖI CẤU HÌNH] Thiếu các biến môi trường bắt buộc:", file=sys.stderr)
        for var_name in missing:
            print(f"  - {var_name}", file=sys.stderr)
        print(f"Vui lòng bổ sung vào file .env tại: {env_path}", file=sys.stderr)
        print("(Xem danh sách đầy đủ trong file .env.example)", file=sys.stderr)
        print("=" * 64, file=sys.stderr)
        sys.exit(1)

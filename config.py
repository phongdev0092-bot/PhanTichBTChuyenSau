# ============================================================
#   CAU HINH MYBAE AUTO DASHBOARD
# ============================================================
import os
import sys


def get_app_dir() -> str:
    """Thư mục chứa .exe (khi đóng gói PyInstaller) hoặc thư mục gốc dự án."""
    if getattr(sys, "frozen", False):
        return os.path.dirname(os.path.abspath(sys.executable))
    return os.path.dirname(os.path.abspath(__file__))

# === Tai khoan FPT ===
EMAIL = 'phuongnam.phongnh5@fpt.net'
EMAIL_PASSWORD = 'Benngo@@20262027'

# === FPT Inside Account ===
INSIDE_ACCOUNT  = 'phuongnam.phongnh5'
INSIDE_PASSWORD = 'Benngo@@2026'
INSIDE_FPT_LOGIN_URL = 'http://inside.fpt.net'
INSIDE_FPT_URL       = 'http://inside.fpt.net'

# === Google Authenticator TOTP (sẽ cập nhật sau khi scan QR) ===
# Đặt secret key Base32 nhận được từ QR code vào đây
TOTP_SECRET = 'J5MBXLD2IZJSJWADQU'  # FPT Inside TOTP - Phuongnam.phongnh5

# === URL he thong ===
MANAGEMENT_URL = 'https://management.mypt.vn'

# === IMAP Mail FPT (doc OTP tu dong) ===
IMAP_SERVER = 'mail.fpt.net'
IMAP_PORT = 993

# === Google Sheet (Nguồn cũ) ===
SHEET_ID = '17QLc9SlfpPPrR-d1R2BkBxA7DmCI5ZCuhmQffP5F6pY'
SHEET_GID = '1109348771'

# === Supabase Database ===
SUPABASE_URL = 'https://zqkithrewcorqyckfdrr.supabase.co'
SUPABASE_KEY = 'sb_publishable_Tgnpn53W9b0dxDSYCkNXOw_jug0G3ML'

# === PostgreSQL Database cho Data Bảo Trì ===
# SG01 (Mặc định): Bảng "bt"
DEFAULT_DB_URL = "postgresql+psycopg2://postgres.pmhyostihrzwzwprdkbs:Benngo@@2027@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres"
BT_DEFAULT_TABLE = "bt"

# Các đơn vị khác: Tự tạo và gán bảng "bt_[donvi]"
OTHER_UNIT_DB_URL = "postgresql://postgres:Benngo@@2026@db.cjpdsvgjwdreclfhclrd.supabase.co:5432/postgres"
OTHER_UNIT_POOLER_URL = "postgresql+psycopg2://postgres.cjpdsvgjwdreclfhclrd:Benngo@@2026@aws-1-ap-northeast-1.pooler.supabase.com:6543/postgres"

# === Flask ===
FLASK_PORT = 5000
SECRET_KEY = 'mybae_auto_2026'

# === Cache ===
SESSION_FILE = 'session.pkl'

# === Google Sheet Bypass (Hậu Kiểm) ===
BYPASS_SHEET_ID = '1Sw-qSbLzvVdcW4rj7ywEZBEzKI6w5M82EQeYJUpdx7M'
BYPASS_SHEET_GID = '0'
BYPASS_WEBHOOK_URL = 'https://script.google.com/macros/s/AKfycbwKy9963Q4QWjFjyz3l8A8XAu15He15dMU63J-GKu36VjkDaOE1wTaFxfCVEzF8PY09pw/exec'

# === MobileAPP (Phân hệ Task — cấu hình backend, không đưa xuống bundle frontend) ===
MOBILE_APP_GAS_URL = os.getenv(
    'MOBILE_APP_GAS_URL',
    'https://script.google.com/macros/s/AKfycbxwC2hCm1KfmPfFlsVQ7dO-x-6eE4lgFVu-JPOeGej12b_5Bxglxa_hVRxY2zcT3ZRk/exec',
).strip()
MOBILE_APP_EMPLOYEE_SHEET_ID = os.getenv(
    'MOBILE_APP_EMPLOYEE_SHEET_ID',
    '17QLc9SlfpPPrR-d1R2BkBxA7DmCI5ZCuhmQffP5F6pY',
).strip()
MOBILE_APP_EMPLOYEE_SHEET_GID = os.getenv('MOBILE_APP_EMPLOYEE_SHEET_GID', '32204814').strip()
MOBILE_APP_SCHEDULE_SHEET_ID = os.getenv(
    'MOBILE_APP_SCHEDULE_SHEET_ID',
    '1qd8O1bqbtHmbPUO_HhZv07YS9c27bo1QMWh4yvmQr2U',
).strip()
MOBILE_APP_SCHEDULE_SHEET_GID = os.getenv('MOBILE_APP_SCHEDULE_SHEET_GID', '0').strip()
MOBILE_APP_TAP_DIEM_SHEET_ID = os.getenv(
    'MOBILE_APP_TAP_DIEM_SHEET_ID',
    '17QLc9SlfpPPrR-d1R2BkBxA7DmCI5ZCuhmQffP5F6pY',
).strip()
MOBILE_APP_TAP_DIEM_SHEET_GID = os.getenv('MOBILE_APP_TAP_DIEM_SHEET_GID', '1396352881').strip()
MOBILE_APP_DRY_RUN = os.getenv('MOBILE_APP_DRY_RUN', 'false').strip().lower() in ('1', 'true', 'yes')
MOBILE_APP_MAX_IMAGE_CHARS = int(os.getenv('MOBILE_APP_MAX_IMAGE_CHARS', '2800000'))

"""
app.py - MYBAE AUTO Dashboard - Flask Server
"""
import hmac
import json
import secrets
import threading
import time
import logging
from datetime import datetime
from flask import Flask, render_template, request, jsonify, Response, stream_with_context, send_file, send_from_directory

import config
from config import APP_HOST, FLASK_PORT, SECRET_KEY
from modules.auth import login, is_logged_in, close_driver, force_kill_driver, submit_manual_otp
from modules.sheet_reader import get_employees, get_contracts, get_team_captains
from modules.supabase_db import (
    fetch_table_summary, fetch_table_data, import_records,
    clear_table_data, update_supabase_key, get_supabase_key, extract_row_fields,
    extract_bao_tri_key, fetch_existing_bao_tri_keys, deduplicate_existing_bao_tri
)
from modules.analyzer import analyze_contract
from modules import inside_fpt
from modules import inside_import
from modules import branch_manager
from modules import captain_manager
from modules import account_manager
from modules.task_coordinator import task_coordinator
import io
import pandas as pd




logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(name)s] %(levelname)s: %(message)s",
    datefmt="%H:%M:%S",
)
log = logging.getLogger("app")

import sys
import os

if getattr(sys, 'frozen', False):
    _base_dir = getattr(sys, '_MEIPASS', os.path.dirname(os.path.abspath(__file__)))
    app = Flask(
        __name__,
        template_folder=os.path.join(_base_dir, 'templates'),
        static_folder=os.path.join(_base_dir, 'static')
    )
else:
    app = Flask(__name__)

app.secret_key = SECRET_KEY

from modules.auth_app import (
    _check_origin_csrf,
    _is_public_edition,
    _verify_current_session,
    apply_sliding_session_cookie,
    auth_bp,
)
from modules.auth_state import AuthStateUnavailableError
from modules.app_meta_api import app_meta_bp
from modules.mobile_app_api import mobile_app_bp
from modules.zalo_alert_api import maybe_autostart_sidecar, zalo_alert_bp
from modules.dashboard_api import dashboard_bp
from modules.auto_center_api import auto_center_bp
from modules.flow_action_api import flow_action_bp
from modules.ton_bao_tri_alert import (
    maybe_autostart_ton_scheduler,
    trigger_th4_after_update,
    trigger_ton_alert_after_import,
)
app.register_blueprint(auth_bp)
app.register_blueprint(mobile_app_bp)
app.register_blueprint(app_meta_bp)
app.register_blueprint(zalo_alert_bp)
app.register_blueprint(dashboard_bp)
app.register_blueprint(auto_center_bp)
app.register_blueprint(flow_action_bp)

_PUBLIC_UNAUTH_API_PATHS = frozenset({
    "/api/auth/check_email",
    "/api/auth/request_otp",
    "/api/auth/setup_password",
    "/api/auth/login",
    "/api/app/version",
})

_PUBLIC_EDITION_ALLOWED_DASHBOARD_GET = frozenset({
    "/api/overview",
    "/api/analytics",
    "/api/analytics/employee_contracts",
    "/api/branches",
})

_ADMIN_ONLY_EXACT_PATHS = frozenset({
    "/api/accounts",
    "/api/accounts/active",
    "/api/accounts/save",
    "/api/accounts/delete",
    "/api/user_config",
    "/api/login",
    "/api/login/submit_otp",
    "/api/login/reset",
    "/api/logout",
})

# Token nội bộ chỉ tồn tại trong bộ nhớ tiến trình và truyền qua WSGI environ_base
# (không bắt đầu bằng HTTP_ nên request HTTP bên ngoài tuyệt đối không thể giả mạo).
_INTERNAL_SCHEDULER_TOKEN = secrets.token_hex(32)
_INTERNAL_SCHEDULER_ENV_KEY = "mybae.internal_scheduler_token"
_INTERNAL_SCHEDULER_ALLOWED_PATHS = frozenset({
    "/api/filter",
    "/api/auto_note/start",
})


def _is_internal_scheduler_request(path: str) -> bool:
    if path not in _INTERNAL_SCHEDULER_ALLOWED_PATHS:
        return False
    tok = request.environ.get(_INTERNAL_SCHEDULER_ENV_KEY)
    if not isinstance(tok, str) or not tok:
        return False
    return hmac.compare_digest(tok, _INTERNAL_SCHEDULER_TOKEN)


def _requires_admin_role(path: str, method: str) -> bool:
    if path.startswith("/api/supabase/"):
        return True
    if path in _ADMIN_ONLY_EXACT_PATHS:
        return True
    return False


def _check_app_write_csrf() -> bool:
    """Cùng quy tắc Origin/Referer với mobile_app_api cho POST/PUT/PATCH/DELETE trên /api/*."""
    auth_header = (request.headers.get("Authorization") or "").strip()
    using_bearer = auth_header.lower().startswith("bearer ")
    origin = (request.headers.get("Origin") or "").strip()
    referer = (request.headers.get("Referer") or "").strip()
    if not using_bearer and not origin and not referer:
        return False
    return _check_origin_csrf()


@app.before_request
def _enforce_api_auth_and_public_edition():
    path = (request.path or "").rstrip("/") or "/"
    if not path.startswith("/api/"):
        return None
    if request.method == "OPTIONS":
        return None

    # Chế độ PUBLIC_EDITION=1: chặn cứng toàn bộ route QA/QS (MYBAE) & quản trị cục bộ ở Backend
    if _is_public_edition():
        allowed_prefix = (
            path.startswith("/api/auth/")
            or path.startswith("/api/task/mobile-app/")
            or path.startswith("/api/flow-action/")
            or path.startswith("/api/app/")
        )
        allowed_dashboard = (
            request.method == "GET" and path in _PUBLIC_EDITION_ALLOWED_DASHBOARD_GET
        )
        if not (allowed_prefix or allowed_dashboard):
            return jsonify({"success": False, "error": "Not found"}), 404

    if path in _PUBLIC_UNAUTH_API_PATHS:
        return None

    if _is_internal_scheduler_request(path):
        return None

    # Các route dưới /api/auth/*, /api/task/mobile-app/*, /api/flow-action/* và /api/mail/zalo/* tự xử lý định dạng phản hồi 401/403 riêng
    if (
        path.startswith("/api/auth/")
        or path.startswith("/api/task/mobile-app/")
        or path.startswith("/api/flow-action/")
        or path.startswith("/api/mail/zalo/")
    ):
        return None

    try:
        user, _ = _verify_current_session()
    except AuthStateUnavailableError:
        return jsonify({"success": False, "error": "Hệ thống xác thực tạm thời bận, vui lòng thử lại sau"}), 503

    if not user:
        return jsonify({"success": False, "error": "Chưa đăng nhập"}), 401

    if request.method in ("POST", "PUT", "PATCH", "DELETE") and not _check_app_write_csrf():
        return jsonify({"success": False, "error": "Yêu cầu bị từ chối do thiếu hoặc sai Origin/Referer (CSRF)."}), 403

    if _requires_admin_role(path, request.method) and user.get("role") != "Admin":
        return jsonify({"success": False, "error": "Chỉ Admin mới có quyền thực hiện thao tác này"}), 403
    return None


@app.after_request
def _renew_cookie_for_app_routes(response):
    return apply_sliding_session_cookie(response)

# Global job state
_job_lock   = threading.Lock()
_job_results   = []
_job_progress  = 0
_job_total     = 0
_job_running   = False
_job_status    = "idle"   # idle | logging_in | running | done | error | cancelled
_job_message   = ""
_job_current_contract = ""
_job_step_msg  = ""
_job_step_num  = 0
_job_percent   = 0
_job_cancel_requested = False
_login_status  = "unknown"
_login_message = ""
_login_step    = ""


# ─────────────────────────────────────────────
#  ROUTES
# ─────────────────────────────────────────────


_FRONTEND_DIST = os.path.join(
    _base_dir if getattr(sys, 'frozen', False) else os.path.dirname(os.path.abspath(__file__)),
    "frontend",
    "dist",
)


@app.route("/")
def index():
    if os.path.exists(os.path.join(_FRONTEND_DIST, "index.html")):
        return send_from_directory(_FRONTEND_DIST, "index.html")
    return render_template("index.legacy.html")


@app.route("/assets/<path:filename>")
def frontend_assets(filename):
    return send_from_directory(os.path.join(_FRONTEND_DIST, "assets"), filename)


@app.route("/legacy")
def legacy_index():
    return render_template("index.legacy.html")


USER_CONFIG_FILE = os.path.join(config.get_app_dir(), "user_config.json")

def load_user_config():
    default_cfg = {
        "mode": "custom",          # "default" | "custom"
        "active_account_id": "",
        "email": "",
        "email_password": "",
        "inside_account": "",
        "inside_password": "",
        "use_inside_otp": True,
        "totp_secret": "",
        "bypass_sheet_id": getattr(config, "BYPASS_SHEET_ID", "1Sw-qSbLzvVdcW4rj7ywEZBEzKI6w5M82EQeYJUpdx7M"),
        "bypass_sheet_gid": getattr(config, "BYPASS_SHEET_GID", "0"),
        "bypass_webhook_url": getattr(config, "BYPASS_WEBHOOK_URL", ""),
        "bypass_auto_enabled": False,
        "bypass_auto_interval": 60
    }
    # Tự động lấy thông tin từ tài khoản active trong account_manager
    try:
        active_acc = account_manager.get_active_account()
        if active_acc:
            default_cfg.update({
                "active_account_id": active_acc.get("id", ""),
                "email": active_acc.get("email", ""),
                "email_password": active_acc.get("email_password", ""),
                "inside_account": active_acc.get("inside_account", ""),
                "inside_password": active_acc.get("inside_password", ""),
                "use_inside_otp": active_acc.get("use_inside_otp", True),
                "totp_secret": active_acc.get("totp_secret", ""),
            })
    except Exception as e:
        log.warning(f"Lỗi nạp active account: {e}")

    if not os.path.exists(USER_CONFIG_FILE):
        return default_cfg
    try:
        with open(USER_CONFIG_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
            for k, v in data.items():
                if k in ("email_password", "inside_password", "totp_secret", "bypass_webhook_url"):
                    s = str(v or "").strip()
                    if not s or s == "***":
                        continue
                default_cfg[k] = v
            return default_cfg
    except Exception as e:
        log.error(f"Lỗi đọc user_config.json: {e}")
        return default_cfg

def save_user_config(cfg_data):
    try:
        with open(USER_CONFIG_FILE, "w", encoding="utf-8") as f:
            json.dump(cfg_data, f, ensure_ascii=False, indent=2)
    except Exception as e:
        log.error(f"Lỗi ghi user_config.json: {e}")


_ACCOUNT_SECRET_FIELDS = (
    "email_password",
    "inside_password",
    "totp_secret",
)


def _mask_account_secrets(acc: dict) -> dict:
    masked = dict(acc or {})
    for field in _ACCOUNT_SECRET_FIELDS:
        val = str(masked.get(field) or "")
        masked[field] = "***" if val else ""
    return masked


def _mask_accounts_list(accs: list) -> list:
    return [_mask_account_secrets(a) for a in (accs or [])]


@app.route("/api/accounts", methods=["GET"])
def api_get_accounts():
    accs = account_manager.load_accounts()
    active = account_manager.get_active_account()
    return jsonify({
        "success": True,
        "accounts": _mask_accounts_list(accs),
        "active_id": active.get("id", "")
    })


@app.route("/api/accounts/active", methods=["POST"])
def api_set_active_account():
    data = request.get_json() or {}
    acc_id = data.get("id")
    ok, msg = account_manager.set_active_account(acc_id)
    if ok:
        acc = account_manager.get_account_by_id(acc_id)
        cfg = load_user_config()
        cfg.update({
            "active_account_id": acc.get("id"),
            "email": acc.get("email"),
            "email_password": acc.get("email_password"),
            "inside_account": acc.get("inside_account"),
            "inside_password": acc.get("inside_password"),
            "use_inside_otp": acc.get("use_inside_otp", True),
            "totp_secret": acc.get("totp_secret", ""),
        })
        save_user_config(cfg)
    return jsonify({"success": ok, "message": msg, "active_id": acc_id})


@app.route("/api/accounts/save", methods=["POST"])
def api_save_account():
    data = dict(request.get_json() or {})
    for field in _ACCOUNT_SECRET_FIELDS:
        if str(data.get(field) or "").strip() == "***":
            data[field] = ""
    ok, msg = account_manager.upsert_account(data)
    if ok:
        if data.get("is_default"):
            account_manager.set_active_account(data.get("id"))
        cfg = load_user_config()
        save_user_config(cfg)
    return jsonify({
        "success": ok,
        "message": msg,
        "saved_id": data.get("id"),
        "accounts": _mask_accounts_list(account_manager.load_accounts()),
    })


@app.route("/api/accounts/delete", methods=["POST"])
def api_delete_account():
    data = request.get_json() or {}
    acc_id = data.get("id")
    ok, msg = account_manager.delete_account(acc_id)
    if ok:
        cfg = load_user_config()
        save_user_config(cfg)
    return jsonify({
        "success": ok,
        "message": msg,
        "saved_id": data.get("id"),
        "accounts": _mask_accounts_list(account_manager.load_accounts()),
    })


_USER_CONFIG_SECRET_FIELDS = (
    "email_password",
    "inside_password",
    "totp_secret",
    "bypass_webhook_url",
)


def _mask_user_config_secrets(cfg: dict) -> dict:
    masked = dict(cfg or {})
    for field in _USER_CONFIG_SECRET_FIELDS:
        val = str(masked.get(field) or "")
        masked[field] = "***" if val else ""
    return masked


@app.route("/api/user_config", methods=["GET", "POST"])
def api_user_config():
    if request.method == "POST":
        data = request.get_json() or {}
        cfg = load_user_config()
        if "mode" in data: cfg["mode"] = data["mode"]
        if "active_account_id" in data: cfg["active_account_id"] = data["active_account_id"].strip()
        if "email" in data: cfg["email"] = data["email"].strip()
        if "email_password" in data and str(data["email_password"]).strip() != "***":
            cfg["email_password"] = data["email_password"].strip()
        if "inside_account" in data: cfg["inside_account"] = data["inside_account"].strip()
        if "inside_password" in data and str(data["inside_password"]).strip() != "***":
            cfg["inside_password"] = data["inside_password"].strip()
        if "use_inside_otp" in data: cfg["use_inside_otp"] = bool(data["use_inside_otp"])
        if "totp_secret" in data and str(data["totp_secret"]).strip() != "***":
            cfg["totp_secret"] = data["totp_secret"].strip()
        if "bypass_sheet_id" in data: cfg["bypass_sheet_id"] = data["bypass_sheet_id"].strip()
        if "bypass_sheet_gid" in data: cfg["bypass_sheet_gid"] = data["bypass_sheet_gid"].strip()
        if "bypass_webhook_url" in data and str(data["bypass_webhook_url"]).strip() != "***":
            cfg["bypass_webhook_url"] = data["bypass_webhook_url"].strip()
        if "bypass_auto_enabled" in data: cfg["bypass_auto_enabled"] = bool(data["bypass_auto_enabled"])
        if "bypass_auto_interval" in data: cfg["bypass_auto_interval"] = int(data["bypass_auto_interval"])
        save_user_config(cfg)

        # Đồng bộ ngược vào tài khoản active trong accounts.json nếu có thay đổi
        if cfg.get("inside_account") or cfg.get("email"):
            active_id = cfg.get("active_account_id") or account_manager.get_active_account().get("id")
            account_manager.upsert_account({
                "id": active_id,
                "email": cfg.get("email"),
                "email_password": cfg.get("email_password"),
                "inside_account": cfg.get("inside_account"),
                "inside_password": cfg.get("inside_password"),
                "use_inside_otp": cfg.get("use_inside_otp", True),
                "totp_secret": cfg.get("totp_secret", ""),
                "is_default": True
            })

        return jsonify({"success": True, "config": _mask_user_config_secrets(cfg)})
    else:
        return jsonify({"success": True, "config": _mask_user_config_secrets(load_user_config())})


@app.route("/api/login", methods=["POST"])
def api_login():
    global _login_status, _login_message, _login_step
    data = request.get_json() or {}
    mode = data.get("mode", "default")
    otp_method = data.get("otp_method", "auto")

    cfg = load_user_config()
    cfg["mode"] = mode
    if mode == "custom":
        if "email" in data and str(data.get("email") or "").strip():
            cfg["email"] = str(data.get("email") or "").strip()
        email_pwd_in = str(data.get("email_password") or "").strip()
        if email_pwd_in and email_pwd_in != "***":
            cfg["email_password"] = email_pwd_in
        if "inside_account" in data and str(data.get("inside_account") or "").strip():
            cfg["inside_account"] = str(data.get("inside_account") or "").strip()
        inside_pwd_in = str(data.get("inside_password") or "").strip()
        if inside_pwd_in and inside_pwd_in != "***":
            cfg["inside_password"] = inside_pwd_in
        if "use_inside_otp" in data:
            cfg["use_inside_otp"] = bool(data.get("use_inside_otp", True))
        totp_in = str(data.get("totp_secret") or "").strip()
        if totp_in and totp_in != "***":
            cfg["totp_secret"] = totp_in

        # Bảo đảm không dùng chuỗi che "***" khi đăng nhập
        active_acc = account_manager.get_active_account() or {}
        if not cfg.get("email_password") or cfg.get("email_password") == "***":
            cfg["email_password"] = active_acc.get("email_password", "")
        if not cfg.get("inside_password") or cfg.get("inside_password") == "***":
            cfg["inside_password"] = active_acc.get("inside_password", "")
        if not cfg.get("totp_secret") or cfg.get("totp_secret") == "***":
            cfg["totp_secret"] = active_acc.get("totp_secret", "")

    save_user_config(cfg)

    # Nếu trạng thái login đã OK và mode không đổi, trả về OK luôn trừ khi bấm lại
    if _login_status == "ok" and not data.get("force_relogin"):
        return jsonify({"success": True, "message": "✅ Đã đăng nhập", "mode": mode, "status": "ok"})

    # Dọn dẹp driver cũ nếu force_relogin để không bị race condition hay zombie
    if data.get("force_relogin"):
        force_kill_driver()

    _login_status = "pending"
    _login_message = "Đang khởi tạo trình duyệt đăng nhập..."
    _login_step = "init"

    def do_login():
        global _login_status, _login_message, _login_step
        def step_cb(msg):
            global _login_message
            _login_message = msg
            log.info(f"Login Step: {msg}")

        try:
            if mode == "custom":
                ok, msg = login(
                    email_addr=cfg.get("email"),
                    email_pass=cfg.get("email_password"),
                    step_callback=step_cb,
                    otp_method=otp_method
                )
            else:
                ok, msg = login(step_callback=step_cb, otp_method=otp_method)

            if ok and msg == "waiting_otp":
                _login_status = "waiting_otp"
                _login_message = "Đã gửi mã OTP! Vui lòng nhập 6 chữ số OTP vào hệ thống."
            elif ok:
                _login_status = "ok"
                _login_message = msg
            else:
                _login_status = "error"
                _login_message = msg
        except Exception as e:
            _login_status = "error"
            _login_message = f"❌ Lỗi xử lý: {e}"
            force_kill_driver()
        finally:
            log.info(f"Login ({mode}) kết thúc với trạng thái {_login_status}: {_login_message}")

    t = threading.Thread(target=do_login, daemon=True)
    t.start()
    return jsonify({"success": True, "message": "⏳ Đang bắt đầu đăng nhập...", "mode": mode, "status": "pending"})


@app.route("/api/login_status")
def api_login_status():
    cfg = load_user_config()
    return jsonify({
        "status": _login_status,
        "message": _login_message,
        "step": _login_step,
        "mode": cfg.get("mode", "default")
    })


@app.route("/api/login/submit_otp", methods=["POST"])
def api_login_submit_otp():
    """Endpoint nhận OTP thủ công do người dùng gõ vào form"""
    global _login_status, _login_message
    data = request.get_json() or {}
    otp = str(data.get("otp", "")).strip()
    if not otp or len(otp) != 6:
        return jsonify({"success": False, "error": "Mã OTP phải gồm 6 chữ số."})

    def step_cb(msg):
        global _login_message
        _login_message = msg

    _login_status = "pending"
    _login_message = f"Đang xác thực mã OTP ({otp})..."
    ok, msg = submit_manual_otp(otp, step_callback=step_cb)
    if ok:
        _login_status = "ok"
        _login_message = msg
        return jsonify({"success": True, "message": msg})
    else:
        _login_status = "error"
        _login_message = msg
        return jsonify({"success": False, "error": msg})


@app.route("/api/login/reset", methods=["POST"])
def api_login_reset():
    """Hủy tiến trình đăng nhập và dọn dẹp sạch sẽ tài nguyên trình duyệt."""
    global _login_status, _login_message
    force_kill_driver()
    _login_status = "idle"
    _login_message = "Đã dọn dẹp trình duyệt và đưa về trạng thái sẵn sàng."
    return jsonify({"success": True, "message": _login_message})


# ─────────────────────────────────────────────
#  BRANCH MANAGEMENT API ENDPOINTS
# ─────────────────────────────────────────────

@app.route("/api/branches", methods=["GET", "POST", "DELETE"])
def api_branches():
    """Quản lý danh sách Chi Nhánh / Đơn Vị (kèm ánh xạ bảng PostgreSQL bt / bt_[donvi])."""
    try:
        if request.method == "GET":
            branches = branch_manager.load_branches()
            table_map = {b: branch_manager.get_branch_bt_info(b) for b in branches}
            return jsonify({"success": True, "branches": branches, "branch_tables": table_map})
        elif request.method == "POST":
            data = request.get_json() or {}
            name = str(data.get("name") or "").strip()
            ok, msg, branches = branch_manager.add_branch(name)
            bt_info = branch_manager.get_branch_bt_info(name) if name else {}
            return jsonify({"success": ok, "message": msg, "branches": branches, "bt_info": bt_info}), (200 if ok else 400)
        elif request.method == "DELETE":
            data = request.get_json() or {}
            name = str(data.get("name") or "").strip()
            ok, msg, branches = branch_manager.delete_branch(name)
            return jsonify({"success": ok, "message": msg, "branches": branches}), (200 if ok else 400)
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500


@app.route("/api/employees")
def api_employees():
    """Trả về danh sách nhân viên từ đúng bảng (bao_tri / ton_bao_tri) và chi nhánh."""
    try:
        source = request.args.get("source", "bao_tri")
        branch = request.args.get("branch", "").strip() or None
        employees = get_employees(table=source, branch=branch)
        return jsonify({"success": True, "employees": employees, "source": source, "branch": branch})
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500


@app.route("/api/team_captains")
def api_team_captains():
    try:
        branch = request.args.get("branch", "").strip() or None
        force = request.args.get("force", "0") in ("1", "true", "True")
        data = get_team_captains(force=force, branch=branch)

        # Lấy thêm danh sách toàn bộ nhân viên có trong hệ thống (bao_tri + ton_bao_tri)
        emps_bt = get_employees(table="bao_tri", branch=branch) or []
        emps_ton = get_employees(table="ton_bao_tri", branch=branch) or []
        all_avail_emps = sorted(list(set(emps_bt).union(set(emps_ton))))

        captains_map = data.get("captains_map", {})
        all_mapped_emps = set()
        for emps in captains_map.values():
            all_mapped_emps.update(emps)

        unassigned_emps = [e for e in all_avail_emps if e not in all_mapped_emps]

        return jsonify({
            "success": True,
            "captains": data.get("sorted_captains", []),
            "captains_map": captains_map,
            "emp_to_captain": data.get("emp_to_captain", {}),
            "branch": branch,
            "total_captains": len(data.get("sorted_captains", [])),
            "total_mapped_employees": len(all_mapped_emps),
            "available_employees": all_avail_emps,
            "unassigned_employees": unassigned_emps
        })
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500


@app.route("/api/team_captains/save", methods=["POST"])
def api_team_captains_save():
    try:
        req = request.get_json() or {}
        captains_map = req.get("captains_map", {})
        branch = str(req.get("branch") or "").strip() or None

        ok, msg = captain_manager.save_captains(captains_map, branch=branch)
        if ok:
            get_team_captains(force=True, branch=branch)
            return jsonify({"success": True, "message": msg, "captains_map": captains_map})
        else:
            return jsonify({"success": False, "error": msg}), 400
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500


@app.route("/api/team_captains/import", methods=["POST"])
def api_team_captains_import():
    try:
        branch = str(request.form.get("branch") or "").strip() or None
        if "file" not in request.files:
            return jsonify({"success": False, "error": "Vui lòng chọn file tải lên (.xlsx, .xls hoặc .csv)"}), 400

        file = request.files["file"]
        filename = (file.filename or "").lower()

        if filename.endswith(".csv"):
            df = pd.read_csv(file, header=0, dtype=str)
        elif filename.endswith(".xlsx") or filename.endswith(".xls"):
            df = pd.read_excel(file, header=0, dtype=str)
        else:
            return jsonify({"success": False, "error": "Chỉ hỗ trợ file Excel (.xlsx, .xls) hoặc .csv"}), 400

        ok, msg, cap_map = captain_manager.import_from_dataframe(df, branch=branch)
        if ok:
            get_team_captains(force=True, branch=branch)
            return jsonify({
                "success": True,
                "message": msg,
                "captains_map": cap_map,
                "captains": sorted(list(cap_map.keys()))
            })
        else:
            return jsonify({"success": False, "error": msg}), 400
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500


@app.route("/api/team_captains/template")
def api_team_captains_template():
    try:
        excel_bytes = captain_manager.generate_template_excel()
        return Response(
            excel_bytes,
            mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={"Content-Disposition": "attachment; filename=Mau_MAP_Doi_Truong_Nhan_Vien.xlsx"}
        )
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500


@app.route("/api/team_captains/export")
def api_team_captains_export():
    try:
        branch = request.args.get("branch", "").strip() or None
        excel_bytes = captain_manager.export_excel(branch=branch)
        filename = f"Danh_Sach_MAP_Doi_Truong_{branch or 'Chung'}.xlsx"
        return Response(
            excel_bytes,
            mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={"Content-Disposition": f"attachment; filename={filename}"}
        )
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500




# ─────────────────────────────────────────────
#  SUPABASE DATABASE & IMPORT API ENDPOINTS
# ─────────────────────────────────────────────

@app.route("/api/supabase/tables_summary")
def api_supabase_tables_summary():
    try:
        branch = request.args.get("branch", "").strip() or None
        summary = fetch_table_summary(branch=branch)
        return jsonify({"success": True, "summary": summary, "current_key": get_supabase_key(), "branch": branch})
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500


@app.route("/api/supabase/update_key", methods=["POST"])
def api_supabase_update_key():
    try:
        data = request.get_json() or {}
        key = data.get("key", "").strip()
        if not key:
            return jsonify({"success": False, "error": "Khóa Supabase API Key không được rỗng"}), 400

        ok, msg = update_supabase_key(key)
        if ok:
            return jsonify({"success": True, "message": msg})
        else:
            return jsonify({"success": False, "error": msg}), 500
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500



@app.route("/api/supabase/table_data")
def api_supabase_table_data():
    try:
        table_name = request.args.get("table", "contracts")
        page = int(request.args.get("page", 1))
        per_page = int(request.args.get("per_page", 50))
        search = request.args.get("search", "").strip()
        branch = request.args.get("branch", "").strip() or None
        data = fetch_table_data(table_name=table_name, page=page, per_page=per_page, search=search, branch=branch)
        return jsonify({"success": True, "data": data, "branch": branch})
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500


@app.route("/api/supabase/import", methods=["POST"])
def api_supabase_import():
    try:
        req_json = request.get_json(silent=True) or {}
        table_name = request.form.get("table_name") or req_json.get("table_name")
        chi_nhanh = (
            request.form.get("chi_nhanh")
            or req_json.get("chi_nhanh")
            or request.args.get("chi_nhanh")
            or ""
        ).strip()

        if not table_name:
            return jsonify({"success": False, "error": "Thiếu tên bảng cần import"}), 400

        if table_name in ("bao_tri", "bt"):
            bt_tbl = branch_manager.get_bt_table_name(chi_nhanh)
            return jsonify({
                "success": False,
                "error": f"Data Bảo Trì hiện được lấy trực tiếp từ bảng PostgreSQL '{bt_tbl}' (không cần import thủ công)."
            }), 400

        if not chi_nhanh:
            return jsonify({"success": False, "error": "Vui lòng chọn hoặc đặt tên Chi Nhánh trước khi import dữ liệu!"}), 400

        # Tự động thêm chi nhánh vào danh sách ghi nhớ nếu chưa có
        branch_manager.add_branch(chi_nhanh)

        records = []
        col_names = []

        # 1. Nếu upload qua File (CSV / Excel / JSON)
        if "file" in request.files:
            file = request.files["file"]
            filename = file.filename.lower()

            if filename.endswith(".csv"):
                df = pd.read_csv(file, header=0, dtype=str)
            elif filename.endswith(".xlsx") or filename.endswith(".xls"):
                df = pd.read_excel(file, header=0, dtype=str)
            elif filename.endswith(".json"):
                raw_json = json.load(file)
                df = None
                records = []
                for item in raw_json:
                    if isinstance(item, dict):
                        row_dict = item.get("data") if isinstance(item.get("data"), dict) else dict(item)
                        row_dict["chi_nhanh"] = chi_nhanh
                        row_dict["Chi nhánh"] = chi_nhanh
                        so_hd, nhan_vien, tg_hoan_tat, _ = extract_row_fields({"data": row_dict}, table=table_name)
                        records.append({
                            "so_hd": so_hd,
                            "nhan_vien": nhan_vien,
                            "tg_hoan_tat": tg_hoan_tat,
                            "data": row_dict
                        })
            else:
                return jsonify({"success": False, "error": "Định dạng file không hỗ trợ. Vui lòng chọn .csv, .xlsx, .xls hoặc .json"}), 400

            if df is not None:
                df.columns = [str(c).strip() for c in df.columns]
                col_names = df.columns.tolist()
                raw_rows = df.fillna("").to_dict(orient="records")

                records = []
                for row_dict in raw_rows:
                    so_hd, nhan_vien, tg_hoan_tat, _ = extract_row_fields({"data": row_dict}, table=table_name)
                    row_dict["chi_nhanh"] = chi_nhanh
                    row_dict["Chi nhánh"] = chi_nhanh
                    record = {
                        "so_hd": so_hd,
                        "nhan_vien": nhan_vien,
                        "tg_hoan_tat": tg_hoan_tat,
                        "data": row_dict
                    }
                    records.append(record)

        # 2. Nếu gửi qua JSON body trực tiếp
        elif request.is_json:
            json_data = request.get_json() or {}
            raw_records = json_data.get("records", [])
            records = []
            for item in raw_records:
                if isinstance(item, dict):
                    row_dict = item.get("data") if isinstance(item.get("data"), dict) else dict(item)
                    row_dict["chi_nhanh"] = chi_nhanh
                    row_dict["Chi nhánh"] = chi_nhanh
                    so_hd, nhan_vien, tg_hoan_tat, _ = extract_row_fields({"data": row_dict}, table=table_name)
                    records.append({
                        "so_hd": so_hd,
                        "nhan_vien": nhan_vien,
                        "tg_hoan_tat": tg_hoan_tat,
                        "data": row_dict
                    })

        if not records:
            return jsonify({"success": False, "error": "Không đọc được bản ghi nào từ file hoặc dữ liệu gửi lên."}), 400

        # TRƯỜNG HỢP 1: CA TỒN (ton_bao_tri / ton_tk) -> XÓA SẠCH DỮ LIỆU CŨ CỦA CHI NHÁNH VÀ NẠP DỮ LIỆU MỚI
        if table_name in ("ton_bao_tri", "ton_tk"):
            label_vn = "DATA Trước Triển Khai (ton_tk)" if table_name == "ton_tk" else "Tồn Bảo Trì"
            log.info(f"Bảng {table_name}: Tiến hành xóa toàn bộ dữ liệu cũ của chi nhánh '{chi_nhanh}' trước khi nhập...")
            clear_ok, clear_msg = clear_table_data(table_name, branch=chi_nhanh)
            if not clear_ok:
                log.warning(f"Cảnh báo khi làm sạch bảng {table_name} chi nhánh '{chi_nhanh}': {clear_msg}")

            ok, msg, inserted_count = import_records(table_name, records)
            if ok:
                if table_name == "ton_bao_tri":
                    trigger_ton_alert_after_import(chi_nhanh)
                trigger_th4_after_update(chi_nhanh, source="qa_qs_import")
                msg_custom = f"✅ Đã làm mới thành công {inserted_count} bản ghi {label_vn} cho Chi Nhánh '{chi_nhanh}' (Dữ liệu cũ đã được xóa sạch theo quy tắc ca tồn)."
                return jsonify({"success": True, "message": msg_custom, "count": inserted_count, "chi_nhanh": chi_nhanh})
            else:
                return jsonify({"success": False, "error": msg}), 500

        # TRƯỜNG HỢP 2: BẢO TRÌ (bao_tri) -> GIỮ NGUYÊN DATA HIỆN CÓ, LỌC TRÙNG 5 CỘT (A, E, F, D, AR), CHỈ NẠP/UPDATE DATA MỚI
        elif table_name == "bao_tri":
            log.info(f"Bảng bao_tri: Giữ nguyên dữ liệu hiện có, kích hoạt cơ chế lọc trùng 5 cột (A: Số HĐ, E: TG Tạo, F: TG Hoàn Tất, D: Nhân viên, AR: Account Tạo CL)...")

            # Bước 2.1: Lọc trùng lặp ngay trong chính file tải lên (giữ bản ghi cuối cùng trong file)
            file_unique_records = []
            seen_file_keys = set()
            file_dupes = 0

            for rec in records:
                k = extract_bao_tri_key(rec, col_names=col_names)
                if not k[0]:  # Không có Số HĐ
                    continue
                if k in seen_file_keys:
                    file_dupes += 1
                    continue
                seen_file_keys.add(k)
                file_unique_records.append(rec)

            if not file_unique_records:
                return jsonify({"success": False, "error": "Không tìm thấy bản ghi hợp lệ có Số HĐ trong file tải lên."}), 400

            # Bước 2.2: Lấy danh sách Số HĐ từ file để truy vấn các bản ghi đối ứng hiện có trên Supabase
            incoming_hds = [r.get("so_hd") for r in file_unique_records if r.get("so_hd")]
            existing_map = fetch_existing_bao_tri_keys(incoming_hds, branch=chi_nhanh)
            log.info(f"Supabase bao_tri: Tìm thấy {len(existing_map)} keys đã tồn tại khớp với các Số HĐ trong file")

            # Bước 2.3: Phân loại bản ghi thành THÊM MỚI (Insert) và TRÙNG / CẬP NHẬT (Update)
            records_to_insert = []
            records_to_update = []

            for rec in file_unique_records:
                k = extract_bao_tri_key(rec, col_names=col_names)
                if k in existing_map:
                    # Trùng khớp hoàn toàn cả 5 cột (A Số HĐ, E TG Tạo, F TG Hoàn Tất, D Nhân viên, AR Account Tạo CL)
                    # Gán id đã có để Supabase update đè dữ liệu mới nhất, KHÔNG sinh bản ghi trùng lặp
                    rec_copy = dict(rec)
                    rec_copy["id"] = existing_map[k]
                    records_to_update.append(rec_copy)
                else:
                    # Bản ghi mới chưa từng có trên hệ thống
                    rec_copy = dict(rec)
                    rec_copy.pop("id", None)
                    records_to_insert.append(rec_copy)

            total_inserted = 0
            total_updated = 0

            # Ghi bản ghi mới vào Supabase
            if records_to_insert:
                ok_ins, msg_ins, count_ins = import_records("bao_tri", records_to_insert)
                if not ok_ins:
                    return jsonify({"success": False, "error": f"Lỗi khi thêm mới bản ghi Bảo Trì: {msg_ins}"}), 500
                total_inserted = count_ins

            # Cập nhật bản ghi trùng lặp (nếu có)
            if records_to_update:
                ok_upd, msg_upd, count_upd = import_records("bao_tri", records_to_update)
                if not ok_upd:
                    log.warning(f"Lỗi khi cập nhật bản ghi trùng lặp Bảo Trì: {msg_upd}")
                else:
                    total_updated = count_upd

            msg_parts = [
                f"✅ Import Bảo Trì thành công cho Chi Nhánh '{chi_nhanh}':",
                f"• Thêm mới: {total_inserted} bản ghi.",
                f"• Cập nhật / Đã lọc trùng: {len(records_to_update)} bản ghi (khớp 5 cột A Số HĐ, E TG Tạo, F TG Hoàn Tất, D Nhân viên, AR Account Tạo CL).",
                f"• Giữ nguyên vẹn toàn bộ dữ liệu lịch sử đã có trong hệ thống."
            ]
            if file_dupes > 0:
                msg_parts.append(f"• (Đã loại bỏ {file_dupes} dòng trùng nhau ngay trong file tải lên).")

            return jsonify({
                "success": True,
                "message": "\n".join(msg_parts),
                "inserted_count": total_inserted,
                "updated_count": total_updated,
                "chi_nhanh": chi_nhanh
            })

        # TRƯỜNG HỢP CÁC BẢNG KHÁC (employees, cll30, kh_cls...)
        else:
            ok, msg, inserted_count = import_records(table_name, records)
            if ok:
                return jsonify({"success": True, "message": f"✅ Đã import {inserted_count} bản ghi vào bảng '{table_name}'", "count": inserted_count, "chi_nhanh": chi_nhanh})
            else:
                return jsonify({"success": False, "error": msg}), 500

    except Exception as e:
        log.error(f"Lỗi API import: {e}")
        return jsonify({"success": False, "error": str(e)}), 500


@app.route("/api/supabase/clear_table", methods=["POST"])
def api_supabase_clear_table():
    try:
        data = request.get_json() or {}
        table_name = data.get("table_name")
        branch = (data.get("chi_nhanh") or data.get("branch") or "").strip() or None
        if not table_name:
            return jsonify({"success": False, "error": "Thiếu tên bảng cần xóa"}), 400

        ok, msg = clear_table_data(table_name, branch=branch)
        if ok:
            return jsonify({"success": True, "message": msg, "branch": branch})
        else:
            return jsonify({"success": False, "error": msg}), 500
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500


@app.route("/api/supabase/deduplicate", methods=["POST"])
def api_supabase_deduplicate():
    try:
        data = request.get_json() or {}
        branch = (data.get("chi_nhanh") or data.get("branch") or "").strip() or None
        ok, msg, count = deduplicate_existing_bao_tri(branch=branch)
        if ok:
            return jsonify({"success": True, "message": msg, "count": count, "branch": branch})
        else:
            return jsonify({"success": False, "error": msg}), 500
    except Exception as e:
        log.error(f"Lỗi API deduplicate: {e}")
        return jsonify({"success": False, "error": str(e)}), 500



# ─────────────────────────────────────────────
#  IMPORT TỰ ĐỘNG TỒN BẢO TRÌ TỪ INSIDE - API ENDPOINTS
# ─────────────────────────────────────────────

def _read_inside_export(path):
    """Đọc file Excel xuất từ Inside (tự dò dòng tiêu đề, hỗ trợ xls HTML)."""
    raw = None
    try:
        raw = pd.read_excel(path, header=None, dtype=str)
    except Exception:
        try:
            raw = pd.read_html(path, header=None)[0].astype(str)
        except Exception:
            raw = pd.read_csv(path, header=None, dtype=str)

    header_idx = 0
    for i in range(min(15, len(raw))):
        cells = [str(c).strip().lower() for c in raw.iloc[i].tolist()]
        if any(c in ("số hđ", "số hd", "số hợp đồng", "stt") for c in cells):
            header_idx = i
            break
    df = raw.iloc[header_idx + 1:].copy()
    df.columns = [str(c).strip() for c in raw.iloc[header_idx].tolist()]
    return df.reset_index(drop=True)


def _import_ton_bao_tri_file(path, chi_nhanh):
    """Import file Excel Inside vào ton_bao_tri (xóa dữ liệu cũ của chi nhánh rồi nạp mới)."""
    df = _read_inside_export(path)
    raw_rows = df.fillna("").to_dict(orient="records")
    records = []
    for row_dict in raw_rows:
        if not any(str(v).strip() for v in row_dict.values()):
            continue
        so_hd, nhan_vien, tg_hoan_tat, _ = extract_row_fields({"data": row_dict}, table="ton_bao_tri")
        if not so_hd:
            continue
        row_dict["chi_nhanh"] = chi_nhanh
        row_dict["Chi nhánh"] = chi_nhanh
        records.append({"so_hd": so_hd, "nhan_vien": nhan_vien, "tg_hoan_tat": tg_hoan_tat, "data": row_dict})

    if not records:
        return False, "File Excel không có bản ghi hợp lệ (không đọc được Số HĐ)", 0

    branch_manager.add_branch(chi_nhanh)
    clear_ok, clear_msg = clear_table_data("ton_bao_tri", branch=chi_nhanh)
    if not clear_ok:
        log.warning(f"Cảnh báo khi làm sạch ton_bao_tri chi nhánh '{chi_nhanh}': {clear_msg}")
    ok, msg, inserted = import_records("ton_bao_tri", records)
    if not ok:
        return False, msg, 0
    trigger_ton_alert_after_import(chi_nhanh)
    trigger_th4_after_update(chi_nhanh, source="qa_qs_import")
    return True, f"✅ Đã import tự động {inserted} bản ghi Tồn Bảo Trì cho Chi Nhánh '{chi_nhanh}'.", inserted


@app.route("/api/auto_import/start", methods=["POST"])
def api_auto_import_start():
    """Bắt đầu import tự động Tồn Bảo Trì từ Inside."""
    if inside_import._running or inside_fpt._auto_note_running:
        return jsonify({"success": False, "error": "Đang có tiến trình Inside khác chạy (Auto Import / Auto Note), vui lòng đợi."}), 400

    data = request.get_json() or {}
    chi_nhanh = str(data.get("chi_nhanh", "")).strip()
    if not chi_nhanh:
        return jsonify({"success": False, "error": "Vui lòng chọn Chi Nhánh trước khi import tự động!"}), 400

    cfg = load_user_config()
    totp_secret = str(data.get("totp_secret", "")).strip() or cfg.get("totp_secret") or None

    def on_file(path):
        return _import_ton_bao_tri_file(path, chi_nhanh)

    def run_job():
        inside_import.run_auto_import(
            on_file,
            account=cfg.get("inside_account") or None,
            password=cfg.get("inside_password") or None,
            use_otp=cfg.get("use_inside_otp", True),
            totp_secret=totp_secret or cfg.get("totp_secret") or None,
        )

    threading.Thread(target=run_job, daemon=True).start()
    d_from, d_to = inside_import.get_date_range()
    return jsonify({
        "success": True,
        "message": f"Bắt đầu import tự động Tồn Bảo Trì ({d_from:%d/%m/%Y} → {d_to:%d/%m/%Y})...",
    })


@app.route("/api/auto_import/status")
def api_auto_import_status():
    return jsonify({"success": True, "state": inside_import.get_state()})


@app.route("/api/auto_import/cancel", methods=["POST"])
def api_auto_import_cancel():
    inside_import.cancel()
    return jsonify({"success": True, "message": "Đã gửi lệnh dừng import tự động"})


# ─────────────────────────────────────────────
#  IMPORT TỰ ĐỘNG DATA TRƯỚC TRIỂN KHAI (ton_tk) + LỊCH ĐỊNH KỲ
# ─────────────────────────────────────────────
_ton_tk_sched_lock = threading.Lock()
_ton_tk_sched_thread = None
_ton_tk_sched_wake = threading.Event()
_ton_tk_sched_runtime = {
    "last_run": None,
    "last_status": "",
    "next_run": None,
}


def _import_ton_tk_file(path, chi_nhanh):
    """Import file Excel Inside Triển Khai vào bảng `ton_tk` (xóa sạch dữ liệu cũ của chi nhánh rồi nạp mới)."""
    df = _read_inside_export(path)
    raw_rows = df.fillna("").to_dict(orient="records")
    records = []
    for row_dict in raw_rows:
        if not any(str(v).strip() for v in row_dict.values()):
            continue
        so_hd, nhan_vien, tg_hoan_tat, _ = extract_row_fields({"data": row_dict}, table="ton_tk")
        if not so_hd:
            continue
        row_dict["chi_nhanh"] = chi_nhanh
        row_dict["Chi nhánh"] = chi_nhanh
        records.append({"so_hd": so_hd, "nhan_vien": nhan_vien, "tg_hoan_tat": tg_hoan_tat, "data": row_dict})

    if not records:
        return False, "File Excel Triển Khai không có bản ghi hợp lệ (không đọc được Số HĐ)", 0

    branch_manager.add_branch(chi_nhanh)
    clear_ok, clear_msg = clear_table_data("ton_tk", branch=chi_nhanh)
    if not clear_ok:
        log.warning(f"Cảnh báo khi làm sạch ton_tk chi nhánh '{chi_nhanh}': {clear_msg}")
    ok, msg, inserted = import_records("ton_tk", records)
    if not ok:
        return False, msg, 0
    trigger_th4_after_update(chi_nhanh, source="qa_qs_import")
    return True, f"✅ Đã import tự động {inserted} bản ghi DATA Trước Triển Khai (ton_tk) cho Chi Nhánh '{chi_nhanh}'.", inserted


def _get_ton_tk_schedule_config() -> dict:
    cfg = load_user_config()
    try:
        interval = int(cfg.get("ton_tk_auto_interval", 30) or 30)
    except (TypeError, ValueError):
        interval = 30
    interval = max(10, min(240, interval))
    branch = str(cfg.get("ton_tk_auto_branch") or "SG01").strip() or "SG01"
    return {
        "enabled": bool(cfg.get("ton_tk_auto_enabled", False)),
        "interval_minutes": interval,
        "chi_nhanh": branch,
        "last_run": _ton_tk_sched_runtime.get("last_run"),
        "last_status": _ton_tk_sched_runtime.get("last_status") or "",
        "next_run": _ton_tk_sched_runtime.get("next_run"),
    }


def _ton_tk_scheduler_loop():
    last_tick = 0.0
    while True:
        sc = _get_ton_tk_schedule_config()
        if not sc["enabled"]:
            _ton_tk_sched_runtime["next_run"] = None
            _ton_tk_sched_wake.wait(timeout=30.0)
            _ton_tk_sched_wake.clear()
            last_tick = 0.0
            continue

        interval_sec = sc["interval_minutes"] * 60
        now_mono = time.monotonic()
        if last_tick == 0.0:
            last_tick = now_mono
        remaining = interval_sec - (now_mono - last_tick)
        if remaining <= 0:
            # Nếu đang có tiến trình Inside khác chạy -> chờ 15s rồi thử lại
            if inside_import._running or inside_fpt._auto_note_running:
                _ton_tk_sched_wake.wait(timeout=15.0)
                _ton_tk_sched_wake.clear()
                continue
            last_tick = time.monotonic()
            chi_nhanh = sc["chi_nhanh"]
            cfg = load_user_config()
            _ton_tk_sched_runtime["last_run"] = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            try:
                inside_import.run_auto_import_tk(
                    lambda p: _import_ton_tk_file(p, chi_nhanh),
                    account=cfg.get("inside_account") or None,
                    password=cfg.get("inside_password") or None,
                    use_otp=cfg.get("use_inside_otp", True),
                    totp_secret=cfg.get("totp_secret") or None,
                )
                st = inside_import.get_tk_state()
                res = st.get("result") or {}
                if st.get("status") == "done":
                    _ton_tk_sched_runtime["last_status"] = res.get("message") or "Import ton_tk hoàn tất"
                else:
                    _ton_tk_sched_runtime["last_status"] = f"LỖI: {res.get('error') or st.get('status')}"
            except Exception as exc:
                _ton_tk_sched_runtime["last_status"] = f"LỖI: {exc}"
            remaining = interval_sec

        next_dt = datetime.fromtimestamp(time.time() + remaining)
        _ton_tk_sched_runtime["next_run"] = next_dt.strftime("%Y-%m-%d %H:%M:%S")
        _ton_tk_sched_wake.wait(timeout=min(30.0, max(1.0, remaining)))
        _ton_tk_sched_wake.clear()


def _ensure_ton_tk_scheduler_started():
    global _ton_tk_sched_thread
    if _is_public_edition():
        return
    with _ton_tk_sched_lock:
        if _ton_tk_sched_thread is not None and _ton_tk_sched_thread.is_alive():
            _ton_tk_sched_wake.set()
            return
        _ton_tk_sched_thread = threading.Thread(
            target=_ton_tk_scheduler_loop, daemon=True, name="ton-tk-auto-import-scheduler"
        )
        _ton_tk_sched_thread.start()


@app.route("/api/auto_import_tk/start", methods=["POST"])
def api_auto_import_tk_start():
    """Bắt đầu import tự động DATA Trước Triển Khai (ton_tk) từ FPT Inside."""
    if inside_import._running or inside_fpt._auto_note_running:
        return jsonify({"success": False, "error": "Đang có tiến trình Inside khác chạy (Auto Import / Auto Note), vui lòng đợi."}), 400

    data = request.get_json() or {}
    chi_nhanh = str(data.get("chi_nhanh", "")).strip()
    if not chi_nhanh:
        return jsonify({"success": False, "error": "Vui lòng chọn Chi Nhánh trước khi import tự động!"}), 400

    cfg = load_user_config()
    totp_secret = str(data.get("totp_secret", "")).strip() or cfg.get("totp_secret") or None

    def on_file(path):
        return _import_ton_tk_file(path, chi_nhanh)

    def run_job():
        inside_import.run_auto_import_tk(
            on_file,
            account=cfg.get("inside_account") or None,
            password=cfg.get("inside_password") or None,
            use_otp=cfg.get("use_inside_otp", True),
            totp_secret=totp_secret or cfg.get("totp_secret") or None,
        )

    threading.Thread(target=run_job, daemon=True).start()
    d_from, d_to = inside_import.get_date_range()
    return jsonify({
        "success": True,
        "message": f"Bắt đầu import tự động DATA Trước Triển Khai ({d_from:%d/%m/%Y} → {d_to:%d/%m/%Y})...",
    })


@app.route("/api/auto_import_tk/status")
def api_auto_import_tk_status():
    return jsonify({"success": True, "state": inside_import.get_tk_state()})


@app.route("/api/auto_import_tk/cancel", methods=["POST"])
def api_auto_import_tk_cancel():
    inside_import.cancel()
    return jsonify({"success": True, "message": "Đã gửi lệnh dừng import tự động Trước Triển Khai"})


@app.route("/api/auto_import_tk/schedule", methods=["GET", "POST"])
def api_auto_import_tk_schedule():
    if request.method == "POST":
        data = request.get_json() or {}
        cfg = load_user_config()
        if "enabled" in data:
            cfg["ton_tk_auto_enabled"] = bool(data.get("enabled"))
        if "interval_minutes" in data:
            try:
                iv = int(data.get("interval_minutes") or 30)
            except (TypeError, ValueError):
                iv = 30
            cfg["ton_tk_auto_interval"] = max(10, min(240, iv))
        if "chi_nhanh" in data and str(data.get("chi_nhanh") or "").strip():
            cfg["ton_tk_auto_branch"] = str(data.get("chi_nhanh")).strip()[:80]
        save_user_config(cfg)
        if cfg.get("ton_tk_auto_enabled"):
            _ensure_ton_tk_scheduler_started()
        else:
            _ton_tk_sched_wake.set()
        return jsonify({"success": True, "schedule": _get_ton_tk_schedule_config()})
    return jsonify({"success": True, "schedule": _get_ton_tk_schedule_config()})


# Đăng ký bộ importer QA/QS (ton_bao_tri + ton_tk) cho Dashboard Lịch Trực Auto-Update
from modules import dashboard_ops_service as _dashboard_ops_service
_dashboard_ops_service.register_inside_importers(
    _import_ton_bao_tri_file,
    _import_ton_tk_file,
    load_user_config,
)

# Đăng ký loader cấu hình FPT Inside cho Dashboard KPIs Tổng Quan Auto-Import
from modules import dashboard_kpis_importer as _dashboard_kpis_importer
_dashboard_kpis_importer.register_user_cfg_loader(load_user_config)
from modules import realtime_progress_service as _realtime_progress_service
_realtime_progress_service.register_user_cfg_loader(load_user_config)


# ─────────────────────────────────────────────
#  AUTO NOTE TON BAO TRI - API ENDPOINTS
# ─────────────────────────────────────────────

@app.route("/api/auto_note/start", methods=["POST"])
def api_auto_note_start():
    """Bắt đầu job tự động ghi chú vào FPT Inside."""
    if inside_fpt._auto_note_running:
        return jsonify({"success": False, "error": "Job đang chạy, vui lòng đợi hoặc dừng trước"}), 400

    data = request.get_json() or {}
    results_list = data.get("results", [])

    cfg = load_user_config()
    totp_secret = data.get("totp_secret", "").strip() or cfg.get("totp_secret") or None

    if not results_list:
        return jsonify({"success": False, "error": "Không có hợp đồng nào được chọn để ghi chú"}), 400

    # Lấy danh sách HĐ đã note thành công trong 24h qua
    recently_noted = inside_fpt.get_successful_noted_contracts_24h(hours=24)

    # Chỉ lấy những hợp đồng có cảnh báo hoặc cần xử lý VÀ chưa note thành công trong 24H qua
    to_note = [
        r for r in results_list
        if ((r.get("canh_bao") and r.get("canh_bao") != "—")
            or (r.get("can_xu_ly") and r.get("can_xu_ly") != "—"))
        and ((r.get("so_hd") or "").strip().upper() not in recently_noted)
    ]

    if not to_note:
        return jsonify({"success": False, "error": "Không có hợp đồng nào đủ điều kiện ghi chú (các HĐ có cảnh báo đã được note auto thành công trong 24H qua)"}), 400

    def run_job():
        inside_fpt.run_auto_note(
            to_note,
            account=cfg.get("inside_account") or None,
            password=cfg.get("inside_password") or None,
            use_otp=cfg.get("use_inside_otp", True),
            totp_secret=totp_secret or cfg.get("totp_secret") or None
        )

    t = threading.Thread(target=run_job, daemon=True)
    t.start()

    return jsonify({
        "success": True,
        "total":   len(to_note),
        "message": f"Bắt đầu Auto Note {len(to_note)} hợp đồng..."
    })


@app.route("/api/auto_note/status")
def api_auto_note_status():
    """Trả về trạng thái hiện tại của job Auto Note."""
    state = inside_fpt.get_auto_note_state()
    return jsonify({"success": True, "state": state})


@app.route("/api/auto_note/cancel", methods=["POST"])
def api_auto_note_cancel():
    inside_fpt.cancel_auto_note()
    return jsonify({"success": True, "message": "Da gui lenh dung Auto Note"})


@app.route("/api/auto_note/test_totp")
def api_test_totp():
    """Kiểm tra TOTP secret hiện tại – generate mã OTP ngậy bây giờ."""
    try:
        import config
        import pyotp, time as _time
        secret = getattr(config, "TOTP_SECRET", "").strip()
        if not secret:
            return jsonify({"success": False, "error": "Chưa cấu hình TOTP Secret"})
        totp  = pyotp.TOTP(secret)
        code  = totp.now()
        remaining = 30 - int(_time.time()) % 30
        return jsonify({"success": True, "otp": code, "remaining_seconds": remaining,
                        "account": "Phuongnam.phongnh5@inside.fpt.net"})
    except Exception as e:
        return jsonify({"success": False, "error": str(e)})


@app.route("/api/auto_note/decode_qr", methods=["POST"])
def api_decode_qr():
    """Nhận file ảnh QR, giải mã và lưu TOTP secret vào config."""
    try:
        if "file" not in request.files:
            return jsonify({"success": False, "error": "Không có file QR gửi lên"}), 400
        file = request.files["file"]
        import tempfile, os
        suffix = os.path.splitext(file.filename)[-1] or ".png"
        with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
            file.save(tmp.name)
            tmp_path = tmp.name

        secret = inside_fpt.decode_qr_secret(tmp_path)
        os.unlink(tmp_path)

        if secret:
            inside_fpt.save_totp_secret(secret)
            import pyotp
            otp = pyotp.TOTP(secret).now()
            return jsonify({"success": True, "secret": secret, "otp_sample": otp,
                            "message": "Da giai ma QR va luu TOTP Secret thanh cong!"})
        else:
            return jsonify({"success": False, "error": "Khong doc duoc QR code tu anh nay"})
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500


@app.route("/api/cancel", methods=["POST"])


def api_cancel():
    global _job_cancel_requested, _job_status, _job_message
    if not _job_running:
        return jsonify({"success": False, "message": "Không có tiến trình nào đang chạy"})
    _job_cancel_requested = True
    _job_message = "Đang dừng tiến trình..."
    return jsonify({"success": True, "message": "🛑 Đã gửi lệnh ngừng tiến trình"})


import os

HISTORY_FILE = os.path.join(config.get_app_dir(), "analysis_history.json")

from modules import zstore

def load_history():
    return zstore.load_json(HISTORY_FILE, [])

def get_analyzed_contracts_24h(hours: float = 24.0) -> set[str]:
    """
    Trả về tập hợp các mã HĐ (so_hd) đã được phân tích thành công trong vòng `hours` giờ qua.
    Mã HĐ được chuẩn hóa viết hoa & xén khoảng trắng (upper & strip).
    """
    history = load_history()
    analyzed_contracts = set()
    now = time.time()
    cutoff_time = now - (hours * 3600)

    for run in history:
        ts_str = run.get("timestamp", "")
        if not ts_str:
            continue
        try:
            run_dt = datetime.strptime(ts_str, "%Y-%m-%d %H:%M:%S")
            run_ts = run_dt.timestamp()
        except Exception:
            try:
                run_dt = datetime.fromisoformat(ts_str)
                run_ts = run_dt.timestamp()
            except Exception:
                continue

        if run_ts >= cutoff_time:
            for item in run.get("results", []):
                if item.get("status") != "error":
                    so_hd = (item.get("so_hd") or "").strip().upper()
                    if so_hd:
                        analyzed_contracts.add(so_hd)

    return analyzed_contracts

def save_history_run(run_data):
    history = load_history()
    history.insert(0, run_data)
    try:
        zstore.save_json(HISTORY_FILE, history)
    except Exception as e:
        log.error(f"Error saving history: {e}")


def upsert_history_run(run_data):
    """Lưu hoặc cập nhật tại chỗ bản ghi lịch sử theo run_data['id'] (hỗ trợ lưu tăng dần từng HĐ)."""
    history = load_history()
    rid = run_data.get("id")
    updated = False
    if rid:
        for idx, item in enumerate(history):
            if item.get("id") == rid:
                history[idx] = run_data
                updated = True
                break
    if not updated:
        history.insert(0, run_data)
    try:
        zstore.save_json(HISTORY_FILE, history)
    except Exception as e:
        log.error(f"Error upserting history: {e}")


# ── Phân Tích Nhanh 1 Hợp Đồng (không cần trong data, chế độ Đầy Đủ) ────────
SINGLE_LOG_FILE = os.path.join(config.get_app_dir(), "single_analysis_logs.json")
_single_job_lock = threading.Lock()
_single_job = {
    "running": False,
    "so_hd": "",
    "step_msg": "",
    "logs": [],
    "last_result": None,
    "error": "",
}


def load_single_logs() -> list:
    return zstore.load_json(SINGLE_LOG_FILE, [])


def save_single_logs(items: list):
    zstore.save_json(SINGLE_LOG_FILE, items[:500])


@app.route("/api/single_analyze", methods=["POST"])
def api_single_analyze():
    data = request.get_json() or {}
    so_hd = str(data.get("so_hd") or "").strip().upper()
    if not so_hd:
        return jsonify({"success": False, "error": "Vui lòng nhập Số Hợp Đồng!"}), 400

    with _single_job_lock:
        if _single_job["running"]:
            return jsonify({"success": False, "error": f"Đang phân tích HĐ {_single_job['so_hd']}, vui lòng chờ hoàn tất!"}), 400
        _single_job.update({
            "running": True,
            "so_hd": so_hd,
            "step_msg": f"Khởi tạo phân tích đầy đủ HĐ {so_hd}...",
            "logs": [f"[{time.strftime('%H:%M:%S')}] ▶ Bắt đầu phân tích đầy đủ HĐ: {so_hd}"],
            "last_result": None,
            "error": "",
        })

    def _run_single():
        def _step_cb(msg, *args):
            with _single_job_lock:
                _single_job["step_msg"] = msg
                _single_job["logs"].append(f"[{time.strftime('%H:%M:%S')}] {msg}")
                if len(_single_job["logs"]) > 100:
                    _single_job["logs"] = _single_job["logs"][-100:]

        try:
            if not is_logged_in():
                _step_cb("Chưa đăng nhập MYBAE → đang tự động đăng nhập...")
                ok_login, msg_login = _sched_ensure_login(force_reset=False)
                if not ok_login:
                    ok_login, msg_login = _sched_ensure_login(force_reset=True)
                if not ok_login:
                    raise RuntimeError(f"Không thể đăng nhập MYBAE: {msg_login}")

            _step_cb(f"Đang mở https://management.mypt.vn/ và chạy phân tích đầy đủ HĐ {so_hd}...")
            res = analyze_contract(
                so_hd,
                tg_hoan_tat="",
                step_callback=_step_cb,
                data_source="manual_single",
                analysis_mode="full",
            )
            run_at = time.strftime("%Y-%m-%d %H:%M:%S")
            record = dict(res or {})
            record["id"] = f"sg_{int(time.time()*1000)}"
            record["run_at"] = run_at
            record["so_hd"] = so_hd
            record["analysis_mode"] = "full"

            items = load_single_logs()
            items.insert(0, record)
            save_single_logs(items)

            # Lưu đồng bộ vào Lịch Sử Chạy (analysis_history.json)
            try:
                save_history_run({
                    "id": record["id"],
                    "timestamp": run_at,
                    "start_date": "",
                    "end_date": "",
                    "team_captain": "",
                    "chi_nhanh": "",
                    "data_source": "bao_tri",
                    "triggered_by": "single_manual",
                    "analysis_mode": "full",
                    "employees": [],
                    "total_contracts": 1,
                    "auto_count": 1 if (record.get("xu_ly_loi_tu_dong") and record.get("xu_ly_loi_tu_dong") != "—") else 0,
                    "need_count": 1 if (record.get("can_xu_ly") and record.get("can_xu_ly") != "—") else 0,
                    "warn_count": 1 if (record.get("canh_bao") and record.get("canh_bao") != "—") else 0,
                    "error_count": 1 if record.get("status") == "error" else 0,
                    "results": [record],
                })
            except Exception as h_err:
                log.warning(f"Lỗi lưu single vào Lịch Sử Chạy: {h_err}")

            _step_cb(f"✅ Hoàn tất phân tích đầy đủ HĐ {so_hd} (trạng thái: {record.get('status', 'ok')})")
            with _single_job_lock:
                _single_job["last_result"] = record
        except Exception as exc:
            log.exception(f"Lỗi phân tích nhanh HĐ {so_hd}")
            run_at = time.strftime("%Y-%m-%d %H:%M:%S")
            err_rec = {
                "id": f"sg_{int(time.time()*1000)}",
                "run_at": run_at,
                "so_hd": so_hd,
                "analysis_mode": "full",
                "status": "error",
                "error": str(exc),
                "xu_ly_loi_tu_dong": "—",
                "can_xu_ly": "—",
                "canh_bao": "—",
            }
            items = load_single_logs()
            items.insert(0, err_rec)
            save_single_logs(items)
            with _single_job_lock:
                _single_job["error"] = str(exc)
                _single_job["step_msg"] = f"❌ Lỗi: {exc}"
                _single_job["logs"].append(f"[{time.strftime('%H:%M:%S')}] ❌ Lỗi: {exc}")
                _single_job["last_result"] = err_rec
        finally:
            with _single_job_lock:
                _single_job["running"] = False

    threading.Thread(target=_run_single, daemon=True).start()
    return jsonify({"success": True, "so_hd": so_hd})


@app.route("/api/single_analyze/status", methods=["GET"])
def api_single_analyze_status():
    with _single_job_lock:
        return jsonify({"success": True, **_single_job, "logs": list(_single_job["logs"])})


@app.route("/api/single_analyze/logs", methods=["GET"])
def api_single_analyze_logs():
    date_from = (request.args.get("date_from") or "").strip()
    date_to = (request.args.get("date_to") or "").strip()
    q = (request.args.get("q") or "").strip().upper()
    items = load_single_logs()
    filtered = []
    for it in items:
        d = str(it.get("run_at") or "")[:10]
        if date_from and d and d < date_from:
            continue
        if date_to and d and d > date_to:
            continue
        if q and q not in str(it.get("so_hd") or "").upper():
            continue
        filtered.append(it)
    return jsonify({"success": True, "items": filtered, "total": len(filtered), "all_total": len(items)})


@app.route("/api/single_analyze/delete", methods=["POST"])
def api_single_analyze_delete():
    data = request.get_json() or {}
    if data.get("clear_all"):
        save_single_logs([])
        return jsonify({"success": True})
    lid = str(data.get("id") or "")
    items = [it for it in load_single_logs() if str(it.get("id") or "") != lid]
    save_single_logs(items)
    return jsonify({"success": True})


@app.route("/api/filter", methods=["POST"])
def api_filter():
    global _job_results, _job_progress, _job_total, _job_running, _job_status, _job_message, _job_cancel_requested

    data = request.get_json() or {}
    selected = data.get("employees", [])
    start_date = data.get("start_date")
    end_date = data.get("end_date")
    team_captain = str(data.get("team_captain") or "").strip()
    branch = str(data.get("chi_nhanh") or data.get("branch") or "").strip() or None
    data_source = data.get("data_source", "bao_tri")  # bao_tri | ton_bao_tri
    if data_source not in ("bao_tri", "ton_bao_tri"):
        data_source = "bao_tri"
    if not team_captain:
        team_captain = None

    # Xử lý ghép danh sách nhân viên:
    final_selected = set(selected)
    
    # Nếu chọn Đội Trưởng, gom nhân viên thuộc Đội Trưởng
    if team_captain:
        captains_data = get_team_captains(branch=branch)
        cap_map = captains_data.get("captains_map", {})
        captain_members = cap_map.get(team_captain)
        if not captain_members:
            for k, v in cap_map.items():
                if k.strip().lower() == team_captain.strip().lower():
                    captain_members = v
                    break
        if captain_members:
            final_selected.update(captain_members)

    # Lấy danh sách hợp đồng từ đúng bảng và chi nhánh
    # (Toàn trình 360 Quality truyền sẵn danh sách HĐ cần phân tích qua "contracts_override")
    triggered_by = str(data.get("triggered_by") or "manual").strip() or "manual"
    contracts_override = data.get("contracts_override")
    try:
        if isinstance(contracts_override, list) and contracts_override:
            contracts = [
                {
                    "so_hd": str(c.get("so_hd") or "").strip(),
                    "nhan_vien": str(c.get("nhan_vien") or "").strip(),
                    "tg_hoan_tat": str(c.get("tg_hoan_tat") or "").strip(),
                    "tg_tao": str(c.get("tg_tao") or "").strip(),
                    "ngay": str(c.get("ngay") or "").strip(),
                    "data_source": data_source,
                }
                for c in contracts_override if str(c.get("so_hd") or "").strip()
            ]
        else:
            contracts = get_contracts(list(final_selected), start_date=start_date,
                                      end_date=end_date, table=data_source, branch=branch)
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500

    # Nếu là Phân Tích Tồn (ton_bao_tri): Lọc bỏ các HĐ ĐÃ PHÂN TÍCH hoặc ĐÃ NOTE AUTO thành công trong 24H qua
    skipped_24h_count = 0
    if data_source == "ton_bao_tri":
        try:
            recently_noted = inside_fpt.get_successful_noted_contracts_24h(hours=24)
            recently_analyzed = get_analyzed_contracts_24h(hours=24)
            skip_set_24h = recently_noted.union(recently_analyzed)

            if skip_set_24h:
                orig_len = len(contracts)
                contracts = [
                    c for c in contracts
                    if (c.get("so_hd") or "").strip().upper() not in skip_set_24h
                ]
                skipped_24h_count = orig_len - len(contracts)
                if skipped_24h_count > 0:
                    log.info(f"[Tồn Bảo Trì] Đã bỏ qua {skipped_24h_count}/{orig_len} HĐ do đã phân tích hoặc note auto thành công trong 24H qua.")
        except Exception as e_skip:
            log.error(f"Lỗi khi lọc HĐ tồn 24h: {e_skip}")

    if not contracts:
        msg = "Không tìm thấy hợp đồng nào phù hợp trong khoảng thời gian đã chọn."
        if skipped_24h_count > 0:
            msg = f"Tất cả {skipped_24h_count} HĐ Tồn Bảo Trì đã được phân tích hoặc note auto thành công trong 24H qua nên được bỏ qua không chạy lại."
        return jsonify({
            "success": True,
            "total": 0,
            "contracts": [],
            "skipped_24h_count": skipped_24h_count,
            "message": msg
        })

    # Đảm bảo danh sách hợp đồng duy nhất 100% không bị trùng lặp
    unique_contracts = []
    seen_hds = set()
    for c in contracts:
        hd_clean = (c.get("so_hd") or "").strip().upper()
        if hd_clean and hd_clean not in seen_hds:
            seen_hds.add(hd_clean)
            unique_contracts.append(c)
    contracts = unique_contracts

    analysis_mode = data.get("analysis_mode", "full")  # "full" | "compact"

    # Nếu chỉ kiểm tra số lượng HĐ (dùng để hiện popup hỏi chế độ phân tích nếu >= 10 HĐ)
    if data.get("check_count_only"):
        return jsonify({
            "success": True,
            "total": len(contracts),
            "skipped_24h_count": skipped_24h_count,
            "message": f"Tìm thấy {len(contracts)} hợp đồng phù hợp."
        })

    # Ngăn chặn tuyệt đối việc chạy đè nhiều luồng cùng lúc (gây quét trùng lặp và xung đột trình duyệt)
    with _job_lock:
        if _job_running:
            return jsonify({
                "success": False,
                "error": "Một tiến trình phân tích đang được thực thi. Vui lòng đợi hoàn tất hoặc bấm Hủy tiến trình trước khi chạy phiên mới!"
            }), 400

        # Reset cờ ngắt tiến trình
        _job_cancel_requested = False

        # Bắt đầu job chạy nền
        _job_results          = []
        _job_progress         = 0
        _job_total            = len(contracts)
        _job_running          = True
        _job_status           = "running"
        _job_message          = f"Đang phân tích {len(contracts)} hợp đồng ({'Rút gọn' if analysis_mode == 'compact' else 'Đầy đủ'})..."
        _job_current_contract = ""
        _job_step_msg         = "Đang khởi tạo tiến trình phân tích..."
        _job_step_num         = 0
        _job_percent          = 0

    def _build_run_record(run_id, run_ts):
        return {
            "id": run_id,
            "timestamp": run_ts,
            "start_date": start_date or "",
            "end_date": end_date or "",
            "team_captain": team_captain or "",
            "chi_nhanh": branch or "",
            "data_source": data_source,
            "triggered_by": triggered_by,
            "analysis_mode": analysis_mode,
            "employees": list(final_selected),
            "total_contracts": len(_job_results),
            "auto_count": sum(1 for r in _job_results if r.get("xu_ly_loi_tu_dong") and r.get("xu_ly_loi_tu_dong") != "—"),
            "need_count": sum(1 for r in _job_results if r.get("can_xu_ly") and r.get("can_xu_ly") != "—"),
            "warn_count": sum(1 for r in _job_results if r.get("canh_bao") and r.get("canh_bao") != "—"),
            "error_count": sum(1 for r in _job_results if r.get("status") == "error"),
            "results": list(_job_results),
        }

    def run_job():
        global _job_results, _job_progress, _job_running, _job_status, _job_message
        global _job_current_contract, _job_step_msg, _job_step_num, _job_percent
        total_cnt = len(contracts)
        run_id = f"run_{int(time.time()*1000)}"
        run_ts = time.strftime("%Y-%m-%d %H:%M:%S")
        try:
            for i, c in enumerate(contracts):
                # Kiểm tra yêu cầu hủy tiến trình từ người dùng
                if _job_cancel_requested:
                    log.info("Tiến trình đã bị ngắt bởi người dùng.")
                    with _job_lock:
                        _job_running = False
                        _job_status  = "cancelled"
                        _job_message = f"Đã dừng tiến trình tại HĐ {i}/{total_cnt}"
                        _job_step_msg = "Tiến trình đã bị người dùng dừng"
                    break

                contract_code = c["so_hd"]
                log.info(f"[{i+1}/{total_cnt}] Phân tích HĐ: {contract_code} (Chế độ: {analysis_mode})")

                # Callback cập nhật từng bước nhỏ & % tiến trình live
                def make_step_cb(idx, code):
                    def cb(step_msg, step_num):
                        global _job_current_contract, _job_step_msg, _job_step_num, _job_percent, _job_message
                        with _job_lock:
                            _job_current_contract = code
                            _job_step_msg = step_msg
                            _job_step_num = step_num
                            step_progress = (step_num - 1) / 6.0
                            pct = int(((idx + step_progress) / total_cnt) * 100)
                            _job_percent = min(99, max(0, pct))
                            _job_message = f"Đang chẩn đoán HĐ [{code}] ({idx+1}/{total_cnt})"
                    return cb

                step_cb = make_step_cb(i, contract_code)

                try:
                    res = analyze_contract(
                        contract_code,
                        c.get("tg_hoan_tat", ""),
                        step_callback=step_cb,
                        data_source=c.get("data_source", data_source),
                        analysis_mode=analysis_mode
                    )
                except Exception as exc:
                    log.exception(f"Lỗi khi phân tích HĐ {contract_code}")
                    res = {
                        "so_hd": contract_code,
                        "nhan_vien": c["nhan_vien"],
                        "tg_hoan_tat": c["tg_hoan_tat"],
                        "ngay": c["ngay"],
                        "xu_ly_loi_tu_dong": "",
                        "can_xu_ly": "",
                        "canh_bao": "",
                        "cong_suat_thu": "",
                        "so_lan_rot": "",
                        "loai_modem": "",
                        "mo_hinh_mang": "",
                        "phien_ban_pm": "",
                        "dns_wan": "",
                        "doi_chieu_rot_mang": "",
                        "doi_chieu_tap_diem": "",
                        "phan_tich_client": "—",
                        "status": "error",
                        "error": str(exc),
                    }

                # Gộp thông tin sheet vào kết quả
                res.setdefault("nhan_vien", c["nhan_vien"])
                res.setdefault("tg_hoan_tat", c["tg_hoan_tat"])
                res.setdefault("ngay", c["ngay"])
                res["nhan_vien"]   = c["nhan_vien"]
                res["tg_hoan_tat"] = c["tg_hoan_tat"]
                res["ngay"]        = c["ngay"]

                with _job_lock:
                    _job_results.append(res)
                    _job_progress = i + 1
                    _job_percent = int(((i + 1) / total_cnt) * 100)

                if triggered_by == "q360_auto":
                    try:
                        upsert_history_run(_build_run_record(run_id, run_ts))
                    except Exception as inc_err:
                        log.warning(f"Lỗi lưu tăng dần 360 Quality: {inc_err}")
                    task_coordinator.update_progress("quality_360", f"{i + 1}/{total_cnt} HĐ {c.get('shd', '')}")
                    if task_coordinator.should_yield("quality_360"):
                        with _job_lock:
                            _job_running = False
                            _job_status = "yielded"
                            _job_step_msg = f"⏸️ Tạm nhường tại {i + 1}/{total_cnt} HĐ (chờ tác vụ ưu tiên cao hơn)"
                            _job_message = f"Tạm nhường tại {i + 1}/{total_cnt} HĐ"
                        break

            if not _job_cancel_requested and _job_status != "yielded":
                with _job_lock:
                    _job_running = False
                    _job_status  = "done"
                    _job_percent = 100
                    _job_step_msg = "Hoàn tất phân tích tất cả hợp đồng"
                    _job_message = f"Hoàn tất {total_cnt} hợp đồng"

            # Lưu vào lịch sử phân tích
            try:
                upsert_history_run(_build_run_record(run_id, run_ts))
            except Exception as hist_err:
                log.error(f"Lỗi khi lưu lịch sử: {hist_err}")

        except Exception as exc:
            log.exception("run_job có lỗi tổng quát")
            with _job_lock:
                _job_running = False
                _job_status  = "error"
                _job_message = f"Lỗi phân tích: {exc}"

    t = threading.Thread(target=run_job, daemon=True)
    t.start()

    start_msg = f"Bắt đầu phân tích {len(contracts)} hợp đồng"
    if skipped_24h_count > 0:
        start_msg += f" (Đã bỏ qua {skipped_24h_count} HĐ do đã phân tích hoặc note auto trong 24H)"

    return jsonify({
        "success":  True,
        "total":    len(contracts),
        "skipped_24h_count": skipped_24h_count,
        "message":  start_msg,
    })



@app.route("/api/history", methods=["GET"])
def api_get_history():
    return jsonify({"success": True, "history": load_history()})


@app.route("/api/history", methods=["DELETE"])
def api_clear_history():
    try:
        zstore.remove(HISTORY_FILE)
        return jsonify({"success": True, "message": "Đã xóa lịch sử"})
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500


@app.route("/api/note_history", methods=["GET"])
def api_get_note_history():
    return jsonify({"success": True, "history": inside_fpt.load_note_history()})


@app.route("/api/note_history", methods=["DELETE"])
def api_clear_note_history():
    try:
        inside_fpt.clear_note_history()
        return jsonify({"success": True, "message": "Đã xóa lịch sử note"})
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500



@app.route("/api/analytics")
def api_analytics():
    import re
    branch_filter = request.args.get("branch", "").strip()
    date_from = request.args.get("date_from", "").strip()
    date_to = request.args.get("date_to", "").strip()
    history = load_history()

    # Thu thập danh sách chi nhánh có trong hệ thống và lịch sử
    available_branches = list(branch_manager.load_branches())
    for run in history:
        b_name = (run.get("chi_nhanh") or "").strip()
        if b_name and b_name not in available_branches:
            available_branches.append(b_name)

    filtered_results = []
    total_runs = 0
    for run in history:
        run_date = str(run.get("timestamp") or "")[:10]
        if date_from and run_date and run_date < date_from:
            continue
        if date_to and run_date and run_date > date_to:
            continue
        run_branch = (run.get("chi_nhanh") or "").strip()
        run_res = run.get("results", [])
        
        # Nếu có chọn chi nhánh thì lọc
        if branch_filter:
            matched_items = []
            for r in run_res:
                item_branch = (r.get("chi_nhanh") or run_branch or "Sài Gòn 1").strip()
                if item_branch.lower() == branch_filter.lower():
                    matched_items.append((r, item_branch))
            if matched_items:
                total_runs += 1
                filtered_results.extend(matched_items)
        else:
            total_runs += 1
            for r in run_res:
                item_branch = (r.get("chi_nhanh") or run_branch or "Sài Gòn 1").strip()
                filtered_results.append((r, item_branch))

    total_contracts_analyzed = len(filtered_results)

    # 4 Tiêu chí thống kê cốt lõi sau phục vụ
    # 1. Sóng Wifi yếu (Thu phát kém)
    # 2. Suy hao không đạt chuẩn (Công suất thu < -23.5dBm)
    # 3. Các lần kết nối không ổn định, Rớt kết nối liên tục
    # 4. Thiết bị chính sử dụng lâu ngày chưa tắt mở
    crit_wifi_count = 0
    crit_suy_hao_count = 0
    crit_rot_count = 0
    crit_uptime_count = 0

    emp_map = {}

    for r, b_name in filtered_results:
        nv = (r.get("nhan_vien") or "KXD").strip()
        key = (b_name, nv)
        if key not in emp_map:
            emp_map[key] = {
                "branch": b_name,
                "nhan_vien": nv,
                "total_contracts": 0,
                "c1_wifi": 0,
                "c2_suy_hao": 0,
                "c3_rot": 0,
                "c4_uptime": 0,
                "contracts_with_warn": 0,
            }

        e = emp_map[key]
        e["total_contracts"] += 1

        cb = str(r.get("canh_bao") or "")
        cxl = str(r.get("can_xu_ly") or "")
        rot_str = str(r.get("doi_chieu_rot_mang") or "")
        client_str = str(r.get("phan_tich_client") or "")
        pwr_str = str(r.get("cong_suat_thu") or "")
        so_rot = str(r.get("so_lan_rot") or "")

        all_text = f"{cb} | {cxl} | {rot_str} | {client_str}".lower()

        # 1. Sóng Wifi yếu (Thu phát kém)
        c1 = (
            "sóng wifi yếu" in all_text or
            "thu phát kém" in all_text or
            "thiết bị kém" in client_str.lower() or
            "tbi wf kém" in client_str.lower() or
            "bắt kém" in client_str.lower() or
            "wifi kém" in all_text or
            "wifi yếu" in all_text
        )

        # 2. Suy hao không đạt chuẩn (Công suất thu < -23.5dBm)
        c2 = False
        if "suy hao không đạt chuẩn" in all_text or "vượt ngưỡng -23.5" in all_text or "suy hao cao" in all_text:
            c2 = True
        else:
            m_p = re.search(r'[-+]?\d+\.?\d*', pwr_str)
            if m_p:
                try:
                    v = float(m_p.group(0))
                    vp = -abs(v) if abs(v) >= 0.001 else 0.0
                    if vp < -23.5:
                        c2 = True
                except Exception:
                    pass

        # 3. Các lần kết nối không ổn định, Rớt kết nối liên tục
        c3 = False
        if (
            "các lần kết nối không ổn định" in all_text or
            "rớt kết nối liên tục" in all_text or
            "rớt liên tục" in all_text or
            "lịch sử kết nối rớt liên tục" in all_text
        ):
            c3 = True
        else:
            m_r = re.search(r'\d+', so_rot)
            if m_r and int(m_r.group(0)) >= 2:
                c3 = True
            elif "ra mạng" in rot_str.lower() and "ngày" in rot_str.lower():
                c3 = True

        # 4. Thiết bị chính sử dụng lâu ngày chưa tắt mở
        c4 = (
            "lâu ngày chưa tắt mở" in all_text or
            "chưa tắt mở" in all_text or
            "thiết bị chính sử dụng lâu ngày" in all_text or
            "tắt mở thiết bị thường xuyên" in all_text or
            "khởi động lại thiết bị" in all_text
        )

        if c1:
            crit_wifi_count += 1
            e["c1_wifi"] += 1
        if c2:
            crit_suy_hao_count += 1
            e["c2_suy_hao"] += 1
        if c3:
            crit_rot_count += 1
            e["c3_rot"] += 1
        if c4:
            crit_uptime_count += 1
            e["c4_uptime"] += 1

        if c1 or c2 or c3 or c4:
            e["contracts_with_warn"] += 1

    # Đánh giá nhân sự theo số lần cảnh báo / tổng HĐ chạy
    assessment_list = []
    total_violations_all = 0
    total_warn_contracts_all = 0

    for e in emp_map.values():
        tot = e["total_contracts"]
        tot_warn = e["c1_wifi"] + e["c2_suy_hao"] + e["c3_rot"] + e["c4_uptime"]
        warn_contracts = e["contracts_with_warn"]
        
        total_violations_all += tot_warn
        total_warn_contracts_all += warn_contracts

        rate = round((warn_contracts / tot) * 100, 1) if tot > 0 else 0.0
        e["total_violations"] = tot_warn
        e["violation_rate"] = rate

        # Xác định tiêu chí vi phạm nhiều nhất
        top_crit = []
        if e["c1_wifi"] > 0: top_crit.append(("Sóng Wifi yếu", e["c1_wifi"]))
        if e["c2_suy_hao"] > 0: top_crit.append(("Suy hao cao", e["c2_suy_hao"]))
        if e["c3_rot"] > 0: top_crit.append(("Rớt kết nối", e["c3_rot"]))
        if e["c4_uptime"] > 0: top_crit.append(("Chưa tắt mở modem", e["c4_uptime"]))
        top_crit.sort(key=lambda x: x[1], reverse=True)
        top_str = f"Chủ yếu: {top_crit[0][0]} ({top_crit[0][1]} HĐ)" if top_crit else "Không có lỗi"

        # Kết luận đánh giá nhân sự
        if tot_warn == 0:
            rating = "Xuất sắc"
            level = "tot"
            concl = "Xuất sắc: 100% đạt chuẩn sau phục vụ, 0 cảnh báo"
        elif rate <= 20.0:
            rating = "Đạt yêu cầu"
            level = "dat"
            concl = f"Đạt chuẩn: Tỷ lệ cảnh báo thấp ({rate}%). {top_str}"
        elif rate <= 40.0:
            rating = "Cần lưu ý"
            level = "luu_y"
            concl = f"Cần lưu ý: Tỷ lệ cảnh báo {rate}%. {top_str}"
        else:
            rating = "Cảnh báo cao"
            level = "canh_bao"
            concl = f"Cảnh báo cao: {warn_contracts}/{tot} HĐ vi phạm ({rate}%, {tot_warn} lỗi). {top_str}. Cần chấn chỉnh & tái đào tạo"

        e["rating"] = rating
        e["level"] = level
        e["conclusion"] = concl
        e["top_violation"] = top_str

        # Backward compatibility fields
        e["need_count"] = e["c2_suy_hao"] + e["c3_rot"]
        e["warn_count"] = e["c1_wifi"] + e["c4_uptime"]
        e["suy_hao_count"] = e["c2_suy_hao"]
        e["rot_count"] = e["c3_rot"]
        e["auto_count"] = 0

        assessment_list.append(e)

    # Sắp xếp nhân viên vi phạm nhiều nhất lên đầu
    assessment_list.sort(key=lambda x: (x["total_violations"], x["violation_rate"]), reverse=True)

    pass_contracts_all = max(0, total_contracts_analyzed - total_warn_contracts_all)
    overall_pass_rate = round((pass_contracts_all / total_contracts_analyzed) * 100, 1) if total_contracts_analyzed > 0 else 100.0

    criteria_summary = {
        "c1_wifi": {
            "label": "Sóng Wifi yếu (Thu phát kém)",
            "count": crit_wifi_count,
            "pct": round((crit_wifi_count / total_contracts_analyzed) * 100, 1) if total_contracts_analyzed > 0 else 0,
            "icon": "fa-wifi",
            "color": "#8b5cf6",
            "bg": "#f5f3ff",
        },
        "c2_suy_hao": {
            "label": "Suy hao không đạt chuẩn (< -23.5dBm)",
            "count": crit_suy_hao_count,
            "pct": round((crit_suy_hao_count / total_contracts_analyzed) * 100, 1) if total_contracts_analyzed > 0 else 0,
            "icon": "fa-signal",
            "color": "#ef4444",
            "bg": "#fef2f2",
        },
        "c3_rot": {
            "label": "Các lần kết nối không ổn định, Rớt kết nối",
            "count": crit_rot_count,
            "pct": round((crit_rot_count / total_contracts_analyzed) * 100, 1) if total_contracts_analyzed > 0 else 0,
            "icon": "fa-plug-circle-xmark",
            "color": "#f59e0b",
            "bg": "#fffbeb",
        },
        "c4_uptime": {
            "label": "Thiết bị chính lâu ngày chưa tắt mở",
            "count": crit_uptime_count,
            "pct": round((crit_uptime_count / total_contracts_analyzed) * 100, 1) if total_contracts_analyzed > 0 else 0,
            "icon": "fa-power-off",
            "color": "#0284c7",
            "bg": "#e0f2fe",
        },
    }

    # Backward compatibility error_groups
    error_groups = {
        "suy_hao": {"label": "Suy hao / Công suất thu kém (< -23.5dBm)", "count": crit_suy_hao_count, "icon": "fa-signal"},
        "rot_mang": {"label": "Rớt kết nối nhiều / Không ổn định", "count": crit_rot_count, "icon": "fa-plug-circle-xmark"},
        "wifi": {"label": "Sóng Wifi yếu (Thu phát kém)", "count": crit_wifi_count, "icon": "fa-wifi"},
        "uptime": {"label": "Thiết bị lâu ngày chưa tắt mở", "count": crit_uptime_count, "icon": "fa-power-off"},
        "need_action": {"label": "Tổng HĐ có cảnh báo vi phạm", "count": total_warn_contracts_all, "icon": "fa-wrench"},
        "warning": {"label": "Tổng số lượt cảnh báo 4 tiêu chí", "count": total_violations_all, "icon": "fa-triangle-exclamation"},
    }

    return jsonify({
        "success": True,
        "total_runs": total_runs,
        "total_contracts_analyzed": total_contracts_analyzed,
        "total_employees": len(assessment_list),
        "total_violations": total_violations_all,
        "total_warn_contracts": total_warn_contracts_all,
        "overall_pass_rate": overall_pass_rate,
        "criteria_summary": criteria_summary,
        "available_branches": available_branches,
        "current_branch": branch_filter,
        "employee_assessment": assessment_list,
        "error_groups": error_groups,
        "employee_leaderboard": assessment_list,
    })


@app.route("/api/analytics/employee_contracts", methods=["GET"])
def api_analytics_employee_contracts():
    nhan_vien = request.args.get("nhan_vien", "").strip()
    if not nhan_vien:
        return jsonify({"success": False, "error": "Thiếu tên nhân viên"}), 400
    branch_filter = request.args.get("branch", "").strip()
    date_from = request.args.get("date_from", "").strip()
    date_to = request.args.get("date_to", "").strip()

    history = load_history() or []
    contracts = []
    nv_low = nhan_vien.lower()
    for run in history:
        run_ts = str(run.get("timestamp") or "")
        run_date = run_ts[:10]
        if date_from and run_date and run_date < date_from:
            continue
        if date_to and run_date and run_date > date_to:
            continue
        run_branch = (run.get("chi_nhanh") or "").strip()
        for r in (run.get("results") or []):
            item_branch = (r.get("chi_nhanh") or run_branch or "Sài Gòn 1").strip()
            if branch_filter and item_branch.lower() != branch_filter.lower():
                continue
            item_nv = (r.get("nhan_vien") or "KXD").strip()
            if item_nv.lower() != nv_low:
                continue
            c1, c2, c3, c4 = _ov_classify_criteria(r)
            contracts.append({
                "so_hd": r.get("so_hd") or "—",
                "branch": item_branch,
                "nhan_vien": item_nv,
                "run_at": run_ts,
                "tg_hoan_tat": r.get("tg_hoan_tat") or "",
                "status": r.get("status") or "ok",
                "error": r.get("error") or "",
                "xu_ly_loi_tu_dong": r.get("xu_ly_loi_tu_dong") or "—",
                "can_xu_ly": r.get("can_xu_ly") or "—",
                "canh_bao": r.get("canh_bao") or "—",
                "cong_suat_thu": r.get("cong_suat_thu"),
                "cong_suat_phat": r.get("cong_suat_phat"),
                "so_lan_rot": r.get("so_lan_rot"),
                "loai_modem": r.get("loai_modem") or "—",
                "mo_hinh_mang": r.get("mo_hinh_mang") or "—",
                "phien_ban_pm": r.get("phien_ban_pm") or "—",
                "dns_wan": r.get("dns_wan") or "—",
                "doi_chieu_rot_mang": r.get("doi_chieu_rot_mang") or "—",
                "doi_chieu_tap_diem": r.get("doi_chieu_tap_diem") or "—",
                "phan_tich_client": r.get("phan_tich_client") or "—",
                "c1_wifi": c1,
                "c2_suy_hao": c2,
                "c3_rot": c3,
                "c4_uptime": c4,
            })

    return jsonify({
        "success": True,
        "nhan_vien": nhan_vien,
        "branch": branch_filter,
        "total": len(contracts),
        "contracts": contracts,
    })


@app.route("/api/progress")
def api_progress():
    """SSE endpoint - stream tiến trình và kết quả"""
    def generate():
        last_sent = 0
        while True:
            with _job_lock:
                progress         = _job_progress
                total            = _job_total
                percent          = _job_percent
                current_contract = _job_current_contract
                step_msg         = _job_step_msg
                step_num         = _job_step_num
                running          = _job_running
                status           = _job_status
                message          = _job_message
                new_results      = _job_results[last_sent:]

            payload = {
                "progress":         progress,
                "total":            total,
                "percent":          percent,
                "current_contract": current_contract,
                "step_msg":         step_msg,
                "step_num":         step_num,
                "running":          running,
                "status":           status,
                "message":          message,
                "new_results":      new_results,
            }
            last_sent += len(new_results)
            yield f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"

            if not running and status in ("done", "error", "idle"):
                break
            time.sleep(1.0)

    return Response(
        stream_with_context(generate()),
        content_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )





# ─────────────────────────────────────────────────────────────
#  PHÂN TÍCH HÀNH VI BẢO TRÌ
# ─────────────────────────────────────────────────────────────

def _parse_float(text):
    import re
    m = re.search(r'-?\d+(?:[.,]\d+)?', str(text or ""))
    if not m:
        return None
    try:
        return float(m.group(0).replace(",", "."))
    except ValueError:
        return None


def _extract_rx(result):
    """Lấy công suất thu (dBm) từ cong_suat_thu, fallback doi_chieu_tap_diem."""
    rx = _parse_float(result.get("cong_suat_thu"))
    if rx is None:
        import re
        m = re.search(r'Rx:\s*(-?\d+(?:[.,]\d+)?)', str(result.get("doi_chieu_tap_diem") or ""))
        if m:
            rx = float(m.group(1).replace(",", "."))
    return rx


def _count_bad_clients(result):
    import re
    client = str(result.get("phan_tich_client") or "").strip()
    if not client or client == "—":
        return 0
    nums = [int(x) for x in re.findall(r'(\d+)\s*thiết bị kém', client)]
    return max(nums) if nums else 0


def _snapshot(result):
    """Rút gọn các chỉ số thô của 1 lần phân tích."""
    return {
        "timestamp": result.get("_run_timestamp", ""),
        "rx": _extract_rx(result),
        "so_lan_rot": _parse_float(result.get("so_lan_rot")),
        "doi_chieu_rot_mang": str(result.get("doi_chieu_rot_mang") or "").strip(),
        "mo_hinh_mang": str(result.get("mo_hinh_mang") or "").strip(),
        "bad_clients": _count_bad_clients(result),
        "phan_tich_client": str(result.get("phan_tich_client") or "").strip(),
        "nhan_vien": result.get("nhan_vien", ""),
    }


RX_MIN, RX_MAX = -23.5, -10.0

_QUALITY_ACTIONS = {
    "suy_hao": "Yêu cầu xử lý lại suy hao",
    "ket_noi": "Kiểm tra lại FC / cáp lastmile / nguồn thiết bị / thay thiết bị kiểm tra",
    "mo_hinh": "Yêu cầu Swap Wifi 6",
    "wifi_kem": "Yêu cầu trang bị AP / Di dời modem",
}


def _grade_from_score(score):
    return {4: "rat_tot", 3: "dat", 2: "canh_bao", 1: "chua_dat", 0: "khan_cap"}.get(score, "khan_cap")


def _evaluate_360(before, after):
    """Chấm 4 tiêu chí 360 Quality dựa trên số liệu SAU bảo trì (so với TRƯỚC khi cần)."""
    criteria = {}

    # 1. Suy hao (Rx sau BT):
    #    - Rx > -10 (từ -10 đến 0.0 và số dương): MẤT TÍN HIỆU -> xử lý gấp (trước BT cũng vậy = tiếp tục mất tín hiệu)
    #    - -23.5 <= Rx <= -10: Đạt
    #    - Rx < -23.5: Suy hao -> xử lý lại
    a_rx, b_rx = after["rx"], before["rx"]
    if a_rx is None:
        criteria["suy_hao"] = {"pass": False, "label": "Không có dữ liệu", "detail": "Không đọc được công suất thu sau BT"}
    else:
        b_lost = b_rx is not None and b_rx > RX_MAX
        detail = f"Sau: {a_rx} dBm" + (f" | Trước: {b_rx} dBm" if b_rx is not None else "")
        if b_lost:
            detail += " (trước BT: Mất tín hiệu)"
        if a_rx > RX_MAX:
            label = "Tiếp tục mất tín hiệu" if b_lost else "Mất tín hiệu"
            criteria["suy_hao"] = {"pass": False, "label": label, "detail": detail,
                                   "action": "XỬ LÝ GẤP - " + label + ": kiểm tra FC / cáp lastmile / Modem"}
        elif RX_MIN <= a_rx <= RX_MAX:
            criteria["suy_hao"] = {"pass": True, "label": "Đạt", "detail": detail}
        else:
            detail += f" (ngoài ngưỡng {RX_MIN} → {RX_MAX} dBm)"
            criteria["suy_hao"] = {"pass": False, "label": "Suy hao", "detail": detail,
                                   "action": "Yêu cầu xử lý lại suy hao - Kiểm tra FC / cáp lastmile / Modem"}

    # 2. Kết nối: ổn định và số lần ra mạng < trước (hoặc sau = 0)
    rot = after["doi_chieu_rot_mang"]
    stable = ("Đảm bảo" in rot) and ("Chưa đảm bảo" not in rot) and ("Ra Mạng" not in rot)
    a_cnt = after["so_lan_rot"] or 0
    b_cnt = before["so_lan_rot"] or 0
    fewer = (a_cnt == 0) or (a_cnt < b_cnt)
    ok = stable and fewer
    detail = f"{rot or 'Không có dữ liệu'} | Ra mạng: sau {int(a_cnt)} / trước {int(b_cnt)}"
    criteria["ket_noi"] = {"pass": ok, "label": "Đạt" if ok else "Không đạt", "detail": detail}

    # 3. Mô hình mạng: phải bắt đầu bằng AX (Wifi 6)
    mh = after["mo_hinh_mang"]
    ok = mh.upper().startswith("AX")
    criteria["mo_hinh"] = {"pass": ok, "label": "Đạt" if ok else "Không đạt", "detail": mh or "Không có dữ liệu"}

    # 4. Thiết bị bắt sóng kém: không có thiết bị nào
    bad = after["bad_clients"]
    ok = bad == 0
    criteria["wifi_kem"] = {
        "pass": ok,
        "label": "Đạt" if ok else f"{bad} TB kém",
        "detail": after["phan_tich_client"] or "Không có TB kém",
    }

    for key, c in criteria.items():
        c["action"] = "" if c["pass"] else (c.get("action") or _QUALITY_ACTIONS[key])
    score = sum(1 for c in criteria.values() if c["pass"])
    return criteria, score


@app.route("/api/maintenance-behavior", methods=["POST"])
def api_maintenance_behavior():
    """
    360 Quality: chỉ đánh giá các HD có kết quả TRƯỚC bảo trì (ton_bao_tri),
    đối chiếu với kết quả SAU bảo trì (bao_tri) theo 4 tiêu chí.
    """
    try:
        data = request.get_json() or {}
        search_employee = str(data.get("employee", "")).strip().upper()
        search_hd = str(data.get("so_hd", "")).strip().upper()
        date_from = data.get("date_from", "")
        date_to = data.get("date_to", "")
        page = max(1, int(data.get("page", 1)))
        page_size = max(5, min(100, int(data.get("page_size", 20))))
        filter_result = data.get("filter_result", "")  # rat_tot|dat|canh_bao|chua_dat|khan_cap|chua_doi_chieu|""

        history = load_history()
        if not history:
            return jsonify({"success": True, "items": [], "total": 0, "page": 1, "pages": 0})

        # Gom TOÀN BỘ lịch sử theo HD (không lọc ngày/nhân viên ở mức run
        # để không làm mất một trong hai phía trước/sau)
        before_map, after_map = {}, {}
        for run in history:
            run_source = run.get("data_source", "")
            if run_source not in ("ton_bao_tri", "bao_tri"):
                continue
            run_ts = run.get("timestamp", "")
            for item in run.get("results", []):
                if item.get("status") == "error":
                    continue
                so_hd = (item.get("so_hd") or "").strip().upper()
                if not so_hd:
                    continue
                enriched = dict(item)
                enriched["_run_timestamp"] = run_ts
                enriched["_chi_nhanh"] = run.get("chi_nhanh", "")
                (before_map if run_source == "ton_bao_tri" else after_map).setdefault(so_hd, []).append(enriched)

        analyzed_items = []
        for so_hd, befores in before_map.items():  # chỉ HD có kết quả trước BT
            if search_hd and search_hd not in so_hd:
                continue

            latest_before = max(befores, key=lambda x: x.get("_run_timestamp", ""))
            before_ts = latest_before.get("_run_timestamp", "")
            # Lấy kết quả bảo trì mới nhất chạy SAU lần tồn bảo trì
            afters = [a for a in after_map.get(so_hd, []) if a.get("_run_timestamp", "") >= before_ts]
            latest_after = max(afters, key=lambda x: x.get("_run_timestamp", "")) if afters else None

            ref = latest_after or latest_before
            sides = [latest_before] + ([latest_after] if latest_after else [])

            def _date_ok(rec):
                d = rec.get("_run_timestamp", "")[:10]
                return not ((date_from and d < date_from) or (date_to and d > date_to))

            if (date_from or date_to) and not any(_date_ok(r) for r in sides):
                continue
            if search_employee and not any(
                search_employee in (r.get("nhan_vien") or "").strip().upper() for r in sides
            ):
                continue

            b_snap = _snapshot(latest_before)
            if latest_after:
                a_snap = _snapshot(latest_after)
                criteria, score = _evaluate_360(b_snap, a_snap)
                overall = _grade_from_score(score)
                actions = [c["action"] for c in criteria.values() if c["action"]]
            else:
                a_snap, criteria, score, overall, actions = None, {}, None, "chua_doi_chieu", []

            if filter_result and filter_result != overall:
                continue

            analyzed_items.append({
                "so_hd": so_hd,
                "nhan_vien": (latest_after or latest_before).get("nhan_vien", ""),
                "chi_nhanh": ref.get("_chi_nhanh", ""),
                "before": b_snap,
                "after": a_snap,
                "criteria": criteria,
                "score": score,
                "overall": overall,
                "actions": actions,
            })

        # Sắp xếp: khẩn cấp trước
        order = {"khan_cap": 0, "chua_dat": 1, "canh_bao": 2, "chua_doi_chieu": 3, "dat": 4, "rat_tot": 5}
        analyzed_items.sort(key=lambda x: order.get(x["overall"], 9))

        total = len(analyzed_items)
        pages = max(1, (total + page_size - 1) // page_size)
        page = min(page, pages)
        start_idx = (page - 1) * page_size
        page_items = analyzed_items[start_idx:start_idx + page_size]

        stats = {"total": total}
        for k in ("rat_tot", "dat", "canh_bao", "chua_dat", "khan_cap", "chua_doi_chieu"):
            stats[k] = sum(1 for x in analyzed_items if x["overall"] == k)

        return jsonify({
            "success": True,
            "items": page_items,
            "total": total,
            "page": page,
            "pages": pages,
            "page_size": page_size,
            "stats": stats,
        })

    except Exception as e:
        log.exception("Lỗi khi phân tích hành vi bảo trì")
        return jsonify({"success": False, "error": str(e)}), 500


@app.route("/api/logout", methods=["POST"])
def api_logout():
    global _login_status
    close_driver()
    _login_status = "unknown"
    return jsonify({"success": True})


# ─────────────────────────────────────────────
#  LỊCH HẸN TOÀN TRÌNH: Import → Phân tích → Note
# ─────────────────────────────────────────────
from modules import scheduler


@app.route("/api/schedules", methods=["GET", "POST"])
def api_schedules():
    if request.method == "POST":
        data = request.get_json() or {}
        try:
            items = scheduler.save_schedules(data.get("schedules", []))
        except (ValueError, TypeError) as e:
            return jsonify({"success": False, "error": str(e)}), 400
        return jsonify({"success": True, "schedules": items})
    return jsonify({"success": True, "schedules": scheduler.load_schedules(),
                    "state": scheduler.get_state()})


@app.route("/api/schedules/status")
def api_schedules_status():
    return jsonify({"success": True, "state": scheduler.get_state()})


@app.route("/api/schedules/run_now", methods=["POST"])
def api_schedules_run_now():
    data = request.get_json() or {}
    sid = data.get("id")
    schedules = scheduler.load_schedules()
    if not sid or sid == "last":
        st = scheduler.get_state()
        sid = (st.get("last") or {}).get("schedule_id") or st.get("schedule_id")
        if not sid and schedules:
            sid = schedules[0]["id"]
    if not sid or not any(s["id"] == sid for s in schedules):
        if schedules:
            sid = schedules[0]["id"]
        else:
            return jsonify({"success": False, "error": "Chưa có lịch nào. Vui lòng bấm 'Thêm lịch' và 'Lưu lịch' trước."}), 404
    ok = scheduler.enqueue(sid)
    cur = task_coordinator.get_status().get("current_task")
    if ok and cur and cur.get("priority", 1) > 1:
        msg = f"🔄 Đã kích hoạt Tồn Bảo Trì (P1) — đang yêu cầu {cur['name']} ({cur['code']}) tạm nhường ở điểm an toàn."
    elif ok:
        msg = "Đã xếp lịch Tồn Bảo Trì (P1) vào hàng thực thi"
    else:
        msg = "Lịch đang trong hàng chờ hoặc đang chạy"
    return jsonify({"success": ok, "message": msg, "coordinator": task_coordinator.get_status()})


# ============================================================
#   TÍNH NĂNG HẬU KIỂM BYPASS (GOOGLE SHEET)
# ============================================================
from modules.bypass_checker import (
    bypass_manager,
    auto_bypass_scheduler,
    fetch_bypass_data,
    update_google_sheet_via_webhook,
    test_webhook_connection,
    check_single_contract_power,
    GOOGLE_APPS_SCRIPT_TEMPLATE
)


@app.route("/api/bypass/data", methods=["GET"])
def api_bypass_data():
    cfg = load_user_config()
    sheet_id = request.args.get("sheet_id") or cfg.get("bypass_sheet_id") or getattr(config, "BYPASS_SHEET_ID", "1Sw-qSbLzvVdcW4rj7ywEZBEzKI6w5M82EQeYJUpdx7M")
    gid = request.args.get("gid") or cfg.get("bypass_sheet_gid") or getattr(config, "BYPASS_SHEET_GID", "0")
    res = fetch_bypass_data(sheet_id=sheet_id, gid=gid)
    return jsonify(res)


@app.route("/api/bypass/start", methods=["POST"])
def api_bypass_start():
    data = request.get_json() or {}
    cfg = load_user_config()
    sheet_id = data.get("sheet_id") or cfg.get("bypass_sheet_id") or getattr(config, "BYPASS_SHEET_ID", "1Sw-qSbLzvVdcW4rj7ywEZBEzKI6w5M82EQeYJUpdx7M")
    gid = data.get("gid") or cfg.get("bypass_sheet_gid") or getattr(config, "BYPASS_SHEET_GID", "0")
    webhook_url = data.get("webhook_url") or cfg.get("bypass_webhook_url") or getattr(config, "BYPASS_WEBHOOK_URL", "")
    only_empty = data.get("only_empty", True)
    only_failed = bool(data.get("only_failed", False))
    selected_rows = data.get("selected_rows", None)

    ok, msg = bypass_manager.start_check(
        sheet_id=sheet_id,
        gid=gid,
        webhook_url=webhook_url,
        only_empty=only_empty,
        selected_rows=selected_rows,
        only_failed=only_failed
    )
    return jsonify({"success": ok, "message": msg})


@app.route("/api/bypass/status", methods=["GET"])
def api_bypass_status():
    return jsonify({"success": True, "state": bypass_manager.get_status()})


@app.route("/api/bypass/cancel", methods=["POST"])
def api_bypass_cancel():
    ok = bypass_manager.request_cancel()
    return jsonify({"success": ok, "message": "Đã gửi yêu cầu dừng tiến trình Hậu kiểm Bypass" if ok else "Không có tiến trình đang chạy"})


@app.route("/api/bypass/check_single", methods=["POST"])
def api_bypass_check_single():
    data = request.get_json() or {}
    shd = data.get("shd", "").strip()
    row_num = data.get("row_num")
    item_id = data.get("id")
    cfg = load_user_config()
    webhook_url = data.get("webhook_url") or cfg.get("bypass_webhook_url") or getattr(config, "BYPASS_WEBHOOK_URL", "")

    if not shd:
        return jsonify({"success": False, "error": "Thiếu số hợp đồng SHD"}), 400

    res = check_single_contract_power(shd)
    synced = False
    sync_msg = ""
    if webhook_url and res.get("status") == "ok":
        tap_diem = res.get("tap_diem", "")
        update_item = {
            "row": row_num,
            "id": item_id,
            "shd": shd,
            "hau_kiem": res.get("hau_kiem"),
            "suy_hao": res.get("suy_hao"),
            "tap_diem": tap_diem,
            "col_n": tap_diem
        }
        synced, sync_msg = update_google_sheet_via_webhook(webhook_url, [update_item])

    res["synced"] = synced
    res["sync_msg"] = sync_msg
    return jsonify({"success": True, "result": res})


@app.route("/api/bypass/sync_sheet", methods=["POST"])
def api_bypass_sync_sheet():
    data = request.get_json() or {}
    updates = data.get("updates", [])
    cfg = load_user_config()
    webhook_url = data.get("webhook_url") or cfg.get("bypass_webhook_url") or getattr(config, "BYPASS_WEBHOOK_URL", "")

    if not webhook_url:
        return jsonify({"success": False, "error": "Chưa cấu hình Google Apps Script Webhook URL"}), 400
    if not updates:
        return jsonify({"success": False, "error": "Không có dữ liệu để đồng bộ"}), 400

    ok, msg = update_google_sheet_via_webhook(webhook_url, updates)
    return jsonify({"success": ok, "message": msg})


@app.route("/api/bypass/test_webhook", methods=["POST"])
def api_bypass_test_webhook():
    data = request.get_json() or {}
    url = data.get("webhook_url", "").strip()
    ok, msg = test_webhook_connection(url)
    return jsonify({"success": ok, "message": msg})


@app.route("/api/bypass/template_script", methods=["GET"])
def api_bypass_template_script():
    return jsonify({"success": True, "script": GOOGLE_APPS_SCRIPT_TEMPLATE})


@app.route("/api/bypass/config", methods=["GET", "POST"])
def api_bypass_config():
    cfg = load_user_config()
    if request.method == "POST":
        data = request.get_json() or {}
        if "sheet_id" in data:
            cfg["bypass_sheet_id"] = data["sheet_id"].strip()
        if "sheet_gid" in data:
            cfg["bypass_sheet_gid"] = data["sheet_gid"].strip()
        if "webhook_url" in data:
            cfg["bypass_webhook_url"] = data["webhook_url"].strip()
        save_user_config(cfg)
        return jsonify({"success": True, "message": "Đã lưu cấu hình Bypass thành công", "config": cfg})
    else:
        return jsonify({
            "success": True,
            "sheet_id": cfg.get("bypass_sheet_id") or getattr(config, "BYPASS_SHEET_ID", "1Sw-qSbLzvVdcW4rj7ywEZBEzKI6w5M82EQeYJUpdx7M"),
            "sheet_gid": cfg.get("bypass_sheet_gid") or getattr(config, "BYPASS_SHEET_GID", "0"),
            "webhook_url": cfg.get("bypass_webhook_url") or getattr(config, "BYPASS_WEBHOOK_URL", "")
        })


@app.route("/api/bypass/auto_status", methods=["GET"])
def api_bypass_auto_status():
    return jsonify({"success": True, "state": auto_bypass_scheduler.get_status()})


@app.route("/api/bypass/auto_toggle", methods=["POST"])
def api_bypass_auto_toggle():
    data = request.get_json() or {}
    enabled = data.get("enabled", True)
    interval = data.get("interval_minutes", 60)
    cfg = load_user_config()
    cfg["bypass_auto_enabled"] = bool(enabled)
    cfg["bypass_auto_interval"] = int(interval)
    save_user_config(cfg)

    auto_bypass_scheduler.configure(enabled=bool(enabled), interval_minutes=int(interval))
    return jsonify({
        "success": True,
        "message": f"{'Đã BẬT' if enabled else 'Đã TẮT'} cơ chế Auto Hậu kiểm Bypass ({interval} phút/lần)",
        "state": auto_bypass_scheduler.get_status()
    })


@app.route("/api/bypass/auto_run_now", methods=["POST"])
def api_bypass_auto_run_now():
    ok, msg = auto_bypass_scheduler.trigger_run_now()
    return jsonify({"success": ok, "message": msg})


@app.route("/api/bypass/review_failed_now", methods=["POST"])
def api_bypass_review_failed_now():
    ok, msg = auto_bypass_scheduler.trigger_review_failed_now()
    return jsonify({"success": ok, "message": msg})


@app.route("/api/bypass/export_excel", methods=["GET"])
def api_bypass_export_excel():
    cfg = load_user_config()
    sheet_id = cfg.get("bypass_sheet_id") or getattr(config, "BYPASS_SHEET_ID", "1Sw-qSbLzvVdcW4rj7ywEZBEzKI6w5M82EQeYJUpdx7M")
    gid = cfg.get("bypass_sheet_gid") or getattr(config, "BYPASS_SHEET_GID", "0")
    sheet_data = fetch_bypass_data(sheet_id=sheet_id, gid=gid)
    rows = sheet_data.get("rows", [])
    if not rows:
        return jsonify({"success": False, "error": "Không có dữ liệu để xuất"}), 400

    # Lấy thêm các kết quả đã chạy trong memory nếu có
    st = bypass_manager.get_status()
    mem_results = {r["shd"]: r for r in st.get("results", [])}

    export_rows = []
    for r in rows:
        shd = r.get("shd")
        hau_kiem = r.get("hau_kiem")
        suy_hao = r.get("suy_hao")
        tap_diem = r.get("tap_diem", "")
        if shd in mem_results:
            hau_kiem = mem_results[shd].get("hau_kiem")
            suy_hao = mem_results[shd].get("suy_hao")
            tap_diem = mem_results[shd].get("tap_diem") or tap_diem

        export_rows.append({
            "ID": r.get("id"),
            "Tác Vụ": r.get("tac_vu"),
            "Email": r.get("email"),
            "MSNV": r.get("msnv"),
            "Account Inside": r.get("account_inside"),
            "SHD": shd,
            "Nguyên Nhân 1": r.get("nguyen_nhan_1"),
            "Nguyên Nhân 2": r.get("nguyen_nhan_2"),
            "Ngày Cập Nhật": r.get("ngay_cap_nhat"),
            "Thao Tác": r.get("thao_tac"),
            "Hậu kiểm": hau_kiem,
            "Suy Hao Hậu Kiểm": suy_hao,
            "Tập Điểm (Cột N)": tap_diem
        })

    df = pd.DataFrame(export_rows)
    output = io.BytesIO()
    with pd.ExcelWriter(output, engine='openpyxl') as writer:
        df.to_excel(writer, index=False, sheet_name="Bypass_Hau_Kiem")
    output.seek(0)
    filename = f"Bypass_Hau_Kiem_{datetime.now().strftime('%Y%m%d_%H%M%S')}.xlsx"
    return send_file(output, as_attachment=True, download_name=filename,
                     mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")


def _sched_run_import(chi_nhanh):
    cfg = load_user_config()
    import importlib
    from modules import inside_import
    importlib.reload(inside_import)

    def on_file(path):
        return _import_ton_bao_tri_file(path, chi_nhanh)

    kwargs = {
        "account": cfg.get("inside_account") or None,
        "password": cfg.get("inside_password") or None,
        "use_otp": cfg.get("use_inside_otp", True),
        "totp_secret": cfg.get("totp_secret") or None,
    }
    inside_import.run_auto_import(on_file, **kwargs)
    res = inside_import.get_state()
    if res["status"] == "done":
        return True, (res.get("result") or {}).get("message", "Import xong")
    return False, (res.get("result") or {}).get("error") or f"Import kết thúc: {res['status']}"


def _sched_post(path, payload):
    with app.test_client() as c:
        r = c.post(
            path,
            json=payload,
            environ_base={_INTERNAL_SCHEDULER_ENV_KEY: _INTERNAL_SCHEDULER_TOKEN},
        )
        return r.get_json() or {"success": False, "error": f"HTTP {r.status_code}"}


def _sched_job_state():
    with _job_lock:
        return {
            "running": _job_running,
            "status": _job_status,
            "progress": _job_progress,
            "total": _job_total,
            "current_contract": _job_current_contract,
            "step_msg": _job_step_msg,
            "results": list(_job_results),
        }


def _sched_ensure_login(force_reset: bool = True):
    """
    Đảm bảo đã đăng nhập hệ thống phân tích MYBAE.
    Với force_reset=True (mặc định trong các lịch tự động), hệ thống chủ động reset trình duyệt,
    xác minh phiên đăng nhập thực tế và tự đăng nhập lại nếu phiên bị hết hạn.
    """
    global _login_status, _login_message
    from modules.auth import check_active_session
    cfg = load_user_config()

    if not force_reset and is_logged_in() and check_active_session():
        _login_status = "ok"
        return True, "Đã đăng nhập sẵn (Phiên hợp lệ)"

    log.info("🔄 Tiến hành reset trình duyệt & kiểm tra phiên MYBAE trước khi chạy lịch...")
    force_kill_driver()
    _login_status = "pending"
    try:
        ok, msg = login(
            email_addr=cfg.get("email") or None,
            email_pass=cfg.get("email_password") or None,
            step_callback=lambda m: log.info(f"Login Step: {m}"),
            otp_method="auto"
        )
    except Exception as e:
        force_kill_driver()
        _login_status, _login_message = "error", str(e)
        return False, f"Lỗi đăng nhập MYBAE: {e}"
    if ok and msg != "waiting_otp":
        _login_status, _login_message = "ok", msg
        return True, msg
    _login_status = "waiting_otp" if ok else "error"
    _login_message = msg
    return False, "Cần nhập OTP thủ công" if ok else msg


def _q360_eligible_contracts():
    """
    HĐ đủ điều kiện cho Toàn trình 360 Quality: có lịch sử phân tích TRƯỚC bảo trì
    do Toàn trình tự động tạo ra. Gom theo bảng Bảo Trì (bt / bt_[donvi]).
    Trả về {table: {"branch": str, "hds": {SO_HD: before_ts_gan_nhat}, "done_after": {SO_HD: after_ts_gan_nhat}}}.
    """
    from modules.quality360_auto import is_auto_flow_run
    groups = {}
    after_by_hd = {}
    for run in load_history():
        ts = run.get("timestamp", "")
        if run.get("data_source") == "bao_tri":
            for item in run.get("results", []):
                if item.get("status") == "error":
                    continue
                so_hd = (item.get("so_hd") or "").strip().upper()
                if so_hd and ts > after_by_hd.get(so_hd, ""):
                    after_by_hd[so_hd] = ts
            continue
        if not is_auto_flow_run(run):
            continue
        branch = run.get("chi_nhanh", "") or ""
        table = branch_manager.get_bt_table_name(branch)
        grp = groups.setdefault(table, {"branch": "SG01" if branch_manager.is_sg01_branch(branch) else branch, "hds": {}, "done_after": {}})
        for item in run.get("results", []):
            if item.get("status") == "error":
                continue
            so_hd = (item.get("so_hd") or "").strip().upper()
            if so_hd and ts > grp["hds"].get(so_hd, ""):
                grp["hds"][so_hd] = ts
    for grp in groups.values():
        grp["done_after"] = {hd: after_by_hd[hd] for hd in grp["hds"] if hd in after_by_hd}
    return {k: v for k, v in groups.items() if v["hds"]}


def _q360_save_config(enabled, run_time, analysis_mode="compact", date_from="", date_to=""):
    cfg = load_user_config()
    cfg["q360_auto_enabled"] = bool(enabled)
    cfg["q360_auto_time"] = run_time
    cfg["q360_analysis_mode"] = analysis_mode
    cfg["q360_date_from"] = date_from
    cfg["q360_date_to"] = date_to
    save_user_config(cfg)


from modules.quality360_auto import quality360_scheduler


@app.route("/api/q360/auto_status", methods=["GET"])
def api_q360_auto_status():
    return jsonify({"success": True, "state": quality360_scheduler.get_status()})


@app.route("/api/q360/auto_config", methods=["POST"])
def api_q360_auto_config():
    data = request.get_json() or {}
    quality360_scheduler.configure(
        enabled=data.get("enabled"),
        run_time=data.get("run_time"),
        analysis_mode=data.get("analysis_mode"),
        date_from=data.get("date_from"),
        date_to=data.get("date_to"),
    )
    return jsonify({"success": True, "state": quality360_scheduler.get_status()})


@app.route("/api/q360/run_now", methods=["POST"])
def api_q360_run_now():
    ok, msg = quality360_scheduler.trigger_now()
    return jsonify({"success": ok, "message": msg, "coordinator": task_coordinator.get_status()}), (200 if ok else 400)


@app.route("/api/coordinator/status", methods=["GET"])
def api_coordinator_status():
    return jsonify({"success": True, "coordinator": task_coordinator.get_status()})


@app.route("/api/q360/cancel", methods=["POST"])
def api_q360_cancel():
    quality360_scheduler.cancel()
    return jsonify({"success": True, "message": "Đã gửi lệnh dừng Toàn trình 360 Quality"})


@app.route("/api/q360/preview", methods=["GET"])
def api_q360_preview():
    try:
        return jsonify({"success": True, **quality360_scheduler.preview()})
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500


def start_scheduler():
    scheduler.start({
        "ensure_login": _sched_ensure_login,
        "busy": lambda: (inside_import._running or inside_fpt._auto_note_running or _job_running
                         or bypass_manager.is_running() or quality360_scheduler.is_running()),
        "run_import": _sched_run_import,
        "filter": lambda p: _sched_post("/api/filter", p),
        "job_state": _sched_job_state,
        "note": lambda p: _sched_post("/api/auto_note/start", p),
        "note_running": lambda: inside_fpt._auto_note_running,
    })

    # Khởi động cơ chế Auto Bypass định kỳ (1 tiếng / lần)
    cfg = load_user_config()
    auto_bypass_scheduler.set_hooks(
        login_hook=_sched_ensure_login,
        get_config_hook=load_user_config,
        busy_hook=lambda: (inside_import._running or inside_fpt._auto_note_running or _job_running
                           or quality360_scheduler.is_running())
    )
    auto_bypass_scheduler.configure(
        enabled=cfg.get("bypass_auto_enabled", True),
        interval_minutes=cfg.get("bypass_auto_interval", 60)
    )
    auto_bypass_scheduler.start()

    # Toàn trình 360 Quality: phân tích Bảo Trì tự động mỗi ngày lúc 12:00
    from modules.supabase_db import get_bt_contracts_by_hd
    def _q360_cancel_job():
        global _job_cancel_requested
        _job_cancel_requested = True

    quality360_scheduler.set_hooks(
        eligible=_q360_eligible_contracts,
        fetch_bt=get_bt_contracts_by_hd,
        busy=lambda: (inside_import._running or inside_fpt._auto_note_running or _job_running
                      or bypass_manager.is_running() or scheduler.get_state().get("running")),
        ensure_login=_sched_ensure_login,
        filter=lambda p: _sched_post("/api/filter", p),
        job_state=_sched_job_state,
        cancel_job=_q360_cancel_job,
    )
    quality360_scheduler.configure(
        enabled=cfg.get("q360_auto_enabled", True),
        run_time=cfg.get("q360_auto_time", "12:00"),
        analysis_mode=cfg.get("q360_analysis_mode", "compact"),
        date_from=cfg.get("q360_date_from", ""),
        date_to=cfg.get("q360_date_to", ""),
    )
    quality360_scheduler.set_hooks(on_config_change=_q360_save_config)
    quality360_scheduler.start()
    if _get_ton_tk_schedule_config().get("enabled"):
        _ensure_ton_tk_scheduler_started()
    _dashboard_ops_service.maybe_autostart_lt_auto_scheduler()


# ============================================================
#   TỔNG QUAN (READ-ONLY OVERVIEW ENDPOINT)
# ============================================================
try:
    from zoneinfo import ZoneInfo as _OverviewZoneInfo
    _OVERVIEW_TZ = _OverviewZoneInfo("Asia/Ho_Chi_Minh")
except Exception:
    from datetime import timezone as _ov_tz, timedelta as _ov_td
    _OVERVIEW_TZ = _ov_tz(_ov_td(hours=7))

_OVERVIEW_CACHE_MAX_KEYS = 50
_OVERVIEW_HISTORY_TTL = 30.0
_OVERVIEW_SUPA_TTL = 60.0
_overview_cache_lock = threading.Lock()
_overview_history_cache = {}
_overview_supa_cache = {}


def _ov_cache_set(store: dict, key, value):
    if key not in store and len(store) >= _OVERVIEW_CACHE_MAX_KEYS:
        oldest_key = next(iter(store))
        store.pop(oldest_key, None)
    store[key] = value


def _ov_norm_branch(val: str) -> str:
    import unicodedata
    import re as _re
    if not val:
        return ""
    s = str(val).strip().lower()
    s = unicodedata.normalize("NFD", s)
    s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn")
    s = s.replace("đ", "d")
    s = _re.sub(r"sai\s*gon", "sg", s)
    s = _re.sub(r"\s+", "", s)
    s = _re.sub(r"^sg0?1$", "sg01", s)
    return s


def _ov_parse_vn_dt(ts_str: str):
    if not ts_str:
        return None
    s = str(ts_str).strip()
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S", "%d/%m/%Y %H:%M:%S", "%d/%m/%Y %H:%M", "%Y-%m-%d", "%d/%m/%Y"):
        try:
            dt = datetime.strptime(s[:19] if len(s) >= 19 and fmt.endswith("%S") else s, fmt)
            return dt.replace(tzinfo=_OVERVIEW_TZ)
        except Exception:
            pass
    try:
        dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            return dt.replace(tzinfo=_OVERVIEW_TZ)
        return dt.astimezone(_OVERVIEW_TZ)
    except Exception:
        return None


def _ov_extract_rx(pwr_str):
    import re as _re
    if pwr_str is None:
        return None
    m = _re.search(r"[-+]?\d+\.?\d*", str(pwr_str))
    if not m:
        return None
    try:
        return float(m.group(0))
    except Exception:
        return None


def _ov_is_c2_suy_hao(r: dict) -> bool:
    cb = str(r.get("canh_bao") or "")
    cxl = str(r.get("can_xu_ly") or "")
    rot_str = str(r.get("doi_chieu_rot_mang") or "")
    client_str = str(r.get("phan_tich_client") or "")
    all_text = f"{cb} | {cxl} | {rot_str} | {client_str}".lower()
    if "suy hao không đạt chuẩn" in all_text or "vượt ngưỡng -23.5" in all_text or "suy hao cao" in all_text:
        return True
    v = _ov_extract_rx(r.get("cong_suat_thu"))
    if v is not None:
        vp = -abs(v) if abs(v) >= 0.001 else 0.0
        if vp < -23.5:
            return True
    return False


def _ov_classify_criteria(r: dict):
    import re as _re
    cb = str(r.get("canh_bao") or "")
    cxl = str(r.get("can_xu_ly") or "")
    rot_str = str(r.get("doi_chieu_rot_mang") or "")
    client_str = str(r.get("phan_tich_client") or "")
    so_rot = str(r.get("so_lan_rot") or "")
    all_text = f"{cb} | {cxl} | {rot_str} | {client_str}".lower()

    c1 = (
        "sóng wifi yếu" in all_text or "thu phát kém" in all_text or
        "thiết bị kém" in client_str.lower() or "tbi wf kém" in client_str.lower() or
        "bắt kém" in client_str.lower() or "wifi kém" in all_text or "wifi yếu" in all_text
    )
    c2 = _ov_is_c2_suy_hao(r)
    c3 = False
    if (
        "các lần kết nối không ổn định" in all_text or "rớt kết nối liên tục" in all_text or
        "rớt liên tục" in all_text or "lịch sử kết nối rớt liên tục" in all_text
    ):
        c3 = True
    else:
        m_r = _re.search(r"\d+", so_rot)
        if m_r and int(m_r.group(0)) >= 2:
            c3 = True
        elif "ra mạng" in rot_str.lower() and "ngày" in rot_str.lower():
            c3 = True
    c4 = (
        "lâu ngày chưa tắt mở" in all_text or "chưa tắt mở" in all_text or
        "thiết bị chính sử dụng lâu ngày" in all_text or
        "tắt mở thiết bị thường xuyên" in all_text or "khởi động lại thiết bị" in all_text
    )
    return c1, c2, c3, c4


def _ov_delta_pct(cur, prev):
    if cur is None or prev is None or prev == 0:
        return None
    return round(((cur - prev) / prev) * 100.0, 1)


def _ov_get_supabase_cached(norm_branch: str, raw_branch: str):
    now_mono = time.monotonic()
    with _overview_cache_lock:
        entry = _overview_supa_cache.get(norm_branch)
        if entry and (now_mono - entry["ts"]) < _OVERVIEW_SUPA_TTL:
            return entry["data"]

    from modules.supabase_db import fetch_all_records, extract_row_fields
    branch_arg = raw_branch or None
    if norm_branch:
        known_branches = {_ov_norm_branch(b) for b in (branch_manager.load_branches() or [])}
        known_branches.add("sg01")
        if norm_branch not in known_branches:
            payload = {
                "ton_bt_count": 0,
                "ton_bt_reason": None,
                "ton_tg_tao_map": {},
                "ton_so_hd_set": set(),
            }
            with _overview_cache_lock:
                _ov_cache_set(_overview_supa_cache, norm_branch, {"ts": now_mono, "data": payload})
            return payload

    ton_bt_count = None
    ton_bt_reason = None
    ton_tg_tao_map = {}
    ton_so_hd_set = set()

    try:
        ton_recs = fetch_all_records("ton_bao_tri", branch=branch_arg) or []
        matched_ton = 0
        for rec in ton_recs:
            if norm_branch:
                rec_b = _ov_norm_branch(rec.get("chi_nhanh") or (rec.get("data") or {}).get("chi_nhanh") or "")
                if rec_b != norm_branch:
                    continue
            matched_ton += 1
            so_hd, _, _, tg_tao = extract_row_fields(rec, table="ton_bao_tri")
            shd_u = (so_hd or "").strip().upper()
            if shd_u:
                ton_so_hd_set.add(shd_u)
                if tg_tao and shd_u not in ton_tg_tao_map:
                    ton_tg_tao_map[shd_u] = tg_tao
        ton_bt_count = matched_ton
    except Exception as e:
        ton_bt_reason = f"Không đọc được bảng ton_bao_tri: {e}"

    payload = {
        "ton_bt_count": ton_bt_count,
        "ton_bt_reason": ton_bt_reason,
        "ton_tg_tao_map": ton_tg_tao_map,
        "ton_so_hd_set": ton_so_hd_set,
    }
    with _overview_cache_lock:
        _ov_cache_set(_overview_supa_cache, norm_branch, {"ts": now_mono, "data": payload})
    return payload


def _ov_build_history_part(norm_branch: str, raw_branch: str, rng: str, date_from: str = "", date_to: str = ""):
    from datetime import timedelta
    now_vn = datetime.now(_OVERVIEW_TZ)
    today_start = now_vn.replace(hour=0, minute=0, second=0, microsecond=0)
    is_hourly = False

    if rng == "custom" and date_from and date_to:
        df_dt = _ov_parse_vn_dt(date_from)
        dt_dt = _ov_parse_vn_dt(date_to)
        if df_dt is not None and dt_dt is not None and df_dt <= dt_dt:
            cur_start = df_dt.replace(hour=0, minute=0, second=0, microsecond=0)
            cur_end_day = dt_dt.replace(hour=23, minute=59, second=59, microsecond=999999)
            cur_end = min(cur_end_day, now_vn) if dt_dt.date() == now_vn.date() else cur_end_day
            n_days = max(1, (dt_dt.date() - df_dt.date()).days + 1)
            prev_start = cur_start - timedelta(days=n_days)
            prev_end = cur_start - timedelta(seconds=1)
            if n_days == 1:
                is_hourly = True
                max_h = now_vn.hour if dt_dt.date() == now_vn.date() else 23
                bucket_keys = [f"{h:02d}:00" for h in range(max_h + 1)]
            else:
                bucket_keys = [(cur_start + timedelta(days=i)).strftime("%Y-%m-%d") for i in range(n_days)]
        else:
            rng = "7d"

    if rng == "today":
        is_hourly = True
        cur_start = today_start
        cur_end = now_vn
        prev_start = today_start - timedelta(days=1)
        prev_end = now_vn - timedelta(days=1)
        bucket_keys = [f"{h:02d}:00" for h in range(now_vn.hour + 1)]
    elif rng == "30d":
        cur_start = today_start - timedelta(days=29)
        cur_end = now_vn
        prev_start = cur_start - timedelta(days=30)
        prev_end = cur_end - timedelta(days=30)
        bucket_keys = [(cur_start + timedelta(days=i)).strftime("%Y-%m-%d") for i in range(30)]
    elif rng != "custom":
        rng = "7d"
        cur_start = today_start - timedelta(days=6)
        cur_end = now_vn
        prev_start = cur_start - timedelta(days=7)
        prev_end = cur_end - timedelta(days=7)
        bucket_keys = [(cur_start + timedelta(days=i)).strftime("%Y-%m-%d") for i in range(7)]

    supa_info = _ov_get_supabase_cached(norm_branch, raw_branch)
    history = load_history() or []
    note_history = inside_fpt.load_note_history() or []

    excluded_runs = 0
    branch_so_hd_set = set(supa_info["ton_so_hd_set"])

    cur_items = []
    prev_items = []
    recent_analysis_runs = []

    for run in history:
        run_branch_raw = (run.get("chi_nhanh") or "").strip()
        run_dt = _ov_parse_vn_dt(run.get("timestamp", ""))
        if run_dt is None:
            continue
        in_cur = (cur_start <= run_dt <= cur_end)
        in_prev = (prev_start <= run_dt <= prev_end)
        if not in_cur and not in_prev:
            continue

        run_results = run.get("results") or []

        matched_results = []
        if norm_branch:
            if run_branch_raw:
                if _ov_norm_branch(run_branch_raw) != norm_branch:
                    continue
                matched_results = run_results
            else:
                # Kiểm tra từng result có trường chi_nhanh hay không; nếu thiếu chi_nhanh thì loại
                has_any_branch_field = False
                for r in run_results:
                    rb = (r.get("chi_nhanh") or "").strip()
                    if rb:
                        has_any_branch_field = True
                        if _ov_norm_branch(rb) == norm_branch:
                            matched_results.append(r)
                if not has_any_branch_field:
                    if in_cur:
                        excluded_runs += 1
                    continue
                if not matched_results:
                    continue
        else:
            matched_results = run_results

        for r in matched_results:
            shd = (r.get("so_hd") or "").strip().upper()
            if shd:
                branch_so_hd_set.add(shd)

        if in_cur:
            recent_analysis_runs.append((run_dt, run, matched_results))
            for r in matched_results:
                cur_items.append((run_dt, run, r))
        elif in_prev:
            for r in matched_results:
                prev_items.append((run_dt, run, r))

    # Bucket counters
    buckets = {
        k: {"analyzed": 0, "need_action": 0, "analysis_errors": 0, "warnings": 0, "c2_suy_hao": 0}
        for k in bucket_keys
    }

    def _bucket_key(dt):
        return f"{dt.hour:02d}:00" if is_hourly else dt.strftime("%Y-%m-%d")

    def _agg(items, fill_buckets=False):
        analyzed = len(items)
        need_action = 0
        analysis_errors = 0
        warnings = 0
        c1_cnt = c2_cnt = c3_cnt = c4_cnt = 0
        emp_map = {}

        for dt, run, r in items:
            is_err = (r.get("status") == "error")
            cxl = str(r.get("can_xu_ly") or "").strip()
            cb = str(r.get("canh_bao") or "").strip()
            has_need = (not is_err) and bool(cxl) and cxl != "—"
            has_warn = bool(cb) and cb != "—"

            if is_err:
                analysis_errors += 1
            if has_need:
                need_action += 1
            if has_warn:
                warnings += 1

            c1, c2, c3, c4 = _ov_classify_criteria(r)
            if c1: c1_cnt += 1
            if c2: c2_cnt += 1
            if c3: c3_cnt += 1
            if c4: c4_cnt += 1

            if fill_buckets:
                bk = _bucket_key(dt)
                if bk in buckets:
                    buckets[bk]["analyzed"] += 1
                    if is_err: buckets[bk]["analysis_errors"] += 1
                    if has_need: buckets[bk]["need_action"] += 1
                    if has_warn: buckets[bk]["warnings"] += 1
                    if c2: buckets[bk]["c2_suy_hao"] += 1

                nv = (r.get("nhan_vien") or "KXD").strip()
                br_label = (r.get("chi_nhanh") or run.get("chi_nhanh") or raw_branch or "SG01").strip()
                ek = (br_label, nv)
                if ek not in emp_map:
                    emp_map[ek] = {
                        "branch": br_label,
                        "nhan_vien": nv,
                        "total_contracts": 0,
                        "total_violations": 0,
                        "contracts_with_warn": 0,
                    }
                em = emp_map[ek]
                em["total_contracts"] += 1
                v_sum = int(c1) + int(c2) + int(c3) + int(c4)
                em["total_violations"] += v_sum
                if v_sum > 0:
                    em["contracts_with_warn"] += 1

        rate = round((c2_cnt / analyzed) * 100.0, 1) if analyzed > 0 else 0.0
        return {
            "analyzed": analyzed,
            "need_action": need_action,
            "analysis_errors": analysis_errors,
            "warnings": warnings,
            "c1": c1_cnt, "c2": c2_cnt, "c3": c3_cnt, "c4": c4_cnt,
            "suy_hao_rate": rate,
            "emp_map": emp_map,
        }

    cur_agg = _agg(cur_items, fill_buckets=True)
    prev_agg = _agg(prev_items, fill_buckets=False)

    # Sparklines
    sp_analyzed = [buckets[k]["analyzed"] for k in bucket_keys]
    sp_need = [buckets[k]["need_action"] for k in bucket_keys]
    sp_warn = [buckets[k]["warnings"] for k in bucket_keys]
    sp_err = [buckets[k]["analysis_errors"] for k in bucket_keys]
    sp_suy_hao = [
        round((buckets[k]["c2_suy_hao"] / buckets[k]["analyzed"]) * 100.0, 1)
        if buckets[k]["analyzed"] > 0 else None
        for k in bucket_keys
    ]

    suy_hao_delta = (
        round(cur_agg["suy_hao_rate"] - prev_agg["suy_hao_rate"], 1)
        if prev_agg["analyzed"] > 0 and prev_agg["suy_hao_rate"] != 0
        else None
    )

    error_trend = [
        {
            "label": k,
            "need_action": buckets[k]["need_action"],
            "warnings": buckets[k]["warnings"],
            "analysis_errors": buckets[k]["analysis_errors"],
            "total": buckets[k]["need_action"] + buckets[k]["warnings"] + buckets[k]["analysis_errors"],
        }
        for k in bucket_keys
    ]

    tot_cur = cur_agg["analyzed"]
    error_groups = [
        {
            "key": "c1_wifi",
            "label": "Sóng Wifi yếu (Thu phát kém)",
            "count": cur_agg["c1"],
            "pct": round((cur_agg["c1"] / tot_cur) * 100.0, 1) if tot_cur > 0 else 0.0,
            "color": "#8b5cf6",
        },
        {
            "key": "c2_suy_hao",
            "label": "Suy hao không đạt chuẩn (< -23.5dBm)",
            "count": cur_agg["c2"],
            "pct": round((cur_agg["c2"] / tot_cur) * 100.0, 1) if tot_cur > 0 else 0.0,
            "color": "#ef4444",
        },
        {
            "key": "c3_rot",
            "label": "Các lần kết nối không ổn định, Rớt kết nối",
            "count": cur_agg["c3"],
            "pct": round((cur_agg["c3"] / tot_cur) * 100.0, 1) if tot_cur > 0 else 0.0,
            "color": "#f59e0b",
        },
        {
            "key": "c4_uptime",
            "label": "Thiết bị chính sử dụng lâu ngày chưa tắt mở",
            "count": cur_agg["c4"],
            "pct": round((cur_agg["c4"] / tot_cur) * 100.0, 1) if tot_cur > 0 else 0.0,
            "color": "#0284c7",
        },
    ]

    # Auto Note KPI & recent note runs
    auto_note_scope = "matched_by_so_hd" if norm_branch else "all"
    auto_note_reason = None
    auto_note_buckets = {k: 0 for k in bucket_keys}
    cur_note_cnt = 0
    prev_note_cnt = 0
    recent_note_runs = []

    if norm_branch and not branch_so_hd_set:
        auto_note_reason = "Chưa có danh sách SHĐ thuộc chi nhánh để đối chiếu"
        auto_noted_kpi = {
            "value": None,
            "prev_value": None,
            "delta_pct": None,
            "sparkline": None,
            "scope": auto_note_scope,
            "unit": "luot",
            "reason": auto_note_reason,
        }
    else:
        for nrun in note_history:
            ndt = _ov_parse_vn_dt(nrun.get("timestamp", ""))
            if ndt is None:
                continue
            n_results = nrun.get("results") or []
            matched_ok = 0
            for nr in n_results:
                if nr.get("status") != "success":
                    continue
                shd = (nr.get("so_hd") or "").strip().upper()
                if norm_branch and shd not in branch_so_hd_set:
                    continue
                matched_ok += 1

            if cur_start <= ndt <= cur_end:
                cur_note_cnt += matched_ok
                bk = _bucket_key(ndt)
                if bk in auto_note_buckets:
                    auto_note_buckets[bk] += matched_ok
                if not norm_branch or matched_ok > 0:
                    recent_note_runs.append((ndt, nrun, matched_ok))
            elif prev_start <= ndt <= prev_end:
                prev_note_cnt += matched_ok

        auto_noted_kpi = {
            "value": cur_note_cnt,
            "prev_value": prev_note_cnt,
            "delta_pct": _ov_delta_pct(cur_note_cnt, prev_note_cnt),
            "sparkline": [auto_note_buckets[k] for k in bucket_keys],
            "scope": auto_note_scope,
            "unit": "luot",
            "reason": None,
        }

    # Attention items (dedup by so_hd keeping latest, max 8)
    latest_by_shd = {}
    for dt, run, r in sorted(cur_items, key=lambda x: x[0], reverse=True):
        shd = (r.get("so_hd") or "").strip().upper()
        if not shd or shd in latest_by_shd:
            continue
        latest_by_shd[shd] = (dt, run, r)

    attention_candidates = []
    ton_tg_map = supa_info["ton_tg_tao_map"]
    for shd, (dt, run, r) in latest_by_shd.items():
        rx_val = _ov_extract_rx(r.get("cong_suat_thu"))
        cxl = str(r.get("can_xu_ly") or "")
        cb = str(r.get("canh_bao") or "")
        td_str = str(r.get("doi_chieu_tap_diem") or "").strip()
        rot_str = str(r.get("doi_chieu_rot_mang") or "")
        is_ton_src = (run.get("data_source") == "ton_bao_tri")

        priority = None
        group_label = ""
        is_los = (rx_val is not None and (rx_val == 0.0 or rx_val <= -1000.0)) or (
            any(k in f"{cb} {cxl}".lower() for k in ("đứt cáp", "mất tín hiệu"))
        )
        # 1. Tồn > 24H chưa được xử lý (trạng thái Mất Tín Hiệu)
        if is_los:
            ref_dt = _ov_parse_vn_dt(ton_tg_map[shd]) if (is_ton_src and shd in ton_tg_map) else dt
            if ref_dt is not None and (now_vn - ref_dt).total_seconds() > 24 * 3600:
                priority = 1
                group_label = "Tồn >24H (Mất Tín Hiệu)"
        # 2. Tập điểm >= 50% Offline
        if priority is None and td_str.startswith("Cảnh báo tập điểm"):
            priority = 2
            group_label = "Tập điểm >= 50% Offline"
        # 3. Rớt kết nối >= 4 lần trong 24H
        if priority is None:
            import re as _re_rot
            rot_num = None
            for cand_rot in (r.get("so_lan_rot_ket_noi"), r.get("so_lan_rot")):
                if cand_rot is not None:
                    m_rot = _re_rot.search(r"\d+", str(cand_rot))
                    if m_rot:
                        rot_num = int(m_rot.group(0))
                        break
            if rot_num is not None and rot_num >= 4:
                priority = 3
                group_label = f"Rớt kết nối ({rot_num} lần/24H)"

        if priority is not None:
            attention_candidates.append({
                "so_hd": shd,
                "nhan_vien": r.get("nhan_vien") or "—",
                "cong_suat_thu": rx_val,
                "cong_suat_phat": r.get("cong_suat_phat"),
                "xu_ly_loi_tu_dong": r.get("xu_ly_loi_tu_dong") or "—",
                "can_xu_ly": cxl or "—",
                "canh_bao": cb or "—",
                "so_lan_rot": r.get("so_lan_rot"),
                "loai_modem": r.get("loai_modem") or "—",
                "mo_hinh_mang": r.get("mo_hinh_mang") or "—",
                "phien_ban_pm": r.get("phien_ban_pm") or "—",
                "dns_wan": r.get("dns_wan") or "—",
                "doi_chieu_rot_mang": rot_str or "—",
                "doi_chieu_tap_diem": td_str or "—",
                "phan_tich_client": r.get("phan_tich_client") or "—",
                "status": r.get("status") or "ok",
                "error": r.get("error") or "",
                "priority": priority,
                "group_label": group_label,
                "thoi_gian": dt.strftime("%Y-%m-%d %H:%M"),
                "target_tab": "history",
                "_epoch": dt.timestamp(),
            })

    attention_candidates.sort(key=lambda x: (x["priority"], -x["_epoch"]))
    attention_items = [{k: v for k, v in it.items() if k != "_epoch"} for it in attention_candidates[:8]]

    # Top 10 employees
    top_employees = []
    for em in cur_agg["emp_map"].values():
        tot = em["total_contracts"]
        rate = round((em["contracts_with_warn"] / tot) * 100.0, 1) if tot > 0 else 0.0
        top_employees.append({
            "branch": em["branch"],
            "nhan_vien": em["nhan_vien"],
            "total_contracts": tot,
            "total_violations": em["total_violations"],
            "violation_rate": rate,
        })
    top_employees.sort(key=lambda x: (x["total_violations"], x["violation_rate"], x["total_contracts"]), reverse=True)
    top_employees = top_employees[:10]

    # Recent activities (max 10)
    act_list = []
    for dt, run, matched_res in recent_analysis_runs:
        act_list.append({
            "type": "analysis",
            "title": f"Phân tích {len(matched_res)} HĐ ({run.get('data_source') or 'bao_tri'})",
            "detail": run.get("chi_nhanh") or "Tất cả chi nhánh",
            "timestamp": dt.strftime("%Y-%m-%d %H:%M:%S"),
            "status": "ok",
            "_epoch": dt.timestamp(),
        })
    for dt, nrun, matched_ok in recent_note_runs:
        act_list.append({
            "type": "auto_note",
            "title": f"Auto Note Inside ({matched_ok} HĐ thành công)",
            "detail": nrun.get("status") or "done",
            "timestamp": dt.strftime("%Y-%m-%d %H:%M:%S"),
            "status": "error" if nrun.get("status") == "error" else "ok",
            "_epoch": dt.timestamp(),
        })
    act_list.sort(key=lambda x: x["_epoch"], reverse=True)
    recent_activities = [{k: v for k, v in a.items() if k != "_epoch"} for a in act_list[:10]]

    # Chip FPT Inside (lần Note gần nhất)
    fpt_inside_chip = None
    if note_history:
        latest_n = note_history[0]
        fpt_inside_chip = {
            "label": "Lần Note gần nhất",
            "status": latest_n.get("status") or "done",
            "success_count": latest_n.get("success_count", 0),
            "fail_count": latest_n.get("fail_count", 0),
            "timestamp": latest_n.get("timestamp") or "",
        }

    return {
        "history_truncated": False,
        "excluded_runs": excluded_runs,
        "excluded_runs_note": f"Đã loại {excluded_runs} phiên cũ chưa gắn chi nhánh" if excluded_runs > 0 else None,
        "current_period": {"start": cur_start.isoformat(), "end": cur_end.isoformat()},
        "prev_period": {"start": prev_start.isoformat(), "end": prev_end.isoformat()},
        "fpt_inside_chip": fpt_inside_chip,
        "kpis": {
            "ton_bt": {
                "value": supa_info["ton_bt_count"],
                "prev_value": None,
                "delta_pct": None,
                "sparkline": None,
                "reason": supa_info["ton_bt_reason"] or "Chỉ có snapshot hiện tại, chưa có lịch sử theo ngày",
            },
            "analyzed": {
                "value": cur_agg["analyzed"],
                "prev_value": prev_agg["analyzed"],
                "delta_pct": _ov_delta_pct(cur_agg["analyzed"], prev_agg["analyzed"]),
                "sparkline": sp_analyzed,
                "analysis_errors": {
                    "value": cur_agg["analysis_errors"],
                    "prev_value": prev_agg["analysis_errors"],
                    "delta_pct": _ov_delta_pct(cur_agg["analysis_errors"], prev_agg["analysis_errors"]),
                    "sparkline": sp_err,
                },
            },
            "auto_noted": auto_noted_kpi,
            "need_action": {
                "value": cur_agg["need_action"],
                "prev_value": prev_agg["need_action"],
                "delta_pct": _ov_delta_pct(cur_agg["need_action"], prev_agg["need_action"]),
                "sparkline": sp_need,
            },
            "warnings": {
                "value": cur_agg["warnings"],
                "prev_value": prev_agg["warnings"],
                "delta_pct": _ov_delta_pct(cur_agg["warnings"], prev_agg["warnings"]),
                "sparkline": sp_warn,
            },
            "suy_hao_fail_rate": {
                "value": cur_agg["suy_hao_rate"],
                "prev_value": prev_agg["suy_hao_rate"] if prev_agg["analyzed"] > 0 else None,
                "delta_pct": suy_hao_delta,
                "delta_unit": "pp",
                "sparkline": sp_suy_hao,
                "note": "Chưa gồm đứt cáp 0.0 dBm và Rx > -10",
            },
        },
        "error_trend": error_trend,
        "error_groups": error_groups,
        "attention_items": attention_items,
        "top_employees": top_employees,
        "recent_activities": recent_activities,
    }


@app.route("/api/overview", methods=["GET"])
def api_overview():
    rng = (request.args.get("range") or "7d").strip().lower()
    if rng not in ("today", "7d", "30d", "custom"):
        rng = "7d"
    date_from = (request.args.get("date_from") or "").strip()
    date_to = (request.args.get("date_to") or "").strip()
    raw_branch = (request.args.get("branch") or "").strip()
    norm_branch = _ov_norm_branch(raw_branch)

    cache_key = (norm_branch, rng, date_from, date_to)
    now_mono = time.monotonic()
    hist_part = None
    with _overview_cache_lock:
        cached = _overview_history_cache.get(cache_key)
        if cached and (now_mono - cached["ts"]) < _OVERVIEW_HISTORY_TTL:
            hist_part = cached["data"]

    if hist_part is None:
        hist_part = _ov_build_history_part(norm_branch, raw_branch, rng, date_from, date_to)
        with _overview_cache_lock:
            _ov_cache_set(_overview_history_cache, cache_key, {"ts": now_mono, "data": hist_part})

    # Bypass: đọc thẳng bộ nhớ có lock, KHÔNG cache, KHÔNG tải Google Sheet
    bp_state = bypass_manager.get_status()
    bp_auto = auto_bypass_scheduler.get_status()
    bp_rows = [
        {
            "so_hd": r.get("so_hd") or r.get("shd") or "—",
            "ket_qua": r.get("ket_qua") or r.get("result") or r.get("status") or "—",
            "suy_hao": r.get("suy_hao") if r.get("suy_hao") is not None else r.get("rx"),
        }
        for r in (bp_state.get("results") or [])[:10]
    ]
    bypass_summary = {
        "is_running": bool(bp_state.get("is_running")),
        "auto_enabled": bool(bp_auto.get("enabled")),
        "last_run": bp_auto.get("last_run") or bp_state.get("end_time") or "",
        "stats": {
            "total": bp_state.get("total", 0),
            "completed": bp_state.get("completed", 0),
            "dat_count": bp_state.get("dat_count", 0),
            "khong_dat_count": bp_state.get("khong_dat_count", 0),
            "mat_tin_hieu_count": bp_state.get("mat_tin_hieu_count", 0),
            "ha_tang_doi_tac_count": bp_state.get("ha_tang_doi_tac_count", 0),
        },
        "rows": bp_rows,
        "reason": None if (bp_rows or bp_state.get("total", 0) > 0) else "Chưa có phiên hậu kiểm Bypass trong bộ nhớ",
    }

    # MyPT login status (read-only)
    mypt_status = {
        "status": _login_status,
        "message": _login_message,
    }

    return jsonify({
        "success": True,
        "generated_at": datetime.now(_OVERVIEW_TZ).isoformat(),
        "range": rng,
        "branch": raw_branch or None,
        "norm_branch": norm_branch or None,
        "history_truncated": hist_part["history_truncated"],
        "excluded_runs": hist_part["excluded_runs"],
        "excluded_runs_note": hist_part["excluded_runs_note"],
        "current_period": hist_part["current_period"],
        "prev_period": hist_part["prev_period"],
        "connections": {
            "mypt": {
                "status": mypt_status.get("status", "unknown"),
                "message": mypt_status.get("message", ""),
            },
            "fpt_inside": hist_part["fpt_inside_chip"],
        },
        "kpis": hist_part["kpis"],
        "error_trend": hist_part["error_trend"],
        "error_groups": hist_part["error_groups"],
        "attention_items": hist_part["attention_items"],
        "top_employees": hist_part["top_employees"],
        "recent_activities": hist_part["recent_activities"],
        "bypass_summary": bypass_summary,
    })


if __name__ == "__main__":
    config.validate_required_env()
    start_scheduler()
    maybe_autostart_sidecar()
    maybe_autostart_ton_scheduler()
    from modules.dashboard_kpis_service import maybe_warmup_kpis_cache
    maybe_warmup_kpis_cache()
    from modules.dashboard_kpis_importer import maybe_autostart_kpi_scheduler
    maybe_autostart_kpi_scheduler()
    from modules.bc_kpis_tong_quan_zalo import maybe_autostart_scheduler as maybe_autostart_bc_kpis_scheduler
    maybe_autostart_bc_kpis_scheduler()
    from modules.bc_ton_realtime_zalo import maybe_autostart_scheduler as maybe_autostart_bc_ton_scheduler
    maybe_autostart_bc_ton_scheduler()
    from modules.realtime_progress_service import maybe_autostart_rt_scheduler
    maybe_autostart_rt_scheduler()
    from modules.bc_tien_do_realtime_zalo import maybe_autostart_scheduler as maybe_autostart_bc_tien_do_scheduler
    maybe_autostart_bc_tien_do_scheduler()
    display_host = "localhost" if APP_HOST in ("127.0.0.1", "0.0.0.0") else APP_HOST
    log.info(f"🚀 MYBAE AUTO Dashboard khởi động tại http://{display_host}:{FLASK_PORT} (bind {APP_HOST})")
    def open_browser():
        time.sleep(1.2)
        import webbrowser
        webbrowser.open(f"http://{display_host}:{FLASK_PORT}")
    threading.Thread(target=open_browser, daemon=True).start()
    app.run(host=APP_HOST, port=FLASK_PORT, debug=False, threaded=True)

"""
api/index.py – Entrypoint mỏng cho Vercel Serverless (CHƯA DEPLOY).
- Không nạp `app.py`, `selenium`, `pandas`, `pyzbar`.
- Chỉ đăng ký `/api/auth/*`, `/api/task/mobile-app/*`, `/api/app/*`.
- Chặn kép allowlist: mọi đường dẫn ngoài 3 tiền tố trên đều trả cứng HTTP 404.
"""
from __future__ import annotations

import os
import re
import sys

_ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _ROOT_DIR not in sys.path:
    sys.path.insert(0, _ROOT_DIR)

from flask import Flask, jsonify, request
from modules.app_meta_api import app_meta_bp
from modules.auth_app import auth_bp
from modules.auth_state import AuthStateUnavailableError
from modules.flow_action_api import flow_action_bp
from modules.mobile_app_api import mobile_app_bp

_ALLOWED_PATH_RE = re.compile(r"^/api/(auth|task/mobile-app|flow-action|app)(/|$)")

app = Flask(__name__)
app.secret_key = (
    os.getenv("FLASK_SECRET_KEY")
    or os.getenv("AUTH_SECRET_KEY")
    or os.urandom(32)
)

app.register_blueprint(auth_bp)
app.register_blueprint(mobile_app_bp)
app.register_blueprint(flow_action_bp)
app.register_blueprint(app_meta_bp)


@app.before_request
def _strict_allowlist_guard():
    path = request.path or ""
    if not _ALLOWED_PATH_RE.match(path):
        return jsonify({"success": False, "error": "Not found"}), 404
    return None


@app.errorhandler(AuthStateUnavailableError)
def _handle_state_unavailable(_exc: AuthStateUnavailableError):
    return (
        jsonify({"success": False, "error": "Hệ thống xác thực tạm thời bận, vui lòng thử lại sau"}),
        503,
    )

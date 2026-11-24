"""
app_meta_api.py – Endpoint công khai `/api/app/version` kiểm tra phiên bản tối thiểu (ép cập nhật APK).
"""
from __future__ import annotations

import os
from flask import Blueprint, jsonify, make_response, request
from modules.auth_app import (
    IP_CHECK_LIMIT,
    IP_CHECK_WINDOW_SEC,
    _apply_auth_cors,
    _check_rate_window,
    _get_client_ip,
)
from modules.auth_state import AuthStateUnavailableError

app_meta_bp = Blueprint("app_meta", __name__, url_prefix="/api/app")


@app_meta_bp.after_request
def _cors_and_headers(response):
    response.headers["Cache-Control"] = "no-store, max-age=0"
    return _apply_auth_cors(response)


@app_meta_bp.route("/version", methods=["GET", "OPTIONS"])
def get_app_version():
    if request.method == "OPTIONS":
        return make_response("", 204)

    ip = _get_client_ip()
    try:
        if not _check_rate_window("app_version", ip, IP_CHECK_LIMIT, IP_CHECK_WINDOW_SEC):
            return jsonify({"success": False, "error": "Thao tác quá nhanh, vui lòng thử lại sau"}), 429
    except AuthStateUnavailableError:
        return jsonify({"success": False, "error": "Hệ thống tạm thời bận, vui lòng thử lại sau"}), 503

    min_version = (os.getenv("MOBILE_APP_MIN_VERSION") or "2.0.0").strip()
    latest_version = (os.getenv("MOBILE_APP_LATEST_VERSION") or min_version).strip()
    try:
        min_version_code = max(1, int((os.getenv("MOBILE_APP_MIN_VERSION_CODE") or "2").strip()))
    except ValueError:
        min_version_code = 2
    update_url = (os.getenv("MOBILE_APP_UPDATE_URL") or "").strip()
    msg_vi = (
        os.getenv("MOBILE_APP_FORCE_UPDATE_MSG_VI")
        or "Phiên bản ứng dụng đã cũ và không còn tương thích chuẩn bảo mật mới. Vui lòng cập nhật phiên bản mới nhất để tiếp tục."
    ).strip()
    msg_en = (
        os.getenv("MOBILE_APP_FORCE_UPDATE_MSG_EN")
        or "This app version is outdated and no longer supported. Please update to the latest version to continue."
    ).strip()

    return (
        jsonify(
            {
                "success": True,
                "min_version": min_version,
                "min_version_code": min_version_code,
                "latest_version": latest_version,
                "update_url": update_url,
                "message_vi": msg_vi,
                "message_en": msg_en,
            }
        ),
        200,
    )

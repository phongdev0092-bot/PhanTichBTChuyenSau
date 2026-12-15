"""
flow_action_api.py – Flask Blueprint cho phân hệ Flow Action (Giao / Nhận Việc & Thông Báo).

Bảo mật:
- Mọi endpoint dưới /api/flow-action/* bắt buộc phiên đăng nhập hợp lệ (_verify_current_session).
- Mọi request POST bắt buộc Content-Type: application/json và kiểm tra Origin/Referer (CSRF).
- Email người thực hiện luôn lấy từ phiên xác thực phía server (g.flow_action_user["email"]).
- /staff chỉ trả các trường hiển thị cơ bản (email, inside, name, code, partner, block), tuyệt đối không lộ dữ liệu nhạy cảm.
"""
from __future__ import annotations

import logging
import re
import unicodedata
from typing import Any

from flask import Blueprint, g, jsonify, make_response, request

import config
from modules.auth_app import _apply_auth_cors, _verify_current_session
from modules.auth_state import AuthStateUnavailableError
from modules.mobile_app_api import (
    _check_mobile_post_csrf,
    _csv_cache,
    _csv_cache_lock,
    _fetch_sheet_rows,
    _post_gas,
)

log = logging.getLogger("flow_action_api")

flow_action_bp = Blueprint("flow_action", __name__, url_prefix="/api/flow-action")

_GIAO_VIEC_SCHEMA: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("maViec", ("mã việc", "ma viec", "id", "ma_viec")),
    ("ngayGiao", ("ngày giao", "ngay giao", "ngay_giao", "created_at", "ngày tạo")),
    ("nguoiGiaoMail", ("người giao mail", "nguoi giao mail", "nguoi_giao_mail", "assigner_email")),
    ("nguoiGiaoTen", ("người giao tên", "nguoi giao ten", "nguoi_giao_ten", "assigner_name")),
    ("nhanSuMail", ("nhân sự mail", "nhan su mail", "nhan_su_mail", "mail", "email", "assignee_email")),
    ("insideAccount", ("inside account", "inside_account", "account inside", "inside")),
    ("nhanSuTen", ("nhân sự tên", "nhan su ten", "nhan_su_ten", "họ tên", "tên nhân sự", "assignee_name")),
    ("noiDungGiao", ("nội dung giao", "noi dung giao", "noi_dung_giao", "nội dung", "task_content")),
    ("hanXuLy", ("hạn xử lý", "han xu ly", "han_xu_ly", "deadline", "due_at")),
    ("tinhTrang", ("tình trạng", "tinh trang", "tinh_trang", "trạng thái", "status")),
    ("thoiGianNhan", ("thời gian nhận", "thoi gian nhan", "thoi_gian_nhan", "accepted_at")),
    ("ketQuaXuLy", ("kết quả xử lý", "ket qua xu ly", "ket_qua_xu_ly", "kết quả", "resolution_note")),
    ("thoiGianHoanThanh", ("thời gian hoàn thành", "thoi gian hoan thanh", "thoi_gian_hoan_thanh", "completed_at")),
)

_THONG_BAO_SCHEMA: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("id", ("id", "mã thông báo", "ma thong bao")),
    ("thoiGian", ("thời gian", "thoi gian", "thoi_gian", "created_at")),
    ("nguoiNhanMail", ("người nhận mail", "nguoi nhan mail", "nguoi_nhan_mail", "mail", "email")),
    ("nguoiGuiMail", ("người gửi mail", "nguoi gui mail", "nguoi_gui_mail")),
    ("nguoiGuiTen", ("người gửi tên", "nguoi gui ten", "nguoi_gui_ten")),
    ("maViec", ("mã việc", "ma viec", "ma_viec")),
    ("loai", ("loại", "loai", "type")),
    ("tieuDe", ("tiêu đề", "tieu de", "tieu_de", "title")),
    ("noiDung", ("nội dung", "noi dung", "noi_dung", "message")),
    ("daDoc", ("đã đọc", "da doc", "da_doc", "is_read", "read")),
)


@flow_action_bp.before_request
def _enforce_flow_action_auth():
    if request.method == "OPTIONS":
        return _apply_auth_cors(make_response("", 204))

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
                jsonify({"ok": False, "error": "Chỉ chấp nhận yêu cầu định dạng application/json."}),
                415,
            )

    g.flow_action_user = user
    return None


@flow_action_bp.after_request
def _after_flow_action_request(response):
    return _apply_auth_cors(response)


def _norm_header(val: str) -> str:
    s = unicodedata.normalize("NFC", str(val or "").strip()).lower()
    return re.sub(r"\s+", " ", s)


def _norm_email(val: Any) -> str:
    return str(val or "").strip().lower()


def _resolve_col_map(
    header_row: list[str], schema: tuple[tuple[str, tuple[str, ...]], ...]
) -> dict[str, int]:
    norm_headers = [_norm_header(h) for h in header_row]
    col_map: dict[str, int] = {}
    for key, aliases in schema:
        for alias in aliases:
            target = _norm_header(alias)
            if target in norm_headers:
                col_map[key] = norm_headers.index(target)
                break
    return col_map


def _cell(row: list[str], col_map: dict[str, int], key: str) -> str:
    idx = col_map.get(key)
    if idx is None or idx >= len(row):
        return ""
    return str(row[idx] or "").strip()


def _invalidate_flow_action_cache() -> None:
    keys = (
        f"{config.GIAO_VIEC_SHEET_ID}:{config.GIAO_VIEC_GID}",
        f"{config.GIAO_VIEC_SHEET_ID}:{config.THONG_BAO_GID}",
    )
    with _csv_cache_lock:
        for k in keys:
            _csv_cache.pop(k, None)


def _format_gas_error(res: dict[str, Any], fallback_msg: str) -> str:
    msg = str(res.get("msg") or "").strip()
    if "unsupported action" in msg.lower():
        return (
            "Google Apps Script (Code.gs) chưa được cập nhật phiên bản mới hỗ trợ Giao Việc. "
            "Vui lòng deploy lại file backend/Code.gs trên script.google.com."
        )
    return msg or fallback_msg


def _parse_tasks_from_csv(
    caller_email: str, caller_role: str, scope: str, force: bool
) -> list[dict[str, str]]:
    rows = _fetch_sheet_rows(config.GIAO_VIEC_SHEET_ID, config.GIAO_VIEC_GID, force=force)
    if len(rows) <= 1:
        return []
    col_map = _resolve_col_map(rows[0], _GIAO_VIEC_SCHEMA)
    if not col_map:
        return []

    norm_caller = _norm_email(caller_email)
    norm_scope = (scope or "assigned").strip().lower()
    items: list[dict[str, str]] = []

    for row in reversed(rows[1:]):
        ma_viec = _cell(row, col_map, "maViec")
        noi_dung = _cell(row, col_map, "noiDungGiao")
        if not ma_viec and not noi_dung:
            continue
        obj = {
            "maViec": ma_viec,
            "ngayGiao": _cell(row, col_map, "ngayGiao"),
            "nguoiGiaoMail": _norm_email(_cell(row, col_map, "nguoiGiaoMail")),
            "nguoiGiaoTen": _cell(row, col_map, "nguoiGiaoTen"),
            "nhanSuMail": _norm_email(_cell(row, col_map, "nhanSuMail")),
            "insideAccount": _cell(row, col_map, "insideAccount"),
            "nhanSuTen": _cell(row, col_map, "nhanSuTen"),
            "noiDungGiao": noi_dung,
            "hanXuLy": _cell(row, col_map, "hanXuLy"),
            "tinhTrang": _cell(row, col_map, "tinhTrang") or "Đã giao",
            "thoiGianNhan": _cell(row, col_map, "thoiGianNhan"),
            "ketQuaXuLy": _cell(row, col_map, "ketQuaXuLy"),
            "thoiGianHoanThanh": _cell(row, col_map, "thoiGianHoanThanh"),
        }
        if norm_scope == "all":
            items.append(obj)
        elif norm_scope == "mine":
            if obj["nhanSuMail"] == norm_caller:
                items.append(obj)
        else:
            if obj["nguoiGiaoMail"] == norm_caller or caller_role == "Admin":
                items.append(obj)
        if len(items) >= 250:
            break
    return items


def _parse_notifications_from_csv(caller_email: str, force: bool) -> tuple[list[dict[str, Any]], int]:
    rows = _fetch_sheet_rows(config.GIAO_VIEC_SHEET_ID, config.THONG_BAO_GID, force=force)
    if len(rows) <= 1:
        return [], 0
    col_map = _resolve_col_map(rows[0], _THONG_BAO_SCHEMA)
    if not col_map:
        return [], 0

    norm_caller = _norm_email(caller_email)
    items: list[dict[str, Any]] = []
    unread = 0
    for row in reversed(rows[1:]):
        to_mail = _norm_email(_cell(row, col_map, "nguoiNhanMail"))
        if to_mail != norm_caller:
            continue
        is_read = _cell(row, col_map, "daDoc").upper() == "TRUE"
        if not is_read:
            unread += 1
        if len(items) < 100:
            items.append(
                {
                    "id": _cell(row, col_map, "id"),
                    "thoiGian": _cell(row, col_map, "thoiGian"),
                    "nguoiNhanMail": to_mail,
                    "nguoiGuiMail": _norm_email(_cell(row, col_map, "nguoiGuiMail")),
                    "nguoiGuiTen": _cell(row, col_map, "nguoiGuiTen"),
                    "maViec": _cell(row, col_map, "maViec"),
                    "loai": _cell(row, col_map, "loai"),
                    "tieuDe": _cell(row, col_map, "tieuDe"),
                    "noiDung": _cell(row, col_map, "noiDung"),
                    "daDoc": is_read,
                }
            )
    return items, unread


# ── 1. Danh sách nhân sự Active (phục vụ chọn người nhận việc) ────────────────
@flow_action_bp.route("/staff", methods=["GET", "OPTIONS"])
def get_flow_action_staff():
    force = str(request.args.get("force") or "").strip().lower() in ("1", "true", "yes")
    try:
        rows = _fetch_sheet_rows(
            config.MOBILE_APP_EMPLOYEE_SHEET_ID,
            config.MOBILE_APP_EMPLOYEE_SHEET_GID,
            force=force,
        )
        seen: dict[str, dict[str, str]] = {}
        for r in rows[1:]:
            if len(r) <= 12:
                continue
            if r[12].strip().lower() != "active":
                continue
            email = r[10].strip().lower() if len(r) > 10 else ""
            inside = r[6].strip() if len(r) > 6 else ""
            name = r[4].strip() if len(r) > 4 else ""
            code = r[5].strip() if len(r) > 5 else ""
            partner = r[2].strip() if len(r) > 2 else ""
            block = r[3].strip() if len(r) > 3 else ""
            if not email and not inside:
                continue
            dedup_key = email or inside.lower()
            seen[dedup_key] = {
                "email": email,
                "inside": inside,
                "name": name or inside or email,
                "code": code,
                "partner": partner,
                "block": block,
            }
        items = sorted(seen.values(), key=lambda x: (x["name"].lower(), x["inside"].lower()))
        return jsonify({"ok": True, "items": items})
    except Exception as exc:
        log.warning("Failed to fetch staff list: %s", exc)
        return (
            jsonify({"ok": False, "items": [], "msg": f"Không thể tải danh sách nhân sự: {exc}"}),
            502,
        )


# ── 2. Danh sách đầu việc & Tạo đầu việc mới ─────────────────────────────────
@flow_action_bp.route("/tasks", methods=["GET", "POST", "OPTIONS"])
def handle_flow_action_tasks():
    user = g.flow_action_user
    caller_email = _norm_email(user.get("email"))
    caller_role = str(user.get("role") or "User")

    if request.method == "GET":
        scope = str(request.args.get("scope") or "assigned").strip().lower()
        if scope not in ("assigned", "all", "mine"):
            scope = "assigned"
        force = str(request.args.get("force") or "").strip().lower() in ("1", "true", "yes")

        gas_res = _post_gas(
            {
                "action": "assignTaskList",
                "token": "",
                "email": caller_email,
                "scope": scope,
            },
            timeout=20,
        )
        if gas_res.get("ok") and isinstance(gas_res.get("items"), list):
            return jsonify({"ok": True, "items": gas_res["items"], "source": "gas"})

        try:
            items = _parse_tasks_from_csv(caller_email, caller_role, scope, force=force)
            warning = _format_gas_error(gas_res, "") if not gas_res.get("ok") else ""
            return jsonify(
                {
                    "ok": True,
                    "items": items,
                    "source": "sheet_csv",
                    "warning": warning,
                }
            )
        except Exception as exc:
            log.warning("Fallback CSV read failed for Giao Viec: %s", exc)
            return (
                jsonify(
                    {
                        "ok": False,
                        "items": [],
                        "msg": _format_gas_error(gas_res, f"Không thể tải danh sách giao việc: {exc}"),
                    }
                ),
                502,
            )

    # POST: tạo đầu việc mới (trạng thái mặc định: Đã giao)
    body = request.get_json(silent=True) or {}
    assignee_email = _norm_email(body.get("assigneeEmail") or body.get("nhanSuMail"))
    assignee_inside = str(body.get("assigneeInside") or body.get("insideAccount") or "").strip()[:120]
    assignee_name = str(body.get("assigneeName") or body.get("nhanSuTen") or "").strip()[:160]
    content = str(body.get("content") or body.get("noiDungGiao") or "").strip()
    due_at = str(body.get("dueAt") or body.get("hanXuLy") or "").strip()[:80]

    if not assignee_email and not assignee_inside:
        return jsonify({"ok": False, "msg": "Vui lòng chọn nhân sự nhận việc (Email hoặc Inside Account)."}), 400
    if not content:
        return jsonify({"ok": False, "msg": "Vui lòng nhập nội dung giao việc."}), 400
    if len(content) > 2000:
        return jsonify({"ok": False, "msg": "Nội dung giao việc tối đa 2000 ký tự."}), 400

    gas_res = _post_gas(
        {
            "action": "assignTaskCreate",
            "token": "",
            "email": caller_email,
            "assigneeEmail": assignee_email,
            "assigneeInside": assignee_inside,
            "assigneeName": assignee_name,
            "content": content,
            "dueAt": due_at,
        },
        timeout=25,
    )
    if not gas_res.get("ok"):
        return jsonify({"ok": False, "msg": _format_gas_error(gas_res, "Không thể tạo đầu việc.")}), 502

    _invalidate_flow_action_cache()
    return jsonify(
        {
            "ok": True,
            "msg": gas_res.get("msg") or "Đã giao việc thành công.",
            "task": gas_res.get("task"),
        }
    )


# ── 3. Hủy đầu việc ──────────────────────────────────────────────────────────
@flow_action_bp.route("/tasks/cancel", methods=["POST", "OPTIONS"])
def cancel_flow_action_task():
    user = g.flow_action_user
    caller_email = _norm_email(user.get("email"))
    body = request.get_json(silent=True) or {}
    task_id = str(body.get("taskId") or body.get("maViec") or "").strip()
    if not task_id:
        return jsonify({"ok": False, "msg": "Thiếu Mã Việc cần hủy."}), 400

    gas_res = _post_gas(
        {
            "action": "assignTaskCancel",
            "token": "",
            "email": caller_email,
            "taskId": task_id,
        },
        timeout=20,
    )
    if not gas_res.get("ok"):
        return jsonify({"ok": False, "msg": _format_gas_error(gas_res, "Không thể hủy đầu việc.")}), 400

    _invalidate_flow_action_cache()
    return jsonify(
        {
            "ok": True,
            "msg": gas_res.get("msg") or f"Đã hủy đầu việc {task_id}.",
            "task": gas_res.get("task"),
        }
    )


# ── 4. Thông báo (nhận việc / hoàn thành việc từ Mobile App) ──────────────────
@flow_action_bp.route("/notifications", methods=["GET", "OPTIONS"])
def get_flow_action_notifications():
    user = g.flow_action_user
    caller_email = _norm_email(user.get("email"))
    force = str(request.args.get("force") or "").strip().lower() in ("1", "true", "yes")

    gas_res = _post_gas(
        {
            "action": "assignNotificationList",
            "token": "",
            "email": caller_email,
        },
        timeout=20,
    )
    if gas_res.get("ok") and isinstance(gas_res.get("items"), list):
        return jsonify(
            {
                "ok": True,
                "items": gas_res["items"],
                "unreadCount": int(gas_res.get("unreadCount") or 0),
                "source": "gas",
            }
        )

    try:
        items, unread = _parse_notifications_from_csv(caller_email, force=force)
        return jsonify(
            {
                "ok": True,
                "items": items,
                "unreadCount": unread,
                "source": "sheet_csv",
            }
        )
    except Exception as exc:
        log.warning("Fallback CSV read failed for Thong Bao: %s", exc)
        return (
            jsonify(
                {
                    "ok": False,
                    "items": [],
                    "unreadCount": 0,
                    "msg": _format_gas_error(gas_res, f"Không thể tải thông báo: {exc}"),
                }
            ),
            502,
        )


@flow_action_bp.route("/notifications/read", methods=["POST", "OPTIONS"])
def mark_flow_action_notification_read():
    user = g.flow_action_user
    caller_email = _norm_email(user.get("email"))
    body = request.get_json(silent=True) or {}
    notif_id = str(body.get("notifId") or body.get("id") or "").strip()
    mark_all = bool(body.get("markAll"))

    if not mark_all and not notif_id:
        return jsonify({"ok": False, "msg": "Thiếu ID thông báo."}), 400

    gas_res = _post_gas(
        {
            "action": "assignNotificationRead",
            "token": "",
            "email": caller_email,
            "notifId": notif_id,
            "markAll": mark_all,
        },
        timeout=20,
    )
    if not gas_res.get("ok"):
        return (
            jsonify({"ok": False, "msg": _format_gas_error(gas_res, "Không thể cập nhật trạng thái thông báo.")}),
            502,
        )

    _invalidate_flow_action_cache()
    return jsonify({"ok": True, "updated": int(gas_res.get("updated") or 0)})

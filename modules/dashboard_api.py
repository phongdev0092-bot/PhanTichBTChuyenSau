"""
dashboard_api.py — Flask Blueprint cho phân hệ Dashboard (`/api/dashboard/*`):
- Lịch Trực · Tra cứu Theo Ngày
- Tồn TK - BT (từ Supabase REST `ton_tk` & `ton_bao_tri`)

Bảo mật:
- Mọi endpoint đều bắt buộc đã đăng nhập (`_verify_current_session()`) và
  tôn trọng Origin/CSRF kiểm tra bởi app/Blueprint.
"""

from __future__ import annotations

import logging

from flask import Blueprint, Response, g, jsonify, make_response, request

from modules import dashboard_kpis_importer as kpi_imp
from modules import dashboard_kpis_service as kpi_svc
from modules import dashboard_ops_service as svc
from modules.auth_app import _check_origin_csrf, _verify_current_session
from modules.auth_state import AuthStateUnavailableError

log = logging.getLogger("dashboard_api")

dashboard_bp = Blueprint("dashboard_api", __name__, url_prefix="/api/dashboard")


def _check_post_csrf() -> bool:
    auth_header = (request.headers.get("Authorization") or "").strip()
    if auth_header.lower().startswith("bearer "):
        return True
    origin = (request.headers.get("Origin") or "").strip()
    referer = (request.headers.get("Referer") or "").strip()
    if not origin and not referer:
        return False
    return _check_origin_csrf()


@dashboard_bp.before_request
def _require_session():
    if request.method == "OPTIONS":
        return None
    try:
        user, _ = _verify_current_session()
    except AuthStateUnavailableError:
        return jsonify({"ok": False, "error": "Hệ thống xác thực tạm thời bận, vui lòng thử lại sau"}), 503
    if not user:
        return jsonify({"ok": False, "error": "Chưa đăng nhập"}), 401
    g._dashboard_user = user
    if request.method in ("POST", "PUT", "PATCH", "DELETE") and not _check_post_csrf():
        return jsonify({"ok": False, "error": "Yêu cầu bị từ chối do thiếu hoặc sai Origin/Referer (CSRF)."}), 403
    return None


def _current_kpi_import_permission() -> tuple[bool, str, dict]:
    user = getattr(g, "_dashboard_user", None) or {}
    chuc_danh, allowed = kpi_svc.resolve_user_chuc_danh(
        email=str(user.get("email") or ""),
        name=str(user.get("name") or ""),
    )
    return allowed, chuc_danh, user


@dashboard_bp.route("/lich-truc", methods=["GET"])
def api_lich_truc_dashboard():
    date_str = (request.args.get("date") or "").strip() or None
    branch = (request.args.get("branch") or "SG01").strip() or "SG01"
    force = (request.args.get("force") or "").strip().lower() in ("1", "true", "yes")
    try:
        payload = svc.get_lich_truc_dashboard(date_str=date_str, branch=branch, force=force)
        return jsonify({"ok": True, **payload})
    except Exception as exc:
        log.exception("Lỗi tải Dashboard Lịch Trực: %s", exc)
        return jsonify({"ok": False, "error": f"Không tải được dữ liệu Lịch Trực: {exc}"}), 502


@dashboard_bp.route("/lich-truc/thresholds", methods=["GET", "POST"])
def api_lich_truc_thresholds():
    if request.method == "GET":
        return jsonify({"ok": True, **svc.get_thresholds()})
    body = request.get_json(silent=True) or {}
    saved = svc.save_thresholds(
        body.get("tiLeTrucMin", 50.0),
        body.get("tonPerNsMax", 5.0),
    )
    return jsonify({"ok": True, **saved})


@dashboard_bp.route("/lich-truc/auto-update/status", methods=["GET"])
def api_lich_truc_auto_update_status():
    resp = make_response(jsonify({"ok": True, **svc.get_lt_auto_status()}))
    resp.headers["Cache-Control"] = "no-store"
    return resp


@dashboard_bp.route("/lich-truc/auto-update/config", methods=["POST"])
def api_lich_truc_auto_update_config():
    body = request.get_json(silent=True) or {}
    svc.save_lt_auto_config(body)
    resp = make_response(jsonify({"ok": True, **svc.get_lt_auto_status()}))
    resp.headers["Cache-Control"] = "no-store"
    return resp


@dashboard_bp.route("/lich-truc/auto-update/run", methods=["POST"])
def api_lich_truc_auto_update_run():
    body = request.get_json(silent=True) or {}
    branch = (body.get("branch") or "").strip() or None
    include_bt = body.get("includeTonBt") if "includeTonBt" in body else None
    include_tk = body.get("includeTonTk") if "includeTonTk" in body else None
    user = getattr(g, "_dashboard_user", None) or {}
    triggered_by = str(user.get("name") or user.get("email") or "").strip()
    ok, msg = svc.start_lt_auto_update_now(
        branch=branch,
        include_ton_bt=include_bt,
        include_ton_tk=include_tk,
        triggered_by=triggered_by,
    )
    if not ok:
        return jsonify({"ok": False, "error": msg, **svc.get_lt_auto_status()}), 409
    return jsonify({"ok": True, "message": msg, **svc.get_lt_auto_status()})


@dashboard_bp.route("/lich-truc/auto-update/cancel", methods=["POST"])
def api_lich_truc_auto_update_cancel():
    ok, msg = svc.cancel_lt_auto_update()
    return jsonify({"ok": ok, "message": msg, **svc.get_lt_auto_status()})


@dashboard_bp.route("/lich-truc/auto-update/upload", methods=["POST"])
def api_lich_truc_auto_update_upload():
    target = str(request.form.get("target") or "").strip().lower()
    if target not in svc.VALID_LT_UPLOAD_TARGETS:
        return jsonify({"ok": False, "error": "Bảng mục tiêu không hợp lệ (chỉ hỗ trợ bt hoặc tk)."}), 400
    branch = str(request.form.get("branch") or "SG01").strip() or "SG01"
    up_file = request.files.get("file")
    if not up_file or not up_file.filename:
        return jsonify({"ok": False, "error": "Vui lòng chọn file Excel/CSV để tải lên."}), 400
    user = getattr(g, "_dashboard_user", None) or {}
    triggered_by = str(user.get("name") or user.get("email") or "").strip()
    raw = up_file.read()
    res = svc.import_lt_manual_file(
        raw,
        up_file.filename,
        target=target,
        branch=branch,
        triggered_by=triggered_by,
    )
    if res.get("ok"):
        return jsonify({**res, **svc.get_lt_auto_status()})
    return jsonify(res), 400


@dashboard_bp.route("/ton-tk-bt", methods=["GET"])
def api_ton_tk_bt_dashboard():
    branch = (request.args.get("branch") or "SG01").strip() or "SG01"
    force = (request.args.get("force") or "").strip().lower() in ("1", "true", "yes")
    try:
        payload = svc.get_ton_tk_bt_dashboard(branch=branch, force=force)
        return jsonify({"ok": True, **payload})
    except Exception as exc:
        log.exception("Lỗi tải Dashboard Tồn TK - BT: %s", exc)
        return jsonify({"ok": False, "error": f"Không tải được dữ liệu Tồn TK - BT: {exc}"}), 502


@dashboard_bp.route("/ton-tk-bt/sync", methods=["POST"])
def api_ton_tk_bt_sync():
    body = request.get_json(silent=True) or {}
    branch = (body.get("branch") or request.args.get("branch") or "SG01").strip() or "SG01"
    try:
        payload = svc.get_ton_tk_bt_dashboard(branch=branch, force=True)
        return jsonify({
            "ok": True,
            "message": f"Đã đồng bộ {payload['totalAll']} phiếu ({payload['totalTK']} TK + {payload['totalBT']} BT) từ Supabase",
            "dashboard": payload,
        })
    except Exception as exc:
        log.exception("Lỗi đồng bộ Tồn TK - BT: %s", exc)
        return jsonify({"ok": False, "error": f"Đồng bộ Tồn TK - BT thất bại: {exc}"}), 502


# ─────────────────────────────────────────────────────────────────────────────
#  KPIS TỔNG QUAN (CHỈ ĐỌC TỪ POSTGRESQL DEFAULT_DB_URL + SHEET KPI DỊCH VỤ)
# ─────────────────────────────────────────────────────────────────────────────
@dashboard_bp.route("/kpis/options", methods=["GET"])
def api_kpis_options():
    force = (request.args.get("force") or "").strip().lower() in ("1", "true", "yes")
    try:
        opts = kpi_svc.get_kpi_options(force=force)
        can_import, chuc_danh, _ = _current_kpi_import_permission()
        resp = make_response(jsonify({
            "ok": True,
            **opts,
            "can_import": can_import,
            "user_chuc_danh": chuc_danh,
        }))
        resp.headers["Cache-Control"] = "no-store"
        return resp
    except Exception as exc:
        log.exception("Lỗi tải bộ lọc KPIs Tổng Quan: %s", exc)
        return jsonify({"ok": False, "error": f"Không tải được bộ lọc KPIs: {exc}"}), 502


@dashboard_bp.route("/kpis/report", methods=["GET"])
def api_kpis_report():
    force = (request.args.get("force") or "").strip().lower() in ("1", "true", "yes")
    try:
        payload = kpi_svc.get_kpi_report(
            start_date=request.args.get("start_date"),
            end_date=request.args.get("end_date"),
            team_lead=request.args.get("team_lead"),
            region=request.args.get("region"),
            partner=request.args.get("partner"),
            phuong=request.args.get("phuong"),
            block=request.args.get("block"),
            search=request.args.get("search"),
            force=force,
        )
        return jsonify({"ok": True, **payload})
    except Exception as exc:
        log.exception("Lỗi tải báo cáo KPIs Tổng Quan: %s", exc)
        return jsonify({"ok": False, "error": f"Không tải được báo cáo KPIs: {exc}"}), 502


@dashboard_bp.route("/kpis/employee/<path:account>", methods=["GET"])
def api_kpis_employee_details(account: str):
    try:
        payload = kpi_svc.get_employee_details(
            account=account,
            start_date=request.args.get("start_date"),
            end_date=request.args.get("end_date"),
        )
        return jsonify({"ok": True, **payload})
    except Exception as exc:
        log.exception("Lỗi tải chi tiết nhân viên KPI (%s): %s", account, exc)
        return jsonify({"ok": False, "error": f"Không tải được chi tiết nhân viên: {exc}"}), 502


@dashboard_bp.route("/kpis/clpn7n-tk", methods=["GET"])
def api_kpis_clpn7n_tk():
    try:
        items = kpi_svc.get_clpn7n_tk_list(
            start_date=request.args.get("start_date"),
            end_date=request.args.get("end_date"),
            team_lead=request.args.get("team_lead"),
        )
        return jsonify({"ok": True, "items": items, "total": len(items)})
    except Exception as exc:
        log.exception("Lỗi tải danh sách CLPN 7N TK: %s", exc)
        return jsonify({"ok": False, "error": f"Không tải được danh sách CLPN 7N TK: {exc}"}), 502


@dashboard_bp.route("/kpis/dich-vu", methods=["GET"])
def api_kpis_dich_vu():
    force = (request.args.get("force") or "").strip().lower() in ("1", "true", "yes")
    try:
        dv = kpi_svc.fetch_dich_vu_data(force=force)
        rows = dv.get("rows") or []
        return jsonify({
            "ok": True,
            "updated_at": dv.get("updated_at") or "",
            "total": len(rows),
            "summary": kpi_svc._compute_dv_summary(rows),
            "rows": rows,
        })
    except Exception as exc:
        log.exception("Lỗi tải KPI Dịch Vụ: %s", exc)
        return jsonify({"ok": False, "error": f"Không tải được KPI Dịch Vụ: {exc}"}), 502


@dashboard_bp.route("/kpis/export", methods=["GET"])
def api_kpis_export():
    mode = (request.args.get("mode") or "all").strip().lower()
    if mode not in ("all", "phuong"):
        mode = "all"
    try:
        raw_bytes, filename = kpi_svc.build_kpi_excel_bytes(
            mode=mode,
            start_date=request.args.get("start_date"),
            end_date=request.args.get("end_date"),
            team_lead=request.args.get("team_lead"),
            region=request.args.get("region"),
            partner=request.args.get("partner"),
            phuong=request.args.get("phuong"),
            block=request.args.get("block"),
            search=request.args.get("search"),
        )
        return Response(
            raw_bytes,
            mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={"Content-Disposition": f'attachment; filename="{filename}"'},
        )
    except Exception as exc:
        log.exception("Lỗi xuất Excel KPIs Tổng Quan: %s", exc)
        return jsonify({"ok": False, "error": f"Xuất Excel thất bại: {exc}"}), 502


# ─────────────────────────────────────────────────────────────────────────────
#  AUTO ĐỔ DATA KPIS (TK, BT, CLL30N) TỪ INSIDE + LỊCH ĐỊNH KỲ (RBAC CHỨC DANH)
# ─────────────────────────────────────────────────────────────────────────────
_KPI_IMPORT_FORBIDDEN_MSG = (
    "Tài khoản không có quyền Import KPIs (yêu cầu Chức danh trên Sheet Nhân sự là "
    "'Đội trưởng Triển khai bảo trì' hoặc 'QL Quản lý đối tác')."
)


@dashboard_bp.route("/kpis/auto-import/status", methods=["GET"])
def api_kpis_auto_import_status():
    can_import, chuc_danh, _ = _current_kpi_import_permission()
    payload = kpi_imp.get_kpi_auto_status() if can_import else {"config": None, "state": None, "history": [], "insideBusy": False}
    resp = make_response(jsonify({
        "ok": True,
        "can_import": can_import,
        "user_chuc_danh": chuc_danh,
        **payload,
    }))
    resp.headers["Cache-Control"] = "no-store"
    return resp


@dashboard_bp.route("/kpis/auto-import/config", methods=["POST"])
def api_kpis_auto_import_config():
    can_import, chuc_danh, _ = _current_kpi_import_permission()
    if not can_import:
        return jsonify({"ok": False, "error": _KPI_IMPORT_FORBIDDEN_MSG, "user_chuc_danh": chuc_danh}), 403
    body = request.get_json(silent=True) or {}
    kpi_imp.save_kpi_auto_config(body)
    resp = make_response(jsonify({
        "ok": True,
        "can_import": True,
        "user_chuc_danh": chuc_danh,
        **kpi_imp.get_kpi_auto_status(),
    }))
    resp.headers["Cache-Control"] = "no-store"
    return resp


@dashboard_bp.route("/kpis/auto-import/run", methods=["POST"])
def api_kpis_auto_import_run():
    can_import, chuc_danh, user = _current_kpi_import_permission()
    if not can_import:
        return jsonify({"ok": False, "error": _KPI_IMPORT_FORBIDDEN_MSG, "user_chuc_danh": chuc_danh}), 403
    body = request.get_json(silent=True) or {}
    triggered_by = f"{user.get('name') or user.get('email') or ''} ({chuc_danh})".strip()
    ok, msg = kpi_imp.start_kpi_auto_import_now(
        partner=body.get("partner"),
        include_tk=body.get("includeTk") if "includeTk" in body else None,
        include_bt=body.get("includeBt") if "includeBt" in body else None,
        include_cll30n=body.get("includeCll30n") if "includeCll30n" in body else None,
        start_date=body.get("startDate") or body.get("start_date"),
        end_date=body.get("endDate") or body.get("end_date"),
        trigger="manual",
        triggered_by=triggered_by,
    )
    status_code = 200 if ok else 409
    return jsonify({
        "ok": ok,
        "message": msg if ok else "",
        "error": "" if ok else msg,
        "can_import": True,
        "user_chuc_danh": chuc_danh,
        **kpi_imp.get_kpi_auto_status(),
    }), status_code


@dashboard_bp.route("/kpis/auto-import/cancel", methods=["POST"])
def api_kpis_auto_import_cancel():
    can_import, chuc_danh, _ = _current_kpi_import_permission()
    if not can_import:
        return jsonify({"ok": False, "error": _KPI_IMPORT_FORBIDDEN_MSG, "user_chuc_danh": chuc_danh}), 403
    ok, msg = kpi_imp.cancel_kpi_auto_import()
    return jsonify({
        "ok": ok,
        "message": msg,
        "can_import": True,
        "user_chuc_danh": chuc_danh,
        **kpi_imp.get_kpi_auto_status(),
    })


@dashboard_bp.route("/kpis/auto-import/upload", methods=["POST"])
def api_kpis_auto_import_upload():
    can_import, chuc_danh, user = _current_kpi_import_permission()
    if not can_import:
        return jsonify({"ok": False, "error": _KPI_IMPORT_FORBIDDEN_MSG, "user_chuc_danh": chuc_danh}), 403

    target = str(request.form.get("target") or "").strip().lower()
    if target not in kpi_imp.VALID_TARGETS:
        return jsonify({"ok": False, "error": "Dataset mục tiêu không hợp lệ (chỉ hỗ trợ tk, bt, cll30n)."}), 400

    up_file = request.files.get("file")
    if not up_file or not up_file.filename:
        return jsonify({"ok": False, "error": "Vui lòng chọn file Excel/CSV để tải lên."}), 400

    raw = up_file.read()
    res = kpi_imp.import_dataset_bytes(raw, up_file.filename, target=target, reload_after=True)
    if res.get("ok"):
        kpi_imp._append_import_history({
            "time": kpi_imp.datetime.now(kpi_imp.VN_TZ).strftime("%d/%m/%Y %H:%M:%S"),
            "trigger": "upload",
            "by": f"{user.get('name') or user.get('email') or ''} ({chuc_danh})".strip(),
            "partner": "Upload tay",
            "dateRange": up_file.filename,
            "status": "done",
            "summary": f"{target.upper()}: +{res.get('added', 0)}/{res.get('skipped', 0)} trùng",
            "error": "",
            "results": {
                target: {
                    "ok": True,
                    "added": int(res.get("added") or 0),
                    "skipped": int(res.get("skipped") or 0),
                    "db_total": int(res.get("db_total") or 0),
                }
            },
        })
        return jsonify({**res, "can_import": True, "user_chuc_danh": chuc_danh})
    return jsonify(res), 400

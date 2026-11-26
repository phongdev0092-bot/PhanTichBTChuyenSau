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

from flask import Blueprint, Response, jsonify, request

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
    if request.method in ("POST", "PUT", "PATCH", "DELETE") and not _check_post_csrf():
        return jsonify({"ok": False, "error": "Yêu cầu bị từ chối do thiếu hoặc sai Origin/Referer (CSRF)."}), 403
    return None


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
    return jsonify({"ok": True, **svc.get_lt_auto_status()})


@dashboard_bp.route("/lich-truc/auto-update/config", methods=["POST"])
def api_lich_truc_auto_update_config():
    body = request.get_json(silent=True) or {}
    svc.save_lt_auto_config(body)
    return jsonify({"ok": True, **svc.get_lt_auto_status()})


@dashboard_bp.route("/lich-truc/auto-update/run", methods=["POST"])
def api_lich_truc_auto_update_run():
    body = request.get_json(silent=True) or {}
    branch = (body.get("branch") or "").strip() or None
    include_bt = body.get("includeTonBt") if "includeTonBt" in body else None
    include_tk = body.get("includeTonTk") if "includeTonTk" in body else None
    ok, msg = svc.start_lt_auto_update_now(
        branch=branch,
        include_ton_bt=include_bt,
        include_ton_tk=include_tk,
    )
    if not ok:
        return jsonify({"ok": False, "error": msg, **svc.get_lt_auto_status()}), 409
    return jsonify({"ok": True, "message": msg, **svc.get_lt_auto_status()})


@dashboard_bp.route("/lich-truc/auto-update/cancel", methods=["POST"])
def api_lich_truc_auto_update_cancel():
    ok, msg = svc.cancel_lt_auto_update()
    return jsonify({"ok": ok, "message": msg, **svc.get_lt_auto_status()})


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
        return jsonify({"ok": True, **opts})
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

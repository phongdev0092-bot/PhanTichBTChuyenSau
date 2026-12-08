"""
auto_center_api.py — Trung tâm Điều phối Tự Động Hóa (/api/auto/*).

Gom trạng thái, lịch chạy, dòng thời gian trong ngày (08:00 – 17:30) và
phát hiện xung đột của toàn bộ 9 luồng Auto trong hệ thống:
1. Auto Đổ Data Lịch Trực & Tồn TK-BT (FPT Inside)
2. Auto Đổ Data KPIs Tổng Quan (TK/BT/CLL30N - FPT Inside)
3. Zalo · Quét Mail Trễ Hẹn & SOC-SR (Node Sidecar)
4. Zalo · Cảnh báo Tồn Bảo Trì (TH1–TH3) & TH4 (>24H / >72H)
5. Zalo · Gửi Ảnh BC Tồn RealTime (3 mốc 08:00, 13:35, 17:00 hoặc sau import)
6. Zalo · Gửi Ảnh BC KPIs Tổng Quan (1 lần 08:20)
7. MYBAE · Toàn Trình Tự Động (P1 - schedules.json)
8. MYBAE · Auto Hậu Kiểm Bypass (P2)
9. MYBAE · 360 Quality Auto (P3)
"""

from __future__ import annotations

import json
import logging
import os
from datetime import datetime, timedelta, timezone
from typing import Any

from flask import Blueprint, g, jsonify, make_response, request

import config
from modules import (
    bc_kpis_tong_quan_zalo,
    bc_tien_do_realtime_zalo,
    bc_ton_realtime_zalo,
    bypass_checker,
    dashboard_kpis_importer,
    dashboard_ops_service,
    realtime_progress_service,
    scheduler as mybae_scheduler,
    ton_bao_tri_alert,
)
from modules.auth_app import _check_origin_csrf, _verify_current_session
from modules.auth_state import AuthStateUnavailableError
from modules.quality360_auto import quality360_scheduler
from modules.task_coordinator import task_coordinator

log = logging.getLogger("auto_center_api")

VN_TZ = timezone(timedelta(hours=7))

auto_center_bp = Blueprint("auto_center_api", __name__, url_prefix="/api/auto")

# Bộ lịch chuẩn tối ưu cho khung giờ làm việc 08:00 – 17:30 (đã chốt)
RECOMMENDED_SCHEDULE_PRESET: dict[str, Any] = {
    "lich_truc": {
        "enabled": True,
        "dailyEnabled": True,
        "dailyTimes": ["07:55", "08:45", "09:45", "10:45", "11:45", "12:45", "13:45", "14:45", "15:45", "16:45", "17:45"],
        "intervalEnabled": False,
        "includeTonBt": True,
        "includeTonTk": True,
    },
    "kpis": {
        "dailyEnabled": True,
        "dailyTimes": ["08:10"],
        "intervalEnabled": False,
        "includeTk": True,
        "includeBt": True,
        "includeCll30n": True,
    },
    "realtime_progress": {
        "dailyEnabled": True,
        "dailyTimes": ["13:00", "17:00"],
        "intervalEnabled": False,
        "includeTk": True,
        "includeBt": True,
        "finalizeYesterdayEnabled": True,
        "finalizeYesterdayTime": "08:03",
    },
    "zalo_ton_th4": {
        "th4_enabled": True,
        "th4_daily_enabled": True,
        "th4_daily_times": ["08:05", "17:05"],
        "th4_interval_enabled": False,
        "th4_send_on_first_update": False,
        "th5_enabled": True,
        "th5_bt_hours": 12,
        "th5_tk_hours": 24,
        "th5_daily_times": ["09:00", "14:00", "17:00"],
        "th5_auto_pull_before_send": True,
        "auto_on_import": True,
        "schedule_enabled": True,
        "schedule_interval_minutes": 15,
    },
    "zalo_bc_ton_realtime": {
        "enabled": True,
        "daily_enabled": True,
        "daily_times": ["08:00", "13:35", "17:00"],
        "send_on_import": False,
    },
    "zalo_bc_kpis": {
        "schedule_enabled": True,
        "daily_enabled": True,
        "daily_times": ["08:20"],
        "interval_enabled": False,
    },
    "zalo_bc_tien_do": {
        "schedule_enabled": True,
        "daily_enabled": True,
        "daily_times": ["13:30", "17:30"],
        "finalize_slot_time": "17:30",
    },
    "bypass": {
        "enabled": True,
        "interval_minutes": 60,
    },
    "quality360": {
        "enabled": True,
        "run_time": "12:15",
    },
}


def _check_post_csrf() -> bool:
    auth_header = (request.headers.get("Authorization") or "").strip()
    if auth_header.lower().startswith("bearer "):
        return True
    origin = (request.headers.get("Origin") or "").strip()
    referer = (request.headers.get("Referer") or "").strip()
    if not origin and not referer:
        return False
    return _check_origin_csrf()


@auto_center_bp.before_request
def _require_session():
    if request.method == "OPTIONS":
        return None
    try:
        user, _ = _verify_current_session()
    except AuthStateUnavailableError:
        return jsonify({"ok": False, "error": "Hệ thống xác thực tạm thời bận, vui lòng thử lại sau"}), 503
    if not user:
        return jsonify({"ok": False, "error": "Chưa đăng nhập"}), 401
    g._auto_user = user
    if request.method in ("POST", "PUT", "PATCH", "DELETE") and not _check_post_csrf():
        return jsonify({"ok": False, "error": "Yêu cầu bị từ chối do thiếu hoặc sai Origin/Referer (CSRF)."}), 403
    return None


def _hm_to_minutes(hm: str) -> int | None:
    try:
        parts = str(hm or "").strip().split(":")
        if len(parts) != 2:
            return None
        hh, mm = int(parts[0]), int(parts[1])
        if 0 <= hh <= 23 and 0 <= mm <= 59:
            return hh * 60 + mm
    except Exception:
        pass
    return None


def _read_zalo_mail_runtime_config() -> dict[str, Any]:
    raw_dir = (os.getenv("ZALO_RUNTIME_DIR") or "").strip()
    rt_dir = os.path.abspath(raw_dir) if raw_dir else os.path.join(config.get_app_dir(), "runtime", "zalo_alert")
    path = os.path.join(rt_dir, "runtime-config.json")
    if os.path.isfile(path):
        try:
            with open(path, "r", encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, dict):
                return data
        except Exception:
            pass
    return {}


def _detect_schedule_conflicts(timeline: list[dict[str, Any]], lt_cfg: dict[str, Any], kpi_cfg: dict[str, Any], th4_cfg: dict[str, Any], bc_kpis_cfg: dict[str, Any]) -> list[dict[str, str]]:
    warnings: list[dict[str, str]] = []

    # 1) Kiểm tra 2 luồng Selenium FPT Inside quá sát nhau (< 5 phút)
    inside_slots = [t for t in timeline if t["category"] == "inside" and t.get("minutes") is not None]
    inside_slots.sort(key=lambda x: x["minutes"])
    for i in range(len(inside_slots) - 1):
        a, b = inside_slots[i], inside_slots[i + 1]
        if a["engineId"] != b["engineId"]:
            diff = b["minutes"] - a["minutes"]
            if 0 <= diff < 5:
                warnings.append({
                    "level": "warning",
                    "code": "INSIDE_OVERLAP",
                    "message": f"Mốc {a['time']} ({a['title']}) và {b['time']} ({b['title']}) cách nhau chỉ {diff} phút — dễ tranh chấp phiên FPT Inside (nên cách tối thiểu 5 phút).",
                })

    # 2) Kiểm tra đệm giữa Đổ KPIs và Gửi ảnh BC KPIs
    kpi_times = sorted([m for m in (_hm_to_minutes(x) for x in (kpi_cfg.get("dailyTimes") or [])) if m is not None]) if kpi_cfg.get("dailyEnabled") else []
    bc_kpi_times = sorted([m for m in (_hm_to_minutes(x) for x in (bc_kpis_cfg.get("daily_times") or [])) if m is not None]) if (bc_kpis_cfg.get("schedule_enabled") and bc_kpis_cfg.get("daily_enabled")) else []
    for bt in bc_kpi_times:
        prior = [kt for kt in kpi_times if kt <= bt]
        if not prior:
            warnings.append({
                "level": "warning",
                "code": "BC_KPIS_BEFORE_IMPORT",
                "message": f"Gửi BC KPIs lúc {bt // 60:02d}:{bt % 60:02d} chưa có mốc Đổ Data KPIs nào trước đó trong ngày.",
            })
        elif (bt - prior[-1]) < 6:
            warnings.append({
                "level": "warning",
                "code": "BC_KPIS_TIGHT_BUFFER",
                "message": f"Đổ KPIs ({prior[-1] // 60:02d}:{prior[-1] % 60:02d}) và Gửi BC KPIs ({bt // 60:02d}:{bt % 60:02d}) chỉ cách {bt - prior[-1]} phút (nên đệm tối thiểu 7–10 phút).",
            })

    # 3) Cảnh báo interval 24/7 chạy ngoài giờ hành chính 08:00-17:30
    if lt_cfg.get("intervalEnabled"):
        warnings.append({
            "level": "info",
            "code": "LT_INTERVAL_24X7",
            "message": f"Lịch Trực đang bật lặp chu kỳ {lt_cfg.get('intervalMinutes', 60)} phút (có thể chạy ngoài khung 08:00–17:30). Khuyến nghị dùng 6 mốc cố định trong giờ hành chính.",
        })

    # 4) Cảnh báo TH4 quá sát mốc đổ Tồn
    lt_times = sorted([m for m in (_hm_to_minutes(x) for x in (lt_cfg.get("dailyTimes") or [])) if m is not None]) if lt_cfg.get("dailyEnabled") else []
    th4_times = sorted([m for m in (_hm_to_minutes(x) for x in (th4_cfg.get("th4_daily_times") or [])) if m is not None]) if (th4_cfg.get("th4_enabled") and th4_cfg.get("th4_daily_enabled")) else []
    for tt in th4_times:
        prior = [lt for lt in lt_times if lt <= tt]
        if prior and 0 <= (tt - prior[-1]) < 6:
            warnings.append({
                "level": "warning",
                "code": "TH4_TIGHT_BUFFER",
                "message": f"Đổ Tồn ({prior[-1] // 60:02d}:{prior[-1] % 60:02d}) và Gửi TH4 ({tt // 60:02d}:{tt % 60:02d}) chỉ cách {tt - prior[-1]} phút (nên đệm ít nhất 7–10 phút).",
            })

    return warnings


def build_auto_overview() -> dict[str, Any]:
    now = datetime.now(VN_TZ)

    # 1. Lịch Trực & Tồn TK-BT
    lt_status = dashboard_ops_service.get_lt_auto_status()
    lt_cfg = lt_status.get("config") or {}
    lt_state = lt_status.get("state") or {}
    lt_enabled = bool(lt_cfg.get("intervalEnabled") or (lt_cfg.get("dailyEnabled") and (lt_cfg.get("dailyTimes") or [])))

    # 2. KPIs Tổng Quan
    kpi_status = dashboard_kpis_importer.get_kpi_auto_status()
    kpi_cfg = kpi_status.get("config") or {}
    kpi_state = kpi_status.get("state") or {}
    kpi_enabled = bool(kpi_cfg.get("intervalEnabled") or (kpi_cfg.get("dailyEnabled") and (kpi_cfg.get("dailyTimes") or [])))

    # 2b. Báo Cáo Tiến Độ RealTime (ht_tk_theo_ngay & ht_bt_theo_ngay)
    rt_status = realtime_progress_service.get_rt_auto_status()
    rt_cfg = rt_status.get("config") or {}
    rt_state = rt_status.get("state") or {}
    rt_enabled = bool(rt_cfg.get("intervalEnabled") or (rt_cfg.get("dailyEnabled") and (rt_cfg.get("dailyTimes") or [])))

    # 3. Zalo Quét Mail
    mail_cfg = _read_zalo_mail_runtime_config()
    mail_enabled = bool(mail_cfg.get("lastScheduleEnabled", False))

    # 4. Zalo Tồn BT (TH1-TH3 & TH4)
    ton_cfg = ton_bao_tri_alert.load_ton_config()
    ton_rt = ton_bao_tri_alert.get_ton_runtime_status()
    ton_enabled = bool(ton_cfg.get("auto_on_import") or ton_cfg.get("schedule_enabled") or ton_cfg.get("th4_enabled"))
    th4_next_at = ""
    try:
        nxt_th4 = ton_bao_tri_alert.compute_next_th4_run(ton_cfg)
        if isinstance(nxt_th4, tuple):
            th4_next_at = str(nxt_th4[0] or "")
        elif nxt_th4:
            th4_next_at = str(nxt_th4)
    except Exception:
        pass

    # 5. Zalo BC Tồn RealTime Ảnh
    bc_ton_cfg = bc_ton_realtime_zalo.load_config()
    bc_ton_meta = bc_ton_realtime_zalo.get_last_send_meta() if hasattr(bc_ton_realtime_zalo, "get_last_send_meta") else dict(bc_ton_realtime_zalo._last_send_meta)
    bc_ton_next_at, bc_ton_next_reason = bc_ton_realtime_zalo.compute_next_schedule_run(bc_ton_cfg, now=now)
    bc_ton_enabled = bool(bc_ton_cfg.get("enabled"))

    # 6. Zalo BC KPIs Tổng Quan Ảnh
    bc_kpis_cfg = bc_kpis_tong_quan_zalo.load_config()
    bc_kpis_rt = bc_kpis_tong_quan_zalo.get_runtime_status()
    bc_kpis_enabled = bool(
        bc_kpis_cfg.get("schedule_enabled")
        and (bc_kpis_cfg.get("interval_enabled") or (bc_kpis_cfg.get("daily_enabled") and (bc_kpis_cfg.get("daily_times") or [])))
    )

    # 6b. Zalo BC Tiến Độ RealTime Ảnh (13:30 & 17:30 + Tag CA1 Top 3 dưới)
    bc_td_cfg = bc_tien_do_realtime_zalo.load_config()
    bc_td_rt = bc_tien_do_realtime_zalo.get_runtime_status()
    bc_td_enabled = bool(
        bc_td_cfg.get("schedule_enabled")
        and bc_td_cfg.get("daily_enabled")
        and (bc_td_cfg.get("daily_times") or [])
    )

    # 7. MYBAE Toàn Trình Tự Động (P1)
    schedules_list = mybae_scheduler.load_schedules() or []
    active_mybae_scheds = [s for s in schedules_list if s.get("enabled", True)]

    # 8. Auto Hậu Kiểm Bypass (P2)
    bypass_st = bypass_checker.auto_bypass.get_status() if hasattr(bypass_checker, "auto_bypass") else {}
    bypass_enabled = bool(bypass_st.get("enabled"))

    # 9. 360 Quality Auto (P3)
    q360_st = quality360_scheduler.get_status()
    q360_enabled = bool(q360_st.get("enabled", True))

    # Build unified daily timeline (fixed daily slots)
    timeline: list[dict[str, Any]] = []
    if lt_cfg.get("dailyEnabled"):
        for t in lt_cfg.get("dailyTimes") or []:
            timeline.append({
                "time": t,
                "minutes": _hm_to_minutes(t),
                "engineId": "lich_truc_auto",
                "title": "Đổ Data Lịch Trực & Tồn TK-BT",
                "category": "inside",
                "note": "Tồn BT + Tồn TK + làm mới Lịch Trực",
            })
    if kpi_cfg.get("dailyEnabled"):
        for t in kpi_cfg.get("dailyTimes") or []:
            timeline.append({
                "time": t,
                "minutes": _hm_to_minutes(t),
                "engineId": "kpis_auto",
                "title": "Đổ Data KPIs Tổng Quan",
                "category": "inside",
                "note": "TK + BT + CLL30N từ FPT Inside",
            })
    if rt_cfg.get("finalizeYesterdayEnabled", True) and rt_cfg.get("finalizeYesterdayTime"):
        fy_t = str(rt_cfg.get("finalizeYesterdayTime"))
        timeline.append({
            "time": fy_t,
            "minutes": _hm_to_minutes(fy_t),
            "engineId": "realtime_progress_auto",
            "title": "Chốt bù Tiến Độ RealTime hôm qua (đủ ca sau 17:00)",
            "category": "inside",
            "note": "Kéo trọn 00:00–23:59 ngày hôm qua (TK + BT)",
        })
    if rt_cfg.get("dailyEnabled"):
        for t in rt_cfg.get("dailyTimes") or []:
            timeline.append({
                "time": t,
                "minutes": _hm_to_minutes(t),
                "engineId": "realtime_progress_auto",
                "title": "Đổ Data Tiến Độ RealTime (TK + BT)",
                "category": "inside",
                "note": "ht_tk_theo_ngay & ht_bt_theo_ngay",
            })
    if ton_cfg.get("th4_enabled") and ton_cfg.get("th4_daily_enabled"):
        for t in ton_cfg.get("th4_daily_times") or []:
            timeline.append({
                "time": t,
                "minutes": _hm_to_minutes(t),
                "engineId": "zalo_ton_alert",
                "title": "Zalo · Gửi Ảnh TH4 (BT>24H & TK>72H)",
                "category": "zalo",
                "note": "Ảnh bảng tồn + tag KTV",
            })
    if ton_cfg.get("th5_enabled", True):
        for t in ton_cfg.get("th5_daily_times") or []:
            timeline.append({
                "time": t,
                "minutes": _hm_to_minutes(t),
                "engineId": "zalo_ton_alert",
                "title": f"Zalo · Nhắc sớm TH5 (BT≥{ton_cfg.get('th5_bt_hours', 12)}H & TK≥{ton_cfg.get('th5_tk_hours', 24)}H)",
                "category": "zalo",
                "note": "Tự đổ data mới nhất trước khi gửi" if ton_cfg.get("th5_auto_pull_before_send", True) else "Ảnh bảng tồn + tag KTV",
            })
    if bc_ton_enabled and bc_ton_cfg.get("daily_enabled"):
        for t in bc_ton_cfg.get("daily_times") or []:
            timeline.append({
                "time": t,
                "minutes": _hm_to_minutes(t),
                "engineId": "zalo_bc_ton_realtime",
                "title": "Zalo · Gửi Ảnh BC Tồn RealTime",
                "category": "zalo",
                "note": bc_ton_cfg.get("group_name") or "",
            })
    if bc_kpis_enabled and bc_kpis_cfg.get("daily_enabled"):
        for t in bc_kpis_cfg.get("daily_times") or []:
            timeline.append({
                "time": t,
                "minutes": _hm_to_minutes(t),
                "engineId": "zalo_bc_kpis",
                "title": "Zalo · Gửi Ảnh BC KPIs Tổng Quan",
                "category": "zalo",
                "note": bc_kpis_cfg.get("group_name") or "",
            })
    if bc_td_enabled and bc_td_cfg.get("daily_enabled"):
        for t in bc_td_cfg.get("daily_times") or []:
            is_fin = (t == bc_td_cfg.get("finalize_slot_time", "17:30"))
            timeline.append({
                "time": t,
                "minutes": _hm_to_minutes(t),
                "engineId": "zalo_bc_tien_do",
                "title": "Zalo · BC Tiến Độ RealTime (Chốt Top 3 dưới)" if is_fin else "Zalo · BC Tiến Độ RealTime (Tag CA1 Top 3 dưới)",
                "category": "zalo",
                "note": bc_td_cfg.get("group_name") or "",
            })
    if q360_enabled and q360_st.get("run_time"):
        rt_str = str(q360_st.get("run_time"))
        timeline.append({
            "time": rt_str,
            "minutes": _hm_to_minutes(rt_str),
            "engineId": "quality360_auto",
            "title": "MYBAE · 360 Quality Auto (P3)",
            "category": "mybae",
            "note": "Phân tích sau bảo trì (giờ nghỉ trưa)",
        })
    for sc in active_mybae_scheds:
        for t in (sc.get("times") or ([sc.get("time")] if sc.get("time") else [])):
            if t:
                timeline.append({
                    "time": str(t),
                    "minutes": _hm_to_minutes(str(t)),
                    "engineId": "mybae_schedules",
                    "title": f"MYBAE Toàn Trình · {sc.get('name') or 'Lịch hẹn'}",
                    "category": "mybae",
                    "note": "Ưu tiên P1",
                })

    timeline.sort(key=lambda x: (x["minutes"] if x["minutes"] is not None else 9999, x["title"]))
    conflicts = _detect_schedule_conflicts(timeline, lt_cfg, kpi_cfg, ton_cfg, bc_kpis_cfg)

    engines = [
        {
            "id": "lich_truc_auto",
            "group": "inside",
            "title": "Auto Đổ Data Lịch Trực & Tồn TK-BT",
            "enabled": lt_enabled,
            "running": bool(lt_state.get("running")),
            "percent": lt_state.get("percent", 0),
            "scheduleSummary": (
                f"{len(lt_cfg.get('dailyTimes') or [])} mốc ({', '.join(lt_cfg.get('dailyTimes') or [])})"
                if lt_cfg.get("dailyEnabled")
                else ""
            ) + (
                f" + lặp {lt_cfg.get('intervalMinutes', 60)}p"
                if lt_cfg.get("intervalEnabled")
                else ""
            ) or "Đang tắt",
            "nextRunAt": lt_state.get("nextRunAt") or "",
            "lastRunAt": lt_state.get("lastCompletedAt") or lt_state.get("lastRunAt") or "",
            "lastStatus": lt_state.get("lastStatus") or "idle",
            "lastSummary": lt_state.get("lastSummary") or "",
            "config": lt_cfg,
        },
        {
            "id": "kpis_auto",
            "group": "inside",
            "title": "Auto Đổ Data KPIs Tổng Quan (TK/BT/CLL30N)",
            "enabled": kpi_enabled,
            "running": bool(kpi_state.get("running")),
            "percent": kpi_state.get("percent", 0),
            "scheduleSummary": (
                f"{len(kpi_cfg.get('dailyTimes') or [])} mốc ({', '.join(kpi_cfg.get('dailyTimes') or [])})"
                if kpi_cfg.get("dailyEnabled")
                else ""
            ) + (
                f" + lặp {kpi_cfg.get('intervalMinutes', 120)}p"
                if kpi_cfg.get("intervalEnabled")
                else ""
            ) or "Đang tắt",
            "nextRunAt": kpi_state.get("nextRunAt") or "",
            "lastRunAt": kpi_state.get("lastCompletedAt") or kpi_state.get("lastRunAt") or "",
            "lastStatus": kpi_state.get("lastStatus") or "idle",
            "lastSummary": kpi_state.get("lastSummary") or "",
            "config": kpi_cfg,
        },
        {
            "id": "realtime_progress_auto",
            "group": "inside",
            "title": "Auto Đổ Data Tiến Độ RealTime (TK + BT)",
            "enabled": rt_enabled,
            "running": bool(rt_state.get("running")),
            "percent": rt_state.get("percent", 0),
            "scheduleSummary": (
                f"{len(rt_cfg.get('dailyTimes') or [])} mốc ({', '.join(rt_cfg.get('dailyTimes') or [])})"
                if rt_cfg.get("dailyEnabled")
                else ""
            ) + (
                f" + lặp {rt_cfg.get('intervalMinutes', 120)}p"
                if rt_cfg.get("intervalEnabled")
                else ""
            ) or "Đang tắt",
            "nextRunAt": rt_state.get("nextRunAt") or "",
            "lastRunAt": rt_state.get("lastCompletedAt") or rt_state.get("lastRunAt") or "",
            "lastStatus": rt_state.get("lastStatus") or "idle",
            "lastSummary": rt_state.get("lastSummary") or "",
            "config": rt_cfg,
        },
        {
            "id": "zalo_mail_scan",
            "group": "zalo",
            "title": "Zalo · Quét Mail Trễ Hẹn & SOC-SR",
            "enabled": mail_enabled,
            "running": False,
            "scheduleSummary": "Quét định kỳ mỗi 5 phút" if mail_enabled else "Đang tắt",
            "nextRunAt": "",
            "lastRunAt": mail_cfg.get("updatedAt") or "",
            "lastStatus": "active" if mail_enabled else "idle",
            "lastSummary": mail_cfg.get("groupName") or "",
            "config": mail_cfg,
        },
        {
            "id": "zalo_ton_alert",
            "group": "zalo",
            "title": "Zalo · Cảnh báo Tồn BT (TH1–TH3) & TH4 (>24H / >72H)",
            "enabled": ton_enabled,
            "running": False,
            "scheduleSummary": (
                f"TH4: {', '.join(ton_cfg.get('th4_daily_times') or [])}"
                if (ton_cfg.get("th4_enabled") and ton_cfg.get("th4_daily_enabled"))
                else ("TH4: chu kỳ" if ton_cfg.get("th4_enabled") else "TH4 tắt")
            ) + (" · TH2 sau đổ Tồn" if ton_cfg.get("auto_on_import") else ""),
            "nextRunAt": th4_next_at,
            "lastRunAt": ton_rt.get("lastRunAt") or "",
            "lastStatus": ton_rt.get("lastStatus") or "idle",
            "lastSummary": ton_rt.get("lastSummary") or "",
            "config": ton_cfg,
        },
        {
            "id": "zalo_bc_ton_realtime",
            "group": "zalo",
            "title": "Zalo · Gửi Ảnh BC Tồn RealTime",
            "enabled": bc_ton_enabled,
            "running": False,
            "scheduleSummary": (
                f"Cố định: {', '.join(bc_ton_cfg.get('daily_times') or [])}"
                if (bc_ton_enabled and bc_ton_cfg.get("daily_enabled"))
                else ("Tự gửi sau mỗi lần đổ Tồn" if (bc_ton_enabled and bc_ton_cfg.get("send_on_import", True)) else "Đang tắt")
            ),
            "nextRunAt": bc_ton_next_at or bc_ton_next_reason or "",
            "lastRunAt": bc_ton_meta.get("last_sent_at") or "",
            "lastStatus": bc_ton_meta.get("last_status") or "idle",
            "lastSummary": bc_ton_meta.get("last_group_name") or bc_ton_cfg.get("group_name") or "",
            "config": bc_ton_cfg,
        },
        {
            "id": "zalo_bc_kpis",
            "group": "zalo",
            "title": "Zalo · Gửi Ảnh BC KPIs Tổng Quan",
            "enabled": bc_kpis_enabled,
            "running": False,
            "scheduleSummary": (
                f"Cố định: {', '.join(bc_kpis_cfg.get('daily_times') or [])}"
                if (bc_kpis_enabled and bc_kpis_cfg.get("daily_enabled"))
                else (f"Lặp {bc_kpis_cfg.get('interval_minutes', 180)}p" if bc_kpis_enabled else "Đang tắt")
            ),
            "nextRunAt": bc_kpis_rt.get("next_run_at") or "",
            "lastRunAt": bc_kpis_rt.get("last_sent_at") or "",
            "lastStatus": bc_kpis_rt.get("last_status") or "idle",
            "lastSummary": bc_kpis_cfg.get("group_name") or "",
            "config": bc_kpis_cfg,
        },
        {
            "id": "zalo_bc_tien_do",
            "group": "zalo",
            "title": "Zalo · BC Tiến Độ RealTime (Tag CA1 Top 3 dưới)",
            "enabled": bc_td_enabled,
            "running": False,
            "scheduleSummary": (
                f"Cố định: {', '.join(bc_td_cfg.get('daily_times') or [])} (sàn ≤ {bc_td_cfg.get('skip_threshold_cases', 5)} ca)"
                if bc_td_enabled
                else "Đang tắt"
            ),
            "nextRunAt": bc_td_rt.get("next_run_at") or "",
            "lastRunAt": bc_td_rt.get("last_sent_at") or "",
            "lastStatus": bc_td_rt.get("last_status") or "idle",
            "lastSummary": bc_td_cfg.get("group_name") or "",
            "config": bc_td_cfg,
        },
        {
            "id": "mybae_schedules",
            "group": "mybae",
            "title": "MYBAE · Toàn Trình Tự Động (P1)",
            "enabled": len(active_mybae_scheds) > 0,
            "running": False,
            "scheduleSummary": f"{len(active_mybae_scheds)} lịch hẹn đang bật" if active_mybae_scheds else "Chưa đặt lịch",
            "nextRunAt": "",
            "lastRunAt": "",
            "lastStatus": "active" if active_mybae_scheds else "idle",
            "lastSummary": f"Tổng {len(schedules_list)} lịch đã lưu",
            "config": {"count": len(schedules_list), "activeCount": len(active_mybae_scheds)},
        },
        {
            "id": "bypass_auto",
            "group": "mybae",
            "title": "MYBAE · Auto Hậu Kiểm Bypass (P2)",
            "enabled": bypass_enabled,
            "running": bool(bypass_st.get("is_running")),
            "scheduleSummary": f"Chu kỳ {bypass_st.get('interval_minutes', 60)}p + Review 24h" if bypass_enabled else "Đang tắt",
            "nextRunAt": bypass_st.get("next_run") or "",
            "lastRunAt": bypass_st.get("last_run") or "",
            "lastStatus": "active" if bypass_enabled else "idle",
            "lastSummary": bypass_st.get("last_result") or "",
            "config": {
                "enabled": bypass_enabled,
                "interval_minutes": bypass_st.get("interval_minutes", 60),
            },
        },
        {
            "id": "quality360_auto",
            "group": "mybae",
            "title": "MYBAE · 360 Quality Auto (P3)",
            "enabled": q360_enabled,
            "running": bool(q360_st.get("is_running")),
            "scheduleSummary": f"Hàng ngày lúc {q360_st.get('run_time', '12:00')}" if q360_enabled else "Đang tắt",
            "nextRunAt": q360_st.get("next_run") or "",
            "lastRunAt": q360_st.get("last_run") or "",
            "lastStatus": "active" if q360_enabled else "idle",
            "lastSummary": q360_st.get("last_result") or "",
            "config": {
                "enabled": q360_enabled,
                "run_time": q360_st.get("run_time", "12:00"),
            },
        },
    ]

    enabled_count = sum(1 for e in engines if e["enabled"])
    running_count = sum(1 for e in engines if e["running"])

    # Tìm mốc sắp chạy gần nhất trong timeline hôm nay
    now_min = now.hour * 60 + now.minute
    upcoming = [t for t in timeline if t["minutes"] is not None and t["minutes"] > now_min]
    next_slot = upcoming[0] if upcoming else (timeline[0] if timeline else None)

    return {
        "generatedAt": now.strftime("%d/%m/%Y %H:%M:%S"),
        "workingHours": {"start": "08:00", "end": "17:30"},
        "summary": {
            "totalEngines": len(engines),
            "enabledCount": enabled_count,
            "runningCount": running_count,
            "conflictCount": len(conflicts),
            "nextSlot": next_slot,
        },
        "coordinator": task_coordinator.get_status(),
        "timeline": timeline,
        "conflicts": conflicts,
        "engines": engines,
    }


@auto_center_bp.route("/overview", methods=["GET"])
def api_auto_overview():
    try:
        payload = build_auto_overview()
        resp = make_response(jsonify({"ok": True, **payload}))
        resp.headers["Cache-Control"] = "no-store"
        return resp
    except Exception as exc:
        log.exception("Lỗi tải Auto Center overview: %s", exc)
        return jsonify({"ok": False, "error": f"Không tải được Auto Center: {exc}"}), 500


@auto_center_bp.route("/apply-recommended", methods=["POST"])
def api_auto_apply_recommended():
    """Áp dụng 1-click bộ lịch chuẩn tối ưu cho khung giờ làm việc 08:00 – 17:30."""
    applied: list[str] = []
    errors: list[str] = []

    try:
        dashboard_ops_service.save_lt_auto_config(RECOMMENDED_SCHEDULE_PRESET["lich_truc"])
        applied.append("Lịch Trực & Tồn TK-BT (6 mốc: 07:55, 09:30, 11:00, 13:30, 15:00, 16:55)")
    except Exception as exc:
        errors.append(f"Lịch Trực: {exc}")

    try:
        dashboard_kpis_importer.save_kpi_auto_config(RECOMMENDED_SCHEDULE_PRESET["kpis"])
        applied.append("KPIs Tổng Quan (1 mốc sáng: 08:10)")
    except Exception as exc:
        errors.append(f"KPIs: {exc}")

    try:
        realtime_progress_service.save_rt_auto_config(RECOMMENDED_SCHEDULE_PRESET["realtime_progress"])
        applied.append("Tiến Độ RealTime TK+BT (2 mốc: 13:00, 17:00)")
    except Exception as exc:
        errors.append(f"Tiến Độ RealTime: {exc}")

    try:
        ton_bao_tri_alert.save_ton_config(RECOMMENDED_SCHEDULE_PRESET["zalo_ton_th4"])
        applied.append("Zalo TH4 >24H/>72H (2 mốc: 08:05, 17:05)")
    except Exception as exc:
        errors.append(f"Zalo TH4: {exc}")

    try:
        bc_ton_realtime_zalo.save_config(RECOMMENDED_SCHEDULE_PRESET["zalo_bc_ton_realtime"])
        applied.append("Zalo BC Tồn RealTime Ảnh (3 mốc: 08:00, 13:35, 17:00)")
    except Exception as exc:
        errors.append(f"BC Tồn RealTime: {exc}")

    try:
        bc_kpis_tong_quan_zalo.save_config(RECOMMENDED_SCHEDULE_PRESET["zalo_bc_kpis"])
        applied.append("Zalo BC KPIs Tổng Quan Ảnh (1 mốc sáng: 08:20)")
    except Exception as exc:
        errors.append(f"BC KPIs: {exc}")

    try:
        bc_tien_do_realtime_zalo.save_config(RECOMMENDED_SCHEDULE_PRESET["zalo_bc_tien_do"])
        applied.append("Zalo BC Tiến Độ RealTime (2 mốc: 13:30, 17:30)")
    except Exception as exc:
        errors.append(f"BC Tiến Độ RealTime: {exc}")

    try:
        if hasattr(bypass_checker, "auto_bypass"):
            bypass_checker.auto_bypass.configure(
                enabled=RECOMMENDED_SCHEDULE_PRESET["bypass"]["enabled"],
                interval_minutes=RECOMMENDED_SCHEDULE_PRESET["bypass"]["interval_minutes"],
            )
            applied.append("Auto Hậu Kiểm Bypass (chu kỳ 60 phút)")
    except Exception as exc:
        errors.append(f"Bypass: {exc}")

    try:
        quality360_scheduler.configure(
            enabled=RECOMMENDED_SCHEDULE_PRESET["quality360"]["enabled"],
            run_time=RECOMMENDED_SCHEDULE_PRESET["quality360"]["run_time"],
        )
        applied.append("360 Quality Auto (12:15 giờ trưa)")
    except Exception as exc:
        errors.append(f"360 Quality: {exc}")

    overview = build_auto_overview()
    return jsonify({
        "ok": len(errors) == 0,
        "applied": applied,
        "errors": errors,
        "message": f"Đã áp dụng bộ lịch chuẩn 08:00–17:30 cho {len(applied)} luồng Auto.",
        **overview,
    }), (200 if not errors else 207)

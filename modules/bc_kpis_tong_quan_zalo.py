"""
bc_kpis_tong_quan_zalo.py — Dịch vụ Gửi Báo Cáo Dashboard KPIs Tổng Quan Dạng Ảnh lên nhóm Zalo.

Chức năng:
1. Lưu cấu hình (Đội Trưởng, Khoảng thời gian mặc định đầu tháng -> ngày hiện tại - 1,
   Nhóm Zalo nhận, Tag @All, tùy chọn kèm CSKH / bảng NV, Lịch định kỳ 2 chế độ song song:
   chu kỳ N phút + nhiều mốc giờ cố định trong ngày) tại
   `runtime/zalo_alert/bc-kpis-tong-quan-config.json`.
2. Đọc dữ liệu CHỈ ĐỌC từ `dashboard_kpis_service.get_kpi_report(...)` & `get_kpi_options(...)`
   (tuyệt đối không ghi/xóa DB, không chạm D:\\Tool KPI, nhân sự chỉ đọc Sheet 17QLc9... GID 32204814).
3. Render ảnh PNG sắc nét (1760px, font Segoe UI đầy đủ tiếng Việt) theo đúng bố cục Dashboard KPIs
   Tổng Quan (Header + 8 thẻ KPI kỹ thuật + 4 thẻ CSKH + Bảng KPI chi tiết theo nhân viên).
4. Gửi ảnh + caption (có thể kèm `@All`) vào nhóm Zalo qua sidecar `/internal/send-image`,
   hỗ trợ xem trước ảnh, tải PNG, gửi thủ công (bảo vệ bởi ZALO_LIVE_SEND + confirm_send)
   và chạy lịch tự động định kỳ trong nền.
"""

from __future__ import annotations

import base64
import io
import json
import logging
import os
import random
import re
import threading
import time
import unicodedata
from datetime import date, datetime, timedelta, timezone
from typing import Any, Callable

from PIL import Image, ImageDraw, ImageFont

from modules import dashboard_kpis_service as kpi_svc

log = logging.getLogger("bc_kpis_tong_quan_zalo")

VN_TZ = timezone(timedelta(hours=7))

DEFAULT_GROUP_NAME = unicodedata.normalize("NFC", "[Team Phong - DVKH] Phước Long - Long Trường")

VALID_DATE_PRESETS = (
    "month_to_yesterday",
    "month_to_today",
    "yesterday",
    "today",
    "last_7_days",
    "custom",
)

_TIME_HHMM_RE = re.compile(r"^([01]?\d|2[0-3]):([0-5]\d)$")
_DATE_YMD_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")

DEFAULT_CONFIG: dict[str, Any] = {
    "team_leads": [],                   # [] = Tất cả Đội Trưởng
    "date_preset": "month_to_yesterday",  # Mặc định: Đầu tháng -> Hôm qua (ngày hiện tại - 1)
    "start_date": "",                   # YYYY-MM-DD (chỉ dùng khi date_preset == "custom")
    "end_date": "",                     # YYYY-MM-DD (chỉ dùng khi date_preset == "custom")
    "group_id": "",                     # Để trống sẽ tự tìm theo group_name trên Zalo
    "group_name": DEFAULT_GROUP_NAME,
    "tag_all": True,
    "include_cskh": True,
    "include_employee_table": True,
    "custom_note": "",
    # Đặt lịch định kỳ linh hoạt (song song Chu kỳ N phút + Nhiều mốc giờ cố định trong ngày)
    "schedule_enabled": False,
    "interval_enabled": False,
    "interval_minutes": 180,            # 30..1440 phút
    "daily_enabled": True,
    "daily_times": ["08:30", "17:30"],  # Tối đa 12 mốc HH:MM giờ VN
}

_config_lock = threading.Lock()
_state_lock = threading.Lock()
_send_lock = threading.Lock()
_sched_lock = threading.Lock()

_sidecar_caller: Callable[..., tuple[int, Any]] | None = None
_sched_thread: threading.Thread | None = None
_sched_stop = threading.Event()
_sched_wake = threading.Event()

_last_send_meta: dict[str, Any] = {
    "last_sent_at": None,
    "last_trigger": "",
    "last_status": "idle",  # idle | sent | skipped | error
    "last_group_name": "",
    "last_error": "",
    "last_period": "",
    "next_run_at": None,
    "next_run_reason": "",
}


def register_sidecar_caller(caller: Callable[..., tuple[int, Any]]) -> None:
    global _sidecar_caller
    _sidecar_caller = caller


def _get_runtime_dir() -> str:
    raw = (os.getenv("ZALO_RUNTIME_DIR") or "").strip()
    if raw:
        return os.path.abspath(raw)
    import config

    return os.path.join(config.get_app_dir(), "runtime", "zalo_alert")


def get_config_path() -> str:
    return os.path.join(_get_runtime_dir(), "bc-kpis-tong-quan-config.json")


def get_state_path() -> str:
    return os.path.join(_get_runtime_dir(), "bc-kpis-tong-quan-state.json")


def _atomic_write_json(path: str, payload: Any) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f"{path}.tmp.{os.getpid()}.{int(time.time() * 1000)}"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


def _norm_nfc(val: Any) -> str:
    return unicodedata.normalize("NFC", str(val or "")).strip()


def _norm_cmp(val: Any) -> str:
    return " ".join(_norm_nfc(val).lower().split())


def _clamp_int(val: Any, default: int, lo: int, hi: int) -> int:
    try:
        num = int(float(val))
    except (TypeError, ValueError):
        return default
    return max(lo, min(hi, num))


def _sanitize_str_list(raw: Any, max_items: int = 80, max_len: int = 120) -> list[str]:
    if not isinstance(raw, list):
        return []
    out: list[str] = []
    seen: set[str] = set()
    for item in raw:
        s = _norm_nfc(item)[:max_len]
        if not s:
            continue
        k = _norm_cmp(s)
        if k in seen:
            continue
        seen.add(k)
        out.append(s)
        if len(out) >= max_items:
            break
    return out


def normalize_daily_times(raw: Any, *, strict: bool = False) -> list[str]:
    if isinstance(raw, str):
        parts = [p for p in re.split(r"[\s,;]+", raw.strip()) if p]
    elif isinstance(raw, (list, tuple, set)):
        parts = [str(x or "").strip() for x in raw]
    else:
        return list(DEFAULT_CONFIG["daily_times"])

    out: list[str] = []
    seen: set[str] = set()
    for p in parts:
        if not p:
            continue
        m = _TIME_HHMM_RE.match(p)
        if not m:
            if strict:
                raise ValueError(f"Mốc giờ '{p}' không hợp lệ (định dạng HH:MM, ví dụ 08:30).")
            continue
        norm = f"{int(m.group(1)):02d}:{int(m.group(2)):02d}"
        if norm not in seen:
            seen.add(norm)
            out.append(norm)
    out.sort()
    return out[:12]


def _validate_ymd(raw: Any, field_name: str) -> str:
    s = str(raw or "").strip()
    if not s:
        return ""
    if not _DATE_YMD_RE.match(s):
        raise ValueError(f"{field_name} không hợp lệ (định dạng YYYY-MM-DD).")
    try:
        date.fromisoformat(s)
    except ValueError as exc:
        raise ValueError(f"{field_name} không phải ngày hợp lệ.") from exc
    return s


def _sanitize_config(raw: dict[str, Any], *, strict: bool = True) -> dict[str, Any]:
    preset = str(raw.get("date_preset") or DEFAULT_CONFIG["date_preset"]).strip().lower()
    if preset not in VALID_DATE_PRESETS:
        preset = "month_to_yesterday"

    start_date = _validate_ymd(raw.get("start_date"), "start_date") if strict else str(raw.get("start_date") or "").strip()[:10]
    end_date = _validate_ymd(raw.get("end_date"), "end_date") if strict else str(raw.get("end_date") or "").strip()[:10]
    if start_date and end_date and start_date > end_date:
        if strict:
            raise ValueError("Ngày bắt đầu (start_date) không được lớn hơn ngày kết thúc (end_date).")
        start_date, end_date = end_date, start_date

    group_id = _norm_nfc(raw.get("group_id") or "")
    if group_id and (not group_id.isdigit() or not (5 <= len(group_id) <= 30)):
        raise ValueError("group_id không hợp lệ (phải là chuỗi số 5–30 chữ số hoặc để trống).")
    group_name = _norm_nfc(raw.get("group_name") if raw.get("group_name") is not None else DEFAULT_GROUP_NAME)[:150]
    custom_note = _norm_nfc(raw.get("custom_note") or "")[:300]

    daily_times = (
        normalize_daily_times(raw.get("daily_times"), strict=strict)
        if "daily_times" in raw
        else list(DEFAULT_CONFIG["daily_times"])
    )
    interval_enabled = bool(raw.get("interval_enabled", DEFAULT_CONFIG["interval_enabled"]))
    daily_enabled = bool(raw.get("daily_enabled", DEFAULT_CONFIG["daily_enabled"]))
    schedule_enabled = bool(raw.get("schedule_enabled", DEFAULT_CONFIG["schedule_enabled"]))

    return {
        "team_leads": _sanitize_str_list(raw.get("team_leads"), max_items=60),
        "date_preset": preset,
        "start_date": start_date,
        "end_date": end_date,
        "group_id": group_id,
        "group_name": group_name or DEFAULT_GROUP_NAME,
        "tag_all": bool(raw.get("tag_all", True)),
        "include_cskh": bool(raw.get("include_cskh", True)),
        "include_employee_table": bool(raw.get("include_employee_table", True)),
        "custom_note": custom_note,
        "schedule_enabled": schedule_enabled,
        "interval_enabled": interval_enabled,
        "interval_minutes": _clamp_int(raw.get("interval_minutes"), 180, 30, 1440),
        "daily_enabled": daily_enabled,
        "daily_times": daily_times,
    }


def _has_active_schedule(cfg: dict[str, Any]) -> bool:
    if not cfg.get("schedule_enabled"):
        return False
    return bool(cfg.get("interval_enabled") or (cfg.get("daily_enabled") and (cfg.get("daily_times") or [])))


def load_config() -> dict[str, Any]:
    with _config_lock:
        path = get_config_path()
        if os.path.isfile(path):
            try:
                with open(path, "r", encoding="utf-8") as f:
                    raw = json.load(f)
                if isinstance(raw, dict):
                    return _sanitize_config({**DEFAULT_CONFIG, **raw}, strict=False)
            except Exception as exc:
                log.warning("Không đọc được bc-kpis-tong-quan-config.json (%s), dùng mặc định.", exc)
        return dict(DEFAULT_CONFIG)


def save_config(patch: dict[str, Any]) -> dict[str, Any]:
    current = load_config()
    merged = _sanitize_config({**current, **(patch if isinstance(patch, dict) else {})}, strict=True)
    with _config_lock:
        _atomic_write_json(get_config_path(), merged)
    if _has_active_schedule(merged):
        ensure_scheduler_started()
    else:
        _last_send_meta["next_run_at"] = None
        _last_send_meta["next_run_reason"] = ""
    _sched_wake.set()
    return merged


def _load_sched_state() -> dict[str, Any]:
    with _state_lock:
        path = get_state_path()
        if not os.path.isfile(path):
            return {}
        try:
            with open(path, "r", encoding="utf-8") as f:
                raw = json.load(f)
            return dict(raw) if isinstance(raw, dict) else {}
        except Exception:
            return {}


def _save_sched_state(state: dict[str, Any]) -> None:
    with _state_lock:
        _atomic_write_json(get_state_path(), state)


def resolve_date_range(
    cfg: dict[str, Any],
    *,
    today: date | None = None,
) -> tuple[str, str, str]:
    """
    Tính khoảng thời gian (start_ymd, end_ymd, display_label) theo `date_preset`.
    Mặc định `month_to_yesterday`:
    - Ngày 2 trở đi: từ ngày 01 tháng hiện tại -> ngày hiện tại - 1 (VD ngày 2 lấy 01 -> 01).
    - Ngày 1 đầu tháng: tự lấy trọn tháng trước từ ngày 01 -> ngày cuối tháng trước
      (VD ngày 01/12 lấy 01/11 -> 30/11, áp dụng cho mọi tháng tiếp theo).
    """
    now_d = today or datetime.now(VN_TZ).date()
    preset = str(cfg.get("date_preset") or "month_to_yesterday").strip().lower()

    if preset == "custom":
        s_raw = str(cfg.get("start_date") or "").strip()
        e_raw = str(cfg.get("end_date") or "").strip()
        if s_raw and e_raw:
            d1 = date.fromisoformat(s_raw)
            d2 = date.fromisoformat(e_raw)
            if d1 > d2:
                d1, d2 = d2, d1
            return d1.isoformat(), d2.isoformat(), f"{d1:%d/%m/%Y} → {d2:%d/%m/%Y}"
        preset = "month_to_yesterday"

    if preset == "today":
        d1 = d2 = now_d
    elif preset == "yesterday":
        d1 = d2 = now_d - timedelta(days=1)
    elif preset == "last_7_days":
        d1 = now_d - timedelta(days=6)
        d2 = now_d
    elif preset == "month_to_today":
        d1 = date(now_d.year, now_d.month, 1)
        d2 = now_d
    else:
        # month_to_yesterday (mặc định): lấy trọn tháng trước vào ngày mùng 1; từ ngày 2 về 01 -> (Hôm nay - 1)
        d2 = now_d - timedelta(days=1)
        d1 = date(d2.year, d2.month, 1)

    return d1.isoformat(), d2.isoformat(), f"{d1:%d/%m/%Y} → {d2:%d/%m/%Y}"


def get_runtime_status() -> dict[str, Any]:
    cfg = load_config()
    s_ymd, e_ymd, period_label = resolve_date_range(cfg)
    return {
        "config": cfg,
        "configPersisted": os.path.isfile(get_config_path()),
        "schedulerAlive": bool(_sched_thread is not None and _sched_thread.is_alive()),
        "resolvedStartDate": s_ymd,
        "resolvedEndDate": e_ymd,
        "resolvedPeriodLabel": period_label,
        **_last_send_meta,
    }


def get_filter_options(force: bool = False) -> dict[str, Any]:
    opts = kpi_svc.get_kpi_options(force=force)
    s_ymd, e_ymd, period_label = resolve_date_range({"date_preset": "month_to_yesterday"})
    return {
        "teamLeads": list(opts.get("team_leads") or []),
        "lastSyncTime": str(opts.get("last_sync_time") or ""),
        "counts": opts.get("counts") or {},
        "defaultGroupName": DEFAULT_GROUP_NAME,
        "defaultRange": {
            "startDate": s_ymd,
            "endDate": e_ymd,
            "label": period_label,
        },
    }


# ─────────────────────────────────────────────────────────────────────────────
#  TÍNH ĐIỂM & XẾP HẠNG KPIs TỔNG QUAN (ĐỒNG BỘ VỚI DASHBOARD)
# ─────────────────────────────────────────────────────────────────────────────
def _to_finite_float(val: Any) -> float | None:
    if val is None or isinstance(val, bool):
        return None
    try:
        f = float(val)
    except (TypeError, ValueError):
        return None
    if f != f or f in (float("inf"), float("-inf")):
        return None
    return f


def _assign_metric_points(
    eligible_rows: list[dict[str, Any]],
    n: int,
    field: str,
    *,
    ascending: bool,
) -> dict[str, int | None]:
    result: dict[str, int | None] = {}
    valid: list[tuple[str, float]] = []
    for row in eligible_rows:
        acc = str(row.get("account") or "")
        v = _to_finite_float(row.get(field))
        if v is None:
            result[acc] = None
        else:
            valid.append((acc, v))

    valid.sort(key=lambda item: item[1], reverse=not ascending)

    prev_val: float | None = None
    prev_rank_idx = 0
    for idx, (acc, val) in enumerate(valid):
        rank_idx = prev_rank_idx if (prev_val is not None and val == prev_val) else idx
        prev_val = val
        prev_rank_idx = rank_idx
        result[acc] = max(1, n - rank_idx)
    return result


def compute_kpi_scores_and_ranks(employees: list[dict[str, Any]]) -> dict[str, Any]:
    """
    Tính điểm & xếp hạng KPIs Tổng Quan theo phạm vi nhân sự hiện tại:
    - Điều kiện xét: Total TK (KPI) + Bảo Trì + Swap >= 1 (nếu < 1 thì không xét).
    - Với N nhân sự đủ điều kiện:
      1. RT-TK, RT-BT, CLL30N, PS7N BT, PS7N TK: càng nhỏ càng tốt (nhỏ nhất N điểm -> lớn nhất 1 điểm).
      2. TỔNG ĐH: càng cao càng tốt (cao nhất N điểm -> nhỏ nhất 1 điểm).
      3. Tổng điểm = tổng điểm 6 chỉ số (tối đa 6*N điểm) -> xếp hạng #1..#N.
    """
    by_account: dict[str, dict[str, Any]] = {}
    eligible_rows: list[dict[str, Any]] = []

    for emp in employees:
        acc = str(emp.get("account") or "")
        work_vol = (
            int(emp.get("tk_kpi_volume") or 0)
            + int(emp.get("bt_volume") or 0)
            + int(emp.get("tk_swap_volume") or 0)
        )
        if work_vol >= 1:
            eligible_rows.append(emp)
        else:
            by_account[acc] = {
                "eligible": False,
                "work_volume": work_vol,
                "total_score": None,
                "max_score": 0,
                "rank": None,
                "eligible_count": 0,
                "breakdown": {
                    "rt_tk": None,
                    "rt_bt": None,
                    "cll30n": None,
                    "clps7n": None,
                    "clpn7n_tk": None,
                    "total_dh": None,
                },
            }

    n = len(eligible_rows)
    max_score = n * 6
    if n == 0:
        return {"by_account": by_account, "eligible_count": 0, "max_score": 0, "top3": []}

    for info in by_account.values():
        info["eligible_count"] = n
        info["max_score"] = max_score

    pts_rt_tk = _assign_metric_points(eligible_rows, n, "rt_tk_hours", ascending=True)
    pts_rt_bt = _assign_metric_points(eligible_rows, n, "rt_bt_hours", ascending=True)
    pts_cll30n = _assign_metric_points(eligible_rows, n, "cll30n_pct", ascending=True)
    pts_clps7n = _assign_metric_points(eligible_rows, n, "clps7n_pct", ascending=True)
    pts_clpn7n_tk = _assign_metric_points(eligible_rows, n, "clpn7n_tk_pct", ascending=True)
    pts_total_dh = _assign_metric_points(eligible_rows, n, "total_dung_hen_pct", ascending=False)

    scored_pairs: list[tuple[dict[str, Any], dict[str, Any]]] = []
    for emp in eligible_rows:
        acc = str(emp.get("account") or "")
        work_vol = (
            int(emp.get("tk_kpi_volume") or 0)
            + int(emp.get("bt_volume") or 0)
            + int(emp.get("tk_swap_volume") or 0)
        )
        breakdown = {
            "rt_tk": pts_rt_tk.get(acc),
            "rt_bt": pts_rt_bt.get(acc),
            "cll30n": pts_cll30n.get(acc),
            "clps7n": pts_clps7n.get(acc),
            "clpn7n_tk": pts_clpn7n_tk.get(acc),
            "total_dh": pts_total_dh.get(acc),
        }
        total = sum(v for v in breakdown.values() if isinstance(v, int))
        score_obj = {
            "eligible": True,
            "work_volume": work_vol,
            "total_score": total,
            "max_score": max_score,
            "rank": None,
            "eligible_count": n,
            "breakdown": breakdown,
        }
        by_account[acc] = score_obj
        scored_pairs.append((emp, score_obj))

    scored_pairs.sort(
        key=lambda pair: (
            -(pair[1]["total_score"] or 0),
            -float(pair[0].get("total_dung_hen_pct") or 0.0),
            -int(pair[1]["work_volume"]),
            str(pair[0].get("account") or ""),
        )
    )

    prev_total: int | None = None
    prev_rank = 1
    for idx, (_, score_obj) in enumerate(scored_pairs):
        cur_total = int(score_obj["total_score"] or 0)
        rank = prev_rank if (prev_total is not None and cur_total == prev_total) else (idx + 1)
        prev_total = cur_total
        prev_rank = rank
        score_obj["rank"] = rank

    top3: list[dict[str, Any]] = []
    for emp, score_obj in scored_pairs[:3]:
        top3.append({
            "account": str(emp.get("account") or ""),
            "name": str(emp.get("name") or emp.get("account") or ""),
            "code": str(emp.get("code") or ""),
            "team_lead": str(emp.get("team_lead") or ""),
            "block": str(emp.get("block") or ""),
            "rank": score_obj["rank"],
            "total_score": score_obj["total_score"],
            "max_score": max_score,
            "eligible_count": n,
            "work_volume": score_obj["work_volume"],
            "tk_kpi_volume": int(emp.get("tk_kpi_volume") or 0),
            "bt_volume": int(emp.get("bt_volume") or 0),
            "tk_swap_volume": int(emp.get("tk_swap_volume") or 0),
            "rt_tk_fmt": str(emp.get("rt_tk_fmt") or "-"),
            "rt_bt_fmt": str(emp.get("rt_bt_fmt") or "-"),
            "cll30n_pct": emp.get("cll30n_pct", 0),
            "clps7n_pct": emp.get("clps7n_pct", 0),
            "clpn7n_tk_pct": emp.get("clpn7n_tk_pct", 0),
            "total_dung_hen_pct": emp.get("total_dung_hen_pct", 0),
            "breakdown": dict(score_obj["breakdown"]),
        })

    return {
        "by_account": by_account,
        "eligible_count": n,
        "max_score": max_score,
        "top3": top3,
    }


# ─────────────────────────────────────────────────────────────────────────────
#  LẤY DỮ LIỆU & CAPTION ZALO CHO BÁO CÁO KPIS TỔNG QUAN
# ─────────────────────────────────────────────────────────────────────────────
def build_kpis_report_payload(
    cfg_override: dict[str, Any] | None = None,
    *,
    force: bool = False,
    today_override: date | None = None,
) -> dict[str, Any]:
    cfg = load_config()
    if cfg_override:
        cfg = _sanitize_config({**cfg, **cfg_override}, strict=True)

    start_ymd, end_ymd, period_label = resolve_date_range(cfg, today=today_override)
    team_leads = list(cfg.get("team_leads") or [])
    team_lead_param = "|".join(team_leads) if team_leads else None

    report = kpi_svc.get_kpi_report(
        start_date=start_ymd,
        end_date=end_ymd,
        team_lead=team_lead_param,
        force=force,
    )

    employees = [dict(e) for e in (report.get("employees") or [])]
    ranking_summary = compute_kpi_scores_and_ranks(employees)
    score_by_acc = ranking_summary["by_account"]
    for emp in employees:
        sc = score_by_acc.get(str(emp.get("account") or "")) or {}
        emp["kpi_eligible"] = bool(sc.get("eligible"))
        emp["kpi_score"] = sc.get("total_score")
        emp["kpi_max_score"] = sc.get("max_score", ranking_summary["max_score"])
        emp["kpi_rank"] = sc.get("rank")
        emp["kpi_breakdown"] = sc.get("breakdown") or {}

    # Sắp xếp giống Dashboard KPIs Tổng Quan: Tổng Đúng Hẹn tăng dần (những NV cần lưu ý lên đầu)
    employees.sort(
        key=lambda e: (
            float(e.get("total_dung_hen_pct") or 0.0),
            str(e.get("account") or ""),
        )
    )

    scope_label = ", ".join(team_leads) if team_leads else "Toàn đơn vị"
    meta = report.get("metadata") or {}
    now_vn_str = datetime.now(VN_TZ).strftime("%d/%m/%Y %H:%M:%S")
    last_sync = str(meta.get("last_sync_time") or now_vn_str)

    return {
        "config": cfg,
        "startDate": start_ymd,
        "endDate": end_ymd,
        "periodLabel": period_label,
        "scopeLabel": scope_label,
        "lastSyncTime": last_sync,
        "renderedAt": now_vn_str,
        "overall_summary": report.get("overall_summary") or {},
        "dich_vu": report.get("dich_vu") or {},
        "employees": employees,
        "ranking_summary": ranking_summary,
    }


def build_zalo_caption(payload: dict[str, Any]) -> tuple[str, list[dict[str, Any]]]:
    cfg = payload["config"]
    tag_all = bool(cfg.get("tag_all", True))
    prefix = "@All " if tag_all else ""
    s = payload.get("overall_summary") or {}
    dv = (payload.get("dich_vu") or {}).get("summary") or {}

    dh_status = "ĐẠT" if s.get("dung_hen_status") == "PASS" else "CHƯA ĐẠT"
    lines = [
        f"{prefix}📊 BÁO CÁO DASHBOARD KPIs TỔNG QUAN ({payload['periodLabel']})",
        f"👥 Phạm vi: {payload['scopeLabel']} ({s.get('total_nv_active', len(payload.get('employees') or []))} nhân sự)",
        f"🎯 Tổng Đúng Hẹn: {s.get('total_dung_hen_pct', 0)}% ({dh_status}) · KL: {s.get('total_work_volume', 0):,} phiếu (TK: {s.get('tk_volume_kpi', 0):,} | BT: {s.get('bt_volume', 0):,})",
        f"⏱️ RT-TK: {s.get('rt_tk_fmt', '-')} | RT-BT: {s.get('rt_bt_fmt', '-')} · CLL30N: {s.get('cll30n_pct', 0)}% · PS7N BT: {s.get('clps7n_pct', 0)}% · PS7N TK: {s.get('clpn7n_tk_pct', 0)}%",
    ]
    if cfg.get("include_cskh", True) and dv.get("avg_ti_le_da_tt") is not None:
        rm_pct = dv.get("avg_pct_rm_hien_tai")
        rm_str = f"{rm_pct:.2f}%" if isinstance(rm_pct, (int, float)) else "—"
        lines.append(
            f"💼 CSKH: Công nợ {dv['avg_ti_le_da_tt']:.2f}% · RM KH: {dv.get('total_roi_mang_kh', 0):,} · RM Dự kiến: {dv.get('total_roi_mang_du_kien', 0):,} ({rm_str})"
        )
    lines.append(f"🕒 Dữ liệu đồng bộ lúc: {payload['lastSyncTime']}")

    custom_note = _norm_nfc(cfg.get("custom_note") or "")
    if custom_note:
        lines.append(f"📝 {custom_note}")

    msg = "\n".join(lines)
    mentions = [{"pos": 0, "uid": "-1", "len": 4}] if tag_all else []
    return msg, mentions


# ─────────────────────────────────────────────────────────────────────────────
#  RENDER ẢNH PNG BÁO CÁO DASHBOARD KPIs TỔNG QUAN (PILLOW + SEGOE UI, 1760px)
# ─────────────────────────────────────────────────────────────────────────────
def _load_font(size: int, weight: str = "regular") -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    win_fonts = os.path.join(os.environ.get("WINDIR", "C:\\Windows"), "Fonts")
    candidates_map = {
        "bold": ["segoeuib.ttf", "arialbd.ttf", "tahomabd.ttf", "DejaVuSans-Bold.ttf"],
        "semibold": ["seguisb.ttf", "segoeuib.ttf", "arialbd.ttf", "DejaVuSans-Bold.ttf"],
        "regular": ["segoeui.ttf", "arial.ttf", "tahoma.ttf", "DejaVuSans.ttf"],
    }
    for fname in candidates_map.get(weight, candidates_map["regular"]):
        for base in (win_fonts, "/usr/share/fonts/truetype/dejavu", "/usr/share/fonts/truetype/liberation"):
            fpath = os.path.join(base, fname)
            if os.path.isfile(fpath):
                try:
                    return ImageFont.truetype(fpath, size=size)
                except Exception:
                    continue
    return ImageFont.load_default()


def _text_size(draw: ImageDraw.ImageDraw, text: str, font: Any) -> tuple[int, int]:
    bbox = draw.textbbox((0, 0), text, font=font)
    return int(bbox[2] - bbox[0]), int(bbox[3] - bbox[1])


def _truncate_text(draw: ImageDraw.ImageDraw, text: str, font: Any, max_w: int) -> str:
    s = str(text or "")
    if not s:
        return ""
    w, _ = _text_size(draw, s, font)
    if w <= max_w:
        return s
    ell = "…"
    lo, hi = 0, len(s)
    while lo < hi:
        mid = (lo + hi + 1) // 2
        tw, _ = _text_size(draw, s[:mid] + ell, font)
        if tw <= max_w:
            lo = mid
        else:
            hi = mid - 1
    return (s[:lo] + ell) if lo > 0 else ell


def _draw_pill(
    draw: ImageDraw.ImageDraw,
    x: int,
    y: int,
    text: str,
    font: Any,
    bg: str,
    fg: str,
    border: str | None = None,
    pad_x: int = 9,
    pad_y: int = 4,
    radius: int = 6,
) -> tuple[int, int]:
    bbox = draw.textbbox((0, 0), text, font=font)
    tw = int(bbox[2] - bbox[0])
    th = int(bbox[3] - bbox[1])
    w = tw + pad_x * 2
    h = th + pad_y * 2
    draw.rounded_rectangle((x, y, x + w, y + h), radius=radius, fill=bg, outline=border, width=1 if border else 0)
    draw.text((x + pad_x - bbox[0], y + pad_y - bbox[1]), text, font=font, fill=fg)
    return w, h


def _draw_cell_text(
    draw: ImageDraw.ImageDraw,
    box: tuple[int, int, int, int],
    text: str,
    font: Any,
    fill: str,
    align: str = "center",
    pad_x: int = 8,
) -> None:
    x0, y0, x1, y1 = box
    avail_w = max(12, (x1 - x0) - 2 * pad_x)
    s = _truncate_text(draw, text, font, avail_w)
    tw, th = _text_size(draw, s, font)
    ty = y0 + (y1 - y0 - th) // 2 - 1
    if align == "left":
        tx = x0 + pad_x
    elif align == "right":
        tx = x1 - pad_x - tw
    else:
        tx = x0 + (x1 - x0 - tw) // 2
    draw.text((tx, ty), s, font=font, fill=fill)


def _draw_two_line_cell(
    draw: ImageDraw.ImageDraw,
    box: tuple[int, int, int, int],
    top_text: str,
    top_font: Any,
    top_fill: str,
    bot_text: str,
    bot_font: Any,
    bot_fill: str,
    align: str = "center",
    pad_x: int = 8,
    gap: int = 3,
) -> None:
    x0, y0, x1, y1 = box
    avail_w = max(12, (x1 - x0) - 2 * pad_x)
    s1 = _truncate_text(draw, top_text, top_font, avail_w)
    s2 = _truncate_text(draw, bot_text, bot_font, avail_w)
    w1, h1 = _text_size(draw, s1, top_font)
    w2, h2 = _text_size(draw, s2, bot_font)
    total_h = h1 + gap + h2
    sy = y0 + (y1 - y0 - total_h) // 2 - 1
    if align == "left":
        tx1 = tx2 = x0 + pad_x
    elif align == "right":
        tx1 = x1 - pad_x - w1
        tx2 = x1 - pad_x - w2
    else:
        tx1 = x0 + (x1 - x0 - w1) // 2
        tx2 = x0 + (x1 - x0 - w2) // 2
    draw.text((tx1, sy), s1, font=top_font, fill=top_fill)
    draw.text((tx2, sy + h1 + gap), s2, font=bot_font, fill=bot_fill)


def _fmt_int(val: Any) -> str:
    try:
        return f"{int(val or 0):,}".replace(",", ".")
    except (TypeError, ValueError):
        return "0"


def _fmt_pct(val: Any, digits: int = 2) -> str:
    if val is None:
        return "—"
    try:
        f = float(val)
        return f"{f:.{digits}f}%".replace(".00%", "%") if digits == 2 else f"{f:.{digits}f}%"
    except (TypeError, ValueError):
        return "—"


def render_bc_kpis_image(payload: dict[str, Any]) -> tuple[bytes, int, int]:
    """
    Render ảnh PNG Dashboard KPIs Tổng Quan (1860px, font Segoe UI đầy đủ tiếng Việt):
    - Header tiêu đề + Kỳ báo cáo + Phạm vi Đội Trưởng + Dữ liệu lúc
    - 8 thẻ KPI Kỹ thuật Tổng quan (2 hàng × 4 thẻ)
    - 4 thẻ Chăm Sóc Khách Hàng (Công nợ & Rời mạng) — tùy chọn `include_cskh`
    - Bảng KPI Chi Tiết Theo Nhân Viên (kèm cột Điểm & Xếp hạng) — tùy chọn `include_employee_table`
    """
    W = 1860
    PAD = 24
    INNER_W = W - PAD * 2  # 1812px

    cfg = payload.get("config") or {}
    s = payload.get("overall_summary") or {}
    dv_box = payload.get("dich_vu") or {}
    dv = dv_box.get("summary") or {}
    employees: list[dict[str, Any]] = list(payload.get("employees") or [])

    include_cskh = bool(cfg.get("include_cskh", True))
    include_table = bool(cfg.get("include_employee_table", True))

    max_emp_rows = 60
    emp_truncated = max(0, len(employees) - max_emp_rows)
    shown_emps = employees[:max_emp_rows]

    # Tính trước chiều cao canvas
    HEADER_H = 66
    KPI_ROW_H = 128
    KPI_GAP = 14
    CSKH_SEC_H = (26 + 104 + 16) if include_cskh else 0

    TBL_TITLE_H = 44
    TBL_GRP_H = 28
    TBL_SUB_H = 34
    EMP_ROW_H = 52
    TBL_CARD_H = 0
    if include_table:
        body_cnt = max(1, len(shown_emps)) + (1 if emp_truncated else 0)
        TBL_CARD_H = TBL_TITLE_H + TBL_GRP_H + TBL_SUB_H + body_cnt * EMP_ROW_H + 6

    GAP = 16
    H = (
        PAD
        + HEADER_H
        + GAP
        + KPI_ROW_H * 2 + KPI_GAP
        + GAP
        + CSKH_SEC_H
        + (TBL_CARD_H + GAP if include_table else 0)
        + PAD
    )

    img = Image.new("RGB", (W, H), "#f8fafc")
    draw = ImageDraw.Draw(img)

    # Fonts
    f_h1 = _load_font(20, "bold")
    f_sec = _load_font(13, "bold")
    f_card_lbl = _load_font(12, "bold")
    f_card_num = _load_font(30, "bold")
    f_card_sub = _load_font(12, "regular")
    f_card_sub_b = _load_font(12, "bold")
    f_badge = _load_font(11, "bold")
    f_badge_sm = _load_font(10, "bold")
    f_tbl_title = _load_font(15, "bold")
    f_grp_hdr = _load_font(12, "bold")
    f_sub_hdr = _load_font(11, "bold")
    f_cell = _load_font(12, "regular")
    f_cell_b = _load_font(12, "bold")
    f_small = _load_font(11, "regular")

    y = PAD

    # ── 1. HEADER BANNER ─────────────────────────────────────────────────────
    draw.rounded_rectangle((PAD, y, W - PAD, y + HEADER_H), radius=12, fill="#0f172a")
    draw.rounded_rectangle((PAD, y, PAD + 8, y + HEADER_H), radius=4, fill="#2563eb")
    draw.text((PAD + 22, y + 12), "BÁO CÁO DASHBOARD KPIs TỔNG QUAN", font=f_h1, fill="#ffffff")
    sub_hdr = f"Phạm vi: {payload.get('scopeLabel', 'Toàn đơn vị')}  ·  Kỳ báo cáo: {payload.get('periodLabel', '')}"
    draw.text((PAD + 22, y + 40), _truncate_text(draw, sub_hdr, f_card_sub, 920), font=f_card_sub, fill="#cbd5e1")

    # Right pills in header
    hdr_pills = [
        (f"Đồng bộ: {payload.get('lastSyncTime', '')}", "#1e293b", "#e2e8f0", "#334155"),
        (f"{len(employees)} Nhân viên", "#1d4ed8", "#ffffff", "#3b82f6"),
        (f"Kỳ: {payload.get('periodLabel', '')}", "#065f46", "#d1fae5", "#10b981"),
    ]
    rx = W - PAD - 16
    for txt, bg, fg, bdr in hdr_pills:
        tw, th = _text_size(draw, txt, f_badge)
        pw = tw + 20
        rx -= pw
        _draw_pill(draw, rx, y + (HEADER_H - (th + 10)) // 2, txt, f_badge, bg, fg, border=bdr, pad_x=10, pad_y=5, radius=8)
        rx -= 8

    y += HEADER_H + GAP

    # ── 2. 8 THẺ KPI KỸ THUẬT TỔNG QUAN (2 HÀNG × 4 THẺ) ─────────────────────
    card_w = (INNER_W - KPI_GAP * 3) // 4  # 417px

    def _status_colors(status: str) -> tuple[str, str, str, str]:
        if status == "FAIL":
            return "#dc2626", "#fecaca", "#dc2626", "KHÔNG ĐẠT"
        return "#059669", "#a7f3d0", "#059669", "ĐẠT"

    rt_tk_c, rt_tk_bdr, rt_tk_bg, rt_tk_lbl = _status_colors(str(s.get("rt_tk_status", "PASS")))
    rt_bt_c, rt_bt_bdr, rt_bt_bg, rt_bt_lbl = _status_colors(str(s.get("rt_bt_status", "PASS")))
    cll_c, cll_bdr, cll_bg, cll_lbl = _status_colors(str(s.get("cll30n_status", "PASS")))
    clps_c, clps_bdr, clps_bg, clps_lbl = _status_colors(str(s.get("clps7n_status", "PASS")))
    clpn_c, clpn_bdr, clpn_bg, clpn_lbl = _status_colors(str(s.get("clpn7n_tk_status", "PASS")))
    dh_c, dh_bdr, dh_bg, dh_lbl = _status_colors(str(s.get("dung_hen_status", "PASS")))

    kpi_cards: list[dict[str, Any]] = [
        {
            "label": "TRIỂN KHAI (TK)",
            "value": _fmt_int(s.get("tk_total_volume", 0)),
            "accent": "#2563eb",
            "border": "#bfdbfe",
            "line1": f"Tính KPI: {_fmt_int(s.get('tk_volume_kpi', 0))} (Đúng: {_fmt_int(s.get('tk_dung_hen_1', 0))} | Trễ: {_fmt_int(s.get('tk_dung_hen_0', 0))})",
            "line2": f"Đúng hẹn TK: {s.get('tk_dung_hen_pct', 0)}%",
            "pills": [
                (f">72H: {s.get('tk_gt_72h', 0)}", "#dc2626" if (s.get("tk_gt_72h") or 0) > 0 else "#e2e8f0", "#ffffff" if (s.get("tk_gt_72h") or 0) > 0 else "#475569"),
                *([(f"Swap: {s.get('tk_swap_volume', 0)}", "#f3e8ff", "#7e22ce")] if (s.get("tk_swap_volume") or 0) > 0 else []),
            ],
        },
        {
            "label": "BẢO TRÌ (BT)",
            "value": _fmt_int(s.get("bt_volume", 0)),
            "accent": "#0f766e",
            "border": "#99f6e4",
            "line1": f"Đúng hẹn: {_fmt_int(s.get('bt_dung_hen_1', 0))} | Trễ hẹn: {_fmt_int(s.get('bt_dung_hen_0', 0))}",
            "line2": f"Đúng hẹn BT: {s.get('bt_dung_hen_pct', 0)}%",
            "pills": [
                (f">24H: {s.get('bt_gt_24h', 0)} phiếu", "#dc2626" if (s.get("bt_gt_24h") or 0) > 0 else "#e2e8f0", "#ffffff" if (s.get("bt_gt_24h") or 0) > 0 else "#475569"),
            ],
        },
        {
            "label": "RT - TRIỂN KHAI (≤ 18H)",
            "value": str(s.get("rt_tk_fmt") or "-"),
            "accent": rt_tk_c,
            "border": rt_tk_bdr,
            "line1": "Thời gian trung bình triển khai",
            "line2": "Chỉ tiêu cam kết: ≤ 18.0H",
            "pills": [(rt_tk_lbl, rt_tk_bg, "#ffffff")],
        },
        {
            "label": "RT - BẢO TRÌ (≤ 8H)",
            "value": str(s.get("rt_bt_fmt") or "-"),
            "accent": rt_bt_c,
            "border": rt_bt_bdr,
            "line1": "Thời gian trung bình bảo trì",
            "line2": "Chỉ tiêu cam kết: ≤ 8.0H",
            "pills": [(rt_bt_lbl, rt_bt_bg, "#ffffff")],
        },
        {
            "label": "CLL 30 NGÀY (≤ 7%)",
            "value": f"{s.get('cll30n_pct', 0)}%",
            "accent": cll_c,
            "border": cll_bdr,
            "line1": f"SL lặp: {_fmt_int(s.get('cll30n_count', 0))} / {_fmt_int(s.get('kh_cls_count', 0))} KH",
            "line2": "Chỉ tiêu chất lượng: ≤ 7.0%",
            "pills": [(cll_lbl, cll_bg, "#ffffff")],
        },
        {
            "label": "PS7N BT (≤ 3%)",
            "value": f"{s.get('clps7n_pct', 0)}%",
            "accent": clps_c,
            "border": clps_bdr,
            "line1": f"Phát sinh 7N: {_fmt_int(s.get('clps7n_count', 0))} / {_fmt_int(s.get('kh_cls_count', 0))}",
            "line2": "Chỉ tiêu chất lượng: ≤ 3.0%",
            "pills": [(clps_lbl, clps_bg, "#ffffff")],
        },
        {
            "label": "PS7N TK (≤ 3%)",
            "value": f"{s.get('clpn7n_tk_pct', 0)}%",
            "accent": clpn_c,
            "border": clpn_bdr,
            "line1": f"HĐ phát sinh: {_fmt_int(s.get('clpn7n_tk_count', 0))} / {_fmt_int(s.get('tk_volume_kpi', 0))}",
            "line2": "Chỉ tiêu chất lượng: ≤ 3.0%",
            "pills": [(clpn_lbl, clpn_bg, "#ffffff")],
        },
        {
            "label": "TỔNG ĐÚNG HẸN (≥ 97.2%)",
            "value": f"{s.get('total_dung_hen_pct', 0)}%",
            "accent": dh_c,
            "border": dh_bdr,
            "line1": f"Tổng KL: {_fmt_int(s.get('total_work_volume', 0))} phiếu",
            "line2": f"TK >72H: {s.get('tk_gt_72h', 0)} | BT >24H: {s.get('bt_gt_24h', 0)}",
            "pills": [(f"{dh_lbl} ({'<' if dh_lbl == 'KHÔNG ĐẠT' else '>='} 97.2%)", dh_bg, "#ffffff")],
        },
    ]

    for idx, card in enumerate(kpi_cards):
        row_i = idx // 4
        col_i = idx % 4
        cx0 = PAD + col_i * (card_w + KPI_GAP)
        cy0 = y + row_i * (KPI_ROW_H + KPI_GAP)
        cx1 = cx0 + card_w
        cy1 = cy0 + KPI_ROW_H

        draw.rounded_rectangle((cx0, cy0, cx1, cy1), radius=12, fill="#ffffff", outline=card["border"], width=1)
        draw.rounded_rectangle((cx0, cy0 + 2, cx0 + 6, cy1 - 2), radius=3, fill=card["accent"])
        draw.text((cx0 + 18, cy0 + 12), card["label"], font=f_card_lbl, fill=card["accent"])
        draw.text((cx0 + 18, cy0 + 30), card["value"], font=f_card_num, fill=card["accent"])

        # Top-right pills
        px = cx1 - 14
        for p_txt, p_bg, p_fg in reversed(card["pills"]):
            tw, _ = _text_size(draw, p_txt, f_badge)
            pw = tw + 18
            px -= pw
            _draw_pill(draw, px, cy0 + 36, p_txt, f_badge, p_bg, p_fg, pad_x=9, pad_y=4, radius=6)
            px -= 6

        draw.text((cx0 + 18, cy0 + 76), _truncate_text(draw, card["line1"], f_card_sub, card_w - 30), font=f_card_sub, fill="#334155")
        draw.text((cx0 + 18, cy0 + 98), _truncate_text(draw, card["line2"], f_card_sub_b, card_w - 30), font=f_card_sub_b, fill="#475569")

    y += KPI_ROW_H * 2 + KPI_GAP + GAP

    # ── 3. HÀNG 2: 4 THẺ CHĂM SÓC KHÁCH HÀNG (CÔNG NỢ & RỜI MẠNG) ────────────
    if include_cskh:
        draw.rounded_rectangle((PAD, y + 2, PAD + 6, y + 20), radius=3, fill="#0284c7")
        cskh_scope = (
            f"CHĂM SÓC KHÁCH HÀNG (CÔNG NỢ & RỜI MẠNG) — Đang tổng hợp theo {dv.get('count', 0)} NV đang lọc"
            if dv_box.get("scoped")
            else "CHĂM SÓC KHÁCH HÀNG (CÔNG NỢ & RỜI MẠNG) — Sheet KPI Dịch Vụ"
        )
        draw.text((PAD + 14, y + 2), cskh_scope, font=f_sec, fill="#0369a1")
        y += 26

        avg_cn = dv.get("avg_ti_le_da_tt")
        cn_ok = isinstance(avg_cn, (int, float)) and avg_cn >= 95.0
        rm_kh = int(dv.get("total_roi_mang_kh") or 0)
        rm_dk = int(dv.get("total_roi_mang_du_kien") or 0)
        avg_rm = dv.get("avg_pct_rm_hien_tai")
        rm_ok = isinstance(avg_rm, (int, float)) and avg_rm <= 1.5

        cskh_cards = [
            {
                "label": "% CÔNG NỢ (J)",
                "value": f"{avg_cn:.2f}%" if isinstance(avg_cn, (int, float)) else "—",
                "accent": "#059669" if cn_ok else ("#ea580c" if avg_cn is not None else "#64748b"),
                "border": "#a7f3d0" if cn_ok else "#fed7aa",
                "sub": "TB % công nợ thu hồi",
                "pill": ("ĐẠT (>= 95%)" if cn_ok else "CHƯA ĐẠT (< 95%)", "#059669" if cn_ok else "#dc2626") if avg_cn is not None else ("Chưa có", "#64748b"),
            },
            {
                "label": "RM KẾ HOẠCH THÁNG (M)",
                "value": _fmt_int(rm_kh) if dv.get("count", 0) > 0 else "—",
                "accent": "#d97706",
                "border": "#fde68a",
                "sub": "Tổng rời mạng kế hoạch tháng",
                "pill": None,
            },
            {
                "label": "RỜI MẠNG DỰ KIẾN (T)",
                "value": _fmt_int(rm_dk) if dv.get("count", 0) > 0 else "—",
                "accent": "#dc2626",
                "border": "#fecdd3",
                "sub": (
                    f"Vượt KH: +{_fmt_int(rm_dk - rm_kh)}"
                    if (rm_kh > 0 and rm_dk > rm_kh)
                    else (f"Trong KH: còn {_fmt_int(rm_kh - rm_dk)} buffer" if rm_kh > 0 else "Tổng rời mạng dự kiến")
                ),
                "pill": None,
            },
            {
                "label": "% RM HIỆN TẠI (U)",
                "value": f"{avg_rm:.2f}%" if isinstance(avg_rm, (int, float)) else "—",
                "accent": "#059669" if rm_ok else ("#dc2626" if avg_rm is not None else "#64748b"),
                "border": "#a7f3d0" if rm_ok else "#fecaca",
                "sub": "TB % rời mạng hiện tại",
                "pill": ("ĐẠT (<= 1.5%)" if rm_ok else "CHƯA ĐẠT (> 1.5%)", "#059669" if rm_ok else "#dc2626") if avg_rm is not None else ("Chưa có", "#64748b"),
            },
        ]

        CSKH_H = 104
        for idx, card in enumerate(cskh_cards):
            cx0 = PAD + idx * (card_w + KPI_GAP)
            cx1 = cx0 + card_w
            cy0, cy1 = y, y + CSKH_H
            draw.rounded_rectangle((cx0, cy0, cx1, cy1), radius=12, fill="#ffffff", outline=card["border"], width=1)
            draw.rounded_rectangle((cx0, cy0 + 2, cx0 + 6, cy1 - 2), radius=3, fill=card["accent"])
            draw.text((cx0 + 18, cy0 + 12), card["label"], font=f_card_lbl, fill=card["accent"])
            draw.text((cx0 + 18, cy0 + 30), card["value"], font=f_card_num, fill=card["accent"])
            if card["pill"]:
                ptxt, pbg = card["pill"]
                tw, _ = _text_size(draw, ptxt, f_badge)
                _draw_pill(draw, cx1 - 14 - (tw + 18), cy0 + 38, ptxt, f_badge, pbg, "#ffffff", pad_x=9, pad_y=4, radius=6)
            draw.text((cx0 + 18, cy0 + 74), _truncate_text(draw, card["sub"], f_card_sub, card_w - 30), font=f_card_sub, fill="#475569")

        y += CSKH_H + GAP

    # ── 4. BẢNG KPI CHI TIẾT THEO NHÂN VIÊN ──────────────────────────────────
    if include_table:
        tx0, ty0, tx1, ty1 = PAD, y, W - PAD, y + TBL_CARD_H
        draw.rounded_rectangle((tx0, ty0, tx1, ty1), radius=12, fill="#ffffff", outline="#e2e8f0", width=1)

        # Thanh tiêu đề bảng
        draw.rounded_rectangle((tx0 + 1, ty0 + 1, tx1 - 1, ty0 + TBL_TITLE_H), radius=11, fill="#f8fafc")
        draw.rectangle((tx0 + 1, ty0 + TBL_TITLE_H - 12, tx1 - 1, ty0 + TBL_TITLE_H), fill="#f8fafc")
        draw.line((tx0, ty0 + TBL_TITLE_H, tx1, ty0 + TBL_TITLE_H), fill="#e2e8f0", width=1)
        draw.text((tx0 + 16, ty0 + 12), "BẢNG KPI CHI TIẾT THEO NHÂN VIÊN", font=f_tbl_title, fill="#0f172a")
        _draw_pill(draw, tx0 + 310, ty0 + 11, f"{len(employees)} Nhân viên", f_badge, "#2563eb", "#ffffff", pad_x=10, pad_y=4, radius=7)
        tbl_meta = f"Kỳ: {payload.get('periodLabel', '')}  ·  Đồng bộ: {payload.get('lastSyncTime', '')}"
        mw, _ = _text_size(draw, tbl_meta, f_small)
        draw.text((tx1 - 16 - mw, ty0 + 15), tbl_meta, font=f_small, fill="#64748b")

        # 19 cột (tổng đúng = 1812px)
        cols = [
            ("stt", "STT", 44, "center", "#f8fafc", "#334155"),
            ("emp", "NHÂN VIÊN (INSIDE ACC)", 220, "left", "#f8fafc", "#334155"),
            ("lead", "ĐỘI TRƯỞNG / BLOCK", 196, "left", "#f8fafc", "#334155"),
            ("dv_cn", "% Công nợ", 78, "center", "#fdf2f8", "#be185d"),
            ("dv_kh", "RM KH", 56, "center", "#fdf2f8", "#be185d"),
            ("dv_dk", "RM DK", 56, "center", "#fdf2f8", "#be185d"),
            ("dv_rm", "% RM", 64, "center", "#fdf2f8", "#be185d"),
            ("tk", "TK (KPI)", 82, "center", "#eff6ff", "#1d4ed8"),
            ("bt", "Bảo Trì", 82, "center", "#eff6ff", "#1d4ed8"),
            ("swap", "Swap", 52, "center", "#eff6ff", "#1d4ed8"),
            ("rt_tk", "RT-TK ≤18H", 96, "center", "#fff7ed", "#c2410c"),
            ("rt_bt", "RT-BT ≤8H", 96, "center", "#fff7ed", "#c2410c"),
            ("cll30", "CLL30N ≤7%", 92, "center", "#faf5ff", "#7e22ce"),
            ("clps7", "PS7N BT ≤3%", 92, "center", "#faf5ff", "#7e22ce"),
            ("clpn7", "PS7N TK ≤3%", 92, "center", "#faf5ff", "#7e22ce"),
            ("tot_dh", "TỔNG ĐH ≥97.2%", 142, "center", "#ecfdf5", "#047857"),
            ("tk_dh", "ĐH TK %", 86, "center", "#ecfdf5", "#047857"),
            ("bt_dh", "ĐH BT %", 86, "center", "#ecfdf5", "#047857"),
            ("rank_score", "ĐIỂM / HẠNG", 100, "center", "#fef3c7", "#92400e"),
        ]

        # Hàng header nhóm (Group Header)
        gy0 = ty0 + TBL_TITLE_H
        gy1 = gy0 + TBL_GRP_H
        grp_spans = [
            (460, "THÔNG TIN NHÂN VIÊN", "#f1f5f9", "#334155"),
            (254, "CHĂM SÓC KHÁCH HÀNG", "#fce7f3", "#9d174d"),
            (216, "KHỐI LƯỢNG CÔNG VIỆC", "#dbeafe", "#1e40af"),
            (192, "TIẾN ĐỘ (RT)", "#ffedd5", "#9a3412"),
            (276, "CHẤT LƯỢNG (CLL)", "#f3e8ff", "#6b21a8"),
            (314, "CAM KẾT TIẾN ĐỘ", "#d1fae5", "#065f46"),
            (100, "XẾP HẠNG", "#fde68a", "#92400e"),
        ]
        gx = tx0
        for g_w, g_title, g_bg, g_fg in grp_spans:
            draw.rectangle((gx + 1, gy0 + 1, gx + g_w, gy1), fill=g_bg)
            _draw_cell_text(draw, (gx, gy0, gx + g_w, gy1), g_title, f_grp_hdr, g_fg, align="center")
            draw.line((gx + g_w, gy0, gx + g_w, gy1 + TBL_SUB_H), fill="#e2e8f0", width=1)
            gx += g_w
        draw.line((tx0, gy1, tx1, gy1), fill="#e2e8f0", width=1)

        # Hàng header cột chi tiết
        sy0 = gy1
        sy1 = sy0 + TBL_SUB_H
        cx = tx0
        for _, col_lbl, col_w, align, hdr_bg, hdr_fg in cols:
            draw.rectangle((cx + 1, sy0 + 1, cx + col_w, sy1), fill=hdr_bg)
            _draw_cell_text(draw, (cx, sy0, cx + col_w, sy1), col_lbl, f_sub_hdr, hdr_fg, align=align, pad_x=6)
            cx += col_w
        draw.line((tx0, sy1, tx1, sy1), fill="#cbd5e1", width=1)

        # Các dòng nhân viên
        ry = sy1
        if not shown_emps:
            _draw_cell_text(
                draw,
                (tx0, ry, tx1, ry + EMP_ROW_H),
                "Không có dữ liệu nhân viên trong khoảng thời gian / Đội Trưởng đã chọn.",
                f_cell,
                "#64748b",
                align="center",
            )
        else:
            for r_idx, emp in enumerate(shown_emps):
                ry0, ry1 = ry, ry + EMP_ROW_H
                row_bg = "#ffffff" if r_idx % 2 == 0 else "#f8fafc"
                draw.rectangle((tx0 + 1, ry0, tx1 - 1, ry1), fill=row_bg)

                cx = tx0
                for key, _, col_w, align, _, _ in cols:
                    box = (cx, ry0, cx + col_w, ry1)
                    if key == "stt":
                        _draw_cell_text(draw, box, str(r_idx + 1), f_cell, "#64748b")
                    elif key == "emp":
                        name_s = str(emp.get("name") or emp.get("account") or "-")
                        code_s = str(emp.get("code") or "")
                        sub_s = f"{emp.get('account', '')}{f' ({code_s})' if code_s and code_s != '-' else ''}"
                        _draw_two_line_cell(draw, box, name_s, f_cell_b, "#0f172a", sub_s, f_small, "#2563eb", align="left", pad_x=10)
                    elif key == "lead":
                        lead_s = str(emp.get("team_lead") or "-")
                        blk_s = str(emp.get("block") or "-")
                        _draw_two_line_cell(draw, box, lead_s, f_cell_b, "#334155", blk_s, f_small, "#64748b", align="left", pad_x=8)
                    elif key == "dv_cn":
                        v = emp.get("dv_ti_le_da_tt")
                        col_c = "#059669" if (isinstance(v, (int, float)) and v >= 95.0) else ("#ea580c" if v is not None else "#94a3b8")
                        _draw_cell_text(draw, box, f"{v:.2f}%" if isinstance(v, (int, float)) else "—", f_cell_b, col_c)
                    elif key == "dv_kh":
                        v = emp.get("dv_roi_mang_kh")
                        _draw_cell_text(draw, box, str(int(v)) if isinstance(v, (int, float)) else "—", f_cell_b, "#b45309")
                    elif key == "dv_dk":
                        v = emp.get("dv_roi_mang_du_kien")
                        _draw_cell_text(draw, box, str(int(v)) if isinstance(v, (int, float)) else "—", f_cell_b, "#dc2626")
                    elif key == "dv_rm":
                        v = emp.get("dv_pct_rm_hien_tai")
                        col_c = "#059669" if (isinstance(v, (int, float)) and v <= 1.5) else ("#dc2626" if v is not None else "#94a3b8")
                        _draw_cell_text(draw, box, f"{v:.2f}%" if isinstance(v, (int, float)) else "—", f_cell_b, col_c)
                    elif key == "tk":
                        tk_v = int(emp.get("tk_kpi_volume") or 0)
                        gt72 = int(emp.get("tk_gt_72h") or 0)
                        # Top count + bottom badge
                        tw, _ = _text_size(draw, str(tk_v), f_cell_b)
                        draw.text((cx + (col_w - tw) // 2, ry0 + 6), str(tk_v), font=f_cell_b, fill="#2563eb")
                        bt_lbl = f">72H: {gt72}"
                        btw, _ = _text_size(draw, bt_lbl, f_badge_sm)
                        if gt72 > 0:
                            _draw_pill(draw, cx + (col_w - (btw + 12)) // 2, ry0 + 26, bt_lbl, f_badge_sm, "#dc2626", "#ffffff", pad_x=6, pad_y=3, radius=5)
                        else:
                            draw.text((cx + (col_w - btw) // 2, ry0 + 28), bt_lbl, font=f_badge_sm, fill="#94a3b8")
                    elif key == "bt":
                        bt_v = int(emp.get("bt_volume") or 0)
                        gt24 = int(emp.get("bt_gt_24h") or 0)
                        tw, _ = _text_size(draw, str(bt_v), f_cell_b)
                        draw.text((cx + (col_w - tw) // 2, ry0 + 6), str(bt_v), font=f_cell_b, fill="#0f766e")
                        bt_lbl = f">24H: {gt24}"
                        btw, _ = _text_size(draw, bt_lbl, f_badge_sm)
                        if gt24 > 0:
                            _draw_pill(draw, cx + (col_w - (btw + 12)) // 2, ry0 + 26, bt_lbl, f_badge_sm, "#dc2626", "#ffffff", pad_x=6, pad_y=3, radius=5)
                        else:
                            draw.text((cx + (col_w - btw) // 2, ry0 + 28), bt_lbl, font=f_badge_sm, fill="#94a3b8")
                    elif key == "swap":
                        _draw_cell_text(draw, box, str(int(emp.get("tk_swap_volume") or 0)), f_cell_b, "#475569")
                    elif key == "rt_tk":
                        txt = str(emp.get("rt_tk_fmt") or "-")
                        st_rt = emp.get("rt_tk_status")
                        if st_rt == "FAIL":
                            tw, th = _text_size(draw, txt, f_badge)
                            _draw_pill(draw, cx + (col_w - (tw + 14)) // 2, ry0 + (EMP_ROW_H - (th + 8)) // 2, txt, f_badge, "#fee2e2", "#b91c1c", border="#fecaca", pad_x=7, pad_y=4, radius=6)
                        else:
                            _draw_cell_text(draw, box, txt, f_cell_b, "#059669" if st_rt == "PASS" else "#94a3b8")
                    elif key == "rt_bt":
                        txt = str(emp.get("rt_bt_fmt") or "-")
                        st_rt = emp.get("rt_bt_status")
                        if st_rt == "FAIL":
                            tw, th = _text_size(draw, txt, f_badge)
                            _draw_pill(draw, cx + (col_w - (tw + 14)) // 2, ry0 + (EMP_ROW_H - (th + 8)) // 2, txt, f_badge, "#dc2626", "#ffffff", pad_x=7, pad_y=4, radius=6)
                        else:
                            _draw_cell_text(draw, box, txt, f_cell_b, "#059669" if st_rt == "PASS" else "#94a3b8")
                    elif key == "cll30":
                        pct = _fmt_pct(emp.get("cll30n_pct", 0))
                        fail = emp.get("cll30n_status") == "FAIL"
                        sub = f"({emp.get('cll30n_count', 0)}/{emp.get('kh_cls_count', 0)})"
                        _draw_two_line_cell(draw, box, pct, f_cell_b, "#dc2626" if fail else "#059669", sub, f_small, "#64748b")
                    elif key == "clps7":
                        pct = _fmt_pct(emp.get("clps7n_pct", 0))
                        fail = emp.get("clps7n_status") == "FAIL"
                        sub = f"({emp.get('clps7n_count', 0)}/{emp.get('kh_cls_count', 0)})"
                        _draw_two_line_cell(draw, box, pct, f_cell_b, "#dc2626" if fail else "#059669", sub, f_small, "#64748b")
                    elif key == "clpn7":
                        pct = _fmt_pct(emp.get("clpn7n_tk_pct", 0))
                        fail = emp.get("clpn7n_tk_status") == "FAIL"
                        sub = f"({emp.get('clpn7n_tk_count', 0)}/{emp.get('tk_kpi_volume', 0)})"
                        _draw_two_line_cell(draw, box, pct, f_cell_b, "#dc2626" if fail else "#059669", sub, f_small, "#64748b")
                    elif key == "tot_dh":
                        pct = _fmt_pct(emp.get("total_dung_hen_pct", 0))
                        is_pass = emp.get("dung_hen_status") == "PASS"
                        pill_txt = f"{pct} {'Đạt' if is_pass else 'Chưa đạt'}"
                        tw, th = _text_size(draw, pill_txt, f_badge)
                        _draw_pill(
                            draw,
                            cx + (col_w - (tw + 16)) // 2,
                            ry0 + (EMP_ROW_H - (th + 10)) // 2,
                            pill_txt,
                            f_badge,
                            "#059669" if is_pass else "#dc2626",
                            "#ffffff",
                            pad_x=8,
                            pad_y=5,
                            radius=6,
                        )
                    elif key == "tk_dh":
                        v = float(emp.get("tk_dung_hen_pct") or 0)
                        _draw_cell_text(draw, box, _fmt_pct(v), f_cell_b, "#059669" if v >= 97.2 else "#dc2626")
                    elif key == "bt_dh":
                        v = float(emp.get("bt_dung_hen_pct") or 0)
                        _draw_cell_text(draw, box, _fmt_pct(v), f_cell_b, "#059669" if v >= 97.2 else "#dc2626")
                    elif key == "rank_score":
                        if emp.get("kpi_eligible") and emp.get("kpi_score") is not None:
                            rk = int(emp.get("kpi_rank") or 0)
                            sc = int(emp.get("kpi_score") or 0)
                            mx = int(emp.get("kpi_max_score") or 0)
                            if rk == 1:
                                rk_bg, rk_fg = "#f59e0b", "#ffffff"
                            elif rk == 2:
                                rk_bg, rk_fg = "#64748b", "#ffffff"
                            elif rk == 3:
                                rk_bg, rk_fg = "#ea580c", "#ffffff"
                            else:
                                rk_bg, rk_fg = "#fef3c7", "#92400e"
                            rk_txt = f"#{rk}"
                            tw, _ = _text_size(draw, rk_txt, f_badge)
                            _draw_pill(draw, cx + (col_w - (tw + 14)) // 2, ry0 + 6, rk_txt, f_badge, rk_bg, rk_fg, pad_x=7, pad_y=2, radius=6)
                            sc_txt = f"{sc}/{mx}đ" if mx > 0 else f"{sc}đ"
                            stw, _ = _text_size(draw, sc_txt, f_small)
                            draw.text((cx + (col_w - stw) // 2, ry0 + 30), sc_txt, font=f_small, fill="#0f172a")
                        else:
                            _draw_cell_text(draw, box, "—", f_cell, "#94a3b8")
                    cx += col_w

                draw.line((tx0 + 1, ry1, tx1 - 1, ry1), fill="#e2e8f0", width=1)
                ry = ry1

            if emp_truncated:
                _draw_cell_text(
                    draw,
                    (tx0, ry, tx1, ry + EMP_ROW_H),
                    f"… và {emp_truncated} nhân viên khác (lọc theo Đội Trưởng để xem đầy đủ chi tiết từng nhóm).",
                    f_small,
                    "#64748b",
                    align="center",
                )

    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    return buf.getvalue(), W, H


# ─────────────────────────────────────────────────────────────────────────────
#  BẢNG TUYÊN DƯƠNG TOP 3 NHÂN SỰ XUẤT SẮC (TÍCH CỰC — KHÔNG PHÊ BÌNH)
# ─────────────────────────────────────────────────────────────────────────────
_PRAISE_INTRO_VARIANTS = (
    "Cùng thả tim và gửi ngàn lời chúc mừng tới TOP 3 chiến binh xuất sắc nhất kỳ này nào cả nhà ơi! 🎉✨",
    "Xin một tràng pháo tay thật giòn giã vinh danh TOP 3 gương mặt bứt phá ấn tượng nhất team mình nhé! 👏🌟",
    "Quá tuyệt vời luôn cả team ơi! Cùng gọi tên và tuyên dương TOP 3 nhân sự giữ phong độ đỉnh cao nhất kỳ này! 🏆🔥",
    "Năng lượng tích cực lên nào! Xin chúc mừng TOP 3 anh em dẫn đầu bảng điểm KPIs với kết quả siêu ấn tượng! 🚀💛",
)

_PRAISE_CLOSING_VARIANTS = (
    "Cảm ơn anh em đã luôn giữ tinh thần nhiệt huyết và tận tâm vì khách hàng. Cả team cùng giữ vững phong độ và bứt phá mạnh mẽ hơn nữa nhé! 💪🌈",
    "Phong độ đỉnh cao, tinh thần hết mình! Chúc TOP 3 luôn giữ lửa và cả nhà mình cùng nhau tạo nên thật nhiều cột mốc rực rỡ hơn nữa nhé! ✨🙌",
    "Mỗi ngày một bước tiến mới! Cảm ơn nỗ lực tuyệt vời của TOP 3 và toàn thể anh em trong team — cùng lan tỏa năng lượng tích cực này nhé! 🌟❤️",
    "Tuyệt vời quá anh em ơi! Chúc mọi người luôn tràn đầy năng lượng, làm việc thật vui và tiếp tục chinh phục những điểm số thật đẹp nhé! 🎯🎉",
)

_last_praise_idx: dict[str, int] = {}


def _pick_praise_phrase(pool_key: str, variants: tuple[str, ...]) -> str:
    if len(variants) <= 1:
        return variants[0] if variants else ""
    last = _last_praise_idx.get(pool_key, -1)
    choices = [i for i in range(len(variants)) if i != last]
    idx = random.choice(choices)
    _last_praise_idx[pool_key] = idx
    return variants[idx]


def _utf16_len(text: str) -> int:
    return len(text.encode("utf-16-le")) // 2


def _resolve_zalo_mentions_for_top3(top3: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Ánh xạ Top 3 nhân sự (Inside Account + Họ Tên) sang Zalo UID để tag @mention."""
    runtime_dir = _get_runtime_dir()
    group_members_path = os.path.join(runtime_dir, "group-members.json")
    ktv_map_path = os.path.join(runtime_dir, "ktv-map.json")

    uid_by_name: dict[str, tuple[str, str]] = {}
    uid_by_acc: dict[str, tuple[str, str]] = {}

    if os.path.isfile(group_members_path):
        try:
            with open(group_members_path, "r", encoding="utf-8") as f:
                raw_gm = json.load(f)
            members = raw_gm.get("members") if isinstance(raw_gm, dict) else (raw_gm if isinstance(raw_gm, list) else [])
            for m in members or []:
                uid = str(m.get("uid") or m.get("id") or m.get("userId") or "").strip()
                dname = _norm_nfc(m.get("displayName") or m.get("zaloName") or m.get("name") or "")
                if uid and dname:
                    uid_by_name[_norm_cmp(dname)] = (uid, dname)
        except Exception:
            pass

    if os.path.isfile(ktv_map_path):
        try:
            with open(ktv_map_path, "r", encoding="utf-8") as f:
                raw_km = json.load(f)
            if isinstance(raw_km, dict):
                for k, v in raw_km.items():
                    key_up = _norm_nfc(k).upper()
                    if isinstance(v, dict):
                        uid = str(v.get("uid") or v.get("zaloUid") or v.get("zaloId") or "").strip()
                        dname = _norm_nfc(v.get("displayName") or v.get("name") or "")
                        if uid:
                            uid_by_acc[key_up] = (uid, dname or k)
                    elif isinstance(v, str) and v.strip():
                        uid_by_acc[key_up] = (v.strip(), k)
        except Exception:
            pass

    resolved: list[dict[str, Any]] = []
    for item in top3:
        acc = _norm_nfc(item.get("account")).upper()
        ho_ten = _norm_nfc(item.get("name"))
        uid = ""
        display_name = ho_ten or acc

        if acc and acc in uid_by_acc:
            uid, display_name = uid_by_acc[acc]
        elif ho_ten and _norm_cmp(ho_ten) in uid_by_name:
            uid, display_name = uid_by_name[_norm_cmp(ho_ten)]
        elif ho_ten:
            parts = _norm_cmp(ho_ten).split()
            tail2 = " ".join(parts[-2:]) if len(parts) >= 2 else _norm_cmp(ho_ten)
            if tail2:
                for nk, (u, dn) in uid_by_name.items():
                    if tail2 in nk or nk in _norm_cmp(ho_ten):
                        uid, display_name = u, dn
                        break

        resolved.append({
            **item,
            "zaloUid": uid,
            "zaloDisplayName": display_name or ho_ten or acc,
        })
    return resolved


def build_top3_praise_caption_and_mentions(
    payload: dict[str, Any],
) -> tuple[str, list[dict[str, Any]]]:
    """
    Tạo caption Zalo tuyên dương TOP 3 nhân sự xuất sắc nhất với giọng điệu tích cực,
    khích lệ tinh thần (tuyệt đối không phê bình), kèm @mention chính xác theo UTF-16.
    """
    ranking = payload.get("ranking_summary") or {}
    top3_raw = list(ranking.get("top3") or [])
    if not top3_raw:
        return "", []

    top3 = _resolve_zalo_mentions_for_top3(top3_raw)
    period_label = payload.get("periodLabel") or ""
    scope_label = payload.get("scopeLabel") or "Toàn đơn vị"
    eligible_count = int(ranking.get("eligible_count") or len(top3))
    max_score = int(ranking.get("max_score") or (eligible_count * 6))

    intro = _pick_praise_phrase("intro", _PRAISE_INTRO_VARIANTS)
    closing = _pick_praise_phrase("closing", _PRAISE_CLOSING_VARIANTS)

    medals = ("🥇", "🥈", "🥉")
    chunks: list[str] = [
        f"🏆 BẢNG TUYÊN DƯƠNG TOP 3 NHÂN SỰ XUẤT SẮC ({period_label})\n",
        f"👥 Phạm vi: {scope_label} ({eligible_count} NS xét hạng · Thang tối đa {max_score}đ)\n",
        f"{intro}\n\n",
    ]

    mentions: list[dict[str, Any]] = []
    cur_u16 = sum(_utf16_len(c) for c in chunks)

    for idx, item in enumerate(top3):
        medal = medals[idx] if idx < len(medals) else "⭐"
        rk = int(item.get("rank") or (idx + 1))
        sc = int(item.get("total_score") or 0)
        uid = str(item.get("zaloUid") or "").strip()
        dname = str(item.get("zaloDisplayName") or item.get("name") or item.get("account") or "").strip()
        acc = str(item.get("account") or "").strip()

        prefix = f"{medal} Hạng #{rk}: "
        chunks.append(prefix)
        cur_u16 += _utf16_len(prefix)

        if uid:
            tag_txt = f"@{dname}"
            tag_len = _utf16_len(tag_txt)
            mentions.append({"pos": cur_u16, "uid": uid, "len": tag_len})
            chunks.append(tag_txt)
            cur_u16 += tag_len
        else:
            name_txt = item.get("name") or acc
            chunks.append(name_txt)
            cur_u16 += _utf16_len(name_txt)

        detail_line = (
            f" ({acc}) — ⭐ {sc}/{max_score}đ\n"
            f"   • Tổng ĐH: {_fmt_pct(item.get('total_dung_hen_pct', 0))} · "
            f"RT-TK: {item.get('rt_tk_fmt', '-')} · RT-BT: {item.get('rt_bt_fmt', '-')} · "
            f"CLL30N: {_fmt_pct(item.get('cll30n_pct', 0))} · PS7N BT: {_fmt_pct(item.get('clps7n_pct', 0))} · "
            f"PS7N TK: {_fmt_pct(item.get('clpn7n_tk_pct', 0))}\n"
        )
        chunks.append(detail_line)
        cur_u16 += _utf16_len(detail_line)

    tail = f"\n🌟 {closing}"
    chunks.append(tail)
    return "".join(chunks), mentions


def render_top3_praise_image(payload: dict[str, Any]) -> tuple[bytes, int, int]:
    """
    Render ảnh PNG Bảng Tuyên Dương TOP 3 Nhân Sự Xuất Sắc (1280px, font Segoe UI)
    với tông màu ấm áp, tươi sáng, tôn vinh thành tích nổi bật (không phê bình).
    """
    ranking = payload.get("ranking_summary") or {}
    top3 = list(ranking.get("top3") or [])
    eligible_count = int(ranking.get("eligible_count") or len(top3))
    max_score = int(ranking.get("max_score") or (eligible_count * 6))

    W = 1340
    PAD = 28
    INNER_W = W - PAD * 2

    HEADER_H = 104
    CARD_H = 132
    CARD_GAP = 16
    FOOTER_H = 62
    GAP = 20

    cards_count = max(1, len(top3))
    H = PAD + HEADER_H + GAP + cards_count * CARD_H + max(0, cards_count - 1) * CARD_GAP + GAP + FOOTER_H + PAD

    img = Image.new("RGB", (W, H), "#fffbeb")
    draw = ImageDraw.Draw(img)

    f_title = _load_font(24, "bold")
    f_sub = _load_font(14, "regular")
    f_rank = _load_font(22, "bold")
    f_name = _load_font(21, "bold")
    f_acc = _load_font(13, "semibold")
    f_score = _load_font(26, "bold")
    f_score_sub = _load_font(12, "semibold")
    f_pill = _load_font(12, "bold")
    f_footer = _load_font(14, "semibold")

    y = PAD

    # ── HEADER VINH DANH ──
    draw.rounded_rectangle((PAD, y, W - PAD, y + HEADER_H), radius=16, fill="#0f172a")
    draw.rounded_rectangle((PAD, y, PAD + 10, y + HEADER_H), radius=5, fill="#f59e0b")
    draw.text((PAD + 28, y + 18), "BẢNG TUYÊN DƯƠNG TOP 3 NHÂN SỰ XUẤT SẮC", font=f_title, fill="#fef08a")
    sub_txt = (
        f"Phạm vi: {payload.get('scopeLabel', 'Toàn đơn vị')}  ·  "
        f"Kỳ KPIs: {payload.get('periodLabel', '')}  ·  "
        f"Xét hạng: {eligible_count} NS (KL ≥ 1)"
    )
    draw.text((PAD + 28, y + 58), _truncate_text(draw, sub_txt, f_sub, INNER_W - 280), font=f_sub, fill="#e2e8f0")

    badge_txt = f"THANG TỐI ĐA: {max_score} ĐIỂM"
    tw, th = _text_size(draw, badge_txt, f_pill)
    _draw_pill(
        draw,
        W - PAD - 22 - (tw + 24),
        y + (HEADER_H - (th + 14)) // 2,
        badge_txt,
        f_pill,
        "#f59e0b",
        "#0f172a",
        pad_x=12,
        pad_y=7,
        radius=10,
    )

    y += HEADER_H + GAP

    # ── 3 THẺ VINH DANH TOP 3 ──
    themes = [
        # Hạng 1 — Vàng Gold
        {"bg": "#ffffff", "border": "#f59e0b", "bar": "#f59e0b", "badge_bg": "#fef3c7", "badge_fg": "#92400e", "tag": "HẠNG 1 · QUÁN QUÂN"},
        # Hạng 2 — Bạc Silver / Sky
        {"bg": "#ffffff", "border": "#64748b", "bar": "#475569", "badge_bg": "#f1f5f9", "badge_fg": "#334155", "tag": "HẠNG 2 · Á QUÂN"},
        # Hạng 3 — Đồng Bronze / Orange
        {"bg": "#ffffff", "border": "#ea580c", "bar": "#ea580c", "badge_bg": "#ffedd5", "badge_fg": "#9a3412", "tag": "HẠNG 3 · XUẤT SẮC"},
    ]

    for idx, item in enumerate(top3):
        th_cfg = themes[idx] if idx < len(themes) else themes[-1]
        cy0, cy1 = y, y + CARD_H
        draw.rounded_rectangle((PAD, cy0, W - PAD, cy1), radius=14, fill=th_cfg["bg"], outline=th_cfg["border"], width=2)
        draw.rounded_rectangle((PAD, cy0 + 2, PAD + 10, cy1 - 2), radius=5, fill=th_cfg["bar"])

        # Khối Rank bên trái
        rk = int(item.get("rank") or (idx + 1))
        rk_box = (PAD + 24, cy0 + 24, PAD + 108, cy1 - 24)
        draw.rounded_rectangle(rk_box, radius=12, fill=th_cfg["badge_bg"], outline=th_cfg["border"], width=1)
        _draw_cell_text(draw, rk_box, f"#{rk}", f_rank, th_cfg["badge_fg"], align="center")

        # Tên + Account + Block
        name_x = PAD + 128
        _draw_pill(draw, name_x, cy0 + 14, th_cfg["tag"], f_pill, th_cfg["badge_bg"], th_cfg["badge_fg"], pad_x=10, pad_y=4, radius=7)
        name_str = str(item.get("name") or item.get("account") or "-")
        draw.text((name_x, cy0 + 44), _truncate_text(draw, name_str, f_name, 560), font=f_name, fill="#0f172a")
        meta_parts = [str(item.get("account") or "")]
        if item.get("block") and item.get("block") != "-":
            meta_parts.append(str(item.get("block")))
        meta_parts.append(f"KL: {item.get('work_volume', 0)} ca (TK {item.get('tk_kpi_volume', 0)} · BT {item.get('bt_volume', 0)} · Swap {item.get('tk_swap_volume', 0)})")
        draw.text((name_x, cy0 + 74), _truncate_text(draw, "  ·  ".join(p for p in meta_parts if p), f_acc, 760), font=f_acc, fill="#475569")

        # Hàng 6 chỉ số KPI nổi bật
        bd = item.get("breakdown") or {}
        metric_pills = [
            (f"Tổng ĐH: {_fmt_pct(item.get('total_dung_hen_pct', 0))} ({bd.get('total_dh', 0) or 0}đ)", "#ecfdf5", "#047857", "#a7f3d0"),
            (f"RT-TK: {item.get('rt_tk_fmt', '-')} ({bd.get('rt_tk') if bd.get('rt_tk') is not None else '—'}đ)", "#eff6ff", "#1d4ed8", "#bfdbfe"),
            (f"RT-BT: {item.get('rt_bt_fmt', '-')} ({bd.get('rt_bt') if bd.get('rt_bt') is not None else '—'}đ)", "#fff7ed", "#c2410c", "#fed7aa"),
            (f"CLL30N: {_fmt_pct(item.get('cll30n_pct', 0))} ({bd.get('cll30n', 0) or 0}đ)", "#faf5ff", "#7e22ce", "#e9d5ff"),
            (f"PS7N BT: {_fmt_pct(item.get('clps7n_pct', 0))} ({bd.get('clps7n', 0) or 0}đ)", "#fdf2f8", "#be185d", "#fbcfe8"),
            (f"PS7N TK: {_fmt_pct(item.get('clpn7n_tk_pct', 0))} ({bd.get('clpn7n_tk', 0) or 0}đ)", "#eef2ff", "#4338ca", "#c7d2fe"),
        ]
        px = name_x
        py = cy0 + 98
        for p_txt, p_bg, p_fg, p_bdr in metric_pills:
            pw, _ = _draw_pill(draw, px, py, p_txt, f_score_sub, p_bg, p_fg, border=p_bdr, pad_x=7, pad_y=3, radius=6)
            px += pw + 6

        # Khối Tổng điểm bên phải
        sc = int(item.get("total_score") or 0)
        sc_x1 = W - PAD - 22
        sc_x0 = sc_x1 - 170
        draw.rounded_rectangle((sc_x0, cy0 + 20, sc_x1, cy1 - 20), radius=12, fill="#ecfdf5", outline="#10b981", width=2)
        _draw_two_line_cell(
            draw,
            (sc_x0, cy0 + 20, sc_x1, cy1 - 20),
            f"{sc} điểm",
            f_score,
            "#047857",
            f"trên tối đa {max_score}đ",
            f_score_sub,
            "#059669",
            align="center",
            gap=4,
        )

        y += CARD_H + CARD_GAP

    # ── FOOTER KHÍCH LỆ TÍCH CỰC ──
    fy0 = y - CARD_GAP + GAP
    fy1 = fy0 + FOOTER_H
    draw.rounded_rectangle((PAD, fy0, W - PAD, fy1), radius=12, fill="#ecfdf5", outline="#6ee7b7", width=1)
    footer_msg = "Chúc mừng TOP 3 xuất sắc! Cảm ơn nỗ lực tuyệt vời của cả team — cùng giữ vững năng lượng tích cực và bứt phá nhé!"
    _draw_cell_text(draw, (PAD + 16, fy0, W - PAD - 16, fy1), footer_msg, f_footer, "#065f46", align="center")

    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    return buf.getvalue(), W, H


# ─────────────────────────────────────────────────────────────────────────────
#  XEM TRƯỚC & GỬI ẢNH BÁO CÁO LÊN NHÓM ZALO (THỦ CÔNG + LỊCH ĐỊNH KỲ)
# ─────────────────────────────────────────────────────────────────────────────
def generate_preview(
    cfg_override: dict[str, Any] | None = None,
    *,
    force: bool = False,
) -> dict[str, Any]:
    payload = build_kpis_report_payload(cfg_override=cfg_override, force=force)
    png_bytes, width, height = render_bc_kpis_image(payload)
    caption, mentions = build_zalo_caption(payload)
    b64 = base64.b64encode(png_bytes).decode("ascii")
    s = payload.get("overall_summary") or {}
    ranking = payload.get("ranking_summary") or {}
    top3 = list(ranking.get("top3") or [])
    praise_caption = ""
    praise_image_data_url = ""
    if top3:
        praise_caption, _ = build_top3_praise_caption_and_mentions(payload)
        p_bytes, _, _ = render_top3_praise_image(payload)
        praise_image_data_url = f"data:image/png;base64,{base64.b64encode(p_bytes).decode('ascii')}"
    return {
        "imageDataUrl": f"data:image/png;base64,{b64}",
        "width": width,
        "height": height,
        "bytes": len(png_bytes),
        "caption": caption,
        "mentions": mentions,
        "hasAtAll": any(str(m.get("uid")) == "-1" for m in mentions),
        "startDate": payload["startDate"],
        "endDate": payload["endDate"],
        "periodLabel": payload["periodLabel"],
        "scopeLabel": payload["scopeLabel"],
        "lastSyncTime": payload["lastSyncTime"],
        "rankingSummary": {
            "eligibleCount": int(ranking.get("eligible_count") or 0),
            "maxScore": int(ranking.get("max_score") or 0),
            "top3": top3,
        },
        "praiseCaption": praise_caption,
        "praiseImageDataUrl": praise_image_data_url,
        "summary": {
            "totalEmployees": len(payload.get("employees") or []),
            "totalDungHenPct": s.get("total_dung_hen_pct", 0),
            "dungHenStatus": s.get("dung_hen_status", "PASS"),
            "tkVolume": s.get("tk_volume_kpi", 0),
            "btVolume": s.get("bt_volume", 0),
            "cll30nPct": s.get("cll30n_pct", 0),
        },
        "config": payload["config"],
    }


def send_bc_kpis_tong_quan(
    *,
    trigger: str = "bc_kpis_manual",
    cfg_override: dict[str, Any] | None = None,
    force: bool = False,
    skip_health_guard: bool = False,
) -> tuple[int, dict[str, Any]]:
    """Render ảnh Báo Cáo Dashboard KPIs Tổng Quan và gửi vào nhóm Zalo qua sidecar."""
    # Trước khi gửi tự động theo lịch, bắt buộc kiểm tra & tự khôi phục nếu BT / CLL30N / TK hôm nay bị lỗi
    if not skip_health_guard and trigger in ("bc_kpis_daily", "bc_kpis_interval", "bc_kpis_deferred_retry"):
        try:
            from modules import dashboard_kpis_importer as kpi_imp

            health = kpi_imp.ensure_today_kpis_healthy_before_report(timeout_sec=480)
            if not health.get("ok"):
                err_guard = str(health.get("error") or "Dữ liệu KPI hôm nay chưa đủ (TK/BT/CLL30N bị lỗi).")
                log.error("[BC KPIs Guard] %s", err_guard)
                _last_send_meta.update({
                    "last_sent_at": datetime.now(VN_TZ).isoformat(),
                    "last_trigger": trigger,
                    "last_status": "error",
                    "last_error": err_guard,
                })
                return 503, {
                    "ok": False,
                    "code": "KPI_DATA_INCOMPLETE",
                    "sent": 0,
                    "missingTargets": health.get("missingTargets") or [],
                    "error": err_guard,
                }
        except Exception as guard_exc:
            log.warning("Không kiểm tra được trạng thái nạp KPI trước khi gửi (%s)", guard_exc)

    if not _send_lock.acquire(blocking=False):
        return 409, {"ok": False, "error": "Đang gửi Báo cáo KPIs Tổng Quan, vui lòng đợi hoàn tất."}

    try:
        if _sidecar_caller is None:
            return 503, {"ok": False, "error": "Sidecar Zalo chưa sẵn sàng."}

        payload_data = build_kpis_report_payload(cfg_override=cfg_override, force=force)
        cfg = payload_data["config"]
        png_bytes, width, height = render_bc_kpis_image(payload_data)
        caption, mentions = build_zalo_caption(payload_data)
        b64 = base64.b64encode(png_bytes).decode("ascii")

        stamp = datetime.now(VN_TZ).strftime("%Y%m%d_%H%M%S")
        sidecar_payload = {
            "groupId": cfg.get("group_id") or "",
            "groupName": cfg.get("group_name") or DEFAULT_GROUP_NAME,
            "msg": caption,
            "mentions": mentions,
            "imageBase64": b64,
            "filename": f"bc_kpis_tong_quan_{stamp}.png",
            "width": width,
            "height": height,
            "trigger": trigger,
            "mailType": "bc_kpis_tong_quan",
            "ruleName": f"BC KPIs Tổng Quan ({payload_data['scopeLabel']})",
            "caseCount": len(payload_data.get("employees") or []),
            "dryRun": False,
        }

        status_code, send_res = _sidecar_caller("POST", "/internal/send-image", sidecar_payload, 90.0)
        now_iso = datetime.now(VN_TZ).isoformat()
        if status_code == 200 and isinstance(send_res, dict) and send_res.get("ok"):
            resolved_group_id = send_res.get("groupId") or cfg.get("group_id") or ""
            resolved_group = send_res.get("groupName") or cfg.get("group_name") or ""
            _last_send_meta.update({
                "last_sent_at": send_res.get("sentAt") or now_iso,
                "last_trigger": trigger,
                "last_status": "sent",
                "last_group_name": resolved_group,
                "last_error": "",
                "last_period": payload_data["periodLabel"],
            })

            # Gửi tiếp Bảng Tuyên Dương TOP 3 Nhân Sự Xuất Sắc (giọng điệu tích cực, không phê bình)
            praise_sent = False
            praise_error = ""
            ranking = payload_data.get("ranking_summary") or {}
            top3 = list(ranking.get("top3") or [])
            if top3:
                try:
                    praise_png, p_w, p_h = render_top3_praise_image(payload_data)
                    praise_caption, praise_mentions = build_top3_praise_caption_and_mentions(payload_data)
                    praise_payload = {
                        "groupId": resolved_group_id,
                        "groupName": resolved_group or DEFAULT_GROUP_NAME,
                        "msg": praise_caption,
                        "mentions": praise_mentions,
                        "imageBase64": base64.b64encode(praise_png).decode("ascii"),
                        "filename": f"bc_kpis_top3_praise_{stamp}.png",
                        "width": p_w,
                        "height": p_h,
                        "trigger": f"{trigger}_praise",
                        "mailType": "bc_kpis_top3_praise",
                        "ruleName": f"Tuyên Dương Top 3 KPIs ({payload_data['scopeLabel']})",
                        "caseCount": len(top3),
                        "dryRun": False,
                    }
                    p_code, p_res = _sidecar_caller("POST", "/internal/send-image", praise_payload, 90.0)
                    if p_code == 200 and isinstance(p_res, dict) and p_res.get("ok"):
                        praise_sent = True
                    else:
                        praise_error = (
                            (p_res.get("error") if isinstance(p_res, dict) else None)
                            or f"Sidecar trả mã HTTP {p_code}"
                        )
                        log.warning("[BC KPIs Top 3 Praise] Gửi ảnh tuyên dương thất bại: %s", praise_error)
                except Exception as p_exc:
                    praise_error = str(p_exc)
                    log.warning("[BC KPIs Top 3 Praise] Lỗi gửi tuyên dương Top 3: %s", p_exc)

            return 200, {
                "ok": True,
                "sent": 1 + (1 if praise_sent else 0),
                "praiseSent": praise_sent,
                "praiseError": praise_error,
                "top3": top3,
                "sentAt": _last_send_meta["last_sent_at"],
                "groupId": resolved_group_id,
                "groupName": resolved_group,
                "hasAtAll": bool(cfg.get("tag_all", True)),
                "periodLabel": payload_data["periodLabel"],
                "lastSyncTime": payload_data["lastSyncTime"],
                "width": width,
                "height": height,
                "bytes": len(png_bytes),
                "caption": caption,
            }

        err_msg = (
            (send_res.get("error") if isinstance(send_res, dict) else None)
            or f"Sidecar Zalo trả mã HTTP {status_code}"
        )
        _last_send_meta.update({
            "last_sent_at": now_iso,
            "last_trigger": trigger,
            "last_status": "error",
            "last_group_name": cfg.get("group_name") or "",
            "last_error": err_msg,
            "last_period": payload_data["periodLabel"],
        })
        return status_code if status_code >= 400 else 502, {
            "ok": False,
            "sent": 0,
            "error": err_msg,
        }
    except Exception as exc:
        log.exception("Lỗi gửi ảnh BC KPIs Tổng Quan lên Zalo: %s", exc)
        _last_send_meta.update({
            "last_sent_at": datetime.now(VN_TZ).isoformat(),
            "last_trigger": trigger,
            "last_status": "error",
            "last_error": str(exc),
        })
        return 500, {"ok": False, "error": f"Gửi ảnh BC KPIs Tổng Quan thất bại: {exc}"}
    finally:
        _send_lock.release()


# ─────────────────────────────────────────────────────────────────────────────
#  LỊCH ĐỊNH KỲ TỰ ĐỘNG (CHU KỲ N PHÚT + MỐC GIỜ CỐ ĐỊNH TRONG NGÀY)
# ─────────────────────────────────────────────────────────────────────────────
def compute_next_schedule_run(
    cfg: dict[str, Any],
    now_vn: datetime,
    last_interval_mono: float = 0.0,
    now_mono: float = 0.0,
) -> tuple[datetime | None, str]:
    if not _has_active_schedule(cfg):
        return None, ""
    candidates: list[tuple[datetime, str]] = []

    if cfg.get("interval_enabled"):
        iv_min = _clamp_int(cfg.get("interval_minutes"), 180, 30, 1440)
        iv_sec = iv_min * 60
        elapsed = (now_mono - last_interval_mono) if last_interval_mono > 0 else 0.0
        rem = max(0.0, iv_sec - elapsed)
        candidates.append((now_vn + timedelta(seconds=rem), f"Chu kỳ {iv_min} phút"))

    if cfg.get("daily_enabled"):
        for hhmm in normalize_daily_times(cfg.get("daily_times")):
            hh, mm = int(hhmm[:2]), int(hhmm[3:])
            dt_t = now_vn.replace(hour=hh, minute=mm, second=0, microsecond=0)
            if dt_t <= now_vn:
                dt_t = dt_t + timedelta(days=1)
            candidates.append((dt_t, f"Mốc {hhmm}"))

    if not candidates:
        return None, ""
    candidates.sort(key=lambda x: x[0])
    return candidates[0]


def _scheduler_loop() -> None:
    last_interval_mono = 0.0
    last_interval_min = 0
    deferred_retries: dict[str, dict[str, Any]] = {}  # slot_key -> {"attempts": int, "next_mono": float, "hhmm": str}

    while not _sched_stop.is_set():
        cfg = load_config()
        if not _has_active_schedule(cfg):
            _last_send_meta["next_run_at"] = None
            _last_send_meta["next_run_reason"] = ""
            last_interval_mono = 0.0
            last_interval_min = 0
            deferred_retries.clear()
            _sched_wake.wait(timeout=30.0)
            _sched_wake.clear()
            continue

        now_mono = time.monotonic()
        now_vn = datetime.now(VN_TZ)
        today_str = now_vn.strftime("%Y-%m-%d")
        live_allowed = (os.getenv("ZALO_LIVE_SEND") or "false").strip().lower() in ("1", "true", "yes")

        # Dọn các deferred retry của ngày cũ
        for k in list(deferred_retries.keys()):
            if not k.startswith(f"{today_str} "):
                deferred_retries.pop(k, None)

        # 1) Kiểm tra các mốc giờ cố định trong ngày (cửa sổ 5 phút, mỗi mốc chạy đúng 1 lần/ngày)
        if cfg.get("daily_enabled") and cfg.get("daily_times"):
            st = _load_sched_state()
            sent_today = [
                str(s) for s in (st.get("daily_slots_sent_today") or []) if str(s).startswith(f"{today_str} ")
            ]
            for hhmm in cfg["daily_times"]:
                m_t = _TIME_HHMM_RE.match(hhmm)
                if not m_t:
                    continue
                slot_dt = now_vn.replace(hour=int(m_t.group(1)), minute=int(m_t.group(2)), second=0, microsecond=0)
                delta = (now_vn - slot_dt).total_seconds()
                slot_key = f"{today_str} {hhmm}"
                if 0 <= delta <= 300 and slot_key not in sent_today and slot_key not in deferred_retries:
                    if not live_allowed:
                        _last_send_meta.update({
                            "last_trigger": "bc_kpis_daily",
                            "last_status": "skipped",
                            "last_error": "Bỏ qua gửi tự động vì ZALO_LIVE_SEND=false.",
                        })
                        sent_today.append(slot_key)
                    else:
                        code, res = send_bc_kpis_tong_quan(trigger="bc_kpis_daily", force=True)
                        log.info("[BC KPIs Daily %s] HTTP %s ok=%s", hhmm, code, res.get("ok"))
                        if not res.get("ok") and res.get("code") == "KPI_DATA_INCOMPLETE":
                            deferred_retries[slot_key] = {
                                "attempts": 1,
                                "next_mono": time.monotonic() + 600.0,
                                "hhmm": hhmm,
                            }
                            log.warning(
                                "[BC KPIs Daily %s] Đã chặn gửi báo cáo thiếu dữ liệu — sẽ tự thử khôi phục & gửi lại sau 10 phút (lần 1/3).",
                                hhmm,
                            )
                        else:
                            sent_today.append(slot_key)
                    st["daily_slots_sent_today"] = sent_today
                    st["updated_at"] = now_vn.isoformat()
                    _save_sched_state(st)

            # 1b) Chạy lại tự động sau 10 phút (tối đa 3 lần) cho mốc bị chặn do dữ liệu BT/CLL30N chưa đổ xong
            for slot_key, d_info in list(deferred_retries.items()):
                if slot_key in sent_today:
                    deferred_retries.pop(slot_key, None)
                    continue
                if time.monotonic() >= float(d_info["next_mono"]):
                    attempt_no = int(d_info["attempts"])
                    code, res = send_bc_kpis_tong_quan(trigger="bc_kpis_deferred_retry", force=True)
                    log.info(
                        "[BC KPIs Deferred Retry %s #%s/3] HTTP %s ok=%s",
                        d_info["hhmm"],
                        attempt_no,
                        code,
                        res.get("ok"),
                    )
                    if res.get("ok") or res.get("code") != "KPI_DATA_INCOMPLETE" or attempt_no >= 3:
                        deferred_retries.pop(slot_key, None)
                        sent_today.append(slot_key)
                        st["daily_slots_sent_today"] = sent_today
                        st["updated_at"] = datetime.now(VN_TZ).isoformat()
                        _save_sched_state(st)
                    else:
                        d_info["attempts"] = attempt_no + 1
                        d_info["next_mono"] = time.monotonic() + 600.0

        # 2) Kiểm tra lịch định kỳ theo chu kỳ N phút
        if cfg.get("interval_enabled"):
            iv_min = _clamp_int(cfg.get("interval_minutes"), 180, 30, 1440)
            iv_sec = iv_min * 60
            if last_interval_mono == 0.0 or last_interval_min != iv_min:
                last_interval_mono = now_mono
                last_interval_min = iv_min
            if (now_mono - last_interval_mono) >= iv_sec:
                last_interval_mono = time.monotonic()
                if not live_allowed:
                    _last_send_meta.update({
                        "last_trigger": "bc_kpis_interval",
                        "last_status": "skipped",
                        "last_error": "Bỏ qua gửi tự động vì ZALO_LIVE_SEND=false.",
                    })
                else:
                    code, res = send_bc_kpis_tong_quan(trigger="bc_kpis_interval", force=True)
                    log.info("[BC KPIs Interval %sp] HTTP %s ok=%s", iv_min, code, res.get("ok"))
        else:
            last_interval_mono = 0.0
            last_interval_min = 0

        nxt_dt, nxt_reason = compute_next_schedule_run(
            cfg,
            datetime.now(VN_TZ),
            last_interval_mono,
            time.monotonic(),
        )
        _last_send_meta["next_run_at"] = nxt_dt.isoformat() if nxt_dt else None
        _last_send_meta["next_run_reason"] = nxt_reason

        _sched_wake.wait(timeout=20.0)
        _sched_wake.clear()


def ensure_scheduler_started() -> None:
    global _sched_thread
    if (os.getenv("PUBLIC_EDITION") or "").strip().lower() in ("1", "true", "yes"):
        return
    with _sched_lock:
        if _sched_thread is not None and _sched_thread.is_alive():
            _sched_wake.set()
            return
        _sched_stop.clear()
        _sched_thread = threading.Thread(
            target=_scheduler_loop,
            daemon=True,
            name="bc-kpis-tong-quan-zalo-scheduler",
        )
        _sched_thread.start()


def maybe_autostart_scheduler() -> None:
    if _has_active_schedule(load_config()):
        ensure_scheduler_started()

"""
bc_tien_do_realtime_zalo.py — Dịch vụ gửi Báo Cáo Tiến Độ RealTime định kỳ lên nhóm Zalo.

Nghiệp vụ:
1. Gửi định kỳ lúc 13:30 và 17:30 (cấu hình được) đến nhóm Zalo `[Team Phong] Phước Long - Long Trường`.
2. Đọc dữ liệu hoàn tất TK (`ht_tk_theo_ngay`) + BT (`ht_bt_theo_ngay`) từ `realtime_progress_service`
   và đối chiếu Lịch Trực ngày hôm đó để xác định nhân sự có lịch trực = `CA1`.
3. Xác định **Top 3 dưới** trong nhóm trực `CA1` có sản lượng hoàn tất `<= skip_threshold_cases`
   (mặc định `5` — tức nếu `> 5` ca thì bỏ qua, có thể chỉnh mức sàn tùy thời điểm),
   đồng thời **tag `@mention`** đúng các nhân sự này trên Zalo.
4. Tại mốc chốt **17:30**, ghi nhận log hằng ngày (`bc-tien-do-realtime-log.json`):
   - Danh sách **Top 3 dưới** chốt 17:30
   - Danh sách **Top 3 dưới 2 ngày liên tục** (so với log chốt 17:30 ngày hôm qua).
"""

from __future__ import annotations

import base64
import io
import json
import logging
import os
import threading
import time
import unicodedata
from datetime import date, datetime, timedelta, timezone
from typing import Any, Callable

from PIL import Image, ImageDraw, ImageFont

import config
from modules import dashboard_ops_service as ops_svc
from modules import realtime_progress_service as rt_svc
from modules import ton_bao_tri_alert

log = logging.getLogger("bc_tien_do_realtime_zalo")

VN_TZ = timezone(timedelta(hours=7))

DEFAULT_GROUP_NAME = unicodedata.normalize("NFC", "[Team Phong] Phước Long - Long Trường")

DEFAULT_CONFIG: dict[str, Any] = {
    "branch": "SG01",
    "doi_truong": ["Nguyễn Hồng Phong"],
    "group_id": "",
    "group_name": DEFAULT_GROUP_NAME,
    "top_bottom_n": 3,
    "skip_threshold_cases": 5,         # Nếu > 5 ca bỏ qua (tùy chỉnh được)
    "excluded_blocks": ["Chiến Dịch PC02"],  # Các Block miễn xét Top dưới & không @tag nhắc
    "include_unregistered_as_ca1": True,
    "schedule_enabled": True,
    "daily_enabled": True,
    "daily_times": ["13:30", "17:30"],
    "finalize_slot_time": "17:30",
    "auto_pull_before_send": True,
    "custom_note": "",
}

_config_lock = threading.Lock()
_log_lock = threading.Lock()
_send_lock = threading.Lock()
_sched_lock = threading.Lock()
_sched_started = False
_sidecar_caller: Callable[..., tuple[int, Any]] | None = None

_last_send_meta: dict[str, Any] = {
    "last_sent_at": None,
    "last_trigger": "",
    "last_status": "idle",
    "last_group_name": "",
    "last_error": "",
    "last_bottom_count": 0,
    "last_consecutive_count": 0,
}


def register_sidecar_caller(caller: Callable[..., tuple[int, Any]]) -> None:
    global _sidecar_caller
    _sidecar_caller = caller


def _get_runtime_dir() -> str:
    raw = (os.getenv("ZALO_RUNTIME_DIR") or "").strip()
    if raw:
        return os.path.abspath(raw)
    return os.path.join(config.get_app_dir(), "runtime", "zalo_alert")


def get_config_path() -> str:
    return os.path.join(_get_runtime_dir(), "bc-tien-do-realtime-config.json")


def get_log_path() -> str:
    return os.path.join(_get_runtime_dir(), "bc-tien-do-realtime-log.json")


def get_sched_state_path() -> str:
    return os.path.join(_get_runtime_dir(), "bc-tien-do-realtime-state.json")


def _atomic_write_json(path: str, payload: Any) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f"{path}.tmp.{os.getpid()}.{int(time.time() * 1000)}"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


def _nfc(val: Any) -> str:
    return unicodedata.normalize("NFC", str(val or "")).strip()


def _norm_cmp(val: Any) -> str:
    return " ".join(_nfc(val).lower().split())


def _strip_accents_cmp(val: Any) -> str:
    s = unicodedata.normalize("NFD", str(val or ""))
    s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn")
    s = s.replace("đ", "d").replace("Đ", "d")
    return " ".join(s.lower().split())


def _is_excluded_block(block_name: Any, excluded_blocks: list[str]) -> bool:
    bn = _strip_accents_cmp(block_name)
    if not bn or not excluded_blocks:
        return False
    for eb in excluded_blocks:
        en = _strip_accents_cmp(eb)
        if en and (bn == en or en in bn):
            return True
    return False


def _normalize_times(raw: Any, fallback: list[str] | None = None) -> list[str]:
    if not isinstance(raw, list):
        return list(fallback if fallback is not None else DEFAULT_CONFIG["daily_times"])
    out: list[str] = []
    seen: set[str] = set()
    for item in raw:
        s = str(item or "").strip()
        parts = s.split(":")
        if len(parts) != 2:
            continue
        try:
            hh, mm = int(parts[0]), int(parts[1])
        except ValueError:
            continue
        if 0 <= hh <= 23 and 0 <= mm <= 59:
            norm = f"{hh:02d}:{mm:02d}"
            if norm not in seen:
                seen.add(norm)
                out.append(norm)
    out.sort()
    return out


def _normalize_single_hm(raw: Any, default_hm: str = "17:30") -> str:
    times = _normalize_times([raw], fallback=[default_hm])
    return times[0] if times else default_hm


def _sanitize_str_list(raw: Any, max_items: int = 50) -> list[str]:
    if not isinstance(raw, list):
        return []
    out: list[str] = []
    seen: set[str] = set()
    for item in raw:
        s = _nfc(item)[:120]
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


def _sanitize_config(raw: dict[str, Any]) -> dict[str, Any]:
    group_id = _nfc(raw.get("group_id") or "")
    if group_id and (not group_id.isdigit() or not (5 <= len(group_id) <= 30)):
        raise ValueError("group_id không hợp lệ (phải là chuỗi số 5–30 chữ số hoặc để trống).")
    group_name = _nfc(raw.get("group_name") if raw.get("group_name") is not None else DEFAULT_GROUP_NAME)[:150]
    try:
        top_n = max(1, min(20, int(raw.get("top_bottom_n", DEFAULT_CONFIG["top_bottom_n"]))))
    except (TypeError, ValueError):
        top_n = DEFAULT_CONFIG["top_bottom_n"]
    try:
        skip_th = max(0, min(100, int(raw.get("skip_threshold_cases", DEFAULT_CONFIG["skip_threshold_cases"]))))
    except (TypeError, ValueError):
        skip_th = DEFAULT_CONFIG["skip_threshold_cases"]
    return {
        "branch": _nfc(raw.get("branch") or "SG01")[:60] or "SG01",
        "doi_truong": _sanitize_str_list(raw.get("doi_truong") if "doi_truong" in raw else DEFAULT_CONFIG["doi_truong"]),
        "group_id": group_id,
        "group_name": group_name or DEFAULT_GROUP_NAME,
        "top_bottom_n": top_n,
        "skip_threshold_cases": skip_th,
        "excluded_blocks": _sanitize_str_list(
            raw.get("excluded_blocks") if "excluded_blocks" in raw else DEFAULT_CONFIG["excluded_blocks"]
        ),
        "include_unregistered_as_ca1": bool(raw.get("include_unregistered_as_ca1", True)),
        "schedule_enabled": bool(raw.get("schedule_enabled", DEFAULT_CONFIG["schedule_enabled"])),
        "daily_enabled": bool(raw.get("daily_enabled", DEFAULT_CONFIG["daily_enabled"])),
        "daily_times": _normalize_times(raw.get("daily_times")) if "daily_times" in raw else list(DEFAULT_CONFIG["daily_times"]),
        "finalize_slot_time": _normalize_single_hm(raw.get("finalize_slot_time"), "17:30"),
        "auto_pull_before_send": bool(raw.get("auto_pull_before_send", DEFAULT_CONFIG["auto_pull_before_send"])),
        "custom_note": _nfc(raw.get("custom_note") or "")[:300],
    }


def load_config() -> dict[str, Any]:
    with _config_lock:
        path = get_config_path()
        if os.path.isfile(path):
            try:
                with open(path, "r", encoding="utf-8") as f:
                    raw = json.load(f)
                if isinstance(raw, dict):
                    return _sanitize_config({**DEFAULT_CONFIG, **raw})
            except Exception as exc:
                log.warning("Không đọc được bc-tien-do-realtime-config.json: %s", exc)
        return dict(DEFAULT_CONFIG)


def save_config(patch: dict[str, Any]) -> dict[str, Any]:
    current = load_config()
    merged = _sanitize_config({**current, **(patch if isinstance(patch, dict) else {})})
    with _config_lock:
        _atomic_write_json(get_config_path(), merged)
    return merged


# ─────────────────────────────────────────────────────────────────────────────
#  LOG CHỐT 17:30 HẰNG NGÀY (TOP 3 DƯỚI & TOP 3 DƯỚI 2 NGÀY LIÊN TỤC)
# ─────────────────────────────────────────────────────────────────────────────
def load_finalize_logs() -> list[dict[str, Any]]:
    with _log_lock:
        path = get_log_path()
        if os.path.isfile(path):
            try:
                with open(path, "r", encoding="utf-8") as f:
                    raw = json.load(f)
                if isinstance(raw, dict) and isinstance(raw.get("entries"), list):
                    entries = [e for e in raw["entries"] if isinstance(e, dict) and e.get("date")]
                    entries.sort(key=lambda x: str(x.get("date") or ""), reverse=True)
                    return entries
            except Exception as exc:
                log.warning("Không đọc được bc-tien-do-realtime-log.json: %s", exc)
        return []


def record_finalize_log_entry(entry: dict[str, Any]) -> list[dict[str, Any]]:
    """Lưu (hoặc cập nhật) bản ghi chốt 17:30 cho 1 ngày `YYYY-MM-DD` (giữ tối đa 90 ngày)."""
    d_key = str(entry.get("date") or "").strip()
    if not d_key:
        return load_finalize_logs()
    with _log_lock:
        path = get_log_path()
        entries: list[dict[str, Any]] = []
        if os.path.isfile(path):
            try:
                with open(path, "r", encoding="utf-8") as f:
                    raw = json.load(f)
                if isinstance(raw, dict) and isinstance(raw.get("entries"), list):
                    entries = [e for e in raw["entries"] if isinstance(e, dict) and e.get("date") != d_key]
            except Exception:
                entries = []
        entries.append(entry)
        entries.sort(key=lambda x: str(x.get("date") or ""), reverse=True)
        entries = entries[:90]
        _atomic_write_json(path, {"entries": entries})
        return entries


def compute_consecutive_2days(
    target_date: date,
    today_bottom: list[dict[str, Any]],
    existing_logs: list[dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    """So sánh danh sách Top 3 dưới hôm nay với bản ghi chốt 17:30 ngày hôm qua (`target_date - 1`)."""
    logs = existing_logs if existing_logs is not None else load_finalize_logs()
    prev_iso = (target_date - timedelta(days=1)).isoformat()
    prev_entry = next((e for e in logs if str(e.get("date") or "") == prev_iso), None)
    if not prev_entry:
        return []
    prev_by_acc: dict[str, dict[str, Any]] = {}
    for item in prev_entry.get("bottomTop3") or []:
        acc = _nfc(item.get("insideAccount")).upper()
        if acc:
            prev_by_acc[acc] = item

    out: list[dict[str, Any]] = []
    for cur in today_bottom:
        acc = _nfc(cur.get("insideAccount")).upper()
        if acc and acc in prev_by_acc:
            prev_it = prev_by_acc[acc]
            out.append({
                "insideAccount": acc,
                "hoTen": cur.get("hoTen") or acc,
                "block": cur.get("block") or "",
                "todayCount": int(cur.get("tongHoanTat", 0)),
                "prevDate": prev_iso,
                "prevDateLabel": (target_date - timedelta(days=1)).strftime("%d/%m/%Y"),
                "prevCount": int(prev_it.get("tongHoanTat", 0)),
            })
    return out


# ─────────────────────────────────────────────────────────────────────────────
#  TỔNG HỢP DỮ LIỆU TIẾN ĐỘ + CA TRỰC CA1 + TOP 3 DƯỚI + TAG ZALO
# ─────────────────────────────────────────────────────────────────────────────
def _build_shift_map_for_date(
    target_date: date,
    branch: str,
    force: bool = False,
) -> dict[str, str]:
    """
    Trả về map `INSIDE_ACCOUNT (UPPER)` -> mã ca trực trong `target_date` (`CA1`, `O`, ...).
    """
    ns_by_block, hr_map, _, _ = ops_svc._load_hr_directory(branch=branch, force=force)
    lt_sheet_id = getattr(config, "LICH_TRUC_SHEET_ID", "1qd8O1bqbtHmbPUO_HhZv07YS9c27bo1QMWh4yvmQr2U")
    lt_gid = getattr(config, "LICH_TRUC_SHEET_GID", "0")
    _, lt_rows, _ = ops_svc.fetch_google_sheet_table(lt_sheet_id, lt_gid, force=force, ttl=120)

    day_col = 4 + target_date.day
    shift_by_acc: dict[str, str] = {}
    for vals in lt_rows:
        if len(vals) < 38 or day_col >= len(vals):
            continue
        if ops_svc._parse_int_field(vals[36]) != target_date.month:
            continue
        if ops_svc._parse_int_field(vals[37]) != target_date.year:
            continue
        raw_shift = ops_svc._clean_text(vals[day_col]).upper()
        if raw_shift == "1":
            raw_shift = "CA1"
        mail = ops_svc._clean_text(vals[0]).upper()
        code = ops_svc._clean_text(vals[1]).upper()
        info = ops_svc._lookup_hr(hr_map, mail) or ops_svc._lookup_hr(hr_map, code)
        acc = _nfc(info.get("acc")).upper() if info else ""
        if acc:
            shift_by_acc[acc] = raw_shift
        if mail:
            shift_by_acc[mail] = raw_shift
        if code:
            shift_by_acc[code] = raw_shift
    return shift_by_acc


def _resolve_zalo_mentions_for_staff(
    staff_list: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Ánh xạ danh sách nhân sự (Inside Account + Họ Tên) sang Zalo UID để tag @mention."""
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
                dname = _nfc(m.get("displayName") or m.get("zaloName") or m.get("name") or "")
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
                    key_up = _nfc(k).upper()
                    if isinstance(v, dict):
                        uid = str(v.get("uid") or v.get("zaloUid") or v.get("zaloId") or "").strip()
                        dname = _nfc(v.get("displayName") or v.get("name") or "")
                        if uid:
                            uid_by_acc[key_up] = (uid, dname or k)
                    elif isinstance(v, str) and v.strip():
                        uid_by_acc[key_up] = (v.strip(), k)
        except Exception:
            pass

    resolved: list[dict[str, Any]] = []
    for st in staff_list:
        acc = _nfc(st.get("insideAccount")).upper()
        ho_ten = _nfc(st.get("hoTen"))
        uid = ""
        display_name = ho_ten or acc

        if acc in uid_by_acc:
            uid, display_name = uid_by_acc[acc]
        elif ho_ten and _norm_cmp(ho_ten) in uid_by_name:
            uid, display_name = uid_by_name[_norm_cmp(ho_ten)]
        else:
            # Fallback so khớp gần theo 2 từ cuối tên trong group-members
            parts = _norm_cmp(ho_ten).split()
            tail2 = " ".join(parts[-2:]) if len(parts) >= 2 else _norm_cmp(ho_ten)
            if tail2:
                for nk, (u, dn) in uid_by_name.items():
                    if tail2 in nk or nk in _norm_cmp(ho_ten):
                        uid, display_name = u, dn
                        break

        resolved.append({
            **st,
            "zaloUid": uid,
            "zaloDisplayName": display_name or ho_ten or acc,
        })
    return resolved


def build_report_data(
    cfg: dict[str, Any],
    *,
    date_str: str | None = None,
    force: bool = False,
    slot_label: str = "",
) -> dict[str, Any]:
    """Tổng hợp dữ liệu báo cáo Tiến Độ RealTime + CA1 + Top 3 dưới + 2 ngày liên tục."""
    now = datetime.now(VN_TZ)
    q_date = rt_svc._parse_query_date(date_str)
    q_iso = q_date.isoformat()

    raw_report = rt_svc.get_realtime_progress_report(
        date_str=q_iso,
        doi_truong="__ALL__",
        branch=cfg.get("branch") or "SG01",
        force_hr=force,
    )
    shift_by_acc = _build_shift_map_for_date(q_date, cfg.get("branch") or "SG01", force=force)

    lead_filters = {_norm_cmp(x) for x in (cfg.get("doi_truong") or []) if _nfc(x)}
    include_unreg_ca1 = bool(cfg.get("include_unregistered_as_ca1", True))
    is_on_or_after_first = now.date() >= date(q_date.year, q_date.month, 1)

    rows_enriched: list[dict[str, Any]] = []
    for r in raw_report.get("rows") or []:
        if lead_filters and _norm_cmp(r.get("doiTruong")) not in lead_filters:
            continue
        acc = _nfc(r.get("insideAccount")).upper()
        ma_nv = _nfc(r.get("maNv")).upper()
        shift = shift_by_acc.get(acc) or shift_by_acc.get(ma_nv) or ""
        if not shift:
            if include_unreg_ca1 and r.get("isActive", True) and is_on_or_after_first:
                shift = "CA1"
                shift_source = "default"
            else:
                shift = "Chưa ĐK"
                shift_source = "none"
        else:
            shift_source = "sheet"

        rows_enriched.append({
            **r,
            "caTruc": shift,
            "isCa1": shift == "CA1",
            "shiftSource": shift_source,
        })

    # Xác định Top N dưới trong nhóm trực CA1, loại trừ các Block miễn xét (VD: Chiến Dịch PC02)
    # và chỉ lấy nhân sự có tổng hoàn tất <= skip_threshold_cases (> ngưỡng thì bỏ qua)
    skip_th = int(cfg.get("skip_threshold_cases", 5))
    top_n = max(1, int(cfg.get("top_bottom_n", 3)))
    excluded_blocks = list(cfg.get("excluded_blocks") or DEFAULT_CONFIG["excluded_blocks"])

    for r in rows_enriched:
        r["isExcludedBlock"] = _is_excluded_block(r.get("block"), excluded_blocks)

    ca1_rows = [r for r in rows_enriched if r["isCa1"]]
    eligible_bottom = [
        r
        for r in ca1_rows
        if not r["isExcludedBlock"] and int(r.get("tongHoanTat", 0)) <= skip_th
    ]
    eligible_bottom.sort(key=lambda x: (x["tongHoanTat"], x["slBt"], x["slTk"], x["hoTen"]))
    bottom_selected = eligible_bottom[:top_n]
    bottom_accounts = {r["insideAccount"] for r in bottom_selected}

    bottom_with_zalo = _resolve_zalo_mentions_for_staff(bottom_selected)
    consecutive_2days = compute_consecutive_2days(q_date, bottom_with_zalo)
    consec_accounts = {c["insideAccount"] for c in consecutive_2days}

    # ── TUYÊN DƯƠNG 1: TOP 3 có NSLD tốt nhất ──
    praise_top3_nsld = [r for r in rows_enriched if int(r.get("tongHoanTat", 0)) > 0]
    praise_top3_nsld.sort(
        key=lambda x: (
            -int(x.get("tongHoanTat", 0)),
            -int(x.get("slBt", 0)),
            -int(x.get("slTk", 0)),
            float(x["rtBt"]) if x.get("rtBt") is not None else 9999.0,
            float(x["rtTk"]) if x.get("rtTk") is not None else 9999.0,
            x["hoTen"],
        )
    )
    praise_top3_nsld = praise_top3_nsld[:3]
    top3_nsld_accounts = {r["insideAccount"] for r in praise_top3_nsld}

    # ── TUYÊN DƯƠNG 2: Các nhân sự có RT-TK < 15H hoặc RT-BT < 8H ──
    praise_fast_rt = [
        r
        for r in rows_enriched
        if (r.get("rtTk") is not None and float(r["rtTk"]) < 15.0)
        or (r.get("rtBt") is not None and float(r["rtBt"]) < 8.0)
    ]
    praise_fast_rt.sort(
        key=lambda x: (
            -(
                (1 if (x.get("rtTk") is not None and float(x["rtTk"]) < 15.0) else 0)
                + (1 if (x.get("rtBt") is not None and float(x["rtBt"]) < 8.0) else 0)
            ),
            min(
                float(x["rtTk"]) if x.get("rtTk") is not None else 9999.0,
                float(x["rtBt"]) if x.get("rtBt") is not None else 9999.0,
            ),
            x["hoTen"],
        )
    )
    fast_rt_accounts = {r["insideAccount"] for r in praise_fast_rt}

    # ── PHÊ BÌNH 2: TOP 2 NS có RT-TK cao nhất & TOP 2 NS có RT-BT cao nhất (loại trừ Chiến Dịch PC02) ──
    rt_tk_cands = [
        r for r in rows_enriched if not r["isExcludedBlock"] and r.get("rtTk") is not None
    ]
    rt_tk_cands.sort(key=lambda x: (-float(x["rtTk"]), x["hoTen"]))
    critique_high_rt_tk = rt_tk_cands[:2]
    high_rt_tk_accounts = {r["insideAccount"] for r in critique_high_rt_tk}

    rt_bt_cands = [
        r for r in rows_enriched if not r["isExcludedBlock"] and r.get("rtBt") is not None
    ]
    rt_bt_cands.sort(key=lambda x: (-float(x["rtBt"]), x["hoTen"]))
    critique_high_rt_bt = rt_bt_cands[:2]
    high_rt_bt_accounts = {r["insideAccount"] for r in critique_high_rt_bt}

    for r in rows_enriched:
        r["isBottomTop"] = r["insideAccount"] in bottom_accounts
        r["isConsecutive2Days"] = r["insideAccount"] in consec_accounts
        r["isTop3Nsld"] = r["insideAccount"] in top3_nsld_accounts
        r["isFastRt"] = r["insideAccount"] in fast_rt_accounts
        r["isHighRtTk"] = r["insideAccount"] in high_rt_tk_accounts
        r["isHighRtBt"] = r["insideAccount"] in high_rt_bt_accounts

    # Sắp xếp bảng hiển thị: Tổng HT giảm dần (Top cao lên đầu, Top 3 dưới ở cuối dễ theo dõi)
    rows_enriched.sort(key=lambda x: (-x["tongHoanTat"], -x["slBt"], -x["slTk"], x["hoTen"]))

    sum_tk = sum(r["slTk"] for r in rows_enriched)
    sum_bt = sum(r["slBt"] for r in rows_enriched)
    sum_total = sum_tk + sum_bt
    skipped_above_floor = sum(1 for r in ca1_rows if int(r.get("tongHoanTat", 0)) > skip_th)

    tk_rt_vals = [float(r["rtTk"]) for r in rows_enriched if r.get("rtTk") is not None]
    bt_rt_vals = [float(r["rtBt"]) for r in rows_enriched if r.get("rtBt") is not None]
    avg_rt_tk = round(sum(tk_rt_vals) / len(tk_rt_vals), 2) if tk_rt_vals else None
    avg_rt_bt = round(sum(bt_rt_vals) / len(bt_rt_vals), 2) if bt_rt_vals else None

    return {
        "generatedAt": now.strftime("%d/%m/%Y %H:%M"),
        "slotLabel": slot_label or now.strftime("%H:%M"),
        "queryDate": q_iso,
        "queryDateLabel": q_date.strftime("%d/%m/%Y"),
        "branch": cfg.get("branch") or "SG01",
        "doiTruongList": cfg.get("doi_truong") or [],
        "groupName": cfg.get("group_name") or DEFAULT_GROUP_NAME,
        "skipThresholdCases": skip_th,
        "topBottomN": top_n,
        "summary": {
            "totalStaff": len(rows_enriched),
            "ca1StaffCount": len(ca1_rows),
            "totalTk": sum_tk,
            "totalBt": sum_bt,
            "totalCompleted": sum_total,
            "avgRtTk": avg_rt_tk,
            "avgRtBt": avg_rt_bt,
            "skippedAboveFloor": skipped_above_floor,
            "bottomCount": len(bottom_with_zalo),
            "consecutive2DaysCount": len(consecutive_2days),
        },
        "praiseTop3Nsld": praise_top3_nsld,
        "praiseFastRt": praise_fast_rt,
        "critiqueHighRtTk": critique_high_rt_tk,
        "critiqueHighRtBt": critique_high_rt_bt,
        "bottomTop3": bottom_with_zalo,
        "consecutive2Days": consecutive_2days,
        "rows": rows_enriched,
    }


def _fmt_rt_h(val: Any) -> str:
    if val is None:
        return "—"
    try:
        return f"{float(val):.2f}H"
    except (TypeError, ValueError):
        return "—"


def build_zalo_caption_and_mentions(
    report: dict[str, Any],
    cfg: dict[str, Any],
    *,
    is_finalize_slot: bool = False,
) -> tuple[str, list[dict[str, Any]]]:
    """Tạo caption Zalo gồm Tuyên dương (Top 3 NSLD, RT tốt) & Phê bình (Top 3 dưới, Top 2 RT cao) + @tag."""
    s = report["summary"]
    bottom = report["bottomTop3"]
    consec = report["consecutive2Days"]
    praise_nsld = report.get("praiseTop3Nsld") or []
    praise_rt = report.get("praiseFastRt") or []
    high_rt_tk = report.get("critiqueHighRtTk") or []
    high_rt_bt = report.get("critiqueHighRtBt") or []
    skip_th = report["skipThresholdCases"]
    slot_lbl = report.get("slotLabel") or ""
    lead_lbl = ", ".join(report["doiTruongList"]) if report["doiTruongList"] else "Tất cả Đội Trưởng"

    lines: list[str] = []
    title_prefix = "📌 [CHỐT 17:30]" if is_finalize_slot else "📊"
    lines.append(
        f"{title_prefix} BÁO CÁO TIẾN ĐỘ REALTIME · {report['queryDateLabel']} ({slot_lbl})"
    )
    lines.append(f"👥 Đội Trưởng: {lead_lbl}")
    rt_avg_parts = []
    if s.get("avgRtTk") is not None:
        rt_avg_parts.append(f"RT-TK TB: {_fmt_rt_h(s['avgRtTk'])}")
    if s.get("avgRtBt") is not None:
        rt_avg_parts.append(f"RT-BT TB: {_fmt_rt_h(s['avgRtBt'])}")
    rt_suffix = f" · {' | '.join(rt_avg_parts)}" if rt_avg_parts else ""
    lines.append(
        f"✅ Tổng HT: {s['totalCompleted']} ca (TK: {s['totalTk']} · BT: {s['totalBt']}) · Trực CA1: {s['ca1StaffCount']} NS{rt_suffix}"
    )

    # ── TUYÊN DƯƠNG ──
    if praise_nsld:
        top3_str = ", ".join(f"{r['hoTen']} ({r['tongHoanTat']} ca)" for r in praise_nsld)
        lines.append(f"🏆 TUYÊN DƯƠNG TOP 3 NSLD TỐT NHẤT: {top3_str}")
    if praise_rt:
        fast_parts = []
        for r in praise_rt[:8]:
            tags = []
            if r.get("rtTk") is not None and float(r["rtTk"]) < 15.0:
                tags.append(f"TK {_fmt_rt_h(r['rtTk'])}")
            if r.get("rtBt") is not None and float(r["rtBt"]) < 8.0:
                tags.append(f"BT {_fmt_rt_h(r['rtBt'])}")
            fast_parts.append(f"{r['hoTen']} ({'/'.join(tags)})")
        extra_fast = f" (+{len(praise_rt) - 8} NS)" if len(praise_rt) > 8 else ""
        lines.append(f"⚡ TUYÊN DƯƠNG RT TỐT (<15H TK / <8H BT): {', '.join(fast_parts)}{extra_fast}")

    # ── PHÊ BÌNH ──
    mentions: list[dict[str, Any]] = []
    if bottom:
        lines.append(
            f"⚠️ PHÊ BÌNH TOP {len(bottom)} NSLD THẤP NHẤT (CA1, ≤ {skip_th} ca):"
        )
        for idx, b in enumerate(bottom, start=1):
            is_c2 = any(c["insideAccount"] == b["insideAccount"] for c in consec)
            c2_tag = " [2 NGÀY LIÊN TỤC]" if is_c2 else ""
            lines.append(
                f"  {idx}. {b['hoTen']} ({b['insideAccount']}): {b['tongHoanTat']} ca (TK {b['slTk']} / BT {b['slBt']}){c2_tag}"
            )
    else:
        lines.append(
            f"🎉 Toàn bộ nhân sự trực CA1 đều đạt > {skip_th} ca hoàn tất (không có Top {report['topBottomN']} dưới)!"
        )

    if high_rt_tk:
        rt_tk_str = ", ".join(f"{r['hoTen']} ({_fmt_rt_h(r['rtTk'])})" for r in high_rt_tk)
        lines.append(f"🐢 PHÊ BÌNH TOP {len(high_rt_tk)} RT-TK CAO NHẤT: {rt_tk_str}")
    if high_rt_bt:
        rt_bt_str = ", ".join(f"{r['hoTen']} ({_fmt_rt_h(r['rtBt'])})" for r in high_rt_bt)
        lines.append(f"🐢 PHÊ BÌNH TOP {len(high_rt_bt)} RT-BT CAO NHẤT: {rt_bt_str}")

    if consec:
        c2_names = ", ".join(
            f"{c['hoTen']} ({c['prevCount']}→{c['todayCount']} ca)" for c in consec
        )
        lines.append(f"🚨 TOP 3 DƯỚI 2 NGÀY LIÊN TỤC: {c2_names}")

    note = _nfc(cfg.get("custom_note") or "")
    if note:
        lines.append(f"📝 {note}")

    text = "\n".join(lines)

    # Nối dòng @tag mention chuẩn vị trí ký tự (UTF-16 / JS string length) cho sidecar Zalo
    if bottom:
        tag_prefix = "\n👉 Nhắc tiến độ: "
        text += tag_prefix
        for idx, b in enumerate(bottom):
            if idx > 0:
                text += ", "
            label = f"@{b.get('zaloDisplayName') or b.get('hoTen') or b.get('insideAccount')}"
            pos = len(text.encode("utf-16-le")) // 2
            length = len(label.encode("utf-16-le")) // 2
            text += label
            uid = str(b.get("zaloUid") or "").strip()
            if uid:
                mentions.append({"uid": uid, "pos": pos, "len": length})
        text += " đẩy nhanh tiến độ hoàn tất nhé!"

    return text, mentions


# ─────────────────────────────────────────────────────────────────────────────
#  RENDER ẢNH PNG BÁO CÁO TIẾN ĐỘ REALTIME (PILLOW + SEGOE UI, 1600px)
# ─────────────────────────────────────────────────────────────────────────────
def _load_font(size: int, weight: str = "regular") -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    candidates_map = {
        "bold": ["segoeuib.ttf", "arialbd.ttf", "tahomabd.ttf", "DejaVuSans-Bold.ttf"],
        "semibold": ["seguisb.ttf", "segoeuib.ttf", "arialbd.ttf", "DejaVuSans-Bold.ttf"],
        "regular": ["segoeui.ttf", "arial.ttf", "tahoma.ttf", "DejaVuSans.ttf"],
    }
    dirs = [r"C:\Windows\Fonts", "/usr/share/fonts/truetype/dejavu"]
    for fn in candidates_map.get(weight, candidates_map["regular"]):
        for d in dirs:
            p = os.path.join(d, fn)
            if os.path.isfile(p):
                try:
                    return ImageFont.truetype(p, size=size)
                except Exception:
                    pass
    return ImageFont.load_default()


def render_report_png(report: dict[str, Any], *, is_finalize_slot: bool = False) -> bytes:
    W = 1680
    PAD = 32
    rows = report["rows"]
    bottom = report["bottomTop3"]
    consec = report["consecutive2Days"]
    praise_nsld = report.get("praiseTop3Nsld") or []
    praise_rt = report.get("praiseFastRt") or []
    high_rt_tk = report.get("critiqueHighRtTk") or []
    high_rt_bt = report.get("critiqueHighRtBt") or []
    s = report["summary"]

    f_title = _load_font(28, "bold")
    f_sub = _load_font(16, "regular")
    f_kpi_lbl = _load_font(14, "bold")
    f_kpi_val = _load_font(30, "bold")
    f_sec = _load_font(16, "bold")
    f_th = _load_font(14, "bold")
    f_td = _load_font(14, "regular")
    f_td_b = _load_font(14, "bold")

    praise_lines: list[str] = []
    if praise_nsld:
        praise_lines.append(
            "• TOP 3 NSLD TỐT NHẤT: "
            + "   |   ".join(f"#{i + 1} {r['hoTen']} ({r['tongHoanTat']} ca)" for i, r in enumerate(praise_nsld))
        )
    if praise_rt:
        fast_items = []
        for r in praise_rt[:8]:
            pts = []
            if r.get("rtTk") is not None and float(r["rtTk"]) < 15.0:
                pts.append(f"TK {_fmt_rt_h(r['rtTk'])}")
            if r.get("rtBt") is not None and float(r["rtBt"]) < 8.0:
                pts.append(f"BT {_fmt_rt_h(r['rtBt'])}")
            fast_items.append(f"{r['hoTen']} ({'/'.join(pts)})")
        more_f = f" (+{len(praise_rt) - 8} NS)" if len(praise_rt) > 8 else ""
        praise_lines.append("• RT TỐT (<15H TK / <8H BT): " + ", ".join(fast_items) + more_f)

    critique_lines: list[str] = []
    if bottom:
        critique_lines.append(
            f"• TOP {len(bottom)} NSLD THẤP NHẤT (CA1, ≤ {report['skipThresholdCases']} ca): "
            + "   |   ".join(
                f"#{i + 1} {b['hoTen']} ({b['tongHoanTat']} ca)"
                for i, b in enumerate(bottom)
            )
        )
    if high_rt_tk:
        critique_lines.append(
            f"• TOP {len(high_rt_tk)} RT-TK CAO NHẤT: "
            + "   |   ".join(f"#{i + 1} {r['hoTen']} ({_fmt_rt_h(r['rtTk'])})" for i, r in enumerate(high_rt_tk))
        )
    if high_rt_bt:
        critique_lines.append(
            f"• TOP {len(high_rt_bt)} RT-BT CAO NHẤT: "
            + "   |   ".join(f"#{i + 1} {r['hoTen']} ({_fmt_rt_h(r['rtBt'])})" for i, r in enumerate(high_rt_bt))
        )

    header_h = 96
    kpi_h = 100
    praise_h = (42 + len(praise_lines) * 26 + 12) if praise_lines else 0
    critique_h = (42 + len(critique_lines) * 26 + 12) if critique_lines else 54
    consec_h = 54 if consec else 0
    row_h = 38
    table_hdr_h = 44
    footer_h = 46
    total_h = (
        PAD
        + header_h
        + 16
        + kpi_h
        + (14 + praise_h if praise_h else 0)
        + 14
        + critique_h
        + (14 + consec_h if consec_h else 0)
        + 18
        + table_hdr_h
        + max(1, len(rows)) * row_h
        + footer_h
        + PAD
    )

    img = Image.new("RGB", (W, total_h), "#F8FAFC")
    draw = ImageDraw.Draw(img)

    y = PAD
    # Header banner
    draw.rounded_rectangle([PAD, y, W - PAD, y + header_h], radius=16, fill="#123451")
    title_txt = (
        f"CHỐT 17:30 · BÁO CÁO TIẾN ĐỘ REALTIME — NGÀY {report['queryDateLabel']}"
        if is_finalize_slot
        else f"BÁO CÁO TIẾN ĐỘ HOÀN TẤT REALTIME — NGÀY {report['queryDateLabel']} ({report['slotLabel']})"
    )
    draw.text((PAD + 24, y + 18), title_txt, font=f_title, fill="#FFFFFF")
    lead_lbl = ", ".join(report["doiTruongList"]) if report["doiTruongList"] else "Tất cả Đội Trưởng"
    sub_txt = (
        f"Đội Trưởng: {lead_lbl}  ·  Nhóm Zalo: {report['groupName']}  ·  "
        f"RT-TK TB: {_fmt_rt_h(s.get('avgRtTk'))}  ·  RT-BT TB: {_fmt_rt_h(s.get('avgRtBt'))}"
    )
    draw.text((PAD + 24, y + 58), sub_txt, font=f_sub, fill="#BAE6FD")
    y += header_h + 16

    # 4 KPI Cards
    card_gap = 16
    card_w = (W - 2 * PAD - 3 * card_gap) // 4
    kpi_cards = [
        ("TỔNG HOÀN TẤT (TK + BT)", f"{s['totalCompleted']} ca", "#4338CA", "#EEF2FF", "#C7D2FE"),
        ("TRIỂN KHAI / RT-TK TB", f"{s['totalTk']}  ({ _fmt_rt_h(s.get('avgRtTk')) })", "#047857", "#ECFDF5", "#A7F3D0"),
        ("BẢO TRÌ / RT-BT TB", f"{s['totalBt']}  ({ _fmt_rt_h(s.get('avgRtBt')) })", "#0369A1", "#F0F9FF", "#BAE6FD"),
        (f"TRỰC CA1 / TOP {report['topBottomN']} DƯỚI", f"{s['ca1StaffCount']} / {s['bottomCount']}", "#B91C1C", "#FEF2F2", "#FECACA"),
    ]
    for i, (lbl, val, fg, bg, bd) in enumerate(kpi_cards):
        x0 = PAD + i * (card_w + card_gap)
        x1 = x0 + card_w
        draw.rounded_rectangle([x0, y, x1, y + kpi_h], radius=12, fill=bg, outline=bd, width=2)
        draw.text((x0 + 18, y + 14), lbl, font=f_kpi_lbl, fill=fg)
        draw.text((x0 + 18, y + 44), val, font=f_kpi_val, fill=fg)
    y += kpi_h

    # Khối TUYÊN DƯƠNG
    if praise_h:
        y += 14
        draw.rounded_rectangle([PAD, y, W - PAD, y + praise_h], radius=12, fill="#ECFDF5", outline="#6EE7B7", width=2)
        draw.text((PAD + 18, y + 12), "TUYÊN DƯƠNG (NSLD TỐT & RT ĐẠT CHUẨN):", font=f_sec, fill="#065F46")
        ly = y + 40
        for pl in praise_lines:
            draw.text((PAD + 18, ly), pl[:165], font=f_td_b, fill="#047857")
            ly += 26
        y += praise_h

    # Khối PHÊ BÌNH
    y += 14
    if critique_lines:
        draw.rounded_rectangle([PAD, y, W - PAD, y + critique_h], radius=12, fill="#FFF1F2", outline="#FDA4AF", width=2)
        draw.text((PAD + 18, y + 12), "PHÊ BÌNH (NSLD THẤP & RT CAO NHẤT):", font=f_sec, fill="#9F1239")
        ly = y + 40
        for cl in critique_lines:
            draw.text((PAD + 18, ly), cl[:165], font=f_td_b, fill="#BE123C")
            ly += 26
    else:
        draw.rounded_rectangle([PAD, y, W - PAD, y + critique_h], radius=12, fill="#ECFDF5", outline="#6EE7B7", width=2)
        draw.text(
            (PAD + 18, y + 16),
            f"Tất cả nhân sự trực CA1 đều đạt > {report['skipThresholdCases']} ca hoàn tất!",
            font=f_sec,
            fill="#065F46",
        )
    y += critique_h

    # Consecutive 2 days alert strip
    if consec:
        y += 14
        draw.rounded_rectangle([PAD, y, W - PAD, y + consec_h], radius=12, fill="#FEF3C7", outline="#F59E0B", width=2)
        c2_txt = "CẢNH BÁO TOP 3 DƯỚI 2 NGÀY LIÊN TỤC: " + "  ·  ".join(
            f"{c['hoTen']} ({c['prevDateLabel']}: {c['prevCount']} ca → Hôm nay: {c['todayCount']} ca)"
            for c in consec
        )
        draw.text((PAD + 18, y + 16), c2_txt, font=f_sec, fill="#92400E")
        y += consec_h

    y += 18

    # Table (11 cột gồm RT-TK và RT-BT)
    cols = [
        ("STT", 54, "center"),
        ("Họ và tên NV", 240, "left"),
        ("Inside Account", 185, "left"),
        ("Block", 225, "left"),
        ("Ca Trực", 84, "center"),
        ("SL TK", 72, "center"),
        ("SL BT", 72, "center"),
        ("Tổng HT", 92, "center"),
        ("RT-TK", 110, "center"),
        ("RT-BT", 110, "center"),
        ("Ghi chú", W - 2 * PAD - 1244, "left"),
    ]
    draw.rectangle([PAD, y, W - PAD, y + table_hdr_h], fill="#164B70")
    cx = PAD
    for col_title, cw, align in cols:
        tx = cx + 10 if align == "left" else cx + cw // 2
        anchor = "lm" if align == "left" else "mm"
        draw.text((tx, y + table_hdr_h // 2), col_title, font=f_th, fill="#FFFFFF", anchor=anchor)
        cx += cw
    y += table_hdr_h

    for idx, r in enumerate(rows):
        if r.get("isConsecutive2Days"):
            bg = "#FEF3C7"
        elif r.get("isBottomTop"):
            bg = "#FFE4E6"
        elif r.get("isTop3Nsld"):
            bg = "#ECFDF5"
        elif r.get("isExcludedBlock") or not r.get("isCa1"):
            bg = "#F1F5F9"
        else:
            bg = "#FFFFFF" if idx % 2 == 0 else "#F8FAFC"

        draw.rectangle([PAD, y, W - PAD, y + row_h], fill=bg, outline="#E2E8F0", width=1)
        note_parts: list[str] = []
        if r.get("isTop3Nsld"):
            note_parts.append("Top 3 NSLD")
        if r.get("isConsecutive2Days"):
            note_parts.append("Top 3 dưới 2 ngày")
        elif r.get("isBottomTop"):
            note_parts.append("Top 3 dưới")
        elif r.get("isExcludedBlock"):
            note_parts.append("Miễn xét Top dưới")
        elif not r.get("isCa1"):
            note_parts.append("Không trực CA1")
        if r.get("isHighRtTk"):
            note_parts.append("Top 2 RT-TK cao")
        if r.get("isHighRtBt"):
            note_parts.append("Top 2 RT-BT cao")
        note_txt = " · ".join(note_parts)

        rt_tk_val = r.get("rtTk")
        rt_bt_val = r.get("rtBt")
        vals = [
            str(idx + 1),
            r.get("hoTen") or "",
            r.get("insideAccount") or "",
            r.get("block") or "—",
            r.get("caTruc") or "",
            str(r.get("slTk", 0)),
            str(r.get("slBt", 0)),
            str(r.get("tongHoanTat", 0)),
            _fmt_rt_h(rt_tk_val),
            _fmt_rt_h(rt_bt_val),
            note_txt,
        ]
        cx = PAD
        for col_i, ((_, cw, align), val) in enumerate(zip(cols, vals)):
            tx = cx + 10 if align == "left" else cx + cw // 2
            anchor = "lm" if align == "left" else "mm"
            fill_c = "#1E293B"
            font_use = f_td
            if col_i == 7:
                font_use = f_td_b
                fill_c = "#BE123C" if r.get("isBottomTop") else ("#047857" if r.get("isTop3Nsld") else "#1D4ED8")
            elif col_i == 8 and rt_tk_val is not None:
                font_use = f_td_b
                fill_c = "#BE123C" if r.get("isHighRtTk") else ("#047857" if float(rt_tk_val) < 15.0 else "#334155")
            elif col_i == 9 and rt_bt_val is not None:
                font_use = f_td_b
                fill_c = "#BE123C" if r.get("isHighRtBt") else ("#047857" if float(rt_bt_val) < 8.0 else "#334155")
            elif col_i == 10 and note_txt:
                font_use = f_td_b
                fill_c = (
                    "#92400E"
                    if r.get("isConsecutive2Days")
                    else ("#BE123C" if (r.get("isBottomTop") or r.get("isHighRtTk") or r.get("isHighRtBt")) else ("#047857" if r.get("isTop3Nsld") else "#64748B"))
                )
            elif col_i == 4:
                font_use = f_td_b
                fill_c = "#047857" if r.get("isCa1") else "#94A3B8"
            draw.text((tx, y + row_h // 2), val[:42], font=font_use, fill=fill_c, anchor=anchor)
            cx += cw
        y += row_h

    # Footer total
    draw.rectangle([PAD, y, W - PAD, y + footer_h], fill="#E2E8F0")
    draw.text(
        (PAD + 16, y + footer_h // 2),
        f"TỔNG CỘNG: {s['totalStaff']} NS ({s['ca1StaffCount']} CA1)  ·  TK: {s['totalTk']} (RT TB {_fmt_rt_h(s.get('avgRtTk'))})  ·  BT: {s['totalBt']} (RT TB {_fmt_rt_h(s.get('avgRtBt'))})  ·  TỔNG HT: {s['totalCompleted']} ca  ·  Xuất lúc {report['generatedAt']}",
        font=f_td_b,
        fill="#0F172A",
        anchor="lm",
    )

    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    return buf.getvalue()


def generate_preview(
    *,
    cfg_override: dict[str, Any] | None = None,
    date_str: str | None = None,
    force: bool = False,
) -> dict[str, Any]:
    cfg = _sanitize_config({**load_config(), **(cfg_override or {})})
    now = datetime.now(VN_TZ)
    is_fin = now.strftime("%H:%M") >= cfg.get("finalize_slot_time", "17:30")
    report = build_report_data(cfg, date_str=date_str, force=force)
    caption, mentions = build_zalo_caption_and_mentions(report, cfg, is_finalize_slot=is_fin)
    png_bytes = render_report_png(report, is_finalize_slot=is_fin)
    return {
        "imageDataUrl": "data:image/png;base64," + base64.b64encode(png_bytes).decode("ascii"),
        "caption": caption,
        "mentions": mentions,
        "report": report,
        "logs": load_finalize_logs()[:30],
    }


def send_bc_tien_do_realtime(
    *,
    trigger: str = "bc_tien_do_manual",
    cfg_override: dict[str, Any] | None = None,
    date_str: str | None = None,
    force: bool = True,
    record_finalize_log: bool = False,
    slot_label: str = "",
    auto_pull: bool | None = None,
    allow_empty: bool = False,
) -> tuple[int, dict[str, Any]]:
    if not _sidecar_caller:
        return 503, {"ok": False, "error": "Zalo Sidecar chưa được đăng ký."}

    if not _send_lock.acquire(blocking=False):
        return 409, {"ok": False, "error": "Đang gửi Báo Cáo Tiến Độ RealTime, vui lòng chờ giây lát."}

    try:
        cfg = _sanitize_config({**load_config(), **(cfg_override or {})})
        report = build_report_data(cfg, date_str=date_str, force=force, slot_label=slot_label)

        # Tự động đổ data RealTime từ FPT Inside trước khi gửi nếu chưa có data hoặc data đã cũ > 20 phút
        do_pull = cfg.get("auto_pull_before_send", True) if auto_pull is None else bool(auto_pull)
        q_iso = report["queryDate"]
        today_iso = datetime.now(VN_TZ).date().isoformat()
        sync_st = rt_svc.get_sync_status()
        last_ts = float(sync_st.get("lastCompletedTs") or 0)
        is_stale_today = (
            q_iso == today_iso
            and (
                sync_st.get("targetDate") != today_iso
                or sync_st.get("lastStatus") not in ("done", "success")
                or (time.time() - last_ts) > 20 * 60
            )
        )
        need_pull = do_pull and (
            int((report.get("summary") or {}).get("totalCompleted") or 0) == 0
            or is_stale_today
        )
        if need_pull:
            log.info(
                "BC Tiến Độ RealTime (%s): tự động đổ data ngày %s từ FPT Inside trước khi gửi Zalo...",
                trigger,
                q_iso,
            )
            pull_ok, pull_msg, _ = rt_svc.sync_realtime_blocking(
                date_str=q_iso,
                include_tk=True,
                include_bt=True,
                wait_busy_seconds=180,
            )
            log.info("BC Tiến Độ RealTime pre-pull ngày %s: ok=%s, msg=%s", q_iso, pull_ok, pull_msg)
            report = build_report_data(cfg, date_str=q_iso, force=True, slot_label=slot_label)

        # Chốt chặn an toàn: không bao giờ gửi báo cáo Zalo & @tag nhầm khi tổng hoàn tất = 0
        total_completed = int((report.get("summary") or {}).get("totalCompleted") or 0)
        if total_completed <= 0 and not allow_empty:
            err_empty = (
                f"Chưa có dữ liệu hoàn tất TK/BT ngày {report['queryDateLabel']} "
                f"(Tổng HT = 0 sau khi đã tự đổ data) → Đã chặn gửi Zalo để tránh tag nhầm nhân sự."
            )
            log.warning("BC Tiến Độ RealTime bị chặn gửi: %s", err_empty)
            _last_send_meta.update({
                "last_sent_at": datetime.now(VN_TZ).isoformat(),
                "last_trigger": trigger,
                "last_status": "error",
                "last_group_name": cfg.get("group_name") or "",
                "last_error": err_empty,
            })
            return 409, {"ok": False, "code": "REALTIME_DATA_EMPTY", "error": err_empty}

        caption, mentions = build_zalo_caption_and_mentions(
            report, cfg, is_finalize_slot=record_finalize_log
        )
        png_bytes = render_report_png(report, is_finalize_slot=record_finalize_log)
        filename = f"BC_TienDo_RealTime_{report['queryDate'].replace('-', '')}.png"
        try:
            with Image.open(io.BytesIO(png_bytes)) as im_check:
                img_w, img_h = im_check.size
        except Exception:
            img_w, img_h = 1600, 900

        payload = {
            "groupId": cfg.get("group_id") or "",
            "groupName": cfg.get("group_name") or DEFAULT_GROUP_NAME,
            "imageBase64": base64.b64encode(png_bytes).decode("ascii"),
            "filename": filename,
            "width": img_w,
            "height": img_h,
            "msg": caption,
            "mentions": mentions,
            "trigger": trigger,
            "mailType": "bc_tien_do_realtime",
            "ruleName": f"BC Tiến Độ RealTime ({slot_label or report.get('slotLabel') or 'Thủ công'})",
            "caseCount": int((report.get("summary") or {}).get("totalCompleted") or 0),
        }
        status_code, res = _sidecar_caller("POST", "/internal/send-image", payload)
        now_iso = datetime.now(VN_TZ).isoformat()

        if status_code == 200 and isinstance(res, dict) and res.get("ok"):
            logs_after = load_finalize_logs()
            if record_finalize_log:
                log_entry = {
                    "date": report["queryDate"],
                    "dateLabel": report["queryDateLabel"],
                    "recordedAt": datetime.now(VN_TZ).strftime("%d/%m/%Y %H:%M:%S"),
                    "slot": slot_label or cfg.get("finalize_slot_time", "17:30"),
                    "skipThreshold": report["skipThresholdCases"],
                    "topBottomN": report["topBottomN"],
                    "groupName": cfg.get("group_name") or DEFAULT_GROUP_NAME,
                    "bottomTop3": [
                        {
                            "insideAccount": b["insideAccount"],
                            "hoTen": b["hoTen"],
                            "block": b.get("block", ""),
                            "slTk": b["slTk"],
                            "slBt": b["slBt"],
                            "tongHoanTat": b["tongHoanTat"],
                            "caTruc": b.get("caTruc", "CA1"),
                        }
                        for b in report["bottomTop3"]
                    ],
                    "consecutive2Days": report["consecutive2Days"],
                }
                logs_after = record_finalize_log_entry(log_entry)

            _last_send_meta.update({
                "last_sent_at": now_iso,
                "last_trigger": trigger,
                "last_status": "sent",
                "last_group_name": res.get("groupName") or cfg.get("group_name") or "",
                "last_error": "",
                "last_bottom_count": len(report["bottomTop3"]),
                "last_consecutive_count": len(report["consecutive2Days"]),
            })
            return 200, {
                "ok": True,
                "sent": 1,
                "groupName": res.get("groupName") or cfg.get("group_name"),
                "recordedFinalizeLog": record_finalize_log,
                "bottomCount": len(report["bottomTop3"]),
                "consecutive2DaysCount": len(report["consecutive2Days"]),
                "logs": logs_after[:30],
                "message": f"Đã gửi ảnh Báo Cáo Tiến Độ RealTime lên nhóm {cfg.get('group_name')}.",
            }

        err_msg = (res.get("error") if isinstance(res, dict) else str(res)) or f"HTTP {status_code}"
        _last_send_meta.update({
            "last_sent_at": now_iso,
            "last_trigger": trigger,
            "last_status": "error",
            "last_group_name": cfg.get("group_name") or "",
            "last_error": err_msg,
        })
        return (status_code if status_code >= 400 else 502), {"ok": False, "error": err_msg}
    except Exception as exc:
        log.exception("Lỗi gửi BC Tiến Độ RealTime lên Zalo: %s", exc)
        _last_send_meta.update({
            "last_sent_at": datetime.now(VN_TZ).isoformat(),
            "last_trigger": trigger,
            "last_status": "error",
            "last_error": str(exc),
        })
        return 500, {"ok": False, "error": f"Gửi BC Tiến Độ RealTime thất bại: {exc}"}
    finally:
        _send_lock.release()


def compute_next_schedule_run(
    cfg: dict[str, Any] | None = None,
    now: datetime | None = None,
) -> tuple[str | None, str]:
    c = cfg or load_config()
    if not (c.get("schedule_enabled") and c.get("daily_enabled") and c.get("daily_times")):
        return None, ""
    cur = now or datetime.now(VN_TZ)
    cands: list[datetime] = []
    for t_str in c.get("daily_times") or []:
        try:
            hh, mm = [int(p) for p in str(t_str).split(":", 1)]
        except Exception:
            continue
        dt = cur.replace(hour=hh, minute=mm, second=0, microsecond=0)
        if dt <= cur:
            dt = dt + timedelta(days=1)
        cands.append(dt)
    if not cands:
        return None, ""
    nxt = min(cands)
    return nxt.strftime("%d/%m/%Y %H:%M"), f"Mốc {nxt.strftime('%H:%M')}"


def get_runtime_status() -> dict[str, Any]:
    cfg = load_config()
    nxt_str, nxt_reason = compute_next_schedule_run(cfg)
    return {
        "config": cfg,
        "next_run_at": nxt_str,
        "next_run_reason": nxt_reason,
        **_last_send_meta,
        "logs": load_finalize_logs()[:30],
    }


def _load_sched_state() -> dict[str, Any]:
    path = get_sched_state_path()
    if os.path.isfile(path):
        try:
            with open(path, "r", encoding="utf-8") as f:
                raw = json.load(f)
            if isinstance(raw, dict):
                return raw
        except Exception:
            pass
    return {"sent_slots": {}}


def _save_sched_state(state: dict[str, Any]) -> None:
    try:
        _atomic_write_json(get_sched_state_path(), state)
    except Exception as exc:
        log.warning("Không lưu được bc-tien-do-realtime-state.json: %s", exc)


def _scheduler_loop() -> None:
    log.info("Khởi động scheduler Zalo BC Tiến Độ RealTime (mặc định 13:30 & 17:30).")
    while True:
        try:
            cfg = load_config()
            if cfg.get("schedule_enabled") and cfg.get("daily_enabled") and cfg.get("daily_times"):
                now = datetime.now(VN_TZ)
                today_key = now.strftime("%Y-%m-%d")
                hm = now.strftime("%H:%M")
                if hm in (cfg.get("daily_times") or []):
                    slot_key = f"{today_key} {hm}"
                    state = _load_sched_state()
                    sent_slots = state.get("sent_slots") if isinstance(state.get("sent_slots"), dict) else {}
                    if slot_key not in sent_slots:
                        live_allowed = (os.getenv("ZALO_LIVE_SEND") or "false").strip().lower() in ("1", "true", "yes")
                        if live_allowed:
                            is_fin = (hm == cfg.get("finalize_slot_time", "17:30"))
                            code, res = send_bc_tien_do_realtime(
                                trigger=f"daily_{hm}",
                                force=True,
                                record_finalize_log=is_fin,
                                slot_label=hm,
                            )
                            sent_slots = {k: v for k, v in sent_slots.items() if str(k).startswith(today_key)}
                            sent_slots[slot_key] = {
                                "at": now.isoformat(),
                                "status": "sent" if (code == 200 and res.get("ok")) else "error",
                                "recordedFinalizeLog": is_fin,
                            }
                            _save_sched_state({"sent_slots": sent_slots})
                        else:
                            _last_send_meta.update({
                                "last_trigger": f"daily_{hm}",
                                "last_status": "skipped",
                                "last_error": "Bỏ qua gửi theo lịch vì ZALO_LIVE_SEND=false.",
                            })
        except Exception as exc:
            log.warning("Lỗi vòng lặp scheduler BC Tiến Độ RealTime: %s", exc)
        time.sleep(20)


def maybe_autostart_scheduler() -> None:
    global _sched_started
    with _sched_lock:
        if _sched_started:
            return
        _sched_started = True
        threading.Thread(target=_scheduler_loop, daemon=True, name="bc-tien-do-realtime-zalo-sched").start()

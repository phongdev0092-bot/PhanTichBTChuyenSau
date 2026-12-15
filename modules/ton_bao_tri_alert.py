"""
ton_bao_tri_alert.py — Bộ máy phân loại SLA, lọc đa chi nhánh và tạo cảnh báo Zalo
cho dữ liệu Tồn Bảo Trì (MYBAE -> Supabase ton_bao_tri).

Tái sử dụng duy nhất 1 phiên Zalo từ sidecar Node.js hiện tại (không mở phiên thứ 2).
"""

from __future__ import annotations

import base64
import copy
import io
import json
import logging
import os
import random
import re
import threading
import time
import unicodedata
from datetime import datetime, timedelta, timezone
from typing import Any, Callable

from PIL import Image, ImageDraw, ImageFont

from modules import branch_manager, supabase_db

log = logging.getLogger("ton_bao_tri_alert")

VN_TZ = timezone(timedelta(hours=7))

# 3 nguồn tạo đặc biệt của TH 3 (đã chốt với nghiệp vụ)
TH3_RAW_SOURCES = (
    "SR - Omni (HiFPT)",
    "SR HTKT- Auto CL nhánh 2 tổng đài",
    "CPELAB",
)

# Hằng số TextStyle khớp 100% với zca-js và ZaloMessagePreview.tsx
STYLE_BOLD = "b"
STYLE_RED = "c_db342e"
STYLE_ORANGE = "c_f27806"
STYLE_GREEN = "c_15a85f"

_LAST_REMINDER_IDX: dict[str, int] = {}


def _pick_positive_reminder(category: str, variants: tuple[Any, ...]) -> Any:
    """Chọn ngẫu nhiên 1 câu nhắc tích cực, tránh lặp lại câu liền trước cùng nhóm."""
    if not variants:
        return ""
    if len(variants) == 1:
        return variants[0]
    prev = _LAST_REMINDER_IDX.get(category)
    idx = random.randrange(len(variants))
    if idx == prev:
        idx = (idx + 1 + random.randrange(len(variants) - 1)) % len(variants)
    _LAST_REMINDER_IDX[category] = idx
    return variants[idx]


_TH2_OVERDUE_VARIANTS: tuple[tuple[str, str], ...] = (
    ("\n👉 Nào nào ", " gọi KH xử lý ngay đi nào, ca này quá hẹn rồi KH đang mong lắm! 🔥"),
    ("\n👉 Cố lên ", " ơi, ưu tiên gọi KH hỗ trợ gấp ca này để KH yên tâm nhé! 💪"),
    ("\n👉 Alo ", " ơi, bật tốc xử lý liền ca quá hẹn này giúp team nha! ⚡"),
    ("\n👉 Nhờ ", " nhấc máy liên hệ KH ngay lúc này nhé, tránh để KH chờ lâu tội KH! 💙"),
    ("\n👉 Tăng tốc nào ", "! Xử đẹp ca này ngay để giữ vững uy tín team mình nha! 🚀"),
)

_TH2_UPCOMING_VARIANTS: tuple[tuple[str, str], ...] = (
    ("\n👉 Nhắc nhẹ ", " tranh thủ gọi KH chốt lịch hẹn / xử lý sớm{suffix} nhé! 😊"),
    ("\n👉 Alo ", " ơi, liên hệ KH cập nhật lịch hẹn / hỗ trợ sớm{suffix} giúp team nha! 💙"),
    ("\n👉 Cố lên ", ", xử lý gọn ca này{suffix} để về đích đúng hẹn nhé! 🌟"),
    ("\n👉 Nào nào ", " ơi, chủ động alo KH chốt lịch hẹn ngay{suffix} cho thật mượt nha! 🚀"),
)

_TH1_VARIANTS: tuple[str, ...] = (
    "\n👉 Cố lên các anh em KTV được gắn thẻ, cùng nhau xử lý dứt điểm trước mốc Hẹn Đỏ nhé! 💪",
    "\n👉 Nào nào anh em ơi, ưu tiên dứt điểm các ca trên trước mốc Hẹn Đỏ để về đích thật đẹp nha! 🚀",
    "\n👉 Nhờ anh em KTV được gắn thẻ tăng tốc xử lý gọn trước mốc Hẹn Đỏ giúp team nhé! 🌟",
    "\n👉 Alo anh em ơi, giữ vững phong độ đúng hẹn — ưu tiên chốt sớm trước mốc Hẹn Đỏ nha! ⚡",
)

_TH3_VARIANTS: tuple[str, ...] = (
    "\n👉 Cố lên các anh em KTV, cùng nhau kiểm tra và hoàn tất gọn trong hạn 120 phút nhé! 💪",
    "\n👉 Nào nào anh em ơi, tăng tốc hỗ trợ KH hoàn tất trong 120 phút để ghi điểm tuyệt đối nha! 🚀",
    "\n👉 Nhờ anh em KTV ưu tiên kiểm tra sớm và về đích trong hạn 120 phút giúp team nhé! 💙",
    "\n👉 Alo anh em, mấy ca này còn trong mốc 120 phút — xử lý thật nhanh gọn nhé! ✨",
)

_TH4_TEXT_VARIANTS: tuple[str, ...] = (
    "\n👉 Cố lên các anh em KTV được gắn thẻ, cùng ưu tiên xử lý dứt điểm và cập nhật tiến độ nhé! 💪",
    "\n👉 Nào nào anh em ơi, cùng nhau dọn sạch tồn và cập nhật tiến độ cho team nhé! 🚀",
    "\n👉 Nhờ anh em KTV được gắn thẻ ưu tiên gỡ tồn dứt điểm và báo lại tiến độ sớm nha! 💙",
    "\n👉 Tăng tốc dọn tồn nào anh em ơi! Xử lý gọn gàng và cập nhật tiến độ sớm nhé! 🌟",
)

_TH4_IMAGE_VARIANTS: tuple[str, ...] = (
    "\n👉 Chi tiết từng hợp đồng trong ảnh đính kèm — cố lên anh em KTV cùng nhau xử lý dứt điểm nhé! 💪",
    "\n👉 Chi tiết từng hợp đồng nằm trong ảnh đính kèm, nhờ anh em KTV ưu tiên dọn tồn thật gọn nha! 🚀",
    "\n👉 Mời anh em xem chi tiết trong ảnh đính kèm và cùng tăng tốc xử lý dứt điểm nhé! 🌟",
    "\n👉 Danh sách chi tiết ở ảnh đính kèm nha anh em, cùng nhau chốt gọn từng ca cho team nào! ⚡",
)

DEFAULT_CONFIG: dict[str, Any] = {
    "branch": "SG01",
    "partners": [],
    "blocks": [],
    "only_group_members": False,
    "group_id": "",
    "group_name": "",
    "fallback_zalo_id": "",
    "fallback_zalo_name": "",
    "th1_enabled": True,
    "th1_warn_minutes": 60,
    "th2_enabled": True,
    "th3_enabled": True,
    "th4_enabled": True,
    "th4_bt_hours": 24,
    "th4_tk_hours": 72,
    "th4_send_as_image": True,
    "th4_send_on_first_update": True,
    "th4_interval_enabled": False,
    "th4_interval_minutes": 120,
    "th4_daily_enabled": True,
    "th4_daily_times": ["17:15"],
    "th4_daily_time": "17:15",
    "th5_enabled": True,
    "th5_bt_hours": 12,
    "th5_tk_hours": 24,
    "th5_daily_times": ["09:00", "14:00", "17:00"],
    "th5_auto_pull_before_send": True,
    "sla_minutes": 120,
    "sla_warn_remaining_minutes": 30,
    "overdue_repeat_minutes": 60,
    "stale_data_minutes": 120,
    "max_cases_per_message": 15,
    "auto_on_import": False,
    "schedule_enabled": False,
    "schedule_interval_minutes": 15,
    "dry_run_mode": True,
}

_state_lock = threading.Lock()
_config_lock = threading.Lock()
_run_lock = threading.Lock()

_scheduler_thread: threading.Thread | None = None
_scheduler_stop_event = threading.Event()
_scheduler_wake_event = threading.Event()
_th4_dry_daily_slots_done: set[str] = set()

_last_run_meta: dict[str, Any] = {
    "last_run_at": None,
    "last_trigger": "",
    "last_mode": "",
    "last_sent": 0,
    "last_alertable": 0,
    "last_error": "",
    "next_schedule_at": None,
    "th4_last_run_at": None,
    "th4_last_trigger": "",
    "th4_last_sent": 0,
    "th4_last_error": "",
    "th4_next_daily_at": None,
    "th4_next_run_at": None,
    "th4_next_run_reason": "",
}


# ─────────────────────────────────────────────────────────────────────────────
#  ĐƯỜNG DẪN RUNTIME & GHI FILE NGUYÊN TỬ
# ─────────────────────────────────────────────────────────────────────────────
def _get_runtime_dir() -> str:
    raw = (os.getenv("ZALO_RUNTIME_DIR") or "").strip()
    if raw:
        return os.path.abspath(raw)
    import config

    return os.path.join(config.get_app_dir(), "runtime", "zalo_alert")


def get_config_path() -> str:
    return os.path.join(_get_runtime_dir(), "ton-alert-config.json")


def get_state_path() -> str:
    return os.path.join(_get_runtime_dir(), "ton-alert-state.json")


def get_th4_state_path() -> str:
    return os.path.join(_get_runtime_dir(), "ton-alert-th4-state.json")


def _atomic_write_json(path: str, payload: Any) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp_path = f"{path}.tmp.{os.getpid()}.{int(time.time() * 1000)}"
    with open(tmp_path, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
    os.replace(tmp_path, path)


def load_ton_config() -> dict[str, Any]:
    with _config_lock:
        cfg = copy.deepcopy(DEFAULT_CONFIG)
        path = get_config_path()
        if os.path.isfile(path):
            try:
                with open(path, "r", encoding="utf-8") as f:
                    raw = json.load(f)
                if isinstance(raw, dict):
                    for key in DEFAULT_CONFIG:
                        if key in raw:
                            cfg[key] = raw[key]
                    # Tương thích ngược file config cũ chỉ có th4_daily_time (chưa có th4_daily_times)
                    if "th4_daily_time" in raw and "th4_daily_times" not in raw:
                        cfg.pop("th4_daily_times", None)
                        if "th4_daily_enabled" not in raw:
                            cfg.pop("th4_daily_enabled", None)
            except Exception as exc:
                log.warning("Không đọc được ton-alert-config.json (%s), dùng mặc định.", exc)
        return _sanitize_config(cfg)


def _clamp_int(val: Any, default: int, lo: int, hi: int) -> int:
    try:
        n = int(val)
    except (TypeError, ValueError):
        return default
    return max(lo, min(hi, n))


def _clean_str_list(val: Any, max_items: int = 200, max_len: int = 120) -> list[str]:
    if not isinstance(val, list):
        return []
    seen: set[str] = set()
    out: list[str] = []
    for item in val:
        s = str(item or "").strip()
        if not s or len(s) > max_len:
            continue
        if s not in seen:
            seen.add(s)
            out.append(s)
        if len(out) >= max_items:
            break
    return out


def _sanitize_config(raw: dict[str, Any]) -> dict[str, Any]:
    cfg = copy.deepcopy(DEFAULT_CONFIG)
    if not isinstance(raw, dict):
        return cfg

    branch = str(raw.get("branch") or "SG01").strip()[:80]
    cfg["branch"] = branch or "SG01"
    cfg["partners"] = _clean_str_list(raw.get("partners"), max_items=100)
    cfg["blocks"] = _clean_str_list(raw.get("blocks"), max_items=300)
    cfg["only_group_members"] = bool(raw.get("only_group_members", False))

    gid = str(raw.get("group_id") or "").strip()
    if gid and not re.fullmatch(r"\d{5,30}", gid):
        raise ValueError("group_id không hợp lệ (phải để trống hoặc là chuỗi số 5–30 chữ số).")
    cfg["group_id"] = gid
    cfg["group_name"] = str(raw.get("group_name") or "").strip()[:120]

    fb_id = str(raw.get("fallback_zalo_id") or "").strip()
    if fb_id and not re.fullmatch(r"\d{5,30}", fb_id):
        raise ValueError("fallback_zalo_id không hợp lệ (phải để trống hoặc là chuỗi số 5–30 chữ số).")
    cfg["fallback_zalo_id"] = fb_id
    cfg["fallback_zalo_name"] = str(raw.get("fallback_zalo_name") or "").strip()[:80]

    cfg["th1_enabled"] = bool(raw.get("th1_enabled", True))
    cfg["th1_warn_minutes"] = _clamp_int(raw.get("th1_warn_minutes"), 60, 5, 720)
    cfg["th2_enabled"] = bool(raw.get("th2_enabled", True))
    cfg["th3_enabled"] = bool(raw.get("th3_enabled", True))
    cfg["th4_enabled"] = bool(raw.get("th4_enabled", True))
    cfg["th4_bt_hours"] = _clamp_int(raw.get("th4_bt_hours"), 24, 1, 720)
    cfg["th4_tk_hours"] = _clamp_int(raw.get("th4_tk_hours"), 72, 1, 720)
    cfg["th4_send_as_image"] = bool(raw.get("th4_send_as_image", True))
    cfg["th4_send_on_first_update"] = bool(raw.get("th4_send_on_first_update", True))
    cfg["th4_interval_enabled"] = bool(raw.get("th4_interval_enabled", False))
    cfg["th4_interval_minutes"] = _clamp_int(raw.get("th4_interval_minutes"), 120, 15, 720)

    def _parse_hhmm_strict(val: Any, field_name: str) -> str:
        s = str(val or "").strip()
        if not s:
            return ""
        m_t = re.fullmatch(r"([01]?\d|2[0-3]):([0-5]\d)", s)
        if not m_t:
            raise ValueError(f"{field_name} không hợp lệ (định dạng HH:MM, ví dụ 17:15 hoặc để trống để tắt).")
        return f"{int(m_t.group(1)):02d}:{int(m_t.group(2)):02d}"

    if "th4_daily_times" in raw:
        raw_list = raw.get("th4_daily_times")
        if isinstance(raw_list, str):
            raw_items = [p for p in re.split(r"[\s,;]+", raw_list.strip()) if p]
        elif isinstance(raw_list, (list, tuple)):
            raw_items = list(raw_list)
        else:
            raw_items = []
        norm_times: list[str] = []
        seen_times: set[str] = set()
        for item in raw_items:
            t_norm = _parse_hhmm_strict(item, "th4_daily_times")
            if t_norm and t_norm not in seen_times:
                seen_times.add(t_norm)
                norm_times.append(t_norm)
        norm_times.sort()
        cfg["th4_daily_times"] = norm_times[:12]
        cfg["th4_daily_enabled"] = bool(raw.get("th4_daily_enabled", len(cfg["th4_daily_times"]) > 0))
    elif "th4_daily_time" in raw:
        single_t = _parse_hhmm_strict(raw.get("th4_daily_time"), "th4_daily_time")
        cfg["th4_daily_times"] = [single_t] if single_t else []
        cfg["th4_daily_enabled"] = bool(raw.get("th4_daily_enabled", bool(single_t)))
    else:
        cfg["th4_daily_times"] = ["17:15"]
        cfg["th4_daily_enabled"] = bool(raw.get("th4_daily_enabled", True))

    cfg["th4_daily_time"] = cfg["th4_daily_times"][0] if (cfg["th4_daily_enabled"] and cfg["th4_daily_times"]) else ""
    cfg["th5_enabled"] = bool(raw.get("th5_enabled", DEFAULT_CONFIG["th5_enabled"]))
    cfg["th5_bt_hours"] = _clamp_int(raw.get("th5_bt_hours"), 12, 1, 168)
    cfg["th5_tk_hours"] = _clamp_int(raw.get("th5_tk_hours"), 24, 1, 336)
    cfg["th5_auto_pull_before_send"] = bool(raw.get("th5_auto_pull_before_send", True))
    if "th5_daily_times" in raw:
        raw_t5 = raw.get("th5_daily_times")
        if isinstance(raw_t5, str):
            t5_items = [p for p in re.split(r"[\s,;]+", raw_t5.strip()) if p]
        elif isinstance(raw_t5, (list, tuple)):
            t5_items = list(raw_t5)
        else:
            t5_items = []
        norm_t5: list[str] = []
        seen_t5: set[str] = set()
        for item in t5_items:
            t_norm = _parse_hhmm_strict(item, "th5_daily_times")
            if t_norm and t_norm not in seen_t5:
                seen_t5.add(t_norm)
                norm_t5.append(t_norm)
        norm_t5.sort()
        cfg["th5_daily_times"] = norm_t5[:12]
    else:
        cfg["th5_daily_times"] = list(DEFAULT_CONFIG["th5_daily_times"])
    cfg["sla_minutes"] = _clamp_int(raw.get("sla_minutes"), 120, 30, 480)
    cfg["sla_warn_remaining_minutes"] = _clamp_int(raw.get("sla_warn_remaining_minutes"), 30, 5, 240)
    if cfg["sla_warn_remaining_minutes"] >= cfg["sla_minutes"]:
        cfg["sla_warn_remaining_minutes"] = max(5, cfg["sla_minutes"] // 4)
    cfg["overdue_repeat_minutes"] = _clamp_int(raw.get("overdue_repeat_minutes"), 60, 15, 720)
    cfg["stale_data_minutes"] = _clamp_int(raw.get("stale_data_minutes"), 120, 30, 1440)
    cfg["max_cases_per_message"] = _clamp_int(raw.get("max_cases_per_message"), 15, 5, 30)
    cfg["auto_on_import"] = bool(raw.get("auto_on_import", False))
    cfg["schedule_enabled"] = bool(raw.get("schedule_enabled", False))
    cfg["schedule_interval_minutes"] = _clamp_int(raw.get("schedule_interval_minutes"), 15, 5, 120)
    cfg["dry_run_mode"] = bool(raw.get("dry_run_mode", True))
    return cfg


def _has_th4_scheduled_trigger(cfg: dict[str, Any]) -> bool:
    if not cfg.get("th4_enabled", True):
        return False
    has_interval = bool(cfg.get("th4_interval_enabled", False))
    has_daily = bool(cfg.get("th4_daily_enabled", True) and (cfg.get("th4_daily_times") or []))
    return has_interval or has_daily


def save_ton_config(patch: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(patch, dict):
        raise ValueError("Dữ liệu cấu hình không hợp lệ.")
    current = load_ton_config()
    merged = {**current, **patch}
    if "th4_daily_time" in patch and "th4_daily_times" not in patch:
        merged.pop("th4_daily_times", None)
        if "th4_daily_enabled" not in patch:
            merged.pop("th4_daily_enabled", None)
    sanitized = _sanitize_config(merged)
    with _config_lock:
        _atomic_write_json(get_config_path(), sanitized)
    if not _has_th4_scheduled_trigger(sanitized):
        _last_run_meta["th4_next_daily_at"] = None
        _last_run_meta["th4_next_run_at"] = None
        _last_run_meta["th4_next_run_reason"] = ""
    _scheduler_wake_event.set()
    if sanitized.get("schedule_enabled") or _has_th4_scheduled_trigger(sanitized):
        ensure_ton_scheduler_started()
    return sanitized


def load_dedup_state() -> dict[str, dict[str, Any]]:
    with _state_lock:
        path = get_state_path()
        if not os.path.isfile(path):
            return {}
        try:
            with open(path, "r", encoding="utf-8") as f:
                raw = json.load(f)
            if isinstance(raw, dict) and isinstance(raw.get("entries"), dict):
                return dict(raw["entries"])
            if isinstance(raw, dict):
                return {k: v for k, v in raw.items() if isinstance(v, dict)}
        except Exception as exc:
            log.warning("Không đọc được ton-alert-state.json: %s", exc)
        return {}


def save_dedup_state(entries: dict[str, dict[str, Any]], now_dt: datetime | None = None) -> None:
    now = now_dt or datetime.now(VN_TZ)
    cutoff = now - timedelta(days=7)
    pruned: dict[str, dict[str, Any]] = {}
    for k, v in entries.items():
        if not isinstance(v, dict):
            continue
        ts_str = str(v.get("last_sent_at") or "")
        keep = True
        if ts_str:
            dt = _parse_iso_datetime(ts_str)
            if dt and dt < cutoff:
                keep = False
        if keep:
            pruned[k] = v
    with _state_lock:
        _atomic_write_json(
            get_state_path(),
            {"updated_at": now.isoformat(), "entries": pruned},
        )


def reset_dedup_state() -> int:
    existing = load_dedup_state()
    count = len(existing)
    save_dedup_state({})
    reset_th4_state()
    return count


def load_th4_state() -> dict[str, Any]:
    with _state_lock:
        path = get_th4_state_path()
        if not os.path.isfile(path):
            return {}
        try:
            with open(path, "r", encoding="utf-8") as f:
                raw = json.load(f)
            return dict(raw) if isinstance(raw, dict) else {}
        except Exception as exc:
            log.warning("Không đọc được ton-alert-th4-state.json: %s", exc)
            return {}


def save_th4_state(state: dict[str, Any], now_dt: datetime | None = None) -> None:
    now = now_dt or datetime.now(VN_TZ)
    payload = {**state, "updated_at": now.isoformat()}
    with _state_lock:
        _atomic_write_json(get_th4_state_path(), payload)


def reset_th4_state() -> None:
    _th4_dry_daily_slots_done.clear()
    save_th4_state({
        "first_update_sent_date": "",
        "first_update_sent_at": "",
        "daily_slot_sent_key": "",
        "daily_slot_sent_at": "",
        "daily_slots_sent_today": [],
        "last_interval_sent_at": "",
    })


# ─────────────────────────────────────────────────────────────────────────────
#  CHUẨN HÓA CHUỖI, THỜI GIAN & KHỚP THÀNH VIÊN ZALO (PARITY 5 BẬC)
# ─────────────────────────────────────────────────────────────────────────────
def utf16_len(text: str) -> int:
    """Độ dài chuỗi theo UTF-16 code units — khớp 100% với JS String.length & zca-js."""
    if not text:
        return 0
    return len(text.encode("utf-16-le")) // 2


def strip_accents(text: str) -> str:
    if not text:
        return ""
    s = unicodedata.normalize("NFC", str(text).strip())
    s = s.replace("đ", "d").replace("Đ", "D")
    nfd = unicodedata.normalize("NFD", s)
    s = "".join(ch for ch in nfd if unicodedata.category(ch) != "Mn")
    return re.sub(r"\s+", " ", s).strip().lower()


def _normalize_source(src: str) -> str:
    s = strip_accents(src)
    s = re.sub(r"\s*-\s*", " - ", s)
    return re.sub(r"\s+", " ", s).strip()


_TH3_NORMALIZED_SOURCES = frozenset(_normalize_source(s) for s in TH3_RAW_SOURCES)


def is_th3_source(src: str) -> bool:
    return _normalize_source(src) in _TH3_NORMALIZED_SOURCES


def _is_non_empty(val: Any) -> bool:
    if val is None:
        return False
    s = str(val).strip()
    return bool(s) and s.lower() not in ("none", "nan", "null", "-", "—")


def parse_so_lan_hen(raw: Any) -> int | None:
    """Đọc cột O ('Số lần hẹn'). Trống/None -> 0; số nguyên >= 0 -> int; chuỗi không hợp lệ -> None."""
    if not _is_non_empty(raw):
        return 0
    s = str(raw).strip().replace(",", ".")
    try:
        val = float(s)
        if val < 0 or not val.is_integer():
            return None
        return int(val)
    except (ValueError, TypeError):
        return None


def _parse_iso_datetime(raw: str) -> datetime | None:
    if not raw:
        return None
    s = str(raw).strip()
    if not s:
        return None
    try:
        if s.endswith("Z"):
            s = s[:-1] + "+00:00"
        dt = datetime.fromisoformat(s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=VN_TZ)
        return dt.astimezone(VN_TZ)
    except Exception:
        return None


def parse_vn_datetime(raw: Any) -> datetime | None:
    if not _is_non_empty(raw):
        return None
    s = str(raw).strip()
    for fmt in (
        "%d/%m/%Y %H:%M:%S",
        "%d/%m/%Y %H:%M",
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%d %H:%M",
        "%d-%m-%Y %H:%M:%S",
        "%d-%m-%Y %H:%M",
    ):
        try:
            return datetime.strptime(s, fmt).replace(tzinfo=VN_TZ)
        except ValueError:
            continue
    return _parse_iso_datetime(s)


def parse_vn_date(raw: Any) -> datetime | None:
    if not _is_non_empty(raw):
        return None
    s = str(raw).strip().split(" ")[0]
    for fmt in ("%d/%m/%Y", "%Y-%m-%d", "%d-%m-%Y"):
        try:
            return datetime.strptime(s, fmt).replace(tzinfo=VN_TZ)
        except ValueError:
            continue
    return None


def parse_red_slot_deadline(ngay_hen_do: str, mui_hen_do: str) -> datetime | None:
    """
    Tính hạn chót TH 1 theo GIỜ KẾT THÚC của Múi hẹn đỏ (VD: '14:00 - 16:00' -> 16:00).
    Hỗ trợ các dạng: '08:00 - 10:00', '14:00-16:00', '16:00', '22:00 - 24:00'.
    """
    base_date = parse_vn_date(ngay_hen_do)
    if base_date is None:
        return None
    times = re.findall(r"(\d{1,2})\s*[:hH]\s*(\d{2})", str(mui_hen_do or ""))
    if not times:
        return None
    hh_str, mm_str = times[-1]
    hh, mm = int(hh_str), int(mm_str)
    if hh == 24 and mm == 0:
        return (base_date + timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)
    if not (0 <= hh <= 23 and 0 <= mm <= 59):
        return None
    return base_date.replace(hour=hh, minute=mm, second=0, microsecond=0)


def format_duration_vi(minutes: int) -> str:
    m = max(0, int(round(minutes)))
    if m < 60:
        return f"{m}p"
    hours, rem = divmod(m, 60)
    if rem == 0:
        return f"{hours}h"
    return f"{hours}h{rem:02d}p"


def _find_member_by_name_in_group(name: str, members: list[dict[str, Any]]) -> tuple[dict[str, str] | None, int]:
    """Khớp Bậc 2–5 tương đương member-matcher.js."""
    if not name or not members:
        return None, 0
    target_norm = strip_accents(name)
    if not target_norm:
        return None, 0

    # Bậc 2: Khớp chính xác toàn bộ tên (bỏ dấu)
    for m in members:
        dn = strip_accents(m.get("displayName") or "")
        zn = strip_accents(m.get("zaloName") or "")
        if dn == target_norm or zn == target_norm:
            return {"uid": str(m.get("id") or ""), "displayName": m.get("displayName") or m.get("zaloName") or name}, 2

    words = [w for w in target_norm.split(" ") if w]
    if len(words) >= 2:
        last_two = " ".join(words[-2:])
        first_last = f"{words[0]} {words[-1]}"
        last_first = f"{words[-1]} {words[0]}"

        # Bậc 3: Khớp 2 chữ cuối
        by_last_two = []
        for m in members:
            dn = strip_accents(m.get("displayName") or "")
            zn = strip_accents(m.get("zaloName") or "")
            if dn == last_two or zn == last_two or dn.endswith(f" {last_two}"):
                by_last_two.append(m)
        if len(by_last_two) == 1:
            m0 = by_last_two[0]
            return {"uid": str(m0.get("id") or ""), "displayName": m0.get("displayName") or m0.get("zaloName") or name}, 3

        # Bậc 4: Khớp Họ + Tên hoặc Tên + Họ
        by_first_last = []
        for m in members:
            dn = strip_accents(m.get("displayName") or "")
            zn = strip_accents(m.get("zaloName") or "")
            if dn in (first_last, last_first) or zn in (first_last, last_first):
                by_first_last.append(m)
        if len(by_first_last) == 1:
            m0 = by_first_last[0]
            return {"uid": str(m0.get("id") or ""), "displayName": m0.get("displayName") or m0.get("zaloName") or name}, 4

    # Bậc 5: Khớp duy nhất tên gọi (chữ cuối)
    if words and len(words[-1]) >= 2:
        last_word = words[-1]
        by_last_word = []
        for m in members:
            dn_words = strip_accents(m.get("displayName") or "").split(" ")
            if dn_words and dn_words[-1] == last_word:
                by_last_word.append(m)
        if len(by_last_word) == 1:
            m0 = by_last_word[0]
            return {"uid": str(m0.get("id") or ""), "displayName": m0.get("displayName") or m0.get("zaloName") or name}, 5

    return None, 0


def _translate_legacy_uid(
    uid: str,
    members: list[dict[str, Any]],
    legacy_uid_names: dict[str, Any],
) -> dict[str, str] | None:
    if not uid or not members:
        return None
    legacy = legacy_uid_names.get(str(uid))
    if not isinstance(legacy, dict):
        return None
    for cand in (legacy.get("displayName"), legacy.get("zaloName")):
        if cand:
            found, _ = _find_member_by_name_in_group(str(cand), members)
            if found:
                return found
    return None


def _load_local_sheet_staff_maps() -> tuple[dict[str, str], dict[str, str]]:
    """Đọc fallback accountZaloMap & employeeNameMap từ runtime/zalo_alert/sheet-contracts.json."""
    path = os.path.join(_get_runtime_dir(), "sheet-contracts.json")
    if not os.path.isfile(path):
        return {}, {}
    try:
        with open(path, "r", encoding="utf-8") as f:
            raw = json.load(f)
        if not isinstance(raw, dict):
            return {}, {}
        acc_map = raw.get("accountZaloMap") if isinstance(raw.get("accountZaloMap"), dict) else {}
        emp_map = raw.get("employeeNameMap") if isinstance(raw.get("employeeNameMap"), dict) else {}
        return (
            {str(k).strip().lower(): str(v).strip() for k, v in acc_map.items() if str(k).strip() and str(v).strip()},
            {str(k).strip().lower(): str(v).strip() for k, v in emp_map.items() if str(k).strip() and str(v).strip()},
        )
    except Exception:
        return {}, {}


def _resolve_fallback_member(
    members: list[dict[str, Any]],
    legacy_uid_names: dict[str, Any],
    eff_fb_uid: str,
    eff_fb_name: str,
) -> tuple[str, str]:
    if eff_fb_uid:
        direct_fb = next((m for m in members if str(m.get("id") or "") == eff_fb_uid), None)
        if direct_fb:
            return str(direct_fb["id"]), direct_fb.get("displayName") or direct_fb.get("zaloName") or eff_fb_name
        translated_fb = _translate_legacy_uid(eff_fb_uid, members, legacy_uid_names)
        if translated_fb:
            return translated_fb["uid"], translated_fb["displayName"]

    fb_by_name, _ = _find_member_by_name_in_group(eff_fb_name, members)
    if fb_by_name:
        return fb_by_name["uid"], fb_by_name["displayName"]

    return (eff_fb_uid if re.fullmatch(r"\d{5,30}", eff_fb_uid) else ""), eff_fb_name


def resolve_staff_member(
    account_name: str,
    member_ctx: dict[str, Any],
    fallback_uid: str = "",
    fallback_name: str = "",
) -> dict[str, Any]:
    """
    Khớp nhân sự từ cột S (`Nhân sự` / Inside Account — TUYỆT ĐỐI không dùng cột `Tên đầy đủ` vì đó là Tên Khách Hàng):
    - Nếu cột S TRỐNG (chưa phân công): tag người dự phòng (mặc định @Phong Nguyễn).
    - Nếu cột S CÓ GIÁ TRỊ (đã phân công):
      1. Tra cột S trong Google Sheet (GID 1939803573: cột H KTV Chính -> cột V ID_ZALO),
         khớp trực tiếp UID hoặc dịch UID cũ qua legacy-uid-names sang UID thực của nhóm Zalo hiện tại.
      2. Tra cột S trong Employee Sheet (Inside Account -> Họ Tên NV), khớp qua ktv-map & 5 bậc tên trong nhóm.
      3. Thử khớp trực tiếp chuỗi cột S trong ktv-map / thành viên nhóm.
      4. Không khớp -> tag người dự phòng (@Phong Nguyễn hoặc quản lý chi nhánh chọn).
    """
    members: list[dict[str, Any]] = member_ctx.get("members") or []
    manual_map: dict[str, str] = member_ctx.get("manualMap") or {}
    legacy_uid_names: dict[str, Any] = member_ctx.get("legacyUidNames") or {}

    account_zalo_map_raw = member_ctx.get("accountZaloMap")
    employee_name_map_raw = member_ctx.get("employeeNameMap")
    if account_zalo_map_raw is None or employee_name_map_raw is None:
        local_acc, local_emp = _load_local_sheet_staff_maps()
        account_zalo_map = (
            {str(k).strip().lower(): str(v).strip() for k, v in account_zalo_map_raw.items()}
            if isinstance(account_zalo_map_raw, dict)
            else local_acc
        )
        employee_name_map = (
            {str(k).strip().lower(): str(v).strip() for k, v in employee_name_map_raw.items()}
            if isinstance(employee_name_map_raw, dict)
            else local_emp
        )
    else:
        account_zalo_map = {str(k).strip().lower(): str(v).strip() for k, v in account_zalo_map_raw.items()}
        employee_name_map = {str(k).strip().lower(): str(v).strip() for k, v in employee_name_map_raw.items()}

    eff_fb_uid = str(fallback_uid or member_ctx.get("fallbackUid") or "").strip()
    eff_fb_name = str(fallback_name or member_ctx.get("fallbackName") or "Phong Nguyễn").strip() or "Phong Nguyễn"

    # TH chưa phân công (cột S trống) -> tag thẳng người dự phòng (@Phong Nguyễn)
    if not _is_non_empty(account_name):
        fb_uid_res, fb_name_res = _resolve_fallback_member(members, legacy_uid_names, eff_fb_uid, eff_fb_name)
        return {
            "uid": fb_uid_res,
            "displayName": fb_name_res,
            "matchedInGroup": False,
            "isFallback": True,
            "isUnassigned": True,
            "matchTier": 0,
            "matchSource": "unassigned_fallback",
            "staffDisplayName": "",
        }

    acc_raw = str(account_name).strip()
    acc_key = acc_raw.lower()
    emp_full_name = employee_name_map.get(acc_key, "").strip()
    staff_display = emp_full_name or acc_raw

    # BƯỚC 1 (Ưu tiên cao nhất): Đối chiếu cột S với Google Sheet GID 1939803573 (cột H -> cột V ID_ZALO)
    sheet_uid = account_zalo_map.get(acc_key, "").strip()
    if sheet_uid:
        direct = next((m for m in members if str(m.get("id") or "") == sheet_uid), None)
        if direct:
            return {
                "uid": str(direct["id"]),
                "displayName": direct.get("displayName") or direct.get("zaloName") or staff_display,
                "matchedInGroup": True,
                "isFallback": False,
                "isUnassigned": False,
                "matchTier": 1,
                "matchSource": "sheet_uid",
                "staffDisplayName": staff_display,
            }
        translated = _translate_legacy_uid(sheet_uid, members, legacy_uid_names)
        if translated:
            return {
                "uid": translated["uid"],
                "displayName": translated["displayName"],
                "matchedInGroup": True,
                "isFallback": False,
                "isUnassigned": False,
                "matchTier": 1,
                "matchSource": "sheet_uid_translated",
                "staffDisplayName": staff_display,
            }
        if not members:
            return {
                "uid": sheet_uid,
                "displayName": staff_display,
                "matchedInGroup": False,
                "isFallback": False,
                "isUnassigned": False,
                "matchTier": 1,
                "matchSource": "sheet_uid_raw",
                "staffDisplayName": staff_display,
            }

    # BƯỚC 2: Đối chiếu Họ Tên NV (từ Employee Sheet) & Account trong ktv-map.json + 5 bậc tên trong nhóm
    candidates = []
    if emp_full_name:
        candidates.append(emp_full_name)
    candidates.append(acc_raw)

    for cand in candidates:
        cand_norm = strip_accents(cand)
        for map_key, uid in manual_map.items():
            if strip_accents(map_key) == cand_norm and uid:
                uid_str = str(uid).strip()
                direct = next((m for m in members if str(m.get("id") or "") == uid_str), None)
                if direct:
                    return {
                        "uid": str(direct["id"]),
                        "displayName": direct.get("displayName") or direct.get("zaloName") or cand,
                        "matchedInGroup": True,
                        "isFallback": False,
                        "isUnassigned": False,
                        "matchTier": 1,
                        "matchSource": "ktv_map",
                        "staffDisplayName": staff_display,
                    }
                translated = _translate_legacy_uid(uid_str, members, legacy_uid_names)
                if translated:
                    return {
                        "uid": translated["uid"],
                        "displayName": translated["displayName"],
                        "matchedInGroup": True,
                        "isFallback": False,
                        "isUnassigned": False,
                        "matchTier": 1,
                        "matchSource": "ktv_map_translated",
                        "staffDisplayName": staff_display,
                    }

    for cand in candidates:
        found, tier = _find_member_by_name_in_group(cand, members)
        if found:
            return {
                "uid": found["uid"],
                "displayName": found["displayName"],
                "matchedInGroup": True,
                "isFallback": False,
                "isUnassigned": False,
                "matchTier": tier,
                "matchSource": "sheet_emp_name" if cand == emp_full_name else "group_name_match",
                "staffDisplayName": staff_display,
            }

    # BƯỚC 3: Đã phân công nhưng nhân sự không thuộc nhóm Zalo này -> fallback người dự phòng
    fb_uid_res, fb_name_res = _resolve_fallback_member(members, legacy_uid_names, eff_fb_uid, eff_fb_name)
    return {
        "uid": fb_uid_res,
        "displayName": fb_name_res,
        "matchedInGroup": False,
        "isFallback": True,
        "isUnassigned": False,
        "matchTier": 0,
        "matchSource": "fallback",
        "staffDisplayName": staff_display,
    }


# ─────────────────────────────────────────────────────────────────────────────
#  PHÂN LOẠI CA TỒN (TH1 / TH2 / TH3 / IGNORED) & CHỐNG NHẮC TRÙNG
# ─────────────────────────────────────────────────────────────────────────────
def extract_ton_fields(record: dict[str, Any]) -> dict[str, str]:
    d = record.get("data") if isinstance(record.get("data"), dict) else record
    if not isinstance(d, dict):
        d = {}

    so_hd = ""
    for k in ("Số HĐ", "Số HD", "SỐ HĐ", "so_hd", "F"):
        if _is_non_empty(d.get(k)):
            so_hd = str(d[k]).strip()
            break
    if not so_hd and _is_non_empty(record.get("so_hd")):
        so_hd = str(record["so_hd"]).strip()

    chi_nhanh = ""
    for k in ("chi_nhanh", "Chi nhánh", "Chi Nhánh"):
        if _is_non_empty(d.get(k)):
            chi_nhanh = str(d[k]).strip()
            break

    doi_tac = ""
    for k in ("Đói tác", "Đối tác", "doi_tac"):
        if _is_non_empty(d.get(k)):
            doi_tac = str(d[k]).strip()
            break

    nhan_su = ""
    for k in ("Nhân sự", "Nhân viên", "nhan_vien"):
        if _is_non_empty(d.get(k)):
            nhan_su = str(d[k]).strip()
            break
    if not nhan_su and _is_non_empty(record.get("nhan_vien")):
        nhan_su = str(record["nhan_vien"]).strip()

    ten_day_du = str(d.get("Tên đầy đủ") or "").strip() if _is_non_empty(d.get("Tên đầy đủ")) else ""

    so_lan_hen = ""
    for k in ("Số lần hẹn", "Số Lần Hẹn", "so_lan_hen", "So lan hen", "O"):
        if _is_non_empty(d.get(k)):
            so_lan_hen = str(d[k]).strip()
            break

    return {
        "so_hd": so_hd,
        "chi_nhanh": chi_nhanh,
        "doi_tac": doi_tac,
        "block": str(d.get("Block") or "").strip() if _is_non_empty(d.get("Block")) else "",
        "nhan_su": nhan_su,
        "ten_day_du": ten_day_du,
        "ngay_hen_xanh": str(d.get("Ngày hẹn Xanh") or "").strip() if _is_non_empty(d.get("Ngày hẹn Xanh")) else "",
        "mui_hen_xanh": str(d.get("Múi hẹn xanh") or "").strip() if _is_non_empty(d.get("Múi hẹn xanh")) else "",
        "ngay_hen_do": str(d.get("Ngày hẹn đỏ") or "").strip() if _is_non_empty(d.get("Ngày hẹn đỏ")) else "",
        "mui_hen_do": str(d.get("Múi hẹn đỏ") or "").strip() if _is_non_empty(d.get("Múi hẹn đỏ")) else "",
        "so_lan_hen": so_lan_hen,
        "tg_tao": str(d.get("Thời gian tạo") or "").strip() if _is_non_empty(d.get("Thời gian tạo")) else "",
        "nguon_tao": str(d.get("Nguồn tạo") or "").strip() if _is_non_empty(d.get("Nguồn tạo")) else "",
        "do_uu_tien": str(d.get("Độ Ưu Tiên") or "").strip() if _is_non_empty(d.get("Độ Ưu Tiên")) else "",
        "kh_giuc": str(d.get("KH Giục Tiến Độ") or "").strip() if _is_non_empty(d.get("KH Giục Tiến Độ")) else "",
        "ton_gio": str(d.get("Tồn giờ") or "").strip() if _is_non_empty(d.get("Tồn giờ")) else "",
        "created_at": str(record.get("created_at") or "").strip(),
    }


def classify_ton_row(
    record: dict[str, Any],
    now_dt: datetime,
    cfg: dict[str, Any],
) -> dict[str, Any]:
    """
    Phân loại 1 dòng ton_bao_tri thành TH1 / TH2 / TH3 / IGNORED theo đúng quy tắc đã chốt:
    - TH1: Có Ngày hẹn đỏ + Múi hẹn đỏ (gộp cả 4 cột đầy đủ và TH4b trống Hẹn Xanh).
           Tính theo GIỜ KẾT THÚC của Múi hẹn đỏ.
    - TH2: Trống cả 4 cột hẹn -> cảnh báo ngay, SLA 120 phút từ Thời gian tạo.
    - TH3: Chỉ có Hẹn Xanh, trống Hẹn Đỏ, Nguồn tạo thuộc 3 nguồn đặc biệt -> SLA 120 phút từ Thời gian tạo.
    - IGNORED (TH4a): Các ca còn lại -> bỏ qua, không nhắc.
    """
    f = extract_ton_fields(record)
    has_nx = bool(f["ngay_hen_xanh"])
    has_mx = bool(f["mui_hen_xanh"])
    has_nd = bool(f["ngay_hen_do"])
    has_md = bool(f["mui_hen_do"])

    branch_key = strip_accents(f["chi_nhanh"] or cfg.get("branch") or "SG01")
    case_key = f"{branch_key}|{f['so_hd'].upper()}|{f['tg_tao']}"

    base: dict[str, Any] = {
        **f,
        "case_key": case_key,
        "case_type": "IGNORED",
        "stage": "ignored",
        "status_label": "Bỏ qua (không thuộc điều kiện nhắc)",
        "deadline_iso": None,
        "deadline_display": "",
        "remaining_minutes": None,
        "overdue_minutes": None,
        "age_minutes": None,
        "alert_eligible": False,
        "is_th4b_merged": False,
    }

    # TH 1: Cứ có Ngày hẹn đỏ + Múi hẹn đỏ (bao gồm cả TH4b trống Hẹn Xanh)
    if has_nd and has_md:
        base["case_type"] = "TH1"
        base["is_th4b_merged"] = not (has_nx and has_mx)
        deadline_dt = parse_red_slot_deadline(f["ngay_hen_do"], f["mui_hen_do"])
        warn_win = int(cfg.get("th1_warn_minutes", 60))
        if deadline_dt is not None:
            diff_min = round((deadline_dt - now_dt).total_seconds() / 60)
            base["deadline_iso"] = deadline_dt.isoformat()
            base["deadline_display"] = f"{f['ngay_hen_do']} ({f['mui_hen_do']})"
            if diff_min <= 0:
                ov = abs(diff_min)
                base["stage"] = "overdue"
                base["overdue_minutes"] = ov
                base["remaining_minutes"] = 0
                base["status_label"] = f"Quá hẹn đỏ {format_duration_vi(ov)}"
                base["alert_eligible"] = bool(cfg.get("th1_enabled", True))
            elif diff_min <= warn_win:
                base["stage"] = "warn"
                base["remaining_minutes"] = diff_min
                base["overdue_minutes"] = 0
                base["status_label"] = f"Sắp đến hạn đỏ (còn {format_duration_vi(diff_min)})"
                base["alert_eligible"] = bool(cfg.get("th1_enabled", True))
            else:
                base["stage"] = "upcoming"
                base["remaining_minutes"] = diff_min
                base["overdue_minutes"] = 0
                base["status_label"] = f"Chưa tới khung nhắc (còn {format_duration_vi(diff_min)})"
                base["alert_eligible"] = False
        else:
            base["stage"] = "warn"
            base["deadline_display"] = f"{f['ngay_hen_do']} ({f['mui_hen_do']})"
            base["status_label"] = "Có Hẹn Đỏ (cần kiểm tra mốc giờ)"
            base["alert_eligible"] = bool(cfg.get("th1_enabled", True))
        return base

    # TH 2: Trống cả 4 cột hẹn
    if not has_nx and not has_mx and not has_nd and not has_md:
        base["case_type"] = "TH2"
        _apply_sla_120(base, f["tg_tao"], now_dt, cfg, enabled=bool(cfg.get("th2_enabled", True)))
        return base

    # TH 3: Có Hẹn Xanh + trống Hẹn Đỏ + Nguồn tạo thuộc 3 nguồn đặc biệt
    # Điều kiện bổ sung (cột O - Số lần hẹn): chỉ nhắc khi Số lần hẹn = 0 hoặc = 1; nếu > 1 thì bỏ qua.
    if has_nx and has_mx and not has_nd and not has_md and is_th3_source(f["nguon_tao"]):
        lan_hen = parse_so_lan_hen(f.get("so_lan_hen"))
        if lan_hen in (0, 1):
            base["case_type"] = "TH3"
            _apply_sla_120(base, f["tg_tao"], now_dt, cfg, enabled=bool(cfg.get("th3_enabled", True)))
        elif lan_hen is not None:
            base["status_label"] = f"Bỏ qua TH3 (Số lần hẹn = {lan_hen} > 1)"
        else:
            base["status_label"] = f"Bỏ qua TH3 (Số lần hẹn không hợp lệ: {f.get('so_lan_hen')})"
        return base

    return base


def _apply_sla_120(
    item: dict[str, Any],
    tg_tao_str: str,
    now_dt: datetime,
    cfg: dict[str, Any],
    enabled: bool,
) -> None:
    sla_min = int(cfg.get("sla_minutes", 120))
    warn_rem = int(cfg.get("sla_warn_remaining_minutes", 30))
    created_dt = parse_vn_datetime(tg_tao_str)

    if created_dt is None:
        item["stage"] = "warn"
        item["status_label"] = "Chưa đọc được Thời gian tạo — cần kiểm tra ngay"
        item["alert_eligible"] = enabled
        return

    deadline_dt = created_dt + timedelta(minutes=sla_min)
    age_min = max(0, round((now_dt - created_dt).total_seconds() / 60))
    rem_min = round((deadline_dt - now_dt).total_seconds() / 60)

    item["age_minutes"] = age_min
    item["deadline_iso"] = deadline_dt.isoformat()
    item["deadline_display"] = deadline_dt.strftime("%H:%M %d/%m")
    item["alert_eligible"] = enabled

    if rem_min <= 0:
        ov = abs(rem_min)
        item["stage"] = "overdue"
        item["remaining_minutes"] = 0
        item["overdue_minutes"] = ov
        item["status_label"] = f"QUÁ HẸN {format_duration_vi(ov)} (hạn {deadline_dt.strftime('%H:%M')})"
    elif rem_min <= warn_rem:
        item["stage"] = "warn"
        item["remaining_minutes"] = rem_min
        item["overdue_minutes"] = 0
        item["status_label"] = f"ĐÚNG HẸN — Sắp quá hẹn, còn {format_duration_vi(rem_min)} (hạn {deadline_dt.strftime('%H:%M')})"
    else:
        item["stage"] = "on_time"
        item["remaining_minutes"] = rem_min
        item["overdue_minutes"] = 0
        item["status_label"] = f"ĐÚNG HẸN — Còn {format_duration_vi(rem_min)} quá hẹn (hạn {deadline_dt.strftime('%H:%M')})"


_STAGE_RANK = {"upcoming": 0, "on_time": 1, "warn": 2, "overdue": 3}


def evaluate_dedup_decision(
    case: dict[str, Any],
    state_entry: dict[str, Any] | None,
    now_dt: datetime,
    cfg: dict[str, Any],
    ignore_dedup: bool = False,
) -> tuple[bool, str]:
    """
    Quyết định 1 ca đủ điều kiện có nên phát tin ở lượt này không (chống spam theo mốc).
    Trả về (should_send, reason).
    """
    if not case.get("alert_eligible"):
        return False, "not_eligible"

    if ignore_dedup:
        return True, "preview_all"

    stage = str(case.get("stage") or "")
    if not state_entry:
        return True, f"new_{stage}"

    prev_stage = str(state_entry.get("stage") or "")
    prev_rank = _STAGE_RANK.get(prev_stage, -1)
    curr_rank = _STAGE_RANK.get(stage, 0)

    # Leo thang mức độ (on_time -> warn -> overdue) luôn nhắc ngay
    if curr_rank > prev_rank:
        return True, f"escalated_{stage}"

    # Nếu đang quá hẹn: chỉ nhắc lại sau chu kỳ overdue_repeat_minutes
    if stage == "overdue":
        repeat_min = int(cfg.get("overdue_repeat_minutes", 60))
        last_sent = _parse_iso_datetime(str(state_entry.get("last_sent_at") or ""))
        if last_sent is None:
            return True, "repeat_overdue"
        elapsed = (now_dt - last_sent).total_seconds() / 60
        if elapsed >= repeat_min:
            return True, "repeat_overdue"
        return False, f"cooldown_overdue_{max(1, round(repeat_min - elapsed))}p"

    return False, f"already_notified_{prev_stage}"


# ─────────────────────────────────────────────────────────────────────────────
#  TẠO NỘI DUNG TIN NHẮN ZALO CHUẨN UTF-16 (TH1 GOM, TH2 RIÊNG, TH3 GOM)
# ─────────────────────────────────────────────────────────────────────────────
class _ZaloMessageBuilder:
    def __init__(self) -> None:
        self._parts: list[str] = []
        self._utf16_pos = 0
        self.styles: list[dict[str, Any]] = []
        self.mentions: list[dict[str, Any]] = []

    def append(self, text: str, style_list: tuple[str, ...] | list[str] = ()) -> None:
        if not text:
            return
        start = self._utf16_pos
        ulen = utf16_len(text)
        self._parts.append(text)
        self._utf16_pos += ulen
        for st in style_list:
            if ulen > 0:
                self.styles.append({"start": start, "len": ulen, "st": st})

    def add_mention(self, uid: str, label: str) -> None:
        clean_label = str(label or "KTV").strip() or "KTV"
        mention_text = f"@{clean_label}"
        pos = self._utf16_pos
        ulen = utf16_len(mention_text)
        self.append(mention_text, (STYLE_BOLD,))
        uid_str = str(uid or "").strip()
        if uid_str == "-1" or re.fullmatch(r"\d{5,30}", uid_str):
            self.mentions.append({"pos": pos, "uid": uid_str, "len": ulen})

    def build_text(self) -> str:
        return "".join(self._parts)


def _chunk_list(items: list[Any], chunk_size: int) -> list[list[Any]]:
    size = max(1, int(chunk_size))
    return [items[i : i + size] for i in range(0, len(items), size)]


def _short_date_hm(tg_tao: str) -> str:
    dt = parse_vn_datetime(tg_tao)
    if dt:
        return dt.strftime("%H:%M %d/%m")
    return tg_tao


def _short_day_month(ngay_str: str) -> str:
    dt = parse_vn_date(ngay_str)
    if dt:
        return dt.strftime("%d/%m")
    return ngay_str


def build_ton_alert_messages(
    due_cases: list[dict[str, Any]],
    now_dt: datetime,
    cfg: dict[str, Any],
    target_group_name: str = "",
) -> list[dict[str, Any]]:
    """
    Đóng gói danh sách ca cần báo thành các tin nhắn Zalo hoàn chỉnh:
    - TH2: mỗi hợp đồng 1 tin nhắn cảnh báo ngay.
    - TH1: gom thành tin tổng hợp (chia mỗi max_cases_per_message ca).
    - TH3: gom thành tin tổng hợp (chia mỗi max_cases_per_message ca).
    """
    messages: list[dict[str, Any]] = []
    branch_label = str(cfg.get("branch") or "SG01").strip()
    max_per_msg = int(cfg.get("max_cases_per_message", 15))
    time_hm = now_dt.strftime("%H:%M")
    day_dm = now_dt.strftime("%d/%m")
    now_iso = now_dt.isoformat()

    # 1) TH 2 — Cảnh báo ngay từng ca (ưu tiên gửi trước)
    th2_cases = sorted(
        [c for c in due_cases if c.get("case_type") == "TH2"],
        key=lambda x: (0 if x.get("stage") == "overdue" else 1, x.get("remaining_minutes") if x.get("remaining_minutes") is not None else 9999),
    )
    for c in th2_cases:
        b = _ZaloMessageBuilder()
        is_overdue = c.get("stage") == "overdue"
        is_warn = c.get("stage") == "warn"
        urgency = 2 if is_overdue else 1

        if is_overdue:
            b.append(
                f"🚨 [TỒN BẢO TRÌ | CHƯA CÓ LỊCH HẸN — QUÁ HẸN] {branch_label} · {time_hm}\n",
                (STYLE_BOLD, STYLE_RED),
            )
        else:
            b.append(
                f"⚠️ [TỒN BẢO TRÌ | CHƯA CÓ LỊCH HẸN] {branch_label} · Phát hiện lúc {time_hm}\n",
                (STYLE_BOLD, STYLE_ORANGE),
            )

        b.append("📄 Hợp đồng: ")
        b.append(c["so_hd"], (STYLE_BOLD,))
        if c.get("block"):
            b.append(f" · Block: {c['block']}")
        b.append("\n")

        if c.get("tg_tao"):
            b.append(f"🕒 Thời gian tạo: {c['tg_tao']}\n")

        b.append("⏳ Trạng thái: ")
        if is_overdue:
            b.append(c["status_label"], (STYLE_BOLD, STYLE_RED))
        elif is_warn:
            b.append(c["status_label"], (STYLE_BOLD, STYLE_ORANGE))
        else:
            b.append(c["status_label"], (STYLE_BOLD, STYLE_GREEN))
        b.append("\n")

        if c.get("nguon_tao"):
            b.append(f"📌 Nguồn tạo: {c['nguon_tao']}\n")

        staff_name = c.get("staff_display_name") or c.get("nhan_su") or ""
        mention = c.get("mention") or {}
        if c.get("is_unassigned"):
            b.append("👤 Nhân sự: Chưa phân công (cột S trống) → báo quản lý phân công\n")
        elif staff_name and mention.get("isFallback"):
            b.append(f"👤 Nhân sự trên phiếu: {staff_name} (chưa khớp nhóm → báo quản lý)\n")

        if is_overdue:
            prefix, suffix_tpl = _pick_positive_reminder("th2_overdue", _TH2_OVERDUE_VARIANTS)
            b.append(prefix)
            b.add_mention(mention.get("uid", ""), mention.get("displayName", "Phong Nguyễn"))
            b.append(suffix_tpl)
        else:
            dl_short = c.get("deadline_display", "").split(" ")[0]
            suffix = f" trước {dl_short}" if dl_short else ""
            prefix, suffix_tpl = _pick_positive_reminder("th2_upcoming", _TH2_UPCOMING_VARIANTS)
            b.append(prefix)
            b.add_mention(mention.get("uid", ""), mention.get("displayName", "Phong Nguyễn"))
            b.append(suffix_tpl.format(suffix=suffix))

        messages.append({
            "mailType": "ton_bao_tri",
            "caseType": "TH2",
            "ruleName": "TH2 - Chưa có lịch hẹn (SLA 120p)",
            "targetGroupName": target_group_name,
            "date": now_iso,
            "msg": b.build_text(),
            "styles": b.styles,
            "mentions": b.mentions,
            "urgency": urgency,
            "hasAtAll": False,
            "caseCount": 1,
            "caseKeys": [c["case_key"]],
            "caseStages": {c["case_key"]: c["stage"]},
        })

    # 2) TH 1 — Gom theo đợt Hẹn Đỏ
    th1_cases = sorted(
        [c for c in due_cases if c.get("case_type") == "TH1"],
        key=lambda x: (
            0 if x.get("stage") == "overdue" else 1,
            -(x.get("overdue_minutes") or 0),
            x.get("remaining_minutes") if x.get("remaining_minutes") is not None else 9999,
        ),
    )
    th1_chunks = _chunk_list(th1_cases, max_per_msg)
    for part_idx, chunk in enumerate(th1_chunks):
        b = _ZaloMessageBuilder()
        overdue_list = [x for x in chunk if x.get("stage") == "overdue"]
        warn_list = [x for x in chunk if x.get("stage") != "overdue"]
        has_overdue = len(overdue_list) > 0
        part_tag = f" ({part_idx + 1}/{len(th1_chunks)})" if len(th1_chunks) > 1 else ""

        b.append(
            f"🔴 [TỒN BẢO TRÌ | Ca 2 Móc Hẹn Xanh - Đỏ. Xanh System Xử Lý 120P Từ Khi Lên] {branch_label} · Đợt {time_hm} ({day_dm}){part_tag}\n",
            (STYLE_BOLD, STYLE_RED if has_overdue else STYLE_ORANGE),
        )
        b.append(f"📊 Có {len(chunk)} ca cần bám sát:\n")

        seq = 0
        if overdue_list:
            b.append(f"\n🚨 QUÁ HẸN ĐỎ ({len(overdue_list)} ca)\n", (STYLE_BOLD, STYLE_RED))
            for c in overdue_list:
                seq += 1
                m = c.get("mention") or {}
                b.append(f"{seq}. ")
                b.append(c["so_hd"], (STYLE_BOLD,))
                b.append(
                    f" — Hẹn đỏ: {_short_day_month(c['ngay_hen_do'])} ({c['mui_hen_do']}) · Quá {format_duration_vi(c.get('overdue_minutes') or 0)} | "
                )
                b.add_mention(m.get("uid", ""), m.get("displayName", "Phong Nguyễn"))
                if c.get("is_unassigned"):
                    b.append(" [chưa phân công]")
                elif m.get("isFallback") and (c.get("staff_display_name") or c.get("nhan_su")):
                    b.append(f" [{c.get('staff_display_name') or c.get('nhan_su')}]")
                b.append("\n")

        if warn_list:
            b.append(f"\n⚠️ SẮP ĐẾN HẠN ĐỎ ({len(warn_list)} ca)\n", (STYLE_BOLD, STYLE_ORANGE))
            for c in warn_list:
                seq += 1
                m = c.get("mention") or {}
                rem_txt = (
                    f"Còn {format_duration_vi(c['remaining_minutes'])}"
                    if c.get("remaining_minutes") is not None
                    else "Cần kiểm tra"
                )
                b.append(f"{seq}. ")
                b.append(c["so_hd"], (STYLE_BOLD,))
                b.append(
                    f" — Hẹn đỏ: {_short_day_month(c['ngay_hen_do'])} ({c['mui_hen_do']}) · {rem_txt} | "
                )
                b.add_mention(m.get("uid", ""), m.get("displayName", "Phong Nguyễn"))
                if c.get("is_unassigned"):
                    b.append(" [chưa phân công]")
                elif m.get("isFallback") and (c.get("staff_display_name") or c.get("nhan_su")):
                    b.append(f" [{c.get('staff_display_name') or c.get('nhan_su')}]")
                b.append("\n")

        b.append(_pick_positive_reminder("th1", _TH1_VARIANTS))

        messages.append({
            "mailType": "ton_bao_tri",
            "caseType": "TH1",
            "ruleName": f"TH1 - Ca 2 Móc Hẹn Xanh - Đỏ{part_tag}",
            "targetGroupName": target_group_name,
            "date": now_iso,
            "msg": b.build_text(),
            "styles": b.styles,
            "mentions": b.mentions,
            "urgency": 2 if has_overdue else 1,
            "hasAtAll": False,
            "caseCount": len(chunk),
            "caseKeys": [c["case_key"] for c in chunk],
            "caseStages": {c["case_key"]: c["stage"] for c in chunk},
        })

    # 3) TH 3 — Gom theo đợt SLA 120p (Hẹn Xanh + 3 nguồn đặc biệt)
    th3_cases = sorted(
        [c for c in due_cases if c.get("case_type") == "TH3"],
        key=lambda x: (
            0 if x.get("stage") == "overdue" else (1 if x.get("stage") == "warn" else 2),
            -(x.get("overdue_minutes") or 0),
            x.get("remaining_minutes") if x.get("remaining_minutes") is not None else 9999,
        ),
    )
    th3_chunks = _chunk_list(th3_cases, max_per_msg)
    for part_idx, chunk in enumerate(th3_chunks):
        b = _ZaloMessageBuilder()
        overdue_list = [x for x in chunk if x.get("stage") == "overdue"]
        warn_list = [x for x in chunk if x.get("stage") == "warn"]
        ontime_list = [x for x in chunk if x.get("stage") == "on_time"]
        has_overdue = len(overdue_list) > 0
        part_tag = f" ({part_idx + 1}/{len(th3_chunks)})" if len(th3_chunks) > 1 else ""

        b.append(
            f"⚠️ [TỒN BẢO TRÌ | Hẹn Xanh System Nguồn HIFPT/CPE/ Auto Nhánh 2 Xử Lý Trong 120P Từ Khi Lên] {branch_label} · Đợt {time_hm} ({day_dm}){part_tag}\n",
            (STYLE_BOLD, STYLE_RED if has_overdue else STYLE_ORANGE),
        )
        b.append(f"📊 Có {len(chunk)} ca cần bám sát trong hạn 120P:\n")

        seq = 0
        if overdue_list:
            b.append(f"\n🚨 QUÁ HẸN 120P ({len(overdue_list)} ca)\n", (STYLE_BOLD, STYLE_RED))
            for c in overdue_list:
                seq += 1
                m = c.get("mention") or {}
                b.append(f"{seq}. ")
                b.append(c["so_hd"], (STYLE_BOLD,))
                b.append(
                    f" | Tạo: {_short_date_hm(c['tg_tao'])} · Quá {format_duration_vi(c.get('overdue_minutes') or 0)} | {c['nguon_tao']} | "
                )
                b.add_mention(m.get("uid", ""), m.get("displayName", "Phong Nguyễn"))
                if c.get("is_unassigned"):
                    b.append(" [chưa phân công]")
                elif m.get("isFallback") and (c.get("staff_display_name") or c.get("nhan_su")):
                    b.append(f" [{c.get('staff_display_name') or c.get('nhan_su')}]")
                b.append("\n")

        if warn_list:
            b.append(
                f"\n⚠️ SẮP QUÁ HẸN (<= {cfg.get('sla_warn_remaining_minutes', 30)}P) ({len(warn_list)} ca)\n",
                (STYLE_BOLD, STYLE_ORANGE),
            )
            for c in warn_list:
                seq += 1
                m = c.get("mention") or {}
                dl_hm = c.get("deadline_display", "").split(" ")[0]
                b.append(f"{seq}. ")
                b.append(c["so_hd"], (STYLE_BOLD,))
                b.append(
                    f" | Tạo: {_short_date_hm(c['tg_tao'])} · Còn {format_duration_vi(c.get('remaining_minutes') or 0)} (hạn {dl_hm}) | {c['nguon_tao']} | "
                )
                b.add_mention(m.get("uid", ""), m.get("displayName", "Phong Nguyễn"))
                if c.get("is_unassigned"):
                    b.append(" [chưa phân công]")
                elif m.get("isFallback") and (c.get("staff_display_name") or c.get("nhan_su")):
                    b.append(f" [{c.get('staff_display_name') or c.get('nhan_su')}]")
                b.append("\n")

        if ontime_list:
            b.append(f"\n🟢 ĐÚNG HẸN (< 120P) ({len(ontime_list)} ca)\n", (STYLE_BOLD, STYLE_GREEN))
            for c in ontime_list:
                seq += 1
                m = c.get("mention") or {}
                dl_hm = c.get("deadline_display", "").split(" ")[0]
                b.append(f"{seq}. ")
                b.append(c["so_hd"], (STYLE_BOLD,))
                b.append(
                    f" | Tạo: {_short_date_hm(c['tg_tao'])} · Còn {format_duration_vi(c.get('remaining_minutes') or 0)} (hạn {dl_hm}) | {c['nguon_tao']} | "
                )
                b.add_mention(m.get("uid", ""), m.get("displayName", "Phong Nguyễn"))
                if c.get("is_unassigned"):
                    b.append(" [chưa phân công]")
                elif m.get("isFallback") and (c.get("staff_display_name") or c.get("nhan_su")):
                    b.append(f" [{c.get('staff_display_name') or c.get('nhan_su')}]")
                b.append("\n")

        b.append(_pick_positive_reminder("th3", _TH3_VARIANTS))

        messages.append({
            "mailType": "ton_bao_tri",
            "caseType": "TH3",
            "ruleName": f"TH3 - Hẹn Xanh System Nguồn HIFPT/CPE/Auto Nhánh 2 (120P){part_tag}",
            "targetGroupName": target_group_name,
            "date": now_iso,
            "msg": b.build_text(),
            "styles": b.styles,
            "mentions": b.mentions,
            "urgency": 2 if has_overdue else 1,
            "hasAtAll": False,
            "caseCount": len(chunk),
            "caseKeys": [c["case_key"] for c in chunk],
            "caseStages": {c["case_key"]: c["stage"] for c in chunk},
        })

    return messages


# ─────────────────────────────────────────────────────────────────────────────
#  TRUY VẤN TÙY CHỌN LỌC ĐỘNG & ĐÁNH GIÁ TOÀN BỘ CA TỒN
# ─────────────────────────────────────────────────────────────────────────────
def get_ton_filter_options(
    selected_branch: str | None = None,
    all_rows_override: list[dict[str, Any]] | None = None,
    now_dt: datetime | None = None,
) -> dict[str, Any]:
    """
    Trả về danh sách Chi nhánh động (kèm số dòng & độ tươi dữ liệu),
    cùng danh sách Đối tác & Block thuộc chi nhánh đang chọn.
    """
    now = now_dt or datetime.now(VN_TZ)
    cfg = load_ton_config()
    stale_threshold = int(cfg.get("stale_data_minutes", 120))
    target_branch = str(selected_branch or cfg.get("branch") or "SG01").strip() or "SG01"

    rows = (
        all_rows_override
        if all_rows_override is not None
        else supabase_db.fetch_all_records("ton_bao_tri", limit=20000)
    )

    branch_stats: dict[str, dict[str, Any]] = {}
    legacy_empty_count = 0

    for b in branch_manager.load_branches():
        bn = str(b or "").strip()
        if bn and bn not in branch_stats:
            branch_stats[bn] = {"name": bn, "count": 0, "latest_dt": None}

    partners_map: dict[str, int] = {}
    blocks_map: dict[str, int] = {}

    for r in rows:
        f = extract_ton_fields(r)
        cn = f["chi_nhanh"]
        if not cn:
            legacy_empty_count += 1
            continue
        entry = branch_stats.setdefault(cn, {"name": cn, "count": 0, "latest_dt": None})
        entry["count"] += 1
        dt = _parse_iso_datetime(f["created_at"])
        if dt and (entry["latest_dt"] is None or dt > entry["latest_dt"]):
            entry["latest_dt"] = dt

        if _branches_match(cn, target_branch):
            if f["doi_tac"]:
                partners_map[f["doi_tac"]] = partners_map.get(f["doi_tac"], 0) + 1
            if f["block"]:
                blocks_map[f["block"]] = blocks_map.get(f["block"], 0) + 1

    branches_out = []
    for entry in sorted(branch_stats.values(), key=lambda x: (-x["count"], x["name"])):
        ldt = entry["latest_dt"]
        age_min = round((now - ldt).total_seconds() / 60) if ldt else None
        branches_out.append({
            "name": entry["name"],
            "count": entry["count"],
            "latestUpdatedAt": ldt.isoformat() if ldt else None,
            "ageMinutes": age_min,
            "isStale": bool(age_min is not None and age_min > stale_threshold),
        })

    return {
        "selectedBranch": target_branch,
        "legacyEmptyBranchCount": legacy_empty_count,
        "branches": branches_out,
        "partners": [{"name": k, "count": v} for k, v in sorted(partners_map.items(), key=lambda x: (-x[1], x[0]))],
        "blocks": [{"name": k, "count": v} for k, v in sorted(blocks_map.items(), key=lambda x: (-x[1], x[0]))],
    }


def _branches_match(a: str, b: str) -> bool:
    sa = str(a or "").strip()
    sb = str(b or "").strip()
    if not sa or not sb:
        return False
    if branch_manager.is_sg01_branch(sa) and branch_manager.is_sg01_branch(sb):
        return True
    return strip_accents(sa) == strip_accents(sb)


def evaluate_ton_alerts(
    cfg_override: dict[str, Any] | None = None,
    member_ctx: dict[str, Any] | None = None,
    rows_override: list[dict[str, Any]] | None = None,
    tk_rows_override: list[dict[str, Any]] | None = None,
    state_override: dict[str, dict[str, Any]] | None = None,
    now_dt: datetime | None = None,
    ignore_dedup: bool = False,
) -> dict[str, Any]:
    """
    Chạy đầy đủ pipeline: tải dữ liệu theo Chi nhánh -> lọc Đối tác/Block/KTV nhóm ->
    phân loại TH1/TH2/TH3 -> lọc chống trùng -> build danh sách tin nhắn Zalo.
    Hoàn toàn thuần túy nếu truyền override (dễ kiểm thử unit test).
    """
    now = now_dt or datetime.now(VN_TZ)
    base_cfg = load_ton_config()
    cfg = _sanitize_config({**base_cfg, **(cfg_override or {})})
    ctx = member_ctx or {"members": [], "manualMap": {}, "legacyUidNames": {}}
    dedup_state = state_override if state_override is not None else load_dedup_state()

    branch = cfg["branch"]
    rows = (
        rows_override
        if rows_override is not None
        else supabase_db.fetch_all_records("ton_bao_tri", limit=20000, branch=branch)
    )

    # Tính độ tươi dữ liệu
    latest_dt: datetime | None = None
    for r in rows:
        dt = _parse_iso_datetime(str(r.get("created_at") or ""))
        if dt and (latest_dt is None or dt > latest_dt):
            latest_dt = dt
    data_age_minutes = round((now - latest_dt).total_seconds() / 60) if latest_dt else None
    is_stale = bool(data_age_minutes is not None and data_age_minutes > int(cfg.get("stale_data_minutes", 120)))

    partners_filter = {strip_accents(p) for p in cfg.get("partners") or []}
    blocks_filter = {strip_accents(b) for b in cfg.get("blocks") or []}
    only_group = bool(cfg.get("only_group_members", False))
    members_available = len(ctx.get("members") or [])

    classified_cases: list[dict[str, Any]] = []
    due_cases: list[dict[str, Any]] = []
    excluded_by_scope = 0
    excluded_by_group_members = 0

    summary: dict[str, Any] = {
        "th1": {"total": 0, "overdue": 0, "warn": 0, "upcoming": 0, "due": 0},
        "th2": {"total": 0, "overdue": 0, "warn": 0, "on_time": 0, "due": 0},
        "th3": {"total": 0, "overdue": 0, "warn": 0, "on_time": 0, "due": 0},
        "ignored": 0,
        "totalInBranch": len(rows),
        "afterScopeFilter": 0,
        "excludedByScope": 0,
        "excludedByGroupMembers": 0,
        "totalDueCases": 0,
        "totalMessages": 0,
    }

    for r in rows:
        item = classify_ton_row(r, now, cfg)

        if partners_filter and strip_accents(item["doi_tac"]) not in partners_filter:
            excluded_by_scope += 1
            continue
        if blocks_filter and strip_accents(item["block"]) not in blocks_filter:
            excluded_by_scope += 1
            continue

        mention = resolve_staff_member(
            item["nhan_su"],
            ctx,
            fallback_uid=cfg.get("fallback_zalo_id", ""),
            fallback_name=cfg.get("fallback_zalo_name", ""),
        )
        item["mention"] = mention
        item["is_unassigned"] = bool(mention.get("isUnassigned"))
        item["staff_display_name"] = str(mention.get("staffDisplayName") or "")

        # Nếu bật "Chỉ lấy ca của KTV thuộc nhóm Zalo":
        # - Luôn GIỮ ca ĐÃ PHÂN CÔNG mà KTV khớp thành viên trong nhóm (qua Sheet ID_ZALO / ktv-map / tên NV).
        # - Luôn GIỮ ca CHƯA PHÂN CÔNG (cột S trống) nếu thuộc các Block người dùng đã chọn -> tag @Phong Nguyễn!
        if only_group and not mention["matchedInGroup"]:
            keep_unassigned_in_selected_blocks = bool(item["is_unassigned"] and len(blocks_filter) > 0)
            if not keep_unassigned_in_selected_blocks:
                excluded_by_group_members += 1
                continue

        should_send, dedup_reason = evaluate_dedup_decision(
            item,
            dedup_state.get(item["case_key"]),
            now,
            cfg,
            ignore_dedup=ignore_dedup,
        )
        item["should_send"] = should_send
        item["dedup_reason"] = dedup_reason

        ctype = item["case_type"]
        stage = item["stage"]
        if ctype == "TH1":
            summary["th1"]["total"] += 1
            if stage in summary["th1"]:
                summary["th1"][stage] += 1
            if should_send:
                summary["th1"]["due"] += 1
        elif ctype == "TH2":
            summary["th2"]["total"] += 1
            if stage in summary["th2"]:
                summary["th2"][stage] += 1
            if should_send:
                summary["th2"]["due"] += 1
        elif ctype == "TH3":
            summary["th3"]["total"] += 1
            if stage in summary["th3"]:
                summary["th3"][stage] += 1
            if should_send:
                summary["th3"]["due"] += 1
        else:
            summary["ignored"] += 1

        if should_send:
            due_cases.append(item)
        classified_cases.append(item)

    # Sắp xếp bảng hiển thị: TH2 -> TH1 -> TH3 -> IGNORED, ưu tiên quá hạn lên đầu
    type_order = {"TH2": 0, "TH1": 1, "TH3": 2, "IGNORED": 3}
    stage_order = {"overdue": 0, "warn": 1, "on_time": 2, "upcoming": 3, "ignored": 4}
    classified_cases.sort(
        key=lambda x: (
            type_order.get(x["case_type"], 9),
            stage_order.get(x["stage"], 9),
            -(x.get("overdue_minutes") or 0),
            x.get("remaining_minutes") if x.get("remaining_minutes") is not None else 99999,
        )
    )

    target_group_id = cfg.get("group_id") or str(ctx.get("groupId") or "")
    target_group_name = cfg.get("group_name") or str(ctx.get("groupName") or "") or target_group_id

    messages = build_ton_alert_messages(due_cases, now, cfg, target_group_name=target_group_name)

    summary["afterScopeFilter"] = len(classified_cases)
    summary["excludedByScope"] = excluded_by_scope
    summary["excludedByGroupMembers"] = excluded_by_group_members
    summary["totalDueCases"] = len(due_cases)
    summary["totalMessages"] = len(messages)

    sheet_accounts_count = len(ctx.get("accountZaloMap") or {})
    if sheet_accounts_count == 0:
        local_acc, _ = _load_local_sheet_staff_maps()
        sheet_accounts_count = len(local_acc)

    # Đánh giá thêm nhánh TH 4 (Tồn BT >24H & Tồn TK >72H) để hiển thị xem trước trên cùng giao diện
    # (giữ `messages` của TH1–3 tách biệt để lịch 15p không gửi lặp TH 4)
    effective_tk_rows = (
        tk_rows_override
        if tk_rows_override is not None
        else ([] if rows_override is not None else None)
    )
    th4_res = evaluate_th4_alerts(
        cfg_override=cfg,
        member_ctx=ctx,
        bt_rows_override=rows,
        tk_rows_override=effective_tk_rows,
        now_dt=now,
        trigger_label=f"Xem trước {now.strftime('%H:%M')}",
    )
    summary["th4"] = th4_res["summary"]

    return {
        "config": cfg,
        "meta": {
            "branch": branch,
            "evaluatedAt": now.isoformat(),
            "latestUpdatedAt": latest_dt.isoformat() if latest_dt else None,
            "dataAgeMinutes": data_age_minutes,
            "isStale": is_stale,
            "targetGroupId": target_group_id,
            "targetGroupName": target_group_name,
            "groupMembersCount": members_available,
            "sheetAccountsCount": sheet_accounts_count,
            "selectedBlocksCount": len(blocks_filter),
            "onlyGroupMembersWarning": bool(only_group and members_available == 0),
        },
        "summary": summary,
        "cases": classified_cases,
        "messages": messages,
        "th4": th4_res,
    }


# ─────────────────────────────────────────────────────────────────────────────
#  TH 4: TỒN BẢO TRÌ >24H & TỒN TRIỂN KHAI >72H (GOM THEO NHÂN SỰ XỬ LÝ)
# ─────────────────────────────────────────────────────────────────────────────
def _pick_dict_field(d: dict[str, Any], keys: tuple[str, ...]) -> str:
    for k in keys:
        if _is_non_empty(d.get(k)):
            return str(d[k]).strip()
    norm_lookup: dict[str, Any] = {}
    for dk, dv in d.items():
        nk = strip_accents(str(dk))
        if nk and nk not in norm_lookup and _is_non_empty(dv):
            norm_lookup[nk] = dv
    for k in keys:
        nk = strip_accents(k)
        if nk in norm_lookup:
            return str(norm_lookup[nk]).strip()
    return ""


def _clean_block_for_scope(raw: str) -> str:
    s = str(raw or "").strip()
    if not s:
        return ""
    return re.sub(r"\s*-\s*L\d+.*$", "", s, flags=re.IGNORECASE).strip()


def _calc_ton_hours(created_raw: str, now_dt: datetime, fallback_raw: str = "") -> float:
    dt = parse_vn_datetime(created_raw)
    if dt is not None:
        diff_hrs = (now_dt - dt).total_seconds() / 3600.0
        return round(max(0.0, diff_hrs), 1)
    if _is_non_empty(fallback_raw):
        try:
            num = float(str(fallback_raw).strip().replace(",", "."))
            if num >= 0:
                return round(num, 1)
        except (ValueError, TypeError):
            pass
    return 0.0


def _fmt_hours_short(hrs: float) -> str:
    if hrs >= 100:
        return f"{hrs:.0f}h"
    return f"{hrs:.1f}h"


def evaluate_th4_alerts(
    cfg_override: dict[str, Any] | None = None,
    member_ctx: dict[str, Any] | None = None,
    bt_rows_override: list[dict[str, Any]] | None = None,
    tk_rows_override: list[dict[str, Any]] | None = None,
    now_dt: datetime | None = None,
    trigger_label: str = "",
    include_image_preview: bool = True,
    inclusive: bool = False,
) -> dict[str, Any]:
    """
    Tổng hợp TH 4: Tồn Bảo Trì >24H (`ton_bao_tri`) + Tồn Triển Khai >72H (`ton_tk`).
    Khi `inclusive=True` (dùng cho TH 5), so sánh `>=` (BT >=12H & TK >=24H).
    Áp dụng chung cấu hình Chi nhánh / Đối tác / Block / Thành viên nhóm / Nhóm Zalo với TH1–TH3.
    Gom tin nhắn theo từng Nhân sự xử lý (Kiểu A) và bỏ qua (0 tin) nếu không có ca nào.
    """
    now = now_dt or datetime.now(VN_TZ)
    base_cfg = load_ton_config()
    cfg = _sanitize_config({**base_cfg, **(cfg_override or {})})
    if inclusive or bool((cfg_override or {}).get("_th4_inclusive", False)):
        cfg["_th4_inclusive"] = True
    ctx = member_ctx or {"members": [], "manualMap": {}, "legacyUidNames": {}}

    branch = cfg["branch"]
    bt_threshold = float(cfg.get("th4_bt_hours", 24))
    tk_threshold = float(cfg.get("th4_tk_hours", 72))

    bt_rows = (
        bt_rows_override
        if bt_rows_override is not None
        else supabase_db.fetch_all_records("ton_bao_tri", limit=20000, branch=branch)
    )
    tk_rows = (
        tk_rows_override
        if tk_rows_override is not None
        else supabase_db.fetch_all_records("ton_tk", limit=20000, branch=branch)
    )

    partners_filter = {strip_accents(p) for p in cfg.get("partners") or []}
    blocks_filter = {strip_accents(b) for b in cfg.get("blocks") or []}
    only_group = bool(cfg.get("only_group_members", False))

    latest_dt: datetime | None = None
    for r in (*bt_rows, *tk_rows):
        dt = _parse_iso_datetime(str(r.get("created_at") or ""))
        if dt and (latest_dt is None or dt > latest_dt):
            latest_dt = dt

    cases: list[dict[str, Any]] = []
    bt_over_count = 0
    tk_over_count = 0

    # Nạp ánh xạ Đội Trưởng từ Sheet Nhân sự 17QLc9... GID 32204814 (khi chạy thực tế, có cache sẵn)
    ns_by_block: dict[str, dict[str, Any]] = {}
    hr_map: dict[str, dict[str, Any]] = {}
    if bt_rows_override is None:
        try:
            from modules import dashboard_ops_service
            ns_by_block, hr_map, _, _ = dashboard_ops_service._load_hr_directory(branch=branch, force=False)
        except Exception as exc:
            log.debug("Không tra được Đội trưởng từ Sheet Nhân sự cho TH4: %s", exc)

    def _lookup_hr_th4(ns_code: str) -> dict[str, Any]:
        ns_u = str(ns_code or "").strip().upper()
        if not ns_u:
            return {}
        if ns_u in hr_map:
            return hr_map[ns_u]
        if "@" in ns_u:
            short = ns_u.split("@", 1)[0].strip()
            if short in hr_map:
                return hr_map[short]
        return {}

    def _resolve_block_th4(raw_primary: str, raw_fallback: str, ns_code: str) -> str:
        c1 = _clean_block_for_scope(raw_primary)
        if c1:
            return c1
        c2 = _clean_block_for_scope(raw_fallback)
        if c2:
            return c2
        info = _lookup_hr_th4(ns_code)
        if info.get("block"):
            return str(info["block"]).strip()
        return raw_fallback or raw_primary

    def _resolve_doi_truong_th4(d_row: dict[str, Any], ns_code: str, blk: str) -> str:
        direct = _pick_dict_field(d_row, ("Đội trưởng", "Đội Trưởng", "Họ tên Đội trưởng", "doi_truong"))
        if direct:
            return direct
        info = _lookup_hr_th4(ns_code)
        if info.get("truong"):
            return str(info["truong"])
        if blk and blk in ns_by_block and ns_by_block[blk].get("truong"):
            return str(ns_by_block[blk]["truong"])
        return ""

    def _scope_allows(doi_tac: str, block_primary: str, block_alt: str) -> bool:
        if partners_filter and strip_accents(doi_tac) not in partners_filter:
            return False
        if blocks_filter:
            b1 = strip_accents(block_primary)
            b2 = strip_accents(_clean_block_for_scope(block_alt) or block_alt)
            if b1 not in blocks_filter and b2 not in blocks_filter:
                return False
        return True

    has_members_loaded = len(ctx.get("members") or []) > 0

    # 1) Tồn Bảo Trì > 24H (hoặc >= 12H với TH 5)
    for rec in bt_rows:
        d = rec.get("data") if isinstance(rec.get("data"), dict) else rec
        if not isinstance(d, dict):
            continue
        so_hd = _pick_dict_field(d, ("Số HĐ", "Số HD", "SỐ HĐ", "Số hợp đồng", "so_hd", "F")) or str(
            rec.get("so_hd") or ""
        ).strip()
        if not so_hd:
            continue
        tg_tao = _pick_dict_field(d, ("Thời gian tạo", "TG Tạo", "TG tạo"))
        fallback_h = _pick_dict_field(d, ("Tồn giờ", "Giờ tồn"))
        ton_hrs = _calc_ton_hours(tg_tao, now, fallback_raw=fallback_h)
        _is_inc = bool(cfg.get("_th4_inclusive", False))
        if (ton_hrs < bt_threshold) if _is_inc else (ton_hrs <= bt_threshold):
            continue

        nhan_su = _pick_dict_field(d, ("Nhân sự", "Nhân viên", "nhan_vien", "S")) or str(
            rec.get("nhan_vien") or ""
        ).strip()
        doi_tac = _pick_dict_field(d, ("Đói tác", "Đối tác", "doi_tac"))
        block_raw = _pick_dict_field(d, ("Block",))
        block_ns_raw = _pick_dict_field(d, ("Block nhân sự", "Block nhân viên", "Block nhận sự", "Block"))
        block_disp = _resolve_block_th4(block_ns_raw, block_raw, nhan_su)
        if not _scope_allows(doi_tac, block_disp, block_raw):
            continue

        mention = resolve_staff_member(
            nhan_su,
            ctx,
            fallback_uid=cfg.get("fallback_zalo_id", ""),
            fallback_name=cfg.get("fallback_zalo_name", ""),
        )
        is_unassigned = bool(mention.get("isUnassigned"))
        if only_group and has_members_loaded and not mention["matchedInGroup"]:
            # Khi đã cấu hình danh sách Block cụ thể của team (blocks_filter > 0), giữ đủ 100% ca
            # thuộc các Block đó (khớp 1:1 với Dashboard >> Tồn TK-BT) và tag dự phòng @Quản lý [Tên KTV].
            if len(blocks_filter) == 0:
                continue

        has_note = bool(
            _pick_dict_field(d, ("Ghi Chú CC", "Ghi chú CC", "Ghi Chú KTV Gần Nhất", "Ghi chú KTV"))
        )
        ten_kh = _pick_dict_field(d, ("Tên đầy đủ", "Tên KH", "Tên Khách Hàng", "Khách Hàng"))
        loai_gd = _pick_dict_field(d, ("TTSCBĐ 1", "TTSCBĐ", "Tình trạng", "Loại checklist")) or "Sự cố bảo trì"
        doi_truong = _resolve_doi_truong_th4(d, nhan_su, block_disp)
        bt_over_count += 1
        op_lbl = "≥" if _is_inc else ">"
        cases.append({
            "case_key": f"TH4|BT|{so_hd.upper()}|{tg_tao}",
            "case_type": "TH4",
            "ticket_kind": "BT",
            "ticket_label": f"BT {op_lbl}{int(bt_threshold)}H",
            "so_hd": so_hd,
            "ten_kh": ten_kh,
            "doi_tac": doi_tac,
            "doi_truong": doi_truong,
            "block": block_disp,
            "loai_gd": loai_gd,
            "nhan_su": nhan_su,
            "staff_display_name": str(mention.get("staffDisplayName") or ""),
            "is_unassigned": is_unassigned,
            "tg_tao": tg_tao,
            "ton_hours": ton_hrs,
            "has_note": has_note,
            "note_label": "Đã có note" if has_note else "Chưa note",
            "note_status": "Có Thông Tin" if has_note else "Chưa có Thông Tin",
            "status_label": f"Bảo Trì tồn {_fmt_hours_short(ton_hrs)} ({op_lbl} {int(bt_threshold)}H)",
            "stage": "overdue",
            "mention": mention,
        })

    # 2) Tồn Triển Khai > 72H (hoặc >= 24H với TH 5)
    for rec in tk_rows:
        d = rec.get("data") if isinstance(rec.get("data"), dict) else rec
        if not isinstance(d, dict):
            continue
        so_hd = _pick_dict_field(d, ("Số HĐ", "Số hợp đồng", "Số HD", "so_hd")) or str(
            rec.get("so_hd") or ""
        ).strip()
        if not so_hd:
            continue
        tg_tao = _pick_dict_field(d, ("TG tạo PTC", "Thời gian tạo", "TG Tạo"))
        ton_hrs = _calc_ton_hours(tg_tao, now)
        _is_inc = bool(cfg.get("_th4_inclusive", False))
        if (ton_hrs < tk_threshold) if _is_inc else (ton_hrs <= tk_threshold):
            continue

        nhan_su = _pick_dict_field(d, ("Nhân sự", "Nhân viên", "nhan_vien")) or str(
            rec.get("nhan_vien") or ""
        ).strip()
        doi_tac = _pick_dict_field(d, ("Đối tác", "Đói tác", "doi_tac"))
        block_raw = _pick_dict_field(d, ("Block",))
        block_ns_raw = _pick_dict_field(d, ("Block nhân sự", "Block nhân viên", "Block nhận sự"))
        block_disp = _resolve_block_th4(block_ns_raw, block_raw, nhan_su)
        if not _scope_allows(doi_tac, block_disp, block_raw):
            continue

        mention = resolve_staff_member(
            nhan_su,
            ctx,
            fallback_uid=cfg.get("fallback_zalo_id", ""),
            fallback_name=cfg.get("fallback_zalo_name", ""),
        )
        is_unassigned = bool(mention.get("isUnassigned"))
        if only_group and has_members_loaded and not mention["matchedInGroup"]:
            if len(blocks_filter) == 0:
                continue

        has_note = bool(
            _pick_dict_field(d, ("Ghi chú triển khai TIN/PNC", "Ghi chú triển khai", "Ghi chú"))
        )
        ten_kh = _pick_dict_field(d, ("Tên KH", "Tên Khách Hàng", "Khách Hàng", "Tên đầy đủ"))
        loai_gd = _pick_dict_field(d, ("Loại triển khai", "Loại giao dịch", "Đơn hàng & Dịch Vụ")) or "Triển khai mới"
        doi_truong = _resolve_doi_truong_th4(d, nhan_su, block_disp)
        tk_over_count += 1
        op_lbl = "≥" if _is_inc else ">"
        cases.append({
            "case_key": f"TH4|TK|{so_hd.upper()}|{tg_tao}",
            "case_type": "TH4",
            "ticket_kind": "TK",
            "ticket_label": f"TK {op_lbl}{int(tk_threshold)}H",
            "so_hd": so_hd,
            "ten_kh": ten_kh,
            "doi_tac": doi_tac,
            "doi_truong": doi_truong,
            "block": block_disp,
            "loai_gd": loai_gd,
            "nhan_su": nhan_su,
            "staff_display_name": str(mention.get("staffDisplayName") or ""),
            "is_unassigned": is_unassigned,
            "tg_tao": tg_tao,
            "ton_hours": ton_hrs,
            "has_note": has_note,
            "note_label": "Đã có note" if has_note else "Chưa note",
            "note_status": "Có ghi chú" if has_note else "Chưa ghi chú",
            "status_label": f"Triển Khai tồn {_fmt_hours_short(ton_hrs)} ({op_lbl} {int(tk_threshold)}H)",
            "stage": "overdue",
            "mention": mention,
        })

    cases.sort(key=lambda c: (0 if c["ticket_kind"] == "BT" else 1, -float(c["ton_hours"]), c["so_hd"]))

    target_group_id = cfg.get("group_id") or str(ctx.get("groupId") or "")
    target_group_name = cfg.get("group_name") or str(ctx.get("groupName") or "") or target_group_id

    messages, staff_count = build_th4_alert_messages(
        cases,
        now,
        cfg,
        target_group_name=target_group_name,
        trigger_label=trigger_label,
        latest_updated_dt=latest_dt,
    )

    image_preview: dict[str, Any] | None = None
    image_pages_count = 0
    if include_image_preview and cases and cfg.get("th4_send_as_image", True):
        img_batches = build_th4_image_batches(
            cases,
            now,
            cfg,
            trigger_label=trigger_label,
            latest_updated_dt=latest_dt,
        )
        image_pages_count = len(img_batches)
        if img_batches:
            first = img_batches[0]
            image_preview = {
                "imageDataUrl": f"data:image/png;base64,{first['imageBase64']}",
                "width": first["width"],
                "height": first["height"],
                "bytes": first["bytes"],
                "caption": first["caption"],
                "mentions": first["mentions"],
                "pagesCount": image_pages_count,
                "caseCount": first["caseCount"],
            }

    return {
        "summary": {
            "total": len(cases),
            "bt_over_24h": bt_over_count,
            "tk_over_72h": tk_over_count,
            "bt_hours": int(bt_threshold),
            "tk_hours": int(tk_threshold),
            "staff_count": staff_count,
            "messages_count": image_pages_count if (cases and cfg.get("th4_send_as_image", True)) else len(messages),
            "send_as_image": bool(cfg.get("th4_send_as_image", True)),
        },
        "meta": {
            "branch": branch,
            "targetGroupId": target_group_id,
            "targetGroupName": target_group_name,
            "latestUpdatedAt": latest_dt.isoformat() if latest_dt else None,
        },
        "cases": cases,
        "messages": messages,
        "imagePreview": image_preview,
    }


def build_th4_alert_messages(
    cases: list[dict[str, Any]],
    now_dt: datetime,
    cfg: dict[str, Any],
    target_group_name: str = "",
    trigger_label: str = "",
    latest_updated_dt: datetime | None = None,
) -> tuple[list[dict[str, Any]], int]:
    """
    Dựng tin nhắn Zalo TH 4 (Kiểu A — gom theo từng Nhân sự xử lý, mỗi KTV @tag 1 lần).
    Trả về `([], 0)` khi không có ca nào quá hạn (bỏ qua, không gửi tin vào nhóm).
    """
    if not cases:
        return [], 0

    # Gom theo nhân sự xử lý
    groups_map: dict[tuple[str, str, bool, str], dict[str, Any]] = {}
    for c in cases:
        m = c.get("mention") or {}
        uid = str(m.get("uid") or "")
        disp = str(m.get("displayName") or cfg.get("fallback_zalo_name") or "Phong Nguyễn")
        is_unassigned = bool(c.get("is_unassigned"))
        is_fallback = bool(m.get("isFallback"))
        staff_tag = ""
        if is_unassigned:
            staff_tag = "chưa phân công"
        elif is_fallback:
            staff_tag = str(c.get("staff_display_name") or c.get("nhan_su") or "").strip()

        gkey = (uid, disp, is_unassigned, strip_accents(staff_tag))
        if gkey not in groups_map:
            groups_map[gkey] = {
                "uid": uid,
                "displayName": disp,
                "isUnassigned": is_unassigned,
                "staffTag": staff_tag,
                "cases": [],
            }
        groups_map[gkey]["cases"].append(c)

    staff_groups = list(groups_map.values())
    for g in staff_groups:
        g["cases"].sort(key=lambda x: (0 if x["ticket_kind"] == "BT" else 1, -float(x["ton_hours"]), x["so_hd"]))
        g["max_hrs"] = max(float(x["ton_hours"]) for x in g["cases"])
    staff_groups.sort(
        key=lambda g: (
            1 if g["isUnassigned"] else 0,
            -len(g["cases"]),
            -g["max_hrs"],
            strip_accents(g["displayName"]),
        )
    )

    # Chia nhóm thành các tin nhắn (không cắt ngang cùng 1 nhân sự trừ khi 1 nhân sự vượt max_per_msg)
    max_per_msg = max(5, int(cfg.get("max_cases_per_message", 15)))
    chunks: list[list[dict[str, Any]]] = []
    cur_chunk: list[dict[str, Any]] = []
    cur_count = 0
    for g in staff_groups:
        g_len = len(g["cases"])
        if cur_chunk and (cur_count + g_len > max_per_msg):
            chunks.append(cur_chunk)
            cur_chunk = []
            cur_count = 0
        if g_len > max_per_msg:
            # Chỉ tách nhân sự đơn lẻ nếu vượt ngưỡng 1 tin
            for sub_cases in _chunk_list(g["cases"], max_per_msg):
                chunks.append([{**g, "cases": sub_cases}])
        else:
            cur_chunk.append(g)
            cur_count += g_len
    if cur_chunk:
        chunks.append(cur_chunk)

    branch_label = str(cfg.get("branch") or "SG01")
    bt_h = int(cfg.get("th4_bt_hours", 24))
    tk_h = int(cfg.get("th4_tk_hours", 72))
    day_dm = now_dt.strftime("%d/%m")
    time_hm = now_dt.strftime("%H:%M")
    dot_label = trigger_label or f"Đợt {time_hm}"
    now_iso = now_dt.isoformat()

    total_all = len(cases)
    total_bt = sum(1 for c in cases if c["ticket_kind"] == "BT")
    total_tk = sum(1 for c in cases if c["ticket_kind"] == "TK")
    total_staff = len(staff_groups)

    messages: list[dict[str, Any]] = []
    for part_idx, g_chunk in enumerate(chunks):
        b = _ZaloMessageBuilder()
        part_tag = f" ({part_idx + 1}/{len(chunks)})" if len(chunks) > 1 else ""

        b.append(
            f"🚨 [TỒN QUÁ HẠN | BT >{bt_h}H & TK >{tk_h}H] {branch_label} · {dot_label} ({day_dm}){part_tag}\n",
            (STYLE_BOLD, STYLE_RED),
        )
        b.append(
            f"📊 Tổng hợp: {total_all} ca quá hạn ({total_bt} Bảo Trì >{bt_h}H · {total_tk} Triển Khai >{tk_h}H) · {total_staff} nhân sự\n"
        )
        if latest_updated_dt is not None:
            b.append(f"🕒 Dữ liệu cập nhật lúc: {latest_updated_dt.astimezone(VN_TZ).strftime('%H:%M %d/%m')}\n")

        chunk_case_keys: list[str] = []
        chunk_case_count = 0

        for g in g_chunk:
            g_cases = g["cases"]
            g_bt = sum(1 for c in g_cases if c["ticket_kind"] == "BT")
            g_tk = sum(1 for c in g_cases if c["ticket_kind"] == "TK")
            breakdown_parts = []
            if g_bt:
                breakdown_parts.append(f"{g_bt} BT >{bt_h}H")
            if g_tk:
                breakdown_parts.append(f"{g_tk} TK >{tk_h}H")
            breakdown_txt = " · ".join(breakdown_parts)

            b.append("\n👤 ")
            b.add_mention(g["uid"], g["displayName"])
            if g["staffTag"]:
                b.append(f" [{g['staffTag']}]")
            b.append(f" ({len(g_cases)} ca: {breakdown_txt})\n", (STYLE_BOLD,))

            for c in g_cases:
                chunk_case_keys.append(c["case_key"])
                chunk_case_count += 1
                kind_tag = "[BT]" if c["ticket_kind"] == "BT" else "[TK]"
                b.append(f"  • {kind_tag} ")
                b.append(c["so_hd"], (STYLE_BOLD,))
                blk_txt = f" | {c['block']}" if c.get("block") else ""
                b.append(f" — {_fmt_hours_short(float(c['ton_hours']))}{blk_txt} | {c['note_label']}\n")

        b.append(_pick_positive_reminder("th4_text", _TH4_TEXT_VARIANTS))

        messages.append({
            "mailType": "ton_bao_tri",
            "caseType": "TH4",
            "ruleName": f"TH4 - Tổng hợp Tồn BT >{bt_h}H & TK >{tk_h}H{part_tag}",
            "targetGroupName": target_group_name,
            "date": now_iso,
            "msg": b.build_text(),
            "styles": b.styles,
            "mentions": b.mentions,
            "urgency": 2,
            "hasAtAll": False,
            "caseCount": chunk_case_count,
            "caseKeys": chunk_case_keys,
            "caseStages": {k: "overdue" for k in chunk_case_keys},
        })

    return messages, total_staff


# ─────────────────────────────────────────────────────────────────────────────
#  TH 4 DẠNG ẢNH PNG BẢNG TỒN (GIỐNG TỒN TK - BT, BỎ CỘT XEM CHI TIẾT)
# ─────────────────────────────────────────────────────────────────────────────
def _th4_load_font(size: int, weight: str = "regular") -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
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


def _th4_text_size(draw: ImageDraw.ImageDraw, text: str, font: Any) -> tuple[int, int]:
    bbox = draw.textbbox((0, 0), text, font=font)
    return int(bbox[2] - bbox[0]), int(bbox[3] - bbox[1])


def _th4_truncate(draw: ImageDraw.ImageDraw, text: str, font: Any, max_w: int) -> str:
    s = str(text or "")
    if not s:
        return ""
    w, _ = _th4_text_size(draw, s, font)
    if w <= max_w:
        return s
    ell = "…"
    lo, hi = 0, len(s)
    while lo < hi:
        mid = (lo + hi + 1) // 2
        tw, _ = _th4_text_size(draw, s[:mid] + ell, font)
        if tw <= max_w:
            lo = mid
        else:
            hi = mid - 1
    return (s[:lo] + ell) if lo > 0 else ell


def _th4_draw_pill(
    draw: ImageDraw.ImageDraw,
    x: int,
    y: int,
    text: str,
    font: Any,
    bg: str,
    fg: str,
    border: str | None = None,
    pad_x: int = 10,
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


def _th4_draw_cell(
    draw: ImageDraw.ImageDraw,
    box: tuple[int, int, int, int],
    text: str,
    font: Any,
    fill: str,
    align: str = "left",
    pad_x: int = 12,
) -> None:
    x0, y0, x1, y1 = box
    avail_w = max(12, (x1 - x0) - 2 * pad_x)
    s = _th4_truncate(draw, text, font, avail_w)
    bbox = draw.textbbox((0, 0), s, font=font)
    tw = int(bbox[2] - bbox[0])
    th = int(bbox[3] - bbox[1])
    ty = y0 + (y1 - y0 - th) // 2 - bbox[1]
    if align == "left":
        tx = x0 + pad_x - bbox[0]
    elif align == "right":
        tx = x1 - pad_x - tw - bbox[0]
    else:
        tx = x0 + (x1 - x0 - tw) // 2 - bbox[0]
    draw.text((tx, ty), s, font=font, fill=fill)


def _th4_draw_two_line(
    draw: ImageDraw.ImageDraw,
    box: tuple[int, int, int, int],
    top_text: str,
    top_font: Any,
    top_fill: str,
    bot_text: str,
    bot_font: Any,
    bot_fill: str,
    pad_x: int = 12,
    gap: int = 4,
) -> None:
    x0, y0, x1, y1 = box
    avail_w = max(12, (x1 - x0) - 2 * pad_x)
    s1 = _th4_truncate(draw, top_text, top_font, avail_w)
    s2 = _th4_truncate(draw, bot_text, bot_font, avail_w)
    b1 = draw.textbbox((0, 0), s1, font=top_font)
    b2 = draw.textbbox((0, 0), s2, font=bot_font)
    h1 = int(b1[3] - b1[1])
    h2 = int(b2[3] - b2[1])
    if not s2:
        ty = y0 + (y1 - y0 - h1) // 2 - b1[1]
        draw.text((x0 + pad_x - b1[0], ty), s1, font=top_font, fill=top_fill)
        return
    total_h = h1 + gap + h2
    sy = y0 + (y1 - y0 - total_h) // 2
    draw.text((x0 + pad_x - b1[0], sy - b1[1]), s1, font=top_font, fill=top_fill)
    draw.text((x0 + pad_x - b2[0], sy + h1 + gap - b2[1]), s2, font=bot_font, fill=bot_fill)


def render_th4_ton_table_image(
    cases_page: list[dict[str, Any]],
    now_dt: datetime,
    cfg: dict[str, Any],
    *,
    start_stt: int = 1,
    total_all: int | None = None,
    total_bt: int | None = None,
    total_tk: int | None = None,
    part_idx: int = 0,
    total_parts: int = 1,
    trigger_label: str = "",
    latest_updated_dt: datetime | None = None,
) -> tuple[bytes, int, int]:
    """
    Render ảnh PNG danh sách tồn BT >24H & TK >72H chuẩn giao diện Dashboard Tồn TK - BT
    (8 cột: STT, Loại, Số HĐ (SHD), Tên Khách Hàng, Block / Đội Trưởng,
    Loại Giao Dịch / Tình Trạng, Thời Gian Tồn, Trạng Thái Ghi Chú — KHÔNG có cột Xem Chi Tiết).
    """
    W = 1680
    PAD = 24
    INNER_W = W - PAD * 2  # 1632px

    bt_h = int(cfg.get("th4_bt_hours", 24))
    tk_h = int(cfg.get("th4_tk_hours", 72))
    branch = str(cfg.get("branch") or "SG01")
    tot_all = total_all if total_all is not None else len(cases_page)
    tot_bt = total_bt if total_bt is not None else sum(1 for c in cases_page if c.get("ticket_kind") == "BT")
    tot_tk = total_tk if total_tk is not None else sum(1 for c in cases_page if c.get("ticket_kind") == "TK")

    HEADER_H = 64
    TBL_HDR_H = 44
    ROW_H = 54
    GAP = 14
    body_rows = max(1, len(cases_page))
    TBL_H = TBL_HDR_H + body_rows * ROW_H + 4
    H = PAD + HEADER_H + GAP + TBL_H + PAD

    img = Image.new("RGB", (W, H), "#f8fafc")
    draw = ImageDraw.Draw(img)

    f_h1 = _th4_load_font(19, "bold")
    f_sub = _th4_load_font(12, "regular")
    f_badge = _th4_load_font(12, "bold")
    f_th = _th4_load_font(13, "bold")
    f_cell = _th4_load_font(13, "regular")
    f_cell_b = _th4_load_font(13, "bold")
    f_small = _th4_load_font(12, "regular")

    y = PAD

    # ── 1. HEADER BANNER ─────────────────────────────────────────────────────
    draw.rounded_rectangle((PAD, y, W - PAD, y + HEADER_H), radius=12, fill="#0f172a")
    draw.rounded_rectangle((PAD, y, PAD + 8, y + HEADER_H), radius=4, fill="#e11d48")

    part_tag = f"  ({part_idx + 1}/{total_parts})" if total_parts > 1 else ""
    title_txt = f"DANH SÁCH TỒN QUÁ HẠN — BẢO TRÌ >{bt_h}H & TRIỂN KHAI >{tk_h}H{part_tag}"
    draw.text((PAD + 22, y + 11), title_txt, font=f_h1, fill="#ffffff")

    dot_lbl = trigger_label or f"Đợt {now_dt.strftime('%H:%M')}"
    upd_str = latest_updated_dt.astimezone(VN_TZ).strftime("%H:%M %d/%m/%Y") if latest_updated_dt else now_dt.strftime("%H:%M %d/%m/%Y")
    sub_txt = f"Chi nhánh: {branch}  ·  {dot_lbl} ({now_dt.strftime('%d/%m/%Y')})  ·  Dữ liệu lúc: {upd_str}"
    draw.text((PAD + 22, y + 39), _th4_truncate(draw, sub_txt, f_sub, 980), font=f_sub, fill="#cbd5e1")

    # Right summary pills
    pills = [
        (f"Tổng: {tot_all} ca", "#334155", "#f8fafc", "#475569"),
        (f"TK >{tk_h}H: {tot_tk}", "#1d4ed8", "#ffffff", "#3b82f6"),
        (f"BT >{bt_h}H: {tot_bt}", "#dc2626", "#ffffff", "#f87171"),
    ]
    rx = W - PAD - 16
    for p_txt, p_bg, p_fg, p_bdr in pills:
        tw, th = _th4_text_size(draw, p_txt, f_badge)
        pw = tw + 20
        ph = th + 10
        rx -= pw
        _th4_draw_pill(draw, rx, y + (HEADER_H - ph) // 2, p_txt, f_badge, p_bg, p_fg, border=p_bdr, pad_x=10, pad_y=5, radius=8)
        rx -= 8

    y += HEADER_H + GAP

    # ── 2. BẢNG 8 CỘT GIỐNG DASHBOARD TỒN TK - BT (BỎ CỘT XEM CHI TIẾT) ─────
    tx0, ty0, tx1, ty1 = PAD, y, W - PAD, y + TBL_H
    draw.rounded_rectangle((tx0, ty0, tx1, ty1), radius=12, fill="#ffffff", outline="#e2e8f0", width=1)

    # Tổng chiều rộng đúng = 1632px
    cols = [
        ("stt", "STT", 54, "center"),
        ("loai", "Loại", 116, "center"),
        ("so_hd", "Số HĐ (SHD)", 146, "left"),
        ("ten_kh", "Tên Khách Hàng", 226, "left"),
        ("block_lead", "Block / Đội Trưởng", 310, "left"),
        ("loai_gd", "Loại Giao Dịch / Tình Trạng", 420, "left"),
        ("ton_hrs", "Thời Gian Tồn", 156, "center"),
        ("note_status", "Trạng Thái Ghi Chú", 204, "center"),
    ]

    hy0, hy1 = ty0, ty0 + TBL_HDR_H
    draw.rounded_rectangle((tx0 + 1, hy0 + 1, tx1 - 1, hy1), radius=11, fill="#f1f5f9")
    draw.rectangle((tx0 + 1, hy1 - 12, tx1 - 1, hy1), fill="#f1f5f9")
    cx = tx0
    for _, col_lbl, col_w, align in cols:
        _th4_draw_cell(draw, (cx, hy0, cx + col_w, hy1), col_lbl, f_th, "#334155", align=align, pad_x=12)
        cx += col_w
    draw.line((tx0, hy1, tx1, hy1), fill="#cbd5e1", width=1)

    ry = hy1
    for idx, c in enumerate(cases_page):
        ry0, ry1 = ry, ry + ROW_H
        row_bg = "#ffffff" if idx % 2 == 0 else "#f8fafc"
        draw.rectangle((tx0 + 1, ry0, tx1 - 1, ry1), fill=row_bg)

        is_bt = c.get("ticket_kind") == "BT"
        cx = tx0
        for key, _, col_w, align in cols:
            box = (cx, ry0, cx + col_w, ry1)
            if key == "stt":
                _th4_draw_cell(draw, box, str(start_stt + idx), f_cell, "#64748b", align="center")
            elif key == "loai":
                lbl = "Bảo Trì" if is_bt else "Triển Khai"
                tw, th = _th4_text_size(draw, lbl, f_badge)
                pw, ph = tw + 20, th + 10
                _th4_draw_pill(
                    draw,
                    cx + (col_w - pw) // 2,
                    ry0 + (ROW_H - ph) // 2,
                    lbl,
                    f_badge,
                    "#ffedd5" if is_bt else "#dbeafe",
                    "#c2410c" if is_bt else "#1d4ed8",
                    border="#fed7aa" if is_bt else "#bfdbfe",
                    pad_x=10,
                    pad_y=5,
                    radius=7,
                )
            elif key == "so_hd":
                _th4_draw_cell(draw, box, str(c.get("so_hd") or "-"), f_cell_b, "#2563eb", align="left", pad_x=12)
            elif key == "ten_kh":
                _th4_draw_cell(draw, box, str(c.get("ten_kh") or "-"), f_cell_b, "#0f172a", align="left", pad_x=12)
            elif key == "block_lead":
                blk = str(c.get("block") or "-")
                dt_name = str(c.get("doi_truong") or "").strip()
                ns_acc = str(c.get("nhan_su") or "").strip()
                staff_nm = str(c.get("staff_display_name") or "").strip()
                if dt_name and ns_acc:
                    bot_s = f"{dt_name} ({ns_acc})"
                elif dt_name:
                    bot_s = dt_name
                elif staff_nm and ns_acc and staff_nm.lower() != ns_acc.lower():
                    bot_s = f"{staff_nm} ({ns_acc})"
                elif ns_acc:
                    bot_s = ns_acc
                else:
                    bot_s = "Chưa phân công"
                _th4_draw_two_line(draw, box, blk, f_cell_b, "#0f172a", bot_s, f_small, "#64748b", pad_x=12)
            elif key == "loai_gd":
                _th4_draw_cell(draw, box, str(c.get("loai_gd") or "-"), f_cell, "#475569", align="left", pad_x=12)
            elif key == "ton_hrs":
                hrs_val = float(c.get("ton_hours") or 0.0)
                hrs_lbl = f"{hrs_val:.1f} Giờ"
                tw, th = _th4_text_size(draw, hrs_lbl, f_badge)
                pw, ph = tw + 22, th + 10
                _th4_draw_pill(
                    draw,
                    cx + (col_w - pw) // 2,
                    ry0 + (ROW_H - ph) // 2,
                    hrs_lbl,
                    f_badge,
                    "#fee2e2",
                    "#dc2626",
                    border="#fecaca",
                    pad_x=11,
                    pad_y=5,
                    radius=7,
                )
            elif key == "note_status":
                has_n = bool(c.get("has_note"))
                n_lbl = str(c.get("note_status") or ("Có Thông Tin" if has_n else "Chưa có Thông Tin"))
                tw, th = _th4_text_size(draw, n_lbl, f_badge)
                pw, ph = tw + 20, th + 10
                _th4_draw_pill(
                    draw,
                    cx + (col_w - pw) // 2,
                    ry0 + (ROW_H - ph) // 2,
                    n_lbl,
                    f_badge,
                    "#ecfdf5" if has_n else "#fff7ed",
                    "#047857" if has_n else "#c2410c",
                    border="#6ee7b7" if has_n else "#fdba74",
                    pad_x=10,
                    pad_y=5,
                    radius=7,
                )
            cx += col_w

        draw.line((tx0 + 1, ry1, tx1 - 1, ry1), fill="#e2e8f0", width=1)
        ry = ry1

    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    return buf.getvalue(), W, H


def build_th4_image_caption(
    cases_page: list[dict[str, Any]],
    now_dt: datetime,
    cfg: dict[str, Any],
    *,
    total_all: int,
    total_bt: int,
    total_tk: int,
    part_idx: int = 0,
    total_parts: int = 1,
    trigger_label: str = "",
    latest_updated_dt: datetime | None = None,
) -> tuple[str, list[dict[str, Any]]]:
    """Dựng caption ngắn gọn kèm @tag từng KTV (chính xác offset UTF-16) đi kèm ảnh bảng Tồn TH 4."""
    groups_map: dict[tuple[str, str, bool, str], dict[str, Any]] = {}
    for c in cases_page:
        m = c.get("mention") or {}
        uid = str(m.get("uid") or "")
        disp = str(m.get("displayName") or cfg.get("fallback_zalo_name") or "Phong Nguyễn")
        is_unassigned = bool(c.get("is_unassigned"))
        is_fallback = bool(m.get("isFallback"))
        staff_tag = "chưa phân công" if is_unassigned else (
            str(c.get("staff_display_name") or c.get("nhan_su") or "").strip() if is_fallback else ""
        )
        gkey = (uid, disp, is_unassigned, strip_accents(staff_tag))
        if gkey not in groups_map:
            groups_map[gkey] = {
                "uid": uid,
                "displayName": disp,
                "isUnassigned": is_unassigned,
                "staffTag": staff_tag,
                "bt": 0,
                "tk": 0,
            }
        if c.get("ticket_kind") == "BT":
            groups_map[gkey]["bt"] += 1
        else:
            groups_map[gkey]["tk"] += 1

    staff_groups = sorted(
        groups_map.values(),
        key=lambda g: (1 if g["isUnassigned"] else 0, -(g["bt"] + g["tk"]), strip_accents(g["displayName"])),
    )

    branch_label = str(cfg.get("branch") or "SG01")
    bt_h = int(cfg.get("th4_bt_hours", 24))
    tk_h = int(cfg.get("th4_tk_hours", 72))
    dot_label = trigger_label or f"Đợt {now_dt.strftime('%H:%M')}"
    day_dm = now_dt.strftime("%d/%m")
    part_tag = f" ({part_idx + 1}/{total_parts})" if total_parts > 1 else ""

    b = _ZaloMessageBuilder()
    b.append(f"🚨 [TỒN QUÁ HẠN | BT >{bt_h}H & TK >{tk_h}H] {branch_label} · {dot_label} ({day_dm}){part_tag}\n")
    b.append(
        f"📊 Tổng hợp: {total_all} ca quá hạn ({total_bt} Bảo Trì >{bt_h}H · {total_tk} Triển Khai >{tk_h}H) · {len(staff_groups)} nhân sự\n"
    )
    if latest_updated_dt is not None:
        b.append(f"🕒 Dữ liệu cập nhật lúc: {latest_updated_dt.astimezone(VN_TZ).strftime('%H:%M %d/%m')}\n")

    b.append("👤 Nhân sự xử lý: ")
    for i, g in enumerate(staff_groups):
        if i > 0:
            b.append(" · ")
        if b._utf16_pos > 1750:
            b.append(f"... và {len(staff_groups) - i} KTV khác")
            break
        b.add_mention(g["uid"], g["displayName"])
        if g["staffTag"]:
            b.append(f" [{g['staffTag']}]")
        cnt_parts = []
        if g["bt"]:
            cnt_parts.append(f"{g['bt']} BT")
        if g["tk"]:
            cnt_parts.append(f"{g['tk']} TK")
        b.append(f" ({' + '.join(cnt_parts)})")

    b.append(_pick_positive_reminder("th4_image", _TH4_IMAGE_VARIANTS))
    return b.build_text(), b.mentions


def build_th4_image_batches(
    cases: list[dict[str, Any]],
    now_dt: datetime,
    cfg: dict[str, Any],
    *,
    trigger_label: str = "",
    latest_updated_dt: datetime | None = None,
    max_rows_per_image: int = 60,
) -> list[dict[str, Any]]:
    """Tạo danh sách gói ảnh PNG + caption có @tag KTV (chia tối đa 60 dòng/ảnh để luôn sắc nét trên điện thoại)."""
    if not cases:
        return []
    total_all = len(cases)
    total_bt = sum(1 for c in cases if c.get("ticket_kind") == "BT")
    total_tk = sum(1 for c in cases if c.get("ticket_kind") == "TK")
    pages = _chunk_list(cases, max_rows_per_image)
    total_parts = len(pages)
    stamp = now_dt.strftime("%Y%m%d_%H%M%S")
    branch_slug = re.sub(r"[^a-zA-Z0-9_-]+", "_", str(cfg.get("branch") or "SG01")).strip("_") or "SG01"
    bt_h = int(cfg.get("th4_bt_hours", 24))
    tk_h = int(cfg.get("th4_tk_hours", 72))

    batches: list[dict[str, Any]] = []
    start_stt = 1
    for p_idx, page_cases in enumerate(pages):
        png_bytes, width, height = render_th4_ton_table_image(
            page_cases,
            now_dt,
            cfg,
            start_stt=start_stt,
            total_all=total_all,
            total_bt=total_bt,
            total_tk=total_tk,
            part_idx=p_idx,
            total_parts=total_parts,
            trigger_label=trigger_label,
            latest_updated_dt=latest_updated_dt,
        )
        caption, mentions = build_th4_image_caption(
            page_cases,
            now_dt,
            cfg,
            total_all=total_all,
            total_bt=total_bt,
            total_tk=total_tk,
            part_idx=p_idx,
            total_parts=total_parts,
            trigger_label=trigger_label,
            latest_updated_dt=latest_updated_dt,
        )
        part_tag = f" ({p_idx + 1}/{total_parts})" if total_parts > 1 else ""
        batches.append({
            "imageBase64": base64.b64encode(png_bytes).decode("ascii"),
            "filename": f"th4_ton_qua_han_{branch_slug}_{stamp}_p{p_idx + 1}.png",
            "width": width,
            "height": height,
            "bytes": len(png_bytes),
            "caption": caption,
            "mentions": mentions,
            "caseCount": len(page_cases),
            "ruleName": f"TH4 - Ảnh Tồn BT >{bt_h}H & TK >{tk_h}H{part_tag}",
        })
        start_stt += len(page_cases)
    return batches


def commit_sent_messages_to_state(
    messages: list[dict[str, Any]],
    sent_indices: list[int],
    now_dt: datetime | None = None,
) -> int:
    """Chỉ cập nhật trạng thái chống trùng cho đúng các tin nhắn đã gửi thành công."""
    if not sent_indices:
        return 0
    now = now_dt or datetime.now(VN_TZ)
    now_iso = now.isoformat()
    state = load_dedup_state()
    updated = 0
    for idx in sent_indices:
        if 0 <= idx < len(messages):
            msg_obj = messages[idx]
            case_type = str(msg_obj.get("caseType") or "")
            case_stages = msg_obj.get("caseStages") or {}
            for key in msg_obj.get("caseKeys") or []:
                prev = state.get(key) or {}
                state[key] = {
                    "case_type": case_type,
                    "stage": case_stages.get(key, prev.get("stage", "")),
                    "last_sent_at": now_iso,
                    "send_count": int(prev.get("send_count", 0)) + 1,
                }
                updated += 1
    save_dedup_state(state, now_dt=now)
    return updated


# ─────────────────────────────────────────────────────────────────────────────
#  ĐIỀU PHỐI CHẠY TỰ ĐỘNG (SAU IMPORT 30P & ĐỊNH KỲ)
# ─────────────────────────────────────────────────────────────────────────────
_sidecar_caller: Callable[[str, str, dict[str, Any] | None, float], tuple[int, dict[str, Any]]] | None = None


def register_sidecar_caller(
    caller: Callable[[str, str, dict[str, Any] | None, float], tuple[int, dict[str, Any]]]
) -> None:
    """Đăng ký hàm gọi sidecar nội bộ (từ zalo_alert_api.py) để tránh import vòng."""
    global _sidecar_caller
    _sidecar_caller = caller


def _load_local_member_context_fallback() -> dict[str, Any]:
    """Đọc dự phòng danh sách thành viên nhóm Zalo & ktv-map từ đĩa khi Sidecar đang khởi động hoặc bận."""
    rdir = _get_runtime_dir()
    members: list[dict[str, Any]] = []
    group_id = ""
    group_name = ""
    gm_path = os.path.join(rdir, "group-members.json")
    if os.path.isfile(gm_path):
        try:
            with open(gm_path, "r", encoding="utf-8") as f:
                gm = json.load(f)
            if isinstance(gm, dict):
                if isinstance(gm.get("members"), list):
                    members = gm["members"]
                group_id = str(gm.get("groupId") or "")
                group_name = str(gm.get("groupName") or "")
            elif isinstance(gm, list):
                members = gm
        except Exception:
            pass

    manual_map: dict[str, str] = {}
    km_path = os.path.join(rdir, "ktv-map.json")
    if os.path.isfile(km_path):
        try:
            with open(km_path, "r", encoding="utf-8") as f:
                km = json.load(f)
            if isinstance(km, dict):
                manual_map = {str(k): str(v) for k, v in km.items() if v}
        except Exception:
            pass

    legacy_uid_names: dict[str, Any] = {}
    lg_path = os.path.join(rdir, "legacy-uid-names.json")
    if os.path.isfile(lg_path):
        try:
            with open(lg_path, "r", encoding="utf-8") as f:
                lg = json.load(f)
            if isinstance(lg, dict):
                legacy_uid_names = lg
        except Exception:
            pass

    if not group_id or not group_name:
        rc_path = os.path.join(rdir, "runtime-config.json")
        if os.path.isfile(rc_path):
            try:
                with open(rc_path, "r", encoding="utf-8") as f:
                    rc = json.load(f)
                if isinstance(rc, dict):
                    group_id = group_id or str(rc.get("groupId") or "")
                    group_name = group_name or str(rc.get("groupName") or "")
            except Exception:
                pass

    return {
        "members": members,
        "manualMap": manual_map,
        "legacyUidNames": legacy_uid_names,
        "groupId": group_id,
        "groupName": group_name,
    }


def fetch_sidecar_member_context(group_id: str = "", refresh: bool = False) -> dict[str, Any]:
    local_fb = _load_local_member_context_fallback()
    if _sidecar_caller is None:
        return local_fb
    qs = []
    if group_id:
        qs.append(f"groupId={group_id}")
    if refresh:
        qs.append("refresh=1")
    path = "/internal/groups/members" + (f"?{'&'.join(qs)}" if qs else "")
    code, data = _sidecar_caller("GET", path, None, 30.0)
    if code == 200 and isinstance(data, dict) and data.get("ok"):
        if not data.get("members") and local_fb.get("members"):
            data = {**data, "members": local_fb["members"]}
        if not data.get("manualMap") and local_fb.get("manualMap"):
            data = {**data, "manualMap": local_fb["manualMap"]}
        if not data.get("legacyUidNames") and local_fb.get("legacyUidNames"):
            data = {**data, "legacyUidNames": local_fb["legacyUidNames"]}
        return data
    return {
        **local_fb,
        "syncError": data.get("error", "") if isinstance(data, dict) else "",
    }


def get_ton_runtime_status() -> dict[str, Any]:
    cfg = load_ton_config()
    state = load_dedup_state()
    th4_state = load_th4_state()
    return {
        "config": cfg,
        "dedupTrackedCount": len(state),
        "th4State": th4_state,
        "schedulerAlive": bool(_scheduler_thread and _scheduler_thread.is_alive()),
        **_last_run_meta,
    }


def run_ton_alert_cycle(
    trigger: str = "ton_manual",
    dry_run_override: bool | None = None,
    ignore_dedup: bool = False,
    cfg_override: dict[str, Any] | None = None,
) -> tuple[int, dict[str, Any]]:
    """
    Thực thi 1 chu kỳ đánh giá & gửi cảnh báo Tồn Bảo Trì qua sidecar Zalo duy nhất.
    """
    if not _run_lock.acquire(blocking=False):
        return 409, {"ok": False, "error": "Đang có tiến trình quét Tồn Bảo Trì khác chạy, vui lòng thử lại sau."}

    try:
        cfg = load_ton_config()
        if cfg_override:
            cfg = _sanitize_config({**cfg, **cfg_override})

        effective_dry_run = cfg["dry_run_mode"] if dry_run_override is None else bool(dry_run_override)
        member_ctx = fetch_sidecar_member_context(group_id=cfg.get("group_id", ""), refresh=False)

        # Xóa cache supabase ngắn hạn để luôn lấy đúng dữ liệu mới nhất vừa đổ
        supabase_db._cache_store.clear()
        supabase_db._cache_times.clear()

        result = evaluate_ton_alerts(
            cfg_override=cfg,
            member_ctx=member_ctx,
            ignore_dedup=ignore_dedup,
        )

        now_iso = datetime.now(VN_TZ).isoformat()
        messages = result["messages"]
        meta = result["meta"]

        # Chống gửi tự động khi dữ liệu của chi nhánh đã cũ (VD chi nhánh chưa đổ data > 2h)
        if trigger in ("ton_auto_import", "ton_schedule") and meta.get("isStale"):
            _last_run_meta.update({
                "last_run_at": now_iso,
                "last_trigger": trigger,
                "last_mode": "skipped_stale",
                "last_sent": 0,
                "last_alertable": len(messages),
                "last_error": f"Bỏ qua tự động gửi vì dữ liệu chi nhánh {meta['branch']} đã cũ ({meta['dataAgeMinutes']} phút).",
            })
            return 200, {
                "ok": True,
                "skipped": "STALE_DATA",
                "dryRun": effective_dry_run,
                "sent": 0,
                **result,
            }

        if not messages:
            _last_run_meta.update({
                "last_run_at": now_iso,
                "last_trigger": trigger,
                "last_mode": "dry_run" if effective_dry_run else "live",
                "last_sent": 0,
                "last_alertable": 0,
                "last_error": "",
            })
            return 200, {
                "ok": True,
                "dryRun": effective_dry_run,
                "sent": 0,
                "message": "Không có ca Tồn Bảo Trì mới hoặc tới mốc cần gửi cảnh báo.",
                **result,
            }

        if _sidecar_caller is None:
            return 503, {"ok": False, "error": "Sidecar Zalo chưa sẵn sàng."}

        batch_payload = {
            "groupId": meta.get("targetGroupId") or "",
            "groupName": meta.get("targetGroupName") or "",
            "trigger": trigger,
            "mailType": "ton_bao_tri",
            "dryRun": effective_dry_run,
            "messages": [
                {
                    "msg": m["msg"],
                    "styles": m["styles"],
                    "mentions": m["mentions"],
                    "urgency": m["urgency"],
                    "caseCount": m["caseCount"],
                    "ruleName": m["ruleName"],
                }
                for m in messages
            ],
        }
        status_code, send_res = _sidecar_caller("POST", "/internal/send-batch", batch_payload, 120.0)
        sent_count = int(send_res.get("sent", 0)) if isinstance(send_res, dict) else 0
        sent_indices = send_res.get("sentIndices") if isinstance(send_res, dict) else []

        if status_code == 200 and not effective_dry_run and sent_indices:
            commit_sent_messages_to_state(messages, sent_indices)

        _last_run_meta.update({
            "last_run_at": now_iso,
            "last_trigger": trigger,
            "last_mode": "dry_run" if effective_dry_run else "live",
            "last_sent": sent_count,
            "last_alertable": result["summary"]["totalDueCases"],
            "last_error": "" if status_code == 200 else str((send_res or {}).get("error") or f"HTTP {status_code}"),
        })

        return status_code, {
            "ok": status_code == 200 and bool((send_res or {}).get("ok", False)),
            "dryRun": effective_dry_run,
            "sent": sent_count,
            "limited": bool((send_res or {}).get("limited", False)),
            "sentAt": (send_res or {}).get("sentAt"),
            "error": (send_res or {}).get("error") if status_code != 200 else None,
            "partialError": (send_res or {}).get("partialError"),
            **result,
        }
    except Exception as exc:
        log.exception("Lỗi chạy chu kỳ cảnh báo Tồn Bảo Trì: %s", exc)
        _last_run_meta["last_error"] = str(exc)
        return 500, {"ok": False, "error": str(exc)}
    finally:
        _run_lock.release()


def trigger_ton_alert_after_import(chi_nhanh: str) -> None:
    """
    Hook không chặn (fire-and-forget) gọi cuối _import_ton_bao_tri_file() và manual upload.
    Chỉ kích hoạt khi cấu hình bật auto_on_import=True và khớp chi nhánh đang theo dõi.
    """
    try:
        from modules.auth_app import _is_public_edition

        if _is_public_edition():
            return
    except Exception:
        pass

    cfg = load_ton_config()
    if not cfg.get("auto_on_import"):
        return
    if not _branches_match(chi_nhanh, cfg.get("branch", "SG01")):
        return

    def _worker():
        try:
            time.sleep(1.5)
            code, res = run_ton_alert_cycle(trigger="ton_auto_import")
            log.info(
                "Tự động quét Tồn Bảo Trì sau import (%s): HTTP %s, sent=%s, dryRun=%s",
                chi_nhanh,
                code,
                res.get("sent", 0),
                res.get("dryRun", True),
            )
        except Exception as exc:
            log.warning("Lỗi tự động quét Tồn Bảo Trì sau import: %s", exc)

    threading.Thread(target=_worker, daemon=True, name="ton-alert-after-import").start()


def run_th4_alert_cycle(
    trigger: str = "th4_manual",
    dry_run_override: bool | None = None,
    cfg_override: dict[str, Any] | None = None,
    bt_rows_override: list[dict[str, Any]] | None = None,
    tk_rows_override: list[dict[str, Any]] | None = None,
    member_ctx_override: dict[str, Any] | None = None,
    now_dt: datetime | None = None,
    slot_hhmm: str | None = None,
) -> tuple[int, dict[str, Any]]:
    """
    Thực thi 1 đợt tổng hợp & gửi Zalo TH 4 (Tồn Bảo Trì >24H & Tồn Triển Khai >72H).
    - `th4_first_update`: chỉ gửi 1 lần/ngày sau lần update đầu tiên.
    - `th4_interval`: gửi định kỳ mỗi N phút (do người dùng cấu hình).
    - `th4_daily` / `th4_daily_1715`: gửi đúng 1 lần/ngày cho từng mốc giờ tùy chọn trong `th4_daily_times`.
    - `th4_manual`: gửi ngay theo yêu cầu từ UI.
    Nếu 0 ca BT >24H và 0 ca TK >72H -> bỏ qua, KHÔNG gửi tin vào nhóm.
    """
    if not _run_lock.acquire(timeout=60.0):
        return 409, {"ok": False, "error": "Tiến trình cảnh báo Zalo đang bận, vui lòng thử lại sau."}

    try:
        now = now_dt or datetime.now(VN_TZ)
        today_str = now.strftime("%Y-%m-%d")
        cfg = load_ton_config()
        if cfg_override:
            merged_override = {**cfg, **cfg_override}
            if "th4_daily_time" in cfg_override and "th4_daily_times" not in cfg_override:
                merged_override.pop("th4_daily_times", None)
                if "th4_daily_enabled" not in cfg_override:
                    merged_override.pop("th4_daily_enabled", None)
            cfg = _sanitize_config(merged_override)

        if trigger != "th4_manual" and not cfg.get("th4_enabled", True):
            return 200, {"ok": True, "skipped": "TH4_DISABLED", "sent": 0}

        th4_state = load_th4_state()
        today_sent_slots = [
            str(s)
            for s in (th4_state.get("daily_slots_sent_today") or [])
            if str(s).startswith(f"{today_str} ")
        ]
        legacy_slot_key = str(th4_state.get("daily_slot_sent_key") or "")
        if legacy_slot_key.startswith(f"{today_str} ") and legacy_slot_key not in today_sent_slots:
            today_sent_slots.append(legacy_slot_key)

        daily_times_cfg = cfg.get("th4_daily_times") or []
        daily_hhmm = (
            str(slot_hhmm or "").strip()
            or (daily_times_cfg[0] if daily_times_cfg else str(cfg.get("th4_daily_time") or "").strip())
        )
        daily_slot_key = f"{today_str} {daily_hhmm}" if daily_hhmm else ""
        is_daily_trigger = trigger in ("th4_daily", "th4_daily_1715")

        if trigger == "th4_first_update":
            if not cfg.get("th4_send_on_first_update", True):
                return 200, {"ok": True, "skipped": "FIRST_UPDATE_DISABLED", "sent": 0}
            if th4_state.get("first_update_sent_date") == today_str:
                return 200, {"ok": True, "skipped": "ALREADY_SENT_FIRST_UPDATE_TODAY", "sent": 0}
        elif is_daily_trigger:
            if not cfg.get("th4_daily_enabled", True) or not daily_hhmm:
                return 200, {"ok": True, "skipped": "DAILY_TIME_DISABLED", "sent": 0}
            if daily_slot_key in today_sent_slots:
                return 200, {"ok": True, "skipped": "ALREADY_SENT_DAILY_SLOT_TODAY", "sent": 0}
        elif trigger == "th4_interval":
            if not cfg.get("th4_interval_enabled", False):
                return 200, {"ok": True, "skipped": "INTERVAL_DISABLED", "sent": 0}

        effective_dry_run = cfg["dry_run_mode"] if dry_run_override is None else bool(dry_run_override)
        member_ctx = (
            member_ctx_override
            if member_ctx_override is not None
            else fetch_sidecar_member_context(group_id=cfg.get("group_id", ""), refresh=False)
        )

        if bt_rows_override is None or tk_rows_override is None:
            supabase_db._cache_store.clear()
            supabase_db._cache_times.clear()

        if trigger == "th4_first_update":
            trig_label = f"Sau update đầu ngày {now.strftime('%H:%M')}"
        elif is_daily_trigger:
            trig_label = f"Đợt {daily_hhmm}"
        elif trigger == "th4_interval":
            trig_label = f"Định kỳ {int(cfg.get('th4_interval_minutes', 120))}p ({now.strftime('%H:%M')})"
        else:
            trig_label = f"Đợt {now.strftime('%H:%M')}"

        send_as_image = bool(cfg.get("th4_send_as_image", True))
        th4_res = evaluate_th4_alerts(
            cfg_override=cfg,
            member_ctx=member_ctx,
            bt_rows_override=bt_rows_override,
            tk_rows_override=tk_rows_override,
            now_dt=now,
            trigger_label=trig_label,
            include_image_preview=not send_as_image,
        )
        cases = th4_res["cases"]
        messages = th4_res["messages"]
        meta = th4_res["meta"]
        now_iso = now.isoformat()

        def _persist_th4_trigger_state() -> None:
            if trigger == "th4_first_update":
                th4_state["first_update_sent_date"] = today_str
                th4_state["first_update_sent_at"] = now_iso
                save_th4_state(th4_state, now_dt=now)
            elif is_daily_trigger and daily_slot_key:
                if daily_slot_key not in today_sent_slots:
                    today_sent_slots.append(daily_slot_key)
                th4_state["daily_slot_sent_key"] = daily_slot_key
                th4_state["daily_slot_sent_at"] = now_iso
                th4_state["daily_slots_sent_today"] = today_sent_slots
                save_th4_state(th4_state, now_dt=now)
            elif trigger == "th4_interval":
                th4_state["last_interval_sent_at"] = now_iso
                save_th4_state(th4_state, now_dt=now)

        # 0 ca BT >24H & 0 ca TK >72H -> bỏ qua, KHÔNG gửi tin vào nhóm
        if not cases or not messages:
            if not effective_dry_run:
                _persist_th4_trigger_state()
            _last_run_meta.update({
                "th4_last_run_at": now_iso,
                "th4_last_trigger": trigger,
                "th4_last_sent": 0,
                "th4_last_error": "",
            })
            return 200, {
                "ok": True,
                "dryRun": effective_dry_run,
                "sent": 0,
                "sendMode": "image" if send_as_image else "text",
                "skipped": "NO_OVERDUE_CASES",
                "message": f"Không có ca Tồn BT >{cfg['th4_bt_hours']}H hoặc Tồn TK >{cfg['th4_tk_hours']}H — bỏ qua không gửi tin.",
                "th4": th4_res,
            }

        if _sidecar_caller is None:
            return 503, {"ok": False, "error": "Sidecar Zalo chưa sẵn sàng."}

        if send_as_image:
            latest_dt = _parse_iso_datetime(str(meta.get("latestUpdatedAt") or ""))
            img_batches = build_th4_image_batches(
                cases,
                now,
                cfg,
                trigger_label=trig_label,
                latest_updated_dt=latest_dt,
            )
            if img_batches:
                first_img = img_batches[0]
                th4_res["imagePreview"] = {
                    "imageDataUrl": f"data:image/png;base64,{first_img['imageBase64']}",
                    "width": first_img["width"],
                    "height": first_img["height"],
                    "bytes": first_img["bytes"],
                    "caption": first_img["caption"],
                    "mentions": first_img["mentions"],
                    "pagesCount": len(img_batches),
                    "caseCount": first_img["caseCount"],
                }
                th4_res["summary"]["messages_count"] = len(img_batches)

            status_code = 200
            send_res: dict[str, Any] = {"ok": True, "sent": 0}
            sent_count = 0
            all_ok = len(img_batches) > 0
            for idx_b, b in enumerate(img_batches):
                img_payload = {
                    "groupId": meta.get("targetGroupId") or "",
                    "groupName": meta.get("targetGroupName") or "",
                    "msg": b["caption"],
                    "mentions": b["mentions"],
                    "imageBase64": b["imageBase64"],
                    "filename": b["filename"],
                    "width": b["width"],
                    "height": b["height"],
                    "trigger": trigger,
                    "mailType": "ton_bao_tri",
                    "ruleName": b["ruleName"],
                    "caseCount": b["caseCount"],
                    "dryRun": effective_dry_run,
                }
                status_code, res_item = _sidecar_caller("POST", "/internal/send-image", img_payload, 90.0)
                send_res = res_item if isinstance(res_item, dict) else {"ok": False, "error": f"HTTP {status_code}"}
                if status_code == 200 and bool(send_res.get("ok", False)):
                    if not effective_dry_run:
                        sent_count += max(1, int(send_res.get("sent") or 0))
                    if idx_b + 1 < len(img_batches) and not effective_dry_run:
                        time.sleep(0.8)
                else:
                    all_ok = False
                    break
            ok_send = all_ok
        else:
            batch_payload = {
                "groupId": meta.get("targetGroupId") or "",
                "groupName": meta.get("targetGroupName") or "",
                "trigger": trigger,
                "mailType": "ton_bao_tri",
                "dryRun": effective_dry_run,
                "messages": [
                    {
                        "msg": m["msg"],
                        "styles": m["styles"],
                        "mentions": m["mentions"],
                        "urgency": m["urgency"],
                        "caseCount": m["caseCount"],
                        "ruleName": m["ruleName"],
                    }
                    for m in messages
                ],
            }
            status_code, send_res = _sidecar_caller("POST", "/internal/send-batch", batch_payload, 120.0)
            sent_count = int(send_res.get("sent", 0)) if isinstance(send_res, dict) else 0
            ok_send = status_code == 200 and bool((send_res or {}).get("ok", False))

        if ok_send and not effective_dry_run:
            _persist_th4_trigger_state()

        _last_run_meta.update({
            "th4_last_run_at": now_iso,
            "th4_last_trigger": trigger,
            "th4_last_sent": sent_count,
            "th4_last_error": "" if ok_send else str((send_res or {}).get("error") or f"HTTP {status_code}"),
        })

        return status_code, {
            "ok": ok_send,
            "dryRun": effective_dry_run,
            "sent": sent_count,
            "sendMode": "image" if send_as_image else "text",
            "sentAt": (send_res or {}).get("sentAt") if isinstance(send_res, dict) else None,
            "error": (send_res or {}).get("error") if not ok_send and isinstance(send_res, dict) else None,
            "th4": th4_res,
            "th4State": load_th4_state(),
        }
    except Exception as exc:
        log.exception("Lỗi chạy chu kỳ cảnh báo TH 4 (BT >24H & TK >72H): %s", exc)
        _last_run_meta["th4_last_error"] = str(exc)
        return 500, {"ok": False, "error": str(exc)}
    finally:
        _run_lock.release()


def trigger_th4_after_update(chi_nhanh: str, source: str = "import") -> None:
    """
    Hook không chặn gọi sau khi cập nhật dữ liệu Tồn BT / Tồn TK.
    - Nếu `source == "qa_qs_import"` mà Lịch Trực Auto-Update đang chạy: bỏ qua vì Lịch Trực sẽ gọi sau khi đổ XONG cả BT + TK.
    - Chỉ gửi ĐÚNG 1 LẦN/NGÀY (sau lần update đầu tiên trong ngày).
    """
    try:
        from modules.auth_app import _is_public_edition

        if _is_public_edition():
            return
    except Exception:
        pass

    if source == "qa_qs_import":
        try:
            from modules import dashboard_ops_service

            if bool((dashboard_ops_service.get_lt_auto_status().get("state") or {}).get("running")):
                return
        except Exception:
            pass

    cfg = load_ton_config()
    if not cfg.get("th4_enabled", True) or not cfg.get("th4_send_on_first_update", True):
        return
    if not _branches_match(chi_nhanh, cfg.get("branch", "SG01")):
        return

    today_str = datetime.now(VN_TZ).strftime("%Y-%m-%d")
    if load_th4_state().get("first_update_sent_date") == today_str:
        return

    def _worker():
        try:
            time.sleep(2.0)
            code, res = run_th4_alert_cycle(trigger="th4_first_update")
            log.info(
                "Tự động quét TH 4 (BT >24H & TK >72H) sau update đầu ngày (%s/%s): HTTP %s, sent=%s, skipped=%s",
                chi_nhanh,
                source,
                code,
                res.get("sent", 0),
                res.get("skipped", ""),
            )
        except Exception as exc:
            log.warning("Lỗi tự động quét TH 4 sau update: %s", exc)

    threading.Thread(target=_worker, daemon=True, name="ton-th4-after-update").start()


def _compute_next_th4_daily_dt(daily_hhmm: str, now_vn: datetime) -> datetime | None:
    m = re.fullmatch(r"([01]?\d|2[0-3]):([0-5]\d)", str(daily_hhmm or "").strip())
    if not m:
        return None
    hh, mm = int(m.group(1)), int(m.group(2))
    target = now_vn.replace(hour=hh, minute=mm, second=0, microsecond=0)
    if target <= now_vn:
        target = target + timedelta(days=1)
    return target


def compute_next_th4_run(
    cfg: dict[str, Any],
    now_vn: datetime,
    last_th4_interval_mono: float = 0.0,
    now_mono: float = 0.0,
) -> tuple[datetime | None, str]:
    """Tính mốc chạy TH 4 gần nhất giữa Chu kỳ N phút và các Mốc giờ tùy chọn trong ngày."""
    if not cfg.get("th4_enabled", True):
        return None, ""
    candidates: list[tuple[datetime, str]] = []

    if cfg.get("th4_interval_enabled", False):
        iv_min = _clamp_int(cfg.get("th4_interval_minutes"), 120, 15, 720)
        iv_sec = iv_min * 60
        elapsed = (now_mono - last_th4_interval_mono) if last_th4_interval_mono > 0 else 0.0
        rem = max(0.0, iv_sec - elapsed)
        candidates.append((now_vn + timedelta(seconds=rem), f"Chu kỳ {iv_min} phút"))

    if cfg.get("th4_daily_enabled", True):
        for hhmm in cfg.get("th4_daily_times") or []:
            dt_t = _compute_next_th4_daily_dt(hhmm, now_vn)
            if dt_t is not None:
                candidates.append((dt_t, f"Mốc {hhmm}"))

    if not candidates:
        return None, ""
    candidates.sort(key=lambda x: x[0])
    return candidates[0]


def _scheduler_loop() -> None:
    last_tick = 0.0
    last_th4_interval_mono = 0.0
    last_th4_interval_min = 0

    while not _scheduler_stop_event.is_set():
        cfg = load_ton_config()
        sched_on = bool(cfg.get("schedule_enabled"))
        th4_on = bool(cfg.get("th4_enabled", True))
        th4_interval_on = bool(th4_on and cfg.get("th4_interval_enabled", False))
        th4_daily_times = list(cfg.get("th4_daily_times") or []) if (th4_on and cfg.get("th4_daily_enabled", True)) else []
        th4_sched_on = bool(th4_interval_on or th4_daily_times)

        if not sched_on and not th4_sched_on:
            _last_run_meta["next_schedule_at"] = None
            _last_run_meta["th4_next_daily_at"] = None
            _last_run_meta["th4_next_run_at"] = None
            _last_run_meta["th4_next_run_reason"] = ""
            last_tick = 0.0
            last_th4_interval_mono = 0.0
            last_th4_interval_min = 0
            _scheduler_wake_event.wait(timeout=30.0)
            _scheduler_wake_event.clear()
            continue

        wait_sec = 20.0

        # 1) Lịch định kỳ TH1–TH3 (mỗi N phút)
        if sched_on:
            interval_sec = max(300, int(cfg.get("schedule_interval_minutes", 15)) * 60)
            now_mono = time.monotonic()
            if last_tick == 0.0:
                last_tick = now_mono
            remaining = interval_sec - (now_mono - last_tick)
            if remaining <= 0:
                last_tick = time.monotonic()
                try:
                    run_ton_alert_cycle(trigger="ton_schedule")
                except Exception as exc:
                    log.warning("Lỗi lịch quét định kỳ Tồn Bảo Trì: %s", exc)
                remaining = interval_sec
            next_dt = datetime.now(VN_TZ) + timedelta(seconds=remaining)
            _last_run_meta["next_schedule_at"] = next_dt.isoformat()
            wait_sec = min(wait_sec, max(1.0, remaining))
        else:
            _last_run_meta["next_schedule_at"] = None
            last_tick = 0.0

        # 2) Lịch TH 4 theo chu kỳ N phút (linh hoạt, không cố định)
        if th4_interval_on:
            th4_iv_min = _clamp_int(cfg.get("th4_interval_minutes"), 120, 15, 720)
            th4_iv_sec = th4_iv_min * 60
            now_mono = time.monotonic()
            if last_th4_interval_mono == 0.0 or last_th4_interval_min != th4_iv_min:
                last_th4_interval_mono = now_mono
                last_th4_interval_min = th4_iv_min
            rem_th4 = th4_iv_sec - (now_mono - last_th4_interval_mono)
            if rem_th4 <= 0:
                last_th4_interval_mono = time.monotonic()
                try:
                    run_th4_alert_cycle(trigger="th4_interval")
                except Exception as exc:
                    log.warning("Lỗi lịch TH 4 chu kỳ %sp: %s", th4_iv_min, exc)
                rem_th4 = th4_iv_sec
            wait_sec = min(wait_sec, max(1.0, rem_th4))
        else:
            last_th4_interval_mono = 0.0
            last_th4_interval_min = 0

        # 3) Các mốc giờ tùy chọn trong ngày cho TH 4 (cửa sổ 5 phút chống lỡ nhịp)
        if th4_daily_times:
            now_vn = datetime.now(VN_TZ)
            today_str = now_vn.strftime("%Y-%m-%d")
            th4_st = load_th4_state()
            sent_today = set(
                str(s) for s in (th4_st.get("daily_slots_sent_today") or []) if str(s).startswith(f"{today_str} ")
            )
            legacy_sk = str(th4_st.get("daily_slot_sent_key") or "")
            if legacy_sk.startswith(f"{today_str} "):
                sent_today.add(legacy_sk)
            is_dry = bool(cfg.get("dry_run_mode", True))
            for hhmm in th4_daily_times:
                m_t = re.fullmatch(r"([01]?\d|2[0-3]):([0-5]\d)", hhmm)
                if not m_t:
                    continue
                hh, mm = int(m_t.group(1)), int(m_t.group(2))
                slot_dt = now_vn.replace(hour=hh, minute=mm, second=0, microsecond=0)
                delta_sec = (now_vn - slot_dt).total_seconds()
                slot_key = f"{today_str} {hhmm}"
                if (
                    0 <= delta_sec <= 300
                    and slot_key not in sent_today
                    and (not is_dry or slot_key not in _th4_dry_daily_slots_done)
                ):
                    try:
                        code_t4, _ = run_th4_alert_cycle(trigger="th4_daily", slot_hhmm=hhmm)
                        if is_dry and code_t4 == 200:
                            _th4_dry_daily_slots_done.add(slot_key)
                        sent_today.add(slot_key)
                    except Exception as exc:
                        log.warning("Lỗi lịch TH 4 mốc %s: %s", hhmm, exc)

        if th4_sched_on:
            nxt_th4, nxt_reason = compute_next_th4_run(
                cfg,
                datetime.now(VN_TZ),
                last_th4_interval_mono,
                time.monotonic(),
            )
            nxt_iso = nxt_th4.isoformat() if nxt_th4 else None
            _last_run_meta["th4_next_daily_at"] = nxt_iso
            _last_run_meta["th4_next_run_at"] = nxt_iso
            _last_run_meta["th4_next_run_reason"] = nxt_reason
        else:
            _last_run_meta["th4_next_daily_at"] = None
            _last_run_meta["th4_next_run_at"] = None
            _last_run_meta["th4_next_run_reason"] = ""

        # 4) TH 5: Nhắc sớm 3 mốc thực tế (09:00, 14:00, 17:00) cho BT >= 12H & TK >= 24H (tự đổ data trước khi gửi)
        th5_times = list(cfg.get("th5_daily_times") or []) if cfg.get("th5_enabled", True) else []
        if th5_times:
            now_vn5 = datetime.now(VN_TZ)
            today_str5 = now_vn5.strftime("%Y-%m-%d")
            th5_st = load_th5_state()
            sent_t5 = set(
                str(s) for s in (th5_st.get("daily_slots_sent_today") or []) if str(s).startswith(f"{today_str5} ")
            )
            for hhmm in th5_times:
                m_t = re.fullmatch(r"([01]?\d|2[0-3]):([0-5]\d)", hhmm)
                if not m_t:
                    continue
                hh, mm = int(m_t.group(1)), int(m_t.group(2))
                slot_dt = now_vn5.replace(hour=hh, minute=mm, second=0, microsecond=0)
                delta_sec = (now_vn5 - slot_dt).total_seconds()
                slot_key = f"{today_str5} {hhmm}"
                if 0 <= delta_sec <= 300 and slot_key not in sent_t5:
                    try:
                        run_th5_alert_cycle(trigger=f"th5_daily_{hhmm}", slot_hhmm=hhmm)
                        sent_t5.add(slot_key)
                    except Exception as exc:
                        log.warning("Lỗi lịch TH 5 mốc %s: %s", hhmm, exc)

        _scheduler_wake_event.wait(timeout=wait_sec)
        _scheduler_wake_event.clear()


def get_th5_state_path() -> str:
    return os.path.join(_get_runtime_dir(), "ton-alert-th5-state.json")


def load_th5_state() -> dict[str, Any]:
    path = get_th5_state_path()
    if os.path.isfile(path):
        try:
            with open(path, "r", encoding="utf-8") as f:
                raw = json.load(f)
            if isinstance(raw, dict):
                return raw
        except Exception:
            pass
    return {"daily_slots_sent_today": []}


def save_th5_state(state: dict[str, Any]) -> None:
    try:
        _atomic_write_json(get_th5_state_path(), state)
    except Exception as exc:
        log.warning("Không lưu được ton-alert-th5-state.json: %s", exc)


def run_th5_alert_cycle(
    *,
    trigger: str = "th5_manual",
    dry_run: bool = False,
    cfg_override: dict[str, Any] | None = None,
    slot_hhmm: str = "",
    skip_auto_pull: bool = False,
) -> tuple[int, dict[str, Any]]:
    """
    Chạy Rule TH 5: Nhắc sớm 3 mốc/ngày (09:00, 14:00, 17:00) cho BT >= 12H & TK >= 24H.
    - Tự động đổ data Tồn BT & Tồn TK mới nhất từ FPT Inside trước khi đánh giá và gửi Zalo
      (khi `th5_auto_pull_before_send=True` và không phải `dry_run`).
    - Render ảnh bảng Tồn + tag KTV giống TH4 và gửi qua sidecar Zalo.
    """
    cfg = _sanitize_config({**load_ton_config(), **(cfg_override or {})})
    now_vn = datetime.now(VN_TZ)
    today_str = now_vn.strftime("%Y-%m-%d")

    pulled_info: dict[str, Any] = {"attempted": False, "ok": False, "note": ""}
    if cfg.get("th5_auto_pull_before_send", True) and not dry_run and not skip_auto_pull:
        pulled_info["attempted"] = True
        try:
            from modules import dashboard_ops_service

            log.info("[TH5] Tự động đổ data Tồn BT & Tồn TK trước khi gửi mốc %s...", slot_hhmm or trigger)
            pull_res = dashboard_ops_service.run_lt_auto_update_cycle(
                branch=cfg.get("branch") or "SG01",
                include_ton_bt=True,
                include_ton_tk=True,
                trigger=f"th5_pre_pull_{slot_hhmm or 'manual'}",
            )
            pulled_info["ok"] = bool(isinstance(pull_res, dict) and pull_res.get("status") in ("done", "partial", None))
            pulled_info["note"] = "Đã đổ data mới nhất từ Inside"
        except Exception as exc:
            pulled_info["note"] = f"Đổ data trước khi gửi gặp lỗi ({exc}), dùng dữ liệu hiện có"
            log.warning("[TH5] %s", pulled_info["note"])

    # Xóa cache Supabase REST để đọc bản ghi mới nhất vừa đổ và nạp đầy đủ member_ctx cho tag KTV
    supabase_db._cache_store.clear()
    supabase_db._cache_times.clear()
    member_ctx = fetch_sidecar_member_context(group_id=cfg.get("group_id", ""), refresh=False)

    th5_eval_cfg = {
        **cfg,
        "th4_enabled": True,
        "th4_bt_hours": int(cfg.get("th5_bt_hours", 12)),
        "th4_tk_hours": int(cfg.get("th5_tk_hours", 24)),
        "_th4_inclusive": True,
    }
    eval_res = evaluate_th4_alerts(
        th5_eval_cfg,
        member_ctx=member_ctx,
        now_dt=datetime.now(VN_TZ),
        trigger_label=f"Nhắc sớm {slot_hhmm}" if slot_hhmm else "Nhắc sớm TH5",
        include_image_preview=False,
        inclusive=True,
    )
    cases = eval_res.get("cases") or []
    bt_h = int(cfg.get("th5_bt_hours", 12))
    tk_h = int(cfg.get("th5_tk_hours", 24))

    if not cases:
        if not dry_run and slot_hhmm:
            st = load_th5_state()
            slots = [s for s in (st.get("daily_slots_sent_today") or []) if str(s).startswith(f"{today_str} ")]
            sk = f"{today_str} {slot_hhmm}"
            if sk not in slots:
                slots.append(sk)
            save_th5_state({"daily_slots_sent_today": slots})
        return 200, {
            "ok": True,
            "sent": 0,
            "caseCount": 0,
            "pulledData": pulled_info,
            "message": f"Không có ca Tồn BT ≥{bt_h}H hoặc Tồn TK ≥{tk_h}H nào cần nhắc.",
        }

    now_eval = datetime.now(VN_TZ)
    latest_dt = _parse_iso_datetime(str((eval_res.get("meta") or {}).get("latestUpdatedAt") or ""))
    trigger_lbl = f"Nhắc sớm {slot_hhmm}" if slot_hhmm else "Nhắc sớm TH5"
    batches = build_th4_image_batches(
        cases,
        now_eval,
        th5_eval_cfg,
        trigger_label=trigger_lbl,
        latest_updated_dt=latest_dt,
    )
    summary_map = eval_res.get("summary") or {}
    bt_cnt = int(summary_map.get("bt_over_24h") or 0)
    tk_cnt = int(summary_map.get("tk_over_72h") or 0)
    if dry_run:
        return 200, {
            "ok": True,
            "dryRun": True,
            "sent": 0,
            "caseCount": len(cases),
            "btOverCount": bt_cnt,
            "tkOverCount": tk_cnt,
            "pulledData": pulled_info,
            "batches": len(batches),
        }

    if not _sidecar_caller:
        return 503, {"ok": False, "error": "Zalo Sidecar chưa sẵn sàng."}

    sent_cnt = 0
    for idx, b in enumerate(batches):
        caption_txt = str(b.get("caption") or "").replace(f">{bt_h}H", f"≥{bt_h}H").replace(f">{tk_h}H", f"≥{tk_h}H")
        payload = {
            "groupId": (eval_res.get("meta") or {}).get("targetGroupId") or cfg.get("group_id") or "",
            "groupName": (eval_res.get("meta") or {}).get("targetGroupName") or cfg.get("group_name") or "",
            "msg": caption_txt,
            "mentions": b.get("mentions") or [],
            "imageBase64": b["imageBase64"],
            "filename": f"Ton_TH5_BT{bt_h}H_TK{tk_h}H_{idx + 1}.png",
            "width": b.get("width"),
            "height": b.get("height"),
            "trigger": trigger,
            "mailType": "ton_bao_tri",
            "ruleName": f"TH5 · BT ≥{bt_h}H & TK ≥{tk_h}H",
            "caseCount": b.get("caseCount") or len(cases),
            "dryRun": False,
        }
        code, res = _sidecar_caller("POST", "/internal/send-image", payload, 90.0)
        if code == 200 and isinstance(res, dict) and res.get("ok"):
            sent_cnt += max(1, int(res.get("sent") or 0))
            if idx + 1 < len(batches):
                time.sleep(0.8)
        else:
            err = (res.get("error") if isinstance(res, dict) else str(res)) or f"HTTP {code}"
            return (code if code >= 400 else 502), {
                "ok": False,
                "sent": sent_cnt,
                "error": err,
                "pulledData": pulled_info,
            }

    if slot_hhmm:
        st = load_th5_state()
        slots = [s for s in (st.get("daily_slots_sent_today") or []) if str(s).startswith(f"{today_str} ")]
        sk = f"{today_str} {slot_hhmm}"
        if sk not in slots:
            slots.append(sk)
        save_th5_state({"daily_slots_sent_today": slots})

    return 200, {
        "ok": True,
        "sent": sent_cnt,
        "caseCount": len(cases),
        "btOverCount": bt_cnt,
        "tkOverCount": tk_cnt,
        "pulledData": pulled_info,
        "message": f"Đã gửi {sent_cnt} ảnh nhắc sớm TH5 (BT ≥{bt_h}H & TK ≥{tk_h}H · {len(cases)} ca) lên Zalo.",
    }


def ensure_ton_scheduler_started() -> None:
    global _scheduler_thread
    try:
        from modules.auth_app import _is_public_edition

        if _is_public_edition():
            return
    except Exception:
        pass
    if _scheduler_thread is not None and _scheduler_thread.is_alive():
        _scheduler_wake_event.set()
        return
    _scheduler_stop_event.clear()
    _scheduler_thread = threading.Thread(target=_scheduler_loop, daemon=True, name="ton-alert-scheduler")
    _scheduler_thread.start()


def maybe_autostart_ton_scheduler() -> None:
    cfg = load_ton_config()
    has_th5 = bool(cfg.get("th5_enabled", True)) and bool(cfg.get("th5_daily_times"))
    if cfg.get("schedule_enabled") or _has_th4_scheduled_trigger(cfg) or has_th5:
        ensure_ton_scheduler_started()

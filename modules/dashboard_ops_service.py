"""
dashboard_ops_service.py — Dịch vụ tổng hợp cho phân hệ Dashboard NextSu Ai:
1. Lịch Trực · Tra cứu Dashboard Theo Ngày (đối chiếu 1:1 chuẩn Tool KPI).
2. Tồn TK - BT (đọc trực tiếp từ Supabase REST `ton_tk` & `ton_bao_tri`, lọc theo chi nhánh).
3. Danh mục Nhân sự / Block / Đội trưởng đọc trực tiếp từ Google Sheet
   `MOBILE_APP_EMPLOYEE_SHEET_ID` (17QLc9..., GID 32204814).

Không ghi/đụng vào DB PostgreSQL của Tool KPI và không lưu PII/thông tin nhạy cảm ra đĩa.
"""

from __future__ import annotations

import csv
import io
import json
import logging
import os
import re
import tempfile
import threading
import time
import unicodedata
from datetime import date, datetime, timedelta, timezone
from typing import Any

import requests

import config
from modules import branch_manager, captain_manager, supabase_db

log = logging.getLogger("dashboard_ops")

VN_TZ = timezone(timedelta(hours=7))

DEFAULT_THRESHOLDS: dict[str, float] = {
    "tiLeTrucMin": 50.0,
    "tonPerNsMax": 5.0,
}

_EMPTY_MARKERS = frozenset({"", "NAN", "NONE", "NULL", "-", "—"})
_BLOCK_SUFFIX_RE = re.compile(r"\s*-\s*L\d+.*$", re.IGNORECASE)
_DATE_EXTRACT_RE = re.compile(r"(\d{1,4})[/\-](\d{1,2})[/\-](\d{1,4})")

_sheet_cache_lock = threading.Lock()
_sheet_cache: dict[tuple[str, str], tuple[float, list[str], list[list[str]]]] = {}
_threshold_lock = threading.Lock()


# ─────────────────────────────────────────────────────────────────────────────
#  TIỆN ÍCH CHUẨN HÓA & NGƯỠNG MÀU BỀN VỮNG
# ─────────────────────────────────────────────────────────────────────────────
def _thresholds_path() -> str:
    return os.path.join(config.get_app_dir(), "runtime", "lich_truc_thresholds.json")


def _atomic_write_json(path: str, payload: Any) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp_path = f"{path}.tmp.{os.getpid()}.{int(time.time() * 1000)}"
    with open(tmp_path, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
    os.replace(tmp_path, path)


def get_thresholds() -> dict[str, float]:
    """Đọc ngưỡng cảnh báo màu cho bảng Lịch Trực (bền vững trên đĩa)."""
    with _threshold_lock:
        path = _thresholds_path()
        if os.path.isfile(path):
            try:
                with open(path, "r", encoding="utf-8") as f:
                    raw = json.load(f)
                if isinstance(raw, dict):
                    return {
                        "tiLeTrucMin": _clamp_float(raw.get("tiLeTrucMin"), 50.0, 0.0, 100.0),
                        "tonPerNsMax": _clamp_float(raw.get("tonPerNsMax"), 5.0, 0.1, 200.0),
                    }
            except Exception as exc:
                log.warning("Không đọc được lich_truc_thresholds.json (%s), dùng mặc định.", exc)
        return dict(DEFAULT_THRESHOLDS)


def save_thresholds(ti_le_truc_min: Any, ton_per_ns_max: Any) -> dict[str, float]:
    """Kiểm tra và lưu 2 ngưỡng cảnh báo màu xuống file runtime JSON."""
    payload = {
        "tiLeTrucMin": _clamp_float(ti_le_truc_min, 50.0, 0.0, 100.0),
        "tonPerNsMax": _clamp_float(ton_per_ns_max, 5.0, 0.1, 200.0),
    }
    with _threshold_lock:
        _atomic_write_json(_thresholds_path(), payload)
    return payload


def _clamp_float(val: Any, default: float, lo: float, hi: float) -> float:
    try:
        num = float(val)
    except (TypeError, ValueError):
        return default
    if num != num:  # NaN
        return default
    return round(max(lo, min(hi, num)), 2)


def _clean_text(val: Any) -> str:
    if val is None:
        return ""
    s = unicodedata.normalize("NFC", str(val).strip())
    if s.upper() in _EMPTY_MARKERS:
        return ""
    return s


def _norm_key(val: Any) -> str:
    s = _clean_text(val).lower()
    s = s.replace("đ", "d")
    nfd = unicodedata.normalize("NFD", s)
    s = "".join(ch for ch in nfd if unicodedata.category(ch) != "Mn")
    return re.sub(r"\s+", " ", s).strip()


def _clean_block_name(raw: Any, ns: str = "", hr_map: dict[str, dict[str, Any]] | None = None) -> str:
    """Làm sạch tên Block: bỏ hậu tố '- L1/- L2...' và fallback sang hr_map[ns]."""
    raw_s = _clean_text(raw)
    cleaned = _BLOCK_SUFFIX_RE.sub("", raw_s).strip()
    if cleaned and cleaned.upper() not in _EMPTY_MARKERS:
        return cleaned
    if hr_map and ns:
        info = _lookup_hr(hr_map, ns)
        if info and info.get("block"):
            return str(info["block"])
    return "(Không xác định)"


def _lookup_hr(hr_map: dict[str, dict[str, Any]], key: str) -> dict[str, Any]:
    k = _clean_text(key).upper()
    if not k:
        return {}
    if k in hr_map:
        return hr_map[k]
    if "@" in k:
        short = k.split("@", 1)[0].strip()
        if short in hr_map:
            return hr_map[short]
    return {}


def _parse_date_only(val: Any) -> date | None:
    s = _clean_text(val)
    if not s or "chưa có lịch hẹn" in s.lower():
        return None
    m = _DATE_EXTRACT_RE.search(s)
    if not m:
        return None
    p1, p2, p3 = int(m.group(1)), int(m.group(2)), int(m.group(3))
    if p1 > 1000:
        year, month, day = p1, p2, p3
    else:
        day, month, year = p1, p2, p3
    try:
        return date(year, month, day)
    except ValueError:
        return None


def _parse_vn_datetime(val: Any) -> datetime | None:
    s = _clean_text(val)
    if not s:
        return None
    for fmt in (
        "%d/%m/%Y %H:%M:%S",
        "%d/%m/%Y %H:%M",
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%d %H:%M",
        "%d-%m-%Y %H:%M:%S",
        "%d-%m-%Y %H:%M",
        "%d/%m/%Y",
        "%Y-%m-%d",
    ):
        try:
            return datetime.strptime(s, fmt).replace(tzinfo=VN_TZ)
        except ValueError:
            continue
    try:
        iso = s[:-1] + "+00:00" if s.endswith("Z") else s
        dt = datetime.fromisoformat(iso)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=VN_TZ)
        return dt.astimezone(VN_TZ)
    except Exception:
        return None


def _calc_hours_elapsed(created_raw: str, now: datetime, fallback_raw: str = "") -> float:
    dt = _parse_vn_datetime(created_raw)
    if dt is not None:
        return round((now - dt).total_seconds() / 3600.0, 1)
    if fallback_raw:
        try:
            return round(float(fallback_raw), 1)
        except (TypeError, ValueError):
            pass
    return 0.0


def _pick_field(row_dict: dict[str, Any], candidates: list[str]) -> str:
    if not isinstance(row_dict, dict):
        return ""
    for cand in candidates:
        if cand in row_dict:
            v = _clean_text(row_dict.get(cand))
            if v:
                return v
    norm_lookup: dict[str, Any] = {}
    for k, v in row_dict.items():
        nk = _norm_key(k)
        if nk not in norm_lookup:
            norm_lookup[nk] = v
    for cand in candidates:
        nk = _norm_key(cand)
        if nk in norm_lookup:
            v = _clean_text(norm_lookup[nk])
            if v:
                return v
    return ""


# ─────────────────────────────────────────────────────────────────────────────
#  ĐỌC GOOGLE SHEET (NHÂN SỰ 17QLc9... & LỊCH TRỰC 1qd8O1...)
# ─────────────────────────────────────────────────────────────────────────────
def _fetch_google_sheet_via_gspread(sheet_id: str, gid: str) -> list[list[str]] | None:
    sa_file = (os.getenv("GOOGLE_SERVICE_ACCOUNT_FILE") or os.getenv("GOOGLE_APPLICATION_CREDENTIALS") or "").strip()
    sa_json = (os.getenv("GOOGLE_SERVICE_ACCOUNT_JSON") or "").strip()
    if not sa_file and not sa_json:
        return None
    try:
        import gspread
        from google.oauth2.service_account import Credentials
    except ImportError:
        return None

    scopes = ["https://www.googleapis.com/auth/spreadsheets.readonly"]
    try:
        if sa_json:
            creds = Credentials.from_service_account_info(json.loads(sa_json), scopes=scopes)
        else:
            if not os.path.isabs(sa_file):
                sa_file = os.path.join(config.get_app_dir(), sa_file)
            if not os.path.isfile(sa_file):
                return None
            creds = Credentials.from_service_account_file(sa_file, scopes=scopes)
        client = gspread.authorize(creds)
        spreadsheet = client.open_by_key(sheet_id)
        gid_int = int(str(gid or "0").strip() or "0")
        for ws in spreadsheet.worksheets():
            if ws.id == gid_int:
                rows = ws.get_all_values(value_render_option="FORMATTED_VALUE")
                return [[str(c) if c is not None else "" for c in r] for r in rows]
    except Exception as exc:
        log.debug("Service Account đọc sheet %s (gid=%s) không khả dụng (%s), chuyển fallback CSV.", sheet_id[:6], gid, exc)
    return None


def _fetch_google_sheet_via_csv(sheet_id: str, gid: str) -> list[list[str]]:
    url = f"https://docs.google.com/spreadsheets/d/{sheet_id}/export?format=csv&gid={gid}"
    resp = requests.get(url, timeout=15)
    if resp.status_code != 200:
        raise RuntimeError(f"Google Sheet HTTP {resp.status_code} (gid={gid})")
    text = resp.content.decode("utf-8-sig", errors="replace")
    if text.lstrip().lower().startswith("<!doctype") or text.lstrip().lower().startswith("<html"):
        raise RuntimeError(f"Google Sheet không trả về CSV hợp lệ (gid={gid})")
    return list(csv.reader(io.StringIO(text)))


def fetch_google_sheet_table(
    sheet_id: str,
    gid: str,
    *,
    force: bool = False,
    ttl: int = 120,
) -> tuple[list[str], list[list[str]], float]:
    """Đọc bảng từ Google Sheet với TTL cache (ưu tiên Service Account, fallback CSV)."""
    cache_key = (str(sheet_id).strip(), str(gid).strip())
    now = time.time()
    if not force:
        with _sheet_cache_lock:
            cached = _sheet_cache.get(cache_key)
            if cached and (now - cached[0]) < ttl:
                return cached[1], cached[2], cached[0]

    all_rows = _fetch_google_sheet_via_gspread(cache_key[0], cache_key[1])
    if all_rows is None:
        all_rows = _fetch_google_sheet_via_csv(cache_key[0], cache_key[1])

    headers = [str(c).strip() for c in all_rows[0]] if all_rows else []
    body = all_rows[1:] if len(all_rows) > 1 else []
    fetched_ts = time.time()
    with _sheet_cache_lock:
        _sheet_cache[cache_key] = (fetched_ts, headers, body)
    return headers, body, fetched_ts


def _col_index(headers: list[str], candidates: list[str], default_idx: int | None = None) -> int | None:
    norm_headers = [_norm_key(h) for h in headers]
    for cand in candidates:
        nc = _norm_key(cand)
        if nc in norm_headers:
            return norm_headers.index(nc)
    if default_idx is not None and 0 <= default_idx < len(headers):
        return default_idx
    return default_idx


def _cell(row: list[str], idx: int | None) -> str:
    if idx is None or idx < 0 or idx >= len(row):
        return ""
    return _clean_text(row[idx])


def _load_hr_directory(branch: str = "SG01", force: bool = False) -> tuple[dict[str, dict[str, Any]], dict[str, dict[str, Any]], list[str], dict[str, Any]]:
    """
    Đọc danh bạ Nhân sự / Block / Đội trưởng từ Google Sheet
    MOBILE_APP_EMPLOYEE_SHEET_ID (17QLc9..., GID 32204814).
    """
    sheet_id = getattr(config, "MOBILE_APP_EMPLOYEE_SHEET_ID", "") or getattr(config, "SHEET_ID", "")
    gid = getattr(config, "MOBILE_APP_EMPLOYEE_SHEET_GID", "32204814") or "32204814"
    headers, rows, fetched_ts = fetch_google_sheet_table(sheet_id, gid, force=force, ttl=300)

    idx_partner = _col_index(headers, ["Đối tác", "Doi tac"], 2)
    idx_block = _col_index(headers, ["Block"], 3)
    idx_name = _col_index(headers, ["Họ Tên NV", "Ho ten NV"], 4)
    idx_code = _col_index(headers, ["Mã NV", "Ma NV"], 5)
    idx_acc = _col_index(headers, ["Inside Account", "Account"], 6)
    idx_email = _col_index(headers, ["Email", "Mail"], 10)
    idx_status = _col_index(headers, ["Tình trạng Tài khoản", "Tinh trang Tai khoan"], 12)
    idx_lead = _col_index(headers, ["Họ tên Đội trưởng", "Ho ten Doi truong"], 24)

    cap_data = captain_manager.get_captains(branch=branch)
    emp_to_captain = cap_data.get("emp_to_captain", {})

    hr_map: dict[str, dict[str, Any]] = {}
    block_agg: dict[str, dict[str, Any]] = {}
    valid_rows = 0
    active_rows = 0

    for row in rows:
        acc = _cell(row, idx_acc).upper()
        ma_nv = _cell(row, idx_code).upper()
        email = _cell(row, idx_email).upper()
        name = _cell(row, idx_name)
        if not (acc or ma_nv or email or name):
            continue

        valid_rows += 1
        partner = _cell(row, idx_partner)
        block_raw = _cell(row, idx_block)
        block_clean = _BLOCK_SUFFIX_RE.sub("", block_raw).strip() if block_raw else ""
        doi_truong = _cell(row, idx_lead) or (emp_to_captain.get(acc, "") if acc else "")
        status_raw = _cell(row, idx_status).upper()
        is_active = status_raw in ("ACTIVE", "BÌNH THƯỜNG", "BINH THUONG", "")
        if is_active:
            active_rows += 1

        info = {
            "acc": acc,
            "ma_nv": ma_nv,
            "email": email,
            "name": name,
            "partner": partner,
            "block": block_clean,
            "truong": doi_truong,
            "is_active": is_active,
        }
        if acc:
            hr_map[acc] = info
        if ma_nv:
            hr_map[ma_nv] = info
        if email:
            hr_map[email] = info
            short_mail = email.split("@", 1)[0].strip()
            if short_mail and short_mail not in hr_map:
                hr_map[short_mail] = info

        if block_clean:
            agg = block_agg.setdefault(
                block_clean,
                {"truongActive": "", "truongAny": "", "activeCount": 0, "totalCount": 0},
            )
            agg["totalCount"] += 1
            if not agg["truongAny"] and doi_truong:
                agg["truongAny"] = doi_truong
            if is_active:
                agg["activeCount"] += 1
                if not agg["truongActive"] and doi_truong:
                    agg["truongActive"] = doi_truong

    ns_by_block: dict[str, dict[str, Any]] = {}
    lead_set: set[str] = set()
    for blk, agg in block_agg.items():
        lead = agg["truongActive"] or agg["truongAny"] or "(chưa rõ)"
        if lead and lead != "(chưa rõ)":
            lead_set.add(lead)
        ns_by_block[blk] = {
            "truong": lead,
            "activeCount": agg["activeCount"],
            "totalCount": agg["totalCount"],
        }

    for info in hr_map.values():
        tr = info.get("truong") or ""
        if tr and tr != "(chưa rõ)":
            lead_set.add(tr)

    meta = {
        "hrTotalCount": valid_rows,
        "hrActiveCount": active_rows,
        "hrFetchedAt": datetime.fromtimestamp(fetched_ts, tz=VN_TZ).strftime("%d/%m/%Y %H:%M:%S"),
    }
    return ns_by_block, hr_map, sorted(lead_set), meta


# ─────────────────────────────────────────────────────────────────────────────
#  ĐỌC & CHUẨN HÓA DỮ LIỆU TỒN TK & TỒN BT TỪ SUPABASE REST (SUPABASE_URL)
# ─────────────────────────────────────────────────────────────────────────────
def _resolve_doi_truong(
    ns: str,
    block: str,
    hr_map: dict[str, dict[str, Any]],
    ns_by_block: dict[str, dict[str, Any]],
) -> str:
    info = _lookup_hr(hr_map, ns)
    lead = info.get("truong") or ns_by_block.get(block, {}).get("truong") or ""
    return lead or "(chưa rõ)"


def _unwrap_record_data(rec: dict[str, Any]) -> dict[str, Any]:
    if isinstance(rec.get("data"), dict):
        return rec["data"]
    return rec


def _load_parsed_ton_tickets(
    branch: str,
    ns_by_block: dict[str, dict[str, Any]],
    hr_map: dict[str, dict[str, Any]],
    *,
    force: bool = False,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Đọc `ton_tk` và `ton_bao_tri` từ Supabase REST theo chi nhánh và chuẩn hóa thống nhất."""
    target_branch = (branch or "SG01").strip() or "SG01"
    if force:
        supabase_db._cache_store.clear()
        supabase_db._cache_times.clear()

    raw_tk = supabase_db.fetch_all_records("ton_tk", limit=50000, branch=target_branch)
    raw_bt = supabase_db.fetch_all_records("ton_bao_tri", limit=50000, branch=target_branch)
    now = datetime.now(VN_TZ)

    tk_list: list[dict[str, Any]] = []
    for idx, rec in enumerate(raw_tk, start=1):
        d = _unwrap_record_data(rec)
        ns = _pick_field(d, ["Nhân sự", "Nhân viên", "nhan_vien"]).upper()
        block_ns = _pick_field(d, ["Block nhân sự", "Block nhân viên", "Block nhận sự"])
        block_raw = _pick_field(d, ["Block"])
        block = _clean_block_name(block_ns or block_raw, ns, hr_map)
        doi_truong = _resolve_doi_truong(ns, block, hr_map, ns_by_block)

        hen_xanh = _pick_field(d, ["TG Hẹn xanh", "Ngày hẹn Xanh"])
        hen_do = _pick_field(d, ["TG Hẹn đỏ", "Ngày hẹn đỏ"])
        hen_raw = hen_xanh or hen_do or "Chưa có lịch hẹn"
        dt_hen = _parse_date_only(hen_raw)

        created_raw = _pick_field(d, ["TG tạo PTC", "Thời gian tạo", "TG Tạo"])
        ton_hrs = _calc_hours_elapsed(created_raw, now)
        note_raw = _pick_field(d, ["Ghi chú triển khai TIN/PNC", "Ghi chú triển khai", "Ghi chú"])
        has_note = bool(note_raw)

        tk_list.append({
            "id": f"TK_{idx}",
            "type": "TK",
            "typeLabel": "Triển Khai",
            "soHd": _pick_field(d, ["Số HĐ", "Số hợp đồng", "so_hd"]),
            "tenKh": _pick_field(d, ["Tên KH", "Tên Khách Hàng", "Khách Hàng"]),
            "block": block,
            "doiTruong": doi_truong,
            "nhanSu": ns,
            "loaiGd": _pick_field(d, ["Loại triển khai", "Loại giao dịch", "Đơn hàng & Dịch Vụ"]),
            "createdAt": created_raw,
            "tonHrs": ton_hrs,
            "isOver72h": ton_hrs > 72.0,
            "isOver24h": ton_hrs > 24.0,
            "hasNote": has_note,
            "noteStatus": "Có ghi chú" if has_note else "Chưa ghi chú",
            "noteContent": note_raw,
            "henRaw": hen_raw,
            "dtHen": dt_hen,
        })

    bt_list: list[dict[str, Any]] = []
    for idx, rec in enumerate(raw_bt, start=1):
        d = _unwrap_record_data(rec)
        ns = _pick_field(d, ["Nhân sự", "Nhân viên", "S", "nhan_vien"]).upper()
        block_raw = _pick_field(d, ["Block nhân sự", "Block nhân viên", "Block"])
        block = _clean_block_name(block_raw, ns, hr_map)
        doi_truong = _resolve_doi_truong(ns, block, hr_map, ns_by_block)

        hen_xanh = _pick_field(d, ["Ngày hẹn Xanh", "TG Hẹn xanh"])
        hen_do = _pick_field(d, ["Ngày hẹn đỏ", "TG Hẹn đỏ"])
        hen_raw = hen_xanh or hen_do or "Chưa có lịch hẹn"
        dt_hen = _parse_date_only(hen_raw)

        created_raw = _pick_field(d, ["Thời gian tạo", "TG Tạo", "TG tạo"])
        fallback_hrs = _pick_field(d, ["Tồn giờ", "Giờ tồn"])
        ton_hrs = _calc_hours_elapsed(created_raw, now, fallback_raw=fallback_hrs)

        note_cc = _pick_field(d, ["Ghi Chú CC", "Ghi chú CC"])
        note_ktv = _pick_field(d, ["Ghi Chú KTV Gần Nhất", "Ghi chú KTV"])
        parts: list[str] = []
        if note_cc:
            parts.append(f"Ghi chú CC: {note_cc}")
        if note_ktv:
            parts.append(f"Ghi chú KTV: {note_ktv}")
        note_raw = "\n".join(parts)
        has_note = bool(parts)

        bt_list.append({
            "id": f"BT_{idx}",
            "type": "BT",
            "typeLabel": "Bảo Trì",
            "soHd": _pick_field(d, ["Số HĐ", "Số hợp đồng", "so_hd"]),
            "tenKh": _pick_field(d, ["Tên đầy đủ", "Tên KH", "Khách Hàng"]),
            "block": block,
            "doiTruong": doi_truong,
            "nhanSu": ns,
            "loaiGd": _pick_field(d, ["TTSCBĐ 1", "TTSCBĐ", "Tình trạng", "Loại checklist"]) or "Sự cố bảo trì",
            "createdAt": created_raw,
            "tonHrs": ton_hrs,
            "isOver72h": ton_hrs > 72.0,
            "isOver24h": ton_hrs > 24.0,
            "hasNote": has_note,
            "noteStatus": "Có Thông Tin" if has_note else "Chưa có Thông Tin",
            "noteContent": note_raw,
            "henRaw": hen_raw,
            "dtHen": dt_hen,
        })

    return tk_list, bt_list


def _merge_team_leads(base_leads: list[str], extra_leads: list[str]) -> list[str]:
    merged = {x.strip() for x in [*base_leads, *extra_leads] if x and x.strip()}
    has_unknown = "(chưa rõ)" in merged
    merged.discard("(chưa rõ)")
    out = sorted(merged)
    if has_unknown:
        out.append("(chưa rõ)")
    return out


# ─────────────────────────────────────────────────────────────────────────────
#  1. LỊCH TRỰC — TRA CỨU DASHBOARD THEO NGÀY (CHUẨN TOOL KPI)
# ─────────────────────────────────────────────────────────────────────────────
def _parse_int_field(val: str) -> int | None:
    m = re.search(r"\d+", str(val or ""))
    return int(m.group(0)) if m else None


def _compute_shift_counts_for_date(
    lt_rows: list[list[str]],
    target_date: date,
    hr_map: dict[str, dict[str, Any]],
) -> dict[str, int]:
    """Đếm số nhân sự trực CA1/1 theo từng Block cho một ngày cụ thể."""
    day_col = 4 + target_date.day
    counts: dict[str, int] = {}
    for vals in lt_rows:
        if len(vals) < 38 or day_col >= len(vals):
            continue
        row_month = _parse_int_field(vals[36])
        row_year = _parse_int_field(vals[37])
        if row_month != target_date.month or row_year != target_date.year:
            continue
        shift = _clean_text(vals[day_col]).upper()
        if shift not in ("CA1", "1"):
            continue
        mail = _clean_text(vals[0]).upper()
        code = _clean_text(vals[1]).upper()
        raw_b = _clean_text(vals[4])
        info = _lookup_hr(hr_map, mail) or _lookup_hr(hr_map, code)
        block = _clean_block_name(info.get("block") or raw_b, mail or code, hr_map)
        counts[block] = counts.get(block, 0) + 1
    return counts


def _collect_off_staff_for_date(
    lt_rows: list[list[str]],
    target_date: date,
    hr_map: dict[str, dict[str, Any]],
    ns_by_block: dict[str, dict[str, Any]],
) -> list[dict[str, str]]:
    """Thu thập danh sách nhân sự có ca O (nghỉ trực) trong ngày tra cứu."""
    day_col = 4 + target_date.day
    off_list: list[dict[str, str]] = []
    for vals in lt_rows:
        if len(vals) < 38 or day_col >= len(vals):
            continue
        row_month = _parse_int_field(vals[36])
        row_year = _parse_int_field(vals[37])
        if row_month != target_date.month or row_year != target_date.year:
            continue
        if _clean_text(vals[day_col]).upper() != "O":
            continue

        mail = _clean_text(vals[0])
        code = _clean_text(vals[1])
        name = _clean_text(vals[2])
        partner = _clean_text(vals[3])
        raw_b = _clean_text(vals[4])

        info = _lookup_hr(hr_map, mail) or _lookup_hr(hr_map, code)
        clean_b = _clean_block_name(info.get("block") or raw_b, mail or code, hr_map)
        doi_truong = info.get("truong") or ns_by_block.get(clean_b, {}).get("truong") or "(chưa rõ)"
        status = "Active" if info.get("is_active", True) else "Inactive"

        off_list.append({
            "code": code,
            "name": name or info.get("name", ""),
            "mail": mail,
            "partner": partner or info.get("partner", ""),
            "block": clean_b,
            "doiTruong": doi_truong,
            "caTruc": "O",
            "status": status,
        })

    off_list.sort(key=lambda x: (x["doiTruong"], x["block"], x["name"]))
    return off_list


def _ratio_or_inf(numerator: int, denominator: int) -> float | str:
    if denominator > 0:
        return round(numerator / denominator, 2)
    return "∞" if numerator > 0 else 0


def _count_ton_slices(tickets: list[dict[str, Any]], d0: date, d1: date, d2: date) -> tuple[dict[str, int], dict[str, int], dict[str, int], dict[str, int]]:
    tot: dict[str, int] = {}
    s0: dict[str, int] = {}
    s1: dict[str, int] = {}
    s2: dict[str, int] = {}
    for t in tickets:
        b = t["block"]
        tot[b] = tot.get(b, 0) + 1
        dt_h = t.get("dtHen")
        if dt_h is None or dt_h <= d0:
            s0[b] = s0.get(b, 0) + 1
        elif dt_h == d1:
            s1[b] = s1.get(b, 0) + 1
        elif dt_h == d2:
            s2[b] = s2.get(b, 0) + 1
    return tot, s0, s1, s2


def get_lich_truc_dashboard(
    date_str: str | None = None,
    branch: str = "SG01",
    force: bool = False,
) -> dict[str, Any]:
    """Tổng hợp Dashboard Lịch Trực Theo Ngày (tái sử dụng dữ liệu Supabase ton_tk & ton_bao_tri)."""
    today_vn = datetime.now(VN_TZ).date()
    if date_str:
        try:
            d0 = datetime.strptime(date_str.strip(), "%Y-%m-%d").date()
        except ValueError:
            d0 = today_vn
    else:
        d0 = today_vn
    d1 = d0 + timedelta(days=1)
    d2 = d0 + timedelta(days=2)

    target_branch = (branch or "SG01").strip() or "SG01"
    ns_by_block, hr_map, base_leads, hr_meta = _load_hr_directory(branch=target_branch, force=force)
    tk_list, bt_list = _load_parsed_ton_tickets(target_branch, ns_by_block, hr_map, force=force)

    lt_sheet_id = getattr(config, "LICH_TRUC_SHEET_ID", "1qd8O1bqbtHmbPUO_HhZv07YS9c27bo1QMWh4yvmQr2U")
    lt_gid = getattr(config, "LICH_TRUC_SHEET_GID", "0")
    _, lt_rows, lt_ts = fetch_google_sheet_table(lt_sheet_id, lt_gid, force=force, ttl=120)

    lt_month_rows = sum(
        1
        for vals in lt_rows
        if len(vals) >= 38
        and _parse_int_field(vals[36]) == d0.month
        and _parse_int_field(vals[37]) == d0.year
    )

    d0_shifts = _compute_shift_counts_for_date(lt_rows, d0, hr_map)
    d1_shifts = _compute_shift_counts_for_date(lt_rows, d1, hr_map)
    d2_shifts = _compute_shift_counts_for_date(lt_rows, d2, hr_map)
    off_staff_list = _collect_off_staff_for_date(lt_rows, d0, hr_map, ns_by_block)

    tot_tk_map, tk_0_map, tk_1_map, tk_2_map = _count_ton_slices(tk_list, d0, d1, d2)
    tot_bt_map, bt_0_map, bt_1_map, bt_2_map = _count_ton_slices(bt_list, d0, d1, d2)

    all_blocks = sorted(
        set(ns_by_block.keys())
        | set(d0_shifts.keys())
        | set(tot_tk_map.keys())
        | set(tot_bt_map.keys())
    )

    summary_table: list[dict[str, Any]] = []
    for block in all_blocks:
        if not block or block in ("nan", "(Không xác định)"):
            continue
        ns_info = ns_by_block.get(block, {"truong": "(chưa rõ)", "activeCount": 0})
        sl_active = int(ns_info.get("activeCount", 0))
        doi_truong = ns_info.get("truong") or "(chưa rõ)"

        tot_tk = tot_tk_map.get(block, 0)
        tot_bt = tot_bt_map.get(block, 0)
        tot_all = tot_tk + tot_bt

        ca1_0 = d0_shifts.get(block, 0)
        tk_0 = tk_0_map.get(block, 0)
        bt_0 = bt_0_map.get(block, 0)
        ton_0 = tk_0 + bt_0

        ti_le_truc = round((ca1_0 / sl_active) * 100.0, 1) if sl_active > 0 else 0.0
        ton_per_ns = _ratio_or_inf(ton_0, ca1_0)
        ton_du_kien = _ratio_or_inf(tot_all, sl_active)

        ca1_1 = d1_shifts.get(block, 0)
        ton_1 = tk_1_map.get(block, 0) + bt_1_map.get(block, 0)
        ton_du_kien_1 = _ratio_or_inf(ton_1, ca1_1)

        ca1_2 = d2_shifts.get(block, 0)
        ton_2 = tk_2_map.get(block, 0) + bt_2_map.get(block, 0)
        ton_du_kien_2 = _ratio_or_inf(ton_2, ca1_2)

        summary_table.append({
            "block": block,
            "doiTruong": doi_truong,
            "slActive": sl_active,
            "totTK": tot_tk,
            "totBT": tot_bt,
            "totAll": tot_all,
            "tonTK0": tk_0,
            "tonBT0": bt_0,
            "ton0": ton_0,
            "ca1Ngay0": ca1_0,
            "tiLeTruc": ti_le_truc,
            "tonPerNs": ton_per_ns,
            "tonDuKien": ton_du_kien,
            "ca1Ngay1": ca1_1,
            "ton1": ton_1,
            "tonDuKien1": ton_du_kien_1,
            "ca1Ngay2": ca1_2,
            "ton2": ton_2,
            "tonDuKien2": ton_du_kien_2,
        })

    team_leads = _merge_team_leads(
        base_leads,
        [r["doiTruong"] for r in summary_table] + [s["doiTruong"] for s in off_staff_list],
    )

    return {
        "generatedAt": datetime.now(VN_TZ).strftime("%d/%m/%Y %H:%M"),
        "branch": target_branch,
        "queryDate": d0.isoformat(),
        "date0": d0.strftime("%d/%m/%Y"),
        "date1": d1.strftime("%d/%m/%Y"),
        "date2": d2.strftime("%d/%m/%Y"),
        "ca1Total0": sum(r["ca1Ngay0"] for r in summary_table),
        "activeTotal": sum(r["slActive"] for r in summary_table),
        "tonTotal": sum(r["totAll"] for r in summary_table),
        "totalOff": len(off_staff_list),
        "summaryTable": summary_table,
        "offStaffList": off_staff_list,
        "teamLeads": team_leads,
        "thresholds": get_thresholds(),
        "sources": {
            "tonTkCount": len(tk_list),
            "tonBtCount": len(bt_list),
            "ltMonthRows": lt_month_rows,
            "ltFetchedAt": datetime.fromtimestamp(lt_ts, tz=VN_TZ).strftime("%d/%m/%Y %H:%M:%S"),
            **hr_meta,
        },
    }


# ─────────────────────────────────────────────────────────────────────────────
#  2. TỒN TK - BT DASHBOARD (ĐỌC TỪ SUPABASE ton_tk & ton_bao_tri)
# ─────────────────────────────────────────────────────────────────────────────
def _serialize_ton_ticket(item: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": item["id"],
        "type": item["type"],
        "typeLabel": item["typeLabel"],
        "soHd": item["soHd"],
        "tenKh": item["tenKh"],
        "block": item["block"],
        "doiTruong": item["doiTruong"],
        "nhanSu": item["nhanSu"],
        "loaiGd": item["loaiGd"],
        "createdAt": item["createdAt"],
        "tonHrs": item["tonHrs"],
        "isOver72h": item["isOver72h"],
        "isOver24h": item["isOver24h"],
        "hasNote": item["hasNote"],
        "noteStatus": item["noteStatus"],
        "noteContent": item["noteContent"],
    }


def get_ton_tk_bt_dashboard(branch: str = "SG01", force: bool = False) -> dict[str, Any]:
    """Tổng hợp Dashboard Tồn TK - BT từ Supabase REST (ton_tk & ton_bao_tri) + HR Sheet."""
    target_branch = (branch or "SG01").strip() or "SG01"
    ns_by_block, hr_map, base_leads, hr_meta = _load_hr_directory(branch=target_branch, force=force)
    tk_raw, bt_raw = _load_parsed_ton_tickets(target_branch, ns_by_block, hr_map, force=force)

    tk_list = [_serialize_ton_ticket(r) for r in tk_raw]
    bt_list = [_serialize_ton_ticket(r) for r in bt_raw]

    count_tk = len(tk_list)
    count_bt = len(bt_list)
    count_all = count_tk + count_bt
    count_tk_72h = sum(1 for r in tk_list if r["isOver72h"])
    count_bt_24h = sum(1 for r in bt_list if r["isOver24h"])
    has_note_count = sum(1 for r in tk_list if r["hasNote"]) + sum(1 for r in bt_list if r["hasNote"])
    note_pct = round((has_note_count / count_all) * 100.0, 1) if count_all > 0 else 0.0

    all_blocks = sorted(
        set(ns_by_block.keys())
        | {r["block"] for r in tk_list}
        | {r["block"] for r in bt_list}
    )

    summary_table: list[dict[str, Any]] = []
    for block in all_blocks:
        if not block or block == "nan":
            continue
        b_tk = [r for r in tk_list if r["block"] == block]
        b_bt = [r for r in bt_list if r["block"] == block]
        if not b_tk and not b_bt:
            continue

        info = ns_by_block.get(block, {})
        lead = info.get("truong") or "(chưa rõ)"
        if lead == "(chưa rõ)":
            for item in (*b_tk, *b_bt):
                if item.get("doiTruong") and item["doiTruong"] != "(chưa rõ)":
                    lead = item["doiTruong"]
                    break

        tk_c = len(b_tk)
        bt_c = len(b_bt)
        all_c = tk_c + bt_c
        tk_72h = sum(1 for r in b_tk if r["isOver72h"])
        bt_24h = sum(1 for r in b_bt if r["isOver24h"])
        b_notes = sum(1 for r in b_tk if r["hasNote"]) + sum(1 for r in b_bt if r["hasNote"])
        b_note_pct = round((b_notes / all_c) * 100.0, 1) if all_c > 0 else 0.0

        summary_table.append({
            "block": block,
            "doiTruong": lead,
            "slActive": int(info.get("activeCount", 0)),
            "totTK": tk_c,
            "totBT": bt_c,
            "totAll": all_c,
            "tk72h": tk_72h,
            "bt24h": bt_24h,
            "bNotes": b_notes,
            "bNotePct": b_note_pct,
        })

    team_leads = _merge_team_leads(
        base_leads,
        [r["doiTruong"] for r in summary_table],
    )
    now_str = datetime.now(VN_TZ).strftime("%d/%m/%Y %H:%M:%S")

    return {
        "generatedAt": now_str,
        "lastSyncTime": now_str,
        "branch": target_branch,
        "syncSource": f"Supabase MYBAE ({target_branch})",
        "totalAll": count_all,
        "totalTK": count_tk,
        "totalBT": count_bt,
        "countTK72h": count_tk_72h,
        "countBT24h": count_bt_24h,
        "hasNoteCount": has_note_count,
        "notePct": note_pct,
        "teamLeads": team_leads,
        "blocks": [r["block"] for r in summary_table],
        "summaryTable": summary_table,
        "tkList": tk_list,
        "btList": bt_list,
        "sources": hr_meta,
    }


# ─────────────────────────────────────────────────────────────────────────────
#  3. AUTO-UPDATE & LỊCH ĐỊNH KỲ CHO LỊCH TRỰC (TẬN DỤNG QA/QS ton_bt + ton_tk)
# ─────────────────────────────────────────────────────────────────────────────
_LT_TIME_HHMM_RE = re.compile(r"^([01]?\d|2[0-3]):([0-5]\d)$")
VALID_LT_UPLOAD_TARGETS = ("bt", "tk")

DEFAULT_LT_AUTO_CONFIG: dict[str, Any] = {
    "enabled": False,
    "intervalEnabled": False,
    "intervalMinutes": 30,
    "dailyEnabled": False,
    "dailyTimes": ["08:00", "11:30", "14:00", "17:00"],
    "branch": "SG01",
    "includeTonBt": True,
    "includeTonTk": True,
}

_lt_auto_cfg_lock = threading.Lock()
_lt_auto_state_lock = threading.Lock()
_lt_sched_lock = threading.Lock()
_lt_sched_thread: threading.Thread | None = None
_lt_sched_wake = threading.Event()
_lt_auto_cancel = False

# Callback đăng ký từ app.py để tái sử dụng nguyên bản bộ importer QA/QS (không circular import)
_inside_importers: dict[str, Any] = {
    "import_bt": None,
    "import_tk": None,
    "load_cfg": None,
}

_lt_auto_state: dict[str, Any] = {
    "running": False,
    "phase": "idle",        # idle | waiting_lock | ton_bt | ton_tk | refreshing_sheets | done | partial | error | cancelled
    "percent": 0,
    "message": "",
    "logs": [],
    "branch": "SG01",
    "lastTrigger": "",      # manual | interval | daily | schedule | upload
    "lastRunAt": None,
    "lastCompletedAt": None,
    "lastCompletedTs": 0.0,
    "nextRunAt": None,
    "nextRunReason": "",
    "lastStatus": "idle",   # idle | done | partial | error | cancelled
    "lastSummary": "",
    "lastError": "",
    "btCount": None,
    "tkCount": None,
    "lastResults": {},
}


def register_inside_importers(import_bt_fn: Any, import_tk_fn: Any, load_cfg_fn: Any) -> None:
    """Đăng ký callback import Tồn Bảo Trì / Tồn Triển Khai và đọc user config từ app.py."""
    _inside_importers["import_bt"] = import_bt_fn
    _inside_importers["import_tk"] = import_tk_fn
    _inside_importers["load_cfg"] = load_cfg_fn


def _lt_auto_config_path() -> str:
    return os.path.join(config.get_app_dir(), "runtime", "lich_truc_auto_update.json")


def _lt_auto_history_path() -> str:
    return os.path.join(config.get_app_dir(), "runtime", "lich_truc_auto_update_history.json")


def _clamp_int(val: Any, default: int, lo: int, hi: int) -> int:
    try:
        num = int(float(val))
    except (TypeError, ValueError):
        return default
    return max(lo, min(hi, num))


def normalize_lt_daily_times(raw_times: Any) -> list[str]:
    """Chuẩn hóa danh sách mốc giờ cố định trong ngày dạng `HH:MM`, sắp xếp tăng dần, tối đa 12 mốc."""
    items: list[str] = []
    if isinstance(raw_times, str):
        parts = re.split(r"[\s,;]+", raw_times.strip())
    elif isinstance(raw_times, (list, tuple, set)):
        parts = [str(x or "").strip() for x in raw_times]
    else:
        return list(DEFAULT_LT_AUTO_CONFIG["dailyTimes"])

    seen: set[str] = set()
    for p in parts:
        m = _LT_TIME_HHMM_RE.match(p)
        if not m:
            continue
        norm = f"{int(m.group(1)):02d}:{int(m.group(2)):02d}"
        if norm not in seen:
            seen.add(norm)
            items.append(norm)
    items.sort()
    return items[:12]


def get_lt_auto_config() -> dict[str, Any]:
    """Đọc cấu hình Update tự động cho Lịch Trực (2 chế độ song song: chu kỳ + mốc cố định)."""
    with _lt_auto_cfg_lock:
        path = _lt_auto_config_path()
        raw: dict[str, Any] = {}
        if os.path.isfile(path):
            try:
                with open(path, "r", encoding="utf-8") as f:
                    loaded = json.load(f)
                if isinstance(loaded, dict):
                    raw = loaded
            except Exception as exc:
                log.warning("Không đọc được lich_truc_auto_update.json (%s), dùng mặc định.", exc)
        branch = str(raw.get("branch") or DEFAULT_LT_AUTO_CONFIG["branch"]).strip()[:80] or "SG01"
        daily_times = (
            normalize_lt_daily_times(raw.get("dailyTimes"))
            if "dailyTimes" in raw
            else list(DEFAULT_LT_AUTO_CONFIG["dailyTimes"])
        )
        interval_enabled = bool(raw.get("intervalEnabled", raw.get("enabled", False)))
        daily_enabled = bool(raw.get("dailyEnabled", False))
        any_enabled = bool(interval_enabled or (daily_enabled and daily_times))
        return {
            "enabled": any_enabled,
            "intervalEnabled": interval_enabled,
            "intervalMinutes": _clamp_int(raw.get("intervalMinutes"), 30, 5, 720),
            "dailyEnabled": daily_enabled,
            "dailyTimes": daily_times,
            "branch": branch,
            "includeTonBt": bool(raw.get("includeTonBt", True)),
            "includeTonTk": bool(raw.get("includeTonTk", True)),
        }


def save_lt_auto_config(patch: dict[str, Any]) -> dict[str, Any]:
    """Cập nhật cấu hình Update tự động cho Lịch Trực (chu kỳ + mốc giờ cố định) và đánh thức scheduler."""
    current = get_lt_auto_config()
    has_explicit_modes = ("intervalEnabled" in patch) or ("dailyEnabled" in patch)
    if "intervalEnabled" in patch:
        current["intervalEnabled"] = bool(patch.get("intervalEnabled"))
    if "dailyEnabled" in patch:
        current["dailyEnabled"] = bool(patch.get("dailyEnabled"))
    if "dailyTimes" in patch:
        current["dailyTimes"] = normalize_lt_daily_times(patch.get("dailyTimes"))
    if "enabled" in patch and not has_explicit_modes:
        if bool(patch.get("enabled")):
            current["intervalEnabled"] = True
        else:
            current["intervalEnabled"] = False
            current["dailyEnabled"] = False

    if "intervalMinutes" in patch:
        current["intervalMinutes"] = _clamp_int(patch.get("intervalMinutes"), current["intervalMinutes"], 5, 720)
    elif "interval_minutes" in patch:
        current["intervalMinutes"] = _clamp_int(patch.get("interval_minutes"), current["intervalMinutes"], 5, 720)
    if "branch" in patch and str(patch.get("branch") or "").strip():
        current["branch"] = str(patch.get("branch")).strip()[:80]
    if "includeTonBt" in patch:
        current["includeTonBt"] = bool(patch.get("includeTonBt"))
    if "includeTonTk" in patch:
        current["includeTonTk"] = bool(patch.get("includeTonTk"))

    current["enabled"] = bool(current["intervalEnabled"] or (current["dailyEnabled"] and current["dailyTimes"]))

    with _lt_auto_cfg_lock:
        _atomic_write_json(_lt_auto_config_path(), current)

    if current["enabled"]:
        ensure_lt_auto_scheduler_started()
    else:
        with _lt_auto_state_lock:
            _lt_auto_state["nextRunAt"] = None
            _lt_auto_state["nextRunReason"] = ""
    _lt_sched_wake.set()
    return current


def get_lt_auto_history() -> list[dict[str, Any]]:
    path = _lt_auto_history_path()
    if not os.path.isfile(path):
        return []
    try:
        with open(path, "r", encoding="utf-8") as f:
            loaded = json.load(f)
        return loaded if isinstance(loaded, list) else []
    except Exception:
        return []


def _append_lt_auto_history(entry: dict[str, Any]) -> None:
    try:
        hist = get_lt_auto_history()
        hist.insert(0, entry)
        _atomic_write_json(_lt_auto_history_path(), hist[:25])
    except Exception as exc:
        log.warning("Không ghi được lịch sử Update tự động Lịch Trực: %s", exc)


def _append_lt_log(msg: str, level: str = "info") -> None:
    entry = {
        "time": datetime.now(VN_TZ).strftime("%H:%M:%S"),
        "level": level,
        "msg": str(msg),
    }
    with _lt_auto_state_lock:
        logs = _lt_auto_state.setdefault("logs", [])
        logs.append(entry)
        if len(logs) > 80:
            del logs[:-80]


def _set_lt_state(**kwargs: Any) -> None:
    with _lt_auto_state_lock:
        _lt_auto_state.update(kwargs)


def _is_inside_busy() -> bool:
    try:
        from modules import inside_fpt, inside_import
        return bool(getattr(inside_import, "_running", False) or getattr(inside_fpt, "_auto_note_running", False))
    except Exception:
        return False


def _compute_live_percent(phase: str, base_percent: int, include_bt: bool, include_tk: bool) -> int:
    try:
        from modules import inside_import
        if phase == "ton_bt":
            sub_pct = int(inside_import.get_state().get("percent") or 0)
            span = 45 if include_tk else 85
            return min(span, max(base_percent, int(sub_pct * span / 100)))
        if phase == "ton_tk":
            sub_pct = int(inside_import.get_tk_state().get("percent") or 0)
            start = 45 if include_bt else 0
            span = 45 if include_bt else 85
            return min(start + span, max(base_percent, start + int(sub_pct * span / 100)))
    except Exception:
        pass
    return base_percent


def get_lt_auto_status() -> dict[str, Any]:
    """Trả về cấu hình + trạng thái runtime + lịch sử chi tiết của Update tự động Lịch Trực."""
    cfg = get_lt_auto_config()
    with _lt_auto_state_lock:
        st = dict(_lt_auto_state)
        st["logs"] = list(_lt_auto_state.get("logs") or [])
        st["lastResults"] = dict(_lt_auto_state.get("lastResults") or {})

    if st.get("running"):
        phase = st.get("phase") or "idle"
        st["percent"] = _compute_live_percent(
            phase,
            int(st.get("percent") or 0),
            bool(cfg.get("includeTonBt", True)),
            bool(cfg.get("includeTonTk", True)),
        )
        # Ghép thêm log live của inside_import trong pha đang chạy để người dùng thấy tiến độ trực quan
        try:
            from modules import inside_import
            sub_logs: list[dict[str, Any]] = []
            if phase == "ton_bt":
                sub_logs = list(inside_import.get_state().get("logs") or [])[-12:]
            elif phase == "ton_tk":
                sub_logs = list(inside_import.get_tk_state().get("logs") or [])[-12:]
            if sub_logs:
                st["subLogs"] = sub_logs
        except Exception:
            pass

    busy = _is_inside_busy()
    st["schedulerAlive"] = bool(_lt_sched_thread is not None and _lt_sched_thread.is_alive())
    st["insideBusy"] = busy
    return {
        "config": cfg,
        "state": st,
        "history": get_lt_auto_history()[:10],
        "insideBusy": busy,
    }


def _invalidate_and_refresh_dashboard_caches(branch: str) -> None:
    """Xóa cache Supabase và nạp mới Google Sheets (Lịch Trực + Nhân Sự)."""
    supabase_db._cache_store.clear()
    supabase_db._cache_times.clear()

    lt_sheet_id = getattr(config, "LICH_TRUC_SHEET_ID", "")
    lt_gid = getattr(config, "LICH_TRUC_SHEET_GID", "0")
    hr_sheet_id = getattr(config, "MOBILE_APP_EMPLOYEE_SHEET_ID", "") or getattr(config, "SHEET_ID", "")
    hr_gid = getattr(config, "MOBILE_APP_EMPLOYEE_SHEET_GID", "32204814") or "32204814"

    if lt_sheet_id:
        fetch_google_sheet_table(lt_sheet_id, lt_gid, force=True, ttl=120)
    if hr_sheet_id:
        fetch_google_sheet_table(hr_sheet_id, hr_gid, force=True, ttl=300)


def _trigger_label_vi(trigger: str) -> str:
    return {
        "manual": "Thủ công",
        "daily": "Mốc cố định",
        "interval": "Chu kỳ",
        "schedule": "Định kỳ",
        "upload": "Upload tay",
    }.get(trigger, trigger or "Thủ công")


def run_lt_auto_update_cycle(
    *,
    branch: str | None = None,
    include_ton_bt: bool | None = None,
    include_ton_tk: bool | None = None,
    trigger: str = "manual",
    triggered_by: str = "",
) -> dict[str, Any]:
    """
    Chạy trọn chu kỳ làm mới dữ liệu cho Dashboard Lịch Trực:
      1. Tận dụng QA/QS auto-import Tồn Bảo Trì (`ton_bao_tri`) từ FPT Inside -> Supabase
      2. Tận dụng QA/QS auto-import DATA Trước Triển Khai (`ton_tk`) từ FPT Inside -> Supabase
      3. Xóa cache Supabase & nạp mới Google Sheet Lịch Trực + Nhân Sự
    """
    global _lt_auto_cancel
    cfg = get_lt_auto_config()
    target_branch = (branch or cfg["branch"] or "SG01").strip() or "SG01"
    do_bt = cfg["includeTonBt"] if include_ton_bt is None else bool(include_ton_bt)
    do_tk = cfg["includeTonTk"] if include_ton_tk is None else bool(include_ton_tk)

    with _lt_auto_state_lock:
        if _lt_auto_state.get("running"):
            return {"ok": False, "error": "Tiến trình Update tự động Lịch Trực đang chạy."}
        _lt_auto_cancel = False
        now_str = datetime.now(VN_TZ).strftime("%d/%m/%Y %H:%M:%S")
        _lt_auto_state.update(
            running=True,
            phase="waiting_lock",
            percent=2,
            message="Đang khởi tạo chu kỳ cập nhật Lịch Trực...",
            logs=[],
            branch=target_branch,
            lastTrigger=trigger,
            lastRunAt=now_str,
            lastError="",
            btCount=None,
            tkCount=None,
            lastResults={},
        )

    _append_lt_log(
        f"🚀 Bắt đầu Update tự động Lịch Trực [{target_branch}] "
        f"({'BT' if do_bt else ''}{'+' if (do_bt and do_tk) else ''}{'TK' if do_tk else ''}{' + ' if (do_bt or do_tk) else ''}Lịch Trực Sheet) "
        f"— nguồn: {_trigger_label_vi(trigger)}"
    )

    from modules import inside_import

    load_cfg_fn = _inside_importers.get("load_cfg")
    import_bt_fn = _inside_importers.get("import_bt")
    import_tk_fn = _inside_importers.get("import_tk")
    user_cfg = load_cfg_fn() if callable(load_cfg_fn) else {}

    errors: list[str] = []
    summary_parts: list[str] = []
    results_map: dict[str, dict[str, Any]] = {}
    bt_count: int | None = None
    tk_count: int | None = None

    try:
        # ── Pha 1: Import tự động Tồn Bảo Trì (ton_bao_tri) ──
        if do_bt:
            if _lt_auto_cancel:
                raise RuntimeError("__CANCELLED__")
            if not callable(import_bt_fn):
                raise RuntimeError("Chưa đăng ký bộ import Tồn Bảo Trì từ QA/QS")
            _set_lt_state(
                phase="ton_bt",
                percent=5,
                message=f"Bước 1/{3 if do_tk else 2}: Đang đổ tự động Tồn Bảo Trì ({target_branch}) từ Inside...",
            )
            _append_lt_log(f"📥 Đang chạy QA/QS Auto Import Tồn Bảo Trì ({target_branch})...")
            inside_import.run_auto_import(
                lambda p: import_bt_fn(p, target_branch),
                account=user_cfg.get("inside_account") or None,
                password=user_cfg.get("inside_password") or None,
                use_otp=user_cfg.get("use_inside_otp", True),
                totp_secret=user_cfg.get("totp_secret") or None,
            )
            st_bt = inside_import.get_state()
            res_bt = st_bt.get("result") or {}
            if st_bt.get("status") == "cancelled" or _lt_auto_cancel:
                raise RuntimeError("__CANCELLED__")
            if st_bt.get("status") == "done" and res_bt.get("success"):
                bt_count = int(res_bt.get("count") or 0)
                summary_parts.append(f"Tồn BT: {bt_count}")
                results_map["bt"] = {
                    "ok": True,
                    "target": "bt",
                    "count": bt_count,
                    "message": f"Đã nạp {bt_count} bản ghi Tồn Bảo Trì",
                }
                _set_lt_state(btCount=bt_count, lastResults=dict(results_map))
                _append_lt_log(f"✅ Đã đổ xong Tồn Bảo Trì: {bt_count} bản ghi")
            else:
                err_bt = str(res_bt.get("error") or st_bt.get("status") or "Lỗi không xác định")
                errors.append(f"Tồn BT: {err_bt}")
                results_map["bt"] = {"ok": False, "target": "bt", "error": err_bt}
                _set_lt_state(lastResults=dict(results_map))
                _append_lt_log(f"❌ Lỗi đổ Tồn Bảo Trì: {err_bt}", "error")

        # ── Pha 2: Import tự động DATA Trước Triển Khai (ton_tk) ──
        if do_tk:
            if _lt_auto_cancel:
                raise RuntimeError("__CANCELLED__")
            if not callable(import_tk_fn):
                raise RuntimeError("Chưa đăng ký bộ import Tồn Triển Khai từ QA/QS")
            step_idx = 2 if do_bt else 1
            total_steps = 3 if do_bt else 2
            _set_lt_state(
                phase="ton_tk",
                percent=48 if do_bt else 5,
                message=f"Bước {step_idx}/{total_steps}: Đang đổ tự động Tồn Triển Khai ({target_branch}) từ Inside...",
            )
            _append_lt_log(f"📥 Đang chạy QA/QS Auto Import Tồn Triển Khai ({target_branch})...")
            inside_import.run_auto_import_tk(
                lambda p: import_tk_fn(p, target_branch),
                account=user_cfg.get("inside_account") or None,
                password=user_cfg.get("inside_password") or None,
                use_otp=user_cfg.get("use_inside_otp", True),
                totp_secret=user_cfg.get("totp_secret") or None,
            )
            st_tk = inside_import.get_tk_state()
            res_tk = st_tk.get("result") or {}
            if st_tk.get("status") == "cancelled" or _lt_auto_cancel:
                raise RuntimeError("__CANCELLED__")
            if st_tk.get("status") == "done" and res_tk.get("success"):
                tk_count = int(res_tk.get("count") or 0)
                summary_parts.append(f"Tồn TK: {tk_count}")
                results_map["tk"] = {
                    "ok": True,
                    "target": "tk",
                    "count": tk_count,
                    "message": f"Đã nạp {tk_count} bản ghi Tồn Triển Khai",
                }
                _set_lt_state(tkCount=tk_count, lastResults=dict(results_map))
                _append_lt_log(f"✅ Đã đổ xong Tồn Triển Khai: {tk_count} bản ghi")
            else:
                err_tk = str(res_tk.get("error") or st_tk.get("status") or "Lỗi không xác định")
                errors.append(f"Tồn TK: {err_tk}")
                results_map["tk"] = {"ok": False, "target": "tk", "error": err_tk}
                _set_lt_state(lastResults=dict(results_map))
                _append_lt_log(f"❌ Lỗi đổ Tồn Triển Khai: {err_tk}", "error")

        # ── Pha 3: Làm mới Google Sheet Lịch Trực + Nhân Sự & xóa cache Supabase ──
        if _lt_auto_cancel:
            raise RuntimeError("__CANCELLED__")
        _set_lt_state(
            phase="refreshing_sheets",
            percent=92,
            message="Bước cuối: Đang làm mới Google Sheet Lịch Trực & Nhân Sự...",
        )
        _append_lt_log("🔄 Đang làm mới cache Supabase + Google Sheet Lịch Trực & Nhân Sự...")
        try:
            _invalidate_and_refresh_dashboard_caches(target_branch)
            summary_parts.append("Đã làm mới Lịch Trực & Nhân sự")
            results_map["sheets"] = {
                "ok": True,
                "target": "sheets",
                "message": "Đã làm mới Sheet Lịch Trực & Nhân sự",
            }
            _append_lt_log("✅ Đã làm mới Google Sheet Lịch Trực & Nhân Sự")
        except Exception as sheet_exc:
            errors.append(f"Sheet: {sheet_exc}")
            results_map["sheets"] = {"ok": False, "target": "sheets", "error": str(sheet_exc)}
            _append_lt_log(f"⚠️ Không làm mới được Sheet: {sheet_exc}", "warning")

        done_ts = time.time()
        done_str = datetime.fromtimestamp(done_ts, tz=VN_TZ).strftime("%d/%m/%Y %H:%M:%S")
        summary_text = " · ".join(summary_parts) if summary_parts else "Hoàn tất chu kỳ cập nhật"
        if not errors:
            final_status = "done"
            final_msg = f"Hoàn tất cập nhật: {summary_text}"
        elif summary_parts:
            final_status = "partial"
            final_msg = f"Hoàn tất một phần ({summary_text}) — Có lỗi: {'; '.join(errors)}"
        else:
            final_status = "error"
            final_msg = f"Cập nhật thất bại: {'; '.join(errors)}"

        _set_lt_state(
            running=False,
            phase=final_status,
            percent=100 if final_status in ("done", "partial") else 0,
            message=final_msg,
            lastCompletedAt=done_str,
            lastCompletedTs=done_ts,
            lastStatus=final_status,
            lastSummary=summary_text,
            lastError="; ".join(errors),
            btCount=bt_count,
            tkCount=tk_count,
            lastResults=dict(results_map),
        )
        _append_lt_auto_history({
            "time": done_str,
            "trigger": trigger,
            "by": triggered_by or (f"Lịch tự động ({_trigger_label_vi(trigger)})" if trigger != "manual" else ""),
            "branch": target_branch,
            "status": final_status,
            "summary": summary_text,
            "error": "; ".join(errors) if errors else "",
            "results": dict(results_map),
        })
        _append_lt_log(f"═══ {final_msg} ═══", "info" if final_status == "done" else "warning")
        if final_status in ("done", "partial"):
            try:
                from modules import bc_ton_realtime_zalo
                bc_ton_realtime_zalo.trigger_after_lich_truc_update(
                    branch=target_branch,
                    updated_at=done_str,
                )
            except Exception as bc_exc:
                log.warning("Không kích hoạt được BC Tồn RealTime Zalo sau update: %s", bc_exc)
            try:
                from modules import ton_bao_tri_alert
                ton_bao_tri_alert.trigger_th4_after_update(
                    target_branch,
                    source="lich_truc_auto",
                )
            except Exception as th4_exc:
                log.warning("Không kích hoạt được cảnh báo TH 4 sau update Lịch Trực: %s", th4_exc)
        return {"ok": final_status in ("done", "partial"), "status": final_status, "message": final_msg}

    except Exception as exc:
        done_ts = time.time()
        done_str = datetime.fromtimestamp(done_ts, tz=VN_TZ).strftime("%d/%m/%Y %H:%M:%S")
        if str(exc) == "__CANCELLED__":
            _append_lt_log("⛔ Đã dừng chu kỳ Update tự động Lịch Trực theo yêu cầu.", "warning")
            _set_lt_state(
                running=False,
                phase="cancelled",
                message="Đã dừng theo yêu cầu người dùng",
                lastCompletedAt=done_str,
                lastStatus="cancelled",
                lastError="Đã dừng",
                btCount=bt_count,
                tkCount=tk_count,
                lastResults=dict(results_map),
            )
            return {"ok": False, "status": "cancelled", "error": "Đã dừng"}
        err_str = str(exc)
        _append_lt_log(f"❌ Lỗi chu kỳ Update tự động: {err_str}", "error")
        _set_lt_state(
            running=False,
            phase="error",
            message=f"Lỗi cập nhật: {err_str}",
            lastCompletedAt=done_str,
            lastStatus="error",
            lastError=err_str,
            btCount=bt_count,
            tkCount=tk_count,
            lastResults=dict(results_map),
        )
        _append_lt_auto_history({
            "time": done_str,
            "trigger": trigger,
            "by": triggered_by,
            "branch": target_branch,
            "status": "error",
            "summary": "Thất bại",
            "error": err_str,
            "results": dict(results_map),
        })
        return {"ok": False, "status": "error", "error": err_str}


def import_lt_manual_file(
    raw_bytes: bytes,
    filename: str,
    *,
    target: str,
    branch: str = "SG01",
    triggered_by: str = "",
) -> dict[str, Any]:
    """
    Nạp file Excel/CSV dự phòng vào bảng `ton_bao_tri` (bt) hoặc `ton_tk` (tk) cho chi nhánh chọn,
    giữ nguyên quy tắc xóa dữ liệu cũ của chi nhánh rồi nạp mới + làm mới cache Lịch Trực & ghi lịch sử.
    """
    tgt = str(target or "").strip().lower()
    if tgt not in VALID_LT_UPLOAD_TARGETS:
        return {"ok": False, "error": "Bảng mục tiêu không hợp lệ (chỉ hỗ trợ bt hoặc tk)."}
    if not raw_bytes:
        return {"ok": False, "error": "File tải lên bị rỗng."}

    ext = os.path.splitext(str(filename or ""))[1].lower()
    if ext not in (".xlsx", ".xls", ".csv"):
        return {"ok": False, "error": "Định dạng file không hỗ trợ (chỉ nhận .xlsx, .xls hoặc .csv)."}

    import_fn = _inside_importers.get("import_bt" if tgt == "bt" else "import_tk")
    if not callable(import_fn):
        return {"ok": False, "error": f"Chưa đăng ký bộ import cho bảng {tgt.upper()}."}

    target_branch = (branch or "SG01").strip()[:80] or "SG01"
    label = "Tồn Bảo Trì (ton_bao_tri)" if tgt == "bt" else "Tồn Triển Khai (ton_tk)"
    tmp_path = ""
    try:
        tmp_dir = os.path.join(config.get_app_dir(), "runtime", "tmp_uploads")
        os.makedirs(tmp_dir, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=tmp_dir, suffix=ext, delete=False) as tf:
            tf.write(raw_bytes)
            tmp_path = tf.name

        ok, msg, count = import_fn(tmp_path, target_branch)
        if not ok:
            return {"ok": False, "target": tgt, "branch": target_branch, "error": str(msg or "Nạp file thất bại")}

        try:
            _invalidate_and_refresh_dashboard_caches(target_branch)
        except Exception as cache_exc:
            log.warning("Không làm mới được cache sau upload tay %s: %s", tgt, cache_exc)

        done_ts = time.time()
        done_str = datetime.fromtimestamp(done_ts, tz=VN_TZ).strftime("%d/%m/%Y %H:%M:%S")
        cnt_int = int(count or 0)
        summary_txt = f"{'Tồn BT' if tgt == 'bt' else 'Tồn TK'}: {cnt_int} bản ghi ({os.path.basename(filename)})"

        with _lt_auto_state_lock:
            if not _lt_auto_state.get("running"):
                _lt_auto_state["lastCompletedAt"] = done_str
                _lt_auto_state["lastCompletedTs"] = done_ts
                _lt_auto_state["branch"] = target_branch
                if tgt == "bt":
                    _lt_auto_state["btCount"] = cnt_int
                else:
                    _lt_auto_state["tkCount"] = cnt_int
                res_dict = dict(_lt_auto_state.get("lastResults") or {})
                res_dict[tgt] = {"ok": True, "target": tgt, "count": cnt_int, "message": str(msg)}
                _lt_auto_state["lastResults"] = res_dict

        _append_lt_auto_history({
            "time": done_str,
            "trigger": "upload",
            "by": triggered_by,
            "branch": target_branch,
            "status": "done",
            "summary": summary_txt,
            "error": "",
            "results": {tgt: {"ok": True, "target": tgt, "count": cnt_int}},
        })

        try:
            from modules import bc_ton_realtime_zalo
            bc_ton_realtime_zalo.trigger_after_lich_truc_update(
                branch=target_branch,
                updated_at=done_str,
            )
        except Exception as bc_exc:
            log.warning("Không kích hoạt được BC Tồn RealTime sau upload tay %s: %s", tgt, bc_exc)

        return {
            "ok": True,
            "target": tgt,
            "target_label": label,
            "branch": target_branch,
            "count": cnt_int,
            "message": str(msg or f"Đã nạp thành công {cnt_int} bản ghi {label}."),
        }
    except Exception as exc:
        log.exception("Lỗi nạp file tay Lịch Trực (%s): %s", tgt, exc)
        return {"ok": False, "target": tgt, "branch": target_branch, "error": f"Nạp file thất bại: {exc}"}
    finally:
        if tmp_path and os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass


def start_lt_auto_update_now(
    *,
    branch: str | None = None,
    include_ton_bt: bool | None = None,
    include_ton_tk: bool | None = None,
    trigger: str = "manual",
    triggered_by: str = "",
) -> tuple[bool, str]:
    """Khởi chạy ngay 1 chu kỳ Update tự động Lịch Trực trên background thread."""
    with _lt_auto_state_lock:
        if _lt_auto_state.get("running"):
            return False, "Tiến trình Update tự động Lịch Trực đang chạy, vui lòng đợi hoàn tất."
    if _is_inside_busy():
        return False, "Đang có tiến trình Inside khác chạy (Auto Import / Auto Note), vui lòng đợi."

    cfg = get_lt_auto_config()
    target_branch = (branch or cfg["branch"] or "SG01").strip() or "SG01"
    do_bt = cfg["includeTonBt"] if include_ton_bt is None else bool(include_ton_bt)
    do_tk = cfg["includeTonTk"] if include_ton_tk is None else bool(include_ton_tk)

    t = threading.Thread(
        target=run_lt_auto_update_cycle,
        kwargs={
            "branch": target_branch,
            "include_ton_bt": do_bt,
            "include_ton_tk": do_tk,
            "trigger": trigger,
            "triggered_by": triggered_by,
        },
        daemon=True,
        name="lich-truc-auto-update-manual",
    )
    t.start()
    parts = []
    if do_bt:
        parts.append("Tồn BT")
    if do_tk:
        parts.append("Tồn TK")
    parts.append("Lịch Trực Sheet")
    return True, f"Đã bắt đầu Update tự động ({' + '.join(parts)}) cho chi nhánh {target_branch}..."


def cancel_lt_auto_update() -> tuple[bool, str]:
    """Gửi tín hiệu dừng tiến trình Update tự động Lịch Trực đang chạy."""
    global _lt_auto_cancel
    _lt_auto_cancel = True
    try:
        from modules import inside_import
        if getattr(inside_import, "_running", False):
            inside_import.cancel()
    except Exception:
        pass
    _append_lt_log("⛔ Đang gửi lệnh dừng chu kỳ Update tự động...", "warning")
    return True, "Đã gửi lệnh dừng Update tự động Lịch Trực"


def compute_lt_next_schedule_run(
    cfg: dict[str, Any],
    now_vn: datetime,
    last_interval_mono: float,
    now_mono: float,
) -> tuple[datetime | None, str]:
    """Tính thời điểm chạy tự động gần nhất (ưu tiên sớm nhất giữa Chu kỳ và Mốc giờ cố định)."""
    candidates: list[tuple[datetime, str]] = []

    if cfg.get("intervalEnabled"):
        interval_min = _clamp_int(cfg.get("intervalMinutes"), 30, 5, 720)
        interval_sec = interval_min * 60
        elapsed = (now_mono - last_interval_mono) if last_interval_mono > 0 else 0.0
        rem = max(0.0, interval_sec - elapsed)
        candidates.append((now_vn + timedelta(seconds=rem), f"Chu kỳ {interval_min} phút"))

    if cfg.get("dailyEnabled"):
        times = normalize_lt_daily_times(cfg.get("dailyTimes"))
        for hhmm in times:
            hh, mm = int(hhmm[:2]), int(hhmm[3:])
            dt_today = now_vn.replace(hour=hh, minute=mm, second=0, microsecond=0)
            if dt_today <= now_vn:
                dt_today = dt_today + timedelta(days=1)
            candidates.append((dt_today, f"Mốc cố định {hhmm}"))

    if not candidates:
        return None, ""
    candidates.sort(key=lambda x: x[0])
    return candidates[0]


def _lt_auto_scheduler_loop() -> None:
    last_interval_mono = 0.0
    last_interval_min = 0
    last_daily_slot = ""  # "YYYY-MM-DD HH:MM"

    while True:
        cfg = get_lt_auto_config()
        has_interval = bool(cfg.get("intervalEnabled"))
        has_daily = bool(cfg.get("dailyEnabled") and cfg.get("dailyTimes"))

        if not (has_interval or has_daily):
            _set_lt_state(nextRunAt=None, nextRunReason="")
            _lt_sched_wake.wait(timeout=30.0)
            _lt_sched_wake.clear()
            last_interval_mono = 0.0
            last_interval_min = 0
            continue

        now_mono = time.monotonic()
        now_vn = datetime.now(VN_TZ)
        interval_min = _clamp_int(cfg.get("intervalMinutes"), 30, 5, 720)
        if has_interval:
            if last_interval_mono == 0.0 or last_interval_min != interval_min:
                last_interval_mono = now_mono
                last_interval_min = interval_min
        else:
            last_interval_mono = 0.0
            last_interval_min = 0

        trigger_due: str | None = None

        # 1. Kiểm tra mốc giờ cố định trong ngày (khớp phút HH:MM giờ VN, mỗi mốc chạy 1 lần/ngày)
        if has_daily:
            slot_key = now_vn.strftime("%Y-%m-%d %H:%M")
            hhmm_now = now_vn.strftime("%H:%M")
            if hhmm_now in cfg["dailyTimes"] and slot_key != last_daily_slot:
                trigger_due = "daily"
                last_daily_slot = slot_key

        # 2. Kiểm tra chu kỳ N phút
        if trigger_due is None and has_interval:
            if (now_mono - last_interval_mono) >= (interval_min * 60):
                trigger_due = "interval"

        if trigger_due is not None:
            with _lt_auto_state_lock:
                already_running = bool(_lt_auto_state.get("running"))
            if already_running or _is_inside_busy():
                if trigger_due == "daily":
                    last_daily_slot = ""
                _lt_sched_wake.wait(timeout=15.0)
                _lt_sched_wake.clear()
                continue

            if has_interval:
                last_interval_mono = time.monotonic()

            try:
                run_lt_auto_update_cycle(
                    branch=cfg["branch"],
                    include_ton_bt=cfg["includeTonBt"],
                    include_ton_tk=cfg["includeTonTk"],
                    trigger=trigger_due,
                    triggered_by=f"Lịch tự động ({_trigger_label_vi(trigger_due)})",
                )
            except Exception as exc:
                log.exception("Lỗi vòng lặp lịch tự động Lịch Trực: %s", exc)

        next_dt, next_reason = compute_lt_next_schedule_run(
            cfg,
            datetime.now(VN_TZ),
            last_interval_mono,
            time.monotonic(),
        )
        _set_lt_state(
            nextRunAt=next_dt.strftime("%d/%m/%Y %H:%M") if next_dt else None,
            nextRunReason=next_reason,
        )
        _lt_sched_wake.wait(timeout=15.0)
        _lt_sched_wake.clear()


def ensure_lt_auto_scheduler_started() -> None:
    """Đảm bảo background scheduler Lịch Trực đang chạy (bỏ qua nếu PUBLIC_EDITION=1)."""
    global _lt_sched_thread
    if (os.getenv("PUBLIC_EDITION") or "").strip().lower() in ("1", "true", "yes"):
        return
    with _lt_sched_lock:
        if _lt_sched_thread is not None and _lt_sched_thread.is_alive():
            _lt_sched_wake.set()
            return
        _lt_sched_thread = threading.Thread(
            target=_lt_auto_scheduler_loop,
            daemon=True,
            name="lich-truc-auto-update-scheduler",
        )
        _lt_sched_thread.start()


def maybe_autostart_lt_auto_scheduler() -> None:
    """Khởi động scheduler khi app mở nếu cấu hình trước đó đang bật chu kỳ hoặc mốc giờ cố định."""
    if get_lt_auto_config().get("enabled"):
        ensure_lt_auto_scheduler_started()

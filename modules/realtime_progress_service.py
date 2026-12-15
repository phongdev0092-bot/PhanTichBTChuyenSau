"""
realtime_progress_service.py — Dịch vụ Báo Cáo Tiến Độ RealTime (Triển Khai & Bảo Trì theo ngày).

- Lưu trữ trên Supabase PostgreSQL riêng (`REALTIME_PROGRESS_DB_URL` trong `.env`):
  * Bảng `ht_tk_theo_ngay`:
      - Cột D (index 3) trên file Excel: Tổ / Nhân viên định dạng Inside Account (`PNC01.xxx`)
      - Cột I (index 8) trên file Excel: Ngày hoàn tất định dạng `DD-MM-YYYY HH:MM:SS` (vd `06-12-2026 08:14:51`)
  * Bảng `ht_bt_theo_ngay`:
      - Cột I (index 8) trên file Excel: Nhân viên định dạng Inside Account (`PNC01.xxx`)
      - Cột P (index 15) trên file Excel: Ngày hoàn thành định dạng `DD-MM-YYYY HH:MM:SS` (vd `06-12-2026 08:14:51`)
- Tổng hợp theo Ngày / Đội Trưởng / Tìm kiếm Nhân Viên, làm giàu Họ tên NV & Đội Trưởng từ danh bạ HR.
"""

from __future__ import annotations

import json
import logging
import os
import re
import threading
import time
import unicodedata
from datetime import date, datetime, timedelta, timezone
from typing import Any, Callable

import pandas as pd
import psycopg2
from psycopg2.extras import execute_values

import config
from modules import dashboard_kpis_importer as kpi_imp
from modules import dashboard_ops_service as ops_svc
from modules import inside_import

log = logging.getLogger("realtime_progress")

VN_TZ = timezone(timedelta(hours=7))

TABLE_TK = "ht_tk_theo_ngay"
TABLE_BT = "ht_bt_theo_ngay"

_DATE_DMY_RE = re.compile(r"(\d{1,2})[-/](\d{1,2})[-/](\d{4})")
_DATE_YMD_RE = re.compile(r"(\d{4})[-/](\d{1,2})[-/](\d{1,2})")

_user_cfg_loader: Callable[[], dict[str, Any]] | None = None
_state_lock = threading.Lock()
_sync_state: dict[str, Any] = {
    "running": False,
    "phase": "idle",
    "percent": 0,
    "message": "",
    "targetDate": "",
    "partner": "Phương Nam-01",
    "logs": [],
    "lastRunAt": None,
    "lastCompletedAt": None,
    "lastCompletedTs": 0.0,
    "lastStatus": "idle",
    "lastSummary": "",
    "lastError": "",
    "tkCount": None,
    "btCount": None,
}


def register_user_cfg_loader(loader_fn: Callable[[], dict[str, Any]]) -> None:
    global _user_cfg_loader
    _user_cfg_loader = loader_fn


def _get_db_url() -> str:
    url = (os.getenv("REALTIME_PROGRESS_DB_URL") or getattr(config, "REALTIME_PROGRESS_DB_URL", "") or "").strip()
    if not url:
        raise RuntimeError(
            "Thiếu biến môi trường REALTIME_PROGRESS_DB_URL trong file .env "
            "(chuỗi kết nối PostgreSQL Supabase chứa bảng ht_tk_theo_ngay & ht_bt_theo_ngay)."
        )
    return url


def _nfc(val: Any) -> str:
    if val is None:
        return ""
    s = unicodedata.normalize("NFC", str(val).strip())
    return "" if s.lower() in ("nan", "none", "nat", "null") else s


def _parse_report_date_iso(val: Any, fallback_date: date | None = None) -> str:
    """Chuyển chuỗi ngày kiểu `06-12-2026 08:14:51` hoặc `06/12/2026` hoặc `2026-12-06` -> `YYYY-MM-DD`."""
    if isinstance(val, datetime):
        return val.date().isoformat()
    if isinstance(val, date):
        return val.isoformat()
    s = _nfc(val)
    if not s:
        return fallback_date.isoformat() if fallback_date else ""
    m_ymd = _DATE_YMD_RE.search(s)
    if m_ymd:
        y, mo, d = int(m_ymd.group(1)), int(m_ymd.group(2)), int(m_ymd.group(3))
        try:
            return date(y, mo, d).isoformat()
        except ValueError:
            pass
    m_dmy = _DATE_DMY_RE.search(s)
    if m_dmy:
        d, mo, y = int(m_dmy.group(1)), int(m_dmy.group(2)), int(m_dmy.group(3))
        try:
            return date(y, mo, d).isoformat()
        except ValueError:
            pass
    return fallback_date.isoformat() if fallback_date else ""


def _parse_vn_datetime(val: Any) -> datetime | None:
    """Parse chuỗi ngày giờ kiểu `06-12-2026 08:14:51`, `06/12/2026 08:14:51`, `2026-12-06 08:14:51`..."""
    if isinstance(val, datetime):
        return val.replace(tzinfo=None) if val.tzinfo else val
    s = _nfc(val)
    if not s:
        return None
    # Loại bỏ hậu tố timezone hoặc mili giây nếu có
    s_clean = re.sub(r"\.\d+$", "", s).strip()
    for fmt in (
        "%d-%m-%Y %H:%M:%S",
        "%d/%m/%Y %H:%M:%S",
        "%d-%m-%Y %H:%M",
        "%d/%m/%Y %H:%M",
        "%Y-%m-%d %H:%M:%S",
        "%Y/%m/%d %H:%M:%S",
        "%Y-%m-%d %H:%M",
        "%Y-%m-%dT%H:%M:%S",
        "%d-%m-%Y",
        "%d/%m/%Y",
        "%Y-%m-%d",
    ):
        try:
            return datetime.strptime(s_clean, fmt)
        except ValueError:
            continue
    return None


def _extract_raw_field(raw_obj: Any, candidates: list[str], fallback_idx: int | None = None) -> str:
    """Lấy giá trị từ dict `raw_json` theo danh sách tên cột chuẩn hóa (fallback theo vị trí cột Excel)."""
    if isinstance(raw_obj, str):
        try:
            raw_obj = json.loads(raw_obj)
        except Exception:
            return ""
    if not isinstance(raw_obj, dict) or not raw_obj:
        return ""

    norm_cands = [_nfc(c).lower() for c in candidates]
    # 1. Khớp chính xác tên cột
    for k, v in raw_obj.items():
        nk = _nfc(k).lower()
        if nk in norm_cands:
            val = _nfc(v)
            if val:
                return val
    # 2. Khớp chứa tên cột
    for k, v in raw_obj.items():
        nk = _nfc(k).lower()
        if any(c in nk for c in norm_cands):
            val = _nfc(v)
            if val:
                return val
    # 3. Fallback theo vị trí cột Excel
    if fallback_idx is not None and 0 <= fallback_idx < len(raw_obj):
        vals = list(raw_obj.values())
        return _nfc(vals[fallback_idx])
    return ""


def _calc_rt_hours(start_raw: Any, end_raw: Any) -> float | None:
    """Tính `(end - start)` theo giờ (tương đương `(end - start) * 24` trong Excel)."""
    dt_s = _parse_vn_datetime(start_raw)
    dt_e = _parse_vn_datetime(end_raw)
    if not dt_s or not dt_e:
        return None
    diff_sec = (dt_e - dt_s).total_seconds()
    # Bỏ qua giá trị âm bất thường hoặc > 60 ngày (lỗi dữ liệu)
    if diff_sec < 0 or diff_sec > 60 * 86400:
        return None
    return diff_sec / 3600.0


def _is_excluded_rt_tk(so_hd: str, loai_gd: str) -> bool:
    """Loại khỏi RT-TK nếu Loại giao dịch chứa 'Swap' HOẶC Số hợp đồng bắt đầu bằng 'SGG'."""
    if "swap" in _nfc(loai_gd).lower():
        return True
    if _nfc(so_hd).upper().startswith("SGG"):
        return True
    return False


def _parse_query_date(raw: str | None) -> date:
    today_vn = datetime.now(VN_TZ).date()
    s = _nfc(raw)
    if not s:
        return today_vn
    iso = _parse_report_date_iso(s)
    if iso:
        try:
            return datetime.strptime(iso, "%Y-%m-%d").date()
        except ValueError:
            pass
    return today_vn


def _ensure_table_schema(conn, table_name: str) -> None:
    """Đảm bảo bảng `ht_tk_theo_ngay` / `ht_bt_theo_ngay` có đủ các cột chuẩn."""
    if table_name not in (TABLE_TK, TABLE_BT):
        raise ValueError(f"Bảng không hợp lệ: {table_name}")
    with conn.cursor() as cur:
        cur.execute(
            f'''
            CREATE TABLE IF NOT EXISTS public."{table_name}" (
                id BIGSERIAL PRIMARY KEY,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            '''
        )
        for col_ddl in (
            "ngay_bao_cao TEXT",
            "inside_account TEXT",
            "ngay_hoan_tat TEXT",
            "so_hd TEXT",
            "ten_kh TEXT",
            "doi_tac TEXT",
            "loai_giao_dich TEXT",
            "raw_json JSONB",
        ):
            cur.execute(f'ALTER TABLE public."{table_name}" ADD COLUMN IF NOT EXISTS {col_ddl}')
        cur.execute(
            f'CREATE INDEX IF NOT EXISTS idx_{table_name}_ngay ON public."{table_name}" (ngay_bao_cao)'
        )
        cur.execute(
            f'CREATE INDEX IF NOT EXISTS idx_{table_name}_acc ON public."{table_name}" (inside_account)'
        )
    conn.commit()


def _pick_col_series(
    df: pd.DataFrame,
    fixed_idx: int,
    header_candidates: list[str],
) -> pd.Series:
    """
    Ưu tiên cột đúng vị trí Excel người dùng đã chỉ định (TK: D=3, I=8; BT: I=8, P=15)
    khi tiêu đề cột hợp lệ hoặc số cột đủ; fallback tìm theo tên cột chuẩn hóa.
    """
    cols = list(df.columns)
    norm_candidates = {_nfc(c).lower() for c in header_candidates}

    # 1. Nếu đúng vị trí cố định tồn tại và tên cột khớp một trong các tên kỳ vọng -> dùng ngay
    if 0 <= fixed_idx < len(cols):
        hdr_at_idx = _nfc(cols[fixed_idx]).lower()
        if hdr_at_idx in norm_candidates or any(cand in hdr_at_idx for cand in norm_candidates):
            return df.iloc[:, fixed_idx]

    # 2. Tìm theo tên cột
    for idx, col in enumerate(cols):
        hdr = _nfc(col).lower()
        if hdr in norm_candidates:
            return df.iloc[:, idx]
    for idx, col in enumerate(cols):
        hdr = _nfc(col).lower()
        if any(cand in hdr for cand in norm_candidates):
            return df.iloc[:, idx]

    # 3. Fallback vị trí cột cố định (trường hợp file Excel không đặt tiêu đề chuẩn)
    if 0 <= fixed_idx < len(cols):
        return df.iloc[:, fixed_idx]
    return pd.Series([""] * len(df))


def parse_realtime_excel_rows(
    target: str,
    file_bytes: bytes,
    filename: str,
    fallback_date: date | None = None,
) -> list[dict[str, Any]]:
    """
    Đọc file Excel/CSV xuất từ Inside và bóc tách đúng cột:
    - tk (`ht_tk_theo_ngay`): Cột D (idx 3) = Tổ/Nhân viên (`PNC01.xxx`), Cột I (idx 8) = Ngày hoàn tất (`06-12-2026 08:14:51`)
    - bt (`ht_bt_theo_ngay`): Cột I (idx 8) = Nhân viên (`PNC01.xxx`), Cột P (idx 15) = Ngày hoàn thành (`06-12-2026 08:14:51`)
    """
    t = target.strip().lower()
    if t not in ("tk", "bt"):
        raise ValueError(f"Loại dữ liệu không hợp lệ: {target}")

    df = kpi_imp.read_any_dataframe(file_bytes, filename)
    if df is None or df.empty:
        return []

    if t == "tk":
        acc_series = _pick_col_series(df, 3, ["tổ", "to", "nhân viên", "nhan vien", "inside account", "account"])
        dt_series = _pick_col_series(df, 8, ["ngày hoàn tất", "ngay hoan tat", "tg hoàn tất", "ngày hoàn thành"])
        hd_series = _pick_col_series(df, 1, ["số hợp đồng", "so hop dong", "số hđ", "so hd"])
        kh_series = _pick_col_series(df, 7, ["tên khách hàng", "ten khach hang", "tên kh"])
        dtac_series = _pick_col_series(df, 2, ["đối tác", "doi tac"])
        loai_series = _pick_col_series(df, 9, ["loại giao dịch", "loai giao dich"])
    else:
        acc_series = _pick_col_series(df, 8, ["nhân viên", "nhan vien", "inside account", "account", "tổ"])
        dt_series = _pick_col_series(df, 15, ["ngày hoàn thành", "ngay hoan thanh", "ngày hoàn tất", "tg hoàn tất"])
        hd_series = _pick_col_series(df, 1, ["số hđ", "so hd", "số hợp đồng", "so hop dong"])
        kh_series = _pick_col_series(df, 3, ["tên khách hàng", "ten khach hang", "tên đầy đủ", "tên kh"])
        dtac_series = _pick_col_series(df, 2, ["đối tác", "doi tac"])
        loai_series = _pick_col_series(df, 6, ["loại checklist", "loại giao dịch", "loại bảo trì"])

    rows_out: list[dict[str, Any]] = []
    cols = [str(c) for c in df.columns]
    for i in range(len(df)):
        acc = _nfc(acc_series.iloc[i]).upper()
        dt_raw = _nfc(dt_series.iloc[i])
        so_hd = _nfc(hd_series.iloc[i]).upper()
        if not acc and not so_hd:
            continue
        # Bỏ dòng tổng cộng nếu có
        if acc in ("TỔNG", "TONG", "TOTAL") or so_hd in ("TỔNG", "TONG", "TOTAL"):
            continue
        ngay_iso = _parse_report_date_iso(dt_raw, fallback_date=fallback_date)
        raw_obj = {cols[c_i]: _nfc(df.iat[i, c_i]) for c_i in range(len(cols))}
        rows_out.append({
            "ngay_bao_cao": ngay_iso,
            "inside_account": acc,
            "ngay_hoan_tat": dt_raw,
            "so_hd": so_hd,
            "ten_kh": _nfc(kh_series.iloc[i]),
            "doi_tac": _nfc(dtac_series.iloc[i]),
            "loai_giao_dich": _nfc(loai_series.iloc[i]),
            "raw_json": raw_obj,
        })
    return rows_out


def import_realtime_bytes(
    target: str,
    file_bytes: bytes,
    filename: str,
    target_date: date | None = None,
) -> dict[str, Any]:
    """Đọc file Excel và ghi vào bảng `ht_tk_theo_ngay` hoặc `ht_bt_theo_ngay` trên Supabase (thay thế nguyên tử theo ngày)."""
    t = target.strip().lower()
    table_name = TABLE_TK if t == "tk" else TABLE_BT
    rows = parse_realtime_excel_rows(t, file_bytes, filename, fallback_date=target_date)

    dates_in_file = sorted({r["ngay_bao_cao"] for r in rows if r["ngay_bao_cao"]})
    if not dates_in_file and target_date:
        dates_in_file = [target_date.isoformat()]

    conn = psycopg2.connect(_get_db_url(), connect_timeout=15)
    try:
        _ensure_table_schema(conn, table_name)
        with conn.cursor() as cur:
            for d_iso in dates_in_file:
                cur.execute(f'DELETE FROM public."{table_name}" WHERE ngay_bao_cao = %s', (d_iso,))
            if rows:
                tuples = [
                    (
                        r["ngay_bao_cao"],
                        r["inside_account"],
                        r["ngay_hoan_tat"],
                        r["so_hd"],
                        r["ten_kh"],
                        r["doi_tac"],
                        r["loai_giao_dich"],
                        json.dumps(r["raw_json"], ensure_ascii=False),
                    )
                    for r in rows
                ]
                execute_values(
                    cur,
                    f'''
                    INSERT INTO public."{table_name}"
                    (ngay_bao_cao, inside_account, ngay_hoan_tat, so_hd, ten_kh, doi_tac, loai_giao_dich, raw_json)
                    VALUES %s
                    ''',
                    tuples,
                    page_size=500,
                )
        conn.commit()
    finally:
        conn.close()

    return {
        "ok": True,
        "target": t,
        "table": table_name,
        "count": len(rows),
        "dates": dates_in_file,
    }


def get_realtime_progress_report(
    date_str: str | None = None,
    doi_truong: str = "__ALL__",
    search: str = "",
    branch: str = "SG01",
    force_hr: bool = False,
) -> dict[str, Any]:
    """
    Tổng hợp Báo Cáo Tiến Độ RealTime theo Ngày / Đội Trưởng / Tìm kiếm Nhân Viên:
    - Đếm số lượng hoàn tất từ `ht_tk_theo_ngay` (TK) và `ht_bt_theo_ngay` (BT) theo `inside_account` trong `ngay_bao_cao`.
    - Ghép danh bạ HR (`Họ và tên NV`, `Đội Trưởng`, `Block`, `Active`) để hiển thị đầy đủ cả NS chưa có ca nào (0) hoặc lọc chính xác theo Đội Trưởng.
    """
    q_date = _parse_query_date(date_str)
    q_iso = q_date.isoformat()
    target_branch = (branch or "SG01").strip() or "SG01"

    ns_by_block, hr_map, base_leads, hr_meta = ops_svc._load_hr_directory(branch=target_branch, force=force_hr)

    tk_counts: dict[str, int] = {}
    bt_counts: dict[str, int] = {}
    tk_rt_sum: dict[str, float] = {}
    tk_rt_cnt: dict[str, int] = {}
    bt_rt_sum: dict[str, float] = {}
    bt_rt_cnt: dict[str, int] = {}
    tk_last_at: str = ""
    bt_last_at: str = ""
    tk_total_rows = 0
    bt_total_rows = 0

    conn = psycopg2.connect(_get_db_url(), connect_timeout=15)
    try:
        _ensure_table_schema(conn, TABLE_TK)
        _ensure_table_schema(conn, TABLE_BT)
        with conn.cursor() as cur:
            cur.execute(
                f'''
                SELECT UPPER(TRIM(COALESCE(inside_account, ''))), ngay_hoan_tat, so_hd, loai_giao_dich, raw_json
                FROM public."{TABLE_TK}"
                WHERE ngay_bao_cao = %s
                ''',
                (q_iso,),
            )
            for acc, ngay_ht, so_hd_col, loai_gd_col, raw_json in cur.fetchall():
                acc_s = _nfc(acc).upper()
                if not acc_s:
                    continue
                tk_counts[acc_s] = tk_counts.get(acc_s, 0) + 1
                tk_total_rows += 1
                if ngay_ht and str(ngay_ht) > tk_last_at:
                    tk_last_at = str(ngay_ht)

                # Tính RT-TK = (Ngày hoàn tất [cột I] - Ngày tạo PTC [cột B]) * 24 (giờ)
                # Loại bỏ các HĐ có Loại giao dịch chứa "Swap" hoặc Số hợp đồng bắt đầu bằng "SGG"
                so_hd_val = _nfc(so_hd_col) or _extract_raw_field(
                    raw_json, ["số hợp đồng", "so hop dong", "số hđ", "so hd"], fallback_idx=0
                )
                loai_gd_val = _nfc(loai_gd_col) or _extract_raw_field(
                    raw_json, ["loại giao dịch", "loai giao dich"], fallback_idx=9
                )
                if not _is_excluded_rt_tk(so_hd_val, loai_gd_val):
                    ngay_tao_ptc = _extract_raw_field(
                        raw_json, ["ngày tạo ptc", "ngay tao ptc", "tg tạo ptc", "ngày tạo"], fallback_idx=1
                    )
                    ngay_ht_val = _nfc(ngay_ht) or _extract_raw_field(
                        raw_json, ["ngày hoàn tất", "ngay hoan tat", "ngày hoàn thành"], fallback_idx=8
                    )
                    rt_h = _calc_rt_hours(ngay_tao_ptc, ngay_ht_val)
                    if rt_h is not None:
                        tk_rt_sum[acc_s] = tk_rt_sum.get(acc_s, 0.0) + rt_h
                        tk_rt_cnt[acc_s] = tk_rt_cnt.get(acc_s, 0) + 1

            cur.execute(
                f'''
                SELECT UPPER(TRIM(COALESCE(inside_account, ''))), ngay_hoan_tat, raw_json
                FROM public."{TABLE_BT}"
                WHERE ngay_bao_cao = %s
                ''',
                (q_iso,),
            )
            for acc, ngay_ht, raw_json in cur.fetchall():
                acc_s = _nfc(acc).upper()
                if not acc_s:
                    continue
                bt_counts[acc_s] = bt_counts.get(acc_s, 0) + 1
                bt_total_rows += 1
                if ngay_ht and str(ngay_ht) > bt_last_at:
                    bt_last_at = str(ngay_ht)

                # Tính RT-BT = (Ngày hoàn thành [cột P] - Ngày checklist [cột G]) * 24 (giờ)
                ngay_cl = _extract_raw_field(
                    raw_json, ["ngày checklist", "ngay checklist", "tg tạo checklist", "ngày tạo"], fallback_idx=6
                )
                ngay_ht_val = _nfc(ngay_ht) or _extract_raw_field(
                    raw_json, ["ngày hoàn thành", "ngay hoan thanh", "ngày hoàn tất"], fallback_idx=15
                )
                rt_h = _calc_rt_hours(ngay_cl, ngay_ht_val)
                if rt_h is not None:
                    bt_rt_sum[acc_s] = bt_rt_sum.get(acc_s, 0.0) + rt_h
                    bt_rt_cnt[acc_s] = bt_rt_cnt.get(acc_s, 0) + 1
    finally:
        conn.close()

    def _build_rt_fields(acc_key: str) -> dict[str, Any]:
        tk_c = tk_rt_cnt.get(acc_key, 0)
        bt_c = bt_rt_cnt.get(acc_key, 0)
        return {
            "rtTk": round(tk_rt_sum[acc_key] / tk_c, 2) if tk_c > 0 else None,
            "rtTkCount": tk_c,
            "rtBt": round(bt_rt_sum[acc_key] / bt_c, 2) if bt_c > 0 else None,
            "rtBtCount": bt_c,
        }

    # Gom toàn bộ tài khoản từ HR (Active) + mọi tài khoản xuất hiện trong TK/BT hôm đó
    rows_by_acc: dict[str, dict[str, Any]] = {}
    seen_hr_ids: set[int] = set()
    for info in hr_map.values():
        oid = id(info)
        if oid in seen_hr_ids:
            continue
        seen_hr_ids.add(oid)
        acc = _nfc(info.get("acc")).upper()
        if not acc:
            continue
        is_active = bool(info.get("is_active", False))
        has_work = (acc in tk_counts) or (acc in bt_counts)
        if not is_active and not has_work:
            continue
        blk = _nfc(info.get("block"))
        lead = _nfc(info.get("truong") or ns_by_block.get(blk, {}).get("truong") or "(chưa rõ)")
        rows_by_acc[acc] = {
            "hoTen": _nfc(info.get("name")) or acc,
            "insideAccount": acc,
            "maNv": _nfc(info.get("ma_nv")),
            "doiTruong": lead,
            "block": blk,
            "isActive": is_active,
            "slTk": tk_counts.get(acc, 0),
            "slBt": bt_counts.get(acc, 0),
            "tongHoanTat": tk_counts.get(acc, 0) + bt_counts.get(acc, 0),
            **_build_rt_fields(acc),
        }

    # Bổ sung tài khoản có trong DB nhưng chưa có trên HR Sheet
    for acc in sorted(set(tk_counts.keys()) | set(bt_counts.keys())):
        if acc in rows_by_acc:
            continue
        info = ops_svc._lookup_hr(hr_map, acc)
        blk = _nfc(info.get("block"))
        lead = _nfc(info.get("truong") or ns_by_block.get(blk, {}).get("truong") or "(chưa rõ)")
        rows_by_acc[acc] = {
            "hoTen": _nfc(info.get("name")) or acc,
            "insideAccount": acc,
            "maNv": _nfc(info.get("ma_nv")),
            "doiTruong": lead,
            "block": blk,
            "isActive": bool(info.get("is_active", True)),
            "slTk": tk_counts.get(acc, 0),
            "slBt": bt_counts.get(acc, 0),
            "tongHoanTat": tk_counts.get(acc, 0) + bt_counts.get(acc, 0),
            **_build_rt_fields(acc),
        }

    all_leads = ops_svc._merge_team_leads(
        base_leads,
        [r["doiTruong"] for r in rows_by_acc.values()],
    )

    lead_filter = _nfc(doi_truong)
    lead_key = "" if lead_filter in ("", "__ALL__") else lead_filter.casefold()
    search_key = _nfc(search).casefold()

    filtered: list[dict[str, Any]] = []
    for item in rows_by_acc.values():
        if lead_key and item["doiTruong"].casefold() != lead_key:
            continue
        if search_key:
            hay = f"{item['hoTen']} {item['insideAccount']} {item['maNv']} {item['block']} {item['doiTruong']}".casefold()
            if search_key not in hay:
                continue
        filtered.append(item)

    # Sắp xếp: Tổng hoàn tất giảm dần → Họ tên tăng dần
    filtered.sort(key=lambda x: (-x["tongHoanTat"], -x["slBt"], -x["slTk"], x["hoTen"], x["insideAccount"]))

    sum_tk = sum(r["slTk"] for r in filtered)
    sum_bt = sum(r["slBt"] for r in filtered)
    sum_total = sum(r["tongHoanTat"] for r in filtered)
    active_with_work = sum(1 for r in filtered if r["tongHoanTat"] > 0)

    filtered_accs = {r["insideAccount"] for r in filtered}
    tot_rt_tk_sum = sum(tk_rt_sum.get(a, 0.0) for a in filtered_accs)
    tot_rt_tk_cnt = sum(tk_rt_cnt.get(a, 0) for a in filtered_accs)
    tot_rt_bt_sum = sum(bt_rt_sum.get(a, 0.0) for a in filtered_accs)
    tot_rt_bt_cnt = sum(bt_rt_cnt.get(a, 0) for a in filtered_accs)

    return {
        "generatedAt": datetime.now(VN_TZ).strftime("%d/%m/%Y %H:%M:%S"),
        "queryDate": q_iso,
        "queryDateLabel": q_date.strftime("%d/%m/%Y"),
        "doiTruong": lead_filter if lead_key else "__ALL__",
        "teamLeads": all_leads,
        "summary": {
            "totalStaff": len(filtered),
            "staffWithWork": active_with_work,
            "totalTk": sum_tk,
            "totalBt": sum_bt,
            "totalCompleted": sum_total,
            "avgRtTk": round(tot_rt_tk_sum / tot_rt_tk_cnt, 2) if tot_rt_tk_cnt > 0 else None,
            "avgRtBt": round(tot_rt_bt_sum / tot_rt_bt_cnt, 2) if tot_rt_bt_cnt > 0 else None,
            "dbTotalTk": tk_total_rows,
            "dbTotalBt": bt_total_rows,
            "tkLatestTime": tk_last_at,
            "btLatestTime": bt_last_at,
        },
        "rows": filtered,
        "sources": hr_meta,
    }


# ─────────────────────────────────────────────────────────────────────────────
#  WORKER ĐỔ DATA TỰ ĐỘNG TỪ FPT INSIDE (TRIỂN KHAI + BẢO TRÌ THEO NGÀY)
# ─────────────────────────────────────────────────────────────────────────────
def _append_log(msg: str, level: str = "info") -> None:
    ts = datetime.now(VN_TZ).strftime("%H:%M:%S")
    with _state_lock:
        logs = _sync_state.get("logs") or []
        logs.append({"time": ts, "level": level, "msg": str(msg)})
        _sync_state["logs"] = logs[-120:]


def _set_state(**kwargs: Any) -> None:
    with _state_lock:
        _sync_state.update(kwargs)


def get_sync_status() -> dict[str, Any]:
    with _state_lock:
        return dict(_sync_state)


def cancel_sync() -> tuple[bool, str]:
    inside_import.cancel()
    with _state_lock:
        if _sync_state.get("running"):
            _sync_state["message"] = "Đang dừng tiến trình đổ data RealTime..."
            return True, "Đã gửi lệnh dừng đổ data RealTime."
    return False, "Không có tiến trình đổ data RealTime nào đang chạy."


def _run_sync_worker(
    *,
    target_date: date,
    partner: str,
    include_tk: bool,
    include_bt: bool,
) -> None:
    targets: list[str] = []
    if include_tk:
        targets.append("tk")
    if include_bt:
        targets.append("bt")

    started_at = datetime.now(VN_TZ).strftime("%d/%m/%Y %H:%M:%S")
    _set_state(
        running=True,
        phase="starting",
        percent=4,
        message=f"Đang chuẩn bị đổ data RealTime ngày {target_date:%d/%m/%Y}...",
        targetDate=target_date.isoformat(),
        partner=partner,
        logs=[],
        lastRunAt=started_at,
        lastError="",
        tkCount=None,
        btCount=None,
    )
    _append_log(f"🚀 Bắt đầu đổ data Tiến Độ RealTime ngày {target_date:%d/%m/%Y} (Đối tác: {partner})")

    ucfg = _user_cfg_loader() if callable(_user_cfg_loader) else {}
    acc = (ucfg.get("inside_account") or "").strip() or None
    pwd = (ucfg.get("inside_password") or "").strip() or None
    use_otp = bool(ucfg.get("use_inside_otp", True))
    totp = (ucfg.get("totp_secret") or "").strip() or None

    results_summary: dict[str, int] = {}
    import_errors: list[str] = []

    def _on_file(tgt: str, filepath: str) -> None:
        try:
            with open(filepath, "rb") as f:
                raw = f.read()
            res = import_realtime_bytes(tgt, raw, os.path.basename(filepath), target_date=target_date)
            results_summary[tgt] = int(res.get("count", 0))
            _append_log(
                f"✅ Đã nạp {res['count']} dòng vào bảng {res['table']} (ngày {target_date:%d/%m/%Y})."
            )
            if tgt == "tk":
                _set_state(tkCount=res["count"])
            else:
                _set_state(btCount=res["count"])
        except Exception as exc:
            err = f"{tgt.upper()}: {exc}"
            import_errors.append(err)
            _append_log(f"❌ Lỗi ghi DB {err}", "error")

    def _on_prog(phase: str, pct: int, msg: str) -> None:
        _set_state(phase=phase, percent=pct, message=msg)

    try:
        res = inside_import.run_auto_import_realtime_progress(
            targets=targets,
            partner=partner,
            target_date=target_date,
            on_file=_on_file,
            on_progress=_on_prog,
            on_log=_append_log,
            account=acc,
            password=pwd,
            use_otp=use_otp,
            totp_secret=totp,
        )
        all_errs = list(res.get("target_errors") or []) + import_errors
        if res.get("error"):
            all_errs.insert(0, str(res["error"]))
        for zt in res.get("zero_targets") or []:
            results_summary.setdefault(zt, 0)
            # Nếu hôm nay Inside trả 0 dòng -> cập nhật DB ngày đó về 0
            try:
                import_realtime_bytes(zt, b"", f"{zt}_empty.csv", target_date=target_date)
            except Exception:
                pass
            if zt == "tk":
                _set_state(tkCount=0)
            else:
                _set_state(btCount=0)

        done_at = datetime.now(VN_TZ).strftime("%d/%m/%Y %H:%M:%S")
        parts = []
        if "tk" in results_summary:
            parts.append(f"TK: {results_summary['tk']}")
        if "bt" in results_summary:
            parts.append(f"BT: {results_summary['bt']}")
        summary_str = " · ".join(parts) or "Không có dữ liệu mới"

        if res.get("cancelled"):
            _set_state(
                running=False,
                phase="cancelled",
                percent=0,
                message="Đã dừng đổ data RealTime.",
                lastCompletedAt=done_at,
                lastCompletedTs=time.time(),
                lastStatus="cancelled",
                lastSummary=summary_str,
            )
        elif not all_errs:
            # Nếu vừa đổ đủ cho ngày hôm qua (hoặc ngày trước hôm nay) -> đánh dấu đã chốt đủ ca sau 17:00
            today_vn = datetime.now(VN_TZ).date()
            if target_date == (today_vn - timedelta(days=1)) and include_tk and include_bt:
                try:
                    _save_rt_auto_state({"lastFinalizedYesterdayDate": target_date.isoformat()})
                except Exception:
                    pass
            _set_state(
                running=False,
                phase="done",
                percent=100,
                message=f"Hoàn tất đổ data RealTime ngày {target_date:%d/%m/%Y} ({summary_str})",
                lastCompletedAt=done_at,
                lastCompletedTs=time.time(),
                lastStatus="done",
                lastSummary=summary_str,
                lastError="",
            )
        else:
            status_val = "partial" if results_summary else "error"
            _set_state(
                running=False,
                phase=status_val,
                percent=100 if results_summary else 0,
                message="; ".join(all_errs[:2]),
                lastCompletedAt=done_at,
                lastCompletedTs=time.time(),
                lastStatus=status_val,
                lastSummary=summary_str,
                lastError="; ".join(all_errs),
            )
    except Exception as exc:
        log.exception("Lỗi worker Đổ Data Tiến Độ RealTime: %s", exc)
        _append_log(f"❌ Lỗi không mong muốn: {exc}", "error")
        _set_state(
            running=False,
            phase="error",
            percent=0,
            message=str(exc),
            lastCompletedAt=datetime.now(VN_TZ).strftime("%d/%m/%Y %H:%M:%S"),
            lastCompletedTs=time.time(),
            lastStatus="error",
            lastError=str(exc),
        )


def start_sync_now(
    *,
    date_str: str | None = None,
    partner: str = "Phương Nam-01",
    include_tk: bool = True,
    include_bt: bool = True,
) -> tuple[bool, str, dict[str, Any]]:
    if not (include_tk or include_bt):
        return False, "Phải chọn ít nhất Triển Khai hoặc Bảo Trì.", get_sync_status()
    if inside_import.get_state().get("running"):
        return False, "FPT Inside đang bận chạy một tiến trình khác, vui lòng chờ hoàn tất.", get_sync_status()
    with _state_lock:
        if _sync_state.get("running"):
            return False, "Tiến trình đổ data RealTime đang chạy.", dict(_sync_state)

    q_date = _parse_query_date(date_str)
    th = threading.Thread(
        target=_run_sync_worker,
        kwargs={
            "target_date": q_date,
            "partner": (partner or "Phương Nam-01").strip() or "Phương Nam-01",
            "include_tk": bool(include_tk),
            "include_bt": bool(include_bt),
        },
        daemon=True,
        name="realtime-progress-sync",
    )
    th.start()
    time.sleep(0.05)
    return True, f"Đã khởi chạy đổ data RealTime ngày {q_date:%d/%m/%Y}...", get_sync_status()


def sync_realtime_blocking(
    *,
    date_str: str | None = None,
    partner: str | None = None,
    include_tk: bool = True,
    include_bt: bool = True,
    wait_busy_seconds: int = 180,
) -> tuple[bool, str, dict[str, Any]]:
    """
    Đổ data Tiến Độ RealTime đồng bộ (blocking) từ FPT Inside lên Supabase (`ht_tk_theo_ngay` & `ht_bt_theo_ngay`).
    Nếu Inside đang chạy tiến trình khác, tự chờ tối đa `wait_busy_seconds` trước khi chạy.
    """
    cfg = get_rt_auto_config()
    eff_partner = (partner or cfg.get("partner") or "Phương Nam-01").strip() or "Phương Nam-01"
    q_date = _parse_query_date(date_str)

    deadline = time.time() + max(0, int(wait_busy_seconds))
    while inside_import.get_state().get("running") or get_sync_status().get("running"):
        if time.time() >= deadline:
            return False, "FPT Inside đang bận quá lâu, không thể đổ data RealTime trước khi gửi.", get_sync_status()
        time.sleep(3)

    _run_sync_worker(
        target_date=q_date,
        partner=eff_partner,
        include_tk=bool(include_tk),
        include_bt=bool(include_bt),
    )
    st = get_sync_status()
    ok = st.get("lastStatus") in ("done", "success")
    msg = str(st.get("message") or st.get("lastError") or ("Hoàn tất" if ok else "Lỗi đổ data"))
    return ok, msg, st


# ─────────────────────────────────────────────────────────────────────────────
#  LỊCH TỰ ĐỘNG ĐỔ DATA REALTIME (MỐC CỐ ĐỊNH 13:00, 17:00 & CHU KỲ LẶP)
# ─────────────────────────────────────────────────────────────────────────────
DEFAULT_RT_AUTO_CONFIG: dict[str, Any] = {
    "partner": "Phương Nam-01",
    "includeTk": True,
    "includeBt": True,
    "dailyEnabled": True,
    "dailyTimes": ["13:00", "17:00"],
    "intervalEnabled": False,
    "intervalMinutes": 120,
    "finalizeYesterdayEnabled": True,
    "finalizeYesterdayTime": "08:03",
}

_rt_cfg_lock = threading.Lock()
_rt_sched_lock = threading.Lock()
_rt_sched_started = False


def _rt_auto_config_path() -> str:
    return os.path.join(config.get_app_dir(), "runtime", "realtime_progress_auto.json")


def _rt_auto_state_path() -> str:
    return os.path.join(config.get_app_dir(), "runtime", "realtime_progress_auto_state.json")


def _load_rt_auto_state() -> dict[str, Any]:
    path = _rt_auto_state_path()
    if os.path.isfile(path):
        try:
            with open(path, "r", encoding="utf-8") as f:
                raw = json.load(f)
            if isinstance(raw, dict):
                return raw
        except Exception:
            pass
    return {"lastFinalizedYesterdayDate": ""}


def _save_rt_auto_state(data: dict[str, Any]) -> None:
    path = _rt_auto_state_path()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f"{path}.tmp.{os.getpid()}.{int(time.time() * 1000)}"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


def _normalize_single_hm(raw: Any, default_hm: str = "08:03") -> str:
    s = str(raw or "").strip()
    parts = s.split(":")
    if len(parts) == 2:
        try:
            hh, mm = int(parts[0]), int(parts[1])
            if 0 <= hh <= 23 and 0 <= mm <= 59:
                return f"{hh:02d}:{mm:02d}"
        except ValueError:
            pass
    return default_hm


def _normalize_rt_daily_times(raw: Any) -> list[str]:
    if not isinstance(raw, list):
        return list(DEFAULT_RT_AUTO_CONFIG["dailyTimes"])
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
        if not (0 <= hh <= 23 and 0 <= mm <= 59):
            continue
        norm = f"{hh:02d}:{mm:02d}"
        if norm not in seen:
            seen.add(norm)
            out.append(norm)
    out.sort()
    return out


def get_rt_auto_config() -> dict[str, Any]:
    with _rt_cfg_lock:
        path = _rt_auto_config_path()
        if os.path.isfile(path):
            try:
                with open(path, "r", encoding="utf-8") as f:
                    raw = json.load(f)
                if isinstance(raw, dict):
                    merged = {**DEFAULT_RT_AUTO_CONFIG, **raw}
                    merged["dailyTimes"] = _normalize_rt_daily_times(merged.get("dailyTimes"))
                    merged["intervalMinutes"] = max(15, min(720, int(merged.get("intervalMinutes") or 120)))
                    merged["dailyEnabled"] = bool(merged.get("dailyEnabled", False))
                    merged["intervalEnabled"] = bool(merged.get("intervalEnabled", False))
                    merged["includeTk"] = bool(merged.get("includeTk", True))
                    merged["includeBt"] = bool(merged.get("includeBt", True))
                    merged["partner"] = str(merged.get("partner") or "Phương Nam-01").strip() or "Phương Nam-01"
                    merged["finalizeYesterdayEnabled"] = bool(merged.get("finalizeYesterdayEnabled", True))
                    merged["finalizeYesterdayTime"] = _normalize_single_hm(merged.get("finalizeYesterdayTime"), "08:03")
                    return merged
            except Exception as exc:
                log.warning("Không đọc được realtime_progress_auto.json: %s", exc)
        return dict(DEFAULT_RT_AUTO_CONFIG)


def save_rt_auto_config(patch: dict[str, Any]) -> dict[str, Any]:
    cur = get_rt_auto_config()
    raw = {**cur, **(patch if isinstance(patch, dict) else {})}
    cleaned = {
        "partner": str(raw.get("partner") or "Phương Nam-01").strip() or "Phương Nam-01",
        "includeTk": bool(raw.get("includeTk", True)),
        "includeBt": bool(raw.get("includeBt", True)),
        "dailyEnabled": bool(raw.get("dailyEnabled", False)),
        "dailyTimes": _normalize_rt_daily_times(raw.get("dailyTimes")) if "dailyTimes" in raw else list(cur["dailyTimes"]),
        "intervalEnabled": bool(raw.get("intervalEnabled", False)),
        "intervalMinutes": max(15, min(720, int(raw.get("intervalMinutes") or 120))),
        "finalizeYesterdayEnabled": bool(raw.get("finalizeYesterdayEnabled", True)),
        "finalizeYesterdayTime": _normalize_single_hm(raw.get("finalizeYesterdayTime"), "08:03"),
    }
    path = _rt_auto_config_path()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f"{path}.tmp.{os.getpid()}.{int(time.time() * 1000)}"
    with _rt_cfg_lock:
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(cleaned, f, ensure_ascii=False, indent=2)
        os.replace(tmp, path)
    return cleaned


def compute_next_rt_schedule_run(
    cfg: dict[str, Any] | None = None,
    now: datetime | None = None,
) -> tuple[str | None, str]:
    c = cfg or get_rt_auto_config()
    cur = now or datetime.now(VN_TZ)
    candidates: list[tuple[datetime, str]] = []

    if c.get("dailyEnabled") and c.get("dailyTimes"):
        for t_str in c.get("dailyTimes") or []:
            try:
                hh, mm = [int(p) for p in str(t_str).split(":", 1)]
            except Exception:
                continue
            cand = cur.replace(hour=hh, minute=mm, second=0, microsecond=0)
            if cand <= cur:
                cand = cand + timedelta(days=1)
            candidates.append((cand, f"Mốc {cand.strftime('%H:%M')}"))

    if c.get("intervalEnabled"):
        mins = max(15, int(c.get("intervalMinutes") or 120))
        last_ts = float(get_sync_status().get("lastCompletedTs") or 0)
        base_dt = datetime.fromtimestamp(last_ts, tz=VN_TZ) if last_ts > 0 else cur
        cand = base_dt + timedelta(minutes=mins)
        if cand <= cur:
            cand = cur + timedelta(minutes=1)
        candidates.append((cand, f"Chu kỳ {mins}p"))

    if not candidates:
        return None, ""
    nxt, reason = min(candidates, key=lambda x: x[0])
    return nxt.strftime("%d/%m/%Y %H:%M"), reason


def get_rt_auto_status() -> dict[str, Any]:
    cfg = get_rt_auto_config()
    st = get_sync_status()
    nxt_str, nxt_reason = compute_next_rt_schedule_run(cfg)
    st["nextRunAt"] = nxt_str
    st["nextRunReason"] = nxt_reason
    st["lastFinalizedYesterdayDate"] = _load_rt_auto_state().get("lastFinalizedYesterdayDate", "")
    return {
        "config": cfg,
        "state": st,
    }


def should_run_yesterday_catchup(cfg: dict[str, Any], now: datetime, last_finalized_date: str) -> tuple[bool, str]:
    """
    Kiểm tra đã đến giờ chốt bù trọn ngày hôm qua (lấy đủ các ca hoàn tất sau 17:00) chưa.
    Trả về (True, yesterday_iso) nếu hôm qua chưa được chốt và đã qua mốc `finalizeYesterdayTime`.
    """
    if not cfg.get("finalizeYesterdayEnabled", True):
        return False, ""
    yesterday_iso = (now.date() - timedelta(days=1)).isoformat()
    if last_finalized_date == yesterday_iso:
        return False, yesterday_iso
    hm_now = now.strftime("%H:%M")
    hm_target = _normalize_single_hm(cfg.get("finalizeYesterdayTime"), "08:03")
    return (hm_now >= hm_target), yesterday_iso


def _rt_auto_scheduler_loop() -> None:
    log.info("Khởi động scheduler Auto Đổ Data Tiến Độ RealTime (chốt bù hôm qua 08:03 + hôm nay 13:00 & 17:00).")
    last_daily_key = ""
    last_interval_ts = time.time()
    last_catchup_attempt_ts = 0.0
    while True:
        try:
            cfg = get_rt_auto_config()
            now = datetime.now(VN_TZ)
            should_run = False
            reason = ""
            pending_daily_key = ""
            target_date_iso = now.date().isoformat()

            # Ưu tiên 1: Chốt bù trọn ngày hôm qua (00:00-23:59) để không sót ca hoàn tất sau 17:00
            persisted = _load_rt_auto_state()
            need_catchup, yesterday_iso = should_run_yesterday_catchup(
                cfg, now, str(persisted.get("lastFinalizedYesterdayDate") or "")
            )
            if need_catchup and (time.time() - last_catchup_attempt_ts) >= 300:
                should_run = True
                reason = f"chốt bù hôm qua ({yesterday_iso})"
                target_date_iso = yesterday_iso
                last_catchup_attempt_ts = time.time()

            if not should_run and cfg.get("dailyEnabled") and cfg.get("dailyTimes"):
                hm = now.strftime("%H:%M")
                today_prefix = now.strftime("%Y-%m-%d")
                # Cho phép thử lại trong cửa sổ 15 phút sau mốc hẹn nếu đúng phút mốc Inside đang bận
                for t_str in (cfg.get("dailyTimes") or []):
                    try:
                        th, tm = [int(p) for p in str(t_str).split(":", 1)]
                    except Exception:
                        continue
                    slot_dt = now.replace(hour=th, minute=tm, second=0, microsecond=0)
                    diff_min = (now - slot_dt).total_seconds() / 60.0
                    slot_key = f"{today_prefix} {t_str}"
                    if 0 <= diff_min < 15 and slot_key != last_daily_key:
                        should_run = True
                        reason = f"mốc {t_str}"
                        pending_daily_key = slot_key
                        break

            if not should_run and cfg.get("intervalEnabled"):
                mins = max(15, int(cfg.get("intervalMinutes") or 120))
                if (time.time() - last_interval_ts) >= mins * 60:
                    last_interval_ts = time.time()
                    should_run = True
                    reason = f"chu kỳ {mins}p"

            if should_run:
                if inside_import.get_state().get("running") or get_sync_status().get("running"):
                    log.info("Bỏ qua tạm đợt Auto Tiến Độ RealTime (%s) vì Inside đang bận (sẽ tự thử lại sau 20s).", reason)
                else:
                    ok, msg, _ = start_sync_now(
                        date_str=target_date_iso,
                        partner=cfg.get("partner") or "Phương Nam-01",
                        include_tk=bool(cfg.get("includeTk", True)),
                        include_bt=bool(cfg.get("includeBt", True)),
                    )
                    log.info("Auto Tiến Độ RealTime (%s): ok=%s, msg=%s", reason, ok, msg)
                    if ok:
                        if pending_daily_key:
                            last_daily_key = pending_daily_key
                        if target_date_iso == now.date().isoformat():
                            last_interval_ts = time.time()
        except Exception as exc:
            log.warning("Lỗi vòng lặp scheduler Tiến Độ RealTime: %s", exc)
        time.sleep(20)


def maybe_autostart_rt_scheduler() -> None:
    global _rt_sched_started
    with _rt_sched_lock:
        if _rt_sched_started:
            return
        _rt_sched_started = True
        threading.Thread(target=_rt_auto_scheduler_loop, daemon=True, name="realtime-progress-sched").start()

"""
dashboard_kpis_importer.py — Bộ nạp dữ liệu KPIs Tổng Quan (tk, bt, cll30n) an toàn 100%.

Nguyên tắc bất biến (bảo toàn 1:1 với Tool KPI, cải tiến an toàn ghi DB):
1. MERGE_NO_OVERWRITE tuyệt đối: không bao giờ DELETE / TRUNCATE / DROP dữ liệu lịch sử cũ.
   Chỉ INSERT các dòng mới chưa tồn tại theo transaction PostgreSQL (`execute_values`).
2. Không ghi/chạm vào bảng `hr` trên PostgreSQL (nhân sự đọc duy nhất từ Sheet 17QLc9... GID 32204814).
3. Kiểm tra chéo loại file (Cross-dataset Guard) + cột bắt buộc trước khi xử lý.
4. Khóa chống trùng lặp y hệt Tool KPI:
   - `tk` (5 cột): UPPER(Số hợp đồng) || UPPER(Nhân viên) || STR(TG tạo PTC) || STR(Ngày hoàn tất PTC) || UPPER(Loại giao dịch)
   - `bt` (5 cột): UPPER(Số HĐ) || UPPER(Nhân viên) || STR(TG Tạo) || STR(TG Hoàn Tất) || STR(Thời gian hẹn)
   - `cll30n` (3 cột): (UPPER(Số HĐ), UPPER(Nhân viên), date_complete)
5. Làm giàu cột (Enrichment) 1:1 trước khi lưu:
   - `tk`: is_gsafe, is_swap, dung_hen, dt_complete, dt_created, date_complete, rt_hours
   - `bt`: dung_hen, dt_complete, dt_created, date_complete, rt_hours
   - `cll30n`: chuẩn hóa 14 cột chuẩn, tính is_clps_7n_bt, is_cll30n, so_lan_lap và lọc chỉ giữ is_cll30n == True
6. Hỗ trợ 2 chế độ lịch chạy tự động song song:
   - Lịch theo chu kỳ (`intervalEnabled`, `intervalMinutes`)
   - Lịch định kỳ theo mốc giờ cố định trong ngày (`dailyEnabled`, `dailyTimes`: ["08:00", "13:30", "19:00"])
"""

from __future__ import annotations

import html
import io
import json
import logging
import os
import re
import threading
import time
import unicodedata
from datetime import date, datetime, timedelta, timezone
from typing import Any, Callable

import numpy as np
import pandas as pd
from psycopg2.extras import execute_values

import config
from modules import dashboard_kpis_service as kpi_svc
from modules import supabase_db

log = logging.getLogger("dashboard_kpis_importer")

VN_TZ = timezone(timedelta(hours=7))

VALID_TARGETS = ("tk", "bt", "cll30n")
TARGET_LABELS = {
    "tk": "Data Triển Khai (TK)",
    "bt": "Data Bảo Trì (BT)",
    "cll30n": "CLL30N (CLL30)",
}

_NATIVE_UNDERSCORE_COLS = frozenset({
    "is_gsafe",
    "is_swap",
    "dung_hen",
    "dt_complete",
    "dt_created",
    "sort_dt",
    "date_complete",
    "rt_hours",
    "tinh_trang_dau_vao",
    "huong_xu_ly",
    "so_lan_lap",
    "is_clps_7n_bt",
    "is_cll30n",
    "tg_hoan_tat",
    "ngay_hoan_tat",
    "is_clpn7n_tk",
})

_CLL30N_CANONICAL_COLS = [
    "Số HĐ",
    "Khách Hàng",
    "Nhân viên",
    "Tg hoàn tất",
    "Tg tạo CLPS",
    "Tg hoàn tất CLPS",
    "tinh_trang_dau_vao",
    "huong_xu_ly",
    "date_complete",
    "dt_complete",
    "dt_created",
    "is_clps_7n_bt",
    "is_cll30n",
    "so_lan_lap",
]

DEFAULT_KPI_AUTO_CONFIG: dict[str, Any] = {
    "partner": "Phương Nam-01",
    "includeTk": True,
    "includeBt": True,
    "includeCll30n": True,
    "intervalEnabled": False,
    "intervalMinutes": 120,
    "dailyEnabled": False,
    "dailyTimes": ["08:00", "13:30", "19:00"],
}

_cfg_lock = threading.Lock()
_state_lock = threading.Lock()
_pg_write_lock = threading.Lock()
_sched_lock = threading.Lock()
_sched_wake = threading.Event()
_sched_thread: threading.Thread | None = None
_cancel_flag = False
_user_cfg_loader: Callable[[], dict[str, Any]] | None = None

_auto_state: dict[str, Any] = {
    "running": False,
    "phase": "idle",  # idle | waiting_lock | logging_in | tk | bt | cll30n | reloading | done | partial | error | cancelled
    "percent": 0,
    "message": "",
    "logs": [],
    "partner": "Phương Nam-01",
    "dateFrom": "",
    "dateTo": "",
    "lastTrigger": "",  # manual | interval | daily
    "lastRunAt": None,
    "lastCompletedAt": None,
    "lastCompletedTs": 0.0,
    "nextRunAt": None,
    "nextRunReason": "",
    "lastStatus": "idle",
    "lastSummary": "",
    "lastError": "",
    "lastResults": {},  # {tk: {...}, bt: {...}, cll30n: {...}}
}

_TIME_HHMM_RE = re.compile(r"^([01]?\d|2[0-3]):([0-5]\d)$")


def register_user_cfg_loader(loader_fn: Callable[[], dict[str, Any]]) -> None:
    """Đăng ký hàm đọc user_config (tài khoản/OTP FPT Inside) từ app.py."""
    global _user_cfg_loader
    _user_cfg_loader = loader_fn


def _nfc(val: Any) -> str:
    return unicodedata.normalize("NFC", str(val or "")).strip()


def _clean_pg_col(col_name: Any) -> str:
    return _nfc(col_name).replace(".", "_").replace(" ", "_")


def _restore_pg_col(pg_col: str) -> str:
    if pg_col in _NATIVE_UNDERSCORE_COLS:
        return pg_col
    return _nfc(pg_col.replace("_", " "))


def _find_col(df: pd.DataFrame, candidate_names: list[str], default_idx: int | None = None) -> str | None:
    if df is None or df.empty:
        return None
    cols = list(df.columns)
    cols_clean = [_nfc(c).lower() for c in cols]
    for name in candidate_names:
        name_lower = _nfc(name).lower()
        for idx, col_c in enumerate(cols_clean):
            if name_lower == col_c:
                return cols[idx]
    for name in candidate_names:
        name_lower = _nfc(name).lower()
        for idx, col_c in enumerate(cols_clean):
            if name_lower in col_c:
                return cols[idx]
    if default_idx is not None and 0 <= default_idx < len(cols):
        return cols[default_idx]
    return None


def _get_required_col(df: pd.DataFrame, candidate_names: list[str]) -> str | None:
    return _find_col(df, candidate_names, default_idx=None)


# ─────────────────────────────────────────────────────────────────────────────
#  ĐỌC FILE ĐA ĐỊNH DẠNG (.xlsx / .xls / .csv / HTML <table>) + DÒ HEADER
# ─────────────────────────────────────────────────────────────────────────────
def _parse_html_table_bytes(b_data: bytes) -> pd.DataFrame | None:
    try:
        text = b_data.decode("utf-8", errors="ignore")
        if "<table" not in text.lower():
            return None
        tables = re.findall(r"<table[^>]*>(.*?)</table>", text, re.DOTALL | re.IGNORECASE)
        best_rows: list[list[str]] = []
        for tbl in tables:
            rows = re.findall(r"<tr[^>]*>(.*?)</tr>", tbl, re.DOTALL | re.IGNORECASE)
            parsed_rows: list[list[str]] = []
            for r in rows:
                cells = re.findall(r"<t[dh][^>]*>(.*?)</t[dh]>", r, re.DOTALL | re.IGNORECASE)
                clean_cells = [
                    html.unescape(re.sub(r"<[^>]+>", "", c)).replace("\xa0", " ").strip()
                    for c in cells
                ]
                if any(clean_cells):
                    parsed_rows.append(clean_cells)
            if len(parsed_rows) > len(best_rows):
                best_rows = parsed_rows
        if len(best_rows) > 1:
            max_len = max(len(r) for r in best_rows)
            norm_rows = [r + [""] * (max_len - len(r)) for r in best_rows]
            return pd.DataFrame(norm_rows[1:], columns=norm_rows[0])
        if len(best_rows) == 1:
            return pd.DataFrame(best_rows)
    except Exception:
        pass
    return None


def read_any_dataframe(file_bytes: bytes, filename: str) -> pd.DataFrame:
    """Đọc mọi định dạng file xuất từ FPT Inside / Excel / CSV (1:1 với Tool KPI)."""
    filename_lower = str(filename or "").lower()
    df: pd.DataFrame | None = None

    if filename_lower.endswith((".xlsx", ".xls", ".xlsm", ".xlsb", ".html", ".htm")):
        try:
            df = pd.read_excel(io.BytesIO(file_bytes), dtype=str)
        except Exception:
            df = _parse_html_table_bytes(file_bytes)

    if df is None:
        separators = [",", ";", "\t", "|"]
        encodings = ["utf-8", "utf-8-sig", "cp1252", "utf-16", "utf-16le", "latin1"]
        for enc in encodings:
            for sep in separators:
                try:
                    candidate = pd.read_csv(
                        io.BytesIO(file_bytes),
                        sep=sep,
                        encoding=enc,
                        dtype=str,
                        low_memory=False,
                        on_bad_lines="skip",
                    )
                    if candidate is not None and len(candidate.columns) >= 2:
                        df = candidate
                        break
                except Exception:
                    continue
            if df is not None and len(df.columns) >= 2:
                break

    if df is None:
        try:
            df = pd.read_csv(io.BytesIO(file_bytes), dtype=str, low_memory=False, on_bad_lines="skip")
        except Exception:
            try:
                df = pd.read_excel(io.BytesIO(file_bytes), dtype=str)
            except Exception:
                df = _parse_html_table_bytes(file_bytes)

    if df is None or df.empty:
        return pd.DataFrame()

    df.columns = [_nfc(c) for c in df.columns]

    # Header Row Auto Detection (quét 10 dòng đầu nếu dòng đầu là tiêu đề báo cáo)
    keywords = (
        "số hđ",
        "số hợp đồng",
        "nhân viên",
        "nhân sự",
        "inside account",
        "mã nv",
        "tg hoàn tất",
        "ngày hoàn tất",
        "tght",
        "khách hàng",
        "block",
    )
    cols_clean = [_nfc(c).lower() for c in df.columns]
    has_keyword = any(any(kw in c for kw in keywords) for c in cols_clean)

    if not has_keyword and len(df) > 1:
        for idx in range(min(10, len(df))):
            row_vals = [_nfc(v).lower() for v in df.iloc[idx].values]
            if any(any(kw in v for kw in keywords) for v in row_vals):
                new_cols = [_nfc(v) for v in df.iloc[idx].values]
                df = df.iloc[idx + 1:].reset_index(drop=True)
                df.columns = new_cols
                break

    df.columns = [_nfc(c) for c in df.columns]
    # Khử cột trùng tên nếu file Excel có cột trống lặp lại
    if df.columns.duplicated().any():
        seen: dict[str, int] = {}
        uniq_cols: list[str] = []
        for c in df.columns:
            base = c or "Col"
            if base not in seen:
                seen[base] = 0
                uniq_cols.append(base)
            else:
                seen[base] += 1
                uniq_cols.append(f"{base}_{seen[base]}")
        df.columns = uniq_cols

    df = df.dropna(how="all").reset_index(drop=True)
    return df


# ─────────────────────────────────────────────────────────────────────────────
#  ENRICHMENT 1:1 VỚI TOOL KPI (TK, BT, CLL30N)
# ─────────────────────────────────────────────────────────────────────────────
def _normalize_tk_aliases(df_in: pd.DataFrame) -> pd.DataFrame:
    """Chuẩn hóa alias tên cột từ file Báo cáo đúng hẹn Chi tiết Inside sang chuẩn bảng `tk`."""
    df = df_in.copy()
    alias_pairs = [
        ("Số hợp đồng", ["Số hợp đồng", "Số HĐ", "Số HD", "so_hd"]),
        ("Chi nhánh", ["Chi nhánh", "Chi Nhánh"]),
        ("Ngày tạo hợp đồng", ["Ngày tạo hợp đồng", "Ngày tạo HĐ"]),
        ("Ngày online", ["Ngày online", "Ngày Online"]),
        ("Đúng hẹn", ["Đúng hẹn", "Đúng Hẹn", "dung_hen", "Số lần đúng hẹn"]),
    ]
    for canonical, candidates in alias_pairs:
        if canonical not in df.columns:
            found = _get_required_col(df, candidates)
            if found and found in df.columns:
                df[canonical] = df[found]
    return df


def _enrich_tk_df(df_tk: pd.DataFrame) -> pd.DataFrame:
    if df_tk is None or df_tk.empty:
        return pd.DataFrame()
    df = _normalize_tk_aliases(df_tk)
    col_nv = _get_required_col(df, ["Nhân viên", "Nhân sự", "nhan_vien"]) or (
        df.columns[0] if len(df.columns) > 0 else "Nhân viên"
    )
    col_hd = _get_required_col(df, ["Số hợp đồng", "Số HĐ", "so_hd"]) or (
        df.columns[1] if len(df.columns) > 1 else "Số hợp đồng"
    )
    col_goi = _find_col(df, ["Gói dịch vụ", "goi_dich_vu"])
    col_loai = _find_col(df, ["Loại giao dịch", "loai_giao_dich"])
    col_dh = _find_col(df, ["Đúng hẹn", "dung_hen", "Số lần đúng hẹn"])
    col_complete = _find_col(df, ["Ngày hoàn tất PTC", "TG hoàn tất PTC", "TG hoàn tất", "Ngày online"])
    col_created = _find_col(df, ["TG tạo PTC", "TG tạo", "Ngày tạo", "Ngày tạo hợp đồng"])

    if col_nv and col_nv in df.columns:
        df["Nhân viên"] = df[col_nv].astype(str).str.strip().str.upper()
    if col_hd and col_hd in df.columns:
        df["Số hợp đồng"] = df[col_hd].astype(str).str.strip()

    goi_str = df[col_goi].astype(str) if col_goi and col_goi in df.columns else pd.Series("", index=df.index)
    loai_str = df[col_loai].astype(str) if col_loai and col_loai in df.columns else pd.Series("", index=df.index)

    df["is_gsafe"] = (
        df["Số hợp đồng"].astype(str).str.startswith("SGG", na=False)
        & (goi_str.str.strip().str.lower() == "offnet")
    )
    df["is_swap"] = loai_str.str.contains("Swap", case=False, na=False)

    dh_series = df[col_dh] if col_dh and col_dh in df.columns else pd.Series(0, index=df.index)
    df["dung_hen"] = pd.to_numeric(dh_series, errors="coerce").fillna(0).astype(int)

    complete_series = df[col_complete] if col_complete and col_complete in df.columns else pd.Series("", index=df.index)
    created_series = df[col_created] if col_created and col_created in df.columns else pd.Series("", index=df.index)

    df["dt_complete"] = pd.to_datetime(complete_series, dayfirst=True, errors="coerce")
    df["dt_created"] = pd.to_datetime(created_series, dayfirst=True, errors="coerce")
    df["date_complete"] = df["dt_complete"].dt.date

    rt_sec = (df["dt_complete"] - df["dt_created"]).dt.total_seconds()
    df["rt_hours"] = np.where(rt_sec >= 0, rt_sec / 3600.0, np.nan)
    return df


def _normalize_bt_aliases(df_in: pd.DataFrame) -> pd.DataFrame:
    df = df_in.copy()
    alias_pairs = [
        ("Số HĐ", ["Số HĐ", "Số hợp đồng", "Số HD", "so_hd"]),
        ("Đúng hẹn", ["Đúng hẹn", "Đúng Hẹn", "dung_hen", "Số lần đúng hẹn"]),
    ]
    for canonical, candidates in alias_pairs:
        if canonical not in df.columns:
            found = _get_required_col(df, candidates)
            if found and found in df.columns:
                df[canonical] = df[found]
    return df


def _enrich_bt_df(df_bt: pd.DataFrame) -> pd.DataFrame:
    if df_bt is None or df_bt.empty:
        return pd.DataFrame()
    df = _normalize_bt_aliases(df_bt)
    col_nv = _get_required_col(df, ["Nhân viên", "Nhân sự", "nhan_vien"]) or (
        df.columns[0] if len(df.columns) > 0 else "Nhân viên"
    )
    col_hd = _get_required_col(df, ["Số HĐ", "Số hợp đồng", "so_hd"]) or (
        df.columns[1] if len(df.columns) > 1 else "Số HĐ"
    )
    col_dh = _find_col(df, ["Đúng hẹn", "dung_hen", "Số lần đúng hẹn"])
    col_complete = _find_col(df, ["TG Hoàn Tất", "Thời gian hoàn tất", "TG hoàn tất"])
    col_created = _find_col(df, ["TG Tạo", "Thời gian tạo", "TG tạo"])

    if col_nv and col_nv in df.columns:
        df["Nhân viên"] = df[col_nv].astype(str).str.strip().str.upper()
    if col_hd and col_hd in df.columns:
        df["Số HĐ"] = df[col_hd].astype(str).str.strip()

    dh_series = df[col_dh] if col_dh and col_dh in df.columns else pd.Series(0, index=df.index)
    df["dung_hen"] = pd.to_numeric(dh_series, errors="coerce").fillna(0).astype(int)

    complete_series = df[col_complete] if col_complete and col_complete in df.columns else pd.Series("", index=df.index)
    created_series = df[col_created] if col_created and col_created in df.columns else pd.Series("", index=df.index)

    df["dt_complete"] = pd.to_datetime(complete_series, dayfirst=True, errors="coerce")
    df["dt_created"] = pd.to_datetime(created_series, dayfirst=True, errors="coerce")
    df["date_complete"] = df["dt_complete"].dt.date

    rt_sec = (df["dt_complete"] - df["dt_created"]).dt.total_seconds()
    df["rt_hours"] = np.where(rt_sec >= 0, rt_sec / 3600.0, np.nan)
    return df


def _process_cll30n_df(df_raw: pd.DataFrame) -> pd.DataFrame:
    """Chuẩn hóa Data CLL30N về đúng 14 cột chuẩn (1:1 với Tool KPI engine._process_cll30n_df)."""
    if df_raw is None or df_raw.empty:
        return pd.DataFrame()

    col_hd = _get_required_col(
        df_raw,
        ["Số HĐ", "Số hợp đồng", "so_hd", "so_hop_dong", "mã hđ", "hđ", "hd", "contract", "mã hợp đồng", "so hd"],
    ) or (df_raw.columns[0] if len(df_raw.columns) > 0 else "Số HĐ")

    col_kh = _get_required_col(
        df_raw,
        ["Khách Hàng", "Tên KH", "Tên khách hàng", "khach_hang", "ten_kh", "customer"],
    ) or (df_raw.columns[1] if len(df_raw.columns) > 1 else "Khách Hàng")

    col_nv = _get_required_col(
        df_raw,
        [
            "Nhân viên", "Nhân sự", "nhan_vien", "inside account", "mã nv",
            "inside", "ktv", "user", "account", "nhanvien", "tài khoản", "acc", "ktv xử lý",
        ],
    ) or (df_raw.columns[3] if len(df_raw.columns) > 3 else "Nhân viên")

    col_g = _get_required_col(
        df_raw,
        [
            "Tg hoàn tất", "Thời gian hoàn tất", "Ngày hoàn tất", "tg hoàn tất",
            "tght", "ngày ht", "ngay_hoan_tat", "thời gian nghiệm thu",
            "tg nghiệm thu", "date_complete", "tg_hoan_tat", "ngày ht ptc", "tg ht", "hoàn tất", "tg tạo",
        ],
    ) or (df_raw.columns[6] if len(df_raw.columns) > 6 else "Tg hoàn tất")

    col_lap = _find_col(
        df_raw,
        ["Số lần lặp", "Số lần Lặp", "so_lan_lap", "số lần lặp", "lap", "lặp"],
        default_idx=24 if len(df_raw.columns) > 24 else None,
    )
    col_ab = _find_col(
        df_raw,
        ["Tg tạo CLPS", "Thời gian tạo CLPS", "tg_tao_clps", "tg tạo clps"],
        default_idx=27 if len(df_raw.columns) > 27 else None,
    )
    col_ac = _find_col(
        df_raw,
        ["Tg hoàn tất CLPS", "Thời gian hoàn tất CLPS", "tg_hoan_tat_clps", "tg hoàn tất clps"],
        default_idx=28 if len(df_raw.columns) > 28 else None,
    )
    col_af = _find_col(
        df_raw,
        ["(Cấp 1)Tình trạng đầu vào", "Tình trạng đầu vào", "tinh_trang_dau_vao"],
        default_idx=31 if len(df_raw.columns) > 31 else None,
    )
    col_ai = _find_col(
        df_raw,
        ["(Cấp 1)Hướng xử lý", "Hướng xử lý", "huong_xu_ly"],
        default_idx=34 if len(df_raw.columns) > 34 else None,
    )

    df = pd.DataFrame()
    df["Số HĐ"] = df_raw[col_hd].astype(str).str.strip().str.upper()
    df["Khách Hàng"] = df_raw[col_kh].astype(str).str.strip() if col_kh and col_kh in df_raw.columns else ""
    df["Nhân viên"] = df_raw[col_nv].astype(str).str.strip().str.upper()
    df["Tg hoàn tất"] = df_raw[col_g].astype(str).str.strip() if col_g and col_g in df_raw.columns else ""
    df["Tg tạo CLPS"] = df_raw[col_ab].astype(str).str.strip() if col_ab and col_ab in df_raw.columns else ""
    df["Tg hoàn tất CLPS"] = df_raw[col_ac].astype(str).str.strip() if col_ac and col_ac in df_raw.columns else ""
    df["tinh_trang_dau_vao"] = (
        df_raw[col_af].fillna("-").astype(str).str.strip() if col_af and col_af in df_raw.columns else "-"
    )
    df["huong_xu_ly"] = (
        df_raw[col_ai].fillna("-").astype(str).str.strip() if col_ai and col_ai in df_raw.columns else "-"
    )
    df["so_lan_lap"] = (
        pd.to_numeric(df_raw[col_lap], errors="coerce").fillna(1).astype(int)
        if col_lap and col_lap in df_raw.columns
        else 1
    )

    dt_g = pd.to_datetime(df["Tg hoàn tất"], dayfirst=True, errors="coerce")
    dt_ab = pd.to_datetime(df["Tg tạo CLPS"], dayfirst=True, errors="coerce")
    dt_ac = pd.to_datetime(df["Tg hoàn tất CLPS"], dayfirst=True, errors="coerce")

    df["dt_created"] = dt_ab.fillna(dt_g)
    df["dt_complete"] = dt_ac.fillna(dt_g)
    df["date_complete"] = df["dt_complete"].dt.date

    df = df[df["date_complete"].notna()].copy()
    if df.empty:
        return pd.DataFrame()

    # Loại dòng trống / tổng nếu có
    df = df[~df["Số HĐ"].isin(["", "NAN", "NONE", "TỔNG", "TOTAL"])].copy()
    if df.empty:
        return pd.DataFrame()

    dt_g_f = dt_g.loc[df.index]
    dt_ab_f = dt_ab.loc[df.index]
    dt_ac_f = dt_ac.loc[df.index]

    dt_clps_target = dt_ac_f.fillna(dt_ab_f)
    gap_days_ac_g = (dt_clps_target - dt_g_f).dt.total_seconds() / 86400.0
    df["is_clps_7n_bt"] = (
        dt_clps_target.notna() & dt_g_f.notna() & (gap_days_ac_g >= 0) & (gap_days_ac_g <= 7.0)
    )

    sort_dt = dt_ab_f.fillna(dt_g_f)
    df["sort_dt"] = sort_dt
    df = df.sort_values(["Số HĐ", "sort_dt"])
    prev_complete = df.groupby("Số HĐ")["dt_complete"].shift(1)
    gap_days_30 = (df["sort_dt"] - prev_complete).dt.total_seconds() / 86400.0
    df["is_cll30n"] = (
        (prev_complete.notna() & (gap_days_30 >= 0) & (gap_days_30 <= 30.0))
        | (df["so_lan_lap"] >= 2)
    )

    return df[_CLL30N_CANONICAL_COLS].reset_index(drop=True)


# ─────────────────────────────────────────────────────────────────────────────
#  VALIDATE + DEDUP (5 CỘT TK/BT, 3 CỘT CLL30N) + INSERT ONLY POSTGRESQL
# ─────────────────────────────────────────────────────────────────────────────
def _clean_key_str(val: Any) -> str:
    if val is None:
        return ""
    if isinstance(val, float) and np.isnan(val):
        return ""
    s = str(val).strip()
    return "" if s.lower() in ("nan", "none", "nat") else s


def _make_tk_keys(df: pd.DataFrame) -> pd.Series:
    col_hd = _find_col(df, ["Số hợp đồng", "Số HĐ"])
    col_nv = _find_col(df, ["Nhân viên", "Nhân sự"])
    col_ptc = _find_col(df, ["TG tạo PTC", "Ngày tạo PTC", "TG Tạo PTC"])
    col_ht = _find_col(df, ["Ngày hoàn tất PTC", "TG hoàn tất PTC", "TG Hoàn Tất PTC"])
    col_loai = _find_col(df, ["Loại giao dịch", "Loại Giao Dịch", "loai_giao_dich"])

    hd = df[col_hd].map(lambda v: _clean_key_str(v).upper()) if col_hd else pd.Series("", index=df.index)
    nv = df[col_nv].map(lambda v: _clean_key_str(v).upper()) if col_nv else pd.Series("", index=df.index)
    ptc = df[col_ptc].map(_clean_key_str) if col_ptc else pd.Series("", index=df.index)
    ht = df[col_ht].map(_clean_key_str) if col_ht else pd.Series("", index=df.index)
    loai = df[col_loai].map(lambda v: _clean_key_str(v).upper()) if col_loai else pd.Series("", index=df.index)
    return hd + "||" + nv + "||" + ptc + "||" + ht + "||" + loai


def _make_bt_keys(df: pd.DataFrame) -> pd.Series:
    col_hd = _find_col(df, ["Số HĐ", "Số hợp đồng"])
    col_nv = _find_col(df, ["Nhân viên", "Nhân sự"])
    col_tao = _find_col(df, ["TG Tạo", "Thời gian tạo", "TG tạo"])
    col_ht = _find_col(df, ["TG Hoàn Tất", "Thời gian hoàn tất", "TG hoàn tất"])
    col_hen = _find_col(df, ["Thời gian hẹn", "TG Hẹn", "TG hẹn", "tg_hen"])

    hd = df[col_hd].map(lambda v: _clean_key_str(v).upper()) if col_hd else pd.Series("", index=df.index)
    nv = df[col_nv].map(lambda v: _clean_key_str(v).upper()) if col_nv else pd.Series("", index=df.index)
    tao = df[col_tao].map(_clean_key_str) if col_tao else pd.Series("", index=df.index)
    ht = df[col_ht].map(_clean_key_str) if col_ht else pd.Series("", index=df.index)
    hen = df[col_hen].map(_clean_key_str) if col_hen else pd.Series("", index=df.index)
    return hd + "||" + nv + "||" + tao + "||" + ht + "||" + hen


def _make_cll30n_keys(df: pd.DataFrame) -> pd.Series:
    col_hd = _find_col(df, ["Số HĐ", "Số hợp đồng"])
    col_nv = _find_col(df, ["Nhân viên", "Nhân sự"])
    col_dt = _find_col(df, ["date_complete"])

    hd = df[col_hd].map(lambda v: _clean_key_str(v).upper()) if col_hd else pd.Series("", index=df.index)
    nv = df[col_nv].map(lambda v: _clean_key_str(v).upper()) if col_nv else pd.Series("", index=df.index)
    if col_dt:
        dt_norm = pd.to_datetime(df[col_dt], errors="coerce").dt.strftime("%Y-%m-%d").fillna("")
    else:
        dt_norm = pd.Series("", index=df.index)
    return hd + "||" + nv + "||" + dt_norm


def _validate_and_prepare(
    df_incoming: pd.DataFrame,
    target: str,
) -> tuple[pd.DataFrame | None, str | None]:
    """Chạy Cross-dataset Guard, kiểm tra cột bắt buộc và enrich theo đúng chuẩn Tool KPI."""
    if df_incoming is None or df_incoming.empty:
        return None, "File rỗng hoặc không đọc được dữ liệu (.xlsx, .xls, .csv)."

    cols_lower = [_nfc(c).lower() for c in df_incoming.columns]

    if target == "cll30n":
        df_proc = _process_cll30n_df(df_incoming)
        if df_proc.empty:
            return (
                None,
                "❌ Lỗi cấu trúc file CLL30N! Không tìm thấy các cột bắt buộc (Số HĐ, Nhân viên, Thời gian hoàn tất).",
            )
        if "is_cll30n" in df_proc.columns and df_proc["is_cll30n"].any() and not df_proc["is_cll30n"].all():
            df_proc = df_proc[df_proc["is_cll30n"] == True].reset_index(drop=True)
        return df_proc, None

    if target == "tk":
        bt_sig = ("ttscbđ", "tg hoàn tất", "tg tạo", "tồn giờ", "hạn còn lại")
        tk_sig = (
            "tg tạo ptc",
            "ngày tạo ptc",
            "tg hoàn tất ptc",
            "ngày hoàn tất ptc",
            "loại triển khai",
            "tin/pnc",
            "ptc",
            "số lần đúng hẹn",
            "mốc hẹn l1 đỏ",
        )
        if any(m in cols_lower for m in bt_sig) and not any(m in cols_lower for m in tk_sig):
            return (
                None,
                "❌ Sai loại file! File có cấu trúc Bảo Trì (BT) nhưng đang nạp vào Triển Khai (TK).",
            )

        df_norm = _normalize_tk_aliases(df_incoming)
        col_hd = _get_required_col(df_norm, ["Số hợp đồng", "Số HĐ", "so_hd"])
        col_nv = _get_required_col(df_norm, ["Nhân viên", "Nhân sự", "nhan_vien"])
        col_dh = _get_required_col(df_norm, ["Đúng hẹn", "dung_hen", "Đúng Hẹn", "Số lần đúng hẹn"])

        missing: list[str] = []
        if not col_hd:
            missing.append("Số hợp đồng")
        if not col_nv:
            missing.append("Nhân viên")
        if not col_dh:
            missing.append("Đúng hẹn")
        if missing:
            return (
                None,
                f"❌ Lỗi cấu trúc file [{TARGET_LABELS['tk']}]! Thiếu cột bắt buộc: {', '.join(missing)}.",
            )

        # Loại bỏ dòng trống / dòng Tổng ở cuối bảng Excel
        hd_series = df_norm[col_hd].fillna("").astype(str).str.strip()
        df_norm = df_norm[~hd_series.str.lower().isin(["", "nan", "none", "tổng", "total"])].reset_index(drop=True)
        sample_hds = df_norm[col_hd].dropna().astype(str).str.strip()
        if sample_hds.empty or (sample_hds.str.len() < 3).all():
            return None, "❌ Lỗi dữ liệu! Cột 'Số hợp đồng' rỗng hoặc không hợp lệ."

        return _enrich_tk_df(df_norm), None

    if target == "bt":
        tk_sig = ("tg tạo ptc", "ngày tạo ptc", "tg hoàn tất ptc", "loại triển khai", "tin/pnc")
        bt_sig = ("ttscbđ", "tg hoàn tất", "tg tạo")
        if any(m in cols_lower for m in tk_sig) and not any(m in cols_lower for m in bt_sig):
            return (
                None,
                "❌ Sai loại file! File có cấu trúc Triển Khai (TK) nhưng đang nạp vào Bảo Trì (BT).",
            )

        df_norm = _normalize_bt_aliases(df_incoming)
        col_hd = _get_required_col(df_norm, ["Số HĐ", "Số hợp đồng", "so_hd"])
        col_nv = _get_required_col(df_norm, ["Nhân viên", "Nhân sự", "nhan_vien"])
        col_dh = _get_required_col(df_norm, ["Đúng hẹn", "dung_hen", "Đúng Hẹn", "Số lần đúng hẹn"])

        missing = []
        if not col_hd:
            missing.append("Số HĐ")
        if not col_nv:
            missing.append("Nhân viên")
        if not col_dh:
            missing.append("Đúng hẹn")
        if missing:
            return (
                None,
                f"❌ Lỗi cấu trúc file [{TARGET_LABELS['bt']}]! Thiếu cột bắt buộc: {', '.join(missing)}.",
            )

        hd_series = df_norm[col_hd].fillna("").astype(str).str.strip()
        df_norm = df_norm[~hd_series.str.lower().isin(["", "nan", "none", "tổng", "total"])].reset_index(drop=True)
        sample_hds = df_norm[col_hd].dropna().astype(str).str.strip()
        if sample_hds.empty or (sample_hds.str.len() < 3).all():
            return None, "❌ Lỗi dữ liệu! Cột 'Số HĐ' rỗng hoặc không hợp lệ."

        return _enrich_bt_df(df_norm), None

    return None, f"Dataset mục tiêu '{target}' không hợp lệ (chỉ hỗ trợ tk, bt, cll30n)."


def _fetch_pg_table_meta_and_keys(
    conn: Any,
    target: str,
) -> tuple[list[str], set[str], int]:
    """Đọc danh sách cột, tổng số dòng và tập khóa dedup hiện có trên PostgreSQL (CHỈ SELECT cột khóa)."""
    with conn.cursor() as cur:
        cur.execute(
            "SELECT column_name FROM information_schema.columns "
            "WHERE table_schema = 'public' AND table_name = %s ORDER BY ordinal_position",
            (target,),
        )
        pg_cols = [r[0] for r in cur.fetchall()]
        if not pg_cols:
            return [], set(), 0

        cur.execute(f'SELECT COUNT(*) FROM "{target}"')
        existing_count = int((cur.fetchone() or [0])[0] or 0)

        restored_to_pg: dict[str, str] = {}
        for c in pg_cols:
            restored_to_pg.setdefault(_restore_pg_col(c).lower(), c)

        def _pick_pg(candidates: list[str]) -> str | None:
            for cand in candidates:
                k = _nfc(cand).lower()
                if k in restored_to_pg:
                    return restored_to_pg[k]
            for cand in candidates:
                k = _nfc(cand).lower()
                for rk, pg_c in restored_to_pg.items():
                    if k in rk:
                        return pg_c
            return None

        if target == "tk":
            key_pg_cols = [
                _pick_pg(["Số hợp đồng", "Số HĐ"]),
                _pick_pg(["Nhân viên", "Nhân sự"]),
                _pick_pg(["TG tạo PTC", "Ngày tạo PTC", "TG Tạo PTC"]),
                _pick_pg(["Ngày hoàn tất PTC", "TG hoàn tất PTC", "TG Hoàn Tất PTC"]),
                _pick_pg(["Loại giao dịch", "Loại Giao Dịch", "loai_giao_dich"]),
            ]
        elif target == "bt":
            key_pg_cols = [
                _pick_pg(["Số HĐ", "Số hợp đồng"]),
                _pick_pg(["Nhân viên", "Nhân sự"]),
                _pick_pg(["TG Tạo", "Thời gian tạo", "TG tạo"]),
                _pick_pg(["TG Hoàn Tất", "Thời gian hoàn tất", "TG hoàn tất"]),
                _pick_pg(["Thời gian hẹn", "TG Hẹn", "TG hẹn", "tg_hen"]),
            ]
        else:  # cll30n
            key_pg_cols = [
                _pick_pg(["Số HĐ", "Số hợp đồng"]),
                _pick_pg(["Nhân viên", "Nhân sự"]),
                _pick_pg(["date_complete"]),
            ]

        select_parts = [f'"{c}"' if c else "''" for c in key_pg_cols]
        cur.execute(f'SELECT {", ".join(select_parts)} FROM "{target}"')
        rows = cur.fetchall()

    existing_keys: set[str] = set()
    if target == "tk":
        for r in rows:
            k = (
                f"{_clean_key_str(r[0]).upper()}||{_clean_key_str(r[1]).upper()}"
                f"||{_clean_key_str(r[2])}||{_clean_key_str(r[3])}||{_clean_key_str(r[4]).upper()}"
            )
            existing_keys.add(k)
    elif target == "bt":
        for r in rows:
            k = (
                f"{_clean_key_str(r[0]).upper()}||{_clean_key_str(r[1]).upper()}"
                f"||{_clean_key_str(r[2])}||{_clean_key_str(r[3])}||{_clean_key_str(r[4])}"
            )
            existing_keys.add(k)
    else:
        for r in rows:
            dt_s = _clean_key_str(r[2])
            if dt_s:
                ts = pd.to_datetime(dt_s, errors="coerce")
                dt_s = ts.strftime("%Y-%m-%d") if pd.notna(ts) else dt_s[:10]
            k = f"{_clean_key_str(r[0]).upper()}||{_clean_key_str(r[1]).upper()}||{dt_s}"
            existing_keys.add(k)

    return pg_cols, existing_keys, existing_count


def _format_cell_for_pg(val: Any) -> str:
    """Chuyển giá trị cell sang chuỗi TEXT nhất quán với Tool KPI `_save_df_to_supabase`."""
    if val is None:
        return "nan"
    if isinstance(val, bool) or isinstance(val, np.bool_):
        return "True" if bool(val) else "False"
    if isinstance(val, pd.Timestamp):
        return "NaT" if pd.isna(val) else val.strftime("%Y-%m-%d %H:%M:%S")
    if isinstance(val, datetime):
        return val.strftime("%Y-%m-%d %H:%M:%S")
    if isinstance(val, date):
        return val.strftime("%Y-%m-%d")
    if isinstance(val, float) and np.isnan(val):
        return "nan"
    try:
        if pd.isna(val):
            return "nan"
    except Exception:
        pass
    return str(val)


def _align_df_to_pg_columns(
    df_new: pd.DataFrame,
    existing_pg_cols: list[str],
    target: str,
) -> tuple[list[str], list[tuple[str, ...]]]:
    """Ánh xạ DataFrame sang đúng tên cột PostgreSQL hiện hữu (không tạo cột rác/trùng hoa-thường)."""
    df_clean = df_new.copy()
    raw_to_clean: list[tuple[str, str]] = []
    seen_clean: set[str] = set()
    for c in df_clean.columns:
        cc = _clean_pg_col(c)
        base = cc or "Col"
        idx = 1
        while cc in seen_clean:
            cc = f"{base}_{idx}"
            idx += 1
        seen_clean.add(cc)
        raw_to_clean.append((c, cc))

    clean_series_map: dict[str, pd.Series] = {cc: df_clean[orig] for orig, cc in raw_to_clean}
    clean_lower_map: dict[str, str] = {cc.lower(): cc for _, cc in raw_to_clean}

    if existing_pg_cols:
        # Khớp các cột đã tồn tại trên bảng PostgreSQL (giữ nguyên thứ tự cột của bảng)
        insert_cols: list[str] = []
        col_series: list[pd.Series] = []
        for pg_c in existing_pg_cols:
            if pg_c in clean_series_map:
                insert_cols.append(pg_c)
                col_series.append(clean_series_map[pg_c])
            elif pg_c.lower() in clean_lower_map:
                matched_cc = clean_lower_map[pg_c.lower()]
                insert_cols.append(pg_c)
                col_series.append(clean_series_map[matched_cc])
    else:
        # Bảng chưa tồn tại -> dùng toàn bộ cột chuẩn hóa của DataFrame
        if target == "cll30n":
            insert_cols = [_clean_pg_col(c) for c in _CLL30N_CANONICAL_COLS]
            col_series = [clean_series_map[c] for c in insert_cols]
        else:
            insert_cols = [cc for _, cc in raw_to_clean]
            col_series = [clean_series_map[cc] for cc in insert_cols]

    n_rows = len(df_clean)
    formatted_cols = [
        [_format_cell_for_pg(v) for v in s.tolist()]
        for s in col_series
    ]
    row_tuples = [
        tuple(formatted_cols[c_i][r_i] for c_i in range(len(insert_cols)))
        for r_i in range(n_rows)
    ]
    return insert_cols, row_tuples


def import_dataset_bytes(
    file_bytes: bytes,
    filename: str,
    target: str,
    conn_factory: Callable[[], Any] | None = None,
    reload_after: bool = True,
) -> dict[str, Any]:
    """Import an toàn 1 file Excel/CSV vào bảng `tk`, `bt` hoặc `cll30n` theo nguyên tắc MERGE_NO_OVERWRITE + INSERT ONLY."""
    target_norm = str(target or "").strip().lower()
    if target_norm not in VALID_TARGETS:
        return {"ok": False, "error": f"Dataset mục tiêu '{target}' không hợp lệ (chỉ hỗ trợ tk, bt, cll30n)."}

    try:
        df_incoming = read_any_dataframe(file_bytes, filename)
    except Exception as exc:
        return {"ok": False, "error": f"Lỗi đọc file '{filename}': {exc}"}

    if df_incoming is None or df_incoming.empty:
        return {"ok": False, "error": f"File '{filename}' rỗng hoặc không đọc được dữ liệu."}

    total_incoming = len(df_incoming)
    df_ready, err = _validate_and_prepare(df_incoming, target_norm)
    if err or df_ready is None:
        return {"ok": False, "error": err or "File không hợp lệ."}

    if target_norm == "tk":
        df_ready["_dedup_key"] = _make_tk_keys(df_ready)
    elif target_norm == "bt":
        df_ready["_dedup_key"] = _make_bt_keys(df_ready)
    else:
        df_ready["_dedup_key"] = _make_cll30n_keys(df_ready)

    # Khử trùng nội bộ trong file mới (giữ dòng đầu tiên)
    df_unique = df_ready.drop_duplicates(subset=["_dedup_key"], keep="first").reset_index(drop=True)

    with _pg_write_lock:
        conn = None
        try:
            conn = conn_factory() if conn_factory else supabase_db._get_bt_pg_connection("SG01", connect_timeout=20)
            existing_pg_cols, existing_keys, existing_count = _fetch_pg_table_meta_and_keys(conn, target_norm)

            new_mask = ~df_unique["_dedup_key"].isin(existing_keys)
            df_new = df_unique.loc[new_mask].drop(columns=["_dedup_key"]).reset_index(drop=True)

            added_count = len(df_new)
            skipped_count = max(0, total_incoming - added_count)

            if added_count > 0:
                insert_cols, row_tuples = _align_df_to_pg_columns(df_new, existing_pg_cols, target_norm)
                if not insert_cols:
                    return {
                        "ok": False,
                        "error": f"Không khớp được cột nào giữa file '{filename}' và bảng PostgreSQL '{target_norm}'.",
                    }

                with conn.cursor() as cur:
                    if not existing_pg_cols:
                        cols_ddl = ", ".join(f'"{c}" TEXT' for c in insert_cols)
                        cur.execute(f'CREATE TABLE IF NOT EXISTS "{target_norm}" ({cols_ddl});')

                    col_sql = ", ".join(f'"{c}"' for c in insert_cols)
                    insert_sql = f'INSERT INTO "{target_norm}" ({col_sql}) VALUES %s'
                    execute_values(cur, insert_sql, row_tuples, page_size=1000)
                conn.commit()
                db_total = existing_count + added_count
            else:
                db_total = existing_count
        except Exception as exc:
            if conn is not None:
                try:
                    conn.rollback()
                except Exception:
                    pass
            log.exception("Lỗi ghi PostgreSQL bảng '%s': %s", target_norm, exc)
            return {"ok": False, "error": f"Lỗi lưu PostgreSQL bảng '{target_norm}': {exc}"}
        finally:
            if conn is not None:
                try:
                    conn.close()
                except Exception:
                    pass

    # Hậu xử lý cache sau khi thêm dòng mới
    if added_count > 0:
        if target_norm == "bt":
            try:
                supabase_db._cache_store.clear()
                supabase_db._cache_times.clear()
            except Exception:
                pass
        if reload_after:
            try:
                kpi_svc.invalidate_and_reload(force=True)
            except Exception as exc:
                log.warning("Cảnh báo reload cache KPIs sau import '%s': %s", target_norm, exc)

    label = TARGET_LABELS[target_norm]
    msg = (
        f"Nạp [{label}] thành công: +{added_count:,} dòng mới, "
        f"bỏ qua {skipped_count:,} dòng trùng (giữ nguyên dữ liệu cũ). "
        f"Tổng DB hiện tại: {db_total:,} dòng."
    )
    return {
        "ok": True,
        "target": target_norm,
        "target_label": label,
        "total": total_incoming,
        "added": added_count,
        "skipped": skipped_count,
        "db_total": db_total,
        "message": msg,
    }


def import_dataset_file(
    file_path: str,
    target: str,
    conn_factory: Callable[[], Any] | None = None,
    reload_after: bool = True,
) -> dict[str, Any]:
    with open(file_path, "rb") as f:
        data = f.read()
    return import_dataset_bytes(
        data,
        os.path.basename(file_path),
        target=target,
        conn_factory=conn_factory,
        reload_after=reload_after,
    )


# ─────────────────────────────────────────────────────────────────────────────
#  CẤU HÌNH, LỊCH SỬ & SCHEDULER KÉP (CHU KỲ N PHÚT + MỐC GIỜ CỐ ĐỊNH TRONG NGÀY)
# ─────────────────────────────────────────────────────────────────────────────
def _auto_config_path() -> str:
    return os.path.join(config.get_app_dir(), "runtime", "kpis_auto_import.json")


def _auto_history_path() -> str:
    return os.path.join(config.get_app_dir(), "runtime", "kpis_auto_import_history.json")


def _atomic_write_json(path: str, data: Any) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f"{path}.tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


def _clamp_int(val: Any, default: int, lo: int, hi: int) -> int:
    try:
        num = int(float(val))
    except (TypeError, ValueError):
        return default
    return max(lo, min(hi, num))


def normalize_daily_times(raw_times: Any) -> list[str]:
    """Chuẩn hóa danh sách mốc giờ cố định trong ngày dạng `HH:MM`, sắp xếp tăng dần, tối đa 12 mốc."""
    items: list[str] = []
    if isinstance(raw_times, str):
        parts = re.split(r"[\s,;]+", raw_times.strip())
    elif isinstance(raw_times, (list, tuple, set)):
        parts = [str(x or "").strip() for x in raw_times]
    else:
        return list(DEFAULT_KPI_AUTO_CONFIG["dailyTimes"])

    seen: set[str] = set()
    for p in parts:
        m = _TIME_HHMM_RE.match(p)
        if not m:
            continue
        hh = int(m.group(1))
        mm = int(m.group(2))
        norm = f"{hh:02d}:{mm:02d}"
        if norm not in seen:
            seen.add(norm)
            items.append(norm)
    items.sort()
    return items[:12]


def get_kpi_auto_config() -> dict[str, Any]:
    with _cfg_lock:
        path = _auto_config_path()
        raw: dict[str, Any] = {}
        if os.path.isfile(path):
            try:
                with open(path, "r", encoding="utf-8") as f:
                    loaded = json.load(f)
                if isinstance(loaded, dict):
                    raw = loaded
            except Exception as exc:
                log.warning("Không đọc được kpis_auto_import.json (%s), dùng mặc định.", exc)
        partner = str(raw.get("partner") or DEFAULT_KPI_AUTO_CONFIG["partner"]).strip()[:80] or "Phương Nam-01"
        daily_times = normalize_daily_times(raw.get("dailyTimes")) if "dailyTimes" in raw else list(
            DEFAULT_KPI_AUTO_CONFIG["dailyTimes"]
        )
        return {
            "partner": partner,
            "includeTk": bool(raw.get("includeTk", True)),
            "includeBt": bool(raw.get("includeBt", True)),
            "includeCll30n": bool(raw.get("includeCll30n", True)),
            "intervalEnabled": bool(raw.get("intervalEnabled", False)),
            "intervalMinutes": _clamp_int(raw.get("intervalMinutes"), 120, 30, 1440),
            "dailyEnabled": bool(raw.get("dailyEnabled", False)),
            "dailyTimes": daily_times,
        }


def save_kpi_auto_config(patch: dict[str, Any]) -> dict[str, Any]:
    current = get_kpi_auto_config()
    if "partner" in patch and str(patch.get("partner") or "").strip():
        current["partner"] = str(patch.get("partner")).strip()[:80]
    if "includeTk" in patch:
        current["includeTk"] = bool(patch.get("includeTk"))
    if "includeBt" in patch:
        current["includeBt"] = bool(patch.get("includeBt"))
    if "includeCll30n" in patch:
        current["includeCll30n"] = bool(patch.get("includeCll30n"))
    if "intervalEnabled" in patch:
        current["intervalEnabled"] = bool(patch.get("intervalEnabled"))
    if "intervalMinutes" in patch:
        current["intervalMinutes"] = _clamp_int(patch.get("intervalMinutes"), current["intervalMinutes"], 30, 1440)
    if "dailyEnabled" in patch:
        current["dailyEnabled"] = bool(patch.get("dailyEnabled"))
    if "dailyTimes" in patch:
        cleaned = normalize_daily_times(patch.get("dailyTimes"))
        current["dailyTimes"] = cleaned

    with _cfg_lock:
        _atomic_write_json(_auto_config_path(), current)

    if current["intervalEnabled"] or (current["dailyEnabled"] and current["dailyTimes"]):
        ensure_kpi_auto_scheduler_started()
    else:
        with _state_lock:
            _auto_state["nextRunAt"] = None
            _auto_state["nextRunReason"] = ""
    _sched_wake.set()
    return current


def get_kpi_import_history() -> list[dict[str, Any]]:
    path = _auto_history_path()
    if not os.path.isfile(path):
        return []
    try:
        with open(path, "r", encoding="utf-8") as f:
            loaded = json.load(f)
        return loaded if isinstance(loaded, list) else []
    except Exception:
        return []


def _append_import_history(entry: dict[str, Any]) -> None:
    try:
        hist = get_kpi_import_history()
        hist.insert(0, entry)
        _atomic_write_json(_auto_history_path(), hist[:25])
    except Exception as exc:
        log.warning("Không ghi được lịch sử import KPIs: %s", exc)


def default_kpi_date_range(today: date | None = None) -> tuple[date, date]:
    """
    Khoảng ngày mặc định cho Auto Đổ Data KPI:
    - Ngày 01 đầu tháng: tự lấy trọn tháng trước từ ngày 01 → ngày cuối tháng trước
      (VD 01/12/2026 → 01/11/2026..30/11/2026; áp dụng tự động cho mọi tháng tiếp theo).
    - Từ ngày 02 trở đi: từ ngày 01 tháng hiện tại → ngày hiện tại (VD 02/12 → 01/12..02/12).
    """
    t = today or datetime.now(VN_TZ).date()
    if t.day == 1:
        d_to = t - timedelta(days=1)
        return date(d_to.year, d_to.month, 1), d_to
    return date(t.year, t.month, 1), t


def _parse_iso_or_dmy_date(val: Any) -> date | None:
    if not val:
        return None
    if isinstance(val, date) and not isinstance(val, datetime):
        return val
    s = str(val).strip()
    for fmt in ("%Y-%m-%d", "%d/%m/%Y"):
        try:
            return datetime.strptime(s, fmt).date()
        except ValueError:
            continue
    return None


def _append_log(msg: str, level: str = "info") -> None:
    entry = {
        "time": datetime.now(VN_TZ).strftime("%H:%M:%S"),
        "level": level,
        "msg": str(msg),
    }
    with _state_lock:
        logs = _auto_state.setdefault("logs", [])
        logs.append(entry)
        if len(logs) > 120:
            del logs[:-120]
    getattr(log, "error" if level == "error" else "warning" if level == "warning" else "info")(msg)


def _set_state(**kwargs: Any) -> None:
    with _state_lock:
        _auto_state.update(kwargs)


def _is_inside_busy() -> bool:
    try:
        from modules import inside_fpt, inside_import
        return bool(getattr(inside_import, "_running", False) or getattr(inside_fpt, "_auto_note_running", False))
    except Exception:
        return False


def get_kpi_auto_status() -> dict[str, Any]:
    cfg = get_kpi_auto_config()
    with _state_lock:
        snap = {
            **{k: v for k, v in _auto_state.items() if k not in ("logs", "lastResults")},
            "logs": list(_auto_state.get("logs") or []),
            "lastResults": dict(_auto_state.get("lastResults") or {}),
        }
    return {
        "config": cfg,
        "state": snap,
        "history": get_kpi_import_history()[:10],
        "insideBusy": _is_inside_busy(),
    }


def cancel_kpi_auto_import() -> tuple[bool, str]:
    global _cancel_flag
    with _state_lock:
        if not _auto_state["running"]:
            return False, "Không có tiến trình Auto Đổ Data KPI nào đang chạy."
        _cancel_flag = True
    _append_log("⛔ Nhận lệnh dừng Auto Đổ Data KPI từ người dùng...", "warning")
    try:
        from modules import inside_import
        if getattr(inside_import, "_active_target", "") == "kpi_reports":
            inside_import.cancel()
    except Exception:
        pass
    return True, "Đã gửi lệnh dừng tiến trình Auto Đổ Data KPI."


def _run_kpi_auto_import_worker(
    *,
    partner: str,
    include_tk: bool,
    include_bt: bool,
    include_cll30n: bool,
    d_from: date,
    d_to: date,
    trigger: str,
    triggered_by: str = "",
) -> None:
    global _cancel_flag
    from modules import inside_import

    targets: list[str] = []
    if include_tk:
        targets.append("tk")
    if include_bt:
        targets.append("bt")
    if include_cll30n:
        targets.append("cll30n")

    now_str = datetime.now(VN_TZ).strftime("%d/%m/%Y %H:%M:%S")
    _set_state(
        running=True,
        phase="waiting_lock",
        percent=3,
        message="Đang chuẩn bị tiến trình Auto Đổ Data KPI...",
        logs=[],
        partner=partner,
        dateFrom=d_from.strftime("%d/%m/%Y"),
        dateTo=d_to.strftime("%d/%m/%Y"),
        lastTrigger=trigger,
        lastRunAt=now_str,
        lastError="",
        lastResults={},
    )

    _append_log(
        f"🚀 Bắt đầu Auto Đổ Data KPI ({', '.join(t.upper() for t in targets)}) · "
        f"Đối tác: {partner} · Kỳ: {d_from:%d/%m/%Y} → {d_to:%d/%m/%Y} [{trigger}]"
    )

    # Chờ nếu phiên Inside Chrome khác đang chạy (Lịch Trực / QA-QS / Auto Note)
    wait_start = time.monotonic()
    while _is_inside_busy():
        if _cancel_flag:
            _set_state(
                running=False,
                phase="cancelled",
                lastStatus="cancelled",
                message="Đã dừng trước khi khởi chạy Inside.",
            )
            return
        if time.monotonic() - wait_start > 300:
            err_msg = "Hết thời gian chờ phiên FPT Inside khác đang bận (> 5 phút)."
            _append_log(f"❌ {err_msg}", "error")
            _set_state(running=False, phase="error", lastStatus="error", lastError=err_msg, message=err_msg)
            return
        _set_state(phase="waiting_lock", message="Đang chờ tiến trình FPT Inside khác hoàn tất...")
        time.sleep(3.0)

    user_cfg = _user_cfg_loader() if callable(_user_cfg_loader) else {}
    results: dict[str, dict[str, Any]] = {}
    any_added = False
    errors: list[str] = []

    def _on_progress(phase: str, pct: int, msg: str) -> None:
        _set_state(phase=phase, percent=pct, message=msg)

    def _on_log(msg: str, level: str = "info") -> None:
        _append_log(msg, level)

    def _on_exported_file(target_name: str, file_path: str) -> dict[str, Any]:
        nonlocal any_added
        _append_log(f"📥 Đang kiểm tra & nạp [{TARGET_LABELS[target_name]}] vào PostgreSQL (MERGE_NO_OVERWRITE)...")
        res = import_dataset_file(file_path, target=target_name, reload_after=False)
        results[target_name] = res
        _set_state(lastResults=dict(results))
        if res.get("ok"):
            if int(res.get("added") or 0) > 0:
                any_added = True
            _append_log(f"✅ {res.get('message')}")
        else:
            err_t = str(res.get("error") or "Lỗi import không xác định")
            errors.append(f"{target_name.upper()}: {err_t}")
            _append_log(f"❌ [{target_name.upper()}] {err_t}", "error")
        return res

    try:
        run_res = inside_import.run_auto_import_kpi_reports(
            targets=targets,
            partner=partner,
            d_from=d_from,
            d_to=d_to,
            on_file=_on_exported_file,
            on_progress=_on_progress,
            on_log=_on_log,
            account=user_cfg.get("inside_account") or None,
            password=user_cfg.get("inside_password") or None,
            use_otp=user_cfg.get("use_inside_otp", True),
            totp_secret=user_cfg.get("totp_secret") or None,
        )

        if run_res.get("cancelled") or _cancel_flag:
            _set_state(
                running=False,
                phase="cancelled",
                lastStatus="cancelled",
                message="Đã dừng tiến trình Auto Đổ Data KPI.",
                lastResults=dict(results),
            )
            return

        if run_res.get("error"):
            errors.append(str(run_res["error"]))
        for zt in run_res.get("zero_targets") or []:
            results.setdefault(zt, {
                "ok": True,
                "skipped_zero": True,
                "target": zt,
                "added": 0,
                "skipped": 0,
                "db_total": 0,
                "message": "0 phiếu trong khoảng ngày chọn",
            })
        for t_err in run_res.get("target_errors") or []:
            if t_err not in errors:
                errors.append(t_err)

        # Tự động khôi phục các bảng còn lỗi (VD: BT / CLL30N bị rớt phiên Chrome ở lượt đầu) — tối đa 2 vòng bù
        for rec_round in (1, 2):
            missing_targets = [t for t in targets if not (results.get(t) or {}).get("ok")]
            if not missing_targets or _cancel_flag:
                break
            _append_log(
                f"🔄 [Tự phục hồi vòng {rec_round}/2] Đang đổ bù riêng các bảng chưa thành công: "
                f"{', '.join(t.upper() for t in missing_targets)}...",
                "warning",
            )
            _set_state(
                phase="logging_in",
                message=f"Tự khôi phục vòng {rec_round}/2 cho {', '.join(t.upper() for t in missing_targets)}...",
            )
            time.sleep(5.0)
            rec_wait = time.monotonic()
            while _is_inside_busy() and not _cancel_flag and (time.monotonic() - rec_wait < 180):
                time.sleep(3.0)
            if _cancel_flag:
                break

            rec_res = inside_import.run_auto_import_kpi_reports(
                targets=missing_targets,
                partner=partner,
                d_from=d_from,
                d_to=d_to,
                on_file=_on_exported_file,
                on_progress=_on_progress,
                on_log=_on_log,
                account=user_cfg.get("inside_account") or None,
                password=user_cfg.get("inside_password") or None,
                use_otp=user_cfg.get("use_inside_otp", True),
                totp_secret=user_cfg.get("totp_secret") or None,
            )
            for zt in rec_res.get("zero_targets") or []:
                results.setdefault(zt, {
                    "ok": True,
                    "skipped_zero": True,
                    "target": zt,
                    "added": 0,
                    "skipped": 0,
                    "db_total": 0,
                    "message": "0 phiếu trong khoảng ngày chọn",
                })

        # Xóa thông báo lỗi cũ của những bảng đã tự khôi phục thành công
        still_failed = [t for t in targets if not (results.get(t) or {}).get("ok")]
        if not still_failed:
            errors.clear()
        else:
            still_prefixes = tuple(f"{t.upper()}:" for t in still_failed)
            filtered_errs = [e for e in errors if e.startswith(still_prefixes)]
            errors = filtered_errs or [f"{t.upper()}: lỗi đổ dữ liệu sau khi thử khôi phục" for t in still_failed]

        # Reload cache KPIs Tổng Quan nếu có dữ liệu mới
        if any_added:
            _set_state(phase="reloading", percent=94, message="Đang làm mới cache Dashboard KPIs Tổng Quan...")
            _append_log("🔄 Làm mới cache Dashboard KPIs Tổng Quan & đối chiếu CLPN 7N TK...")
            counts = kpi_svc.invalidate_and_reload(force=True)
            _append_log(
                f"✅ Đã cập nhật Dashboard: TK={counts['tk']:,} · BT={counts['bt']:,} · CLL30N={counts['cll30n']:,}"
            )

        summary_parts: list[str] = []
        for t in targets:
            r = results.get(t)
            if r and r.get("ok"):
                summary_parts.append(f"{t.upper()}: +{r.get('added', 0)}/{r.get('skipped', 0)} trùng")
            elif r and r.get("skipped_zero"):
                summary_parts.append(f"{t.upper()}: 0 phiếu")
            else:
                summary_parts.append(f"{t.upper()}: lỗi")

        summary_txt = " | ".join(summary_parts) if summary_parts else "Không có bảng nào được xử lý."
        done_at = datetime.now(VN_TZ).strftime("%d/%m/%Y %H:%M:%S")
        ok_count = sum(1 for t in targets if (results.get(t) or {}).get("ok"))

        if not errors:
            final_status = "done"
            final_msg = f"Hoàn tất Auto Đổ Data KPI ({summary_txt})"
        elif ok_count > 0:
            final_status = "partial"
            final_msg = f"Hoàn tất một phần ({summary_txt})"
        else:
            final_status = "error"
            final_msg = f"Thất bại: {'; '.join(errors[:2])}"

        _set_state(
            running=False,
            phase=final_status,
            percent=100 if final_status in ("done", "partial") else _auto_state.get("percent", 0),
            message=final_msg,
            lastCompletedAt=done_at,
            lastCompletedTs=time.time(),
            lastStatus=final_status,
            lastSummary=summary_txt,
            lastError="; ".join(errors) if errors else "",
            lastResults=dict(results),
        )
        _append_import_history({
            "time": done_at,
            "trigger": trigger,
            "by": triggered_by or ("Lịch tự động" if trigger != "manual" else ""),
            "partner": partner,
            "dateRange": f"{d_from:%d/%m/%Y} → {d_to:%d/%m/%Y}",
            "status": final_status,
            "summary": summary_txt,
            "error": "; ".join(errors) if errors else "",
            "results": {
                k: {
                    "ok": bool(v.get("ok")),
                    "added": int(v.get("added") or 0),
                    "skipped": int(v.get("skipped") or 0),
                    "db_total": int(v.get("db_total") or 0),
                }
                for k, v in results.items()
            },
        })
    except Exception as exc:
        err_s = str(exc)
        _append_log(f"❌ Lỗi ngoại lệ Auto Đổ Data KPI: {err_s}", "error")
        _set_state(
            running=False,
            phase="error",
            lastStatus="error",
            lastError=err_s,
            message=f"Lỗi: {err_s}",
        )
    finally:
        _cancel_flag = False
        _set_state(running=False)


def start_kpi_auto_import_now(
    *,
    partner: str | None = None,
    include_tk: bool | None = None,
    include_bt: bool | None = None,
    include_cll30n: bool | None = None,
    start_date: Any = None,
    end_date: Any = None,
    trigger: str = "manual",
    triggered_by: str = "",
) -> tuple[bool, str]:
    global _cancel_flag
    with _state_lock:
        if _auto_state["running"]:
            return False, "Tiến trình Auto Đổ Data KPI đang chạy, vui lòng đợi hoàn tất."
        _auto_state["running"] = True
        _cancel_flag = False

    cfg = get_kpi_auto_config()
    p = str(partner or cfg["partner"]).strip() or "Phương Nam-01"
    inc_tk = cfg["includeTk"] if include_tk is None else bool(include_tk)
    inc_bt = cfg["includeBt"] if include_bt is None else bool(include_bt)
    inc_cll = cfg["includeCll30n"] if include_cll30n is None else bool(include_cll30n)

    if not (inc_tk or inc_bt or inc_cll):
        _set_state(running=False)
        return False, "Vui lòng chọn ít nhất 1 bảng dữ liệu (TK, BT hoặc CLL30N) để đổ."

    def_from, def_to = default_kpi_date_range()
    d_from = _parse_iso_or_dmy_date(start_date) or def_from
    d_to = _parse_iso_or_dmy_date(end_date) or def_to
    if d_from > d_to:
        _set_state(running=False)
        return False, "Ngày bắt đầu không được lớn hơn ngày kết thúc."

    t = threading.Thread(
        target=_run_kpi_auto_import_worker,
        kwargs={
            "partner": p,
            "include_tk": inc_tk,
            "include_bt": inc_bt,
            "include_cll30n": inc_cll,
            "d_from": d_from,
            "d_to": d_to,
            "trigger": trigger,
            "triggered_by": triggered_by,
        },
        daemon=True,
        name="kpis-auto-import-worker",
    )
    t.start()
    return True, f"Đã khởi chạy Auto Đổ Data KPI ({d_from:%d/%m/%Y} → {d_to:%d/%m/%Y})."


def compute_next_schedule_run(
    cfg: dict[str, Any],
    now_vn: datetime,
    last_interval_ts: float,
    now_mono: float,
) -> tuple[datetime | None, str]:
    """Tính thời điểm chạy tự động gần nhất (ưu tiên sớm nhất giữa lịch Chu kỳ và lịch Mốc giờ cố định)."""
    candidates: list[tuple[datetime, str]] = []

    if cfg.get("intervalEnabled"):
        interval_sec = _clamp_int(cfg.get("intervalMinutes"), 120, 30, 1440) * 60
        elapsed = (now_mono - last_interval_ts) if last_interval_ts > 0 else 0.0
        rem = max(0.0, interval_sec - elapsed)
        candidates.append((now_vn + timedelta(seconds=rem), f"Chu kỳ {cfg.get('intervalMinutes')} phút"))

    if cfg.get("dailyEnabled"):
        times = normalize_daily_times(cfg.get("dailyTimes"))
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


def _kpi_auto_scheduler_loop() -> None:
    last_interval_mono = 0.0
    last_daily_slot = ""  # "YYYY-MM-DD HH:MM"

    while True:
        cfg = get_kpi_auto_config()
        has_interval = bool(cfg.get("intervalEnabled"))
        has_daily = bool(cfg.get("dailyEnabled") and cfg.get("dailyTimes"))

        if not (has_interval or has_daily):
            _set_state(nextRunAt=None, nextRunReason="")
            last_interval_mono = 0.0
            _sched_wake.wait(timeout=30.0)
            _sched_wake.clear()
            continue

        now_mono = time.monotonic()
        now_vn = datetime.now(VN_TZ)
        if has_interval and last_interval_mono == 0.0:
            last_interval_mono = now_mono

        trigger_due: str | None = None

        # 1. Kiểm tra mốc giờ cố định trong ngày (khớp đúng phút HH:MM, mỗi mốc chạy đúng 1 lần/ngày)
        if has_daily:
            slot_key = now_vn.strftime("%Y-%m-%d %H:%M")
            hhmm_now = now_vn.strftime("%H:%M")
            if hhmm_now in cfg["dailyTimes"] and slot_key != last_daily_slot:
                trigger_due = "daily"
                last_daily_slot = slot_key

        # 2. Kiểm tra chu kỳ N phút
        if trigger_due is None and has_interval:
            interval_sec = _clamp_int(cfg.get("intervalMinutes"), 120, 30, 1440) * 60
            if (now_mono - last_interval_mono) >= interval_sec:
                trigger_due = "interval"

        if trigger_due is not None:
            if _auto_state["running"] or _is_inside_busy():
                # Đợi phiên Inside khác xong (nhưng vẫn giữ last_daily_slot nếu đang chờ ở phút khác -> chỉ lùi nếu chưa chạy)
                if trigger_due == "daily":
                    last_daily_slot = ""
                _sched_wake.wait(timeout=15.0)
                _sched_wake.clear()
                continue

            if has_interval:
                last_interval_mono = time.monotonic()

            d_from, d_to = default_kpi_date_range(now_vn.date())
            ok, msg = start_kpi_auto_import_now(
                partner=cfg["partner"],
                include_tk=cfg["includeTk"],
                include_bt=cfg["includeBt"],
                include_cll30n=cfg["includeCll30n"],
                start_date=d_from,
                end_date=d_to,
                trigger=trigger_due,
                triggered_by=f"Lịch tự động ({'mốc cố định' if trigger_due == 'daily' else 'chu kỳ'})",
            )
            log.info("[KPI Scheduler] trigger=%s ok=%s msg=%s", trigger_due, ok, msg)

        next_dt, next_reason = compute_next_schedule_run(
            cfg,
            datetime.now(VN_TZ),
            last_interval_mono,
            time.monotonic(),
        )
        _set_state(
            nextRunAt=next_dt.strftime("%d/%m/%Y %H:%M") if next_dt else None,
            nextRunReason=next_reason,
        )

        _sched_wake.wait(timeout=15.0)
        _sched_wake.clear()


def ensure_kpi_auto_scheduler_started() -> None:
    global _sched_thread
    if (os.getenv("PUBLIC_EDITION") or "").strip().lower() in ("1", "true", "yes"):
        return
    with _sched_lock:
        if _sched_thread is not None and _sched_thread.is_alive():
            _sched_wake.set()
            return
        _sched_thread = threading.Thread(
            target=_kpi_auto_scheduler_loop,
            daemon=True,
            name="dashboard-kpis-auto-import-scheduler",
        )
        _sched_thread.start()


def get_today_kpi_targets_health(now_vn: datetime | None = None) -> dict[str, Any]:
    """
    Kiểm tra trong ngày hôm nay (theo giờ VN), các bảng KPI đang bật (`tk`, `bt`, `cll30n`)
    đã được nạp thành công chưa, hay có bảng nào bị `partial` / `error` (VD: BT, CLL30N lỗi).
    """
    now_dt = now_vn or datetime.now(VN_TZ)
    today_dmy = now_dt.strftime("%d/%m/%Y")
    cfg = get_kpi_auto_config()
    enabled_targets: list[str] = []
    if cfg.get("includeTk", True):
        enabled_targets.append("tk")
    if cfg.get("includeBt", True):
        enabled_targets.append("bt")
    if cfg.get("includeCll30n", True):
        enabled_targets.append("cll30n")

    history = get_kpi_import_history()
    today_runs = [h for h in history if str(h.get("time") or "").startswith(today_dmy)]
    succeeded_today: set[str] = set()
    for h in today_runs:
        res_map = h.get("results") if isinstance(h.get("results"), dict) else {}
        for t_key, t_info in res_map.items():
            if isinstance(t_info, dict) and t_info.get("ok"):
                succeeded_today.add(str(t_key).lower())

    # Kiểm tra xem hôm nay đã có lịch tự động hoặc lượt chạy nào diễn ra chưa
    due_slot_passed = False
    if cfg.get("dailyEnabled"):
        now_hhmm = now_dt.strftime("%H:%M")
        for slot in normalize_daily_times(cfg.get("dailyTimes")):
            if slot <= now_hhmm:
                due_slot_passed = True
                break

    has_attempt_today = len(today_runs) > 0 or due_slot_passed or bool(cfg.get("intervalEnabled"))
    missing = [t for t in enabled_targets if t not in succeeded_today] if has_attempt_today else []
    return {
        "ok": len(missing) == 0,
        "today": today_dmy,
        "enabledTargets": enabled_targets,
        "succeededToday": sorted(succeeded_today),
        "missingTargets": missing,
        "todayRunsCount": len(today_runs),
        "hasAttemptToday": has_attempt_today,
    }


def ensure_today_kpis_healthy_before_report(timeout_sec: int = 480) -> dict[str, Any]:
    """
    Chốt chặn an toàn trước khi gửi Báo cáo KPIs Tổng Quan tự động lên Zalo:
    1. Nếu tiến trình Auto Đổ Data KPI đang chạy -> chờ hoàn tất (tối đa `timeout_sec`).
    2. Kiểm tra lịch sử hôm nay: nếu có bất kỳ bảng nào (`tk`, `bt`, `cll30n`) bị lỗi / thiếu
       (VD: `partial` — TK xong nhưng BT và CLL30N lỗi) -> tự động kích hoạt đổ bù đồng bộ
       RIÊNG các bảng còn thiếu đó và làm mới cache trước khi cho phép gửi báo cáo.
    3. Nếu sau khi khôi phục vẫn còn bảng lỗi -> trả `ok=False` để CHẶN gửi báo cáo sai số liệu.
    """
    deadline = time.monotonic() + max(30, int(timeout_sec))

    # 1) Chờ nếu đang có lượt đổ KPI chạy dở
    while time.monotonic() < deadline:
        with _state_lock:
            is_running = bool(_auto_state.get("running"))
        if not is_running:
            break
        time.sleep(3.0)

    health = get_today_kpi_targets_health()
    if health["ok"]:
        return {"ok": True, "recovered": False, **health}

    missing = list(health["missingTargets"])
    cfg = get_kpi_auto_config()
    d_from, d_to = default_kpi_date_range(datetime.now(VN_TZ).date())
    log.warning(
        "[KPI Pre-Report Guard] Phát hiện thiếu/lỗi dữ liệu KPI hôm nay (%s) cho bảng %s → tự động đổ bù trước khi gửi Zalo...",
        health["today"],
        ", ".join(t.upper() for t in missing),
    )
    started, msg = start_kpi_auto_import_now(
        partner=cfg.get("partner") or "Phương Nam-01",
        include_tk=("tk" in missing),
        include_bt=("bt" in missing),
        include_cll30n=("cll30n" in missing),
        start_date=d_from,
        end_date=d_to,
        trigger="pre_report_recovery",
        triggered_by="Tự khôi phục trước khi gửi BC KPIs Zalo",
    )
    if started:
        time.sleep(1.0)
        while time.monotonic() < deadline:
            with _state_lock:
                is_running = bool(_auto_state.get("running"))
            if not is_running:
                break
            time.sleep(3.0)

    after = get_today_kpi_targets_health()
    if after["ok"]:
        log.info("[KPI Pre-Report Guard] Đã khôi phục đầy đủ dữ liệu KPI (%s) → cho phép gửi báo cáo!", after["succeededToday"])
        return {"ok": True, "recovered": True, **after}

    still_str = ", ".join(t.upper() for t in after["missingTargets"])
    return {
        "ok": False,
        "recovered": False,
        **after,
        "error": (
            f"Chặn gửi tự động BC KPIs Tổng Quan để tránh sai số liệu: bảng [{still_str}] "
            f"chưa đổ thành công trong ngày {after['today']} ({msg if not started else 'khôi phục chưa thành công'})."
        ),
    }


def maybe_autostart_kpi_scheduler() -> None:
    """Tự khởi động scheduler nền khi boot app nếu người dùng đang bật ít nhất 1 lịch định kỳ."""
    cfg = get_kpi_auto_config()
    if cfg.get("intervalEnabled") or (cfg.get("dailyEnabled") and cfg.get("dailyTimes")):
        ensure_kpi_auto_scheduler_started()

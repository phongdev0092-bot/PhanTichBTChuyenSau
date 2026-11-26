"""
dashboard_kpis_service.py — Dịch vụ KPIs Tổng Quan (CHỈ ĐỌC) cho phân hệ Dashboard NextSu Ai.

Nguồn dữ liệu (100% chỉ đọc SELECT / GET, tuyệt đối không ghi/xóa DB hay chạm D:\\Tool KPI):
1. Thông tin Nhân sự (`Vùng / Đối tác / Block / Họ Tên NV / Mã NV / Inside Account / Đội trưởng`):
   đọc DUY NHẤT từ Google Sheet `MOBILE_APP_EMPLOYEE_SHEET_ID`
   (`17QLc9SlfpPPrR-d1R2BkBxA7DmCI5ZCuhmQffP5F6pY`, GID `32204814`) — chỉ trích xuất cột nghiệp vụ,
   loại bỏ hoàn toàn cột PII (`Password`, `CMND`, `Địa chỉ`, `Số điện thoại`, `Tính lương`...).
2. Dữ liệu phiếu hoàn tất (`tk`, `bt`, `cll30n`): chỉ SELECT cột nghiệp vụ từ PostgreSQL `DEFAULT_DB_URL`.
3. Google Sheet KPI Dịch Vụ (Chăm sóc khách hàng — Công nợ & Rời mạng): `KPI_DICH_VU_SHEET_ID` / GID.

Bảo toàn 100% công thức, điều kiện loại trừ và ngưỡng PASS từ Tool KPI:
- `tk_valid`: loại Gsafe (`SHĐ` bắt đầu `SGG` & gói `offnet`), loại `Swap`, loại `Prepaid Wifi`.
- `bt`: loại ca thuộc HĐ `Prepaid Wifi`; mẫu số `kh_cls` = `drop_duplicates(Số HĐ, Nhân viên, date_complete)` từ `bt_all`.
- Đúng hẹn >= 97.2% | RT-TK <= 18.0H | RT-BT <= 8.0H | CLL30N <= 7.0% | CLPS 7N BT <= 3.0% | CLPN 7N TK <= 3.0%.
- KPI Dịch Vụ: % Công nợ >= 95% | % RM hiện tại <= 1.5%.
"""

from __future__ import annotations

import csv
import io
import logging
import math
import os
import re
import threading
import time
import unicodedata
from datetime import date, datetime, timedelta, timezone
from typing import Any

import numpy as np
import pandas as pd
import requests

import config
from modules import dashboard_ops_service, supabase_db

log = logging.getLogger("dashboard_kpis")

VN_TZ = timezone(timedelta(hours=7))

_DATASET_TTL_SEC = 300.0
_DV_TTL_SEC = 300.0
_REPORT_CACHE_MAX = 128

_NATIVE_UNDERSCORE_COLS = frozenset({
    "is_gsafe",
    "is_swap",
    "dung_hen",
    "dt_complete",
    "dt_created",
    "date_complete",
    "rt_hours",
    "tinh_trang_dau_vao",
    "huong_xu_ly",
    "is_clps_7n_bt",
    "is_cll30n",
    "so_lan_lap",
    "sort_dt",
    "is_clpn7n_tk",
})

# Chỉ trích xuất đúng các cột nghiệp vụ cần cho KPI — tuyệt đối KHÔNG giữ cột PII nhạy cảm
# (Password, CMND, Địa chỉ, Số điện thoại, Tính lương, Loại HĐLĐ, Tọa độ).
_HR_SAFE_COLS: tuple[str, ...] = (
    "Vùng",
    "Đối tác",
    "Block",
    "Họ Tên NV",
    "Mã NV",
    "Inside Account",
    "Tình trạng Tài khoản",
    "Tình trạng Hợp đồng",
    "Chức danh",
    "Họ tên Đội trưởng",
)

_TABLE_SAFE_ALLOWLIST: dict[str, set[str]] = {
    "tk": {
        "Số hợp đồng", "Số HĐ", "Tên khách hàng", "Tên KH", "Gói dịch vụ",
        "Loại giao dịch", "TG tạo PTC", "Ngày hoàn tất PTC", "TG hoàn tất PTC",
        "TG hoàn tất", "Ngày online", "Nhân viên", "Nhân sự", "Đúng hẹn",
        "Block", "Block nhân sự", "Đối tác", "Vùng",
        "is_gsafe", "is_swap", "dung_hen", "dt_complete", "dt_created", "date_complete", "rt_hours",
    },
    "bt": {
        "Số HĐ", "Số hợp đồng", "Tên Khách Hàng", "Khách hàng", "Tên khách hàng",
        "Nhân viên", "Nhân sự", "TG Tạo", "TG Hoàn Tất", "Thời gian tạo", "Thời gian hoàn tất",
        "Đúng hẹn", "Tình trạng", "Lý do", "Mô tả nguyên nhân", "Nguồn",
        "Tình trang lên phiếu", "Tình trạng lên phiếu", "Gói dịch vụ",
        "Block", "Đối tác", "Vùng",
        "dung_hen", "dt_complete", "dt_created", "date_complete", "rt_hours",
    },
    "cll30n": {
        "Số HĐ", "Khách Hàng", "Nhân viên", "Tg hoàn tất", "Tg tạo CLPS", "Tg hoàn tất CLPS",
        "tinh_trang_dau_vao", "huong_xu_ly", "date_complete", "dt_complete", "dt_created",
        "is_clps_7n_bt", "is_cll30n", "so_lan_lap",
    },
}

_EMPTY_MARKERS = frozenset({"", "nan", "none", "-", "null", "undefined", "query", "__all__", "all"})
_PHUONG_SUFFIX_RE = re.compile(r"-\d+$")

_state_lock = threading.Lock()
_bg_refresh_lock = threading.Lock()
_bg_refresh_running = False
_report_cache_lock = threading.Lock()
_dv_lock = threading.Lock()

_state: dict[str, Any] = {
    "loaded_ts": 0.0,
    "data_version": 0,
    "last_sync_time": "",
    "hr_df": pd.DataFrame(),
    "tk_df": pd.DataFrame(),
    "bt_df": pd.DataFrame(),
    "cll30n_df": pd.DataFrame(),
    "clpn7n_pairs": pd.DataFrame(),
    "prepaid_contracts": set(),
    "emp_map": {},
    "team_leads": [],
    "regions": [],
    "partners": [],
    "blocks": [],
    "phuongs": [],
    "blocks_by_teamlead": {},
    "blocks_by_phuong": {},
}

_report_cache: dict[tuple[Any, ...], dict[str, Any]] = {}
_dv_cache: dict[str, Any] = {"ts": 0.0, "rows": [], "map": {}, "updated_at": ""}


# ─────────────────────────────────────────────────────────────────────────────
#  TIỆN ÍCH CHUẨN HÓA & ĐỌC CHỈ ĐỌC POSTGRESQL
# ─────────────────────────────────────────────────────────────────────────────
def _nfc(val: Any) -> str:
    return unicodedata.normalize("NFC", str(val or "")).strip()


def _clean_str_param(val: Any) -> str | None:
    if val is None or not isinstance(val, str):
        return None
    s = _nfc(val)
    if s.lower() in _EMPTY_MARKERS:
        return None
    return s


def _parse_date_param(val: Any) -> pd.Timestamp | None:
    if val is None:
        return None
    s = str(val).strip()
    if not s or s.lower() in _EMPTY_MARKERS:
        return None
    try:
        ts = pd.to_datetime(s)
        return ts if pd.notna(ts) else None
    except Exception:
        return None


def _block_to_phuong(blk: str) -> str:
    return _PHUONG_SUFFIX_RE.sub("", str(blk or "").strip())


def _format_rt(val_hours: Any) -> str:
    if val_hours is None or pd.isna(val_hours):
        return "-"
    try:
        v = float(val_hours)
    except (TypeError, ValueError):
        return "-"
    if math.isnan(v) or math.isinf(v) or v < 0:
        return "-"
    return f"{v:.2f}H"


def _find_col(df: pd.DataFrame, candidates: list[str]) -> str | None:
    if df is None or df.empty:
        return None
    cols = list(df.columns)
    lower_map = {_nfc(c).lower(): c for c in cols}
    for cand in candidates:
        key = _nfc(cand).lower()
        if key in lower_map:
            return lower_map[key]
    return None


def _restore_col_name(raw_col: str) -> str:
    if raw_col in _NATIVE_UNDERSCORE_COLS:
        return raw_col
    return _nfc(raw_col.replace("_", " "))


def _read_pg_table_readonly(conn: Any, table_name: str) -> pd.DataFrame:
    """Đọc bảng PostgreSQL ở chế độ CHỈ ĐỌC theo danh sách cột được phép (allowlist)."""
    allow_norm = {_nfc(c).lower() for c in _TABLE_SAFE_ALLOWLIST.get(table_name, set())}
    with conn.cursor() as cur:
        cur.execute(
            "SELECT column_name FROM information_schema.columns "
            "WHERE table_schema = 'public' AND table_name = %s ORDER BY ordinal_position",
            (table_name,),
        )
        all_pg_cols = [r[0] for r in cur.fetchall()]
        if not all_pg_cols:
            return pd.DataFrame()

        selected_pg_cols = [
            c for c in all_pg_cols
            if not allow_norm or _restore_col_name(c).lower() in allow_norm
        ]
        if not selected_pg_cols:
            return pd.DataFrame()

        col_sql = ", ".join(f'"{c}"' for c in selected_pg_cols)
        cur.execute(f'SELECT {col_sql} FROM "{table_name}"')
        rows = cur.fetchall()

    restored_names = [_restore_col_name(c) for c in selected_pg_cols]
    df = pd.DataFrame(rows, columns=restored_names)
    if df.empty:
        return df

    # Nếu 2 cột khác nhau sau khi NFC trùng tên, giữ cột đầu tiên
    if df.columns.duplicated().any():
        df = df.loc[:, ~df.columns.duplicated()].copy()

    for dt_col in ("dt_complete", "dt_created", "sort_dt", "date_complete"):
        if dt_col in df.columns:
            df[dt_col] = pd.to_datetime(df[dt_col], errors="coerce")
    for bool_col in ("is_clps_7n_bt", "is_cll30n", "is_gsafe", "is_swap"):
        if bool_col in df.columns:
            df[bool_col] = df[bool_col].astype(str).str.strip().str.lower().isin(["true", "1", "t"])
    return df


def _is_prepaid_wifi_series(frame: pd.DataFrame) -> pd.Series:
    for cname in ("Gói dịch vụ", "goi_dich_vu", "Gói dịch vụ "):
        if cname in frame.columns:
            return (
                frame[cname]
                .astype(str)
                .str.strip()
                .str.lower()
                .str.replace(r"\s+", " ", regex=True)
                == "prepaid wifi"
            )
    return pd.Series(False, index=frame.index)


# ─────────────────────────────────────────────────────────────────────────────
#  ENRICH DATAFRAME (KHỚP 100% LOGIC TOOL KPI, CHỈ XỬ LÝ TRONG RAM)
# ─────────────────────────────────────────────────────────────────────────────
def _enrich_tk_df(df_tk: pd.DataFrame) -> pd.DataFrame:
    if df_tk is None or df_tk.empty:
        return pd.DataFrame()
    df = df_tk.copy()
    col_nv = _find_col(df, ["Nhân viên", "Nhân sự", "nhan_vien"])
    col_hd = _find_col(df, ["Số hợp đồng", "Số HĐ", "so_hd"])
    col_goi = _find_col(df, ["Gói dịch vụ", "goi_dich_vu"])
    col_loai = _find_col(df, ["Loại giao dịch", "loai_giao_dich"])
    col_dh = _find_col(df, ["dung_hen", "Đúng hẹn"])
    col_complete = _find_col(df, ["Ngày hoàn tất PTC", "TG hoàn tất PTC", "TG hoàn tất", "Ngày online"])
    col_created = _find_col(df, ["TG tạo PTC", "TG tạo", "Ngày tạo"])

    if col_nv:
        df["Nhân viên"] = df[col_nv].astype(str).str.strip().str.upper()
    else:
        df["Nhân viên"] = ""
    if col_hd:
        df["Số hợp đồng"] = df[col_hd].astype(str).str.strip()
    else:
        df["Số hợp đồng"] = ""

    goi_str = df[col_goi].astype(str) if col_goi else pd.Series("", index=df.index)
    loai_str = df[col_loai].astype(str) if col_loai else pd.Series("", index=df.index)

    if "is_gsafe" not in df.columns or df["is_gsafe"].dtype != bool:
        df["is_gsafe"] = (df["Số hợp đồng"].astype(str).str.startswith("SGG", na=False)) & (goi_str.str.lower() == "offnet")
    if "is_swap" not in df.columns or df["is_swap"].dtype != bool:
        df["is_swap"] = loai_str.str.contains("Swap", case=False, na=False)

    if "dung_hen" in df.columns:
        df["dung_hen"] = pd.to_numeric(df["dung_hen"], errors="coerce").fillna(0).astype(int)
    elif col_dh:
        df["dung_hen"] = pd.to_numeric(df[col_dh], errors="coerce").fillna(0).astype(int)
    else:
        df["dung_hen"] = 0

    if "dt_complete" not in df.columns or df["dt_complete"].isna().all():
        complete_series = df[col_complete] if col_complete else pd.Series("", index=df.index)
        df["dt_complete"] = pd.to_datetime(complete_series, dayfirst=True, errors="coerce")
    if "dt_created" not in df.columns or df["dt_created"].isna().all():
        created_series = df[col_created] if col_created else pd.Series("", index=df.index)
        df["dt_created"] = pd.to_datetime(created_series, dayfirst=True, errors="coerce")
    if "date_complete" not in df.columns or df["date_complete"].isna().all():
        df["date_complete"] = pd.to_datetime(df["dt_complete"].dt.date, errors="coerce")
    else:
        df["date_complete"] = pd.to_datetime(df["date_complete"], errors="coerce")

    if "rt_hours" not in df.columns or pd.to_numeric(df["rt_hours"], errors="coerce").dropna().empty:
        rt_sec = (df["dt_complete"] - df["dt_created"]).dt.total_seconds()
        df["rt_hours"] = np.where(rt_sec >= 0, rt_sec / 3600.0, np.nan)
    else:
        df["rt_hours"] = pd.to_numeric(df["rt_hours"], errors="coerce")
    return df


def _enrich_bt_df(df_bt: pd.DataFrame) -> pd.DataFrame:
    if df_bt is None or df_bt.empty:
        return pd.DataFrame()
    df = df_bt.copy()
    col_nv = _find_col(df, ["Nhân viên", "Nhân sự", "nhan_vien"])
    col_hd = _find_col(df, ["Số HĐ", "Số hợp đồng", "so_hd"])
    col_dh = _find_col(df, ["dung_hen", "Đúng hẹn"])
    col_complete = _find_col(df, ["TG Hoàn Tất", "Thời gian hoàn tất", "TG hoàn tất"])
    col_created = _find_col(df, ["TG Tạo", "Thời gian tạo", "TG tạo"])

    if col_nv:
        df["Nhân viên"] = df[col_nv].astype(str).str.strip().str.upper()
    else:
        df["Nhân viên"] = ""
    if col_hd:
        df["Số HĐ"] = df[col_hd].astype(str).str.strip()
    else:
        df["Số HĐ"] = ""

    if "dung_hen" in df.columns:
        df["dung_hen"] = pd.to_numeric(df["dung_hen"], errors="coerce").fillna(0).astype(int)
    elif col_dh:
        df["dung_hen"] = pd.to_numeric(df[col_dh], errors="coerce").fillna(0).astype(int)
    else:
        df["dung_hen"] = 0

    if "dt_complete" not in df.columns or df["dt_complete"].isna().all():
        complete_series = df[col_complete] if col_complete else pd.Series("", index=df.index)
        df["dt_complete"] = pd.to_datetime(complete_series, dayfirst=True, errors="coerce")
    if "dt_created" not in df.columns or df["dt_created"].isna().all():
        created_series = df[col_created] if col_created else pd.Series("", index=df.index)
        df["dt_created"] = pd.to_datetime(created_series, dayfirst=True, errors="coerce")
    if "date_complete" not in df.columns or df["date_complete"].isna().all():
        df["date_complete"] = pd.to_datetime(df["dt_complete"].dt.date, errors="coerce")
    else:
        df["date_complete"] = pd.to_datetime(df["date_complete"], errors="coerce")

    if "rt_hours" not in df.columns or pd.to_numeric(df["rt_hours"], errors="coerce").dropna().empty:
        rt_sec = (df["dt_complete"] - df["dt_created"]).dt.total_seconds()
        df["rt_hours"] = np.where(rt_sec >= 0, rt_sec / 3600.0, np.nan)
    else:
        df["rt_hours"] = pd.to_numeric(df["rt_hours"], errors="coerce")
    return df


def _enrich_cll30n_df(df_cll: pd.DataFrame) -> pd.DataFrame:
    if df_cll is None or df_cll.empty:
        return pd.DataFrame()
    df = df_cll.copy()
    if "Nhân viên" in df.columns:
        df["Nhân viên"] = df["Nhân viên"].astype(str).str.strip().str.upper()
    if "Số HĐ" in df.columns:
        df["Số HĐ"] = df["Số HĐ"].astype(str).str.strip().str.upper()
    if "date_complete" in df.columns:
        df["date_complete"] = pd.to_datetime(df["date_complete"], errors="coerce")
    if "is_cll30n" in df.columns:
        df["is_cll30n"] = df["is_cll30n"].astype(bool)
    else:
        df["is_cll30n"] = True
    if "is_clps_7n_bt" in df.columns:
        df["is_clps_7n_bt"] = df["is_clps_7n_bt"].astype(bool)
    else:
        df["is_clps_7n_bt"] = False
    return df


def _build_clpn7n_tk(tk: pd.DataFrame, bt: pd.DataFrame) -> pd.DataFrame:
    if tk is None or tk.empty or bt is None or bt.empty:
        return pd.DataFrame()
    hd_tk = "Số hợp đồng" if "Số hợp đồng" in tk.columns else ("Số HĐ" if "Số HĐ" in tk.columns else None)
    hd_bt = "Số HĐ" if "Số HĐ" in bt.columns else ("Số hợp đồng" if "Số hợp đồng" in bt.columns else None)
    if not hd_tk or not hd_bt or "dt_complete" not in tk.columns or "dt_created" not in bt.columns:
        return pd.DataFrame()

    is_gsafe = tk["is_gsafe"] if "is_gsafe" in tk.columns else pd.Series(False, index=tk.index)
    is_swap = tk["is_swap"] if "is_swap" in tk.columns else pd.Series(False, index=tk.index)
    is_pp = _is_prepaid_wifi_series(tk)
    valid_mask = (~is_gsafe) & (~is_swap) & (~is_pp)

    t = pd.DataFrame({
        "hd": tk[hd_tk].astype(str).str.strip().str.upper(),
        "tk_complete": pd.to_datetime(tk["dt_complete"], errors="coerce"),
        "tk_nv": tk["Nhân viên"].values if "Nhân viên" in tk.columns else [""] * len(tk),
        "tk_pos": np.arange(len(tk), dtype=np.int64),
    }).dropna(subset=["tk_complete"])
    t = t[valid_mask.to_numpy()[t["tk_pos"].to_numpy()]]
    t = t.drop_duplicates(["hd", "tk_complete", "tk_nv"])

    b = pd.DataFrame({
        "hd": bt[hd_bt].astype(str).str.strip().str.upper(),
        "bt_created": pd.to_datetime(bt["dt_created"], errors="coerce"),
        "bt_pos": np.arange(len(bt), dtype=np.int64),
    }).dropna(subset=["bt_created"])

    p = t.merge(b, on="hd", how="inner")
    p["gap_days"] = (p["bt_created"] - p["tk_complete"]).dt.total_seconds() / 86400.0
    return p[(p["gap_days"] >= 0) & (p["gap_days"] <= 7.0)].copy()


def _build_metadata_in_memory(
    hr_df: pd.DataFrame,
    tk_df: pd.DataFrame,
    bt_df: pd.DataFrame,
    cll_df: pd.DataFrame,
) -> dict[str, Any]:
    """
    Xây dựng emp_map và các bộ lọc (Đội Trưởng / Vùng / Phường / Block) hoàn toàn trong RAM
    (khớp 100% quy tắc `_process_metadata` + `_do_enrich_hr` của Tool KPI nhưng KHÔNG ghi DB).
    """
    emp_map: dict[str, dict[str, Any]] = {}
    block_to_tls: dict[str, set[str]] = {}

    if hr_df is not None and not hr_df.empty:
        col_acc = _find_col(hr_df, ["Inside Account", "account", "inside"]) or "Inside Account"
        col_name = _find_col(hr_df, ["Họ Tên NV", "name", "ho_ten"]) or "Họ Tên NV"
        col_code = _find_col(hr_df, ["Mã NV", "code", "ma_nv"]) or "Mã NV"
        col_tl = _find_col(hr_df, ["Họ tên Đội trưởng", "team_lead", "doi_truong"]) or "Họ tên Đội trưởng"
        col_reg = _find_col(hr_df, ["Vùng", "region", "vung"]) or "Vùng"
        col_part = _find_col(hr_df, ["Đối tác", "partner", "doi_tac"]) or "Đối tác"
        col_blk = _find_col(hr_df, ["Block", "block"]) or "Block"
        col_pos = _find_col(hr_df, ["Chức danh", "position", "chuc_danh"]) or "Chức danh"
        col_stat = _find_col(hr_df, ["Tình trạng Hợp đồng", "status"]) or "Tình trạng Hợp đồng"

        for row in hr_df.to_dict("records"):
            acc = _nfc(row.get(col_acc)).upper()
            if not acc or acc in ("NAN", "NONE", "NULL", "-"):
                continue
            blk = _nfc(row.get(col_blk))
            if blk.lower() in ("nan", "none", "null", "-"):
                blk = ""
            tl = _nfc(row.get(col_tl))
            if tl.lower() in ("nan", "none", "null", "-", ""):
                tl = ""
            if blk and tl and tl.lower() not in ("chưa xác nhận", "chua xac nhan"):
                block_to_tls.setdefault(blk, set()).add(tl)

            emp_map[acc] = {
                "account": acc,
                "name": _nfc(row.get(col_name)) or acc,
                "code": _nfc(row.get(col_code)),
                "team_lead": tl or "Chưa xác nhận",
                "region": _nfc(row.get(col_reg)),
                "partner": _nfc(row.get(col_part)),
                "block": blk,
                "position": _nfc(row.get(col_pos)),
                "status": _nfc(row.get(col_stat)),
            }

    block_to_single_tl = {
        blk: (next(iter(tls)) if len(tls) == 1 else "Chưa xác nhận")
        for blk, tls in block_to_tls.items()
    }

    # Gán lại Đội Trưởng cho NV trong HR đang trống Đội Trưởng nếu Block có đúng 1 Đội Trưởng
    for info in emp_map.values():
        if info["team_lead"] == "Chưa xác nhận" and info["block"]:
            info["team_lead"] = block_to_single_tl.get(info["block"], "Chưa xác nhận")

    # Bổ sung in-memory nhân sự có trong TK/BT nhưng chưa có trong HR (giống _do_enrich_hr)
    new_staff_votes: dict[str, dict[str, dict[str, int]]] = {}
    for df in (tk_df, bt_df):
        if df is None or df.empty or "Nhân viên" not in df.columns:
            continue
        col_blk = _find_col(df, ["Block nhân sự", "Block", "block"])
        col_part = _find_col(df, ["Đối tác", "partner"])
        col_reg = _find_col(df, ["Vùng", "region"])
        for nv, blk_v, part_v, reg_v in zip(
            df["Nhân viên"].astype(str),
            df[col_blk].astype(str) if col_blk else [""] * len(df),
            df[col_part].astype(str) if col_part else [""] * len(df),
            df[col_reg].astype(str) if col_reg else [""] * len(df),
        ):
            acc = nv.strip().upper()
            if not acc or acc in ("NAN", "NONE", "NULL", "-") or acc in emp_map:
                continue
            slot = new_staff_votes.setdefault(acc, {"blk": {}, "part": {}, "reg": {}})
            b_clean = _nfc(blk_v)
            if b_clean and b_clean.lower() not in ("nan", "none", "null", "-"):
                slot["blk"][b_clean] = slot["blk"].get(b_clean, 0) + 1
            p_clean = _nfc(part_v)
            if p_clean and p_clean.lower() not in ("nan", "none", "null", "-"):
                slot["part"][p_clean] = slot["part"].get(p_clean, 0) + 1
            r_clean = _nfc(reg_v)
            if r_clean and r_clean.lower() not in ("nan", "none", "null", "-"):
                slot["reg"][r_clean] = slot["reg"].get(r_clean, 0) + 1

    for acc, votes in new_staff_votes.items():
        best_blk = max(votes["blk"].items(), key=lambda kv: kv[1])[0] if votes["blk"] else ""
        best_part = max(votes["part"].items(), key=lambda kv: kv[1])[0] if votes["part"] else ""
        best_reg = max(votes["reg"].items(), key=lambda kv: kv[1])[0] if votes["reg"] else ""
        emp_map[acc] = {
            "account": acc,
            "name": acc,
            "code": "-",
            "team_lead": block_to_single_tl.get(best_blk, "Chưa xác nhận"),
            "region": best_reg,
            "partner": best_part,
            "block": best_blk,
            "position": "Kỹ thuật viên",
            "status": "Đang hoạt động",
        }

    # Tổng hợp danh sách dropdown
    def _clean_set(vals: list[str]) -> list[str]:
        return sorted({
            v for v in vals
            if v and v.lower() not in ("nan", "none", "null", "-")
        })

    team_leads = _clean_set([v["team_lead"] for v in emp_map.values()])
    regions = _clean_set([v["region"] for v in emp_map.values()])
    partners = _clean_set([v["partner"] for v in emp_map.values()])
    blocks = _clean_set([v["block"] for v in emp_map.values()])
    phuongs = sorted({_block_to_phuong(b) for b in blocks if _block_to_phuong(b)})

    blocks_by_phuong: dict[str, list[str]] = {}
    for blk in blocks:
        ph = _block_to_phuong(blk)
        if ph:
            blocks_by_phuong.setdefault(ph, []).append(blk)

    blocks_by_teamlead_set: dict[str, set[str]] = {}
    for v in emp_map.values():
        tl = v.get("team_lead") or ""
        blk = v.get("block") or ""
        if tl and blk and blk.lower() not in ("nan", "none", "null", "-"):
            blocks_by_teamlead_set.setdefault(tl, set()).add(blk)
    blocks_by_teamlead = {tl: sorted(blks) for tl, blks in blocks_by_teamlead_set.items()}

    return {
        "emp_map": emp_map,
        "team_leads": team_leads,
        "regions": regions,
        "partners": partners,
        "blocks": blocks,
        "phuongs": phuongs,
        "blocks_by_phuong": blocks_by_phuong,
        "blocks_by_teamlead": blocks_by_teamlead,
    }


def _kpi_cache_dir() -> str:
    return os.path.join(config.get_app_dir(), "runtime", "kpi_cache")


def _save_disk_cache(hr_raw: pd.DataFrame, tk_df: pd.DataFrame, bt_df: pd.DataFrame, cll_df: pd.DataFrame) -> None:
    """Lưu cache nén cục bộ (chỉ gồm các cột nghiệp vụ không nhạy cảm) để khởi động tức thì."""
    try:
        cdir = _kpi_cache_dir()
        os.makedirs(cdir, exist_ok=True)
        for name, df in (("hr", hr_raw), ("tk", tk_df), ("bt", bt_df), ("cll30n", cll_df)):
            target = os.path.join(cdir, f"{name}.pkl.gz")
            tmp = f"{target}.tmp.{os.getpid()}"
            df.to_pickle(tmp, compression="gzip")
            os.replace(tmp, target)
    except Exception as exc:
        log.debug("Không ghi được cache đĩa KPI (%s) — bỏ qua.", exc)


def _load_disk_cache() -> tuple[pd.DataFrame, pd.DataFrame, pd.DataFrame, pd.DataFrame, float] | None:
    cdir = _kpi_cache_dir()
    paths = [os.path.join(cdir, f"{name}.pkl.gz") for name in ("hr", "tk", "bt", "cll30n")]
    if not all(os.path.isfile(p) for p in paths):
        return None
    try:
        mtimes = [os.path.getmtime(p) for p in paths]
        dfs = [pd.read_pickle(p, compression="gzip") for p in paths]
        return dfs[0], dfs[1], dfs[2], dfs[3], min(mtimes)
    except Exception as exc:
        log.debug("Không đọc được cache đĩa KPI (%s) — sẽ tải mới từ DB.", exc)
        return None


def _apply_loaded_frames(
    hr_raw: pd.DataFrame,
    tk_df: pd.DataFrame,
    bt_df: pd.DataFrame,
    cll_df: pd.DataFrame,
    *,
    synced_ts: float,
) -> dict[str, Any]:
    clpn_pairs = _build_clpn7n_tk(tk_df, bt_df)
    meta = _build_metadata_in_memory(hr_raw, tk_df, bt_df, cll_df)

    prepaid_set: set[str] = set()
    if not tk_df.empty and "Số hợp đồng" in tk_df.columns:
        pp_mask = _is_prepaid_wifi_series(tk_df)
        if pp_mask.any():
            prepaid_set = set(tk_df.loc[pp_mask, "Số hợp đồng"].astype(str).str.strip())

    _state.update({
        "loaded_ts": synced_ts,
        "data_version": int(_state["data_version"]) + 1,
        "last_sync_time": datetime.fromtimestamp(synced_ts, tz=VN_TZ).strftime("%d/%m/%Y %H:%M:%S"),
        "hr_df": hr_raw,
        "tk_df": tk_df,
        "bt_df": bt_df,
        "cll30n_df": cll_df,
        "clpn7n_pairs": clpn_pairs,
        "prepaid_contracts": prepaid_set,
        **meta,
    })
    with _report_cache_lock:
        _report_cache.clear()
    return _state


def _fetch_hr_from_sheet_readonly(force: bool = False) -> pd.DataFrame:
    """
    Đọc thông tin Nhân sự DUY NHẤT từ Google Sheet:
      ID: 17QLc9SlfpPPrR-d1R2BkBxA7DmCI5ZCuhmQffP5F6pY
      GID: 32204814
    Chỉ giữ lại các cột nghiệp vụ không nhạy cảm trong `_HR_SAFE_COLS`.
    """
    sheet_id = getattr(config, "MOBILE_APP_EMPLOYEE_SHEET_ID", "") or "17QLc9SlfpPPrR-d1R2BkBxA7DmCI5ZCuhmQffP5F6pY"
    gid = getattr(config, "MOBILE_APP_EMPLOYEE_SHEET_GID", "") or "32204814"
    headers, rows, _ = dashboard_ops_service.fetch_google_sheet_table(sheet_id, gid, force=force, ttl=300)
    if not headers or not rows:
        return pd.DataFrame(columns=list(_HR_SAFE_COLS))

    norm_headers = [_nfc(h).lower() for h in headers]
    col_indices: dict[str, int | None] = {}
    for col in _HR_SAFE_COLS:
        target = _nfc(col).lower()
        col_indices[col] = norm_headers.index(target) if target in norm_headers else None

    records: list[dict[str, str]] = []
    for row in rows:
        rec: dict[str, str] = {}
        has_any = False
        for col in _HR_SAFE_COLS:
            idx = col_indices[col]
            val = _nfc(row[idx]) if (idx is not None and idx < len(row)) else ""
            rec[col] = val
            if val:
                has_any = True
        if has_any:
            records.append(rec)
    return pd.DataFrame(records, columns=list(_HR_SAFE_COLS))


def _fetch_all_from_pg_readonly(force_sheet: bool = True) -> tuple[pd.DataFrame, pd.DataFrame, pd.DataFrame, pd.DataFrame]:
    hr_raw = _fetch_hr_from_sheet_readonly(force=force_sheet)
    conn = supabase_db._get_bt_pg_connection("SG01", connect_timeout=12)
    try:
        tk_raw = _read_pg_table_readonly(conn, "tk")
        bt_raw = _read_pg_table_readonly(conn, "bt")
        cll_raw = _read_pg_table_readonly(conn, "cll30n")
    finally:
        try:
            conn.close()
        except Exception:
            pass
    return hr_raw, _enrich_tk_df(tk_raw), _enrich_bt_df(bt_raw), _enrich_cll30n_df(cll_raw)


def _trigger_bg_pg_refresh() -> None:
    global _bg_refresh_running
    with _bg_refresh_lock:
        if _bg_refresh_running:
            return
        _bg_refresh_running = True

    def _worker():
        global _bg_refresh_running
        try:
            t0 = time.time()
            hr_raw, tk_df, bt_df, cll_df = _fetch_all_from_pg_readonly()
            now_ts = time.time()
            with _state_lock:
                _apply_loaded_frames(hr_raw, tk_df, bt_df, cll_df, synced_ts=now_ts)
            _save_disk_cache(hr_raw, tk_df, bt_df, cll_df)
            log.info("Đã làm mới nền KPIs Tổng Quan trong %.2fs.", time.time() - t0)
        except Exception as exc:
            log.warning("Làm mới nền KPIs Tổng Quan thất bại (%s) — tiếp tục dùng cache.", exc)
        finally:
            with _bg_refresh_lock:
                _bg_refresh_running = False

    threading.Thread(target=_worker, daemon=True, name="dashboard-kpis-bg-refresh").start()


def ensure_datasets_loaded(force: bool = False) -> dict[str, Any]:
    """Đọc 4 bảng `hr`, `tk`, `bt`, `cll30n` từ PostgreSQL `DEFAULT_DB_URL` (CHỈ ĐỌC, cache đĩa + TTL 5 phút)."""
    now = time.time()
    if not force and _state["loaded_ts"] > 0:
        if (now - _state["loaded_ts"]) < _DATASET_TTL_SEC:
            return _state
        # Đã có dữ liệu trong RAM nhưng hết TTL -> trả ngay và làm mới nền
        _trigger_bg_pg_refresh()
        return _state

    with _state_lock:
        now = time.time()
        if not force and _state["loaded_ts"] > 0 and (now - _state["loaded_ts"]) < _DATASET_TTL_SEC:
            return _state

        # Nếu chưa có trong RAM và không force -> nạp tức thì từ cache đĩa nếu có
        if not force and _state["loaded_ts"] == 0:
            cached = _load_disk_cache()
            if cached is not None:
                hr_c, tk_c, bt_c, cll_c, cache_ts = cached
                _apply_loaded_frames(hr_c, tk_c, bt_c, cll_c, synced_ts=cache_ts)
                if (now - cache_ts) >= _DATASET_TTL_SEC:
                    _trigger_bg_pg_refresh()
                return _state

        t0 = time.time()
        hr_raw, tk_df, bt_df, cll_df = _fetch_all_from_pg_readonly()
        synced_ts = time.time()
        _apply_loaded_frames(hr_raw, tk_df, bt_df, cll_df, synced_ts=synced_ts)
        _save_disk_cache(hr_raw, tk_df, bt_df, cll_df)
        log.info(
            "Đã nạp dữ liệu KPIs Tổng Quan (CHỈ ĐỌC) trong %.2fs: HR=%d, TK=%d, BT=%d, CLL30N=%d",
            time.time() - t0,
            len(hr_raw),
            len(tk_df),
            len(bt_df),
            len(cll_df),
        )
        return _state


def maybe_warmup_kpis_cache() -> None:
    """Làm nóng cache KPIs Tổng Quan & Sheet Dịch Vụ ở nền ngay khi run.bat khởi động app."""
    if (os.getenv("PUBLIC_EDITION") or "").strip().lower() in ("1", "true", "yes"):
        return

    def _warmup():
        try:
            ensure_datasets_loaded(force=False)
            fetch_dich_vu_data(force=False)
        except Exception as exc:
            log.debug("Warmup nền KPIs Tổng Quan bỏ qua (%s).", exc)

    threading.Thread(target=_warmup, daemon=True, name="dashboard-kpis-warmup").start()


# ─────────────────────────────────────────────────────────────────────────────
#  GOOGLE SHEET KPI DỊCH VỤ (CHĂM SÓC KHÁCH HÀNG — CÔNG NỢ & RỜI MẠNG)
# ─────────────────────────────────────────────────────────────────────────────
def _parse_vn_num(val: str) -> float | None:
    if not val or val.strip() in ("-", ""):
        return None
    v = val.strip().replace("%", "").replace(".", "").replace(",", ".")
    try:
        num = float(v)
        return None if (math.isnan(num) or math.isinf(num)) else num
    except Exception:
        return None


def fetch_dich_vu_data(force: bool = False) -> dict[str, Any]:
    """Đọc Google Sheet KPI Dịch Vụ (TTL 5 phút, fallback cache cũ nếu lỗi mạng)."""
    now = time.time()
    if not force and _dv_cache["ts"] > 0 and (now - _dv_cache["ts"]) < _DV_TTL_SEC:
        return _dv_cache

    with _dv_lock:
        now = time.time()
        if not force and _dv_cache["ts"] > 0 and (now - _dv_cache["ts"]) < _DV_TTL_SEC:
            return _dv_cache

        sheet_id = getattr(config, "KPI_DICH_VU_SHEET_ID", "") or "1Uj4oO7cNIB-ha4FnDmL1_g0ziJXTWmqv_kyUCtTtn9Y"
        gid = getattr(config, "KPI_DICH_VU_SHEET_GID", "") or "673112371"
        url = f"https://docs.google.com/spreadsheets/d/{sheet_id}/export?format=csv&gid={gid}"
        try:
            resp = requests.get(url, headers={"User-Agent": "Mozilla/5.0"}, timeout=15)
            resp.raise_for_status()
            text = resp.content.decode("utf-8-sig", errors="replace")
            if text.lstrip().lower().startswith(("<!doctype", "<html")):
                raise RuntimeError("Sheet Dịch Vụ không trả về CSV hợp lệ")
            reader = list(csv.reader(io.StringIO(text)))
            data_rows = reader[3:] if len(reader) > 3 else []
            results: list[dict[str, Any]] = []
            for row in data_rows:
                if len(row) < 21:
                    continue
                ktv_raw = row[2].strip() if row[2] else ""
                if not ktv_raw:
                    continue
                suffix = ktv_raw.split(".")[-1].upper() if "." in ktv_raw else ktv_raw.upper()
                results.append({
                    "ktv_raw": ktv_raw,
                    "account_suffix": suffix,
                    "tong_hoa_don": _parse_vn_num(row[5]),
                    "ti_le_da_tt": _parse_vn_num(row[9]),
                    "roi_mang_kh": _parse_vn_num(row[12]),
                    "roi_mang_du_kien": _parse_vn_num(row[19]),
                    "pct_rm_hien_tai": _parse_vn_num(row[20]),
                })
            _dv_cache["rows"] = results
            _dv_cache["map"] = {r["account_suffix"]: r for r in results if r.get("account_suffix")}
            _dv_cache["ts"] = time.time()
            _dv_cache["updated_at"] = datetime.now(VN_TZ).strftime("%d/%m/%Y %H:%M:%S")
        except Exception as exc:
            log.warning("Lỗi tải Google Sheet KPI Dịch Vụ (%s), dùng cache gần nhất.", exc)
            _dv_cache["ts"] = time.time() - _DV_TTL_SEC + 30.0
        return _dv_cache


# ─────────────────────────────────────────────────────────────────────────────
#  API FUNCTIONS (1:1 PARITY VỚI TOOL KPI)
# ─────────────────────────────────────────────────────────────────────────────
def get_kpi_options(force: bool = False) -> dict[str, Any]:
    st = ensure_datasets_loaded(force=force)
    return {
        "team_leads": st["team_leads"],
        "regions": st["regions"],
        "partners": st["partners"],
        "blocks": st["blocks"],
        "phuongs": st["phuongs"],
        "blocks_by_teamlead": st["blocks_by_teamlead"],
        "blocks_by_phuong": st["blocks_by_phuong"],
        "last_sync_time": st["last_sync_time"],
        "counts": {
            "hr": len(st["hr_df"]),
            "tk": len(st["tk_df"]),
            "bt": len(st["bt_df"]),
            "cll30n": len(st["cll30n_df"]),
        },
    }


def _compute_dv_summary(rows: list[dict[str, Any]]) -> dict[str, Any]:
    s_tt = 0.0
    n_tt = 0
    rm_kh = 0.0
    rm_dk = 0.0
    s_rm = 0.0
    n_rm = 0
    for r in rows:
        if r.get("ti_le_da_tt") is not None:
            s_tt += float(r["ti_le_da_tt"])
            n_tt += 1
        if r.get("roi_mang_kh") is not None:
            rm_kh += float(r["roi_mang_kh"])
        if r.get("roi_mang_du_kien") is not None:
            rm_dk += float(r["roi_mang_du_kien"])
        if r.get("pct_rm_hien_tai") is not None:
            s_rm += float(r["pct_rm_hien_tai"])
            n_rm += 1
    return {
        "count": len(rows),
        "avg_ti_le_da_tt": round(s_tt / n_tt, 2) if n_tt > 0 else None,
        "total_roi_mang_kh": round(rm_kh, 2),
        "total_roi_mang_du_kien": round(rm_dk, 2),
        "avg_pct_rm_hien_tai": round(s_rm / n_rm, 2) if n_rm > 0 else None,
    }


def get_kpi_report(
    *,
    start_date: str | None = None,
    end_date: str | None = None,
    team_lead: str | None = None,
    region: str | None = None,
    partner: str | None = None,
    block: str | None = None,
    phuong: str | None = None,
    search: str | None = None,
    force: bool = False,
) -> dict[str, Any]:
    t0 = time.time()
    st = ensure_datasets_loaded(force=force)

    s_date = _clean_str_param(start_date)
    e_date = _clean_str_param(end_date)
    t_lead = _clean_str_param(team_lead)
    reg = _clean_str_param(region)
    part = _clean_str_param(partner)
    blk = _clean_str_param(block)
    ph = _clean_str_param(phuong)
    srch = _clean_str_param(search)

    cache_key = (st["data_version"], s_date, e_date, t_lead, reg, part, blk, ph, srch)
    report: dict[str, Any] | None = None
    if not force:
        with _report_cache_lock:
            report = _report_cache.get(cache_key)

    if report is None:
        tk = st["tk_df"].copy() if not st["tk_df"].empty else pd.DataFrame()
        bt = st["bt_df"].copy() if not st["bt_df"].empty else pd.DataFrame()
        cll = st["cll30n_df"].copy() if not st["cll30n_df"].empty else pd.DataFrame()
        emp_map: dict[str, dict[str, Any]] = st["emp_map"]

        s_d = _parse_date_param(s_date)
        e_d = _parse_date_param(e_date)
        e_d_end = (e_d + pd.Timedelta(days=1) - pd.Timedelta(seconds=1)) if e_d is not None else None

        if s_d is not None:
            if not tk.empty and "date_complete" in tk.columns:
                tk = tk[tk["date_complete"] >= s_d]
            if not bt.empty and "date_complete" in bt.columns:
                bt = bt[bt["date_complete"] >= s_d]
            if not cll.empty and "date_complete" in cll.columns:
                cll = cll[cll["date_complete"] >= s_d]

        if e_d_end is not None:
            if not tk.empty and "date_complete" in tk.columns:
                tk = tk[tk["date_complete"] <= e_d_end]
            if not bt.empty and "date_complete" in bt.columns:
                bt = bt[bt["date_complete"] <= e_d_end]
            if not cll.empty and "date_complete" in cll.columns:
                cll = cll[cll["date_complete"] <= e_d_end]

        has_meta_filter = bool(t_lead or reg or part or ph or blk or srch)
        allowed_accounts = set(emp_map.keys())
        if t_lead:
            tl_set = {_nfc(x) for x in t_lead.split("|") if _nfc(x)}
            allowed_accounts &= {k for k, v in emp_map.items() if v.get("team_lead") in tl_set}
        if reg:
            reg_set = {_nfc(x) for x in reg.split("|") if _nfc(x)}
            allowed_accounts &= {k for k, v in emp_map.items() if v.get("region") in reg_set}
        if part:
            part_set = {_nfc(x) for x in part.split("|") if _nfc(x)}
            allowed_accounts &= {k for k, v in emp_map.items() if v.get("partner") in part_set}
        if ph:
            ph_set = {_nfc(x) for x in ph.split("|") if _nfc(x)}
            ph_blocks = {b for b in st["blocks"] if _block_to_phuong(b) in ph_set}
            allowed_accounts &= {k for k, v in emp_map.items() if v.get("block") in ph_blocks}
        if blk:
            blk_set = {_nfc(x) for x in blk.split("|") if _nfc(x)}
            allowed_accounts &= {k for k, v in emp_map.items() if v.get("block") in blk_set}
        if srch:
            sq = srch.upper()
            allowed_accounts &= {
                k for k, v in emp_map.items()
                if sq in k or sq in str(v.get("name", "")).upper() or sq in str(v.get("code", "")).upper()
            }

        if has_meta_filter:
            if not tk.empty and "Nhân viên" in tk.columns:
                tk = tk[tk["Nhân viên"].isin(allowed_accounts)]
            if not bt.empty and "Nhân viên" in bt.columns:
                bt = bt[bt["Nhân viên"].isin(allowed_accounts)]
            if not cll.empty and "Nhân viên" in cll.columns:
                cll = cll[cll["Nhân viên"].isin(allowed_accounts)]

        # TK valid (loại Gsafe, Swap, Prepaid Wifi)
        if not tk.empty:
            tk_pp = _is_prepaid_wifi_series(tk)
            tk_valid = tk[~tk["is_gsafe"] & ~tk["is_swap"] & ~tk_pp]
            tk_swap = tk[tk["is_swap"]]
            tk_gsafe = tk[tk["is_gsafe"]]
        else:
            tk_valid = tk
            tk_swap = tk
            tk_gsafe = tk

        # BT: loại ca thuộc HĐ Prepaid Wifi, nhưng giữ bt_all để tính mẫu số kh_cls
        if not bt.empty:
            bt_pp = _is_prepaid_wifi_series(bt)
            if not bt_pp.any():
                hd_bt_col = "Số HĐ" if "Số HĐ" in bt.columns else ("Số hợp đồng" if "Số hợp đồng" in bt.columns else None)
                pp_set = st["prepaid_contracts"]
                if hd_bt_col and pp_set:
                    bt_pp = bt[hd_bt_col].astype(str).str.strip().isin(pp_set)
            bt_all = bt
            bt = bt[~bt_pp]
        else:
            bt_all = bt

        if not bt_all.empty:
            hd_col = "Số HĐ" if "Số HĐ" in bt_all.columns else ("Số hợp đồng" if "Số hợp đồng" in bt_all.columns else None)
            dedup_cols = [c for c in (hd_col, "Nhân viên", "date_complete") if c and c in bt_all.columns]
            cls = bt_all.drop_duplicates(subset=dedup_cols) if len(dedup_cols) == 3 else bt_all
        else:
            cls = bt_all

        # Tổng hợp TK
        tk_1 = int((tk_valid["dung_hen"] == 1).sum()) if not tk_valid.empty else 0
        tk_0 = int((tk_valid["dung_hen"] == 0).sum()) if not tk_valid.empty else 0
        tk_tot = tk_1 + tk_0
        tk_dh_pct = round((tk_1 / tk_tot * 100.0), 2) if tk_tot > 0 else 0.0
        rt_tk_ser = pd.to_numeric(tk_valid["rt_hours"], errors="coerce") if not tk_valid.empty else pd.Series(dtype=float)
        rt_tk_avg = float(rt_tk_ser.mean()) if not rt_tk_ser.dropna().empty else None
        tk_gt_24h = int((rt_tk_ser > 24.0).sum()) if not rt_tk_ser.empty else 0
        tk_gt_72h = int((rt_tk_ser > 72.0).sum()) if not rt_tk_ser.empty else 0

        # Tổng hợp BT
        bt_1 = int((bt["dung_hen"] == 1).sum()) if not bt.empty else 0
        bt_0 = int((bt["dung_hen"] == 0).sum()) if not bt.empty else 0
        bt_tot = bt_1 + bt_0
        bt_dh_pct = round((bt_1 / bt_tot * 100.0), 2) if bt_tot > 0 else 0.0
        rt_bt_ser = pd.to_numeric(bt["rt_hours"], errors="coerce") if not bt.empty else pd.Series(dtype=float)
        rt_bt_avg = float(rt_bt_ser.mean()) if not rt_bt_ser.dropna().empty else None
        bt_gt_24h = int((rt_bt_ser > 24.0).sum()) if not rt_bt_ser.empty else 0
        bt_gt_72h = int((rt_bt_ser > 72.0).sum()) if not rt_bt_ser.empty else 0

        # Tổng Đúng Hẹn
        tot_1 = tk_1 + bt_1
        tot_all = tk_tot + bt_tot
        total_dh_pct = round((tot_1 / tot_all * 100.0), 2) if tot_all > 0 else 0.0

        # CLL30N & CLPS 7N BT
        cll_tot = int((cll["is_cll30n"] == True).sum()) if not cll.empty and "is_cll30n" in cll.columns else 0
        cls_tot = len(cls) if not cls.empty else (len(cll) if not cll.empty else 0)
        clps7n_tot = int((cll["is_clps_7n_bt"] == True).sum()) if not cll.empty and "is_clps_7n_bt" in cll.columns else 0
        cll30n_pct = round((cll_tot / cls_tot * 100.0), 2) if cls_tot > 0 else 0.0
        clps7n_pct = round((clps7n_tot / cls_tot * 100.0), 2) if cls_tot > 0 else 0.0

        # CLPN 7N TK
        pairs = st["clpn7n_pairs"]
        if pairs is not None and not pairs.empty:
            pp = pairs
            if s_d is not None:
                pp = pp[pp["tk_complete"] >= s_d]
            if e_d_end is not None:
                pp = pp[pp["tk_complete"] <= e_d_end]
            if has_meta_filter:
                pp = pp[pp["tk_nv"].isin(allowed_accounts)]
            clpn7n_tk_tot = int(pp["tk_pos"].nunique())
            clpn_by_nv = pp.drop_duplicates("tk_pos").groupby("tk_nv").size().to_dict()
        else:
            clpn7n_tk_tot = 0
            clpn_by_nv = {}
        clpn7n_tk_pct = round((clpn7n_tk_tot / tk_tot * 100.0), 2) if tk_tot > 0 else 0.0

        # Đánh giá ngưỡng PASS
        dung_hen_status = "PASS" if total_dh_pct >= 97.2 else "FAIL"
        rt_tk_status = "PASS" if (rt_tk_avg is None or rt_tk_avg <= 18.0) else "FAIL"
        rt_bt_status = "PASS" if (rt_bt_avg is None or rt_bt_avg <= 8.0) else "FAIL"
        cll30n_status = "PASS" if cll30n_pct <= 7.0 else "FAIL"
        clps7n_status = "PASS" if clps7n_pct <= 3.0 else "FAIL"
        clpn7n_tk_status = "PASS" if clpn7n_tk_pct <= 3.0 else "FAIL"

        # Tập nhân viên hoạt động trong kỳ
        active_accs: set[str] = set()
        for frame in (tk, bt, cls, cll):
            if not frame.empty and "Nhân viên" in frame.columns:
                active_accs |= {x for x in frame["Nhân viên"].dropna().unique() if str(x).strip()}
        if has_meta_filter:
            active_accs &= allowed_accounts

        # Nhóm theo nhân viên
        tk_v_dict: dict[str, dict[str, Any]] = {}
        if not tk_valid.empty:
            for acc, group in tk_valid.groupby("Nhân viên"):
                rt_s = pd.to_numeric(group["rt_hours"], errors="coerce")
                tk_v_dict[str(acc)] = {
                    "c1": int((group["dung_hen"] == 1).sum()),
                    "c0": int((group["dung_hen"] == 0).sum()),
                    "rt_avg": float(rt_s.mean()) if not rt_s.dropna().empty else None,
                    "gt_24h": int((rt_s > 24.0).sum()),
                    "gt_72h": int((rt_s > 72.0).sum()),
                    "clpn7n_count": int(clpn_by_nv.get(acc, 0)),
                    "total": len(group),
                }

        tk_s_dict: dict[str, int] = (
            {str(acc): len(grp) for acc, grp in tk_swap.groupby("Nhân viên")}
            if not tk_swap.empty else {}
        )
        tk_g_dict: dict[str, int] = (
            {str(acc): len(grp) for acc, grp in tk_gsafe.groupby("Nhân viên")}
            if not tk_gsafe.empty else {}
        )

        bt_v_dict: dict[str, dict[str, Any]] = {}
        if not bt.empty:
            for acc, group in bt.groupby("Nhân viên"):
                rt_s = pd.to_numeric(group["rt_hours"], errors="coerce")
                bt_v_dict[str(acc)] = {
                    "c1": int((group["dung_hen"] == 1).sum()),
                    "c0": int((group["dung_hen"] == 0).sum()),
                    "rt_avg": float(rt_s.mean()) if not rt_s.dropna().empty else None,
                    "gt_24h": int((rt_s > 24.0).sum()),
                    "gt_72h": int((rt_s > 72.0).sum()),
                    "total": len(group),
                }

        cll_dict: dict[str, int] = {}
        clps7n_dict: dict[str, int] = {}
        if not cll.empty and "Nhân viên" in cll.columns:
            for acc, group in cll.groupby("Nhân viên"):
                cll_dict[str(acc)] = int((group["is_cll30n"] == True).sum()) if "is_cll30n" in group.columns else len(group)
                clps7n_dict[str(acc)] = int((group["is_clps_7n_bt"] == True).sum()) if "is_clps_7n_bt" in group.columns else 0

        cls_dict: dict[str, int] = (
            {str(acc): len(grp) for acc, grp in cls.groupby("Nhân viên")}
            if not cls.empty and "Nhân viên" in cls.columns else {}
        )

        emp_rows: list[dict[str, Any]] = []
        for acc in sorted(active_accs):
            meta = emp_map.get(acc, {
                "account": acc,
                "name": acc,
                "code": "-",
                "team_lead": "-",
                "region": "-",
                "partner": "-",
                "block": "-",
            })
            e_tk_v = tk_v_dict.get(acc, {"c1": 0, "c0": 0, "rt_avg": None, "gt_24h": 0, "gt_72h": 0, "clpn7n_count": 0, "total": 0})
            e_tk_s = tk_s_dict.get(acc, 0)
            e_tk_g = tk_g_dict.get(acc, 0)
            e_bt = bt_v_dict.get(acc, {"c1": 0, "c0": 0, "rt_avg": None, "gt_24h": 0, "gt_72h": 0, "total": 0})

            e_tk_1 = e_tk_v["c1"]
            e_tk_0 = e_tk_v["c0"]
            e_tk_tot = e_tk_1 + e_tk_0
            e_tk_dh = round((e_tk_1 / e_tk_tot * 100.0), 2) if e_tk_tot > 0 else 0.0

            e_bt_1 = e_bt["c1"]
            e_bt_0 = e_bt["c0"]
            e_bt_tot = e_bt_1 + e_bt_0
            e_bt_dh = round((e_bt_1 / e_bt_tot * 100.0), 2) if e_bt_tot > 0 else 0.0

            e_tot_1 = e_tk_1 + e_bt_1
            e_tot_all = e_tk_tot + e_bt_tot
            e_tot_dh = round((e_tot_1 / e_tot_all * 100.0), 2) if e_tot_all > 0 else 0.0

            rt_tk_val = e_tk_v["rt_avg"]
            rt_bt_val = e_bt["rt_avg"]

            e_cll_count = cll_dict.get(acc, 0)
            e_clps7n_count = clps7n_dict.get(acc, 0)
            e_cls_count = cls_dict.get(acc, 0)
            e_denom = e_cls_count if e_cls_count > 0 else e_cll_count
            e_cll30n_pct = round((e_cll_count / e_denom * 100.0), 2) if e_denom > 0 else 0.0
            e_clps7n_pct = round((e_clps7n_count / e_denom * 100.0), 2) if e_denom > 0 else 0.0

            e_clpn7n_tk_count = e_tk_v["clpn7n_count"]
            e_clpn7n_tk_pct = round((e_clpn7n_tk_count / e_tk_tot * 100.0), 2) if e_tk_tot > 0 else 0.0

            emp_blk = meta.get("block") or "-"
            emp_phuong = _block_to_phuong(emp_blk) if emp_blk and emp_blk != "-" else "-"

            emp_rows.append({
                "account": acc,
                "name": meta["name"],
                "code": meta["code"],
                "team_lead": meta["team_lead"],
                "region": meta["region"],
                "partner": meta["partner"],
                "block": emp_blk,
                "phuong": emp_phuong,
                "tk_kpi_volume": e_tk_tot,
                "tk_dung_hen_1": e_tk_1,
                "tk_dung_hen_0": e_tk_0,
                "tk_dung_hen_pct": e_tk_dh,
                "tk_gt_24h": e_tk_v["gt_24h"],
                "tk_gt_72h": e_tk_v["gt_72h"],
                "rt_tk_hours": round(rt_tk_val, 2) if rt_tk_val is not None else None,
                "rt_tk_fmt": _format_rt(rt_tk_val),
                "rt_tk_status": "PASS" if (rt_tk_val is not None and rt_tk_val <= 18.0) else ("FAIL" if rt_tk_val is not None else "NONE"),
                "tk_swap_volume": e_tk_s,
                "tk_gsafe_volume": e_tk_g,
                "tk_total_all_types": e_tk_tot + e_tk_s + e_tk_g,
                "bt_volume": e_bt_tot,
                "bt_dung_hen_1": e_bt_1,
                "bt_dung_hen_0": e_bt_0,
                "bt_dung_hen_pct": e_bt_dh,
                "bt_gt_24h": e_bt["gt_24h"],
                "bt_gt_72h": e_bt["gt_72h"],
                "rt_bt_hours": round(rt_bt_val, 2) if rt_bt_val is not None else None,
                "rt_bt_fmt": _format_rt(rt_bt_val),
                "rt_bt_status": "PASS" if (rt_bt_val is not None and rt_bt_val <= 8.0) else ("FAIL" if rt_bt_val is not None else "NONE"),
                "cll30n_count": e_cll_count,
                "clps7n_count": e_clps7n_count,
                "kh_cls_count": e_cls_count,
                "cll30n_pct": e_cll30n_pct,
                "clps7n_pct": e_clps7n_pct,
                "cll30n_status": "PASS" if e_cll30n_pct <= 7.0 else "FAIL",
                "clps7n_status": "PASS" if e_clps7n_pct <= 3.0 else "FAIL",
                "clpn7n_tk_count": e_clpn7n_tk_count,
                "clpn7n_tk_pct": e_clpn7n_tk_pct,
                "clpn7n_tk_status": "PASS" if e_clpn7n_tk_pct <= 3.0 else "FAIL",
                "total_dung_hen_pct": e_tot_dh,
                "dung_hen_status": "PASS" if e_tot_dh >= 97.2 else "FAIL",
                "total_gt_24h": e_tk_v["gt_24h"] + e_bt["gt_24h"],
                "total_gt_72h": e_tk_v["gt_72h"] + e_bt["gt_72h"],
                "total_completed_work": e_tk_tot + e_tk_s + e_bt_tot,
            })

        # Thống kê loại giao dịch TK & loại phiếu BT (cho 2 modal chi tiết)
        all_tx_type_counts: dict[str, int] = {}
        if not tk.empty and "Loại giao dịch" in tk.columns:
            vc = tk["Loại giao dịch"].fillna("(Trống)").astype(str).str.strip().value_counts()
            all_tx_type_counts = {str(k): int(v) for k, v in vc.items()}

        col_bt_type = _find_col(bt, ["Tình trang lên phiếu", "Tình trạng lên phiếu"])
        all_bt_type_counts: dict[str, int] = {}
        if not bt.empty and col_bt_type and col_bt_type in bt.columns:
            vc_bt = bt[col_bt_type].fillna("(Trống / Không xác định)").astype(str).str.strip().value_counts()
            all_bt_type_counts = {str(k or "(Trống / Không xác định)"): int(v) for k, v in vc_bt.items()}

        report = {
            "metadata": {
                "last_sync_time": st["last_sync_time"],
                "execution_time_ms": round((time.time() - t0) * 1000.0, 2),
                "total_employees_count": len(emp_rows),
                "filters_applied": {
                    "start_date": s_date,
                    "end_date": e_date,
                    "team_lead": t_lead,
                    "region": reg,
                    "partner": part,
                    "phuong": ph,
                    "block": blk,
                    "search": srch,
                },
            },
            "overall_summary": {
                "total_nv_active": len(emp_rows),
                "tk_total_volume": len(tk),
                "tk_volume_kpi": tk_tot,
                "tk_dung_hen_pct": tk_dh_pct,
                "tk_dung_hen_1": tk_1,
                "tk_dung_hen_0": tk_0,
                "tk_gt_24h": tk_gt_24h,
                "tk_gt_72h": tk_gt_72h,
                "rt_tk_hours": round(rt_tk_avg, 2) if rt_tk_avg is not None else None,
                "rt_tk_fmt": _format_rt(rt_tk_avg),
                "rt_tk_status": rt_tk_status,
                "tk_swap_volume": len(tk_swap),
                "tk_gsafe_volume": len(tk_gsafe),
                "all_tx_type_counts": all_tx_type_counts,
                "bt_volume": len(bt),
                "bt_dung_hen_pct": bt_dh_pct,
                "bt_dung_hen_1": bt_1,
                "bt_dung_hen_0": bt_0,
                "bt_gt_24h": bt_gt_24h,
                "bt_gt_72h": bt_gt_72h,
                "rt_bt_hours": round(rt_bt_avg, 2) if rt_bt_avg is not None else None,
                "rt_bt_fmt": _format_rt(rt_bt_avg),
                "rt_bt_status": rt_bt_status,
                "all_bt_type_counts": all_bt_type_counts,
                "cll30n_count": cll_tot,
                "clps7n_count": clps7n_tot,
                "kh_cls_count": cls_tot,
                "cll30n_pct": cll30n_pct,
                "clps7n_pct": clps7n_pct,
                "cll30n_status": cll30n_status,
                "clps7n_status": clps7n_status,
                "clpn7n_tk_count": clpn7n_tk_tot,
                "clpn7n_tk_pct": clpn7n_tk_pct,
                "clpn7n_tk_status": clpn7n_tk_status,
                "total_dung_hen_pct": total_dh_pct,
                "dung_hen_status": dung_hen_status,
                "total_gt_24h": tk_gt_24h + bt_gt_24h,
                "total_gt_72h": tk_gt_72h + bt_gt_72h,
                "total_work_volume": len(tk) + len(bt),
            },
            "employees": emp_rows,
        }
        with _report_cache_lock:
            if len(_report_cache) >= _REPORT_CACHE_MAX:
                _report_cache.clear()
            _report_cache[cache_key] = report

    # Gắn KPI Dịch Vụ (Chăm sóc KH) theo từng nhân viên & tổng hợp 4 thẻ CSKH
    dv_state = fetch_dich_vu_data(force=force)
    dv_map: dict[str, dict[str, Any]] = dv_state.get("map") or {}
    has_filter = bool(t_lead or reg or part or ph or blk or srch)

    employees_out: list[dict[str, Any]] = []
    matched_dv_rows: list[dict[str, Any]] = []
    for emp in report["employees"]:
        suffix = str(emp.get("account", "")).strip().split(".")[-1].upper()
        dv = dv_map.get(suffix)
        row_copy = dict(emp)
        row_copy["dv_tong_hoa_don"] = dv.get("tong_hoa_don") if dv else None
        row_copy["dv_ti_le_da_tt"] = dv.get("ti_le_da_tt") if dv else None
        row_copy["dv_roi_mang_kh"] = dv.get("roi_mang_kh") if dv else None
        row_copy["dv_roi_mang_du_kien"] = dv.get("roi_mang_du_kien") if dv else None
        row_copy["dv_pct_rm_hien_tai"] = dv.get("pct_rm_hien_tai") if dv else None
        employees_out.append(row_copy)
        if dv:
            matched_dv_rows.append(dv)

    dv_summary_all = _compute_dv_summary(dv_state.get("rows") or [])
    dv_summary_scoped = _compute_dv_summary(matched_dv_rows) if has_filter else dv_summary_all

    return {
        "metadata": dict(report["metadata"]),
        "overall_summary": dict(report["overall_summary"]),
        "employees": employees_out,
        "dich_vu": {
            "updated_at": dv_state.get("updated_at") or "",
            "scoped": has_filter,
            "summary": dv_summary_scoped,
            "overall": dv_summary_all,
        },
    }


def get_employee_details(
    account: str,
    *,
    start_date: str | None = None,
    end_date: str | None = None,
) -> dict[str, Any]:
    st = ensure_datasets_loaded(force=False)
    acc = _nfc(account).upper()
    meta = st["emp_map"].get(acc, {"account": acc, "name": acc, "code": "-", "team_lead": "-", "region": "-", "block": "-"})

    s_d = _parse_date_param(start_date)
    e_d = _parse_date_param(end_date)
    e_d_end = (e_d + pd.Timedelta(days=1) - pd.Timedelta(seconds=1)) if e_d is not None else None

    tk = st["tk_df"][st["tk_df"]["Nhân viên"] == acc].copy() if not st["tk_df"].empty else pd.DataFrame()
    bt = st["bt_df"][st["bt_df"]["Nhân viên"] == acc].copy() if not st["bt_df"].empty else pd.DataFrame()
    cll = st["cll30n_df"][st["cll30n_df"]["Nhân viên"] == acc].copy() if not st["cll30n_df"].empty else pd.DataFrame()

    for frame_name, frame in (("tk", tk), ("bt", bt), ("cll", cll)):
        if frame.empty or "date_complete" not in frame.columns:
            continue
        if s_d is not None:
            frame = frame[frame["date_complete"] >= s_d]
        if e_d_end is not None:
            frame = frame[frame["date_complete"] <= e_d_end]
        if frame_name == "tk":
            tk = frame
        elif frame_name == "bt":
            bt = frame
        else:
            cll = frame

    tk_list = []
    for row in tk.to_dict("records"):
        rt_val = row.get("rt_hours")
        rt_f = round(float(rt_val), 2) if rt_val is not None and pd.notna(rt_val) else None
        tk_list.append({
            "contract_no": _nfc(row.get("Số hợp đồng") or row.get("Số HĐ")),
            "customer_name": _nfc(row.get("Tên khách hàng") or row.get("Tên KH")),
            "service_package": _nfc(row.get("Gói dịch vụ")),
            "tx_type": _nfc(row.get("Loại giao dịch")),
            "dt_created": _nfc(row.get("TG tạo PTC")),
            "dt_complete": _nfc(row.get("Ngày hoàn tất PTC") or row.get("TG hoàn tất PTC")),
            "dung_hen": int(row.get("dung_hen") or 0),
            "rt_hours": rt_f,
            "rt_fmt": _format_rt(rt_val),
            "is_gsafe": bool(row.get("is_gsafe", False)),
            "is_swap": bool(row.get("is_swap", False)),
        })

    col_bt_type = _find_col(bt, ["Tình trang lên phiếu", "Tình trạng lên phiếu"])
    bt_list = []
    for row in bt.to_dict("records"):
        rt_val = row.get("rt_hours")
        rt_f = round(float(rt_val), 2) if rt_val is not None and pd.notna(rt_val) else None
        bt_list.append({
            "contract_no": _nfc(row.get("Số HĐ") or row.get("Số hợp đồng")),
            "customer_name": _nfc(row.get("Tên Khách Hàng") or row.get("Khách hàng") or row.get("Tên khách hàng")),
            "dt_created": _nfc(row.get("TG Tạo") or row.get("Thời gian tạo")),
            "dt_complete": _nfc(row.get("TG Hoàn Tất") or row.get("Thời gian hoàn tất")),
            "dung_hen": int(row.get("dung_hen") or 0),
            "rt_hours": rt_f,
            "rt_fmt": _format_rt(rt_val),
            "tx_type": _nfc(row.get(col_bt_type)) if col_bt_type else "-",
        })

    cll_list = []
    for row in cll.to_dict("records"):
        cll_list.append({
            "contract_no": _nfc(row.get("Số HĐ")),
            "customer_name": _nfc(row.get("Khách Hàng")),
            "dt_complete": _nfc(row.get("Tg hoàn tất CLPS") or row.get("Tg hoàn tất")),
            "tinh_trang_dau_vao": _nfc(row.get("tinh_trang_dau_vao")) or "-",
            "huong_xu_ly": _nfc(row.get("huong_xu_ly")) or "-",
            "is_clps_7n_bt": bool(row.get("is_clps_7n_bt", False)),
        })

    clpn7n_list = _extract_clpn7n_rows(st, start_date=start_date, end_date=end_date, account=acc)

    return {
        "employee_info": meta,
        "tk_tickets": tk_list,
        "bt_tickets": bt_list,
        "cll_tickets": cll_list,
        "clps7n_tickets": [t for t in cll_list if t["is_clps_7n_bt"]],
        "clpn7n_tickets": clpn7n_list,
    }


def _extract_clpn7n_rows(
    st: dict[str, Any],
    *,
    start_date: str | None = None,
    end_date: str | None = None,
    team_lead: str | None = None,
    account: str | None = None,
) -> list[dict[str, Any]]:
    pairs = st["clpn7n_pairs"]
    bt_df = st["bt_df"]
    tk_df = st["tk_df"]
    if pairs is None or pairs.empty or bt_df.empty:
        return []

    pp = pairs
    s_d = _parse_date_param(start_date)
    e_d = _parse_date_param(end_date)
    if s_d is not None:
        pp = pp[pp["tk_complete"] >= s_d]
    if e_d is not None:
        e_d_end = e_d + pd.Timedelta(days=1) - pd.Timedelta(seconds=1)
        pp = pp[pp["tk_complete"] <= e_d_end]
    if account:
        pp = pp[pp["tk_nv"].astype(str).str.strip().str.upper() == account.strip().upper()]
    elif team_lead:
        tl_set = {_nfc(x) for x in str(team_lead).split("|") if _nfc(x)}
        allowed = {k for k, v in st["emp_map"].items() if v.get("team_lead") in tl_set}
        pp = pp[pp["tk_nv"].isin(allowed)]

    res: list[dict[str, Any]] = []
    for row in pp.to_dict("records"):
        b_pos = int(row["bt_pos"])
        t_pos = int(row["tk_pos"])
        b_rec = bt_df.iloc[b_pos] if b_pos < len(bt_df) else {}
        t_rec = tk_df.iloc[t_pos] if t_pos < len(tk_df) else {}
        nv_tk = str(row.get("tk_nv") or "")
        meta = st["emp_map"].get(nv_tk.strip().upper(), {})
        gap_val = row.get("gap_days")
        res.append({
            "so_hd": _nfc(row.get("hd") or b_rec.get("Số HĐ") or b_rec.get("Số hợp đồng")),
            "khach_hang": _nfc(
                b_rec.get("Tên Khách Hàng") or b_rec.get("Khách hàng") or b_rec.get("Tên khách hàng")
                or (t_rec.get("Tên khách hàng") if hasattr(t_rec, "get") else "")
            ),
            "nv_trien_khai": nv_tk,
            "ten_nv_tk": meta.get("name", nv_tk),
            "team_lead": meta.get("team_lead", "-"),
            "tk_hoan_tat": str(row.get("tk_complete") or ""),
            "nv_bao_tri": _nfc(b_rec.get("Nhân viên")),
            "tg_tao_bt": _nfc(b_rec.get("TG Tạo") or b_rec.get("Thời gian tạo")),
            "tg_hoan_tat_bt": _nfc(b_rec.get("TG Hoàn Tất") or b_rec.get("Thời gian hoàn tất")),
            "so_ngay": round(float(gap_val), 2) if gap_val is not None and pd.notna(gap_val) else None,
            "tinh_trang": _nfc(b_rec.get("Tình trạng")) or "-",
            "ly_do": _nfc(b_rec.get("Lý do")) or "-",
            "mo_ta": _nfc(b_rec.get("Mô tả nguyên nhân")) or "-",
            "nguon": _nfc(b_rec.get("Nguồn")) or "-",
        })
    return res


def get_clpn7n_tk_list(
    *,
    start_date: str | None = None,
    end_date: str | None = None,
    team_lead: str | None = None,
) -> list[dict[str, Any]]:
    st = ensure_datasets_loaded(force=False)
    return _extract_clpn7n_rows(st, start_date=start_date, end_date=end_date, team_lead=team_lead)


def build_kpi_excel_bytes(
    *,
    mode: str = "all",
    start_date: str | None = None,
    end_date: str | None = None,
    team_lead: str | None = None,
    region: str | None = None,
    partner: str | None = None,
    block: str | None = None,
    phuong: str | None = None,
    search: str | None = None,
) -> tuple[bytes, str]:
    """Xuất file Excel (.xlsx) chuẩn cho bảng KPIs Tổng Quan (tổng hợp hoặc theo Phường/Block)."""
    report = get_kpi_report(
        start_date=start_date,
        end_date=end_date,
        team_lead=team_lead,
        region=region,
        partner=partner,
        block=block,
        phuong=phuong,
        search=search,
    )
    emps = list(report.get("employees") or [])
    today_iso = datetime.now(VN_TZ).strftime("%Y-%m-%d")

    if mode == "phuong":
        emps.sort(key=lambda e: (str(e.get("phuong") or ""), str(e.get("block") or ""), str(e.get("name") or "")))
        rows = [
            {
                "STT": idx + 1,
                "Inside Account": e["account"],
                "Mã NV": e["code"],
                "Họ và Tên": e["name"],
                "Đội Trưởng": e["team_lead"],
                "Phường": e.get("phuong") or "",
                "Block": e.get("block") or "",
                "TK (KPI)": e["tk_kpi_volume"],
                "TK Đúng Hẹn": e["tk_dung_hen_1"],
                "TK Trễ Hẹn": e["tk_dung_hen_0"],
                "TK Đúng Hẹn (%)": e["tk_dung_hen_pct"],
                "RT-TK (h)": e["rt_tk_hours"] if e["rt_tk_hours"] is not None else "",
                "RT-TK": e["rt_tk_fmt"],
                "Bảo Trì": e["bt_volume"],
                "BT Đúng Hẹn": e["bt_dung_hen_1"],
                "BT Trễ Hẹn": e["bt_dung_hen_0"],
                "RT-BT (h)": e["rt_bt_hours"] if e["rt_bt_hours"] is not None else "",
                "RT-BT": e["rt_bt_fmt"],
                "Swap": e["tk_swap_volume"],
                "CLL30N (%)": e["cll30n_pct"],
                "CLPS 7N BT (%)": e["clps7n_pct"],
                "CLPN 7N TK (%)": e["clpn7n_tk_pct"],
                "TỔNG ĐÚNG HẸN (%)": e["total_dung_hen_pct"],
            }
            for idx, e in enumerate(emps)
        ]
        sheet_name = "KPI_Theo_Phuong"
        filename = f"KPI_TongQuan_TheoPhuong_{today_iso}.xlsx"
    else:
        rows = [
            {
                "STT": idx + 1,
                "Inside Account": e["account"],
                "Mã NV": e["code"],
                "Họ và Tên": e["name"],
                "Đội Trưởng": e["team_lead"],
                "Vùng": e["region"],
                "Phường": e.get("phuong") or "",
                "Block": e.get("block") or "",
                "% Công Nợ": f"{e['dv_ti_le_da_tt']:.2f}%" if e.get("dv_ti_le_da_tt") is not None else "",
                "RM Kế Hoạch Tháng": e.get("dv_roi_mang_kh") if e.get("dv_roi_mang_kh") is not None else "",
                "Rời Mạng Dự Kiến": e.get("dv_roi_mang_du_kien") if e.get("dv_roi_mang_du_kien") is not None else "",
                "% RM Hiện Tại": f"{e['dv_pct_rm_hien_tai']:.2f}%" if e.get("dv_pct_rm_hien_tai") is not None else "",
                "Triển Khai (KPI)": e["tk_kpi_volume"],
                "TK Đúng Hẹn": e["tk_dung_hen_1"],
                "TK Trễ Hẹn": e["tk_dung_hen_0"],
                "Đúng Hẹn TK (%)": e["tk_dung_hen_pct"],
                "RT-TK (h)": e["rt_tk_hours"] if e["rt_tk_hours"] is not None else "",
                "RT-TK": e["rt_tk_fmt"],
                "Bảo Trì": e["bt_volume"],
                "BT Đúng Hẹn": e["bt_dung_hen_1"],
                "BT Trễ Hẹn": e["bt_dung_hen_0"],
                "Đúng Hẹn BT (%)": e["bt_dung_hen_pct"],
                "RT-BT (h)": e["rt_bt_hours"] if e["rt_bt_hours"] is not None else "",
                "RT-BT": e["rt_bt_fmt"],
                "Khối Lượng Swap": e["tk_swap_volume"],
                "CLL30N (%)": e["cll30n_pct"],
                "CLPS 7N BT (%)": e["clps7n_pct"],
                "CLPN 7N TK (%)": e["clpn7n_tk_pct"],
                "TỔNG ĐÚNG HẸN (%)": e["total_dung_hen_pct"],
                "TỔNG KHỐI LƯỢNG HOÀN TẤT": e["total_completed_work"],
            }
            for idx, e in enumerate(emps)
        ]
        sheet_name = "KPI_Tong_Quan"
        filename = f"KPI_TongQuan_SG01_{today_iso}.xlsx"

    df_out = pd.DataFrame(rows)
    buf = io.BytesIO()
    with pd.ExcelWriter(buf, engine="openpyxl") as writer:
        df_out.to_excel(writer, index=False, sheet_name=sheet_name)
        ws = writer.sheets[sheet_name]
        for col_cells in ws.columns:
            max_len = max(len(str(c.value or "")) for c in col_cells)
            ws.column_dimensions[col_cells[0].column_letter].width = min(42, max(10, max_len + 3))
    return buf.getvalue(), filename


# ─────────────────────────────────────────────────────────────────────────────
#  PHÂN QUYỀN IMPORT KPIS THEO CỘT "CHỨC DANH" TRÊN GOOGLE SHEET NHÂN SỰ
# ─────────────────────────────────────────────────────────────────────────────
ALLOWED_KPI_IMPORT_CHUC_DANH: frozenset[str] = frozenset({
    "đội trưởng triển khai bảo trì",
    "ql quản lý đối tác",
})


def _norm_title(val: Any) -> str:
    return " ".join(_nfc(val).split()).lower()


def _norm_ma_nv(val: Any) -> str:
    s = _nfc(val).upper()
    if s.endswith(".0") and s[:-2].isdigit():
        s = s[:-2]
    stripped = s.lstrip("0")
    return stripped if stripped else s


def resolve_user_chuc_danh(
    email: str = "",
    name: str = "",
    ma_nv: str = "",
) -> tuple[str, bool]:
    """Tra cứu cột `Chức danh` từ Sheet Nhân sự (`17QLc9...`, GID `32204814`).

    Trả về `(chuc_danh_hien_thi, can_import)` trong đó `can_import=True`
    CHỈ KHI Chức danh là `Đội trưởng Triển khai bảo trì` hoặc `QL Quản lý đối tác`.
    """
    resolved_ma_nv = str(ma_nv or "").strip()
    resolved_name = str(name or "").strip()

    if email and (not resolved_ma_nv or not resolved_name):
        try:
            from modules import auth_app
            norm_em = auth_app.normalize_email(email)
            rec = (auth_app.get_directory() or {}).get(norm_em)
            if rec:
                if not resolved_ma_nv:
                    resolved_ma_nv = str(rec.get("ma_nv") or "").strip()
                if not resolved_name:
                    resolved_name = str(rec.get("name") or "").strip()
        except Exception as exc:
            log.debug("Không tra được ma_nv từ auth_app directory (%s)", exc)

    st = ensure_datasets_loaded(force=False)
    hr_df = st.get("hr_df")
    if hr_df is None or hr_df.empty:
        return "", False

    col_cd = _find_col(hr_df, ["Chức danh", "chuc_danh"])
    if not col_cd:
        return "", False

    col_code = _find_col(hr_df, ["Mã NV", "ma_nv"])
    col_name = _find_col(hr_df, ["Họ Tên NV", "Họ và Tên", "name"])

    matched_titles: list[str] = []

    if resolved_ma_nv and col_code:
        target_code = _norm_ma_nv(resolved_ma_nv)
        if target_code:
            for _, row in hr_df.iterrows():
                if _norm_ma_nv(row.get(col_code, "")) == target_code:
                    t = _nfc(row.get(col_cd, ""))
                    if t:
                        matched_titles.append(t)

    if not matched_titles and resolved_name and col_name:
        target_name = _norm_title(resolved_name)
        if target_name:
            for _, row in hr_df.iterrows():
                if _norm_title(row.get(col_name, "")) == target_name:
                    t = _nfc(row.get(col_cd, ""))
                    if t:
                        matched_titles.append(t)

    if not matched_titles:
        return "", False

    # Nếu nhân sự có nhiều dòng, ưu tiên chức danh nằm trong danh sách cho phép
    for title in matched_titles:
        if _norm_title(title) in ALLOWED_KPI_IMPORT_CHUC_DANH:
            return title, True
    return matched_titles[0], False


def invalidate_and_reload(force: bool = True) -> dict[str, Any]:
    """Xóa cache báo cáo trong RAM và nạp lại dữ liệu mới nhất từ PostgreSQL + Sheet HR."""
    with _report_cache_lock:
        _report_cache.clear()
    st = ensure_datasets_loaded(force=force)
    return {
        "hr": len(st["hr_df"]),
        "tk": len(st["tk_df"]),
        "bt": len(st["bt_df"]),
        "cll30n": len(st["cll30n_df"]),
        "last_sync_time": st["last_sync_time"],
    }

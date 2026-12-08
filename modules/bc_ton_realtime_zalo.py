"""
bc_ton_realtime_zalo.py — Dịch vụ BC Tồn RealTime gửi ảnh Dashboard Lịch Trực lên nhóm Zalo.

Chức năng:
1. Lưu cấu hình lọc (Chi nhánh, Đội Trưởng, Block, Nhóm Zalo đích, Tag @All, tự gửi sau Update data)
   tại `runtime/zalo_alert/bc-ton-realtime-config.json`.
2. Lấy dữ liệu trực tiếp từ `dashboard_ops_service.get_lich_truc_dashboard(...)` và lọc theo
   Đội Trưởng / Block người dùng đã chọn.
3. Render ảnh PNG sắc nét (1680px, font Segoe UI đầy đủ tiếng Việt) giống bố cục Dashboard Lịch Trực
   (4 thẻ KPI + chú thích ngưỡng + Bảng Tổng Hợp 14 cột có tô đỏ/tô cam + Bảng NS Nghỉ Ca O) kèm
   thời gian cập nhật data.
4. Gửi ảnh + caption có `@All` + thời gian cập nhật vào nhóm Zalo qua sidecar Node.js duy nhất
   (`/internal/send-image`), hỗ trợ gửi thủ công và tự động kích hoạt sau mỗi lần Update data Lịch Trực.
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
from datetime import datetime, timedelta, timezone
from typing import Any, Callable

from PIL import Image, ImageDraw, ImageFont

from modules import branch_manager, dashboard_ops_service

log = logging.getLogger("bc_ton_realtime_zalo")

VN_TZ = timezone(timedelta(hours=7))

DEFAULT_GROUP_NAME = unicodedata.normalize("NFC", "[Team Phong - DVKH] Phước Long - Long Trường")

DEFAULT_CONFIG: dict[str, Any] = {
    "enabled": False,
    "branch": "SG01",
    "doi_truong": [],         # [] = tất cả Đội Trưởng
    "blocks": [],             # [] = tất cả Block (thuộc ĐT đã chọn)
    "group_id": "",           # Để trống sẽ tự tìm nhóm theo group_name trên Zalo
    "group_name": DEFAULT_GROUP_NAME,
    "tag_all": True,
    "include_off_staff": True,
    "custom_note": "",
    "send_on_import": True,
    "daily_enabled": False,
    "daily_times": ["08:00", "13:35", "17:00"],
}

_config_lock = threading.Lock()
_send_lock = threading.Lock()
_sidecar_caller: Callable[..., tuple[int, Any]] | None = None

_last_send_meta: dict[str, Any] = {
    "last_sent_at": None,
    "last_trigger": "",
    "last_status": "idle",   # idle | sent | skipped | error
    "last_group_name": "",
    "last_error": "",
    "last_updated_at": "",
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
    return os.path.join(_get_runtime_dir(), "bc-ton-realtime-config.json")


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


def _sanitize_str_list(raw: Any, max_items: int = 100, max_len: int = 120) -> list[str]:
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


def _normalize_daily_times(raw: Any) -> list[str]:
    if not isinstance(raw, list):
        return list(DEFAULT_CONFIG["daily_times"])
    out: list[str] = []
    seen: set[str] = set()
    for item in raw:
        s = str(item or "").strip()
        parts = s.split(":")
        if len(parts) != 2:
            continue
        try:
            hh = int(parts[0])
            mm = int(parts[1])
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


def _sanitize_config(raw: dict[str, Any]) -> dict[str, Any]:
    branch = _norm_nfc(raw.get("branch") or DEFAULT_CONFIG["branch"])[:60] or "SG01"
    group_id = _norm_nfc(raw.get("group_id") or "")
    if group_id and (not group_id.isdigit() or not (5 <= len(group_id) <= 30)):
        raise ValueError("group_id không hợp lệ (phải là chuỗi số 5–30 chữ số hoặc để trống).")
    group_name = _norm_nfc(raw.get("group_name") if raw.get("group_name") is not None else DEFAULT_GROUP_NAME)[:150]
    custom_note = _norm_nfc(raw.get("custom_note") or "")[:300]
    daily_enabled = bool(raw.get("daily_enabled", False))
    send_on_import_default = not daily_enabled
    send_on_import = bool(raw.get("send_on_import", send_on_import_default))
    daily_times = _normalize_daily_times(raw.get("daily_times")) if "daily_times" in raw else list(DEFAULT_CONFIG["daily_times"])
    return {
        "enabled": bool(raw.get("enabled", DEFAULT_CONFIG["enabled"])),
        "branch": branch,
        "doi_truong": _sanitize_str_list(raw.get("doi_truong"), max_items=60),
        "blocks": _sanitize_str_list(raw.get("blocks"), max_items=150),
        "group_id": group_id,
        "group_name": group_name or DEFAULT_GROUP_NAME,
        "tag_all": bool(raw.get("tag_all", True)),
        "include_off_staff": bool(raw.get("include_off_staff", True)),
        "custom_note": custom_note,
        "send_on_import": send_on_import,
        "daily_enabled": daily_enabled,
        "daily_times": daily_times,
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
                log.warning("Không đọc được bc-ton-realtime-config.json (%s), dùng mặc định.", exc)
        return dict(DEFAULT_CONFIG)


def save_config(patch: dict[str, Any]) -> dict[str, Any]:
    current = load_config()
    merged = _sanitize_config({**current, **(patch if isinstance(patch, dict) else {})})
    with _config_lock:
        _atomic_write_json(get_config_path(), merged)
    return merged


def get_runtime_status() -> dict[str, Any]:
    return {
        "config": load_config(),
        "configPersisted": os.path.isfile(get_config_path()),
        **_last_send_meta,
    }


# ─────────────────────────────────────────────────────────────────────────────
#  TÙY CHỌN BỘ LỌC ĐỘNG (CHI NHÁNH / ĐỘI TRƯỞNG / BLOCK)
# ─────────────────────────────────────────────────────────────────────────────
def get_filter_options(selected_branch: str | None = None, force: bool = False) -> dict[str, Any]:
    branch = _norm_nfc(selected_branch or load_config().get("branch") or "SG01") or "SG01"
    branches = branch_manager.load_branches() or ["SG01"]
    if branch not in branches:
        branches = [branch, *branches]

    dash = dashboard_ops_service.get_lich_truc_dashboard(date_str=None, branch=branch, force=force)
    summary_rows = dash.get("summaryTable") or []
    team_leads = list(dash.get("teamLeads") or [])

    blocks_by_lead: dict[str, list[str]] = {}
    all_blocks: list[str] = []
    seen_blocks: set[str] = set()
    for row in summary_rows:
        blk = _norm_nfc(row.get("block"))
        lead = _norm_nfc(row.get("doiTruong"))
        if blk and blk not in seen_blocks:
            seen_blocks.add(blk)
            all_blocks.append(blk)
        if lead and blk:
            blocks_by_lead.setdefault(lead, [])
            if blk not in blocks_by_lead[lead]:
                blocks_by_lead[lead].append(blk)

    for lead in blocks_by_lead:
        blocks_by_lead[lead].sort()

    return {
        "branch": branch,
        "branches": branches,
        "teamLeads": team_leads,
        "blocks": sorted(all_blocks),
        "blocksByLead": blocks_by_lead,
        "defaultGroupName": DEFAULT_GROUP_NAME,
        "generatedAt": dash.get("generatedAt", ""),
    }


# ─────────────────────────────────────────────────────────────────────────────
#  LỌC DỮ LIỆU DASHBOARD LỊCH TRỰC THEO ĐỘI TRƯỞNG & BLOCK
# ─────────────────────────────────────────────────────────────────────────────
def build_filtered_report(
    cfg_override: dict[str, Any] | None = None,
    *,
    date_str: str | None = None,
    force: bool = False,
    updated_at: str | None = None,
) -> dict[str, Any]:
    cfg = load_config()
    if cfg_override:
        cfg = _sanitize_config({**cfg, **cfg_override})

    dash = dashboard_ops_service.get_lich_truc_dashboard(
        date_str=date_str,
        branch=cfg["branch"],
        force=force,
    )

    lead_filter = {_norm_cmp(x) for x in cfg["doi_truong"]}
    block_filter = {_norm_cmp(x) for x in cfg["blocks"]}

    def _row_match(row: dict[str, Any]) -> bool:
        if lead_filter and _norm_cmp(row.get("doiTruong")) not in lead_filter:
            return False
        if block_filter and _norm_cmp(row.get("block")) not in block_filter:
            return False
        return True

    summary_rows = [r for r in (dash.get("summaryTable") or []) if _row_match(r)]
    off_staff = [s for s in (dash.get("offStaffList") or []) if _row_match(s)]

    ca1_total = sum(int(r.get("ca1Ngay0") or 0) for r in summary_rows)
    active_total = sum(int(r.get("slActive") or 0) for r in summary_rows)
    ton_tk_total = sum(int(r.get("totTK") or 0) for r in summary_rows)
    ton_bt_total = sum(int(r.get("totBT") or 0) for r in summary_rows)
    ton_total = ton_tk_total + ton_bt_total
    off_total = len(off_staff)

    now_vn_str = datetime.now(VN_TZ).strftime("%d/%m/%Y %H:%M:%S")
    auto_status = dashboard_ops_service.get_lt_auto_status().get("state") or {}
    effective_updated_at = (
        updated_at
        or auto_status.get("lastCompletedAt")
        or dash.get("generatedAt")
        or now_vn_str
    )

    # Nhãn phạm vi lọc đẹp cho subtext thẻ KPI và caption Zalo
    if cfg["doi_truong"]:
        scope_label = ", ".join(cfg["doi_truong"])
    else:
        scope_label = f"chi nhánh {cfg['branch']}"
    if cfg["blocks"]:
        if len(cfg["blocks"]) <= 2:
            block_label = ", ".join(cfg["blocks"])
        else:
            block_label = f"{len(cfg['blocks'])} Block"
    else:
        block_label = f"{len(summary_rows)} Block"

    return {
        "config": cfg,
        "branch": dash.get("branch") or cfg["branch"],
        "date0": dash.get("date0") or datetime.now(VN_TZ).strftime("%d/%m/%Y"),
        "date1": dash.get("date1") or "",
        "date2": dash.get("date2") or "",
        "updatedAt": effective_updated_at,
        "renderedAt": now_vn_str,
        "scopeLabel": scope_label,
        "blockLabel": block_label,
        "ca1Total": ca1_total,
        "activeTotal": active_total,
        "tonTkTotal": ton_tk_total,
        "tonBtTotal": ton_bt_total,
        "tonTotal": ton_total,
        "offTotal": off_total,
        "summaryTable": summary_rows,
        "offStaffList": off_staff,
        "thresholds": dash.get("thresholds") or dashboard_ops_service.get_thresholds(),
        "sources": dash.get("sources") or {},
    }


def build_zalo_caption(report: dict[str, Any]) -> tuple[str, list[dict[str, Any]]]:
    cfg = report["config"]
    tag_all = bool(cfg.get("tag_all", True))
    prefix = "@All " if tag_all else ""

    lines = [
        f"{prefix}📊 BÁO CÁO TỒN REALTIME — LỊCH TRỰC ({report['date0']})",
        f"🕒 Cập nhật data lúc: {report['updatedAt']}",
        f"📍 Chi nhánh: {report['branch']} · Phạm vi: {report['scopeLabel']} ({report['blockLabel']})",
        f"📌 NS đi làm: {report['ca1Total']}/{report['activeTotal']} · Tổng Tồn: {report['tonTotal']} (TK: {report['tonTkTotal']} | BT: {report['tonBtTotal']}) · Nghỉ Ca O: {report['offTotal']}",
    ]
    custom_note = _norm_nfc(cfg.get("custom_note") or "")
    if custom_note:
        lines.append(f"📝 {custom_note}")

    msg = "\n".join(lines)
    mentions = [{"pos": 0, "uid": "-1", "len": 4}] if tag_all else []
    return msg, mentions


# ─────────────────────────────────────────────────────────────────────────────
#  RENDER ẢNH PNG BÁO CÁO GIỐNG DASHBOARD LỊCH TRỰC (PILLOW + SEGOE UI)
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


def _draw_centered_multiline(
    draw: ImageDraw.ImageDraw,
    box: tuple[int, int, int, int],
    lines: list[str],
    font: Any,
    fill: str,
    line_gap: int = 3,
) -> None:
    x0, y0, x1, y1 = box
    heights = [_text_size(draw, ln, font)[1] for ln in lines]
    total_h = sum(heights) + max(0, len(lines) - 1) * line_gap
    cur_y = y0 + (y1 - y0 - total_h) // 2
    for ln, lh in zip(lines, heights):
        lw, _ = _text_size(draw, ln, font)
        draw.text((x0 + (x1 - x0 - lw) // 2, cur_y), ln, font=font, fill=fill)
        cur_y += lh + line_gap


def _draw_cell_text(
    draw: ImageDraw.ImageDraw,
    box: tuple[int, int, int, int],
    text: str,
    font: Any,
    fill: str,
    align: str = "center",
    pad_x: int = 10,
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


def _draw_pill(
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
    radius: int = 8,
) -> int:
    tw, th = _text_size(draw, text, font)
    w = tw + pad_x * 2
    h = th + pad_y * 2
    draw.rounded_rectangle((x, y, x + w, y + h), radius=radius, fill=bg, outline=border, width=1 if border else 0)
    draw.text((x + pad_x, y + pad_y - 1), text, font=font, fill=fg)
    return w


def _num_val(val: Any) -> float:
    if isinstance(val, (int, float)):
        return float(val)
    if str(val).strip() == "∞":
        return float("inf")
    try:
        return float(val)
    except (TypeError, ValueError):
        return 0.0


def _fmt_num(val: Any) -> str:
    if isinstance(val, float):
        if val.is_integer():
            return str(int(val))
        return f"{val:.2f}".rstrip("0").rstrip(".")
    return str(val if val is not None else 0)


def render_bc_ton_realtime_image(report: dict[str, Any]) -> tuple[bytes, int, int]:
    """
    Render ảnh PNG Dashboard Lịch Trực (1680px) giống giao diện web NextSu Ai:
    - 4 thẻ KPI (NS Đi Làm, Tổng NS Active, Tổng Tồn TK+BT, NS Nghỉ Ca O)
    - Chú thích ngưỡng màu + badges nguồn dữ liệu + thời gian cập nhật
    - Bảng Tổng Hợp Lịch Trực Theo Block (14 cột, tô đỏ dòng & tô cam ô Tồn/NS)
    - Bảng Danh Sách Nhân Sự Nghỉ (Ca O) (tùy chọn `include_off_staff`)
    """
    W = 1680
    PAD = 24
    INNER_W = W - PAD * 2  # 1632px

    summary_rows: list[dict[str, Any]] = list(report.get("summaryTable") or [])
    off_staff: list[dict[str, Any]] = list(report.get("offStaffList") or [])
    include_off = bool((report.get("config") or {}).get("include_off_staff", True))
    thresholds = report.get("thresholds") or {}
    ti_le_min = float(thresholds.get("tiLeTrucMin", 50.0))
    ton_max = float(thresholds.get("tonPerNsMax", 5.0))

    # Giới hạn chiều cao hợp lý nếu danh sách quá dài
    max_summary_rows = 60
    summary_truncated = max(0, len(summary_rows) - max_summary_rows)
    shown_summary = summary_rows[:max_summary_rows]

    max_off_rows = 45
    off_truncated = max(0, len(off_staff) - max_off_rows)
    shown_off = off_staff[:max_off_rows]

    # Tính trước tổng chiều cao canvas
    KPI_H = 114
    LEGEND_H = 34
    SUM_TITLE_H = 44
    SUM_HDR_H = 54
    SUM_ROW_H = 40
    sum_body_rows = max(1, len(shown_summary)) + (1 if summary_truncated else 0)
    SUM_CARD_H = SUM_TITLE_H + SUM_HDR_H + sum_body_rows * SUM_ROW_H + 4

    OFF_CARD_H = 0
    if include_off:
        OFF_TITLE_H = 44
        OFF_HDR_H = 40
        OFF_ROW_H = 38
        off_body_rows = max(1, len(shown_off)) + (1 if off_truncated else 0)
        OFF_CARD_H = OFF_TITLE_H + OFF_HDR_H + off_body_rows * OFF_ROW_H + 4

    GAP = 16
    H = PAD + KPI_H + GAP + LEGEND_H + 10 + SUM_CARD_H + (GAP + OFF_CARD_H if include_off else 0) + PAD

    img = Image.new("RGB", (W, H), "#f8fafc")
    draw = ImageDraw.Draw(img)

    # Fonts (Segoe UI Windows - đầy đủ dấu tiếng Việt)
    f_kpi_label = _load_font(13, "bold")
    f_kpi_num = _load_font(38, "bold")
    f_kpi_sub = _load_font(12, "regular")
    f_legend = _load_font(13, "semibold")
    f_badge = _load_font(12, "bold")
    f_title = _load_font(15, "bold")
    f_hdr = _load_font(13, "bold")
    f_cell = _load_font(13, "regular")
    f_cell_b = _load_font(13, "bold")
    f_small = _load_font(12, "regular")

    y = PAD

    # ── 1. 4 THẺ KPI SUMMARY ─────────────────────────────────────────────────
    card_gap = 16
    card_w = (INNER_W - card_gap * 3) // 4  # 396px
    scope_text = report.get("scopeLabel") or report.get("branch") or "SG01"
    date0 = report.get("date0") or ""

    kpi_cards = [
        {
            "label": f"NS ĐI LÀM - {date0}",
            "value": str(report.get("ca1Total", 0)),
            "sub": f"Tổng CA1 ({scope_text}) ngày tra cứu",
            "accent": "#2563eb",
            "border": "#bfdbfe",
        },
        {
            "label": "TỔNG NS ACTIVE",
            "value": str(report.get("activeTotal", 0)),
            "sub": "Theo Sheet Nhân Sự (17QLc9... · Active)",
            "accent": "#0f766e",
            "border": "#99f6e4",
        },
        {
            "label": "TỔNG TỒN (TK + BT)",
            "value": str(report.get("tonTotal", 0)),
            "sub": f"Tồn Triển Khai + Bảo Trì ({scope_text})",
            "accent": "#ea580c",
            "border": "#fed7aa",
        },
        {
            "label": f"NS NGHỈ (CA O) - {date0}",
            "value": str(report.get("offTotal", 0)),
            "sub": f"Nhân sự ca O ({scope_text}) ngày tra cứu",
            "accent": "#db2777",
            "border": "#fbcfe8",
        },
    ]

    for idx, card in enumerate(kpi_cards):
        cx0 = PAD + idx * (card_w + card_gap)
        cx1 = cx0 + card_w
        cy0, cy1 = y, y + KPI_H
        draw.rounded_rectangle((cx0, cy0, cx1, cy1), radius=12, fill="#ffffff", outline=card["border"], width=1)
        # Thanh nhấn màu bên trái
        draw.rounded_rectangle((cx0, cy0 + 2, cx0 + 6, cy1 - 2), radius=3, fill=card["accent"])
        draw.text((cx0 + 20, cy0 + 14), card["label"], font=f_kpi_label, fill=card["accent"])
        draw.text((cx0 + 20, cy0 + 34), card["value"], font=f_kpi_num, fill=card["accent"])
        sub_fit = _truncate_text(draw, card["sub"], f_kpi_sub, card_w - 34)
        draw.text((cx0 + 20, cy0 + 84), sub_fit, font=f_kpi_sub, fill="#64748b")

    y += KPI_H + GAP

    # ── 2. CHÚ THÍCH NGƯỠNG MÀU & BADGES NGUỒN ───────────────────────────────
    ly = y + 6
    # Red swatch
    draw.rounded_rectangle((PAD + 4, ly, PAD + 20, ly + 16), radius=3, fill="#fef2f2", outline="#fca5a5", width=1)
    lbl_red = f"Tỉ lệ Trực < {_fmt_num(ti_le_min)}% (Tô đỏ toàn dòng)"
    draw.text((PAD + 28, ly - 1), lbl_red, font=f_legend, fill="#475569")
    w_red, _ = _text_size(draw, lbl_red, f_legend)

    # Orange swatch
    ox = PAD + 28 + w_red + 22
    draw.rounded_rectangle((ox, ly, ox + 16, ly + 16), radius=3, fill="#ffedd5", outline="#fdba74", width=1)
    lbl_org = f"Tồn/NS > {_fmt_num(ton_max)} (Tô cam ô Tồn/NS)"
    draw.text((ox + 24, ly - 1), lbl_org, font=f_legend, fill="#475569")

    # Right badges
    sources = report.get("sources") or {}
    right_badges = [
        (f"Cập nhật: {report.get('updatedAt', '')}", "#e0f2fe", "#0369a1", "#bae6fd"),
        (f"Lịch trực tháng: {sources.get('ltMonthRows', 0)} NV", "#f1f5f9", "#334155", "#e2e8f0"),
        (f"Tồn BT: {sources.get('tonBtCount', report.get('tonBtTotal', 0))}", "#f1f5f9", "#334155", "#e2e8f0"),
        (f"Tồn TK: {sources.get('tonTkCount', report.get('tonTkTotal', 0))}", "#f1f5f9", "#334155", "#e2e8f0"),
    ]
    rx = W - PAD
    for txt, bg, fg, bdr in right_badges:
        tw, _ = _text_size(draw, txt, f_badge)
        pw = tw + 20
        rx -= pw
        _draw_pill(draw, rx, y + 2, txt, f_badge, bg, fg, border=bdr, pad_x=10, pad_y=4, radius=7)
        rx -= 8

    y += LEGEND_H + 10

    # ── 3. BẢNG TỔNG HỢP LỊCH TRỰC THEO BLOCK (14 CỘT) ───────────────────────
    sx0, sy0, sx1, sy1 = PAD, y, W - PAD, y + SUM_CARD_H
    draw.rounded_rectangle((sx0, sy0, sx1, sy1), radius=12, fill="#ffffff", outline="#e2e8f0", width=1)

    # Thanh tiêu đề bảng
    draw.rounded_rectangle((sx0 + 1, sy0 + 1, sx1 - 1, sy0 + SUM_TITLE_H), radius=11, fill="#f8fafc")
    draw.rectangle((sx0 + 1, sy0 + SUM_TITLE_H - 12, sx1 - 1, sy0 + SUM_TITLE_H), fill="#f8fafc")
    draw.line((sx0, sy0 + SUM_TITLE_H, sx1, sy0 + SUM_TITLE_H), fill="#e2e8f0", width=1)
    draw.text((sx0 + 18, sy0 + 12), "BẢNG TỔNG HỢP LỊCH TRỰC THEO BLOCK", font=f_title, fill="#0f172a")

    meta_right = f"Chi nhánh: {report.get('branch', 'SG01')} · Cập nhật: {report.get('updatedAt', '')}"
    mw, _ = _text_size(draw, meta_right, f_small)
    draw.text((sx1 - 18 - mw, sy0 + 14), meta_right, font=f_small, fill="#64748b")

    # Định nghĩa 14 cột (tổng width = 1632px)
    date1 = report.get("date1") or ""
    date2 = report.get("date2") or ""
    sum_cols = [
        ("block", ["Block"], 230, "left", "#f8fafc", "#334155"),
        ("doiTruong", ["Đội Trưởng"], 182, "left", "#f8fafc", "#334155"),
        ("slActive", ["SL NS", "Active"], 86, "center", "#eff6ff", "#1d4ed8"),
        ("totTK", ["Tổng Tồn", "Triển Khai"], 100, "center", "#fff7ed", "#c2410c"),
        ("totBT", ["Tổng Tồn", "Bảo Trì"], 94, "center", "#fff7ed", "#c2410c"),
        ("totAll", ["Tổng Tồn", "(TK + BT)"], 102, "center", "#ffedd5", "#c2410c"),
        ("ca1Ngay0", ["NS Đi Làm", date0], 104, "center", "#f0f9ff", "#0369a1"),
        ("tiLeTruc", ["Tỉ lệ", "Trực (%)"], 92, "center", "#f0f9ff", "#0369a1"),
        ("tonPerNs", ["Tồn/NS", date0], 102, "center", "#fff7ed", "#c2410c"),
        ("tonDuKien", ["Tồn Dự Kiến", "(Tổng/Active)"], 116, "center", "#faf5ff", "#7e22ce"),
        ("ca1Ngay1", ["NS Đi Làm", date1], 106, "center", "#ecfdf5", "#047857"),
        ("tonDuKien1", ["Tồn/NS", date1], 106, "center", "#ecfdf5", "#047857"),
        ("ca1Ngay2", ["NS Đi Làm", date2], 106, "center", "#ecfdf5", "#047857"),
        ("tonDuKien2", ["Tồn/NS", date2], 106, "center", "#ecfdf5", "#047857"),
    ]

    hy0 = sy0 + SUM_TITLE_H
    hy1 = hy0 + SUM_HDR_H
    cx = sx0
    for key, lines, col_w, align, hdr_bg, hdr_fg in sum_cols:
        draw.rectangle((cx + 1, hy0 + 1, cx + col_w, hy1), fill=hdr_bg)
        if align == "left":
            _draw_cell_text(draw, (cx, hy0, cx + col_w, hy1), lines[0], f_hdr, hdr_fg, align="left", pad_x=14)
        else:
            _draw_centered_multiline(draw, (cx, hy0, cx + col_w, hy1), lines, f_hdr, hdr_fg)
        cx += col_w
    draw.line((sx0, hy1, sx1, hy1), fill="#cbd5e1", width=1)

    ry = hy1
    if not shown_summary:
        _draw_cell_text(
            draw,
            (sx0, ry, sx1, ry + SUM_ROW_H),
            "Không có dữ liệu Block phù hợp với bộ lọc Đội Trưởng / Block đã chọn.",
            f_cell,
            "#64748b",
            align="center",
        )
    else:
        for r_idx, row in enumerate(shown_summary):
            ry0, ry1 = ry, ry + SUM_ROW_H
            ti_le_val = _num_val(row.get("tiLeTruc", 0))
            ton_ns_val = _num_val(row.get("tonPerNs", 0))
            is_low_ratio = ti_le_val < ti_le_min
            is_high_ton = ton_ns_val > ton_max

            row_bg = "#fef2f2" if is_low_ratio else ("#ffffff" if r_idx % 2 == 0 else "#fcfdff")
            draw.rectangle((sx0 + 1, ry0, sx1 - 1, ry1), fill=row_bg)

            cx = sx0
            for key, _lines, col_w, align, _hbg, _hfg in sum_cols:
                cell_box = (cx, ry0, cx + col_w, ry1)
                cell_bg = None
                text_color = "#0f172a"
                font_use = f_cell

                if key == "block":
                    val_str = str(row.get("block") or "")
                    font_use = f_cell_b
                elif key == "doiTruong":
                    val_str = str(row.get("doiTruong") or "")
                    text_color = "#475569"
                elif key == "slActive":
                    val_str = _fmt_num(row.get("slActive", 0))
                    font_use = f_cell_b
                elif key in ("totTK", "totBT"):
                    val_str = _fmt_num(row.get(key, 0))
                    text_color = "#334155"
                elif key == "totAll":
                    val_str = _fmt_num(row.get("totAll", 0))
                    font_use = f_cell_b
                    text_color = "#ea580c"
                    if not is_low_ratio:
                        cell_bg = "#fff7ed"
                elif key == "ca1Ngay0":
                    val_str = _fmt_num(row.get("ca1Ngay0", 0))
                    font_use = f_cell_b
                    text_color = "#2563eb"
                elif key == "tiLeTruc":
                    val_str = f"{_fmt_num(row.get('tiLeTruc', 0))}%"
                    font_use = f_cell_b
                    text_color = "#dc2626" if is_low_ratio else "#0f172a"
                elif key == "tonPerNs":
                    val_str = _fmt_num(row.get("tonPerNs", 0))
                    font_use = f_cell_b
                    if is_high_ton:
                        cell_bg = "#ffedd5"
                        text_color = "#c2410c"
                elif key == "tonDuKien":
                    val_str = _fmt_num(row.get("tonDuKien", 0))
                    font_use = f_cell_b
                    text_color = "#7e22ce"
                    if not is_low_ratio:
                        cell_bg = "#faf5ff"
                elif key in ("ca1Ngay1", "ca1Ngay2"):
                    val_str = _fmt_num(row.get(key, 0))
                    font_use = f_cell_b
                    text_color = "#047857"
                else:
                    val_str = _fmt_num(row.get(key, 0))
                    text_color = "#0369a1" if _num_val(row.get(key, 0)) > 0 else "#64748b"

                if cell_bg:
                    draw.rectangle((cx + 1, ry0 + 1, cx + col_w - 1, ry1 - 1), fill=cell_bg)

                _draw_cell_text(draw, cell_box, val_str, font_use, text_color, align=align, pad_x=14 if align == "left" else 6)
                cx += col_w

            draw.line((sx0 + 1, ry1, sx1 - 1, ry1), fill="#f1f5f9", width=1)
            ry = ry1

        if summary_truncated:
            _draw_cell_text(
                draw,
                (sx0, ry, sx1, ry + SUM_ROW_H),
                f"… và {summary_truncated} Block khác (xem đầy đủ trên Dashboard Lịch Trực).",
                f_small,
                "#64748b",
                align="center",
            )

    y = sy1 + GAP

    # ── 4. BẢNG DANH SÁCH NHÂN SỰ NGHỈ (CA O) ───────────────────────────────
    if include_off:
        ox0, oy0, ox1, oy1 = PAD, y, W - PAD, y + OFF_CARD_H
        draw.rounded_rectangle((ox0, oy0, ox1, oy1), radius=12, fill="#ffffff", outline="#e2e8f0", width=1)

        # Warm amber header bar
        draw.rounded_rectangle((ox0 + 1, oy0 + 1, ox1 - 1, oy0 + OFF_TITLE_H), radius=11, fill="#fff7ed")
        draw.rectangle((ox0 + 1, oy0 + OFF_TITLE_H - 12, ox1 - 1, oy0 + OFF_TITLE_H), fill="#fff7ed")
        draw.line((ox0, oy0 + OFF_TITLE_H, ox1, oy0 + OFF_TITLE_H), fill="#fed7aa", width=1)

        off_title = f"DANH SÁCH NHÂN SỰ NGHỈ (CA O) - NGÀY {date0}"
        draw.text((ox0 + 18, oy0 + 12), off_title, font=f_title, fill="#9a3412")
        otw, _ = _text_size(draw, off_title, f_title)
        _draw_pill(
            draw,
            ox0 + 28 + otw,
            oy0 + 9,
            f"{len(off_staff)} nhân sự",
            f_badge,
            "#ffedd5",
            "#c2410c",
            border="#fdba74",
            pad_x=10,
            pad_y=3,
            radius=7,
        )

        # 9 cột (tổng = 1632px)
        off_cols = [
            ("stt", "STT", 60, "center"),
            ("code", "Mã NV", 118, "left"),
            ("name", "Họ và Tên", 242, "left"),
            ("mail", "Email / Account", 290, "left"),
            ("block", "Block", 232, "left"),
            ("doiTruong", "Đội Trưởng", 218, "left"),
            ("partner", "Đối Tác", 184, "left"),
            ("caTruc", "Ca Trực", 144, "center"),
            ("status", "Trạng Thái", 144, "center"),
        ]

        ohy0 = oy0 + OFF_TITLE_H
        ohy1 = ohy0 + OFF_HDR_H
        draw.rectangle((ox0 + 1, ohy0 + 1, ox1 - 1, ohy1), fill="#f8fafc")
        cx = ox0
        for _k, title, col_w, align in off_cols:
            _draw_cell_text(draw, (cx, ohy0, cx + col_w, ohy1), title, f_hdr, "#334155", align=align, pad_x=14 if align == "left" else 6)
            cx += col_w
        draw.line((ox0, ohy1, ox1, ohy1), fill="#e2e8f0", width=1)

        ry = ohy1
        if not shown_off:
            _draw_cell_text(
                draw,
                (ox0, ry, ox1, ry + OFF_ROW_H),
                f"Không có nhân sự nghỉ (Ca O) ngày {date0} trong phạm vi đang lọc.",
                f_cell,
                "#64748b",
                align="center",
            )
        else:
            for idx, st in enumerate(shown_off):
                ry0, ry1 = ry, ry + OFF_ROW_H
                rbg = "#ffffff" if idx % 2 == 0 else "#fcfdff"
                draw.rectangle((ox0 + 1, ry0, ox1 - 1, ry1), fill=rbg)

                cx = ox0
                for key, _title, col_w, align in off_cols:
                    cell_box = (cx, ry0, cx + col_w, ry1)
                    if key == "stt":
                        _draw_cell_text(draw, cell_box, str(idx + 1), f_cell, "#64748b", align="center")
                    elif key == "code":
                        _draw_cell_text(draw, cell_box, str(st.get("code") or "-"), f_cell_b, "#0f172a", align="left", pad_x=14)
                    elif key == "name":
                        _draw_cell_text(draw, cell_box, str(st.get("name") or "-"), f_cell_b, "#0f172a", align="left", pad_x=14)
                    elif key == "mail":
                        _draw_cell_text(draw, cell_box, str(st.get("mail") or "-"), f_cell, "#64748b", align="left", pad_x=14)
                    elif key == "block":
                        _draw_cell_text(draw, cell_box, str(st.get("block") or "-"), f_cell_b, "#0f172a", align="left", pad_x=14)
                    elif key == "doiTruong":
                        _draw_cell_text(draw, cell_box, str(st.get("doiTruong") or "-"), f_cell_b, "#0369a1", align="left", pad_x=14)
                    elif key == "partner":
                        _draw_cell_text(draw, cell_box, str(st.get("partner") or "-"), f_cell, "#475569", align="left", pad_x=14)
                    elif key == "caTruc":
                        lbl = "Ca O"
                        tw, th = _text_size(draw, lbl, f_badge)
                        pw = tw + 20
                        ph = th + 8
                        _draw_pill(
                            draw,
                            cx + (col_w - pw) // 2,
                            ry0 + (OFF_ROW_H - ph) // 2,
                            lbl,
                            f_badge,
                            "#fee2e2",
                            "#b91c1c",
                            border="#fecaca",
                            pad_x=10,
                            pad_y=4,
                            radius=8,
                        )
                    elif key == "status":
                        st_lbl = str(st.get("status") or "Active")
                        is_act = _norm_cmp(st_lbl) == "active"
                        tw, th = _text_size(draw, st_lbl, f_badge)
                        pw = tw + 20
                        ph = th + 8
                        _draw_pill(
                            draw,
                            cx + (col_w - pw) // 2,
                            ry0 + (OFF_ROW_H - ph) // 2,
                            st_lbl,
                            f_badge,
                            "#ecfdf5" if is_act else "#f1f5f9",
                            "#047857" if is_act else "#64748b",
                            border="#a7f3d0" if is_act else "#cbd5e1",
                            pad_x=10,
                            pad_y=4,
                            radius=8,
                        )
                    cx += col_w

                draw.line((ox0 + 1, ry1, ox1 - 1, ry1), fill="#f1f5f9", width=1)
                ry = ry1

            if off_truncated:
                _draw_cell_text(
                    draw,
                    (ox0, ry, ox1, ry + OFF_ROW_H),
                    f"… và {off_truncated} nhân sự nghỉ (Ca O) khác.",
                    f_small,
                    "#64748b",
                    align="center",
                )

    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    return buf.getvalue(), W, H


# ─────────────────────────────────────────────────────────────────────────────
#  XEM TRƯỚC & GỬI ẢNH BÁO CÁO LÊN NHÓM ZALO (THỦ CÔNG + TỰ ĐỘNG SAU UPDATE)
# ─────────────────────────────────────────────────────────────────────────────
def generate_preview(
    cfg_override: dict[str, Any] | None = None,
    *,
    date_str: str | None = None,
    force: bool = False,
) -> dict[str, Any]:
    report = build_filtered_report(cfg_override=cfg_override, date_str=date_str, force=force)
    png_bytes, width, height = render_bc_ton_realtime_image(report)
    caption, mentions = build_zalo_caption(report)
    b64 = base64.b64encode(png_bytes).decode("ascii")
    return {
        "imageDataUrl": f"data:image/png;base64,{b64}",
        "width": width,
        "height": height,
        "bytes": len(png_bytes),
        "caption": caption,
        "mentions": mentions,
        "hasAtAll": any(str(m.get("uid")) == "-1" for m in mentions),
        "updatedAt": report["updatedAt"],
        "date0": report["date0"],
        "branch": report["branch"],
        "scopeLabel": report["scopeLabel"],
        "blockLabel": report["blockLabel"],
        "summary": {
            "ca1Total": report["ca1Total"],
            "activeTotal": report["activeTotal"],
            "tonTkTotal": report["tonTkTotal"],
            "tonBtTotal": report["tonBtTotal"],
            "tonTotal": report["tonTotal"],
            "offTotal": report["offTotal"],
            "blockCount": len(report["summaryTable"]),
        },
        "config": report["config"],
    }


def send_bc_ton_realtime(
    *,
    trigger: str = "bc_realtime_manual",
    cfg_override: dict[str, Any] | None = None,
    date_str: str | None = None,
    force: bool = False,
    updated_at: str | None = None,
) -> tuple[int, dict[str, Any]]:
    """Render ảnh báo cáo Lịch Trực và gửi kèm @All + thời gian cập nhật lên nhóm Zalo."""
    if not _send_lock.acquire(blocking=False):
        return 409, {"ok": False, "error": "Đang gửi BC Tồn RealTime, vui lòng đợi hoàn tất."}

    try:
        if _sidecar_caller is None:
            return 503, {"ok": False, "error": "Sidecar Zalo chưa sẵn sàng."}

        report = build_filtered_report(
            cfg_override=cfg_override,
            date_str=date_str,
            force=force,
            updated_at=updated_at,
        )
        cfg = report["config"]
        png_bytes, width, height = render_bc_ton_realtime_image(report)
        caption, mentions = build_zalo_caption(report)
        b64 = base64.b64encode(png_bytes).decode("ascii")

        stamp = datetime.now(VN_TZ).strftime("%Y%m%d_%H%M%S")
        payload = {
            "groupId": cfg.get("group_id") or "",
            "groupName": cfg.get("group_name") or DEFAULT_GROUP_NAME,
            "msg": caption,
            "mentions": mentions,
            "imageBase64": b64,
            "filename": f"bc_ton_realtime_{report['branch']}_{stamp}.png",
            "width": width,
            "height": height,
            "trigger": trigger,
            "mailType": "bc_ton_realtime",
            "ruleName": f"BC Tồn RealTime ({report['scopeLabel']})",
            "caseCount": int(report.get("tonTotal") or 0),
            "dryRun": False,
        }

        status_code, send_res = _sidecar_caller("POST", "/internal/send-image", payload, 90.0)
        now_iso = datetime.now(VN_TZ).isoformat()
        if status_code == 200 and isinstance(send_res, dict) and send_res.get("ok"):
            resolved_group = send_res.get("groupName") or cfg.get("group_name") or ""
            _last_send_meta.update({
                "last_sent_at": send_res.get("sentAt") or now_iso,
                "last_trigger": trigger,
                "last_status": "sent",
                "last_group_name": resolved_group,
                "last_error": "",
                "last_updated_at": report["updatedAt"],
            })
            return 200, {
                "ok": True,
                "sent": 1,
                "sentAt": _last_send_meta["last_sent_at"],
                "groupId": send_res.get("groupId") or cfg.get("group_id") or "",
                "groupName": resolved_group,
                "hasAtAll": bool(cfg.get("tag_all", True)),
                "updatedAt": report["updatedAt"],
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
            "last_updated_at": report["updatedAt"],
        })
        return status_code if status_code >= 400 else 502, {
            "ok": False,
            "sent": 0,
            "error": err_msg,
        }
    except Exception as exc:
        log.exception("Lỗi gửi BC Tồn RealTime lên Zalo: %s", exc)
        _last_send_meta.update({
            "last_sent_at": datetime.now(VN_TZ).isoformat(),
            "last_trigger": trigger,
            "last_status": "error",
            "last_error": str(exc),
        })
        return 500, {"ok": False, "error": f"Gửi BC Tồn RealTime thất bại: {exc}"}
    finally:
        _send_lock.release()


def trigger_after_lich_truc_update(branch: str, updated_at: str | None = None) -> None:
    """
    Hook chạy nền ngay sau khi chu kỳ Update tự động Lịch Trực hoàn tất.
    Chỉ gửi khi cấu hình BC Tồn RealTime đang bật (`enabled=True`), `send_on_import=True`,
    đúng chi nhánh và server cho phép `ZALO_LIVE_SEND=true`.
    """
    cfg = load_config()
    if not cfg.get("enabled") or not cfg.get("send_on_import", True):
        return
    if _norm_cmp(cfg.get("branch")) != _norm_cmp(branch):
        return
    live_allowed = (os.getenv("ZALO_LIVE_SEND") or "false").strip().lower() in ("1", "true", "yes")
    if not live_allowed:
        _last_send_meta.update({
            "last_trigger": "bc_realtime_auto",
            "last_status": "skipped",
            "last_error": "Bỏ qua tự gửi vì ZALO_LIVE_SEND=false.",
            "last_updated_at": updated_at or "",
        })
        return

    def _bg():
        code, res = send_bc_ton_realtime(
            trigger="bc_realtime_auto",
            force=True,
            updated_at=updated_at,
        )
        if code == 200 and res.get("ok"):
            log.info(
                "✅ Đã tự động gửi ảnh BC Tồn RealTime lên nhóm '%s' (cập nhật %s)",
                res.get("groupName"),
                res.get("updatedAt"),
            )
        else:
            log.warning(
                "⚠️ Tự động gửi BC Tồn RealTime thất bại (HTTP %s): %s",
                code,
                res.get("error"),
            )

    threading.Thread(target=_bg, daemon=True, name="bc-ton-realtime-zalo-auto").start()


# ─────────────────────────────────────────────────────────────────────────────
#  SCHEDULER GỬI THEO MỐC GIỜ CỐ ĐỊNH TRONG NGÀY (VD: 08:00, 13:35, 17:00)
# ─────────────────────────────────────────────────────────────────────────────
_sched_lock = threading.Lock()
_sched_started = False


def _get_sched_state_path() -> str:
    return os.path.join(_get_runtime_dir(), "bc-ton-realtime-state.json")


def _load_sched_state() -> dict[str, Any]:
    path = _get_sched_state_path()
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
        _atomic_write_json(_get_sched_state_path(), state)
    except Exception as exc:
        log.warning("Không lưu được bc-ton-realtime-state.json: %s", exc)


def compute_next_schedule_run(cfg: dict[str, Any] | None = None, now: datetime | None = None) -> tuple[str | None, str]:
    c = cfg or load_config()
    if not c.get("enabled"):
        return None, ""
    if c.get("daily_enabled") and c.get("daily_times"):
        cur = now or datetime.now(VN_TZ)
        candidates: list[datetime] = []
        for t_str in c.get("daily_times") or []:
            try:
                hh, mm = [int(p) for p in str(t_str).split(":", 1)]
            except Exception:
                continue
            cand = cur.replace(hour=hh, minute=mm, second=0, microsecond=0)
            if cand <= cur:
                cand = cand + timedelta(days=1)
            candidates.append(cand)
        if candidates:
            nxt = min(candidates)
            return nxt.strftime("%d/%m/%Y %H:%M"), f"Mốc {nxt.strftime('%H:%M')}"
    if c.get("send_on_import"):
        return None, "Tự gửi sau mỗi lần đổ Tồn"
    return None, ""


def _scheduler_loop() -> None:
    log.info("Khởi động scheduler BC Tồn RealTime theo mốc giờ cố định.")
    while True:
        try:
            cfg = load_config()
            if cfg.get("enabled") and cfg.get("daily_enabled") and cfg.get("daily_times"):
                now = datetime.now(VN_TZ)
                today_key = now.strftime("%Y-%m-%d")
                hm = now.strftime("%H:%M")
                if hm in (cfg.get("daily_times") or []):
                    slot_key = f"{today_key} {hm}"
                    state = _load_sched_state()
                    sent_slots = state.get("sent_slots")
                    if not isinstance(sent_slots, dict):
                        sent_slots = {}
                    if slot_key not in sent_slots:
                        live_allowed = (os.getenv("ZALO_LIVE_SEND") or "false").strip().lower() in ("1", "true", "yes")
                        if live_allowed:
                            code, res = send_bc_ton_realtime(trigger=f"daily_{hm}", force=True)
                            sent_slots = {k: v for k, v in sent_slots.items() if str(k).startswith(today_key)}
                            sent_slots[slot_key] = {
                                "at": now.isoformat(),
                                "status": "sent" if (code == 200 and res.get("ok")) else "error",
                                "error": "" if (code == 200 and res.get("ok")) else str(res.get("error") or ""),
                            }
                            _save_sched_state({"sent_slots": sent_slots})
                        else:
                            _last_send_meta.update({
                                "last_trigger": f"daily_{hm}",
                                "last_status": "skipped",
                                "last_error": "Bỏ qua gửi theo lịch vì ZALO_LIVE_SEND=false.",
                            })
        except Exception as exc:
            log.warning("Lỗi vòng lặp scheduler BC Tồn RealTime: %s", exc)
        time.sleep(20)


def maybe_autostart_scheduler() -> None:
    global _sched_started
    with _sched_lock:
        if _sched_started:
            return
        _sched_started = True
        threading.Thread(target=_scheduler_loop, daemon=True, name="bc-ton-realtime-zalo-sched").start()

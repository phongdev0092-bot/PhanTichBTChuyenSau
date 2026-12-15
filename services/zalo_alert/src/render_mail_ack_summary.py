"""
render_mail_ack_summary.py — Render ảnh PNG tổng hợp tình trạng xác nhận (Like) Mail Nhắc trong ngày.

Đọc JSON từ stdin (UTF-8 raw bytes):
{
  "dateLabel": "10/12/2026",
  "timeLabel": "16:00",
  "groupName": "Nhắc Mail To PhongNH5",
  "ackUserName": "Phong Nguyễn",
  "total": 8,
  "ackedCount": 5,
  "unackedCount": 3,
  "unackedItems": [
    { "sentTime": "14:15", "roleTag": "CC", "subject": "...", "sender": "..." }
  ],
  "ackedItems": [
    { "sentTime": "10:12", "ackedTime": "10:15", "roleTag": "TO", "subject": "...", "sender": "..." }
  ]
}

Trả JSON ra stdout (UTF-8 raw bytes):
{ "ok": true, "width": 1160, "height": ..., "imageBase64": "..." }
"""

from __future__ import annotations

import base64
import io
import json
import os
import sys
import unicodedata
from typing import Any

from PIL import Image, ImageDraw, ImageFont


def _nfc(val: Any) -> str:
    return unicodedata.normalize("NFC", str(val or "")).strip()


def _load_font(size: int, weight: str = "regular") -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    candidates_map = {
        "bold": ["segoeuib.ttf", "arialbd.ttf", "tahomabd.ttf", "DejaVuSans-Bold.ttf"],
        "semibold": ["seguisb.ttf", "segoeuib.ttf", "arialbd.ttf", "DejaVuSans-Bold.ttf"],
        "italic": ["segoeuii.ttf", "ariali.ttf", "DejaVuSans-Oblique.ttf"],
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


def _truncate_px(
    draw: ImageDraw.ImageDraw,
    text: str,
    font: ImageFont.FreeTypeFont | ImageFont.ImageFont,
    max_w: float,
) -> str:
    s = _nfc(text)
    if not s:
        return "—"
    if draw.textlength(s, font=font) <= max_w:
        return s
    ell = "..."
    lo, hi = 0, len(s)
    while lo < hi:
        mid = (lo + hi + 1) // 2
        if draw.textlength(s[:mid] + ell, font=font) <= max_w:
            lo = mid
        else:
            hi = mid - 1
    return s[:lo].rstrip() + ell


def render_ack_summary_png(payload: dict[str, Any]) -> tuple[bytes, int, int]:
    W = 1160
    PAD = 28
    INNER_W = W - 2 * PAD

    date_label = _nfc(payload.get("dateLabel") or "")
    time_label = _nfc(payload.get("timeLabel") or "")
    group_name = _nfc(payload.get("groupName") or "Nhắc Mail To PhongNH5")
    ack_user = _nfc(payload.get("ackUserName") or "Phong Nguyễn")
    total = int(payload.get("total") or 0)
    acked_cnt = int(payload.get("ackedCount") or 0)
    unacked_cnt = int(payload.get("unackedCount") or 0)

    unacked_items = list(payload.get("unackedItems") or [])
    acked_items = list(payload.get("ackedItems") or [])

    shown_unacked = unacked_items[:15]
    more_unacked = max(0, len(unacked_items) - len(shown_unacked))
    shown_acked = acked_items[:10]
    more_acked = max(0, len(acked_items) - len(shown_acked))

    f_title = _load_font(24, "bold")
    f_sub = _load_font(15, "regular")
    f_kpi_lbl = _load_font(14, "bold")
    f_kpi_val = _load_font(34, "bold")
    f_sec = _load_font(17, "bold")
    f_th = _load_font(14, "bold")
    f_td = _load_font(15, "regular")
    f_td_b = _load_font(15, "bold")
    f_note = _load_font(14, "italic")

    header_h = 88
    kpi_h = 96
    row_h = 38
    th_h = 38
    sec_h = 34

    unacked_block_h = sec_h + (th_h + len(shown_unacked) * row_h + (28 if more_unacked else 0) if shown_unacked else 48)
    acked_block_h = sec_h + (th_h + len(shown_acked) * row_h + (28 if more_acked else 0) if shown_acked else 44)
    footer_h = 36

    total_h = (
        PAD
        + header_h
        + 16
        + kpi_h
        + 18
        + unacked_block_h
        + 18
        + acked_block_h
        + 14
        + footer_h
        + PAD
    )

    img = Image.new("RGB", (W, total_h), "#F8FAFC")
    draw = ImageDraw.Draw(img)

    y = PAD
    # 1. Header Banner
    banner_fill = "#991B1B" if unacked_cnt > 0 else "#065F46"
    draw.rounded_rectangle([PAD, y, W - PAD, y + header_h], radius=16, fill=banner_fill)
    draw.text(
        (PAD + 22, y + 16),
        f"TỔNG HỢP XÁC NHẬN MAIL NHẮC — {date_label} ({time_label})",
        font=f_title,
        fill="#FFFFFF",
    )
    draw.text(
        (PAD + 22, y + 52),
        f"Nhóm: {group_name}  ·  Người xác nhận (Like): {ack_user}  ·  Tổng hợp định kỳ 60 phút",
        font=f_sub,
        fill="#E2E8F0",
    )
    y += header_h + 16

    # 2. 3 KPI Cards
    gap = 16
    card_w = (INNER_W - 2 * gap) // 3
    pct_done = round(acked_cnt * 100.0 / total, 1) if total > 0 else 100.0
    cards = [
        ("TỔNG MAIL NHẮC HÔM NAY", f"{total}", "#1D4ED8", "#EFF6FF", "#BFDBFE"),
        (f"ĐÃ LIKE / ĐÃ NHẬN ({pct_done}%)", f"{acked_cnt}", "#047857", "#ECFDF5", "#A7F3D0"),
        ("CHƯA LIKE / CHƯA NHẬN", f"{unacked_cnt}", "#B91C1C" if unacked_cnt > 0 else "#475569", "#FEF2F2" if unacked_cnt > 0 else "#F1F5F9", "#FECACA" if unacked_cnt > 0 else "#CBD5E1"),
    ]
    for i, (lbl, val, fg, bg, bd) in enumerate(cards):
        x0 = PAD + i * (card_w + gap)
        x1 = x0 + card_w
        draw.rounded_rectangle([x0, y, x1, y + kpi_h], radius=12, fill=bg, outline=bd, width=2)
        draw.text((x0 + 18, y + 14), lbl, font=f_kpi_lbl, fill=fg)
        draw.text((x0 + 18, y + 44), val, font=f_kpi_val, fill=fg)
    y += kpi_h + 18

    # 3. Bảng CHƯA LIKE
    draw.text(
        (PAD + 4, y + 4),
        f"DANH SÁCH MAIL CHƯA LIKE — CHƯA NHẬN THÔNG TIN ({unacked_cnt})",
        font=f_sec,
        fill="#B91C1C",
    )
    y += sec_h

    if not shown_unacked:
        draw.rounded_rectangle([PAD, y, W - PAD, y + 48], radius=10, fill="#ECFDF5", outline="#6EE7B7", width=1)
        draw.text(
            (PAD + 18, y + 24),
            "Tất cả email nhắc hôm nay đều đã được Like xác nhận!",
            font=f_td_b,
            fill="#065F46",
            anchor="lm",
        )
        y += 48
    else:
        u_cols = [
            ("STT", 54, "center"),
            ("Giờ gửi", 88, "center"),
            ("Loại", 130, "center"),
            ("Tiêu đề Mail", 560, "left"),
            ("Người gửi", INNER_W - 832, "left"),
        ]
        draw.rectangle([PAD, y, W - PAD, y + th_h], fill="#B91C1C")
        cx = PAD
        for title, cw, align in u_cols:
            tx = cx + 10 if align == "left" else cx + cw // 2
            anchor = "lm" if align == "left" else "mm"
            draw.text((tx, y + th_h // 2), title, font=f_th, fill="#FFFFFF", anchor=anchor)
            cx += cw
        y += th_h

        for idx, it in enumerate(shown_unacked):
            bg = "#FFF1F2" if idx % 2 == 0 else "#FFFFFF"
            draw.rectangle([PAD, y, W - PAD, y + row_h], fill=bg, outline="#FECDD3", width=1)
            vals = [
                str(idx + 1),
                _nfc(it.get("sentTime") or "--:--"),
                _nfc(it.get("roleTag") or "TO"),
                _nfc(it.get("subject") or "(Không có tiêu đề)"),
                _nfc(it.get("sender") or ""),
            ]
            cx = PAD
            for col_i, ((_, cw, align), val) in enumerate(zip(u_cols, vals)):
                tx = cx + 10 if align == "left" else cx + cw // 2
                anchor = "lm" if align == "left" else "mm"
                font_use = f_td_b if col_i == 3 else f_td
                fill_c = "#9F1239" if col_i in (2, 3) else "#334155"
                txt = _truncate_px(draw, val, font_use, cw - 18)
                draw.text((tx, y + row_h // 2), txt, font=font_use, fill=fill_c, anchor=anchor)
                cx += cw
            y += row_h

        if more_unacked:
            draw.text(
                (PAD + 8, y + 6),
                f"... và còn {more_unacked} email chưa like khác trong ngày.",
                font=f_note,
                fill="#9F1239",
            )
            y += 28

    y += 18

    # 4. Bảng ĐÃ LIKE
    draw.text(
        (PAD + 4, y + 4),
        f"DANH SÁCH MAIL ĐÃ LIKE — ĐÃ NHẬN THÔNG TIN ({acked_cnt})",
        font=f_sec,
        fill="#047857",
    )
    y += sec_h

    if not shown_acked:
        draw.rounded_rectangle([PAD, y, W - PAD, y + 44], radius=10, fill="#F1F5F9", outline="#CBD5E1", width=1)
        draw.text(
            (PAD + 18, y + 22),
            "Chưa có email nào được bấm Like trong ngày hôm nay.",
            font=f_td,
            fill="#64748B",
            anchor="lm",
        )
        y += 44
    else:
        a_cols = [
            ("STT", 54, "center"),
            ("Giờ gửi", 88, "center"),
            ("Giờ like", 94, "center"),
            ("Tiêu đề Mail", 596, "left"),
            ("Người gửi", INNER_W - 832, "left"),
        ]
        draw.rectangle([PAD, y, W - PAD, y + th_h], fill="#047857")
        cx = PAD
        for title, cw, align in a_cols:
            tx = cx + 10 if align == "left" else cx + cw // 2
            anchor = "lm" if align == "left" else "mm"
            draw.text((tx, y + th_h // 2), title, font=f_th, fill="#FFFFFF", anchor=anchor)
            cx += cw
        y += th_h

        for idx, it in enumerate(shown_acked):
            bg = "#ECFDF5" if idx % 2 == 0 else "#FFFFFF"
            draw.rectangle([PAD, y, W - PAD, y + row_h], fill=bg, outline="#D1FAE5", width=1)
            vals = [
                str(idx + 1),
                _nfc(it.get("sentTime") or "--:--"),
                _nfc(it.get("ackedTime") or "--:--"),
                _nfc(it.get("subject") or "(Không có tiêu đề)"),
                _nfc(it.get("sender") or ""),
            ]
            cx = PAD
            for col_i, ((_, cw, align), val) in enumerate(zip(a_cols, vals)):
                tx = cx + 10 if align == "left" else cx + cw // 2
                anchor = "lm" if align == "left" else "mm"
                font_use = f_td_b if col_i == 2 else f_td
                fill_c = "#047857" if col_i == 2 else "#1E293B"
                txt = _truncate_px(draw, val, font_use, cw - 18)
                draw.text((tx, y + row_h // 2), txt, font=font_use, fill=fill_c, anchor=anchor)
                cx += cw
            y += row_h

        if more_acked:
            draw.text(
                (PAD + 8, y + 6),
                f"... và {more_acked} email đã like trước đó trong ngày.",
                font=f_note,
                fill="#047857",
            )
            y += 28

    y += 14
    draw.text(
        (PAD + 4, y + 10),
        f"Hướng dẫn: Thả cảm xúc Like (👍) vào ảnh mail của Tổng Quản Team Phong để đánh dấu đã nhận thông tin.",
        font=f_note,
        fill="#475569",
    )

    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    return buf.getvalue(), W, total_h


def main() -> None:
    try:
        raw = sys.stdin.buffer.read().decode("utf-8", errors="replace")
        payload = json.loads(raw) if raw.strip() else {}
        png_bytes, w, h = render_ack_summary_png(payload)
        out = {
            "ok": True,
            "width": w,
            "height": h,
            "imageBase64": base64.b64encode(png_bytes).decode("ascii"),
        }
        sys.stdout.buffer.write(json.dumps(out, ensure_ascii=False).encode("utf-8"))
        sys.stdout.buffer.flush()
    except Exception as exc:
        sys.stdout.buffer.write(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False).encode("utf-8"))
        sys.stdout.buffer.flush()
        sys.exit(1)


if __name__ == "__main__":
    main()

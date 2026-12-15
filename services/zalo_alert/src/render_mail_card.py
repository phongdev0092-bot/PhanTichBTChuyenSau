"""
render_mail_card.py — Render nội dung email Nhắc Mail To thành 1 ảnh thẻ PNG gọn đẹp cho Zalo.

Đọc JSON từ stdin:
{
  "roleTag": "CC",
  "sender": "ftel.fli.ticket <ftel.fli.ticket@fpt.com>",
  "subject": "#HT10122600246_...",
  "timeStr": "10:38 10/12/2026",
  "bodyText": "...",
  "attachments": ["file.xlsx"],
  "maxLines": 24
}

Trả JSON ra stdout:
{
  "ok": true,
  "width": 960,
  "height": 640,
  "imageBase64": "..."
}
"""

from __future__ import annotations

import base64
import io
import json
import os
import re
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


def _wrap_text(
    draw: ImageDraw.ImageDraw,
    text: str,
    font: ImageFont.FreeTypeFont | ImageFont.ImageFont,
    max_width: float,
) -> list[str]:
    """Ngắt dòng theo đúng độ rộng pixel thực tế, giữ nguyên tiếng Việt có dấu."""
    text = text.strip()
    if not text:
        return []
    words = text.split(" ")
    lines: list[str] = []
    cur = ""
    for w in words:
        if not w:
            continue
        candidate = f"{cur} {w}".strip() if cur else w
        if draw.textlength(candidate, font=font) <= max_width:
            cur = candidate
            continue
        if cur:
            lines.append(cur)
            cur = ""
        # Nếu 1 từ đơn quá dài (URL / mã ticket dài), cắt theo ký tự
        if draw.textlength(w, font=font) <= max_width:
            cur = w
        else:
            chunk = ""
            for ch in w:
                if draw.textlength(chunk + ch, font=font) <= max_width:
                    chunk += ch
                else:
                    if chunk:
                        lines.append(chunk)
                    chunk = ch
            cur = chunk
    if cur:
        lines.append(cur)
    return lines


_RE_RULE_LINE = re.compile(r"^[\s_\-–—=*~·]{4,}$")
_RE_OUTLOOK_FOOTER = re.compile(r"^(tải|get)\s+outlook\s+for\s+(ios|android)", re.IGNORECASE)
_RE_SECTION_HDR = re.compile(
    r"^(thông tin\b|hệ thống\b|nội dung\b|chi tiết\b|ghi chú\b|trạng thái\b|kết quả\b)",
    re.IGNORECASE,
)


def _compact_body_lines(raw_body: str) -> list[tuple[str, str]]:
    """
    Làm gọn nội dung email thành danh sách `(kind, text)` với kind ∈ {'section', 'sep', 'text'}:
    - Bỏ dòng kẻ dài `________`, gom nhiều dòng trống thành 1 nhịp thở.
    - Bỏ câu quảng cáo chữ ký Outlook mobile.
    - Bỏ các dòng rác không có thông tin (`Đánh giá / 5`, `Góp ý`, `Ghi chú` đứng trơ một mình).
    """
    raw = _nfc(raw_body).replace("\r\n", "\n").replace("\r", "\n")
    if not raw:
        return [("text", "(Email không có nội dung văn bản)")]

    out: list[tuple[str, str]] = []
    prev_sep = False
    empty_skip = {"đánh giá / 5", "góp ý", "ghi chú", "lý do không active được cloud"}

    for line in raw.split("\n"):
        s = re.sub(r"[ \t]+", " ", line).strip()
        if not s:
            if out and not prev_sep:
                out.append(("sep", ""))
                prev_sep = True
            continue
        if _RE_RULE_LINE.match(s):
            if out and not prev_sep:
                out.append(("sep", ""))
                prev_sep = True
            continue
        if _RE_OUTLOOK_FOOTER.match(s):
            continue
        if s.lower() in empty_skip:
            continue

        prev_sep = False
        if len(s) <= 46 and ":" not in s and _RE_SECTION_HDR.match(s):
            out.append(("section", s))
        else:
            out.append(("text", s))

    while out and out[-1][0] == "sep":
        out.pop()
    if not out:
        return [("text", "(Email không có nội dung văn bản)")]
    return out


def render_mail_card_png(payload: dict[str, Any]) -> tuple[bytes, int, int]:
    W = 960
    PAD = 24
    INNER_W = W - 2 * PAD
    CONTENT_PAD_X = 24
    TEXT_MAX_W = INNER_W - 2 * CONTENT_PAD_X

    role_tag = _nfc(payload.get("roleTag") or "TO") or "TO"
    sender = _nfc(payload.get("sender") or "(Không rõ người gửi)")
    subject = _nfc(payload.get("subject") or "(Không có tiêu đề)")
    time_str = _nfc(payload.get("timeStr") or "")
    body_text = str(payload.get("bodyText") or "")
    attachments = [
        _nfc(a) for a in (payload.get("attachments") or []) if _nfc(a)
    ]
    max_lines = max(8, min(36, int(payload.get("maxLines") or 22)))

    f_badge = _load_font(15, "bold")
    f_time = _load_font(15, "regular")
    f_subj = _load_font(22, "bold")
    f_meta_lbl = _load_font(15, "bold")
    f_meta_val = _load_font(15, "regular")
    f_sec = _load_font(17, "bold")
    f_body = _load_font(17, "regular")
    f_more = _load_font(15, "italic")

    # Màu header theo loại khớp (TO = xanh ngọc, CC = cam, TIÊU ĐỀ = xanh dương)
    upper_role = role_tag.upper()
    if upper_role.startswith("TIÊU ĐỀ"):
        hdr_bg = "#1D4ED8"
        badge_bg = "#1E40AF"
        accent = "#2563EB"
    elif upper_role.startswith("CC"):
        hdr_bg = "#C2410C"
        badge_bg = "#9A3412"
        accent = "#EA580C"
    else:
        hdr_bg = "#0F766E"
        badge_bg = "#115E59"
        accent = "#0D9488"

    # Tạo canvas nháp để đo chữ chính xác
    dummy = Image.new("RGB", (W, 100), "#FFFFFF")
    dd = ImageDraw.Draw(dummy)

    subj_lines = _wrap_text(dd, subject, f_subj, TEXT_MAX_W)[:3]
    if not subj_lines:
        subj_lines = ["(Không có tiêu đề)"]

    sender_lines = _wrap_text(dd, f"Người gửi: {sender}", f_meta_val, TEXT_MAX_W)[:2]
    att_lines: list[str] = []
    if attachments:
        shown = ", ".join(attachments[:4])
        extra = f" (+{len(attachments) - 4} tệp)" if len(attachments) > 4 else ""
        att_lines = _wrap_text(dd, f"Đính kèm ({len(attachments)}): {shown}{extra}", f_meta_val, TEXT_MAX_W)[:2]

    # Xử lý và wrap nội dung thân mail gọn trong tối đa max_lines dòng
    compact_items = _compact_body_lines(body_text)
    rendered_blocks: list[tuple[str, str]] = []
    line_count = 0
    truncated = False

    for kind, txt in compact_items:
        if kind == "sep":
            if rendered_blocks and rendered_blocks[-1][0] != "sep":
                rendered_blocks.append(("sep", ""))
            continue

        font_use = f_sec if kind == "section" else f_body
        wrapped = _wrap_text(dd, txt, font_use, TEXT_MAX_W)
        for wl in wrapped:
            if line_count >= max_lines:
                truncated = True
                break
            rendered_blocks.append((kind, wl))
            line_count += 1
        if truncated:
            break

    while rendered_blocks and rendered_blocks[-1][0] == "sep":
        rendered_blocks.pop()

    # Tính toán chiều cao từng khối
    hdr_top_row_h = 34
    subj_line_h = 30
    header_h = 18 + hdr_top_row_h + 10 + len(subj_lines) * subj_line_h + 18

    meta_line_h = 24
    meta_h = 14 + len(sender_lines) * meta_line_h + (len(att_lines) * meta_line_h + 4 if att_lines else 0) + 14

    body_h = 18
    for kind, _ in rendered_blocks:
        if kind == "sep":
            body_h += 12
        elif kind == "section":
            body_h += 30
        else:
            body_h += 26
    if truncated:
        body_h += 30
    body_h += 18

    total_h = PAD + header_h + meta_h + body_h + PAD
    total_h = max(260, min(1350, total_h))

    img = Image.new("RGB", (W, total_h), "#E2E8F0")
    draw = ImageDraw.Draw(img)

    # Khung thẻ bo góc trắng
    card_x0, card_y0 = PAD, PAD
    card_x1, card_y1 = W - PAD, total_h - PAD
    draw.rounded_rectangle(
        [card_x0, card_y0, card_x1, card_y1],
        radius=16,
        fill="#FFFFFF",
        outline="#CBD5E1",
        width=2,
    )

    # 1. Header banner (bo 2 góc trên)
    draw.rounded_rectangle(
        [card_x0, card_y0, card_x1, card_y0 + header_h],
        radius=16,
        fill=hdr_bg,
    )
    draw.rectangle(
        [card_x0, card_y0 + header_h - 16, card_x1, card_y0 + header_h],
        fill=hdr_bg,
    )

    # Badge vai trò (góc trái) & Thời gian (góc phải)
    badge_text = f"NHẮC MAIL MỚI — {role_tag}"
    bw = int(dd.textlength(badge_text, font=f_badge)) + 24
    bx0 = card_x0 + CONTENT_PAD_X
    by0 = card_y0 + 16
    draw.rounded_rectangle([bx0, by0, bx0 + bw, by0 + 28], radius=14, fill=badge_bg)
    draw.text((bx0 + 12, by0 + 14), badge_text, font=f_badge, fill="#FFFFFF", anchor="lm")

    if time_str:
        draw.text(
            (card_x1 - CONTENT_PAD_X, by0 + 14),
            time_str,
            font=f_time,
            fill="#E0F2FE",
            anchor="rm",
        )

    # Tiêu đề mail
    sy = by0 + hdr_top_row_h + 10
    for sl in subj_lines:
        draw.text((card_x0 + CONTENT_PAD_X, sy), sl, font=f_subj, fill="#FFFFFF")
        sy += subj_line_h

    # 2. Meta strip (Người gửi + Đính kèm)
    my = card_y0 + header_h
    draw.rectangle([card_x0 + 2, my, card_x1 - 2, my + meta_h], fill="#F8FAFC")
    draw.line([(card_x0 + 2, my + meta_h), (card_x1 - 2, my + meta_h)], fill="#E2E8F0", width=1)

    ty = my + 14
    for idx, sl in enumerate(sender_lines):
        if idx == 0 and sl.startswith("Người gửi: "):
            lbl = "Người gửi: "
            lbl_w = draw.textlength(lbl, font=f_meta_lbl)
            draw.text((card_x0 + CONTENT_PAD_X, ty), lbl, font=f_meta_lbl, fill="#334155")
            draw.text((card_x0 + CONTENT_PAD_X + lbl_w, ty), sl[len(lbl):], font=f_meta_val, fill="#0F172A")
        else:
            draw.text((card_x0 + CONTENT_PAD_X, ty), sl, font=f_meta_val, fill="#0F172A")
        ty += meta_line_h

    if att_lines:
        ty += 4
        for idx, al in enumerate(att_lines):
            draw.text((card_x0 + CONTENT_PAD_X, ty), al, font=f_meta_lbl if idx == 0 else f_meta_val, fill="#0369A1")
            ty += meta_line_h

    # 3. Body content
    by = my + meta_h + 18
    for kind, txt in rendered_blocks:
        if by > card_y1 - 36:
            truncated = True
            break
        if kind == "sep":
            draw.line(
                [(card_x0 + CONTENT_PAD_X, by + 5), (card_x1 - CONTENT_PAD_X, by + 5)],
                fill="#E2E8F0",
                width=1,
            )
            by += 12
        elif kind == "section":
            # Thanh dọc nhỏ màu accent bên trái tiêu đề mục
            draw.rectangle(
                [card_x0 + CONTENT_PAD_X, by + 3, card_x0 + CONTENT_PAD_X + 4, by + 23],
                fill=accent,
            )
            draw.text((card_x0 + CONTENT_PAD_X + 12, by + 1), txt, font=f_sec, fill="#0F172A")
            by += 30
        else:
            draw.text((card_x0 + CONTENT_PAD_X, by), txt, font=f_body, fill="#1E293B")
            by += 26

    if truncated and by <= card_y1 - 18:
        draw.text(
            (card_x0 + CONTENT_PAD_X, by + 4),
            "... (Nội dung dài đã được rút gọn — xem đầy đủ trong Outlook)",
            font=f_more,
            fill="#64748B",
        )

    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    return buf.getvalue(), W, total_h


def main() -> None:
    try:
        raw = sys.stdin.buffer.read().decode("utf-8", errors="replace")
        payload = json.loads(raw) if raw.strip() else {}
        png_bytes, w, h = render_mail_card_png(payload)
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

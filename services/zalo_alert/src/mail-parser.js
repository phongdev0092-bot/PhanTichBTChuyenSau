import * as cheerio from "cheerio";

/**
 * Chuẩn hóa khoảng trắng trong chuỗi.
 */
function cleanText(str) {
    return (str || "").replace(/\s+/g, " ").trim();
}

/**
 * Bóc tách nội dung email [SOC - SR] (VD: "[SOC - SR] SGH955712 Lần 6 - Hỗ trợ kỹ thuật").
 * Phân loại mức độ theo số lần:
 *   <= 2: Bình Thường
 *   > 2 && <= 4: Cao
 *   > 4: Khẩn cấp
 */
export function parseSocSrEmail({ subject = "", html = "", text = "" }) {
    let plain = text;
    if (!plain && html) {
        const $ = cheerio.load(html);
        plain = $.text();
    }

    const subjMatch = subject.match(/\[SOC\s*-\s*SR\]\s*([A-Z0-9_-]+)\s+Lần\s+(\d+)\s*(?:-\s*(.+))?/i);
    const contract = subjMatch ? subjMatch[1].trim() : "";
    const count = subjMatch ? Number(subjMatch[2]) : 1;
    const requestType = subjMatch && subjMatch[3] ? cleanText(subjMatch[3]) : "Hỗ trợ kỹ thuật";

    let level = "BÌNH THƯỜNG";
    if (count > 4) {
        level = "KHẨN CẤP";
    } else if (count > 2) {
        level = "CAO";
    }

    const deadlineMatch = plain.match(/xử lý yêu cầu[^,\n]*?(?:\(([^)]+)\))?,\s*(trước\s+[^\n.]+)/i);
    const duration = deadlineMatch && deadlineMatch[1] ? cleanText(deadlineMatch[1]) : "";
    const deadline = deadlineMatch && deadlineMatch[2] ? cleanText(deadlineMatch[2]) : "";

    const ticketMatch = plain.match(/Mã SR\/Ticket[:\s]+([A-Z0-9_-]+)/i);
    const ticket = ticketMatch ? ticketMatch[1].trim() : "";

    const createdMatch = plain.match(/Thời gian tạo[:\s]+([^\n]+)/i);
    const createdAt = createdMatch ? cleanText(createdMatch[1]) : "";

    const contentMatch = plain.match(/Nội dung YC[:\s]+([^\n]+)/i);
    const content = contentMatch ? cleanText(contentMatch[1]) : "";

    return {
        kind: "soc-sr",
        contract,
        count,
        level,
        requestType,
        duration,
        deadline,
        ticket,
        createdAt,
        content,
    };
}

/**
 * Bóc tách nội dung email cảnh báo Inside New V5 hoặc SOC - SR.
 */
export function parseWarningEmail({ subject = "", html = "", text = "" }) {
    if (/\[SOC\s*-\s*SR\]/i.test(subject)) {
        return parseSocSrEmail({ subject, html, text });
    }

    const isOverdue = /CẢNH BÁO CA VỤ TRỄ HẸN/i.test(subject);
    const isHighRisk =
        isOverdue || /TRỄ HẸN CAO/i.test(subject) || /TRỄ HẸN CAO/i.test(html);
    const title = isOverdue
        ? "CẢNH BÁO CA VỤ TRỄ HẸN"
        : isHighRisk
            ? "CẢNH BÁO NGUY CƠ TRỄ HẸN CAO"
            : "CẢNH BÁO NGUY CƠ TRỄ HẸN";

    const groups = [];
    let summary = "";
    let note = "";

    if (html && html.trim()) {
        const $ = cheerio.load(html);

        // Tìm dòng tóm tắt kiểu: "2 ca vụ chưa xử lý cần theo dõi" và lời nhắc "Kính đề nghị..."
        // Chỉ xét các phần tử lá hoặc không chứa bảng/thẻ block con để tránh lấy nhầm toàn bộ body
        $("div, p, span, td").each((_, el) => {
            if ($(el).find("table, tr, td, div, p").length > 0) return;
            const t = cleanText($(el).text());
            if (!t) return;
            if (!summary && /\d+\s*ca vụ/i.test(t) && t.length < 120) {
                summary = t;
            }
            if (!note && /^Kính đề nghị/i.test(t) && t.length < 220) {
                note = t;
            }
        });

        // Quét các bảng chứa cột SỐ HỢP ĐỒNG / KỸ THUẬT VIÊN
        let currentGroup = null;

        $("table tr").each((_, tr) => {
            const cells = $(tr).find("td, th");
            if (cells.length === 0) return;

            const cellTexts = cells
                .map((__, c) => cleanText($(c).text()))
                .get()
                .filter(Boolean);

            if (cellTexts.length === 0) return;

            const rowText = cellTexts.join(" ");

            // Bỏ qua dòng tiêu đề bảng
            if (/SỐ HỢP ĐỒNG/i.test(rowText) && /KỸ THUẬT VIÊN/i.test(rowText)) {
                return;
            }

            // Dòng nhóm loại ca (vd: "BẢO TRÌ · 2 hợp đồng")
            if (cellTexts.length === 1 || /hợp đồng/i.test(rowText)) {
                if (/hợp đồng/i.test(rowText) && !/SỐ HỢP ĐỒNG/i.test(rowText)) {
                    currentGroup = { label: rowText, items: [] };
                    groups.push(currentGroup);
                    return;
                }
            }

            // Dòng dữ liệu: [Số hợp đồng, Kỹ thuật viên]
            if (cellTexts.length >= 2) {
                const contract = cellTexts[0];
                const technician = cellTexts[1];

                // Kiểm tra mã hợp đồng hợp lệ (thường là chữ + số, không phải câu văn dài)
                if (/^[A-Z0-9_-]{5,20}$/i.test(contract)) {
                    if (!currentGroup) {
                        currentGroup = { label: "DANH SÁCH CA VỤ", items: [] };
                        groups.push(currentGroup);
                    }
                    currentGroup.items.push({ contract, technician });
                }
            }
        });
    }

    // Fallback nếu HTML không parse được bảng nhưng có text thuần
    if (groups.length === 0 && text) {
        const lines = text
            .split(/\r?\n/)
            .map(cleanText)
            .filter(Boolean);

        const fallbackItems = [];
        for (const line of lines) {
            const match = line.match(/^([A-Z]{2,}[A-Z0-9]{3,})\s+(.+)$/);
            if (match) {
                fallbackItems.push({
                    contract: match[1],
                    technician: match[2],
                });
            }
        }
        if (fallbackItems.length > 0) {
            groups.push({ label: "DANH SÁCH CA VỤ", items: fallbackItems });
        }
    }

    return {
        kind: "inside-v5",
        isOverdue,
        isHighRisk,
        title,
        summary,
        groups,
        note,
    };
}

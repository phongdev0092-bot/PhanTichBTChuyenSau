import { TextStyle, Urgency } from "zca-js";
import { loadMemberContext, findMemberForKtv, resolveSocSrMember } from "./member-matcher.js";
import { resolveContractOwner } from "./sheet-lookup.js";

/**
 * Tạo nội dung tin nhắn Zalo có style nhắc nhở + tag đúng tên KTV / nhân sự phụ trách.
 * @param {ReturnType<import("./mail-parser.js").parseWarningEmail>} parsed
 * @param {Date} [mailDate]
 * @param {ReturnType<typeof loadMemberContext>} [memberContext]
 * @param {Map<string, string>} [contractMap]
 */
export function buildZaloAlertMessage(
    parsed,
    mailDate = new Date(),
    memberContext = loadMemberContext(),
    contractMap = null
) {
    const styles = [];
    const mentions = [];
    let msg = "";

    const append = (text, styleList = []) => {
        const start = msg.length;
        msg += text;
        const len = text.length;
        for (const st of styleList) {
            if (len > 0) {
                styles.push({ start, len, st });
            }
        }
        return { start, len };
    };

    const addMention = (uid, label) => {
        const mentionText = `@${label}`;
        const pos = msg.length;
        append(mentionText, [TextStyle.Bold]);
        mentions.push({
            pos,
            uid: String(uid),
            len: mentionText.length,
        });
    };

    const timeStr = mailDate.toLocaleTimeString("vi-VN", {
        hour: "2-digit",
        minute: "2-digit",
        timeZone: "Asia/Ho_Chi_Minh",
    });

    if (parsed.kind === "soc-sr") {
        let icon = "📌";
        let color = TextStyle.Green;
        let urgency = Urgency.Default;

        if (parsed.count > 4) {
            icon = "🚨";
            color = TextStyle.Red;
            urgency = Urgency.Urgent;
        } else if (parsed.count > 2) {
            icon = "⚠️";
            color = TextStyle.Orange;
            urgency = Urgency.Important;
        }

        append(`${icon} [SOC - SR | ${parsed.level}] Lần ${parsed.count}\n`, [
            TextStyle.Bold,
            color,
        ]);
        append(`🕒 Thời điểm báo: ${timeStr}\n`);
        if (parsed.contract) {
            append(`📄 Hợp đồng: `);
            append(parsed.contract, [TextStyle.Bold]);
            append(` (${parsed.requestType})\n`);
        }
        if (parsed.duration || parsed.deadline) {
            const detail = [parsed.duration, parsed.deadline].filter(Boolean).join(" — ");
            append(`⏳ Tiến độ: `);
            append(detail, [TextStyle.Bold]);
            append("\n");
        }
        if (parsed.ticket) {
            append(`🎫 Mã SR/Ticket: ${parsed.ticket}\n`);
        }
        if (parsed.createdAt) {
            append(`📅 Tạo lúc: ${parsed.createdAt}\n`);
        }
        if (parsed.content) {
            append(`📝 Nội dung YC: ${parsed.content}\n`);
        }

        // Tra cứu nhân sự phụ trách theo Số hợp đồng trên Google Sheet (không thuộc ai -> tag Phong Nguyễn)
        const owner = resolveContractOwner(parsed.contract, contractMap);
        const resolved = resolveSocSrMember({
            uid: owner.uid,
            ktvName: owner.ktvName,
            isFallback: owner.isFallback,
            context: memberContext,
        });

        append("\n👉 Yêu cầu nhân sự ", [TextStyle.Bold]);
        addMention(resolved.id, resolved.displayName);

        if (parsed.count > 4) {
            append(" LIÊN HỆ NGAY KHG TRÁNH KHIẾU NẠI LÊN CAO!", [
                TextStyle.Bold,
                TextStyle.Red,
            ]);
        } else {
            append(" ưu tiên kiểm tra và xử lý sớm để tránh KH KHIẾU NẠI THÊM!", [
                TextStyle.Bold,
            ]);
        }

        return {
            msg,
            styles,
            mentions,
            urgency,
        };
    }

    // Thu thập danh sách KTV duy nhất (theo thứ tự xuất hiện) để @tag 1 lần ở câu chốt cuối
    const uniqueKtvs = [];
    const seenKtv = new Set();
    let hasAnyMention = false;

    for (const group of parsed.groups) {
        for (const item of group.items) {
            if (!item.technician || seenKtv.has(item.technician)) continue;
            seenKtv.add(item.technician);
            const member = findMemberForKtv(item.technician, memberContext);
            if (member) hasAnyMention = true;
            uniqueKtvs.push({ name: item.technician, member });
        }
    }

    // 2. Tiêu đề cảnh báo Inside New V5
    const icon = parsed.isHighRisk ? "🚨" : "⚠️";
    const headerColor = parsed.isHighRisk ? TextStyle.Red : TextStyle.Orange;
    append(`${icon} [${parsed.title}]\n`, [TextStyle.Bold, headerColor]);

    // Thời gian nhận mail
    append(`🕒 Thời điểm báo: ${timeStr}\n`);

    // 3. Dòng tóm tắt số lượng ca vụ
    if (parsed.summary) {
        append(`📌 `);
        append(parsed.summary, [TextStyle.Bold]);
        append("\n");
    }

    append("\n");

    // 4. Danh sách hợp đồng & tên KTV (giữ gọn, không tag lặp ở từng dòng)
    if (parsed.groups.length > 0) {
        for (const group of parsed.groups) {
            append(`📂 ${group.label}\n`, [TextStyle.Bold, TextStyle.Green]);
            group.items.forEach((item, idx) => {
                append(`  ${idx + 1}. `);
                append(item.contract, [TextStyle.Bold]);
                append(` — KTV: `);
                append(item.technician, [TextStyle.Bold]);
                append("\n");
            });
            append("\n");
        }
    } else {
        append("📋 Có cảnh báo mới từ Inside New V5, vui lòng kiểm tra hệ thống.\n\n");
    }

    // 5. Câu chốt cuối: Yêu cầu nhân sự @tag (mỗi người 1 lần) + hành động theo mức độ
    append("👉 Yêu cầu nhân sự ", [TextStyle.Bold]);
    if (uniqueKtvs.length > 0) {
        if (!hasAnyMention) {
            addMention("-1", "All");
            append(" ");
        }
        uniqueKtvs.forEach((entry, idx) => {
            if (idx > 0) append(", ");
            if (entry.member) {
                addMention(entry.member.id, entry.member.displayName);
            } else {
                append(entry.name, [TextStyle.Bold]);
            }
        });
    } else {
        addMention("-1", "All");
    }

    if (parsed.isOverdue) {
        append(" LIÊN HỆ KH NGAY TRÁNH KHIẾU NẠI!", [TextStyle.Bold, TextStyle.Red]);
    } else {
        append(" liên hệ KH/ Check in tránh trễ hẹn!", [TextStyle.Bold]);
    }

    return {
        msg,
        styles,
        mentions,
        urgency: parsed.isHighRisk ? Urgency.Urgent : Urgency.Important,
    };
}

import { TextStyle, Urgency } from "zca-js";
import { loadMemberContext, findMemberForKtv, resolveSocSrMember } from "./member-matcher.js";
import { resolveContractOwner } from "./sheet-lookup.js";

const _lastReminderIndex = new Map();

/**
 * Chọn ngẫu nhiên một câu nhắc tích cực theo nhóm, tránh lặp lại câu vừa gửi liền trước.
 * @param {string} category
 * @param {Array<{ prefix: string, suffix: string }>} variants
 */
function pickPositiveReminder(category, variants) {
    if (!variants || variants.length === 0) {
        return { prefix: "👉 Nhờ ", suffix: " hỗ trợ KH sớm giúp team nhé! 💙" };
    }
    if (variants.length === 1) return variants[0];
    const prevIdx = _lastReminderIndex.get(category);
    let idx = Math.floor(Math.random() * variants.length);
    if (idx === prevIdx) {
        idx = (idx + 1 + Math.floor(Math.random() * (variants.length - 1))) % variants.length;
    }
    _lastReminderIndex.set(category, idx);
    return variants[idx];
}

const SOC_SR_URGENT_VARIANTS = [
    { prefix: "\n👉 Nào nào ", suffix: " gọi KH ngay đi nào, KH đang gấp lắm rồi! 🔥" },
    { prefix: "\n👉 Cố lên ", suffix: " ơi, nhấc máy gọi hỗ trợ KH liền tay để KH yên tâm nhé! 💪" },
    { prefix: "\n👉 Alo ", suffix: " ơi, ca này KH đang mong lắm rồi, gọi xử lý gấp giúp team nha! ⚡" },
    { prefix: "\n👉 Tăng tốc nào ", suffix: ", xử lý nhanh ca này ghi điểm với KH nhé! 🚀" },
    { prefix: "\n👉 Nhờ ", suffix: " ưu tiên gọi KH ngay lúc này nha, đừng để KH chờ lâu tội KH lắm! 💙" },
    { prefix: "\n👉 Bật chế độ siêu tốc nào ", suffix: "! Gọi ngay cho KH giải quyết dứt điểm ca này nhé! ⚡" },
    { prefix: "\n👉 Team tin tưởng ", suffix: " xử đẹp ca gấp này, gọi liền cho KH nha! 🌟" },
    { prefix: "\n👉 Gấp gấp lắm rồi ", suffix: " ơi, alo KH hỗ trợ ngay để giữ vững uy tín team mình nhé! 🔥" },
];

const SOC_SR_NORMAL_VARIANTS = [
    { prefix: "\n👉 Nhờ ", suffix: " kiểm tra và gọi hỗ trợ KH sớm để KH yên tâm nhé! 😊" },
    { prefix: "\n👉 Alo ", suffix: " ơi, ghé mắt xem sớm ca này và liên hệ KH giúp team nha! 💙" },
    { prefix: "\n👉 Cố lên ", suffix: ", tranh thủ xử lý gọn ca này sớm để giữ trọn điểm hài lòng của KH nhé! 🌟" },
    { prefix: "\n👉 Mình ưu tiên ca này xíu nha ", suffix: ", gọi KH sớm để hỗ trợ kịp thời nhé! 👍" },
    { prefix: "\n👉 Nhắc nhẹ ", suffix: " có ca mới cần chăm sóc, liên hệ KH sớm giúp team nha! ✨" },
    { prefix: "\n👉 Nào nào ", suffix: " ơi, bắt tay hỗ trợ KH sớm ca này cho thật mượt nhé! 🚀" },
];

const INSIDE_V5_OVERDUE_VARIANTS = [
    { prefix: "👉 Nào nào ", suffix: " ơi, alo ngay cho KH hỗ trợ kịp thời để KH khỏi mong nha! 🔥" },
    { prefix: "👉 Tăng tốc nào ", suffix: "! Liên hệ KH ngay lúc này để xử lý gọn đẹp ca trễ hẹn nhé! 🚀" },
    { prefix: "👉 Cố lên anh em ", suffix: " ơi, gọi ngay cho KH trao đổi và chốt phương án hỗ trợ liền nha! 💪" },
    { prefix: "👉 Alo ", suffix: " ơi, các ca này tới giờ hẹn rồi, nhấc máy gọi KH ngay giúp team nhé! ⚡" },
    { prefix: "👉 Nhờ ", suffix: " ưu tiên gọi KH liền tay nhé, xử lý nhanh để KH luôn hài lòng với team mình! 💙" },
    { prefix: "👉 Bứt tốc xử lý thôi ", suffix: " ơi! Liên hệ KH ngay để gỡ ca trễ hẹn thật êm đẹp nha! 🌟" },
    { prefix: "👉 Gấp rút một chút nhé ", suffix: ", gọi KH ngay để KH yên tâm và giữ vững phong độ team mình! 🔥" },
];

const INSIDE_V5_RISK_VARIANTS = [
    { prefix: "👉 Nào nào ", suffix: " ơi, tranh thủ gọi KH / Check-in sớm để về đích đúng hẹn nhé! 🚀" },
    { prefix: "👉 Nhắc nhẹ anh em ", suffix: " liên hệ KH / Check-in sớm giữ trọn chỉ tiêu đúng hẹn nha! 💪" },
    { prefix: "👉 Cố lên ", suffix: " ơi, chủ động gọi KH / Check-in liền tay cho kịp giờ hẹn nhé! ✨" },
    { prefix: "👉 Alo ", suffix: ", mấy ca này sắp tới mốc hẹn rồi, alo KH / Check-in sớm giúp team nha! 😊" },
    { prefix: "👉 Cùng giữ vững phong độ đúng hẹn nào ", suffix: "! Nhớ liên hệ KH / Check-in sớm nhé! 🌟" },
    { prefix: "👉 Sắp tới giờ vàng rồi ", suffix: " ơi, gọi KH / Check-in ngay để hoàn thành gọn gàng nha! ⚡" },
    { prefix: "👉 Nhờ ", suffix: " chủ động gọi KH / Check-in sớm để không bị trễ hẹn nhé, cảm ơn anh em nhiều! 💙" },
];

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

        const socReminder = parsed.count > 4
            ? pickPositiveReminder("soc_sr_urgent", SOC_SR_URGENT_VARIANTS)
            : pickPositiveReminder("soc_sr_normal", SOC_SR_NORMAL_VARIANTS);

        append(socReminder.prefix, [TextStyle.Bold]);
        addMention(resolved.id, resolved.displayName);

        if (parsed.count > 4) {
            append(socReminder.suffix, [TextStyle.Bold, TextStyle.Red]);
        } else {
            append(socReminder.suffix, [TextStyle.Bold]);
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

    // 5. Câu chốt cuối: Nhắc tích cực + @tag (mỗi người 1 lần), tự động đổi câu mỗi lần gửi
    const v5Reminder = parsed.isOverdue
        ? pickPositiveReminder("inside_v5_overdue", INSIDE_V5_OVERDUE_VARIANTS)
        : pickPositiveReminder("inside_v5_risk", INSIDE_V5_RISK_VARIANTS);

    append(v5Reminder.prefix, [TextStyle.Bold]);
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
        append(v5Reminder.suffix, [TextStyle.Bold, TextStyle.Red]);
    } else {
        append(v5Reminder.suffix, [TextStyle.Bold]);
    }

    return {
        msg,
        styles,
        mentions,
        urgency: parsed.isHighRisk ? Urgency.Urgent : Urgency.Important,
    };
}

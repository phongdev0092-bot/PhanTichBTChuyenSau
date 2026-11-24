import { config } from "./config.js";
import { fetchPendingWarningEmails, markEmailsSeen, saveSentId } from "./mail-client.js";
import { parseWarningEmail } from "./mail-parser.js";
import { buildZaloAlertMessage } from "./formatter.js";
import { loadMemberContext } from "./member-matcher.js";
import { fetchContractZaloMap } from "./sheet-lookup.js";
import {
    hasSavedSession,
    loginZaloFromSession,
    findGroupByName,
    sendAlertToGroup,
} from "./zalo-client.js";

function nowLabel() {
    return new Date().toLocaleString("vi-VN", { timeZone: config.schedule.timezone });
}

async function resolveTargetGroupId(api) {
    if (config.zalo.groupId) {
        return config.zalo.groupId;
    }
    const { matched } = await findGroupByName(api, config.zalo.groupName);
    if (!matched) {
        throw new Error(
            `Không tìm thấy nhóm Zalo "${config.zalo.groupName}". Hãy chạy "npm run login:zalo" để kiểm tra Group ID.`
        );
    }
    return matched.id;
}

/**
 * Quét mail cảnh báo mới và gửi lên nhóm Zalo (hoặc chạy thử dryRun=true không gửi).
 */
export async function runScanAndNotify({
    dryRun = false,
    maxSend = 20,
    apiOverride = null,
    ignoreSentCache = false,
    maxAgeMinutes = 60,
} = {}) {
    console.log(`\n[${nowLabel()}] 🔍 Bắt đầu quét mail cảnh báo Inside New V5 (${dryRun ? "DRY-RUN" : "LIVE"})...`);
    const emails = await fetchPendingWarningEmails({ ignoreSentCache, maxAgeMinutes });

    if (emails.length === 0) {
        console.log(`[${nowLabel()}] 📭 Không có email cảnh báo mới.`);
        return { found: 0, sent: 0, dryRun, subjects: [], previews: [], hasAtAll: false, limited: false };
    }

    console.log(`[${nowLabel()}] 📬 Phát hiện ${emails.length} email cảnh báo mới!`);

    let api = apiOverride;
    let groupId = config.zalo.groupId || "";
    if (!dryRun) {
        if (!api) {
            if (!(await hasSavedSession())) {
                throw new Error(
                    'Chưa có phiên đăng nhập Zalo. Vui lòng quét QR đăng nhập trên giao diện trước.'
                );
            }
            api = await loginZaloFromSession();
        }
        groupId = await resolveTargetGroupId(api);
    }

    const memberContext = loadMemberContext();
    let contractMap = null;

    if (emails.some((m) => /\[SOC\s*-\s*SR\]/i.test(m.subject))) {
        try {
            contractMap = await fetchContractZaloMap();
        } catch (err) {
            console.warn(`⚠️ Không tải được Google Sheet (${err.message}), dùng ID dự phòng.`);
        }
    }

    const safeMax = Number.isFinite(Number(maxSend)) && Number(maxSend) > 0 ? Number(maxSend) : 20;
    const limited = emails.length > safeMax;
    const batch = emails.slice(0, safeMax);

    const processedUids = [];
    const sentSubjects = [];
    const previews = [];
    let hasAtAll = false;

    for (const mail of batch) {
        const parsed = parseWarningEmail(mail);
        const zaloMsg = buildZaloAlertMessage(parsed, mail.date, memberContext, contractMap);
        const mailUsesAtAll = Array.isArray(zaloMsg.mentions) && zaloMsg.mentions.some((m) => String(m.uid) === "-1");
        if (mailUsesAtAll) hasAtAll = true;

        const normalizedType = parsed.kind === "soc-sr" ? "soc_sr" : "inside_v5";
        const caseCount = Array.isArray(parsed.groups)
            ? parsed.groups.reduce(
                  (acc, g) => acc + (Array.isArray(g.items) ? g.items.length : Array.isArray(g.rows) ? g.rows.length : 0),
                  0
              )
            : 1;

        previews.push({
            mailType: normalizedType,
            date: mail.date,
            msg: zaloMsg.msg,
            styles: zaloMsg.styles || [],
            mentions: zaloMsg.mentions || [],
            urgency: zaloMsg.urgency ?? 0,
            hasAtAll: mailUsesAtAll,
            caseCount,
        });

        if (!dryRun) {
            await sendAlertToGroup(api, groupId, zaloMsg);
            await saveSentId(mail.messageId);
            processedUids.push(mail.uid);
            sentSubjects.push(mail.subject);
            console.log(`[${nowLabel()}] ✅ Đã gửi cảnh báo cho mail: "${mail.subject}"`);
        }
    }

    if (!dryRun && processedUids.length > 0) {
        await markEmailsSeen(processedUids);
    }

    return {
        found: emails.length,
        processed: batch.length,
        sent: dryRun ? 0 : sentSubjects.length,
        dryRun,
        limited,
        hasAtAll,
        subjects: sentSubjects,
        previews,
    };
}

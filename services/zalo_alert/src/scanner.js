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
import { runCustomRulesScan } from "./custom-rules.js";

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
    maxAgeMinutes = undefined,
} = {}) {
    const effectiveMaxAge =
        typeof maxAgeMinutes === "number" ? maxAgeMinutes : (config.rules?.maxAgeMinutes ?? 60);
    const insideEnabled = config.rules?.insideV5Enabled !== false;
    const socSrEnabled = config.rules?.socSrEnabled !== false;
    const activeCustomRules = (config.rules?.customRules || []).filter((r) => r && r.enabled && r.subjectContains);

    console.log(`\n[${nowLabel()}] 🔍 Bắt đầu quét mail cảnh báo (${dryRun ? "DRY-RUN" : "LIVE"})...`);

    let rawEmails = [];
    if (insideEnabled || socSrEnabled) {
        rawEmails = await fetchPendingWarningEmails({ ignoreSentCache, maxAgeMinutes: effectiveMaxAge });
    }
    const emails = rawEmails.filter((m) => {
        const isSoc = /\[SOC\s*-\s*SR\]/i.test(m.subject || "");
        return isSoc ? socSrEnabled : insideEnabled;
    });

    const safeMax = Number.isFinite(Number(maxSend)) && Number(maxSend) > 0 ? Number(maxSend) : 20;
    let api = apiOverride;
    let groupId = config.zalo.groupId || "";

    const needZaloSession = !dryRun && (emails.length > 0 || activeCustomRules.length > 0);
    if (needZaloSession) {
        if (!api) {
            if (!(await hasSavedSession())) {
                throw new Error(
                    "Chưa có phiên đăng nhập Zalo. Vui lòng quét QR đăng nhập trên giao diện trước."
                );
            }
            api = await loginZaloFromSession();
        }
        if (emails.length > 0 || activeCustomRules.some((r) => !r.groupId)) {
            groupId = await resolveTargetGroupId(api);
        }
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

    const limitedMain = emails.length > safeMax;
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

        const previewEntry = {
            mailType: normalizedType,
            targetGroupName: config.zalo.groupName || "",
            date: mail.date,
            msg: zaloMsg.msg,
            styles: zaloMsg.styles || [],
            mentions: zaloMsg.mentions || [],
            urgency: zaloMsg.urgency ?? 0,
            hasAtAll: mailUsesAtAll,
            caseCount,
            sent: false,
            sentAt: null,
        };

        if (!dryRun) {
            await sendAlertToGroup(api, groupId, zaloMsg);
            const sentAtIso = new Date().toISOString();
            previewEntry.sent = true;
            previewEntry.sentAt = sentAtIso;
            await saveSentId(mail.messageId);
            processedUids.push(mail.uid);
            sentSubjects.push(mail.subject);
            console.log(`[${nowLabel()}] ✅ Đã gửi cảnh báo cho mail: "${mail.subject}"`);
        }

        previews.push(previewEntry);
    }

    if (!dryRun && processedUids.length > 0) {
        await markEmailsSeen(processedUids);
    }

    const remainingBudget = Math.max(0, safeMax - batch.length);
    const customRes =
        activeCustomRules.length > 0
            ? await runCustomRulesScan({
                  rules: activeCustomRules,
                  dryRun,
                  maxSend: remainingBudget,
                  api,
                  defaultGroupId: groupId,
                  ignoreSentCache,
                  maxAgeMinutes: effectiveMaxAge,
              })
            : { found: 0, processed: 0, sent: 0, limited: false, hasAtAll: false, previews: [] };

    const totalFound = emails.length + customRes.found;
    const totalProcessed = batch.length + customRes.processed;
    const totalSent = (dryRun ? 0 : sentSubjects.length) + customRes.sent;
    if (customRes.hasAtAll) hasAtAll = true;
    const allPreviews = [...previews, ...customRes.previews];
    const sentTimestamps = allPreviews.map((p) => p.sentAt).filter(Boolean).sort();
    const zaloSentAt = sentTimestamps.length > 0 ? sentTimestamps[sentTimestamps.length - 1] : null;

    if (totalFound === 0) {
        console.log(`[${nowLabel()}] 📭 Không có email cảnh báo mới.`);
    } else {
        console.log(`[${nowLabel()}] 📬 Phát hiện ${totalFound} email cảnh báo mới!`);
    }

    return {
        found: totalFound,
        processed: totalProcessed,
        sent: totalSent,
        zaloSentAt,
        dryRun,
        limited: limitedMain || customRes.limited,
        hasAtAll,
        subjects: sentSubjects,
        previews: allPreviews,
    };
}

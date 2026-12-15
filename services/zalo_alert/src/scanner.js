import crypto from "node:crypto";
import { config } from "./config.js";
import { fetchPendingWarningEmails, markEmailsSeen, saveSentId } from "./mail-client.js";
import { loadInsideV5DedupState, saveInsideV5DedupState } from "./storage.js";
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
import { runDirectToMailScan } from "./direct-to-mail.js";

function nowLabel() {
    return new Date().toLocaleString("vi-VN", { timeZone: config.schedule.timezone });
}

function todayYmdVn() {
    return new Intl.DateTimeFormat("en-CA", {
        timeZone: config.schedule.timezone || "Asia/Ho_Chi_Minh",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
    }).format(new Date());
}

/**
 * Tạo khóa & mã băm nội dung cho cảnh báo Trễ Hẹn (Inside New V5),
 * bỏ qua dòng "Thời điểm báo: HH:MM" để nếu mail mới có cùng danh sách HĐ & KTV
 * trong cùng ngày thì không gửi lặp gây spam Zalo.
 */
export function buildInsideV5DedupFingerprint(parsed, zaloMsg, targetGroupId = "", dateYmd = todayYmdVn()) {
    const msgText = String(zaloMsg?.msg || "").normalize("NFC");
    const lines = msgText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const headerLine = (lines[0] || String(parsed?.alertTitle || parsed?.subject || "INSIDE_V5")).toUpperCase();

    let canonicalBody = "";
    if (Array.isArray(parsed?.groups) && parsed.groups.length > 0) {
        const groupParts = parsed.groups
            .map((g) => {
                const gName = String(g.name || g.title || "").normalize("NFC").trim().toUpperCase();
                const list = Array.isArray(g.items) ? g.items : (Array.isArray(g.rows) ? g.rows : []);
                const itemParts = list
                    .map((it) => {
                        const hd = String(it.contract || it.soHd || it.hd || it.code || "").normalize("NFC").trim().toUpperCase();
                        const ktv = String(it.ktv || it.staff || it.nhanVien || it.assignee || "").normalize("NFC").trim().toUpperCase();
                        return `${hd}|${ktv}`;
                    })
                    .sort();
                return `${gName}:[${itemParts.join(",")}]`;
            })
            .sort();
        canonicalBody = `${headerLine}||${groupParts.join("||")}`;
    } else {
        const cleanedLines = lines.filter((l) => !/Thời điểm báo\s*:/i.test(l));
        canonicalBody = cleanedLines.join("\n").toUpperCase();
    }

    const alertKey = `${dateYmd}|${String(targetGroupId || config.zalo.groupName || "")}|${headerLine}`;
    const contentHash = crypto.createHash("sha256").update(canonicalBody).digest("hex");
    return { alertKey, contentHash, dateYmd };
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
        typeof maxAgeMinutes === "number" ? maxAgeMinutes : (config.rules?.maxAgeMinutes ?? 15);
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
    const todayYmd = todayYmdVn();
    let dedupState = await loadInsideV5DedupState();
    // Chỉ giữ các khóa của ngày hôm nay để tránh phình file
    dedupState = Object.fromEntries(
        Object.entries(dedupState).filter(([k]) => k.startsWith(`${todayYmd}|`))
    );
    let dedupDirty = false;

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
            skippedDuplicate: false,
        };

        // Chống spam Trễ Hẹn (inside_v5): nếu nội dung danh sách HĐ/KTV giống hệt lần gửi gần nhất trong ngày -> bỏ qua
        let isDuplicateContent = false;
        let fp = null;
        if (normalizedType === "inside_v5" && !ignoreSentCache) {
            fp = buildInsideV5DedupFingerprint(parsed, zaloMsg, groupId, todayYmd);
            if (dedupState[fp.alertKey]?.hash === fp.contentHash) {
                isDuplicateContent = true;
                previewEntry.skippedDuplicate = true;
            }
        }

        if (!dryRun) {
            if (isDuplicateContent) {
                await saveSentId(mail.messageId);
                processedUids.push(mail.uid);
                console.log(
                    `[${nowLabel()}] ⏭️ Bỏ qua mail Trễ Hẹn trùng nội dung (tránh spam): "${mail.subject}"`
                );
            } else {
                await sendAlertToGroup(api, groupId, zaloMsg);
                const sentAtIso = new Date().toISOString();
                previewEntry.sent = true;
                previewEntry.sentAt = sentAtIso;
                await saveSentId(mail.messageId);
                processedUids.push(mail.uid);
                sentSubjects.push(mail.subject);
                if (fp) {
                    dedupState[fp.alertKey] = {
                        hash: fp.contentHash,
                        sentAt: sentAtIso,
                        subject: mail.subject,
                    };
                    dedupDirty = true;
                }
                console.log(`[${nowLabel()}] ✅ Đã gửi cảnh báo cho mail: "${mail.subject}"`);
            }
        }

        previews.push(previewEntry);
    }

    if (!dryRun && dedupDirty) {
        await saveInsideV5DedupState(dedupState);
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

    const remainingForDirect = Math.max(0, remainingBudget - customRes.processed);
    let directRes = { found: 0, processed: 0, sent: 0, limited: false, hasAtAll: false, previews: [] };
    const hasDirectCriteria =
        (config.directToMail?.toEmails || []).length > 0 || (config.directToMail?.subjectKeywords || []).length > 0;
    if (config.directToMail?.enabled !== false && hasDirectCriteria && remainingForDirect > 0) {
        try {
            directRes = await runDirectToMailScan({
                directConfig: config.directToMail,
                dryRun,
                maxSend: remainingForDirect,
                api,
                ignoreSentCache,
                maxAgeMinutesOverride:
                    typeof maxAgeMinutes === "number" ? maxAgeMinutes : (config.directToMail?.maxAgeMinutes ?? 60),
            });
        } catch (err) {
            console.error(`[${nowLabel()}] ❌ Lỗi quét Nhắc Mail To: ${err?.message || err}`);
        }
    }

    const totalFound = emails.length + customRes.found + directRes.found;
    const totalProcessed = batch.length + customRes.processed + directRes.processed;
    const totalSent = (dryRun ? 0 : sentSubjects.length) + customRes.sent + directRes.sent;
    if (customRes.hasAtAll || directRes.hasAtAll) hasAtAll = true;
    const allPreviews = [...previews, ...customRes.previews, ...directRes.previews];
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

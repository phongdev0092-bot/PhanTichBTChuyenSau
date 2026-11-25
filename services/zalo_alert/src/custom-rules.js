import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import * as cheerio from "cheerio";
import { TextStyle, Urgency } from "zca-js";
import { config } from "./config.js";
import { loadSentIds, saveSentId } from "./storage.js";
import { sendAlertToGroup } from "./zalo-client.js";

function cleanExcerpt(text = "", html = "", maxLen = 400) {
    let raw = String(text || "").trim();
    if (!raw && html) {
        const $ = cheerio.load(html);
        raw = $.text();
    }
    raw = raw.replace(/\r\n/g, "\n").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
    if (raw.length > maxLen) {
        return raw.slice(0, maxLen).trimEnd() + "...";
    }
    return raw;
}

function formatDateVn(dateObj) {
    try {
        const d = dateObj instanceof Date ? dateObj : new Date(dateObj || Date.now());
        return d.toLocaleString("vi-VN", {
            timeZone: config.schedule.timezone || "Asia/Ho_Chi_Minh",
            hour12: false,
            hour: "2-digit",
            minute: "2-digit",
            day: "2-digit",
            month: "2-digit",
            year: "numeric",
        });
    } catch {
        return "";
    }
}

export function buildFormattedZaloText({
    title = "",
    body = "",
    mentionMode = "none",
    mentionUids = [],
    urgency = 0,
}) {
    const styles = [];
    const mentions = [];
    let msg = "";

    const append = (text, styleList = []) => {
        const start = msg.length;
        msg += text;
        const len = text.length;
        for (const st of styleList) {
            if (len > 0) styles.push({ start, len, st });
        }
    };

    const addMention = (uid, label) => {
        const mentionText = `@${label}`;
        const pos = msg.length;
        append(mentionText, [TextStyle.Bold]);
        mentions.push({ pos, uid: String(uid), len: mentionText.length });
    };

    const titleColor =
        urgency === 2 ? TextStyle.Red : urgency === 1 ? TextStyle.Orange : TextStyle.Green;

    if (title) {
        append(title.trim(), [TextStyle.Bold, titleColor]);
        append("\n");
    }

    if (mentionMode === "all") {
        addMention("-1", "All");
        append(" ");
    } else if (mentionMode === "uids" && Array.isArray(mentionUids) && mentionUids.length > 0) {
        mentionUids.forEach((m, idx) => {
            if (idx > 0) append(" ");
            addMention(m.uid, m.displayName || m.uid);
        });
        append("\n");
    }

    if (body) {
        append(body.trim());
    }

    const urgencyEnum =
        urgency === 2 ? Urgency.Urgent : urgency === 1 ? Urgency.Important : Urgency.Default;

    return {
        msg,
        styles,
        mentions,
        urgency: urgencyEnum,
    };
}

export function buildCustomRuleMessage(rule, mail) {
    const excerpt = cleanExcerpt(mail.text, mail.html, 400);
    const timeStr = formatDateVn(mail.date);
    const renderedBody = String(rule.template || "")
        .replace(/\{ten_luong\}/gi, rule.name || "")
        .replace(/\{tieu_de\}/gi, mail.subject || "")
        .replace(/\{thoi_gian\}/gi, timeStr)
        .replace(/\{trich_doan\}/gi, excerpt);

    return buildFormattedZaloText({
        title: `📢 ${rule.name || "CẢNH BÁO EMAIL"}`,
        body: renderedBody,
        mentionMode: rule.mentionMode || "none",
        mentionUids: Array.isArray(rule.mentionUids) ? rule.mentionUids : [],
        urgency: Number(rule.urgency || 0),
    });
}

export async function runCustomRulesScan({
    rules = [],
    dryRun = true,
    maxSend = 20,
    api = null,
    defaultGroupId = "",
    ignoreSentCache = false,
    maxAgeMinutes = 15,
} = {}) {
    const activeRules = (rules || []).filter((r) => r && r.enabled && r.subjectContains);
    if (activeRules.length === 0) {
        return { found: 0, processed: 0, sent: 0, limited: false, hasAtAll: false, previews: [] };
    }

    const client = new ImapFlow({
        host: config.imap.host,
        port: config.imap.port,
        secure: config.imap.secure,
        auth: {
            user: config.imap.user,
            pass: config.imap.pass,
        },
        logger: false,
    });

    const sentIds = ignoreSentCache ? new Set() : new Set(await loadSentIds());
    const matches = [];

    await client.connect();
    const lock = await client.getMailboxLock("INBOX");
    try {
        const todayStart = new Date();
        todayStart.setHours(0, 0, 0, 0);
        const uids = await client.search({ since: todayStart }, { uid: true });
        if (!uids || uids.length === 0) {
            return { found: 0, processed: 0, sent: 0, limited: false, hasAtAll: false, previews: [] };
        }

        const recentUids = uids.slice(-150);
        const cutoffTime = maxAgeMinutes ? Date.now() - maxAgeMinutes * 60 * 1000 : 0;

        for await (const msg of client.fetch(recentUids, { uid: true, envelope: true, source: true }, { uid: true })) {
            const subject = msg.envelope?.subject || "";
            const mailDate = msg.envelope?.date ? new Date(msg.envelope.date).getTime() : Date.now();
            if (cutoffTime && mailDate < cutoffTime) continue;

            const candidateRules = activeRules.filter((r) =>
                subject.toUpperCase().includes(String(r.subjectContains || "").toUpperCase())
            );
            if (candidateRules.length === 0) continue;

            const parsed = await simpleParser(msg.source);
            const html = typeof parsed.html === "string" ? parsed.html : "";
            const text = parsed.text || "";
            const combined = `${text}\n${html}`.toLowerCase();
            const messageId = parsed.messageId || `uid-${msg.uid}`;

            for (const rule of candidateRules) {
                if (rule.bodyContains && !combined.includes(String(rule.bodyContains).toLowerCase())) {
                    continue;
                }
                const dedupeKey = `custom:${rule.id}:${messageId}`;
                if (sentIds.has(dedupeKey)) continue;

                matches.push({
                    rule,
                    dedupeKey,
                    mail: {
                        uid: msg.uid,
                        messageId,
                        subject: parsed.subject || subject,
                        date: parsed.date || msg.envelope?.date || new Date(),
                        html,
                        text,
                    },
                });
            }
        }
    } finally {
        lock.release();
        await client.logout();
    }

    const safeMax = Math.max(0, Number(maxSend) || 0);
    const limited = matches.length > safeMax;
    const batch = matches.slice(0, safeMax);
    const previews = [];
    let sent = 0;
    let hasAtAll = false;

    for (const entry of batch) {
        const zaloMsg = buildCustomRuleMessage(entry.rule, entry.mail);
        const mailUsesAtAll = Array.isArray(zaloMsg.mentions) && zaloMsg.mentions.some((m) => String(m.uid) === "-1");
        if (mailUsesAtAll) hasAtAll = true;

        const previewEntry = {
            mailType: "custom",
            ruleName: entry.rule.name,
            targetGroupName: entry.rule.groupName || config.zalo.groupName || "",
            date: entry.mail.date,
            msg: zaloMsg.msg,
            styles: zaloMsg.styles || [],
            mentions: zaloMsg.mentions || [],
            urgency: zaloMsg.urgency ?? 0,
            hasAtAll: mailUsesAtAll,
            caseCount: 1,
            sent: false,
            sentAt: null,
        };

        if (!dryRun) {
            const targetGroupId = entry.rule.groupId || defaultGroupId;
            if (!targetGroupId) {
                throw new Error(`Luồng "${entry.rule.name}" chưa có nhóm Zalo nhận.`);
            }
            await sendAlertToGroup(api, targetGroupId, zaloMsg);
            previewEntry.sent = true;
            previewEntry.sentAt = new Date().toISOString();
            await saveSentId(entry.dedupeKey);
            sent += 1;
        }

        previews.push(previewEntry);
    }

    return {
        found: matches.length,
        processed: batch.length,
        sent,
        limited,
        hasAtAll,
        previews,
    };
}

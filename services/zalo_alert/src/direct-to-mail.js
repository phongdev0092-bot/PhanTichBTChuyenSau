import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import * as cheerio from "cheerio";
import { TextStyle } from "zca-js";
import { config, saveRuntimeOverrides } from "./config.js";
import { loadSentIds, saveSentId } from "./storage.js";
import { findGroupByName, hasSavedSession, loginZaloFromSession, sendAlertToGroup } from "./zalo-client.js";
import {
    extractZaloMsgIds,
    getUnackedTodayItems,
    markDirectMailsReplied,
    normalizeMessageId,
    recordSentDirectMail,
} from "./direct-mail-ack.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RENDER_CARD_SCRIPT = path.join(__dirname, "render_mail_card.py");

export const DEFAULT_DIRECT_TO_MAIL_CONFIG = {
    enabled: true,
    toEmails: ["phuongnam.phongnh5@fpt.net"],
    includeCc: true,
    subjectKeywords: ["Long Trường", "Phước Long"],
    excludeFromEmails: ["phuongnam.phongnh5@fpt.net"],
    skipAnswered: true,
    autoAckOnReply: true,
    sendAsImage: true,
    ackTrackingEnabled: true,
    ackDigestIntervalMinutes: 60,
    ackUserName: "Phong Nguyễn",
    ackUserIds: [],
    groupId: "",
    groupName: "Nhắc Mail To PhongNH5",
    excludeSubjectPrefixes: ["[Inside New V5]", "[SOC - SR]"],
    maxBodyChars: 1200,
    maxAgeMinutes: 60,
};

export function sanitizeDirectToMailConfig(raw = {}, base = DEFAULT_DIRECT_TO_MAIL_CONFIG) {
    const src = raw && typeof raw === "object" ? raw : {};
    const fallback = base && typeof base === "object" ? base : DEFAULT_DIRECT_TO_MAIL_CONFIG;

    const hasExplicitEmails = Array.isArray(src.toEmails);
    const rawEmails = hasExplicitEmails ? src.toEmails : fallback.toEmails;
    const cleanedEmails = [
        ...new Set(
            (rawEmails || [])
                .map((e) => String(e || "").trim().toLowerCase())
                .filter((e) => e && e.includes("@") && e.length <= 120)
        ),
    ].slice(0, 20);

    const hasExplicitKeywords = Array.isArray(src.subjectKeywords);
    const rawKeywords = hasExplicitKeywords
        ? src.subjectKeywords
        : Array.isArray(fallback.subjectKeywords)
          ? fallback.subjectKeywords
          : DEFAULT_DIRECT_TO_MAIL_CONFIG.subjectKeywords;
    const subjectKeywords = [
        ...new Set(
            (rawKeywords || [])
                .map((s) => String(s || "").normalize("NFC").trim())
                .filter((s) => s && s.length <= 100)
        ),
    ].slice(0, 30);

    const toEmails =
        cleanedEmails.length > 0
            ? cleanedEmails
            : hasExplicitEmails && subjectKeywords.length > 0
              ? []
              : [...DEFAULT_DIRECT_TO_MAIL_CONFIG.toEmails];

    const rawExcludeFrom = Array.isArray(src.excludeFromEmails)
        ? src.excludeFromEmails
        : Array.isArray(fallback.excludeFromEmails)
          ? fallback.excludeFromEmails
          : DEFAULT_DIRECT_TO_MAIL_CONFIG.excludeFromEmails;
    const excludeFromEmails = [
        ...new Set(
            (rawExcludeFrom || [])
                .map((e) => String(e || "").trim().toLowerCase())
                .filter((e) => e && e.includes("@") && e.length <= 120)
        ),
    ].slice(0, 30);

    const rawExcludes = Array.isArray(src.excludeSubjectPrefixes)
        ? src.excludeSubjectPrefixes
        : fallback.excludeSubjectPrefixes;
    const excludeSubjectPrefixes = [
        ...new Set(
            (rawExcludes || [])
                .map((s) => String(s || "").normalize("NFC").trim())
                .filter((s) => s && s.length <= 100)
        ),
    ].slice(0, 30);

    const groupIdRaw =
        src.groupId !== undefined ? String(src.groupId || "").trim() : String(fallback.groupId || "").trim();
    const groupId = /^\d{5,30}$/.test(groupIdRaw) ? groupIdRaw : "";

    const groupNameRaw =
        src.groupName !== undefined
            ? String(src.groupName || "").normalize("NFC").trim()
            : String(fallback.groupName || DEFAULT_DIRECT_TO_MAIL_CONFIG.groupName).normalize("NFC").trim();
    const groupName = (groupNameRaw || DEFAULT_DIRECT_TO_MAIL_CONFIG.groupName).slice(0, 120);

    const maxBodyNum = Number(src.maxBodyChars ?? fallback.maxBodyChars ?? 1200);
    const maxBodyChars = Number.isFinite(maxBodyNum)
        ? Math.max(200, Math.min(3000, Math.floor(maxBodyNum)))
        : 1200;

    const maxAgeNum = Number(src.maxAgeMinutes ?? fallback.maxAgeMinutes ?? 60);
    const maxAgeMinutes = Number.isFinite(maxAgeNum)
        ? Math.max(5, Math.min(1440, Math.floor(maxAgeNum)))
        : 60;

    const ackIntervalNum = Number(src.ackDigestIntervalMinutes ?? fallback.ackDigestIntervalMinutes ?? 60);
    const ackDigestIntervalMinutes = Number.isFinite(ackIntervalNum)
        ? Math.max(10, Math.min(360, Math.floor(ackIntervalNum)))
        : 60;

    const ackUserNameRaw =
        src.ackUserName !== undefined
            ? String(src.ackUserName || "").normalize("NFC").trim()
            : String(fallback.ackUserName || DEFAULT_DIRECT_TO_MAIL_CONFIG.ackUserName).normalize("NFC").trim();
    const ackUserName = (ackUserNameRaw || DEFAULT_DIRECT_TO_MAIL_CONFIG.ackUserName).slice(0, 80);

    const rawAckUids = Array.isArray(src.ackUserIds)
        ? src.ackUserIds
        : Array.isArray(fallback.ackUserIds)
          ? fallback.ackUserIds
          : [];
    const ackUserIds = [
        ...new Set(
            rawAckUids
                .map((u) => String(u || "").trim())
                .filter((u) => /^\d{5,30}$/.test(u))
        ),
    ].slice(0, 10);

    return {
        enabled: src.enabled !== undefined ? Boolean(src.enabled) : Boolean(fallback.enabled),
        toEmails,
        includeCc: src.includeCc !== undefined ? Boolean(src.includeCc) : Boolean(fallback.includeCc),
        subjectKeywords,
        excludeFromEmails,
        skipAnswered:
            src.skipAnswered !== undefined
                ? Boolean(src.skipAnswered)
                : fallback.skipAnswered !== undefined
                  ? Boolean(fallback.skipAnswered)
                  : true,
        autoAckOnReply:
            src.autoAckOnReply !== undefined
                ? Boolean(src.autoAckOnReply)
                : fallback.autoAckOnReply !== undefined
                  ? Boolean(fallback.autoAckOnReply)
                  : true,
        sendAsImage:
            src.sendAsImage !== undefined
                ? Boolean(src.sendAsImage)
                : fallback.sendAsImage !== undefined
                  ? Boolean(fallback.sendAsImage)
                  : true,
        ackTrackingEnabled:
            src.ackTrackingEnabled !== undefined
                ? Boolean(src.ackTrackingEnabled)
                : fallback.ackTrackingEnabled !== undefined
                  ? Boolean(fallback.ackTrackingEnabled)
                  : true,
        ackDigestIntervalMinutes,
        ackUserName,
        ackUserIds,
        groupId,
        groupName,
        excludeSubjectPrefixes,
        maxBodyChars,
        maxAgeMinutes,
    };
}

export function normalizeForKeywordMatch(str = "") {
    return String(str || "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[đĐ]/g, "d")
        .replace(/\s+/g, " ")
        .trim()
        .toLowerCase();
}

export function findMatchedSubjectKeyword(subject = "", keywords = []) {
    if (!Array.isArray(keywords) || keywords.length === 0) return "";
    const normSub = normalizeForKeywordMatch(subject);
    if (!normSub) return "";
    for (const kw of keywords) {
        const rawKw = String(kw || "").normalize("NFC").trim();
        const normKw = normalizeForKeywordMatch(rawKw);
        if (normKw && normSub.includes(normKw)) {
            return rawKw;
        }
    }
    return "";
}

export function describeDirectMailRule(directCfg = DEFAULT_DIRECT_TO_MAIL_CONFIG) {
    const parts = [];
    if (Array.isArray(directCfg.toEmails) && directCfg.toEmails.length > 0) {
        parts.push(`${directCfg.includeCc ? "To/CC" : "To"}: ${directCfg.toEmails.join(", ")}`);
    }
    if (Array.isArray(directCfg.subjectKeywords) && directCfg.subjectKeywords.length > 0) {
        parts.push(`Tiêu đề: ${directCfg.subjectKeywords.join(" | ")}`);
    }
    return parts.join(" · ") || "Nhắc Mail To";
}

function extractEnvelopeEmails(addrList = []) {
    if (!Array.isArray(addrList)) return [];
    const out = [];
    for (const a of addrList) {
        if (!a || typeof a !== "object") continue;
        if (typeof a.address === "string" && a.address.includes("@")) {
            out.push(a.address.trim().toLowerCase());
        } else if (a.mailbox && a.host) {
            out.push(`${String(a.mailbox).trim()}@${String(a.host).trim()}`.toLowerCase());
        }
    }
    return out;
}

function extractParsedEmails(addrField) {
    if (!addrField) return [];
    const list = Array.isArray(addrField)
        ? addrField.flatMap((item) => (Array.isArray(item?.value) ? item.value : []))
        : Array.isArray(addrField.value)
          ? addrField.value
          : [];
    const out = [];
    for (const v of list) {
        if (v && typeof v.address === "string" && v.address.includes("@")) {
            out.push(v.address.trim().toLowerCase());
        }
    }
    return out;
}

export function formatSenderDisplay(parsedFrom, envelopeFrom = []) {
    const pVal = Array.isArray(parsedFrom?.value) ? parsedFrom.value[0] : null;
    const eVal = Array.isArray(envelopeFrom) ? envelopeFrom[0] : null;

    const name = String(pVal?.name || eVal?.name || "").normalize("NFC").trim();
    const email = String(
        pVal?.address ||
            eVal?.address ||
            (eVal?.mailbox && eVal?.host ? `${eVal.mailbox}@${eVal.host}` : "") ||
            ""
    )
        .trim()
        .toLowerCase();

    if (name && email && name.toLowerCase() !== email) {
        return `${name} <${email}>`;
    }
    return name || email || "(Không rõ người gửi)";
}

export function extractCleanMailBody(text = "", html = "", maxChars = 1200) {
    let body = String(text || "").normalize("NFC").trim();
    if (!body && html) {
        const $ = cheerio.load(String(html));
        $("style, script, head, noscript, title, meta").remove();
        $("br").replaceWith("\n");
        $("p, div, tr, li, h1, h2, h3, h4, h5, h6, blockquote").each((_, el) => {
            $(el).append("\n");
        });
        body = $.text().normalize("NFC");
    }

    body = body
        .replace(/\r\n/g, "\n")
        .replace(/\r/g, "\n")
        .replace(/\u00a0/g, " ")
        .split("\n")
        .map((line) => line.replace(/[ \t]+/g, " ").trim())
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();

    if (!body) {
        return "(Email không có nội dung văn bản)";
    }
    if (body.length > maxChars) {
        return body.slice(0, maxChars).trimEnd() + "...";
    }
    return body;
}

function extractAttachmentNames(attachments = []) {
    if (!Array.isArray(attachments) || attachments.length === 0) return [];
    const names = [];
    for (const att of attachments) {
        if (!att) continue;
        // Bỏ qua ảnh inline chữ ký có Content-ID
        if (att.contentDisposition === "inline" && att.cid) continue;
        const fn = String(att.filename || "").normalize("NFC").trim();
        if (fn) names.push(fn);
    }
    return names;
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

export function buildDirectToMailZaloMessage(mail, directCfg = DEFAULT_DIRECT_TO_MAIL_CONFIG) {
    const styles = [];
    let msg = "";

    const append = (str, styleList = []) => {
        const s = String(str ?? "");
        const start = msg.length;
        msg += s;
        const len = s.length;
        if (len > 0) {
            for (const st of styleList) {
                styles.push({ start, len, st });
            }
        }
    };

    const sender = mail.sender || "(Không rõ người gửi)";
    const subject = String(mail.subject || "(Không có tiêu đề)").normalize("NFC").trim() || "(Không có tiêu đề)";
    const timeStr = formatDateVn(mail.date);
    const bodyText = extractCleanMailBody(mail.text, mail.html, directCfg.maxBodyChars || 1200);
    const attachments = Array.isArray(mail.attachments) ? mail.attachments : [];
    const rawRole = String(mail.matchedRole || "TO").normalize("NFC").trim() || "TO";
    const upperRole = rawRole.toUpperCase();
    const roleTag = upperRole === "TO" || upperRole === "CC" || upperRole === "TO & CC" ? upperRole : rawRole;
    const headerColor =
        upperRole.startsWith("CC") || upperRole.startsWith("TIÊU ĐỀ") ? TextStyle.Orange : TextStyle.Green;

    append(`📩 [NHẮC MAIL MỚI — ${roleTag}]`, [TextStyle.Bold, headerColor]);
    append("\n");
    append("👤 Người gửi: ", [TextStyle.Bold]);
    append(`${sender}\n`);
    append("📌 Tiêu đề: ", [TextStyle.Bold]);
    append(subject, [TextStyle.Bold]);
    append("\n");
    if (timeStr) {
        append(`🕒 Thời gian: ${timeStr}\n`);
    }
    append("────────────────────\n");
    append("📝 Nội dung:\n", [TextStyle.Bold]);
    append(bodyText);

    if (attachments.length > 0) {
        const shown = attachments.slice(0, 5).join(", ");
        const more = attachments.length > 5 ? ` (+${attachments.length - 5} tệp)` : "";
        append(`\n\n📎 Đính kèm (${attachments.length}): ${shown}${more}`);
    }

    return {
        msg,
        styles,
        mentions: [],
        urgency: 0,
    };
}

export function buildDirectToMailShortCaption(mail) {
    const sender = mail.sender || "(Không rõ người gửi)";
    const subject = String(mail.subject || "(Không có tiêu đề)").normalize("NFC").trim() || "(Không có tiêu đề)";
    const attachments = Array.isArray(mail.attachments) ? mail.attachments : [];
    const rawRole = String(mail.matchedRole || "TO").normalize("NFC").trim() || "TO";
    const upperRole = rawRole.toUpperCase();
    const roleTag = upperRole === "TO" || upperRole === "CC" || upperRole === "TO & CC" ? upperRole : rawRole;

    const lines = [
        `📩 [NHẮC MAIL MỚI — ${roleTag}]`,
        `👤 ${sender}`,
        `📌 ${subject}`,
    ];
    if (attachments.length > 0) {
        const shown = attachments.slice(0, 3).join(", ");
        const more = attachments.length > 3 ? ` (+${attachments.length - 3})` : "";
        lines.push(`📎 Đính kèm (${attachments.length}): ${shown}${more}`);
    }
    return lines.join("\n");
}

export async function renderDirectMailCardImage(mail, directCfg = DEFAULT_DIRECT_TO_MAIL_CONFIG) {
    const sender = mail.sender || "(Không rõ người gửi)";
    const subject = String(mail.subject || "(Không có tiêu đề)").normalize("NFC").trim() || "(Không có tiêu đề)";
    const timeStr = formatDateVn(mail.date);
    const bodyText = extractCleanMailBody(mail.text, mail.html, Math.max(directCfg.maxBodyChars || 1200, 1800));
    const attachments = Array.isArray(mail.attachments) ? mail.attachments : [];
    const rawRole = String(mail.matchedRole || "TO").normalize("NFC").trim() || "TO";
    const upperRole = rawRole.toUpperCase();
    const roleTag = upperRole === "TO" || upperRole === "CC" || upperRole === "TO & CC" ? upperRole : rawRole;

    const payloadJson = JSON.stringify({
        roleTag,
        sender,
        subject,
        timeStr,
        bodyText,
        attachments,
        maxLines: 22,
    });

    const pythonBin = process.env.ZALO_PYTHON_BIN || "python";

    return await new Promise((resolve) => {
        let settled = false;
        const done = (val) => {
            if (!settled) {
                settled = true;
                resolve(val);
            }
        };

        let proc;
        try {
            proc = spawn(pythonBin, [RENDER_CARD_SCRIPT], {
                stdio: ["pipe", "pipe", "pipe"],
                windowsHide: true,
                env: {
                    ...process.env,
                    PYTHONUTF8: "1",
                    PYTHONIOENCODING: "utf-8",
                },
            });
        } catch (err) {
            console.warn(`[direct-to-mail] Không gọi được Python render ảnh: ${err?.message || err}`);
            done(null);
            return;
        }

        const timer = setTimeout(() => {
            try {
                proc.kill();
            } catch {
                // ignore
            }
            console.warn("[direct-to-mail] Timeout render ảnh mail card (8s), fallback về dạng chữ.");
            done(null);
        }, 8000);

        const outChunks = [];
        const errChunks = [];
        proc.stdout.on("data", (c) => outChunks.push(c));
        proc.stderr.on("data", (c) => errChunks.push(c));
        proc.on("error", (err) => {
            clearTimeout(timer);
            console.warn(`[direct-to-mail] Lỗi chạy render_mail_card.py: ${err?.message || err}`);
            done(null);
        });
        proc.on("close", (code) => {
            clearTimeout(timer);
            if (code !== 0) {
                const stderrStr = Buffer.concat(errChunks).toString("utf8").trim();
                console.warn(`[direct-to-mail] render_mail_card.py thoát mã ${code}: ${stderrStr}`);
                done(null);
                return;
            }
            try {
                const parsed = JSON.parse(Buffer.concat(outChunks).toString("utf8").trim());
                if (parsed?.ok && parsed.imageBase64) {
                    done({
                        width: Number(parsed.width) || 960,
                        height: Number(parsed.height) || 640,
                        imageBase64: parsed.imageBase64,
                        buffer: Buffer.from(parsed.imageBase64, "base64"),
                    });
                    return;
                }
            } catch (err) {
                console.warn(`[direct-to-mail] Lỗi parse JSON ảnh mail card: ${err?.message || err}`);
            }
            done(null);
        });

        try {
            proc.stdin.write(payloadJson, "utf8");
            proc.stdin.end();
        } catch {
            clearTimeout(timer);
            done(null);
        }
    });
}

function isExcludedSubject(subject = "", prefixes = []) {
    if (!Array.isArray(prefixes) || prefixes.length === 0) return false;
    const normSub = String(subject || "").normalize("NFC").toUpperCase();
    return prefixes.some((p) => {
        const normP = String(p || "").normalize("NFC").trim().toUpperCase();
        return normP && normSub.includes(normP);
    });
}

/**
 * Lớp 1: Tập email người gửi bị chặn tuyệt đối (mặc định gồm danh sách excludeFromEmails + tài khoản IMAP đang đăng nhập).
 */
export function buildExcludedSenderSet(directCfg = DEFAULT_DIRECT_TO_MAIL_CONFIG, imapUser = config.imap?.user) {
    const out = new Set();
    const list = Array.isArray(directCfg?.excludeFromEmails)
        ? directCfg.excludeFromEmails
        : DEFAULT_DIRECT_TO_MAIL_CONFIG.excludeFromEmails;
    for (const em of list || []) {
        const clean = String(em || "").trim().toLowerCase();
        if (clean && clean.includes("@")) out.add(clean);
    }
    const loginEmail = String(imapUser || "").trim().toLowerCase();
    if (loginEmail && loginEmail.includes("@")) {
        out.add(loginEmail);
    }
    return out;
}

export function isFromExcludedSender(fromEmails = [], excludedSet = new Set()) {
    if (!excludedSet || excludedSet.size === 0) return false;
    if (!Array.isArray(fromEmails) || fromEmails.length === 0) return false;
    return fromEmails.some((addr) => excludedSet.has(String(addr || "").trim().toLowerCase()));
}

/**
 * Lớp 2: Kiểm tra cờ IMAP `\Answered` (Outlook/Exchange/Webmail tự gắn khi đã bấm Reply).
 */
export function hasAnsweredFlag(flags) {
    if (!flags) return false;
    const list = flags instanceof Set ? [...flags] : Array.isArray(flags) ? flags : [];
    return list.some((f) => String(f || "").trim().toLowerCase() === "\\answered");
}

/**
 * Trích xuất tất cả Message-ID dạng `<...@...>` từ header `In-Reply-To` / `References`.
 */
export function extractMessageIdsFromHeaderText(rawText = "") {
    const str = String(rawText || "");
    if (!str) return [];
    const matches = str.match(/<[^<>\s]+@[^<>\s]+>/g) || [];
    const out = new Set();
    for (const m of matches) {
        const norm = normalizeMessageId(m);
        if (norm) out.add(norm);
    }
    return [...out];
}

async function resolveSentMailboxPath(client) {
    try {
        const mailboxes = await client.list();
        if (!Array.isArray(mailboxes) || mailboxes.length === 0) return null;
        const bySpecialUse = mailboxes.find(
            (mb) => String(mb?.specialUse || "").toLowerCase() === "\\sent"
        );
        if (bySpecialUse?.path) return bySpecialUse.path;

        const sentNameRe = /^(sent|sent items|sent messages|sent mail|\[gmail\]\/sent mail|đã gửi)$/i;
        const byName = mailboxes.find(
            (mb) => sentNameRe.test(String(mb?.name || "").trim()) || sentNameRe.test(String(mb?.path || "").trim())
        );
        return byName?.path || null;
    } catch {
        return null;
    }
}

/**
 * Lớp 2 (dự phòng): Quét nhanh thư mục Sent (chỉ lấy envelope + header In-Reply-To/References)
 * để thu thập tập Message-ID của các mail đã được chính mình trả lời.
 */
async function collectSentReplyMessageIds(client, sinceDate) {
    const repliedIds = new Set();
    const sentPath = await resolveSentMailboxPath(client);
    if (!sentPath) return repliedIds;

    let sentLock = null;
    try {
        sentLock = await client.getMailboxLock(sentPath);
        const uids = await client.search({ since: sinceDate }, { uid: true });
        if (!uids || uids.length === 0) return repliedIds;

        const recentUids = [...uids].sort((a, b) => a - b).slice(-250);
        for await (const msg of client.fetch(
            recentUids,
            { uid: true, envelope: true, headers: ["in-reply-to", "references"] },
            { uid: true }
        )) {
            if (msg.envelope?.inReplyTo) {
                const norm = normalizeMessageId(msg.envelope.inReplyTo);
                if (norm) repliedIds.add(norm);
                for (const id of extractMessageIdsFromHeaderText(msg.envelope.inReplyTo)) {
                    repliedIds.add(id);
                }
            }
            if (msg.headers) {
                const hdrText = Buffer.isBuffer(msg.headers)
                    ? msg.headers.toString("utf8")
                    : String(msg.headers || "");
                for (const id of extractMessageIdsFromHeaderText(hdrText)) {
                    repliedIds.add(id);
                }
            }
        }
    } catch (err) {
        console.warn(`[direct-to-mail] Không đọc được thư mục Sent (${sentPath}): ${err?.message || err}`);
    } finally {
        if (sentLock) {
            try {
                sentLock.release();
            } catch {
                // ignore
            }
        }
    }
    return repliedIds;
}

/**
 * Lớp 3: Đồng bộ trạng thái "Đã trả lời mail" từ IMAP (INBOX \Answered + Sent In-Reply-To/References)
 * vào sổ theo dõi xác nhận 60 phút để không nhắc lại các mail đã trả lời trên Outlook/Webmail.
 */
export async function syncRepliedAckFromImap(directConfig = null) {
    const directCfg = sanitizeDirectToMailConfig(directConfig || config.directToMail || DEFAULT_DIRECT_TO_MAIL_CONFIG);
    if (directCfg.autoAckOnReply === false || directCfg.ackTrackingEnabled === false) {
        return { checked: 0, updated: 0 };
    }
    if (!config.imap.user || !config.imap.pass) {
        return { checked: 0, updated: 0 };
    }

    const unacked = getUnackedTodayItems();
    if (unacked.length === 0) {
        return { checked: 0, updated: 0 };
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

    const answeredUids = new Set();
    const answeredMsgIds = new Set();
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);

    try {
        await client.connect();
        let inboxLock = null;
        try {
            inboxLock = await client.getMailboxLock("INBOX");
            const uids = await client.search({ since: todayStart }, { uid: true });
            if (uids && uids.length > 0) {
                const recentUids = [...uids].sort((a, b) => a - b).slice(-250);
                for await (const msg of client.fetch(
                    recentUids,
                    { uid: true, envelope: true, flags: true },
                    { uid: true }
                )) {
                    if (hasAnsweredFlag(msg.flags)) {
                        answeredUids.add(msg.uid);
                        const normMid = normalizeMessageId(msg.envelope?.messageId || "");
                        if (normMid) answeredMsgIds.add(normMid);
                    }
                }
            }
        } finally {
            if (inboxLock) {
                try {
                    inboxLock.release();
                } catch {
                    // ignore
                }
            }
        }

        const sentReplied = await collectSentReplyMessageIds(client, todayStart);
        for (const mid of sentReplied) answeredMsgIds.add(mid);
    } catch (err) {
        console.warn(`[direct-to-mail] Lỗi đồng bộ cờ đã trả lời mail: ${err?.message || err}`);
        return { checked: unacked.length, updated: 0, error: String(err?.message || err) };
    } finally {
        try {
            await client.logout();
        } catch {
            // ignore
        }
    }

    const res = markDirectMailsReplied({ answeredUids, answeredMsgIds });
    return { checked: unacked.length, updated: res.updated, itemIds: res.itemIds };
}

async function resolveDirectMailGroupId(api, directCfg) {
    if (directCfg.groupId && /^\d{5,30}$/.test(directCfg.groupId)) {
        return directCfg.groupId;
    }
    const targetName = String(directCfg.groupName || DEFAULT_DIRECT_TO_MAIL_CONFIG.groupName).trim();
    const { matched } = await findGroupByName(api, targetName);
    if (!matched || !matched.id) {
        throw new Error(
            `Không tìm thấy nhóm Zalo "${targetName}". Vui lòng tạo nhóm Zalo đúng tên "${targetName}" hoặc chọn nhóm trên tab Nhắc Mail To.`
        );
    }
    // Cache lại groupId vừa tìm được để các lần quét sau gửi tức thì
    try {
        const updated = sanitizeDirectToMailConfig(
            { ...directCfg, groupId: String(matched.id), groupName: matched.name || targetName },
            config.directToMail
        );
        config.directToMail = updated;
        saveRuntimeOverrides({ directToMail: updated });
    } catch {
        // best-effort cache
    }
    return String(matched.id);
}

/**
 * Quét các email khớp (To:/CC: trong `directCfg.toEmails`) HOẶC (Tiêu đề chứa `directCfg.subjectKeywords`,
 * mặc định "Long Trường", "Phước Long") và gửi Tiêu đề / Nội dung / Người gửi vào nhóm Zalo `Nhắc Mail To PhongNH5`.
 */
export async function runDirectToMailScan({
    directConfig = null,
    dryRun = true,
    maxSend = 20,
    api = null,
    ignoreSentCache = false,
    maxAgeMinutesOverride = undefined,
} = {}) {
    const directCfg = sanitizeDirectToMailConfig(directConfig || config.directToMail || DEFAULT_DIRECT_TO_MAIL_CONFIG);
    if (!directCfg.enabled || (directCfg.toEmails.length === 0 && directCfg.subjectKeywords.length === 0)) {
        return { found: 0, processed: 0, sent: 0, limited: false, hasAtAll: false, previews: [] };
    }

    if (!config.imap.user || !config.imap.pass) {
        return { found: 0, processed: 0, sent: 0, limited: false, hasAtAll: false, previews: [] };
    }

    const targetEmailSet = new Set(directCfg.toEmails.map((e) => e.toLowerCase()));
    const excludedFromSet = buildExcludedSenderSet(directCfg, config.imap.user);
    const effectiveMaxAge =
        typeof maxAgeMinutesOverride === "number" ? maxAgeMinutesOverride : (directCfg.maxAgeMinutes || 60);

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
    let matchedMails = [];
    const answeredUids = new Set();
    const answeredMsgIds = new Set();
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);

    await client.connect();
    try {
        let lock = await client.getMailboxLock("INBOX");
        try {
            const uids = await client.search({ since: todayStart }, { uid: true });
            if (uids && uids.length > 0) {
                const sortedUids = [...uids].sort((a, b) => a - b);
                const recentUids = sortedUids.slice(-200);
                const cutoffTime = effectiveMaxAge > 0 ? Date.now() - effectiveMaxAge * 60 * 1000 : 0;

                // Pass 1: Đọc nhanh envelope + internalDate + flags (~0.3s) để lọc đúng mail có To:/CC: hoặc Tiêu đề khớp
                const candidateUids = [];
                const envByUid = new Map();
                for await (const msg of client.fetch(
                    recentUids,
                    { uid: true, envelope: true, internalDate: true, flags: true },
                    { uid: true }
                )) {
                    const envMsgId = msg.envelope?.messageId || "";
                    const isAnswered = hasAnsweredFlag(msg.flags);
                    if (isAnswered) {
                        answeredUids.add(msg.uid);
                        const normEnvId = normalizeMessageId(envMsgId);
                        if (normEnvId) answeredMsgIds.add(normEnvId);
                    }

                    // Lớp 1: Chặn tuyệt đối mail do chính mình gửi / trả lời (dù dội ngược về INBOX)
                    const envFromList = extractEnvelopeEmails(msg.envelope?.from);
                    if (isFromExcludedSender(envFromList, excludedFromSet)) {
                        continue;
                    }

                    // Lớp 2: Bỏ qua mail đã có cờ \Answered (đã trả lời trên Outlook/Webmail)
                    if (directCfg.skipAnswered !== false && isAnswered) {
                        continue;
                    }

                    const subject = msg.envelope?.subject || "";
                    if (isExcludedSubject(subject, directCfg.excludeSubjectPrefixes)) {
                        continue;
                    }

                    const envTs = msg.envelope?.date ? new Date(msg.envelope.date).getTime() : 0;
                    const intTs = msg.internalDate ? new Date(msg.internalDate).getTime() : 0;
                    const effectiveTs = Math.max(envTs || 0, intTs || 0) || Date.now();
                    if (cutoffTime && effectiveTs < cutoffTime) {
                        continue;
                    }

                    const toList = extractEnvelopeEmails(msg.envelope?.to);
                    const ccList = directCfg.includeCc ? extractEnvelopeEmails(msg.envelope?.cc) : [];
                    const hasRecipientMatch =
                        targetEmailSet.size > 0 && [...toList, ...ccList].some((addr) => targetEmailSet.has(addr));
                    const matchedSubjectKw = findMatchedSubjectKeyword(subject, directCfg.subjectKeywords);
                    if (!hasRecipientMatch && !matchedSubjectKw) {
                        continue;
                    }

                    if (envMsgId && sentIds.has(`to_mail:${envMsgId}`)) {
                        continue;
                    }

                    candidateUids.push(msg.uid);
                    envByUid.set(msg.uid, msg.envelope || {});
                }

                // Pass 2: Tải nội dung chi tiết cho đúng các mail khớp To:/CC: hoặc Tiêu đề
                if (candidateUids.length > 0) {
                    for await (const msg of client.fetch(
                        candidateUids,
                        { uid: true, envelope: true, source: true },
                        { uid: true }
                    )) {
                        const env = msg.envelope || envByUid.get(msg.uid) || {};
                        const parsed = await simpleParser(msg.source);

                        // Lớp 1 (kiểm tra lại sau khi parse đầy đủ header From)
                        const parsedFrom = extractParsedEmails(parsed.from);
                        const fallbackEnvFrom = extractEnvelopeEmails(env.from);
                        if (isFromExcludedSender([...parsedFrom, ...fallbackEnvFrom], excludedFromSet)) {
                            continue;
                        }

                        const subject = parsed.subject || env.subject || "";
                        if (isExcludedSubject(subject, directCfg.excludeSubjectPrefixes)) {
                            continue;
                        }

                        // Kiểm tra lại To: / CC: và từ khóa Tiêu đề từ header đã parse
                        const parsedTo = extractParsedEmails(parsed.to);
                        const parsedCc = directCfg.includeCc ? extractParsedEmails(parsed.cc) : [];
                        const fallbackEnvTo = extractEnvelopeEmails(env.to);
                        const fallbackEnvCc = directCfg.includeCc ? extractEnvelopeEmails(env.cc) : [];
                        const matchedInTo =
                            targetEmailSet.size > 0 &&
                            [...new Set([...parsedTo, ...fallbackEnvTo])].some((addr) => targetEmailSet.has(addr));
                        const matchedInCc =
                            targetEmailSet.size > 0 &&
                            directCfg.includeCc &&
                            [...new Set([...parsedCc, ...fallbackEnvCc])].some((addr) => targetEmailSet.has(addr));
                        const matchedKeyword = findMatchedSubjectKeyword(subject, directCfg.subjectKeywords);
                        if (!matchedInTo && !matchedInCc && !matchedKeyword) {
                            continue;
                        }

                        let matchedRole = "TO";
                        if (matchedInTo && matchedInCc) {
                            matchedRole = matchedKeyword ? `TO & CC · TIÊU ĐỀ: ${matchedKeyword}` : "TO & CC";
                        } else if (matchedInTo) {
                            matchedRole = matchedKeyword ? `TO · TIÊU ĐỀ: ${matchedKeyword}` : "TO";
                        } else if (matchedInCc) {
                            matchedRole = matchedKeyword ? `CC · TIÊU ĐỀ: ${matchedKeyword}` : "CC";
                        } else {
                            matchedRole = `TIÊU ĐỀ: ${matchedKeyword}`;
                        }

                        const messageId = parsed.messageId || env.messageId || `uid-${msg.uid}`;
                        const dedupeKey = `to_mail:${messageId}`;
                        if (sentIds.has(dedupeKey)) {
                            continue;
                        }

                        matchedMails.push({
                            uid: msg.uid,
                            dedupeKey,
                            messageId,
                            matchedRole,
                            matchedKeyword,
                            sender: formatSenderDisplay(parsed.from, env.from),
                            toList: parsedTo.length > 0 ? parsedTo : fallbackEnvTo,
                            ccList: parsedCc.length > 0 ? parsedCc : fallbackEnvCc,
                            subject,
                            date: parsed.date || env.date || new Date(),
                            text: parsed.text || "",
                            html: typeof parsed.html === "string" ? parsed.html : "",
                            attachments: extractAttachmentNames(parsed.attachments),
                        });
                    }
                }
            }
        } finally {
            lock.release();
        }

        // Lớp 2 (dự phòng) & Lớp 3: đối chiếu thư mục Sent nếu có mail ứng viên hoặc còn mail chưa xác nhận hôm nay
        const hasUnackedToday =
            directCfg.autoAckOnReply !== false &&
            directCfg.ackTrackingEnabled !== false &&
            getUnackedTodayItems().length > 0;
        if ((directCfg.skipAnswered !== false && matchedMails.length > 0) || hasUnackedToday) {
            const sentReplied = await collectSentReplyMessageIds(client, todayStart);
            for (const mid of sentReplied) {
                answeredMsgIds.add(mid);
            }
            if (directCfg.skipAnswered !== false && sentReplied.size > 0 && matchedMails.length > 0) {
                matchedMails = matchedMails.filter((m) => !sentReplied.has(normalizeMessageId(m.messageId)));
            }
        }
    } finally {
        await client.logout();
    }

    // Lớp 3: Tự động đánh dấu đã xử lý trong sổ theo dõi 60p cho các mail đã trả lời
    if (
        directCfg.autoAckOnReply !== false &&
        directCfg.ackTrackingEnabled !== false &&
        (answeredUids.size > 0 || answeredMsgIds.size > 0)
    ) {
        try {
            markDirectMailsReplied({ answeredUids, answeredMsgIds });
        } catch (err) {
            console.warn(`[direct-to-mail] Không đồng bộ được tự xác nhận trả lời mail: ${err?.message || err}`);
        }
    }

    if (matchedMails.length === 0) {
        return { found: 0, processed: 0, sent: 0, limited: false, hasAtAll: false, previews: [] };
    }

    const safeMax = Math.max(0, Number(maxSend) || 0);
    const limited = matchedMails.length > safeMax;
    const batch = matchedMails.slice(0, safeMax);
    const previews = [];
    let sent = 0;
    let targetGroupId = directCfg.groupId || "";

    let zaloApi = api;
    if (!dryRun && batch.length > 0) {
        if (!zaloApi) {
            if (!(await hasSavedSession())) {
                throw new Error("Chưa có phiên đăng nhập Zalo để gửi Nhắc Mail To. Vui lòng quét QR trước.");
            }
            zaloApi = await loginZaloFromSession();
        }
        targetGroupId = await resolveDirectMailGroupId(zaloApi, directCfg);
    }

    for (const mail of batch) {
        let cardImg = null;
        if (directCfg.sendAsImage !== false) {
            cardImg = await renderDirectMailCardImage(mail, directCfg);
        }

        let zaloPayload;
        let previewMsg;
        let previewStyles = [];
        let imageDataUrl = "";

        if (cardImg && cardImg.buffer && cardImg.buffer.length > 0) {
            const shortCap = buildDirectToMailShortCaption(mail);
            const filename = `nhac_mail_${mail.uid || Date.now()}.png`;
            zaloPayload = {
                msg: shortCap,
                attachments: [
                    {
                        data: cardImg.buffer,
                        filename,
                        metadata: {
                            totalSize: cardImg.buffer.length,
                            width: cardImg.width,
                            height: cardImg.height,
                        },
                    },
                ],
            };
            previewMsg = `${shortCap}\n[Ảnh nội dung mail gọn: ${filename} (${cardImg.width}x${cardImg.height})]`;
            imageDataUrl = `data:image/png;base64,${cardImg.imageBase64}`;
        } else {
            const zaloMsg = buildDirectToMailZaloMessage(mail, directCfg);
            zaloPayload = zaloMsg;
            previewMsg = zaloMsg.msg;
            previewStyles = zaloMsg.styles || [];
        }

        const previewEntry = {
            mailType: "direct_to_mail",
            ruleName: mail.matchedRole || describeDirectMailRule(directCfg),
            targetGroupName: directCfg.groupName || DEFAULT_DIRECT_TO_MAIL_CONFIG.groupName,
            date: mail.date,
            msg: previewMsg,
            styles: previewStyles,
            mentions: [],
            urgency: 0,
            hasAtAll: false,
            caseCount: 1,
            sent: false,
            sentAt: null,
            ...(imageDataUrl ? { imageDataUrl } : {}),
        };

        if (!dryRun) {
            const sendRes = await sendAlertToGroup(zaloApi, targetGroupId, zaloPayload);
            const sentIso = new Date().toISOString();
            previewEntry.sent = true;
            previewEntry.sentAt = sentIso;
            await saveSentId(mail.dedupeKey);
            if (directCfg.ackTrackingEnabled !== false) {
                try {
                    recordSentDirectMail({
                        id: mail.dedupeKey,
                        uid: mail.uid,
                        messageId: mail.messageId,
                        groupId: targetGroupId,
                        msgIds: extractZaloMsgIds(sendRes),
                        roleTag: mail.matchedRole || "TO",
                        sender: mail.sender,
                        subject: mail.subject,
                        sentAt: sentIso,
                    });
                } catch (ackErr) {
                    console.warn(`[direct-to-mail] Không ghi được sổ theo dõi Like: ${ackErr?.message || ackErr}`);
                }
            }
            sent += 1;
        }

        previews.push(previewEntry);
    }

    return {
        found: matchedMails.length,
        processed: batch.length,
        sent,
        limited,
        hasAtAll: false,
        targetGroupId,
        targetGroupName: directCfg.groupName || DEFAULT_DIRECT_TO_MAIL_CONFIG.groupName,
        previews,
    };
}

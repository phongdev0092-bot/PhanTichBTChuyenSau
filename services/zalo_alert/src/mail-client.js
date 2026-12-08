import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { config } from "./config.js";
import { loadSentIds, saveSentId } from "./storage.js";

export { saveSentId };

function createImapClient() {
    return new ImapFlow({
        host: config.imap.host,
        port: config.imap.port,
        secure: config.imap.secure,
        auth: {
            user: config.imap.user,
            pass: config.imap.pass,
        },
        logger: false,
    });
}

function isInsideV5Subject(subject = "") {
    const upper = subject.toUpperCase();
    return (
        upper.includes(config.subjectPrefix.toUpperCase()) &&
        config.subjectPatterns.some((pattern) => upper.includes(pattern.toUpperCase()))
    );
}

function isSocSrSubject(subject = "") {
    const norm = String(subject || "").normalize("NFC");
    const upper = norm.toUpperCase();
    if (!upper.includes(config.socSr.prefix.normalize("NFC").toUpperCase())) return false;
    const match = norm.match(/LẦN\s+(\d+)/i);
    if (!match) return false;
    return Number(match[1]) >= config.socSr.minCount;
}

function isTargetSubject(subject = "") {
    return isInsideV5Subject(subject) || isSocSrSubject(subject);
}

function matchesSocSrAssignee(text = "", html = "") {
    const combined = `${text}\n${html}`.normalize("NFC").toLowerCase();
    return config.socSr.assigneeKeywords.some((kw) =>
        combined.includes(String(kw || "").normalize("NFC").toLowerCase())
    );
}

/**
 * Kết nối IMAP, tìm các email khớp tiêu đề Inside New V5.
 * Mặc định quét các email trong 60 phút gần nhất (kể cả đã đọc trên Outlook)
 * và chống gửi trùng bằng Message-ID trong data/sent-ids.json.
 */
export async function fetchPendingWarningEmails({ since = null, ignoreSentCache = false, maxAgeMinutes = 15 } = {}) {
    const client = createImapClient();
    const sentIds = ignoreSentCache ? new Set() : new Set(await loadSentIds());
    const results = [];

    await client.connect();
    const lock = await client.getMailboxLock("INBOX");

    try {
        const todayStart = new Date();
        todayStart.setHours(0, 0, 0, 0);
        const searchSince = since || todayStart;

        const uids = await client.search({ since: searchSince }, { uid: true });
        if (!uids || uids.length === 0) {
            return [];
        }

        const sortedUids = [...uids].sort((a, b) => a - b);
        const recentUids = sortedUids.slice(-200);
        const cutoffTime = maxAgeMinutes ? Date.now() - maxAgeMinutes * 60 * 1000 : 0;

        // Pass 1: Chỉ lấy envelope + internalDate (rất nhẹ, ~0.3s) để lọc đúng tiêu đề & thời gian
        const candidateUids = [];
        const metaByUid = new Map();
        for await (const msg of client.fetch(
            recentUids,
            { uid: true, envelope: true, internalDate: true },
            { uid: true }
        )) {
            const subject = msg.envelope?.subject || "";
            if (!isTargetSubject(subject)) continue;

            const envTs = msg.envelope?.date ? new Date(msg.envelope.date).getTime() : 0;
            const intTs = msg.internalDate ? new Date(msg.internalDate).getTime() : 0;
            const effectiveTs = Math.max(envTs || 0, intTs || 0) || Date.now();
            if (cutoffTime && effectiveTs < cutoffTime) continue;

            const envMsgId = msg.envelope?.messageId || "";
            if (envMsgId && sentIds.has(envMsgId)) continue;

            candidateUids.push(msg.uid);
            metaByUid.set(msg.uid, { subject, envelopeDate: msg.envelope?.date || msg.internalDate || new Date() });
        }

        if (candidateUids.length === 0) {
            return [];
        }

        // Pass 2: Chỉ tải nội dung raw (source) cho những mail thực sự khớp
        for await (const msg of client.fetch(
            candidateUids,
            { uid: true, envelope: true, source: true },
            { uid: true }
        )) {
            const meta = metaByUid.get(msg.uid) || {};
            const subject = msg.envelope?.subject || meta.subject || "";
            const parsed = await simpleParser(msg.source);
            const html = typeof parsed.html === "string" ? parsed.html : "";
            const text = parsed.text || "";

            // Nếu là mail [SOC - SR], chỉ lấy khi có Đề nghị Nguyễn Hồng Phong (phuongnam.phongnh5)
            if (isSocSrSubject(parsed.subject || subject) && !matchesSocSrAssignee(text, html)) {
                continue;
            }

            const messageId = parsed.messageId || `uid-${msg.uid}`;

            if (sentIds.has(messageId)) {
                continue;
            }

            results.push({
                uid: msg.uid,
                messageId,
                subject: parsed.subject || subject,
                date: parsed.date || msg.envelope?.date || meta.envelopeDate || new Date(),
                html,
                text,
            });
        }
    } finally {
        lock.release();
        await client.logout();
    }

    return results;
}

/**
 * Đánh dấu các UID đã xử lý thành công là \Seen trên IMAP.
 */
export async function markEmailsSeen(uids = []) {
    if (!uids.length) return;
    const client = createImapClient();
    await client.connect();
    const lock = await client.getMailboxLock("INBOX");

    try {
        await client.messageFlagsAdd(uids, ["\\Seen"], { uid: true });
    } finally {
        lock.release();
        await client.logout();
    }
}

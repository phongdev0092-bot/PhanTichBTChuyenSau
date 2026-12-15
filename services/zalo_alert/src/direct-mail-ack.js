import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { config, RUNTIME_DIR } from "./config.js";
import { hasSavedSession, loginZaloFromSession, findGroupByName, sendAlertToGroup } from "./zalo-client.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RENDER_ACK_SCRIPT = path.join(__dirname, "render_mail_ack_summary.py");
const ACK_STORE_PATH = path.join(RUNTIME_DIR, "direct-mail-ack.json");

const DEFAULT_ACK_USER_NAME = "Phong Nguyễn";
const DEFAULT_ACK_USER_UID = "1844505233202149694";
const RETENTION_DAYS = 7;

function normCmp(str = "") {
    return String(str || "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[đĐ]/g, "d")
        .replace(/\s+/g, " ")
        .trim()
        .toLowerCase();
}

export function getVnDateKey(dateObj = new Date()) {
    const d = dateObj instanceof Date ? dateObj : new Date(dateObj || Date.now());
    try {
        return new Intl.DateTimeFormat("en-CA", {
            timeZone: config.schedule.timezone || "Asia/Ho_Chi_Minh",
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
        }).format(d);
    } catch {
        return d.toISOString().slice(0, 10);
    }
}

function formatVnHm(dateObj = new Date()) {
    const d = dateObj instanceof Date ? dateObj : new Date(dateObj || Date.now());
    try {
        return d.toLocaleTimeString("vi-VN", {
            timeZone: config.schedule.timezone || "Asia/Ho_Chi_Minh",
            hour12: false,
            hour: "2-digit",
            minute: "2-digit",
        });
    } catch {
        return "";
    }
}

function formatVnDateLabel(dateObj = new Date()) {
    const d = dateObj instanceof Date ? dateObj : new Date(dateObj || Date.now());
    try {
        return d.toLocaleDateString("vi-VN", {
            timeZone: config.schedule.timezone || "Asia/Ho_Chi_Minh",
            day: "2-digit",
            month: "2-digit",
            year: "numeric",
        });
    } catch {
        return "";
    }
}

export function loadAckStore() {
    try {
        const raw = fs.readFileSync(ACK_STORE_PATH, "utf8");
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && Array.isArray(parsed.items)) {
            return {
                items: parsed.items,
                lastDigestAt: parsed.lastDigestAt || null,
                lastDigestTs: Number(parsed.lastDigestTs || 0),
                lastDigestDate: parsed.lastDigestDate || "",
            };
        }
    } catch {
        // chưa có file
    }
    return { items: [], lastDigestAt: null, lastDigestTs: 0, lastDigestDate: "" };
}

export function saveAckStore(store) {
    fs.mkdirSync(RUNTIME_DIR, { recursive: true });
    const cutoff = Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000;
    const pruned = (Array.isArray(store.items) ? store.items : []).filter((it) => {
        const ts = it?.sentAt ? new Date(it.sentAt).getTime() : Date.now();
        return Number.isFinite(ts) ? ts >= cutoff : true;
    });
    const payload = {
        items: pruned.slice(-500),
        lastDigestAt: store.lastDigestAt || null,
        lastDigestTs: Number(store.lastDigestTs || 0),
        lastDigestDate: store.lastDigestDate || "",
        updatedAt: new Date().toISOString(),
    };
    const tmpPath = path.join(RUNTIME_DIR, `.direct-mail-ack.tmp.${process.pid}.${Date.now()}`);
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), "utf8");
    fs.renameSync(tmpPath, ACK_STORE_PATH);
    return payload;
}

/**
 * Trích xuất toàn bộ msgId (dạng string) từ kết quả `api.sendMessage(...)` của zca-js.
 */
export function extractZaloMsgIds(sendRes) {
    const ids = new Set();
    if (!sendRes || typeof sendRes !== "object") return [];
    if (sendRes.message && sendRes.message.msgId !== undefined && sendRes.message.msgId !== null) {
        ids.add(String(sendRes.message.msgId));
    }
    if (Array.isArray(sendRes.attachment)) {
        for (const att of sendRes.attachment) {
            if (att && att.msgId !== undefined && att.msgId !== null) {
                ids.add(String(att.msgId));
            }
        }
    }
    if (sendRes.msgId !== undefined && sendRes.msgId !== null) {
        ids.add(String(sendRes.msgId));
    }
    return [...ids].filter(Boolean);
}

export function normalizeMessageId(id = "") {
    return String(id || "")
        .trim()
        .replace(/^<+/, "")
        .replace(/>+$/, "")
        .trim()
        .toLowerCase();
}

/**
 * Ghi nhận 1 mail nhắc vừa gửi vào nhóm `Nhắc Mail To PhongNH5` để theo dõi Like xác nhận.
 */
export function recordSentDirectMail({
    id,
    uid = null,
    messageId = "",
    groupId,
    msgIds = [],
    roleTag = "TO",
    sender = "",
    subject = "",
    sentAt = new Date().toISOString(),
}) {
    const store = loadAckStore();
    const sentDate = new Date(sentAt);
    const dateKey = getVnDateKey(sentDate);
    const cleanMsgIds = [...new Set((msgIds || []).map((x) => String(x || "").trim()).filter(Boolean))];
    const itemId = String(id || cleanMsgIds[0] || `mail-${Date.now()}`);
    const cleanUid = Number.isFinite(Number(uid)) && Number(uid) > 0 ? Number(uid) : null;
    const cleanMessageId = normalizeMessageId(messageId || (itemId.startsWith("to_mail:") ? itemId.slice(8) : ""));

    const existingIdx = store.items.findIndex((x) => x.id === itemId);
    const record = {
        id: itemId,
        uid: cleanUid,
        messageId: cleanMessageId,
        dateKey,
        groupId: String(groupId || ""),
        msgIds: cleanMsgIds,
        roleTag: String(roleTag || "TO").normalize("NFC").trim(),
        sender: String(sender || "").normalize("NFC").trim(),
        subject: String(subject || "(Không có tiêu đề)").normalize("NFC").trim(),
        sentAt: sentDate.toISOString(),
        sentTime: formatVnHm(sentDate),
        acked: false,
        ackedAt: null,
        ackedTime: "",
        ackedByUid: "",
        ackedByName: "",
        ackedIcon: "",
        ackSource: "",
    };

    if (existingIdx >= 0) {
        const prev = store.items[existingIdx];
        store.items[existingIdx] = {
            ...record,
            uid: cleanUid ?? prev.uid ?? null,
            messageId: cleanMessageId || prev.messageId || "",
            msgIds: [...new Set([...(prev.msgIds || []), ...cleanMsgIds])],
            acked: Boolean(prev.acked),
            ackedAt: prev.ackedAt || null,
            ackedTime: prev.ackedTime || "",
            ackedByUid: prev.ackedByUid || "",
            ackedByName: prev.ackedByName || "",
            ackedIcon: prev.ackedIcon || "",
            ackSource: prev.ackSource || "",
        };
    } else {
        store.items.push(record);
    }

    saveAckStore(store);
    return record;
}

/**
 * Lấy danh sách các mail nhắc hôm nay vẫn chưa được xác nhận (chưa Like và chưa tự xác nhận do trả lời mail).
 */
export function getUnackedTodayItems(dateKey = getVnDateKey()) {
    const store = loadAckStore();
    return store.items.filter((it) => it.dateKey === dateKey && !it.acked);
}

/**
 * Tự động đánh dấu "Đã xác nhận" cho các mail nhắc hôm nay đã được trả lời trên Outlook/Webmail
 * (dựa theo UID có cờ \Answered hoặc Message-ID khớp In-Reply-To / References trong Sent).
 */
export function markDirectMailsReplied({
    answeredUids = [],
    answeredMsgIds = [],
    dateKey = getVnDateKey(),
    nowMs = Date.now(),
} = {}) {
    const uidSet = new Set(
        (Array.isArray(answeredUids) ? answeredUids : [...(answeredUids || [])])
            .map((u) => Number(u))
            .filter((u) => Number.isFinite(u) && u > 0)
    );
    const msgIdSet = new Set(
        (Array.isArray(answeredMsgIds) ? answeredMsgIds : [...(answeredMsgIds || [])])
            .map((m) => normalizeMessageId(m))
            .filter(Boolean)
    );
    if (uidSet.size === 0 && msgIdSet.size === 0) {
        return { updated: 0, itemIds: [] };
    }

    const store = loadAckStore();
    const ackDate = new Date(nowMs);
    const updatedIds = [];

    for (const item of store.items) {
        if (item.dateKey !== dateKey || item.acked) continue;
        const itemUid = Number(item.uid);
        const itemMsgId = normalizeMessageId(
            item.messageId || (String(item.id || "").startsWith("to_mail:") ? String(item.id).slice(8) : "")
        );
        const hitUid = Number.isFinite(itemUid) && itemUid > 0 && uidSet.has(itemUid);
        const hitMsgId = Boolean(itemMsgId) && msgIdSet.has(itemMsgId);
        if (!hitUid && !hitMsgId) continue;

        item.acked = true;
        item.ackedAt = ackDate.toISOString();
        item.ackedTime = formatVnHm(ackDate);
        item.ackedByUid = "";
        item.ackedByName = "Đã trả lời mail";
        item.ackedIcon = "↩️";
        item.ackSource = "mail_reply";
        updatedIds.push(item.id);
    }

    if (updatedIds.length > 0) {
        saveAckStore(store);
    }
    return { updated: updatedIds.length, itemIds: updatedIds };
}

/**
 * Xác định tập Zalo UID được phép xác nhận Like (mặc định Phong Nguyễn: 1844505233202149694).
 */
export function resolveAllowedAckUids(directCfg = config.directToMail || {}) {
    const uids = new Set();
    const targetName = normCmp(directCfg.ackUserName || DEFAULT_ACK_USER_NAME);

    if (Array.isArray(directCfg.ackUserIds)) {
        for (const u of directCfg.ackUserIds) {
            const s = String(u || "").trim();
            if (/^\d{5,30}$/.test(s)) uids.add(s);
        }
    }
    if (config.sheet?.fallbackZaloId && /^\d{5,30}$/.test(String(config.sheet.fallbackZaloId).trim())) {
        uids.add(String(config.sheet.fallbackZaloId).trim());
    }

    // Đọc thêm từ ktv-map.json và group-members.json theo tên "Phong Nguyễn" / "Nguyễn Hồng Phong"
    try {
        const km = JSON.parse(fs.readFileSync(config.storage.ktvMapPath, "utf8"));
        if (km && typeof km === "object") {
            for (const [name, uid] of Object.entries(km)) {
                const nn = normCmp(name);
                if (nn === targetName || nn.includes("nguyen hong phong")) {
                    const s = String(uid || "").trim();
                    if (/^\d{5,30}$/.test(s)) uids.add(s);
                }
            }
        }
    } catch {
        // ignore
    }

    try {
        const gm = JSON.parse(fs.readFileSync(config.storage.groupMembersPath, "utf8"));
        const members = Array.isArray(gm?.members) ? gm.members : Array.isArray(gm) ? gm : [];
        for (const m of members) {
            const dn = normCmp(m?.displayName || m?.zaloName || "");
            if (dn && dn === targetName) {
                const s = String(m?.id || m?.uid || "").trim();
                if (/^\d{5,30}$/.test(s)) uids.add(s);
            }
        }
    } catch {
        // ignore
    }

    if (uids.size === 0) {
        uids.add(DEFAULT_ACK_USER_UID);
    }
    return uids;
}

/**
 * Xử lý 1 sự kiện Reaction từ `zca-js` (`api.listener.on("reaction")` hoặc `"old_reactions"`).
 * Trả về `{ matched: boolean, acked: boolean, itemId?: string }`.
 */
export function handleZaloReactionEvent(reaction, directCfg = config.directToMail || {}) {
    if (!reaction || !reaction.data) return { matched: false, acked: false };
    if (directCfg.ackTrackingEnabled === false) return { matched: false, acked: false };

    const targetGroupId = String(directCfg.groupId || "").trim();
    const threadId = String(reaction.threadId || reaction.data.idTo || "").trim();
    if (targetGroupId && threadId && threadId !== targetGroupId) {
        return { matched: false, acked: false };
    }

    const uidFrom = String(reaction.data.uidFrom || "").trim();
    const dName = String(reaction.data.dName || "").normalize("NFC").trim();
    const allowedUids = resolveAllowedAckUids(directCfg);
    const targetNameNorm = normCmp(directCfg.ackUserName || DEFAULT_ACK_USER_NAME);

    const isAllowedUser =
        (uidFrom && allowedUids.has(uidFrom)) ||
        (dName && targetNameNorm && normCmp(dName) === targetNameNorm);

    if (!isAllowedUser) {
        return { matched: false, acked: false };
    }

    const content = reaction.data.content || {};
    const rMsgList = Array.isArray(content.rMsg) ? content.rMsg : [];
    const targetMsgIds = rMsgList
        .map((m) => String(m?.gMsgID || m?.cMsgID || "").trim())
        .filter(Boolean);

    if (targetMsgIds.length === 0) {
        return { matched: false, acked: false };
    }

    const rIcon = String(content.rIcon ?? "").trim();
    const rType = Number(content.rType);
    // Khi người dùng bỏ reaction, Zalo gửi rIcon = "" hoặc rType = -1
    const isPositiveAck = Boolean(rIcon) && rType !== -1;

    const store = loadAckStore();
    let changed = false;
    let matchedItemId = "";

    for (const item of store.items) {
        const itemMsgIds = Array.isArray(item.msgIds) ? item.msgIds.map(String) : [];
        const hit = targetMsgIds.some((mid) => itemMsgIds.includes(mid));
        if (!hit) continue;

        matchedItemId = item.id;
        if (isPositiveAck) {
            const ackDate = reaction.data.ts ? new Date(Number(reaction.data.ts) || Date.now()) : new Date();
            item.acked = true;
            item.ackedAt = ackDate.toISOString();
            item.ackedTime = formatVnHm(ackDate);
            item.ackedByUid = uidFrom;
            item.ackedByName = dName || directCfg.ackUserName || DEFAULT_ACK_USER_NAME;
            item.ackedIcon = rIcon;
            item.ackSource = "zalo_like";
            changed = true;
        } else if (item.acked && item.ackSource !== "mail_reply") {
            item.acked = false;
            item.ackedAt = null;
            item.ackedTime = "";
            item.ackedIcon = "";
            item.ackSource = "";
            changed = true;
        }
    }

    if (changed) {
        saveAckStore(store);
    }

    return { matched: Boolean(matchedItemId), acked: isPositiveAck, itemId: matchedItemId };
}

export function getTodayAckSummary(dateKey = getVnDateKey(), directCfg = config.directToMail || {}) {
    const store = loadAckStore();
    const todayItems = store.items
        .filter((it) => it.dateKey === dateKey)
        .sort((a, b) => String(a.sentAt || "").localeCompare(String(b.sentAt || "")));

    const ackedItems = todayItems.filter((it) => Boolean(it.acked));
    const unackedItems = todayItems.filter((it) => !it.acked);

    return {
        dateKey,
        dateLabel: formatVnDateLabel(new Date(`${dateKey}T00:00:00+07:00`)),
        timeLabel: formatVnHm(new Date()),
        groupName: directCfg.groupName || "Nhắc Mail To PhongNH5",
        ackUserName: directCfg.ackUserName || DEFAULT_ACK_USER_NAME,
        total: todayItems.length,
        ackedCount: ackedItems.length,
        unackedCount: unackedItems.length,
        ackedItems,
        unackedItems,
        lastDigestAt: store.lastDigestAt || null,
        lastDigestTs: Number(store.lastDigestTs || 0),
    };
}

export function buildAckDigestCaption(summary) {
    const repliedCount = (summary.ackedItems || []).filter((it) => it.ackSource === "mail_reply").length;
    const ackDetail =
        repliedCount > 0 ? ` (gồm ${repliedCount} mail đã trả lời trực tiếp)` : "";
    const lines = [
        `📊 [TỔNG HỢP XÁC NHẬN MAIL — ${summary.timeLabel} · ${summary.dateLabel}]`,
        `✅ Đã xác nhận (Like / Đã trả lời): ${summary.ackedCount}/${summary.total} mail${ackDetail}`,
        `⏳ Chưa xác nhận: ${summary.unackedCount} mail`,
    ];

    if (summary.unackedItems.length > 0) {
        lines.push("");
        lines.push("📌 Danh sách tiêu đề mail CHƯA XÁC NHẬN:");
        const shown = summary.unackedItems.slice(0, 15);
        shown.forEach((it, idx) => {
            const sub = String(it.subject || "(Không có tiêu đề)").slice(0, 120);
            lines.push(`  ${idx + 1}. [${it.sentTime || "--:--"}] ${sub}`);
        });
        if (summary.unackedItems.length > shown.length) {
            lines.push(`  ... và ${summary.unackedItems.length - shown.length} mail chưa xác nhận khác (xem ảnh đính kèm).`);
        }
        lines.push("");
        lines.push(`👉 Anh ${summary.ackUserName} thả 👍 (Like) vào ảnh mail tương ứng hoặc trả lời mail để xác nhận nhé!`);
    } else {
        lines.push("");
        lines.push("🎉 Tuyệt vời! Toàn bộ email nhắc hôm nay đều đã được Like hoặc trả lời xác nhận.");
    }

    return lines.join("\n");
}

export async function renderAckSummaryImage(summary) {
    const payloadJson = JSON.stringify({
        dateLabel: summary.dateLabel,
        timeLabel: summary.timeLabel,
        groupName: summary.groupName,
        ackUserName: summary.ackUserName,
        total: summary.total,
        ackedCount: summary.ackedCount,
        unackedCount: summary.unackedCount,
        unackedItems: summary.unackedItems.map((it) => ({
            sentTime: it.sentTime,
            roleTag: it.roleTag,
            subject: it.subject,
            sender: it.sender,
        })),
        ackedItems: summary.ackedItems.map((it) => ({
            sentTime: it.sentTime,
            ackedTime: it.ackedTime,
            roleTag: it.roleTag,
            subject: it.subject,
            sender: it.sender,
        })),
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
            proc = spawn(pythonBin, [RENDER_ACK_SCRIPT], {
                stdio: ["pipe", "pipe", "pipe"],
                windowsHide: true,
                env: {
                    ...process.env,
                    PYTHONUTF8: "1",
                    PYTHONIOENCODING: "utf-8",
                },
            });
        } catch (err) {
            console.warn(`[direct-mail-ack] Không gọi được Python render ảnh tổng hợp: ${err?.message || err}`);
            done(null);
            return;
        }

        const timer = setTimeout(() => {
            try {
                proc.kill();
            } catch {
                // ignore
            }
            done(null);
        }, 10000);

        const outChunks = [];
        proc.stdout.on("data", (c) => outChunks.push(c));
        proc.on("error", () => {
            clearTimeout(timer);
            done(null);
        });
        proc.on("close", (code) => {
            clearTimeout(timer);
            if (code !== 0) {
                done(null);
                return;
            }
            try {
                const parsed = JSON.parse(Buffer.concat(outChunks).toString("utf8").trim());
                if (parsed?.ok && parsed.imageBase64) {
                    done({
                        width: Number(parsed.width) || 1160,
                        height: Number(parsed.height) || 500,
                        imageBase64: parsed.imageBase64,
                        buffer: Buffer.from(parsed.imageBase64, "base64"),
                    });
                    return;
                }
            } catch {
                // ignore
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

export async function runDirectMailAckDigest({
    directConfig = null,
    dryRun = false,
    api = null,
    onlyIfHasItems = true,
} = {}) {
    const directCfg = directConfig || config.directToMail || {};
    const summary = getTodayAckSummary(getVnDateKey(), directCfg);

    if (onlyIfHasItems && summary.total === 0) {
        return { ok: true, skipped: true, reason: "Hôm nay chưa có email nhắc nào.", summary };
    }

    const caption = buildAckDigestCaption(summary);
    const img = await renderAckSummaryImage(summary);

    if (dryRun) {
        return {
            ok: true,
            dryRun: true,
            sent: 0,
            summary,
            caption,
            imageDataUrl: img ? `data:image/png;base64,${img.imageBase64}` : "",
        };
    }

    let zaloApi = api;
    if (!zaloApi) {
        if (!(await hasSavedSession())) {
            throw new Error("Chưa có phiên đăng nhập Zalo để gửi tổng hợp xác nhận mail.");
        }
        zaloApi = await loginZaloFromSession();
    }

    let targetGroupId = String(directCfg.groupId || "").trim();
    if (!targetGroupId) {
        const { matched } = await findGroupByName(zaloApi, directCfg.groupName || "Nhắc Mail To PhongNH5");
        if (!matched?.id) {
            throw new Error(`Không tìm thấy nhóm Zalo "${directCfg.groupName || "Nhắc Mail To PhongNH5"}".`);
        }
        targetGroupId = String(matched.id);
    }

    const payload =
        img && img.buffer && img.buffer.length > 0
            ? {
                  msg: caption,
                  attachments: [
                      {
                          data: img.buffer,
                          filename: `tong_hop_xac_nhan_mail_${summary.dateKey.replace(/-/g, "")}.png`,
                          metadata: {
                              totalSize: img.buffer.length,
                              width: img.width,
                              height: img.height,
                          },
                      },
                  ],
              }
            : { msg: caption };

    await sendAlertToGroup(zaloApi, targetGroupId, payload);

    const store = loadAckStore();
    store.lastDigestAt = new Date().toISOString();
    store.lastDigestTs = Date.now();
    store.lastDigestDate = summary.dateKey;
    saveAckStore(store);

    return {
        ok: true,
        dryRun: false,
        sent: 1,
        groupId: targetGroupId,
        groupName: directCfg.groupName || "Nhắc Mail To PhongNH5",
        summary,
        caption,
        imageDataUrl: img ? `data:image/png;base64,${img.imageBase64}` : "",
    };
}

/**
 * Kiểm tra đã đến chu kỳ 60 phút để gửi báo cáo tổng hợp xác nhận Like chưa.
 */
export function isAckDigestDue(directCfg = config.directToMail || {}, nowMs = Date.now()) {
    if (directCfg.enabled === false || directCfg.ackTrackingEnabled === false) return false;
    const intervalMin = Math.max(10, Math.min(360, Number(directCfg.ackDigestIntervalMinutes || 60)));
    const store = loadAckStore();
    const todayKey = getVnDateKey(new Date(nowMs));
    const todayItems = store.items.filter((it) => it.dateKey === todayKey);
    if (todayItems.length === 0) return false;

    // Nếu chưa gửi tổng hợp nào trong hôm nay -> đợi ít nhất 60p kể từ mail đầu tiên hôm nay (hoặc gửi ngay nếu đã đủ 60p)
    if (store.lastDigestDate !== todayKey || !store.lastDigestTs) {
        const earliestTs = Math.min(
            ...todayItems.map((it) => (it.sentAt ? new Date(it.sentAt).getTime() : nowMs))
        );
        return nowMs - earliestTs >= intervalMin * 60 * 1000;
    }

    return nowMs - Number(store.lastDigestTs) >= intervalMin * 60 * 1000;
}

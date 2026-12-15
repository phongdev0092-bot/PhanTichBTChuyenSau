import http from "node:http";
import net from "node:net";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import cron from "node-cron";
import { Zalo, LoginQRCallbackEventType, ThreadType } from "zca-js";
import { config, RUNTIME_DIR, saveRuntimeOverrides, loadRuntimeOverrides } from "./config.js";
import { runScanAndNotify } from "./scanner.js";
import { hasSavedSession, loginZaloFromSession, findGroupByName, sendAlertToGroup } from "./zalo-client.js";
import { syncSheetToCache, fetchStaffSheetMaps } from "./sheet-lookup.js";
import { loadMemberContext, findMemberForKtv } from "./member-matcher.js";
import { parseWarningEmail } from "./mail-parser.js";
import { buildZaloAlertMessage } from "./formatter.js";
import { buildFormattedZaloText, buildCustomRuleMessage } from "./custom-rules.js";
import {
    DEFAULT_DIRECT_TO_MAIL_CONFIG,
    buildDirectToMailZaloMessage,
    runDirectToMailScan,
    sanitizeDirectToMailConfig,
    syncRepliedAckFromImap,
} from "./direct-to-mail.js";
import {
    getTodayAckSummary,
    handleZaloReactionEvent,
    isAckDigestDue,
    renderAckSummaryImage,
    runDirectMailAckDigest,
} from "./direct-mail-ack.js";

const SIDECAR_TOKEN = process.env.ZALO_SIDECAR_TOKEN || "";
if (!SIDECAR_TOKEN) {
    console.error("[sidecar] Missing ZALO_SIDECAR_TOKEN");
    process.exit(1);
}

const HOST = "127.0.0.1";
const PORT = Number(process.env.ZALO_SIDECAR_PORT || 0);
const LIVE_SEND_ALLOWED = (process.env.ZALO_LIVE_SEND || "false").trim().toLowerCase() === "true";
const AUTOSTART_SCHEDULE = (process.env.ZALO_AUTOSTART_SCHEDULE || "false").trim().toLowerCase() === "true";
const MAX_SEND_PER_SCAN = Math.max(1, Number(process.env.ZALO_MAX_SEND_PER_SCAN || 20) || 20);
const MAX_SEND_PER_HOUR = Math.max(1, Number(process.env.ZALO_MAX_SEND_PER_HOUR || 60) || 60);
const HOURLY_SENDS_PATH = path.join(RUNTIME_DIR, "hourly-sends.json");
const MAX_JSON_BODY_BYTES = 256 * 1024;

let activeZaloApi = null;
let scanInProgress = false;
let cronTask = null;
let scheduleEnabled = false;
let lastScanAt = null;
let nextScanAt = null;
let qrState = {
    state: "idle",
    expiresAt: null,
    displayName: "",
    error: "",
};

function ensureRuntimeDir() {
    fs.mkdirSync(RUNTIME_DIR, { recursive: true });
}

async function atomicWriteFile(targetPath, content) {
    ensureRuntimeDir();
    const dir = path.dirname(targetPath);
    const tmpPath = path.join(dir, `.${path.basename(targetPath)}.tmp.${process.pid}.${Date.now()}`);
    await fsp.writeFile(tmpPath, content, "utf8");
    await fsp.rename(tmpPath, targetPath);
}

function loadHourlySendTimestamps() {
    try {
        const raw = fs.readFileSync(HOURLY_SENDS_PATH, "utf8");
        const arr = JSON.parse(raw);
        if (!Array.isArray(arr)) return [];
        const cutoff = Date.now() - 60 * 60 * 1000;
        return arr.filter((ts) => typeof ts === "number" && ts >= cutoff);
    } catch {
        return [];
    }
}

async function recordHourlySends(count) {
    if (!count || count <= 0) return;
    const now = Date.now();
    const list = loadHourlySendTimestamps();
    for (let i = 0; i < count; i++) {
        list.push(now);
    }
    await atomicWriteFile(HOURLY_SENDS_PATH, JSON.stringify(list));
}

function getHourlyQuotaState() {
    const recent = loadHourlySendTimestamps();
    return {
        sentLastHour: recent.length,
        maxSendPerHour: MAX_SEND_PER_HOUR,
        hourlyLimitReached: recent.length >= MAX_SEND_PER_HOUR,
    };
}

function checkSentIdsIntegrity() {
    const overrides = loadRuntimeOverrides();
    const hasLiveSentEver = Boolean(overrides.hasLiveSentEver);
    const exists = fs.existsSync(config.storage.sentIdsPath);
    if (!exists) {
        return hasLiveSentEver
            ? { ok: false, reason: "MISSING_SENT_IDS" }
            : { ok: true, reason: "" };
    }
    try {
        const parsed = JSON.parse(fs.readFileSync(config.storage.sentIdsPath, "utf8"));
        if (!Array.isArray(parsed)) {
            return { ok: false, reason: "CORRUPTED_SENT_IDS" };
        }
        return { ok: true, reason: "" };
    } catch {
        return { ok: false, reason: "CORRUPTED_SENT_IDS" };
    }
}

function isPidAlive(pid) {
    if (!pid || typeof pid !== "number" || pid <= 0) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}

function isPortListening(port, host = HOST, timeoutMs = 400) {
    const p = Number(port);
    if (!Number.isInteger(p) || p <= 0 || p > 65535) return Promise.resolve(false);
    return new Promise((resolve) => {
        let settled = false;
        const finish = (val) => {
            if (settled) return;
            settled = true;
            socket.destroy();
            resolve(val);
        };
        const socket = net.createConnection({ host, port: p });
        socket.setTimeout(timeoutMs);
        socket.once("connect", () => finish(true));
        socket.once("timeout", () => finish(false));
        socket.once("error", () => finish(false));
    });
}

async function acquireLock(boundPort) {
    ensureRuntimeDir();
    const lockPath = config.storage.lockPath;
    if (fs.existsSync(lockPath)) {
        try {
            const existing = JSON.parse(fs.readFileSync(lockPath, "utf8"));
            if (existing?.pid && existing.pid !== process.pid && isPidAlive(existing.pid)) {
                const existingPort = Number(existing.port || 0);
                const portActive = existingPort > 0 ? await isPortListening(existingPort) : true;
                if (portActive) {
                    throw new Error(`Sidecar instance already running (pid=${existing.pid}, port=${existingPort})`);
                }
                console.warn(
                    `[sidecar] Stale lock detected (pid=${existing.pid}, port=${existingPort} not listening — likely OS PID reuse). Reclaiming lock.`
                );
            }
        } catch (err) {
            if (err.message.includes("already running")) throw err;
        }
    }
    fs.writeFileSync(
        lockPath,
        JSON.stringify({ pid: process.pid, port: boundPort, startedAt: new Date().toISOString() }, null, 2),
        "utf8"
    );
}

function releaseLock() {
    try {
        if (fs.existsSync(config.storage.lockPath)) {
            const existing = JSON.parse(fs.readFileSync(config.storage.lockPath, "utf8"));
            if (existing?.pid === process.pid) {
                fs.unlinkSync(config.storage.lockPath);
            }
        }
    } catch {
        // ignore
    }
}

async function deleteQrFileSafe() {
    try {
        await fsp.unlink(config.zalo.qrPath);
    } catch {
        // ignore
    }
}

function computeNextCronIso() {
    if (!scheduleEnabled) return null;
    const now = Date.now();
    const oneMin = 60 * 1000;
    const nextMs = Math.ceil((now + 1000) / oneMin) * oneMin;
    return new Date(nextMs).toISOString();
}

function formatLocalDateYmd(isoStr) {
    if (!isoStr) return "";
    try {
        return new Intl.DateTimeFormat("en-CA", {
            timeZone: config.schedule.timezone || "Asia/Ho_Chi_Minh",
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
        }).format(new Date(isoStr));
    } catch {
        return String(isoStr).slice(0, 10);
    }
}

function deriveZaloSendStatus(entry) {
    if (entry.zaloSendStatus) return entry.zaloSendStatus;
    if (entry.status === "error") return "error";
    if (entry.status === "busy") return "busy";
    if (entry.status === "hourly_limit" || entry.status === "fallback_dry_run") return "fallback_dry_run";
    if (Number(entry.sent || 0) > 0) return "sent";
    if (entry.mode === "dry_run") return Number(entry.found || 0) > 0 ? "dry_run" : "no_mail";
    return "no_mail";
}

function sanitizeLogDetails(previews = []) {
    if (!Array.isArray(previews) || previews.length === 0) return [];
    return previews.slice(0, 20).map((p) => ({
        mailType: p.mailType || "inside_v5",
        ruleName: p.ruleName || "",
        targetGroupName: p.targetGroupName || config.zalo.groupName || "",
        date: p.date ? new Date(p.date).toISOString() : null,
        sent: Boolean(p.sent),
        sentAt: p.sentAt || null,
        caseCount: Number(p.caseCount || 0),
        urgency: Number(p.urgency ?? 0),
        hasAtAll: Boolean(p.hasAtAll),
        mentions: Array.isArray(p.mentions) ? p.mentions : [],
        styles: Array.isArray(p.styles) ? p.styles : [],
        msg: String(p.msg || "").slice(0, 3000),
    }));
}

async function appendMetadataLog(entry) {
    ensureRuntimeDir();
    const sent = Number(entry.sent || 0);
    const zaloSendStatus = deriveZaloSendStatus(entry);
    const line = JSON.stringify({
        id: crypto.randomUUID(),
        timestamp: new Date().toISOString(),
        mode: entry.mode || "dry_run",
        trigger: entry.trigger || "manual",
        mailType: entry.mailType || "none",
        found: Number(entry.found || 0),
        processed: Number(entry.processed || 0),
        sent,
        caseCount: Number(entry.caseCount || 0),
        hasAtAll: Boolean(entry.hasAtAll),
        status: entry.status || "ok",
        zaloSendStatus,
        zaloSentAt: entry.zaloSentAt || (sent > 0 ? new Date().toISOString() : null),
        targetGroupName: entry.targetGroupName || config.zalo.groupName || "",
        errorCode: entry.errorCode || "",
        details: sanitizeLogDetails(entry.details),
    });
    await fsp.appendFile(config.storage.scanLogsPath, line + "\n", "utf8");
}

async function readMetadataLogs({ date = "", page = 1, pageSize = 20 } = {}) {
    try {
        const raw = await fsp.readFile(config.storage.scanLogsPath, "utf8");
        let items = raw
            .split(/\r?\n/)
            .filter(Boolean)
            .map((l) => {
                try {
                    const obj = JSON.parse(l);
                    if (!obj) return null;
                    return {
                        ...obj,
                        zaloSendStatus: deriveZaloSendStatus(obj),
                        zaloSentAt: obj.zaloSentAt ?? (Number(obj.sent || 0) > 0 ? obj.timestamp : null),
                        targetGroupName: obj.targetGroupName || "",
                        details: Array.isArray(obj.details) ? obj.details : [],
                    };
                } catch {
                    return null;
                }
            })
            .filter(Boolean)
            .reverse();
        if (date) {
            items = items.filter((it) => formatLocalDateYmd(it.timestamp) === date);
        }
        const total = items.length;
        const safeSize = Math.min(100, Math.max(1, Number(pageSize) || 20));
        const safePage = Math.max(1, Number(page) || 1);
        const start = (safePage - 1) * safeSize;
        return {
            items: items.slice(start, start + safeSize),
            total,
            page: safePage,
            pageSize: safeSize,
        };
    } catch {
        return { items: [], total: 0, page: 1, pageSize: 20 };
    }
}

function summarizeMailTypes(previews = []) {
    if (!previews.length) return "none";
    const types = new Set(previews.map((p) => p.mailType || "inside_v5"));
    if (types.size > 1) return "mixed";
    return [...types][0];
}

async function executeScan({
    dryRun = true,
    trigger = "manual",
    ignoreSentCache = false,
    maxAgeMinutes = undefined,
    confirmSentIdsRecovery = false,
} = {}) {
    loadRuntimeOverrides();
    const resolvedMaxAge =
        typeof maxAgeMinutes === "number" ? maxAgeMinutes : (config.rules.maxAgeMinutes ?? 15);
    if (scanInProgress) {
        await appendMetadataLog({
            mode: dryRun ? "dry_run" : "live",
            trigger,
            status: "busy",
            errorCode: "SCAN_IN_PROGRESS",
        });
        return {
            ok: false,
            busy: true,
            statusCode: 409,
            error: "Đang có phiên quét khác đang chạy, vui lòng thử lại sau.",
        };
    }

    if (!dryRun && !LIVE_SEND_ALLOWED) {
        return {
            ok: false,
            statusCode: 403,
            error: "Chế độ gửi thật đang bị khóa bởi cấu hình server (ZALO_LIVE_SEND=false).",
        };
    }

    let effectiveDryRun = Boolean(dryRun);
    let forcedReason = "";

    // Kiểm tra trần gửi theo giờ (ZALO_MAX_SEND_PER_HOUR): chạm trần -> tự chuyển về chế độ thử
    const quota = getHourlyQuotaState();
    if (!effectiveDryRun && quota.hourlyLimitReached) {
        effectiveDryRun = true;
        forcedReason = "MAX_SEND_PER_HOUR_REACHED";
    }

    // Kiểm tra sent-ids.json mất/hỏng: mặc định chỉ dry-run và yêu cầu Admin xác nhận
    const sentIntegrity = checkSentIdsIntegrity();
    if (!effectiveDryRun && !sentIntegrity.ok && !confirmSentIdsRecovery) {
        effectiveDryRun = true;
        forcedReason = sentIntegrity.reason;
    }

    scanInProgress = true;
    try {
        if (!effectiveDryRun && !activeZaloApi && (await hasSavedSession())) {
            activeZaloApi = await loginZaloFromSession();
        }
        const remainingHourly = Math.max(1, MAX_SEND_PER_HOUR - quota.sentLastHour);
        const effectiveMaxSend = effectiveDryRun
            ? MAX_SEND_PER_SCAN
            : Math.min(MAX_SEND_PER_SCAN, remainingHourly);

        const result = await runScanAndNotify({
            dryRun: effectiveDryRun,
            maxSend: effectiveMaxSend,
            apiOverride: activeZaloApi,
            ignoreSentCache,
            maxAgeMinutes: resolvedMaxAge,
        });
        if (!effectiveDryRun && result.sent > 0) {
            await recordHourlySends(result.sent);
            saveRuntimeOverrides({ hasLiveSentEver: true });
        }
        lastScanAt = new Date().toISOString();
        nextScanAt = computeNextCronIso();
        const caseCount = (result.previews || []).reduce((acc, p) => acc + Number(p.caseCount || 0), 0);
        await appendMetadataLog({
            mode: effectiveDryRun ? "dry_run" : "live",
            trigger,
            mailType: summarizeMailTypes(result.previews),
            found: result.found,
            processed: result.processed ?? result.found,
            sent: result.sent,
            zaloSentAt: result.zaloSentAt || null,
            caseCount,
            hasAtAll: result.hasAtAll,
            status: forcedReason ? "fallback_dry_run" : "ok",
            errorCode: forcedReason,
            details: result.previews || [],
        });
        return {
            ok: true,
            statusCode: 200,
            result: {
                found: result.found,
                processed: result.processed ?? result.found,
                sent: result.sent,
                dryRun: effectiveDryRun,
                forcedDryRunReason: forcedReason || null,
                sentIdsRecoveryRequired: !sentIntegrity.ok && !confirmSentIdsRecovery,
                limited: Boolean(result.limited),
                hasAtAll: Boolean(result.hasAtAll),
                previews: result.previews || [],
            },
        };
    } catch (err) {
        lastScanAt = new Date().toISOString();
        nextScanAt = computeNextCronIso();
        await appendMetadataLog({
            mode: effectiveDryRun ? "dry_run" : "live",
            trigger,
            status: "error",
            errorCode: err?.code || "SCAN_FAILED",
        });
        return {
            ok: false,
            statusCode: 500,
            error: err?.message || "Lỗi khi quét email",
        };
    } finally {
        scanInProgress = false;
    }
}

let ackDigestInProgress = false;

function attachReactionListener(api) {
    if (!api || !api.listener || api.__directAckListenerAttached) return;
    api.__directAckListenerAttached = true;

    api.listener.on("reaction", (reaction) => {
        try {
            loadRuntimeOverrides();
            const res = handleZaloReactionEvent(reaction, config.directToMail);
            if (res.matched) {
                console.log(
                    `[direct-mail-ack] ${res.acked ? "👍 Đã xác nhận Like" : "↩️ Bỏ Like"} mail ${res.itemId}`
                );
            }
        } catch (err) {
            console.warn(`[direct-mail-ack] Lỗi xử lý reaction: ${err?.message || err}`);
        }
    });

    api.listener.on("old_reactions", (reactions) => {
        if (!Array.isArray(reactions)) return;
        try {
            loadRuntimeOverrides();
            for (const r of reactions) {
                handleZaloReactionEvent(r, config.directToMail);
            }
        } catch (err) {
            console.warn(`[direct-mail-ack] Lỗi xử lý old_reactions: ${err?.message || err}`);
        }
    });

    api.listener.on("connected", () => {
        try {
            api.listener.requestOldReactions(ThreadType.Group);
        } catch {
            // ignore
        }
    });

    api.listener.on("error", (err) => {
        console.warn(`[direct-mail-ack] Listener Zalo cảnh báo: ${err?.message || err}`);
    });

    try {
        api.listener.start({ retryOnClose: true });
        console.log("[direct-mail-ack] Đã bật lắng nghe sự kiện Like (reaction) Zalo realtime.");
    } catch (err) {
        console.warn(`[direct-mail-ack] Không khởi động được listener Zalo: ${err?.message || err}`);
    }
}

async function checkAndSendAckDigest() {
    if (ackDigestInProgress || !LIVE_SEND_ALLOWED) return;
    loadRuntimeOverrides();
    if (!isAckDigestDue(config.directToMail)) return;
    ackDigestInProgress = true;
    try {
        try {
            await syncRepliedAckFromImap(config.directToMail);
        } catch (syncErr) {
            console.warn(`[direct-mail-ack] Bỏ qua lỗi đồng bộ cờ đã trả lời trước khi tổng hợp: ${syncErr?.message || syncErr}`);
        }
        const api = await ensureZaloApi();
        const res = await runDirectMailAckDigest({
            directConfig: config.directToMail,
            dryRun: false,
            api,
            onlyIfHasItems: true,
        });
        if (res.sent > 0) {
            console.log(
                `[direct-mail-ack] 📊 Đã gửi tổng hợp 60p (${res.summary.ackedCount}/${res.summary.total} đã like, ${res.summary.unackedCount} chưa like).`
            );
        }
    } catch (err) {
        console.warn(`[direct-mail-ack] Lỗi gửi tổng hợp 60p: ${err?.message || err}`);
    } finally {
        ackDigestInProgress = false;
    }
}

function setScheduleEnabled(enabled, { persist = true } = {}) {
    if (cronTask) {
        cronTask.stop();
        cronTask = null;
    }
    scheduleEnabled = Boolean(enabled);
    if (scheduleEnabled) {
        cronTask = cron.schedule(
            config.schedule.crons[0],
            () => {
                const useLive = LIVE_SEND_ALLOWED;
                void executeScan({ dryRun: !useLive, trigger: "cron" });
                void checkAndSendAckDigest();
            },
            { timezone: config.schedule.timezone }
        );
        nextScanAt = computeNextCronIso();
    } else {
        nextScanAt = null;
    }
    if (persist) {
        saveRuntimeOverrides({ lastScheduleEnabled: scheduleEnabled });
    }
    return { scheduleEnabled, nextScanAt };
}

async function getZaloSessionStatus() {
    const saved = await hasSavedSession();
    return {
        hasSavedSession: saved,
        connected: Boolean(activeZaloApi) || saved,
        activeInMemory: Boolean(activeZaloApi),
        qrState: qrState.state,
    };
}

function startQrLoginFlow() {
    if (qrState.state === "qr_ready" || qrState.state === "scanned") {
        return { started: true, state: qrState.state };
    }
    qrState = {
        state: "starting",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        displayName: "",
        error: "",
    };

    const zalo = new Zalo({ selfListen: false, logging: false });
    zalo.loginQR({ qrPath: config.zalo.qrPath }, async (event) => {
        switch (event.type) {
            case LoginQRCallbackEventType.QRCodeGenerated: {
                ensureRuntimeDir();
                await event.actions.saveToFile(config.zalo.qrPath);
                qrState = {
                    state: "qr_ready",
                    expiresAt: new Date(Date.now() + 60_000).toISOString(),
                    displayName: "",
                    error: "",
                };
                break;
            }
            case LoginQRCallbackEventType.QRCodeScanned:
                qrState = {
                    ...qrState,
                    state: "scanned",
                    displayName: event.data?.display_name || "",
                };
                break;
            case LoginQRCallbackEventType.QRCodeExpired:
                await deleteQrFileSafe();
                qrState = {
                    state: "expired",
                    expiresAt: null,
                    displayName: "",
                    error: "Mã QR đã hết hạn (60s).",
                };
                break;
            case LoginQRCallbackEventType.QRCodeDeclined:
                await deleteQrFileSafe();
                qrState = {
                    state: "declined",
                    expiresAt: null,
                    displayName: "",
                    error: "Đã từ chối đăng nhập trên điện thoại.",
                };
                break;
            case LoginQRCallbackEventType.GotLoginInfo:
                await import("./storage.js").then((m) => m.saveZaloSession(event.data));
                await deleteQrFileSafe();
                qrState = {
                    state: "connected",
                    expiresAt: null,
                    displayName: "",
                    error: "",
                };
                break;
        }
    })
        .then((api) => {
            activeZaloApi = api;
            void deleteQrFileSafe();
        })
        .catch((err) => {
            void deleteQrFileSafe();
            qrState = {
                state: "error",
                expiresAt: null,
                displayName: "",
                error: err?.message || "Đăng nhập QR thất bại",
            };
        });

    return { started: true, state: qrState.state };
}

function matchKtvWithTier(ktvName) {
    const context = loadMemberContext();
    const matched = findMemberForKtv(ktvName, context);
    if (!matched) {
        return { matched: null, tier: 0, tierLabel: "Không khớp (@All)" };
    }
    const norm = (s = "") =>
        s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").replace(/\s+/g, " ").trim().toLowerCase();
    const target = norm(ktvName);
    let tier = 5;
    if (Object.keys(context.manualMap || {}).some((k) => norm(k) === target)) {
        tier = 1;
    } else if ((context.members || []).some((m) => norm(m.displayName) === target || norm(m.zaloName) === target)) {
        tier = 2;
    } else {
        const words = target.split(" ").filter(Boolean);
        const last2 = words.length >= 2 ? words.slice(-2).join(" ") : "";
        const mNames = (context.members || []).map((m) => norm(m.displayName || m.zaloName || ""));
        if (last2 && mNames.filter((n) => n.endsWith(last2)).length === 1) tier = 3;
        else if (words.length >= 2) tier = 4;
    }
    const labels = {
        1: "Bậc 1: ktv-map.json",
        2: "Bậc 2: Khớp chính xác tên thành viên",
        3: "Bậc 3: Khớp 2 từ cuối duy nhất",
        4: "Bậc 4: Khớp Họ+Tên / Tên+Họ",
        5: "Bậc 5: Khớp 1 từ cuối duy nhất",
    };
    return { matched, tier, tierLabel: labels[tier] || "Khớp" };
}

function verifyInternalToken(req) {
    const provided = String(req.headers["x-internal-token"] || "");
    if (!provided) return { ok: false, code: 401 };
    const a = Buffer.from(provided, "utf8");
    const b = Buffer.from(SIDECAR_TOKEN, "utf8");
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        return { ok: false, code: 403 };
    }
    return { ok: true, code: 200 };
}

function sendJson(res, statusCode, payload) {
    const body = JSON.stringify(payload);
    res.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8" });
    res.end(body);
}

async function readJsonBody(req, maxBytes = MAX_JSON_BODY_BYTES) {
    const chunks = [];
    let total = 0;
    for await (const chunk of req) {
        total += chunk.length;
        if (total > maxBytes) {
            const err = new Error(`Dữ liệu gửi lên vượt quá giới hạn (${maxBytes} bytes).`);
            err.statusCode = 413;
            throw err;
        }
        chunks.push(chunk);
    }
    const raw = Buffer.concat(chunks).toString("utf8").trim();
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        const err = new Error("JSON payload phải là một object.");
        err.statusCode = 400;
        throw err;
    }
    return parsed;
}

function assertAllowedKeys(obj, allowedKeys) {
    const extra = Object.keys(obj).filter((k) => !allowedKeys.includes(k));
    if (extra.length > 0) {
        const err = new Error(`Trường không hợp lệ: ${extra.join(", ")}`);
        err.statusCode = 400;
        throw err;
    }
}

function validateMentionUids(rawList) {
    if (rawList === undefined) return [];
    if (!Array.isArray(rawList) || rawList.length > 20) {
        const err = new Error("mentionUids tối đa 20 thành viên.");
        err.statusCode = 400;
        throw err;
    }
    return rawList.map((item) => {
        if (!item || typeof item !== "object") {
            const err = new Error("Phần tử mentionUids không hợp lệ.");
            err.statusCode = 400;
            throw err;
        }
        const uid = String(item.uid || "").trim();
        const displayName = String(item.displayName || uid).trim().slice(0, 80);
        if (!/^\d{5,30}$/.test(uid)) {
            const err = new Error(`UID thành viên không hợp lệ: ${uid}`);
            err.statusCode = 400;
            throw err;
        }
        return { uid, displayName };
    });
}

function validateRulesPayload(body) {
    assertAllowedKeys(body, [
        "insideV5Enabled",
        "subjectPatterns",
        "socSrEnabled",
        "socSrMinCount",
        "assigneeKeywords",
        "maxAgeMinutes",
        "customRules",
    ]);

    const patch = {};

    if (body.insideV5Enabled !== undefined) {
        if (typeof body.insideV5Enabled !== "boolean") {
            const err = new Error("insideV5Enabled phải là boolean.");
            err.statusCode = 400;
            throw err;
        }
        patch.insideV5Enabled = body.insideV5Enabled;
    }

    if (body.socSrEnabled !== undefined) {
        if (typeof body.socSrEnabled !== "boolean") {
            const err = new Error("socSrEnabled phải là boolean.");
            err.statusCode = 400;
            throw err;
        }
        patch.socSrEnabled = body.socSrEnabled;
    }

    if (body.maxAgeMinutes !== undefined) {
        const n = Number(body.maxAgeMinutes);
        if (!Number.isInteger(n) || n < 5 || n > 1440) {
            const err = new Error("maxAgeMinutes phải là số nguyên từ 5 đến 1440 phút.");
            err.statusCode = 400;
            throw err;
        }
        patch.maxAgeMinutes = n;
    }

    if (body.socSrMinCount !== undefined) {
        const n = Number(body.socSrMinCount);
        if (!Number.isInteger(n) || n < 1 || n > 20) {
            const err = new Error("socSrMinCount phải là số nguyên từ 1 đến 20.");
            err.statusCode = 400;
            throw err;
        }
        patch.socSrMinCount = n;
    }

    if (body.subjectPatterns !== undefined) {
        if (!Array.isArray(body.subjectPatterns) || body.subjectPatterns.length === 0 || body.subjectPatterns.length > 20) {
            const err = new Error("subjectPatterns phải có từ 1 đến 20 cụm tiêu đề.");
            err.statusCode = 400;
            throw err;
        }
        const cleaned = body.subjectPatterns.map((s) => String(s || "").trim()).filter(Boolean);
        if (cleaned.length === 0 || cleaned.some((s) => s.length > 120)) {
            const err = new Error("Mỗi cụm tiêu đề phải từ 1 đến 120 ký tự.");
            err.statusCode = 400;
            throw err;
        }
        patch.subjectPatterns = cleaned;
    }

    if (body.assigneeKeywords !== undefined) {
        if (!Array.isArray(body.assigneeKeywords) || body.assigneeKeywords.length > 30) {
            const err = new Error("assigneeKeywords tối đa 30 từ khóa.");
            err.statusCode = 400;
            throw err;
        }
        const cleaned = body.assigneeKeywords.map((s) => String(s || "").trim()).filter(Boolean);
        if (cleaned.some((s) => s.length > 80)) {
            const err = new Error("Mỗi từ khóa phụ trách tối đa 80 ký tự.");
            err.statusCode = 400;
            throw err;
        }
        patch.assigneeKeywords = cleaned;
    }

    if (body.customRules !== undefined) {
        if (!Array.isArray(body.customRules) || body.customRules.length > 30) {
            const err = new Error("Tối đa 30 luồng cảnh báo tùy chỉnh.");
            err.statusCode = 400;
            throw err;
        }
        patch.customRules = body.customRules.map((rule) => {
            if (!rule || typeof rule !== "object" || Array.isArray(rule)) {
                const err = new Error("Cấu trúc luồng tùy chỉnh không hợp lệ.");
                err.statusCode = 400;
                throw err;
            }
            assertAllowedKeys(rule, [
                "id",
                "name",
                "enabled",
                "subjectContains",
                "bodyContains",
                "groupId",
                "groupName",
                "mentionMode",
                "mentionUids",
                "urgency",
                "template",
            ]);
            const id = String(rule.id || crypto.randomUUID()).trim().slice(0, 64);
            const name = String(rule.name || "").trim();
            const subjectContains = String(rule.subjectContains || "").trim();
            const bodyContains = String(rule.bodyContains || "").trim();
            const groupId = String(rule.groupId || "").trim();
            const groupName = String(rule.groupName || "").trim();
            const mentionMode = ["none", "all", "uids"].includes(rule.mentionMode) ? rule.mentionMode : "none";
            const urgency = [0, 1, 2].includes(Number(rule.urgency)) ? Number(rule.urgency) : 0;
            const template = String(rule.template || "").trim();

            if (!name || name.length > 80) {
                const err = new Error("Tên luồng phải từ 1 đến 80 ký tự.");
                err.statusCode = 400;
                throw err;
            }
            if (!subjectContains || subjectContains.length > 120) {
                const err = new Error(`Luồng "${name}": điều kiện tiêu đề phải từ 1 đến 120 ký tự.`);
                err.statusCode = 400;
                throw err;
            }
            if (bodyContains.length > 120) {
                const err = new Error(`Luồng "${name}": điều kiện nội dung tối đa 120 ký tự.`);
                err.statusCode = 400;
                throw err;
            }
            if (groupId && !/^\d{5,30}$/.test(groupId)) {
                const err = new Error(`Luồng "${name}": groupId không hợp lệ.`);
                err.statusCode = 400;
                throw err;
            }
            if (groupName.length > 120) {
                const err = new Error(`Luồng "${name}": groupName tối đa 120 ký tự.`);
                err.statusCode = 400;
                throw err;
            }
            if (!template || template.length > 1500) {
                const err = new Error(`Luồng "${name}": mẫu tin nhắn phải từ 1 đến 1500 ký tự.`);
                err.statusCode = 400;
                throw err;
            }

            return {
                id,
                name,
                enabled: rule.enabled !== false,
                subjectContains,
                bodyContains,
                groupId,
                groupName,
                mentionMode,
                mentionUids: mentionMode === "uids" ? validateMentionUids(rule.mentionUids) : [],
                urgency,
                template,
            };
        });
    }

    return patch;
}

function validateQuickSendPayload(body) {
    assertAllowedKeys(body, ["title", "body", "groupId", "mentionMode", "mentionUids", "urgency"]);
    const title = String(body.title || "").trim();
    const textBody = String(body.body || "").trim();
    const groupId = String(body.groupId || "").trim();
    const mentionMode = ["none", "all", "uids"].includes(body.mentionMode) ? body.mentionMode : "none";
    const urgency = [0, 1, 2].includes(Number(body.urgency)) ? Number(body.urgency) : 0;

    if (title.length > 120) {
        const err = new Error("Tiêu đề tối đa 120 ký tự.");
        err.statusCode = 400;
        throw err;
    }
    if (!textBody || textBody.length > 2000) {
        const err = new Error("Nội dung tin nhắn phải từ 1 đến 2000 ký tự.");
        err.statusCode = 400;
        throw err;
    }
    if (groupId && !/^\d{5,30}$/.test(groupId)) {
        const err = new Error("groupId không hợp lệ.");
        err.statusCode = 400;
        throw err;
    }

    return {
        title,
        body: textBody,
        groupId,
        mentionMode,
        mentionUids: mentionMode === "uids" ? validateMentionUids(body.mentionUids) : [],
        urgency,
    };
}

function buildDemoSamples() {
    const now = new Date();
    const demoCtx = {
        members: [
            { id: "9000001", displayName: "Minh An", zaloName: "Minh An" },
            { id: "9000002", displayName: "Hoàng Bình", zaloName: "Hoàng Bình" },
        ],
        manualMap: {},
    };
    const demoContracts = new Map([["SGH000123", "9000001"]]);

    const insideMail = {
        subject: "[Inside New V5] CẢNH BÁO CA VỤ TRỄ HẸN - Khu vực minh họa",
        date: now,
        html: "<html><body><p>Tổng cộng 2 ca vụ trễ hẹn cần xử lý ngay.</p><table><tr><th>SỐ HỢP ĐỒNG</th><th>KỸ THUẬT VIÊN</th></tr><tr><td colspan='2'>BẢO TRÌ · 2 hợp đồng</td></tr><tr><td>SGH000123</td><td>Minh An</td></tr><tr><td>SGH000456</td><td>Hoàng Bình</td></tr></table></body></html>",
        text: "",
    };
    const socMail = {
        subject: "[SOC - SR] SGH000123 Lần 3 - Hỗ trợ kỹ thuật",
        date: now,
        html: "",
        text: "Đề nghị xử lý yêu cầu (2 giờ), trước 16:30 hôm nay.\nMã SR/Ticket: SR-DEMO-001\nThời gian tạo: 14:30 hôm nay\nNội dung YC: Kiểm tra tín hiệu đường truyền khách hàng (dữ liệu minh họa).",
    };

    const pInside = parseWarningEmail(insideMail);
    const mInside = buildZaloAlertMessage(pInside, now, demoCtx, demoContracts);
    const pSoc = parseWarningEmail(socMail);
    const mSoc = buildZaloAlertMessage(pSoc, now, demoCtx, demoContracts);

    const samples = [
        {
            id: "inside_v5",
            label: "Mẫu [Inside New V5] (Trễ hẹn / Nguy cơ)",
            mailType: "inside_v5",
            date: now.toISOString(),
            msg: mInside.msg,
            styles: mInside.styles || [],
            mentions: mInside.mentions || [],
            urgency: mInside.urgency ?? 0,
            hasAtAll: (mInside.mentions || []).some((m) => String(m.uid) === "-1"),
            caseCount: 2,
        },
        {
            id: "soc_sr",
            label: "Mẫu [SOC - SR] (Từ Lần 2 trở lên)",
            mailType: "soc_sr",
            date: now.toISOString(),
            msg: mSoc.msg,
            styles: mSoc.styles || [],
            mentions: mSoc.mentions || [],
            urgency: mSoc.urgency ?? 0,
            hasAtAll: (mSoc.mentions || []).some((m) => String(m.uid) === "-1"),
            caseCount: 1,
        },
    ];

    for (const rule of config.rules.customRules || []) {
        const cm = buildCustomRuleMessage(rule, {
            subject: `[Minh họa] ${rule.subjectContains}`,
            date: now,
            text: "Đây là trích đoạn nội dung email minh họa để xem trước cách tin nhắn hiển thị trên Zalo.",
            html: "",
        });
        samples.push({
            id: `custom:${rule.id}`,
            label: `Luồng mới: ${rule.name}`,
            mailType: "custom",
            ruleName: rule.name,
            date: now.toISOString(),
            msg: cm.msg,
            styles: cm.styles || [],
            mentions: cm.mentions || [],
            urgency: cm.urgency ?? 0,
            hasAtAll: (cm.mentions || []).some((m) => String(m.uid) === "-1"),
            caseCount: 1,
        });
    }

    return samples;
}

function getRulesSnapshot() {
    loadRuntimeOverrides();
    return {
        insideV5Enabled: config.rules.insideV5Enabled !== false,
        subjectPrefix: config.subjectPrefix,
        subjectPatterns: [...config.subjectPatterns],
        socSrEnabled: config.rules.socSrEnabled !== false,
        socSrPrefix: config.socSr.prefix,
        socSrMinCount: config.socSr.minCount,
        assigneeKeywords: [...config.socSr.assigneeKeywords],
        maxAgeMinutes: config.rules.maxAgeMinutes ?? 15,
        customRules: config.rules.customRules || [],
    };
}

function validateKtvMapPayload(body) {
    assertAllowedKeys(body, ["manualMap"]);
    const manualMap = body.manualMap;
    if (!manualMap || typeof manualMap !== "object" || Array.isArray(manualMap)) {
        const err = new Error("manualMap phải là object dạng { tên_KTV: uid_số }.");
        err.statusCode = 400;
        throw err;
    }
    const entries = Object.entries(manualMap);
    if (entries.length > 500) {
        const err = new Error("ktv-map vượt quá tối đa 500 dòng.");
        err.statusCode = 400;
        throw err;
    }
    const sanitized = {};
    for (const [k, v] of entries) {
        if (typeof k !== "string" || typeof v !== "string") {
            const err = new Error("Tên KTV và UID Zalo phải là chuỗi.");
            err.statusCode = 400;
            throw err;
        }
        const name = k.trim();
        const uid = v.trim();
        if (!name || name.length > 80) {
            const err = new Error("Tên KTV phải từ 1 đến 80 ký tự.");
            err.statusCode = 400;
            throw err;
        }
        if (!/^\d{5,30}$/.test(uid)) {
            const err = new Error(`UID Zalo không hợp lệ cho "${name}": phải là chuỗi số 5–30 chữ số.`);
            err.statusCode = 400;
            throw err;
        }
        sanitized[name] = uid;
    }
    return sanitized;
}

async function ensureZaloApi() {
    if (activeZaloApi) {
        attachReactionListener(activeZaloApi);
        return activeZaloApi;
    }
    if (!(await hasSavedSession())) {
        throw new Error("Chưa có phiên đăng nhập Zalo. Vui lòng quét QR trước.");
    }
    activeZaloApi = await loginZaloFromSession();
    attachReactionListener(activeZaloApi);
    return activeZaloApi;
}

function getGroupMembersCachePath(groupId) {
    if (!groupId || groupId === config.zalo.groupId) {
        return config.storage.groupMembersPath;
    }
    if (!/^\d{5,30}$/.test(groupId)) {
        const err = new Error("groupId không hợp lệ (phải là chuỗi số 5–30 chữ số).");
        err.statusCode = 400;
        throw err;
    }
    return path.join(RUNTIME_DIR, `group-members-${groupId}.json`);
}

function readCachedGroupMembers(groupId) {
    const cachePath = getGroupMembersCachePath(groupId);
    try {
        const parsed = JSON.parse(fs.readFileSync(cachePath, "utf8"));
        if (parsed && Array.isArray(parsed.members)) {
            return {
                groupId: String(parsed.groupId || groupId || config.zalo.groupId || ""),
                groupName: String(parsed.groupName || ""),
                updatedAt: parsed.updatedAt || null,
                members: parsed.members,
            };
        }
    } catch {
        // chưa có cache cho nhóm này
    }
    return null;
}

async function syncMembersForGroupId(targetGroupId, { saveToPrimary = false } = {}) {
    const gid = String(targetGroupId || "").trim();
    if (!gid || !/^\d{5,30}$/.test(gid)) {
        const err = new Error("Chưa chọn nhóm Zalo hợp lệ (groupId phải gồm 5–30 chữ số).");
        err.statusCode = 400;
        throw err;
    }
    const api = await ensureZaloApi();
    const gInfo = await api.getGroupInfo(gid);
    const group = gInfo.gridInfoMap?.[gid];
    if (!group) {
        const err = new Error(`Không lấy được thông tin nhóm ${gid}`);
        err.statusCode = 404;
        throw err;
    }
    const memIds = (group.memVerList || []).map((v) => String(v).split("_")[0]);
    const members = [];
    for (let i = 0; i < memIds.length; i += 50) {
        const batch = memIds.slice(i, i + 50);
        const resMembers = await api.getGroupMembersInfo(batch);
        const profiles = resMembers.profiles || {};
        for (const id of Object.keys(profiles)) {
            const p = profiles[id];
            members.push({
                id: String(p.id || id),
                displayName: p.displayName || "",
                zaloName: p.zaloName || "",
            });
        }
    }
    const payload = {
        updatedAt: new Date().toISOString(),
        groupId: gid,
        groupName: group.name || (gid === config.zalo.groupId ? config.zalo.groupName : ""),
        total: members.length,
        members,
    };
    const targetPath = saveToPrimary ? config.storage.groupMembersPath : getGroupMembersCachePath(gid);
    await atomicWriteFile(targetPath, JSON.stringify(payload, null, 2));
    return payload;
}

async function syncMembersForCurrentGroup() {
    if (!config.zalo.groupId) {
        const err = new Error("Chưa chọn nhóm Zalo nhận cảnh báo");
        err.statusCode = 400;
        throw err;
    }
    const payload = await syncMembersForGroupId(config.zalo.groupId, { saveToPrimary: true });
    return payload.total;
}

function validateSendBatchPayload(body) {
    assertAllowedKeys(body, ["groupId", "groupName", "trigger", "mailType", "dryRun", "messages"]);
    const groupId = typeof body.groupId === "string" ? body.groupId.trim() : "";
    if (groupId && !/^\d{5,30}$/.test(groupId)) {
        const err = new Error("groupId không hợp lệ (phải là chuỗi số 5–30 chữ số).");
        err.statusCode = 400;
        throw err;
    }
    const groupName = typeof body.groupName === "string" ? body.groupName.trim().slice(0, 120) : "";
    const trigger = typeof body.trigger === "string" ? body.trigger.trim().slice(0, 40) : "ton_manual";
    const mailType = typeof body.mailType === "string" ? body.mailType.trim().slice(0, 40) : "ton_bao_tri";
    const dryRun = Boolean(body.dryRun);
    if (!Array.isArray(body.messages) || body.messages.length === 0) {
        const err = new Error("messages phải là mảng không rỗng.");
        err.statusCode = 400;
        throw err;
    }
    if (body.messages.length > 30) {
        const err = new Error("Tối đa 30 tin nhắn mỗi đợt gửi.");
        err.statusCode = 400;
        throw err;
    }
    const messages = body.messages.map((item, idx) => {
        if (!item || typeof item !== "object" || Array.isArray(item)) {
            const err = new Error(`Tin nhắn #${idx + 1} không hợp lệ.`);
            err.statusCode = 400;
            throw err;
        }
        const msg = typeof item.msg === "string" ? item.msg : "";
        if (!msg.trim() || msg.length > 4000) {
            const err = new Error(`Nội dung tin nhắn #${idx + 1} phải từ 1 đến 4000 ký tự.`);
            err.statusCode = 400;
            throw err;
        }
        const urgency = [0, 1, 2].includes(Number(item.urgency)) ? Number(item.urgency) : 0;
        const caseCount = Math.max(0, Number(item.caseCount || 0) || 0);
        const ruleName = typeof item.ruleName === "string" ? item.ruleName.trim().slice(0, 100) : "";
        const styles = Array.isArray(item.styles)
            ? item.styles
                  .filter(
                      (s) =>
                          s &&
                          typeof s === "object" &&
                          Number.isInteger(s.start) &&
                          Number.isInteger(s.len) &&
                          s.start >= 0 &&
                          s.len > 0 &&
                          typeof s.st === "string"
                  )
                  .slice(0, 300)
                  .map((s) => ({ start: s.start, len: s.len, st: s.st }))
            : [];
        const mentions = Array.isArray(item.mentions)
            ? item.mentions
                  .filter(
                      (m) =>
                          m &&
                          typeof m === "object" &&
                          Number.isInteger(m.pos) &&
                          Number.isInteger(m.len) &&
                          m.pos >= 0 &&
                          m.len > 0 &&
                          (String(m.uid) === "-1" || /^\d{5,30}$/.test(String(m.uid || "")))
                  )
                  .slice(0, 100)
                  .map((m) => ({ pos: m.pos, uid: String(m.uid), len: m.len }))
            : [];
        return { msg, styles, mentions, urgency, caseCount, ruleName };
    });
    return { groupId, groupName, trigger, mailType, dryRun, messages };
}

const server = http.createServer(async (req, res) => {
    const auth = verifyInternalToken(req);
    if (!auth.ok) {
        sendJson(res, auth.code, { ok: false, error: "Unauthorized internal call" });
        return;
    }

    const url = new URL(req.url || "/", `http://${HOST}`);
    const pathname = url.pathname;
    const method = (req.method || "GET").toUpperCase();

    try {
        if (method === "GET" && pathname === "/internal/health") {
            sendJson(res, 200, { ok: true, pid: process.pid });
            return;
        }

        if (method === "GET" && pathname === "/internal/status") {
            loadRuntimeOverrides();
            const zalo = await getZaloSessionStatus();
            const ctx = loadMemberContext();
            let sheetUpdatedAt = null;
            let sheetTotal = 0;
            try {
                const rawSheet = JSON.parse(await fsp.readFile(config.storage.sheetContractsPath, "utf8"));
                sheetUpdatedAt = rawSheet.updatedAt || null;
                sheetTotal = Number(rawSheet.total || 0);
            } catch {
                // chưa có cache sheet
            }
            const quota = getHourlyQuotaState();
            const sentIntegrity = checkSentIdsIntegrity();
            sendJson(res, 200, {
                ok: true,
                zalo,
                schedule: {
                    enabled: scheduleEnabled,
                    cron: config.schedule.crons[0],
                    timezone: config.schedule.timezone,
                    lastScanAt,
                    nextScanAt,
                    scanInProgress,
                },
                mode: {
                    liveSendAllowed: LIVE_SEND_ALLOWED,
                    effectiveMode: !LIVE_SEND_ALLOWED || quota.hourlyLimitReached || !sentIntegrity.ok ? "dry_run" : "live_ready",
                    maxSendPerScan: MAX_SEND_PER_SCAN,
                    maxSendPerHour: quota.maxSendPerHour,
                    sentLastHour: quota.sentLastHour,
                    hourlyLimitReached: quota.hourlyLimitReached,
                    sentIdsIntegrityOk: sentIntegrity.ok,
                    sentIdsIntegrityReason: sentIntegrity.reason || null,
                },
                config: {
                    groupId: config.zalo.groupId,
                    groupName: config.zalo.groupName,
                    imapConfigured: Boolean(config.imap.user && config.imap.pass),
                    socSrMinCount: config.socSr.minCount,
                    subjectPrefix: config.subjectPrefix,
                    subjectPatterns: config.subjectPatterns,
                    assigneeKeywordsCount: config.socSr.assigneeKeywords.length,
                    insideV5Enabled: config.rules.insideV5Enabled !== false,
                    socSrEnabled: config.rules.socSrEnabled !== false,
                    maxAgeMinutes: config.rules.maxAgeMinutes ?? 15,
                    customRulesCount: (config.rules.customRules || []).length,
                    activeCustomRulesCount: (config.rules.customRules || []).filter((r) => r && r.enabled).length,
                    directToMailEnabled: config.directToMail?.enabled !== false,
                    directToMailGroupName: config.directToMail?.groupName || DEFAULT_DIRECT_TO_MAIL_CONFIG.groupName,
                    directToEmails: config.directToMail?.toEmails || DEFAULT_DIRECT_TO_MAIL_CONFIG.toEmails,
                    directIncludeCc: config.directToMail?.includeCc !== false,
                    directSubjectKeywords:
                        config.directToMail?.subjectKeywords || DEFAULT_DIRECT_TO_MAIL_CONFIG.subjectKeywords,
                },
                counts: {
                    members: ctx.members.length,
                    ktvMap: Object.keys(ctx.manualMap || {}).length,
                    sheetContracts: sheetTotal,
                    sheetUpdatedAt,
                },
            });
            return;
        }

        if (method === "POST" && pathname === "/internal/scan/dry-run") {
            const body = await readJsonBody(req);
            const outcome = await executeScan({
                dryRun: true,
                trigger: "manual",
                ignoreSentCache: Boolean(body.ignoreSentCache),
                maxAgeMinutes: typeof body.maxAgeMinutes === "number" ? body.maxAgeMinutes : (config.rules.maxAgeMinutes ?? 15),
            });
            sendJson(res, outcome.statusCode, outcome.ok ? { ok: true, ...outcome.result } : { ok: false, busy: Boolean(outcome.busy), error: outcome.error });
            return;
        }

        if (method === "POST" && pathname === "/internal/scan/live") {
            const body = await readJsonBody(req);
            // Ở chế độ gửi thật, luôn bỏ qua ignoreSentCache và dùng cửa sổ quét cấu hình
            const outcome = await executeScan({
                dryRun: false,
                trigger: "manual",
                ignoreSentCache: false,
                maxAgeMinutes: config.rules.maxAgeMinutes ?? 15,
                confirmSentIdsRecovery: Boolean(body.confirmSentIdsRecovery),
            });
            sendJson(res, outcome.statusCode, outcome.ok ? { ok: true, ...outcome.result } : { ok: false, busy: Boolean(outcome.busy), error: outcome.error });
            return;
        }

        if (method === "GET" && pathname === "/internal/direct-to/config") {
            loadRuntimeOverrides();
            const cfg = sanitizeDirectToMailConfig(config.directToMail, DEFAULT_DIRECT_TO_MAIL_CONFIG);
            const samplePreview = buildDirectToMailZaloMessage(
                {
                    sender: "Nguyễn Văn Minh <minhnv@fpt.net>",
                    subject: "V/v Kiểm tra tiến độ xử lý hợp đồng khu vực Phước Long",
                    date: new Date(),
                    text: "Chào anh Phong,\nNhờ anh kiểm tra giúp danh sách 3 hợp đồng cần ưu tiên hỗ trợ trong sáng nay và phản hồi lại trước 11h00.\nTrân trọng cảm ơn!",
                    attachments: ["Danh_Sach_HD_Uu_Tien.xlsx"],
                },
                cfg
            );
            sendJson(res, 200, {
                ok: true,
                config: cfg,
                liveSendAllowed: LIVE_SEND_ALLOWED,
                samplePreview: {
                    mailType: "direct_to_mail",
                    ruleName: `To: ${cfg.toEmails.join(", ")}`,
                    targetGroupName: cfg.groupName,
                    date: new Date().toISOString(),
                    msg: samplePreview.msg,
                    styles: samplePreview.styles,
                    mentions: [],
                    urgency: 0,
                    hasAtAll: false,
                    caseCount: 1,
                },
            });
            return;
        }

        if (method === "PUT" && pathname === "/internal/direct-to/config") {
            loadRuntimeOverrides();
            const body = await readJsonBody(req);
            const updated = sanitizeDirectToMailConfig(body, config.directToMail || DEFAULT_DIRECT_TO_MAIL_CONFIG);
            config.directToMail = updated;
            saveRuntimeOverrides({ directToMail: updated });
            sendJson(res, 200, { ok: true, config: updated, liveSendAllowed: LIVE_SEND_ALLOWED });
            return;
        }

        if (method === "GET" && pathname === "/internal/direct-to/ack-summary") {
            loadRuntimeOverrides();
            const summary = getTodayAckSummary(undefined, config.directToMail);
            const wantImage = url.searchParams.get("image") === "1";
            const img = wantImage ? await renderAckSummaryImage(summary) : null;
            sendJson(res, 200, {
                ok: true,
                summary,
                listenerActive: Boolean(activeZaloApi?.__directAckListenerAttached),
                imageDataUrl: img ? `data:image/png;base64,${img.imageBase64}` : "",
            });
            return;
        }

        if (method === "POST" && pathname === "/internal/direct-to/ack-digest") {
            loadRuntimeOverrides();
            const body = await readJsonBody(req);
            const dryRun = body.dryRun !== false;
            if (!dryRun && !LIVE_SEND_ALLOWED) {
                sendJson(res, 403, {
                    ok: false,
                    code: "LIVE_SEND_DISABLED",
                    error: "Chế độ gửi thật đang bị khóa ở server (ZALO_LIVE_SEND=false).",
                });
                return;
            }
            try {
                await syncRepliedAckFromImap(config.directToMail);
            } catch {
                // best-effort sync before manual digest
            }
            const api = dryRun ? null : await ensureZaloApi();
            const outcome = await runDirectMailAckDigest({
                directConfig: config.directToMail,
                dryRun,
                api,
                onlyIfHasItems: Boolean(body.onlyIfHasItems),
            });
            sendJson(res, 200, outcome);
            return;
        }

        if (method === "POST" && pathname === "/internal/direct-to/scan") {
            loadRuntimeOverrides();
            const body = await readJsonBody(req);
            const dryRun = body.dryRun !== false;
            const scanToday = Boolean(body.scanToday);
            const ignoreSentCache = dryRun ? Boolean(body.ignoreSentCache ?? scanToday) : false;
            const overrideCfg =
                body.config && typeof body.config === "object"
                    ? sanitizeDirectToMailConfig(body.config, config.directToMail)
                    : sanitizeDirectToMailConfig(config.directToMail, DEFAULT_DIRECT_TO_MAIL_CONFIG);

            if (!dryRun) {
                if (!LIVE_SEND_ALLOWED) {
                    sendJson(res, 403, {
                        ok: false,
                        code: "LIVE_SEND_DISABLED",
                        error: "Chế độ gửi thật đang bị khóa ở server (ZALO_LIVE_SEND=false).",
                    });
                    return;
                }
                const quota = getHourlyQuotaState();
                if (quota.hourlyLimitReached) {
                    sendJson(res, 429, {
                        ok: false,
                        code: "MAX_SEND_PER_HOUR_REACHED",
                        error: `Đã chạm trần gửi theo giờ (${quota.sentLastHour}/${quota.maxSendPerHour}).`,
                    });
                    return;
                }
            }

            if (scanInProgress) {
                sendJson(res, 409, { ok: false, busy: true, error: "Đang có tiến trình quét mail khác chạy, vui lòng thử lại sau vài giây." });
                return;
            }

            scanInProgress = true;
            try {
                const quota = getHourlyQuotaState();
                const maxBudget = dryRun
                    ? MAX_SEND_PER_SCAN
                    : Math.min(MAX_SEND_PER_SCAN, Math.max(1, MAX_SEND_PER_HOUR - quota.sentLastHour));
                const api = !dryRun ? await ensureZaloApi() : null;
                const result = await runDirectToMailScan({
                    directConfig: { ...overrideCfg, enabled: true },
                    dryRun,
                    maxSend: maxBudget,
                    api,
                    ignoreSentCache,
                    maxAgeMinutesOverride: scanToday ? 1440 : overrideCfg.maxAgeMinutes,
                });

                if (!dryRun && result.sent > 0) {
                    await recordHourlySends(result.sent);
                }

                await appendMetadataLog({
                    mode: dryRun ? "dry_run" : "live",
                    trigger: "direct_to_manual",
                    mailType: result.found > 0 ? "direct_to_mail" : "none",
                    found: result.found,
                    processed: result.processed,
                    sent: result.sent,
                    caseCount: result.processed,
                    hasAtAll: false,
                    status: "ok",
                    targetGroupName: overrideCfg.groupName,
                    details: result.previews,
                });

                sendJson(res, 200, {
                    ok: true,
                    dryRun,
                    ...result,
                });
            } catch (err) {
                const errMsg = err?.message || "Quét Nhắc Mail To thất bại";
                await appendMetadataLog({
                    mode: dryRun ? "dry_run" : "live",
                    trigger: "direct_to_manual",
                    mailType: "direct_to_mail",
                    status: "error",
                    targetGroupName: overrideCfg.groupName,
                    errorCode: "DIRECT_TO_SCAN_ERROR",
                });
                sendJson(res, 500, { ok: false, error: errMsg });
            } finally {
                scanInProgress = false;
            }
            return;
        }

        if (method === "GET" && pathname === "/internal/rules") {
            sendJson(res, 200, { ok: true, rules: getRulesSnapshot() });
            return;
        }

        if (method === "PUT" && pathname === "/internal/rules") {
            const body = await readJsonBody(req);
            const patch = validateRulesPayload(body);
            saveRuntimeOverrides(patch);
            sendJson(res, 200, { ok: true, rules: getRulesSnapshot() });
            return;
        }

        if (method === "GET" && pathname === "/internal/samples") {
            loadRuntimeOverrides();
            sendJson(res, 200, { ok: true, samples: buildDemoSamples() });
            return;
        }

        if (method === "POST" && pathname === "/internal/send-quick") {
            if (!LIVE_SEND_ALLOWED) {
                sendJson(res, 403, {
                    ok: false,
                    error: "Chế độ gửi thật đang bị khóa ở server (ZALO_LIVE_SEND=false).",
                });
                return;
            }
            const quota = getHourlyQuotaState();
            if (quota.hourlyLimitReached) {
                await appendMetadataLog({
                    mode: "live",
                    trigger: "quick_send",
                    mailType: "quick_send",
                    status: "hourly_limit",
                    errorCode: "MAX_SEND_PER_HOUR_REACHED",
                });
                sendJson(res, 429, {
                    ok: false,
                    error: `Đã chạm trần gửi theo giờ (${quota.sentLastHour}/${quota.maxSendPerHour}).`,
                });
                return;
            }
            const body = await readJsonBody(req);
            const payload = validateQuickSendPayload(body);
            const targetGroupId = payload.groupId || config.zalo.groupId;
            if (!targetGroupId) {
                sendJson(res, 400, { ok: false, error: "Chưa chọn nhóm Zalo nhận tin." });
                return;
            }
            const api = await ensureZaloApi();
            const zaloMsg = buildFormattedZaloText(payload);
            await sendAlertToGroup(api, targetGroupId, zaloMsg);
            const sentAtIso = new Date().toISOString();
            await recordHourlySends(1);
            await appendMetadataLog({
                mode: "live",
                trigger: "quick_send",
                mailType: "quick_send",
                found: 1,
                processed: 1,
                sent: 1,
                zaloSentAt: sentAtIso,
                caseCount: 1,
                hasAtAll: payload.mentionMode === "all",
                status: "ok",
                details: [
                    {
                        mailType: "quick_send",
                        targetGroupName: config.zalo.groupName || targetGroupId,
                        date: sentAtIso,
                        sent: true,
                        sentAt: sentAtIso,
                        caseCount: 1,
                        urgency: zaloMsg.urgency ?? 0,
                        hasAtAll: payload.mentionMode === "all",
                        mentions: zaloMsg.mentions || [],
                        styles: zaloMsg.styles || [],
                        msg: zaloMsg.msg,
                    },
                ],
            });
            sendJson(res, 200, { ok: true, sent: 1, groupId: targetGroupId });
            return;
        }

        if (method === "GET" && pathname === "/internal/groups/members") {
            loadRuntimeOverrides();
            const requestedGroupId = (url.searchParams.get("groupId") || "").trim();
            const refresh = ["1", "true", "yes"].includes((url.searchParams.get("refresh") || "").trim().toLowerCase());
            const targetGroupId = requestedGroupId || config.zalo.groupId || "";
            if (requestedGroupId && !/^\d{5,30}$/.test(requestedGroupId)) {
                sendJson(res, 400, { ok: false, error: "groupId không hợp lệ (phải là chuỗi số 5–30 chữ số)." });
                return;
            }
            const ctx = loadMemberContext();
            let cached = targetGroupId ? readCachedGroupMembers(targetGroupId) : null;
            let syncedLive = false;
            let syncError = "";

            if (targetGroupId && (refresh || !cached)) {
                if (activeZaloApi || (await hasSavedSession())) {
                    try {
                        cached = await syncMembersForGroupId(targetGroupId, {
                            saveToPrimary: targetGroupId === config.zalo.groupId,
                        });
                        syncedLive = true;
                    } catch (err) {
                        syncError = err?.message || "Không đồng bộ được thành viên nhóm từ Zalo";
                    }
                } else if (refresh) {
                    syncError = "Chưa đăng nhập Zalo (quét QR ở tab Kết nối Zalo trước).";
                }
            }

            const membersList = cached?.members || (targetGroupId === config.zalo.groupId ? ctx.members : []);
            const resolvedGroupName =
                cached?.groupName || (targetGroupId === config.zalo.groupId ? config.zalo.groupName : "");
            let accountZaloMap = {};
            let employeeNameMap = {};
            try {
                const sheetMaps = await fetchStaffSheetMaps({ forceRefresh: refresh });
                accountZaloMap = sheetMaps.accountZaloMap || {};
                employeeNameMap = sheetMaps.employeeNameMap || {};
            } catch {
                // Best-effort đọc Sheet KTV
            }
            sendJson(res, 200, {
                ok: true,
                groupId: targetGroupId,
                groupName: resolvedGroupName,
                updatedAt: cached?.updatedAt || null,
                syncedLive,
                syncError,
                members: membersList,
                manualMap: ctx.manualMap || {},
                legacyUidNames: ctx.legacyUidNames || {},
                accountZaloMap,
                employeeNameMap,
                sheetAccountsCount: Object.keys(accountZaloMap).length,
                fallbackUid: config.sheet.fallbackZaloId || "",
                fallbackName: config.sheet.fallbackName || "Phong Nguyễn",
                liveSendAllowed: LIVE_SEND_ALLOWED,
            });
            return;
        }

        if (method === "POST" && pathname === "/internal/send-batch") {
            loadRuntimeOverrides();
            const body = await readJsonBody(req);
            const payload = validateSendBatchPayload(body);
            const targetGroupId = payload.groupId || config.zalo.groupId;
            const resolvedGroupName =
                payload.groupName ||
                (targetGroupId === config.zalo.groupId ? config.zalo.groupName : "") ||
                targetGroupId;

            if (!targetGroupId) {
                sendJson(res, 400, { ok: false, error: "Chưa chọn nhóm Zalo nhận cảnh báo." });
                return;
            }

            const totalCases = payload.messages.reduce((acc, m) => acc + Number(m.caseCount || 0), 0);
            const hasAtAll = payload.messages.some((m) => m.mentions.some((x) => String(x.uid) === "-1"));

            if (payload.dryRun) {
                const nowIso = new Date().toISOString();
                await appendMetadataLog({
                    mode: "dry_run",
                    trigger: payload.trigger,
                    mailType: payload.mailType,
                    found: payload.messages.length,
                    processed: payload.messages.length,
                    sent: 0,
                    caseCount: totalCases,
                    hasAtAll,
                    status: "ok",
                    zaloSendStatus: "dry_run",
                    targetGroupName: resolvedGroupName,
                    details: payload.messages.map((m) => ({
                        mailType: payload.mailType,
                        ruleName: m.ruleName,
                        targetGroupName: resolvedGroupName,
                        date: nowIso,
                        sent: false,
                        sentAt: null,
                        caseCount: m.caseCount,
                        urgency: m.urgency,
                        hasAtAll: m.mentions.some((x) => String(x.uid) === "-1"),
                        mentions: m.mentions,
                        styles: m.styles,
                        msg: m.msg,
                    })),
                });
                sendJson(res, 200, {
                    ok: true,
                    dryRun: true,
                    sent: 0,
                    totalRequested: payload.messages.length,
                    sentIndices: [],
                    groupId: targetGroupId,
                    groupName: resolvedGroupName,
                });
                return;
            }

            if (!LIVE_SEND_ALLOWED) {
                sendJson(res, 403, {
                    ok: false,
                    code: "LIVE_SEND_DISABLED",
                    error: "Chế độ gửi thật đang bị khóa ở server (ZALO_LIVE_SEND=false).",
                });
                return;
            }

            const quota = getHourlyQuotaState();
            if (quota.hourlyLimitReached) {
                await appendMetadataLog({
                    mode: "live",
                    trigger: payload.trigger,
                    mailType: payload.mailType,
                    found: payload.messages.length,
                    processed: 0,
                    sent: 0,
                    caseCount: totalCases,
                    hasAtAll,
                    status: "hourly_limit",
                    targetGroupName: resolvedGroupName,
                    errorCode: "MAX_SEND_PER_HOUR_REACHED",
                });
                sendJson(res, 429, {
                    ok: false,
                    code: "MAX_SEND_PER_HOUR_REACHED",
                    error: `Đã chạm trần gửi theo giờ (${quota.sentLastHour}/${quota.maxSendPerHour}).`,
                });
                return;
            }

            const remainingHourly = Math.max(1, MAX_SEND_PER_HOUR - quota.sentLastHour);
            const cap = Math.min(MAX_SEND_PER_SCAN, remainingHourly);
            const toSend = payload.messages.slice(0, cap);
            const limited = payload.messages.length > cap;

            const api = await ensureZaloApi();
            const sentIndices = [];
            const detailLogs = [];
            let firstErr = "";

            for (let i = 0; i < toSend.length; i++) {
                const item = toSend[i];
                const zaloPayload = { msg: item.msg };
                if (item.styles.length > 0) zaloPayload.styles = item.styles;
                if (item.mentions.length > 0) zaloPayload.mentions = item.mentions;
                if (item.urgency > 0) zaloPayload.urgency = item.urgency;
                try {
                    await sendAlertToGroup(api, targetGroupId, zaloPayload);
                    const sentAtIso = new Date().toISOString();
                    sentIndices.push(i);
                    detailLogs.push({
                        mailType: payload.mailType,
                        ruleName: item.ruleName,
                        targetGroupName: resolvedGroupName,
                        date: sentAtIso,
                        sent: true,
                        sentAt: sentAtIso,
                        caseCount: item.caseCount,
                        urgency: item.urgency,
                        hasAtAll: item.mentions.some((x) => String(x.uid) === "-1"),
                        mentions: item.mentions,
                        styles: item.styles,
                        msg: item.msg,
                    });
                    if (i < toSend.length - 1) {
                        await new Promise((r) => setTimeout(r, 450));
                    }
                } catch (err) {
                    if (!firstErr) firstErr = err?.message || "Gửi tin nhắn Zalo thất bại";
                    detailLogs.push({
                        mailType: payload.mailType,
                        ruleName: item.ruleName,
                        targetGroupName: resolvedGroupName,
                        date: new Date().toISOString(),
                        sent: false,
                        sentAt: null,
                        caseCount: item.caseCount,
                        urgency: item.urgency,
                        hasAtAll: item.mentions.some((x) => String(x.uid) === "-1"),
                        mentions: item.mentions,
                        styles: item.styles,
                        msg: item.msg,
                    });
                }
            }

            if (sentIndices.length > 0) {
                await recordHourlySends(sentIndices.length);
            }
            const lastSentAt = detailLogs.filter((d) => d.sent).map((d) => d.sentAt).pop() || null;
            await appendMetadataLog({
                mode: "live",
                trigger: payload.trigger,
                mailType: payload.mailType,
                found: payload.messages.length,
                processed: toSend.length,
                sent: sentIndices.length,
                zaloSentAt: lastSentAt,
                caseCount: totalCases,
                hasAtAll,
                status: sentIndices.length > 0 ? "ok" : "error",
                zaloSendStatus: sentIndices.length > 0 ? "sent" : "error",
                targetGroupName: resolvedGroupName,
                errorCode: sentIndices.length === 0 ? "SEND_FAILED" : "",
                details: detailLogs,
            });

            if (sentIndices.length === 0) {
                sendJson(res, 502, {
                    ok: false,
                    sent: 0,
                    sentIndices: [],
                    error: firstErr || "Không gửi được tin nhắn nào lên nhóm Zalo.",
                });
                return;
            }

            sendJson(res, 200, {
                ok: true,
                dryRun: false,
                sent: sentIndices.length,
                totalRequested: payload.messages.length,
                limited,
                sentIndices,
                sentAt: lastSentAt,
                groupId: targetGroupId,
                groupName: resolvedGroupName,
                partialError: firstErr || null,
            });
            return;
        }

        if (method === "POST" && pathname === "/internal/send-image") {
            loadRuntimeOverrides();
            const body = await readJsonBody(req, 10 * 1024 * 1024);
            const rawGroupId = typeof body.groupId === "string" ? body.groupId.trim() : "";
            const rawGroupName = typeof body.groupName === "string" ? body.groupName.trim().slice(0, 150) : "";
            const rawMsg =
                typeof body.msg === "string"
                    ? body.msg
                    : typeof body.caption === "string"
                      ? body.caption
                      : "";
            const msg = rawMsg.slice(0, 2000);
            const trigger = typeof body.trigger === "string" && body.trigger.trim() ? body.trigger.trim().slice(0, 50) : "bc_realtime";
            const mailType = typeof body.mailType === "string" && body.mailType.trim() ? body.mailType.trim().slice(0, 40) : "bc_ton_realtime";
            const ruleName = typeof body.ruleName === "string" && body.ruleName.trim() ? body.ruleName.trim().slice(0, 120) : "BC Tồn RealTime";
            const dryRun = Boolean(body.dryRun);
            const rawB64 = typeof body.imageBase64 === "string" ? body.imageBase64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, "").trim() : "";
            const rawFilename = typeof body.filename === "string" ? body.filename.trim() : "bc_ton_realtime.png";
            const safeFilename = /^[a-zA-Z0-9_.-]+\.(png|jpg|jpeg)$/i.test(rawFilename) ? rawFilename : "bc_ton_realtime.png";
            const imgWidth = Math.max(1, Math.min(8000, Number(body.width) || 1680));
            const imgHeight = Math.max(1, Math.min(12000, Number(body.height) || 900));

            if (!rawB64) {
                sendJson(res, 400, { ok: false, error: "Thiếu dữ liệu ảnh (imageBase64)." });
                return;
            }
            const imgBuffer = Buffer.from(rawB64, "base64");
            if (!imgBuffer.length || imgBuffer.length > 8 * 1024 * 1024) {
                sendJson(res, 400, { ok: false, error: "Kích thước ảnh không hợp lệ (tối đa 8MB)." });
                return;
            }

            const mentions = Array.isArray(body.mentions)
                ? body.mentions
                      .filter(
                          (m) =>
                              m &&
                              typeof m === "object" &&
                              Number.isInteger(m.pos) &&
                              m.pos >= 0 &&
                              Number.isInteger(m.len) &&
                              m.len > 0 &&
                              m.pos + m.len <= msg.length &&
                              (String(m.uid) === "-1" || /^\d{5,30}$/.test(String(m.uid || "")))
                      )
                      .map((m) => ({ pos: m.pos, uid: String(m.uid), len: m.len }))
                : [];
            const hasAtAll = mentions.some((m) => String(m.uid) === "-1");

            if (dryRun) {
                sendJson(res, 200, {
                    ok: true,
                    dryRun: true,
                    sent: 0,
                    groupId: rawGroupId || config.zalo.groupId || "",
                    groupName: rawGroupName || config.zalo.groupName || "",
                    hasAtAll,
                    bytes: imgBuffer.length,
                });
                return;
            }

            if (!LIVE_SEND_ALLOWED) {
                sendJson(res, 403, {
                    ok: false,
                    code: "LIVE_SEND_DISABLED",
                    error: "Chế độ gửi thật đang bị khóa ở server (ZALO_LIVE_SEND=false).",
                });
                return;
            }

            const quota = getHourlyQuotaState();
            if (quota.hourlyLimitReached) {
                await appendMetadataLog({
                    mode: "live",
                    trigger,
                    mailType,
                    found: 1,
                    processed: 0,
                    sent: 0,
                    hasAtAll,
                    status: "hourly_limit",
                    targetGroupName: rawGroupName || config.zalo.groupName || "",
                    errorCode: "MAX_SEND_PER_HOUR_REACHED",
                });
                sendJson(res, 429, {
                    ok: false,
                    code: "MAX_SEND_PER_HOUR_REACHED",
                    error: `Đã chạm trần gửi theo giờ (${quota.sentLastHour}/${quota.maxSendPerHour}).`,
                });
                return;
            }

            const api = await ensureZaloApi();
            let targetGroupId = rawGroupId;
            let resolvedGroupName = rawGroupName;

            if (!targetGroupId && rawGroupName) {
                const found = await findGroupByName(api, rawGroupName);
                if (found.matched) {
                    targetGroupId = found.matched.id;
                    resolvedGroupName = found.matched.name || rawGroupName;
                }
            }
            if (!targetGroupId) {
                targetGroupId = config.zalo.groupId || "";
                resolvedGroupName = resolvedGroupName || config.zalo.groupName || targetGroupId;
            }
            if (!targetGroupId) {
                sendJson(res, 400, {
                    ok: false,
                    error: rawGroupName
                        ? `Không tìm thấy nhóm Zalo khớp tên "${rawGroupName}". Vui lòng chọn nhóm trong danh sách.`
                        : "Chưa chọn nhóm Zalo nhận báo cáo.",
                });
                return;
            }

            const zaloPayload = {
                msg,
                attachments: [
                    {
                        data: imgBuffer,
                        filename: safeFilename,
                        metadata: {
                            totalSize: imgBuffer.length,
                            width: imgWidth,
                            height: imgHeight,
                        },
                    },
                ],
            };
            if (mentions.length > 0) {
                zaloPayload.mentions = mentions;
            }

            try {
                await sendAlertToGroup(api, targetGroupId, zaloPayload);
                const sentAtIso = new Date().toISOString();
                await recordHourlySends(1);
                await appendMetadataLog({
                    mode: "live",
                    trigger,
                    mailType,
                    found: 1,
                    processed: 1,
                    sent: 1,
                    zaloSentAt: sentAtIso,
                    caseCount: Number(body.caseCount || 0),
                    hasAtAll,
                    status: "ok",
                    zaloSendStatus: "sent",
                    targetGroupName: resolvedGroupName || targetGroupId,
                    details: [
                        {
                            mailType,
                            ruleName,
                            targetGroupName: resolvedGroupName || targetGroupId,
                            date: sentAtIso,
                            sent: true,
                            sentAt: sentAtIso,
                            caseCount: Number(body.caseCount || 0),
                            urgency: 0,
                            hasAtAll,
                            mentions,
                            styles: [],
                            msg: `${msg}\n[Ảnh đính kèm: ${safeFilename} (${imgWidth}x${imgHeight})]`,
                        },
                    ],
                });
                sendJson(res, 200, {
                    ok: true,
                    dryRun: false,
                    sent: 1,
                    sentAt: sentAtIso,
                    groupId: targetGroupId,
                    groupName: resolvedGroupName || targetGroupId,
                    hasAtAll,
                    bytes: imgBuffer.length,
                });
            } catch (err) {
                const errMsg = err?.message || "Gửi ảnh báo cáo lên Zalo thất bại";
                await appendMetadataLog({
                    mode: "live",
                    trigger,
                    mailType,
                    found: 1,
                    processed: 1,
                    sent: 0,
                    hasAtAll,
                    status: "error",
                    zaloSendStatus: "error",
                    targetGroupName: resolvedGroupName || targetGroupId,
                    errorCode: "SEND_IMAGE_FAILED",
                    details: [
                        {
                            mailType,
                            ruleName,
                            targetGroupName: resolvedGroupName || targetGroupId,
                            date: new Date().toISOString(),
                            sent: false,
                            sentAt: null,
                            caseCount: Number(body.caseCount || 0),
                            urgency: 0,
                            hasAtAll,
                            mentions,
                            styles: [],
                            msg: `${msg}\n[Lỗi gửi ảnh: ${errMsg}]`,
                        },
                    ],
                });
                sendJson(res, 502, { ok: false, sent: 0, error: errMsg });
            }
            return;
        }

        if (method === "GET" && pathname === "/internal/groups/current") {
            const api = await ensureZaloApi();
            const targetId = config.zalo.groupId;
            if (!targetId) {
                sendJson(res, 400, { ok: false, error: "Chưa chọn nhóm Zalo nhận cảnh báo" });
                return;
            }
            const gInfo = await api.getGroupInfo(targetId);
            const group = gInfo?.gridInfoMap?.[targetId];
            if (!group) {
                sendJson(res, 404, { ok: false, error: `Không tìm thấy thông tin nhóm ${targetId} từ phiên Zalo hiện tại` });
                return;
            }
            const liveName = String(group.name || "").trim();
            const memberCount = Array.isArray(group.memVerList)
                ? group.memVerList.length
                : Number(group.totalMember || 0);
            const savedName = String(config.zalo.groupName || "").trim();
            const nameMismatch = Boolean(savedName && liveName && savedName.normalize("NFC") !== liveName.normalize("NFC"));
            sendJson(res, 200, {
                ok: true,
                groupId: targetId,
                liveGroupName: liveName,
                memberCount,
                savedGroupName: savedName,
                nameMismatch,
            });
            return;
        }

        if (method === "POST" && pathname === "/internal/schedule/toggle") {
            const body = await readJsonBody(req);
            const resSched = setScheduleEnabled(Boolean(body.enabled));
            sendJson(res, 200, { ok: true, ...resSched });
            return;
        }

        if (method === "POST" && pathname === "/internal/qr/start") {
            const started = startQrLoginFlow();
            sendJson(res, 200, { ok: true, ...started });
            return;
        }

        if (method === "GET" && pathname === "/internal/qr/status") {
            if (qrState.state === "qr_ready" && qrState.expiresAt && Date.now() > new Date(qrState.expiresAt).getTime()) {
                await deleteQrFileSafe();
                qrState = {
                    state: "expired",
                    expiresAt: null,
                    displayName: "",
                    error: "Mã QR đã hết hạn (60s).",
                };
            }
            let qrBase64 = "";
            if (qrState.state === "qr_ready") {
                try {
                    const buf = await fsp.readFile(config.zalo.qrPath);
                    qrBase64 = `data:image/png;base64,${buf.toString("base64")}`;
                } catch {
                    qrBase64 = "";
                }
            }
            res.writeHead(200, {
                "Content-Type": "application/json; charset=utf-8",
                "Cache-Control": "no-store, no-cache, must-revalidate",
                "Pragma": "no-cache",
            });
            res.end(JSON.stringify({ ok: true, ...qrState, qrImage: qrBase64 }));
            return;
        }

        if (method === "GET" && pathname === "/internal/groups") {
            const api = await ensureZaloApi();
            const { all } = await findGroupByName(api, config.zalo.groupName);
            sendJson(res, 200, { ok: true, groups: all });
            return;
        }

        if (method === "POST" && pathname === "/internal/groups/select") {
            const body = await readJsonBody(req);
            assertAllowedKeys(body, ["groupId", "groupName"]);
            const groupId = typeof body.groupId === "string" ? body.groupId.trim() : "";
            const groupName = typeof body.groupName === "string" ? body.groupName.trim() : "";
            if (!/^\d{5,30}$/.test(groupId)) {
                sendJson(res, 400, { ok: false, error: "groupId không hợp lệ (phải là chuỗi số 5–30 chữ số)." });
                return;
            }
            if (groupName.length > 120) {
                sendJson(res, 400, { ok: false, error: "groupName vượt quá 120 ký tự." });
                return;
            }
            saveRuntimeOverrides({ groupId, groupName });
            let membersSynced = null;
            if (activeZaloApi || (await hasSavedSession())) {
                try {
                    membersSynced = await syncMembersForCurrentGroup();
                } catch {
                    // Best-effort khi chọn nhóm; có thể đồng bộ lại thủ công
                }
            }
            sendJson(res, 200, { ok: true, groupId, groupName, membersSynced });
            return;
        }

        if (method === "POST" && pathname === "/internal/sync/members") {
            const total = await syncMembersForCurrentGroup();
            sendJson(res, 200, { ok: true, total });
            return;
        }

        if (method === "POST" && pathname === "/internal/sync/sheet") {
            const map = await syncSheetToCache();
            sendJson(res, 200, { ok: true, total: map.size });
            return;
        }

        if (method === "GET" && pathname === "/internal/ktv-map") {
            const ctx = loadMemberContext();
            sendJson(res, 200, { ok: true, manualMap: ctx.manualMap, members: ctx.members });
            return;
        }

        if (method === "PUT" && pathname === "/internal/ktv-map") {
            const body = await readJsonBody(req);
            const sanitized = validateKtvMapPayload(body);
            await atomicWriteFile(config.storage.ktvMapPath, JSON.stringify(sanitized, null, 2));
            sendJson(res, 200, { ok: true, total: Object.keys(sanitized).length });
            return;
        }

        if (method === "POST" && pathname === "/internal/matcher/test") {
            const body = await readJsonBody(req);
            assertAllowedKeys(body, ["ktvName"]);
            if (typeof body.ktvName !== "string") {
                sendJson(res, 400, { ok: false, error: "ktvName phải là chuỗi." });
                return;
            }
            const ktvName = body.ktvName.trim();
            if (!ktvName || ktvName.length > 80) {
                sendJson(res, 400, { ok: false, error: "ktvName phải từ 1 đến 80 ký tự." });
                return;
            }
            sendJson(res, 200, { ok: true, ...matchKtvWithTier(ktvName) });
            return;
        }

        if (method === "POST" && pathname === "/internal/disconnect") {
            setScheduleEnabled(false);
            activeZaloApi = null;
            qrState = { state: "idle", expiresAt: null, displayName: "", error: "" };
            await deleteQrFileSafe();
            try {
                await fsp.unlink(config.zalo.sessionPath);
            } catch {
                // chưa có file session
            }
            sendJson(res, 200, { ok: true, disconnected: true });
            return;
        }

        if (method === "GET" && pathname === "/internal/logs") {
            const date = url.searchParams.get("date") || "";
            const page = Number(url.searchParams.get("page") || 1);
            const pageSize = Number(url.searchParams.get("pageSize") || 20);
            const data = await readMetadataLogs({ date, page, pageSize });
            sendJson(res, 200, { ok: true, ...data });
            return;
        }

        if (method === "POST" && pathname === "/internal/shutdown") {
            setScheduleEnabled(false, { persist: false });
            releaseLock();
            sendJson(res, 200, { ok: true });
            setTimeout(() => {
                server.closeAllConnections?.();
                server.close(() => process.exit(0));
                process.exit(0);
            }, 80);
            return;
        }

        sendJson(res, 404, { ok: false, error: "Not found" });
    } catch (err) {
        const code = err?.statusCode && Number.isInteger(err.statusCode) ? err.statusCode : (err instanceof SyntaxError ? 400 : 500);
        sendJson(res, code, { ok: false, error: err?.message || "Internal sidecar error" });
    }
});

server.listen(PORT, HOST, async () => {
    const addr = server.address();
    const boundPort = typeof addr === "object" && addr ? addr.port : PORT;
    try {
        await acquireLock(boundPort);
    } catch (err) {
        console.error("[sidecar] Lock error:", err.message);
        process.exit(1);
    }
    const savedOverrides = loadRuntimeOverrides();
    if (AUTOSTART_SCHEDULE || savedOverrides.lastScheduleEnabled === true) {
        setScheduleEnabled(true, { persist: false });
    }
    if (config.directToMail?.ackTrackingEnabled !== false) {
        hasSavedSession()
            .then((saved) => {
                if (saved) return ensureZaloApi();
                return null;
            })
            .catch((err) => {
                console.warn(`[direct-mail-ack] Chưa khởi động được listener Zalo lúc boot: ${err?.message || err}`);
            });
    }
    console.log(`SIDECAR_READY port=${boundPort}`);
});

for (const sig of ["SIGINT", "SIGTERM"]) {
    process.on(sig, () => {
        setScheduleEnabled(false, { persist: false });
        releaseLock();
        server.close(() => process.exit(0));
    });
}
process.on("exit", releaseLock);

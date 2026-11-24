import http from "node:http";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import cron from "node-cron";
import { Zalo, LoginQRCallbackEventType } from "zca-js";
import { config, RUNTIME_DIR, saveRuntimeOverrides, loadRuntimeOverrides } from "./config.js";
import { runScanAndNotify } from "./scanner.js";
import { hasSavedSession, loginZaloFromSession, findGroupByName } from "./zalo-client.js";
import { syncSheetToCache } from "./sheet-lookup.js";
import { loadMemberContext, findMemberForKtv } from "./member-matcher.js";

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
const MAX_JSON_BODY_BYTES = 64 * 1024;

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

function acquireLock(boundPort) {
    ensureRuntimeDir();
    const lockPath = config.storage.lockPath;
    if (fs.existsSync(lockPath)) {
        try {
            const existing = JSON.parse(fs.readFileSync(lockPath, "utf8"));
            if (existing?.pid && existing.pid !== process.pid && isPidAlive(existing.pid)) {
                throw new Error(`Sidecar instance already running (pid=${existing.pid})`);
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
    const fiveMin = 5 * 60 * 1000;
    const nextMs = Math.ceil((now + 1000) / fiveMin) * fiveMin;
    return new Date(nextMs).toISOString();
}

async function appendMetadataLog(entry) {
    ensureRuntimeDir();
    const line = JSON.stringify({
        id: crypto.randomUUID(),
        timestamp: new Date().toISOString(),
        mode: entry.mode || "dry_run",
        trigger: entry.trigger || "manual",
        mailType: entry.mailType || "none",
        found: Number(entry.found || 0),
        processed: Number(entry.processed || 0),
        sent: Number(entry.sent || 0),
        caseCount: Number(entry.caseCount || 0),
        hasAtAll: Boolean(entry.hasAtAll),
        status: entry.status || "ok",
        errorCode: entry.errorCode || "",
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
                    return JSON.parse(l);
                } catch {
                    return null;
                }
            })
            .filter(Boolean)
            .reverse();
        if (date) {
            items = items.filter((it) => String(it.timestamp || "").startsWith(date));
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
    maxAgeMinutes = 60,
    confirmSentIdsRecovery = false,
} = {}) {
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
            maxAgeMinutes,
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
            caseCount,
            hasAtAll: result.hasAtAll,
            status: forcedReason ? "fallback_dry_run" : "ok",
            errorCode: forcedReason,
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

function setScheduleEnabled(enabled) {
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
            },
            { timezone: config.schedule.timezone }
        );
        nextScanAt = computeNextCronIso();
    } else {
        nextScanAt = null;
    }
    saveRuntimeOverrides({ lastScheduleEnabled: scheduleEnabled });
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
    if (activeZaloApi) return activeZaloApi;
    if (!(await hasSavedSession())) {
        throw new Error("Chưa có phiên đăng nhập Zalo. Vui lòng quét QR trước.");
    }
    activeZaloApi = await loginZaloFromSession();
    return activeZaloApi;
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
                maxAgeMinutes: typeof body.maxAgeMinutes === "number" ? body.maxAgeMinutes : 60,
            });
            sendJson(res, outcome.statusCode, outcome.ok ? { ok: true, ...outcome.result } : { ok: false, busy: Boolean(outcome.busy), error: outcome.error });
            return;
        }

        if (method === "POST" && pathname === "/internal/scan/live") {
            const body = await readJsonBody(req);
            // Ở chế độ gửi thật, luôn bỏ qua ignoreSentCache và giữ maxAgeMinutes=60
            const outcome = await executeScan({
                dryRun: false,
                trigger: "manual",
                ignoreSentCache: false,
                maxAgeMinutes: 60,
                confirmSentIdsRecovery: Boolean(body.confirmSentIdsRecovery),
            });
            sendJson(res, outcome.statusCode, outcome.ok ? { ok: true, ...outcome.result } : { ok: false, busy: Boolean(outcome.busy), error: outcome.error });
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
            sendJson(res, 200, { ok: true, groupId, groupName });
            return;
        }

        if (method === "POST" && pathname === "/internal/sync/members") {
            if (!config.zalo.groupId) {
                sendJson(res, 400, { ok: false, error: "Chưa chọn nhóm Zalo nhận cảnh báo" });
                return;
            }
            const api = await ensureZaloApi();
            const gInfo = await api.getGroupInfo(config.zalo.groupId);
            const group = gInfo.gridInfoMap?.[config.zalo.groupId];
            if (!group) {
                sendJson(res, 404, { ok: false, error: `Không lấy được thông tin nhóm ${config.zalo.groupId}` });
                return;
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
            ensureRuntimeDir();
            await fsp.writeFile(
                config.storage.groupMembersPath,
                JSON.stringify({ updatedAt: new Date().toISOString(), groupId: config.zalo.groupId, groupName: group.name || config.zalo.groupName, total: members.length, members }, null, 2),
                "utf8"
            );
            sendJson(res, 200, { ok: true, total: members.length });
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
            setScheduleEnabled(false);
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

server.listen(PORT, HOST, () => {
    const addr = server.address();
    const boundPort = typeof addr === "object" && addr ? addr.port : PORT;
    try {
        acquireLock(boundPort);
    } catch (err) {
        console.error("[sidecar] Lock error:", err.message);
        process.exit(1);
    }
    if (AUTOSTART_SCHEDULE) {
        setScheduleEnabled(true);
    }
    console.log(`SIDECAR_READY port=${boundPort}`);
});

for (const sig of ["SIGINT", "SIGTERM"]) {
    process.on(sig, () => {
        setScheduleEnabled(false);
        releaseLock();
        server.close(() => process.exit(0));
    });
}
process.on("exit", releaseLock);

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, "..");

const DEFAULT_RUNTIME_DIR = path.resolve(ROOT_DIR, "..", "..", "runtime", "zalo_alert");
export const RUNTIME_DIR = path.resolve(process.env.ZALO_RUNTIME_DIR || DEFAULT_RUNTIME_DIR);

function parseAssigneeKeywords(raw) {
    if (!raw) return [];
    return String(raw)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
}

export const config = {
    imap: {
        host: process.env.ZALO_IMAP_HOST || "mail.fpt.net",
        port: Number(process.env.ZALO_IMAP_PORT || 993),
        secure: (process.env.ZALO_IMAP_TLS ?? "true").toLowerCase() === "true",
        user: process.env.ZALO_MAIL_USER || "",
        pass: process.env.ZALO_MAIL_PASS || "",
    },
    zalo: {
        groupName: process.env.ZALO_GROUP_NAME || "",
        groupId: process.env.ZALO_GROUP_ID || "",
        sessionPath: path.join(RUNTIME_DIR, "zalo-session.json"),
        qrPath: path.join(RUNTIME_DIR, "qr.png"),
    },
    storage: {
        sentIdsPath: path.join(RUNTIME_DIR, "sent-ids.json"),
        groupMembersPath: path.join(RUNTIME_DIR, "group-members.json"),
        ktvMapPath: path.join(RUNTIME_DIR, "ktv-map.json"),
        sheetContractsPath: path.join(RUNTIME_DIR, "sheet-contracts.json"),
        runtimeConfigPath: path.join(RUNTIME_DIR, "runtime-config.json"),
        scanLogsPath: path.join(RUNTIME_DIR, "scan-logs.jsonl"),
        lockPath: path.join(RUNTIME_DIR, "sidecar.lock"),
    },
    redis: {
        url: "",
        token: "",
    },
    cronSecret: "",
    schedule: {
        timezone: process.env.ZALO_TIMEZONE || "Asia/Ho_Chi_Minh",
        crons: ["*/5 * * * *"],
    },
    subjectPrefix: "[Inside New V5]",
    subjectPatterns: [
        "CẢNH BÁO CA VỤ TRỄ HẸN",
        "CẢNH BÁO NGUY CƠ TRỄ HẸN CAO",
        "CẢNH BÁO NGUY CƠ TRỄ HẸN",
    ],
    socSr: {
        prefix: "[SOC - SR]",
        minCount: Number(process.env.ZALO_SOC_SR_MIN_COUNT || 2),
        assigneeKeywords: parseAssigneeKeywords(process.env.ZALO_SOC_SR_ASSIGNEE_KEYWORDS || ""),
    },
    sheet: {
        id: process.env.ZALO_GOOGLE_SHEET_ID || "",
        gid: process.env.ZALO_GOOGLE_SHEET_GID || "",
        fallbackZaloId: process.env.ZALO_FALLBACK_ZALO_ID || "",
    },
};

export function loadRuntimeOverrides() {
    try {
        const raw = fs.readFileSync(config.storage.runtimeConfigPath, "utf8");
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") {
            if (typeof parsed.groupId === "string") config.zalo.groupId = parsed.groupId;
            if (typeof parsed.groupName === "string") config.zalo.groupName = parsed.groupName;
            if (typeof parsed.socSrMinCount === "number" && parsed.socSrMinCount >= 1) {
                config.socSr.minCount = parsed.socSrMinCount;
            }
            if (Array.isArray(parsed.assigneeKeywords)) {
                config.socSr.assigneeKeywords = parsed.assigneeKeywords.filter(Boolean);
            }
            return parsed;
        }
    } catch {
        // Chưa có file runtime-config.json
    }
    return {};
}

export function saveRuntimeOverrides(patch) {
    fs.mkdirSync(RUNTIME_DIR, { recursive: true });
    let current = {};
    try {
        current = JSON.parse(fs.readFileSync(config.storage.runtimeConfigPath, "utf8")) || {};
    } catch {
        current = {};
    }
    const next = { ...current, ...patch, updatedAt: new Date().toISOString() };
    const tmpPath = path.join(RUNTIME_DIR, `.runtime-config.json.tmp.${process.pid}.${Date.now()}`);
    fs.writeFileSync(tmpPath, JSON.stringify(next, null, 2), "utf8");
    fs.renameSync(tmpPath, config.storage.runtimeConfigPath);
    loadRuntimeOverrides();
    return next;
}

loadRuntimeOverrides();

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
        legacyUidNamesPath: path.join(RUNTIME_DIR, "legacy-uid-names.json"),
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
        crons: ["* * * * *"],
    },
    subjectPrefix: "[Inside New V5]",
    subjectPatterns: [
        "CẢNH BÁO CA VỤ TRỄ HẸN",
        "CẢNH BÁO NGUY CƠ TRỄ HẸN CAO",
        "CẢNH BÁO NGUY CƠ TRỄ HẸN",
    ],
    rules: {
        insideV5Enabled: true,
        socSrEnabled: true,
        maxAgeMinutes: 30,
        customRules: [],
    },
    directToMail: {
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
    },
    socSr: {
        prefix: "[SOC - SR]",
        minCount: Number(process.env.ZALO_SOC_SR_MIN_COUNT || 2),
        assigneeKeywords: parseAssigneeKeywords(process.env.ZALO_SOC_SR_ASSIGNEE_KEYWORDS || ""),
    },
    sheet: {
        id: process.env.ZALO_GOOGLE_SHEET_ID || "",
        gid: process.env.ZALO_GOOGLE_SHEET_GID || "",
        employeeGid: process.env.ZALO_EMPLOYEE_SHEET_GID || "32204814",
        fallbackZaloId: process.env.ZALO_FALLBACK_ZALO_ID || "",
        fallbackName: process.env.ZALO_FALLBACK_NAME || "Phong Nguyễn",
    },
};

export function loadRuntimeOverrides() {
    try {
        const raw = fs.readFileSync(config.storage.runtimeConfigPath, "utf8");
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") {
            if (typeof parsed.groupId === "string") config.zalo.groupId = parsed.groupId;
            if (typeof parsed.groupName === "string") config.zalo.groupName = parsed.groupName;
            if (typeof parsed.insideV5Enabled === "boolean") {
                config.rules.insideV5Enabled = parsed.insideV5Enabled;
            }
            if (typeof parsed.socSrEnabled === "boolean") {
                config.rules.socSrEnabled = parsed.socSrEnabled;
            }
            if (typeof parsed.maxAgeMinutes === "number" && parsed.maxAgeMinutes >= 5 && parsed.maxAgeMinutes <= 1440) {
                config.rules.maxAgeMinutes = Math.floor(parsed.maxAgeMinutes);
            }
            if (Array.isArray(parsed.subjectPatterns) && parsed.subjectPatterns.length > 0) {
                config.subjectPatterns = parsed.subjectPatterns
                    .map((s) => String(s || "").trim())
                    .filter(Boolean);
            }
            if (typeof parsed.socSrMinCount === "number" && parsed.socSrMinCount >= 1) {
                config.socSr.minCount = parsed.socSrMinCount;
            }
            if (Array.isArray(parsed.assigneeKeywords)) {
                config.socSr.assigneeKeywords = parsed.assigneeKeywords
                    .map((s) => String(s || "").trim())
                    .filter(Boolean);
            }
            if (Array.isArray(parsed.customRules)) {
                config.rules.customRules = parsed.customRules;
            }
            if (parsed.directToMail && typeof parsed.directToMail === "object" && !Array.isArray(parsed.directToMail)) {
                const dm = parsed.directToMail;
                if (typeof dm.enabled === "boolean") config.directToMail.enabled = dm.enabled;
                if (Array.isArray(dm.subjectKeywords)) {
                    config.directToMail.subjectKeywords = [
                        ...new Set(
                            dm.subjectKeywords
                                .map((s) => String(s || "").normalize("NFC").trim())
                                .filter((s) => s && s.length <= 100)
                        ),
                    ].slice(0, 30);
                }
                if (Array.isArray(dm.toEmails)) {
                    const cleanEmails = [
                        ...new Set(
                            dm.toEmails
                                .map((e) => String(e || "").trim().toLowerCase())
                                .filter((e) => e && e.includes("@") && e.length <= 120)
                        ),
                    ];
                    if (cleanEmails.length > 0 || (config.directToMail.subjectKeywords || []).length > 0) {
                        config.directToMail.toEmails = cleanEmails;
                    }
                }
                if (typeof dm.includeCc === "boolean") config.directToMail.includeCc = dm.includeCc;
                if (typeof dm.sendAsImage === "boolean") config.directToMail.sendAsImage = dm.sendAsImage;
                if (typeof dm.ackTrackingEnabled === "boolean") {
                    config.directToMail.ackTrackingEnabled = dm.ackTrackingEnabled;
                }
                if (
                    typeof dm.ackDigestIntervalMinutes === "number" &&
                    dm.ackDigestIntervalMinutes >= 10 &&
                    dm.ackDigestIntervalMinutes <= 360
                ) {
                    config.directToMail.ackDigestIntervalMinutes = Math.floor(dm.ackDigestIntervalMinutes);
                }
                if (typeof dm.ackUserName === "string" && dm.ackUserName.trim()) {
                    config.directToMail.ackUserName = dm.ackUserName.normalize("NFC").trim().slice(0, 80);
                }
                if (Array.isArray(dm.ackUserIds)) {
                    config.directToMail.ackUserIds = [
                        ...new Set(
                            dm.ackUserIds
                                .map((u) => String(u || "").trim())
                                .filter((u) => /^\d{5,30}$/.test(u))
                        ),
                    ].slice(0, 10);
                }
                if (typeof dm.groupId === "string") {
                    const gid = dm.groupId.trim();
                    config.directToMail.groupId = /^\d{5,30}$/.test(gid) ? gid : "";
                }
                if (typeof dm.groupName === "string" && dm.groupName.trim()) {
                    config.directToMail.groupName = dm.groupName.trim().slice(0, 120);
                }
                if (Array.isArray(dm.excludeSubjectPrefixes)) {
                    config.directToMail.excludeSubjectPrefixes = dm.excludeSubjectPrefixes
                        .map((s) => String(s || "").trim())
                        .filter(Boolean)
                        .slice(0, 30);
                }
                if (typeof dm.maxBodyChars === "number" && dm.maxBodyChars >= 200 && dm.maxBodyChars <= 3000) {
                    config.directToMail.maxBodyChars = Math.floor(dm.maxBodyChars);
                }
                if (typeof dm.maxAgeMinutes === "number" && dm.maxAgeMinutes >= 5 && dm.maxAgeMinutes <= 1440) {
                    config.directToMail.maxAgeMinutes = Math.floor(dm.maxAgeMinutes);
                }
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

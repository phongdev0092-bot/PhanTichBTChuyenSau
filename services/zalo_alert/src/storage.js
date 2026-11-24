import { Redis } from "@upstash/redis";
import fs from "node:fs/promises";
import path from "node:path";
import { config } from "./config.js";

const REDIS_SESSION_KEY = "zalo:session";
const REDIS_SENT_IDS_KEY = "zalo:sent_ids";

function getRedisClient() {
    if (config.redis.url && config.redis.token) {
        return new Redis({
            url: config.redis.url,
            token: config.redis.token,
        });
    }
    return null;
}

export async function loadSentIds() {
    const redis = getRedisClient();
    if (redis) {
        const data = await redis.get(REDIS_SENT_IDS_KEY);
        return Array.isArray(data) ? data : [];
    }
    try {
        const raw = await fs.readFile(config.storage.sentIdsPath, "utf8");
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

export async function saveSentId(messageId) {
    if (!messageId) return;
    const ids = await loadSentIds();
    if (!ids.includes(messageId)) {
        ids.push(messageId);
    }
    const trimmed = ids.slice(-500);

    const redis = getRedisClient();
    if (redis) {
        await redis.set(REDIS_SENT_IDS_KEY, trimmed);
        return;
    }

    await fs.mkdir(path.dirname(config.storage.sentIdsPath), { recursive: true });
    await fs.writeFile(
        config.storage.sentIdsPath,
        JSON.stringify(trimmed, null, 2),
        "utf8"
    );
}

export async function loadZaloSession() {
    const redis = getRedisClient();
    if (redis) {
        const data = await redis.get(REDIS_SESSION_KEY);
        if (data) return data;
    }
    const raw = await fs.readFile(config.zalo.sessionPath, "utf8");
    return JSON.parse(raw);
}

export async function hasZaloSession() {
    const redis = getRedisClient();
    if (redis) {
        const exists = await redis.exists(REDIS_SESSION_KEY);
        if (exists) return true;
    }
    try {
        await fs.access(config.zalo.sessionPath);
        return true;
    } catch {
        return false;
    }
}

export async function saveZaloSession(credentials) {
    const redis = getRedisClient();
    if (redis) {
        await redis.set(REDIS_SESSION_KEY, credentials);
    }
    // Trên Vercel filesystem là read-only (trừ /tmp), nên chỉ ghi file nếu ghi được
    try {
        await fs.mkdir(path.dirname(config.zalo.sessionPath), { recursive: true });
        await fs.writeFile(
            config.zalo.sessionPath,
            JSON.stringify(credentials, null, 2),
            "utf8"
        );
    } catch {
        // Bỏ qua lỗi ghi đĩa nếu đang chạy trên môi trường serverless read-only
    }
}

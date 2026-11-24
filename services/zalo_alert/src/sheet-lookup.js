import fs from "node:fs/promises";
import path from "node:path";
import { config } from "./config.js";

const CACHE_PATH = config.storage.sheetContractsPath;
const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // Tự động làm mới cache sau mỗi 6 giờ

/**
 * Parse 1 dòng CSV có xử lý dấu ngoặc kép "..." chứa dấu phẩy.
 */
function parseCsvLine(line) {
    const cols = [];
    let cur = "";
    let inQuotes = false;

    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') {
            if (inQuotes && line[i + 1] === '"') {
                cur += '"';
                i++;
            } else {
                inQuotes = !inQuotes;
            }
        } else if (ch === "," && !inQuotes) {
            cols.push(cur.trim());
            cur = "";
        } else {
            cur += ch;
        }
    }
    cols.push(cur.trim());
    return cols;
}

/**
 * Tải Google Sheet mới nhất và lưu ra data/sheet-contracts.json.
 */
export async function syncSheetToCache() {
    const url = `https://docs.google.com/spreadsheets/d/${config.sheet.id}/export?format=csv&gid=${config.sheet.gid}`;
    const res = await fetch(url);
    if (!res.ok) {
        throw new Error(`Không tải được Google Sheet (HTTP ${res.status})`);
    }

    const csv = await res.text();
    const lines = csv.split(/\r?\n/).filter(Boolean);
    const contracts = {};

    for (let i = 1; i < lines.length; i++) {
        const cols = parseCsvLine(lines[i]);
        const contract = (cols[1] || "").trim().toUpperCase(); // Cột B
        const zaloId = (cols[21] || "").trim(); // Cột V
        if (contract && /^\d+$/.test(zaloId)) {
            contracts[contract] = zaloId;
        }
    }

    const payload = {
        updatedAt: new Date().toISOString(),
        total: Object.keys(contracts).length,
        contracts,
    };

    try {
        await fs.mkdir(path.dirname(CACHE_PATH), { recursive: true });
        await fs.writeFile(CACHE_PATH, JSON.stringify(payload), "utf8");
    } catch {
        // Bỏ qua nếu chạy trên môi trường read-only
    }

    return new Map(Object.entries(contracts));
}

/**
 * Đọc Map hợp đồng từ cache JSON (nhanh <5ms). Tự động tải lại nếu cache chưa có hoặc quá 6 giờ.
 */
export async function fetchContractZaloMap({ forceRefresh = false } = {}) {
    if (!forceRefresh) {
        try {
            const raw = await fs.readFile(CACHE_PATH, "utf8");
            const cached = JSON.parse(raw);
            const ageMs = Date.now() - new Date(cached.updatedAt || 0).getTime();
            if (cached?.contracts && ageMs < CACHE_TTL_MS) {
                return new Map(Object.entries(cached.contracts));
            }
        } catch {
            // Chưa có cache, tải mới
        }
    }

    try {
        return await syncSheetToCache();
    } catch (err) {
        // Nếu tải mới lỗi, dùng lại cache cũ nếu còn
        try {
            const raw = await fs.readFile(CACHE_PATH, "utf8");
            const cached = JSON.parse(raw);
            if (cached?.contracts) {
                return new Map(Object.entries(cached.contracts));
            }
        } catch {
            // Không có cache cũ
        }
        throw err;
    }
}

/**
 * Tra cứu ID_ZALO theo Số hợp đồng. Nếu không có hoặc trống thì trả về fallbackZaloId.
 */
export function resolveZaloIdForContract(contract, contractMap) {
    const key = (contract || "").trim().toUpperCase();
    if (key && contractMap && contractMap.has(key)) {
        return contractMap.get(key);
    }
    return config.sheet.fallbackZaloId;
}

if (process.argv[1] && process.argv[1].endsWith("sheet-lookup.js")) {
    syncSheetToCache()
        .then((map) => {
            console.log(`✅ Đã đồng bộ ${map.size} hợp đồng từ Google Sheet vào data/sheet-contracts.json`);
        })
        .catch((err) => {
            console.error("❌ Lỗi đồng bộ Sheet:", err.message || err);
            process.exit(1);
        });
}

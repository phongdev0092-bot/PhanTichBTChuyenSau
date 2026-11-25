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

async function fetchEmployeeAccountNameMap() {
    if (!config.sheet.id || !config.sheet.employeeGid) return {};
    try {
        const url = `https://docs.google.com/spreadsheets/d/${config.sheet.id}/export?format=csv&gid=${config.sheet.employeeGid}`;
        const res = await fetch(url);
        if (!res.ok) return {};
        const csv = await res.text();
        const lines = csv.split(/\r?\n/).filter(Boolean);
        const accToName = {};
        for (let i = 1; i < lines.length; i++) {
            const cols = parseCsvLine(lines[i]);
            const fullName = (cols[4] || "").trim(); // Cột E: Họ Tên NV
            const acc = (cols[6] || "").trim().toLowerCase(); // Cột G: Inside Account
            if (acc && fullName) {
                accToName[acc] = fullName;
            }
        }
        return accToName;
    } catch {
        return {};
    }
}

function attachContractMeta(map, contractNames = {}, accountZaloMap = {}, employeeNameMap = {}) {
    map.contractNames = new Map(Object.entries(contractNames || {}));
    map.accountZaloMap = accountZaloMap || {};
    map.employeeNameMap = employeeNameMap || {};
    return map;
}

/**
 * Tải Google Sheet mới nhất và lưu ra sheet-contracts.json
 * (gồm contracts, contractNames, accountZaloMap: KTV Chính cột H -> ID_ZALO cột V, và employeeNameMap: Inside Account -> Họ Tên NV).
 */
export async function syncSheetToCache() {
    const url = `https://docs.google.com/spreadsheets/d/${config.sheet.id}/export?format=csv&gid=${config.sheet.gid}`;
    const [res, accToName] = await Promise.all([fetch(url), fetchEmployeeAccountNameMap()]);
    if (!res.ok) {
        throw new Error(`Không tải được Google Sheet (HTTP ${res.status})`);
    }

    const csv = await res.text();
    const lines = csv.split(/\r?\n/).filter(Boolean);
    const contracts = {};
    const contractNames = {};
    const accountZaloMap = {};

    for (let i = 1; i < lines.length; i++) {
        const cols = parseCsvLine(lines[i]);
        const contract = (cols[1] || "").trim().toUpperCase(); // Cột B: Số hợp đồng
        const ktvAcc = (cols[7] || "").trim().toLowerCase(); // Cột H: KTV Chính
        const zaloId = (cols[21] || "").trim(); // Cột V: ID_ZALO
        if (contract && /^\d+$/.test(zaloId)) {
            contracts[contract] = zaloId;
        }
        if (contract && ktvAcc) {
            contractNames[contract] = accToName[ktvAcc] || ktvAcc;
        }
        if (ktvAcc && /^\d+$/.test(zaloId) && !accountZaloMap[ktvAcc]) {
            accountZaloMap[ktvAcc] = zaloId;
        }
    }

    const payload = {
        updatedAt: new Date().toISOString(),
        total: Object.keys(contracts).length,
        contracts,
        contractNames,
        accountZaloMap,
        employeeNameMap: accToName || {},
    };

    try {
        await fs.mkdir(path.dirname(CACHE_PATH), { recursive: true });
        await fs.writeFile(CACHE_PATH, JSON.stringify(payload), "utf8");
    } catch {
        // Bỏ qua nếu chạy trên môi trường read-only
    }

    return attachContractMeta(new Map(Object.entries(contracts)), contractNames, accountZaloMap, accToName || {});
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
            if (
                cached?.contracts &&
                cached?.contractNames &&
                cached?.accountZaloMap &&
                cached?.employeeNameMap &&
                ageMs < CACHE_TTL_MS
            ) {
                return attachContractMeta(
                    new Map(Object.entries(cached.contracts)),
                    cached.contractNames,
                    cached.accountZaloMap,
                    cached.employeeNameMap
                );
            }
        } catch {
            // Chưa có cache hoặc cache cũ chưa có đủ accountZaloMap/employeeNameMap, tải mới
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
                return attachContractMeta(
                    new Map(Object.entries(cached.contracts)),
                    cached.contractNames || {},
                    cached.accountZaloMap || {},
                    cached.employeeNameMap || {}
                );
            }
        } catch {
            // Không có cache cũ
        }
        throw err;
    }
}

/**
 * Đọc nhanh bảng đối chiếu Inside Account -> ID_ZALO và Họ Tên NV (tự đồng bộ nếu thiếu).
 */
export async function fetchStaffSheetMaps({ forceRefresh = false } = {}) {
    const map = await fetchContractZaloMap({ forceRefresh });
    return {
        accountZaloMap: map.accountZaloMap || {},
        employeeNameMap: map.employeeNameMap || {},
    };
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

/**
 * Tra cứu đầy đủ { uid, ktvName, isFallback } cho Số hợp đồng.
 */
export function resolveContractOwner(contract, contractMap) {
    const key = (contract || "").trim().toUpperCase();
    const hasUid = Boolean(key && contractMap && contractMap.has(key));
    const hasName = Boolean(key && contractMap?.contractNames && contractMap.contractNames.has(key));
    if (hasUid || hasName) {
        return {
            uid: hasUid ? contractMap.get(key) : "",
            ktvName: hasName ? contractMap.contractNames.get(key) : "",
            isFallback: false,
        };
    }
    return {
        uid: config.sheet.fallbackZaloId || "",
        ktvName: config.sheet.fallbackName || "Phong Nguyễn",
        isFallback: true,
    };
}

if (process.argv[1] && process.argv[1].endsWith("sheet-lookup.js")) {
    syncSheetToCache()
        .then((map) => {
            console.log(`✅ Đã đồng bộ ${map.size} hợp đồng từ Google Sheet vào ${CACHE_PATH}`);
        })
        .catch((err) => {
            console.error("❌ Lỗi đồng bộ Sheet:", err.message || err);
            process.exit(1);
        });
}

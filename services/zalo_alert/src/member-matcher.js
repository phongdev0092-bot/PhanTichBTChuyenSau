import fs from "node:fs";
import { config } from "./config.js";

const MEMBERS_PATH = config.storage.groupMembersPath;
const KTV_MAP_PATH = config.storage.ktvMapPath;
const LEGACY_UID_NAMES_PATH = config.storage.legacyUidNamesPath;

function stripAccents(str = "") {
    return str
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/đ/g, "d")
        .replace(/Đ/g, "D")
        .replace(/\s+/g, " ")
        .trim()
        .toLowerCase();
}

export function loadMemberContext() {
    let members = [];
    let manualMap = {};
    let legacyUidNames = {};

    try {
        const raw = fs.readFileSync(MEMBERS_PATH, "utf8");
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed.members)) {
            members = parsed.members;
        }
    } catch {
        // Chưa sync members
    }

    try {
        const rawMap = fs.readFileSync(KTV_MAP_PATH, "utf8");
        manualMap = JSON.parse(rawMap) || {};
    } catch {
        // Không có file map thủ công
    }

    try {
        const rawLegacy = fs.readFileSync(LEGACY_UID_NAMES_PATH, "utf8");
        legacyUidNames = JSON.parse(rawLegacy) || {};
    } catch {
        // Không có bảng dịch UID cũ
    }

    return { members, manualMap, legacyUidNames };
}

function findMemberByNameInGroup(name, members) {
    if (!name || !members.length) return null;
    const targetNorm = stripAccents(name);

    // 2. Khớp chính xác toàn bộ tên (bỏ dấu)
    const exact = members.find(
        (m) =>
            stripAccents(m.displayName) === targetNorm ||
            stripAccents(m.zaloName) === targetNorm
    );
    if (exact) return { id: String(exact.id), displayName: exact.displayName };

    const words = targetNorm.split(" ").filter(Boolean);
    if (words.length >= 2) {
        const lastTwo = words.slice(-2).join(" ");
        const firstLast = `${words[0]} ${words[words.length - 1]}`;
        const lastFirst = `${words[words.length - 1]} ${words[0]}`;

        // 3. Khớp 2 chữ cuối (vd: "Hải Biên", "Tiến Triều", "Thanh Bình")
        const byLastTwo = members.filter((m) => {
            const dn = stripAccents(m.displayName);
            const zn = stripAccents(m.zaloName);
            return dn === lastTwo || zn === lastTwo || dn.endsWith(` ${lastTwo}`);
        });
        if (byLastTwo.length === 1) {
            return { id: String(byLastTwo[0].id), displayName: byLastTwo[0].displayName };
        }

        // 4. Khớp Họ + Tên (vd: "Võ Nho" / "Duc Nguyen")
        const byFirstLast = members.filter((m) => {
            const dn = stripAccents(m.displayName);
            const zn = stripAccents(m.zaloName);
            return (
                dn === firstLast ||
                zn === firstLast ||
                dn === lastFirst ||
                zn === lastFirst
            );
        });
        if (byFirstLast.length === 1) {
            return { id: String(byFirstLast[0].id), displayName: byFirstLast[0].displayName };
        }
    }

    // 5. Khớp duy nhất tên gọi (chữ cuối cùng), chỉ nhận nếu chỉ có 1 người trong nhóm trùng tên đó
    const lastWord = words[words.length - 1];
    if (lastWord && lastWord.length >= 2) {
        const byLastWord = members.filter((m) => {
            const dnWords = stripAccents(m.displayName).split(" ");
            return dnWords[dnWords.length - 1] === lastWord;
        });
        if (byLastWord.length === 1) {
            return { id: String(byLastWord[0].id), displayName: byLastWord[0].displayName };
        }
    }

    return null;
}

function translateLegacyUidToGroupMember(uid, members, legacyUidNames = {}) {
    if (!uid || !members.length) return null;
    const legacy = legacyUidNames[String(uid)];
    if (!legacy) return null;
    const candidates = [legacy.displayName, legacy.zaloName].filter(Boolean);
    for (const c of candidates) {
        const found = findMemberByNameInGroup(c, members);
        if (found) return found;
    }
    return null;
}

/**
 * Tìm thành viên Zalo khớp với tên KTV.
 * Trả về { id, displayName } hoặc null nếu không khớp.
 */
export function findMemberForKtv(ktvName, context = loadMemberContext()) {
    if (!ktvName) return null;
    const { members = [], manualMap = {}, legacyUidNames = {} } = context;
    const targetNorm = stripAccents(ktvName);

    // 1. Ưu tiên map thủ công trong ktv-map.json
    for (const [key, uid] of Object.entries(manualMap)) {
        if (stripAccents(key) === targetNorm && uid) {
            const found = members.find((m) => String(m.id) === String(uid));
            if (found) {
                return {
                    id: String(found.id),
                    displayName: found.displayName || ktvName,
                };
            }
            // Nếu UID trong ktv-map thuộc tài khoản Zalo cũ -> tự dịch sang UID của nhóm hiện tại
            const translated = translateLegacyUidToGroupMember(uid, members, legacyUidNames);
            if (translated) return translated;
            if (!members.length) {
                return { id: String(uid), displayName: ktvName };
            }
            // Nếu members đã đồng bộ nhưng UID cũ không tồn tại -> thử dò tiếp Bậc 2–5 theo tên
            const byName = findMemberByNameInGroup(ktvName, members);
            if (byName) return byName;
            return { id: String(uid), displayName: ktvName };
        }
    }

    return findMemberByNameInGroup(ktvName, members);
}

/**
 * Tra cứu thành viên Zalo cho SOC-SR (hỗ trợ cả UID trực tiếp, dịch UID từ tài khoản cũ,
 * khớp theo tên KTV từ Sheet, và fallback về Phong Nguyễn nếu không thuộc ai).
 */
export function resolveSocSrMember({
    uid = "",
    ktvName = "",
    isFallback = false,
    fallbackUid = config.sheet.fallbackZaloId || "",
    fallbackName = config.sheet.fallbackName || "Phong Nguyễn",
    context = loadMemberContext(),
} = {}) {
    const { members = [], legacyUidNames = {} } = context;

    if (!isFallback) {
        // 1. Khớp trực tiếp UID trong danh sách thành viên hiện tại
        if (uid) {
            const direct = members.find((m) => String(m.id) === String(uid));
            if (direct) {
                return { id: String(direct.id), displayName: direct.displayName || ktvName || fallbackName };
            }
            // 2. Dịch UID từ tài khoản Zalo cũ sang UID thực tế của tài khoản đang đăng nhập
            const translated = translateLegacyUidToGroupMember(uid, members, legacyUidNames);
            if (translated) return translated;
        }
        // 3. Khớp theo tên KTV Chính lấy từ Sheet (cột H -> Họ Tên NV)
        if (ktvName) {
            const byKtv = findMemberForKtv(ktvName, context);
            if (byKtv) return byKtv;
        }
    }

    // 4. Fallback về Phong Nguyễn (hoặc ZALO_FALLBACK_NAME) khi hợp đồng không thuộc ai trong nhóm
    if (fallbackUid) {
        const directFb = members.find((m) => String(m.id) === String(fallbackUid));
        if (directFb) {
            return { id: String(directFb.id), displayName: directFb.displayName || fallbackName };
        }
        const translatedFb = translateLegacyUidToGroupMember(fallbackUid, members, legacyUidNames);
        if (translatedFb) return translatedFb;
    }

    const fbByName = findMemberByNameInGroup(fallbackName, members);
    if (fbByName) return fbByName;

    return {
        id: String(fallbackUid || uid || ""),
        displayName: fallbackName || "Phong Nguyễn",
    };
}

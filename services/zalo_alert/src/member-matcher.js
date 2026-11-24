import fs from "node:fs";
import { config } from "./config.js";

const MEMBERS_PATH = config.storage.groupMembersPath;
const KTV_MAP_PATH = config.storage.ktvMapPath;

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

    return { members, manualMap };
}

/**
 * Tìm thành viên Zalo khớp với tên KTV.
 * Trả về { id, displayName } hoặc null nếu không khớp.
 */
export function findMemberForKtv(ktvName, context = loadMemberContext()) {
    if (!ktvName) return null;
    const { members, manualMap } = context;
    const targetNorm = stripAccents(ktvName);

    // 1. Ưu tiên map thủ công trong ktv-map.json
    for (const [key, uid] of Object.entries(manualMap)) {
        if (stripAccents(key) === targetNorm && uid) {
            const found = members.find((m) => String(m.id) === String(uid));
            return {
                id: String(uid),
                displayName: found?.displayName || ktvName,
            };
        }
    }

    if (!members.length) return null;

    // 2. Khớp chính xác toàn bộ tên (bỏ dấu)
    const exact = members.find(
        (m) =>
            stripAccents(m.displayName) === targetNorm ||
            stripAccents(m.zaloName) === targetNorm
    );
    if (exact) return { id: exact.id, displayName: exact.displayName };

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
            return { id: byLastTwo[0].id, displayName: byLastTwo[0].displayName };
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
            return { id: byFirstLast[0].id, displayName: byFirstLast[0].displayName };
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
            return { id: byLastWord[0].id, displayName: byLastWord[0].displayName };
        }
    }

    return null;
}

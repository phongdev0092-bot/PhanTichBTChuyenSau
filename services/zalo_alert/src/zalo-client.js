import { Zalo, LoginQRCallbackEventType, ThreadType } from "zca-js";
import { config } from "./config.js";
import { hasZaloSession, loadZaloSession, saveZaloSession } from "./storage.js";

function normalizeName(str = "") {
    return str.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
}

export async function hasSavedSession() {
    return await hasZaloSession();
}

export async function saveSession(credentials) {
    await saveZaloSession(credentials);
}

/**
 * Đăng nhập Zalo lần đầu bằng QR Code và lưu session.
 */
export async function loginZaloWithQR() {
    const zalo = new Zalo({ selfListen: false, logging: false });
    let capturedCredentials = null;

    const api = await zalo.loginQR(
        { qrPath: config.zalo.qrPath },
        async (event) => {
            switch (event.type) {
                case LoginQRCallbackEventType.QRCodeGenerated: {
                    let savedPath = config.zalo.qrPath;
                    try {
                        await event.actions.saveToFile(savedPath);
                    } catch {
                        savedPath = config.zalo.qrPath.replace(/\.png$/i, `-${Date.now()}.png`);
                        await event.actions.saveToFile(savedPath);
                    }
                    console.log(`\n📱 Đã tạo mã QR mới tại: ${savedPath}`);
                    console.log("👉 Hãy đóng ảnh QR cũ (nếu đang mở), mở file mới này và quét trong vòng 60 giây...\n");
                    break;
                }
                case LoginQRCallbackEventType.QRCodeScanned:
                    console.log(`✅ Đã quét QR bởi: ${event.data.display_name}. Vui lòng bấm Xác nhận trên điện thoại...`);
                    break;
                case LoginQRCallbackEventType.QRCodeExpired:
                    console.log("⏳ Mã QR hết hạn, đang tạo lại mã mới...");
                    await event.actions.retry();
                    break;
                case LoginQRCallbackEventType.QRCodeDeclined:
                    console.log("❌ Bạn đã từ chối đăng nhập trên điện thoại.");
                    break;
                case LoginQRCallbackEventType.GotLoginInfo:
                    capturedCredentials = event.data;
                    await saveSession(capturedCredentials);
                    console.log(`💾 Đã lưu phiên đăng nhập Zalo tại: ${config.zalo.sessionPath}`);
                    break;
            }
        }
    );

    return api;
}

/**
 * Đăng nhập Zalo bằng session đã lưu (Upstash Redis hoặc file cục bộ).
 */
export async function loginZaloFromSession() {
    const credentials = await loadZaloSession();
    const zalo = new Zalo({ selfListen: false, logging: false });
    return await zalo.login(credentials);
}

/**
 * Lấy danh sách tất cả nhóm và tìm nhóm theo tên (chuẩn hóa NFC để khớp tiếng Việt).
 */
export async function findGroupByName(api, targetName = config.zalo.groupName) {
    const allGroups = await api.getAllGroups();
    const groupIds = Object.keys(allGroups.gridVerMap || {});
    if (groupIds.length === 0) {
        return { matched: null, all: [] };
    }

    const groupsList = [];
    // Gọi getGroupInfo theo từng đợt 20 nhóm
    for (let i = 0; i < groupIds.length; i += 20) {
        const batch = groupIds.slice(i, i + 20);
        const infoRes = await api.getGroupInfo(batch);
        const map = infoRes.gridInfoMap || {};
        for (const gid of Object.keys(map)) {
            groupsList.push({
                id: gid,
                name: map[gid].name || "",
            });
        }
    }

    const targetNorm = normalizeName(targetName);
    const exact = groupsList.find((g) => normalizeName(g.name) === targetNorm);
    const partial =
        exact ||
        groupsList.find((g) => normalizeName(g.name).includes(targetNorm));

    return {
        matched: partial || null,
        all: groupsList,
    };
}

/**
 * Gửi tin nhắn cảnh báo vào nhóm Zalo.
 */
export async function sendAlertToGroup(api, groupId, messageContent) {
    return await api.sendMessage(messageContent, groupId, ThreadType.Group);
}

import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..", "..");
const FIXTURE_PATH = path.join(REPO_ROOT, "tests", "fixtures", "zalo_alert_fixtures.json");
const ORIG_SRC_DIR = "D:\\Tool Zalo\\src";

const fixtures = JSON.parse(fs.readFileSync(FIXTURE_PATH, "utf8"));

// Tạo bản sao tạm của bản gốc D:\Tool Zalo bên trong services/zalo_alert/ để Node tự phân giải node_modules không cần symlink
const tmpRoot = fs.mkdtempSync(path.join(REPO_ROOT, "services", "zalo_alert", ".tmp-orig-parity-"));
const tmpOrigRoot = path.join(tmpRoot, "orig");
const tmpCopyRuntime = path.join(tmpRoot, "copy-runtime");

try {
    fs.mkdirSync(path.join(tmpOrigRoot, "src"), { recursive: true });
    fs.mkdirSync(path.join(tmpOrigRoot, "data"), { recursive: true });
    fs.mkdirSync(tmpCopyRuntime, { recursive: true });

    // Copy mã nguồn bản gốc sang bản copy tạm (chỉ đọc từ D:\Tool Zalo\src)
    for (const fn of ["config.js", "mail-parser.js", "member-matcher.js", "sheet-lookup.js", "formatter.js", "storage.js"]) {
        fs.copyFileSync(path.join(ORIG_SRC_DIR, fn), path.join(tmpOrigRoot, "src", fn));
    }

    // Ghi dữ liệu giả vào bản copy tạm của bản gốc và runtime dir của bản copy dự án
    const membersPayload = JSON.stringify({ members: fixtures.members }, null, 2);
    const ktvMapPayload = JSON.stringify(fixtures.manualMap, null, 2);
    fs.writeFileSync(path.join(tmpOrigRoot, "data", "group-members.json"), membersPayload, "utf8");
    fs.writeFileSync(path.join(tmpOrigRoot, "ktv-map.json"), ktvMapPayload, "utf8");

    fs.writeFileSync(path.join(tmpCopyRuntime, "group-members.json"), membersPayload, "utf8");
    fs.writeFileSync(path.join(tmpCopyRuntime, "ktv-map.json"), ktvMapPayload, "utf8");

    process.env.ZALO_RUNTIME_DIR = tmpCopyRuntime;
    process.env.ZALO_FALLBACK_ZALO_ID = "9999999";
    process.env.FALLBACK_ZALO_ID = "9999999";

    const origParser = await import(pathToFileURL(path.join(tmpOrigRoot, "src", "mail-parser.js")).href);
    const origMatcher = await import(pathToFileURL(path.join(tmpOrigRoot, "src", "member-matcher.js")).href);
    const origFormatter = await import(pathToFileURL(path.join(tmpOrigRoot, "src", "formatter.js")).href);

    const copyParser = await import(pathToFileURL(path.join(REPO_ROOT, "services", "zalo_alert", "src", "mail-parser.js")).href);
    const copyMatcher = await import(pathToFileURL(path.join(REPO_ROOT, "services", "zalo_alert", "src", "member-matcher.js")).href);
    const copyFormatter = await import(pathToFileURL(path.join(REPO_ROOT, "services", "zalo_alert", "src", "formatter.js")).href);
    const copyStorage = await import(pathToFileURL(path.join(REPO_ROOT, "services", "zalo_alert", "src", "storage.js")).href);

    const origCtx = origMatcher.loadMemberContext();
    const copyCtx = copyMatcher.loadMemberContext();
    const contractMap = new Map(Object.entries(fixtures.contracts));

    // 1. Kiểm tra 5 bậc khớp KTV + @All (null)
    const tierCases = [
        ["KTV Map Thu Cong", "9000001"], // Bậc 1: ktv-map.json
        ["Tran Minh Binh", "9000002"],   // Bậc 2: khớp chính xác
        ["Hoang Cuong", "9000003"],      // Bậc 3: 2 từ cuối duy nhất
        ["Pham Quoc Dung", "9000004"],   // Bậc 4: Họ+Tên / Tên+Họ
        ["Giang", "9000005"],            // Bậc 5: 1 từ cuối duy nhất
        ["KTV Khong Ton Tai", null],     // Không khớp -> null (@All ở formatter)
    ];
    for (const [name, expectedUid] of tierCases) {
        const o = origMatcher.findMemberForKtv(name, origCtx);
        const c = copyMatcher.findMemberForKtv(name, copyCtx);
        assert.deepEqual(c, o, `Matcher mismatch for ${name}`);
        assert.equal(c ? c.id : null, expectedUid, `Unexpected UID for ${name}`);
    }

    // 2. Đối chiếu từng ký tự parser + formatter cho cả Inside V5 và SOC-SR
    for (const mail of fixtures.mails) {
        const mailObj = { ...mail, date: new Date(mail.date) };
        const origParsed = origParser.parseWarningEmail(mailObj);
        const copyParsed = copyParser.parseWarningEmail(mailObj);
        assert.deepEqual(copyParsed, origParsed, `Parser mismatch for ${mail.messageId}`);

        const origMsg = origFormatter.buildZaloAlertMessage(origParsed, mailObj.date, origCtx, contractMap);
        const copyMsg = copyFormatter.buildZaloAlertMessage(copyParsed, mailObj.date, copyCtx, contractMap);

        if (mail.messageId === "<fake-soc-05@example.local>") {
            // Mail fallback (HĐ không thuộc ai trên Sheet): bản mới tag @Phong Nguyễn thay cho @Nhân sự
            assert.ok(copyMsg.msg.includes("@Phong Nguyễn"), "SOC-SR fallback phải tag @Phong Nguyễn");
            assert.ok(!copyMsg.msg.includes("@Nhân sự"), "SOC-SR fallback không được hiện @Nhân sự");
            assert.equal(copyMsg.urgency, origMsg.urgency);
        } else {
            assert.equal(copyMsg.msg, origMsg.msg, `msg mismatch for ${mail.messageId}`);
            assert.deepEqual(copyMsg.styles, origMsg.styles, `styles mismatch for ${mail.messageId}`);
            assert.deepEqual(copyMsg.mentions, origMsg.mentions, `mentions (pos/len/uid) mismatch for ${mail.messageId}`);
            assert.equal(copyMsg.urgency, origMsg.urgency, `urgency mismatch for ${mail.messageId}`);
        }
    }

    // 2b. Test SOC-SR dịch UID khác tài khoản Zalo (legacyUidNames + contractNames) & fallback đúng UID Phong Nguyễn trong nhóm
    const crossAccountCtx = {
        members: [
            { id: "7770001", displayName: "Tran Minh Binh", zaloName: "Binh TM" },
            { id: "7770099", displayName: "Phong Nguyễn", zaloName: "Phong Nguyen" },
        ],
        manualMap: {},
        legacyUidNames: {
            "9000002": { displayName: "Tran Minh Binh", zaloName: "Binh TM" },
        },
    };
    const crossContractMap = new Map([["TESTHD001", "9000002"]]);
    crossContractMap.contractNames = new Map([["TESTHD001", "Tran Minh Binh"]]);

    const socTranslated = copyFormatter.buildZaloAlertMessage(
        copyParser.parseWarningEmail({ ...fixtures.mails[1], date: new Date(fixtures.mails[1].date) }),
        new Date(fixtures.mails[1].date),
        crossAccountCtx,
        crossContractMap
    );
    assert.ok(socTranslated.msg.includes("@Tran Minh Binh"), "Phải dịch ra đúng tên KTV trong nhóm mới");
    assert.equal(socTranslated.mentions[0].uid, "7770001", "Phải tag đúng UID tài khoản Zalo đang đăng nhập");

    const socFallbackPhong = copyFormatter.buildZaloAlertMessage(
        copyParser.parseWarningEmail({ ...fixtures.mails[3], date: new Date(fixtures.mails[3].date) }),
        new Date(fixtures.mails[3].date),
        crossAccountCtx,
        crossContractMap
    );
    assert.ok(socFallbackPhong.msg.includes("@Phong Nguyễn"), "HĐ không thuộc ai phải tag @Phong Nguyễn");
    assert.equal(socFallbackPhong.mentions[0].uid, "7770099", "Fallback phải tag đúng UID Phong Nguyễn trong nhóm hiện tại");

    // 3. Kiểm tra phân mức SOC-SR (<=2 BÌNH THƯỜNG, 3..4 CAO, >4 KHẨN CẤP)
    const soc2 = copyFormatter.buildZaloAlertMessage(copyParser.parseWarningEmail({ ...fixtures.mails[1], date: new Date(fixtures.mails[1].date) }), new Date(fixtures.mails[1].date), copyCtx, contractMap);
    const soc4 = copyFormatter.buildZaloAlertMessage(copyParser.parseWarningEmail({ ...fixtures.mails[2], date: new Date(fixtures.mails[2].date) }), new Date(fixtures.mails[2].date), copyCtx, contractMap);
    const soc5 = copyFormatter.buildZaloAlertMessage(copyParser.parseWarningEmail({ ...fixtures.mails[3], date: new Date(fixtures.mails[3].date) }), new Date(fixtures.mails[3].date), copyCtx, contractMap);
    assert.ok(soc2.msg.includes("BÌNH THƯỜNG"), "SOC-SR lần 2 phải là BÌNH THƯỜNG");
    assert.ok(soc4.msg.includes("CAO"), "SOC-SR lần 4 phải là CAO");
    assert.ok(soc5.msg.includes("KHẨN CẤP"), "SOC-SR lần 5 phải là KHẨN CẤP");

    // 4. Kiểm tra chống trùng Message-ID
    await copyStorage.saveSentId("<dup-id-1@example.local>");
    await copyStorage.saveSentId("<dup-id-1@example.local>");
    const ids = await copyStorage.loadSentIds();
    assert.equal(ids.filter((x) => x === "<dup-id-1@example.local>").length, 1, "Message-ID phải chống trùng");

    console.log("PARITY_AND_UNIT_OK");
} finally {
    try {
        await fsp.rm(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
        // Bỏ qua lỗi EBUSY thoáng qua trên Windows khi dọn thư mục tạm
    }
}

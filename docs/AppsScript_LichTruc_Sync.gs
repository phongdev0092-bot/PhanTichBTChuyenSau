/**
 * AppsScript_LichTruc_Sync.gs
 * Dán vào Google Sheet Lịch Trực (Extensions -> Apps Script) -> Deploy -> Web app (Execute as: Me, Access: Anyone).
 * Sau đó dán URL Web App vào biến LICH_TRUC_WEBHOOK_URL trong file .env (tùy chọn đặt thêm LICH_TRUC_WEBHOOK_SECRET).
 */
var WEBHOOK_SECRET = ""; // Nếu đặt LICH_TRUC_WEBHOOK_SECRET trong .env thì điền khớp tại đây

function doPost(e) {
  try {
    var body = JSON.parse((e && e.postData && e.postData.contents) || "{}");
    if (WEBHOOK_SECRET && String(body.secret || "") !== WEBHOOK_SECRET) {
      return _json({ ok: false, error: "Sai secret webhook" });
    }
    if (body.action !== "append_lich_truc") {
      return _json({ ok: false, error: "Action không hỗ trợ" });
    }

    var rows = Array.isArray(body.rows) ? body.rows : [];
    if (!rows.length) {
      return _json({ ok: true, appended: 0, skipped: 0 });
    }

    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var targetGid = Number(body.gid || 0);
    var sheet = ss.getSheets().filter(function (s) {
      return s.getSheetId() === targetGid;
    })[0] || ss.getSheets()[0];

    var existingValues = sheet.getDataRange().getValues();
    var existingKeys = {};
    for (var i = 1; i < existingValues.length; i++) {
      var r = existingValues[i];
      if (r.length < 38) continue;
      var m = String(r[36] || "").trim();
      var y = String(r[37] || "").trim();
      var mail = String(r[0] || "").trim().toUpperCase();
      var code = String(r[1] || "").trim().toUpperCase();
      if (mail) existingKeys[mail + "|" + m + "|" + y] = true;
      if (code) existingKeys[code + "|" + m + "|" + y] = true;
    }

    var toAppend = [];
    var skipped = 0;
    for (var j = 0; j < rows.length; j++) {
      var nr = rows[j];
      if (!Array.isArray(nr) || nr.length < 38) continue;
      var nm = String(nr[36] || "").trim();
      var ny = String(nr[37] || "").trim();
      var nmail = String(nr[0] || "").trim().toUpperCase();
      var ncode = String(nr[1] || "").trim().toUpperCase();
      if (
        (nmail && existingKeys[nmail + "|" + nm + "|" + ny]) ||
        (ncode && existingKeys[ncode + "|" + nm + "|" + ny])
      ) {
        skipped++;
        continue;
      }
      toAppend.push(nr.slice(0, 38));
      if (nmail) existingKeys[nmail + "|" + nm + "|" + ny] = true;
      if (ncode) existingKeys[ncode + "|" + nm + "|" + ny] = true;
    }

    if (toAppend.length > 0) {
      var startRow = sheet.getLastRow() + 1;
      sheet.getRange(startRow, 1, toAppend.length, 38).setValues(toAppend);
    }

    return _json({ ok: true, appended: toAppend.length, skipped: skipped });
  } catch (err) {
    return _json({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

function _json(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON
  );
}

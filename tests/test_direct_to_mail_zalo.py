import json
import os
import subprocess
import unittest
from unittest.mock import patch

from flask import Flask, jsonify

from modules import zalo_alert_api


class TestDirectToMailZalo(unittest.TestCase):
    def test_node_formatter_and_config_defaults(self):
        """Kiểm tra trực tiếp module Node direct-to-mail.js: mặc định To:, nhóm Zalo, Người gửi / Tiêu đề / Nội dung."""
        node_bin = zalo_alert_api.resolve_node_binary()
        self.assertTrue(node_bin, "Cần có Node.js để kiểm thử direct-to-mail.js")

        js_code = (
            "import('./services/zalo_alert/src/direct-to-mail.js').then((m) => {"
            "  const cfg = m.sanitizeDirectToMailConfig({});"
            "  const clearedKwCfg = m.sanitizeDirectToMailConfig({ subjectKeywords: [] });"
            "  const kwOnlyCfg = m.sanitizeDirectToMailConfig({ toEmails: [], subjectKeywords: ['Long Trường', 'Phước Long'] });"
            "  const kwNfd = m.findMatchedSubjectKeyword('V/v Kiểm tra khu vực Phước Long gấp', cfg.subjectKeywords);"
            "  const kwUnaccented = m.findMatchedSubjectKeyword('[FPT] Bao cao ha tang LONG TRUONG ngay 09/12', cfg.subjectKeywords);"
            "  const kwMiss = m.findMatchedSubjectKeyword('Báo cáo khu vực Bình Thạnh', cfg.subjectKeywords);"
            "  const sender = m.formatSenderDisplay({ value: [{ name: 'Trần Văn B', address: 'BTV@fpt.net' }] });"
            "  const body = m.extractCleanMailBody('', '<html><head><style>.x{color:red}</style></head><body><p>Chào anh Phong,</p><div>Nhờ kiểm tra HĐ SGH123456.</div></body></html>', 500);"
            "  const msg = m.buildDirectToMailZaloMessage({ sender, subject: 'Báo cáo tiến độ', date: new Date('2026-12-09T02:30:00Z'), html: '<p>Nội dung chi tiết dòng 1</p><p>Dòng 2</p>', attachments: ['BC.xlsx'] }, cfg);"
            "  const msgCc = m.buildDirectToMailZaloMessage({ sender, matchedRole: 'CC', subject: 'Mail CC phối hợp', date: new Date('2026-12-09T02:35:00Z'), text: 'Nội dung CC' }, cfg);"
            "  const msgSubj = m.buildDirectToMailZaloMessage({ sender, matchedRole: 'TIÊU ĐỀ: Phước Long', subject: 'Sự cố cáp Phước Long', date: new Date('2026-12-09T02:40:00Z'), text: 'Nội dung theo tiêu đề' }, cfg);"
            "  console.log(JSON.stringify({ cfg, clearedKwCfg, kwOnlyCfg, kwNfd, kwUnaccented, kwMiss, sender, body, msg: msg.msg, msgCc: msgCc.msg, msgSubj: msgSubj.msg }));"
            "});"
        )
        proc = subprocess.run(
            [node_bin, "--input-type=module", "-e", js_code],
            cwd=os.path.abspath(os.path.join(os.path.dirname(__file__), "..")),
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=15,
        )
        self.assertEqual(proc.returncode, 0, msg=proc.stderr)
        data = json.loads(proc.stdout.strip().splitlines()[-1])

        self.assertTrue(data["cfg"]["enabled"])
        self.assertEqual(data["cfg"]["toEmails"], ["phuongnam.phongnh5@fpt.net"])
        self.assertEqual(data["cfg"]["subjectKeywords"], ["Long Trường", "Phước Long"])
        self.assertEqual(data["clearedKwCfg"]["subjectKeywords"], [])
        self.assertEqual(data["kwOnlyCfg"]["toEmails"], [])
        self.assertEqual(data["kwOnlyCfg"]["subjectKeywords"], ["Long Trường", "Phước Long"])
        self.assertEqual(data["kwNfd"], "Phước Long")
        self.assertEqual(data["kwUnaccented"], "Long Trường")
        self.assertEqual(data["kwMiss"], "")
        self.assertEqual(data["cfg"]["groupName"], "Nhắc Mail To PhongNH5")
        self.assertTrue(data["cfg"]["includeCc"])
        self.assertEqual(data["sender"], "Trần Văn B <btv@fpt.net>")
        self.assertIn("Chào anh Phong,", data["body"])
        self.assertIn("Nhờ kiểm tra HĐ SGH123456.", data["body"])
        self.assertNotIn("color:red", data["body"])

        rendered = data["msg"]
        self.assertIn("📩 [NHẮC MAIL MỚI — TO]", rendered)
        self.assertIn("👤 Người gửi: Trần Văn B <btv@fpt.net>", rendered)
        self.assertIn("📌 Tiêu đề: Báo cáo tiến độ", rendered)
        self.assertIn("📝 Nội dung:\nNội dung chi tiết dòng 1\nDòng 2", rendered)
        self.assertIn("📎 Đính kèm (1): BC.xlsx", rendered)
        self.assertIn("📩 [NHẮC MAIL MỚI — CC]", data["msgCc"])
        self.assertIn("📩 [NHẮC MAIL MỚI — TIÊU ĐỀ: Phước Long]", data["msgSubj"])
        self.assertTrue(data["cfg"]["sendAsImage"])

    def test_render_compact_mail_card_png(self):
        """Kiểm tra render ảnh thẻ PNG gọn cho email dài (ticket FLI) thay vì gửi text dài."""
        node_bin = zalo_alert_api.resolve_node_binary()
        self.assertTrue(node_bin)
        env = dict(os.environ)
        env["ZALO_PYTHON_BIN"] = os.sys.executable

        js_code = (
            "import('./services/zalo_alert/src/direct-to-mail.js').then(async (m) => {"
            "  const cfg = m.sanitizeDirectToMailConfig({});"
            "  const mail = {"
            "    matchedRole: 'CC',"
            "    sender: 'ftel.fli.ticket <ftel.fli.ticket@fpt.com>',"
            "    subject: '#HT10122600246_[07. Hồ Chí Minh][FLI-HTKT][1]_[CMR] [B2C] Không kích hoạt được gói cloud_[YEU_CAU_XAC_NHAN]',"
            "    date: new Date('2026-12-10T03:38:02Z'),"
            "    text: 'HỆ THỐNG TICKET\\nDear Anh/Chị,\\nTicket mã HT10122600246 vừa được thực hiện Xác nhận.\\n________________________________\\nThông tin Ticket\\nMã Ticket HT10122600246\\nMô tả [CMR] [B2C] Không kích hoạt được gói cloud\\n________________________________\\nThông tin kịch bản\\nSố Hợp đồng SGH636771\\nĐánh giá / 5\\nGóp ý',"
            "    attachments: ['Ticket_HT10122600246.pdf']"
            "  };"
            "  const cap = m.buildDirectToMailShortCaption(mail);"
            "  const card = await m.renderDirectMailCardImage(mail, cfg);"
            "  console.log(JSON.stringify({ cap, ok: Boolean(card), width: card?.width, height: card?.height, bytes: card?.buffer?.length, isPng: Boolean(card?.buffer && card.buffer.slice(0,4).toString('hex') === '89504e47') }));"
            "});"
        )
        proc = subprocess.run(
            [node_bin, "--input-type=module", "-e", js_code],
            cwd=os.path.abspath(os.path.join(os.path.dirname(__file__), "..")),
            env=env,
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=20,
        )
        self.assertEqual(proc.returncode, 0, msg=proc.stderr)
        data = json.loads(proc.stdout.strip().splitlines()[-1])
        self.assertTrue(data["ok"])
        self.assertTrue(data["isPng"])
        self.assertEqual(data["width"], 960)
        self.assertGreater(data["height"], 260)
        self.assertLessEqual(data["height"], 1350)
        self.assertGreater(data["bytes"], 3000)
        self.assertIn("📩 [NHẮC MAIL MỚI — CC]", data["cap"])
        self.assertNotIn("HỆ THỐNG TICKET", data["cap"])

    def test_direct_mail_like_ack_and_60m_digest_png(self):
        """Kiểm tra ghi nhận msgId -> Phong Nguyễn bấm Like -> tổng hợp 60p + render ảnh tổng hợp PNG."""
        node_bin = zalo_alert_api.resolve_node_binary()
        self.assertTrue(node_bin)
        env = dict(os.environ)
        env["ZALO_PYTHON_BIN"] = os.sys.executable
        import tempfile
        with tempfile.TemporaryDirectory() as tmpdir:
            env["ZALO_RUNTIME_DIR"] = tmpdir
            js_code = (
                "import('./services/zalo_alert/src/direct-mail-ack.js').then(async (m) => {"
                "  const cfg = { groupId: '4679100211196212639', groupName: 'Nhắc Mail To PhongNH5', ackTrackingEnabled: true, ackDigestIntervalMinutes: 60, ackUserName: 'Phong Nguyễn', ackUserIds: ['1844505233202149694'] };"
                "  const ids1 = m.extractZaloMsgIds({ message: { msgId: 1001 }, attachment: [{ msgId: 1002 }] });"
                "  m.recordSentDirectMail({ id: 'mail-1', groupId: cfg.groupId, msgIds: ids1, roleTag: 'CC', sender: 'ftel.fli.ticket', subject: 'Mail 1 đã like - Phước Long' });"
                "  m.recordSentDirectMail({ id: 'mail-2', groupId: cfg.groupId, msgIds: ['2001'], roleTag: 'TO', sender: 'iscsupport@fpt.com', subject: 'Mail 2 chưa like - Long Trường' });"
                "  const rOther = m.handleZaloReactionEvent({ threadId: cfg.groupId, isGroup: true, data: { uidFrom: '999999999', dName: 'Người Khác', content: { rIcon: '/-strong', rType: 1, rMsg: [{ gMsgID: '2001' }] } } }, cfg);"
                "  const rPhong = m.handleZaloReactionEvent({ threadId: cfg.groupId, isGroup: true, data: { uidFrom: '1844505233202149694', dName: 'Phong Nguyễn', content: { rIcon: '/-strong', rType: 1, rMsg: [{ gMsgID: '1002' }] } } }, cfg);"
                "  const sum = m.getTodayAckSummary(undefined, cfg);"
                "  const cap = m.buildAckDigestCaption(sum);"
                "  const img = await m.renderAckSummaryImage(sum);"
                "  console.log(JSON.stringify({ rOther, rPhong, total: sum.total, acked: sum.ackedCount, unacked: sum.unackedCount, cap, imgOk: Boolean(img && img.buffer.slice(0,4).toString('hex') === '89504e47'), width: img?.width }));"
                "});"
            )
            proc = subprocess.run(
                [node_bin, "--input-type=module", "-e", js_code],
                cwd=os.path.abspath(os.path.join(os.path.dirname(__file__), "..")),
                env=env,
                capture_output=True,
                text=True,
                encoding="utf-8",
                timeout=20,
            )
            self.assertEqual(proc.returncode, 0, msg=proc.stderr)
            data = json.loads(proc.stdout.strip().splitlines()[-1])
            self.assertFalse(data["rOther"]["matched"])
            self.assertTrue(data["rPhong"]["matched"])
            self.assertTrue(data["rPhong"]["acked"])
            self.assertEqual(data["total"], 2)
            self.assertEqual(data["acked"], 1)
            self.assertEqual(data["unacked"], 1)
            self.assertIn("Mail 2 chưa like - Long Trường", data["cap"])
            self.assertNotIn("Mail 1 đã like - Phước Long", data["cap"])
            self.assertTrue(data["imgOk"])
            self.assertEqual(data["width"], 1160)

    def test_three_layer_reply_filter_and_auto_ack(self):
        """Kiểm tra 3 lớp chống spam mail tự trả lời / đã trả lời và mở rộng danh sách email chặn."""
        node_bin = zalo_alert_api.resolve_node_binary()
        self.assertTrue(node_bin)
        env = dict(os.environ)
        import tempfile
        with tempfile.TemporaryDirectory() as tmpdir:
            env["ZALO_RUNTIME_DIR"] = tmpdir
            js_code = (
                "Promise.all(["
                "  import('./services/zalo_alert/src/direct-to-mail.js'),"
                "  import('./services/zalo_alert/src/direct-mail-ack.js')"
                "]).then(([dtm, ack]) => {"
                "  const defaultCfg = dtm.sanitizeDirectToMailConfig({});"
                "  const expandedCfg = dtm.sanitizeDirectToMailConfig({ excludeFromEmails: ['phuongnam.phongnh5@fpt.net', 'PhongNH5@fpt.com'] });"
                "  const excludedSet = dtm.buildExcludedSenderSet(expandedCfg, 'login.alias@fpt.net');"
                "  const blockSelf = dtm.isFromExcludedSender(['phuongnam.phongnh5@fpt.net'], excludedSet);"
                "  const blockExpanded = dtm.isFromExcludedSender(['phongnh5@fpt.com'], excludedSet);"
                "  const blockImapLogin = dtm.isFromExcludedSender(['login.alias@fpt.net'], excludedSet);"
                "  const allowOther = dtm.isFromExcludedSender(['thidhm@fpt.com'], excludedSet);"
                "  const flagYes = dtm.hasAnsweredFlag(new Set(['\\\\Seen', '\\\\Answered']));"
                "  const flagNo = dtm.hasAnsweredFlag(new Set(['\\\\Seen']));"
                "  const refIds = dtm.extractMessageIdsFromHeaderText('In-Reply-To: <ABC@fpt.net>\\r\\nReferences: <OLD1@fpt.net> <ABC@fpt.net>');"
                "  ack.recordSentDirectMail({ id: 'to_mail:<m1@fpt.net>', uid: 101, messageId: '<m1@fpt.net>', groupId: '4679100211196212639', msgIds: ['3001'], roleTag: 'TO', sender: 'Sale A', subject: 'Mail 1 đã trả lời qua UID' });"
                "  ack.recordSentDirectMail({ id: 'to_mail:<m2@fpt.net>', uid: 102, messageId: '<m2@fpt.net>', groupId: '4679100211196212639', msgIds: ['3002'], roleTag: 'CC', sender: 'Sale B', subject: 'Mail 2 đã trả lời qua Sent Message-ID' });"
                "  ack.recordSentDirectMail({ id: 'to_mail:<m3@fpt.net>', uid: 103, messageId: '<m3@fpt.net>', groupId: '4679100211196212639', msgIds: ['3003'], roleTag: 'TO', sender: 'Sale C', subject: 'Mail 3 phản hồi mới chưa xử lý' });"
                "  const syncRes = ack.markDirectMailsReplied({ answeredUids: [101], answeredMsgIds: ['<M2@fpt.net>'] });"
                "  const sum = ack.getTodayAckSummary(undefined, defaultCfg);"
                "  const cap = ack.buildAckDigestCaption(sum);"
                "  console.log(JSON.stringify({ defaultCfg, expandedCfg, blockSelf, blockExpanded, blockImapLogin, allowOther, flagYes, flagNo, refIds, syncRes, total: sum.total, acked: sum.ackedCount, unacked: sum.unackedCount, cap }));"
                "});"
            )
            proc = subprocess.run(
                [node_bin, "--input-type=module", "-e", js_code],
                cwd=os.path.abspath(os.path.join(os.path.dirname(__file__), "..")),
                env=env,
                capture_output=True,
                text=True,
                encoding="utf-8",
                timeout=15,
            )
            self.assertEqual(proc.returncode, 0, msg=proc.stderr)
            data = json.loads(proc.stdout.strip().splitlines()[-1])

            self.assertEqual(data["defaultCfg"]["excludeFromEmails"], ["phuongnam.phongnh5@fpt.net"])
            self.assertTrue(data["defaultCfg"]["skipAnswered"])
            self.assertTrue(data["defaultCfg"]["autoAckOnReply"])
            self.assertEqual(
                data["expandedCfg"]["excludeFromEmails"],
                ["phuongnam.phongnh5@fpt.net", "phongnh5@fpt.com"],
            )
            self.assertTrue(data["blockSelf"])
            self.assertTrue(data["blockExpanded"])
            self.assertTrue(data["blockImapLogin"])
            self.assertFalse(data["allowOther"])
            self.assertTrue(data["flagYes"])
            self.assertFalse(data["flagNo"])
            self.assertIn("abc@fpt.net", data["refIds"])
            self.assertIn("old1@fpt.net", data["refIds"])
            self.assertEqual(data["syncRes"]["updated"], 2)
            self.assertEqual(data["total"], 3)
            self.assertEqual(data["acked"], 2)
            self.assertEqual(data["unacked"], 1)
            self.assertIn("gồm 2 mail đã trả lời trực tiếp", data["cap"])
            self.assertIn("Mail 3 phản hồi mới chưa xử lý", data["cap"])
            self.assertNotIn("Mail 1 đã trả lời qua UID", data["cap"])
            self.assertNotIn("Mail 2 đã trả lời qua Sent Message-ID", data["cap"])

    def test_flask_direct_to_routes_and_live_send_guards(self):
        app = Flask(__name__)
        app.secret_key = "test-secret"
        app.register_blueprint(zalo_alert_api.zalo_alert_bp)
        client = app.test_client()
        headers = {
            "Origin": "http://localhost",
            "Content-Type": "application/json",
        }

        admin_user = ({"email": "phongnh5@fpt.com", "role": "Admin"}, None)
        with patch.object(zalo_alert_api, "_is_public_edition", return_value=False), \
             patch.object(zalo_alert_api, "_verify_current_session", return_value=admin_user), \
             patch.object(zalo_alert_api, "_check_origin_csrf", return_value=True):

            # 1) Live send bị khóa 403 khi ZALO_LIVE_SEND=false
            with patch.object(zalo_alert_api, "is_live_send_enabled", return_value=False):
                r403 = client.post(
                    "/api/mail/zalo/direct-to/scan",
                    json={"dry_run": False, "confirm_send": True},
                    headers=headers,
                )
                self.assertEqual(r403.status_code, 403)

            # 2) Live send thiếu confirm_send=true -> 400
            with patch.object(zalo_alert_api, "is_live_send_enabled", return_value=True):
                r400 = client.post(
                    "/api/mail/zalo/direct-to/scan",
                    json={"dry_run": False, "confirm_send": False},
                    headers=headers,
                )
                self.assertEqual(r400.status_code, 400)

            # 3) Dry-run quét thử chuyển tiếp sang sidecar bình thường
            with patch.object(
                zalo_alert_api,
                "_proxy_sidecar",
                side_effect=lambda method, path, payload=None, **kw: (jsonify({"ok": True, "path": path, "payload": payload}), 200),
            ):
                r200 = client.post(
                    "/api/mail/zalo/direct-to/scan",
                    json={"dry_run": True, "scan_today": True},
                    headers=headers,
                )
                self.assertEqual(r200.status_code, 200)
                body = r200.get_json()
                self.assertEqual(body["path"], "/internal/direct-to/scan")
                self.assertTrue(body["payload"]["dryRun"])
                self.assertTrue(body["payload"]["scanToday"])


if __name__ == "__main__":
    unittest.main()

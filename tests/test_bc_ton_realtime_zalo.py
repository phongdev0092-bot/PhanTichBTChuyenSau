import os
import tempfile
import unittest
from unittest.mock import patch

import app as app_module
from modules import bc_ton_realtime_zalo as bc_svc
from modules import dashboard_ops_service as dash_svc


def _fake_dashboard_payload():
    return {
        "generatedAt": "26/11/2026 11:17",
        "branch": "SG01",
        "queryDate": "2026-11-26",
        "date0": "26/11/2026",
        "date1": "27/11/2026",
        "date2": "28/11/2026",
        "ca1Total0": 15,
        "activeTotal": 22,
        "tonTotal": 120,
        "totalOff": 5,
        "summaryTable": [
            {
                "block": "Chiến Dịch PC02",
                "doiTruong": "Nguyễn Hồng Phong",
                "slActive": 3,
                "totTK": 0,
                "totBT": 0,
                "totAll": 0,
                "tonTK0": 0,
                "tonBT0": 0,
                "ton0": 0,
                "ca1Ngay0": 0,
                "tiLeTruc": 0.0,
                "tonPerNs": 0,
                "tonDuKien": 0,
                "ca1Ngay1": 0,
                "ton1": 0,
                "tonDuKien1": 0,
                "ca1Ngay2": 0,
                "ton2": 0,
                "tonDuKien2": 0,
            },
            {
                "block": "Phuong Long Truong-001",
                "doiTruong": "Nguyễn Hồng Phong",
                "slActive": 4,
                "totTK": 16,
                "totBT": 12,
                "totAll": 28,
                "tonTK0": 10,
                "tonBT0": 4,
                "ton0": 14,
                "ca1Ngay0": 4,
                "tiLeTruc": 100.0,
                "tonPerNs": 3.5,
                "tonDuKien": 7,
                "ca1Ngay1": 3,
                "ton1": 6,
                "tonDuKien1": 2,
                "ca1Ngay2": 3,
                "ton2": 2,
                "tonDuKien2": 0.67,
            },
            {
                "block": "Phuong Long Truong-002",
                "doiTruong": "Nguyễn Hồng Phong",
                "slActive": 2,
                "totTK": 14,
                "totBT": 8,
                "totAll": 22,
                "tonTK0": 10,
                "tonBT0": 6,
                "ton0": 16,
                "ca1Ngay0": 2,
                "tiLeTruc": 100.0,
                "tonPerNs": 8.0,
                "tonDuKien": 11,
                "ca1Ngay1": 2,
                "ton1": 5,
                "tonDuKien1": 2.5,
                "ca1Ngay2": 2,
                "ton2": 1,
                "tonDuKien2": 0.5,
            },
            {
                "block": "Block Khác",
                "doiTruong": "Đội Trưởng Khác",
                "slActive": 5,
                "totTK": 7,
                "totBT": 5,
                "totAll": 12,
                "tonTK0": 6,
                "tonBT0": 4,
                "ton0": 10,
                "ca1Ngay0": 3,
                "tiLeTruc": 60.0,
                "tonPerNs": 3.33,
                "tonDuKien": 2.4,
                "ca1Ngay1": 3,
                "ton1": 3,
                "tonDuKien1": 1,
                "ca1Ngay2": 3,
                "ton2": 3,
                "tonDuKien2": 1,
            },
        ],
        "offStaffList": [
            {
                "code": "138378",
                "name": "Cao Nhật Định",
                "mail": "phuongnam.DinhCN@fpt.net",
                "partner": "Phương Nam-01",
                "block": "Chiến Dịch PC02",
                "doiTruong": "Nguyễn Hồng Phong",
                "caTruc": "O",
                "status": "Active",
            },
            {
                "code": "999999",
                "name": "Nhân Sự Khác",
                "mail": "khac@fpt.net",
                "partner": "Phương Nam-01",
                "block": "Block Khác",
                "doiTruong": "Đội Trưởng Khác",
                "caTruc": "O",
                "status": "Active",
            },
        ],
        "teamLeads": ["Nguyễn Hồng Phong", "Đội Trưởng Khác"],
        "thresholds": {"tiLeTrucMin": 50.0, "tonPerNsMax": 5.0},
        "sources": {"tonTkCount": 476, "tonBtCount": 337, "ltMonthRows": 20},
    }


class TestBcTonRealtimeZalo(unittest.TestCase):
    def setUp(self):
        self.client = app_module.app.test_client()
        self.tmp = tempfile.TemporaryDirectory(prefix="bc_rt_zalo_test_")
        self._env_patch = patch.dict(os.environ, {"ZALO_RUNTIME_DIR": self.tmp.name}, clear=False)
        self._env_patch.start()

    def tearDown(self):
        self._env_patch.stop()
        self.tmp.cleanup()

    def test_01_guards_and_config_persist(self):
        # Chưa đăng nhập -> 401
        self.assertEqual(self.client.get("/api/mail/zalo/bc-realtime/config").status_code, 401)

        # User thường (không phải Admin) -> 403
        with (
            patch.object(app_module, "_verify_current_session", return_value=({"email": "u@test", "role": "User"}, None)),
            patch("modules.zalo_alert_api._verify_current_session", return_value=({"email": "u@test", "role": "User"}, None)),
        ):
            self.assertEqual(self.client.get("/api/mail/zalo/bc-realtime/config").status_code, 403)

        # Admin GET default + PUT persist
        with (
            patch.object(app_module, "_verify_current_session", return_value=({"email": "admin@test", "role": "Admin"}, None)),
            patch("modules.zalo_alert_api._verify_current_session", return_value=({"email": "admin@test", "role": "Admin"}, None)),
        ):
            r_get = self.client.get("/api/mail/zalo/bc-realtime/config")
            self.assertEqual(r_get.status_code, 200)
            cfg0 = r_get.get_json()["config"]
            self.assertEqual(cfg0["group_name"], bc_svc.DEFAULT_GROUP_NAME)
            self.assertTrue(cfg0["tag_all"])

            r_put = self.client.put(
                "/api/mail/zalo/bc-realtime/config",
                json={
                    "enabled": True,
                    "branch": "SG01",
                    "doi_truong": ["Nguyễn Hồng Phong"],
                    "blocks": ["Phuong Long Truong-001", "Phuong Long Truong-002"],
                    "group_id": "1234567890",
                    "group_name": bc_svc.DEFAULT_GROUP_NAME,
                    "tag_all": True,
                },
                headers={"Origin": "http://localhost"},
            )
            self.assertEqual(r_put.status_code, 200)
            saved = r_put.get_json()["config"]
            self.assertEqual(saved["doi_truong"], ["Nguyễn Hồng Phong"])
            self.assertEqual(len(saved["blocks"]), 2)
            self.assertEqual(saved["group_id"], "1234567890")

    def test_02_filter_render_png_and_preview_endpoint(self):
        with (
            patch.object(dash_svc, "get_lich_truc_dashboard", return_value=_fake_dashboard_payload()),
            patch.object(app_module, "_verify_current_session", return_value=({"email": "admin@test", "role": "Admin"}, None)),
            patch("modules.zalo_alert_api._verify_current_session", return_value=({"email": "admin@test", "role": "Admin"}, None)),
        ):
            res = self.client.post(
                "/api/mail/zalo/bc-realtime/preview",
                json={
                    "config": {
                        "branch": "SG01",
                        "doi_truong": ["Nguyễn Hồng Phong"],
                        "blocks": [],
                        "tag_all": True,
                    }
                },
                headers={"Origin": "http://localhost"},
            )
            self.assertEqual(res.status_code, 200)
            body = res.get_json()
            self.assertTrue(body["ok"])
            self.assertTrue(body["imageDataUrl"].startswith("data:image/png;base64,"))
            self.assertEqual(body["width"], 1680)
            self.assertGreater(body["height"], 400)
            self.assertTrue(body["hasAtAll"])
            self.assertTrue(body["caption"].startswith("@All "))
            self.assertEqual(body["summary"]["blockCount"], 3)
            self.assertEqual(body["summary"]["ca1Total"], 6)
            self.assertEqual(body["summary"]["activeTotal"], 9)
            self.assertEqual(body["summary"]["tonTotal"], 50)
            self.assertEqual(body["summary"]["offTotal"], 1)

    def test_03_send_endpoint_calls_sidecar_send_image_with_at_all(self):
        captured = {}

        def fake_sidecar(method, path, body=None, timeout=10.0):
            captured["method"] = method
            captured["path"] = path
            captured["body"] = body
            return 200, {
                "ok": True,
                "sent": 1,
                "sentAt": "2026-11-26T11:30:00+07:00",
                "groupId": "9876543210",
                "groupName": bc_svc.DEFAULT_GROUP_NAME,
            }

        orig_caller = bc_svc._sidecar_caller
        try:
            bc_svc.register_sidecar_caller(fake_sidecar)
            with (
                patch.dict(os.environ, {"ZALO_LIVE_SEND": "true"}, clear=False),
                patch.object(dash_svc, "get_lich_truc_dashboard", return_value=_fake_dashboard_payload()),
                patch.object(app_module, "_verify_current_session", return_value=({"email": "admin@test", "role": "Admin"}, None)),
                patch("modules.zalo_alert_api._verify_current_session", return_value=({"email": "admin@test", "role": "Admin"}, None)),
            ):
                # Thiếu confirm_send -> 400
                r_no_confirm = self.client.post(
                    "/api/mail/zalo/bc-realtime/send",
                    json={},
                    headers={"Origin": "http://localhost"},
                )
                self.assertEqual(r_no_confirm.status_code, 400)

                # Có confirm_send=true -> 200 và gọi /internal/send-image kèm @All + base64 PNG
                r_ok = self.client.post(
                    "/api/mail/zalo/bc-realtime/send",
                    json={
                        "confirm_send": True,
                        "config": {
                            "branch": "SG01",
                            "doi_truong": ["Nguyễn Hồng Phong"],
                            "group_name": bc_svc.DEFAULT_GROUP_NAME,
                            "tag_all": True,
                        },
                    },
                    headers={"Origin": "http://localhost"},
                )
                self.assertEqual(r_ok.status_code, 200)
                resp = r_ok.get_json()
                self.assertTrue(resp["ok"])
                self.assertEqual(resp["sent"], 1)
                self.assertTrue(resp["hasAtAll"])
                self.assertEqual(captured["method"], "POST")
                self.assertEqual(captured["path"], "/internal/send-image")
                self.assertEqual(captured["body"]["groupName"], bc_svc.DEFAULT_GROUP_NAME)
                self.assertEqual(captured["body"]["mentions"], [{"pos": 0, "uid": "-1", "len": 4}])
                self.assertTrue(len(captured["body"]["imageBase64"]) > 1000)
                self.assertIn("Cập nhật data lúc:", captured["body"]["msg"])
                # Gửi kèm config từ UI cũng phải tự lưu xuống đĩa để lịch tự động dùng đúng bộ lọc
                persisted = bc_svc.load_config()
                self.assertEqual(persisted["doi_truong"], ["Nguyễn Hồng Phong"])
        finally:
            bc_svc.register_sidecar_caller(orig_caller)

    def test_04_options_endpoint_returns_branches_leads_and_blocks(self):
        with (
            patch.object(dash_svc, "get_lich_truc_dashboard", return_value=_fake_dashboard_payload()),
            patch.object(app_module, "_verify_current_session", return_value=({"email": "admin@test", "role": "Admin"}, None)),
            patch("modules.zalo_alert_api._verify_current_session", return_value=({"email": "admin@test", "role": "Admin"}, None)),
        ):
            res = self.client.get("/api/mail/zalo/bc-realtime/options?branch=SG01")
            self.assertEqual(res.status_code, 200)
            body = res.get_json()
            self.assertTrue(body["ok"])
            self.assertIn("SG01", body["branches"])
            self.assertIn("Nguyễn Hồng Phong", body["teamLeads"])
            self.assertIn("Phuong Long Truong-001", body["blocksByLead"]["Nguyễn Hồng Phong"])


if __name__ == "__main__":
    unittest.main()

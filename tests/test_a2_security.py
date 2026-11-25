"""Unit tests cho Mục A2:
1. CSRF Origin/Referer cho mọi POST/PUT/PATCH/DELETE trên /api/* của app.py.
2. GET /api/user_config che mọi mật khẩu/token/TOTP và POST không ghi đè "***".
"""

from __future__ import annotations

import os
import unittest
from unittest.mock import patch

import app as flask_app_module


class TestA2Security(unittest.TestCase):
    def setUp(self):
        self.client = flask_app_module.app.test_client()
        self.orig_public = os.environ.get("PUBLIC_EDITION")
        os.environ["PUBLIC_EDITION"] = "0"

    def tearDown(self):
        if self.orig_public is None:
            os.environ.pop("PUBLIC_EDITION", None)
        else:
            os.environ["PUBLIC_EDITION"] = self.orig_public

    def test_01_write_without_origin_rejected_403_csrf(self):
        admin_user = {"email": "admin@fpt.net", "role": "Admin", "name": "Admin"}
        with patch.object(flask_app_module, "_verify_current_session", return_value=(admin_user, None)):
            for method, path in [
                ("POST", "/api/branches"),
                ("DELETE", "/api/branches"),
                ("POST", "/api/schedules"),
                ("POST", "/api/team_captains/save"),
            ]:
                resp = self.client.open(path, method=method, json={})
                self.assertEqual(resp.status_code, 403, f"Expected 403 CSRF for {method} {path}")
                data = resp.get_json() or {}
                self.assertIn("CSRF", data.get("error", ""))

    def test_02_write_with_evil_origin_rejected_403_csrf(self):
        admin_user = {"email": "admin@fpt.net", "role": "Admin", "name": "Admin"}
        with patch.object(flask_app_module, "_verify_current_session", return_value=(admin_user, None)):
            resp = self.client.post(
                "/api/branches",
                json={"name": ""},
                headers={"Origin": "https://evil.example"},
            )
            self.assertEqual(resp.status_code, 403)

    def test_03_write_with_same_origin_passes_csrf_and_get_needs_no_origin(self):
        admin_user = {"email": "admin@fpt.net", "role": "Admin", "name": "Admin"}
        with patch.object(flask_app_module, "_verify_current_session", return_value=(admin_user, None)):
            get_resp = self.client.get("/api/branches")
            self.assertEqual(get_resp.status_code, 200)

            post_resp = self.client.post(
                "/api/branches",
                json={"name": ""},
                headers={"Origin": "http://localhost"},
            )
            # Validation error 400 (name rỗng) -> đã qua CSRF
            self.assertEqual(post_resp.status_code, 400)

    def test_04_user_config_get_masks_secrets_and_post_preserves_masked(self):
        admin_user = {"email": "admin@fpt.net", "role": "Admin", "name": "Admin"}
        fake_cfg = {
            "mode": "custom",
            "active_account_id": "acc1",
            "email": "user@fpt.net",
            "email_password": "real_mail_secret_value",
            "inside_account": "inside_u",
            "inside_password": "real_inside_secret_value",
            "use_inside_otp": True,
            "totp_secret": "JBSWY3DPEHPK3PXP",
            "bypass_sheet_id": "sheet123",
            "bypass_sheet_gid": "0",
            "bypass_webhook_url": "https://script.google.com/macros/s/secret/exec",
            "bypass_auto_enabled": False,
            "bypass_auto_interval": 60,
        }
        saved_holder = {}

        def fake_save(cfg):
            saved_holder["cfg"] = dict(cfg)

        with (
            patch.object(flask_app_module, "_verify_current_session", return_value=(admin_user, None)),
            patch.object(flask_app_module, "load_user_config", return_value=dict(fake_cfg)),
            patch.object(flask_app_module, "save_user_config", side_effect=fake_save),
            patch.object(flask_app_module.account_manager, "get_active_account", return_value={"id": "acc1"}),
            patch.object(flask_app_module.account_manager, "upsert_account", return_value=(True, "ok")),
        ):
            resp = self.client.get("/api/user_config")
            self.assertEqual(resp.status_code, 200)
            cfg = (resp.get_json() or {}).get("config", {})
            self.assertEqual(cfg.get("email_password"), "***")
            self.assertEqual(cfg.get("inside_password"), "***")
            self.assertEqual(cfg.get("totp_secret"), "***")
            self.assertEqual(cfg.get("bypass_webhook_url"), "***")
            self.assertEqual(cfg.get("email"), "user@fpt.net")

            post_resp = self.client.post(
                "/api/user_config",
                json={
                    "email_password": "***",
                    "inside_password": "***",
                    "totp_secret": "***",
                    "bypass_webhook_url": "***",
                    "bypass_auto_interval": 30,
                },
                headers={"Origin": "http://localhost"},
            )
            self.assertEqual(post_resp.status_code, 200)
            self.assertEqual(saved_holder["cfg"]["email_password"], "real_mail_secret_value")
            self.assertEqual(saved_holder["cfg"]["inside_password"], "real_inside_secret_value")
            self.assertEqual(saved_holder["cfg"]["totp_secret"], "JBSWY3DPEHPK3PXP")
            self.assertEqual(saved_holder["cfg"]["bypass_auto_interval"], 30)

    def test_04_internal_scheduler_post_works_and_cannot_be_spoofed(self):
        # 1. _sched_post nội bộ đi qua auth/CSRF cho đúng 2 route allowlist (/api/filter, /api/auto_note/start)
        with patch.object(flask_app_module, "get_contracts", return_value=[]):
            res_filter = flask_app_module._sched_post(
                "/api/filter",
                {"employees": ["emp.test"], "data_source": "ton_bao_tri", "check_count_only": True},
            )
        self.assertNotEqual(res_filter.get("error"), "Chưa đăng nhập")

        res_note = flask_app_module._sched_post("/api/auto_note/start", {"results": []})
        self.assertNotEqual(res_note.get("error"), "Chưa đăng nhập")
        self.assertIn("Không có hợp đồng", res_note.get("error", ""))

        # 2. _sched_post KHÔNG được phép gọi route ngoài allowlist (vẫn bị 401)
        res_disallowed = flask_app_module._sched_post("/api/user_config", {"bypass_auto_interval": 10})
        self.assertEqual(res_disallowed.get("error"), "Chưa đăng nhập")

        # 3. Request HTTP bên ngoài cố gửi header chứa token nội bộ vẫn bị từ chối 401
        spoof = self.client.post(
            "/api/filter",
            json={"employees": ["emp.test"], "check_count_only": True},
            headers={
                "mybae.internal_scheduler_token": flask_app_module._INTERNAL_SCHEDULER_TOKEN,
                "X-Internal-Scheduler-Token": flask_app_module._INTERNAL_SCHEDULER_TOKEN,
            },
        )
        self.assertEqual(spoof.status_code, 401)

        # 4. Khi PUBLIC_EDITION=1, kể cả _sched_post cũng bị chặn 404
        with patch.dict("os.environ", {"PUBLIC_EDITION": "1"}):
            res_pub = flask_app_module._sched_post("/api/filter", {"employees": ["emp.test"], "check_count_only": True})
            self.assertEqual(res_pub.get("error"), "Not found")


if __name__ == "__main__":
    unittest.main()

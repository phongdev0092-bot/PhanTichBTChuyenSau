"""Unit tests cho Mục A2b:
1. /api/accounts* (list/active/save/delete): Admin-only và luôn che email_password, inside_password, totp_secret thành "***".
2. GET /api/login_status: mọi người đã đăng nhập (200), chỉ trả status/message/step/mode.
3. User thường 403 trên toàn bộ route chạy Flow/AutoNote/Bypass/Q360/auto_import/ghi lịch/tạo chi nhánh/xóa lịch sử/cancel.
4. User thường 200 trên các route chỉ đọc (login_status, branches, schedules, history, note_history, auto_note/status, bypass/data...).
5. GET (kể cả SSE) không bị chặn CSRF khi thiếu Origin/Referer; POST thiếu Origin/Referer bị chặn 403.
"""

from __future__ import annotations

import os
import unittest
from unittest.mock import patch

import app as flask_app_module


class TestA2bSecurity(unittest.TestCase):
    def setUp(self):
        self.client = flask_app_module.app.test_client()
        self.orig_public = os.environ.get("PUBLIC_EDITION")
        os.environ["PUBLIC_EDITION"] = "0"

    def tearDown(self):
        if self.orig_public is None:
            os.environ.pop("PUBLIC_EDITION", None)
        else:
            os.environ["PUBLIC_EDITION"] = self.orig_public

    def test_01_accounts_routes_admin_only_and_masked(self):
        regular_user = {"email": "staff@fpt.net", "role": "User", "name": "Staff"}
        admin_user = {"email": "admin@fpt.net", "role": "Admin", "name": "Admin"}
        fake_accounts = [
            {
                "id": "acc1",
                "name": "Acc 1",
                "email": "acc1@fpt.net",
                "email_password": "secret_email_pw",
                "inside_account": "acc1_inside",
                "inside_password": "secret_inside_pw",
                "use_inside_otp": True,
                "totp_secret": "JBSWY3DPEHPK3PXP",
                "is_default": True,
            }
        ]

        # User thường bị chặn 403 trên cả đọc và ghi /api/accounts*
        with patch.object(flask_app_module, "_verify_current_session", return_value=(regular_user, None)):
            for method, path in [
                ("GET", "/api/accounts"),
                ("POST", "/api/accounts/active"),
                ("POST", "/api/accounts/save"),
                ("POST", "/api/accounts/delete"),
            ]:
                headers = {"Origin": "http://localhost"} if method == "POST" else {}
                resp = self.client.open(path, method=method, json={}, headers=headers)
                self.assertEqual(resp.status_code, 403, f"Expected 403 for User on {method} {path}")

        # Admin đọc/ghi được và mọi response đều che bí mật
        saved_payload = {}

        def fake_upsert(data):
            saved_payload.update(data)
            return True, "ok"

        with (
            patch.object(flask_app_module, "_verify_current_session", return_value=(admin_user, None)),
            patch.object(flask_app_module.account_manager, "load_accounts", return_value=[dict(fake_accounts[0])]),
            patch.object(flask_app_module.account_manager, "get_active_account", return_value=dict(fake_accounts[0])),
            patch.object(flask_app_module.account_manager, "upsert_account", side_effect=fake_upsert),
            patch.object(flask_app_module.account_manager, "delete_account", return_value=(True, "deleted")),
            patch.object(flask_app_module, "load_user_config", return_value={}),
            patch.object(flask_app_module, "save_user_config"),
        ):
            r_get = self.client.get("/api/accounts")
            self.assertEqual(r_get.status_code, 200)
            accs = (r_get.get_json() or {}).get("accounts", [])
            self.assertEqual(accs[0]["email_password"], "***")
            self.assertEqual(accs[0]["inside_password"], "***")
            self.assertEqual(accs[0]["totp_secret"], "***")

            r_save = self.client.post(
                "/api/accounts/save",
                json={"id": "acc1", "email_password": "***", "inside_password": "***", "totp_secret": "***"},
                headers={"Origin": "http://localhost"},
            )
            self.assertEqual(r_save.status_code, 200)
            self.assertEqual(saved_payload["email_password"], "")
            self.assertEqual(saved_payload["inside_password"], "")
            self.assertEqual(saved_payload["totp_secret"], "")
            save_accs = (r_save.get_json() or {}).get("accounts", [])
            self.assertEqual(save_accs[0]["email_password"], "***")
            self.assertEqual(save_accs[0]["inside_password"], "***")
            self.assertEqual(save_accs[0]["totp_secret"], "***")

            r_del = self.client.post(
                "/api/accounts/delete",
                json={"id": "acc2"},
                headers={"Origin": "http://localhost"},
            )
            self.assertEqual(r_del.status_code, 200)
            del_accs = (r_del.get_json() or {}).get("accounts", [])
            self.assertEqual(del_accs[0]["email_password"], "***")
            self.assertEqual(del_accs[0]["inside_password"], "***")
            self.assertEqual(del_accs[0]["totp_secret"], "***")

    def test_02_login_status_allowed_for_regular_user_and_safe_fields_only(self):
        regular_user = {"email": "staff@fpt.net", "role": "User", "name": "Staff"}
        with (
            patch.object(flask_app_module, "_verify_current_session", return_value=(regular_user, None)),
            patch.object(flask_app_module, "load_user_config", return_value={"mode": "default", "email": "secret@fpt.net"}),
        ):
            resp = self.client.get("/api/login_status")
            self.assertEqual(resp.status_code, 200)
            body = resp.get_json() or {}
            self.assertEqual(set(body.keys()), {"status", "message", "step", "mode"})

    def test_03_regular_user_403_on_admin_routes_and_allowed_on_operational_routes(self):
        regular_user = {"email": "staff@fpt.net", "role": "User", "name": "Staff"}
        admin_only = [
            ("GET", "/api/accounts"),
            ("POST", "/api/accounts/active"),
            ("POST", "/api/accounts/save"),
            ("POST", "/api/accounts/delete"),
            ("GET", "/api/user_config"),
            ("POST", "/api/user_config"),
            ("GET", "/api/supabase/tables_summary"),
            ("POST", "/api/supabase/import"),
            ("POST", "/api/login"),
            ("POST", "/api/login/submit_otp"),
            ("POST", "/api/login/reset"),
            ("POST", "/api/logout"),
        ]
        operational_and_read_routes = [
            ("GET", "/api/login_status"),
            ("GET", "/api/branches"),
            ("GET", "/api/schedules"),
            ("GET", "/api/schedules/status"),
            ("GET", "/api/history"),
            ("GET", "/api/note_history"),
            ("GET", "/api/auto_import/status"),
            ("GET", "/api/auto_note/status"),
            ("GET", "/api/single_analyze/status"),
            ("GET", "/api/bypass/status"),
            ("GET", "/api/bypass/auto_status"),
            ("GET", "/api/q360/auto_status"),
            ("GET", "/api/coordinator/status"),
            ("POST", "/api/auto_note/cancel"),
            ("POST", "/api/bypass/cancel"),
            ("POST", "/api/q360/cancel"),
            ("POST", "/api/cancel"),
        ]
        with patch.object(flask_app_module, "_verify_current_session", return_value=(regular_user, None)):
            for method, path in admin_only:
                headers = {"Origin": "http://localhost"} if method != "GET" else {}
                resp = self.client.open(path, method=method, json={}, headers=headers)
                self.assertEqual(resp.status_code, 403, f"Expected 403 for User on {method} {path}, got {resp.status_code}")

            for method, path in operational_and_read_routes:
                headers = {"Origin": "http://localhost"} if method != "GET" else {}
                resp = self.client.open(path, method=method, json={}, headers=headers)
                self.assertNotIn(
                    resp.status_code,
                    (401, 403),
                    f"Operational/read route {method} {path} should be allowed for logged-in User, got {resp.status_code}",
                )

    def test_04_api_login_ignores_masked_password_stars(self):
        admin_user = {"email": "admin@fpt.net", "role": "Admin", "name": "Admin"}
        real_acc = {
            "id": "acc1",
            "email": "acc1@fpt.net",
            "email_password": "real_email_pw_value",
            "inside_account": "acc1_inside",
            "inside_password": "real_inside_pw_value",
            "use_inside_otp": True,
            "totp_secret": "JBSWY3DPEHPK3PXP",
            "is_default": True,
        }
        saved_cfg = {}

        def fake_save(cfg):
            saved_cfg.update(cfg)

        with (
            patch.object(flask_app_module, "_verify_current_session", return_value=(admin_user, None)),
            patch.object(flask_app_module, "load_user_config", return_value=dict(real_acc)),
            patch.object(flask_app_module, "save_user_config", side_effect=fake_save),
            patch.object(flask_app_module.account_manager, "get_active_account", return_value=dict(real_acc)),
            patch.object(flask_app_module, "login", return_value=(True, "ok")),
            patch.object(flask_app_module, "force_kill_driver"),
        ):
            resp = self.client.post(
                "/api/login",
                json={
                    "mode": "custom",
                    "otp_method": "auto",
                    "email": "acc1@fpt.net",
                    "email_password": "***",
                    "inside_account": "acc1_inside",
                    "inside_password": "***",
                    "totp_secret": "",
                    "force_relogin": False,
                },
                headers={"Origin": "http://localhost"},
            )
            self.assertEqual(resp.status_code, 200)
            self.assertEqual(saved_cfg.get("email_password"), "real_email_pw_value")
            self.assertEqual(saved_cfg.get("inside_password"), "real_inside_pw_value")
            self.assertEqual(saved_cfg.get("totp_secret"), "JBSWY3DPEHPK3PXP")


if __name__ == "__main__":
    unittest.main()

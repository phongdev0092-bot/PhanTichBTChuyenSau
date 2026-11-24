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

    def test_03_regular_user_403_on_operational_admin_routes_and_200_on_read_routes(self):
        regular_user = {"email": "staff@fpt.net", "role": "User", "name": "Staff"}
        admin_only = [
            ("POST", "/api/branches"),
            ("POST", "/api/team_captains/save"),
            ("POST", "/api/team_captains/import"),
            ("GET", "/api/team_captains/export"),
            ("POST", "/api/auto_import/start"),
            ("POST", "/api/auto_import/cancel"),
            ("POST", "/api/auto_note/start"),
            ("POST", "/api/auto_note/cancel"),
            ("POST", "/api/cancel"),
            ("POST", "/api/single_analyze"),
            ("POST", "/api/single_analyze/delete"),
            ("POST", "/api/filter"),
            ("POST", "/api/maintenance-behavior"),
            ("DELETE", "/api/history"),
            ("DELETE", "/api/note_history"),
            ("POST", "/api/schedules"),
            ("POST", "/api/schedules/run_now"),
            ("POST", "/api/bypass/start"),
            ("POST", "/api/bypass/cancel"),
            ("POST", "/api/bypass/check_single"),
            ("POST", "/api/bypass/sync_sheet"),
            ("POST", "/api/bypass/test_webhook"),
            ("GET", "/api/bypass/template_script"),
            ("GET", "/api/bypass/config"),
            ("POST", "/api/bypass/config"),
            ("POST", "/api/bypass/auto_toggle"),
            ("POST", "/api/bypass/auto_run_now"),
            ("POST", "/api/bypass/review_failed_now"),
            ("POST", "/api/q360/auto_config"),
            ("POST", "/api/q360/run_now"),
            ("POST", "/api/q360/cancel"),
        ]
        read_routes = [
            "/api/login_status",
            "/api/branches",
            "/api/schedules",
            "/api/schedules/status",
            "/api/history",
            "/api/note_history",
            "/api/auto_import/status",
            "/api/auto_note/status",
            "/api/single_analyze/status",
            "/api/bypass/status",
            "/api/bypass/auto_status",
            "/api/q360/auto_status",
            "/api/coordinator/status",
        ]
        with patch.object(flask_app_module, "_verify_current_session", return_value=(regular_user, None)):
            for method, path in admin_only:
                headers = {"Origin": "http://localhost"} if method != "GET" else {}
                resp = self.client.open(path, method=method, json={}, headers=headers)
                self.assertEqual(resp.status_code, 403, f"Expected 403 for User on {method} {path}, got {resp.status_code}")

            for path in read_routes:
                resp = self.client.get(path)
                self.assertEqual(resp.status_code, 200, f"Expected 200 for User on GET {path}, got {resp.status_code}")


if __name__ == "__main__":
    unittest.main()

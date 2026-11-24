"""Unit tests cho Mục A:
1. APP_HOST mặc định là 127.0.0.1.
2. before_request bắt xác thực mọi /api/* (trừ allowlist công khai).
3. Các route nguy hiểm trả 403 cho User thường và cho phép Admin.
4. Các tab MYBAE (đọc lịch, chi nhánh, nhân viên, lịch sử, tổng quan...) vẫn chạy khi đã đăng nhập User thường.
"""

from __future__ import annotations

import os
import unittest
from unittest.mock import patch

import app as flask_app_module
import config


class TestMucASecurity(unittest.TestCase):
    def setUp(self):
        self.client = flask_app_module.app.test_client()
        self.orig_public = os.environ.get("PUBLIC_EDITION")
        os.environ["PUBLIC_EDITION"] = "0"

    def tearDown(self):
        if self.orig_public is None:
            os.environ.pop("PUBLIC_EDITION", None)
        else:
            os.environ["PUBLIC_EDITION"] = self.orig_public

    def test_01_default_app_host_is_loopback(self):
        self.assertEqual(config.APP_HOST, "127.0.0.1")

    def test_02_unauthenticated_returns_401_except_allowlist(self):
        protected = [
            ("GET", "/api/overview"),
            ("GET", "/api/branches"),
            ("GET", "/api/employees"),
            ("GET", "/api/user_config"),
            ("POST", "/api/user_config"),
            ("GET", "/api/supabase/tables_summary"),
            ("GET", "/api/login_status"),
            ("POST", "/api/logout"),
            ("GET", "/api/schedules"),
            ("POST", "/api/schedules"),
            ("POST", "/api/team_captains/save"),
        ]
        with patch.object(flask_app_module, "_verify_current_session", return_value=(None, None)):
            for method, path in protected:
                headers = {"Origin": "http://localhost"} if method != "GET" else {}
                resp = self.client.open(path, method=method, json={}, headers=headers)
                self.assertEqual(resp.status_code, 401, f"Expected 401 for {method} {path}, got {resp.status_code}")

            # Allowlist công khai: /api/app/version không bị chặn 401
            ver_resp = self.client.get("/api/app/version")
            self.assertNotEqual(ver_resp.status_code, 401)

    def test_03_regular_user_gets_403_on_dangerous_routes(self):
        regular_user = {"email": "staff@fpt.net", "role": "User", "name": "Staff"}
        dangerous = [
            ("GET", "/api/supabase/tables_summary"),
            ("GET", "/api/supabase/table_data"),
            ("POST", "/api/supabase/update_key"),
            ("POST", "/api/supabase/import"),
            ("POST", "/api/supabase/clear_table"),
            ("POST", "/api/supabase/deduplicate"),
            ("GET", "/api/user_config"),
            ("POST", "/api/user_config"),
            ("DELETE", "/api/branches"),
            ("POST", "/api/login"),
            ("GET", "/api/login_status"),
            ("POST", "/api/login/submit_otp"),
            ("POST", "/api/login/reset"),
            ("POST", "/api/logout"),
            ("GET", "/api/auto_note/test_totp"),
            ("POST", "/api/auto_note/decode_qr"),
            ("POST", "/api/team_captains/save"),
            ("POST", "/api/team_captains/import"),
            ("POST", "/api/schedules"),
            ("POST", "/api/schedules/run_now"),
        ]
        with patch.object(flask_app_module, "_verify_current_session", return_value=(regular_user, None)):
            for method, path in dangerous:
                headers = {"Origin": "http://localhost"} if method != "GET" else {}
                resp = self.client.open(path, method=method, json={}, headers=headers)
                self.assertEqual(
                    resp.status_code,
                    403,
                    f"Expected 403 for User on {method} {path}, got {resp.status_code}",
                )

    def test_04_regular_user_can_access_normal_mybae_tabs(self):
        regular_user = {"email": "staff@fpt.net", "role": "User", "name": "Staff"}
        normal_routes = [
            ("GET", "/api/branches"),
            ("GET", "/api/schedules"),
            ("GET", "/api/schedules/status"),
            ("GET", "/api/history"),
            ("GET", "/api/note_history"),
            ("GET", "/api/auto_note/status"),
        ]
        with patch.object(flask_app_module, "_verify_current_session", return_value=(regular_user, None)):
            for method, path in normal_routes:
                resp = self.client.open(path, method=method)
                self.assertNotIn(
                    resp.status_code,
                    (401, 403),
                    f"Normal MYBAE route {method} {path} blocked with {resp.status_code}",
                )

    def test_05_admin_user_passes_guard_on_dangerous_routes(self):
        admin_user = {"email": "admin@fpt.net", "role": "Admin", "name": "Admin"}
        with patch.object(flask_app_module, "_verify_current_session", return_value=(admin_user, None)):
            for method, path in [
                ("GET", "/api/user_config"),
                ("GET", "/api/login_status"),
                ("GET", "/api/schedules"),
                ("POST", "/api/team_captains/save"),
                ("DELETE", "/api/branches"),
            ]:
                headers = {"Origin": "http://localhost"} if method != "GET" else {}
                resp = self.client.open(path, method=method, json={}, headers=headers)
                self.assertNotIn(
                    resp.status_code,
                    (401, 403),
                    f"Admin should not be blocked on {method} {path}, got {resp.status_code}",
                )


if __name__ == "__main__":
    unittest.main()

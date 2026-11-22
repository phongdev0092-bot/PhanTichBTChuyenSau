"""
Unit tests bảo mật & phân quyền cho modules/mobile_app_api.py.
Chạy: python -m unittest tests/test_mobile_app_api.py -v
"""
from __future__ import annotations

import os
import unittest
from unittest.mock import patch

from flask import Flask

import config
from modules.mobile_app_api import mobile_app_bp


def _build_test_app() -> Flask:
    app = Flask(__name__)
    app.secret_key = "test-secret"
    app.register_blueprint(mobile_app_bp)
    return app


class MobileAppApiSecurityTests(unittest.TestCase):
    def setUp(self) -> None:
        self.app = _build_test_app()
        self.client = self.app.test_client()
        self._orig_dry_run = config.MOBILE_APP_DRY_RUN

    def tearDown(self) -> None:
        config.MOBILE_APP_DRY_RUN = self._orig_dry_run

    def test_01_all_endpoints_require_auth_401(self) -> None:
        endpoints = [
            ("GET", "/api/task/mobile-app/meta"),
            ("GET", "/api/task/mobile-app/profile"),
            ("POST", "/api/task/mobile-app/profile"),
            ("GET", "/api/task/mobile-app/staff-list"),
            ("GET", "/api/task/mobile-app/tap-diem"),
            ("POST", "/api/task/mobile-app/tasks/submit"),
            ("POST", "/api/task/mobile-app/tasks/status"),
            ("GET", "/api/task/mobile-app/schedule/suggestions"),
            ("GET", "/api/task/mobile-app/schedule/block"),
            ("POST", "/api/task/mobile-app/schedule/check-day"),
            ("POST", "/api/task/mobile-app/schedule/register-off"),
        ]
        with patch("modules.mobile_app_api._verify_current_session", return_value=(None, "no_token")):
            for method, path in endpoints:
                if method == "GET":
                    resp = self.client.get(path)
                else:
                    resp = self.client.post(path, json={})
                self.assertEqual(
                    resp.status_code,
                    401,
                    f"Expected 401 for {method} {path}, got {resp.status_code}",
                )

    def test_02_post_rejects_non_json_415(self) -> None:
        session_user = {"email": "user1@fpt.net", "name": "User 1", "branch": "SG01", "role": "User"}
        with patch("modules.mobile_app_api._verify_current_session", return_value=(session_user, "user1@fpt.net")):
            resp = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                data="taskType=RESETMAC&shd=SGH123456",
                content_type="application/x-www-form-urlencoded",
            )
            self.assertEqual(resp.status_code, 415)

    def test_03_spoofed_email_in_task_submit_cannot_override_session_user(self) -> None:
        session_user = {"email": "real.user@fpt.net", "name": "Real User", "branch": "SG01", "role": "User"}
        with patch("modules.mobile_app_api._verify_current_session", return_value=(session_user, "real.user@fpt.net")), \
             patch("modules.mobile_app_api._post_gas") as mock_gas:
            resp = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                json={
                    "taskType": "RESETMAC",
                    "shd": "SGH123456",
                    "email": "victim@fpt.net",
                    "dry_run": True,
                },
            )
            self.assertEqual(resp.status_code, 200)
            data = resp.get_json()
            self.assertTrue(data["ok"])
            self.assertEqual(data["preview"]["email"], "real.user@fpt.net")
            mock_gas.assert_not_called()

    def test_04_schedule_mutations_reject_other_email_403(self) -> None:
        session_user = {"email": "real.user@fpt.net", "name": "Real User", "branch": "SG01", "role": "User"}
        with patch("modules.mobile_app_api._verify_current_session", return_value=(session_user, "real.user@fpt.net")), \
             patch("modules.mobile_app_api._post_gas") as mock_gas:
            r1 = self.client.post(
                "/api/task/mobile-app/schedule/check-day",
                json={"email": "other@fpt.net", "month": 11, "year": 2026, "day": 22},
            )
            r2 = self.client.post(
                "/api/task/mobile-app/schedule/register-off",
                json={"email": "other@fpt.net", "month": 11, "year": 2026, "day": 22, "value": "OFF"},
            )
            self.assertEqual(r1.status_code, 403)
            self.assertEqual(r2.status_code, 403)
            mock_gas.assert_not_called()

    def test_05_osp_forbidden_for_regular_user_allowed_for_admin(self) -> None:
        normal_user = {"email": "user@fpt.net", "name": "User", "branch": "SG01", "role": "User"}
        admin_user = {"email": "admin@fpt.net", "name": "Admin", "branch": "SG01", "role": "Admin"}

        with patch("modules.mobile_app_api._verify_current_session", return_value=(normal_user, "user@fpt.net")):
            r_user = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                json={"taskType": "OSP", "shd": "SGH123456", "dry_run": True},
            )
            self.assertEqual(r_user.status_code, 403)

        with patch("modules.mobile_app_api._verify_current_session", return_value=(admin_user, "admin@fpt.net")):
            r_admin = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                json={"taskType": "OSP", "shd": "SGH123456", "dry_run": True},
            )
            self.assertEqual(r_admin.status_code, 200)
            self.assertTrue(r_admin.get_json()["ok"])

    def test_06_profile_post_ignores_role_and_password(self) -> None:
        session_user = {"email": "user@fpt.net", "name": "User", "branch": "SG01", "role": "User"}
        with patch("modules.mobile_app_api._verify_current_session", return_value=(session_user, "user@fpt.net")), \
             patch("modules.mobile_app_api._post_gas") as mock_gas:
            # Gửi chỉ role & password -> bị từ chối 400 vì không có trường whitelist nào
            r_only_forbidden = self.client.post(
                "/api/task/mobile-app/profile",
                json={"data": {"role": "Admin", "password": "hacked", "storedPass": "hacked"}, "dry_run": True},
            )
            self.assertEqual(r_only_forbidden.status_code, 400)

            # Gửi lẫn phone (hợp lệ) + role/password (bị bỏ qua)
            r_mixed = self.client.post(
                "/api/task/mobile-app/profile",
                json={
                    "data": {"phone": "0909123456", "role": "Admin", "password": "hacked"},
                    "dry_run": True,
                },
            )
            self.assertEqual(r_mixed.status_code, 200)
            preview_data = r_mixed.get_json()["preview"]["data"]
            self.assertEqual(preview_data, {"phone": "0909123456"})
            self.assertNotIn("role", preview_data)
            self.assertNotIn("password", preview_data)
            mock_gas.assert_not_called()

    def test_07_config_dry_run_cannot_be_disabled_by_client_and_never_calls_gas(self) -> None:
        config.MOBILE_APP_DRY_RUN = True
        session_user = {"email": "user@fpt.net", "name": "User", "branch": "SG01", "role": "User"}
        with patch("modules.mobile_app_api._verify_current_session", return_value=(session_user, "user@fpt.net")), \
             patch("modules.mobile_app_api._post_gas") as mock_gas:
            resp = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                json={"taskType": "RESETMAC", "shd": "SGH123456", "dry_run": False},
            )
            self.assertEqual(resp.status_code, 200)
            data = resp.get_json()
            self.assertTrue(data["dry_run"])
            mock_gas.assert_not_called()

    def test_08_audit_log_never_records_password_or_base64_image(self) -> None:
        session_user = {"email": "audit.user@fpt.net", "name": "Audit", "branch": "SG01", "role": "User"}
        fake_b64 = "data:image/png;base64," + ("A" * 200)
        with patch("modules.mobile_app_api._verify_current_session", return_value=(session_user, "audit.user@fpt.net")):
            resp = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                json={
                    "taskType": "MYBAE",
                    "shd": "SGH999888",
                    "cause1": "Không đăng nhập được MobiX",
                    "image": fake_b64,
                    "dry_run": True,
                },
            )
            self.assertEqual(resp.status_code, 200)

        log_path = os.path.join(config.get_app_dir(), "logs", "mobile_app_audit.log")
        self.assertTrue(os.path.isfile(log_path))
        with open(log_path, "r", encoding="utf-8") as f:
            tail = f.read()[-2000:]
        self.assertIn("action=task:MYBAE", tail)
        self.assertIn("email=audit.user@fpt.net", tail)
        self.assertIn("mode=dry_run", tail)
        self.assertNotIn("data:image/png;base64", tail)
        self.assertNotIn("A" * 50, tail)


if __name__ == "__main__":
    unittest.main()

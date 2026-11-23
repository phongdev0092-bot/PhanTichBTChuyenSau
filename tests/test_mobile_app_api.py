"""
Unit tests bảo mật, CSRF & phân quyền cho modules/mobile_app_api.py.
Chạy: python -m unittest tests/test_mobile_app_api.py -v
"""
from __future__ import annotations

import os
import unittest
from unittest.mock import patch

from flask import Flask

import config
import modules.mobile_app_api as mobile_api
from modules.mobile_app_api import mobile_app_bp


def _build_test_app() -> Flask:
    app = Flask(__name__)
    app.secret_key = "test-secret"
    app.register_blueprint(mobile_app_bp)
    return app


SAME_ORIGIN_HEADERS = {"Origin": "http://localhost"}


class MobileAppApiSecurityTests(unittest.TestCase):
    def setUp(self) -> None:
        self.app = _build_test_app()
        self.client = self.app.test_client()
        self._orig_dry_run = config.MOBILE_APP_DRY_RUN
        with mobile_api._dedup_lock:
            mobile_api._recent_task_submits.clear()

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
                    resp = self.client.post(path, json={}, headers=SAME_ORIGIN_HEADERS)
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
                headers=SAME_ORIGIN_HEADERS,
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
                headers=SAME_ORIGIN_HEADERS,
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
                headers=SAME_ORIGIN_HEADERS,
            )
            r2 = self.client.post(
                "/api/task/mobile-app/schedule/register-off",
                json={"email": "other@fpt.net", "month": 11, "year": 2026, "day": 22, "value": "OFF"},
                headers=SAME_ORIGIN_HEADERS,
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
                headers=SAME_ORIGIN_HEADERS,
            )
            self.assertEqual(r_user.status_code, 403)

        with patch("modules.mobile_app_api._verify_current_session", return_value=(admin_user, "admin@fpt.net")):
            r_admin = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                json={"taskType": "OSP", "shd": "SGH123456", "dry_run": True},
                headers=SAME_ORIGIN_HEADERS,
            )
            self.assertEqual(r_admin.status_code, 200)
            self.assertTrue(r_admin.get_json()["ok"])

    def test_06_profile_post_ignores_role_and_password(self) -> None:
        session_user = {"email": "user@fpt.net", "name": "User", "branch": "SG01", "role": "User"}
        with patch("modules.mobile_app_api._verify_current_session", return_value=(session_user, "user@fpt.net")), \
             patch("modules.mobile_app_api._post_gas") as mock_gas:
            r_only_forbidden = self.client.post(
                "/api/task/mobile-app/profile",
                json={"data": {"role": "Admin", "password": "hacked", "storedPass": "hacked"}, "dry_run": True},
                headers=SAME_ORIGIN_HEADERS,
            )
            self.assertEqual(r_only_forbidden.status_code, 400)

            r_mixed = self.client.post(
                "/api/task/mobile-app/profile",
                json={
                    "data": {"phone": "0909123456", "role": "Admin", "password": "hacked"},
                    "dry_run": True,
                },
                headers=SAME_ORIGIN_HEADERS,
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
                headers=SAME_ORIGIN_HEADERS,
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
                headers=SAME_ORIGIN_HEADERS,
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

    def test_09_csrf_cookie_post_without_origin_and_referer_blocked_403(self) -> None:
        session_user = {"email": "user@fpt.net", "name": "User", "branch": "SG01", "role": "User"}
        with patch("modules.mobile_app_api._verify_current_session", return_value=(session_user, "user@fpt.net")):
            # Cookie session, không có Origin và Referer -> 403
            r_cookie = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                json={"taskType": "RESETMAC", "shd": "SGH123456", "dry_run": True},
                headers={"Cookie": "mybae_session=fake_jwt"},
            )
            self.assertEqual(r_cookie.status_code, 403)

            # Cross-site Origin giả mạo -> 403
            r_evil = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                json={"taskType": "RESETMAC", "shd": "SGH123456", "dry_run": True},
                headers={"Cookie": "mybae_session=fake_jwt", "Origin": "https://evil.example"},
            )
            self.assertEqual(r_evil.status_code, 403)

    def test_10_csrf_bearer_post_without_origin_allowed_and_dev_prod_origins_work(self) -> None:
        session_user = {"email": "user@fpt.net", "name": "User", "branch": "SG01", "role": "User"}
        with patch("modules.mobile_app_api._verify_current_session", return_value=(session_user, "user@fpt.net")):
            # 1) Client dùng Authorization: Bearer không cần Origin/Referer -> 200
            r_bearer = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                json={"taskType": "RESETMAC", "shd": "SGH123456", "dry_run": True},
                headers={"Authorization": "Bearer fake_jwt_token"},
            )
            self.assertEqual(r_bearer.status_code, 200)

            # 2) Chế độ Dev (Vite proxy localhost:5173 -> Flask 127.0.0.1:5000) -> 200
            r_dev = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                base_url="http://127.0.0.1:5000",
                json={"taskType": "RESETMAC", "shd": "SGH123457", "dry_run": True},
                headers={"Cookie": "mybae_session=fake_jwt", "Origin": "http://localhost:5173"},
            )
            self.assertEqual(r_dev.status_code, 200)

            # 3) Chế độ Production build do Flask phục vụ (http://localhost:5000) -> 200
            r_prod = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                base_url="http://localhost:5000",
                json={"taskType": "RESETMAC", "shd": "SGH123458", "dry_run": True},
                headers={"Cookie": "mybae_session=fake_jwt", "Origin": "http://localhost:5000"},
            )
            self.assertEqual(r_prod.status_code, 200)

    def test_11_task_status_enforces_session_ownership(self) -> None:
        session_user = {"email": "owner@fpt.net", "name": "Owner", "branch": "SG01", "role": "User"}
        with patch("modules.mobile_app_api._verify_current_session", return_value=(session_user, "owner@fpt.net")):
            # 1) Client gửi email khác trong body -> 403, không gọi GAS
            with patch("modules.mobile_app_api._post_gas") as mock_gas:
                r_override = self.client.post(
                    "/api/task/mobile-app/tasks/status",
                    json={"taskType": "BYPASS", "id": "101", "email": "other@fpt.net"},
                    headers=SAME_ORIGIN_HEADERS,
                )
                self.assertEqual(r_override.status_code, 403)
                mock_gas.assert_not_called()

            # 2) Mã thuộc email khác -> GAS trả notFound -> Flask trả 404
            with patch(
                "modules.mobile_app_api._post_gas",
                return_value={"ok": False, "notFound": True, "msg": "Không tìm thấy yêu cầu #101."},
            ) as mock_gas:
                r_not_found = self.client.post(
                    "/api/task/mobile-app/tasks/status",
                    json={"taskType": "BYPASS", "id": "101"},
                    headers=SAME_ORIGIN_HEADERS,
                )
                self.assertEqual(r_not_found.status_code, 404)
                self.assertEqual(mock_gas.call_args[0][0]["email"], "owner@fpt.net")

            # 3) Phòng thủ lớp 2: nếu GAS trả kèm email khác -> Flask chặn 404
            with patch(
                "modules.mobile_app_api._post_gas",
                return_value={"ok": True, "status": "Hoàn tất", "pending": False, "email": "other@fpt.net"},
            ):
                r_mismatch = self.client.post(
                    "/api/task/mobile-app/tasks/status",
                    json={"taskType": "BYPASS", "id": "102"},
                    headers=SAME_ORIGIN_HEADERS,
                )
                self.assertEqual(r_mismatch.status_code, 404)

            # 4) Bản ghi DRY-* tuyệt đối không gọi GAS
            with patch("modules.mobile_app_api._post_gas") as mock_gas:
                r_dry = self.client.post(
                    "/api/task/mobile-app/tasks/status",
                    json={"taskType": "RESETMAC", "id": "DRY-12345"},
                    headers=SAME_ORIGIN_HEADERS,
                )
                self.assertEqual(r_dry.status_code, 200)
                mock_gas.assert_not_called()


    def test_12_missing_gas_url_returns_503_in_live_mode(self) -> None:
        session_user = {"email": "user@fpt.net", "name": "User", "branch": "SG01", "role": "User"}
        orig_url = config.MOBILE_APP_GAS_URL
        config.MOBILE_APP_DRY_RUN = False
        config.MOBILE_APP_GAS_URL = ""
        try:
            with patch("modules.mobile_app_api._verify_current_session", return_value=(session_user, "user@fpt.net")):
                r = self.client.post(
                    "/api/task/mobile-app/tasks/submit",
                    json={
                        "taskType": "BYPASS",
                        "shd": "SGH123456",
                        "cause2": "Kh di day am tuong",
                        "dry_run": False,
                    },
                    headers=SAME_ORIGIN_HEADERS,
                )
                self.assertEqual(r.status_code, 503)
                self.assertIn("MOBILE_APP_GAS_URL", r.get_json()["msg"])
        finally:
            config.MOBILE_APP_GAS_URL = orig_url

    def test_13_task_status_handles_missing_gas_url_and_expired_session(self) -> None:
        session_user = {"email": "user@fpt.net", "name": "User", "branch": "SG01", "role": "User"}
        orig_url = config.MOBILE_APP_GAS_URL
        try:
            config.MOBILE_APP_GAS_URL = ""
            with patch("modules.mobile_app_api._verify_current_session", return_value=(session_user, "user@fpt.net")):
                r_503 = self.client.post(
                    "/api/task/mobile-app/tasks/status",
                    json={"taskType": "BYPASS", "id": "123"},
                    headers=SAME_ORIGIN_HEADERS,
                )
                self.assertEqual(r_503.status_code, 503)
                self.assertIn("MOBILE_APP_GAS_URL", r_503.get_json()["msg"])

            config.MOBILE_APP_GAS_URL = "https://script.google.com/macros/s/fake-test/exec"
            with patch("modules.mobile_app_api._verify_current_session", return_value=(session_user, "user@fpt.net")), \
                 patch(
                     "modules.mobile_app_api._post_gas",
                     return_value={"ok": False, "expired": True, "msg": "Phiên GAS hết hạn"},
                 ):
                r_exp = self.client.post(
                    "/api/task/mobile-app/tasks/status",
                    json={"taskType": "BYPASS", "id": "123"},
                    headers=SAME_ORIGIN_HEADERS,
                )
                self.assertEqual(r_exp.status_code, 502)
                d_exp = r_exp.get_json()
                self.assertTrue(d_exp["expired"])
                self.assertEqual(d_exp["msg"], "Phiên GAS hết hạn")
        finally:
            config.MOBILE_APP_GAS_URL = orig_url


if __name__ == "__main__":
    unittest.main()

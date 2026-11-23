"""
Unit tests Commit B-2: request_otp luôn trả thông báo chung (HTTP 200),
gửi mail ở luồng nền và áp dụng cùng giới hạn 3 lần/giờ cho cả email không tồn tại.
Chạy: python -m unittest tests/test_auth_commit_b2_request_otp.py -v
"""
from __future__ import annotations

import os
import unittest
from unittest.mock import patch

from flask import Flask

import modules.auth_app as auth_app


class RequestOtpPrivacyTests(unittest.TestCase):
    def setUp(self) -> None:
        self.app = Flask(__name__)
        self.app.secret_key = "test-secret"
        self.app.register_blueprint(auth_app.auth_bp)
        self.client = self.app.test_client()
        with auth_app._otp_lock:
            auth_app._otp_store.clear()
            auth_app._otp_verify_locked_until.clear()
            auth_app._otp_email_sends.clear()
            auth_app._otp_global_sends.clear()
        with auth_app._rate_lock:
            auth_app._ip_hits.clear()

    def test_existing_and_non_existing_return_identical_generic_200_and_share_quota(self) -> None:
        fake_dir = {
            "exists@fpt.net": {
                "row_index": 2,
                "row_indices": [2],
                "name": "Exists",
                "ma_nv": "NV01",
                "branch": "SG01",
                "role": "User",
                "h_kind": "hash",
                "password_hash": "$2b$12$fake",
            }
        }
        env = {"SMTP_USER": "noreply@fpt.net", "SMTP_PASS": "secret"}
        with patch.dict(os.environ, env, clear=False), \
             patch.object(auth_app, "get_directory", return_value=fake_dir), \
             patch.object(auth_app, "_send_otp_async") as mock_async, \
             patch.object(auth_app, "_audit") as mock_audit, \
             patch.object(auth_app.time, "sleep"):
            r_exist = self.client.post("/api/auth/request_otp", json={"email": "exists@fpt.net"})
            r_missing = self.client.post("/api/auth/request_otp", json={"email": "missing@fpt.net"})

            self.assertEqual(r_exist.status_code, 200)
            self.assertEqual(r_missing.status_code, 200)
            self.assertEqual(r_exist.get_json(), r_missing.get_json())
            # Gửi mail bất đồng bộ chỉ cho email tồn tại
            self.assertEqual(mock_async.call_count, 1)
            self.assertEqual(mock_async.call_args[0][0], "exists@fpt.net")

            # Gọi thêm OTP_PER_EMAIL_PER_HOUR lần nữa cho email KHÔNG tồn tại -> vượt ngưỡng sẽ bị chặn bởi quota chung
            for _ in range(auth_app.OTP_PER_EMAIL_PER_HOUR):
                r = self.client.post("/api/auth/request_otp", json={"email": "missing@fpt.net"})
                self.assertEqual(r.status_code, 200)

            events = [call.args[0] for call in mock_audit.call_args_list]
            self.assertIn("request_otp_unknown_email", events)
            self.assertIn("otp_blocked_email_limit", events)


if __name__ == "__main__":
    unittest.main()

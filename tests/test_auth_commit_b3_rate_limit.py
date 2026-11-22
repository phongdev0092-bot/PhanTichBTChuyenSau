"""
Unit tests Commit B-3:
1. Request thứ 61 trong 60s vào /api/auth/login trả 429 kèm Retry-After và thông báo chung.
2. X-Forwarded-For giả bị bỏ qua khi remote_addr không phải loopback hoặc AUTH_TRUST_PROXY_HEADERS=false;
   khi bật + loopback ưu tiên CF-Connecting-IP, với X-Forwarded-For lấy phần tử cuối (proxy nối thêm).
3. Giới hạn OTP theo IP (AUTH_OTP_REQUEST_IP_LIMIT=10/giờ/IP) trả 429 kèm Retry-After.
4. force_refresh cooldown 15s: khi bị cooldown mà user chưa có trong cache -> trả "thử lại sau ít giây",
   KHÔNG báo sai mật khẩu và KHÔNG tăng số lần đăng nhập sai.
5. Bộ đếm theo IP (_ip_hits) tự dọn các mốc hết hạn để tránh phình bộ nhớ RAM.
Chạy: python -m unittest tests/test_auth_commit_b3_rate_limit.py -v
"""
from __future__ import annotations

import os
import time
import unittest
from unittest.mock import patch

from flask import Flask

import modules.auth_app as auth_app


class AuthCommitB3RateLimitTests(unittest.TestCase):
    def setUp(self) -> None:
        self.app = Flask(__name__)
        self.app.secret_key = "test-secret"
        self.app.register_blueprint(auth_app.auth_bp)
        self.client = self.app.test_client()
        with auth_app._rate_lock:
            auth_app._ip_hits.clear()
            auth_app._ip_hit_windows.clear()
            auth_app._login_failures.clear()
            auth_app._login_locked_until.clear()
            auth_app._email_failures.clear()
            auth_app._email_locked_until.clear()
            auth_app._last_rate_prune_at = 0.0
        with auth_app._cache_lock:
            auth_app._last_force_refresh_at = 0.0
        with auth_app._otp_lock:
            auth_app._otp_store.clear()
            auth_app._otp_verify_locked_until.clear()
            auth_app._otp_email_sends.clear()
            auth_app._otp_global_sends.clear()

    def test_01_login_61st_request_within_60s_returns_429_with_retry_after(self) -> None:
        env = {
            "AUTH_SECRET_KEY": "a" * 40,
            "AUTH_LOGIN_IP_LIMIT": "60",
            "AUTH_LOGIN_IP_WINDOW_SEC": "60",
        }
        with patch.dict(os.environ, env, clear=False), \
             patch.object(auth_app.time, "sleep"):
            # Gửi 60 request (thiếu password -> 400 nhưng vẫn đi qua cổng rate limit IP)
            for i in range(60):
                r = self.client.post(
                    "/api/auth/login",
                    json={"email": f"u{i}@fpt.net", "password": ""},
                    environ_base={"REMOTE_ADDR": "10.0.0.50"},
                )
                self.assertNotEqual(r.status_code, 429, f"Unexpected 429 at request {i + 1}")

            # Request thứ 61 -> 429 kèm Retry-After và thông báo chung
            r61 = self.client.post(
                "/api/auth/login",
                json={"email": "u61@fpt.net", "password": ""},
                environ_base={"REMOTE_ADDR": "10.0.0.50"},
            )
            self.assertEqual(r61.status_code, 429)
            self.assertIn("Retry-After", r61.headers)
            self.assertGreaterEqual(int(r61.headers["Retry-After"]), 1)
            self.assertIn("vui lòng thử lại sau", r61.get_json()["error"].lower())

    def test_02_proxy_headers_ignored_unless_flag_enabled_and_loopback(self) -> None:
        # 1) Cờ mặc định false -> bỏ qua X-Forwarded-For kể cả từ loopback
        with patch.dict(os.environ, {"AUTH_TRUST_PROXY_HEADERS": "false"}, clear=False):
            with self.app.test_request_context(
                "/api/auth/login",
                environ_base={"REMOTE_ADDR": "127.0.0.1"},
                headers={"X-Forwarded-For": "1.2.3.4, 203.0.113.9", "CF-Connecting-IP": "198.51.100.7"},
            ):
                self.assertEqual(auth_app._get_client_ip(), "127.0.0.1")

        # 2) Cờ bật true nhưng remote_addr KHÔNG phải loopback -> bỏ qua XFF giả
        with patch.dict(os.environ, {"AUTH_TRUST_PROXY_HEADERS": "true"}, clear=False):
            with self.app.test_request_context(
                "/api/auth/login",
                environ_base={"REMOTE_ADDR": "192.168.1.99"},
                headers={"X-Forwarded-For": "1.2.3.4", "CF-Connecting-IP": "198.51.100.7"},
            ):
                self.assertEqual(auth_app._get_client_ip(), "192.168.1.99")

            # 3) Cờ bật true + loopback + CF-Connecting-IP -> ưu tiên CF-Connecting-IP
            with self.app.test_request_context(
                "/api/auth/login",
                environ_base={"REMOTE_ADDR": "127.0.0.1"},
                headers={"X-Forwarded-For": "1.2.3.4, 203.0.113.9", "CF-Connecting-IP": "198.51.100.7"},
            ):
                self.assertEqual(auth_app._get_client_ip(), "198.51.100.7")

            # 4) Cờ bật true + loopback + chỉ có X-Forwarded-For -> lấy phần tử cuối (proxy nối thêm)
            with self.app.test_request_context(
                "/api/auth/login",
                environ_base={"REMOTE_ADDR": "127.0.0.1"},
                headers={"X-Forwarded-For": "1.2.3.4, 203.0.113.9"},
            ):
                self.assertEqual(auth_app._get_client_ip(), "203.0.113.9")

    def test_03_otp_request_ip_limit_10_per_hour_returns_429(self) -> None:
        env = {"AUTH_OTP_REQUEST_IP_LIMIT": "10"}
        with patch.dict(os.environ, env, clear=False), \
             patch.object(auth_app, "get_directory", return_value={}), \
             patch.object(auth_app.time, "sleep"):
            for i in range(10):
                r = self.client.post(
                    "/api/auth/request_otp",
                    json={"email": f"u{i}@fpt.net"},
                    environ_base={"REMOTE_ADDR": "10.0.0.60"},
                )
                self.assertEqual(r.status_code, 200)

            r11 = self.client.post(
                "/api/auth/request_otp",
                json={"email": "u11@fpt.net"},
                environ_base={"REMOTE_ADDR": "10.0.0.60"},
            )
            self.assertEqual(r11.status_code, 429)
            self.assertIn("Retry-After", r11.headers)

    def test_04_force_refresh_cooldown_returns_retry_soon_without_counting_login_failure(self) -> None:
        env = {
            "AUTH_SECRET_KEY": "a" * 40,
            "AUTH_FORCE_REFRESH_COOLDOWN_SEC": "15",
        }
        with patch.dict(os.environ, env, clear=False), \
             patch.object(auth_app, "get_directory", return_value={}) as mock_dir, \
             patch.object(auth_app.time, "sleep"):
            # Lần 1: kích hoạt force_refresh (đặt mốc cooldown)
            r1 = self.client.post(
                "/api/auth/login",
                json={"email": "first@fpt.net", "password": "SomePassword123"},
                environ_base={"REMOTE_ADDR": "10.0.0.70"},
            )
            self.assertEqual(r1.status_code, 401)

            # Lần 2 (ngay lập tức trong 15s) với email chưa có trong cache:
            # bị cooldown -> trả 503 "thử lại sau ít giây", KHÔNG báo sai mật khẩu và KHÔNG tính fail
            r2 = self.client.post(
                "/api/auth/login",
                json={"email": "new.user@fpt.net", "password": "SomePassword123"},
                environ_base={"REMOTE_ADDR": "10.0.0.70"},
            )
            self.assertEqual(r2.status_code, 503)
            self.assertIn("Retry-After", r2.headers)
            err_msg = r2.get_json()["error"].lower()
            self.assertIn("thử lại sau ít giây", err_msg)
            self.assertNotIn("không đúng", err_msg)
            self.assertNotIn("10.0.0.70|new.user@fpt.net", auth_app._login_failures)
            self.assertNotIn("new.user@fpt.net", auth_app._email_failures)
            # Chỉ có 1 lần force_refresh=True được gọi ở r1
            force_calls = [c for c in mock_dir.call_args_list if c.kwargs.get("force_refresh") is True]
            self.assertEqual(len(force_calls), 1)

    def test_05_ip_rate_limit_table_prunes_expired_entries(self) -> None:
        now = time.monotonic()
        with auth_app._rate_lock:
            auth_app._ip_hits["login_ip:old1"] = [now - 120.0]
            auth_app._ip_hit_windows["login_ip:old1"] = 60.0
            auth_app._ip_hits["login_ip:fresh1"] = [now - 5.0]
            auth_app._ip_hit_windows["login_ip:fresh1"] = 60.0
            auth_app._prune_ip_hits_locked(now, force=True)

            self.assertNotIn("login_ip:old1", auth_app._ip_hits)
            self.assertNotIn("login_ip:old1", auth_app._ip_hit_windows)
            self.assertIn("login_ip:fresh1", auth_app._ip_hits)


if __name__ == "__main__":
    unittest.main()

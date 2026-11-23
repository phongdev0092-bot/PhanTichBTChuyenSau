"""
Unit tests cho chính sách "nới ràng buộc đăng nhập" (modules/auth_app.py):
1. Ngưỡng thoáng cho NAT văn phòng (LOGIN_MAX_FAILS=10, EMAIL_MAX_FAILS=30, IP_CHECK_LIMIT=60,
   OTP_PER_EMAIL_PER_HOUR=5, AUTH_LOGIN_IP_LIMIT=120, AUTH_OTP_REQUEST_IP_LIMIT=20).
2. Mọi khóa đăng nhập / email / OTP đều tự mở sau đúng 5 phút (300 giây).
3. Admin mở khóa thủ công (/api/auth/admin/locks, /api/auth/admin/unlock):
   401 khi chưa đăng nhập, 403 với User thường, 200 với Admin và giải phóng khóa ngay lập tức.
4. Phiên dài (12 giờ / 14 ngày remember) tự động gia hạn cookie (sliding session) khi còn dưới 50% TTL.
Chạy: python -m unittest tests/test_auth_relaxed_policy.py -v
"""
from __future__ import annotations

import os
import time
import unittest
from unittest.mock import patch

import bcrypt
import jwt
from flask import Flask

import modules.auth_app as auth_app


class AuthRelaxedPolicyTests(unittest.TestCase):
    def setUp(self) -> None:
        self.app = Flask(__name__)
        self.app.secret_key = "test-secret"
        self.app.register_blueprint(auth_app.auth_bp)
        self.client = self.app.test_client()
        self.secret = "s" * 40
        self.pw_hash = bcrypt.hashpw(b"ValidPass123", bcrypt.gensalt(rounds=12)).decode("utf-8")
        self.fake_dir = {
            "admin@fpt.net": {
                "row_index": 2,
                "row_indices": [2],
                "name": "Admin User",
                "ma_nv": "AD01",
                "branch": "SG01",
                "role": "Admin",
                "h_kind": "hash",
                "password_hash": self.pw_hash,
            },
            "staff@fpt.net": {
                "row_index": 3,
                "row_indices": [3],
                "name": "Staff User",
                "ma_nv": "NV01",
                "branch": "SG01",
                "role": "User",
                "h_kind": "hash",
                "password_hash": self.pw_hash,
            },
        }
        with auth_app._rate_lock:
            auth_app._ip_hits.clear()
            auth_app._ip_hit_windows.clear()
            auth_app._login_failures.clear()
            auth_app._login_locked_until.clear()
            auth_app._email_failures.clear()
            auth_app._email_locked_until.clear()
            auth_app._email_warnings.clear()
            auth_app._known_good_ips.clear()
        with auth_app._otp_lock:
            auth_app._otp_store.clear()
            auth_app._otp_verify_locked_until.clear()
            auth_app._otp_email_sends.clear()
            auth_app._otp_global_sends.clear()

    def test_01_relaxed_thresholds_and_5min_auto_unlock(self) -> None:
        self.assertEqual(auth_app.LOGIN_MAX_FAILS, 10)
        self.assertEqual(auth_app.EMAIL_MAX_FAILS, 30)
        self.assertEqual(auth_app.IP_CHECK_LIMIT, 60)
        self.assertEqual(auth_app.OTP_PER_EMAIL_PER_HOUR, 5)
        self.assertEqual(auth_app.LOGIN_LOCK_SEC, 300.0)
        self.assertEqual(auth_app.EMAIL_LOCK_SEC, 300.0)
        self.assertEqual(auth_app.OTP_VERIFY_LOCK_SEC, 300.0)

        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop("AUTH_LOGIN_IP_LIMIT", None)
            os.environ.pop("AUTH_OTP_REQUEST_IP_LIMIT", None)
            self.assertEqual(auth_app._get_login_ip_limit(), 120)
            self.assertEqual(auth_app._get_otp_request_ip_limit(), 20)

        # 9 lần sai liên tiếp chưa bị khóa; lần thứ 10 khóa đúng 5 phút (300s)
        for _ in range(9):
            auth_app._record_login_failure("10.0.0.1", "staff@fpt.net")
            self.assertFalse(auth_app._is_login_locked("10.0.0.1", "staff@fpt.net"))
        auth_app._record_login_failure("10.0.0.1", "staff@fpt.net")
        self.assertTrue(auth_app._is_login_locked("10.0.0.1", "staff@fpt.net"))

        # Mô phỏng hết 5 phút -> khóa tự mở
        with auth_app._rate_lock:
            auth_app._login_locked_until["10.0.0.1|staff@fpt.net"] = time.monotonic() - 1.0
        self.assertFalse(auth_app._is_login_locked("10.0.0.1", "staff@fpt.net"))

    def test_02_admin_manual_unlock_rbac_and_clears_all_locks(self) -> None:
        env = {"AUTH_SECRET_KEY": self.secret}
        with patch.dict(os.environ, env, clear=False), \
             patch.object(auth_app, "get_directory", return_value=self.fake_dir):
            # 1) Chưa đăng nhập -> 401
            self.assertEqual(self.client.get("/api/auth/admin/locks").status_code, 401)
            self.assertEqual(
                self.client.post("/api/auth/admin/unlock", json={"email": "staff@fpt.net"}).status_code,
                401,
            )

            # 2) User thường -> 403
            staff_token, _ = auth_app._issue_session_token(self.fake_dir["staff@fpt.net"], "staff@fpt.net", False)
            staff_headers = {"Authorization": f"Bearer {staff_token}"}
            self.assertEqual(self.client.get("/api/auth/admin/locks", headers=staff_headers).status_code, 403)
            self.assertEqual(
                self.client.post(
                    "/api/auth/admin/unlock",
                    json={"email": "staff@fpt.net"},
                    headers=staff_headers,
                ).status_code,
                403,
            )

            # 3) Khóa cả login + email + OTP cho staff@fpt.net
            now = time.monotonic()
            with auth_app._rate_lock:
                auth_app._login_locked_until["10.0.0.9|staff@fpt.net"] = now + 300.0
                auth_app._email_locked_until["staff@fpt.net"] = now + 300.0
            with auth_app._otp_lock:
                auth_app._otp_verify_locked_until["staff@fpt.net"] = now + 300.0
            self.assertTrue(auth_app._is_login_locked("10.0.0.9", "staff@fpt.net"))

            # 4) Admin xem danh sách khóa & mở khóa thủ công -> 200 và gỡ sạch mọi khóa
            admin_token, _ = auth_app._issue_session_token(self.fake_dir["admin@fpt.net"], "admin@fpt.net", False)
            admin_headers = {"Authorization": f"Bearer {admin_token}"}
            r_list = self.client.get("/api/auth/admin/locks", headers=admin_headers)
            self.assertEqual(r_list.status_code, 200)
            locks_data = r_list.get_json()["locks"]
            self.assertEqual(len(locks_data["login_locks"]), 1)
            self.assertEqual(len(locks_data["otp_locks"]), 1)

            with patch.object(auth_app, "_audit") as mock_audit:
                r_unlock = self.client.post(
                    "/api/auth/admin/unlock",
                    json={"email": "staff@fpt.net", "ip": "10.0.0.9"},
                    headers=admin_headers,
                )
                self.assertEqual(r_unlock.status_code, 200)
                body = r_unlock.get_json()
                self.assertTrue(body["success"])
                self.assertGreaterEqual(body["cleared"]["login_locks"], 1)
                self.assertEqual(body["cleared"]["otp_locks"], 1)
                self.assertIn("admin_unlock", [c.args[0] for c in mock_audit.call_args_list])

            self.assertFalse(auth_app._is_login_locked("10.0.0.9", "staff@fpt.net"))
            self.assertNotIn("staff@fpt.net", auth_app._otp_verify_locked_until)

    def test_03_long_session_and_sliding_cookie_renewal(self) -> None:
        env = {"AUTH_SECRET_KEY": self.secret}
        with patch.dict(os.environ, env, clear=False), \
             patch.object(auth_app, "get_directory", return_value=self.fake_dir):
            os.environ.pop("SESSION_HOURS", None)
            os.environ.pop("REMEMBER_DAYS", None)
            os.environ.pop("AUTH_SESSION_ABSOLUTE_HOURS", None)
            tok_normal, ttl_normal = auth_app._issue_session_token(self.fake_dir["staff@fpt.net"], "staff@fpt.net", False)
            tok_remember, ttl_remember = auth_app._issue_session_token(self.fake_dir["staff@fpt.net"], "staff@fpt.net", True)
            # Mặc định SESSION_HOURS=12, AUTH_SESSION_ABSOLUTE_HOURS=168 (7 ngày), không vượt REMEMBER_DAYS=14
            self.assertEqual(ttl_normal, 12 * 3600)
            self.assertEqual(ttl_remember, 168 * 3600)
            claims_normal = jwt.decode(tok_normal, self.secret, algorithms=["HS256"])
            self.assertEqual(claims_normal["abs_exp"] - claims_normal["iat"], 168 * 3600)
            claims_rem = jwt.decode(tok_remember, self.secret, algorithms=["HS256"])
            self.assertEqual(claims_rem["exp"], claims_rem["abs_exp"])

            # 1) Cookie mới tạo (>50% TTL còn lại) -> /me KHÔNG cần set-cookie lại
            fresh_token, _ = auth_app._issue_session_token(self.fake_dir["staff@fpt.net"], "staff@fpt.net", False)
            self.client.set_cookie(auth_app.COOKIE_NAME, fresh_token)
            r_fresh = self.client.get("/api/auth/me")
            self.assertEqual(r_fresh.status_code, 200)
            self.assertIsNone(r_fresh.headers.get("Set-Cookie"))

            # 2) Cookie đã dùng hơn 50% TTL (còn 4 giờ / 12 giờ) -> /me tự động gia hạn Set-Cookie mới, giữ nguyên abs_exp!
            now_ts = int(time.time())
            orig_abs_exp = now_ts + 100 * 3600
            aging_payload = {
                "sub": "staff@fpt.net",
                "name": "Staff User",
                "branch": "SG01",
                "role": "User",
                "pwd_version": auth_app._pwd_version(self.pw_hash),
                "remember": False,
                "ttl": 12 * 3600,
                "abs_exp": orig_abs_exp,
                "iat": now_ts - 8 * 3600,
                "exp": now_ts + 4 * 3600,
            }
            aging_token = jwt.encode(aging_payload, self.secret, algorithm="HS256")
            self.client.set_cookie(auth_app.COOKIE_NAME, aging_token)
            r_renew = self.client.get("/api/auth/me")
            self.assertEqual(r_renew.status_code, 200)
            set_cookie = r_renew.headers.get("Set-Cookie") or ""
            self.assertIn(f"{auth_app.COOKIE_NAME}=", set_cookie)
            self.assertIn("HttpOnly", set_cookie)
            renewed_val = set_cookie.split(f"{auth_app.COOKIE_NAME}=", 1)[1].split(";", 1)[0]
            renewed_claims = jwt.decode(renewed_val, self.secret, algorithms=["HS256"])
            self.assertEqual(renewed_claims["abs_exp"], orig_abs_exp)
            self.assertLessEqual(renewed_claims["exp"], orig_abs_exp)

            # 3) Dùng Authorization: Bearer -> KHÔNG set cookie gia hạn
            self.client.delete_cookie(auth_app.COOKIE_NAME)
            r_bearer = self.client.get(
                "/api/auth/me",
                headers={"Authorization": f"Bearer {aging_token}"},
            )
            self.assertEqual(r_bearer.status_code, 200)
            self.assertIsNone(r_bearer.headers.get("Set-Cookie"))

    def test_04_forty_wrong_logins_from_stranger_ips_never_lock_known_ip_and_warn_admin(self) -> None:
        fast_hash = bcrypt.hashpw(b"ValidPass123", bcrypt.gensalt(rounds=4)).decode("utf-8")
        fast_dir = {
            "admin@fpt.net": {**self.fake_dir["admin@fpt.net"], "password_hash": fast_hash},
            "staff@fpt.net": {**self.fake_dir["staff@fpt.net"], "password_hash": fast_hash},
        }

        class _DummyAdapter:
            def read_h_cell(self, row_index: int) -> str:
                return fast_hash

        env = {"AUTH_SECRET_KEY": self.secret}
        known_ip = "10.0.0.50"
        stranger_ips = ["203.0.113.1", "203.0.113.2", "203.0.113.3", "203.0.113.4"]

        with patch.dict(os.environ, env, clear=False), \
             patch.object(auth_app, "get_directory", return_value=fast_dir), \
             patch.object(auth_app, "_active_sheet_adapter", return_value=_DummyAdapter()), \
             patch.object(auth_app, "AUTH_DELAY_SEC", 0.0), \
             patch.object(auth_app, "_audit") as mock_audit:
            # 1) Người dùng hợp lệ đăng nhập thành công từ IP quen -> hệ thống ghi nhận known IP
            r_init = self.client.post(
                "/api/auth/login",
                json={"email": "staff@fpt.net", "password": "ValidPass123"},
                environ_base={"REMOTE_ADDR": known_ip},
            )
            self.assertEqual(r_init.status_code, 200)

            # 2) Kẻ tấn công thử sai 40 lần từ 4 IP lạ (mỗi IP 10 lần = 40 lượt)
            for sip in stranger_ips:
                for _ in range(10):
                    r_bad = self.client.post(
                        "/api/auth/login",
                        json={"email": "staff@fpt.net", "password": "WrongPassword9"},
                        environ_base={"REMOTE_ADDR": sip},
                    )
                    self.assertIn(r_bad.status_code, (401, 429))

            # Bảo đảm đã vượt ngưỡng EMAIL_MAX_FAILS (30) -> có log cảnh báo email_attack_warning
            audit_events = [c.args[0] for c in mock_audit.call_args_list]
            self.assertIn("email_attack_warning", audit_events)

            # 3) IP lạ thứ 5 bị khóa toàn email (429), nhưng người dùng hợp lệ từ IP quen KHÔNG bị khóa (200)!
            r_stranger5 = self.client.post(
                "/api/auth/login",
                json={"email": "staff@fpt.net", "password": "ValidPass123"},
                environ_base={"REMOTE_ADDR": "203.0.113.99"},
            )
            self.assertEqual(r_stranger5.status_code, 429)

            r_legit = self.client.post(
                "/api/auth/login",
                json={"email": "staff@fpt.net", "password": "ValidPass123"},
                environ_base={"REMOTE_ADDR": known_ip},
            )
            self.assertEqual(r_legit.status_code, 200)
            self.assertTrue(r_legit.get_json()["success"])

            # 4) Admin xem /api/auth/admin/locks thấy rõ cảnh báo trong email_warnings
            admin_token, _ = auth_app._issue_session_token(fast_dir["admin@fpt.net"], "admin@fpt.net", False)
            r_locks = self.client.get(
                "/api/auth/admin/locks",
                headers={"Authorization": f"Bearer {admin_token}"},
            )
            self.assertEqual(r_locks.status_code, 200)
            locks = r_locks.get_json()["locks"]
            self.assertEqual(len(locks["email_warnings"]), 1)
            self.assertEqual(locks["email_warnings"][0]["email"], "staff@fpt.net")
            self.assertTrue(locks["email_warnings"][0]["known_ip_exempt"])
            self.assertGreaterEqual(locks["email_warnings"][0]["fail_count"], 30)

    def test_05_sliding_session_absolute_deadline_cap(self) -> None:
        env = {
            "AUTH_SECRET_KEY": self.secret,
            "SESSION_HOURS": "12",
            "REMEMBER_DAYS": "14",
            "AUTH_SESSION_ABSOLUTE_HOURS": "168",
        }
        with patch.dict(os.environ, env, clear=False), \
             patch.object(auth_app, "get_directory", return_value=self.fake_dir):
            # 1) AUTH_SESSION_ABSOLUTE_HOURS không bao giờ vượt REMEMBER_DAYS
            with patch.dict(os.environ, {"AUTH_SESSION_ABSOLUTE_HOURS": "999", "REMEMBER_DAYS": "5"}, clear=False):
                self.assertEqual(auth_app._get_session_absolute_sec(), 5 * 86400)
            with patch.dict(os.environ, {"AUTH_SESSION_ABSOLUTE_HOURS": "48", "REMEMBER_DAYS": "14"}, clear=False):
                self.assertEqual(auth_app._get_session_absolute_sec(), 48 * 3600)

            # 2) Khi gần chạm abs_exp (còn 2h tới abs_exp, exp hiện tại còn 1h < 50% TTL 12h):
            # sliding renewal chỉ gia hạn TỐI ĐA bằng abs_exp (không vượt quá 2h!)
            now_ts = int(time.time())
            near_abs_exp = now_ts + 2 * 3600
            near_payload = {
                "sub": "staff@fpt.net",
                "name": "Staff User",
                "branch": "SG01",
                "role": "User",
                "pwd_version": auth_app._pwd_version(self.pw_hash),
                "remember": False,
                "ttl": 12 * 3600,
                "abs_exp": near_abs_exp,
                "iat": now_ts - 166 * 3600,
                "exp": now_ts + 1 * 3600,
            }
            near_token = jwt.encode(near_payload, self.secret, algorithm="HS256")
            self.client.set_cookie(auth_app.COOKIE_NAME, near_token)
            r_capped = self.client.get("/api/auth/me")
            self.assertEqual(r_capped.status_code, 200)
            sc = r_capped.headers.get("Set-Cookie") or ""
            self.assertIn(f"{auth_app.COOKIE_NAME}=", sc)
            capped_tok = sc.split(f"{auth_app.COOKIE_NAME}=", 1)[1].split(";", 1)[0]
            capped_claims = jwt.decode(capped_tok, self.secret, algorithms=["HS256"])
            self.assertEqual(capped_claims["exp"], near_abs_exp)
            self.assertEqual(capped_claims["abs_exp"], near_abs_exp)

            # 3) Khi cookie đã đạt exp == abs_exp -> KHÔNG gia hạn thêm nữa
            self.client.set_cookie(auth_app.COOKIE_NAME, capped_tok)
            r_at_cap = self.client.get("/api/auth/me")
            self.assertEqual(r_at_cap.status_code, 200)
            self.assertIsNone(r_at_cap.headers.get("Set-Cookie"))

            # 4) Khi vượt abs_exp (kể cả exp vẫn chưa hết) -> từ chối 401
            expired_abs_payload = {
                "sub": "staff@fpt.net",
                "name": "Staff User",
                "branch": "SG01",
                "role": "User",
                "pwd_version": auth_app._pwd_version(self.pw_hash),
                "remember": False,
                "ttl": 12 * 3600,
                "abs_exp": now_ts - 10,
                "iat": now_ts - 169 * 3600,
                "exp": now_ts + 3600,
            }
            expired_abs_token = jwt.encode(expired_abs_payload, self.secret, algorithm="HS256")
            self.client.set_cookie(auth_app.COOKIE_NAME, expired_abs_token)
            r_expired = self.client.get("/api/auth/me")
            self.assertEqual(r_expired.status_code, 401)


if __name__ == "__main__":
    unittest.main()

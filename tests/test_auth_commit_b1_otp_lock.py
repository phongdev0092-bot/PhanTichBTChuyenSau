"""
Unit tests Commit B-1: Khóa xác minh OTP 10 phút sau 5 lần nhập sai (theo email) + ghi log sự kiện khóa.
Chạy: python -m unittest tests/test_auth_commit_b1_otp_lock.py -v
"""
from __future__ import annotations

import time
import unittest
from unittest.mock import patch

import modules.auth_app as auth_app


class OtpVerifyLockTests(unittest.TestCase):
    def setUp(self) -> None:
        self.email = "otp.lock.test@fpt.net"
        with auth_app._otp_lock:
            auth_app._otp_store.clear()
            auth_app._otp_verify_locked_until.clear()
            auth_app._otp_email_sends.clear()
            auth_app._otp_global_sends.clear()

    def test_five_wrong_otps_lock_email_for_10_minutes_and_log(self) -> None:
        salt = "fixedsalt1234567890"
        with auth_app._otp_lock:
            auth_app._otp_store[self.email] = {
                "hash": auth_app._hash_otp(self.email, "123456", salt),
                "salt": salt,
                "expires_at": time.monotonic() + 300.0,
                "attempts": 0,
            }

        with patch.object(auth_app, "_audit") as mock_audit:
            for i in range(4):
                ok, err, locked = auth_app._verify_otp(self.email, "000000", ip="127.0.0.1")
                self.assertFalse(ok)
                self.assertFalse(locked, f"Should not lock on attempt {i + 1}")

            # Lần thứ 5 -> hủy OTP, khóa 5 phút (300s) và ghi log otp_verify_locked
            ok5, err5, locked5 = auth_app._verify_otp(self.email, "000000", ip="127.0.0.1")
            self.assertFalse(ok5)
            self.assertTrue(locked5)
            self.assertIn("5 phút", err5)
            self.assertNotIn(self.email, auth_app._otp_store)
            self.assertGreater(auth_app._otp_verify_locked_until.get(self.email, 0.0), time.monotonic() + 250.0)
            self.assertLessEqual(auth_app._otp_verify_locked_until.get(self.email, 0.0), time.monotonic() + 305.0)

            events = [call.args[0] for call in mock_audit.call_args_list]
            self.assertIn("otp_verify_locked", events)

            # Thử tiếp khi đang bị khóa -> bị chặn & ghi log otp_verify_blocked_locked
            ok6, _, locked6 = auth_app._verify_otp(self.email, "123456", ip="127.0.0.1")
            self.assertFalse(ok6)
            self.assertTrue(locked6)
            events_after = [call.args[0] for call in mock_audit.call_args_list]
            self.assertIn("otp_verify_blocked_locked", events_after)


if __name__ == "__main__":
    unittest.main()

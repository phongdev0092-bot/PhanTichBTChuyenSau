"""
Unit tests cho Commit A (modules/auth_app.py):
1. _AppsScriptAdapter: write_h_cell dùng retries=1 (không retry ghi), read_h_cell/fetch_columns retry 3 lần.
2. Gộp email trùng nhiều dòng (row_indices) + _write_h_for_record ghi log cảnh báo khi dòng phụ lỗi (không nuốt im lặng).
3. Làm mới cache khi đăng nhập (force_refresh khi thiếu/trống, đọc ô H trực tiếp khi cache bcrypt cũ).
Chạy: python -m unittest tests/test_auth_commit_a.py -v
"""
from __future__ import annotations

import os
import unittest
from unittest.mock import MagicMock, patch

import bcrypt
from flask import Flask

import modules.auth_app as auth_app


class AuthCommitATests(unittest.TestCase):
    def setUp(self) -> None:
        self.app = Flask(__name__)
        self.app.secret_key = "test-secret"
        self.app.register_blueprint(auth_app.auth_bp)
        self.client = self.app.test_client()

    def test_01_apps_script_adapter_retries_reads_3_times_but_never_retries_write_h(self) -> None:
        adapter = auth_app._AppsScriptAdapter()
        env = {
            "SHEET_WEBHOOK_URL": "https://script.google.com/macros/s/fake/exec",
            "SHEET_WEBHOOK_SECRET": "fake-secret",
        }
        with patch.dict(os.environ, env, clear=False), \
             patch.object(auth_app.time, "sleep") as mock_sleep:
            # write_h_cell thất bại -> chỉ gọi đúng 1 lần, không sleep/retry
            with patch.object(auth_app.http_requests, "post", side_effect=RuntimeError("timeout")) as mock_post:
                with self.assertRaises(RuntimeError):
                    adapter.write_h_cell(10, "$2b$12$fakehash")
                self.assertEqual(mock_post.call_count, 1)
                mock_sleep.assert_not_called()

            # read_h_cell thất bại -> retry đủ 3 lần
            with patch.object(auth_app.http_requests, "post", side_effect=RuntimeError("timeout")) as mock_post:
                with self.assertRaises(RuntimeError):
                    adapter.read_h_cell(10)
                self.assertEqual(mock_post.call_count, 3)

    def test_02_duplicate_email_rows_merged_and_secondary_error_logged(self) -> None:
        cols = {
            "B": ["Region", "07.Hồ Chí Minh", "07.Hồ Chí Minh"],
            "E": ["Name", "Nguyen Van A", "Nguyen Van A"],
            "F": ["MaNV", "NV01", "NV01"],
            "H": ["Pass", "", "$2b$12$abcdefghijklmnopqrstuu1234567890123456789012345678901"],
            "K": ["Email", "dup@fpt.net", "dup@fpt.net"],
            "M": ["Status", "Active", "Active"],
            "N": ["Note", "Bình thường", "Bình thường"],
            "AD": ["Role", "User", "User"],
        }
        directory = auth_app._build_directory_from_columns(cols)
        rec = directory["dup@fpt.net"]
        self.assertEqual(rec["row_indices"], [2, 3])
        self.assertEqual(rec["row_index"], 3)  # ưu tiên dòng có hash
        self.assertEqual(rec["h_kind"], "hash")

        fake_adapter = MagicMock()

        def _write_side_effect(row_idx: int, val: str) -> None:
            if row_idx == 2:
                raise RuntimeError("secondary_fail")

        fake_adapter.write_h_cell.side_effect = _write_side_effect

        with patch.object(auth_app, "_active_sheet_adapter", return_value=fake_adapter), \
             patch.object(auth_app._audit_log, "warning") as mock_warn:
            auth_app._write_h_for_record(rec, "$2b$12$newhash")
            self.assertEqual(fake_adapter.write_h_cell.call_count, 2)
            mock_warn.assert_called_once()
            self.assertIn("secondary_row_write_failed", mock_warn.call_args[0][0])

    def test_03_login_refreshes_stale_hash_from_live_h_cell(self) -> None:
        email = "refresh.user@fpt.net"
        old_hash = bcrypt.hashpw(b"OldPass123", bcrypt.gensalt(rounds=4)).decode("utf-8")
        new_hash = bcrypt.hashpw(b"NewPass456", bcrypt.gensalt(rounds=4)).decode("utf-8")

        fake_dir = {
            email: {
                "row_index": 5,
                "row_indices": [5],
                "name": "Refresh User",
                "ma_nv": "NV05",
                "branch": "SG01",
                "role": "User",
                "h_kind": "hash",
                "password_hash": old_hash,
            }
        }
        fake_adapter = MagicMock()
        fake_adapter.read_h_cell.return_value = new_hash

        with patch.dict(os.environ, {"AUTH_SECRET_KEY": "a" * 40}, clear=False), \
             patch.object(auth_app, "get_directory", return_value=fake_dir), \
             patch.object(auth_app, "_active_sheet_adapter", return_value=fake_adapter):
            resp = self.client.post(
                "/api/auth/login",
                json={"email": email, "password": "NewPass456"},
            )
            self.assertEqual(resp.status_code, 200)
            self.assertTrue(resp.get_json()["success"])
            fake_adapter.read_h_cell.assert_called_once_with(5)
            self.assertEqual(fake_dir[email]["password_hash"], new_hash)


if __name__ == "__main__":
    unittest.main()

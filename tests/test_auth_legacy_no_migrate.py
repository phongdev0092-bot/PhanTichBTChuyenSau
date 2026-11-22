"""
Unit test chứng minh AUTH_MIGRATE_LEGACY_ON_LOGIN mặc định False:
user legacy đăng nhập thành công, có phiên hợp lệ, và giá trị cột H KHÔNG đổi.
Chạy: python -m unittest tests/test_auth_legacy_no_migrate.py -v
"""
from __future__ import annotations

import os
import unittest
from unittest.mock import MagicMock, patch

from flask import Flask

import modules.auth_app as auth_app


class LegacyLoginNoMigrateTests(unittest.TestCase):
    def setUp(self) -> None:
        self.app = Flask(__name__)
        self.app.secret_key = "test-secret"
        self.app.register_blueprint(auth_app.auth_bp)
        self.client = self.app.test_client()
        self.email = "legacy.user@fpt.net"
        self.legacy_pwd = "LegacyPass123"
        self.sheet_h = self.legacy_pwd

    def _make_fake_adapter(self) -> MagicMock:
        adapter = MagicMock()
        adapter.read_h_cell.side_effect = lambda row_idx: self.sheet_h

        def _write_cell(row_idx: int, val: str) -> None:
            self.sheet_h = val

        adapter.write_h_cell.side_effect = _write_cell
        return adapter

    def _make_directory(self) -> dict:
        return {
            self.email: {
                "row_index": 10,
                "row_indices": [10],
                "name": "Legacy User",
                "ma_nv": "NV001",
                "branch": "SG01",
                "role": "User",
                "h_kind": "legacy",
                "password_hash": None,
            }
        }

    def test_legacy_login_default_does_not_overwrite_col_h(self) -> None:
        fake_adapter = self._make_fake_adapter()
        fake_dir = self._make_directory()
        env_patch = {
            "AUTH_SECRET_KEY": "a" * 40,
            "AUTH_ALLOW_LEGACY_LOGIN": "true",
        }
        with patch.dict(os.environ, env_patch, clear=False):
            os.environ.pop("AUTH_MIGRATE_LEGACY_ON_LOGIN", None)
            with patch.object(auth_app, "get_directory", return_value=fake_dir), \
                 patch.object(auth_app, "_active_sheet_adapter", return_value=fake_adapter):
                resp = self.client.post(
                    "/api/auth/login",
                    json={"email": self.email, "password": self.legacy_pwd},
                )
                self.assertEqual(resp.status_code, 200)
                self.assertTrue(resp.get_json()["success"])
                # Giá trị cột H giữ nguyên, không gọi ghi đè
                fake_adapter.write_h_cell.assert_not_called()
                self.assertEqual(self.sheet_h, self.legacy_pwd)
                self.assertEqual(fake_dir[self.email]["h_kind"], "legacy")

                # Phiên vừa cấp hoạt động bình thường với /api/auth/me
                me_resp = self.client.get("/api/auth/me")
                self.assertEqual(me_resp.status_code, 200)
                me_data = me_resp.get_json()
                self.assertTrue(me_data["authenticated"])
                self.assertEqual(me_data["user"]["email"], self.email)

    def test_legacy_login_migrates_when_flag_enabled(self) -> None:
        fake_adapter = self._make_fake_adapter()
        fake_dir = self._make_directory()
        env_patch = {
            "AUTH_SECRET_KEY": "a" * 40,
            "AUTH_ALLOW_LEGACY_LOGIN": "true",
            "AUTH_MIGRATE_LEGACY_ON_LOGIN": "true",
        }
        with patch.dict(os.environ, env_patch, clear=False):
            with patch.object(auth_app, "get_directory", return_value=fake_dir), \
                 patch.object(auth_app, "_active_sheet_adapter", return_value=fake_adapter):
                resp = self.client.post(
                    "/api/auth/login",
                    json={"email": self.email, "password": self.legacy_pwd},
                )
                self.assertEqual(resp.status_code, 200)
                self.assertTrue(resp.get_json()["success"])
                fake_adapter.write_h_cell.assert_called_once()
                written_hash = fake_adapter.write_h_cell.call_args[0][1]
                self.assertTrue(written_hash.startswith("$2"))


if __name__ == "__main__":
    unittest.main()

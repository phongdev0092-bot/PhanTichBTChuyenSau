"""
Unit tests kiểm chứng thứ tự nạp .env và validate_required_env() ở cả chế độ Dev
và mô phỏng bản đóng gói (.exe với sys.frozen = True).
Chạy: python -m unittest tests/test_config_env_loading.py -v
"""
from __future__ import annotations

import io
import os
import sys
import tempfile
import unittest
from contextlib import redirect_stderr
from unittest.mock import patch

import config


class ConfigEnvLoadingTests(unittest.TestCase):
    def _write_temp_env(self, folder: str, lines: list[str]) -> str:
        path = os.path.join(folder, ".env")
        with open(path, "w", encoding="utf-8") as f:
            f.write("\n".join(lines) + "\n")
        return path

    def test_01_dev_mode_loads_env_from_app_dir_and_passes_validation(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            dummy_db = "postgresql://" + "testuser" + ":" + "testpass" + "@localhost:5432/postgres"
            self._write_temp_env(
                tmpdir,
                [
                    "AUTH_SECRET_KEY=dummy-auth-secret-at-least-32-bytes-long",
                    f"DEFAULT_DB_URL={dummy_db}",
                    "SUPABASE_URL=https://example.supabase.co",
                    "SUPABASE_KEY=dummy_key",
                ],
            )
            clean_env = {
                k: v
                for k, v in os.environ.items()
                if k not in config.REQUIRED_STARTUP_ENV_VARS
            }
            with patch.dict(os.environ, clean_env, clear=True), \
                 patch.object(config, "get_app_dir", return_value=tmpdir):
                config._load_dotenv_once()
                self.assertEqual(config.find_missing_required_env(), [])
                config.validate_required_env()

    def test_02_frozen_exe_mode_loads_env_next_to_executable(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            fake_exe = os.path.join(tmpdir, "MYBAE_AUTO.exe")
            dummy_db = "postgresql://" + "testuser" + ":" + "testpass" + "@localhost:5432/postgres"
            self._write_temp_env(
                tmpdir,
                [
                    "AUTH_SECRET_KEY=dummy-auth-secret-at-least-32-bytes-long",
                    f"DEFAULT_DB_URL={dummy_db}",
                    "SUPABASE_URL=https://example.supabase.co",
                    "SUPABASE_KEY=dummy_key",
                ],
            )
            clean_env = {
                k: v
                for k, v in os.environ.items()
                if k not in config.REQUIRED_STARTUP_ENV_VARS
            }
            with patch.dict(os.environ, clean_env, clear=True), \
                 patch.object(sys, "frozen", True, create=True), \
                 patch.object(sys, "executable", fake_exe):
                self.assertEqual(config.get_app_dir(), os.path.abspath(tmpdir))
                config._load_dotenv_once()
                self.assertEqual(config.find_missing_required_env(), [])
                config.validate_required_env()

    def test_03_missing_env_prints_exact_missing_var_names_and_exits_1(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            clean_env = {
                k: v
                for k, v in os.environ.items()
                if k not in config.REQUIRED_STARTUP_ENV_VARS
            }
            buf = io.StringIO()
            with patch.dict(os.environ, clean_env, clear=True), \
                 patch.object(config, "get_app_dir", return_value=tmpdir), \
                 redirect_stderr(buf):
                with self.assertRaises(SystemExit) as ctx:
                    config.validate_required_env()
                self.assertEqual(ctx.exception.code, 1)

            err_text = buf.getvalue()
            for var_name in config.REQUIRED_STARTUP_ENV_VARS:
                self.assertIn(var_name, err_text)


if __name__ == "__main__":
    unittest.main()

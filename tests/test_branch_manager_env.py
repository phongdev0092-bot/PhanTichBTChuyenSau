"""
Unit tests cho modules/branch_manager.py:
1. Khởi động / đọc branch info bình thường khi branch_tables.json chưa tồn tại.
2. Entry có db_url_env lạ (ví dụ AUTH_SECRET_KEY) bị bỏ qua, ghi log cảnh báo và dùng mặc định theo is_sg01.
3. Entry cũ còn trường db_url bị bỏ qua (không đọc, không ghi lại khi lưu).
Chạy: python -m unittest tests/test_branch_manager_env.py -v
"""
from __future__ import annotations

import json
import os
import tempfile
import unittest
from unittest.mock import patch

from modules import branch_manager


class BranchManagerEnvWhitelistTests(unittest.TestCase):
    def test_01_works_when_branch_tables_file_missing(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            missing_file = os.path.join(tmpdir, "branch_tables.json")
            env = {
                "DEFAULT_DB_URL": "sqlite:///default-test",
                "OTHER_UNIT_DB_URL": "sqlite:///other-test",
            }
            with patch.dict(os.environ, env, clear=False), \
                 patch.object(branch_manager, "BRANCH_TABLES_FILE", missing_file):
                self.assertEqual(branch_manager.load_branch_table_map(), {})
                sg01 = branch_manager.get_branch_bt_info("SG01")
                self.assertEqual(sg01["db_url_env"], "DEFAULT_DB_URL")
                self.assertEqual(sg01["db_url"], "sqlite:///default-test")
                sg8 = branch_manager.get_branch_bt_info("SG8")
                self.assertEqual(sg8["db_url_env"], "OTHER_UNIT_DB_URL")
                self.assertEqual(sg8["db_url"], "sqlite:///other-test")

    def test_02_disallowed_db_url_env_is_ignored_and_logged(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            bt_file = os.path.join(tmpdir, "branch_tables.json")
            with open(bt_file, "w", encoding="utf-8") as f:
                json.dump(
                    {
                        "SG8": {
                            "table_name": "bt_sg8",
                            "db_url_env": "AUTH_SECRET_KEY",
                            "is_sg01": False,
                        }
                    },
                    f,
                )
            env = {
                "AUTH_SECRET_KEY": "super-secret-must-never-be-read-as-db-url",
                "OTHER_UNIT_DB_URL": "sqlite:///safe-other-db",
            }
            with patch.dict(os.environ, env, clear=False), \
                 patch.object(branch_manager, "BRANCH_TABLES_FILE", bt_file), \
                 patch.object(branch_manager.log, "warning") as mock_warn:
                info = branch_manager.get_branch_bt_info("SG8")
                self.assertEqual(info["db_url_env"], "OTHER_UNIT_DB_URL")
                self.assertEqual(info["db_url"], "sqlite:///safe-other-db")
                self.assertNotEqual(info["db_url"], env["AUTH_SECRET_KEY"])
                mock_warn.assert_called_once()

    def test_03_legacy_db_url_field_is_ignored_and_stripped_on_save(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            bt_file = os.path.join(tmpdir, "branch_tables.json")
            legacy_url = "sqlite://" + "/legacy-inline-url"
            with open(bt_file, "w", encoding="utf-8") as f:
                json.dump(
                    {
                        "SG8": {
                            "table_name": "bt_sg8",
                            "db_url": legacy_url,
                            "is_sg01": False,
                        }
                    },
                    f,
                )
            env = {"OTHER_UNIT_DB_URL": "sqlite:///env-other-db"}
            with patch.dict(os.environ, env, clear=False), \
                 patch.object(branch_manager, "BRANCH_TABLES_FILE", bt_file):
                info = branch_manager.get_branch_bt_info("SG8")
                self.assertEqual(info["db_url"], "sqlite:///env-other-db")
                self.assertNotEqual(info["db_url"], legacy_url)

                # Khi lưu lại, trường db_url cũ bị loại bỏ hoàn toàn
                mapping = branch_manager.load_branch_table_map()
                branch_manager.save_branch_table_map(mapping)
                with open(bt_file, "r", encoding="utf-8") as f:
                    saved = json.load(f)
                self.assertNotIn("db_url", saved["SG8"])


if __name__ == "__main__":
    unittest.main()

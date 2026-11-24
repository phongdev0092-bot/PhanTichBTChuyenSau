"""
Unit tests cho Màn Công việc — Nhóm (4): OSP (chỉ Admin).
Kiểm tra:
1. User thường bị chặn 403 kể cả dry_run=True hay dry_run=False.
2. Admin bị chặn 400 nếu SHD hoặc ospActionType không thuộc danh sách gốc
   ("Điều chuyển OSP", "Khởi tạo OSP", "Hủy OSP").
3. Admin gửi hợp lệ ở cả chế độ thử và thật (không gọi GAS), ghi nhận note tối đa 300 ký tự,
   và chặn gửi trùng cùng (email, OSP:<action>, shd) trong 10 giây (429 + Retry-After).
Chạy: python -m unittest tests/test_mobile_app_tasks_group4.py -v
"""
from __future__ import annotations

import unittest
from unittest.mock import patch

from flask import Flask

import config
import modules.mobile_app_api as mobile_api
from modules.mobile_app_api import mobile_app_bp

SAME_ORIGIN = {"Origin": "http://localhost"}


class MobileAppTasksGroup4OspTests(unittest.TestCase):
    def setUp(self) -> None:
        self.app = Flask(__name__)
        self.app.secret_key = "test-secret"
        self.app.register_blueprint(mobile_app_bp)
        self.client = self.app.test_client()
        self.regular_user = {"email": "ktv04@fpt.net", "name": "KTV 04", "branch": "SG01", "role": "User"}
        self.admin_user = {"email": "admin04@fpt.net", "name": "Admin 04", "branch": "SG01", "role": "Admin"}
        self._orig_dry = config.MOBILE_APP_DRY_RUN
        self._orig_live_tasks = config.MOBILE_APP_LIVE_TASKS
        config.MOBILE_APP_DRY_RUN = False
        config.MOBILE_APP_LIVE_TASKS = config.parse_mobile_app_live_tasks(config.DEFAULT_MOBILE_APP_LIVE_TASKS)
        with mobile_api._dedup_lock:
            mobile_api._recent_task_submits.clear()

    def tearDown(self) -> None:
        config.MOBILE_APP_DRY_RUN = self._orig_dry
        config.MOBILE_APP_LIVE_TASKS = self._orig_live_tasks

    def test_01_non_admin_is_strictly_blocked_403(self) -> None:
        with patch("modules.mobile_app_api._verify_current_session", return_value=(self.regular_user, self.regular_user["email"])):
            for dry_flag in (True, False):
                r = self.client.post(
                    "/api/task/mobile-app/tasks/submit",
                    json={
                        "taskType": "OSP",
                        "shd": "SGH900001",
                        "ospActionType": "Điều chuyển OSP",
                        "dry_run": dry_flag,
                    },
                    headers=SAME_ORIGIN,
                )
                self.assertEqual(r.status_code, 403)
                self.assertIn("Admin", r.get_json()["msg"])

    def test_02_admin_validation_dedup_and_meta_options(self) -> None:
        with patch("modules.mobile_app_api._verify_current_session", return_value=(self.admin_user, self.admin_user["email"])), \
             patch("modules.mobile_app_api._post_gas") as mock_gas:
            # /meta khớp đúng 3 thao tác OSP gốc của HomeScreen.tsx
            r_meta = self.client.get("/api/task/mobile-app/meta")
            self.assertEqual(r_meta.status_code, 200)
            meta = r_meta.get_json()
            self.assertEqual(
                meta["options"]["ospActions"],
                ["Điều chuyển OSP", "Khởi tạo OSP", "Hủy OSP"],
            )
            self.assertEqual(
                meta["live_tasks"],
                ["BYPASS", "CLEAR", "MANUAL", "MYBAE", "RECALL_PORT", "RESETMAC", "SPAM"],
            )
            self.assertFalse(meta["group2_dry_run_only"])
            self.assertFalse(meta["group3_dry_run_only"])

            # Mặc định OSP nằm ngoài MOBILE_APP_LIVE_TASKS -> kể cả Admin gửi dry_run=False vẫn bị ép Dry-run!
            r_locked = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                json={
                    "taskType": "OSP",
                    "shd": "SGH900099",
                    "ospActionType": "Điều chuyển OSP",
                    "dry_run": False,
                },
                headers=SAME_ORIGIN,
            )
            self.assertEqual(r_locked.status_code, 200)
            self.assertTrue(r_locked.get_json()["dry_run"])
            self.assertTrue(r_locked.get_json()["id"].startswith("DRY-OSP-"))

            # Khi thêm OSP vào MOBILE_APP_LIVE_TASKS -> cho phép Admin chạy chế độ thật
            config.MOBILE_APP_LIVE_TASKS = frozenset({"BYPASS", "CLEAR", "MYBAE", "OSP"})

            # SHD không hợp lệ -> 400
            r_bad_shd = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                json={"taskType": "OSP", "shd": "AB", "ospActionType": "Khởi tạo OSP"},
                headers=SAME_ORIGIN,
            )
            self.assertEqual(r_bad_shd.status_code, 400)

            # Thao tác ngoài danh sách trắng -> 400
            r_bad_op = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                json={"taskType": "OSP", "shd": "SGH900002", "ospActionType": "Xóa tủ OSP"},
                headers=SAME_ORIGIN,
            )
            self.assertEqual(r_bad_op.status_code, 400)

            # Admin gửi hợp lệ (live) -> 200, không gọi GAS, cắt note tối đa 300 ký tự
            long_note = "A" * 350
            r_ok = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                json={
                    "taskType": "OSP",
                    "shd": "sgh900002",
                    "ospActionType": "Điều chuyển OSP",
                    "note": long_note,
                    "dry_run": False,
                },
                headers=SAME_ORIGIN,
            )
            self.assertEqual(r_ok.status_code, 200)
            d = r_ok.get_json()
            self.assertTrue(d["ok"])
            self.assertFalse(d["dry_run"])
            self.assertFalse(d["pending"])
            self.assertEqual(d["taskName"], "OSP (Điều chuyển OSP)")
            self.assertEqual(d["shd"], "SGH900002")
            self.assertEqual(d["status"], "Đã duyệt (Admin)")
            self.assertEqual(len(d["note"]), 300)
            self.assertTrue(d["id"].startswith("OSP-"))

            # Gửi trùng cùng thao tác & SHD trong 10s -> 429
            r_dup = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                json={
                    "taskType": "OSP",
                    "shd": "SGH900002",
                    "ospActionType": "Điều chuyển OSP",
                    "dry_run": False,
                },
                headers=SAME_ORIGIN,
            )
            self.assertEqual(r_dup.status_code, 429)
            self.assertTrue(r_dup.get_json()["duplicate"])
            self.assertIn("Retry-After", r_dup.headers)

            # Đổi thao tác khác trên cùng SHD -> cho phép
            r_other_op = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                json={
                    "taskType": "OSP",
                    "shd": "SGH900002",
                    "ospActionType": "Hủy OSP",
                    "dry_run": False,
                },
                headers=SAME_ORIGIN,
            )
            self.assertEqual(r_other_op.status_code, 200)
            mock_gas.assert_not_called()


if __name__ == "__main__":
    unittest.main()

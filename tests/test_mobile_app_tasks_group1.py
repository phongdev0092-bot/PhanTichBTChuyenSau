"""
Unit tests cho Màn Công việc — Nhóm (1): BYPASS, CLEAR, MYBAE
Kiểm chứng cả chế độ dry-run, chế độ gửi thật (mock GAS đúng định dạng Code.gs),
và validate đầu vào (SHD, nguyên nhân, định dạng & dung lượng ảnh base64).
Chạy: python -m unittest tests/test_mobile_app_tasks_group1.py -v
"""
from __future__ import annotations

import time
import unittest
from unittest.mock import patch

from flask import Flask

import config
import modules.mobile_app_api as mobile_api
from modules.mobile_app_api import mobile_app_bp

SAME_ORIGIN = {"Origin": "http://localhost"}
FAKE_JPEG = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAA=="
FAKE_PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="


class MobileAppTasksGroup1Tests(unittest.TestCase):
    def setUp(self) -> None:
        self.app = Flask(__name__)
        self.app.secret_key = "test-secret"
        self.app.register_blueprint(mobile_app_bp)
        self.client = self.app.test_client()
        self.user = {"email": "ktv01@fpt.net", "name": "KTV 01", "branch": "SG01", "role": "User"}
        self._orig_dry = config.MOBILE_APP_DRY_RUN
        self._orig_url = config.MOBILE_APP_GAS_URL
        self._orig_max_img = config.MOBILE_APP_MAX_IMAGE_CHARS
        config.MOBILE_APP_DRY_RUN = False
        config.MOBILE_APP_GAS_URL = "https://script.google.com/macros/s/fake-test/exec"
        with mobile_api._dedup_lock:
            mobile_api._recent_task_submits.clear()

    def tearDown(self) -> None:
        config.MOBILE_APP_DRY_RUN = self._orig_dry
        config.MOBILE_APP_GAS_URL = self._orig_url
        config.MOBILE_APP_MAX_IMAGE_CHARS = self._orig_max_img

    # ── BYPASS ───────────────────────────────────────────────────────────────
    def test_01_bypass_dry_run_and_live_mock_gas(self) -> None:
        with patch("modules.mobile_app_api._verify_current_session", return_value=(self.user, self.user["email"])):
            # Dry-run
            with patch("modules.mobile_app_api._post_gas") as mock_gas:
                r = self.client.post(
                    "/api/task/mobile-app/tasks/submit",
                    json={
                        "taskType": "BYPASS",
                        "shd": "sgh123456",
                        "cause2": "Kh di day am tuong",
                        "dry_run": True,
                    },
                    headers=SAME_ORIGIN,
                )
                self.assertEqual(r.status_code, 200)
                d = r.get_json()
                self.assertTrue(d["ok"])
                self.assertTrue(d["dry_run"])
                self.assertTrue(d["id"].startswith("DRY-"))
                self.assertEqual(
                    d["preview"],
                    {
                        "action": "bypassSubmit",
                        "email": "ktv01@fpt.net",
                        "shd": "SGH123456",
                        "cause2": "Kh di day am tuong",
                    },
                )
                mock_gas.assert_not_called()

            # Live (mock GAS)
            with patch(
                "modules.mobile_app_api._post_gas",
                return_value={"ok": True, "id": "501", "status": "Chưa cập nhật"},
            ) as mock_gas:
                r = self.client.post(
                    "/api/task/mobile-app/tasks/submit",
                    json={
                        "taskType": "BYPASS",
                        "shd": "sgh123456",
                        "cause2": "Ha tang doi tac",
                        "email": "spoofed@fpt.net",
                        "dry_run": False,
                    },
                    headers=SAME_ORIGIN,
                )
                self.assertEqual(r.status_code, 200)
                d = r.get_json()
                self.assertTrue(d["ok"])
                self.assertFalse(d["dry_run"])
                self.assertEqual(d["id"], "501")
                mock_gas.assert_called_once_with(
                    {
                        "token": "",
                        "email": "ktv01@fpt.net",
                        "action": "bypassSubmit",
                        "shd": "SGH123456",
                        "cause2": "Ha tang doi tac",
                    }
                )

    # ── CLEAR ────────────────────────────────────────────────────────────────
    def test_02_clear_dry_run_and_live_mock_gas(self) -> None:
        with patch("modules.mobile_app_api._verify_current_session", return_value=(self.user, self.user["email"])):
            # Dry-run
            with patch("modules.mobile_app_api._post_gas") as mock_gas:
                r = self.client.post(
                    "/api/task/mobile-app/tasks/submit",
                    json={
                        "taskType": "CLEAR",
                        "shd": "SGAAC5785",
                        "cause1": "Tạo nhầm hợp đồng",
                        "dry_run": True,
                    },
                    headers=SAME_ORIGIN,
                )
                self.assertEqual(r.status_code, 200)
                d = r.get_json()
                self.assertTrue(d["dry_run"])
                self.assertEqual(d["preview"]["action"], "clearSubmit")
                self.assertEqual(d["preview"]["cause1"], "Tạo nhầm hợp đồng")
                mock_gas.assert_not_called()

            # Live (mock GAS)
            with patch(
                "modules.mobile_app_api._post_gas",
                return_value={"ok": True, "id": "602", "status": "Chưa xử lý"},
            ) as mock_gas:
                r = self.client.post(
                    "/api/task/mobile-app/tasks/submit",
                    json={
                        "taskType": "CLEAR",
                        "shd": "SGAAC5785",
                        "cause1": "KH không có nhu cầu bảo trì",
                        "dry_run": False,
                    },
                    headers=SAME_ORIGIN,
                )
                self.assertEqual(r.status_code, 200)
                self.assertEqual(r.get_json()["id"], "602")
                mock_gas.assert_called_once_with(
                    {
                        "token": "",
                        "email": "ktv01@fpt.net",
                        "action": "clearSubmit",
                        "shd": "SGAAC5785",
                        "cause1": "KH không có nhu cầu bảo trì",
                    }
                )

    # ── MYBAE ────────────────────────────────────────────────────────────────
    def test_03_mybae_dry_run_and_live_mock_gas(self) -> None:
        with patch("modules.mobile_app_api._verify_current_session", return_value=(self.user, self.user["email"])):
            # Dry-run
            with patch("modules.mobile_app_api._post_gas") as mock_gas:
                r = self.client.post(
                    "/api/task/mobile-app/tasks/submit",
                    json={
                        "taskType": "MYBAE",
                        "shd": "SGH889900",
                        "cause1": "Không đăng nhập được MobiX",
                        "image": FAKE_PNG,
                        "dry_run": True,
                    },
                    headers=SAME_ORIGIN,
                )
                self.assertEqual(r.status_code, 200)
                d = r.get_json()
                self.assertTrue(d["dry_run"])
                self.assertEqual(d["preview"]["action"], "myBaeSubmit")
                self.assertEqual(d["preview"]["image"], "<base64_image>")
                mock_gas.assert_not_called()

            # Live (mock GAS)
            with patch(
                "modules.mobile_app_api._post_gas",
                return_value={"ok": True, "id": "703", "status": "Chưa cập nhật"},
            ) as mock_gas:
                r = self.client.post(
                    "/api/task/mobile-app/tasks/submit",
                    json={
                        "taskType": "MYBAE",
                        "shd": "SGH889900",
                        "cause1": "Không kết nối được wifi khách hàng",
                        "image": FAKE_JPEG,
                        "dry_run": False,
                    },
                    headers=SAME_ORIGIN,
                )
                self.assertEqual(r.status_code, 200)
                self.assertEqual(r.get_json()["id"], "703")
                mock_gas.assert_called_once_with(
                    {
                        "token": "",
                        "email": "ktv01@fpt.net",
                        "action": "myBaeSubmit",
                        "shd": "SGH889900",
                        "cause1": "Không kết nối được wifi khách hàng",
                        "image": FAKE_JPEG,
                    }
                )

    # ── VALIDATION ───────────────────────────────────────────────────────────
    def test_04_group1_validation_rejects_bad_shd_cause_and_image(self) -> None:
        with patch("modules.mobile_app_api._verify_current_session", return_value=(self.user, self.user["email"])), \
             patch("modules.mobile_app_api._post_gas") as mock_gas:
            # SHD quá ngắn (<4 ký tự theo regex Code.gs)
            r1 = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                json={"taskType": "BYPASS", "shd": "SG1", "cause2": "Kh di day am tuong", "dry_run": True},
                headers=SAME_ORIGIN,
            )
            self.assertEqual(r1.status_code, 400)

            # Nguyên nhân sai danh mục
            r2 = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                json={"taskType": "CLEAR", "shd": "SGH123456", "cause1": "Ly do la", "dry_run": True},
                headers=SAME_ORIGIN,
            )
            self.assertEqual(r2.status_code, 400)

            # MYBAE ảnh webp (Code.gs chỉ nhận jpeg|png)
            r3 = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                json={
                    "taskType": "MYBAE",
                    "shd": "SGH123456",
                    "cause1": "Không đăng nhập được MobiX",
                    "image": "data:image/webp;base64,UklGRh4AAABXRUJQVlA4",
                    "dry_run": True,
                },
                headers=SAME_ORIGIN,
            )
            self.assertEqual(r3.status_code, 400)

            # MYBAE ảnh vượt quá giới hạn ký tự
            config.MOBILE_APP_MAX_IMAGE_CHARS = 100
            r4 = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                json={
                    "taskType": "MYBAE",
                    "shd": "SGH123456",
                    "cause1": "Không đăng nhập được MobiX",
                    "image": "data:image/jpeg;base64," + ("A" * 150),
                    "dry_run": True,
                },
                headers=SAME_ORIGIN,
            )
            self.assertEqual(r4.status_code, 400)
            mock_gas.assert_not_called()

    # ── CHỐNG GỬI TRÙNG TRONG 10 GIÂY ────────────────────────────────────────
    def test_05_duplicate_submit_within_10s_blocked_429_and_resumed_forwarded(self) -> None:
        with patch("modules.mobile_app_api._verify_current_session", return_value=(self.user, self.user["email"])):
            with patch(
                "modules.mobile_app_api._post_gas",
                return_value={"ok": True, "id": "801", "resumed": True, "status": "Chưa cập nhật"},
            ) as mock_gas:
                # Lần 1 thành công (và truyền cờ resumed=True từ GAS)
                r1 = self.client.post(
                    "/api/task/mobile-app/tasks/submit",
                    json={
                        "taskType": "BYPASS",
                        "shd": "SGH555666",
                        "cause2": "Kh di day am tuong",
                        "dry_run": False,
                    },
                    headers=SAME_ORIGIN,
                )
                self.assertEqual(r1.status_code, 200)
                self.assertTrue(r1.get_json()["resumed"])
                self.assertEqual(
                    r1.get_json()["msg"],
                    "Hợp đồng đã có yêu cầu #801 đang chờ xử lý (không tạo thêm)",
                )

                # Lần 2 ngay lập tức cùng email + tác vụ + SHD -> 429 "Yêu cầu vừa được gửi", không gọi GAS
                r2 = self.client.post(
                    "/api/task/mobile-app/tasks/submit",
                    json={
                        "taskType": "BYPASS",
                        "shd": "SGH555666",
                        "cause2": "Kh di day am tuong",
                        "dry_run": False,
                    },
                    headers=SAME_ORIGIN,
                )
                self.assertEqual(r2.status_code, 429)
                self.assertIn("Yêu cầu vừa được gửi", r2.get_json()["msg"])
                self.assertIn("Retry-After", r2.headers)
                self.assertEqual(mock_gas.call_count, 1)

                # SHD khác vẫn gửi được ngay
                r_other = self.client.post(
                    "/api/task/mobile-app/tasks/submit",
                    json={
                        "taskType": "BYPASS",
                        "shd": "SGH777888",
                        "cause2": "Kh di day am tuong",
                        "dry_run": False,
                    },
                    headers=SAME_ORIGIN,
                )
                self.assertEqual(r_other.status_code, 200)
                self.assertEqual(mock_gas.call_count, 2)

            # Nếu GAS từ chối do email khác đã gửi SHD -> trả 400 giữ nguyên thông báo gốc của GAS + nhả dedup
            with patch(
                "modules.mobile_app_api._post_gas",
                return_value={"ok": False, "msg": "SHD SGH999111 đã được gửi và đang chờ xử lý."},
            ):
                r_fail = self.client.post(
                    "/api/task/mobile-app/tasks/submit",
                    json={
                        "taskType": "CLEAR",
                        "shd": "SGH999111",
                        "cause1": "Tạo nhầm hợp đồng",
                        "dry_run": False,
                    },
                    headers=SAME_ORIGIN,
                )
                self.assertEqual(r_fail.status_code, 400)
                self.assertEqual(
                    r_fail.get_json()["msg"],
                    "SHD SGH999111 đã được gửi và đang chờ xử lý.",
                )

            # Nếu GAS trả expired:true (token/phiên bị từ chối) -> trả 502 giữ nguyên thông báo gốc của GAS
            with patch(
                "modules.mobile_app_api._post_gas",
                return_value={"ok": False, "expired": True, "msg": "Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại."},
            ):
                r_exp = self.client.post(
                    "/api/task/mobile-app/tasks/submit",
                    json={
                        "taskType": "CLEAR",
                        "shd": "SGH999111",
                        "cause1": "Tạo nhầm hợp đồng",
                        "dry_run": False,
                    },
                    headers=SAME_ORIGIN,
                )
                self.assertEqual(r_exp.status_code, 502)
                self.assertTrue(r_exp.get_json()["expired"])
                self.assertIn("hết hạn", r_exp.get_json()["msg"])

            with patch(
                "modules.mobile_app_api._post_gas",
                return_value={"ok": True, "id": "809", "status": "Chưa xử lý"},
            ):
                r_retry = self.client.post(
                    "/api/task/mobile-app/tasks/submit",
                    json={
                        "taskType": "CLEAR",
                        "shd": "SGH999111",
                        "cause1": "Tạo nhầm hợp đồng",
                        "dry_run": False,
                    },
                    headers=SAME_ORIGIN,
                )
                self.assertEqual(r_retry.status_code, 200)


if __name__ == "__main__":
    unittest.main()

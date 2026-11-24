"""
Unit tests cho Màn Công việc — Nhóm (2):
1. Phân Công Tay (MANUAL): batch tối đa 30, chống gửi trùng theo từng dòng,
   báo rõ từng dòng thành công/thất bại, chỉ nhả khóa dedup cho dòng lỗi.
2. Tối Ưu Kênh Truyền (SPAM): Pool Ưu Tiên, Bypass IPNAT, Deactive IP 0.0.0.0,
   kiểm tra nguyên nhân khác KHÔNG DẤU, chống gửi trùng theo (targetType, SHD).
3. Khóa mặc định GROUP2_DRY_RUN_ONLY=True: client gửi dry_run=False vẫn bị ép Dry-run,
   KHÔNG gọi GAS thật.
Chạy: python -m unittest tests/test_mobile_app_tasks_group2.py -v
"""
from __future__ import annotations

import unittest
from unittest.mock import patch

from flask import Flask

import config
import modules.mobile_app_api as mobile_api
from modules.mobile_app_api import mobile_app_bp

SAME_ORIGIN = {"Origin": "http://localhost"}


class MobileAppTasksGroup2Tests(unittest.TestCase):
    def setUp(self) -> None:
        self.app = Flask(__name__)
        self.app.secret_key = "test-secret"
        self.app.register_blueprint(mobile_app_bp)
        self.client = self.app.test_client()
        self.user = {"email": "ktv02@fpt.net", "name": "KTV 02", "branch": "SG01", "role": "User"}
        self._orig_dry = config.MOBILE_APP_DRY_RUN
        self._orig_url = config.MOBILE_APP_GAS_URL
        self._orig_live_tasks = config.MOBILE_APP_LIVE_TASKS
        config.MOBILE_APP_DRY_RUN = False
        config.MOBILE_APP_LIVE_TASKS = config.parse_mobile_app_live_tasks(config.DEFAULT_MOBILE_APP_LIVE_TASKS)
        config.MOBILE_APP_GAS_URL = "https://script.google.com/macros/s/fake-test/exec"
        with mobile_api._dedup_lock:
            mobile_api._recent_task_submits.clear()

    def tearDown(self) -> None:
        config.MOBILE_APP_DRY_RUN = self._orig_dry
        config.MOBILE_APP_GAS_URL = self._orig_url
        config.MOBILE_APP_LIVE_TASKS = self._orig_live_tasks

    def test_01_group2_live_by_default_and_locked_when_restricted_via_env(self) -> None:
        # Mặc định MOBILE_APP_LIVE_TASKS đã bật đầy đủ 7 tác vụ kết nối GAS (gồm MANUAL, SPAM)
        self.assertIn("MANUAL", config.MOBILE_APP_LIVE_TASKS)
        self.assertIn("SPAM", config.MOBILE_APP_LIVE_TASKS)

        with patch("modules.mobile_app_api._verify_current_session", return_value=(self.user, self.user["email"])):
            r_meta = self.client.get("/api/task/mobile-app/meta")
            self.assertEqual(r_meta.status_code, 200)
            self.assertFalse(r_meta.get_json()["group2_dry_run_only"])

        # Khi thu hẹp MOBILE_APP_LIVE_TASKS qua .env (chỉ giữ Nhóm 1) -> Nhóm 2 bị server ép Dry-run, không gọi GAS!
        config.MOBILE_APP_LIVE_TASKS = frozenset({"BYPASS", "CLEAR", "MYBAE"})
        with patch("modules.mobile_app_api._verify_current_session", return_value=(self.user, self.user["email"])), \
             patch("modules.mobile_app_api._post_gas") as mock_gas:
            r_man = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                json={
                    "taskType": "MANUAL",
                    "dry_run": False,
                    "items": [
                        {
                            "shd": "SGH100001",
                            "type": "BẢO TRÌ",
                            "partner": "PN",
                            "block": "SG01-B1",
                            "staff": "ktv_a",
                        }
                    ],
                },
                headers=SAME_ORIGIN,
            )
            self.assertEqual(r_man.status_code, 200)
            self.assertTrue(r_man.get_json()["dry_run"])

            r_spam = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                json={
                    "taskType": "SPAM",
                    "targetType": "POOL",
                    "shd": "SGH100002",
                    "cause": "KH yeu cau",
                    "dry_run": False,
                },
                headers=SAME_ORIGIN,
            )
            self.assertEqual(r_spam.status_code, 200)
            self.assertTrue(r_spam.get_json()["dry_run"])
            mock_gas.assert_not_called()

    def test_02_manual_batch_max_30_partial_validation_and_per_row_dedup(self) -> None:
        with patch("modules.mobile_app_api._verify_current_session", return_value=(self.user, self.user["email"])):
            # > 30 dòng -> từ chối 400
            too_many = [
                {"shd": f"SGH2000{i:02d}", "type": "BẢO TRÌ", "partner": "PN", "block": "B1", "staff": "ktv"}
                for i in range(31)
            ]
            r_over = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                json={"taskType": "MANUAL", "items": too_many, "dry_run": True},
                headers=SAME_ORIGIN,
            )
            self.assertEqual(r_over.status_code, 400)

            # Batch gồm: 1 dòng hợp lệ, 1 dòng SHD lỗi, 1 dòng trùng trong batch, 1 dòng hợp lệ khác
            mixed_items = [
                {"shd": "SGH300001", "type": "TRIỂN KHAI", "partner": "PN", "block": "B1", "staff": "ktv1"},
                {"shd": "BAD", "type": "TRIỂN KHAI", "partner": "PN", "block": "B1", "staff": "ktv1"},
                {"shd": "SGH300001", "type": "TRIỂN KHAI", "partner": "PN", "block": "B1", "staff": "ktv1"},
                {"shd": "SGH300002", "type": "BẢO TRÌ", "partner": "PN", "block": "B2", "staff": "ktv2"},
            ]
            r_mix = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                json={"taskType": "MANUAL", "items": mixed_items, "dry_run": True},
                headers=SAME_ORIGIN,
            )
            self.assertEqual(r_mix.status_code, 200)
            d = r_mix.get_json()
            self.assertEqual(d["succeeded_count"], 2)
            self.assertEqual(d["failed_count"], 2)
            self.assertTrue(d["results"][0]["ok"])
            self.assertFalse(d["results"][1]["ok"])
            self.assertFalse(d["results"][2]["ok"])
            self.assertTrue(d["results"][3]["ok"])
            self.assertEqual(len(d["preview"]["items"]), 2)

            # Gửi lại ngay 1 dòng đã thành công (SGH300001|TRIỂN KHAI) + 1 dòng mới (SGH300003)
            # -> SGH300001 bị chặn dedup 10s, SGH300003 vẫn thành công!
            r_dedup = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                json={
                    "taskType": "MANUAL",
                    "items": [
                        {"shd": "SGH300001", "type": "TRIỂN KHAI", "partner": "PN", "block": "B1", "staff": "ktv1"},
                        {"shd": "SGH300003", "type": "TRIỂN KHAI", "partner": "PN", "block": "B1", "staff": "ktv1"},
                    ],
                    "dry_run": True,
                },
                headers=SAME_ORIGIN,
            )
            self.assertEqual(r_dedup.status_code, 200)
            d2 = r_dedup.get_json()
            self.assertEqual(d2["succeeded_count"], 1)
            self.assertEqual(d2["failed_count"], 1)
            self.assertFalse(d2["results"][0]["ok"])
            self.assertTrue(d2["results"][0]["duplicate"])
            self.assertTrue(d2["results"][1]["ok"])

    def test_03_manual_batch_live_mock_gas_partial_failure_releases_only_failed_dedup(self) -> None:
        config.MOBILE_APP_LIVE_TASKS = frozenset({"BYPASS", "CLEAR", "MYBAE", "MANUAL"})
        with patch("modules.mobile_app_api._verify_current_session", return_value=(self.user, self.user["email"])):
            mock_resp = {
                "ok": True,
                "results": [
                    {"shd": "SGH400001", "ok": True, "id": "901", "status": "Chưa cập nhật"},
                    {"shd": "SGH400002", "ok": False, "msg": "Hợp đồng đã phân công trong 24h."},
                ],
            }
            with patch("modules.mobile_app_api._post_gas", return_value=mock_resp) as mock_gas:
                r = self.client.post(
                    "/api/task/mobile-app/tasks/submit",
                    json={
                        "taskType": "MANUAL",
                        "dry_run": False,
                        "items": [
                            {"shd": "SGH400001", "type": "BẢO TRÌ", "partner": "PN", "block": "B1", "staff": "ktv1"},
                            {"shd": "SGH400002", "type": "BẢO TRÌ", "partner": "PN", "block": "B1", "staff": "ktv1"},
                        ],
                    },
                    headers=SAME_ORIGIN,
                )
                self.assertEqual(r.status_code, 200)
                d = r.get_json()
                self.assertEqual(d["succeeded_count"], 1)
                self.assertEqual(d["failed_count"], 1)
                self.assertTrue(d["results"][0]["ok"])
                self.assertEqual(d["results"][0]["id"], "901")
                self.assertFalse(d["results"][1]["ok"])
                self.assertIn("24h", d["results"][1]["msg"])
                sent = mock_gas.call_args[0][0]
                self.assertEqual(sent["action"], "manualSubmit")
                self.assertEqual(sent["email"], "ktv02@fpt.net")
                self.assertEqual(len(sent["items"]), 2)

            # Kiểm tra khóa dedup: dòng thành công SGH400001 vẫn bị khóa 10s, dòng thất bại SGH400002 đã được nhả
            with mobile_api._dedup_lock:
                self.assertIn(("ktv02@fpt.net", "MANUAL", "SGH400001|BẢO TRÌ", "live"), mobile_api._recent_task_submits)
                self.assertNotIn(("ktv02@fpt.net", "MANUAL", "SGH400002|BẢO TRÌ", "live"), mobile_api._recent_task_submits)

    def test_04_spam_targets_diacritics_validation_and_live_mock_gas(self) -> None:
        config.MOBILE_APP_LIVE_TASKS = frozenset({"BYPASS", "CLEAR", "MYBAE", "SPAM"})
        with patch("modules.mobile_app_api._verify_current_session", return_value=(self.user, self.user["email"])):
            # Nguyên nhân Khác có dấu tiếng Việt -> từ chối 400 theo đúng quy định Code.gs
            r_bad = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                json={
                    "taskType": "SPAM",
                    "targetType": "POOL",
                    "shd": "SGH500001",
                    "cause": "Khác",
                    "other": "Khách hàng yêu cầu gấp",
                    "dry_run": True,
                },
                headers=SAME_ORIGIN,
            )
            self.assertEqual(r_bad.status_code, 400)
            self.assertIn("KHÔNG DẤU", r_bad.get_json()["msg"])

            # Kiểm tra đủ 3 loại target (POOL, BYPASS_IPNAT, DEACTIVE_IP) ở chế độ live mock GAS
            expected_targets = [
                ("POOL", "Spampool Ưu Tiên", 2070394876),
                ("BYPASS_IPNAT", "Bỏ IP NAT", 1907537423),
                ("DEACTIVE_IP", "Deactive IP 0.0.0.0", 2070394876),
            ]
            for target_id, sheet_task, gid in expected_targets:
                with patch(
                    "modules.mobile_app_api._post_gas",
                    return_value={"ok": True, "id": "777", "status": "Chưa cập nhật"},
                ) as mock_gas:
                    r_ok = self.client.post(
                        "/api/task/mobile-app/tasks/submit",
                        json={
                            "taskType": "SPAM",
                            "targetType": target_id,
                            "shd": "SGH500009",
                            "cause": "Khác",
                            "other": "KH choi game ping cao",
                            "dry_run": False,
                        },
                        headers=SAME_ORIGIN,
                    )
                    self.assertEqual(r_ok.status_code, 200)
                    mock_gas.assert_called_once_with(
                        {
                            "token": "",
                            "email": "ktv02@fpt.net",
                            "action": "spamSubmit",
                            "shd": "SGH500009",
                            "cause": "Khác: KH choi game ping cao",
                            "other": "KH choi game ping cao",
                            "taskName": sheet_task,
                            "targetType": target_id,
                            "gid": gid,
                        }
                    )


if __name__ == "__main__":
    unittest.main()

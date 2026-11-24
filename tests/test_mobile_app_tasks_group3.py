"""
Unit tests cho Màn Công việc — Nhóm (3):
1. Reset MAC (RESETMAC): validate SHD, khóa GROUP3_DRY_RUN_ONLY mặc định, chống gửi trùng 10s,
   gửi thật mock GAS đúng payload resetMacSubmit, giữ nguyên thông báo resumed/từ chối/expired.
2. Thu Hồi Port (RECALL_PORT): cả 2 chế độ SHD và TAP_DIEM + Port (1..16),
   validate chặt số Port, nguyên nhân Khác (cho phép tiếng Việt có dấu), chống gửi trùng 10s theo từng (Tập điểm, Port).
3. Tra Cứu 360 (SEARCH_360): validate loại (Hợp đồng / TSTC) và mã >= 3 ký tự,
   trả trạng thái minh bạch connected=False/isMock=True, không bịa dữ liệu Port giả, không gọi GAS.
4. Danh sách Tập Điểm (/tap-diem): lọc trùng và sắp xếp chuẩn từ CSV.
Chạy: python -m unittest tests/test_mobile_app_tasks_group3.py -v
"""
from __future__ import annotations

import unittest
from unittest.mock import patch

from flask import Flask

import config
import modules.mobile_app_api as mobile_api
from modules.mobile_app_api import mobile_app_bp

SAME_ORIGIN = {"Origin": "http://localhost"}


class MobileAppTasksGroup3Tests(unittest.TestCase):
    def setUp(self) -> None:
        self.app = Flask(__name__)
        self.app.secret_key = "test-secret"
        self.app.register_blueprint(mobile_app_bp)
        self.client = self.app.test_client()
        self.user = {"email": "ktv03@fpt.net", "name": "KTV 03", "branch": "SG01", "role": "User"}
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

    def test_01_group3_live_by_default_and_locked_when_restricted_via_env(self) -> None:
        # Mặc định MOBILE_APP_LIVE_TASKS đã bật đầy đủ 7 tác vụ kết nối GAS (gồm RESETMAC, RECALL_PORT)
        self.assertIn("RESETMAC", config.MOBILE_APP_LIVE_TASKS)
        self.assertIn("RECALL_PORT", config.MOBILE_APP_LIVE_TASKS)
        with patch("modules.mobile_app_api._verify_current_session", return_value=(self.user, self.user["email"])):
            r_meta_live = self.client.get("/api/task/mobile-app/meta")
            self.assertEqual(r_meta_live.status_code, 200)
            self.assertFalse(r_meta_live.get_json()["group3_dry_run_only"])

        # Khi thu hẹp MOBILE_APP_LIVE_TASKS qua .env (chỉ giữ Nhóm 1) -> Nhóm 3 bị server ép Dry-run, không gọi GAS!
        config.MOBILE_APP_LIVE_TASKS = frozenset({"BYPASS", "CLEAR", "MYBAE"})
        with patch("modules.mobile_app_api._verify_current_session", return_value=(self.user, self.user["email"])), \
             patch("modules.mobile_app_api._post_gas") as mock_gas:
            r_mac = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                json={"taskType": "RESETMAC", "shd": "SGH600001", "dry_run": False},
                headers=SAME_ORIGIN,
            )
            self.assertEqual(r_mac.status_code, 200)
            d_mac = r_mac.get_json()
            self.assertTrue(d_mac["dry_run"])
            self.assertEqual(d_mac["preview"]["action"], "resetMacSubmit")

            r_port = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                json={
                    "taskType": "RECALL_PORT",
                    "searchBy": "SHD",
                    "shd": "SGH600002",
                    "cause": "KH cũ dọn đi",
                    "dry_run": False,
                },
                headers=SAME_ORIGIN,
            )
            self.assertEqual(r_port.status_code, 200)
            d_port = r_port.get_json()
            self.assertTrue(d_port["dry_run"])
            self.assertEqual(d_port["preview"]["action"], "recallPortSubmit")
            mock_gas.assert_not_called()

            r_meta = self.client.get("/api/task/mobile-app/meta")
            self.assertEqual(r_meta.status_code, 200)
            self.assertTrue(r_meta.get_json()["group3_dry_run_only"])

    def test_02_reset_mac_validation_dedup_and_live_mock_gas(self) -> None:
        config.MOBILE_APP_LIVE_TASKS = frozenset({"BYPASS", "CLEAR", "MYBAE", "RESETMAC"})
        with patch("modules.mobile_app_api._verify_current_session", return_value=(self.user, self.user["email"])):
            # SHD không hợp lệ -> 400
            r_bad = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                json={"taskType": "RESETMAC", "shd": "AB", "dry_run": True},
                headers=SAME_ORIGIN,
            )
            self.assertEqual(r_bad.status_code, 400)

            # Live mock GAS khớp payload resetMacSubmit
            with patch(
                "modules.mobile_app_api._post_gas",
                return_value={"ok": True, "id": "45", "shd": "SGH700001"},
            ) as mock_gas:
                r_ok = self.client.post(
                    "/api/task/mobile-app/tasks/submit",
                    json={"taskType": "RESETMAC", "shd": "sgh700001", "dry_run": False},
                    headers=SAME_ORIGIN,
                )
                self.assertEqual(r_ok.status_code, 200)
                self.assertEqual(r_ok.get_json()["id"], "45")
                mock_gas.assert_called_once_with(
                    {
                        "token": "",
                        "email": "ktv03@fpt.net",
                        "action": "resetMacSubmit",
                        "shd": "SGH700001",
                    }
                )

            # Gửi trùng trong 10s -> 429
            r_dup = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                json={"taskType": "RESETMAC", "shd": "SGH700001", "dry_run": False},
                headers=SAME_ORIGIN,
            )
            self.assertEqual(r_dup.status_code, 429)
            self.assertTrue(r_dup.get_json()["duplicate"])

            # Phản hồi resumed=True hiển thị thông báo chuẩn
            with patch(
                "modules.mobile_app_api._post_gas",
                return_value={"ok": True, "resumed": True, "id": "88", "shd": "SGH700002"},
            ):
                r_res = self.client.post(
                    "/api/task/mobile-app/tasks/submit",
                    json={"taskType": "RESETMAC", "shd": "SGH700002", "dry_run": False},
                    headers=SAME_ORIGIN,
                )
                self.assertEqual(r_res.status_code, 200)
                d_res = r_res.get_json()
                self.assertTrue(d_res["resumed"])
                self.assertIn("#88", d_res["msg"])
                self.assertIn("không tạo thêm", d_res["msg"])

    def test_03_recall_port_shd_and_tap_diem_validation_and_live_mock_gas(self) -> None:
        config.MOBILE_APP_LIVE_TASKS = frozenset({"BYPASS", "CLEAR", "MYBAE", "RECALL_PORT"})
        with patch("modules.mobile_app_api._verify_current_session", return_value=(self.user, self.user["email"])):
            # Sai port (0, 17, abc, bool) -> 400
            for bad_port in (0, 17, "abc", True, ""):
                r_bp = self.client.post(
                    "/api/task/mobile-app/tasks/submit",
                    json={
                        "taskType": "RECALL_PORT",
                        "searchBy": "TAP_DIEM",
                        "tapDiem": "SG01-TD01",
                        "port": bad_port,
                        "cause": "KH cũ dọn đi",
                        "dry_run": True,
                    },
                    headers=SAME_ORIGIN,
                )
                self.assertEqual(r_bp.status_code, 400, f"port={bad_port!r} phải bị chặn")

            # Nguyên nhân Khác rỗng -> 400
            r_no_other = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                json={
                    "taskType": "RECALL_PORT",
                    "searchBy": "SHD",
                    "shd": "SGH800001",
                    "cause": "Khác",
                    "other": "   ",
                    "dry_run": True,
                },
                headers=SAME_ORIGIN,
            )
            self.assertEqual(r_no_other.status_code, 400)

            # Live mock GAS chế độ SHD + Khác có dấu tiếng Việt (Code.gs cho phép có dấu)
            with patch(
                "modules.mobile_app_api._post_gas",
                return_value={"ok": True, "id": "501", "shd": "SGH800001"},
            ) as mock_gas:
                r_shd = self.client.post(
                    "/api/task/mobile-app/tasks/submit",
                    json={
                        "taskType": "RECALL_PORT",
                        "searchBy": "SHD",
                        "shd": "sgh800001",
                        "cause": "Khác",
                        "other": "Khách hàng chuyển nhà sang quận khác",
                        "dry_run": False,
                    },
                    headers=SAME_ORIGIN,
                )
                self.assertEqual(r_shd.status_code, 200)
                mock_gas.assert_called_once_with(
                    {
                        "token": "",
                        "email": "ktv03@fpt.net",
                        "action": "recallPortSubmit",
                        "searchBy": "SHD",
                        "shd": "SGH800001",
                        "tapDiem": "",
                        "port": "",
                        "cause": "Khác: Khách hàng chuyển nhà sang quận khác",
                        "other": "Khách hàng chuyển nhà sang quận khác",
                    }
                )

            # Live mock GAS chế độ TAP_DIEM + Port 12
            with patch(
                "modules.mobile_app_api._post_gas",
                return_value={"ok": True, "id": "502", "shd": "TD-SG01-A [Port 12]"},
            ) as mock_gas:
                r_td = self.client.post(
                    "/api/task/mobile-app/tasks/submit",
                    json={
                        "taskType": "RECALL_PORT",
                        "searchBy": "TAP_DIEM",
                        "tapDiem": " td-sg01-a ",
                        "port": 12,
                        "cause": "HD cũ đã hủy",
                        "dry_run": False,
                    },
                    headers=SAME_ORIGIN,
                )
                self.assertEqual(r_td.status_code, 200)
                mock_gas.assert_called_once_with(
                    {
                        "token": "",
                        "email": "ktv03@fpt.net",
                        "action": "recallPortSubmit",
                        "searchBy": "TAP_DIEM",
                        "shd": "",
                        "tapDiem": "TD-SG01-A",
                        "port": 12,
                        "cause": "HD cũ đã hủy",
                        "other": "",
                    }
                )

            # Gửi lại đúng (TD-SG01-A, Port 12) trong 10s -> 429; đổi sang Port 13 -> cho phép!
            r_dup = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                json={
                    "taskType": "RECALL_PORT",
                    "searchBy": "TAP_DIEM",
                    "tapDiem": "TD-SG01-A",
                    "port": 12,
                    "cause": "HD cũ đã hủy",
                    "dry_run": False,
                },
                headers=SAME_ORIGIN,
            )
            self.assertEqual(r_dup.status_code, 429)

            with patch(
                "modules.mobile_app_api._post_gas",
                return_value={"ok": True, "id": "503", "shd": "TD-SG01-A [Port 13]"},
            ):
                r_p13 = self.client.post(
                    "/api/task/mobile-app/tasks/submit",
                    json={
                        "taskType": "RECALL_PORT",
                        "searchBy": "TAP_DIEM",
                        "tapDiem": "TD-SG01-A",
                        "port": 13,
                        "cause": "HD cũ đã hủy",
                        "dry_run": False,
                    },
                    headers=SAME_ORIGIN,
                )
                self.assertEqual(r_p13.status_code, 200)

    def test_04_search_360_and_tap_diem_list(self) -> None:
        with patch("modules.mobile_app_api._verify_current_session", return_value=(self.user, self.user["email"])), \
             patch("modules.mobile_app_api._post_gas") as mock_gas:
            # Mã quá ngắn -> 400
            r_short = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                json={"taskType": "SEARCH_360", "searchType": "TSTC", "code": "AB"},
                headers=SAME_ORIGIN,
            )
            self.assertEqual(r_short.status_code, 400)

            # Loại sai -> 400
            r_type = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                json={"taskType": "SEARCH_360", "searchType": "Khác", "code": "SGH123"},
                headers=SAME_ORIGIN,
            )
            self.assertEqual(r_type.status_code, 400)

            # Tra cứu hợp lệ -> minh bạch connected=False/isMock=True, không gọi GAS
            r_ok = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                json={"taskType": "SEARCH_360", "searchType": "TSTC", "code": "tstc-001"},
                headers=SAME_ORIGIN,
            )
            self.assertEqual(r_ok.status_code, 200)
            res = r_ok.get_json()["result"]
            self.assertEqual(res["type"], "TSTC")
            self.assertEqual(res["code"], "TSTC-001")
            self.assertEqual(res["queriedBy"], "ktv03@fpt.net")
            self.assertFalse(res["connected"])
            self.assertTrue(res["isMock"])
            mock_gas.assert_not_called()

            # /tap-diem lọc trùng & sắp xếp
            with patch(
                "modules.mobile_app_api._fetch_sheet_csv",
                return_value=[["TapDiem"], ["TD-02"], ["TD-01"], ["TD-02"], [""]],
            ):
                r_td = self.client.get("/api/task/mobile-app/tap-diem")
                self.assertEqual(r_td.status_code, 200)
                self.assertEqual(r_td.get_json()["items"], ["TD-01", "TD-02"])


if __name__ == "__main__":
    unittest.main()

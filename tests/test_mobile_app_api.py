"""
Unit tests bảo mật, CSRF & phân quyền cho modules/mobile_app_api.py.
Chạy: python -m unittest tests/test_mobile_app_api.py -v
"""
from __future__ import annotations

import os
import unittest
from unittest.mock import patch

from flask import Flask

import config
import modules.mobile_app_api as mobile_api
from modules.mobile_app_api import mobile_app_bp


def _build_test_app() -> Flask:
    app = Flask(__name__)
    app.secret_key = "test-secret"
    app.register_blueprint(mobile_app_bp)
    return app


SAME_ORIGIN_HEADERS = {"Origin": "http://localhost"}


class MobileAppApiSecurityTests(unittest.TestCase):
    def setUp(self) -> None:
        self.app = _build_test_app()
        self.client = self.app.test_client()
        self._orig_dry_run = config.MOBILE_APP_DRY_RUN
        with mobile_api._dedup_lock:
            mobile_api._recent_task_submits.clear()
        with mobile_api._csv_cache_lock:
            mobile_api._csv_cache.clear()

    def tearDown(self) -> None:
        config.MOBILE_APP_DRY_RUN = self._orig_dry_run

    def test_01_all_endpoints_require_auth_401(self) -> None:
        endpoints = [
            ("GET", "/api/task/mobile-app/meta"),
            ("GET", "/api/task/mobile-app/staff-list"),
            ("GET", "/api/task/mobile-app/tap-diem"),
            ("GET", "/api/task/mobile-app/tasks/history"),
            ("POST", "/api/task/mobile-app/tasks/submit"),
            ("POST", "/api/task/mobile-app/tasks/status"),
        ]
        with patch("modules.mobile_app_api._verify_current_session", return_value=(None, "no_token")):
            for method, path in endpoints:
                if method == "GET":
                    resp = self.client.get(path)
                else:
                    resp = self.client.post(path, json={}, headers=SAME_ORIGIN_HEADERS)
                self.assertEqual(
                    resp.status_code,
                    401,
                    f"Expected 401 for {method} {path}, got {resp.status_code}",
                )

    def test_02_post_rejects_non_json_415(self) -> None:
        session_user = {"email": "user1@fpt.net", "name": "User 1", "branch": "SG01", "role": "User"}
        with patch("modules.mobile_app_api._verify_current_session", return_value=(session_user, "user1@fpt.net")):
            resp = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                data="taskType=RESETMAC&shd=SGH123456",
                content_type="application/x-www-form-urlencoded",
                headers=SAME_ORIGIN_HEADERS,
            )
            self.assertEqual(resp.status_code, 415)

    def test_03_spoofed_email_in_task_submit_cannot_override_session_user(self) -> None:
        session_user = {"email": "real.user@fpt.net", "name": "Real User", "branch": "SG01", "role": "User"}
        with patch("modules.mobile_app_api._verify_current_session", return_value=(session_user, "real.user@fpt.net")), \
             patch("modules.mobile_app_api._post_gas") as mock_gas:
            resp = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                json={
                    "taskType": "RESETMAC",
                    "shd": "SGH123456",
                    "email": "victim@fpt.net",
                    "dry_run": True,
                },
                headers=SAME_ORIGIN_HEADERS,
            )
            self.assertEqual(resp.status_code, 200)
            data = resp.get_json()
            self.assertTrue(data["ok"])
            self.assertEqual(data["preview"]["email"], "real.user@fpt.net")
            mock_gas.assert_not_called()

    def test_04_removed_schedule_and_profile_routes_return_404_not_spa_html(self) -> None:
        removed_endpoints = [
            ("GET", "/api/task/mobile-app/profile"),
            ("POST", "/api/task/mobile-app/profile"),
            ("GET", "/api/task/mobile-app/schedule/suggestions"),
            ("GET", "/api/task/mobile-app/schedule/block"),
            ("POST", "/api/task/mobile-app/schedule/check-day"),
            ("POST", "/api/task/mobile-app/schedule/register-off"),
        ]
        session_user = {"email": "real.user@fpt.net", "name": "Real User", "branch": "SG01", "role": "User"}
        # Đảm bảo đã gỡ hẳn whitelist profile & cấu hình Sheet lịch trực
        self.assertFalse(hasattr(mobile_api, "ALLOWED_PROFILE_READ_FIELDS"))
        self.assertFalse(hasattr(mobile_api, "ALLOWED_PROFILE_UPDATE_FIELDS"))
        self.assertFalse(hasattr(config, "MOBILE_APP_SCHEDULE_SHEET_ID"))
        self.assertFalse(hasattr(config, "MOBILE_APP_SCHEDULE_SHEET_GID"))

        with patch("modules.mobile_app_api._verify_current_session", return_value=(session_user, "real.user@fpt.net")):
            for method, path in removed_endpoints:
                if method == "GET":
                    resp = self.client.get(path)
                else:
                    resp = self.client.post(path, json={}, headers=SAME_ORIGIN_HEADERS)
                self.assertEqual(
                    resp.status_code,
                    404,
                    f"Expected 404 for removed route {method} {path}, got {resp.status_code}",
                )
                self.assertNotIn(b'<div id="root"', resp.data)

        # Kiểm tra app.py không có route SPA catch-all nuốt /api/* thành HTML 200
        app_path = os.path.join(config.get_app_dir(), "app.py")
        with open(app_path, "r", encoding="utf-8") as f:
            app_src = f.read()
        self.assertNotIn('@app.route("/<path:', app_src)
        self.assertNotIn("@app.route('/<path:", app_src)

    def test_05_osp_forbidden_for_regular_user_allowed_for_admin(self) -> None:
        normal_user = {"email": "user@fpt.net", "name": "User", "branch": "SG01", "role": "User"}
        admin_user = {"email": "admin@fpt.net", "name": "Admin", "branch": "SG01", "role": "Admin"}

        with patch("modules.mobile_app_api._verify_current_session", return_value=(normal_user, "user@fpt.net")):
            r_user = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                json={"taskType": "OSP", "shd": "SGH123456", "dry_run": True},
                headers=SAME_ORIGIN_HEADERS,
            )
            self.assertEqual(r_user.status_code, 403)

        with patch("modules.mobile_app_api._verify_current_session", return_value=(admin_user, "admin@fpt.net")):
            r_admin = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                json={"taskType": "OSP", "shd": "SGH123456", "dry_run": True},
                headers=SAME_ORIGIN_HEADERS,
            )
            self.assertEqual(r_admin.status_code, 200)
            self.assertTrue(r_admin.get_json()["ok"])

    def test_07_config_dry_run_cannot_be_disabled_by_client_and_never_calls_gas(self) -> None:
        config.MOBILE_APP_DRY_RUN = True
        session_user = {"email": "user@fpt.net", "name": "User", "branch": "SG01", "role": "User"}
        with patch("modules.mobile_app_api._verify_current_session", return_value=(session_user, "user@fpt.net")), \
             patch("modules.mobile_app_api._post_gas") as mock_gas:
            resp = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                json={"taskType": "RESETMAC", "shd": "SGH123456", "dry_run": False},
                headers=SAME_ORIGIN_HEADERS,
            )
            self.assertEqual(resp.status_code, 200)
            data = resp.get_json()
            self.assertTrue(data["dry_run"])
            mock_gas.assert_not_called()

    def test_08_audit_log_never_records_password_or_base64_image(self) -> None:
        session_user = {"email": "audit.user@fpt.net", "name": "Audit", "branch": "SG01", "role": "User"}
        fake_b64 = "data:image/png;base64," + ("A" * 200)
        with patch("modules.mobile_app_api._verify_current_session", return_value=(session_user, "audit.user@fpt.net")):
            resp = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                json={
                    "taskType": "MYBAE",
                    "shd": "SGH999888",
                    "cause1": "Không đăng nhập được MobiX",
                    "image": fake_b64,
                    "dry_run": True,
                },
                headers=SAME_ORIGIN_HEADERS,
            )
            self.assertEqual(resp.status_code, 200)

        log_path = os.path.join(config.get_app_dir(), "logs", "mobile_app_audit.log")
        self.assertTrue(os.path.isfile(log_path))
        with open(log_path, "r", encoding="utf-8") as f:
            tail = f.read()[-2000:]
        self.assertIn("action=task:MYBAE", tail)
        self.assertIn("email=audit.user@fpt.net", tail)
        self.assertIn("mode=dry_run", tail)
        self.assertNotIn("data:image/png;base64", tail)
        self.assertNotIn("A" * 50, tail)

    def test_09_csrf_cookie_post_without_origin_and_referer_blocked_403(self) -> None:
        session_user = {"email": "user@fpt.net", "name": "User", "branch": "SG01", "role": "User"}
        with patch("modules.mobile_app_api._verify_current_session", return_value=(session_user, "user@fpt.net")):
            # Cookie session, không có Origin và Referer -> 403
            r_cookie = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                json={"taskType": "RESETMAC", "shd": "SGH123456", "dry_run": True},
                headers={"Cookie": "mybae_session=fake_jwt"},
            )
            self.assertEqual(r_cookie.status_code, 403)

            # Cross-site Origin giả mạo -> 403
            r_evil = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                json={"taskType": "RESETMAC", "shd": "SGH123456", "dry_run": True},
                headers={"Cookie": "mybae_session=fake_jwt", "Origin": "https://evil.example"},
            )
            self.assertEqual(r_evil.status_code, 403)

    def test_10_csrf_bearer_post_without_origin_allowed_and_dev_prod_origins_work(self) -> None:
        session_user = {"email": "user@fpt.net", "name": "User", "branch": "SG01", "role": "User"}
        with patch("modules.mobile_app_api._verify_current_session", return_value=(session_user, "user@fpt.net")):
            # 1) Client dùng Authorization: Bearer không cần Origin/Referer -> 200
            r_bearer = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                json={"taskType": "RESETMAC", "shd": "SGH123456", "dry_run": True},
                headers={"Authorization": "Bearer fake_jwt_token"},
            )
            self.assertEqual(r_bearer.status_code, 200)

            # 2) Chế độ Dev (Vite proxy localhost:5173 -> Flask 127.0.0.1:5000) -> 200
            r_dev = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                base_url="http://127.0.0.1:5000",
                json={"taskType": "RESETMAC", "shd": "SGH123457", "dry_run": True},
                headers={"Cookie": "mybae_session=fake_jwt", "Origin": "http://localhost:5173"},
            )
            self.assertEqual(r_dev.status_code, 200)

            # 3) Chế độ Production build do Flask phục vụ (http://localhost:5000) -> 200
            r_prod = self.client.post(
                "/api/task/mobile-app/tasks/submit",
                base_url="http://localhost:5000",
                json={"taskType": "RESETMAC", "shd": "SGH123458", "dry_run": True},
                headers={"Cookie": "mybae_session=fake_jwt", "Origin": "http://localhost:5000"},
            )
            self.assertEqual(r_prod.status_code, 200)

    def test_11_task_status_enforces_session_ownership(self) -> None:
        session_user = {"email": "owner@fpt.net", "name": "Owner", "branch": "SG01", "role": "User"}
        with patch("modules.mobile_app_api._verify_current_session", return_value=(session_user, "owner@fpt.net")):
            # 1) Client gửi email khác trong body -> 403, không gọi GAS
            with patch("modules.mobile_app_api._post_gas") as mock_gas:
                r_override = self.client.post(
                    "/api/task/mobile-app/tasks/status",
                    json={"taskType": "BYPASS", "id": "101", "email": "other@fpt.net"},
                    headers=SAME_ORIGIN_HEADERS,
                )
                self.assertEqual(r_override.status_code, 403)
                mock_gas.assert_not_called()

            # 2) Mã thuộc email khác -> GAS trả notFound -> Flask trả 404
            with patch(
                "modules.mobile_app_api._post_gas",
                return_value={"ok": False, "notFound": True, "msg": "Không tìm thấy yêu cầu #101."},
            ) as mock_gas:
                r_not_found = self.client.post(
                    "/api/task/mobile-app/tasks/status",
                    json={"taskType": "BYPASS", "id": "101"},
                    headers=SAME_ORIGIN_HEADERS,
                )
                self.assertEqual(r_not_found.status_code, 404)
                self.assertEqual(mock_gas.call_args[0][0]["email"], "owner@fpt.net")

            # 3) Phòng thủ lớp 2: nếu GAS trả kèm email khác -> Flask chặn 404
            with patch(
                "modules.mobile_app_api._post_gas",
                return_value={"ok": True, "status": "Hoàn tất", "pending": False, "email": "other@fpt.net"},
            ):
                r_mismatch = self.client.post(
                    "/api/task/mobile-app/tasks/status",
                    json={"taskType": "BYPASS", "id": "102"},
                    headers=SAME_ORIGIN_HEADERS,
                )
                self.assertEqual(r_mismatch.status_code, 404)

            # 4) Bản ghi DRY-* tuyệt đối không gọi GAS
            with patch("modules.mobile_app_api._post_gas") as mock_gas:
                r_dry = self.client.post(
                    "/api/task/mobile-app/tasks/status",
                    json={"taskType": "RESETMAC", "id": "DRY-12345"},
                    headers=SAME_ORIGIN_HEADERS,
                )
                self.assertEqual(r_dry.status_code, 200)
                mock_gas.assert_not_called()


    def test_12_missing_gas_url_returns_503_in_live_mode(self) -> None:
        session_user = {"email": "user@fpt.net", "name": "User", "branch": "SG01", "role": "User"}
        orig_url = config.MOBILE_APP_GAS_URL
        config.MOBILE_APP_DRY_RUN = False
        config.MOBILE_APP_GAS_URL = ""
        try:
            with patch("modules.mobile_app_api._verify_current_session", return_value=(session_user, "user@fpt.net")):
                r = self.client.post(
                    "/api/task/mobile-app/tasks/submit",
                    json={
                        "taskType": "BYPASS",
                        "shd": "SGH123456",
                        "cause2": "Kh di day am tuong",
                        "dry_run": False,
                    },
                    headers=SAME_ORIGIN_HEADERS,
                )
                self.assertEqual(r.status_code, 503)
                self.assertIn("MOBILE_APP_GAS_URL", r.get_json()["msg"])
        finally:
            config.MOBILE_APP_GAS_URL = orig_url

    def test_13_task_status_handles_missing_gas_url_and_expired_session(self) -> None:
        session_user = {"email": "user@fpt.net", "name": "User", "branch": "SG01", "role": "User"}
        orig_url = config.MOBILE_APP_GAS_URL
        try:
            config.MOBILE_APP_GAS_URL = ""
            with patch("modules.mobile_app_api._verify_current_session", return_value=(session_user, "user@fpt.net")):
                r_503 = self.client.post(
                    "/api/task/mobile-app/tasks/status",
                    json={"taskType": "BYPASS", "id": "123"},
                    headers=SAME_ORIGIN_HEADERS,
                )
                self.assertEqual(r_503.status_code, 503)
                self.assertIn("MOBILE_APP_GAS_URL", r_503.get_json()["msg"])

            config.MOBILE_APP_GAS_URL = "https://script.google.com/macros/s/fake-test/exec"
            with patch("modules.mobile_app_api._verify_current_session", return_value=(session_user, "user@fpt.net")), \
                 patch(
                     "modules.mobile_app_api._post_gas",
                     return_value={"ok": False, "expired": True, "msg": "Phiên GAS hết hạn"},
                 ):
                r_exp = self.client.post(
                    "/api/task/mobile-app/tasks/status",
                    json={"taskType": "BYPASS", "id": "123"},
                    headers=SAME_ORIGIN_HEADERS,
                )
                self.assertEqual(r_exp.status_code, 502)
                d_exp = r_exp.get_json()
                self.assertTrue(d_exp["expired"])
                self.assertEqual(d_exp["msg"], "Phiên GAS hết hạn")
        finally:
            config.MOBILE_APP_GAS_URL = orig_url

    def test_14_task_history_filters_by_session_owner_blocks_spoof_and_handles_partial_errors(self) -> None:
        session_user = {"email": "me@fpt.net", "name": "Me", "branch": "SG01", "role": "User"}

        def fake_fetch_rows(sheet_id: str, gid: str, force: bool = False):
            if gid == "0":  # BYPASS
                return [
                    ["ID", "Tác Vụ", "Email", "MSNV", "Account Inside", "SHD", "Nguyên Nhân 1", "Nguyên Nhân 2", "Ngày Cập Nhật", "Thao Tác", "Hậu kiểm", "Suy Hao Hậu Kiểm"],
                    ["101", "Bypass", "me@fpt.net", "NV01", "acc1", "SGH100001", "Bo Gong", "Kh di day am tuong", "23/11/2026 09:15:00", "Đã xử lý", "ĐẠT", "-18.5 dBm"],
                    ["102", "Bypass", "other@fpt.net", "NV02", "acc2", "SGH999999", "Bo Gong", "Ha tang doi tac", "23/11/2026 10:00:00", "Chưa cập nhật", "", ""],
                ]
            if gid == "1795923064":  # MYBAE (phải KHÔNG trả cột Hình ảnh)
                return [
                    ["ID", "Tác Vụ", "Email", "MSNV", "Account Inside", "SHD", "Nguyên Nhân 1", "Hình ảnh", "Ngày Cập Nhật", "Kết Quả", "Thao Tác"],
                    ["205", "Bypass MyBAE", "ME@FPT.NET", "NV01", "acc1", "SGH200002", "Không đăng nhập được MobiX", "SECRET_IMAGE_BLOB", "23/11/2026 14:30:00", "Chưa cập nhật", "Chưa cập nhật"],
                ]
            if gid == "1100152201":  # RESETMAC (id lấy từ số dòng 2-based)
                return [
                    ["ID", "Ho va Ten", "Mail", "SHD", "Ket Qua", "Ngay Cap Nhat", "Nguon"],
                    ["", "Other", "other@fpt.net", "SGH888888", "Hoàn tất", "22/11/2026 08:00:00", "App"],
                    ["", "Me", "me@fpt.net", "SGH300003", "Hoàn tất", "23/11/2026 16:45:00", "Web"],
                ]
            if gid == "966043489":  # RECALL_PORT mô phỏng lỗi mạng 1 tab
                raise RuntimeError("transient network error")
            return [["ID", "Email", "SHD", "Ngày Cập Nhật", "Kết Quả", "Thao Tác"]]

        with patch("modules.mobile_app_api._verify_current_session", return_value=(session_user, "me@fpt.net")), \
             patch("modules.mobile_app_api._fetch_sheet_rows", side_effect=fake_fetch_rows):
            # 1) Cố truyền ?email=other@fpt.net phải bị chặn 403
            r_spoof = self.client.get("/api/task/mobile-app/tasks/history?email=other@fpt.net")
            self.assertEqual(r_spoof.status_code, 403)

            # 2) Tải lịch sử hợp lệ: chỉ có 3 dòng của me@fpt.net, sắp xếp mới nhất trước, không lộ dữ liệu other@fpt.net hay cột nhạy cảm
            r_ok = self.client.get("/api/task/mobile-app/tasks/history?force=1")
            self.assertEqual(r_ok.status_code, 200)
            body = r_ok.get_json()
            self.assertTrue(body["ok"])
            items = body["items"]
            self.assertEqual(len(items), 3)

            # Mới nhất trước: RESETMAC (16:45) -> MYBAE (14:30) -> BYPASS (09:15)
            self.assertEqual([it["shd"] for it in items], ["SGH300003", "SGH200002", "SGH100001"])
            self.assertEqual(items[0]["id"], "3")  # dòng 3 trên sheet Reset MAC
            self.assertFalse(items[0]["pending"])
            self.assertEqual(items[1]["taskType"], "MYBAE")
            self.assertTrue(items[1]["pending"])
            self.assertEqual(items[2]["taskName"], "Bypass Công Suất")
            self.assertIn("Hậu kiểm: ĐẠT", items[2]["note"])
            self.assertEqual(items[2]["dateStr"], "23/11/2026")
            self.assertGreater(items[2]["timestamp"], 0)

            # Tuyệt đối không lộ ảnh / email người khác / MSNV
            raw_json = r_ok.get_data(as_text=True)
            self.assertNotIn("other@fpt.net", raw_json)
            self.assertNotIn("SGH999999", raw_json)
            self.assertNotIn("SECRET_IMAGE_BLOB", raw_json)
            self.assertNotIn("NV01", raw_json)

            # Tab Thu Hồi Port lỗi mạng được báo qua warnings nhưng không làm sập toàn bộ
            self.assertEqual(len(body["warnings"]), 1)
            self.assertIn("Thu Hồi Port", body["warnings"][0])


if __name__ == "__main__":
    unittest.main()

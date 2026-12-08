import io
import os
import tempfile
import unittest
from datetime import datetime, timedelta
from unittest.mock import patch

import app as app_module
from modules import dashboard_ops_service as svc


def _build_hr_table():
    headers = [""] * 31
    headers[2] = "Đối tác"
    headers[3] = "Block"
    headers[4] = "Họ Tên NV"
    headers[5] = "Mã NV"
    headers[6] = "Inside Account"
    headers[10] = "Email"
    headers[12] = "Tình trạng Tài khoản"
    headers[24] = "Họ tên Đội trưởng"

    def make_row(partner, block, name, code, acc, email, status, lead):
        r = [""] * 31
        r[2] = partner
        r[3] = block
        r[4] = name
        r[5] = code
        r[6] = acc
        r[10] = email
        r[12] = status
        r[24] = lead
        return r

    rows = [
        make_row("PN01", "Block-A - L1", "Nguyen Van A", "NV001", "SG.NVA", "nva@example.test", "Active", "Lead One"),
        make_row("PN01", "Block-A", "Tran Van B", "NV002", "SG.TVB", "tvb@example.test", "Active", "Lead One"),
        make_row("PN01", "Block-A", "Le Van C", "NV003", "SG.LVC", "lvc@example.test", "Inactive", "Lead One"),
        make_row("PN01", "Block-B", "Pham Van D", "NV004", "SG.PVD", "pvd@example.test", "Active", "Lead Two"),
        # Dòng trống hoàn toàn -> không được tính vào Active
        make_row("", "", "", "", "", "", "", ""),
    ]
    return headers, rows, 1700000000.0


def _build_lt_table():
    headers = ["Mail", "CodeStaff", "Name", "Partner", "Block"] + [f"Day{i}" for i in range(1, 32)] + ["Months", "Years"]

    def make_lt_row(mail, code, name, partner, block, d26, d27, d28):
        r = [""] * 38
        r[0] = mail
        r[1] = code
        r[2] = name
        r[3] = partner
        r[4] = block
        r[4 + 26] = d26
        r[4 + 27] = d27
        r[4 + 28] = d28
        r[36] = "11"
        r[37] = "2026"
        return r

    rows = [
        make_lt_row("nva@example.test", "NV001", "Nguyen Van A", "PN01", "Block-A", "CA1", "CA1", "O"),
        make_lt_row("tvb@example.test", "NV002", "Tran Van B", "PN01", "Block-A", "O", "CA1", "CA1"),
        make_lt_row("pvd@example.test", "NV004", "Pham Van D", "PN01", "Block-B", "CA1", "O", "CA1"),
    ]
    return headers, rows, 1700000000.0


class TestDashboardLichTrucAndTon(unittest.TestCase):
    def setUp(self):
        self.app = app_module.app
        self.client = self.app.test_client()
        self.tmp = tempfile.TemporaryDirectory(prefix="dash_ops_test_")
        self._orig_app_dir = app_module.config.get_app_dir
        app_module.config.get_app_dir = lambda: self.tmp.name

    def tearDown(self):
        app_module.config.get_app_dir = self._orig_app_dir
        self.tmp.cleanup()

    def test_01_auth_csrf_and_public_edition_guards(self):
        # Chưa đăng nhập -> 401
        res = self.client.get("/api/dashboard/lich-truc")
        self.assertEqual(res.status_code, 401)
        res_ton = self.client.get("/api/dashboard/ton-tk-bt")
        self.assertEqual(res_ton.status_code, 401)

        # POST thiếu Origin/Referer -> 403
        with patch.object(app_module, "_verify_current_session", return_value=({"email": "u@test", "role": "User"}, None)):
            with patch("modules.dashboard_api._verify_current_session", return_value=({"email": "u@test", "role": "User"}, None)):
                res_post = self.client.post("/api/dashboard/lich-truc/thresholds", json={"tiLeTrucMin": 60, "tonPerNsMax": 4})
                self.assertEqual(res_post.status_code, 403)

        # PUBLIC_EDITION=1 -> 404
        with patch.dict(os.environ, {"PUBLIC_EDITION": "1"}, clear=False):
            res_pub = self.client.get("/api/dashboard/lich-truc")
            self.assertEqual(res_pub.status_code, 404)

    def test_02_thresholds_persist_and_clamp(self):
        with patch.object(app_module, "_verify_current_session", return_value=({"email": "u@test", "role": "User"}, None)):
            with patch("modules.dashboard_api._verify_current_session", return_value=({"email": "u@test", "role": "User"}, None)):
                res = self.client.post(
                    "/api/dashboard/lich-truc/thresholds",
                    json={"tiLeTrucMin": 65, "tonPerNsMax": 3.5},
                    headers={"Origin": "http://localhost"},
                )
                self.assertEqual(res.status_code, 200)
                body = res.get_json()
                self.assertEqual(body["tiLeTrucMin"], 65.0)
                self.assertEqual(body["tonPerNsMax"], 3.5)

                res_get = self.client.get("/api/dashboard/lich-truc/thresholds")
                self.assertEqual(res_get.status_code, 200)
                self.assertEqual(res_get.get_json()["tiLeTrucMin"], 65.0)

    def test_03_lich_truc_dashboard_calculations_and_branch_filter(self):
        now = datetime.now(svc.VN_TZ)
        old_90h = (now - timedelta(hours=90)).strftime("%d/%m/%Y %H:%M:%S")
        old_30h = (now - timedelta(hours=30)).strftime("%d/%m/%Y %H:%M:%S")

        fake_tk = [
            # Quá hạn <= d0 (26/11), Block nhân sự có hậu tố - L2
            {"data": {"Số HĐ": "TK01", "Tên KH": "KH 1", "Block": "Physical-X", "Block nhân sự": "Block-A - L2", "Nhân sự": "SG.NVA", "TG tạo PTC": old_90h, "TG Hẹn xanh": "25/11/2026"}},
            # Không có ngày hẹn -> cộng vào d0, fallback từ Block khi Block nhân sự trống
            {"data": {"Số HĐ": "TK02", "Tên KH": "KH 2", "Block": "Block-A", "Block nhân sự": "", "Nhân sự": "", "TG tạo PTC": old_30h, "TG Hẹn xanh": ""}},
            # Ngày d1 (27/11)
            {"data": {"Số HĐ": "TK03", "Tên KH": "KH 3", "Block": "Block-B", "Block nhân sự": "", "Nhân sự": "SG.PVD", "TG tạo PTC": old_30h, "TG Hẹn xanh": "", "TG Hẹn đỏ": "27/11/2026"}},
        ]
        fake_bt = [
            # Ngày d0 (26/11)
            {"data": {"Số HĐ": "BT01", "Tên đầy đủ": "KH BT1", "Block": "Block-A", "Nhân sự": "SG.NVA", "Thời gian tạo": old_30h, "Ngày hẹn Xanh": "26/11/2026", "Ghi Chú CC": "Đã hẹn"}},
            # Ngày d2 (28/11) trên Block-C không có trong Lịch trực -> ∞ nếu ton > 0
            {"data": {"Số HĐ": "BT02", "Tên đầy đủ": "KH BT2", "Block": "Block-C", "Nhân sự": "", "Thời gian tạo": old_30h, "Ngày hẹn Xanh": "28/11/2026"}},
        ]

        def fake_sheet(sheet_id, gid, force=False, ttl=120):
            if str(gid) == "32204814":
                return _build_hr_table()
            return _build_lt_table()

        def fake_fetch(table, limit=50000, branch=None):
            self.assertEqual(branch, "SG01")
            return fake_tk if table == "ton_tk" else fake_bt

        with (
            patch.object(svc, "fetch_google_sheet_table", side_effect=fake_sheet),
            patch.object(svc.supabase_db, "fetch_all_records", side_effect=fake_fetch),
        ):
            out = svc.get_lich_truc_dashboard(date_str="2026-11-26", branch="SG01", force=True)

        self.assertEqual(out["date0"], "26/11/2026")
        self.assertEqual(out["date1"], "27/11/2026")
        self.assertEqual(out["date2"], "28/11/2026")
        self.assertEqual(out["activeTotal"], 3)  # Block-A (2) + Block-B (1)
        self.assertEqual(out["ca1Total0"], 2)    # Block-A (1) + Block-B (1)
        self.assertEqual(out["tonTotal"], 5)     # 3 TK + 2 BT
        self.assertEqual(out["totalOff"], 1)     # TVB Ca O ngày 26
        self.assertEqual(out["offStaffList"][0]["code"], "NV002")

        by_block = {r["block"]: r for r in out["summaryTable"]}
        row_a = by_block["Block-A"]
        self.assertEqual(row_a["doiTruong"], "Lead One")
        self.assertEqual(row_a["slActive"], 2)
        self.assertEqual(row_a["totTK"], 2)
        self.assertEqual(row_a["totBT"], 1)
        self.assertEqual(row_a["ca1Ngay0"], 1)
        self.assertEqual(row_a["tiLeTruc"], 50.0)
        self.assertEqual(row_a["ton0"], 3)       # 2 TK (<=d0 / empty) + 1 BT (==d0)
        self.assertEqual(row_a["tonPerNs"], 3.0)
        self.assertEqual(row_a["ca1Ngay1"], 2)   # NVA + TVB trực ngày 27

        row_b = by_block["Block-B"]
        self.assertEqual(row_b["ca1Ngay0"], 1)
        self.assertEqual(row_b["ca1Ngay1"], 0)
        self.assertEqual(row_b["ton1"], 1)
        self.assertEqual(row_b["tonDuKien1"], "∞")

        row_c = by_block["Block-C"]
        self.assertEqual(row_c["ton2"], 1)
        self.assertEqual(row_c["tonDuKien2"], "∞")

    def test_04_ton_tk_bt_dashboard_metrics_and_sync_endpoint(self):
        now = datetime.now(svc.VN_TZ)
        h90 = (now - timedelta(hours=90)).strftime("%d/%m/%Y %H:%M:%S")
        h30 = (now - timedelta(hours=30)).strftime("%d/%m/%Y %H:%M:%S")

        fake_tk = [
            {"data": {"Số HĐ": "TK100", "Tên KH": "Alpha", "Block": "Block-A", "Nhân sự": "SG.NVA", "TG tạo PTC": h90, "Loại triển khai": "Lắp mới", "Ghi chú triển khai TIN/PNC": "Chờ khách"}},
            {"data": {"Số HĐ": "TK101", "Tên KH": "Beta", "Block": "Block-A", "Nhân sự": "SG.TVB", "TG tạo PTC": h30, "Loại triển khai": "Lắp mới", "Ghi chú triển khai TIN/PNC": ""}},
        ]
        fake_bt = [
            {"data": {"Số HĐ": "BT200", "Tên đầy đủ": "Gamma", "Block": "Block-A", "Nhân sự": "SG.NVA", "Thời gian tạo": h30, "TTSCBĐ 1": "Mất mạng", "Ghi Chú CC": "", "Ghi Chú KTV Gần Nhất": "Đang đi"}},
        ]

        with (
            patch.object(svc, "fetch_google_sheet_table", return_value=_build_hr_table()),
            patch.object(svc.supabase_db, "fetch_all_records", side_effect=lambda t, **kw: fake_tk if t == "ton_tk" else fake_bt),
            patch.object(app_module, "_verify_current_session", return_value=({"email": "u@test", "role": "User"}, None)),
            patch("modules.dashboard_api._verify_current_session", return_value=({"email": "u@test", "role": "User"}, None)),
        ):
            res = self.client.post(
                "/api/dashboard/ton-tk-bt/sync",
                json={"branch": "SG01"},
                headers={"Origin": "http://localhost"},
            )
            self.assertEqual(res.status_code, 200)
            payload = res.get_json()
            self.assertTrue(payload["ok"])
            dash = payload["dashboard"]
            self.assertEqual(dash["totalTK"], 2)
            self.assertEqual(dash["totalBT"], 1)
            self.assertEqual(dash["totalAll"], 3)
            self.assertEqual(dash["countTK72h"], 1)
            self.assertEqual(dash["countBT24h"], 1)
            self.assertEqual(dash["hasNoteCount"], 2)
            self.assertEqual(dash["notePct"], 66.7)
            self.assertEqual(len(dash["summaryTable"]), 1)
            self.assertEqual(dash["summaryTable"][0]["block"], "Block-A")
            self.assertEqual(dash["summaryTable"][0]["tk72h"], 1)
            self.assertEqual(dash["summaryTable"][0]["bt24h"], 1)

    def test_05_auto_update_config_persist_clamp_and_csrf(self):
        # Không có session -> 401
        self.assertEqual(self.client.get("/api/dashboard/lich-truc/auto-update/status").status_code, 401)

        with (
            patch.object(app_module, "_verify_current_session", return_value=({"email": "u@test", "role": "User"}, None)),
            patch("modules.dashboard_api._verify_current_session", return_value=({"email": "u@test", "role": "User"}, None)),
            patch.object(svc, "ensure_lt_auto_scheduler_started") as mock_start,
        ):
            # Thiếu Origin -> 403
            res_no_csrf = self.client.post(
                "/api/dashboard/lich-truc/auto-update/config",
                json={"enabled": True, "intervalMinutes": 15},
            )
            self.assertEqual(res_no_csrf.status_code, 403)

            # Clamp dưới (<5 -> 5) & bật lịch -> gọi ensure_lt_auto_scheduler_started
            res_low = self.client.post(
                "/api/dashboard/lich-truc/auto-update/config",
                json={"enabled": True, "intervalMinutes": 2, "branch": "SG01", "includeTonBt": True, "includeTonTk": True},
                headers={"Origin": "http://localhost"},
            )
            self.assertEqual(res_low.status_code, 200)
            body_low = res_low.get_json()
            self.assertTrue(body_low["ok"])
            self.assertTrue(body_low["config"]["enabled"])
            self.assertEqual(body_low["config"]["intervalMinutes"], 5)
            mock_start.assert_called_once()

            # Clamp trên (>720 -> 720) & tắt lịch
            res_hi = self.client.post(
                "/api/dashboard/lich-truc/auto-update/config",
                json={"enabled": False, "intervalMinutes": 9999, "includeTonBt": False},
                headers={"Origin": "http://localhost"},
            )
            self.assertEqual(res_hi.status_code, 200)
            body_hi = res_hi.get_json()
            self.assertFalse(body_hi["config"]["enabled"])
            self.assertEqual(body_hi["config"]["intervalMinutes"], 720)
            self.assertFalse(body_hi["config"]["includeTonBt"])
            self.assertTrue(body_hi["config"]["includeTonTk"])

            # GET phản ánh đúng giá trị đã lưu bền vững trên đĩa
            res_get = self.client.get("/api/dashboard/lich-truc/auto-update/status")
            self.assertEqual(res_get.status_code, 200)
            self.assertEqual(res_get.get_json()["config"]["intervalMinutes"], 720)

    def test_06_auto_update_cycle_runs_bt_tk_and_refreshes_sheets(self):
        from modules import inside_import

        calls = []

        def fake_import_bt(path, branch):
            calls.append(("bt", path, branch))
            return True, "BT OK", 12

        def fake_import_tk(path, branch):
            calls.append(("tk", path, branch))
            return True, "TK OK", 34

        def fake_run_bt(on_file, **kwargs):
            ok, msg, cnt = on_file("fake_bt.xlsx")
            return ok, msg, cnt

        def fake_run_tk(on_file, **kwargs):
            ok, msg, cnt = on_file("fake_tk.xlsx")
            return ok, msg, cnt

        sheet_refreshes = []

        def fake_sheet(sheet_id, gid, force=False, ttl=120):
            sheet_refreshes.append((sheet_id, str(gid), force))
            return [], [], 1700000000.0

        orig_importers = dict(svc._inside_importers)
        try:
            svc.register_inside_importers(fake_import_bt, fake_import_tk, lambda: {})
            with (
                patch.object(inside_import, "run_auto_import", side_effect=fake_run_bt),
                patch.object(inside_import, "run_auto_import_tk", side_effect=fake_run_tk),
                patch.object(inside_import, "get_state", return_value={"status": "done", "result": {"success": True, "count": 12}}),
                patch.object(inside_import, "get_tk_state", return_value={"status": "done", "result": {"success": True, "count": 34}}),
                patch.object(svc, "fetch_google_sheet_table", side_effect=fake_sheet),
            ):
                res = svc.run_lt_auto_update_cycle(branch="SG01", include_ton_bt=True, include_ton_tk=True, trigger="manual")
        finally:
            svc._inside_importers.update(orig_importers)

        self.assertTrue(res["ok"])
        self.assertEqual(res["status"], "done")
        self.assertEqual(calls, [("bt", "fake_bt.xlsx", "SG01"), ("tk", "fake_tk.xlsx", "SG01")])
        self.assertEqual(len(sheet_refreshes), 2)
        self.assertTrue(all(f is True for _, _, f in sheet_refreshes))

        status = svc.get_lt_auto_status()["state"]
        self.assertFalse(status["running"])
        self.assertEqual(status["lastStatus"], "done")
        self.assertEqual(status["btCount"], 12)
        self.assertEqual(status["tkCount"], 34)
        self.assertGreater(status["lastCompletedTs"], 0.0)

    def test_07_auto_update_run_endpoint_busy_guard_and_cancel(self):
        with (
            patch.object(app_module, "_verify_current_session", return_value=({"email": "u@test", "role": "User"}, None)),
            patch("modules.dashboard_api._verify_current_session", return_value=({"email": "u@test", "role": "User"}, None)),
        ):
            # Khi Inside đang bận -> 409
            with patch.object(svc, "_is_inside_busy", return_value=True):
                res_busy = self.client.post(
                    "/api/dashboard/lich-truc/auto-update/run",
                    json={"branch": "SG01"},
                    headers={"Origin": "http://localhost"},
                )
                self.assertEqual(res_busy.status_code, 409)
                self.assertFalse(res_busy.get_json()["ok"])

            # Khi rảnh -> 200 và gọi start_lt_auto_update_now
            with patch.object(svc, "start_lt_auto_update_now", return_value=(True, "Started")) as mock_run:
                res_ok = self.client.post(
                    "/api/dashboard/lich-truc/auto-update/run",
                    json={"branch": "SG01", "includeTonBt": True, "includeTonTk": True},
                    headers={"Origin": "http://localhost"},
                )
                self.assertEqual(res_ok.status_code, 200)
                self.assertTrue(res_ok.get_json()["ok"])
                mock_run.assert_called_once()

            # Cancel -> 200
            res_cancel = self.client.post(
                "/api/dashboard/lich-truc/auto-update/cancel",
                headers={"Origin": "http://localhost"},
            )
            self.assertEqual(res_cancel.status_code, 200)
            self.assertTrue(res_cancel.get_json()["ok"])

    def test_08_dual_schedule_config_next_run_and_history(self):
        # 1) Chuẩn hóa danh sách mốc giờ cố định: loại trùng, bỏ sai định dạng, sort tăng dần
        self.assertEqual(
            svc.normalize_lt_daily_times(["17:00", "8:05", "bad", "25:99", "08:05", "11:30"]),
            ["08:05", "11:30", "17:00"],
        )

        # 2) Lưu cấu hình 2 chế độ song song qua API
        with (
            patch.object(app_module, "_verify_current_session", return_value=({"email": "u@test", "role": "User"}, None)),
            patch("modules.dashboard_api._verify_current_session", return_value=({"email": "u@test", "role": "User"}, None)),
            patch.object(svc, "ensure_lt_auto_scheduler_started") as mock_start,
        ):
            res = self.client.post(
                "/api/dashboard/lich-truc/auto-update/config",
                json={
                    "branch": "SG01",
                    "includeTonBt": True,
                    "includeTonTk": True,
                    "intervalEnabled": False,
                    "intervalMinutes": 45,
                    "dailyEnabled": True,
                    "dailyTimes": ["17:00", "08:00", "11:30"],
                },
                headers={"Origin": "http://localhost"},
            )
            self.assertEqual(res.status_code, 200)
            cfg = res.get_json()["config"]
            self.assertTrue(cfg["enabled"])
            self.assertFalse(cfg["intervalEnabled"])
            self.assertTrue(cfg["dailyEnabled"])
            self.assertEqual(cfg["dailyTimes"], ["08:00", "11:30", "17:00"])
            self.assertEqual(cfg["intervalMinutes"], 45)
            mock_start.assert_called_once()

        # 3) compute_lt_next_schedule_run ưu tiên mốc sớm hơn giữa chu kỳ và mốc cố định
        now_vn = datetime(2026, 11, 26, 11, 10, 0, tzinfo=svc.VN_TZ)
        next_dt, reason = svc.compute_lt_next_schedule_run(
            {
                "intervalEnabled": True,
                "intervalMinutes": 60,
                "dailyEnabled": True,
                "dailyTimes": ["08:00", "11:30", "17:00"],
            },
            now_vn,
            last_interval_mono=100.0,
            now_mono=100.0,
        )
        self.assertEqual(next_dt, datetime(2026, 11, 26, 11, 30, 0, tzinfo=svc.VN_TZ))
        self.assertIn("11:30", reason)

        # Khi qua mốc cuối trong ngày -> tự sang 08:00 hôm sau
        late_vn = datetime(2026, 11, 26, 20, 0, 0, tzinfo=svc.VN_TZ)
        next_dt2, reason2 = svc.compute_lt_next_schedule_run(
            {
                "intervalEnabled": False,
                "intervalMinutes": 60,
                "dailyEnabled": True,
                "dailyTimes": ["08:00", "17:00"],
            },
            late_vn,
            last_interval_mono=0.0,
            now_mono=100.0,
        )
        self.assertEqual(next_dt2, datetime(2026, 11, 27, 8, 0, 0, tzinfo=svc.VN_TZ))
        self.assertIn("08:00", reason2)

    def test_09_manual_backup_upload_endpoint_and_history(self):
        uploaded_calls = []

        def fake_import_bt(path, branch):
            uploaded_calls.append(("bt", os.path.splitext(path)[1].lower(), branch))
            return True, "Đã nạp 28 bản ghi Tồn Bảo Trì", 28

        def fake_import_tk(path, branch):
            uploaded_calls.append(("tk", os.path.splitext(path)[1].lower(), branch))
            return True, "Đã nạp 19 bản ghi Tồn Triển Khai", 19

        orig_importers = dict(svc._inside_importers)
        try:
            svc.register_inside_importers(fake_import_bt, fake_import_tk, lambda: {})
            with (
                patch.object(app_module, "_verify_current_session", return_value=({"email": "u@test", "name": "Tester", "role": "User"}, None)),
                patch("modules.dashboard_api._verify_current_session", return_value=({"email": "u@test", "name": "Tester", "role": "User"}, None)),
                patch.object(svc, "_invalidate_and_refresh_dashboard_caches") as mock_refresh,
            ):
                # Bảng không hợp lệ -> 400
                r_bad_tgt = self.client.post(
                    "/api/dashboard/lich-truc/auto-update/upload",
                    data={"target": "invalid", "branch": "SG01", "file": (io.BytesIO(b"a,b\n1,2"), "test.csv")},
                    content_type="multipart/form-data",
                    headers={"Origin": "http://localhost"},
                )
                self.assertEqual(r_bad_tgt.status_code, 400)

                # Đuôi file không hợp lệ -> 400
                r_bad_ext = self.client.post(
                    "/api/dashboard/lich-truc/auto-update/upload",
                    data={"target": "bt", "branch": "SG01", "file": (io.BytesIO(b"hello"), "test.txt")},
                    content_type="multipart/form-data",
                    headers={"Origin": "http://localhost"},
                )
                self.assertEqual(r_bad_ext.status_code, 400)

                # Upload hợp lệ vào ton_bao_tri (bt) -> 200 + ghi lịch sử + refresh cache
                r_ok = self.client.post(
                    "/api/dashboard/lich-truc/auto-update/upload",
                    data={"target": "bt", "branch": "SG01", "file": (io.BytesIO(b"So HD,Block\nHD1,BLK1"), "ton_bt.csv")},
                    content_type="multipart/form-data",
                    headers={"Origin": "http://localhost"},
                )
                self.assertEqual(r_ok.status_code, 200)
                body = r_ok.get_json()
                self.assertTrue(body["ok"])
                self.assertEqual(body["count"], 28)
                self.assertEqual(uploaded_calls, [("bt", ".csv", "SG01")])
                mock_refresh.assert_called_once_with("SG01")

                # Lịch sử phải có bản ghi trigger=upload
                hist = body.get("history") or []
                self.assertGreaterEqual(len(hist), 1)
                self.assertEqual(hist[0]["trigger"], "upload")
                self.assertEqual(hist[0]["branch"], "SG01")
                self.assertIn("28", hist[0]["summary"])
        finally:
            svc._inside_importers.update(orig_importers)

    def test_09_lich_truc_export_default_ca1_for_unregistered_active_staff(self):
        from datetime import date as _date
        import openpyxl

        # Tạo 20 NS Active + 1 NS Inactive thuộc Nguyễn Hồng Phong, thêm 2 NS thuộc ĐT khác
        headers_hr = [""] * 31
        headers_hr[2] = "Đối tác"
        headers_hr[3] = "Block"
        headers_hr[4] = "Họ Tên NV"
        headers_hr[5] = "Mã NV"
        headers_hr[6] = "Inside Account"
        headers_hr[10] = "Email"
        headers_hr[12] = "Tình trạng Tài khoản"
        headers_hr[24] = "Họ tên Đội trưởng"

        def make_hr(i, status="Active", lead="Nguyễn Hồng Phong"):
            r = [""] * 31
            r[2] = "PNC01"
            r[3] = "Block-P1"
            r[4] = f"Nhan Su {i:02d}"
            r[5] = f"NV{i:03d}"
            r[6] = f"SG.NS{i:02d}"
            r[10] = f"ns{i:02d}@fpt.com"
            r[12] = status
            r[24] = lead
            return r

        hr_rows = [make_hr(i) for i in range(1, 21)]
        hr_rows.append(make_hr(21, status="Inactive", lead="Nguyễn Hồng Phong"))
        hr_rows.append(make_hr(22, status="Active", lead="Đội Trưởng Khác"))

        # Chỉ có 3 NS (NV001..NV003) đăng ký lịch trực tháng 11/2026
        lt_headers = ["Mail", "CodeStaff", "Name", "Partner", "Block"] + [f"Day{d}" for d in range(1, 32)] + ["Months", "Years"]
        lt_rows = []
        for i in (1, 2, 3):
            row = [""] * 38
            row[0] = f"ns{i:02d}@fpt.com"
            row[1] = f"NV{i:03d}"
            row[2] = f"Nhan Su {i:02d}"
            row[3] = "PNC01"
            row[4] = "Block-P1"
            for d in range(1, 31):
                row[4 + d] = "O" if d == 5 else "CA1"
            row[36] = "11"
            row[37] = "2026"
            lt_rows.append(row)

        def fake_sheet(sheet_id, gid, force=False, ttl=120):
            if str(gid) == "32204814":
                return headers_hr, hr_rows, 1700000000.0
            return lt_headers, lt_rows, 1700000000.0

        with patch.object(svc, "fetch_google_sheet_table", side_effect=fake_sheet):
            # Trường hợp 1: Đúng ngày đầu tháng 01/11/2026 -> 17 NS chưa ĐK mặc định CA1 từ 1..30/11/2026
            out = svc.build_lich_truc_export_data(
                year=2026,
                month=11,
                doi_truong="Nguyễn Hồng Phong",
                branch="SG01",
                today=_date(2026, 11, 1),
            )
            self.assertTrue(out["isOnOrAfterMonthStart"])
            self.assertTrue(out["defaultCa1Applied"])
            self.assertEqual(out["daysInMonth"], 30)
            self.assertEqual(out["totalActive"], 20)
            self.assertEqual(out["registeredCount"], 3)
            self.assertEqual(out["unregisteredCount"], 17)
            self.assertEqual(out["defaultCa1Count"], 17)
            self.assertEqual(out["totalExportRows"], 20)

            reg_rows = [r for r in out["rows"] if r["registered"]]
            def_rows = [r for r in out["rows"] if not r["registered"]]
            self.assertEqual(len(reg_rows), 3)
            self.assertEqual(len(def_rows), 17)
            # NS đã đăng ký giữ nguyên Ca O ngày 5
            self.assertEqual(reg_rows[0]["days"][4], "O")
            # 17 NS chưa đăng ký được điền CA1 từ ngày 1..30, ngày 31 để trống
            for r in def_rows:
                self.assertEqual(r["days"][:30], ["CA1"] * 30)
                self.assertEqual(r["days"][30], "")
                self.assertTrue(r["defaultCa1"])
            # NS Inactive (NV021) và ĐT khác (NV022) không xuất hiện
            codes = {r["code"] for r in out["rows"]}
            self.assertNotIn("NV021", codes)
            self.assertNotIn("NV022", codes)

            # Trường hợp 2: Trước ngày đầu tháng (28/10/2026) -> tự động tắt mặc định CA1
            out_before = svc.build_lich_truc_export_data(
                year=2026,
                month=11,
                doi_truong="Nguyễn Hồng Phong",
                branch="SG01",
                today=_date(2026, 10, 28),
            )
            self.assertFalse(out_before["isOnOrAfterMonthStart"])
            self.assertFalse(out_before["defaultCa1Applied"])
            self.assertEqual(out_before["defaultCa1Count"], 0)
            def_before = [r for r in out_before["rows"] if not r["registered"]]
            self.assertEqual(def_before[0]["days"], [""] * 31)

            # Trường hợp 3: Kiểm tra API preview + export Excel (.xlsx)
            with (
                patch.object(app_module, "_verify_current_session", return_value=({"email": "u@test", "role": "User"}, None)),
                patch("modules.dashboard_api._verify_current_session", return_value=({"email": "u@test", "role": "User"}, None)),
            ):
                r_prev = self.client.get(
                    "/api/dashboard/lich-truc/export-preview?year=2026&month=11&doi_truong=Nguy%E1%BB%85n+H%E1%BB%93ng+Phong&apply_default_ca1=1"
                )
                self.assertEqual(r_prev.status_code, 200)
                pbody = r_prev.get_json()
                self.assertTrue(pbody["ok"])
                self.assertEqual(pbody["totalActive"], 20)
                self.assertEqual(pbody["registeredCount"], 3)
                self.assertEqual(pbody["defaultCa1Count"], 17)
                self.assertEqual(len(pbody["unregisteredStaff"]), 17)

                r_xlsx = self.client.get(
                    "/api/dashboard/lich-truc/export?year=2026&month=11&doi_truong=Nguy%E1%BB%85n+H%E1%BB%93ng+Phong&apply_default_ca1=1"
                )
                self.assertEqual(r_xlsx.status_code, 200)
                self.assertIn("spreadsheetml.sheet", r_xlsx.content_type)
                wb = openpyxl.load_workbook(io.BytesIO(r_xlsx.data), data_only=True)
                self.assertEqual(wb.sheetnames, ["Lich_Truc", "Tong_Hop"])
                ws = wb["Lich_Truc"]
                # 3 dòng header + 20 dòng NS = 23 dòng
                self.assertEqual(ws.max_row, 23)
                self.assertEqual(ws.cell(row=3, column=1).value, "Mail")
                self.assertEqual(ws.cell(row=3, column=6).value, "Day1")
                self.assertEqual(ws.cell(row=3, column=37).value, "Months")
                self.assertEqual(ws.cell(row=3, column=38).value, "Years")
                # Dòng thứ 4+3 = dòng 7 là NS mặc định CA1 đầu tiên -> Day1..Day30 = CA1, Day31 = None/""
                self.assertEqual(ws.cell(row=7, column=6).value, "CA1")
                self.assertEqual(ws.cell(row=7, column=35).value, "CA1")
                self.assertIn(ws.cell(row=7, column=36).value, (None, ""))

                # Trường hợp 4: Up lên Google Sheet (chưa cấu hình -> 400; có webhook -> 200 & gửi đúng 17 dòng 38 cột)
                with patch.dict(os.environ, {"LICH_TRUC_WEBHOOK_URL": "", "GOOGLE_SERVICE_ACCOUNT_FILE": "", "GOOGLE_SERVICE_ACCOUNT_JSON": ""}, clear=False):
                    r_no_cfg = self.client.post(
                        "/api/dashboard/lich-truc/sync-sheet",
                        json={"year": 2026, "month": 11, "doiTruong": "Nguyễn Hồng Phong"},
                        headers={"Origin": "http://localhost"},
                    )
                    self.assertEqual(r_no_cfg.status_code, 400)
                    self.assertIn("SHEET_WRITE_NOT_CONFIGURED", r_no_cfg.get_json()["error"])

                captured = {}

                class _FakeResp:
                    status_code = 200
                    text = '{"ok": true, "appended": 17, "skipped": 0}'

                    def json(self):
                        return {"ok": True, "appended": 17, "skipped": 0}

                def fake_post(url, json=None, timeout=30):
                    captured["url"] = url
                    captured["payload"] = json
                    return _FakeResp()

                with (
                    patch.dict(os.environ, {"LICH_TRUC_WEBHOOK_URL": "https://script.google.com/macros/s/test/exec"}, clear=False),
                    patch.object(svc.requests, "post", side_effect=fake_post),
                ):
                    r_sync = self.client.post(
                        "/api/dashboard/lich-truc/sync-sheet",
                        json={"year": 2026, "month": 11, "doiTruong": "Nguyễn Hồng Phong"},
                        headers={"Origin": "http://localhost"},
                    )
                    self.assertEqual(r_sync.status_code, 200)
                    sbody = r_sync.get_json()
                    self.assertTrue(sbody["ok"])
                    self.assertEqual(sbody["uploadedCount"], 17)
                    self.assertEqual(len(captured["payload"]["rows"]), 17)
                    # Mỗi dòng đúng chuẩn 38 cột (5 info + 31 ngày + tháng + năm)
                    first_row = captured["payload"]["rows"][0]
                    self.assertEqual(len(first_row), 38)
                    self.assertEqual(first_row[5:35], ["CA1"] * 30)
                    self.assertEqual(first_row[35], "")
                    self.assertEqual(first_row[36], "11")
                    self.assertEqual(first_row[37], "2026")


if __name__ == "__main__":
    unittest.main()

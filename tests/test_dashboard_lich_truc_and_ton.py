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


if __name__ == "__main__":
    unittest.main()

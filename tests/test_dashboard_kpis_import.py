"""Unit tests cho Dashboard KPIs Auto-Import, dedup 5/3 cột, INSERT ONLY, Chức danh RBAC & lịch định kỳ kép."""

from __future__ import annotations

import io
import os
import sys
import tempfile
import unittest
from datetime import date, datetime
from unittest.mock import patch

import pandas as pd
from flask import Flask

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from modules import dashboard_api, dashboard_kpis_importer as imp, dashboard_kpis_service as svc


class _FakeCursor:
    def __init__(self, conn: "_FakePgConn"):
        self.conn = conn
        self._rows = []

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def execute(self, sql: str, params=None):
        sql_up = sql.strip().upper()
        self.conn.executed_sql.append(sql)
        # Bất biến an toàn: TUYỆT ĐỐI không bao giờ chạy DELETE / TRUNCATE / DROP
        for forbidden in ("DELETE FROM", "TRUNCATE", "DROP TABLE"):
            if forbidden in sql_up:
                raise AssertionError(f"Cấm thực thi SQL nguy hiểm: {sql}")

        if "INFORMATION_SCHEMA.COLUMNS" in sql_up:
            tbl = params[0]
            self._rows = [(c,) for c in self.conn.tables.get(tbl, {}).get("cols", [])]
        elif sql_up.startswith("SELECT COUNT(*) FROM"):
            tbl = sql.split('"')[1]
            self._rows = [(len(self.conn.tables.get(tbl, {}).get("rows", [])),)]
        elif sql_up.startswith("SELECT "):
            tbl = sql.split('"')[-2]
            tbl_info = self.conn.tables.get(tbl, {"cols": [], "rows": []})
            cols = tbl_info["cols"]
            # Trích danh sách cột được SELECT
            select_part = sql[len("SELECT "):sql.upper().index(" FROM ")]
            wanted = [p.strip().strip('"') for p in select_part.split(",")]
            out = []
            for r in tbl_info["rows"]:
                rec = dict(zip(cols, r))
                out.append(tuple("" if w == "''" else rec.get(w, "") for w in wanted))
            self._rows = out
        elif sql_up.startswith("CREATE TABLE"):
            pass
        elif sql_up.startswith("INSERT INTO"):
            # execute_values gọi execute với nhiều VALUES
            tbl = sql.split('"')[1]
            self.conn.insert_calls.append((tbl, sql, params))
            self._rows = []

    def fetchall(self):
        return list(self._rows)

    def fetchone(self):
        return self._rows[0] if self._rows else None


class _FakePgConn:
    def __init__(self, tables: dict[str, dict]):
        self.tables = tables
        self.executed_sql: list[str] = []
        self.insert_calls: list[tuple] = []
        self.committed = False
        self.rolled_back = False

    def cursor(self):
        return _FakeCursor(self)

    def commit(self):
        self.committed = True

    def rollback(self):
        self.rolled_back = True

    def close(self):
        pass


def _df_to_xlsx_bytes(df: pd.DataFrame) -> bytes:
    buf = io.BytesIO()
    with pd.ExcelWriter(buf, engine="openpyxl") as w:
        df.to_excel(w, index=False)
    return buf.getvalue()


class TestDashboardKpisImporter(unittest.TestCase):
    def test_01_cross_dataset_guard_and_summary_rejection(self):
        # File BT nạp nhầm vào TK -> phải chặn
        bt_df = pd.DataFrame([{
            "Số HĐ": "SG01BT001",
            "Nhân viên": "PNC01.NV01",
            "TG Tạo": "01/11/2026 08:00:00",
            "TG Hoàn Tất": "01/11/2026 10:00:00",
            "Đúng hẹn": "1",
        }])
        res_wrong_tk = imp.import_dataset_bytes(_df_to_xlsx_bytes(bt_df), "bt.xlsx", target="tk", reload_after=False)
        self.assertFalse(res_wrong_tk["ok"])
        self.assertIn("Bảo Trì", res_wrong_tk["error"])

        # File TK nạp nhầm vào BT -> phải chặn
        tk_df = pd.DataFrame([{
            "Số hợp đồng": "SG01TK001",
            "Nhân viên": "PNC01.NV01",
            "TG tạo PTC": "01/11/2026 08:00:00",
            "Ngày hoàn tất PTC": "01/11/2026 12:00:00",
            "Đúng hẹn": "1",
        }])
        res_wrong_bt = imp.import_dataset_bytes(_df_to_xlsx_bytes(tk_df), "tk.xlsx", target="bt", reload_after=False)
        self.assertFalse(res_wrong_bt["ok"])
        self.assertIn("Triển Khai", res_wrong_bt["error"])

        # File Summary 2 dòng -> phải chặn
        sum_df = pd.DataFrame([
            {"Vùng/Đối tác": "07.Ho Chi Minh", "Tổng": "272"},
            {"Vùng/Đối tác": "Tổng", "Tổng": "272"},
        ])
        res_sum = imp.import_dataset_bytes(_df_to_xlsx_bytes(sum_df), "summary.xlsx", target="tk", reload_after=False)
        self.assertFalse(res_sum["ok"])

    def test_02_html_table_xls_and_header_autodetect(self):
        html_bytes = """
        <html><body>
        <table>
          <tr><td>BÁO CÁO ĐÚNG HẸN TRIỂN KHAI</td></tr>
          <tr><td>Đối tác: Phương Nam-01</td></tr>
          <tr><th>STT</th><th>Số HĐ</th><th>Nhân viên</th><th>TG tạo PTC</th><th>Ngày hoàn tất PTC</th><th>Loại giao dịch</th><th>Gói dịch vụ</th><th>Số lần đúng hẹn</th></tr>
          <tr><td>1</td><td>SGG99999</td><td>pnc01.nv01</td><td>01/11/2026 08:00:00</td><td>01/11/2026 11:00:00</td><td>Triển khai mới</td><td>offnet</td><td>1</td></tr>
        </table>
        </body></html>
        """.encode("utf-8")
        df = imp.read_any_dataframe(html_bytes, "export_inside.xls")
        self.assertEqual(len(df), 1)
        self.assertIn("Số HĐ", df.columns)

        df_ready, err = imp._validate_and_prepare(df, "tk")
        self.assertIsNone(err)
        assert df_ready is not None
        self.assertEqual(df_ready.iloc[0]["Nhân viên"], "PNC01.NV01")
        self.assertTrue(bool(df_ready.iloc[0]["is_gsafe"]))
        self.assertEqual(int(df_ready.iloc[0]["dung_hen"]), 1)
        self.assertAlmostEqual(float(df_ready.iloc[0]["rt_hours"]), 3.0, places=2)

    def test_03_tk_5col_dedup_and_insert_only_no_delete(self):
        pg_cols = [
            "Số_hợp_đồng", "Chi_nhánh", "Nhân_viên", "TG_tạo_PTC",
            "Ngày_hoàn_tất_PTC", "Loại_giao_dịch", "Gói_dịch_vụ", "Đúng_hẹn",
            "is_gsafe", "is_swap", "dung_hen", "dt_complete", "dt_created", "date_complete", "rt_hours",
        ]
        existing_row = (
            "SG01H0001", "CN1", "PNC01.NV01", "01/11/2026 08:00:00",
            "01/11/2026 12:00:00", "Triển khai mới", "Giga", "1",
            "False", "False", "1", "2026-11-01 12:00:00", "2026-11-01 08:00:00", "2026-11-01", "4.0",
        )
        fake_conn = _FakePgConn({"tk": {"cols": pg_cols, "rows": [existing_row]}})

        # 3 dòng incoming:
        # - dòng 1: trùng y hệt 5 cột với DB -> bỏ qua
        # - dòng 2: cùng HĐ + NV nhưng khác Ngày hoàn tất PTC -> PHẢI thêm mới (đúng rule 5 cột)
        # - dòng 3: trùng nội bộ với dòng 2 -> bỏ qua
        inc_df = pd.DataFrame([
            {
                "Số HĐ": "SG01H0001", "Chi Nhánh": "CN1", "Nhân viên": "pnc01.nv01",
                "TG tạo PTC": "01/11/2026 08:00:00", "Ngày hoàn tất PTC": "01/11/2026 12:00:00",
                "Loại giao dịch": "Triển khai mới", "Gói dịch vụ": "Giga", "Số lần đúng hẹn": "1",
            },
            {
                "Số HĐ": "SG01H0001", "Chi Nhánh": "CN1", "Nhân viên": "pnc01.nv01",
                "TG tạo PTC": "02/11/2026 08:00:00", "Ngày hoàn tất PTC": "02/11/2026 14:00:00",
                "Loại giao dịch": "Swap Modem", "Gói dịch vụ": "Giga", "Số lần đúng hẹn": "1",
            },
            {
                "Số HĐ": "SG01H0001", "Chi Nhánh": "CN1", "Nhân viên": "PNC01.NV01",
                "TG tạo PTC": "02/11/2026 08:00:00", "Ngày hoàn tất PTC": "02/11/2026 14:00:00",
                "Loại giao dịch": "SWAP MODEM", "Gói dịch vụ": "Giga", "Số lần đúng hẹn": "1",
            },
        ])

        captured = {}

        def _fake_exec_values(cur, sql, values, page_size=1000):
            captured["sql"] = sql
            captured["values"] = list(values)
            cur.execute(sql, values)

        with patch.object(imp, "execute_values", side_effect=_fake_exec_values):
            res = imp.import_dataset_bytes(
                _df_to_xlsx_bytes(inc_df),
                "tk_inside.xlsx",
                target="tk",
                conn_factory=lambda: fake_conn,
                reload_after=False,
            )

        self.assertTrue(res["ok"], res)
        self.assertEqual(res["added"], 1)
        self.assertEqual(res["skipped"], 2)
        self.assertEqual(res["db_total"], 2)
        self.assertTrue(fake_conn.committed)
        self.assertEqual(len(captured["values"]), 1)
        # Kiểm tra không hề có DELETE/TRUNCATE/DROP trong SQL đã thực thi
        self.assertFalse(any("DELETE" in s.upper() for s in fake_conn.executed_sql))
        # Kiểm tra cột is_swap = True ở dòng mới thêm
        inserted_cols = [c.strip().strip('"') for c in captured["sql"].split("(")[1].split(")")[0].split(",")]
        row_map = dict(zip(inserted_cols, captured["values"][0]))
        self.assertEqual(row_map["Số_hợp_đồng"], "SG01H0001")
        self.assertEqual(row_map["is_swap"], "True")
        self.assertEqual(row_map["rt_hours"], "6.0")

    def test_04_bt_5col_dedup_and_cll30n_3col_dedup(self):
        bt_cols = [
            "Số_HĐ", "Nhân_viên", "TG_Tạo", "TG_Hoàn_Tất", "Thời_gian_hẹn",
            "Đúng_hẹn", "dung_hen", "dt_complete", "dt_created", "date_complete", "rt_hours",
        ]
        bt_existing = (
            "SG01B0001", "PNC01.NV02", "01/11/2026 09:00:00", "01/11/2026 11:00:00",
            "01/11/2026 12:00:00", "1", "1", "2026-11-01 11:00:00", "2026-11-01 09:00:00", "2026-11-01", "2.0",
        )
        fake_bt = _FakePgConn({"bt": {"cols": bt_cols, "rows": [bt_existing]}})
        bt_inc = pd.DataFrame([
            {
                "Số HĐ": "SG01B0001", "Nhân viên": "pnc01.nv02", "TG Tạo": "01/11/2026 09:00:00",
                "TG Hoàn Tất": "01/11/2026 11:00:00", "Thời gian hẹn": "01/11/2026 12:00:00", "Đúng hẹn": "1",
            },
            {
                "Số HĐ": "SG01B0002", "Nhân viên": "pnc01.nv02", "TG Tạo": "02/11/2026 09:00:00",
                "TG Hoàn Tất": "02/11/2026 15:00:00", "Thời gian hẹn": "02/11/2026 16:00:00", "Đúng hẹn": "1",
            },
        ])
        with patch.object(imp, "execute_values", side_effect=lambda cur, sql, vals, page_size=1000: cur.execute(sql, vals)):
            res_bt = imp.import_dataset_bytes(
                _df_to_xlsx_bytes(bt_inc), "bt.xlsx", target="bt", conn_factory=lambda: fake_bt, reload_after=False
            )
        self.assertTrue(res_bt["ok"], res_bt)
        self.assertEqual(res_bt["added"], 1)
        self.assertEqual(res_bt["skipped"], 1)

        # CLL30N: lọc giữ chỉ is_cll30n == True, tính is_clps_7n_bt, dedup 3 cột (Số HĐ, Nhân viên, date_complete)
        cll_cols = [imp._clean_pg_col(c) for c in imp._CLL30N_CANONICAL_COLS]
        cll_existing = (
            "SG01C0001", "KH A", "PNC01.NV03", "01/11/2026 10:00:00",
            "03/11/2026 09:00:00", "03/11/2026 12:00:00", "Mất tín hiệu", "Hàn cáp",
            "2026-11-03", "2026-11-03 12:00:00", "2026-11-03 09:00:00", "True", "True", "2",
        )
        fake_cll = _FakePgConn({"cll30n": {"cols": cll_cols, "rows": [cll_existing]}})
        cll_inc = pd.DataFrame([
            # Dòng trùng 3 cột với DB -> skip
            {
                "Số HĐ": "SG01C0001", "Khách Hàng": "KH A", "Nhân viên": "pnc01.nv03",
                "Tg hoàn tất": "01/11/2026 10:00:00", "Tg tạo CLPS": "03/11/2026 09:00:00",
                "Tg hoàn tất CLPS": "03/11/2026 12:00:00", "Số lần lặp": "2",
            },
            # Dòng không lặp (so_lan_lap = 1, không có ca trước) -> bị loại khỏi CLL30N
            {
                "Số HĐ": "SG01C9999", "Khách Hàng": "KH Z", "Nhân viên": "pnc01.nv03",
                "Tg hoàn tất": "05/11/2026 10:00:00", "Tg tạo CLPS": "",
                "Tg hoàn tất CLPS": "", "Số lần lặp": "1",
            },
            # Dòng mới hợp lệ (so_lan_lap = 2, gap = 2 ngày <= 7 -> is_clps_7n_bt=True) -> insert
            {
                "Số HĐ": "SG01C0002", "Khách Hàng": "KH B", "Nhân viên": "pnc01.nv03",
                "Tg hoàn tất": "10/11/2026 10:00:00", "Tg tạo CLPS": "12/11/2026 09:00:00",
                "Tg hoàn tất CLPS": "12/11/2026 12:00:00", "Số lần lặp": "2",
            },
        ])
        captured_cll = {}

        def _cap_cll(cur, sql, vals, page_size=1000):
            captured_cll["vals"] = list(vals)
            cur.execute(sql, vals)

        with patch.object(imp, "execute_values", side_effect=_cap_cll):
            res_cll = imp.import_dataset_bytes(
                _df_to_xlsx_bytes(cll_inc), "cll.xlsx", target="cll30n", conn_factory=lambda: fake_cll, reload_after=False
            )
        self.assertTrue(res_cll["ok"], res_cll)
        self.assertEqual(res_cll["added"], 1)
        self.assertEqual(len(captured_cll["vals"]), 1)
        self.assertEqual(len(captured_cll["vals"][0]), 14)

    def test_05_chuc_danh_rbac_from_sheet_hr(self):
        fake_hr = pd.DataFrame([
            {"Mã NV": "00138378", "Họ Tên NV": "Nguyễn Hồng Phong", "Chức danh": "Đội trưởng Triển khai bảo trì"},
            {"Mã NV": "00100001", "Họ Tên NV": "Trần Quản Lý", "Chức danh": "QL Quản lý đối tác"},
            {"Mã NV": "00350282", "Họ Tên NV": "Lê Kỹ Thuật", "Chức danh": "CB Kỹ thuật TKBT"},
            {"Mã NV": "00200002", "Họ Tên NV": "Phạm Chi Nhánh", "Chức danh": "QL Chi nhánh"},
        ])
        with patch.object(svc, "ensure_datasets_loaded", return_value={"hr_df": fake_hr}):
            cd1, ok1 = svc.resolve_user_chuc_danh(ma_nv="138378", name="Nguyễn Hồng Phong")
            self.assertTrue(ok1)
            self.assertEqual(cd1, "Đội trưởng Triển khai bảo trì")

            cd2, ok2 = svc.resolve_user_chuc_danh(ma_nv="00100001", name="Trần Quản Lý")
            self.assertTrue(ok2)
            self.assertEqual(cd2, "QL Quản lý đối tác")

            cd3, ok3 = svc.resolve_user_chuc_danh(ma_nv="350282", name="Lê Kỹ Thuật")
            self.assertFalse(ok3)
            self.assertEqual(cd3, "CB Kỹ thuật TKBT")

            cd4, ok4 = svc.resolve_user_chuc_danh(ma_nv="200002", name="Phạm Chi Nhánh")
            self.assertFalse(ok4)
            self.assertEqual(cd4, "QL Chi nhánh")

    def test_06_date_range_and_dual_scheduler(self):
        # Ngày 1 đầu tháng -> tự lấy trọn tháng trước từ ngày 1 đến ngày cuối tháng trước
        self.assertEqual(imp.default_kpi_date_range(date(2026, 12, 1)), (date(2026, 11, 1), date(2026, 11, 30)))
        self.assertEqual(imp.default_kpi_date_range(date(2026, 11, 1)), (date(2026, 10, 1), date(2026, 10, 31)))
        self.assertEqual(imp.default_kpi_date_range(date(2027, 1, 1)), (date(2026, 12, 1), date(2026, 12, 31)))
        self.assertEqual(imp.default_kpi_date_range(date(2027, 3, 1)), (date(2027, 2, 1), date(2027, 2, 28)))
        self.assertEqual(imp.default_kpi_date_range(date(2028, 3, 1)), (date(2028, 2, 1), date(2028, 2, 29)))
        # Từ ngày 2 trở đi -> quay lại từ ngày 1 tháng hiện tại đến ngày hiện tại
        self.assertEqual(imp.default_kpi_date_range(date(2026, 12, 2)), (date(2026, 12, 1), date(2026, 12, 2)))
        self.assertEqual(imp.default_kpi_date_range(date(2026, 11, 26)), (date(2026, 11, 1), date(2026, 11, 26)))

        self.assertEqual(imp.normalize_daily_times(["19:00", "8:00", "bad", "08:00", "13:30"]), ["08:00", "13:30", "19:00"])

        now_vn = datetime(2026, 11, 26, 13, 0, 0, tzinfo=imp.VN_TZ)
        cfg = {
            "intervalEnabled": True,
            "intervalMinutes": 120,
            "dailyEnabled": True,
            "dailyTimes": ["08:00", "13:30", "19:00"],
        }
        nxt, reason = imp.compute_next_schedule_run(cfg, now_vn, last_interval_ts=100.0, now_mono=100.0)
        self.assertEqual(nxt, datetime(2026, 11, 26, 13, 30, 0, tzinfo=imp.VN_TZ))
        self.assertIn("13:30", reason)

    def test_07_api_endpoints_enforce_chuc_danh_rbac(self):
        app = Flask(__name__)
        app.register_blueprint(dashboard_api.dashboard_bp)
        client = app.test_client()

        with tempfile.TemporaryDirectory() as tmpdir, \
             patch.object(dashboard_api, "_check_post_csrf", return_value=True), \
             patch.object(imp.config, "get_app_dir", return_value=tmpdir):
            # 1. Nhân viên kỹ thuật -> 403 trên mọi endpoint ghi/chạy import
            with patch.object(
                dashboard_api,
                "_verify_current_session",
                return_value=({"email": "ktv@fpt.net", "name": "Lê Kỹ Thuật", "role": "Admin"}, "ktv@fpt.net"),
            ), patch.object(svc, "resolve_user_chuc_danh", return_value=("CB Kỹ thuật TKBT", False)):
                r_cfg = client.post("/api/dashboard/kpis/auto-import/config", json={"intervalEnabled": True})
                self.assertEqual(r_cfg.status_code, 403)
                r_run = client.post("/api/dashboard/kpis/auto-import/run", json={})
                self.assertEqual(r_run.status_code, 403)
                r_st = client.get("/api/dashboard/kpis/auto-import/status")
                self.assertEqual(r_st.status_code, 200)
                self.assertFalse(r_st.get_json()["can_import"])

            # 2. Đội trưởng Triển khai bảo trì -> được phép lưu cấu hình lịch định kỳ kép
            with patch.object(
                dashboard_api,
                "_verify_current_session",
                return_value=({"email": "dt@fpt.net", "name": "Nguyễn Hồng Phong", "role": "User"}, "dt@fpt.net"),
            ), patch.object(svc, "resolve_user_chuc_danh", return_value=("Đội trưởng Triển khai bảo trì", True)), \
               patch.object(imp, "ensure_kpi_auto_scheduler_started"):
                r_ok = client.post(
                    "/api/dashboard/kpis/auto-import/config",
                    json={
                        "partner": "Phương Nam-01",
                        "intervalEnabled": True,
                        "intervalMinutes": 90,
                        "dailyEnabled": True,
                        "dailyTimes": ["08:00", "13:30", "19:00"],
                    },
                )
                self.assertEqual(r_ok.status_code, 200)
                body = r_ok.get_json()
                self.assertTrue(body["ok"])
                self.assertTrue(body["can_import"])
                self.assertEqual(body["config"]["intervalMinutes"], 90)
                self.assertEqual(body["config"]["dailyTimes"], ["08:00", "13:30", "19:00"])


class TestInsideKpiTabSwitchAndRecovery(unittest.TestCase):
    def test_top_tab_and_dropdown_js_do_not_drop_scrolled_elements(self):
        from modules import inside_import as ii

        # Không còn điều kiện r.top < 0 làm mất tab BẢO TRÌ sau khi TK cuộn xuống Xuất Excel
        self.assertNotIn("r.top < 0", ii._KPI_CLICK_TOP_TAB_JS)
        self.assertIn("window.scrollTo(0, 0)", ii._KPI_CLICK_TOP_TAB_JS)
        self.assertIn("inTabBar", ii._KPI_CLICK_TOP_TAB_JS)
        self.assertNotIn("r.top < 0", ii._KPI_SELECT_DROPDOWN_JS)
        self.assertNotIn("wr.top < 0", ii._KPI_SELECT_DROPDOWN_JS)
        self.assertIn("docTop", ii._KPI_SELECT_DROPDOWN_JS)

    def test_ensure_report_tab_recovers_by_renavigating_and_reselecting_partner(self):
        from modules import inside_import as ii

        class _FakeDriver:
            current_url = "http://inside.fpt.net/default.asp"
            window_handles = ["main"]

            class _SwitchTo:
                def default_content(self):
                    return None

                def window(self, h):
                    return None

            switch_to = _SwitchTo()

        logs: list[str] = []
        click_results = iter([False, True])

        with (
            patch.object(ii, "_kpi_click_top_tab", side_effect=lambda *a, **kw: next(click_results)),
            patch.object(ii, "_shot") as m_shot,
            patch.object(ii.inside_fpt, "navigate_to_bao_cao", return_value=(True, "OK")) as m_nav,
            patch.object(ii, "_kpi_select_dropdown", return_value=(True, "Phương Nam-01 (kendo)")) as m_sel,
            patch.object(ii.time, "sleep", return_value=None),
        ):
            ok = ii._kpi_ensure_report_tab(
                _FakeDriver(),
                "BẢO TRÌ",
                "Phương Nam-01",
                "bt",
                lambda msg, level="info": logs.append(f"{level}:{msg}"),
            )

        self.assertTrue(ok)
        m_shot.assert_called_once()
        m_nav.assert_called_once()
        m_sel.assert_called_once()
        self.assertTrue(any("tự động mở lại trang Báo cáo" in x for x in logs))

    def test_ensure_main_window_closes_stray_blank_tab(self):
        from modules import inside_import as ii

        closed: list[str] = []
        switched: list[str] = []

        class _FakeDriver:
            window_handles = ["main", "blank_dl"]
            current_url = "http://inside.fpt.net/default.asp"

            def __init__(self):
                self._cur = "main"
                outer = self

                class _SwitchTo:
                    def window(self_inner, h):
                        outer._cur = h
                        switched.append(h)
                        outer.current_url = "about:blank" if h == "blank_dl" else "http://inside.fpt.net/default.asp"

                self.switch_to = _SwitchTo()

            def close(self):
                closed.append(self._cur)

        drv = _FakeDriver()
        with patch.object(ii, "_accept_alerts", return_value=False):
            ii._kpi_ensure_main_window(drv)

        self.assertEqual(closed, ["blank_dl"])
        self.assertEqual(switched[-1], "main")


if __name__ == "__main__":
    unittest.main()

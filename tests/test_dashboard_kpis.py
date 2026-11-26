import os
import unittest
from unittest.mock import patch

import pandas as pd

import app as app_module
from modules import dashboard_kpis_service as kpi_svc


def _seed_synthetic_kpi_state():
    hr_df = pd.DataFrame([
        {
            "Inside Account": "PNC01.NVA",
            "Họ Tên NV": "Nguyen Van A",
            "Mã NV": "100001",
            "Họ tên Đội trưởng": "Nguyễn Hồng Phong",
            "Vùng": "SG01",
            "Đối tác": "Phương Nam-01",
            "Block": "Phuong Long Truong-001",
            "Chức danh": "KTV",
            "Tình trạng Hợp đồng": "Active",
        },
        {
            "Inside Account": "PNC01.TVB",
            "Họ Tên NV": "Tran Van B",
            "Mã NV": "100002",
            "Họ tên Đội trưởng": "Đội Trưởng B",
            "Vùng": "SG01",
            "Đối tác": "Phương Nam-01",
            "Block": "Phuong Phuoc Long-002",
            "Chức danh": "KTV",
            "Tình trạng Hợp đồng": "Active",
        },
    ])

    tk_raw = pd.DataFrame([
        # Valid TK #1 (10h, đúng hẹn)
        {
            "Số hợp đồng": "SGHD001",
            "Tên khách hàng": "KH 1",
            "Gói dịch vụ": "Giga",
            "Loại giao dịch": "Lắp mới",
            "TG tạo PTC": "05/11/2026 08:00:00",
            "Ngày hoàn tất PTC": "05/11/2026 18:00:00",
            "Nhân viên": "PNC01.NVA",
            "Đúng hẹn": 1,
            "Block": "Phuong Long Truong-001",
        },
        # Valid TK #2 (80h -> >72H, trễ hẹn)
        {
            "Số hợp đồng": "SGHD002",
            "Tên khách hàng": "KH 2",
            "Gói dịch vụ": "Sky",
            "Loại giao dịch": "Lắp mới",
            "TG tạo PTC": "01/11/2026 08:00:00",
            "Ngày hoàn tất PTC": "04/11/2026 16:00:00",
            "Nhân viên": "PNC01.NVA",
            "Đúng hẹn": 0,
            "Block": "Phuong Long Truong-001",
        },
        # Swap -> loại khỏi tk_valid nhưng đếm vào tk_swap_volume
        {
            "Số hợp đồng": "SGHD003",
            "Tên khách hàng": "KH Swap",
            "Gói dịch vụ": "Giga",
            "Loại giao dịch": "Swap Modem",
            "TG tạo PTC": "06/11/2026 08:00:00",
            "Ngày hoàn tất PTC": "06/11/2026 10:00:00",
            "Nhân viên": "PNC01.NVA",
            "Đúng hẹn": 1,
            "Block": "Phuong Long Truong-001",
        },
        # Gsafe (SGG + offnet) -> loại khỏi tk_valid
        {
            "Số hợp đồng": "SGG9999",
            "Tên khách hàng": "KH Gsafe",
            "Gói dịch vụ": "Offnet",
            "Loại giao dịch": "Lắp mới",
            "TG tạo PTC": "06/11/2026 08:00:00",
            "Ngày hoàn tất PTC": "06/11/2026 10:00:00",
            "Nhân viên": "PNC01.NVA",
            "Đúng hẹn": 1,
            "Block": "Phuong Long Truong-001",
        },
        # Prepaid Wifi -> loại khỏi tk_valid và BT của HĐ này cũng loại khỏi bt (giữ trong kh_cls)
        {
            "Số hợp đồng": "SGPP001",
            "Tên khách hàng": "KH Prepaid",
            "Gói dịch vụ": "Prepaid Wifi",
            "Loại giao dịch": "Lắp mới",
            "TG tạo PTC": "06/11/2026 08:00:00",
            "Ngày hoàn tất PTC": "06/11/2026 09:00:00",
            "Nhân viên": "PNC01.TVB",
            "Đúng hẹn": 1,
            "Block": "Phuong Phuoc Long-002",
        },
    ])

    bt_raw = pd.DataFrame([
        # BT cho SGHD001 tạo sau hoàn tất TK 2 ngày -> kích hoạt CLPN 7N TK cho PNC01.NVA!
        {
            "Số HĐ": "SGHD001",
            "Tên Khách Hàng": "KH 1",
            "Nhân viên": "PNC01.TVB",
            "TG Tạo": "07/11/2026 18:00:00",
            "TG Hoàn Tất": "07/11/2026 22:00:00",
            "Đúng hẹn": 1,
            "Tình trang lên phiếu": "Mất mạng",
            "Lý do": "Đứt dây",
            "Block": "Phuong Phuoc Long-002",
        },
        # BT > 24H cho PNC01.NVA
        {
            "Số HĐ": "SGBT100",
            "Tên Khách Hàng": "KH BT",
            "Nhân viên": "PNC01.NVA",
            "TG Tạo": "08/11/2026 08:00:00",
            "TG Hoàn Tất": "09/11/2026 14:00:00",
            "Đúng hẹn": 1,
            "Tình trang lên phiếu": "Suy hao cao",
            "Lý do": "Đầu nối",
            "Block": "Phuong Long Truong-001",
        },
        # BT thuộc HĐ Prepaid Wifi SGPP001 -> loại khỏi bt_volume nhưng vẫn nằm trong kh_cls_count
        {
            "Số HĐ": "SGPP001",
            "Tên Khách Hàng": "KH Prepaid",
            "Nhân viên": "PNC01.TVB",
            "TG Tạo": "09/11/2026 08:00:00",
            "TG Hoàn Tất": "09/11/2026 10:00:00",
            "Đúng hẹn": 1,
            "Tình trang lên phiếu": "Prepaid",
            "Lý do": "Khác",
            "Block": "Phuong Phuoc Long-002",
        },
    ])

    cll_raw = pd.DataFrame([
        {
            "Số HĐ": "SGBT100",
            "Khách Hàng": "KH BT",
            "Nhân viên": "PNC01.NVA",
            "Tg hoàn tất": "05/11/2026 10:00:00",
            "Tg tạo CLPS": "09/11/2026 08:00:00",
            "Tg hoàn tất CLPS": "09/11/2026 14:00:00",
            "tinh_trang_dau_vao": "Mất tín hiệu",
            "huong_xu_ly": "Hàn cáp",
            "date_complete": pd.Timestamp("2026-11-09"),
            "dt_complete": pd.Timestamp("2026-11-09 14:00:00"),
            "dt_created": pd.Timestamp("2026-11-09 08:00:00"),
            "is_clps_7n_bt": True,
            "is_cll30n": True,
            "so_lan_lap": 2,
        }
    ])

    tk_df = kpi_svc._enrich_tk_df(tk_raw)
    bt_df = kpi_svc._enrich_bt_df(bt_raw)
    cll_df = kpi_svc._enrich_cll30n_df(cll_raw)
    clpn_pairs = kpi_svc._build_clpn7n_tk(tk_df, bt_df)
    meta = kpi_svc._build_metadata_in_memory(hr_df, tk_df, bt_df, cll_df)

    return {
        "loaded_ts": 9999999999.0,
        "data_version": 99,
        "last_sync_time": "26/11/2026 14:30:00",
        "hr_df": hr_df,
        "tk_df": tk_df,
        "bt_df": bt_df,
        "cll30n_df": cll_df,
        "clpn7n_pairs": clpn_pairs,
        "prepaid_contracts": {"SGPP001"},
        **meta,
    }


def _fake_dv_cache():
    rows = [
        {
            "ktv_raw": "PNC01.NVA",
            "account_suffix": "NVA",
            "tong_hoa_don": 100.0,
            "ti_le_da_tt": 96.5,
            "roi_mang_kh": 10.0,
            "roi_mang_du_kien": 8.0,
            "pct_rm_hien_tai": 1.2,
        }
    ]
    return {
        "ts": 9999999999.0,
        "rows": rows,
        "map": {"NVA": rows[0]},
        "updated_at": "26/11/2026 14:30:00",
    }


class TestDashboardKpis(unittest.TestCase):
    def setUp(self):
        self.client = app_module.app.test_client()
        self.fake_state = _seed_synthetic_kpi_state()
        self.fake_dv = _fake_dv_cache()
        kpi_svc._report_cache.clear()

    def test_01_auth_and_public_edition_guards(self):
        self.assertEqual(self.client.get("/api/dashboard/kpis/options").status_code, 401)
        self.assertEqual(self.client.get("/api/dashboard/kpis/report").status_code, 401)
        with patch.dict(os.environ, {"PUBLIC_EDITION": "1"}, clear=False):
            self.assertEqual(self.client.get("/api/dashboard/kpis/report").status_code, 404)

    def test_02_kpi_formulas_exclusions_and_dv_join(self):
        with (
            patch.object(kpi_svc, "ensure_datasets_loaded", return_value=self.fake_state),
            patch.object(kpi_svc, "fetch_dich_vu_data", return_value=self.fake_dv),
            patch.object(app_module, "_verify_current_session", return_value=({"email": "u@test", "role": "User"}, None)),
            patch("modules.dashboard_api._verify_current_session", return_value=({"email": "u@test", "role": "User"}, None)),
        ):
            res = self.client.get("/api/dashboard/kpis/report?start_date=2026-11-01&end_date=2026-11-25")
            self.assertEqual(res.status_code, 200)
            body = res.get_json()
            self.assertTrue(body["ok"])
            s = body["overall_summary"]

            # TK: 5 total (2 valid + 1 swap + 1 gsafe + 1 prepaid)
            self.assertEqual(s["tk_total_volume"], 5)
            self.assertEqual(s["tk_volume_kpi"], 2)
            self.assertEqual(s["tk_swap_volume"], 1)
            self.assertEqual(s["tk_gsafe_volume"], 1)
            self.assertEqual(s["tk_gt_72h"], 1)
            self.assertEqual(s["rt_tk_hours"], 45.0)  # (10 + 80) / 2
            self.assertEqual(s["rt_tk_status"], "FAIL")

            # BT: 3 tổng nhưng 1 Prepaid bị loại -> bt_volume=2, kh_cls_count=3 (tính từ bt_all!)
            self.assertEqual(s["bt_volume"], 2)
            self.assertEqual(s["kh_cls_count"], 3)
            self.assertEqual(s["bt_gt_24h"], 1)
            self.assertEqual(s["rt_bt_hours"], 17.0)  # (4 + 30) / 2

            # CLL30N & CLPS 7N BT: 1/3 = 33.33%
            self.assertEqual(s["cll30n_count"], 1)
            self.assertEqual(s["clps7n_count"], 1)
            self.assertEqual(s["cll30n_pct"], 33.33)
            self.assertEqual(s["clps7n_pct"], 33.33)

            # CLPN 7N TK: SGHD001 (TK hoàn tất 05/11 -> BT tạo 07/11 = 2 ngày <= 7 ngày) -> 1/2 = 50%
            self.assertEqual(s["clpn7n_tk_count"], 1)
            self.assertEqual(s["clpn7n_tk_pct"], 50.0)

            # Đúng hẹn tổng: (1 TK + 2 BT) / (2 TK + 2 BT) = 75.0%
            self.assertEqual(s["total_dung_hen_pct"], 75.0)
            self.assertEqual(s["dung_hen_status"], "FAIL")

            # Kiểm tra gắn KPI Dịch Vụ theo hậu tố NVA
            by_acc = {e["account"]: e for e in body["employees"]}
            self.assertEqual(by_acc["PNC01.NVA"]["dv_ti_le_da_tt"], 96.5)
            self.assertEqual(by_acc["PNC01.NVA"]["dv_pct_rm_hien_tai"], 1.2)
            self.assertIsNone(by_acc["PNC01.TVB"]["dv_ti_le_da_tt"])

            # Kiểm tra lọc theo Đội Trưởng
            res_tl = self.client.get(
                "/api/dashboard/kpis/report?start_date=2026-11-01&end_date=2026-11-25&team_lead=Nguyễn Hồng Phong"
            )
            self.assertEqual(res_tl.status_code, 200)
            tl_body = res_tl.get_json()
            self.assertEqual(len(tl_body["employees"]), 1)
            self.assertEqual(tl_body["employees"][0]["account"], "PNC01.NVA")

    def test_03_employee_details_clpn7n_and_excel_export(self):
        with (
            patch.object(kpi_svc, "ensure_datasets_loaded", return_value=self.fake_state),
            patch.object(kpi_svc, "fetch_dich_vu_data", return_value=self.fake_dv),
            patch.object(app_module, "_verify_current_session", return_value=({"email": "u@test", "role": "User"}, None)),
            patch("modules.dashboard_api._verify_current_session", return_value=({"email": "u@test", "role": "User"}, None)),
        ):
            r_emp = self.client.get("/api/dashboard/kpis/employee/PNC01.NVA?start_date=2026-11-01&end_date=2026-11-25")
            self.assertEqual(r_emp.status_code, 200)
            eb = r_emp.get_json()
            self.assertEqual(len(eb["tk_tickets"]), 4)
            self.assertEqual(len(eb["bt_tickets"]), 1)
            self.assertEqual(len(eb["cll_tickets"]), 1)
            self.assertEqual(len(eb["clps7n_tickets"]), 1)
            self.assertEqual(len(eb["clpn7n_tickets"]), 1)
            self.assertEqual(eb["clpn7n_tickets"][0]["so_hd"], "SGHD001")

            r_clpn = self.client.get("/api/dashboard/kpis/clpn7n-tk?start_date=2026-11-01&end_date=2026-11-25")
            self.assertEqual(r_clpn.status_code, 200)
            self.assertEqual(r_clpn.get_json()["total"], 1)

            r_xlsx = self.client.get("/api/dashboard/kpis/export?mode=all&start_date=2026-11-01&end_date=2026-11-25")
            self.assertEqual(r_xlsx.status_code, 200)
            self.assertTrue(r_xlsx.data.startswith(b"PK"))

            r_xlsx_ph = self.client.get("/api/dashboard/kpis/export?mode=phuong&start_date=2026-11-01&end_date=2026-11-25")
            self.assertEqual(r_xlsx_ph.status_code, 200)
            self.assertTrue(r_xlsx_ph.data.startswith(b"PK"))

    def test_04_hr_reads_only_employee_sheet_and_strips_pii(self):
        fake_headers = [
            "STT", "Vùng", "Đối tác", "Block", "Họ Tên NV", "Mã NV", "Inside Account",
            "Password", "CMND", "Địa chỉ", "Email", "Số điện thoại",
            "Tình trạng Tài khoản", "Tình trạng Hợp đồng", "Chức danh",
            "Tính lương", "Họ tên Đội trưởng",
        ]
        fake_rows = [
            [
                "1", "SG01", "Phương Nam-01", "Phuong Long Truong-001", "Nguyen Van A", "100001", "PNC01.NVA",
                "SECRET_PW", "012345678901", "123 Street", "nva@fpt.net", "0909123456",
                "Active", "Chính thức", "KTV",
                "20000000", "Nguyễn Hồng Phong",
            ]
        ]
        with patch.object(
            kpi_svc.dashboard_ops_service,
            "fetch_google_sheet_table",
            return_value=(fake_headers, fake_rows, 1700000000.0),
        ) as mock_fetch:
            df = kpi_svc._fetch_hr_from_sheet_readonly(force=True)

        mock_fetch.assert_called_once_with(
            "17QLc9SlfpPPrR-d1R2BkBxA7DmCI5ZCuhmQffP5F6pY",
            "32204814",
            force=True,
            ttl=300,
        )
        self.assertEqual(len(df), 1)
        self.assertEqual(df.iloc[0]["Vùng"], "SG01")
        self.assertEqual(df.iloc[0]["Inside Account"], "PNC01.NVA")
        self.assertEqual(df.iloc[0]["Họ tên Đội trưởng"], "Nguyễn Hồng Phong")
        # Tuyệt đối không chứa bất kỳ cột PII nhạy cảm nào
        for forbidden in ("Password", "CMND", "Địa chỉ", "Email", "Số điện thoại", "Tính lương"):
            self.assertNotIn(forbidden, df.columns)


if __name__ == "__main__":
    unittest.main()

import io
import unittest
from datetime import date
from unittest.mock import MagicMock, patch

import openpyxl

import app as app_module
from modules import realtime_progress_service as rt_svc


def _make_xlsx_bytes(headers: list[str], rows: list[list[str]]) -> bytes:
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.append(headers)
    for r in rows:
        ws.append(r)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


class TestRealtimeProgress(unittest.TestCase):
    def setUp(self):
        self.app = app_module.app
        self.client = self.app.test_client()

    def test_01_parse_tk_col_d_and_col_i(self):
        # Cột D (index 3) = Tổ (PNC01.xxx), Cột I (index 8) = Ngày hoàn tất (06-12-2026 08:14:51)
        headers = [
            "STT", "Số hợp đồng", "Đối tác", "Tổ", "Ngày tạo PTC",
            "Tồn ngày", "Tồn giờ", "Tên khách hàng", "Ngày hoàn tất", "Loại giao dịch",
        ]
        raw = _make_xlsx_bytes(
            headers,
            [
                [1, "SGA001", "Phương Nam-01", "pnc01.nhovn", "05-12-2026 08:00:00", 0, 0, "Nguyen A", "06-12-2026 08:14:51", "Triển khai mới"],
                [2, "SGA002", "Phương Nam-01", "PNC01.NHOVN", "05-12-2026 09:00:00", 0, 0, "Tran B", "06-12-2026 10:20:00", "Chuyển địa điểm"],
            ],
        )
        rows = rt_svc.parse_realtime_excel_rows("tk", raw, "tk.xlsx", fallback_date=date(2026, 12, 6))
        self.assertEqual(len(rows), 2)
        self.assertEqual(rows[0]["inside_account"], "PNC01.NHOVN")
        self.assertEqual(rows[0]["ngay_bao_cao"], "2026-12-06")
        self.assertEqual(rows[0]["ngay_hoan_tat"], "06-12-2026 08:14:51")

    def test_02_parse_bt_col_i_and_col_p(self):
        # Cột I (index 8) = Nhân viên (PNC01.xxx), Cột P (index 15) = Ngày hoàn thành (06-12-2026 08:14:51)
        headers = [f"Col{i}" for i in range(17)]
        headers[1] = "Số HĐ"
        headers[8] = "Nhân viên"
        headers[15] = "Ngày hoàn thành"
        row1 = [""] * 17
        row1[1] = "SGH999"
        row1[8] = "PNC01.QUYENLN2"
        row1[15] = "06-12-2026 08:14:51"
        raw = _make_xlsx_bytes(headers, [row1])
        rows = rt_svc.parse_realtime_excel_rows("bt", raw, "bt.xlsx", fallback_date=date(2026, 12, 6))
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["inside_account"], "PNC01.QUYENLN2")
        self.assertEqual(rows[0]["ngay_bao_cao"], "2026-12-06")
        self.assertEqual(rows[0]["ngay_hoan_tat"], "06-12-2026 08:14:51")

    def test_03_report_endpoint_aggregates_and_filters(self):
        fake_hr_map = {
            "PNC01.NHOVN": {
                "acc": "PNC01.NHOVN",
                "ma_nv": "NV01",
                "name": "Võ Ngọc Nho",
                "block": "Phuong Long Truong-001",
                "truong": "Nguyễn Hồng Phong",
                "is_active": True,
            },
            "PNC01.QUYENLN2": {
                "acc": "PNC01.QUYENLN2",
                "ma_nv": "NV02",
                "name": "Lê Ngọc Quyền",
                "block": "Phuong Phuoc Long-002",
                "truong": "Nguyễn Hồng Phong",
                "is_active": True,
            },
            "PNC01.OTHER": {
                "acc": "PNC01.OTHER",
                "ma_nv": "NV03",
                "name": "Nhân Sự Khác",
                "block": "Block-X",
                "truong": "Đỗ Văn Tiên",
                "is_active": True,
            },
        }
        fake_cur = MagicMock()
        fake_cur.__enter__.return_value = fake_cur
        # Lần fetchall 1 (TK), lần fetchall 2 (BT)
        fake_cur.fetchall.side_effect = [
            [("PNC01.NHOVN", 3, "06-12-2026 11:00:00")],
            [("PNC01.NHOVN", 2, "06-12-2026 11:30:00"), ("PNC01.QUYENLN2", 4, "06-12-2026 10:15:00")],
        ]
        fake_conn = MagicMock()
        fake_conn.cursor.return_value = fake_cur

        with (
            patch.object(app_module, "_verify_current_session", return_value=({"email": "u@fpt.com", "role": "User"}, None)),
            patch("modules.dashboard_api._verify_current_session", return_value=({"email": "u@fpt.com", "role": "User"}, None)),
            patch.object(rt_svc.ops_svc, "_load_hr_directory", return_value=({}, fake_hr_map, ["Nguyễn Hồng Phong", "Đỗ Văn Tiên"], {})),
            patch.object(rt_svc, "_get_db_url", return_value="postgresql://fake/db"),
            patch.object(rt_svc.psycopg2, "connect", return_value=fake_conn),
            patch.object(rt_svc, "_ensure_table_schema"),
        ):
            res = self.client.get(
                "/api/dashboard/realtime-progress?date=2026-12-06&doi_truong=Nguy%E1%BB%85n+H%E1%BB%93ng+Phong"
            )
            self.assertEqual(res.status_code, 200)
            body = res.get_json()
            self.assertTrue(body["ok"])
            self.assertEqual(body["summary"]["totalTk"], 3)
            self.assertEqual(body["summary"]["totalBt"], 6)
            self.assertEqual(body["summary"]["totalCompleted"], 9)
            self.assertEqual(len(body["rows"]), 2)
            # Nho = 3 TK + 2 BT = 5 (top 1), Quyền = 0 TK + 4 BT = 4 (top 2)
            self.assertEqual(body["rows"][0]["insideAccount"], "PNC01.NHOVN")
            self.assertEqual(body["rows"][0]["tongHoanTat"], 5)
            self.assertEqual(body["rows"][1]["insideAccount"], "PNC01.QUYENLN2")
            self.assertEqual(body["rows"][1]["tongHoanTat"], 4)

    def test_04_yesterday_catchup_logic(self):
        from datetime import datetime
        cfg = {"finalizeYesterdayEnabled": True, "finalizeYesterdayTime": "08:03"}
        # Trước 08:03 -> chưa chốt bù
        need, y_iso = rt_svc.should_run_yesterday_catchup(
            cfg, datetime(2026, 12, 7, 7, 50, tzinfo=rt_svc.VN_TZ), ""
        )
        self.assertFalse(need)
        self.assertEqual(y_iso, "2026-12-06")

        # Lúc 08:03 hoặc mở máy trễ 09:30 -> cần chốt bù toàn bộ ngày 2026-12-06 (đủ ca sau 17:00)
        need2, y_iso2 = rt_svc.should_run_yesterday_catchup(
            cfg, datetime(2026, 12, 7, 9, 30, tzinfo=rt_svc.VN_TZ), "2026-12-05"
        )
        self.assertTrue(need2)
        self.assertEqual(y_iso2, "2026-12-06")

        # Đã chốt bù 2026-12-06 rồi -> không chạy lại
        need3, _ = rt_svc.should_run_yesterday_catchup(
            cfg, datetime(2026, 12, 7, 10, 0, tzinfo=rt_svc.VN_TZ), "2026-12-06"
        )
        self.assertFalse(need3)


if __name__ == "__main__":
    unittest.main()

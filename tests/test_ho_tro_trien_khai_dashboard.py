import unittest
from unittest.mock import patch

from flask import Flask

from modules import dashboard_api
from modules import ho_tro_trien_khai_service as svc


def _mock_fetch_sheet(_sheet_id, gid, force=False, ttl=60):
    gid_s = str(gid)
    if gid_s == "0":
        return (
            svc.SHEET_CONFIG["bypass"]["columns"],
            [
                ["1", "Bypass", "a@fpt.net", "1001", "PNC01.ANV", "SGH001", "Mất tín hiệu", "Đứt cáp", "10/12/2026 09:10:00", "Đã xử lý"],
                ["2", "Bypass", "b@fpt.net", "1002", "PNC01.BNV", "SGH002", "Mất tín hiệu", "Lỗi ONU", "10/12/2026 10:20:00", ""],
                ["3", "Bypass", "a@fpt.net", "1001", "PNC01.ANV", "SGH003", "Khách hẹn lại", "", "09/12/2026 15:00:00", "thao tác không thành công"],
            ],
            None,
        )
    if gid_s == "1103185024":
        return (
            svc.SHEET_CONFIG["port"]["columns"],
            [
                ["10", "Cập Nhật Port", "a@fpt.net", "1001", "PNC01.ANV", "SGH010", "TD-PL-01", "4", "10/12/2026 08:30:00", "Đã xử lý"],
            ],
            None,
        )
    if gid_s == "909147347":
        return (
            svc.SHEET_CONFIG["manual"]["columns"],
            [
                ["20", "Phân Công Tay", "b@fpt.net", "1002", "PNC01.BNV", "SGH020", "TRIỂN KHAI", "Phương Nam-01", "Phước Long-01", "PNC01.CNV", "10/12/2026 11:00:00", "Hủy"],
            ],
            None,
        )
    if gid_s == "2070394876":
        return (
            svc.SHEET_CONFIG["spam"]["columns"],
            [
                ["30", "SpamPool", "a@fpt.net", "1001", "PNC01.ANV", "SGH030", "09/12/2026 16:45:00", "Chưa xử lý"],
            ],
            None,
        )
    return [], [], None


def _mock_hr_dir(branch="SG01", force=False):
    hr_map = {
        "PNC01.ANV": {"ho_ten": "Nguyễn Văn A", "doi_truong": "Nguyễn Hồng Phong", "block": "Phước Long-01"},
        "PNC01.BNV": {"ho_ten": "Trần Văn B", "doi_truong": "Đội Trưởng Khác", "block": "Long Trường-01"},
    }
    return {}, hr_map, None, None


def _mock_lookup_hr(hr_map, key):
    return hr_map.get(str(key or "").strip().upper())


class TestHoTroTrienKhaiDashboard(unittest.TestCase):
    def test_status_normalization_and_aggregation(self):
        self.assertEqual(svc.normalize_status(""), "Chưa xử lý")
        self.assertEqual(svc.normalize_status("  đã   xử lý "), "Đã xử lý")
        self.assertEqual(svc.normalize_status("THAO TÁC KHÔNG THÀNH CÔNG"), "Thao tác không thành công")
        self.assertEqual(svc.normalize_status("giá trị lạ"), "Chưa xử lý")

        with patch.object(svc.ops_svc, "fetch_google_sheet_table", side_effect=_mock_fetch_sheet), \
             patch.object(svc.ops_svc, "_load_hr_directory", side_effect=_mock_hr_dir), \
             patch.object(svc.ops_svc, "_lookup_hr", side_effect=_mock_lookup_hr):
            rep = svc.get_ho_tro_trien_khai_report()

        # Tổng 6 dòng -> tổng 4 trạng thái phải bằng đúng 6
        self.assertEqual(rep["summary"]["total"], 6)
        sc = rep["summary"]["statusCounts"]
        self.assertEqual(sum(sc.values()), 6)
        self.assertEqual(sc["Đã xử lý"], 2)
        self.assertEqual(sc["Chưa xử lý"], 2)
        self.assertEqual(sc["Hủy"], 1)
        self.assertEqual(sc["Thao tác không thành công"], 1)

        # Kiểm tra dailySeries có đủ 2 ngày 09/12 & 10/12
        dates = [d["dateIso"] for d in rep["dailySeries"]]
        self.assertEqual(dates, ["2026-12-09", "2026-12-10"])

        # Top nhân sự: PNC01.ANV (4 ca) đứng đầu
        self.assertEqual(rep["topEmployees"]["all"][0]["name"], "Nguyễn Văn A")
        self.assertEqual(rep["topEmployees"]["all"][0]["count"], 4)

        # Lọc theo Đội Trưởng Nguyễn Hồng Phong -> chỉ còn 4 dòng của PNC01.ANV
        with patch.object(svc.ops_svc, "fetch_google_sheet_table", side_effect=_mock_fetch_sheet), \
             patch.object(svc.ops_svc, "_load_hr_directory", side_effect=_mock_hr_dir), \
             patch.object(svc.ops_svc, "_lookup_hr", side_effect=_mock_lookup_hr):
            rep_lead = svc.get_ho_tro_trien_khai_report(doi_truong="Nguyễn Hồng Phong")
        self.assertEqual(rep_lead["summary"]["total"], 4)

    def test_flask_api_and_csv_export(self):
        app = Flask(__name__)
        app.secret_key = "test-secret"
        app.register_blueprint(dashboard_api.dashboard_bp)
        client = app.test_client()

        user = ({"email": "phongnh5@fpt.com", "role": "Admin"}, None)
        with patch.object(dashboard_api, "_verify_current_session", return_value=user), \
             patch.object(svc.ops_svc, "fetch_google_sheet_table", side_effect=_mock_fetch_sheet), \
             patch.object(svc.ops_svc, "_load_hr_directory", side_effect=_mock_hr_dir), \
             patch.object(svc.ops_svc, "_lookup_hr", side_effect=_mock_lookup_hr):
            r = client.get("/api/dashboard/ho-tro-trien-khai?task_type=bypass")
            self.assertEqual(r.status_code, 200)
            body = r.get_json()
            self.assertTrue(body["ok"])
            self.assertEqual(body["summary"]["total"], 3)

            r_csv = client.get("/api/dashboard/ho-tro-trien-khai/export")
            self.assertEqual(r_csv.status_code, 200)
            text = r_csv.data.decode("utf-8-sig")
            self.assertIn("SGH001", text)
            self.assertIn("TD-PL-01", text)


if __name__ == "__main__":
    unittest.main()

"""
Unit tests cho tính năng Mail -> Zalo -> BC KPIs Tổng Quan (Dạng Ảnh):
1. Tính khoảng thời gian mặc định (Đầu tháng -> Hôm qua, xử lý đúng ngày mùng 1 đầu tháng) & các preset.
2. Lưu & validate cấu hình (Đội Trưởng, ngày, group_id, mốc giờ cố định, chu kỳ định kỳ).
3. Tính mốc chạy tự động gần nhất giữa Chu kỳ và Mốc giờ cố định (compute_next_schedule_run).
4. Render ảnh PNG 1760px sắc nét (đủ 8 thẻ KPI + 4 thẻ CSKH + Bảng nhân viên) & caption @All.
5. Kiểm tra bảo mật & chức năng Flask API `/api/mail/zalo/bc-kpis/*` (401, 403, CSRF, LIVE_SEND, preview, send).
"""

from __future__ import annotations

import os
import shutil
import tempfile
import unittest
from datetime import date, datetime
from unittest.mock import patch

import app as flask_app_module
from modules import bc_kpis_tong_quan_zalo as bc_kpis
from modules.bc_kpis_tong_quan_zalo import VN_TZ


def _fake_kpi_report() -> dict:
    return {
        "metadata": {
            "last_sync_time": "27/11/2026 12:30:00",
            "execution_time_ms": 120.5,
            "total_employees_count": 2,
        },
        "overall_summary": {
            "total_nv_active": 2,
            "tk_total_volume": 65,
            "tk_volume_kpi": 60,
            "tk_dung_hen_pct": 98.33,
            "tk_dung_hen_1": 59,
            "tk_dung_hen_0": 1,
            "tk_gt_24h": 5,
            "tk_gt_72h": 2,
            "rt_tk_hours": 16.4,
            "rt_tk_fmt": "16.40H",
            "rt_tk_status": "PASS",
            "tk_swap_volume": 4,
            "tk_gsafe_volume": 1,
            "bt_volume": 140,
            "bt_dung_hen_pct": 96.43,
            "bt_dung_hen_1": 135,
            "bt_dung_hen_0": 5,
            "bt_gt_24h": 8,
            "bt_gt_72h": 1,
            "rt_bt_hours": 9.25,
            "rt_bt_fmt": "9.25H",
            "rt_bt_status": "FAIL",
            "cll30n_count": 7,
            "clps7n_count": 3,
            "kh_cls_count": 135,
            "cll30n_pct": 5.19,
            "clps7n_pct": 2.22,
            "cll30n_status": "PASS",
            "clps7n_status": "PASS",
            "clpn7n_tk_count": 2,
            "clpn7n_tk_pct": 3.33,
            "clpn7n_tk_status": "FAIL",
            "total_dung_hen_pct": 97.0,
            "dung_hen_status": "FAIL",
            "total_gt_24h": 13,
            "total_gt_72h": 3,
            "total_work_volume": 205,
        },
        "dich_vu": {
            "updated_at": "27/11/2026 12:00",
            "scoped": True,
            "summary": {
                "count": 2,
                "avg_ti_le_da_tt": 98.45,
                "total_roi_mang_kh": 20,
                "total_roi_mang_du_kien": 18,
                "avg_pct_rm_hien_tai": 1.15,
            },
        },
        "employees": [
            {
                "account": "PNC01.AN.NM",
                "name": "Nguyễn Minh An",
                "code": "00123456",
                "team_lead": "Nguyễn Hồng Phong",
                "block": "Phuong Long Truong-001",
                "tk_kpi_volume": 35,
                "tk_dung_hen_pct": 100.0,
                "tk_gt_72h": 0,
                "tk_swap_volume": 2,
                "rt_tk_fmt": "14.20H",
                "rt_tk_status": "PASS",
                "bt_volume": 80,
                "bt_dung_hen_pct": 98.75,
                "bt_gt_24h": 1,
                "rt_bt_fmt": "7.50H",
                "rt_bt_status": "PASS",
                "cll30n_count": 3,
                "clps7n_count": 1,
                "kh_cls_count": 78,
                "cll30n_pct": 3.85,
                "clps7n_pct": 1.28,
                "cll30n_status": "PASS",
                "clps7n_status": "PASS",
                "clpn7n_tk_count": 0,
                "clpn7n_tk_pct": 0.0,
                "clpn7n_tk_status": "PASS",
                "total_dung_hen_pct": 99.13,
                "dung_hen_status": "PASS",
                "dv_ti_le_da_tt": 99.1,
                "dv_roi_mang_kh": 10,
                "dv_roi_mang_du_kien": 8,
                "dv_pct_rm_hien_tai": 0.95,
            },
            {
                "account": "PNC01.BINH.LH",
                "name": "Lê Hoàng Bình",
                "code": "00234567",
                "team_lead": "Nguyễn Hồng Phong",
                "block": "Phuong Phuoc Long-002",
                "tk_kpi_volume": 25,
                "tk_dung_hen_pct": 96.0,
                "tk_gt_72h": 2,
                "tk_swap_volume": 2,
                "rt_tk_fmt": "19.80H",
                "rt_tk_status": "FAIL",
                "bt_volume": 60,
                "bt_dung_hen_pct": 93.33,
                "bt_gt_24h": 7,
                "rt_bt_fmt": "11.40H",
                "rt_bt_status": "FAIL",
                "cll30n_count": 4,
                "clps7n_count": 2,
                "kh_cls_count": 57,
                "cll30n_pct": 7.02,
                "clps7n_pct": 3.51,
                "cll30n_status": "FAIL",
                "clps7n_status": "FAIL",
                "clpn7n_tk_count": 2,
                "clpn7n_tk_pct": 8.0,
                "clpn7n_tk_status": "FAIL",
                "total_dung_hen_pct": 94.12,
                "dung_hen_status": "FAIL",
                "dv_ti_le_da_tt": 97.8,
                "dv_roi_mang_kh": 10,
                "dv_roi_mang_du_kien": 10,
                "dv_pct_rm_hien_tai": 1.35,
            },
        ],
    }


class TestBcKpisTongQuanZalo(unittest.TestCase):
    def setUp(self):
        self.client = flask_app_module.app.test_client()
        self.tmp_dir = tempfile.mkdtemp(prefix="bc_kpis_zalo_test_")
        self.orig_env = dict(os.environ)
        os.environ["ZALO_RUNTIME_DIR"] = self.tmp_dir
        os.environ["ZALO_LIVE_SEND"] = "false"

    def tearDown(self):
        os.environ.clear()
        os.environ.update(self.orig_env)
        shutil.rmtree(self.tmp_dir, ignore_errors=True)

    def _admin_headers(self):
        return {"Origin": "http://localhost", "Content-Type": "application/json"}

    def test_01_date_range_presets_and_month_to_yesterday_default(self):
        # Ngày 27/11/2026 -> Đầu tháng đến hôm qua = 01/11 -> 26/11
        s, e, lbl = bc_kpis.resolve_date_range({"date_preset": "month_to_yesterday"}, today=date(2026, 11, 27))
        self.assertEqual((s, e), ("2026-11-01", "2026-11-26"))
        self.assertEqual(lbl, "01/11/2026 → 26/11/2026")

        # Ngày mùng 1 đầu tháng 12 -> tự lấy trọn tháng trước 01/11 -> 30/11
        s1, e1, lbl1 = bc_kpis.resolve_date_range({"date_preset": "month_to_yesterday"}, today=date(2026, 12, 1))
        self.assertEqual((s1, e1), ("2026-11-01", "2026-11-30"))
        self.assertEqual(lbl1, "01/11/2026 → 30/11/2026")

        # Ngày mùng 2 quay lại tháng hiện tại 01/12 -> 01/12
        s2, e2, lbl2 = bc_kpis.resolve_date_range({"date_preset": "month_to_yesterday"}, today=date(2026, 12, 2))
        self.assertEqual((s2, e2), ("2026-12-01", "2026-12-01"))
        self.assertEqual(lbl2, "01/12/2026 → 01/12/2026")

        # Ngày 1 đầu năm 01/01/2027 -> tự lấy trọn tháng 12/2026 (01/12 -> 31/12)
        sy, ey, _ = bc_kpis.resolve_date_range({"date_preset": "month_to_yesterday"}, today=date(2027, 1, 1))
        self.assertEqual((sy, ey), ("2026-12-01", "2026-12-31"))

        # Ngày 1/3 năm thường & năm nhuận -> lấy trọn tháng 2 (28 hoặc 29 ngày)
        sf, ef, _ = bc_kpis.resolve_date_range({"date_preset": "month_to_yesterday"}, today=date(2027, 3, 1))
        self.assertEqual((sf, ef), ("2027-02-01", "2027-02-28"))
        sfl, efl, _ = bc_kpis.resolve_date_range({"date_preset": "month_to_yesterday"}, today=date(2028, 3, 1))
        self.assertEqual((sfl, efl), ("2028-02-01", "2028-02-29"))

        # Custom dates
        sc, ec, lblc = bc_kpis.resolve_date_range(
            {"date_preset": "custom", "start_date": "2026-11-10", "end_date": "2026-11-20"},
            today=date(2026, 11, 27),
        )
        self.assertEqual((sc, ec), ("2026-11-10", "2026-11-20"))
        self.assertEqual(lblc, "10/11/2026 → 20/11/2026")

        # 7 ngày qua
        s7, e7, _ = bc_kpis.resolve_date_range({"date_preset": "last_7_days"}, today=date(2026, 11, 27))
        self.assertEqual((s7, e7), ("2026-11-21", "2026-11-27"))

    def test_02_config_save_validation_and_dual_schedule_next_run(self):
        with patch.object(bc_kpis, "ensure_scheduler_started") as mock_start:
            saved = bc_kpis.save_config({
                "team_leads": ["Nguyễn Hồng Phong"],
                "date_preset": "month_to_yesterday",
                "schedule_enabled": True,
                "interval_enabled": True,
                "interval_minutes": 120,
                "daily_enabled": True,
                "daily_times": ["17:30", "8:30", "08:30"],
                "tag_all": True,
            })
            mock_start.assert_called_once()
        self.assertEqual(saved["team_leads"], ["Nguyễn Hồng Phong"])
        self.assertEqual(saved["daily_times"], ["08:30", "17:30"])
        self.assertEqual(saved["interval_minutes"], 120)

        # Kiểm tra compute_next_schedule_run ưu tiên mốc gần nhất
        now_vn = datetime(2026, 11, 27, 8, 10, 0, tzinfo=VN_TZ)
        nxt_dt, nxt_reason = bc_kpis.compute_next_schedule_run(saved, now_vn, last_interval_mono=100.0, now_mono=100.0)
        self.assertEqual(nxt_dt, datetime(2026, 11, 27, 8, 30, 0, tzinfo=VN_TZ))
        self.assertEqual(nxt_reason, "Mốc 08:30")

        # Khi vượt quá mốc cuối trong ngày & tắt interval -> tự sang 08:30 hôm sau
        late_vn = datetime(2026, 11, 27, 20, 0, 0, tzinfo=VN_TZ)
        only_daily = {**saved, "interval_enabled": False}
        nxt_dt2, nxt_reason2 = bc_kpis.compute_next_schedule_run(only_daily, late_vn)
        self.assertEqual(nxt_dt2, datetime(2026, 11, 28, 8, 30, 0, tzinfo=VN_TZ))
        self.assertEqual(nxt_reason2, "Mốc 08:30")

        # Validate lỗi khi ngày bắt đầu > ngày kết thúc hoặc giờ sai
        with self.assertRaises(ValueError):
            bc_kpis.save_config({"date_preset": "custom", "start_date": "2026-11-25", "end_date": "2026-11-10"})
        with self.assertRaises(ValueError):
            bc_kpis.save_config({"daily_times": ["99:99"]})

    def test_03_render_png_and_caption_mentions(self):
        with patch.object(bc_kpis.kpi_svc, "get_kpi_report", return_value=_fake_kpi_report()):
            payload_full = bc_kpis.build_kpis_report_payload(
                cfg_override={
                    "team_leads": ["Nguyễn Hồng Phong"],
                    "date_preset": "month_to_yesterday",
                    "include_cskh": True,
                    "include_employee_table": True,
                    "tag_all": True,
                    "custom_note": "AE kiểm tra chỉ tiêu RT-BT!",
                },
                today_override=date(2026, 11, 27),
            )
            png_full, w_full, h_full = bc_kpis.render_bc_kpis_image(payload_full)
            self.assertTrue(png_full.startswith(b"\x89PNG\r\n\x1a\n"))
            self.assertEqual(w_full, 1760)
            self.assertGreater(h_full, 500)
            self.assertGreater(len(png_full), 15000)

            # Tắt bảng nhân viên & CSKH -> chiều cao ảnh giảm rõ rệt
            payload_compact = bc_kpis.build_kpis_report_payload(
                cfg_override={"include_cskh": False, "include_employee_table": False, "tag_all": False},
                today_override=date(2026, 11, 27),
            )
            png_compact, w_c, h_c = bc_kpis.render_bc_kpis_image(payload_compact)
            self.assertTrue(png_compact.startswith(b"\x89PNG\r\n\x1a\n"))
            self.assertEqual(w_c, 1760)
            self.assertLess(h_c, h_full)

            # Caption kèm @All mention chuẩn
            cap, mentions = bc_kpis.build_zalo_caption(payload_full)
            self.assertTrue(cap.startswith("@All "))
            self.assertEqual(mentions, [{"pos": 0, "uid": "-1", "len": 4}])
            self.assertIn("01/11/2026 → 26/11/2026", cap)
            self.assertIn("Nguyễn Hồng Phong", cap)
            self.assertIn("AE kiểm tra chỉ tiêu RT-BT!", cap)

            # Tắt @All -> mentions rỗng
            cap2, mentions2 = bc_kpis.build_zalo_caption(payload_compact)
            self.assertFalse(cap2.startswith("@All"))
            self.assertEqual(mentions2, [])

    def test_04_api_endpoints_auth_preview_and_send_guards(self):
        # 401 khi chưa đăng nhập
        self.assertEqual(self.client.get("/api/mail/zalo/bc-kpis/config").status_code, 401)

        # 403 khi User thường
        with patch("modules.zalo_alert_api._verify_current_session", return_value=({"username": "u1", "role": "User"}, None)):
            self.assertEqual(self.client.get("/api/mail/zalo/bc-kpis/config").status_code, 403)

        sent_calls = []

        def _fake_sidecar(method, path, body, timeout):
            sent_calls.append({"method": method, "path": path, "body": body})
            return 200, {"ok": True, "groupId": "888888", "groupName": "Nhóm Test", "sentAt": "2026-11-27T12:40:00+07:00"}

        with (
            patch("modules.zalo_alert_api._verify_current_session", return_value=({"username": "adm", "role": "Admin"}, None)),
            patch.object(bc_kpis.kpi_svc, "get_kpi_options", return_value={"team_leads": ["Nguyễn Hồng Phong"], "last_sync_time": "27/11/2026 12:30"}),
            patch.object(bc_kpis.kpi_svc, "get_kpi_report", return_value=_fake_kpi_report()),
            patch.object(bc_kpis, "_sidecar_caller", _fake_sidecar),
            patch.object(bc_kpis, "ensure_scheduler_started"),
        ):
            # 403 thiếu Origin (CSRF)
            self.assertEqual(self.client.put("/api/mail/zalo/bc-kpis/config", json={"tag_all": False}).status_code, 403)

            # GET options -> 200
            r_opt = self.client.get("/api/mail/zalo/bc-kpis/options")
            self.assertEqual(r_opt.status_code, 200)
            self.assertEqual(r_opt.get_json()["teamLeads"], ["Nguyễn Hồng Phong"])

            # POST preview -> trả data URL PNG hợp lệ
            r_prev = self.client.post(
                "/api/mail/zalo/bc-kpis/preview",
                json={"config": {"team_leads": ["Nguyễn Hồng Phong"], "date_preset": "month_to_yesterday"}},
                headers=self._admin_headers(),
            )
            self.assertEqual(r_prev.status_code, 200)
            prev_body = r_prev.get_json()
            self.assertTrue(prev_body["ok"])
            self.assertTrue(prev_body["imageDataUrl"].startswith("data:image/png;base64,"))
            self.assertEqual(prev_body["width"], 1760)

            # POST send khi ZALO_LIVE_SEND=false -> 403
            r_locked = self.client.post(
                "/api/mail/zalo/bc-kpis/send",
                json={"confirm_send": True},
                headers=self._admin_headers(),
            )
            self.assertEqual(r_locked.status_code, 403)

            # POST send khi ZALO_LIVE_SEND=true nhưng thiếu confirm_send -> 400
            os.environ["ZALO_LIVE_SEND"] = "true"
            r_noconf = self.client.post(
                "/api/mail/zalo/bc-kpis/send",
                json={"confirm_send": False},
                headers=self._admin_headers(),
            )
            self.assertEqual(r_noconf.status_code, 400)

            # POST send hợp lệ -> 200 & gọi /internal/send-image với mailType=bc_kpis_tong_quan
            r_send = self.client.post(
                "/api/mail/zalo/bc-kpis/send",
                json={"confirm_send": True, "config": {"team_leads": ["Nguyễn Hồng Phong"], "tag_all": True}},
                headers=self._admin_headers(),
            )
            self.assertEqual(r_send.status_code, 200)
            send_body = r_send.get_json()
            self.assertTrue(send_body["ok"])
            self.assertEqual(send_body["sent"], 1)
            self.assertEqual(len(sent_calls), 1)
            self.assertEqual(sent_calls[0]["path"], "/internal/send-image")
            self.assertEqual(sent_calls[0]["body"]["mailType"], "bc_kpis_tong_quan")
            self.assertGreater(len(sent_calls[0]["body"]["imageBase64"]), 10000)


if __name__ == "__main__":
    unittest.main()

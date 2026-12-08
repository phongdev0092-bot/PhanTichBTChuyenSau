import os
import tempfile
import unittest
from datetime import datetime
from unittest.mock import patch

import app as app_module
from modules import (
    bc_kpis_tong_quan_zalo,
    bc_ton_realtime_zalo,
    dashboard_kpis_importer,
    dashboard_ops_service,
    ton_bao_tri_alert,
)


class TestAutoCenterApi(unittest.TestCase):
    def setUp(self):
        self.app = app_module.app
        self.client = self.app.test_client()
        self.tmp = tempfile.TemporaryDirectory(prefix="auto_center_test_")
        self._orig_app_dir = app_module.config.get_app_dir
        app_module.config.get_app_dir = lambda: self.tmp.name
        self._orig_zalo_rt = os.environ.get("ZALO_RUNTIME_DIR")
        os.environ["ZALO_RUNTIME_DIR"] = os.path.join(self.tmp.name, "runtime", "zalo_alert")

    def tearDown(self):
        app_module.config.get_app_dir = self._orig_app_dir
        if self._orig_zalo_rt is None:
            os.environ.pop("ZALO_RUNTIME_DIR", None)
        else:
            os.environ["ZALO_RUNTIME_DIR"] = self._orig_zalo_rt
        self.tmp.cleanup()

    def _authed(self):
        return (
            patch.object(app_module, "_verify_current_session", return_value=({"email": "admin@fpt.com", "role": "Admin"}, None)),
            patch("modules.auto_center_api._verify_current_session", return_value=({"email": "admin@fpt.com", "role": "Admin"}, None)),
        )

    def test_01_auth_and_csrf_guards(self):
        res = self.client.get("/api/auto/overview")
        self.assertEqual(res.status_code, 401)

        p1, p2 = self._authed()
        with p1, p2:
            res_no_origin = self.client.post("/api/auto/apply-recommended", json={})
            self.assertEqual(res_no_origin.status_code, 403)

    def test_02_apply_recommended_schedule_zero_conflicts_and_pause_all(self):
        p1, p2 = self._authed()
        with p1, p2:
            res = self.client.post(
                "/api/auto/apply-recommended",
                json={},
                headers={"Origin": "http://localhost"},
            )
            self.assertEqual(res.status_code, 200)
            body = res.get_json()
            self.assertTrue(body["ok"])
            self.assertEqual(body["summary"]["conflictCount"], 0)
            self.assertEqual(body["conflicts"], [])

            # Kiểm tra các cấu hình đã lưu đúng theo bộ lịch chuẩn 08:00 - 17:30
            lt_cfg = dashboard_ops_service.get_lt_auto_config()
            self.assertEqual(
            lt_cfg["dailyTimes"],
            ["07:55", "08:45", "09:45", "10:45", "11:45", "12:45", "13:45", "14:45", "15:45", "16:45", "17:45"],
        )
            self.assertFalse(lt_cfg["intervalEnabled"])

            kpi_cfg = dashboard_kpis_importer.get_kpi_auto_config()
            self.assertEqual(kpi_cfg["dailyTimes"], ["08:10"])
            self.assertFalse(kpi_cfg["intervalEnabled"])

            th4_cfg = ton_bao_tri_alert.load_ton_config()
            self.assertEqual(th4_cfg["th4_daily_times"], ["08:05", "17:05"])

            bc_ton_cfg = bc_ton_realtime_zalo.load_config()
            self.assertTrue(bc_ton_cfg["enabled"])
            self.assertTrue(bc_ton_cfg["daily_enabled"])
            self.assertFalse(bc_ton_cfg["send_on_import"])
            self.assertEqual(bc_ton_cfg["daily_times"], ["08:00", "13:35", "17:00"])

            bc_kpis_cfg = bc_kpis_tong_quan_zalo.load_config()
            self.assertEqual(bc_kpis_cfg["daily_times"], ["08:20"])

            # Kiểm tra timeline sắp xếp tăng dần theo giờ
            mins = [slot["minutes"] for slot in body["timeline"] if slot["minutes"] is not None]
            self.assertEqual(mins, sorted(mins))

            # Kiểm tra compute_next_schedule_run của BC Tồn RealTime 3 mốc
            nxt_str, nxt_reason = bc_ton_realtime_zalo.compute_next_schedule_run(
                bc_ton_cfg,
                now=datetime(2026, 12, 5, 9, 0, tzinfo=bc_ton_realtime_zalo.VN_TZ),
            )
            self.assertEqual(nxt_str, "05/12/2026 13:35")
            self.assertIn("13:35", nxt_reason)


if __name__ == "__main__":
    unittest.main()

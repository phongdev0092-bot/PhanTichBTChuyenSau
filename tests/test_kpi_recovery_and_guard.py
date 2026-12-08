import unittest
from datetime import date, datetime
from unittest.mock import MagicMock, patch

from modules import bc_kpis_tong_quan_zalo as bc_kpis
from modules import dashboard_kpis_importer as kpi_imp
from modules import inside_import


class TestKpiRecoveryAndGuard(unittest.TestCase):
    def test_inside_import_recovers_fresh_session_when_driver_crashes_after_tk(self):
        """
        Tái hiện đúng lỗi 08/12 08:12:
        - TK xuất thành công.
        - Ngay khi sang BT, phiên ChromeDriver cũ bị sập (`ConnectionRefusedError` / WinError 10061).
        -> `run_auto_import_kpi_reports` phải tự đóng Chrome chết, mở phiên Chrome mới và hoàn tất cả BT + CLL30N!
        """
        exported = []
        open_calls = []

        alive_driver_1 = MagicMock(name="driver1")
        alive_driver_1.window_handles = ["w1"]
        alive_driver_2 = MagicMock(name="driver2")
        alive_driver_2.window_handles = ["w2"]

        def fake_open_session(**kwargs):
            open_calls.append(kwargs.get("is_recovery"))
            drv = alive_driver_1 if len(open_calls) == 1 else alive_driver_2
            return True, drv, ""

        bt_attempts = {"n": 0}

        def fake_run_single(d, *, t, **kwargs):
            if t == "tk":
                return "ok", "tk.xlsx"
            if t == "bt":
                bt_attempts["n"] += 1
                if bt_attempts["n"] == 1:
                    raise ConnectionRefusedError("[WinError 10061] Target machine actively refused it")
                self.assertIs(d, alive_driver_2)
                return "ok", "bt.xlsx"
            if t == "cll30n":
                self.assertIs(d, alive_driver_2)
                return "ok", "cll30n.xlsx"
            return "error", "unknown"

        with patch.object(inside_import, "_kpi_open_fresh_report_session", side_effect=fake_open_session), \
             patch.object(inside_import, "_kpi_run_single_target", side_effect=fake_run_single), \
             patch("modules.inside_fpt.close_inside_driver"):
            res = inside_import.run_auto_import_kpi_reports(
                targets=["tk", "bt", "cll30n"],
                partner="Phương Nam-01",
                d_from=date(2026, 12, 1),
                d_to=date(2026, 12, 8),
                on_file=lambda tgt, path: exported.append((tgt, path)),
            )

        self.assertTrue(res["ok"])
        self.assertEqual(res["target_errors"], [])
        self.assertEqual(exported, [("tk", "tk.xlsx"), ("bt", "bt.xlsx"), ("cll30n", "cll30n.xlsx")])
        self.assertEqual(open_calls, [False, True])

    def test_pre_report_guard_recovers_only_missing_bt_and_cll30n(self):
        today_dt = datetime(2026, 12, 8, 8, 20, 0, tzinfo=kpi_imp.VN_TZ)
        today_dmy = today_dt.strftime("%d/%m/%Y")
        history_state = [
            {
                "time": f"{today_dmy} 08:12:28",
                "status": "partial",
                "results": {"tk": {"ok": True, "added": 230}},
            }
        ]
        cfg = {
            "partner": "Phương Nam-01",
            "includeTk": True,
            "includeBt": True,
            "includeCll30n": True,
            "dailyEnabled": True,
            "dailyTimes": ["08:10"],
            "intervalEnabled": False,
        }
        recovery_calls = []

        def fake_start_recovery(**kwargs):
            recovery_calls.append((kwargs.get("include_tk"), kwargs.get("include_bt"), kwargs.get("include_cll30n")))
            history_state.insert(0, {
                "time": f"{today_dmy} 08:21:10",
                "status": "done",
                "results": {"bt": {"ok": True, "added": 310}, "cll30n": {"ok": True, "added": 28}},
            })
            return True, "ok"

        with patch.object(kpi_imp, "get_kpi_auto_config", return_value=cfg), \
             patch.object(kpi_imp, "get_kpi_import_history", side_effect=lambda: list(history_state)), \
             patch.object(kpi_imp, "start_kpi_auto_import_now", side_effect=fake_start_recovery), \
             patch.object(kpi_imp, "time") as mock_time:
            mock_time.monotonic.return_value = 100.0
            mock_time.sleep.return_value = None
            with patch("modules.dashboard_kpis_importer.datetime") as mock_dt:
                mock_dt.now.return_value = today_dt
                health = kpi_imp.ensure_today_kpis_healthy_before_report(timeout_sec=60)

        self.assertTrue(health["ok"])
        self.assertTrue(health["recovered"])
        # Chỉ đổ bù riêng BT và CLL30N (không đổ lại TK đã xong)
        self.assertEqual(recovery_calls, [(False, True, True)])

    def test_bc_kpis_blocks_auto_send_when_bt_or_cll30n_still_incomplete(self):
        sidecar_mock = MagicMock()
        with patch.object(bc_kpis, "_sidecar_caller", sidecar_mock), \
             patch("modules.dashboard_kpis_importer.ensure_today_kpis_healthy_before_report", return_value={
                 "ok": False,
                 "missingTargets": ["bt", "cll30n"],
                 "error": "Chặn gửi tự động BC KPIs Tổng Quan để tránh sai số liệu: bảng [BT, CLL30N] chưa đổ thành công.",
             }):
            code, res = bc_kpis.send_bc_kpis_tong_quan(trigger="bc_kpis_daily", force=True)

        self.assertEqual(code, 503)
        self.assertFalse(res["ok"])
        self.assertEqual(res["code"], "KPI_DATA_INCOMPLETE")
        self.assertEqual(res["sent"], 0)
        sidecar_mock.assert_not_called()


if __name__ == "__main__":
    unittest.main()

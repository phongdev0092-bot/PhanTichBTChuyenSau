import unittest
from datetime import datetime
from unittest.mock import MagicMock, patch

from modules import supabase_db as sdb
from modules.quality360_auto import Quality360AutoScheduler


class TestQ360BtMergeAndRollingDate(unittest.TestCase):
    def test_parse_bt_complete_dt_handles_iso_and_dmy_without_month_swap(self):
        d1 = sdb._parse_bt_complete_dt("07/12/2026 23:58:49")
        d2 = sdb._parse_bt_complete_dt("08-12-2026 10:16:25")
        d3 = sdb._parse_bt_complete_dt("2026-12-07 23:58:49")
        d_nan = sdb._parse_bt_complete_dt("nan")

        self.assertEqual((d1.year, d1.month, d1.day), (2026, 12, 7))
        self.assertEqual((d2.year, d2.month, d2.day), (2026, 12, 8))
        self.assertEqual((d3.year, d3.month, d3.day), (2026, 12, 7))
        self.assertTrue(sdb.pd.isna(d_nan))

    def test_get_bt_contracts_by_hd_merges_realtime_ht_bt_theo_ngay(self):
        fake_conn = MagicMock()
        fake_cur = MagicMock()
        fake_cur.fetchall.return_value = [
            {
                "Số_HĐ": "SGH100",
                "Nhân_viên": "PNC01.OLD",
                "TG_Hoàn_Tất": "01/12/2026 09:00:00",
                "TG_Tạo": "01/12/2026 08:00:00",
                "date_complete": "2026-12-01",
                "dt_complete": "2026-12-01 09:00:00",
            }
        ]
        fake_conn.cursor.return_value.__enter__.return_value = fake_cur

        rt_rows = [
            {
                "so_hd": "SGH100",
                "inside_account": "PNC01.NEW",
                "ngay_hoan_tat": "08-12-2026 11:30:00",
                "ngay_bao_cao": "2026-12-08",
                "raw_json": {"Ngày checklist": "08-12-2026 10:00:00"},
            },
            {
                "so_hd": "SGH200",
                "inside_account": "PNC01.TODAY",
                "ngay_hoan_tat": "08-12-2026 10:45:00",
                "ngay_bao_cao": "2026-12-08",
                "raw_json": {},
            },
        ]

        with patch.object(sdb, "_get_bt_pg_connection", return_value=fake_conn), \
             patch.object(sdb, "_fetch_realtime_bt_by_hd", return_value=rt_rows):
            out = {r["so_hd"]: r for r in sdb.get_bt_contracts_by_hd(["SGH100", "SGH200"], "SG01")}

        self.assertEqual(set(out.keys()), {"SGH100", "SGH200"})
        self.assertEqual(out["SGH100"]["ngay"], "2026-12-08")
        self.assertEqual(out["SGH100"]["nhan_vien"], "PNC01.NEW")
        self.assertEqual(out["SGH200"]["ngay"], "2026-12-08")

    def test_q360_auto_rolls_stale_date_to_forward_on_scheduled_run(self):
        today_iso = datetime.now().strftime("%Y-%m-%d")
        sched = Quality360AutoScheduler()
        sched._date_from = "2026-12-01"
        sched._date_to = "2026-12-03"  # Stale date_to from 5 days ago

        saved_cfgs = []
        sched.set_hooks(
            eligible=lambda: {
                "bt": {
                    "branch": "SG01",
                    "hds": {"SGH999": "2026-12-06 10:00:00"},
                    "done_after": {},
                }
            },
            fetch_bt=lambda codes, branch: [
                {
                    "so_hd": "SGH999",
                    "nhan_vien": "PNC01.A",
                    "tg_hoan_tat": f"08/12/2026 10:00:00",
                    "tg_tao": "07/12/2026 15:00:00",
                    "ngay": today_iso,
                    "data_source": "bao_tri",
                    "complete_dt": datetime.strptime(today_iso + " 10:00:00", "%Y-%m-%d %H:%M:%S"),
                }
            ],
            ensure_login=lambda force_reset=False: (False, "skip_login_in_test"),
            on_config_change=lambda *args: saved_cfgs.append(args),
        )

        with patch("modules.quality360_auto._save_state"):
            sched._run_cycle(manual=False)

        self.assertEqual(sched._date_to, today_iso)
        self.assertEqual(sched._summary["with_bt"], 1)
        self.assertTrue(len(saved_cfgs) >= 1)


if __name__ == "__main__":
    unittest.main()

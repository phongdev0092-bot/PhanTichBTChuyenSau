import os
import tempfile
import unittest
from datetime import date
from unittest.mock import patch

import app as app_module
from modules import bc_tien_do_realtime_zalo as bctd


class TestBcTienDoRealtimeZalo(unittest.TestCase):
    def setUp(self):
        self.app = app_module.app
        self.client = self.app.test_client()
        self.tmp = tempfile.TemporaryDirectory(prefix="bc_tien_do_test_")
        self._orig_zalo_rt = os.environ.get("ZALO_RUNTIME_DIR")
        os.environ["ZALO_RUNTIME_DIR"] = os.path.join(self.tmp.name, "zalo_alert")

    def tearDown(self):
        if self._orig_zalo_rt is None:
            os.environ.pop("ZALO_RUNTIME_DIR", None)
        else:
            os.environ["ZALO_RUNTIME_DIR"] = self._orig_zalo_rt
        self.tmp.cleanup()

    def test_01_ca1_top3_bottom_floor_skip_and_2day_consecutive_log(self):
        # 5 NS trực CA1: A=1, B=3, C=5, D=6 (>5 bỏ qua), E=8 (>5 bỏ qua); F=0 nhưng Ca O (không phải CA1 -> không tag)
        fake_rt_report = {
            "rows": [
                {"hoTen": "Nguyen A", "insideAccount": "PNC01.A", "maNv": "NV1", "doiTruong": "Nguyễn Hồng Phong", "block": "B1", "isActive": True, "slTk": 0, "slBt": 1, "tongHoanTat": 1},
                {"hoTen": "Tran B", "insideAccount": "PNC01.B", "maNv": "NV2", "doiTruong": "Nguyễn Hồng Phong", "block": "B1", "isActive": True, "slTk": 1, "slBt": 2, "tongHoanTat": 3},
                {"hoTen": "Le C", "insideAccount": "PNC01.C", "maNv": "NV3", "doiTruong": "Nguyễn Hồng Phong", "block": "B1", "isActive": True, "slTk": 2, "slBt": 3, "tongHoanTat": 5},
                {"hoTen": "Pham D", "insideAccount": "PNC01.D", "maNv": "NV4", "doiTruong": "Nguyễn Hồng Phong", "block": "B1", "isActive": True, "slTk": 2, "slBt": 4, "tongHoanTat": 6},
                {"hoTen": "Hoang E", "insideAccount": "PNC01.E", "maNv": "NV5", "doiTruong": "Nguyễn Hồng Phong", "block": "B1", "isActive": True, "slTk": 3, "slBt": 5, "tongHoanTat": 8},
                {"hoTen": "Vo F", "insideAccount": "PNC01.F", "maNv": "NV6", "doiTruong": "Nguyễn Hồng Phong", "block": "B1", "isActive": True, "slTk": 0, "slBt": 0, "tongHoanTat": 0},
            ]
        }
        fake_shifts = {
            "PNC01.A": "CA1",
            "PNC01.B": "CA1",
            "PNC01.C": "CA1",
            "PNC01.D": "CA1",
            "PNC01.E": "CA1",
            "PNC01.F": "O",
        }

        # Ghi sẵn log chốt 17:30 ngày hôm qua (2026-12-06) có PNC01.A & PNC01.B
        bctd.record_finalize_log_entry({
            "date": "2026-12-06",
            "dateLabel": "06/12/2026",
            "recordedAt": "06/12/2026 17:30:02",
            "slot": "17:30",
            "skipThreshold": 5,
            "topBottomN": 3,
            "groupName": bctd.DEFAULT_GROUP_NAME,
            "bottomTop3": [
                {"insideAccount": "PNC01.A", "hoTen": "Nguyen A", "tongHoanTat": 2},
                {"insideAccount": "PNC01.B", "hoTen": "Tran B", "tongHoanTat": 4},
            ],
            "consecutive2Days": [],
        })

        cfg = bctd.save_config({
            "doi_truong": ["Nguyễn Hồng Phong"],
            "skip_threshold_cases": 5,
            "top_bottom_n": 3,
            "daily_times": ["13:30", "17:30"],
            "finalize_slot_time": "17:30",
        })

        with (
            patch.object(bctd.rt_svc, "get_realtime_progress_report", return_value=fake_rt_report),
            patch.object(bctd, "_build_shift_map_for_date", return_value=fake_shifts),
        ):
            rep = bctd.build_report_data(cfg, date_str="2026-12-07", slot_label="17:30")
            # Top 3 dưới chỉ gồm A(1), B(3), C(5) — bỏ qua F(Ca O) và bỏ qua D(6 > 5), E(8 > 5)
            bottom_accs = [x["insideAccount"] for x in rep["bottomTop3"]]
            self.assertEqual(bottom_accs, ["PNC01.A", "PNC01.B", "PNC01.C"])

            # 2 ngày liên tục phải phát hiện đúng A & B
            consec_accs = [x["insideAccount"] for x in rep["consecutive2Days"]]
            self.assertEqual(consec_accs, ["PNC01.A", "PNC01.B"])

            # Thử chỉnh mức sàn xuống 2 ca -> chỉ còn A(1), B(3 > 2) và C(5 > 2) bị bỏ qua!
            cfg_low = {**cfg, "skip_threshold_cases": 2}
            rep_low = bctd.build_report_data(cfg_low, date_str="2026-12-07", slot_label="17:30")
            self.assertEqual([x["insideAccount"] for x in rep_low["bottomTop3"]], ["PNC01.A"])

            # Kiểm tra render ảnh PNG thành công (magic bytes PNG)
            png = bctd.render_report_png(rep, is_finalize_slot=True)
            self.assertTrue(png.startswith(b"\x89PNG"))


if __name__ == "__main__":
    unittest.main()

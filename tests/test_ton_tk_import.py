"""
Tests cho tính năng DATA Trước Triển Khai (ton_tk):
1. supabase_db: ALLOWED_TABLES chứa 'ton_tk', extract_row_fields('ton_tk') chuẩn cột, fetch_table_summary xử lý 404 gracefully.
2. inside_import: get_date_range (ngày 1 tháng trước -> ngày cuối tháng này, kể cả tháng 1 & năm nhuận),
   _is_huy_thi_cong_label lọc chính xác 'Hủy thi công'.
3. app._import_ton_tk_file: xóa sạch data cũ của chi nhánh (clear_table_data('ton_tk')) rồi mới nạp mới (import_records('ton_tk')).
4. API /api/supabase/import (table_name='ton_tk'), /api/auto_import_tk/start, /api/auto_import_tk/schedule (auth, CSRF, validation, PUBLIC_EDITION=404).
"""

from __future__ import annotations

import os
import tempfile
import unittest
from datetime import date
from unittest.mock import MagicMock, patch

import pandas as pd

import app as flask_app_module
from modules import inside_import, supabase_db


class TestTonTkImport(unittest.TestCase):
    def setUp(self):
        self.client = flask_app_module.app.test_client()
        self.orig_env = dict(os.environ)

    def tearDown(self):
        os.environ.clear()
        os.environ.update(self.orig_env)

    def _headers(self):
        return {"Origin": "http://localhost", "Content-Type": "application/json"}

    def test_01_supabase_allowed_and_extract_fields_for_ton_tk(self):
        self.assertIn("ton_tk", supabase_db.ALLOWED_TABLES)

        sample = {
            "data": {
                "STT": "1",
                "Vùng": "HCM",
                "Số HĐ": "SGH001234",
                "Đối tác": "DT-Test",
                "Block": "BLK-01",
                "Tình trạng": "Chờ thi công",
                "TG tạo PTC": "25/11/2026 09:30:00",
                "Nhân sự": "an.nm",
            }
        }
        so_hd, nv, tg_ht, tg_tao = supabase_db.extract_row_fields(sample, table="ton_tk")
        self.assertEqual(so_hd, "SGH001234")
        self.assertEqual(nv, "an.nm")
        self.assertEqual(tg_tao, "25/11/2026 09:30:00")
        self.assertEqual(tg_ht, "25/11/2026 09:30:00")

    def test_02_date_range_and_ptc_filter_rule(self):
        # Tháng 11 -> 01/10 đến 30/11
        self.assertEqual(inside_import.get_date_range(date(2026, 11, 25)), (date(2026, 10, 1), date(2026, 11, 30)))
        # Tháng 1 -> 01/12 năm trước đến 31/01
        self.assertEqual(inside_import.get_date_range(date(2027, 1, 15)), (date(2026, 12, 1), date(2027, 1, 31)))
        # Năm nhuận tháng 2 -> 01/01 đến 29/02
        self.assertEqual(inside_import.get_date_range(date(2028, 2, 10)), (date(2028, 1, 1), date(2028, 2, 29)))

        # Lọc đúng 'Hủy thi công', giữ lại toàn bộ trạng thái khác
        self.assertTrue(inside_import._is_huy_thi_cong_label("Hủy thi công"))
        self.assertTrue(inside_import._is_huy_thi_cong_label("  HUY THI CONG "))
        self.assertTrue(inside_import._is_huy_thi_cong_label("Đã hủy thi công"))
        for keep_label in ("Chờ thi công", "Đang thi công", "Chờ điều phối", "Hoàn tất", "Tạm hoãn"):
            self.assertFalse(inside_import._is_huy_thi_cong_label(keep_label), f"Không được loại '{keep_label}'")

    def test_03_import_ton_tk_file_clears_branch_then_inserts(self):
        df = pd.DataFrame([
            {"STT": "1", "Số HĐ": "SGH000111", "Nhân sự": "an.nm", "TG tạo PTC": "25/11/2026 08:00:00", "Block": "BLK-01"},
            {"STT": "2", "Số HĐ": "SGH000222", "Nhân sự": "binh.lh", "TG tạo PTC": "25/11/2026 09:00:00", "Block": "BLK-02"},
        ])
        with tempfile.NamedTemporaryFile(suffix=".xlsx", delete=False) as tf:
            xlsx_path = tf.name
        try:
            df.to_excel(xlsx_path, index=False)
            call_order = []

            def fake_clear(tbl, branch=None):
                call_order.append(("clear", tbl, branch))
                return True, "ok"

            def fake_import(tbl, recs):
                call_order.append(("import", tbl, len(recs), recs[0]["data"].get("chi_nhanh")))
                return True, "ok", len(recs)

            with (
                patch.object(flask_app_module, "clear_table_data", side_effect=fake_clear),
                patch.object(flask_app_module, "import_records", side_effect=fake_import),
                patch.object(flask_app_module.branch_manager, "add_branch"),
            ):
                ok, msg, count = flask_app_module._import_ton_tk_file(xlsx_path, "SG01")

            self.assertTrue(ok, msg)
            self.assertEqual(count, 2)
            self.assertEqual(call_order[0], ("clear", "ton_tk", "SG01"))
            self.assertEqual(call_order[1], ("import", "ton_tk", 2, "SG01"))
        finally:
            try:
                os.unlink(xlsx_path)
            except OSError:
                pass

    def test_04_fetch_table_summary_handles_ton_tk_404_gracefully(self):
        resp_bt = MagicMock(status_code=206, headers={"Content-Range": "0-0/300"})
        resp_tk_404 = MagicMock(status_code=404, headers={})

        def fake_get(url, **kwargs):
            return resp_tk_404 if "/ton_tk?" in url else resp_bt

        with (
            patch.object(supabase_db, "_count_bt_records", return_value=(1234, "bt")),
            patch.object(supabase_db.branch_manager, "get_branch_bt_info", return_value={"db_url": ""}),
            patch.object(supabase_db.requests, "get", side_effect=fake_get),
        ):
            summary = supabase_db.fetch_table_summary("SG01")

        self.assertEqual(summary["bao_tri"], 1234)
        self.assertEqual(summary["ton_bao_tri"], 300)
        self.assertEqual(summary["ton_tk"], 0)
        self.assertTrue(summary["ton_tk_missing"])

    def test_05_ton_tk_api_endpoints_and_guards(self):
        # Chưa đăng nhập -> 401
        r_unauth = self.client.get("/api/auto_import_tk/schedule")
        self.assertEqual(r_unauth.status_code, 401)

        # PUBLIC_EDITION=1 -> 404
        os.environ["PUBLIC_EDITION"] = "1"
        r_pub = self.client.get("/api/auto_import_tk/schedule")
        self.assertEqual(r_pub.status_code, 404)
        os.environ.pop("PUBLIC_EDITION", None)

        fake_cfg = {"ton_tk_auto_enabled": False, "ton_tk_auto_interval": 30, "ton_tk_auto_branch": "SG01"}

        def fake_save(new_cfg):
            fake_cfg.update(new_cfg)

        user_session = ({"username": "adm", "role": "Admin"}, None)
        with (
            patch.object(flask_app_module, "_verify_current_session", return_value=user_session),
            patch.object(flask_app_module, "load_user_config", side_effect=lambda: dict(fake_cfg)),
            patch.object(flask_app_module, "save_user_config", side_effect=fake_save),
            patch.object(flask_app_module, "_ensure_ton_tk_scheduler_started"),
        ):
            # CSRF thiếu Origin -> 403
            r_csrf = self.client.post("/api/auto_import_tk/schedule", json={"enabled": True})
            self.assertEqual(r_csrf.status_code, 403)

            # Lưu lịch hợp lệ (interval clamp về [10, 240])
            r_sched = self.client.post(
                "/api/auto_import_tk/schedule",
                json={"enabled": True, "interval_minutes": 45, "chi_nhanh": "SG01"},
                headers=self._headers(),
            )
            self.assertEqual(r_sched.status_code, 200)
            sc = r_sched.get_json()["schedule"]
            self.assertTrue(sc["enabled"])
            self.assertEqual(sc["interval_minutes"], 45)
            self.assertEqual(sc["chi_nhanh"], "SG01")

            # /api/auto_import_tk/start thiếu chi_nhanh -> 400
            r_no_branch = self.client.post("/api/auto_import_tk/start", json={}, headers=self._headers())
            self.assertEqual(r_no_branch.status_code, 400)

            # Manual JSON upload vào /api/supabase/import với table_name='ton_tk' xóa cũ rồi nạp mới
            with (
                patch.object(flask_app_module, "clear_table_data", return_value=(True, "ok")) as mock_clear,
                patch.object(flask_app_module, "import_records", return_value=(True, "ok", 1)) as mock_imp,
                patch.object(flask_app_module.branch_manager, "add_branch"),
            ):
                r_up = self.client.post(
                    "/api/supabase/import",
                    json={
                        "table_name": "ton_tk",
                        "chi_nhanh": "SG01",
                        "records": [{"Số HĐ": "SGH009999", "Nhân sự": "an.nm"}],
                    },
                    headers=self._headers(),
                )
            self.assertEqual(r_up.status_code, 200)
            mock_clear.assert_called_once_with("ton_tk", branch="SG01")
            mock_imp.assert_called_once()

    def test_06_wait_download_detects_overwritten_same_day_file(self):
        with tempfile.TemporaryDirectory(prefix="tk_dl_test_") as tmp:
            fpath = os.path.join(tmp, "bao_cao_chi_tiet_ton__2026-11-26.xlsx")
            with open(fpath, "wb") as f:
                f.write(b"old-content")
            before = inside_import._snapshot_dir(tmp)
            # Giả lập Chrome ghi đè đúng tên file cũ trong cùng ngày
            with open(fpath, "wb") as f:
                f.write(b"new-overwritten-content-with-more-bytes")
            found = inside_import._wait_download(before, timeout=3, download_dir=tmp, poll_interval=0.05)
            self.assertEqual(found, fpath)


if __name__ == "__main__":
    unittest.main()

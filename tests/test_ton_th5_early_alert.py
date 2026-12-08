import unittest
from datetime import datetime, timedelta
from unittest.mock import patch

from modules import ton_bao_tri_alert as tba


class TestTonTh5EarlyAlert(unittest.TestCase):
    def test_sanitize_config_defaults_for_th5(self):
        cfg = tba._sanitize_config({})
        self.assertTrue(cfg["th5_enabled"])
        self.assertEqual(cfg["th5_bt_hours"], 12)
        self.assertEqual(cfg["th5_tk_hours"], 24)
        self.assertEqual(cfg["th5_daily_times"], ["09:00", "14:00", "17:00"])
        self.assertTrue(cfg["th5_auto_pull_before_send"])

    def test_evaluate_inclusive_keeps_100_percent_bt_in_selected_blocks_with_only_group_members(self):
        """
        Tái hiện đúng lỗi thực tế sáng 08/12:
        - `only_group_members=True` + `blocks=["Phuong Long Truong-003"]`
        - KTV 1 khớp nhóm Zalo, KTV 2 thuộc đúng Block nhưng chưa khớp Zalo (`matchedInGroup=False`),
          và 1 ca BT có hậu tố `Block = "Phuong Long Truong-003 - L2"`.
        -> Phải giữ ĐỦ cả 3 ca Bảo Trì >= 12H (khớp 1:1 với Dashboard >> Tồn TK-BT), chỉ loại ca < 12H và ca ngoài Block!
        """
        fixed_now = datetime(2026, 12, 8, 9, 0, 0, tzinfo=tba.VN_TZ)
        fmt = lambda dt: dt.strftime("%d/%m/%Y %H:%M:%S")
        bt_rows = [
            # 1) BT đúng 12.0h, KTV khớp trong nhóm Zalo
            {
                "data": {
                    "Số hợp đồng": "BT_MATCHED_12",
                    "Chi nhánh": "SG01",
                    "Block": "Phuong Long Truong-003",
                    "Đối tác": "PNC",
                    "Nhân sự": "PNC01.KHOA",
                    "Thời gian tạo": fmt(fixed_now - timedelta(hours=12)),
                }
            },
            # 2) BT 15.5h, KTV thuộc đúng Block nhưng không khớp nickname Zalo + cột Block có hậu tố '- L2'
            {
                "data": {
                    "so_hd": "BT_UNMATCHED_KTV_15",
                    "Chi Nhánh": "SG01",
                    "BLOCK": "Phuong Long Truong-003 - L2",
                    "Đối tác": "PNC",
                    "Nhân Viên": "PNC01.TULA",
                    "Thời Gian Tạo": fmt(fixed_now - timedelta(hours=15, minutes=30)),
                }
            },
            # 3) BT 18.0h chưa phân công trong Block chọn
            {
                "data": {
                    "Số HĐ": "BT_UNASSIGNED_18",
                    "Chi nhánh": "SG01",
                    "Block": "Phuong Long Truong-003",
                    "Đối tác": "PNC",
                    "Nhân sự": "",
                    "Thời gian tạo": fmt(fixed_now - timedelta(hours=18)),
                }
            },
            # 4) BT < 12H -> loại
            {
                "data": {
                    "Số HĐ": "BT_UNDER_12",
                    "Chi nhánh": "SG01",
                    "Block": "Phuong Long Truong-003",
                    "Đối tác": "PNC",
                    "Nhân sự": "PNC01.KHOA",
                    "Thời gian tạo": fmt(fixed_now - timedelta(hours=11, minutes=50)),
                }
            },
            # 5) BT >= 12H nhưng thuộc Block khác -> loại
            {
                "data": {
                    "Số HĐ": "BT_OTHER_BLOCK",
                    "Chi nhánh": "SG01",
                    "Block": "Phuong Khac-999",
                    "Đối tác": "PNC",
                    "Nhân sự": "PNC01.KHOA",
                    "Thời gian tạo": fmt(fixed_now - timedelta(hours=20)),
                }
            },
        ]
        tk_rows = [
            {
                "data": {
                    "Số hợp đồng": "TK_EXACT_24",
                    "Chi nhánh": "SG01",
                    "Block": "Phuong Long Truong-003",
                    "Đối tác": "PNC",
                    "Nhân sự": "PNC01.TULA",
                    "TG tạo PTC": fmt(fixed_now - timedelta(hours=24)),
                }
            },
        ]
        member_ctx = {
            "members": [{"id": "111222333", "displayName": "Khoa Đăng Bùi", "zaloName": "Khoa Đăng Bùi"}],
            "manualMap": {"PNC01.KHOA": "111222333"},
            "legacyUidNames": {},
        }
        cfg = tba._sanitize_config({
            "branch": "SG01",
            "blocks": ["Phuong Long Truong-003"],
            "only_group_members": True,
            "th4_bt_hours": 12,
            "th4_tk_hours": 24,
            "th4_send_as_image": False,
        })

        res = tba.evaluate_th4_alerts(
            cfg,
            member_ctx=member_ctx,
            now_dt=fixed_now,
            bt_rows_override=bt_rows,
            tk_rows_override=tk_rows,
            include_image_preview=False,
            inclusive=True,
        )

        matched_ids = {c["so_hd"] for c in res["cases"]}
        self.assertEqual(
            matched_ids,
            {"BT_MATCHED_12", "BT_UNMATCHED_KTV_15", "BT_UNASSIGNED_18", "TK_EXACT_24"},
        )
        self.assertEqual(res["summary"]["bt_over_24h"], 3)
        self.assertEqual(res["summary"]["tk_over_72h"], 1)

    def test_run_th5_alert_cycle_uses_correct_pull_kwargs_and_passes_member_ctx(self):
        call_order = []

        def fake_pull(*, branch=None, include_ton_bt=None, include_ton_tk=None, trigger="manual", triggered_by=""):
            call_order.append(("pull", branch, include_ton_bt, include_ton_tk, trigger))
            return {"status": "done"}

        def fake_member_ctx(group_id="", refresh=False):
            call_order.append(("member_ctx", group_id))
            return {
                "members": [{"id": "999888777", "displayName": "Khoa Đăng Bùi"}],
                "manualMap": {},
                "legacyUidNames": {},
            }

        def fake_eval(cfg, **kwargs):
            m_ctx = kwargs.get("member_ctx") or {}
            call_order.append((
                "eval",
                cfg.get("th4_bt_hours"),
                cfg.get("th4_tk_hours"),
                kwargs.get("inclusive"),
                len(m_ctx.get("members") or []),
            ))
            return {
                "cases": [{"so_hd": "BT12", "ticket_kind": "BT", "ton_hours": 12.5, "nhan_su": "PNC01.A", "staff_display_name": "NV A"}],
                "summary": {"total": 1, "bt_over_24h": 1, "tk_over_72h": 0},
                "meta": {"branch": "SG01", "targetGroupId": "123456789", "targetGroupName": "Test Group"},
            }

        def fake_batches(cases, now_dt, cfg, **kwargs):
            call_order.append(("batches", len(cases), kwargs.get("trigger_label")))
            return [{
                "caption": "BT >12H & TK >24H",
                "mentions": [],
                "imageBase64": "AAAA",
                "filename": "th5.png",
                "width": 100,
                "height": 100,
                "caseCount": 1,
            }]

        def fake_sidecar(method, path, payload=None, timeout=15):
            call_order.append(("sidecar", method, path, (payload or {}).get("msg")))
            return 200, {"ok": True, "sent": 1}

        cfg_override = {
            "branch": "SG01",
            "group_id": "123456789",
            "group_name": "Test Group",
            "th5_enabled": True,
            "th5_bt_hours": 12,
            "th5_tk_hours": 24,
            "th5_auto_pull_before_send": True,
        }

        with patch("modules.dashboard_ops_service.run_lt_auto_update_cycle", side_effect=fake_pull), \
             patch.object(tba, "fetch_sidecar_member_context", side_effect=fake_member_ctx), \
             patch.object(tba, "evaluate_th4_alerts", side_effect=fake_eval), \
             patch.object(tba, "build_th4_image_batches", side_effect=fake_batches), \
             patch.object(tba, "_sidecar_caller", side_effect=fake_sidecar), \
             patch.object(tba, "load_ton_config", return_value=tba._sanitize_config(cfg_override)), \
             patch.object(tba, "save_th5_state"):
            code, payload = tba.run_th5_alert_cycle(
                trigger="th5_daily_09:00",
                dry_run=False,
                cfg_override=cfg_override,
                slot_hhmm="09:00",
            )

        self.assertEqual(code, 200)
        self.assertTrue(payload["ok"])
        self.assertTrue(payload["pulledData"]["ok"])
        self.assertEqual(payload["sent"], 1)
        self.assertEqual(call_order[0], ("pull", "SG01", True, True, "th5_pre_pull_09:00"))
        self.assertEqual(call_order[1], ("member_ctx", "123456789"))
        self.assertEqual(call_order[2], ("eval", 12, 24, True, 1))
        self.assertEqual(call_order[3], ("batches", 1, "Nhắc sớm 09:00"))
        self.assertEqual(call_order[4], ("sidecar", "POST", "/internal/send-image", "BT ≥12H & TK ≥24H"))


if __name__ == "__main__":
    unittest.main()

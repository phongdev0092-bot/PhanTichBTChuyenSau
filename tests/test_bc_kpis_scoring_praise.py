import json
import os
import tempfile
import unittest
from unittest.mock import patch

from modules import bc_kpis_tong_quan_zalo as mod


def _make_emp(
    idx: int,
    *,
    tk: int = 10,
    bt: int = 5,
    swap: int = 1,
    rt_tk: float | None = 10.0,
    rt_bt: float | None = 5.0,
    cll30n: float = 2.0,
    clps7n: float = 1.0,
    clpn7n_tk: float = 0.0,
    total_dh: float = 98.0,
) -> dict:
    return {
        "account": f"PNC01.NV{idx:02d}",
        "name": f"Nhân Viên {idx:02d}",
        "code": f"00{idx:02d}",
        "team_lead": "Nguyễn Hồng Phong",
        "region": "SG01",
        "partner": "PNC01",
        "block": "Phuong Long Truong-001",
        "phuong": "Phuong Long Truong",
        "tk_kpi_volume": tk,
        "bt_volume": bt,
        "tk_swap_volume": swap,
        "tk_gt_72h": 0,
        "bt_gt_24h": 0,
        "rt_tk_hours": rt_tk,
        "rt_tk_fmt": f"{rt_tk:.2f}H" if rt_tk is not None else "-",
        "rt_tk_status": "PASS" if (rt_tk is not None and rt_tk <= 18.0) else ("NONE" if rt_tk is None else "FAIL"),
        "rt_bt_hours": rt_bt,
        "rt_bt_fmt": f"{rt_bt:.2f}H" if rt_bt is not None else "-",
        "rt_bt_status": "PASS" if (rt_bt is not None and rt_bt <= 8.0) else ("NONE" if rt_bt is None else "FAIL"),
        "cll30n_count": 0,
        "clps7n_count": 0,
        "kh_cls_count": 10,
        "cll30n_pct": cll30n,
        "clps7n_pct": clps7n,
        "cll30n_status": "PASS" if cll30n <= 7.0 else "FAIL",
        "clps7n_status": "PASS" if clps7n <= 3.0 else "FAIL",
        "clpn7n_tk_count": 0,
        "clpn7n_tk_pct": clpn7n_tk,
        "clpn7n_tk_status": "PASS" if clpn7n_tk <= 3.0 else "FAIL",
        "total_dung_hen_pct": total_dh,
        "tk_dung_hen_pct": total_dh,
        "bt_dung_hen_pct": total_dh,
        "dung_hen_status": "PASS" if total_dh >= 97.2 else "FAIL",
    }


class TestBcKpisScoringAndPraise(unittest.TestCase):
    def test_scoring_15_eligible_and_2_ineligible(self) -> None:
        emps = []
        # 15 NS đủ điều kiện (index 1 tốt nhất tất cả 6 chỉ số -> 90đ, index 15 thấp nhất -> 6đ)
        for i in range(1, 16):
            emps.append(
                _make_emp(
                    i,
                    tk=10,
                    bt=5,
                    swap=1,
                    rt_tk=5.0 + i,        # nhỏ nhất = 6.0 (15đ), lớn nhất = 20.0 (1đ)
                    rt_bt=2.0 + i * 0.5,  # nhỏ nhất = 2.5 (15đ), lớn nhất = 9.5 (1đ)
                    cll30n=0.5 * i,       # nhỏ nhất = 0.5 (15đ), lớn nhất = 7.5 (1đ)
                    clps7n=0.2 * i,       # nhỏ nhất = 0.2 (15đ), lớn nhất = 3.0 (1đ)
                    clpn7n_tk=0.1 * i,    # nhỏ nhất = 0.1 (15đ), lớn nhất = 1.5 (1đ)
                    total_dh=100.0 - i,   # cao nhất = 99.0 (15đ), nhỏ nhất = 85.0 (1đ)
                )
            )
        # 2 NS có tổng KL = 0 -> không xét
        emps.append(_make_emp(16, tk=0, bt=0, swap=0, rt_tk=None, rt_bt=None, cll30n=0, clps7n=0, clpn7n_tk=0, total_dh=100.0))
        emps.append(_make_emp(17, tk=0, bt=0, swap=0, rt_tk=None, rt_bt=None, cll30n=0, clps7n=0, clpn7n_tk=0, total_dh=0.0))

        res = mod.compute_kpi_scores_and_ranks(emps)
        self.assertEqual(res["eligible_count"], 15)
        self.assertEqual(res["max_score"], 90)

        best = res["by_account"]["PNC01.NV01"]
        self.assertTrue(best["eligible"])
        self.assertEqual(best["total_score"], 90)
        self.assertEqual(best["rank"], 1)
        self.assertEqual(
            best["breakdown"],
            {"rt_tk": 15, "rt_bt": 15, "cll30n": 15, "clps7n": 15, "clpn7n_tk": 15, "total_dh": 15},
        )

        worst = res["by_account"]["PNC01.NV15"]
        self.assertTrue(worst["eligible"])
        self.assertEqual(worst["total_score"], 6)
        self.assertEqual(worst["rank"], 15)
        self.assertEqual(
            worst["breakdown"],
            {"rt_tk": 1, "rt_bt": 1, "cll30n": 1, "clps7n": 1, "clpn7n_tk": 1, "total_dh": 1},
        )

        for acc in ("PNC01.NV16", "PNC01.NV17"):
            inelig = res["by_account"][acc]
            self.assertFalse(inelig["eligible"])
            self.assertIsNone(inelig["total_score"])
            self.assertIsNone(inelig["rank"])

        self.assertEqual([t["account"] for t in res["top3"]], ["PNC01.NV01", "PNC01.NV02", "PNC01.NV03"])

    def test_ties_and_missing_rt_metric(self) -> None:
        emps = [
            _make_emp(1, rt_tk=8.0, rt_bt=4.0, cll30n=0.0, clps7n=0.0, clpn7n_tk=0.0, total_dh=100.0),
            _make_emp(2, rt_tk=8.0, rt_bt=4.0, cll30n=0.0, clps7n=0.0, clpn7n_tk=0.0, total_dh=100.0),
            _make_emp(3, tk=0, bt=5, swap=0, rt_tk=None, rt_bt=6.0, cll30n=2.0, clps7n=1.0, clpn7n_tk=1.5, total_dh=96.0),
        ]
        res = mod.compute_kpi_scores_and_ranks(emps)
        self.assertEqual(res["eligible_count"], 3)
        self.assertEqual(res["max_score"], 18)
        self.assertEqual(res["by_account"]["PNC01.NV01"]["total_score"], 18)
        self.assertEqual(res["by_account"]["PNC01.NV02"]["total_score"], 18)
        self.assertEqual(res["by_account"]["PNC01.NV01"]["rank"], 1)
        self.assertEqual(res["by_account"]["PNC01.NV02"]["rank"], 1)
        # NV03 có rt_tk=None -> breakdown rt_tk là None (0đ), không bị crash hay nhận 3đ
        self.assertIsNone(res["by_account"]["PNC01.NV03"]["breakdown"]["rt_tk"])
        self.assertEqual(res["by_account"]["PNC01.NV03"]["rank"], 3)

    def test_top3_praise_caption_positive_and_utf16_mentions(self) -> None:
        emps = [
            _make_emp(1, rt_tk=6.0, rt_bt=3.0, cll30n=0.0, clps7n=0.0, total_dh=100.0),
            _make_emp(2, rt_tk=8.0, rt_bt=4.0, cll30n=1.0, clps7n=0.5, total_dh=99.0),
            _make_emp(3, rt_tk=10.0, rt_bt=5.0, cll30n=2.0, clps7n=1.0, total_dh=98.0),
        ]
        ranking = mod.compute_kpi_scores_and_ranks(emps)
        payload = {
            "periodLabel": "01/12/2026 → 10/12/2026",
            "scopeLabel": "Nguyễn Hồng Phong",
            "ranking_summary": ranking,
        }

        with tempfile.TemporaryDirectory() as tmpdir:
            with open(os.path.join(tmpdir, "ktv-map.json"), "w", encoding="utf-8") as f:
                json.dump(
                    {
                        "PNC01.NV01": {"uid": "111111", "displayName": "Nguyễn Văn An"},
                        "PNC01.NV02": {"uid": "222222", "displayName": "Trần Minh Bình"},
                    },
                    f,
                    ensure_ascii=False,
                )
            with patch.object(mod, "_get_runtime_dir", return_value=tmpdir):
                caption, mentions = mod.build_top3_praise_caption_and_mentions(payload)

        lower_cap = caption.lower()
        for forbidden in ("phê bình", "top 3 dưới", "thấp nhất", "yêu cầu", "kém nhất"):
            self.assertNotIn(forbidden, lower_cap)
        self.assertIn("PS7N BT:", caption)
        self.assertIn("PS7N TK:", caption)

        self.assertEqual(len(mentions), 2)
        u16_bytes = caption.encode("utf-16-le")
        for m, expected_tag in zip(mentions, ("@Nguyễn Văn An", "@Trần Minh Bình")):
            pos = m["pos"]
            length = m["len"]
            sliced = u16_bytes[pos * 2 : (pos + length) * 2].decode("utf-16-le")
            self.assertEqual(sliced, expected_tag)

    def test_render_images_and_send_both_main_and_praise(self) -> None:
        emps = [
            _make_emp(1, rt_tk=6.0, rt_bt=3.0, cll30n=0.0, clps7n=0.0, total_dh=100.0),
            _make_emp(2, rt_tk=8.0, rt_bt=4.0, cll30n=1.0, clps7n=0.5, total_dh=99.0),
            _make_emp(3, rt_tk=10.0, rt_bt=5.0, cll30n=2.0, clps7n=1.0, total_dh=98.0),
        ]
        fake_report = {
            "overall_summary": {
                "total_nv_active": 3,
                "tk_total_volume": 30,
                "tk_volume_kpi": 30,
                "bt_volume": 15,
                "total_work_volume": 45,
                "total_dung_hen_pct": 99.0,
                "dung_hen_status": "PASS",
                "rt_tk_fmt": "8.00H",
                "rt_tk_status": "PASS",
                "rt_bt_fmt": "4.00H",
                "rt_bt_status": "PASS",
                "cll30n_pct": 1.0,
                "cll30n_status": "PASS",
                "clps7n_pct": 0.5,
                "clps7n_status": "PASS",
                "clpn7n_tk_pct": 0.0,
                "clpn7n_tk_status": "PASS",
            },
            "dich_vu": {"scoped": True, "summary": {}},
            "employees": emps,
            "metadata": {"last_sync_time": "10/12/2026 17:00:00"},
        }

        sent_calls: list[dict] = []

        def fake_sidecar(method: str, path: str, body: dict, timeout: float):
            sent_calls.append({"method": method, "path": path, "body": body})
            return 200, {"ok": True, "groupId": "99999", "groupName": "Team Phong", "sentAt": "2026-12-10T17:30:00+07:00"}

        with (
            patch.object(mod.kpi_svc, "get_kpi_report", return_value=fake_report),
            patch.object(mod, "_sidecar_caller", side_effect=fake_sidecar),
        ):
            code, res = mod.send_bc_kpis_tong_quan(trigger="bc_kpis_manual", skip_health_guard=True)

        self.assertEqual(code, 200)
        self.assertTrue(res["ok"])
        self.assertEqual(res["sent"], 2)
        self.assertTrue(res["praiseSent"])
        self.assertEqual(len(sent_calls), 2)
        self.assertEqual(sent_calls[0]["body"]["mailType"], "bc_kpis_tong_quan")
        self.assertEqual(sent_calls[1]["body"]["mailType"], "bc_kpis_top3_praise")


if __name__ == "__main__":
    unittest.main()

"""
Tests toàn diện cho tính năng Cảnh báo Zalo Tồn Bảo Trì (tích hợp MYBAE -> Supabase):
1. Phân loại TH1 (đủ 4 cột + gộp TH4b chỉ có Hẹn Đỏ), TH2 (trống 4 cột), TH3 (Hẹn Xanh + 3 nguồn đặc biệt), TH4a (bỏ qua).
2. Tính hạn TH1 theo giờ kết thúc Múi hẹn đỏ (kể cả 22:00 - 24:00) và ngưỡng nhắc cấu hình.
3. Tính SLA 120p cho TH2 & TH3 (on_time / warn <=30p / overdue >=120p).
4. Bộ lọc đa chi nhánh (Chi nhánh, Đối tác, Block, Chỉ KTV trong nhóm Zalo) & phát hiện dữ liệu cũ (isStale).
5. Khớp thành viên Zalo 5 bậc + ktv-map + legacy-uid-names + người dự phòng tùy chỉnh theo chi nhánh.
6. Kiểm tra độ lệch UTF-16 cho styles và mentions (sau emoji đa byte) để khớp 100% với zca-js & React.
7. Chống gửi trùng theo mốc leo thang (on_time -> warn -> overdue) và chu kỳ lặp quá hạn.
8. Bảo mật Flask API /api/mail/zalo/ton/* (401, 403 non-Admin, 404 PUBLIC_EDITION, CSRF, validation, LIVE_SEND guard).
"""

from __future__ import annotations

import os
import shutil
import tempfile
import unittest
from datetime import datetime, timedelta
from unittest.mock import patch

import app as flask_app_module
from modules import ton_bao_tri_alert as ton
from modules.ton_bao_tri_alert import VN_TZ


def _make_row(
    so_hd: str,
    *,
    chi_nhanh: str = "SG01",
    doi_tac: str = "DT-A",
    block: str = "BLK-01",
    ten_day_du: str = "Nguyễn Minh An",
    nhan_su: str = "an.nm",
    nx: str = "",
    mx: str = "",
    nd: str = "",
    md: str = "",
    tg_tao: str = "25/11/2026 09:00:00",
    nguon_tao: str = "SR-HTKT",
    so_lan_hen: str | int = "",
    created_at: str = "2026-11-25T03:30:00+00:00",
) -> dict:
    return {
        "so_hd": so_hd,
        "nhan_vien": nhan_su,
        "created_at": created_at,
        "data": {
            "Số HĐ": so_hd,
            "chi_nhanh": chi_nhanh,
            "Chi nhánh": chi_nhanh,
            "Đói tác": doi_tac,
            "Block": block,
            "Tên đầy đủ": ten_day_du,
            "Nhân sự": nhan_su,
            "Ngày hẹn Xanh": nx,
            "Múi hẹn xanh": mx,
            "Ngày hẹn đỏ": nd,
            "Múi hẹn đỏ": md,
            "Số lần hẹn": so_lan_hen,
            "Thời gian tạo": tg_tao,
            "Nguồn tạo": nguon_tao,
        },
    }


def _make_tk_row(
    so_hd: str,
    *,
    chi_nhanh: str = "SG01",
    doi_tac: str = "DT-A",
    block: str = "BLK-01",
    block_ns: str = "BLK-01 - L1",
    nhan_su: str = "an.nm",
    tg_tao_ptc: str = "20/11/2026 09:00:00",
    ghi_chu: str = "",
    created_at: str = "2026-11-25T03:30:00+00:00",
) -> dict:
    return {
        "so_hd": so_hd,
        "nhan_vien": nhan_su,
        "created_at": created_at,
        "data": {
            "Số HĐ": so_hd,
            "chi_nhanh": chi_nhanh,
            "Chi nhánh": chi_nhanh,
            "Đối tác": doi_tac,
            "Block": block,
            "Block nhân sự": block_ns,
            "Nhân sự": nhan_su,
            "TG tạo PTC": tg_tao_ptc,
            "Ghi chú triển khai TIN/PNC": ghi_chu,
        },
    }


def _utf16_slice(text: str, start: int, length: int) -> str:
    raw = text.encode("utf-16-le")
    return raw[start * 2 : (start + length) * 2].decode("utf-16-le")


class TestTonBaoTriAlertEngine(unittest.TestCase):
    def setUp(self):
        self.tmp_dir = tempfile.mkdtemp(prefix="ton_alert_test_")
        self.orig_env = dict(os.environ)
        os.environ["ZALO_RUNTIME_DIR"] = self.tmp_dir
        self.now = datetime(2026, 11, 25, 10, 30, 0, tzinfo=VN_TZ)
        self.member_ctx = {
            "groupId": "999999999999",
            "groupName": "Nhóm Test SG01",
            "members": [
                {"id": "100000001", "displayName": "Minh An", "zaloName": "Minh An"},
                {"id": "100000002", "displayName": "Hoàng Bình", "zaloName": "Hoang Binh"},
                {"id": "100000099", "displayName": "Quản Lý Test", "zaloName": "Quan Ly Test"},
            ],
            "manualMap": {"Trần Văn Cường": "555555555"},
            "legacyUidNames": {"555555555": {"displayName": "Hoàng Bình", "zaloName": "Hoang Binh"}},
            "accountZaloMap": {
                "an.nm": "100000001",       # Khớp trực tiếp UID từ Sheet GID 1939803573
                "cuong.tv": "555555555",    # UID cũ trên Sheet -> dịch qua legacyUidNames sang Hoàng Bình
            },
            "employeeNameMap": {
                "an.nm": "Nguyễn Minh An",
                "binh.lh": "Lê Hoàng Bình",
                "cuong.tv": "Trần Văn Cường",
                "ngoai.nv": "Người Ngoài Nhóm",
            },
            "fallbackUid": "100000099",
            "fallbackName": "Quản Lý Test",
        }

    def tearDown(self):
        os.environ.clear()
        os.environ.update(self.orig_env)
        shutil.rmtree(self.tmp_dir, ignore_errors=True)

    def test_01_classify_th1_and_th4b_merged_end_of_slot(self):
        cfg = ton.load_ton_config()

        # TH1 đầy đủ 4 cột — Quá hẹn đỏ (kết thúc 10:00, hiện tại 10:30 -> quá 30p)
        r_overdue = _make_row("SGH000001", nx="25/11/2026", mx="08:00 - 10:00", nd="25/11/2026", md="08:00 - 10:00")
        c_ov = ton.classify_ton_row(r_overdue, self.now, cfg)
        self.assertEqual(c_ov["case_type"], "TH1")
        self.assertFalse(c_ov["is_th4b_merged"])
        self.assertEqual(c_ov["stage"], "overdue")
        self.assertEqual(c_ov["overdue_minutes"], 30)
        self.assertTrue(c_ov["alert_eligible"])

        # TH4b (trống Hẹn Xanh, CÓ Hẹn Đỏ) — Gộp vào TH1! Kết thúc 11:15 -> còn 45p (<= 60p warn)
        r_th4b = _make_row("SGH000002", nx="", mx="", nd="25/11/2026", md="09:15 - 11:15")
        c_4b = ton.classify_ton_row(r_th4b, self.now, cfg)
        self.assertEqual(c_4b["case_type"], "TH1")
        self.assertTrue(c_4b["is_th4b_merged"])
        self.assertEqual(c_4b["stage"], "warn")
        self.assertEqual(c_4b["remaining_minutes"], 45)
        self.assertTrue(c_4b["alert_eligible"])

        # TH1 còn xa (kết thúc 16:00 -> còn 330p > 60p -> upcoming, chưa nhắc)
        r_far = _make_row("SGH000003", nx="25/11/2026", mx="14:00 - 16:00", nd="25/11/2026", md="14:00 - 16:00")
        c_far = ton.classify_ton_row(r_far, self.now, cfg)
        self.assertEqual(c_far["case_type"], "TH1")
        self.assertEqual(c_far["stage"], "upcoming")
        self.assertFalse(c_far["alert_eligible"])

        # Múi 22:00 - 24:00 xử lý không lỗi sang 00:00 hôm sau
        dl_midnight = ton.parse_red_slot_deadline("25/11/2026", "22:00 - 24:00")
        self.assertEqual(dl_midnight, datetime(2026, 11, 26, 0, 0, 0, tzinfo=VN_TZ))

    def test_02_classify_th2_empty_4_cols_sla_120(self):
        cfg = ton.load_ton_config()

        # Tạo lúc 09:45 -> tuổi 45p, còn 75p -> ĐÚNG HẸN (on_time)
        r_ok = _make_row("SGH000010", tg_tao="25/11/2026 09:45:00")
        c_ok = ton.classify_ton_row(r_ok, self.now, cfg)
        self.assertEqual(c_ok["case_type"], "TH2")
        self.assertEqual(c_ok["stage"], "on_time")
        self.assertEqual(c_ok["remaining_minutes"], 75)
        self.assertTrue(c_ok["alert_eligible"])

        # Tạo lúc 08:50 -> tuổi 100p, còn 20p (<=30p) -> warn
        r_warn = _make_row("SGH000011", tg_tao="25/11/2026 08:50:00")
        c_warn = ton.classify_ton_row(r_warn, self.now, cfg)
        self.assertEqual(c_warn["case_type"], "TH2")
        self.assertEqual(c_warn["stage"], "warn")
        self.assertEqual(c_warn["remaining_minutes"], 20)

        # Tạo lúc 08:00 -> tuổi 150p -> QUÁ HẸN 30p
        r_ov = _make_row("SGH000012", tg_tao="25/11/2026 08:00:00")
        c_ov = ton.classify_ton_row(r_ov, self.now, cfg)
        self.assertEqual(c_ov["case_type"], "TH2")
        self.assertEqual(c_ov["stage"], "overdue")
        self.assertEqual(c_ov["overdue_minutes"], 30)

    def test_03_classify_th3_sources_and_th4a_ignored(self):
        cfg = ton.load_ton_config()

        for src in (
            "SR - Omni (HiFPT)",
            "SR HTKT- Auto CL nhánh 2 tổng đài",
            "SR HTKT - Auto CL nhánh 2 tổng đài",
            "CPELAB",
        ):
            r = _make_row("SGH000020", nx="26/11/2026", mx="14:00 - 16:00", tg_tao="25/11/2026 09:30:00", nguon_tao=src)
            c = ton.classify_ton_row(r, self.now, cfg)
            self.assertEqual(c["case_type"], "TH3", f"Nguồn '{src}' phải vào TH3")
            self.assertEqual(c["stage"], "on_time")
            self.assertEqual(c["remaining_minutes"], 60)

        # TH4a: Hẹn Xanh, trống Hẹn Đỏ, nguồn khác -> IGNORED (không nhắc)
        for other_src in ("SR-HTKT", "SR - CSCĐ", "SR - HiFPT", "VoiceChat"):
            r = _make_row("SGH000029", nx="25/11/2026", mx="14:00 - 16:00", tg_tao="25/11/2026 07:00:00", nguon_tao=other_src)
            c = ton.classify_ton_row(r, self.now, cfg)
            self.assertEqual(c["case_type"], "IGNORED", f"Nguồn '{other_src}' phải bỏ qua (TH4a)")
            self.assertFalse(c["alert_eligible"])

        # Điều kiện cột O (Số lần hẹn) cho TH3: chỉ nhắc khi = 0 hoặc = 1; nếu > 1 thì bỏ qua
        for ok_cnt in (0, "0", 1, "1", "1.0", ""):
            r = _make_row(
                "SGH000030",
                nx="26/11/2026",
                mx="14:00 - 16:00",
                tg_tao="25/11/2026 09:30:00",
                nguon_tao="CPELAB",
                so_lan_hen=ok_cnt,
            )
            c = ton.classify_ton_row(r, self.now, cfg)
            self.assertEqual(c["case_type"], "TH3", f"Số lần hẹn={ok_cnt!r} phải nhắc TH3")
            self.assertTrue(c["alert_eligible"])

        for skip_cnt in (2, "2", "2.0", 3, "3", "7"):
            r = _make_row(
                "SGH000031",
                nx="26/11/2026",
                mx="14:00 - 16:00",
                tg_tao="25/11/2026 07:00:00",
                nguon_tao="SR - Omni (HiFPT)",
                so_lan_hen=skip_cnt,
            )
            c = ton.classify_ton_row(r, self.now, cfg)
            self.assertEqual(c["case_type"], "IGNORED", f"Số lần hẹn={skip_cnt!r} > 1 phải bỏ qua TH3")
            self.assertFalse(c["alert_eligible"])
            self.assertIn("Số lần hẹn", c["status_label"])

    def test_04_utf16_offsets_and_grouping_behavior(self):
        rows = [
            # TH2 -> 1 tin riêng (cột S = an.nm -> Sheet ID_ZALO 100000001; ten_day_du là Tên Khách Hàng!)
            _make_row(
                "SGH000101",
                ten_day_du="Khách Hàng Alpha",
                nhan_su="an.nm",
                tg_tao="25/11/2026 09:45:00",
                nguon_tao="Tao tu Inside",
            ),
            # TH1 quá hạn (binh.lh -> Employee Sheet Họ Tên NV -> Hoàng Bình 100000002)
            # + TH1 sắp hạn (cuong.tv -> Sheet ID_ZALO cũ 555555555 -> dịch legacy sang Hoàng Bình 100000002)
            _make_row("SGH000102", ten_day_du="Khách Hàng Beta", nhan_su="binh.lh", nd="25/11/2026", md="08:00 - 10:00"),
            _make_row("SGH000103", ten_day_du="Khách Hàng Gamma", nhan_su="cuong.tv", nd="25/11/2026", md="09:00 - 11:00"),
            # TH3 quá hạn (ngoai.nv không có trong nhóm -> fallback Quản Lý Test)
            # + TH3 chưa phân công (cột S trống -> fallback Quản Lý Test + [chưa phân công])
            _make_row(
                "SGH000104",
                ten_day_du="Minh An",  # Cố tình đặt tên KH trùng tên KTV để chứng minh KHÔNG lấy Tên đầy đủ!
                nhan_su="ngoai.nv",
                nx="25/11/2026",
                mx="14:00 - 16:00",
                tg_tao="25/11/2026 08:00:00",
                nguon_tao="SR - Omni (HiFPT)",
            ),
            _make_row(
                "SGH000105",
                ten_day_du="Khách Hàng Delta",
                nhan_su="",
                nx="25/11/2026",
                mx="14:00 - 16:00",
                tg_tao="25/11/2026 09:40:00",
                nguon_tao="CPELAB",
            ),
        ]

        res = ton.evaluate_ton_alerts(
            member_ctx=self.member_ctx,
            rows_override=rows,
            state_override={},
            now_dt=self.now,
        )
        msgs = res["messages"]
        self.assertEqual(len(msgs), 3)  # 1 TH2 riêng + 1 TH1 gom + 1 TH3 gom
        self.assertEqual([m["caseType"] for m in msgs], ["TH2", "TH1", "TH3"])
        self.assertEqual(msgs[0]["caseCount"], 1)
        self.assertEqual(msgs[1]["caseCount"], 2)
        self.assertEqual(msgs[2]["caseCount"], 2)

        # Kiểm tra 100% vị trí UTF-16 của mentions cắt đúng chuỗi @Tên (không lệch do emoji!)
        for m in msgs:
            self.assertGreater(len(m["mentions"]), 0)
            for ment in m["mentions"]:
                sliced = _utf16_slice(m["msg"], ment["pos"], ment["len"])
                self.assertTrue(sliced.startswith("@"), f"Mention lệch UTF-16: got {sliced!r}")
                self.assertIn(ment["uid"], ("100000001", "100000002", "100000099"))

        # Kiểm tra cột S an.nm -> khớp trực tiếp Sheet ID_ZALO
        c_an = next(c for c in res["cases"] if c["so_hd"] == "SGH000101")
        self.assertEqual(c_an["mention"]["uid"], "100000001")
        self.assertEqual(c_an["mention"]["matchSource"], "sheet_uid")

        # Kiểm tra cột S cuong.tv -> Sheet ID_ZALO cũ 555555555 -> dịch legacy sang Hoàng Bình 100000002
        c_cuong = next(c for c in res["cases"] if c["so_hd"] == "SGH000103")
        self.assertEqual(c_cuong["mention"]["uid"], "100000002")
        self.assertEqual(c_cuong["mention"]["matchSource"], "sheet_uid_translated")
        self.assertTrue(c_cuong["mention"]["matchedInGroup"])

        # Kiểm tra ngoai.nv KHÔNG bị khớp nhầm sang tên KH "Minh An" -> fallback Quản Lý Test
        c_out = next(c for c in res["cases"] if c["so_hd"] == "SGH000104")
        self.assertEqual(c_out["mention"]["uid"], "100000099")
        self.assertTrue(c_out["mention"]["isFallback"])
        self.assertFalse(c_out["is_unassigned"])

        # Kiểm tra cột S trống -> is_unassigned=True + tag Quản Lý Test + có [chưa phân công] trong tin nhắn
        c_unassigned = next(c for c in res["cases"] if c["so_hd"] == "SGH000105")
        self.assertTrue(c_unassigned["is_unassigned"])
        self.assertEqual(c_unassigned["mention"]["uid"], "100000099")
        self.assertIn("[chưa phân công]", msgs[2]["msg"])
        self.assertIn("Ca 2 Móc Hẹn Xanh - Đỏ. Xanh System Xử Lý 120P Từ Khi Lên", msgs[1]["msg"])
        self.assertIn("Hẹn Xanh System Nguồn HIFPT/CPE/ Auto Nhánh 2 Xử Lý Trong 120P Từ Khi Lên", msgs[2]["msg"])

    def test_05_multibranch_scope_filters_and_stale_detection(self):
        old_ts = "2026-11-16T07:00:00+00:00"
        fresh_ts = "2026-11-25T03:20:00+00:00"  # 10:20 VN -> cách 10:30 là 10p
        rows_all = [
            _make_row("SGH000201", chi_nhanh="SG01", doi_tac="DT-A", block="BLK-01", nhan_su="an.nm", created_at=fresh_ts),
            _make_row("SGH000202", chi_nhanh="SG01", doi_tac="DT-A", block="BLK-01", nhan_su="", created_at=fresh_ts),
            _make_row("SGH000203", chi_nhanh="SG01", doi_tac="DT-B", block="BLK-02", nhan_su="ngoai.nv", created_at=fresh_ts),
            _make_row("SG8000301", chi_nhanh="SG8", doi_tac="DT-C", block="BLK-88", created_at=old_ts),
            _make_row("OLD000401", chi_nhanh="", created_at="2026-09-27T01:00:00+00:00"),
        ]

        opts = ton.get_ton_filter_options(selected_branch="SG01", all_rows_override=rows_all, now_dt=self.now)
        self.assertEqual(opts["legacyEmptyBranchCount"], 1)
        by_branch = {b["name"]: b for b in opts["branches"]}
        self.assertEqual(by_branch["SG01"]["count"], 3)
        self.assertFalse(by_branch["SG01"]["isStale"])
        self.assertEqual(by_branch["SG8"]["count"], 1)
        self.assertTrue(by_branch["SG8"]["isStale"])
        self.assertEqual({p["name"] for p in opts["partners"]}, {"DT-A", "DT-B"})
        self.assertEqual({b["name"] for b in opts["blocks"]}, {"BLK-01", "BLK-02"})

        sg01_rows = [r for r in rows_all if r["data"]["chi_nhanh"] == "SG01"]

        # Khi chọn Block=["BLK-01"] + only_group_members=True:
        # -> GIỮ CẢ SGH000201 (an.nm thuộc nhóm) VÀ SGH000202 (chưa phân công thuộc Block đã chọn -> tag Quản Lý Test)!
        res_blk = ton.evaluate_ton_alerts(
            cfg_override={"branch": "SG01", "blocks": ["BLK-01"], "only_group_members": True},
            member_ctx=self.member_ctx,
            rows_override=sg01_rows,
            state_override={},
            now_dt=self.now,
        )
        self.assertEqual(res_blk["summary"]["afterScopeFilter"], 2)
        self.assertEqual({c["so_hd"] for c in res_blk["cases"]}, {"SGH000201", "SGH000202"})

        # Khi KHÔNG chọn Block nào + only_group_members=True: chỉ giữ KTV thuộc nhóm (SGH000201)
        res_all = ton.evaluate_ton_alerts(
            cfg_override={"branch": "SG01", "blocks": [], "only_group_members": True},
            member_ctx=self.member_ctx,
            rows_override=sg01_rows,
            state_override={},
            now_dt=self.now,
        )
        self.assertEqual(res_all["summary"]["afterScopeFilter"], 1)
        self.assertEqual(res_all["cases"][0]["so_hd"], "SGH000201")

    def test_06_dedup_escalation_and_overdue_repeat(self):
        cfg = ton.load_ton_config()
        case_on_time = {"alert_eligible": True, "stage": "on_time"}
        case_warn = {"alert_eligible": True, "stage": "warn"}
        case_overdue = {"alert_eligible": True, "stage": "overdue"}

        # Mới phát hiện on_time -> gửi
        ok, reason = ton.evaluate_dedup_decision(case_on_time, None, self.now, cfg)
        self.assertTrue(ok)
        self.assertEqual(reason, "new_on_time")

        # Đã gửi on_time, vẫn on_time -> không gửi lại
        state_ot = {"stage": "on_time", "last_sent_at": (self.now - timedelta(minutes=20)).isoformat()}
        ok, _ = ton.evaluate_dedup_decision(case_on_time, state_ot, self.now, cfg)
        self.assertFalse(ok)

        # Leo thang on_time -> warn (<= 30p) -> gửi ngay!
        ok, reason = ton.evaluate_dedup_decision(case_warn, state_ot, self.now, cfg)
        self.assertTrue(ok)
        self.assertEqual(reason, "escalated_warn")

        # Leo thang warn -> overdue -> gửi ngay!
        state_warn = {"stage": "warn", "last_sent_at": (self.now - timedelta(minutes=10)).isoformat()}
        ok, reason = ton.evaluate_dedup_decision(case_overdue, state_warn, self.now, cfg)
        self.assertTrue(ok)
        self.assertEqual(reason, "escalated_overdue")

        # Đã gửi overdue cách 20p (< 60p repeat) -> chưa gửi lại
        state_ov_recent = {"stage": "overdue", "last_sent_at": (self.now - timedelta(minutes=20)).isoformat()}
        ok, _ = ton.evaluate_dedup_decision(case_overdue, state_ov_recent, self.now, cfg)
        self.assertFalse(ok)

        # Đã gửi overdue cách 65p (>= 60p repeat) -> nhắc lại
        state_ov_old = {"stage": "overdue", "last_sent_at": (self.now - timedelta(minutes=65)).isoformat()}
        ok, reason = ton.evaluate_dedup_decision(case_overdue, state_ov_old, self.now, cfg)
        self.assertTrue(ok)
        self.assertEqual(reason, "repeat_overdue")

    def test_07_th4_threshold_scope_and_staff_grouping(self):
        # now = 25/11/2026 10:30 VN_TZ
        bt_rows = [
            # BT >24H (26.0h) -> giữ, thuộc an.nm
            _make_row("SGHBT001", doi_tac="DT-A", block="BLK-01", nhan_su="an.nm", tg_tao="24/11/2026 08:30:00"),
            # BT đúng 24.0h -> bỏ qua (chỉ lấy >24H)
            _make_row("SGHBT002", doi_tac="DT-A", block="BLK-01", nhan_su="an.nm", tg_tao="24/11/2026 10:30:00"),
            # BT <24H -> bỏ qua
            _make_row("SGHBT003", doi_tac="DT-A", block="BLK-01", nhan_su="binh.lh", tg_tao="25/11/2026 08:00:00"),
            # BT >24H (48.5h) chưa phân công thuộc BLK-01 đang chọn -> giữ, tag Quản Lý Test
            _make_row("SGHBT004", doi_tac="DT-A", block="BLK-01", nhan_su="", tg_tao="23/11/2026 10:00:00"),
            # BT >24H nhưng ngoài Block lọc -> bỏ qua
            _make_row("SGHBT005", doi_tac="DT-A", block="BLK-99", nhan_su="an.nm", tg_tao="22/11/2026 10:00:00"),
        ]
        tk_rows = [
            # TK >72H (74.0h), Block nhân sự có hậu tố '- L2' vẫn khớp BLK-01, gom chung vào @Minh An
            _make_tk_row(
                "SGHTK001",
                doi_tac="DT-A",
                block="KHAC",
                block_ns="BLK-01 - L2",
                nhan_su="an.nm",
                tg_tao_ptc="22/11/2026 08:30:00",
                ghi_chu="Đang chờ KH hẹn lại",
            ),
            # TK đúng 72.0h -> bỏ qua (chỉ lấy >72H)
            _make_tk_row(
                "SGHTK002",
                doi_tac="DT-A",
                block="BLK-01",
                block_ns="BLK-01 - L1",
                nhan_su="an.nm",
                tg_tao_ptc="22/11/2026 10:30:00",
            ),
            # TK >72H (96.0h) của binh.lh -> giữ, chưa note
            _make_tk_row(
                "SGHTK003",
                doi_tac="DT-A",
                block="BLK-01",
                block_ns="BLK-01 - L1",
                nhan_su="binh.lh",
                tg_tao_ptc="21/11/2026 10:30:00",
                ghi_chu="",
            ),
        ]

        res = ton.evaluate_th4_alerts(
            cfg_override={"branch": "SG01", "partners": ["DT-A"], "blocks": ["BLK-01"], "only_group_members": True},
            member_ctx=self.member_ctx,
            bt_rows_override=bt_rows,
            tk_rows_override=tk_rows,
            now_dt=self.now,
            trigger_label="Đợt 17:15",
        )
        s = res["summary"]
        self.assertEqual(s["total"], 4)
        self.assertEqual(s["bt_over_24h"], 2)
        self.assertEqual(s["tk_over_72h"], 2)
        self.assertEqual(s["staff_count"], 3)
        self.assertEqual(s["messages_count"], 1)

        msg_obj = res["messages"][0]
        self.assertEqual(msg_obj["caseType"], "TH4")
        self.assertEqual(msg_obj["caseCount"], 4)
        txt = msg_obj["msg"]
        # Kiểu A: mỗi nhân sự chỉ @tag 1 lần kèm tổng ca BT/TK
        self.assertEqual(len(msg_obj["mentions"]), 3)
        self.assertIn("@Minh An (2 ca: 1 BT >24H · 1 TK >72H)", txt)
        self.assertIn("[BT] SGHBT001 — 26.0h", txt)
        self.assertIn("[TK] SGHTK001 — 74.0h | BLK-01 | Đã có note", txt)
        self.assertIn("@Hoàng Bình (1 ca: 1 TK >72H)", txt)
        self.assertIn("[TK] SGHTK003 — 96.0h | BLK-01 | Chưa note", txt)
        self.assertIn("@Quản Lý Test [chưa phân công] (1 ca: 1 BT >24H)", txt)
        # Nhóm chưa phân công đứng sau các KTV đã phân công
        self.assertLess(txt.index("@Minh An"), txt.index("@Quản Lý Test"))
        self.assertLess(txt.index("@Hoàng Bình"), txt.index("@Quản Lý Test"))

        # Kiểm tra độ lệch UTF-16 chính xác tuyệt đối sau emoji đa byte
        for ment in msg_obj["mentions"]:
            sliced = _utf16_slice(txt, ment["pos"], ment["len"])
            self.assertTrue(sliced.startswith("@"), f"TH4 mention lệch UTF-16: {sliced!r}")
            self.assertIn(ment["uid"], ("100000001", "100000002", "100000099"))

    def test_08_th4_zero_overdue_skips_and_once_per_day_triggers(self):
        # 1) 0 ca quá hạn -> KHÔNG gọi sidecar, bỏ qua không gửi tin
        clean_bt = [_make_row("SGHBT100", nhan_su="an.nm", tg_tao="25/11/2026 08:00:00")]
        clean_tk = [_make_tk_row("SGHTK100", nhan_su="an.nm", tg_tao_ptc="24/11/2026 08:00:00")]
        calls: list[dict] = []

        def _fake_sidecar(method, path, body, timeout):
            calls.append({"method": method, "path": path, "body": body})
            return 200, {"ok": True, "sent": len((body or {}).get("messages") or [])}

        with patch.object(ton, "_sidecar_caller", _fake_sidecar):
            code, res_clean = ton.run_th4_alert_cycle(
                trigger="th4_first_update",
                dry_run_override=False,
                bt_rows_override=clean_bt,
                tk_rows_override=clean_tk,
                member_ctx_override=self.member_ctx,
                now_dt=self.now,
            )
            self.assertEqual(code, 200)
            self.assertEqual(res_clean.get("skipped"), "NO_OVERDUE_CASES")
            self.assertEqual(res_clean.get("sent"), 0)
            self.assertEqual(len(calls), 0)

            # 2) Có ca quá hạn: reset state -> th4_first_update chỉ gửi ĐÚNG 1 lần/ngày
            ton.reset_th4_state()
            overdue_bt = [_make_row("SGHBT200", nhan_su="an.nm", tg_tao="23/11/2026 08:00:00")]
            overdue_tk = [_make_tk_row("SGHTK200", nhan_su="an.nm", tg_tao_ptc="20/11/2026 08:00:00")]

            code1, res1 = ton.run_th4_alert_cycle(
                trigger="th4_first_update",
                dry_run_override=False,
                bt_rows_override=overdue_bt,
                tk_rows_override=overdue_tk,
                member_ctx_override=self.member_ctx,
                now_dt=self.now,
            )
            self.assertEqual(code1, 200)
            self.assertTrue(res1["ok"])
            self.assertEqual(res1["sent"], 1)
            self.assertEqual(len(calls), 1)

            # Update lần 2 trong cùng ngày -> bỏ qua
            code2, res2 = ton.run_th4_alert_cycle(
                trigger="th4_first_update",
                dry_run_override=False,
                bt_rows_override=overdue_bt,
                tk_rows_override=overdue_tk,
                member_ctx_override=self.member_ctx,
                now_dt=self.now + timedelta(hours=1),
            )
            self.assertEqual(code2, 200)
            self.assertEqual(res2.get("skipped"), "ALREADY_SENT_FIRST_UPDATE_TODAY")
            self.assertEqual(len(calls), 1)

            # Đợt 17:15 cùng ngày -> vẫn gửi 1 lần độc lập với đợt update đầu ngày
            dt_1715 = datetime(2026, 11, 25, 17, 15, 0, tzinfo=VN_TZ)
            code3, res3 = ton.run_th4_alert_cycle(
                trigger="th4_daily_1715",
                dry_run_override=False,
                bt_rows_override=overdue_bt,
                tk_rows_override=overdue_tk,
                member_ctx_override=self.member_ctx,
                now_dt=dt_1715,
            )
            self.assertEqual(code3, 200)
            self.assertEqual(res3["sent"], 1)
            self.assertEqual(len(calls), 2)

            # Gọi lại mốc 17:15 cùng ngày -> bỏ qua
            code4, res4 = ton.run_th4_alert_cycle(
                trigger="th4_daily_1715",
                dry_run_override=False,
                bt_rows_override=overdue_bt,
                tk_rows_override=overdue_tk,
                member_ctx_override=self.member_ctx,
                now_dt=dt_1715 + timedelta(minutes=1),
            )
            self.assertEqual(code4, 200)
            self.assertEqual(res4.get("skipped"), "ALREADY_SENT_DAILY_SLOT_TODAY")
            self.assertEqual(len(calls), 2)

            # Sang ngày hôm sau -> th4_first_update tự mở khóa gửi lại
            dt_tomorrow = datetime(2026, 11, 26, 8, 30, 0, tzinfo=VN_TZ)
            code5, res5 = ton.run_th4_alert_cycle(
                trigger="th4_first_update",
                dry_run_override=False,
                bt_rows_override=overdue_bt,
                tk_rows_override=overdue_tk,
                member_ctx_override=self.member_ctx,
                now_dt=dt_tomorrow,
            )
            self.assertEqual(code5, 200)
            self.assertEqual(res5["sent"], 1)
            self.assertEqual(len(calls), 3)

    def test_09_th4_flexible_interval_and_multi_daily_slots(self):
        # 1) Lưu cấu hình TH 4 linh hoạt: chu kỳ 60p + 3 mốc giờ trong ngày
        saved = ton.save_ton_config({
            "th4_enabled": True,
            "th4_interval_enabled": True,
            "th4_interval_minutes": 60,
            "th4_daily_enabled": True,
            "th4_daily_times": ["17:15", "9:00", "14:00", "09:00"],
        })
        self.assertTrue(saved["th4_interval_enabled"])
        self.assertEqual(saved["th4_interval_minutes"], 60)
        self.assertTrue(saved["th4_daily_enabled"])
        self.assertEqual(saved["th4_daily_times"], ["09:00", "14:00", "17:15"])
        self.assertEqual(saved["th4_daily_time"], "09:00")

        # 2) compute_next_th4_run chọn mốc gần nhất giữa chu kỳ 60p và các mốc giờ trong ngày
        now_1340 = datetime(2026, 11, 25, 13, 40, 0, tzinfo=VN_TZ)
        nxt_dt, nxt_reason = ton.compute_next_th4_run(saved, now_1340, last_th4_interval_mono=100.0, now_mono=100.0)
        self.assertEqual(nxt_dt, datetime(2026, 11, 25, 14, 0, 0, tzinfo=VN_TZ))
        self.assertEqual(nxt_reason, "Mốc 14:00")

        # Nếu tắt các mốc giờ cố định -> chỉ còn chu kỳ 60 phút
        only_iv = {**saved, "th4_daily_enabled": False}
        nxt_dt2, nxt_reason2 = ton.compute_next_th4_run(only_iv, now_1340, last_th4_interval_mono=100.0, now_mono=100.0)
        self.assertEqual(nxt_dt2, datetime(2026, 11, 25, 14, 40, 0, tzinfo=VN_TZ))
        self.assertIn("60 phút", nxt_reason2)

        # 3) Nhiều mốc giờ trong cùng 1 ngày đều chạy đúng 1 lần/mốc + chu kỳ interval chạy độc lập
        ton.reset_th4_state()
        overdue_bt = [_make_row("SGHBT300", nhan_su="an.nm", tg_tao="23/11/2026 08:00:00")]
        calls: list[dict] = []

        def _fake_sidecar(method, path, body, timeout):
            calls.append({"body": body})
            return 200, {"ok": True, "sent": len((body or {}).get("messages") or [])}

        with patch.object(ton, "_sidecar_caller", _fake_sidecar):
            # Mốc 09:00 -> gửi
            c1, r1 = ton.run_th4_alert_cycle(
                trigger="th4_daily",
                slot_hhmm="09:00",
                dry_run_override=False,
                bt_rows_override=overdue_bt,
                tk_rows_override=[],
                member_ctx_override=self.member_ctx,
                now_dt=datetime(2026, 11, 25, 9, 0, 0, tzinfo=VN_TZ),
            )
            self.assertEqual(c1, 200)
            self.assertEqual(r1["sent"], 1)

            # Gọi lại mốc 09:00 cùng ngày -> bỏ qua
            c1_dup, r1_dup = ton.run_th4_alert_cycle(
                trigger="th4_daily",
                slot_hhmm="09:00",
                dry_run_override=False,
                bt_rows_override=overdue_bt,
                tk_rows_override=[],
                member_ctx_override=self.member_ctx,
                now_dt=datetime(2026, 11, 25, 9, 2, 0, tzinfo=VN_TZ),
            )
            self.assertEqual(c1_dup, 200)
            self.assertEqual(r1_dup.get("skipped"), "ALREADY_SENT_DAILY_SLOT_TODAY")

            # Mốc 14:00 cùng ngày -> vẫn gửi!
            c2, r2 = ton.run_th4_alert_cycle(
                trigger="th4_daily",
                slot_hhmm="14:00",
                dry_run_override=False,
                bt_rows_override=overdue_bt,
                tk_rows_override=[],
                member_ctx_override=self.member_ctx,
                now_dt=datetime(2026, 11, 25, 14, 0, 0, tzinfo=VN_TZ),
            )
            self.assertEqual(c2, 200)
            self.assertEqual(r2["sent"], 1)

            # Chu kỳ th4_interval -> gửi độc lập và ghi last_interval_sent_at
            c3, r3 = ton.run_th4_alert_cycle(
                trigger="th4_interval",
                dry_run_override=False,
                bt_rows_override=overdue_bt,
                tk_rows_override=[],
                member_ctx_override=self.member_ctx,
                now_dt=datetime(2026, 11, 25, 15, 0, 0, tzinfo=VN_TZ),
            )
            self.assertEqual(c3, 200)
            self.assertEqual(r3["sent"], 1)
            self.assertTrue(bool(ton.load_th4_state().get("last_interval_sent_at")))
            self.assertEqual(len(calls), 3)

    def test_10_th4_image_render_and_send_image_with_mentions(self):
        # 1) Mặc định th4_send_as_image=True -> evaluate_th4_alerts trả về imagePreview PNG 8 cột hợp lệ
        bt_rows = [
            _make_row(
                "SGH489937",
                doi_tac="DT-A",
                block="Phuong Phuoc Long-002",
                nhan_su="an.nm",
                tg_tao="24/11/2026 06:00:00",
            ),
        ]
        bt_rows[0]["data"]["Tên đầy đủ"] = "Tran Van Binh"
        bt_rows[0]["data"]["Đội trưởng"] = "Nguyễn Hồng Phong"
        bt_rows[0]["data"]["TTSCBĐ 1"] = "Lỗi đăng nhập/ đăng ký"
        bt_rows[0]["data"]["Ghi Chú CC"] = "Đã liên hệ KH"

        tk_rows = [
            _make_tk_row(
                "SGHTK777",
                doi_tac="DT-A",
                block="Phuong Phuoc Long-002",
                block_ns="Phuong Phuoc Long-002 - L1",
                nhan_su="binh.lh",
                tg_tao_ptc="21/11/2026 08:00:00",
                ghi_chu="",
            ),
        ]
        tk_rows[0]["data"]["Tên KH"] = "Trịnh Thị Hiến"

        res = ton.evaluate_th4_alerts(
            cfg_override={"branch": "SG01", "th4_send_as_image": True},
            member_ctx=self.member_ctx,
            bt_rows_override=bt_rows,
            tk_rows_override=tk_rows,
            now_dt=self.now,
            trigger_label="Đợt 17:15",
        )
        self.assertTrue(res["summary"]["send_as_image"])
        img_prev = res.get("imagePreview")
        self.assertIsNotNone(img_prev)
        self.assertTrue(img_prev["imageDataUrl"].startswith("data:image/png;base64,"))
        self.assertEqual(img_prev["width"], 1680)
        self.assertGreater(img_prev["height"], 200)
        self.assertEqual(img_prev["pagesCount"], 1)
        self.assertEqual(img_prev["caseCount"], 2)

        # Kiểm tra độ lệch UTF-16 chính xác của @mentions trên caption ảnh
        caption = img_prev["caption"]
        self.assertEqual(len(img_prev["mentions"]), 2)
        for ment in img_prev["mentions"]:
            sliced = _utf16_slice(caption, ment["pos"], ment["len"])
            self.assertTrue(sliced.startswith("@"), f"TH4 image caption mention lệch UTF-16: {sliced!r}")
            self.assertIn(ment["uid"], ("100000001", "100000002"))

        # Kiểm tra byte PNG đầu chuẩn
        png_bytes, w, h = ton.render_th4_ton_table_image(res["cases"], self.now, ton.load_ton_config())
        self.assertTrue(png_bytes.startswith(b"\x89PNG\r\n\x1a\n"))
        self.assertEqual(w, 1680)
        self.assertGreater(h, 200)

        # 2) run_th4_alert_cycle với th4_send_as_image=True gọi /internal/send-image kèm imageBase64 + mentions
        calls: list[dict] = []

        def _fake_sidecar(method, path, body, timeout):
            calls.append({"method": method, "path": path, "body": body})
            return 200, {"ok": True, "sent": 1}

        with patch.object(ton, "_sidecar_caller", _fake_sidecar):
            code_img, res_img = ton.run_th4_alert_cycle(
                trigger="th4_manual",
                dry_run_override=False,
                cfg_override={"th4_send_as_image": True},
                bt_rows_override=bt_rows,
                tk_rows_override=tk_rows,
                member_ctx_override=self.member_ctx,
                now_dt=self.now,
            )
            self.assertEqual(code_img, 200)
            self.assertTrue(res_img["ok"])
            self.assertEqual(res_img["sendMode"], "image")
            self.assertEqual(res_img["sent"], 1)
            self.assertEqual(calls[0]["path"], "/internal/send-image")
            self.assertTrue(bool(calls[0]["body"].get("imageBase64")))
            self.assertEqual(len(calls[0]["body"].get("mentions") or []), 2)

            # 3) Tắt th4_send_as_image=False -> quay về /internal/send-batch dạng văn bản Kiểu A
            code_txt, res_txt = ton.run_th4_alert_cycle(
                trigger="th4_manual",
                dry_run_override=False,
                cfg_override={"th4_send_as_image": False},
                bt_rows_override=bt_rows,
                tk_rows_override=tk_rows,
                member_ctx_override=self.member_ctx,
                now_dt=self.now,
            )
            self.assertEqual(code_txt, 200)
            self.assertTrue(res_txt["ok"])
            self.assertEqual(res_txt["sendMode"], "text")
            self.assertEqual(calls[1]["path"], "/internal/send-batch")
            self.assertEqual(len(calls[1]["body"].get("messages") or []), 1)


class TestTonBaoTriAlertApi(unittest.TestCase):
    def setUp(self):
        self.client = flask_app_module.app.test_client()
        self.tmp_dir = tempfile.mkdtemp(prefix="ton_api_test_")
        self.orig_env = dict(os.environ)
        os.environ["ZALO_RUNTIME_DIR"] = self.tmp_dir
        os.environ["ZALO_LIVE_SEND"] = "false"

    def tearDown(self):
        os.environ.clear()
        os.environ.update(self.orig_env)
        shutil.rmtree(self.tmp_dir, ignore_errors=True)

    def _admin_headers(self):
        return {"Origin": "http://localhost", "Content-Type": "application/json"}

    def test_01_guards_auth_admin_public_and_csrf(self):
        # 401 chưa đăng nhập
        r = self.client.get("/api/mail/zalo/ton/config")
        self.assertEqual(r.status_code, 401)

        # 403 User thường
        with patch("modules.zalo_alert_api._verify_current_session", return_value=({"username": "u1", "role": "User"}, None)):
            r = self.client.get("/api/mail/zalo/ton/config")
            self.assertEqual(r.status_code, 403)

        # 404 khi PUBLIC_EDITION=1
        os.environ["PUBLIC_EDITION"] = "1"
        r = self.client.get("/api/mail/zalo/ton/config")
        self.assertEqual(r.status_code, 404)
        os.environ.pop("PUBLIC_EDITION", None)

        # 403 CSRF thiếu Origin trên PUT
        with patch("modules.zalo_alert_api._verify_current_session", return_value=({"username": "adm", "role": "Admin"}, None)):
            r = self.client.put("/api/mail/zalo/ton/config", json={"branch": "SG01"})
            self.assertEqual(r.status_code, 403)

    def test_02_config_save_validation_and_send_guards(self):
        with patch("modules.zalo_alert_api._verify_current_session", return_value=({"username": "adm", "role": "Admin"}, None)):
            # Lưu cấu hình hợp lệ
            r = self.client.put(
                "/api/mail/zalo/ton/config",
                json={"branch": "SG8", "th1_warn_minutes": 45, "only_group_members": True},
                headers=self._admin_headers(),
            )
            self.assertEqual(r.status_code, 200)
            body = r.get_json()
            self.assertTrue(body["ok"])
            self.assertEqual(body["config"]["branch"], "SG8")
            self.assertEqual(body["config"]["th1_warn_minutes"], 45)
            self.assertTrue(body["config"]["only_group_members"])

            # Reject group_id sai định dạng
            r_bad = self.client.put(
                "/api/mail/zalo/ton/config",
                json={"group_id": "../etc/passwd"},
                headers=self._admin_headers(),
            )
            self.assertEqual(r_bad.status_code, 400)

            # /ton/send bị chặn 403 khi ZALO_LIVE_SEND=false
            r_locked = self.client.post(
                "/api/mail/zalo/ton/send",
                json={"confirm_send": True},
                headers=self._admin_headers(),
            )
            self.assertEqual(r_locked.status_code, 403)

            # /ton/send đòi confirm_send=true khi ZALO_LIVE_SEND=true
            os.environ["ZALO_LIVE_SEND"] = "true"
            r_no_conf = self.client.post(
                "/api/mail/zalo/ton/send",
                json={"confirm_send": False},
                headers=self._admin_headers(),
            )
            self.assertEqual(r_no_conf.status_code, 400)

            # /ton/state/reset hoạt động bình thường
            ton.save_dedup_state({"sg01|SGH1|t": {"stage": "warn", "last_sent_at": datetime.now(ton.VN_TZ).isoformat()}})
            r_reset = self.client.post(
                "/api/mail/zalo/ton/state/reset",
                json={},
                headers=self._admin_headers(),
            )
            self.assertEqual(r_reset.status_code, 200)
            self.assertEqual(r_reset.get_json()["cleared"], 1)
            self.assertEqual(len(ton.load_dedup_state()), 0)

    def test_03_stale_data_skipped_on_auto_trigger(self):
        old_row = _make_row("SGH000999", created_at="2026-11-16T07:00:00+00:00")
        with (
            patch.object(ton.supabase_db, "fetch_all_records", return_value=[old_row]),
            patch.object(ton, "fetch_sidecar_member_context", return_value={"members": [], "manualMap": {}, "legacyUidNames": {}}),
        ):
            code, res = ton.run_ton_alert_cycle(trigger="ton_auto_import", dry_run_override=False)
            self.assertEqual(code, 200)
            self.assertEqual(res.get("skipped"), "STALE_DATA")
            self.assertEqual(res.get("sent"), 0)

    def test_04_th4_api_send_guards_and_config(self):
        with patch("modules.zalo_alert_api._verify_current_session", return_value=({"username": "adm", "role": "Admin"}, None)):
            # Lưu cấu hình TH 4 hợp lệ
            r_ok = self.client.put(
                "/api/mail/zalo/ton/config",
                json={
                    "th4_enabled": True,
                    "th4_send_on_first_update": True,
                    "th4_daily_time": "17:15",
                },
                headers=self._admin_headers(),
            )
            self.assertEqual(r_ok.status_code, 200)
            cfg = r_ok.get_json()["config"]
            self.assertTrue(cfg["th4_enabled"])
            self.assertTrue(cfg["th4_send_on_first_update"])
            self.assertEqual(cfg["th4_daily_time"], "17:15")

            # Giờ TH 4 sai định dạng -> 400
            r_bad_time = self.client.put(
                "/api/mail/zalo/ton/config",
                json={"th4_daily_time": "99:99"},
                headers=self._admin_headers(),
            )
            self.assertEqual(r_bad_time.status_code, 400)

            # /ton/th4/send live bị chặn 403 khi ZALO_LIVE_SEND=false
            r_locked = self.client.post(
                "/api/mail/zalo/ton/th4/send",
                json={"confirm_send": True, "dry_run": False},
                headers=self._admin_headers(),
            )
            self.assertEqual(r_locked.status_code, 403)

            # /ton/th4/send live đòi confirm_send=true khi ZALO_LIVE_SEND=true
            os.environ["ZALO_LIVE_SEND"] = "true"
            r_no_conf = self.client.post(
                "/api/mail/zalo/ton/th4/send",
                json={"confirm_send": False, "dry_run": False},
                headers=self._admin_headers(),
            )
            self.assertEqual(r_no_conf.status_code, 400)

            # /ton/th4/send với dry_run=True luôn cho phép chạy kể cả khi ZALO_LIVE_SEND=false
            os.environ["ZALO_LIVE_SEND"] = "false"
            with (
                patch.object(ton.supabase_db, "fetch_all_records", return_value=[]),
                patch.object(ton, "fetch_sidecar_member_context", return_value={"members": [], "manualMap": {}, "legacyUidNames": {}}),
            ):
                r_dry = self.client.post(
                    "/api/mail/zalo/ton/th4/send",
                    json={"dry_run": True},
                    headers=self._admin_headers(),
                )
                self.assertEqual(r_dry.status_code, 200)
                body = r_dry.get_json()
                self.assertTrue(body["ok"])
                self.assertEqual(body.get("skipped"), "NO_OVERDUE_CASES")
                self.assertEqual(body.get("sent"), 0)


if __name__ == "__main__":
    unittest.main()

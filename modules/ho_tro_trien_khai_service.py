"""
ho_tro_trien_khai_service.py — Dịch vụ Báo Cáo Hỗ Trợ Triển Khai cho Dashboard.

Đọc trực tiếp 4 tab trên Google Sheet Quản Lý Tác Vụ theo GID (không phụ thuộc tên tab):
- SPREADSHEET_ID: 1Sw-qSbLzvVdcW4rj7ywEZBEzKI6w5M82EQeYJUpdx7M
  - bypass (gid=0):           Bypass
  - port   (gid=1103185024):  Cập Nhật Port
  - manual (gid=909147347):   Phân Công Tay
  - spam   (gid=2070394876):  SpamPool

Chuẩn hóa cột "Thao Tác" về 4 trạng thái chuẩn và đối chiếu danh bạ HR để gắn
Họ tên / Đội Trưởng / Block đồng bộ với các tab Dashboard khác.
"""

from __future__ import annotations

import csv
import io
import logging
import re
import unicodedata
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, datetime, timedelta, timezone
from typing import Any

from modules import dashboard_ops_service as ops_svc

log = logging.getLogger("ho_tro_trien_khai_service")

VN_TZ = timezone(timedelta(hours=7))

SPREADSHEET_ID = "1Sw-qSbLzvVdcW4rj7ywEZBEzKI6w5M82EQeYJUpdx7M"
SPREADSHEET_URL = f"https://docs.google.com/spreadsheets/d/{SPREADSHEET_ID}/edit#gid=0"

STATUS_OPTIONS: list[str] = [
    "Chưa xử lý",
    "Đã xử lý",
    "Hủy",
    "Thao tác không thành công",
]

SHEET_CONFIG: dict[str, dict[str, Any]] = {
    "bypass": {
        "key": "bypass",
        "gid": 0,
        "label": "Bypass",
        "columns": [
            "ID",
            "Tác Vụ",
            "Email",
            "MSNV",
            "Account Inside",
            "SHD",
            "Nguyên Nhân 1",
            "Nguyên Nhân 2",
            "Ngày Cập Nhật",
            "Thao Tác",
        ],
    },
    "port": {
        "key": "port",
        "gid": 1103185024,
        "label": "Cập Nhật Port",
        "columns": [
            "ID",
            "Tác Vụ",
            "Email",
            "MSNV",
            "Account Inside",
            "Số Hợp Đồng",
            "Tập Điểm",
            "Port",
            "Ngày Cập Nhật",
            "Thao Tác",
        ],
    },
    "manual": {
        "key": "manual",
        "gid": 909147347,
        "label": "Phân Công Tay",
        "columns": [
            "ID",
            "Tác Vụ",
            "Email",
            "MSNV",
            "Account Inside",
            "Số Hợp Đồng",
            "Loại Tác Vụ",
            "Đối tác đến",
            "Block Đến",
            "Nhân Viên Đến",
            "Ngày Cập Nhật",
            "Thao Tác",
        ],
    },
    "spam": {
        "key": "spam",
        "gid": 2070394876,
        "label": "SpamPool",
        "columns": [
            "ID",
            "Tác Vụ",
            "Email",
            "MSNV",
            "Account Inside",
            "Số Hợp Đồng",
            "Ngày Cập Nhật",
            "Thao Tác",
        ],
    },
}

TASK_TYPE_ORDER: list[str] = ["bypass", "port", "manual", "spam"]


def _nfc(val: Any) -> str:
    return unicodedata.normalize("NFC", str(val or "")).strip()


def _norm_cmp(val: Any) -> str:
    return " ".join(_nfc(val).lower().split())


def normalize_status(raw: Any) -> str:
    """Chuẩn hóa cột 'Thao Tác' về đúng 1 trong 4 trạng thái hợp lệ (mặc định 'Chưa xử lý')."""
    if raw is None:
        return STATUS_OPTIONS[0]
    s = re.sub(r"\s+", " ", _nfc(raw))
    if not s:
        return STATUS_OPTIONS[0]
    low = s.lower()
    for opt in STATUS_OPTIONS:
        if opt.lower() == low:
            return opt
    return STATUS_OPTIONS[0]


def parse_vn_datetime(raw: Any) -> datetime | None:
    """Parse ngày/giờ từ cột 'Ngày Cập Nhật' hỗ trợ dd/MM/yyyy HH:mm:ss, dd/MM/yyyy, yyyy-MM-dd..."""
    s = _nfc(raw)
    if not s:
        return None
    # Loại bỏ ký tự lạ / AM-PM thừa nếu có
    candidates = [
        "%d/%m/%Y %H:%M:%S",
        "%d/%m/%Y %H:%M",
        "%d/%m/%Y",
        "%d-%m-%Y %H:%M:%S",
        "%d-%m-%Y %H:%M",
        "%d-%m-%Y",
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%d %H:%M",
        "%Y-%m-%d",
        "%Y/%m/%d %H:%M:%S",
        "%Y/%m/%d",
    ]
    for fmt in candidates:
        try:
            return datetime.strptime(s, fmt)
        except ValueError:
            continue
    # Thử tách phần ngày đầu tiên (trước khoảng trắng)
    first = s.split(" ")[0].strip()
    if first and first != s:
        for fmt in ("%d/%m/%Y", "%d-%m-%Y", "%Y-%m-%d", "%Y/%m/%d"):
            try:
                return datetime.strptime(first, fmt)
            except ValueError:
                continue
    return None


def _parse_filter_date(raw: str | None) -> date | None:
    s = _nfc(raw)
    if not s:
        return None
    for fmt in ("%Y-%m-%d", "%d/%m/%Y", "%d-%m-%Y"):
        try:
            return datetime.strptime(s, fmt).date()
        except ValueError:
            continue
    return None


def _safe_cell(row: list[str], idx: int) -> str:
    if idx < 0 or idx >= len(row):
        return ""
    return _nfc(row[idx])


def _load_one_sheet(task_key: str, force: bool = False) -> tuple[str, list[dict[str, Any]], str | None]:
    cfg = SHEET_CONFIG[task_key]
    cols: list[str] = cfg["columns"]
    try:
        headers, raw_rows, _ = ops_svc.fetch_google_sheet_table(
            SPREADSHEET_ID,
            str(cfg["gid"]),
            force=force,
            ttl=60,
        )
    except Exception as exc:
        log.warning("Lỗi tải sheet %s (gid=%s): %s", task_key, cfg["gid"], exc)
        return task_key, [], str(exc)

    # Map vị trí cột theo header thực tế nếu khớp tên, fallback theo vị trí mặc định trong SHEET_CONFIG
    hdr_idx: dict[str, int] = {}
    for i, h in enumerate(headers or []):
        nh = _norm_cmp(h)
        if nh and nh not in hdr_idx:
            hdr_idx[nh] = i

    col_positions: dict[str, int] = {}
    for default_i, col_name in enumerate(cols):
        col_positions[col_name] = hdr_idx.get(_norm_cmp(col_name), default_i)

    parsed_rows: list[dict[str, Any]] = []
    for row_num, r in enumerate(raw_rows or [], start=2):
        row_id = _safe_cell(r, col_positions["ID"])
        if not row_id:
            continue

        fields: dict[str, str] = {}
        for col_name in cols:
            fields[col_name] = _safe_cell(r, col_positions[col_name])

        status = normalize_status(fields.get("Thao Tác", ""))
        fields["Thao Tác"] = status

        raw_dt_str = fields.get("Ngày Cập Nhật", "")
        dt_obj = parse_vn_datetime(raw_dt_str)
        date_iso = dt_obj.strftime("%Y-%m-%d") if dt_obj else ""
        date_label = dt_obj.strftime("%d/%m/%Y") if dt_obj else ""
        sort_ts = dt_obj.timestamp() if dt_obj else 0.0

        so_hd = fields.get("Số Hợp Đồng") or fields.get("SHD") or ""

        parsed_rows.append({
            "taskKey": task_key,
            "taskLabel": cfg["label"],
            "rowNum": row_num,
            "id": row_id,
            "tacVu": fields.get("Tác Vụ") or cfg["label"],
            "email": fields.get("Email", ""),
            "msnv": fields.get("MSNV", ""),
            "accountInside": fields.get("Account Inside", ""),
            "soHd": so_hd,
            "ngayCapNhat": raw_dt_str,
            "dateIso": date_iso,
            "dateLabel": date_label,
            "sortTs": sort_ts,
            "thaoTac": status,
            # Các cột đặc thù theo từng loại tác vụ
            "nguyenNhan1": fields.get("Nguyên Nhân 1", ""),
            "nguyenNhan2": fields.get("Nguyên Nhân 2", ""),
            "tapDiem": fields.get("Tập Điểm", ""),
            "port": fields.get("Port", ""),
            "loaiTacVu": fields.get("Loại Tác Vụ", ""),
            "doiTacDen": fields.get("Đối tác đến", ""),
            "blockDen": fields.get("Block Đến", ""),
            "nhanVienDen": fields.get("Nhân Viên Đến", ""),
        })

    return task_key, parsed_rows, None


def _enrich_rows_with_hr(rows: list[dict[str, Any]], branch: str = "SG01", force: bool = False) -> list[str]:
    """Gắn Họ tên, Đội Trưởng, Block từ danh bạ HR; trả về danh sách Đội Trưởng hiện có."""
    hr_map: dict[str, dict[str, Any]] = {}
    try:
        _, hr_map, _, _ = ops_svc._load_hr_directory(branch=branch, force=force)
    except Exception as exc:
        log.warning("Không nạp được danh bạ HR cho Báo Cáo Hỗ Trợ Triển Khai: %s", exc)

    leaders_set: set[str] = set()
    for r in rows:
        info = None
        if hr_map:
            for key_cand in (r.get("accountInside"), r.get("email"), r.get("msnv")):
                if key_cand:
                    info = ops_svc._lookup_hr(hr_map, key_cand)
                    if info:
                        break
        ho_ten = _nfc((info or {}).get("ho_ten") or (info or {}).get("name") or "")
        doi_truong = _nfc((info or {}).get("doi_truong") or "")
        block = _nfc((info or {}).get("block") or "")

        r["hoTen"] = ho_ten or r.get("accountInside") or r.get("msnv") or r.get("email") or "—"
        r["doiTruong"] = doi_truong or "Chưa gán Đội Trưởng"
        r["block"] = block
        if doi_truong:
            leaders_set.add(doi_truong)

    return sorted(leaders_set)


def _matches_search(r: dict[str, Any], q_norm: str) -> bool:
    if not q_norm:
        return True
    haystack = " ".join([
        r.get("id", ""),
        r.get("taskLabel", ""),
        r.get("tacVu", ""),
        r.get("hoTen", ""),
        r.get("msnv", ""),
        r.get("email", ""),
        r.get("accountInside", ""),
        r.get("doiTruong", ""),
        r.get("soHd", ""),
        r.get("nguyenNhan1", ""),
        r.get("nguyenNhan2", ""),
        r.get("tapDiem", ""),
        r.get("port", ""),
        r.get("loaiTacVu", ""),
        r.get("doiTacDen", ""),
        r.get("blockDen", ""),
        r.get("nhanVienDen", ""),
        r.get("thaoTac", ""),
    ]).lower()
    return q_norm in haystack


def get_ho_tro_trien_khai_report(
    *,
    date_from: str | None = None,
    date_to: str | None = None,
    task_type: str = "",
    status: str = "",
    doi_truong: str = "",
    search: str = "",
    branch: str = "SG01",
    force: bool = False,
    max_rows: int = 2000,
) -> dict[str, Any]:
    """Tổng hợp đầy đủ dữ liệu Dashboard Báo Cáo Hỗ Trợ Triển Khai từ 4 sheet GID."""
    now = datetime.now(VN_TZ)
    today_iso = now.strftime("%Y-%m-%d")

    all_rows: list[dict[str, Any]] = []
    sheet_errors: dict[str, str] = {}

    with ThreadPoolExecutor(max_workers=4) as pool:
        futures = {pool.submit(_load_one_sheet, key, force): key for key in TASK_TYPE_ORDER}
        for fut in as_completed(futures):
            k, rows_k, err = fut.result()
            if err:
                sheet_errors[k] = err
            all_rows.extend(rows_k)

    doi_truong_options = _enrich_rows_with_hr(all_rows, branch=branch, force=force)

    d_from = _parse_filter_date(date_from)
    d_to = _parse_filter_date(date_to)
    if d_from and d_to and d_from > d_to:
        d_from, d_to = d_to, d_from

    task_filter = _norm_cmp(task_type)
    if task_filter in ("all", "__all__"):
        task_filter = ""
    status_filter = _norm_cmp(status)
    if status_filter in ("all", "__all__"):
        status_filter = ""
    leader_filter = _norm_cmp(doi_truong)
    if leader_filter in ("all", "__all__"):
        leader_filter = ""
    search_norm = _norm_cmp(search)

    filtered: list[dict[str, Any]] = []
    for r in all_rows:
        if d_from or d_to:
            if not r["dateIso"]:
                continue
            r_date = date.fromisoformat(r["dateIso"])
            if d_from and r_date < d_from:
                continue
            if d_to and r_date > d_to:
                continue
        if task_filter and r["taskKey"] != task_filter:
            continue
        if status_filter and _norm_cmp(r["thaoTac"]) != status_filter:
            continue
        if leader_filter and _norm_cmp(r["doiTruong"]) != leader_filter:
            continue
        if search_norm and not _matches_search(r, search_norm):
            continue
        filtered.append(r)

    # Sắp xếp mới nhất lên đầu
    filtered.sort(key=lambda x: (x["sortTs"], int(x["id"]) if x["id"].isdigit() else 0), reverse=True)

    # 1. Tổng hợp KPIs trạng thái
    status_counts = {s: 0 for s in STATUS_OPTIONS}
    today_total = 0

    # 2. Tổng hợp theo 4 loại tác vụ
    by_type_map: dict[str, dict[str, Any]] = {}
    for key in TASK_TYPE_ORDER:
        cfg = SHEET_CONFIG[key]
        by_type_map[key] = {
            "key": key,
            "label": cfg["label"],
            "gid": cfg["gid"],
            "total": 0,
            "today": 0,
            "statusCounts": {s: 0 for s in STATUS_OPTIONS},
            "doneRate": 0.0,
        }

    # 3. Daily series (biểu đồ xu hướng theo ngày)
    daily_map: dict[str, dict[str, Any]] = {}

    # 4. Top nhân sự (all + từng loại)
    emp_buckets: dict[str, dict[str, dict[str, Any]]] = {"all": {}}
    for key in TASK_TYPE_ORDER:
        emp_buckets[key] = {}

    # 5. Top nguyên nhân Bypass
    bypass_reason_map: dict[tuple[str, str], int] = {}
    bypass_total = 0

    # 6. Tổng hợp theo Đội Trưởng
    leader_map: dict[str, dict[str, Any]] = {}

    for r in filtered:
        st = r["thaoTac"]
        tk = r["taskKey"]
        is_today = r["dateIso"] == today_iso

        status_counts[st] = status_counts.get(st, 0) + 1
        if is_today:
            today_total += 1

        bt = by_type_map[tk]
        bt["total"] += 1
        if is_today:
            bt["today"] += 1
        bt["statusCounts"][st] = bt["statusCounts"].get(st, 0) + 1

        if r["dateIso"]:
            dm = daily_map.get(r["dateIso"])
            if dm is None:
                dm = {
                    "dateIso": r["dateIso"],
                    "dateLabel": r["dateLabel"],
                    "shortLabel": r["dateLabel"][:5],
                    "total": 0,
                    "bypass": 0,
                    "port": 0,
                    "manual": 0,
                    "spam": 0,
                }
                daily_map[r["dateIso"]] = dm
            dm["total"] += 1
            dm[tk] += 1

        # Top nhân sự
        emp_key = (r["msnv"] or r["accountInside"] or r["email"] or r["hoTen"] or "?").upper()
        for bucket_name in ("all", tk):
            b = emp_buckets[bucket_name]
            rec = b.get(emp_key)
            if rec is None:
                rec = {
                    "key": emp_key,
                    "name": r["hoTen"],
                    "msnv": r["msnv"],
                    "email": r["email"],
                    "accountInside": r["accountInside"],
                    "doiTruong": r["doiTruong"],
                    "count": 0,
                    "doneCount": 0,
                    "pendingCount": 0,
                }
                b[emp_key] = rec
            rec["count"] += 1
            if st == "Đã xử lý":
                rec["doneCount"] += 1
            elif st == "Chưa xử lý":
                rec["pendingCount"] += 1

        # Nguyên nhân Bypass
        if tk == "bypass":
            bypass_total += 1
            nn1 = r["nguyenNhan1"] or "(Chưa ghi nguyên nhân 1)"
            nn2 = r["nguyenNhan2"] or ""
            bypass_reason_map[(nn1, nn2)] = bypass_reason_map.get((nn1, nn2), 0) + 1

        # Theo Đội Trưởng
        ld = r["doiTruong"]
        lm = leader_map.get(ld)
        if lm is None:
            lm = {
                "doiTruong": ld,
                "total": 0,
                "bypass": 0,
                "port": 0,
                "manual": 0,
                "spam": 0,
                "pending": 0,
                "done": 0,
                "failed": 0,
                "cancelled": 0,
            }
            leader_map[ld] = lm
        lm["total"] += 1
        lm[tk] += 1
        if st == "Chưa xử lý":
            lm["pending"] += 1
        elif st == "Đã xử lý":
            lm["done"] += 1
        elif st == "Thao tác không thành công":
            lm["failed"] += 1
        elif st == "Hủy":
            lm["cancelled"] += 1

    total_filtered = len(filtered)
    done_total = status_counts["Đã xử lý"]
    failed_total = status_counts["Thao tác không thành công"]

    by_type_list: list[dict[str, Any]] = []
    for key in TASK_TYPE_ORDER:
        bt = by_type_map[key]
        bt["doneRate"] = round(bt["statusCounts"]["Đã xử lý"] * 100.0 / bt["total"], 1) if bt["total"] else 0.0
        by_type_list.append(bt)

    daily_series = [daily_map[k] for k in sorted(daily_map.keys())]

    top_employees: dict[str, list[dict[str, Any]]] = {}
    for bucket_name, b_map in emp_buckets.items():
        arr = list(b_map.values())
        arr.sort(key=lambda x: (-x["count"], -x["doneCount"], x["name"]))
        top_list = []
        for item in arr[:5]:
            item["doneRate"] = round(item["doneCount"] * 100.0 / item["count"], 1) if item["count"] else 0.0
            top_list.append(item)
        top_employees[bucket_name] = top_list

    bypass_reasons = [
        {
            "nguyenNhan1": nn1,
            "nguyenNhan2": nn2,
            "count": cnt,
            "pct": round(cnt * 100.0 / bypass_total, 1) if bypass_total else 0.0,
        }
        for (nn1, nn2), cnt in sorted(bypass_reason_map.items(), key=lambda x: (-x[1], x[0][0]))[:10]
    ]

    by_leader = sorted(leader_map.values(), key=lambda x: (-x["total"], x["doiTruong"]))
    for lm in by_leader:
        lm["doneRate"] = round(lm["done"] * 100.0 / lm["total"], 1) if lm["total"] else 0.0

    # Bỏ trường nội bộ sortTs trước khi trả JSON
    out_rows = []
    for r in filtered[: max(1, int(max_rows))]:
        item = dict(r)
        item.pop("sortTs", None)
        out_rows.append(item)

    return {
        "meta": {
            "spreadsheetId": SPREADSHEET_ID,
            "sheetUrl": SPREADSHEET_URL,
            "fetchedAt": now.strftime("%d/%m/%Y %H:%M:%S"),
            "todayIso": today_iso,
            "statusOptions": STATUS_OPTIONS,
            "taskTypes": [
                {
                    "key": SHEET_CONFIG[k]["key"],
                    "label": SHEET_CONFIG[k]["label"],
                    "gid": SHEET_CONFIG[k]["gid"],
                    "columns": SHEET_CONFIG[k]["columns"],
                }
                for k in TASK_TYPE_ORDER
            ],
            "doiTruongOptions": doi_truong_options,
            "sheetErrors": sheet_errors,
            "totalRaw": len(all_rows),
            "totalFiltered": total_filtered,
            "rowsTruncated": total_filtered > len(out_rows),
        },
        "summary": {
            "total": total_filtered,
            "todayTotal": today_total,
            "statusCounts": status_counts,
            "doneRate": round(done_total * 100.0 / total_filtered, 1) if total_filtered else 0.0,
            "errorRate": round(failed_total * 100.0 / total_filtered, 1) if total_filtered else 0.0,
        },
        "byType": by_type_list,
        "dailySeries": daily_series,
        "topEmployees": top_employees,
        "bypassReasons": bypass_reasons,
        "byLeader": by_leader,
        "rows": out_rows,
    }


def export_ho_tro_trien_khai_csv(**kwargs: Any) -> tuple[bytes, str]:
    """Xuất danh sách tác vụ đang lọc ra CSV (UTF-8-BOM mở thẳng bằng Excel không lỗi font)."""
    report = get_ho_tro_trien_khai_report(max_rows=50000, **kwargs)
    rows = report["rows"]
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow([
        "Loại Tác Vụ",
        "ID",
        "Tác Vụ",
        "Số Hợp Đồng / SHD",
        "Họ Tên NV",
        "MSNV",
        "Account Inside",
        "Email",
        "Đội Trưởng",
        "Ngày Cập Nhật",
        "Thao Tác",
        "Nguyên Nhân 1",
        "Nguyên Nhân 2",
        "Tập Điểm",
        "Port",
        "Loại Phân Công",
        "Đối tác đến",
        "Block Đến",
        "Nhân Viên Đến",
    ])
    for r in rows:
        writer.writerow([
            r.get("taskLabel", ""),
            r.get("id", ""),
            r.get("tacVu", ""),
            r.get("soHd", ""),
            r.get("hoTen", ""),
            r.get("msnv", ""),
            r.get("accountInside", ""),
            r.get("email", ""),
            r.get("doiTruong", ""),
            r.get("ngayCapNhat", ""),
            r.get("thaoTac", ""),
            r.get("nguyenNhan1", ""),
            r.get("nguyenNhan2", ""),
            r.get("tapDiem", ""),
            r.get("port", ""),
            r.get("loaiTacVu", ""),
            r.get("doiTacDen", ""),
            r.get("blockDen", ""),
            r.get("nhanVienDen", ""),
        ])

    stamp = datetime.now(VN_TZ).strftime("%Y%m%d_%H%M")
    filename = f"BaoCao_HoTroTrienKhai_{stamp}.csv"
    return ("\ufeff" + buf.getvalue()).encode("utf-8"), filename

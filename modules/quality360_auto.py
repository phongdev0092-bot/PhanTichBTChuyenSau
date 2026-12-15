"""
quality360_auto.py – Toàn trình tự động 360 Quality

Mỗi ngày vào 12:00 (cấu hình được), hệ thống tự động:
  1. Lấy danh sách HĐ có lịch sử phân tích TRƯỚC bảo trì do *Toàn trình tự động* chạy
     (data_source = ton_bao_tri, triggered_by = auto_flow; lịch sử cũ nhận diện qua
     start_date/end_date rỗng + có Đội trưởng).
  2. Đối chiếu với Data Bảo Trì hiện hữu (bảng PostgreSQL bt / bt_[donvi]): chỉ giữ HĐ
     đã có bản ghi bảo trì hoàn tất KỂ TỪ ngày phân tích trước bảo trì gần nhất.
  3. Chạy phân tích Bảo Trì (chế độ Đầy đủ) cho các HĐ đó → lưu lịch sử (data_source = bao_tri,
     triggered_by = q360_auto) → tab 360 Quality tự cập nhật kết quả SAU bảo trì mới nhất.
"""
import os
import json
import time
import logging
import threading
from datetime import datetime, timedelta
from modules.task_coordinator import task_coordinator

log = logging.getLogger("quality360_auto")

import config as _cfg
STATE_FILE = os.path.join(_cfg.get_app_dir(), "q360_auto_state.json")

TRIGGER_AUTO_FLOW = "auto_flow"
TRIGGER_Q360 = "q360_auto"


def _load_state() -> dict:
    try:
        with open(STATE_FILE, "r", encoding="utf-8") as f:
            return json.load(f) or {}
    except Exception:
        return {}


def _save_state(state: dict):
    try:
        with open(STATE_FILE, "w", encoding="utf-8") as f:
            json.dump(state, f, ensure_ascii=False, indent=2)
    except Exception as e:
        log.warning(f"Không lưu được {STATE_FILE}: {e}")


def is_auto_flow_run(run: dict) -> bool:
    """Run phân tích TRƯỚC bảo trì có phải do Toàn trình tự động tạo ra không."""
    if run.get("data_source") != "ton_bao_tri":
        return False
    trig = run.get("triggered_by")
    if trig:
        return trig == TRIGGER_AUTO_FLOW
    # Lịch sử cũ (trước khi có nhãn triggered_by): Toàn trình không truyền khoảng ngày
    # và luôn chạy theo Đội trưởng.
    return (not run.get("start_date")) and (not run.get("end_date")) and bool(run.get("team_captain"))


class Quality360AutoScheduler:
    def __init__(self):
        self._lock = threading.Lock()
        self._enabled = True
        self._run_time = "12:00"
        self._analysis_mode = "compact"
        self._date_from = ""
        self._date_to = ""
        self._running = False
        self._cancel_requested = False
        self._thread = None
        self._started = False
        st = _load_state()
        self._last_run = st.get("last_run")
        self._last_run_date = st.get("last_run_date")
        self._last_result = st.get("last_result", "")
        self._step = ""
        self._logs = []
        self._summary = st.get("summary", {})
        self._hooks = {}

    # ── Cấu hình ─────────────────────────────────────────────────────────────
    def set_hooks(self, **hooks):
        """
        hooks:
          eligible()            -> {table_key: {"branch": str, "hds": {SO_HD: before_ts}}}
          fetch_bt(hds, branch) -> list[dict] (supabase_db.get_bt_contracts_by_hd)
          busy()                -> bool
          ensure_login(force_reset) -> (ok, msg)
          filter(payload)       -> dict (POST /api/filter)
          job_state()           -> dict
          on_config_change(enabled, run_time) -> None (lưu user_config)
        """
        self._hooks.update(hooks)

    def configure(self, enabled=None, run_time=None, analysis_mode=None, date_from=None, date_to=None):
        with self._lock:
            if enabled is not None:
                self._enabled = bool(enabled)
            if run_time:
                try:
                    datetime.strptime(str(run_time).strip(), "%H:%M")
                    self._run_time = str(run_time).strip()
                except ValueError:
                    pass
            if analysis_mode in ("compact", "full"):
                self._analysis_mode = analysis_mode
            if date_from is not None:
                self._date_from = str(date_from or "").strip()[:10]
            if date_to is not None:
                self._date_to = str(date_to or "").strip()[:10]
        cb = self._hooks.get("on_config_change")
        if cb:
            try:
                cb(self._enabled, self._run_time, self._analysis_mode, self._date_from, self._date_to)
            except Exception as e:
                log.warning(f"Lưu cấu hình 360 Auto lỗi: {e}")

    def cancel(self):
        self._cancel_requested = True
        cancel_fn = self._hooks.get("cancel_job")
        if cancel_fn:
            try:
                cancel_fn()
            except Exception:
                pass
        self._log("⛔ Đã nhận lệnh dừng Toàn trình 360 Quality...", "warning")

    def is_running(self) -> bool:
        return self._running

    # ── Trạng thái ───────────────────────────────────────────────────────────
    def _next_run_dt(self, now=None):
        now = now or datetime.now()
        hh, mm = map(int, self._run_time.split(":"))
        target = now.replace(hour=hh, minute=mm, second=0, microsecond=0)
        today = now.strftime("%Y-%m-%d")
        if now >= target and (self._last_run_date == today or now.strftime("%H:%M") >= self._grace_end()):
            target += timedelta(days=1)
        return target

    def get_status(self) -> dict:
        now = datetime.now()
        nxt = self._next_run_dt(now) if self._enabled else None
        return {
            "enabled": self._enabled,
            "run_time": self._run_time,
            "analysis_mode": self._analysis_mode,
            "date_from": self._date_from,
            "date_to": self._date_to,
            "running": self._running,
            "step": self._step,
            "last_run": self._last_run,
            "last_result": self._last_result,
            "next_run": nxt.strftime("%d/%m/%Y %H:%M") if nxt else None,
            "remaining_seconds": max(0, int((nxt - now).total_seconds())) if nxt else 0,
            "summary": dict(self._summary),
            "logs": list(self._logs[-80:]),
        }

    def preview(self) -> dict:
        """Đếm số HĐ đủ điều kiện (lịch sử Toàn trình) theo từng đơn vị – không chạy phân tích."""
        elig = self._hooks["eligible"]()
        return {
            "groups": [{"table": k, "branch": v["branch"], "eligible": len(v["hds"])} for k, v in elig.items()],
            "total_eligible": sum(len(v["hds"]) for v in elig.values()),
        }

    def _log(self, msg, level="info"):
        self._logs.append({"time": datetime.now().strftime("%H:%M:%S"), "level": level, "msg": msg})
        if len(self._logs) > 300:
            self._logs = self._logs[-300:]
        getattr(log, "error" if level == "error" else "warning" if level == "warning" else "info")(msg)

    # ── Vòng lặp ─────────────────────────────────────────────────────────────
    def start(self):
        if self._started:
            return
        self._started = True
        self._thread = threading.Thread(target=self._ticker, daemon=True)
        self._thread.start()
        log.info(f"360 Quality Auto scheduler khởi động (chạy lúc {self._run_time} mỗi ngày)")

    def _ticker(self):
        while True:
            try:
                now = datetime.now()
                today = now.strftime("%Y-%m-%d")
                if (self._enabled and not self._running and self._last_run_date != today
                        and now.strftime("%H:%M") >= self._run_time
                        and now.strftime("%H:%M") < self._grace_end()):
                    self._last_run_date = today
                    _save_state({**_load_state(), "last_run_date": today})
                    task_coordinator.request_run(
                        "quality_360",
                        runner_fn=lambda: self._run_cycle(manual=False),
                        progress_label=f"360 Quality (Định kỳ {self._run_time})",
                    )
            except Exception as e:
                log.exception(f"Lỗi ticker 360 Auto: {e}")
            time.sleep(20)

    def _grace_end(self) -> str:
        """Cho phép bắt lịch trễ tối đa 3 tiếng (VD: app mở lại lúc 12:40 vẫn chạy bù)."""
        hh, mm = map(int, self._run_time.split(":"))
        end = datetime.now().replace(hour=hh, minute=mm) + timedelta(hours=3)
        return "23:59" if end.day != datetime.now().day else end.strftime("%H:%M")

    def trigger_now(self) -> tuple[bool, str]:
        if self._running:
            return False, "Toàn trình 360 Quality đang chạy, vui lòng chờ hoàn tất."
        coord_status, coord_msg = task_coordinator.request_run(
            "quality_360",
            runner_fn=lambda: self._run_cycle(manual=True),
            progress_label="360 Quality (Thủ công)",
        )
        if coord_status in ("started", "queued", "preempting"):
            return True, coord_msg
        return False, coord_msg

    # ── Chu kỳ chính ─────────────────────────────────────────────────────────
    def _run_cycle(self, manual=False):
        h = self._hooks
        with self._lock:
            if self._running:
                return
            self._running = True
            self._cancel_requested = False
        cp = task_coordinator.pop_yield_checkpoint("quality_360")
        yielded = False
        result_msg = ""
        try:
            if cp:
                jobs = cp.get("jobs", [])
                total_elig = int(cp.get("total_elig", 0))
                with_bt = int(cp.get("with_bt", 0))
                analyzed = int(cp.get("analyzed", 0))
                errors = int(cp.get("errors", 0))
                self._summary = cp.get("summary") or {
                    "eligible": total_elig, "with_bt": with_bt, "analyzed": analyzed, "errors": errors, "groups": []
                }
                self._log(f"▶️ Tiếp tục Toàn trình 360 Quality từ checkpoint {analyzed + errors}/{with_bt} HĐ...")
            else:
                self._logs = []
                self._summary = {"eligible": 0, "with_bt": 0, "analyzed": 0, "errors": 0, "groups": []}
                tag = "Thủ công" if manual else f"Định kỳ {self._run_time}"
                self._log(f"▶ Bắt đầu Toàn trình 360 Quality ({tag})")
                # 1. HĐ đủ điều kiện từ lịch sử Toàn trình tự động
                self._step = "Lấy danh sách HĐ có lịch sử Toàn trình tự động"
                elig = h["eligible"]()
                total_elig = sum(len(v["hds"]) for v in elig.values())
                self._summary["eligible"] = total_elig
                self._log(f"Có {total_elig} HĐ có lịch sử phân tích từ Toàn trình tự động ({len(elig)} đơn vị)")
                if not total_elig:
                    result_msg = "Không có HĐ nào có lịch sử từ Toàn trình tự động"
                    return

                # 2. Đối chiếu Data Bảo Trì hiện hữu
                self._step = "Đối chiếu Data Bảo Trì hiện hữu"
                d_from, d_to = self._date_from, self._date_to
                today_iso = datetime.now().strftime("%Y-%m-%d")
                # Khi chạy tự động định kỳ hằng ngày: nếu Đến ngày (d_to) bị kẹt ở mốc ngày cũ (< hôm nay)
                # thì tự động mở rộng d_to tới hôm nay để không bỏ sót Data Bảo Trì mới các ngày tiếp theo.
                if not manual and d_to and d_to < today_iso:
                    old_dto = d_to
                    d_to = today_iso
                    self.configure(date_to=today_iso)
                    self._log(f"🔄 Tự động cập nhật Đến ngày lọc TG Hoàn Tất: {old_dto} → {today_iso}")
                if d_from and d_to and d_from > d_to:
                    d_from, d_to = d_to, d_from
                if d_from or d_to:
                    self._log(f"📅 Lọc Data Bảo Trì theo TG Hoàn Tất (Cột F): {d_from or '...'} → {d_to or '...'}")

                jobs = []
                tot_bt_found, tot_sk_range, tot_sk_old, tot_sk_done = 0, 0, 0, 0
                for table_key, grp in elig.items():
                    branch, hds = grp["branch"], grp["hds"]
                    done_after = grp.get("done_after", {})
                    try:
                        bt_rows = h["fetch_bt"](list(hds.keys()), branch)
                    except Exception as e:
                        self._log(f"❌ Lỗi đọc Data Bảo Trì bảng {table_key}: {e}", "error")
                        continue
                    tot_bt_found += len(bt_rows)
                    selected, skipped_old, skipped_range, skipped_done = [], 0, 0, 0
                    for r in bt_rows:
                        hd_key = r["so_hd"].strip().upper()
                        before_ts = hds.get(hd_key, "")
                        before_date = before_ts[:10]
                        cdt = r.get("complete_dt")
                        comp_date = cdt.strftime("%Y-%m-%d") if cdt else ""
                        # Lọc theo khoảng TG Hoàn Tất (cột F trong Data Bảo Trì) nếu có cấu hình
                        if d_from or d_to:
                            if not comp_date or (d_from and comp_date < d_from) or (d_to and comp_date > d_to):
                                skipped_range += 1
                                continue
                        # Chỉ lấy bảo trì hoàn tất KỂ TỪ ngày phân tích trước bảo trì gần nhất
                        if comp_date and before_date and comp_date < before_date:
                            skipped_old += 1
                            continue
                        # Bỏ qua nếu HĐ đã có kết quả Sau BT (bao_tri) mới nhất >= ngày hoàn tất BT
                        after_ts = done_after.get(hd_key, "")
                        after_date = after_ts[:10]
                        if after_ts and after_ts >= before_ts and (not comp_date or after_date >= comp_date):
                            skipped_done += 1
                            continue
                        selected.append({k: v for k, v in r.items() if k != "complete_dt"})
                    tot_sk_range += skipped_range
                    tot_sk_old += skipped_old
                    tot_sk_done += skipped_done
                    extra = []
                    if skipped_range:
                        extra.append(f"bỏ {skipped_range} ngoài khoảng TG hoàn tất")
                    if skipped_old:
                        extra.append(f"bỏ {skipped_old} bảo trì cũ hơn")
                    if skipped_done:
                        extra.append(f"bỏ {skipped_done} đã có KQ sau BT")
                    extra_txt = f" ({', '.join(extra)})" if extra else ""
                    self._log(f"[{branch or 'SG01'} – {table_key}] {len(bt_rows)}/{len(hds)} HĐ có Data Bảo Trì"
                              f" → {len(selected)} HĐ đủ điều kiện{extra_txt}")
                    self._summary["groups"].append({"table": table_key, "branch": branch, "eligible": len(hds),
                                                    "with_bt": len(selected)})
                    if selected:
                        jobs.append((branch, table_key, selected))
                with_bt = sum(len(j[2]) for j in jobs)
                self._summary["with_bt"] = with_bt
                analyzed = errors = 0
                if not jobs:
                    reasons = []
                    if tot_sk_range:
                        reasons.append(f"{tot_sk_range} HĐ ngoài khoảng lọc ngày ({d_from or '...'}→{d_to or '...'})")
                    if tot_sk_done:
                        reasons.append(f"{tot_sk_done} HĐ đã phân tích sau BT")
                    if tot_sk_old:
                        reasons.append(f"{tot_sk_old} HĐ hoàn tất trước ngày quét tồn")
                    detail_txt = f" ({'; '.join(reasons)})" if reasons else ""
                    result_msg = f"{total_elig} HĐ đủ điều kiện nhưng chưa có Data Bảo Trì mới{detail_txt} → không cần chạy"
                    return

            if task_coordinator.should_yield("quality_360"):
                task_coordinator.save_yield_checkpoint("quality_360", f"{analyzed + errors}/{with_bt}", {
                    "jobs": jobs, "total_elig": total_elig, "with_bt": with_bt,
                    "analyzed": analyzed, "errors": errors, "summary": self._summary,
                })
                yielded = True
                result_msg = f"⏸️ Tạm nhường tại {analyzed + errors}/{with_bt} HĐ (chờ tác vụ ưu tiên cao hơn)"
                self._log(result_msg, "warning")
                return

            # 3. Đăng nhập MYBAE (chờ tiến trình khác nếu đang bận)
            self._wait_idle("trước khi đăng nhập")
            self._step = "Đăng nhập MYBAE"
            ok, msg = h["ensure_login"](force_reset=False)
            if not ok:
                self._log("Phiên MYBAE chưa sẵn sàng, đăng nhập lại...", "warning")
                ok, msg = h["ensure_login"](force_reset=True)
            if not ok:
                result_msg = f"Không đăng nhập được MYBAE: {msg}"
                self._log(f"❌ {result_msg}", "error")
                return
            self._log(f"Đăng nhập MYBAE: {msg}")

            # 4. Phân tích Bảo Trì từng đơn vị
            mode = self._analysis_mode if self._analysis_mode in ("compact", "full") else "compact"
            mode_label = "Rút gọn" if mode == "compact" else "Đầy đủ"
            for j_idx, (branch, table_key, contracts) in enumerate(jobs):
                if self._cancel_requested:
                    break
                if task_coordinator.should_yield("quality_360"):
                    rem_jobs = jobs[j_idx:]
                    task_coordinator.save_yield_checkpoint("quality_360", f"{analyzed + errors}/{with_bt}", {
                        "jobs": rem_jobs, "total_elig": total_elig, "with_bt": with_bt,
                        "analyzed": analyzed, "errors": errors, "summary": self._summary,
                    })
                    yielded = True
                    result_msg = f"⏸️ Tạm nhường tại {analyzed + errors}/{with_bt} HĐ (chờ tác vụ ưu tiên cao hơn)"
                    self._log(result_msg, "warning")
                    break
                self._wait_idle(f"trước khi phân tích {table_key}")
                if self._cancel_requested:
                    break
                self._step = f"Phân tích Bảo Trì {len(contracts)} HĐ ({branch or 'SG01'} – {mode_label})"
                self._log(f"🔎 Phân tích Bảo Trì {len(contracts)} HĐ – đơn vị {branch or 'SG01'} (chế độ {mode_label})")
                res = h["filter"]({
                    "employees": [],
                    "chi_nhanh": branch,
                    "data_source": "bao_tri",
                    "analysis_mode": mode,
                    "triggered_by": TRIGGER_Q360,
                    "contracts_override": contracts,
                })
                if not res.get("success"):
                    self._log(f"❌ Không chạy được phân tích: {res.get('error')}", "error")
                    errors += len(contracts)
                    continue
                if not res.get("total"):
                    self._log(res.get("message") or "Không có HĐ để phân tích", "warning")
                    continue
                time.sleep(1.5)
                last_prog = -1
                while True:
                    job = h["job_state"]()
                    prog = job.get("progress", 0)
                    tot = job.get("total", 0)
                    cur_hd = job.get("current_contract") or ""
                    cur_step = job.get("step_msg") or ""
                    detail = f" — [{cur_hd}] {cur_step}" if cur_hd else ""
                    self._step = f"Phân tích Bảo Trì ({branch or 'SG01'} – {mode_label}): {prog}/{tot} HĐ{detail}"
                    cur_res = job.get("results") or []
                    self._summary["analyzed"] = analyzed + sum(1 for r in cur_res if r.get("status") != "error")
                    if prog > last_prog and prog > 0:
                        last_prog = prog
                        last_item = cur_res[-1] if cur_res else {}
                        st_txt = "❌ lỗi" if last_item.get("status") == "error" else "✔ xong"
                        self._log(f"  [{prog}/{tot}] {last_item.get('so_hd', '')} {st_txt}")
                    if not job.get("running") or self._cancel_requested:
                        break
                    time.sleep(2)
                done = len(job.get("results") or [])
                err = sum(1 for r in (job.get("results") or []) if r.get("status") == "error")
                analyzed += done - err
                errors += err
                self._log(f"✔ {branch or 'SG01'}: phân tích xong {done} HĐ (lỗi {err}) – trạng thái {job.get('status')}")
                if job.get("status") == "yielded" or task_coordinator.should_yield("quality_360"):
                    rem_contracts = contracts[done:]
                    rem_jobs = ([(branch, table_key, rem_contracts)] if rem_contracts else []) + jobs[j_idx + 1:]
                    if rem_jobs:
                        total_done = analyzed + errors
                        self._summary.update(analyzed=analyzed, errors=errors)
                        task_coordinator.save_yield_checkpoint("quality_360", f"{total_done}/{with_bt}", {
                            "jobs": rem_jobs, "total_elig": total_elig, "with_bt": with_bt,
                            "analyzed": analyzed, "errors": errors, "summary": self._summary,
                        })
                        yielded = True
                        result_msg = f"⏸️ Tạm nhường tại {total_done}/{with_bt} HĐ (chờ tác vụ ưu tiên cao hơn)"
                        self._log(result_msg, "warning")
                    break

            self._summary.update(analyzed=analyzed, errors=errors)
            if not yielded:
                if self._cancel_requested:
                    result_msg = f"Đã dừng thủ công (đã cập nhật {analyzed} HĐ)"
                else:
                    result_msg = (f"Hoàn tất: {total_elig} HĐ có lịch sử Toàn trình → "
                                  f"{self._summary['with_bt']} HĐ có Data Bảo Trì → đã cập nhật {analyzed} HĐ"
                                  + (f" (lỗi {errors})" if errors else ""))
        except Exception as e:
            log.exception("Lỗi Toàn trình 360 Quality")
            result_msg = f"Lỗi: {e}"
            self._log(f"❌ {result_msg}", "error")
        finally:
            self._last_run = datetime.now().strftime("%d/%m/%Y %H:%M:%S")
            self._last_result = result_msg
            if result_msg and not result_msg.startswith("Lỗi"):
                self._log(("✅ " if "Hoàn tất" in result_msg else "ℹ️ ") + result_msg)
            self._step = ""
            self._running = False
            _save_state({
                "last_run_date": self._last_run_date,
                "last_run": self._last_run,
                "last_result": self._last_result,
                "summary": self._summary,
            })
            task_coordinator.release("quality_360", yielded=yielded, note=result_msg[:80] if result_msg else "")

    def _wait_idle(self, reason: str):
        busy = self._hooks.get("busy")
        if busy and busy():
            self._log(f"Có tiến trình khác đang chạy, chờ {reason}...", "warning")
            self._step = "Đang chờ tiến trình khác hoàn tất"
            while busy() and not self._cancel_requested:
                time.sleep(3)


quality360_scheduler = Quality360AutoScheduler()

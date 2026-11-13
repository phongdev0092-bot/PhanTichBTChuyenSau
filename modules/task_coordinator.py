"""
task_coordinator.py – Điều phối khóa chung & mức ưu tiên cho MYBAE AUTO

Thứ tự ưu tiên (chỉ chạy đúng 1 tác vụ tại một thời điểm):
  P1 = ton_bao_tri  (Tồn Bảo Trì — cao nhất)
  P2 = hau_kiem     (Hậu Kiểm)
  P3 = quality_360  (360 Quality — thấp nhất)
"""
import os
import json
import time
import logging
import threading
from datetime import datetime

log = logging.getLogger("task_coordinator")

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STATE_FILE = os.path.join(BASE_DIR, "task_coordinator_state.json")

TASKS_META = {
    "ton_bao_tri": {"name": "Tồn Bảo Trì", "priority": 1, "code": "P1"},
    "hau_kiem":    {"name": "Hậu Kiểm",    "priority": 2, "code": "P2"},
    "quality_360": {"name": "360 Quality", "priority": 3, "code": "P3"},
}

DEFAULT_MAX_IDLE_SECONDS = 20 * 60       # 20 phút không có heartbeat -> coi như treo
DEFAULT_MAX_DURATION_SECONDS = 6 * 3600  # 6 giờ tối đa 1 phiên giữ khóa


class TaskCoordinator:
    def __init__(self):
        self._lock = threading.RLock()
        self._current_task = None   # dict | None
        self._queue = []            # list[dict] (kèm "_runner" chỉ ở RAM)
        self._yielded = {}          # {task_id: checkpoint_dict}
        self._logs = []             # list[{time, event, level, msg}]
        self._runners = {}          # {task_id: default_runner_fn} cho auto-resume nếu cần
        self._watchdog_started = False
        self._load_persisted_state()
        self._start_watchdog()

    # ── Lưu / Đọc trạng thái ra file ─────────────────────────────────────────
    def _serialize_state(self) -> dict:
        clean_queue = []
        for q in self._queue:
            clean_queue.append({
                "task_id": q["task_id"],
                "name": q["name"],
                "priority": q["priority"],
                "code": q["code"],
                "reason": q.get("reason", ""),
                "enqueued_at": q.get("enqueued_at", ""),
                "is_resumed": bool(q.get("is_resumed", False)),
                "progress_label": q.get("progress_label", ""),
            })
        return {
            "current_task": dict(self._current_task) if self._current_task else None,
            "queue": clean_queue,
            "yielded": dict(self._yielded),
            "logs": list(self._logs[-100:]),
            "updated_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        }

    def _save_state(self):
        try:
            with open(STATE_FILE, "w", encoding="utf-8") as f:
                json.dump(self._serialize_state(), f, ensure_ascii=False, indent=2)
        except Exception as e:
            log.warning(f"Không lưu được {STATE_FILE}: {e}")

    def _load_persisted_state(self):
        if not os.path.exists(STATE_FILE):
            return
        try:
            with open(STATE_FILE, "r", encoding="utf-8") as f:
                data = json.load(f) or {}
            self._yielded = data.get("yielded") or {}
            self._logs = (data.get("logs") or [])[-100:]
            stale = data.get("current_task")
            if stale:
                # Tool vừa khởi động lại trong khi khóa cũ chưa nhả -> tự nhả để tránh kẹt
                self._add_log(
                    "RECOVERY",
                    f"Phát hiện khóa cũ của [{stale.get('name')} ({stale.get('code')})] còn sót sau khi khởi động lại → tự động nhả khóa.",
                    "warning",
                )
                self._current_task = None
            self._save_state()
        except Exception as e:
            log.warning(f"Lỗi đọc {STATE_FILE}: {e}")

    def _add_log(self, event: str, msg: str, level: str = "info"):
        entry = {
            "time": datetime.now().strftime("%H:%M:%S"),
            "event": event,
            "level": level,
            "msg": msg,
        }
        self._logs.append(entry)
        if len(self._logs) > 200:
            self._logs = self._logs[-200:]
        getattr(log, "error" if level == "error" else "warning" if level == "warning" else "info")(
            f"[{event}] {msg}"
        )

    # ── Đăng ký runner mặc định ──────────────────────────────────────────────
    def register_runner(self, task_id: str, runner_fn):
        with self._lock:
            self._runners[task_id] = runner_fn

    # ── Watchdog chống treo khóa vĩnh viễn ──────────────────────────────────
    def _start_watchdog(self):
        if self._watchdog_started:
            return
        self._watchdog_started = True
        t = threading.Thread(target=self._watchdog_loop, daemon=True)
        t.start()

    def _watchdog_loop(self):
        while True:
            time.sleep(15)
            try:
                timed_out_id = None
                timed_out_reason = ""
                with self._lock:
                    cur = self._current_task
                    if cur:
                        now_ts = time.time()
                        idle = now_ts - float(cur.get("last_heartbeat_ts", cur.get("started_ts", now_ts)))
                        elapsed = now_ts - float(cur.get("started_ts", now_ts))
                        max_idle = float(cur.get("max_idle_seconds", DEFAULT_MAX_IDLE_SECONDS))
                        max_dur = float(cur.get("max_duration_seconds", DEFAULT_MAX_DURATION_SECONDS))
                        if idle > max_idle:
                            timed_out_id = cur["task_id"]
                            timed_out_reason = f"không phản hồi quá {int(max_idle // 60)} phút"
                        elif elapsed > max_dur:
                            timed_out_id = cur["task_id"]
                            timed_out_reason = f"vượt quá thời gian tối đa {int(max_dur // 3600)} giờ"
                if timed_out_id:
                    self._add_log(
                        "TIMEOUT",
                        f"⚠️ Tác vụ {TASKS_META[timed_out_id]['name']} ({TASKS_META[timed_out_id]['code']}) {timed_out_reason} → tự động nhả khóa để tránh kẹt!",
                        "error",
                    )
                    self.release(timed_out_id, yielded=False, note=f"Timeout: {timed_out_reason}")
            except Exception as e:
                log.warning(f"Lỗi watchdog task_coordinator: {e}")

    # ── API Điều phối chính ──────────────────────────────────────────────────
    def request_run(self, task_id: str, runner_fn=None, progress_label: str = "",
                    max_idle_seconds: int = DEFAULT_MAX_IDLE_SECONDS,
                    max_duration_seconds: int = DEFAULT_MAX_DURATION_SECONDS) -> tuple[str, str]:
        """
        Yêu cầu chạy tác vụ `task_id` (ton_bao_tri | hau_kiem | quality_360).
        Trả về (status, message):
          - ("started", msg): đã cấp khóa và khởi chạy ngay
          - ("queued", msg): đang có tác vụ cùng hoặc cao hơn → xếp vào hàng đợi
          - ("preempting", msg): đang có tác vụ thấp hơn → đã đặt cờ yêu cầu nhường & xếp hàng
          - ("already_running", msg): chính tác vụ này đang chạy
        """
        if task_id not in TASKS_META:
            return "error", f"Tác vụ không hợp lệ: {task_id}"
        meta = TASKS_META[task_id]
        fn = runner_fn or self._runners.get(task_id)

        with self._lock:
            if runner_fn:
                self._runners[task_id] = runner_fn

            cur = self._current_task
            # Trường hợp 1: Chưa có tác vụ nào chạy → cấp khóa ngay
            if cur is None:
                return self._grant_lock_and_start(
                    task_id, fn, progress_label, max_idle_seconds, max_duration_seconds
                )

            # Trường hợp 2: Chính tác vụ này đang chạy
            if cur["task_id"] == task_id:
                return "already_running", f"{meta['name']} ({meta['code']}) đang chạy ({cur.get('progress') or 'đang xử lý'})."

            # Trường hợp 3: Đang có tác vụ ưu tiên cao hơn hoặc bằng (cur.priority <= meta.priority)
            if cur["priority"] <= meta["priority"]:
                reason = f"Chờ {cur['name']} ({cur['code']})"
                self._enqueue_locked(task_id, fn, reason, is_resumed=False, progress_label=progress_label)
                self._add_log(
                    "XẾP HÀNG",
                    f"{meta['name']} ({meta['code']}) xếp vào hàng đợi — lý do: {reason}.",
                    "info",
                )
                self._save_state()
                return "queued", (
                    f"⏳ {meta['name']} ({meta['code']}) đang bị chặn bởi {cur['name']} ({cur['code']}) "
                    f"nên đã xếp vào hàng đợi, sẽ tự chạy ngay sau khi {cur['name']} xong."
                )

            # Trường hợp 4: Đang có tác vụ ưu tiên thấp hơn (cur.priority > meta.priority)
            cur["yield_requested"] = True
            cur["yield_by"] = f"{meta['name']} ({meta['code']})"
            reason = f"Đang đợi {cur['name']} ({cur['code']}) hoàn tất HĐ hiện tại để nhường"
            self._enqueue_locked(task_id, fn, reason, is_resumed=False, progress_label=progress_label)
            self._add_log(
                "YÊU CẦU NHƯỜNG",
                f"{meta['name']} ({meta['code']}) yêu cầu {cur['name']} ({cur['code']}) tạm nhường sau khi xong HĐ hiện tại.",
                "warning",
            )
            self._save_state()
            return "preempting", (
                f"🔄 Đã yêu cầu {cur['name']} ({cur['code']}) tạm nhường ở điểm an toàn. "
                f"{meta['name']} ({meta['code']}) sẽ chạy ngay sau khi xong HĐ hiện tại."
            )

    def _grant_lock_and_start(self, task_id: str, fn, progress_label: str,
                              max_idle_seconds: int, max_duration_seconds: int,
                              is_resumed: bool = False) -> tuple[str, str]:
        meta = TASKS_META[task_id]
        now_ts = time.time()
        self._current_task = {
            "task_id": task_id,
            "name": meta["name"],
            "priority": meta["priority"],
            "code": meta["code"],
            "started_at": datetime.now().strftime("%d/%m/%Y %H:%M:%S"),
            "started_ts": now_ts,
            "last_heartbeat_ts": now_ts,
            "progress": progress_label or "Đang khởi tạo...",
            "yield_requested": False,
            "yield_by": None,
            "max_idle_seconds": max_idle_seconds,
            "max_duration_seconds": max_duration_seconds,
        }
        ev = "TIẾP TỤC" if is_resumed else "CẤP KHÓA"
        self._add_log(
            ev,
            f"Cấp khóa cho {meta['name']} ({meta['code']})"
            + (f" — tiếp tục từ {progress_label}" if is_resumed and progress_label else ""),
            "info",
        )
        self._save_state()

        if fn:
            def _wrapped():
                try:
                    fn()
                except Exception as e:
                    log.exception(f"Lỗi khi chạy tác vụ {task_id}: {e}")
                    self._add_log("LỖI", f"Tác vụ {meta['name']} ({meta['code']}) gặp lỗi: {e}", "error")
                finally:
                    # Nếu runner quên tự release thì tự nhả khóa an toàn
                    with self._lock:
                        still_holding = (self._current_task and self._current_task["task_id"] == task_id)
                    if still_holding:
                        self.release(task_id, yielded=False)

            threading.Thread(target=_wrapped, daemon=True).start()
        return "started", f"✅ Đã cấp khóa và bắt đầu {meta['name']} ({meta['code']})."

    def _enqueue_locked(self, task_id: str, fn, reason: str, is_resumed: bool = False, progress_label: str = ""):
        meta = TASKS_META[task_id]
        existing = next((q for q in self._queue if q["task_id"] == task_id), None)
        if existing:
            if fn:
                existing["_runner"] = fn
            existing["reason"] = reason
            if is_resumed:
                existing["is_resumed"] = True
            if progress_label:
                existing["progress_label"] = progress_label
        else:
            self._queue.append({
                "task_id": task_id,
                "name": meta["name"],
                "priority": meta["priority"],
                "code": meta["code"],
                "reason": reason,
                "enqueued_at": datetime.now().strftime("%H:%M:%S"),
                "enqueued_ts": time.time(),
                "is_resumed": is_resumed,
                "progress_label": progress_label,
                "_runner": fn or self._runners.get(task_id),
            })
        self._queue.sort(key=lambda x: (x["priority"], x.get("enqueued_ts", 0)))

    def should_yield(self, task_id: str) -> bool:
        with self._lock:
            cur = self._current_task
            return bool(cur and cur["task_id"] == task_id and cur.get("yield_requested"))

    def update_progress(self, task_id: str, progress: str):
        with self._lock:
            cur = self._current_task
            if cur and cur["task_id"] == task_id:
                cur["progress"] = progress
                cur["last_heartbeat_ts"] = time.time()

    def save_yield_checkpoint(self, task_id: str, progress: str, data: dict):
        meta = TASKS_META.get(task_id, {"name": task_id, "priority": 9, "code": "P?"})
        with self._lock:
            yield_by = (self._current_task or {}).get("yield_by") or "Tác vụ ưu tiên cao hơn"
            self._yielded[task_id] = {
                "task_id": task_id,
                "name": meta["name"],
                "priority": meta["priority"],
                "code": meta["code"],
                "progress": progress,
                "yielded_at": datetime.now().strftime("%d/%m/%Y %H:%M:%S"),
                "yield_by": yield_by,
                "data": data,
            }
            self._add_log(
                "TẠM NHƯỜNG",
                f"{meta['name']} ({meta['code']}) dừng an toàn tại [{progress}] để nhường cho {yield_by}.",
                "warning",
            )
            self._save_state()

    def pop_yield_checkpoint(self, task_id: str) -> dict | None:
        with self._lock:
            cp = self._yielded.pop(task_id, None)
            if cp:
                self._save_state()
                return cp.get("data") if isinstance(cp, dict) and "data" in cp else cp
            return None

    def clear_yield_checkpoint(self, task_id: str):
        with self._lock:
            if task_id in self._yielded:
                self._yielded.pop(task_id, None)
                self._save_state()

    def release(self, task_id: str, yielded: bool = False, note: str = ""):
        next_item = None
        with self._lock:
            cur = self._current_task
            if not cur or cur["task_id"] != task_id:
                return
            meta = TASKS_META[task_id]
            progress_at_end = cur.get("progress", "")
            self._current_task = None

            if yielded:
                # Xếp lại tác vụ bị nhường vào hàng đợi để tự chạy tiếp sau
                cp_progress = (self._yielded.get(task_id) or {}).get("progress") or progress_at_end
                reason = f"Tạm nhường tại [{cp_progress}] — chờ tiếp tục"
                self._enqueue_locked(
                    task_id,
                    self._runners.get(task_id),
                    reason,
                    is_resumed=True,
                    progress_label=cp_progress,
                )
            else:
                self._yielded.pop(task_id, None)
                self._add_log(
                    "NHẢ KHÓA",
                    f"{meta['name']} ({meta['code']}) hoàn tất và nhả khóa" + (f" ({note})" if note else "."),
                    "info",
                )

            if self._queue:
                self._queue.sort(key=lambda x: (x["priority"], x.get("enqueued_ts", 0)))
                next_item = self._queue.pop(0)
                # Cập nhật lý do chờ cho các phần tử còn lại trong queue
                for q in self._queue:
                    if not q.get("is_resumed"):
                        q["reason"] = f"Chờ {next_item['name']} ({next_item['code']})"
            self._save_state()

        if next_item:
            fn = next_item.get("_runner") or self._runners.get(next_item["task_id"])
            with self._lock:
                self._grant_lock_and_start(
                    next_item["task_id"],
                    fn,
                    next_item.get("progress_label") or "",
                    DEFAULT_MAX_IDLE_SECONDS,
                    DEFAULT_MAX_DURATION_SECONDS,
                    is_resumed=bool(next_item.get("is_resumed")),
                )

    def get_status(self) -> dict:
        with self._lock:
            st = self._serialize_state()
            st["logs"] = list(reversed(self._logs[-50:]))
            return st


task_coordinator = TaskCoordinator()

"""Blueprint Flask điều khiển sidecar Node.js cho tính năng Cảnh báo Mail -> Zalo (Mục Mail > tag ZALO)."""

from __future__ import annotations

import atexit
import ctypes
import json
import logging
import os
import secrets
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from typing import Any

from flask import Blueprint, jsonify, request

import config
from modules.auth_app import _check_origin_csrf, _is_public_edition, _verify_current_session
from modules.auth_state import AuthStateUnavailableError
from modules import (
    bc_kpis_tong_quan_zalo,
    bc_tien_do_realtime_zalo,
    bc_ton_realtime_zalo,
    ton_bao_tri_alert,
)

log = logging.getLogger("zalo_alert_api")

zalo_alert_bp = Blueprint("zalo_alert_api", __name__, url_prefix="/api/mail/zalo")

_ALLOWED_OS_ENV_KEYS = (
    "PATH",
    "SYSTEMROOT",
    "COMSPEC",
    "TEMP",
    "TMP",
    "APPDATA",
    "LOCALAPPDATA",
    "USERPROFILE",
    "HOME",
    "WINDIR",
    "NUMBER_OF_PROCESSORS",
    "OS",
    "PATHEXT",
)

_ALLOWED_ZALO_ENV_KEYS = (
    "ZALO_SIDECAR_PORT",
    "ZALO_LIVE_SEND",
    "ZALO_MAX_SEND_PER_SCAN",
    "ZALO_MAX_SEND_PER_HOUR",
    "ZALO_AUTOSTART_SCHEDULE",
    "ZALO_IMAP_HOST",
    "ZALO_IMAP_PORT",
    "ZALO_IMAP_TLS",
    "ZALO_GROUP_NAME",
    "ZALO_GROUP_ID",
    "ZALO_SOC_SR_ASSIGNEE_KEYWORDS",
    "ZALO_SOC_SR_MIN_COUNT",
    "ZALO_GOOGLE_SHEET_ID",
    "ZALO_GOOGLE_SHEET_GID",
    "ZALO_EMPLOYEE_SHEET_GID",
    "ZALO_FALLBACK_ZALO_ID",
    "ZALO_FALLBACK_NAME",
    "ZALO_TIMEZONE",
)

_sidecar_lock = threading.Lock()
_sidecar_proc: subprocess.Popen[bytes] | None = None
_sidecar_port: int | None = None
_sidecar_token: str = ""
_win_job_handle: int | None = None


def get_zalo_service_dir() -> str:
    return os.path.join(config.get_app_dir(), "services", "zalo_alert")


def get_zalo_runtime_dir() -> str:
    raw = (os.getenv("ZALO_RUNTIME_DIR") or "").strip()
    if raw:
        return os.path.abspath(raw)
    return os.path.join(config.get_app_dir(), "runtime", "zalo_alert")


def is_live_send_enabled() -> bool:
    return (os.getenv("ZALO_LIVE_SEND") or "false").strip().lower() in ("1", "true", "yes")


def get_max_send_per_scan() -> int:
    try:
        val = int((os.getenv("ZALO_MAX_SEND_PER_SCAN") or "20").strip() or "20")
        return max(1, val)
    except ValueError:
        return 20


def get_max_send_per_hour() -> int:
    try:
        val = int((os.getenv("ZALO_MAX_SEND_PER_HOUR") or "60").strip() or "60")
        return max(1, val)
    except ValueError:
        return 60


def resolve_node_binary() -> str | None:
    custom = (os.getenv("ZALO_NODE_BIN") or "").strip()
    if custom:
        return custom if os.path.isfile(custom) else None
    return shutil.which("node")


def build_sidecar_env(internal_token: str) -> dict[str, str]:
    """Tạo dict biến môi trường tối thiểu (allowlist) cho tiến trình con Node."""
    env: dict[str, str] = {}
    for key in _ALLOWED_OS_ENV_KEYS:
        val = os.environ.get(key)
        if val is not None:
            env[key] = val

    for key in _ALLOWED_ZALO_ENV_KEYS:
        val = os.environ.get(key)
        if val is not None:
            env[key] = val

    env["ZALO_RUNTIME_DIR"] = get_zalo_runtime_dir()
    env["ZALO_SIDECAR_TOKEN"] = internal_token
    env["ZALO_PYTHON_BIN"] = sys.executable
    env.setdefault("ZALO_LIVE_SEND", "true" if is_live_send_enabled() else "false")
    env.setdefault("ZALO_MAX_SEND_PER_SCAN", str(get_max_send_per_scan()))
    env.setdefault("ZALO_MAX_SEND_PER_HOUR", str(get_max_send_per_hour()))
    env.setdefault("ZALO_AUTOSTART_SCHEDULE", (os.getenv("ZALO_AUTOSTART_SCHEDULE") or "false").strip())

    # Kế thừa FPT_EMAIL / FPT_EMAIL_PASSWORD nếu ZALO_MAIL_USER / ZALO_MAIL_PASS để trống
    zalo_user = (os.getenv("ZALO_MAIL_USER") or "").strip() or getattr(config, "EMAIL", "")
    zalo_pass = (os.getenv("ZALO_MAIL_PASS") or "").strip() or getattr(config, "EMAIL_PASSWORD", "")
    if zalo_user:
        env["ZALO_MAIL_USER"] = zalo_user
    if zalo_pass:
        env["ZALO_MAIL_PASS"] = zalo_pass

    return env


def _attach_windows_job_object(proc: subprocess.Popen[Any]) -> None:
    """Gắn tiến trình Node vào Windows Job Object để tự tắt khi Flask thoát."""
    global _win_job_handle
    if os.name != "nt":
        return
    try:
        kernel32 = ctypes.windll.kernel32
        if _win_job_handle is None:
            job = kernel32.CreateJobObjectW(None, None)
            if not job:
                return

            class JOBOBJECT_BASIC_LIMIT_INFORMATION(ctypes.Structure):
                _fields_ = [
                    ("PerProcessUserTimeLimit", ctypes.c_int64),
                    ("PerJobUserTimeLimit", ctypes.c_int64),
                    ("LimitFlags", ctypes.c_uint32),
                    ("MinimumWorkingSetSize", ctypes.c_size_t),
                    ("MaximumWorkingSetSize", ctypes.c_size_t),
                    ("ActiveProcessLimit", ctypes.c_uint32),
                    ("Affinity", ctypes.c_size_t),
                    ("PriorityClass", ctypes.c_uint32),
                    ("SchedulingClass", ctypes.c_uint32),
                ]

            class IO_COUNTERS(ctypes.Structure):
                _fields_ = [
                    ("ReadOperationCount", ctypes.c_uint64),
                    ("WriteOperationCount", ctypes.c_uint64),
                    ("OtherOperationCount", ctypes.c_uint64),
                    ("ReadTransferCount", ctypes.c_uint64),
                    ("WriteTransferCount", ctypes.c_uint64),
                    ("OtherTransferCount", ctypes.c_uint64),
                ]

            class JOBOBJECT_EXTENDED_LIMIT_INFORMATION(ctypes.Structure):
                _fields_ = [
                    ("BasicLimitInformation", JOBOBJECT_BASIC_LIMIT_INFORMATION),
                    ("IoInfo", IO_COUNTERS),
                    ("ProcessMemoryLimit", ctypes.c_size_t),
                    ("JobMemoryLimit", ctypes.c_size_t),
                    ("PeakProcessMemoryUsed", ctypes.c_size_t),
                    ("PeakJobMemoryUsed", ctypes.c_size_t),
                ]

            info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION()
            info.BasicLimitInformation.LimitFlags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            # JobObjectExtendedLimitInformation = 9
            kernel32.SetInformationJobObject(job, 9, ctypes.byref(info), ctypes.sizeof(info))
            _win_job_handle = job

        kernel32.AssignProcessToJobObject(_win_job_handle, int(proc._handle))
    except Exception as exc:
        log.debug("Không thể gắn Job Object cho sidecar Node: %s", exc)


def _check_csrf_and_json() -> tuple[bool, tuple[Any, int] | None]:
    if request.method in ("POST", "PUT", "PATCH", "DELETE"):
        auth_header = (request.headers.get("Authorization") or "").strip()
        using_bearer = auth_header.lower().startswith("bearer ")
        origin = (request.headers.get("Origin") or "").strip()
        referer = (request.headers.get("Referer") or "").strip()
        if not using_bearer and not origin and not referer:
            return False, (jsonify({"ok": False, "error": "Yêu cầu bị từ chối do thiếu Origin/Referer (CSRF)."}), 403)
        if not _check_origin_csrf():
            return False, (jsonify({"ok": False, "error": "Origin/Referer không hợp lệ (CSRF)."}), 403)

        ctype = (request.content_type or "").lower()
        if "application/json" not in ctype:
            return False, (jsonify({"ok": False, "error": "Chỉ chấp nhận Content-Type: application/json."}), 415)
    return True, None


@zalo_alert_bp.before_request
def _zalo_guard():
    if _is_public_edition():
        return jsonify({"ok": False, "error": "Not found"}), 404

    if request.method == "OPTIONS":
        return None

    try:
        user, _ = _verify_current_session()
    except AuthStateUnavailableError:
        return jsonify({"ok": False, "error": "Hệ thống xác thực tạm thời bận"}), 503

    if not user:
        return jsonify({"ok": False, "error": "Chưa đăng nhập"}), 401

    if user.get("role") != "Admin":
        return jsonify({"ok": False, "error": "Chỉ Admin mới có quyền sử dụng công cụ Zalo Alert"}), 403

    ok, err_resp = _check_csrf_and_json()
    if not ok and err_resp is not None:
        return err_resp
    return None


def _ensure_sidecar_running() -> tuple[int, str]:
    global _sidecar_proc, _sidecar_port, _sidecar_token
    with _sidecar_lock:
        if _sidecar_proc is not None and _sidecar_proc.poll() is None and _sidecar_port:
            return _sidecar_port, _sidecar_token

        node_bin = resolve_node_binary()
        if not node_bin:
            raise RuntimeError("NODE_NOT_FOUND: Máy chưa cài Node.js (>= 18 LTS) hoặc chưa cấu hình ZALO_NODE_BIN.")

        service_dir = get_zalo_service_dir()
        entry_js = os.path.join(service_dir, "src", "sidecar-server.js")
        node_modules = os.path.join(service_dir, "node_modules")
        if not os.path.isfile(entry_js):
            raise RuntimeError("SIDECAR_MISSING: Không tìm thấy services/zalo_alert/src/sidecar-server.js.")
        if not os.path.isdir(node_modules):
            raise RuntimeError(
                "NODE_MODULES_MISSING: Chưa cài thư viện Node cho Zalo Alert. "
                "Vui lòng chạy: npm --prefix services/zalo_alert ci --omit=dev --ignore-scripts"
            )

        runtime_dir = get_zalo_runtime_dir()
        os.makedirs(runtime_dir, exist_ok=True)
        lock_path = os.path.join(runtime_dir, "sidecar.lock")
        log_path = os.path.join(runtime_dir, "sidecar.log")

        _sidecar_token = secrets.token_hex(32)
        env = build_sidecar_env(_sidecar_token)

        creationflags = 0
        if os.name == "nt":
            creationflags = 0x08000000  # CREATE_NO_WINDOW

        log_fp = open(log_path, "ab")
        try:
            proc = subprocess.Popen(
                [node_bin, entry_js],
                cwd=service_dir,
                env=env,
                stdout=log_fp,
                stderr=log_fp,
                stdin=subprocess.DEVNULL,
                creationflags=creationflags,
            )
        finally:
            log_fp.close()

        _attach_windows_job_object(proc)
        _sidecar_proc = proc

        deadline = time.time() + 8.0
        bound_port: int | None = None
        while time.time() < deadline:
            if proc.poll() is not None:
                raise RuntimeError("SIDECAR_EXITED: Sidecar Node thoát sớm khi khởi động. Kiểm tra sidecar.log.")
            if os.path.isfile(lock_path):
                try:
                    with open(lock_path, "r", encoding="utf-8") as f:
                        lock_data = json.load(f)
                    if lock_data.get("pid") == proc.pid and lock_data.get("port"):
                        bound_port = int(lock_data["port"])
                        break
                except Exception:
                    pass
            time.sleep(0.1)

        if not bound_port:
            stop_sidecar()
            raise RuntimeError("SIDECAR_TIMEOUT: Sidecar Node không phản hồi cổng lắng nghe trong 8 giây.")

        _sidecar_port = bound_port
        return _sidecar_port, _sidecar_token


def stop_sidecar() -> None:
    global _sidecar_proc, _sidecar_port
    with _sidecar_lock:
        proc = _sidecar_proc
        port = _sidecar_port
        token = _sidecar_token
        _sidecar_proc = None
        _sidecar_port = None
        if proc is None:
            return
        if port and token and proc.poll() is None:
            try:
                req = urllib.request.Request(
                    f"http://127.0.0.1:{port}/internal/shutdown",
                    data=b"{}",
                    method="POST",
                    headers={"Content-Type": "application/json", "X-Internal-Token": token},
                )
                urllib.request.urlopen(req, timeout=2.0).read()
            except Exception:
                pass
        if proc.poll() is None:
            try:
                proc.terminate()
                proc.wait(timeout=3.0)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass


atexit.register(stop_sidecar)


def maybe_autostart_sidecar() -> None:
    """Khởi động sidecar ngầm khi bật ZALO_AUTOSTART_SCHEDULE=true (mặc định tắt)."""
    if _is_public_edition():
        return
    if (os.getenv("ZALO_AUTOSTART_SCHEDULE") or "false").strip().lower() not in ("1", "true", "yes"):
        return

    def _boot():
        try:
            _ensure_sidecar_running()
            log.info("Đã tự khởi động sidecar Zalo Alert theo ZALO_AUTOSTART_SCHEDULE=true.")
        except Exception as exc:
            log.warning("Không thể tự khởi động sidecar Zalo Alert: %s", exc)

    threading.Thread(target=_boot, daemon=True).start()


def _mark_sidecar_dead_if_exited() -> bool:
    global _sidecar_proc, _sidecar_port
    with _sidecar_lock:
        if _sidecar_proc is not None and _sidecar_proc.poll() is not None:
            _sidecar_proc = None
            _sidecar_port = None
            return True
    return False


def _call_sidecar_json(
    method: str,
    path: str,
    body: dict[str, Any] | None = None,
    timeout: float = 10.0,
) -> tuple[int, dict[str, Any]]:
    try:
        port, token = _ensure_sidecar_running()
    except RuntimeError as exc:
        msg = str(exc)
        code = msg.split(":", 1)[0] if ":" in msg else "SIDECAR_ERROR"
        return 503, {"ok": False, "code": code, "sidecarRunning": False, "error": msg}

    url = f"http://127.0.0.1:{port}{path}"
    data_bytes = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {"X-Internal-Token": token}
    if data_bytes is not None:
        headers["Content-Type"] = "application/json"

    req = urllib.request.Request(url, data=data_bytes, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8")
            return resp.status, json.loads(raw)
    except urllib.error.HTTPError as err:
        raw = err.read().decode("utf-8", errors="replace")
        try:
            return err.code, json.loads(raw)
        except Exception:
            return err.code, {"ok": False, "error": raw or "Lỗi phản hồi từ sidecar Node."}
    except TimeoutError:
        return 504, {
            "ok": False,
            "code": "SIDECAR_TIMEOUT",
            "error": "Sidecar Zalo xử lý quá thời gian cho phép. Vui lòng thử lại sau.",
        }
    except urllib.error.URLError as exc:
        if isinstance(getattr(exc, "reason", None), TimeoutError):
            return 504, {
                "ok": False,
                "code": "SIDECAR_TIMEOUT",
                "error": "Sidecar Zalo xử lý quá thời gian cho phép. Vui lòng thử lại sau.",
            }
        died = _mark_sidecar_dead_if_exited()
        return 502, {
            "ok": False,
            "code": "SIDECAR_NOT_RUNNING" if died else "SIDECAR_UNREACHABLE",
            "sidecarRunning": False,
            "error": "Sidecar Zalo không chạy hoặc đã dừng; hệ thống sẽ tự khởi động lại ở lượt gọi tiếp theo.",
        }
    except Exception as exc:
        _mark_sidecar_dead_if_exited()
        return 502, {
            "ok": False,
            "code": "SIDECAR_UNREACHABLE",
            "sidecarRunning": False,
            "error": f"Không kết nối được sidecar Zalo: {exc}",
        }


ton_bao_tri_alert.register_sidecar_caller(_call_sidecar_json)
bc_ton_realtime_zalo.register_sidecar_caller(_call_sidecar_json)
bc_kpis_tong_quan_zalo.register_sidecar_caller(_call_sidecar_json)
bc_tien_do_realtime_zalo.register_sidecar_caller(_call_sidecar_json)


def _proxy_sidecar(method: str, path: str, body: dict[str, Any] | None = None, timeout: float = 10.0, no_store: bool = False):
    status, payload = _call_sidecar_json(method, path, body=body, timeout=timeout)
    flask_resp = jsonify(payload)
    if no_store and status == 200:
        flask_resp.headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
        flask_resp.headers["Pragma"] = "no-cache"
    return flask_resp, status


@zalo_alert_bp.route("/status", methods=["GET"])
def api_zalo_status():
    return _proxy_sidecar("GET", "/internal/status", timeout=10.0)


@zalo_alert_bp.route("/scan/dry-run", methods=["POST"])
def api_zalo_scan_dry_run():
    body = request.get_json(silent=True) or {}
    return _proxy_sidecar("POST", "/internal/scan/dry-run", body, timeout=120.0)


@zalo_alert_bp.route("/scan/live", methods=["POST"])
def api_zalo_scan_live():
    if not is_live_send_enabled():
        return jsonify({
            "ok": False,
            "code": "LIVE_SEND_DISABLED",
            "error": "Chế độ gửi thật đang bị khóa ở server (ZALO_LIVE_SEND=false).",
        }), 403
    body = request.get_json(silent=True) or {}
    if body.get("confirm_live") is not True:
        return jsonify({
            "ok": False,
            "code": "CONFIRM_REQUIRED",
            "error": "Bắt buộc xác nhận gửi thật (confirm_live=true).",
        }), 400
    return _proxy_sidecar(
        "POST",
        "/internal/scan/live",
        {
            "confirmSentIdsRecovery": bool(body.get("confirm_sent_ids_recovery")),
            "ignoreSentCache": False,
        },
        timeout=120.0,
    )


@zalo_alert_bp.route("/groups/current", methods=["GET"])
def api_zalo_groups_current():
    return _proxy_sidecar("GET", "/internal/groups/current", timeout=10.0)


@zalo_alert_bp.route("/schedule/toggle", methods=["POST"])
def api_zalo_schedule_toggle():
    body = request.get_json(silent=True) or {}
    return _proxy_sidecar("POST", "/internal/schedule/toggle", {"enabled": bool(body.get("enabled"))}, timeout=10.0)


@zalo_alert_bp.route("/qr/start", methods=["POST"])
def api_zalo_qr_start():
    return _proxy_sidecar("POST", "/internal/qr/start", {}, timeout=10.0)


@zalo_alert_bp.route("/qr/status", methods=["GET"])
def api_zalo_qr_status():
    return _proxy_sidecar("GET", "/internal/qr/status", timeout=10.0, no_store=True)


@zalo_alert_bp.route("/disconnect", methods=["POST"])
def api_zalo_disconnect():
    return _proxy_sidecar("POST", "/internal/disconnect", {}, timeout=10.0)


@zalo_alert_bp.route("/groups", methods=["GET"])
def api_zalo_groups():
    return _proxy_sidecar("GET", "/internal/groups", timeout=30.0)


@zalo_alert_bp.route("/groups/select", methods=["POST"])
def api_zalo_groups_select():
    body = request.get_json(silent=True) or {}
    return _proxy_sidecar("POST", "/internal/groups/select", body, timeout=10.0)


@zalo_alert_bp.route("/sync/members", methods=["POST"])
def api_zalo_sync_members():
    return _proxy_sidecar("POST", "/internal/sync/members", {}, timeout=120.0)


@zalo_alert_bp.route("/sync/sheet", methods=["POST"])
def api_zalo_sync_sheet():
    return _proxy_sidecar("POST", "/internal/sync/sheet", {}, timeout=120.0)


@zalo_alert_bp.route("/ktv-map", methods=["GET", "PUT"])
def api_zalo_ktv_map():
    if request.method == "PUT":
        body = request.get_json(silent=True) or {}
        return _proxy_sidecar("PUT", "/internal/ktv-map", body, timeout=10.0)
    return _proxy_sidecar("GET", "/internal/ktv-map", timeout=10.0)


@zalo_alert_bp.route("/matcher/test", methods=["POST"])
def api_zalo_matcher_test():
    body = request.get_json(silent=True) or {}
    return _proxy_sidecar("POST", "/internal/matcher/test", body, timeout=10.0)


@zalo_alert_bp.route("/logs", methods=["GET"])
def api_zalo_logs():
    date = (request.args.get("date") or "").strip()
    page = request.args.get("page", "1")
    page_size = request.args.get("pageSize", "20")
    return _proxy_sidecar("GET", f"/internal/logs?date={date}&page={page}&pageSize={page_size}", timeout=10.0)


@zalo_alert_bp.route("/rules", methods=["GET", "PUT"])
def api_zalo_rules():
    if request.method == "PUT":
        body = request.get_json(silent=True) or {}
        return _proxy_sidecar("PUT", "/internal/rules", body, timeout=10.0)
    return _proxy_sidecar("GET", "/internal/rules", timeout=10.0)


@zalo_alert_bp.route("/direct-to/config", methods=["GET", "PUT"])
def api_zalo_direct_to_config():
    if request.method == "PUT":
        body = request.get_json(silent=True) or {}
        return _proxy_sidecar("PUT", "/internal/direct-to/config", body, timeout=10.0)
    return _proxy_sidecar("GET", "/internal/direct-to/config", timeout=10.0, no_store=True)


@zalo_alert_bp.route("/direct-to/scan", methods=["POST"])
def api_zalo_direct_to_scan():
    body = dict(request.get_json(silent=True) or {})
    dry_run = bool(body.get("dry_run", body.get("dryRun", True)))
    if not dry_run:
        if not is_live_send_enabled():
            return jsonify({
                "ok": False,
                "code": "LIVE_SEND_DISABLED",
                "error": "Chế độ gửi thật đang bị khóa ở server (ZALO_LIVE_SEND=false).",
            }), 403
        if body.get("confirm_send") is not True:
            return jsonify({
                "ok": False,
                "code": "CONFIRM_REQUIRED",
                "error": "Bắt buộc xác nhận gửi Nhắc Mail To thật lên Zalo (confirm_send=true).",
            }), 400
    payload = {
        "dryRun": dry_run,
        "scanToday": bool(body.get("scan_today", body.get("scanToday", False))),
        "ignoreSentCache": bool(body.get("ignore_sent_cache", body.get("ignoreSentCache", False))),
    }
    if isinstance(body.get("config"), dict):
        payload["config"] = body["config"]
    return _proxy_sidecar("POST", "/internal/direct-to/scan", payload, timeout=90.0)


@zalo_alert_bp.route("/direct-to/ack-summary", methods=["GET"])
def api_zalo_direct_to_ack_summary():
    include_img = (request.args.get("image") or "").strip().lower() in ("1", "true", "yes")
    qs = "?image=1" if include_img else ""
    return _proxy_sidecar("GET", f"/internal/direct-to/ack-summary{qs}", timeout=20.0, no_store=True)


@zalo_alert_bp.route("/direct-to/ack-digest", methods=["POST"])
def api_zalo_direct_to_ack_digest():
    body = dict(request.get_json(silent=True) or {})
    dry_run = bool(body.get("dry_run", body.get("dryRun", True)))
    if not dry_run:
        if not is_live_send_enabled():
            return jsonify({
                "ok": False,
                "code": "LIVE_SEND_DISABLED",
                "error": "Chế độ gửi thật đang bị khóa ở server (ZALO_LIVE_SEND=false).",
            }), 403
        if body.get("confirm_send") is not True:
            return jsonify({
                "ok": False,
                "code": "CONFIRM_REQUIRED",
                "error": "Bắt buộc xác nhận gửi tổng hợp xác nhận mail lên Zalo (confirm_send=true).",
            }), 400
    payload = {
        "dryRun": dry_run,
        "onlyIfHasItems": bool(body.get("only_if_has_items", body.get("onlyIfHasItems", False))),
    }
    return _proxy_sidecar("POST", "/internal/direct-to/ack-digest", payload, timeout=45.0)


@zalo_alert_bp.route("/samples", methods=["GET"])
def api_zalo_samples():
    return _proxy_sidecar("GET", "/internal/samples", timeout=10.0)


@zalo_alert_bp.route("/send-quick", methods=["POST"])
def api_zalo_send_quick():
    if not is_live_send_enabled():
        return jsonify({
            "ok": False,
            "code": "LIVE_SEND_DISABLED",
            "error": "Chế độ gửi thật đang bị khóa ở server (ZALO_LIVE_SEND=false).",
        }), 403
    body = dict(request.get_json(silent=True) or {})
    if body.pop("confirm_send", None) is not True:
        return jsonify({
            "ok": False,
            "code": "CONFIRM_REQUIRED",
            "error": "Bắt buộc xác nhận gửi tin nhắn (confirm_send=true).",
        }), 400
    return _proxy_sidecar("POST", "/internal/send-quick", body, timeout=30.0)


# ─────────────────────────────────────────────────────────────────────────────
#  CẢNH BÁO ZALO TỒN BẢO TRÌ (TÍCH HỢP MYBAE -> SUPABASE ton_bao_tri)
# ─────────────────────────────────────────────────────────────────────────────
@zalo_alert_bp.route("/ton/config", methods=["GET", "PUT"])
def api_zalo_ton_config():
    if request.method == "PUT":
        body = request.get_json(silent=True) or {}
        try:
            saved = ton_bao_tri_alert.save_ton_config(body)
        except ValueError as exc:
            return jsonify({"ok": False, "error": str(exc)}), 400
        status = ton_bao_tri_alert.get_ton_runtime_status()
        status["config"] = saved
        status["liveSendAllowed"] = is_live_send_enabled()
        return jsonify({"ok": True, **status})

    status = ton_bao_tri_alert.get_ton_runtime_status()
    status["liveSendAllowed"] = is_live_send_enabled()
    return jsonify({"ok": True, **status})


@zalo_alert_bp.route("/ton/options", methods=["GET"])
def api_zalo_ton_options():
    branch = (request.args.get("branch") or "").strip() or None
    try:
        opts = ton_bao_tri_alert.get_ton_filter_options(selected_branch=branch)
        return jsonify({"ok": True, **opts})
    except Exception as exc:
        log.exception("Lỗi tải bộ lọc động Tồn Bảo Trì: %s", exc)
        return jsonify({"ok": False, "error": f"Không tải được dữ liệu bộ lọc: {exc}"}), 500


@zalo_alert_bp.route("/ton/group-members", methods=["GET"])
def api_zalo_ton_group_members():
    group_id = (request.args.get("groupId") or "").strip()
    refresh = (request.args.get("refresh") or "").strip()
    qs = []
    if group_id:
        qs.append(f"groupId={group_id}")
    if refresh in ("1", "true", "yes"):
        qs.append("refresh=1")
    path = "/internal/groups/members" + (f"?{'&'.join(qs)}" if qs else "")
    return _proxy_sidecar("GET", path, timeout=60.0)


@zalo_alert_bp.route("/ton/preview", methods=["POST"])
def api_zalo_ton_preview():
    body = request.get_json(silent=True) or {}
    ignore_dedup = bool(body.get("ignore_dedup", True))
    cfg_override = body.get("config") if isinstance(body.get("config"), dict) else None
    try:
        effective_cfg = ton_bao_tri_alert.load_ton_config()
        if cfg_override:
            effective_cfg = ton_bao_tri_alert._sanitize_config({**effective_cfg, **cfg_override})
        member_ctx = ton_bao_tri_alert.fetch_sidecar_member_context(
            group_id=effective_cfg.get("group_id", ""),
            refresh=bool(body.get("refresh_members", False)),
        )
        result = ton_bao_tri_alert.evaluate_ton_alerts(
            cfg_override=effective_cfg,
            member_ctx=member_ctx,
            ignore_dedup=ignore_dedup,
        )
        return jsonify({"ok": True, "liveSendAllowed": is_live_send_enabled(), **result})
    except ValueError as exc:
        return jsonify({"ok": False, "error": str(exc)}), 400
    except Exception as exc:
        log.exception("Lỗi quét thử Tồn Bảo Trì: %s", exc)
        return jsonify({"ok": False, "error": f"Không xem trước được dữ liệu Tồn Bảo Trì: {exc}"}), 500


@zalo_alert_bp.route("/ton/send", methods=["POST"])
def api_zalo_ton_send():
    if not is_live_send_enabled():
        return jsonify({
            "ok": False,
            "code": "LIVE_SEND_DISABLED",
            "error": "Chế độ gửi thật đang bị khóa ở server (ZALO_LIVE_SEND=false).",
        }), 403
    body = request.get_json(silent=True) or {}
    if body.get("confirm_send") is not True:
        return jsonify({
            "ok": False,
            "code": "CONFIRM_REQUIRED",
            "error": "Bắt buộc xác nhận gửi cảnh báo thật (confirm_send=true).",
        }), 400
    ignore_dedup = bool(body.get("ignore_dedup", False))
    cfg_override = body.get("config") if isinstance(body.get("config"), dict) else None
    status_code, payload = ton_bao_tri_alert.run_ton_alert_cycle(
        trigger="ton_manual",
        dry_run_override=False,
        ignore_dedup=ignore_dedup,
        cfg_override=cfg_override,
    )
    return jsonify(payload), status_code


@zalo_alert_bp.route("/ton/state/reset", methods=["POST"])
def api_zalo_ton_state_reset():
    cleared = ton_bao_tri_alert.reset_dedup_state()
    return jsonify({"ok": True, "cleared": cleared})


@zalo_alert_bp.route("/ton/th4/send", methods=["POST"])
def api_zalo_ton_th4_send():
    body = request.get_json(silent=True) or {}
    dry_run = bool(body.get("dry_run", False))
    if not dry_run:
        if not is_live_send_enabled():
            return jsonify({
                "ok": False,
                "code": "LIVE_SEND_DISABLED",
                "error": "Chế độ gửi thật đang bị khóa ở server (ZALO_LIVE_SEND=false).",
            }), 403
        if body.get("confirm_send") is not True:
            return jsonify({
                "ok": False,
                "code": "CONFIRM_REQUIRED",
                "error": "Bắt buộc xác nhận gửi cảnh báo TH 4 thật (confirm_send=true).",
            }), 400
    cfg_override = body.get("config") if isinstance(body.get("config"), dict) else None
    status_code, payload = ton_bao_tri_alert.run_th4_alert_cycle(
        trigger="th4_manual",
        dry_run_override=dry_run,
        cfg_override=cfg_override,
    )
    return jsonify(payload), status_code


@zalo_alert_bp.route("/ton/th5/send", methods=["POST"])
def api_zalo_ton_th5_send():
    body = request.get_json(silent=True) or {}
    dry_run = bool(body.get("dry_run", False))
    if not dry_run:
        if not is_live_send_enabled():
            return jsonify({
                "ok": False,
                "code": "LIVE_SEND_DISABLED",
                "error": "Chế độ gửi thật đang bị khóa ở server (ZALO_LIVE_SEND=false).",
            }), 403
        if body.get("confirm_send") is not True:
            return jsonify({
                "ok": False,
                "code": "CONFIRM_REQUIRED",
                "error": "Bắt buộc xác nhận gửi cảnh báo nhắc sớm TH 5 thật (confirm_send=true).",
            }), 400
    cfg_override = body.get("config") if isinstance(body.get("config"), dict) else None
    pull_data = body.get("pull_data")
    skip_auto_pull = (pull_data is False)
    status_code, payload = ton_bao_tri_alert.run_th5_alert_cycle(
        trigger="th5_manual",
        dry_run=dry_run,
        cfg_override=cfg_override,
        skip_auto_pull=skip_auto_pull,
    )
    return jsonify(payload), status_code


# ─────────────────────────────────────────────────────────────────────────────
#  BC TỒN REALTIME (ẢNH DASHBOARD LỊCH TRỰC -> NHÓM ZALO + @ALL)
# ─────────────────────────────────────────────────────────────────────────────
@zalo_alert_bp.route("/bc-realtime/config", methods=["GET", "PUT"])
def api_zalo_bc_realtime_config():
    if request.method == "PUT":
        body = request.get_json(silent=True) or {}
        try:
            saved = bc_ton_realtime_zalo.save_config(body)
        except ValueError as exc:
            return jsonify({"ok": False, "error": str(exc)}), 400
        status = bc_ton_realtime_zalo.get_runtime_status()
        status["config"] = saved
        status["liveSendAllowed"] = is_live_send_enabled()
        return jsonify({"ok": True, **status})

    status = bc_ton_realtime_zalo.get_runtime_status()
    status["liveSendAllowed"] = is_live_send_enabled()
    resp = jsonify({"ok": True, **status})
    resp.headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
    resp.headers["Pragma"] = "no-cache"
    return resp


@zalo_alert_bp.route("/bc-realtime/options", methods=["GET"])
def api_zalo_bc_realtime_options():
    branch = (request.args.get("branch") or "").strip() or None
    force = (request.args.get("force") or "").strip().lower() in ("1", "true", "yes")
    try:
        opts = bc_ton_realtime_zalo.get_filter_options(selected_branch=branch, force=force)
        return jsonify({"ok": True, **opts})
    except Exception as exc:
        log.exception("Lỗi tải bộ lọc động BC Tồn RealTime: %s", exc)
        return jsonify({"ok": False, "error": f"Không tải được danh sách Đội Trưởng / Block: {exc}"}), 500


@zalo_alert_bp.route("/bc-realtime/preview", methods=["POST"])
def api_zalo_bc_realtime_preview():
    body = request.get_json(silent=True) or {}
    cfg_override = body.get("config") if isinstance(body.get("config"), dict) else None
    date_str = (body.get("date") or "").strip() or None
    force = bool(body.get("force", False))
    try:
        preview = bc_ton_realtime_zalo.generate_preview(
            cfg_override=cfg_override,
            date_str=date_str,
            force=force,
        )
        return jsonify({"ok": True, "liveSendAllowed": is_live_send_enabled(), **preview})
    except ValueError as exc:
        return jsonify({"ok": False, "error": str(exc)}), 400
    except Exception as exc:
        log.exception("Lỗi tạo ảnh xem trước BC Tồn RealTime: %s", exc)
        return jsonify({"ok": False, "error": f"Không tạo được ảnh xem trước BC Tồn RealTime: {exc}"}), 500


@zalo_alert_bp.route("/bc-realtime/send", methods=["POST"])
def api_zalo_bc_realtime_send():
    if not is_live_send_enabled():
        return jsonify({
            "ok": False,
            "code": "LIVE_SEND_DISABLED",
            "error": "Chế độ gửi thật đang bị khóa ở server (ZALO_LIVE_SEND=false).",
        }), 403
    body = request.get_json(silent=True) or {}
    if body.get("confirm_send") is not True:
        return jsonify({
            "ok": False,
            "code": "CONFIRM_REQUIRED",
            "error": "Bắt buộc xác nhận gửi ảnh báo cáo thật (confirm_send=true).",
        }), 400
    cfg_override = body.get("config") if isinstance(body.get("config"), dict) else None
    date_str = (body.get("date") or "").strip() or None
    force = bool(body.get("force", False))
    # Khi người dùng gửi trực tiếp kèm config từ UI, mặc định lưu luôn xuống đĩa
    # để lần gửi tự động kế tiếp dùng đúng bộ lọc Đội Trưởng / Block vừa xác nhận.
    saved_cfg = None
    if cfg_override is not None and body.get("save_config", True):
        try:
            saved_cfg = bc_ton_realtime_zalo.save_config(cfg_override)
        except ValueError as exc:
            return jsonify({"ok": False, "error": str(exc)}), 400
    status_code, payload = bc_ton_realtime_zalo.send_bc_ton_realtime(
        trigger="bc_realtime_manual",
        cfg_override=saved_cfg or cfg_override,
        date_str=date_str,
        force=force,
    )
    if saved_cfg is not None and isinstance(payload, dict):
        payload["config"] = saved_cfg
    return jsonify(payload), status_code




# ─────────────────────────────────────────────────────────────────────────────
#  BC KPIS TỔNG QUAN (ẢNH DASHBOARD KPIS TỔNG QUAN -> NHÓM ZALO + LỊCH ĐỊNH KỲ)
# ─────────────────────────────────────────────────────────────────────────────
@zalo_alert_bp.route("/bc-kpis/config", methods=["GET", "PUT"])
def api_zalo_bc_kpis_config():
    if request.method == "PUT":
        body = request.get_json(silent=True) or {}
        try:
            saved = bc_kpis_tong_quan_zalo.save_config(body)
        except ValueError as exc:
            return jsonify({"ok": False, "error": str(exc)}), 400
        status = bc_kpis_tong_quan_zalo.get_runtime_status()
        status["config"] = saved
        status["liveSendAllowed"] = is_live_send_enabled()
        return jsonify({"ok": True, **status})

    status = bc_kpis_tong_quan_zalo.get_runtime_status()
    status["liveSendAllowed"] = is_live_send_enabled()
    resp = jsonify({"ok": True, **status})
    resp.headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
    resp.headers["Pragma"] = "no-cache"
    return resp


@zalo_alert_bp.route("/bc-kpis/options", methods=["GET"])
def api_zalo_bc_kpis_options():
    force = (request.args.get("force") or "").strip().lower() in ("1", "true", "yes")
    try:
        opts = bc_kpis_tong_quan_zalo.get_filter_options(force=force)
        return jsonify({"ok": True, **opts})
    except Exception as exc:
        log.exception("Lỗi tải bộ lọc BC KPIs Tổng Quan: %s", exc)
        return jsonify({"ok": False, "error": f"Không tải được danh sách Đội Trưởng: {exc}"}), 500


@zalo_alert_bp.route("/bc-kpis/preview", methods=["POST"])
def api_zalo_bc_kpis_preview():
    body = request.get_json(silent=True) or {}
    cfg_override = body.get("config") if isinstance(body.get("config"), dict) else None
    force = bool(body.get("force", False))
    try:
        preview = bc_kpis_tong_quan_zalo.generate_preview(
            cfg_override=cfg_override,
            force=force,
        )
        return jsonify({"ok": True, "liveSendAllowed": is_live_send_enabled(), **preview})
    except ValueError as exc:
        return jsonify({"ok": False, "error": str(exc)}), 400
    except Exception as exc:
        log.exception("Lỗi tạo ảnh xem trước BC KPIs Tổng Quan: %s", exc)
        return jsonify({"ok": False, "error": f"Không tạo được ảnh xem trước BC KPIs Tổng Quan: {exc}"}), 500


@zalo_alert_bp.route("/bc-kpis/send", methods=["POST"])
def api_zalo_bc_kpis_send():
    if not is_live_send_enabled():
        return jsonify({
            "ok": False,
            "code": "LIVE_SEND_DISABLED",
            "error": "Chế độ gửi thật đang bị khóa ở server (ZALO_LIVE_SEND=false).",
        }), 403
    body = request.get_json(silent=True) or {}
    if body.get("confirm_send") is not True:
        return jsonify({
            "ok": False,
            "code": "CONFIRM_REQUIRED",
            "error": "Bắt buộc xác nhận gửi ảnh báo cáo KPIs thật (confirm_send=true).",
        }), 400
    cfg_override = body.get("config") if isinstance(body.get("config"), dict) else None
    force = bool(body.get("force", False))
    saved_cfg = None
    if cfg_override is not None and body.get("save_config", True):
        try:
            saved_cfg = bc_kpis_tong_quan_zalo.save_config(cfg_override)
        except ValueError as exc:
            return jsonify({"ok": False, "error": str(exc)}), 400
    status_code, payload = bc_kpis_tong_quan_zalo.send_bc_kpis_tong_quan(
        trigger="bc_kpis_manual",
        cfg_override=saved_cfg or cfg_override,
        force=force,
    )
    if saved_cfg is not None and isinstance(payload, dict):
        payload["config"] = saved_cfg
    return jsonify(payload), status_code


# ─────────────────────────────────────────────────────────────────────────────
#  BC TIẾN ĐỘ REALTIME (GỬI ZALO ĐỊNH KỲ 13:30 & 17:30 + TAG CA1 TOP 3 DƯỚI + LOG 2 NGÀY)
# ─────────────────────────────────────────────────────────────────────────────
@zalo_alert_bp.route("/bc-tien-do/config", methods=["GET", "PUT"])
def api_zalo_bc_tien_do_config():
    if request.method == "PUT":
        body = request.get_json(silent=True) or {}
        try:
            saved = bc_tien_do_realtime_zalo.save_config(body)
        except ValueError as exc:
            return jsonify({"ok": False, "error": str(exc)}), 400
        status = bc_tien_do_realtime_zalo.get_runtime_status()
        status["config"] = saved
        status["liveSendAllowed"] = is_live_send_enabled()
        return jsonify({"ok": True, **status})

    status = bc_tien_do_realtime_zalo.get_runtime_status()
    status["liveSendAllowed"] = is_live_send_enabled()
    resp = jsonify({"ok": True, **status})
    resp.headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
    return resp


@zalo_alert_bp.route("/bc-tien-do/preview", methods=["POST"])
def api_zalo_bc_tien_do_preview():
    body = request.get_json(silent=True) or {}
    cfg_override = body.get("config") if isinstance(body.get("config"), dict) else None
    date_str = (body.get("date") or "").strip() or None
    force = bool(body.get("force", False))
    try:
        preview = bc_tien_do_realtime_zalo.generate_preview(
            cfg_override=cfg_override,
            date_str=date_str,
            force=force,
        )
        return jsonify({"ok": True, "liveSendAllowed": is_live_send_enabled(), **preview})
    except ValueError as exc:
        return jsonify({"ok": False, "error": str(exc)}), 400
    except Exception as exc:
        log.exception("Lỗi xem trước BC Tiến Độ RealTime: %s", exc)
        return jsonify({"ok": False, "error": f"Không tạo được xem trước BC Tiến Độ RealTime: {exc}"}), 500


@zalo_alert_bp.route("/bc-tien-do/send", methods=["POST"])
def api_zalo_bc_tien_do_send():
    if not is_live_send_enabled():
        return jsonify({
            "ok": False,
            "code": "LIVE_SEND_DISABLED",
            "error": "Chế độ gửi thật đang bị khóa ở server (ZALO_LIVE_SEND=false).",
        }), 403
    body = request.get_json(silent=True) or {}
    if body.get("confirm_send") is not True:
        return jsonify({
            "ok": False,
            "code": "CONFIRM_REQUIRED",
            "error": "Bắt buộc xác nhận gửi ảnh thật (confirm_send=true).",
        }), 400
    cfg_override = body.get("config") if isinstance(body.get("config"), dict) else None
    date_str = (body.get("date") or "").strip() or None
    record_log = bool(body.get("record_finalize_log", False))
    saved_cfg = None
    if cfg_override is not None and body.get("save_config", True):
        try:
            saved_cfg = bc_tien_do_realtime_zalo.save_config(cfg_override)
        except ValueError as exc:
            return jsonify({"ok": False, "error": str(exc)}), 400
    status_code, payload = bc_tien_do_realtime_zalo.send_bc_tien_do_realtime(
        trigger="bc_tien_do_manual",
        cfg_override=saved_cfg or cfg_override,
        date_str=date_str,
        force=True,
        record_finalize_log=record_log,
    )
    if saved_cfg is not None and isinstance(payload, dict):
        payload["config"] = saved_cfg
    return jsonify(payload), status_code


@zalo_alert_bp.route("/bc-tien-do/logs", methods=["GET"])
def api_zalo_bc_tien_do_logs():
    return jsonify({"ok": True, "logs": bc_tien_do_realtime_zalo.load_finalize_logs()[:60]})

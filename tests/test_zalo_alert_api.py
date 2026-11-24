r"""Tests cho Zalo Alert Chặng 1 (Backend):
1. Parity bản gốc (từ bản copy tạm) vs bản copy dự án (fixtures ẩn danh, không mạng, không đụng D:\Tool Zalo).
2. Sidecar env allowlist: tuyệt đối không truyền DEFAULT_DB_URL, AUTH_SECRET_KEY, SUPABASE_*, FPT_EMAIL*, INSIDE_*, TOTP_SECRET, SMTP_*.
3. Kế thừa ZALO_MAIL_USER/ZALO_MAIL_PASS từ FPT_EMAIL/FPT_EMAIL_PASSWORD khi để trống.
4. Sidecar khởi động: bind 127.0.0.1, token nội bộ bắt buộc (401/403), lịch mặc định TẮT, ZALO_LIVE_SEND mặc định false, khóa quét đồng thời (409).
5. Flask blueprint /api/mail/zalo/*: 401 chưa đăng nhập, 403 User thường, 404 khi PUBLIC_EDITION=1 hoặc VERCEL=1, 403 CSRF, 415 non-JSON, ép dry-run khi ZALO_LIVE_SEND=false.
6. app.py không bật reloader (debug=False).
"""

from __future__ import annotations

import json
import os
import shutil
import socket
import subprocess
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from unittest.mock import patch

import app as flask_app_module
import config
from modules import zalo_alert_api


class TestZaloAlertBackend(unittest.TestCase):
    def setUp(self):
        self.client = flask_app_module.app.test_client()
        self.orig_env = dict(os.environ)

    def tearDown(self):
        os.environ.clear()
        os.environ.update(self.orig_env)

    def test_01_node_parity_and_unit_against_temp_copy_of_original(self):
        node_bin = zalo_alert_api.resolve_node_binary()
        if not node_bin:
            self.skipTest("Node.js chưa cài trên máy")
        script = os.path.join(config.get_app_dir(), "services", "zalo_alert", "tests", "parity_and_unit.mjs")
        proc = subprocess.run([node_bin, script], capture_output=True, text=True, timeout=30)
        self.assertEqual(proc.returncode, 0, f"Node parity failed:\nSTDOUT:{proc.stdout}\nSTDERR:{proc.stderr}")
        self.assertIn("PARITY_AND_UNIT_OK", proc.stdout)

    def test_02_sidecar_env_allowlist_excludes_platform_secrets_and_inherits_fpt_mail(self):
        os.environ["DEFAULT_DB_URL"] = "postgres://secret"
        os.environ["AUTH_SECRET_KEY"] = "secret_auth"
        os.environ["FLASK_SECRET_KEY"] = "secret_flask"
        os.environ["SUPABASE_URL"] = "https://example.supabase.co"
        os.environ["SUPABASE_KEY"] = "secret_sb_key"
        os.environ["FPT_EMAIL"] = "fpt@example.local"
        os.environ["FPT_EMAIL_PASSWORD"] = "fpt_pw"
        os.environ["INSIDE_ACCOUNT"] = "inside_acc"
        os.environ["INSIDE_PASSWORD"] = "inside_pw"
        os.environ["TOTP_SECRET"] = "totp_sec"
        os.environ["SMTP_HOST"] = "smtp.example.local"
        os.environ["SMTP_PASS"] = "smtp_pw"
        os.environ.pop("ZALO_MAIL_USER", None)
        os.environ.pop("ZALO_MAIL_PASS", None)
        os.environ.pop("ZALO_LIVE_SEND", None)
        os.environ.pop("ZALO_AUTOSTART_SCHEDULE", None)

        with (
            patch.object(config, "EMAIL", "inherited@fpt.net", create=True),
            patch.object(config, "EMAIL_PASSWORD", "inherited_pw", create=True),
        ):
            env = zalo_alert_api.build_sidecar_env("tok123")

        forbidden = (
            "DEFAULT_DB_URL",
            "AUTH_SECRET_KEY",
            "FLASK_SECRET_KEY",
            "SUPABASE_URL",
            "SUPABASE_KEY",
            "FPT_EMAIL",
            "FPT_EMAIL_PASSWORD",
            "INSIDE_ACCOUNT",
            "INSIDE_PASSWORD",
            "TOTP_SECRET",
            "SMTP_HOST",
            "SMTP_PASS",
        )
        for bad in forbidden:
            self.assertNotIn(bad, env, f"Forbidden platform secret {bad} leaked into sidecar env")

        self.assertEqual(env.get("ZALO_SIDECAR_TOKEN"), "tok123")
        self.assertEqual(env.get("ZALO_MAIL_USER"), "inherited@fpt.net")
        self.assertEqual(env.get("ZALO_MAIL_PASS"), "inherited_pw")
        self.assertEqual(env.get("ZALO_LIVE_SEND"), "false")
        self.assertEqual(env.get("ZALO_AUTOSTART_SCHEDULE"), "false")

    def test_03_flask_endpoints_auth_rbac_public_edition_csrf_and_live_lock(self):
        regular_user = {"email": "staff@fpt.net", "role": "User", "name": "Staff"}
        admin_user = {"email": "admin@fpt.net", "role": "Admin", "name": "Admin"}

        # 1) Chưa đăng nhập -> 401
        with patch("modules.zalo_alert_api._verify_current_session", return_value=(None, None)):
            r = self.client.get("/api/mail/zalo/status")
            self.assertEqual(r.status_code, 401)

        # 2) User thường -> 403
        with patch("modules.zalo_alert_api._verify_current_session", return_value=(regular_user, None)):
            r = self.client.get("/api/mail/zalo/status")
            self.assertEqual(r.status_code, 403)

        # 3) PUBLIC_EDITION=1 hoặc VERCEL=1 -> 404
        os.environ["PUBLIC_EDITION"] = "1"
        with patch("modules.zalo_alert_api._verify_current_session", return_value=(admin_user, None)):
            r = self.client.get("/api/mail/zalo/status")
            self.assertEqual(r.status_code, 404)
        os.environ["PUBLIC_EDITION"] = "0"

        # 4) Admin nhưng thiếu Origin -> 403 CSRF; sai Content-Type -> 415; ZALO_LIVE_SEND=false -> 403
        os.environ["ZALO_LIVE_SEND"] = "false"
        with patch("modules.zalo_alert_api._verify_current_session", return_value=(admin_user, None)):
            r_csrf = self.client.post("/api/mail/zalo/scan/dry-run", json={})
            self.assertEqual(r_csrf.status_code, 403)

            r_ctype = self.client.post(
                "/api/mail/zalo/scan/dry-run",
                data="{}",
                headers={"Origin": "http://localhost", "Content-Type": "text/plain"},
            )
            self.assertEqual(r_ctype.status_code, 415)

            r_live_locked = self.client.post(
                "/api/mail/zalo/scan/live",
                json={"confirm_live": True},
                headers={"Origin": "http://localhost"},
            )
            self.assertEqual(r_live_locked.status_code, 403)

    def test_04_sidecar_real_process_token_auth_default_off_and_concurrent_lock(self):
        node_bin = zalo_alert_api.resolve_node_binary()
        if not node_bin:
            self.skipTest("Node.js chưa cài trên máy")

        runtime_base = os.path.join(config.get_app_dir(), "runtime")
        os.makedirs(runtime_base, exist_ok=True)
        tmp_rt = tempfile.mkdtemp(prefix="zalo-rt-test-", dir=runtime_base)
        proc = None
        srv_sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        srv_sock.bind(("127.0.0.1", 0))
        srv_sock.listen(1)
        mock_imap_port = srv_sock.getsockname()[1]
        accepted_conns = []
        stop_mock = threading.Event()

        def mock_imap_accept():
            srv_sock.settimeout(0.2)
            while not stop_mock.is_set():
                try:
                    c, _ = srv_sock.accept()
                    accepted_conns.append(c)
                    # Giữ kết nối im lặng 1.5s để test khóa quét đồng thời 409
                except socket.timeout:
                    continue
                except OSError:
                    break

        t_mock = threading.Thread(target=mock_imap_accept, daemon=True)
        t_mock.start()
        try:
            service_dir = zalo_alert_api.get_zalo_service_dir()
            entry_js = os.path.join(service_dir, "src", "sidecar-server.js")
            token = "test_internal_token_abc123"
            env = {
                "PATH": os.environ.get("PATH", ""),
                "SYSTEMROOT": os.environ.get("SYSTEMROOT", ""),
                "ZALO_RUNTIME_DIR": tmp_rt,
                "ZALO_SIDECAR_TOKEN": token,
                "ZALO_SIDECAR_PORT": "0",
                "ZALO_LIVE_SEND": "false",
                "ZALO_AUTOSTART_SCHEDULE": "false",
                "ZALO_MAX_SEND_PER_SCAN": "20",
                "ZALO_IMAP_HOST": "127.0.0.1",
                "ZALO_IMAP_PORT": str(mock_imap_port),
                "ZALO_IMAP_TLS": "false",
                "ZALO_MAIL_USER": "test@example.local",
                "ZALO_MAIL_PASS": "test_pw",
            }
            proc = subprocess.Popen(
                [node_bin, entry_js],
                cwd=service_dir,
                env=env,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            lock_path = os.path.join(tmp_rt, "sidecar.lock")
            port = None
            for _ in range(50):
                if proc.poll() is not None:
                    break
                if os.path.isfile(lock_path):
                    with open(lock_path, "r", encoding="utf-8") as f:
                        port = json.load(f).get("port")
                    if port:
                        break
                time.sleep(0.1)
            if port is None:
                self.fail(f"Sidecar failed to bind port (rc={proc.poll()})")

            # Thiếu token -> 401
            with self.assertRaises(urllib.error.HTTPError) as ctx1:
                urllib.request.urlopen(f"http://127.0.0.1:{port}/internal/status", timeout=3)
            self.assertEqual(ctx1.exception.code, 401)

            # Sai token -> 403
            req_bad = urllib.request.Request(
                f"http://127.0.0.1:{port}/internal/status",
                headers={"X-Internal-Token": "wrong"},
            )
            with self.assertRaises(urllib.error.HTTPError) as ctx2:
                urllib.request.urlopen(req_bad, timeout=3)
            self.assertEqual(ctx2.exception.code, 403)

            # Đúng token -> 200, lịch mặc định TẮT, liveSendAllowed=False
            req_ok = urllib.request.Request(
                f"http://127.0.0.1:{port}/internal/status",
                headers={"X-Internal-Token": token},
            )
            with urllib.request.urlopen(req_ok, timeout=3) as resp:
                status_data = json.loads(resp.read().decode("utf-8"))
            self.assertFalse(status_data["schedule"]["enabled"])
            self.assertFalse(status_data["mode"]["liveSendAllowed"])
            self.assertEqual(status_data["mode"]["maxSendPerScan"], 20)

            # Test khóa một lần quét tại một thời điểm (409 khi quét chồng)
            scan1_done = threading.Event()

            def run_first_scan():
                req_s1 = urllib.request.Request(
                    f"http://127.0.0.1:{port}/internal/scan/dry-run",
                    data=b"{}",
                    method="POST",
                    headers={"Content-Type": "application/json", "X-Internal-Token": token},
                )
                try:
                    urllib.request.urlopen(req_s1, timeout=10).read()
                except Exception:
                    pass
                finally:
                    scan1_done.set()

            t1 = threading.Thread(target=run_first_scan, daemon=True)
            t1.start()
            # Đợi sidecar nhận kết nối IMAP giả lập -> scanInProgress=true
            for _ in range(30):
                if accepted_conns:
                    break
                time.sleep(0.05)
            self.assertTrue(len(accepted_conns) >= 1, "First scan did not reach mock IMAP")

            req_s2 = urllib.request.Request(
                f"http://127.0.0.1:{port}/internal/scan/dry-run",
                data=b"{}",
                method="POST",
                headers={"Content-Type": "application/json", "X-Internal-Token": token},
            )
            with self.assertRaises(urllib.error.HTTPError) as ctx_busy:
                urllib.request.urlopen(req_s2, timeout=3)
            self.assertEqual(ctx_busy.exception.code, 409)

            for c in accepted_conns:
                try:
                    c.close()
                except Exception:
                    pass
            scan1_done.wait(timeout=10)

            # Tắt sạch qua /internal/shutdown
            req_shut = urllib.request.Request(
                f"http://127.0.0.1:{port}/internal/shutdown",
                data=b"{}",
                method="POST",
                headers={"Content-Type": "application/json", "X-Internal-Token": token},
            )
            urllib.request.urlopen(req_shut, timeout=3).read()
            proc.wait(timeout=5)
            self.assertEqual(proc.returncode, 0)
        finally:
            stop_mock.set()
            try:
                srv_sock.close()
            except Exception:
                pass
            if proc and proc.poll() is None:
                proc.kill()
            shutil.rmtree(tmp_rt, ignore_errors=True)

    def test_05_app_py_does_not_enable_debug_reloader(self):
        with open(os.path.join(config.get_app_dir(), "app.py"), encoding="utf-8") as f:
            src = f.read()
        self.assertIn("debug=False", src)
        self.assertNotIn("debug=True", src)

    def test_06_ch1b_input_validation_hourly_quota_sent_ids_integrity_and_disconnect(self):
        node_bin = zalo_alert_api.resolve_node_binary()
        if not node_bin:
            self.skipTest("Node.js chưa cài trên máy")

        runtime_base = os.path.join(config.get_app_dir(), "runtime")
        os.makedirs(runtime_base, exist_ok=True)
        tmp_rt = tempfile.mkdtemp(prefix="zalo-rt-1b-", dir=runtime_base)
        proc = None
        try:
            # Chuẩn bị hourly-sends.json chạm trần ZALO_MAX_SEND_PER_HOUR=2 và hasLiveSentEver=true nhưng thiếu sent-ids.json
            now_ms = int(time.time() * 1000)
            with open(os.path.join(tmp_rt, "hourly-sends.json"), "w", encoding="utf-8") as f:
                json.dump([now_ms - 1000, now_ms - 2000], f)
            with open(os.path.join(tmp_rt, "runtime-config.json"), "w", encoding="utf-8") as f:
                json.dump({"hasLiveSentEver": True}, f)
            with open(os.path.join(tmp_rt, "zalo-session.json"), "w", encoding="utf-8") as f:
                json.dump({"cookie": "fake"}, f)
            with open(os.path.join(tmp_rt, "qr.png"), "wb") as f:
                f.write(b"fake_png")

            service_dir = zalo_alert_api.get_zalo_service_dir()
            entry_js = os.path.join(service_dir, "src", "sidecar-server.js")
            token = "test_token_1b_xyz"
            env = {
                "PATH": os.environ.get("PATH", ""),
                "SYSTEMROOT": os.environ.get("SYSTEMROOT", ""),
                "ZALO_RUNTIME_DIR": tmp_rt,
                "ZALO_SIDECAR_TOKEN": token,
                "ZALO_SIDECAR_PORT": "0",
                "ZALO_LIVE_SEND": "true",
                "ZALO_MAX_SEND_PER_HOUR": "2",
                "ZALO_AUTOSTART_SCHEDULE": "false",
            }
            proc = subprocess.Popen(
                [node_bin, entry_js],
                cwd=service_dir,
                env=env,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            lock_path = os.path.join(tmp_rt, "sidecar.lock")
            port = None
            for _ in range(50):
                if os.path.isfile(lock_path):
                    with open(lock_path, "r", encoding="utf-8") as f:
                        port = json.load(f).get("port")
                    if port:
                        break
                time.sleep(0.1)
            self.assertIsNotNone(port)

            def call(method, path, payload=None):
                data = json.dumps(payload).encode("utf-8") if payload is not None else None
                headers = {"X-Internal-Token": token}
                if data is not None:
                    headers["Content-Type"] = "application/json"
                req = urllib.request.Request(f"http://127.0.0.1:{port}{path}", data=data, method=method, headers=headers)
                with urllib.request.urlopen(req, timeout=5) as resp:
                    return resp.status, dict(resp.headers), json.loads(resp.read().decode("utf-8"))

            # 1) Kiểm tra status báo chạm trần giờ và thiếu sent-ids.json
            st_code, _, st_body = call("GET", "/internal/status")
            self.assertEqual(st_code, 200)
            self.assertTrue(st_body["mode"]["hourlyLimitReached"])
            self.assertEqual(st_body["mode"]["effectiveMode"], "dry_run")
            self.assertFalse(st_body["mode"]["sentIdsIntegrityOk"])
            self.assertEqual(st_body["mode"]["sentIdsIntegrityReason"], "MISSING_SENT_IDS")

            # 2) Kiểm tra Cache-Control: no-store trên /internal/qr/status
            _, qr_hdrs, _ = call("GET", "/internal/qr/status")
            self.assertIn("no-store", qr_hdrs.get("Cache-Control", ""))

            # 3) Kiểm tra validation đầu vào sai / quá lớn trên ktv-map, groups/select, matcher/test
            for bad_method, bad_path, bad_body, expected_code in [
                ("PUT", "/internal/ktv-map", {"manualMap": {"KTV A": "not_digits"}}, 400),
                ("PUT", "/internal/ktv-map", {"manualMap": {"KTV A": "123456"}, "extra": 1}, 400),
                ("PUT", "/internal/ktv-map", {"manualMap": {"A" * 81: "123456"}}, 400),
                ("PUT", "/internal/ktv-map", {"manualMap": {f"K{i}": "123456" for i in range(501)}}, 400),
                ("POST", "/internal/groups/select", {"groupId": "abc", "groupName": "G"}, 400),
                ("POST", "/internal/groups/select", {"groupId": "123456", "extra": 1}, 400),
                ("POST", "/internal/matcher/test", {"ktvName": "A" * 81}, 400),
                ("POST", "/internal/matcher/test", {"ktvName": "An", "extra": 1}, 400),
            ]:
                with self.assertRaises(urllib.error.HTTPError) as ctx:
                    call(bad_method, bad_path, bad_body)
                self.assertEqual(ctx.exception.code, expected_code, f"Failed validation for {bad_path} {bad_body}")

            # Payload hợp lệ -> 200 & ghi atomic không sót .tmp
            c_map, _, _ = call("PUT", "/internal/ktv-map", {"manualMap": {"KTV Hop Le": "123456789"}})
            self.assertEqual(c_map, 200)
            leftovers = [fn for fn in os.listdir(tmp_rt) if ".tmp." in fn]
            self.assertEqual(leftovers, [])

            # 4) Disconnect xóa zalo-session.json và qr.png
            c_disc, _, disc_body = call("POST", "/internal/disconnect", {})
            self.assertEqual(c_disc, 200)
            self.assertTrue(disc_body["disconnected"])
            self.assertFalse(os.path.exists(os.path.join(tmp_rt, "zalo-session.json")))
            self.assertFalse(os.path.exists(os.path.join(tmp_rt, "qr.png")))

            # 5) Rules GET/PUT + validation + Samples GET
            c_rules, _, rules_body = call("GET", "/internal/rules")
            self.assertEqual(c_rules, 200)
            self.assertTrue(rules_body["rules"]["insideV5Enabled"])

            c_put_rules, _, put_rules_body = call(
                "PUT",
                "/internal/rules",
                {
                    "insideV5Enabled": True,
                    "socSrEnabled": False,
                    "socSrMinCount": 3,
                    "maxAgeMinutes": 45,
                    "assigneeKeywords": ["Tester A"],
                    "customRules": [
                        {
                            "id": "r1",
                            "name": "Canh bao test",
                            "enabled": True,
                            "subjectContains": "[VIP]",
                            "bodyContains": "",
                            "groupId": "",
                            "groupName": "",
                            "mentionMode": "all",
                            "mentionUids": [],
                            "urgency": 2,
                            "template": "Tieu de: {tieu_de}",
                        }
                    ],
                },
            )
            self.assertEqual(c_put_rules, 200)
            self.assertFalse(put_rules_body["rules"]["socSrEnabled"])
            self.assertEqual(put_rules_body["rules"]["socSrMinCount"], 3)
            self.assertEqual(put_rules_body["rules"]["maxAgeMinutes"], 45)
            self.assertEqual(len(put_rules_body["rules"]["customRules"]), 1)

            # Invalid custom rule bị từ chối 400
            with self.assertRaises(urllib.error.HTTPError) as ctx_bad_rule:
                call("PUT", "/internal/rules", {"maxAgeMinutes": 2})
            self.assertEqual(ctx_bad_rule.exception.code, 400)

            c_samp, _, samp_body = call("GET", "/internal/samples")
            self.assertEqual(c_samp, 200)
            # 2 mẫu gốc (inside_v5, soc_sr) + 1 mẫu luồng tùy chỉnh r1
            self.assertEqual(len(samp_body["samples"]), 3)

            call("POST", "/internal/shutdown", {})
            proc.wait(timeout=5)
        finally:
            if proc and proc.poll() is None:
                proc.kill()
            shutil.rmtree(tmp_rt, ignore_errors=True)

    def test_07_flask_qr_status_no_store_and_disconnect_route(self):
        admin_user = {"email": "admin@fpt.net", "role": "Admin", "name": "Admin"}
        os.environ["PUBLIC_EDITION"] = "0"
        with (
            patch("modules.zalo_alert_api._verify_current_session", return_value=(admin_user, None)),
            patch("modules.zalo_alert_api._ensure_sidecar_running", side_effect=RuntimeError("NODE_NOT_FOUND: missing")),
        ):
            r = self.client.get("/api/mail/zalo/status")
            self.assertEqual(r.status_code, 503)
            self.assertFalse((r.get_json() or {}).get("sidecarRunning", True))

        with (
            patch("modules.zalo_alert_api._verify_current_session", return_value=(admin_user, None)),
            patch("modules.zalo_alert_api._proxy_sidecar") as mock_proxy,
        ):
            mock_proxy.return_value = (flask_app_module.app.response_class("{}", mimetype="application/json"), 200)
            self.client.post("/api/mail/zalo/disconnect", json={}, headers={"Origin": "http://localhost"})
            mock_proxy.assert_called_once_with("POST", "/internal/disconnect", {}, timeout=10.0)

        # send-quick bị chặn 403 khi ZALO_LIVE_SEND=false và 400 khi thiếu confirm_send=true
        os.environ["ZALO_LIVE_SEND"] = "false"
        with patch("modules.zalo_alert_api._verify_current_session", return_value=(admin_user, None)):
            r_locked = self.client.post(
                "/api/mail/zalo/send-quick",
                json={"body": "hi", "confirm_send": True},
                headers={"Origin": "http://localhost"},
            )
            self.assertEqual(r_locked.status_code, 403)

        os.environ["ZALO_LIVE_SEND"] = "true"
        with patch("modules.zalo_alert_api._verify_current_session", return_value=(admin_user, None)):
            r_noconfirm = self.client.post(
                "/api/mail/zalo/send-quick",
                json={"body": "hi"},
                headers={"Origin": "http://localhost"},
            )
            self.assertEqual(r_noconfirm.status_code, 400)


if __name__ == "__main__":
    unittest.main()

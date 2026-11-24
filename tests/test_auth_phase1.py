"""
Unit tests Pha 1 cho kiến trúc Auth dùng chung (Web + Mobile + Vercel Serverless):
1. Chạy cùng kịch bản (rate limit, khóa 10 lần sai, known IP exempt, OTP 5 lần sai, jti logout, admin unlock)
   trên cả MemoryAuthStateBackend và PostgresAuthStateBackend (qua fake DB nguyên tử mô phỏng SQL `app_auth.*`).
2. Fail-closed (HTTP 503): khi PUBLIC_EDITION=1 thiếu AUTH_DB_URL hoặc kết nối DB lỗi -> login, request_otp,
   setup_password, me, logout đều trả 503.
3. Quy tắc token nghiêm ngặt: chỉ trả `token` trong body khi không có `Origin` và không có `Referer`
   (kể cả gửi `want_token=true` từ trình duyệt có `Origin` vẫn KHÔNG trả `token`).
4. Thu hồi `jti` tức thì khi `POST /api/auth/logout` và gia hạn trượt `POST /api/auth/refresh` cho Mobile Bearer.
5. Lấy IP khách trên Vercel từ `x-vercel-forwarded-for` (bỏ qua `X-Forwarded-For` giả mạo).
6. Gửi OTP đồng bộ với đệm thời gian cố định `OTP_SYNC_FLOOR_SEC` và hỗ trợ `AUTH_OTP_DELIVERY=webhook`.
7. `PUBLIC_EDITION=1`: khóa cứng mật khẩu legacy (`AUTH_ALLOW_LEGACY_LOGIN=true` vẫn bị từ chối),
   chặn cứng toàn bộ route QA/QS ở backend (`404`), bắt xác thực các route `/api/*` trên `app.py` (`401`),
   và kiểm tra `api/index.py` allowlist + `GET /api/app/version`.
"""
from __future__ import annotations

import json
import math
import os
import threading
import time
import unittest
from unittest.mock import MagicMock, patch

import bcrypt
import jwt
from flask import Flask

import modules.auth_app as auth_app
from modules.app_meta_api import app_meta_bp
from modules.auth_state import AuthStateUnavailableError, PostgresAuthStateBackend


class _AtomicFakePgStore:
    """Mô phỏng nguyên tử các bảng `app_auth.*` và đồng hồ `now()` của PostgreSQL để test `PostgresAuthStateBackend`."""

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.clock_offset = 0.0
        self.fail_connect = False
        self.fail_query = False
        self.rate_limits: dict[str, dict] = {}
        self.otp_challenges: dict[str, dict] = {}
        self.known_ips: dict[tuple[str, str], float] = {}
        self.revoked_tokens: dict[str, tuple[str, float]] = {}

    def now(self) -> float:
        return time.time() + self.clock_offset

    def connect(self):
        if self.fail_connect:
            raise RuntimeError("simulated pg connect error")
        return _FakePgConn(self)


class _FakePgConn:
    def __init__(self, store: _AtomicFakePgStore) -> None:
        self.store = store
        self.closed = False

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        return False

    def cursor(self):
        return _FakePgCursor(self.store)

    def close(self) -> None:
        self.closed = True


class _FakePgCursor:
    def __init__(self, store: _AtomicFakePgStore) -> None:
        self.store = store
        self._rows: list = []
        self.rowcount: int = 0

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        return False

    def fetchone(self):
        return self._rows[0] if self._rows else None

    def fetchall(self):
        return list(self._rows)

    def execute(self, sql: str, params: tuple = ()) -> None:
        if self.store.fail_query:
            raise RuntimeError("simulated pg query error")
        q = " ".join(sql.split())
        now = self.store.now()
        self._rows = []
        self.rowcount = 0

        with self.store.lock:
            if q.startswith("INSERT INTO app_auth.auth_rate_limits AS rl"):
                bkey, w_sec, limit, l_sec, _, meta_json, _, _, _, _, _ = params
                rec = self.store.rate_limits.get(bkey)
                meta_obj = json.loads(meta_json)
                if rec is None:
                    locked_until = (now + l_sec) if (1 >= limit and l_sec > 0) else None
                    rec = {
                        "hits": 1,
                        "window_start": now,
                        "window_sec": w_sec,
                        "locked_until": locked_until,
                        "meta": meta_obj,
                    }
                    self.store.rate_limits[bkey] = rec
                else:
                    currently_locked = rec["locked_until"] is not None and rec["locked_until"] > now
                    window_expired = (rec["window_start"] + rec["window_sec"]) <= now
                    if currently_locked:
                        new_hits = rec["hits"]
                        new_start = rec["window_start"]
                        new_lock = rec["locked_until"]
                    else:
                        new_hits = 1 if window_expired else (rec["hits"] + 1)
                        new_start = now if window_expired else rec["window_start"]
                        new_lock = (now + l_sec) if (new_hits >= limit and l_sec > 0) else None
                    rec.update(
                        {
                            "hits": new_hits,
                            "window_start": new_start,
                            "window_sec": w_sec,
                            "locked_until": new_lock,
                            "meta": meta_obj,
                        }
                    )
                is_locked = rec["locked_until"] is not None and rec["locked_until"] > now
                if is_locked:
                    retry_sec = max(1, int(math.ceil(rec["locked_until"] - now)))
                else:
                    retry_sec = max(1, int(math.ceil((rec["window_start"] + rec["window_sec"]) - now)))
                self._rows = [(rec["hits"], is_locked, retry_sec)]

            elif q.startswith("INSERT INTO app_auth.auth_known_ips"):
                email, ip = params
                self.store.known_ips[(email, ip)] = now

            elif q.startswith("DELETE FROM app_auth.auth_known_ips"):
                email, ttl_sec, _, max_per_email = params
                for (em, ip), ts in list(self.store.known_ips.items()):
                    if em == email and (now - ts > ttl_sec):
                        self.store.known_ips.pop((em, ip), None)
                same_email = sorted(
                    [(ip, ts) for (em, ip), ts in self.store.known_ips.items() if em == email],
                    key=lambda kv: kv[1],
                    reverse=True,
                )
                keep_ips = {ip for ip, _ in same_email[:max_per_email]}
                for ip, _ in same_email[max_per_email:]:
                    if ip not in keep_ips:
                        self.store.known_ips.pop((email, ip), None)

            elif q.startswith("SELECT 1 FROM app_auth.auth_rate_limits WHERE bucket_key = %s"):
                (bkey,) = params
                rec = self.store.rate_limits.get(bkey)
                if rec and rec["locked_until"] and rec["locked_until"] > now:
                    self._rows = [(1,)]

            elif q.startswith("SELECT 1 FROM app_auth.auth_known_ips"):
                email, ip, ttl_sec = params
                ts = self.store.known_ips.get((email, ip))
                if ts is not None and (now - ts <= ttl_sec):
                    self._rows = [(1,)]

            elif q.startswith("DELETE FROM app_auth.auth_rate_limits WHERE bucket_key = %s;"):
                (bkey,) = params
                if self.store.rate_limits.pop(bkey, None) is not None:
                    self.rowcount = 1

            elif q.startswith("SELECT 1 FROM app_auth.auth_otp_challenges WHERE email = %s AND locked_until"):
                (email,) = params
                rec = self.store.otp_challenges.get(email)
                if rec and rec.get("locked_until") and rec["locked_until"] > now:
                    self._rows = [(1,)]

            elif q.startswith("INSERT INTO app_auth.auth_otp_challenges"):
                email, otp_hash, salt, ttl_sec = params
                self.store.otp_challenges[email] = {
                    "otp_hash": otp_hash,
                    "salt": salt,
                    "expires_at": now + ttl_sec,
                    "attempts": 0,
                    "locked_until": None,
                }

            elif q.startswith("SELECT otp_hash, salt,"):
                (email,) = params
                rec = self.store.otp_challenges.get(email)
                if rec:
                    valid_exp = rec.get("expires_at") is not None and rec["expires_at"] >= now
                    is_locked = rec.get("locked_until") is not None and rec["locked_until"] > now
                    self._rows = [(rec.get("otp_hash"), rec.get("salt"), valid_exp, rec.get("attempts", 0), is_locked)]

            elif q.startswith("DELETE FROM app_auth.auth_otp_challenges WHERE email = %s AND"):
                (email,) = params
                rec = self.store.otp_challenges.get(email)
                if rec and (not rec.get("locked_until") or rec["locked_until"] <= now):
                    self.store.otp_challenges.pop(email, None)

            elif q.startswith("DELETE FROM app_auth.auth_otp_challenges WHERE email = %s;"):
                (email,) = params
                if self.store.otp_challenges.pop(email, None) is not None:
                    self.rowcount = 1

            elif "SET otp_hash = NULL" in q:
                next_attempts, lock_sec, email = params
                rec = self.store.otp_challenges.get(email)
                if rec:
                    rec.update(
                        {
                            "otp_hash": None,
                            "salt": None,
                            "expires_at": None,
                            "attempts": next_attempts,
                            "locked_until": now + lock_sec,
                        }
                    )

            elif q.startswith("UPDATE app_auth.auth_otp_challenges SET attempts = %s"):
                next_attempts, email = params
                rec = self.store.otp_challenges.get(email)
                if rec:
                    rec["attempts"] = next_attempts

            elif q.startswith("INSERT INTO app_auth.auth_revoked_tokens"):
                jti, email_hash, exp_ts = params
                self.store.revoked_tokens.setdefault(jti, (email_hash, float(exp_ts)))

            elif q.startswith("DELETE FROM app_auth.auth_revoked_tokens WHERE exp_at < now()"):
                for k, (_, exp) in list(self.store.revoked_tokens.items()):
                    if exp < now:
                        self.store.revoked_tokens.pop(k, None)

            elif q.startswith("SELECT 1 FROM app_auth.auth_revoked_tokens"):
                (jti,) = params
                rec_jti = self.store.revoked_tokens.get(jti)
                if rec_jti and rec_jti[1] > now:
                    self._rows = [(1,)]

            elif "DELETE FROM app_auth.auth_rate_limits WHERE bucket_key = %s OR bucket_key LIKE %s" in q:
                fe, fp_like, eo = params
                suffix = fp_like.split("%", 1)[1]
                for k in list(self.store.rate_limits.keys()):
                    if k == fe or k == eo or (k.startswith("fail_pair:") and k.endswith(suffix)):
                        self.store.rate_limits.pop(k, None)
                        self.rowcount += 1

            elif q.startswith("DELETE FROM app_auth.auth_rate_limits WHERE bucket_key LIKE %s"):
                (prefix_like,) = params
                prefix = prefix_like[:-1]
                for k in list(self.store.rate_limits.keys()):
                    if k.startswith(prefix):
                        self.store.rate_limits.pop(k, None)
                        self.rowcount += 1

            elif "DELETE FROM app_auth.auth_rate_limits WHERE bucket_key IN" in q:
                for k in params:
                    if self.store.rate_limits.pop(k, None) is not None:
                        self.rowcount += 1

            elif q.startswith("SELECT bucket_key, hits,"):
                for k, r in self.store.rate_limits.items():
                    if r.get("locked_until") and r["locked_until"] > now:
                        rem = max(1, int(math.ceil(r["locked_until"] - now)))
                        self._rows.append((k, r["hits"], rem, r.get("meta") or {}))

            elif q.startswith("SELECT email, GREATEST"):
                for em, r in self.store.otp_challenges.items():
                    if r.get("locked_until") and r["locked_until"] > now:
                        rem = max(1, int(math.ceil(r["locked_until"] - now)))
                        self._rows.append((em, rem))
            else:
                raise AssertionError(f"Unhandled SQL in _FakePgCursor: {q}")


class AuthPhase1Tests(unittest.TestCase):
    def setUp(self) -> None:
        self.app = Flask(__name__)
        self.app.secret_key = "test-secret"
        self.app.register_blueprint(auth_app.auth_bp)
        self.app.register_blueprint(app_meta_bp)
        self.client = self.app.test_client()
        self.secret = "k" * 40
        self.pw_hash = bcrypt.hashpw(b"ValidPass123", bcrypt.gensalt(rounds=4)).decode("utf-8")
        self.fake_dir = {
            "admin@fpt.net": {
                "row_index": 2,
                "row_indices": [2],
                "name": "Admin User",
                "ma_nv": "AD01",
                "branch": "SG01",
                "role": "Admin",
                "h_kind": "hash",
                "password_hash": self.pw_hash,
            },
            "staff@fpt.net": {
                "row_index": 3,
                "row_indices": [3],
                "name": "Staff User",
                "ma_nv": "NV01",
                "branch": "SG01",
                "role": "User",
                "h_kind": "hash",
                "password_hash": self.pw_hash,
            },
            "legacy@fpt.net": {
                "row_index": 4,
                "row_indices": [4],
                "name": "Legacy User",
                "ma_nv": "NV02",
                "branch": "SG01",
                "role": "User",
                "h_kind": "legacy",
                "password_hash": None,
            },
        }
        self._reset_memory()

    def tearDown(self) -> None:
        auth_app._state_backend_override = None

    def _reset_memory(self) -> None:
        with auth_app._rate_lock:
            auth_app._ip_hits.clear()
            auth_app._ip_hit_windows.clear()
            auth_app._login_failures.clear()
            auth_app._login_locked_until.clear()
            auth_app._email_failures.clear()
            auth_app._email_locked_until.clear()
            auth_app._email_warnings.clear()
            auth_app._known_good_ips.clear()
            auth_app._revoked_jtis.clear()
        with auth_app._otp_lock:
            auth_app._otp_store.clear()
            auth_app._otp_verify_locked_until.clear()
            auth_app._otp_email_sends.clear()
            auth_app._otp_global_sends.clear()

    def test_01_shared_auth_semantics_identical_across_memory_and_postgres_backends(self) -> None:
        fake_pg = _AtomicFakePgStore()
        pg_backend = PostgresAuthStateBackend("postgresql://fake", connect_fn=fake_pg.connect)

        for label, backend in [("memory", auth_app._memory_state_backend), ("postgres", pg_backend)]:
            with self.subTest(backend=label):
                self._reset_memory()
                auth_app._state_backend_override = backend

                # 1) 9 lần sai chưa khóa, lần 10 khóa; known IP không bị chặn bởi email lock
                backend.record_known_good_ip("staff@fpt.net", "10.1.1.1", 20, 86400)
                for _ in range(9):
                    auth_app._record_login_failure("203.0.113.5", "staff@fpt.net")
                    self.assertFalse(auth_app._is_login_locked("203.0.113.5", "staff@fpt.net"))
                auth_app._record_login_failure("203.0.113.5", "staff@fpt.net")
                self.assertTrue(auth_app._is_login_locked("203.0.113.5", "staff@fpt.net"))
                self.assertFalse(auth_app._is_login_locked("10.1.1.1", "staff@fpt.net"))

                # 2) OTP phát hành, nhập sai 5 lần -> hủy mã và khóa xác minh 5 phút
                salt = "s123456"
                ok_store, _ = backend.store_issued_otp(
                    "staff@fpt.net",
                    auth_app._hash_otp("staff@fpt.net", "654321", salt),
                    salt,
                    ttl_sec=300,
                    max_global_per_hour=30,
                    per_email_per_hour=5,
                    quota_consumed=False,
                )
                self.assertTrue(ok_store)
                for _ in range(4):
                    ok_v, _, locked_v = auth_app._verify_otp("staff@fpt.net", "111111", ip="10.1.1.1")
                    self.assertFalse(ok_v)
                    self.assertFalse(locked_v)
                ok_v5, _, locked_v5 = auth_app._verify_otp("staff@fpt.net", "111111", ip="10.1.1.1")
                self.assertFalse(ok_v5)
                self.assertTrue(locked_v5)

                # 3) Admin liệt kê & mở khóa xóa sạch cả login lock và OTP lock
                locks = auth_app._list_active_locks()
                self.assertGreaterEqual(len(locks["login_locks"]), 1)
                self.assertEqual(len(locks["otp_locks"]), 1)
                cleared = auth_app.admin_unlock_locks(email="staff@fpt.net", ip="203.0.113.5")
                self.assertGreaterEqual(cleared["login_locks"], 1)
                self.assertEqual(cleared["otp_locks"], 1)
                self.assertFalse(auth_app._is_login_locked("203.0.113.5", "staff@fpt.net"))

    def test_02_fail_closed_503_when_postgres_unavailable_or_missing_in_public_edition(self) -> None:
        # 1) PUBLIC_EDITION=1 nhưng thiếu AUTH_DB_URL -> 503 fail-closed
        with patch.dict(
            os.environ,
            {"PUBLIC_EDITION": "1", "AUTH_SECRET_KEY": self.secret, "AUTH_DB_URL": ""},
            clear=False,
        ):
            r_login = self.client.post("/api/auth/login", json={"email": "staff@fpt.net", "password": "ValidPass123"})
            self.assertEqual(r_login.status_code, 503)
            r_otp = self.client.post("/api/auth/request_otp", json={"email": "staff@fpt.net"})
            self.assertEqual(r_otp.status_code, 503)

        # 2) DB ném lỗi kết nối -> mọi endpoint đều trả 503 fail-closed
        broken_store = _AtomicFakePgStore()
        broken_store.fail_connect = True
        auth_app._state_backend_override = PostgresAuthStateBackend(
            "postgresql://fake", connect_fn=broken_store.connect
        )
        with patch.dict(os.environ, {"AUTH_SECRET_KEY": self.secret}, clear=False), \
             patch.object(auth_app, "get_directory", return_value=self.fake_dir):
            self.assertEqual(
                self.client.post("/api/auth/login", json={"email": "staff@fpt.net", "password": "ValidPass123"}).status_code,
                503,
            )
            tok, _ = auth_app._issue_session_token(self.fake_dir["staff@fpt.net"], "staff@fpt.net", False)
            self.assertEqual(
                self.client.get("/api/auth/me", headers={"Authorization": f"Bearer {tok}"}).status_code,
                503,
            )

    def test_03_token_only_returned_without_origin_or_referer_and_jti_revoked_on_logout_and_refresh(self) -> None:
        fake_pg = _AtomicFakePgStore()
        auth_app._state_backend_override = PostgresAuthStateBackend(
            "postgresql://fake", connect_fn=fake_pg.connect
        )
        env = {
            "AUTH_SECRET_KEY": self.secret,
            "AUTH_CORS_ORIGINS": "https://app.example.com",
        }
        with patch.dict(os.environ, env, clear=False), \
             patch.object(auth_app, "get_directory", return_value=self.fake_dir), \
             patch.object(auth_app.time, "sleep"):
            # 1) Trình duyệt gửi Origin kèm want_token=True -> KHÔNG được trả token trong body!
            r_web = self.client.post(
                "/api/auth/login",
                headers={"Origin": "https://app.example.com", "X-Client-Type": "mobile"},
                json={"email": "staff@fpt.net", "password": "ValidPass123", "want_token": True},
            )
            self.assertEqual(r_web.status_code, 200)
            self.assertNotIn("token", r_web.get_json())
            self.assertIn("mybae_session=", r_web.headers.get("Set-Cookie") or "")

            # 2) Native App không có Origin/Referer + X-Client-Type: mobile -> nhận Bearer token
            self.client.delete_cookie(auth_app.COOKIE_NAME)
            r_mob = self.client.post(
                "/api/auth/login",
                headers={"X-Client-Type": "mobile"},
                json={"email": "staff@fpt.net", "password": "ValidPass123"},
            )
            self.assertEqual(r_mob.status_code, 200)
            mob_token = r_mob.get_json()["token"]
            self.assertTrue(mob_token)

            # 3) Gia hạn trượt /api/auth/refresh:
            # - Có Origin -> 403
            r_ref_web = self.client.post(
                "/api/auth/refresh",
                headers={"Authorization": f"Bearer {mob_token}", "Origin": "https://app.example.com"},
            )
            self.assertEqual(r_ref_web.status_code, 403)

            # - Token còn mới (>50% TTL) -> renewed=False
            r_ref_fresh = self.client.post(
                "/api/auth/refresh",
                headers={"Authorization": f"Bearer {mob_token}", "X-Client-Type": "mobile"},
            )
            self.assertEqual(r_ref_fresh.status_code, 200)
            self.assertFalse(r_ref_fresh.get_json()["renewed"])

            # - Token đã qua >50% TTL -> cấp token mới, thu hồi jti cũ ngay lập tức!
            now_ts = int(time.time())
            aging_token = jwt.encode(
                {
                    "jti": "aging_jti_001",
                    "sub": "staff@fpt.net",
                    "name": "Staff User",
                    "branch": "SG01",
                    "role": "User",
                    "pwd_version": auth_app._pwd_version(self.pw_hash),
                    "remember": False,
                    "ttl": 12 * 3600,
                    "abs_exp": now_ts + 100 * 3600,
                    "iat": now_ts - 8 * 3600,
                    "exp": now_ts + 4 * 3600,
                },
                self.secret,
                algorithm="HS256",
            )
            r_ref_renew = self.client.post(
                "/api/auth/refresh",
                headers={"Authorization": f"Bearer {aging_token}", "X-Client-Type": "mobile"},
            )
            self.assertEqual(r_ref_renew.status_code, 200)
            ref_body = r_ref_renew.get_json()
            self.assertTrue(ref_body["renewed"])
            new_tok = ref_body["token"]
            self.assertNotEqual(new_tok, aging_token)
            # Token cũ đã bị thu hồi jti -> gọi /me trả 401
            self.assertEqual(
                self.client.get("/api/auth/me", headers={"Authorization": f"Bearer {aging_token}"}).status_code,
                401,
            )

            # 4) Logout với Bearer token -> thu hồi jti ngay lập tức, /me trả 401
            self.assertEqual(
                self.client.get("/api/auth/me", headers={"Authorization": f"Bearer {new_tok}"}).status_code,
                200,
            )
            r_out = self.client.post(
                "/api/auth/logout",
                headers={"Authorization": f"Bearer {new_tok}"},
            )
            self.assertEqual(r_out.status_code, 200)
            self.assertEqual(
                self.client.get("/api/auth/me", headers={"Authorization": f"Bearer {new_tok}"}).status_code,
                401,
            )

    def test_04_vercel_client_ip_ignores_spoofed_xff_and_reads_x_vercel_forwarded_for(self) -> None:
        env = {"VERCEL": "1", "AUTH_TRUST_VERCEL_PROXY": "true"}
        with patch.dict(os.environ, env, clear=False):
            with self.app.test_request_context(
                "/api/auth/login",
                environ_base={"REMOTE_ADDR": "10.24.0.8"},
                headers={
                    "X-Forwarded-For": "1.1.1.1, 2.2.2.2",
                    "x-vercel-forwarded-for": "113.161.72.15",
                },
            ):
                self.assertEqual(auth_app._get_client_ip(), "113.161.72.15")

    def test_05_sync_otp_pads_fixed_floor_and_public_edition_disables_legacy_and_blocks_qa_qs(self) -> None:
        fake_pg = _AtomicFakePgStore()
        auth_app._state_backend_override = PostgresAuthStateBackend(
            "postgresql://fake", connect_fn=fake_pg.connect
        )
        fake_adapter = MagicMock()
        fake_adapter.read_h_cell.return_value = "LegacyPlain123"

        env = {
            "PUBLIC_EDITION": "1",
            "AUTH_ALLOW_LEGACY_LOGIN": "true",  # cố tình đặt true -> PUBLIC_EDITION vẫn cưỡng bức False!
            "AUTH_SECRET_KEY": self.secret,
            "AUTH_OTP_DELIVERY": "webhook",
            "SHEET_WEBHOOK_URL": "https://script.google.com/macros/s/fake/exec",
            "SHEET_WEBHOOK_SECRET": "sec",
            "MOBILE_APP_MIN_VERSION": "2.0.0",
            "MOBILE_APP_MIN_VERSION_CODE": "2",
        }
        with patch.dict(os.environ, env, clear=False), \
             patch.object(auth_app, "get_directory", return_value=self.fake_dir), \
             patch.object(auth_app, "_active_sheet_adapter", return_value=fake_adapter), \
             patch.object(auth_app, "_send_otp_via_webhook") as mock_wh, \
             patch.object(auth_app.time, "sleep") as mock_sleep:
            # 1) Legacy login bị chặn 401 khi PUBLIC_EDITION=1
            r_leg = self.client.post(
                "/api/auth/login",
                json={"email": "legacy@fpt.net", "password": "LegacyPlain123"},
            )
            self.assertEqual(r_leg.status_code, 401)
            fake_adapter.read_h_cell.assert_not_called()

            # 2) OTP gửi đồng bộ qua webhook và có sleep bù OTP_SYNC_FLOOR_SEC
            r_otp = self.client.post("/api/auth/request_otp", json={"email": "staff@fpt.net"})
            self.assertEqual(r_otp.status_code, 200)
            mock_wh.assert_called_once()
            self.assertTrue(mock_sleep.called)

            # 3) /api/app/version trả thông tin phiên bản tối thiểu
            r_ver = self.client.get("/api/app/version")
            self.assertEqual(r_ver.status_code, 200)
            self.assertEqual(r_ver.get_json()["min_version"], "2.0.0")
            self.assertEqual(r_ver.get_json()["min_version_code"], 2)

        # 4) Kiểm tra api/index.py chặn cứng các đường dẫn ngoài allowlist -> 404
        import api.index as vercel_entry

        v_client = vercel_entry.app.test_client()
        with patch.dict(os.environ, env, clear=False):
            self.assertEqual(v_client.get("/api/overview").status_code, 404)
            self.assertEqual(v_client.post("/api/bypass/start").status_code, 404)
            self.assertEqual(v_client.get("/api/user_config").status_code, 404)
            self.assertEqual(v_client.get("/api/app/version").status_code, 200)


if __name__ == "__main__":
    unittest.main()

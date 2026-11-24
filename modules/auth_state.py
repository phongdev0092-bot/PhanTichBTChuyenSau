"""
auth_state.py – Lớp lưu trữ trạng thái xác thực (Memory & PostgreSQL nguyên tử).

Nguyên tắc:
- Một giao diện chung `AuthStateBackend` dùng cho cả môi trường cục bộ (Memory) và Vercel (PostgreSQL).
- Trên PostgreSQL (`app_auth.*`): mọi phép đếm tần suất, khóa tạm, cấp/kiểm OTP và thu hồi `jti`
  đều thực hiện bằng câu lệnh SQL nguyên tử (`INSERT ... ON CONFLICT DO UPDATE`) với `now()` của DB.
- Fail-closed: mọi lỗi kết nối/truy vấn PostgreSQL đều ném `AuthStateUnavailableError` để tầng HTTP trả `503`.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import math
import threading
import time
from typing import Any, Callable
from urllib.parse import parse_qs, unquote, urlparse


class AuthStateUnavailableError(RuntimeError):
    """Ném khi kho trạng thái xác thực (PostgreSQL) không sẵn sàng -> tầng HTTP trả 503 (fail-closed)."""


def _email_hash(email: str) -> str:
    return hashlib.sha256((email or "").strip().lower().encode("utf-8")).hexdigest()[:16]


def _parse_pg_dsn(db_url: str) -> dict[str, Any]:
    raw = (db_url or "").strip()
    if not raw:
        raise AuthStateUnavailableError("Thiếu chuỗi kết nối AUTH_DB_URL")
    parsed = urlparse(raw)
    if not parsed.hostname:
        raise AuthStateUnavailableError("AUTH_DB_URL không hợp lệ")
    qs = parse_qs(parsed.query)
    sslmode = (qs.get("sslmode") or ["require"])[0]
    return {
        "host": parsed.hostname,
        "port": parsed.port or 5432,
        "dbname": (parsed.path or "/postgres").lstrip("/") or "postgres",
        "user": unquote(parsed.username or ""),
        "password": unquote(parsed.password or ""),
        "sslmode": sslmode,
    }


class MemoryAuthStateBackend:
    """Backend lưu trong RAM (liên kết trực tiếp các cấu trúc dữ liệu của auth_app để tương thích ngược unit test)."""

    def __init__(
        self,
        *,
        rate_lock: threading.Lock,
        ip_hits: dict[str, list[float]],
        ip_hit_windows: dict[str, float],
        login_failures: dict[str, list[float]],
        login_locked_until: dict[str, float],
        email_failures: dict[str, list[float]],
        email_locked_until: dict[str, float],
        email_warnings: dict[str, dict[str, Any]],
        known_good_ips: dict[str, dict[str, float]],
        otp_lock: threading.Lock,
        otp_store: dict[str, dict[str, Any]],
        otp_verify_locked_until: dict[str, float],
        otp_email_sends: dict[str, list[float]],
        otp_global_sends: list[float],
        revoked_jtis: dict[str, int],
        prune_ip_fn: Callable[[float, bool], None],
    ) -> None:
        self._rate_lock = rate_lock
        self._ip_hits = ip_hits
        self._ip_hit_windows = ip_hit_windows
        self._login_failures = login_failures
        self._login_locked_until = login_locked_until
        self._email_failures = email_failures
        self._email_locked_until = email_locked_until
        self._email_warnings = email_warnings
        self._known_good_ips = known_good_ips
        self._otp_lock = otp_lock
        self._otp_store = otp_store
        self._otp_verify_locked_until = otp_verify_locked_until
        self._otp_email_sends = otp_email_sends
        self._otp_global_sends = otp_global_sends
        self._revoked_jtis = revoked_jtis
        self._prune_ip_fn = prune_ip_fn

    def check_rate_window(
        self, bucket: str, key: str, limit: int, window_sec: float
    ) -> tuple[bool, int]:
        now = time.monotonic()
        full_key = f"{bucket}:{key}"
        with self._rate_lock:
            self._prune_ip_fn(now, False)
            arr = [t for t in self._ip_hits.get(full_key, []) if now - t < window_sec]
            if len(arr) >= limit:
                self._ip_hits[full_key] = arr
                self._ip_hit_windows[full_key] = window_sec
                retry_after = max(1, int(math.ceil(window_sec - (now - arr[0]))))
                return False, retry_after
            arr.append(now)
            self._ip_hits[full_key] = arr
            self._ip_hit_windows[full_key] = window_sec
            return True, 0

    def _is_known_good_ip_locked(self, email: str, ip: str, now: float, ttl_sec: float) -> bool:
        if not email or not ip:
            return False
        ip_map = self._known_good_ips.get(email)
        if not ip_map:
            return False
        expired = [k for k, ts in ip_map.items() if now - ts > ttl_sec]
        for k in expired:
            ip_map.pop(k, None)
        return ip in ip_map

    def record_known_good_ip(
        self, email: str, ip: str, max_per_email: int, ttl_sec: float
    ) -> None:
        if not email or not ip:
            return
        now = time.monotonic()
        with self._rate_lock:
            ip_map = self._known_good_ips.setdefault(email, {})
            expired = [k for k, ts in ip_map.items() if now - ts > ttl_sec]
            for k in expired:
                ip_map.pop(k, None)
            ip_map[ip] = now
            if len(ip_map) > max_per_email:
                oldest = min(ip_map.items(), key=lambda kv: kv[1])[0]
                ip_map.pop(oldest, None)

    def is_login_locked(self, ip: str, email: str, known_ip_ttl_sec: float) -> bool:
        now = time.monotonic()
        key = f"{ip}|{email}"
        with self._rate_lock:
            until = self._login_locked_until.get(key, 0.0)
            if until > now:
                return True
            if until:
                self._login_locked_until.pop(key, None)
                self._login_failures.pop(key, None)

            if email:
                e_until = self._email_locked_until.get(email, 0.0)
                if e_until > now:
                    if self._is_known_good_ip_locked(email, ip, now, known_ip_ttl_sec):
                        return False
                    return True
                if e_until:
                    self._email_locked_until.pop(email, None)
                    self._email_failures.pop(email, None)
                    self._email_warnings.pop(email, None)
            return False

    def record_login_failure(
        self,
        ip: str,
        email: str,
        *,
        login_max_fails: int,
        login_lock_sec: float,
        email_max_fails: int,
        email_window_sec: float,
        email_lock_sec: float,
    ) -> tuple[bool, int]:
        now = time.monotonic()
        key = f"{ip}|{email}"
        should_warn = False
        fail_count = 0
        with self._rate_lock:
            arr = [t for t in self._login_failures.get(key, []) if now - t < login_lock_sec]
            arr.append(now)
            self._login_failures[key] = arr
            if len(arr) >= login_max_fails:
                self._login_locked_until[key] = now + login_lock_sec

            if email:
                e_arr = [t for t in self._email_failures.get(email, []) if now - t < email_window_sec]
                e_arr.append(now)
                self._email_failures[email] = e_arr
                if len(e_arr) >= email_max_fails:
                    prev_warn = self._email_warnings.get(email)
                    self._email_locked_until[email] = now + email_lock_sec
                    self._email_warnings[email] = {
                        "until": now + email_lock_sec,
                        "fail_count": len(e_arr),
                        "last_ip": ip,
                    }
                    fail_count = len(e_arr)
                    if not prev_warn or (len(e_arr) == email_max_fails) or (len(e_arr) % 10 == 0):
                        should_warn = True
        return should_warn, fail_count

    def clear_login_failures(self, ip: str, email: str) -> None:
        key = f"{ip}|{email}"
        with self._rate_lock:
            self._login_failures.pop(key, None)
            self._login_locked_until.pop(key, None)

    def consume_otp_email_quota(self, email: str, per_email_per_hour: int) -> tuple[bool, str]:
        now = time.monotonic()
        with self._otp_lock:
            lock_until = self._otp_verify_locked_until.get(email, 0.0)
            if lock_until > now:
                return False, "locked"
            if lock_until:
                self._otp_verify_locked_until.pop(email, None)
            email_sends = [t for t in self._otp_email_sends.get(email, []) if now - t < 3600.0]
            if len(email_sends) >= per_email_per_hour:
                self._otp_email_sends[email] = email_sends
                return False, "email_limit"
            email_sends.append(now)
            self._otp_email_sends[email] = email_sends
            return True, ""

    def store_issued_otp(
        self,
        email: str,
        otp_hash: str,
        salt: str,
        *,
        ttl_sec: float,
        max_global_per_hour: int,
        per_email_per_hour: int,
        quota_consumed: bool,
    ) -> tuple[bool, str]:
        now = time.monotonic()
        with self._otp_lock:
            if self._otp_verify_locked_until.get(email, 0.0) > now:
                return False, "locked"
            self._otp_global_sends[:] = [t for t in self._otp_global_sends if now - t < 3600.0]
            if len(self._otp_global_sends) >= max_global_per_hour:
                return False, "global_limit"
            if not quota_consumed:
                email_sends = [t for t in self._otp_email_sends.get(email, []) if now - t < 3600.0]
                if len(email_sends) >= per_email_per_hour:
                    self._otp_email_sends[email] = email_sends
                    return False, "email_limit"
                email_sends.append(now)
                self._otp_email_sends[email] = email_sends

            self._otp_store[email] = {
                "hash": otp_hash,
                "salt": salt,
                "expires_at": now + ttl_sec,
                "attempts": 0,
            }
            self._otp_global_sends.append(now)
            return True, ""

    def verify_otp(
        self,
        email: str,
        otp_clean: str,
        hash_fn: Callable[[str, str, str], str],
        *,
        max_attempts: int,
        verify_lock_sec: float,
    ) -> tuple[bool, str, bool, str]:
        """Trả về (ok, error_msg, is_locked, audit_event)."""
        now = time.monotonic()
        lock_minutes = max(1, int(round(verify_lock_sec / 60.0)))
        with self._otp_lock:
            lock_until = self._otp_verify_locked_until.get(email, 0.0)
            if lock_until > now:
                return (
                    False,
                    f"Nhập sai OTP quá nhiều lần. Vui lòng thử lại sau {lock_minutes} phút",
                    True,
                    "otp_verify_blocked_locked",
                )
            if lock_until:
                self._otp_verify_locked_until.pop(email, None)

            if not otp_clean:
                return False, "Mã OTP phải gồm đúng 6 chữ số", False, ""

            rec = self._otp_store.get(email)
            if not rec or rec["expires_at"] < now:
                self._otp_store.pop(email, None)
                return False, "Mã OTP không đúng hoặc đã hết hạn", False, ""

            candidate_hash = hash_fn(email, otp_clean, rec["salt"])
            if hmac.compare_digest(candidate_hash, rec["hash"]):
                self._otp_store.pop(email, None)
                self._otp_verify_locked_until.pop(email, None)
                return True, "", False, ""

            rec["attempts"] += 1
            if rec["attempts"] >= max_attempts:
                self._otp_store.pop(email, None)
                self._otp_verify_locked_until[email] = now + verify_lock_sec
                return (
                    False,
                    f"Nhập sai OTP quá {max_attempts} lần, mã đã bị hủy và tạm khóa xác minh {lock_minutes} phút",
                    True,
                    "otp_verify_locked",
                )
            return False, "Mã OTP không đúng hoặc đã hết hạn", False, ""

    def is_otp_locked(self, email: str, verify_lock_sec: float) -> tuple[bool, str]:
        now = time.monotonic()
        lock_minutes = max(1, int(round(verify_lock_sec / 60.0)))
        with self._otp_lock:
            lock_until = self._otp_verify_locked_until.get(email, 0.0)
            if lock_until > now:
                return True, f"Nhập sai OTP quá nhiều lần. Vui lòng thử lại sau {lock_minutes} phút"
            if lock_until:
                self._otp_verify_locked_until.pop(email, None)
            return False, ""

    def revoke_jti(self, jti: str, email: str, exp_ts: int) -> None:
        if not jti:
            return
        now_ts = int(time.time())
        with self._rate_lock:
            expired = [k for k, exp in self._revoked_jtis.items() if exp <= now_ts]
            for k in expired:
                self._revoked_jtis.pop(k, None)
            if exp_ts > now_ts:
                self._revoked_jtis[jti] = int(exp_ts)

    def is_jti_revoked(self, jti: str) -> bool:
        if not jti:
            return False
        now_ts = int(time.time())
        with self._rate_lock:
            exp = self._revoked_jtis.get(jti)
            if exp is None:
                return False
            if exp <= now_ts:
                self._revoked_jtis.pop(jti, None)
                return False
            return True

    def admin_unlock_locks(self, norm_email: str, clean_ip: str) -> dict[str, int]:
        cleared_login = 0
        cleared_otp = 0
        cleared_ip_hits = 0
        with self._rate_lock:
            if norm_email:
                for k in list(self._login_locked_until.keys()):
                    if k.endswith(f"|{norm_email}"):
                        self._login_locked_until.pop(k, None)
                        cleared_login += 1
                for k in list(self._login_failures.keys()):
                    if k.endswith(f"|{norm_email}"):
                        self._login_failures.pop(k, None)
                if self._email_locked_until.pop(norm_email, None) is not None:
                    cleared_login += 1
                self._email_failures.pop(norm_email, None)
                self._email_warnings.pop(norm_email, None)

            if clean_ip:
                prefix = f"{clean_ip}|"
                for k in list(self._login_locked_until.keys()):
                    if k.startswith(prefix):
                        self._login_locked_until.pop(k, None)
                        cleared_login += 1
                for k in list(self._login_failures.keys()):
                    if k.startswith(prefix):
                        self._login_failures.pop(k, None)
                for bucket in ("login_ip", "request_otp_ip", "check_email", "setup_ip"):
                    fk = f"{bucket}:{clean_ip}"
                    if self._ip_hits.pop(fk, None) is not None:
                        cleared_ip_hits += 1
                    self._ip_hit_windows.pop(fk, None)

        if norm_email:
            with self._otp_lock:
                if self._otp_verify_locked_until.pop(norm_email, None) is not None:
                    cleared_otp += 1
                self._otp_email_sends.pop(norm_email, None)
                self._otp_store.pop(norm_email, None)

        return {
            "login_locks": cleared_login,
            "otp_locks": cleared_otp,
            "ip_buckets": cleared_ip_hits,
        }

    def list_active_locks(self) -> dict[str, list[dict[str, Any]]]:
        now = time.monotonic()
        login_locks: list[dict[str, Any]] = []
        email_locks: list[dict[str, Any]] = []
        email_warnings: list[dict[str, Any]] = []
        otp_locks: list[dict[str, Any]] = []

        with self._rate_lock:
            for k, until in list(self._login_locked_until.items()):
                if until > now:
                    ip_part, _, mail_part = k.partition("|")
                    login_locks.append(
                        {
                            "ip": ip_part,
                            "email": mail_part,
                            "remaining_sec": max(1, int(math.ceil(until - now))),
                        }
                    )
                else:
                    self._login_locked_until.pop(k, None)
                    self._login_failures.pop(k, None)
            for mail, until in list(self._email_locked_until.items()):
                if until > now:
                    warn = self._email_warnings.get(mail) or {}
                    entry = {
                        "email": mail,
                        "remaining_sec": max(1, int(math.ceil(until - now))),
                        "fail_count": int(
                            warn.get("fail_count") or len(self._email_failures.get(mail, []))
                        ),
                        "last_ip": str(warn.get("last_ip") or ""),
                        "known_ip_exempt": True,
                    }
                    email_locks.append(entry)
                    email_warnings.append(entry)
                else:
                    self._email_locked_until.pop(mail, None)
                    self._email_failures.pop(mail, None)
                    self._email_warnings.pop(mail, None)

        with self._otp_lock:
            for mail, until in list(self._otp_verify_locked_until.items()):
                if until > now:
                    otp_locks.append(
                        {
                            "email": mail,
                            "remaining_sec": max(1, int(math.ceil(until - now))),
                        }
                    )
                else:
                    self._otp_verify_locked_until.pop(mail, None)

        return {
            "login_locks": login_locks,
            "email_locks": email_locks,
            "email_warnings": email_warnings,
            "otp_locks": otp_locks,
        }


class PostgresAuthStateBackend:
    """Backend lưu trạng thái nguyên tử trên PostgreSQL (`app_auth.*`) cho môi trường Serverless Vercel.
    - Mở kết nối ngắn (Pooler :6543), đóng ngay trong `finally`.
    - Mọi truy vấn lỗi đều ném `AuthStateUnavailableError` (fail-closed -> HTTP 503).
    """

    def __init__(self, db_url: str, connect_fn: Callable[[], Any] | None = None) -> None:
        self.db_url = db_url
        self._connect_fn = connect_fn
        self._dsn = _parse_pg_dsn(db_url) if connect_fn is None else {}

    def _connect(self):
        try:
            if self._connect_fn is not None:
                return self._connect_fn()
            import psycopg2

            return psycopg2.connect(
                host=self._dsn["host"],
                port=self._dsn["port"],
                dbname=self._dsn["dbname"],
                user=self._dsn["user"],
                password=self._dsn["password"],
                sslmode=self._dsn["sslmode"],
                connect_timeout=5,
                options="-c statement_timeout=8000",
            )
        except AuthStateUnavailableError:
            raise
        except Exception as exc:
            raise AuthStateUnavailableError("Không thể kết nối cơ sở dữ liệu xác thực") from exc

    def _consume_bucket_sql(
        self,
        cur: Any,
        bucket_key: str,
        limit: int,
        window_sec: int,
        lock_sec: int = 0,
        meta: dict[str, Any] | None = None,
    ) -> tuple[bool, int, int, bool]:
        """Thực thi `INSERT ... ON CONFLICT DO UPDATE` nguyên tử bằng `now()` của PostgreSQL.
        Trả về `(allowed, hits, retry_after_sec, is_locked)`.
        """
        w_sec = max(1, int(window_sec))
        l_sec = max(0, int(lock_sec))
        meta_json = json.dumps(meta or {})
        cur.execute(
            """
            INSERT INTO app_auth.auth_rate_limits AS rl (
                bucket_key, hits, window_start, window_sec, locked_until, meta, updated_at
            )
            VALUES (
                %s,
                1,
                now(),
                %s,
                CASE WHEN 1 >= %s AND %s > 0
                     THEN now() + make_interval(secs => %s)
                     ELSE NULL
                END,
                %s::jsonb,
                now()
            )
            ON CONFLICT (bucket_key) DO UPDATE
            SET
                hits = CASE
                    WHEN rl.locked_until IS NOT NULL AND rl.locked_until > now() THEN rl.hits
                    WHEN rl.window_start + make_interval(secs => rl.window_sec) <= now() THEN 1
                    ELSE rl.hits + 1
                END,
                window_start = CASE
                    WHEN rl.locked_until IS NOT NULL AND rl.locked_until > now() THEN rl.window_start
                    WHEN rl.window_start + make_interval(secs => rl.window_sec) <= now() THEN now()
                    ELSE rl.window_start
                END,
                window_sec = %s,
                locked_until = CASE
                    WHEN rl.locked_until IS NOT NULL AND rl.locked_until > now() THEN rl.locked_until
                    WHEN (
                        CASE
                            WHEN rl.window_start + make_interval(secs => rl.window_sec) <= now() THEN 1
                            ELSE rl.hits + 1
                        END
                    ) >= %s AND %s > 0
                        THEN now() + make_interval(secs => %s)
                    ELSE NULL
                END,
                meta = %s::jsonb,
                updated_at = now()
            RETURNING
                rl.hits,
                (rl.locked_until IS NOT NULL AND rl.locked_until > now()) AS is_locked,
                CASE
                    WHEN rl.locked_until IS NOT NULL AND rl.locked_until > now()
                        THEN GREATEST(1, CEIL(EXTRACT(EPOCH FROM (rl.locked_until - now())))::int)
                    ELSE GREATEST(1, CEIL(EXTRACT(EPOCH FROM ((rl.window_start + make_interval(secs => rl.window_sec)) - now())))::int)
                END AS retry_after_sec;
            """,
            (
                bucket_key,
                w_sec,
                limit,
                l_sec,
                l_sec,
                meta_json,
                w_sec,
                limit,
                l_sec,
                l_sec,
                meta_json,
            ),
        )
        hits, is_locked, retry_sec = cur.fetchone()
        if is_locked:
            return False, int(hits), int(retry_sec), True
        if int(hits) > limit:
            return False, int(hits), int(retry_sec), False
        return True, int(hits), 0, False

    def check_rate_window(
        self, bucket: str, key: str, limit: int, window_sec: float
    ) -> tuple[bool, int]:
        conn = self._connect()
        try:
            with conn:
                with conn.cursor() as cur:
                    allowed, _, retry_sec, _ = self._consume_bucket_sql(
                        cur, f"{bucket}:{key}", int(limit), int(window_sec), lock_sec=0
                    )
                    return allowed, retry_sec
        except AuthStateUnavailableError:
            raise
        except Exception as exc:
            raise AuthStateUnavailableError("Lỗi kiểm tra giới hạn tần suất trên DB") from exc
        finally:
            conn.close()

    def record_known_good_ip(
        self, email: str, ip: str, max_per_email: int, ttl_sec: float
    ) -> None:
        if not email or not ip:
            return
        conn = self._connect()
        try:
            with conn:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        INSERT INTO app_auth.auth_known_ips (email, ip, last_ok_at)
                        VALUES (%s, %s, now())
                        ON CONFLICT (email, ip) DO UPDATE SET last_ok_at = now();
                        """,
                        (email, ip),
                    )
                    cur.execute(
                        """
                        DELETE FROM app_auth.auth_known_ips
                        WHERE email = %s
                          AND (
                            last_ok_at < now() - make_interval(secs => %s)
                            OR ip NOT IN (
                                SELECT ip FROM app_auth.auth_known_ips
                                WHERE email = %s
                                ORDER BY last_ok_at DESC
                                LIMIT %s
                            )
                          );
                        """,
                        (email, int(ttl_sec), email, int(max_per_email)),
                    )
        except AuthStateUnavailableError:
            raise
        except Exception as exc:
            raise AuthStateUnavailableError("Lỗi ghi nhận IP tin cậy trên DB") from exc
        finally:
            conn.close()

    def is_login_locked(self, ip: str, email: str, known_ip_ttl_sec: float) -> bool:
        conn = self._connect()
        try:
            with conn:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        SELECT 1 FROM app_auth.auth_rate_limits
                        WHERE bucket_key = %s AND locked_until IS NOT NULL AND locked_until > now();
                        """,
                        (f"fail_pair:{ip}|{email}",),
                    )
                    if cur.fetchone():
                        return True
                    if email:
                        cur.execute(
                            """
                            SELECT 1 FROM app_auth.auth_rate_limits
                            WHERE bucket_key = %s AND locked_until IS NOT NULL AND locked_until > now();
                            """,
                            (f"fail_email:{email}",),
                        )
                        if cur.fetchone():
                            cur.execute(
                                """
                                SELECT 1 FROM app_auth.auth_known_ips
                                WHERE email = %s AND ip = %s
                                  AND last_ok_at >= now() - make_interval(secs => %s);
                                """,
                                (email, ip, int(known_ip_ttl_sec)),
                            )
                            if cur.fetchone():
                                return False
                            return True
                    return False
        except AuthStateUnavailableError:
            raise
        except Exception as exc:
            raise AuthStateUnavailableError("Lỗi kiểm tra khóa đăng nhập trên DB") from exc
        finally:
            conn.close()

    def record_login_failure(
        self,
        ip: str,
        email: str,
        *,
        login_max_fails: int,
        login_lock_sec: float,
        email_max_fails: int,
        email_window_sec: float,
        email_lock_sec: float,
    ) -> tuple[bool, int]:
        conn = self._connect()
        try:
            with conn:
                with conn.cursor() as cur:
                    self._consume_bucket_sql(
                        cur,
                        f"fail_pair:{ip}|{email}",
                        int(login_max_fails),
                        int(login_lock_sec),
                        lock_sec=int(login_lock_sec),
                        meta={"ip": ip, "email": email},
                    )
                    should_warn = False
                    fail_count = 0
                    if email:
                        _, hits, _, is_locked = self._consume_bucket_sql(
                            cur,
                            f"fail_email:{email}",
                            int(email_max_fails),
                            int(email_window_sec),
                            lock_sec=int(email_lock_sec),
                            meta={"last_ip": ip, "email": email},
                        )
                        if is_locked and hits >= int(email_max_fails):
                            fail_count = hits
                            if hits == int(email_max_fails) or hits % 10 == 0:
                                should_warn = True
                    return should_warn, fail_count
        except AuthStateUnavailableError:
            raise
        except Exception as exc:
            raise AuthStateUnavailableError("Lỗi ghi nhận đăng nhập sai trên DB") from exc
        finally:
            conn.close()

    def clear_login_failures(self, ip: str, email: str) -> None:
        conn = self._connect()
        try:
            with conn:
                with conn.cursor() as cur:
                    cur.execute(
                        "DELETE FROM app_auth.auth_rate_limits WHERE bucket_key = %s;",
                        (f"fail_pair:{ip}|{email}",),
                    )
        except AuthStateUnavailableError:
            raise
        except Exception as exc:
            raise AuthStateUnavailableError("Lỗi xóa bộ đếm sai trên DB") from exc
        finally:
            conn.close()

    def is_otp_locked(self, email: str, verify_lock_sec: float) -> tuple[bool, str]:
        lock_minutes = max(1, int(round(verify_lock_sec / 60.0)))
        conn = self._connect()
        try:
            with conn:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        SELECT 1 FROM app_auth.auth_otp_challenges
                        WHERE email = %s AND locked_until IS NOT NULL AND locked_until > now();
                        """,
                        (email,),
                    )
                    if cur.fetchone():
                        return True, f"Nhập sai OTP quá nhiều lần. Vui lòng thử lại sau {lock_minutes} phút"
                    return False, ""
        except AuthStateUnavailableError:
            raise
        except Exception as exc:
            raise AuthStateUnavailableError("Lỗi kiểm tra khóa OTP trên DB") from exc
        finally:
            conn.close()

    def consume_otp_email_quota(self, email: str, per_email_per_hour: int) -> tuple[bool, str]:
        conn = self._connect()
        try:
            with conn:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        SELECT 1 FROM app_auth.auth_otp_challenges
                        WHERE email = %s AND locked_until IS NOT NULL AND locked_until > now();
                        """,
                        (email,),
                    )
                    if cur.fetchone():
                        return False, "locked"
                    allowed, _, _, _ = self._consume_bucket_sql(
                        cur, f"email:otp_send:{email}", int(per_email_per_hour), 3600, lock_sec=0
                    )
                    if not allowed:
                        return False, "email_limit"
                    return True, ""
        except AuthStateUnavailableError:
            raise
        except Exception as exc:
            raise AuthStateUnavailableError("Lỗi kiểm tra hạn mức OTP trên DB") from exc
        finally:
            conn.close()

    def store_issued_otp(
        self,
        email: str,
        otp_hash: str,
        salt: str,
        *,
        ttl_sec: float,
        max_global_per_hour: int,
        per_email_per_hour: int,
        quota_consumed: bool,
    ) -> tuple[bool, str]:
        conn = self._connect()
        try:
            with conn:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        SELECT 1 FROM app_auth.auth_otp_challenges
                        WHERE email = %s AND locked_until IS NOT NULL AND locked_until > now();
                        """,
                        (email,),
                    )
                    if cur.fetchone():
                        return False, "locked"

                    ok_global, _, _, _ = self._consume_bucket_sql(
                        cur, "global:otp_send", int(max_global_per_hour), 3600, lock_sec=0
                    )
                    if not ok_global:
                        return False, "global_limit"

                    if not quota_consumed:
                        ok_em, _, _, _ = self._consume_bucket_sql(
                            cur, f"email:otp_send:{email}", int(per_email_per_hour), 3600, lock_sec=0
                        )
                        if not ok_em:
                            return False, "email_limit"

                    cur.execute(
                        """
                        INSERT INTO app_auth.auth_otp_challenges (
                            email, otp_hash, salt, expires_at, attempts, locked_until, updated_at
                        )
                        VALUES (%s, %s, %s, now() + make_interval(secs => %s), 0, NULL, now())
                        ON CONFLICT (email) DO UPDATE
                        SET otp_hash = EXCLUDED.otp_hash,
                            salt = EXCLUDED.salt,
                            expires_at = EXCLUDED.expires_at,
                            attempts = 0,
                            locked_until = NULL,
                            updated_at = now();
                        """,
                        (email, otp_hash, salt, int(ttl_sec)),
                    )
                    return True, ""
        except AuthStateUnavailableError:
            raise
        except Exception as exc:
            raise AuthStateUnavailableError("Lỗi lưu mã OTP trên DB") from exc
        finally:
            conn.close()

    def verify_otp(
        self,
        email: str,
        otp_clean: str,
        hash_fn: Callable[[str, str, str], str],
        *,
        max_attempts: int,
        verify_lock_sec: float,
    ) -> tuple[bool, str, bool, str]:
        lock_minutes = max(1, int(round(verify_lock_sec / 60.0)))
        conn = self._connect()
        try:
            with conn:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        SELECT otp_hash, salt,
                               (expires_at IS NOT NULL AND expires_at >= now()) AS valid_exp,
                               attempts,
                               (locked_until IS NOT NULL AND locked_until > now()) AS is_locked
                        FROM app_auth.auth_otp_challenges
                        WHERE email = %s
                        FOR UPDATE;
                        """,
                        (email,),
                    )
                    row = cur.fetchone()
                    if row and row[4]:
                        return (
                            False,
                            f"Nhập sai OTP quá nhiều lần. Vui lòng thử lại sau {lock_minutes} phút",
                            True,
                            "otp_verify_blocked_locked",
                        )
                    if not otp_clean:
                        return False, "Mã OTP phải gồm đúng 6 chữ số", False, ""
                    if not row or not row[0] or not row[1] or not row[2]:
                        cur.execute(
                            "DELETE FROM app_auth.auth_otp_challenges WHERE email = %s AND (locked_until IS NULL OR locked_until <= now());",
                            (email,),
                        )
                        return False, "Mã OTP không đúng hoặc đã hết hạn", False, ""

                    stored_hash, salt, _, cur_attempts, _ = row
                    candidate_hash = hash_fn(email, otp_clean, salt)
                    if hmac.compare_digest(candidate_hash, stored_hash):
                        cur.execute("DELETE FROM app_auth.auth_otp_challenges WHERE email = %s;", (email,))
                        return True, "", False, ""

                    next_attempts = int(cur_attempts) + 1
                    if next_attempts >= int(max_attempts):
                        cur.execute(
                            """
                            UPDATE app_auth.auth_otp_challenges
                            SET otp_hash = NULL,
                                salt = NULL,
                                expires_at = NULL,
                                attempts = %s,
                                locked_until = now() + make_interval(secs => %s),
                                updated_at = now()
                            WHERE email = %s;
                            """,
                            (next_attempts, int(verify_lock_sec), email),
                        )
                        return (
                            False,
                            f"Nhập sai OTP quá {max_attempts} lần, mã đã bị hủy và tạm khóa xác minh {lock_minutes} phút",
                            True,
                            "otp_verify_locked",
                        )

                    cur.execute(
                        """
                        UPDATE app_auth.auth_otp_challenges
                        SET attempts = %s, updated_at = now()
                        WHERE email = %s;
                        """,
                        (next_attempts, email),
                    )
                    return False, "Mã OTP không đúng hoặc đã hết hạn", False, ""
        except AuthStateUnavailableError:
            raise
        except Exception as exc:
            raise AuthStateUnavailableError("Lỗi xác minh OTP trên DB") from exc
        finally:
            conn.close()

    def revoke_jti(self, jti: str, email: str, exp_ts: int) -> None:
        if not jti or exp_ts <= 0:
            return
        conn = self._connect()
        try:
            with conn:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        INSERT INTO app_auth.auth_revoked_tokens (jti, email_hash, exp_at, revoked_at)
                        VALUES (%s, %s, to_timestamp(%s), now())
                        ON CONFLICT (jti) DO NOTHING;
                        """,
                        (jti, _email_hash(email), int(exp_ts)),
                    )
                    cur.execute("DELETE FROM app_auth.auth_revoked_tokens WHERE exp_at < now();")
        except AuthStateUnavailableError:
            raise
        except Exception as exc:
            raise AuthStateUnavailableError("Lỗi thu hồi phiên trên DB") from exc
        finally:
            conn.close()

    def is_jti_revoked(self, jti: str) -> bool:
        if not jti:
            return False
        conn = self._connect()
        try:
            with conn:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        SELECT 1 FROM app_auth.auth_revoked_tokens
                        WHERE jti = %s AND exp_at > now();
                        """,
                        (jti,),
                    )
                    return cur.fetchone() is not None
        except AuthStateUnavailableError:
            raise
        except Exception as exc:
            raise AuthStateUnavailableError("Lỗi kiểm tra thu hồi phiên trên DB") from exc
        finally:
            conn.close()

    def admin_unlock_locks(self, norm_email: str, clean_ip: str) -> dict[str, int]:
        cleared_login = 0
        cleared_otp = 0
        cleared_ip_hits = 0
        conn = self._connect()
        try:
            with conn:
                with conn.cursor() as cur:
                    if norm_email:
                        cur.execute(
                            """
                            DELETE FROM app_auth.auth_rate_limits
                            WHERE bucket_key = %s
                               OR bucket_key LIKE %s
                               OR bucket_key = %s;
                            """,
                            (f"fail_email:{norm_email}", f"fail_pair:%|{norm_email}", f"email:otp_send:{norm_email}"),
                        )
                        cleared_login += cur.rowcount
                        cur.execute(
                            "DELETE FROM app_auth.auth_otp_challenges WHERE email = %s;",
                            (norm_email,),
                        )
                        cleared_otp += cur.rowcount
                    if clean_ip:
                        cur.execute(
                            "DELETE FROM app_auth.auth_rate_limits WHERE bucket_key LIKE %s;",
                            (f"fail_pair:{clean_ip}|%",),
                        )
                        cleared_login += cur.rowcount
                        cur.execute(
                            """
                            DELETE FROM app_auth.auth_rate_limits
                            WHERE bucket_key IN (%s, %s, %s, %s);
                            """,
                            (
                                f"login_ip:{clean_ip}",
                                f"request_otp_ip:{clean_ip}",
                                f"check_email:{clean_ip}",
                                f"setup_ip:{clean_ip}",
                            ),
                        )
                        cleared_ip_hits += cur.rowcount
            return {
                "login_locks": cleared_login,
                "otp_locks": cleared_otp,
                "ip_buckets": cleared_ip_hits,
            }
        except AuthStateUnavailableError:
            raise
        except Exception as exc:
            raise AuthStateUnavailableError("Lỗi mở khóa Admin trên DB") from exc
        finally:
            conn.close()

    def list_active_locks(self) -> dict[str, list[dict[str, Any]]]:
        login_locks: list[dict[str, Any]] = []
        email_locks: list[dict[str, Any]] = []
        email_warnings: list[dict[str, Any]] = []
        otp_locks: list[dict[str, Any]] = []
        conn = self._connect()
        try:
            with conn:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        SELECT bucket_key, hits,
                               GREATEST(1, CEIL(EXTRACT(EPOCH FROM (locked_until - now())))::int),
                               meta
                        FROM app_auth.auth_rate_limits
                        WHERE locked_until IS NOT NULL AND locked_until > now();
                        """
                    )
                    for bkey, hits, rem_sec, meta in cur.fetchall():
                        meta_obj = meta if isinstance(meta, dict) else {}
                        if str(bkey).startswith("fail_pair:"):
                            pair = str(bkey)[len("fail_pair:"):]
                            ip_part, _, mail_part = pair.partition("|")
                            login_locks.append(
                                {"ip": ip_part, "email": mail_part, "remaining_sec": int(rem_sec)}
                            )
                        elif str(bkey).startswith("fail_email:"):
                            mail_part = str(bkey)[len("fail_email:"):]
                            entry = {
                                "email": mail_part,
                                "remaining_sec": int(rem_sec),
                                "fail_count": int(hits),
                                "last_ip": str(meta_obj.get("last_ip") or ""),
                                "known_ip_exempt": True,
                            }
                            email_locks.append(entry)
                            email_warnings.append(entry)

                    cur.execute(
                        """
                        SELECT email, GREATEST(1, CEIL(EXTRACT(EPOCH FROM (locked_until - now())))::int)
                        FROM app_auth.auth_otp_challenges
                        WHERE locked_until IS NOT NULL AND locked_until > now();
                        """
                    )
                    for mail, rem_sec in cur.fetchall():
                        otp_locks.append({"email": mail, "remaining_sec": int(rem_sec)})

            return {
                "login_locks": login_locks,
                "email_locks": email_locks,
                "email_warnings": email_warnings,
                "otp_locks": otp_locks,
            }
        except AuthStateUnavailableError:
            raise
        except Exception as exc:
            raise AuthStateUnavailableError("Lỗi truy vấn danh sách khóa trên DB") from exc
        finally:
            conn.close()

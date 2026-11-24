-- =============================================================================
-- docs/auth_postgres_schema.sql
-- Thiết kế lưu trữ trạng thái xác thực (Auth State) nguyên tử trên PostgreSQL
-- TRẠNG THÁI: CHỈ SOẠN THẢO (KHÔNG TỰ ĐỘNG CHẠY)
-- =============================================================================
-- Mục tiêu bảo mật:
-- 1. Tách riêng schema `app_auth` (PostgREST của Supabase mặc định chỉ mở `public`,
--    nên toàn bộ bảng trong `app_auth` KHÔNG lộ qua REST API kể cả khi lộ anon key).
-- 2. Bật thêm RLS + FORCE RLS (không tạo policy cho anon/authenticated) làm lớp khóa thứ 2.
-- 3. Tạo role riêng `nextsu_auth_app` chỉ có quyền đọc/ghi trong `app_auth`,
--    TUYỆT ĐỐI không có quyền truy cập `public.hr`, `public.bt` hay bất kỳ bảng nghiệp vụ nào.
-- 4. Mọi phép đếm / khóa / hết hạn đều dùng `now()` của PostgreSQL và `INSERT ... ON CONFLICT`
--    nguyên tử trong 1 câu lệnh duy nhất (an toàn tuyệt đối khi nhiều serverless instance chạy song song).
-- =============================================================================

BEGIN;

-- 1. Tạo Schema riêng biệt ngoài `public`
CREATE SCHEMA IF NOT EXISTS app_auth;

-- 2. Tạo Role tối thiểu đặc quyền dành riêng cho Auth trên Vercel (`AUTH_DB_URL`)
-- Lưu ý: Thay '<STRONG_RANDOM_PASSWORD_MIN_32_CHARS>' bằng mật khẩu sinh ngẫu nhiên khi chạy thực tế.
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nextsu_auth_app') THEN
        CREATE ROLE nextsu_auth_app WITH
            LOGIN
            NOSUPERUSER
            NOCREATEDB
            NOCREATEROLE
            NOINHERIT
            NOREPLICATION
            PASSWORD '<STRONG_RANDOM_PASSWORD_MIN_32_CHARS>';
    END IF;
END
$$;

-- Giới hạn timeout chống treo kết nối trên Serverless Pooler (cổng 6543)
ALTER ROLE nextsu_auth_app SET statement_timeout = '8s';
ALTER ROLE nextsu_auth_app SET idle_in_transaction_session_timeout = '10s';
ALTER ROLE nextsu_auth_app SET search_path = app_auth;

-- Khóa chặt quyền trên schema `public` đối với `nextsu_auth_app`, `anon`, `authenticated`
REVOKE ALL ON SCHEMA app_auth FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM nextsu_auth_app;
GRANT USAGE ON SCHEMA app_auth TO nextsu_auth_app;

-- =============================================================================
-- 3. Các bảng trạng thái xác thực trong `app_auth`
-- =============================================================================

-- 3.1. Bảng lưu mã OTP & khóa xác minh OTP theo email
CREATE TABLE IF NOT EXISTS app_auth.auth_otp_challenges (
    email           TEXT PRIMARY KEY,
    otp_hash        TEXT,                           -- HMAC/SHA-256(email:otp:salt), NULL nếu đã hủy mã khi khóa
    salt            TEXT,
    expires_at      TIMESTAMPTZ,                    -- Hết hạn sau 300 giây kể từ now()
    attempts        INTEGER NOT NULL DEFAULT 0,     -- Tối đa 5 lần sai -> hủy mã & đặt locked_until
    locked_until    TIMESTAMPTZ,                    -- Khóa xác minh & phát mới OTP trong 300 giây
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_auth_otp_cleanup
    ON app_auth.auth_otp_challenges (expires_at, locked_until);

-- 3.2. Bảng đếm tần suất (Rate Limit) & Khóa tạm đăng nhập / Quota OTP toàn cục
-- Quy ước `bucket_key`:
--   - 'ip:check_email:<ip>'      (60 lượt / 60s)
--   - 'ip:login:<ip>'            (120 lượt / 60s)
--   - 'ip:setup:<ip>'            (60 lượt / 60s)
--   - 'ip:otp_req:<ip>'          (20 lượt / 3600s)
--   - 'email:otp_send:<email>'   (5 lượt / 3600s)
--   - 'global:otp_send'          (OTP_MAX_PER_HOUR, ví dụ 60 lượt / 3600s toàn hệ thống)
--   - 'fail_pair:<ip>|<email>'   (10 lần sai trong 300s -> locked_until = now() + 300s)
--   - 'fail_email:<email>'       (30 lần sai trong 3600s -> locked_until = now() + 300s với IP lạ)
--   - 'cooldown:sheet_refresh'   (1 lượt / 15s toàn hệ thống)
CREATE TABLE IF NOT EXISTS app_auth.auth_rate_limits (
    bucket_key      TEXT PRIMARY KEY,
    hits            INTEGER NOT NULL DEFAULT 0,
    window_start    TIMESTAMPTZ NOT NULL DEFAULT now(),
    window_sec      INTEGER NOT NULL,
    locked_until    TIMESTAMPTZ,
    meta            JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_auth_rate_limits_updated
    ON app_auth.auth_rate_limits (updated_at);

CREATE INDEX IF NOT EXISTS idx_auth_rate_limits_locked
    ON app_auth.auth_rate_limits (locked_until)
    WHERE locked_until IS NOT NULL;

-- 3.3. Bảng ghi nhớ IP đã đăng nhập thành công (miễn trừ khóa toàn email từ IP lạ trong 30 ngày)
CREATE TABLE IF NOT EXISTS app_auth.auth_known_ips (
    email           TEXT NOT NULL,
    ip              TEXT NOT NULL,
    last_ok_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (email, ip)
);

CREATE INDEX IF NOT EXISTS idx_auth_known_ips_last_ok
    ON app_auth.auth_known_ips (last_ok_at);

-- 3.4. Bảng danh sách thu hồi JWT (`jti`) khi Logout / Thu hồi chủ động
CREATE TABLE IF NOT EXISTS app_auth.auth_revoked_tokens (
    jti             TEXT PRIMARY KEY,
    email_hash      TEXT NOT NULL,                  -- SHA-256(email)[:16] phục vụ kiểm toán không lộ PII
    exp_at          TIMESTAMPTZ NOT NULL,           -- Thời điểm hết hạn tự nhiên của JWT
    revoked_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_auth_revoked_tokens_exp
    ON app_auth.auth_revoked_tokens (exp_at);

-- =============================================================================
-- 4. Bật RLS + FORCE RLS & Cấp quyền tối thiểu cho `nextsu_auth_app`
-- =============================================================================

ALTER TABLE app_auth.auth_otp_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_auth.auth_otp_challenges FORCE ROW LEVEL SECURITY;

ALTER TABLE app_auth.auth_rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_auth.auth_rate_limits FORCE ROW LEVEL SECURITY;

ALTER TABLE app_auth.auth_known_ips ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_auth.auth_known_ips FORCE ROW LEVEL SECURITY;

ALTER TABLE app_auth.auth_revoked_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_auth.auth_revoked_tokens FORCE ROW LEVEL SECURITY;

-- Không tạo bất kỳ policy nào cho `anon` hoặc `authenticated` (mặc định DENY ALL).
-- Chỉ tạo policy cho phép duy nhất role `nextsu_auth_app`:
DROP POLICY IF EXISTS p_nextsu_auth_otp ON app_auth.auth_otp_challenges;
CREATE POLICY p_nextsu_auth_otp ON app_auth.auth_otp_challenges
    FOR ALL TO nextsu_auth_app USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS p_nextsu_auth_rate ON app_auth.auth_rate_limits;
CREATE POLICY p_nextsu_auth_rate ON app_auth.auth_rate_limits
    FOR ALL TO nextsu_auth_app USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS p_nextsu_auth_ips ON app_auth.auth_known_ips;
CREATE POLICY p_nextsu_auth_ips ON app_auth.auth_known_ips
    FOR ALL TO nextsu_auth_app USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS p_nextsu_auth_jti ON app_auth.auth_revoked_tokens;
CREATE POLICY p_nextsu_auth_jti ON app_auth.auth_revoked_tokens
    FOR ALL TO nextsu_auth_app USING (true) WITH CHECK (true);

REVOKE ALL ON ALL TABLES IN SCHEMA app_auth FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA app_auth TO nextsu_auth_app;

-- =============================================================================
-- 5. Hàm nguyên tử mẫu & Hàm dọn dữ liệu hết hạn (dùng `now()` của DB)
-- =============================================================================

-- 5.1. Hàm tăng bộ đếm cửa sổ trượt/cố định nguyên tử & tự động khóa khi chạm ngưỡng
CREATE OR REPLACE FUNCTION app_auth.consume_rate_bucket(
    p_bucket_key    TEXT,
    p_limit         INTEGER,
    p_window_sec    INTEGER,
    p_lock_sec      INTEGER DEFAULT 0,
    p_meta          JSONB DEFAULT '{}'::jsonb
)
RETURNS TABLE (
    allowed         BOOLEAN,
    current_hits    INTEGER,
    retry_after_sec INTEGER,
    is_locked       BOOLEAN
)
LANGUAGE plpgsql
SECURITY INVOKER
AS $$
DECLARE
    v_hits          INTEGER;
    v_win_start     TIMESTAMPTZ;
    v_locked_until  TIMESTAMPTZ;
    v_now           TIMESTAMPTZ := now();
BEGIN
    INSERT INTO app_auth.auth_rate_limits AS rl (
        bucket_key, hits, window_start, window_sec, locked_until, meta, updated_at
    )
    VALUES (
        p_bucket_key,
        1,
        v_now,
        p_window_sec,
        CASE WHEN 1 >= p_limit AND p_lock_sec > 0
             THEN v_now + make_interval(secs => p_lock_sec)
             ELSE NULL
        END,
        p_meta,
        v_now
    )
    ON CONFLICT (bucket_key) DO UPDATE
    SET
        -- Nếu đang bị khóa thì giữ nguyên khóa
        hits = CASE
            WHEN rl.locked_until IS NOT NULL AND rl.locked_until > v_now THEN rl.hits
            WHEN rl.window_start + make_interval(secs => rl.window_sec) <= v_now THEN 1
            ELSE rl.hits + 1
        END,
        window_start = CASE
            WHEN rl.locked_until IS NOT NULL AND rl.locked_until > v_now THEN rl.window_start
            WHEN rl.window_start + make_interval(secs => rl.window_sec) <= v_now THEN v_now
            ELSE rl.window_start
        END,
        window_sec = p_window_sec,
        locked_until = CASE
            WHEN rl.locked_until IS NOT NULL AND rl.locked_until > v_now THEN rl.locked_until
            WHEN (
                CASE
                    WHEN rl.window_start + make_interval(secs => rl.window_sec) <= v_now THEN 1
                    ELSE rl.hits + 1
                END
            ) >= p_limit AND p_lock_sec > 0
                THEN v_now + make_interval(secs => p_lock_sec)
            WHEN rl.locked_until IS NOT NULL AND rl.locked_until <= v_now THEN NULL
            ELSE rl.locked_until
        END,
        meta = COALESCE(p_meta, rl.meta),
        updated_at = v_now
    RETURNING rl.hits, rl.window_start, rl.locked_until
    INTO v_hits, v_win_start, v_locked_until;

    IF v_locked_until IS NOT NULL AND v_locked_until > v_now THEN
        RETURN QUERY SELECT
            false,
            v_hits,
            GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_locked_until - v_now)))::INTEGER),
            true;
        RETURN;
    END IF;

    IF v_hits > p_limit THEN
        RETURN QUERY SELECT
            false,
            v_hits,
            GREATEST(1, CEIL(EXTRACT(EPOCH FROM ((v_win_start + make_interval(secs => p_window_sec)) - v_now)))::INTEGER),
            false;
        RETURN;
    END IF;

    RETURN QUERY SELECT true, v_hits, 0, false;
END;
$$;

GRANT EXECUTE ON FUNCTION app_auth.consume_rate_bucket(TEXT, INTEGER, INTEGER, INTEGER, JSONB) TO nextsu_auth_app;

-- 5.2. Hàm dọn dẹp các bản ghi hết hạn (có thể gọi xác suất 1% trên request hoặc pg_cron hàng giờ)
CREATE OR REPLACE FUNCTION app_auth.prune_expired_auth_state()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
AS $$
DECLARE
    v_now       TIMESTAMPTZ := now();
    v_otp       INTEGER;
    v_rate      INTEGER;
    v_ips       INTEGER;
    v_jti       INTEGER;
BEGIN
    DELETE FROM app_auth.auth_otp_challenges
    WHERE (expires_at IS NULL OR expires_at < v_now - INTERVAL '10 minutes')
      AND (locked_until IS NULL OR locked_until < v_now);
    GET DIAGNOSTICS v_otp = ROW_COUNT;

    DELETE FROM app_auth.auth_rate_limits
    WHERE (locked_until IS NULL OR locked_until < v_now)
      AND (window_start + make_interval(secs => window_sec)) < v_now - INTERVAL '10 minutes';
    GET DIAGNOSTICS v_rate = ROW_COUNT;

    DELETE FROM app_auth.auth_known_ips
    WHERE last_ok_at < v_now - INTERVAL '30 days';
    GET DIAGNOSTICS v_ips = ROW_COUNT;

    DELETE FROM app_auth.auth_revoked_tokens
    WHERE exp_at < v_now;
    GET DIAGNOSTICS v_jti = ROW_COUNT;

    RETURN jsonb_build_object(
        'deleted_otp', v_otp,
        'deleted_rate_limits', v_rate,
        'deleted_known_ips', v_ips,
        'deleted_revoked_jti', v_jti
    );
END;
$$;

GRANT EXECUTE ON FUNCTION app_auth.prune_expired_auth_state() TO nextsu_auth_app;

COMMIT;

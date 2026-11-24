-- =============================================================================
-- docs/enable_rls_public.sql
-- Bật Row Level Security (RLS) & Thu hồi quyền REST công khai trên schema `public`
-- TRẠNG THÁI: CHỈ SOẠN THẢO (KHÔNG TỰ ĐỘNG CHẠY)
-- =============================================================================
-- Bối cảnh khảo sát thực tế:
-- 1. Trên DB chính (`DEFAULT_DB_URL`), toàn bộ 10 bảng trong `public` (ĐẶC BIỆT bảng `public.hr`
--    chứa các cột Password, CMND, Địa_chỉ, Email, Số_điện_thoại, Inside_Account) hiện đang:
--      - `rowsecurity = false` (CHƯA bật RLS)
--      - `pg_policies = 0`
--      - Role `anon` và `authenticated` đang có đủ quyền:
--        SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER!
--    => Bất kỳ ai có Supabase publishable/anon key đều đọc/sửa/xóa được qua `/rest/v1/hr`!
-- 2. Trên DB đơn vị phụ (`OTHER_UNIT_POOLER_URL`), bảng `public.bt_sg8` cũng đang `rowsecurity = false`
--    và cấp full quyền cho `anon` / `authenticated`.
-- 3. Các backend Python (`MYBAE AUTO`, `Tool KPI`) kết nối trực tiếp qua PostgreSQL driver (`psycopg2` /
--    `sqlalchemy`) bằng tài khoản owner (`postgres.*`) vốn có `BYPASSRLS`, nên việc bật RLS + thu hồi
--    quyền `anon`/`authenticated` KHÔNG làm hỏng các truy vấn SQL trực tiếp của backend, mà khóa hoàn toàn
--    đường truy cập trái phép qua PostgREST (`/rest/v1/*`)!
--
-- LƯU Ý TRƯỚC KHI CHẠY TRÊN PROJECT SUPABASE THỨ 3 (`ton_bao_tri`):
-- - Trong `modules/supabase_db.py`, riêng bảng `ton_bao_tri` đang gọi qua REST `/rest/v1/ton_bao_tri`
--   kèm `SUPABASE_KEY` (`sb_publishable_...` = role `anon`). Nếu chạy lệnh khóa `anon` cho `ton_bao_tri`
--   thì trước đó cần chuyển `ton_bao_tri` sang kết nối `psycopg2` trực tiếp hoặc dùng `service_role` ở local.
-- =============================================================================

-- =============================================================================
-- PHẦN A — CHẠY TRÊN DATABASE CHÍNH (`DEFAULT_DB_URL` — nơi chứa `public.hr`, `public.bt`, ...)
-- =============================================================================
BEGIN;

-- 1. Khẩn cấp nhất: Khóa bảng nhân sự `public.hr`
ALTER TABLE IF EXISTS public.hr ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.hr FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.hr FROM PUBLIC, anon, authenticated;

-- 2. Bật RLS & Thu hồi quyền REST công khai cho toàn bộ 9 bảng còn lại trong `public`
DO $$
DECLARE
    tbl TEXT;
    target_tables TEXT[] := ARRAY[
        '_system_flags',
        'auto_import_locks',
        'auto_import_logs',
        'bt',
        'cll30n',
        'loading_slides',
        'tk',
        'ton_bt',
        'ton_tk'
    ];
BEGIN
    FOREACH tbl IN ARRAY target_tables LOOP
        IF EXISTS (
            SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = tbl
        ) THEN
            EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', tbl);
            EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated;', tbl);
        END IF;
    END LOOP;
END
$$;

-- 3. Ngăn các bảng tạo mới trong tương lai ở schema `public` tự động cấp quyền cho `anon` / `authenticated`
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM PUBLIC, anon, authenticated;

COMMIT;

-- =============================================================================
-- PHẦN B — CHẠY TRÊN DATABASE ĐƠN VỊ PHỤ (`OTHER_UNIT_POOLER_URL` — nơi chứa `public.bt_*`)
-- =============================================================================
BEGIN;

DO $$
DECLARE
    r RECORD;
BEGIN
    -- Tự động bật RLS & thu hồi quyền anon/authenticated cho `bt_sg8` và mọi bảng `bt_*` động
    FOR r IN
        SELECT tablename
        FROM pg_tables
        WHERE schemaname = 'public'
          AND (tablename = 'bt_sg8' OR tablename LIKE 'bt\_%' ESCAPE '\')
    LOOP
        EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', r.tablename);
        EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated;', r.tablename);
    END LOOP;
END
$$;

ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated;

COMMIT;

-- =============================================================================
-- PHẦN C — TRUY VẤN KIỂM CHỨNG SAU KHI CHẠY (Chỉ đọc metadata)
-- =============================================================================
-- Kết quả kỳ vọng: tất cả bảng có `rowsecurity = true` và `anon_grants IS NULL`.
SELECT
    t.tablename,
    t.rowsecurity,
    (
        SELECT string_agg(grantee || ':' || privilege_type, ', ')
        FROM information_schema.role_table_grants g
        WHERE g.table_schema = 'public'
          AND g.table_name = t.tablename
          AND g.grantee IN ('anon', 'authenticated')
    ) AS rest_role_grants
FROM pg_tables t
WHERE t.schemaname = 'public'
ORDER BY t.tablename;

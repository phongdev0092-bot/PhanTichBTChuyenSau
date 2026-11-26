-- =============================================================================
-- docs/supabase_ton_tk.sql
-- Tạo bảng `public.ton_tk` (DATA Trước Triển Khai) trên project Supabase MYBAE AUTO
-- (cùng project với bảng `public.ton_bao_tri`).
--
-- Cách chạy:
--   1. Mở Supabase Dashboard của project MYBAE AUTO (zqkithrewcorqyckfdrr).
--   2. Vào SQL Editor -> New query -> dán toàn bộ nội dung bên dưới -> bấm Run.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.ton_tk (
    id BIGSERIAL PRIMARY KEY,
    so_hd TEXT,
    nhan_vien TEXT,
    tg_hoan_tat TEXT,
    ngay TEXT,
    data JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ton_tk_so_hd ON public.ton_tk (so_hd);
CREATE INDEX IF NOT EXISTS idx_ton_tk_created_at ON public.ton_tk (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ton_tk_chi_nhanh_lower ON public.ton_tk ((data->>'chi_nhanh'));
CREATE INDEX IF NOT EXISTS idx_ton_tk_chi_nhanh_vn ON public.ton_tk ((data->>'Chi nhánh'));

-- Cấp quyền & tắt RLS để đồng bộ với bảng `public.ton_bao_tri` đang dùng qua Supabase REST API.
-- (Nếu dự án của bạn bật RLS bằng event trigger, câu lệnh DISABLE bên dưới sẽ mở quyền đọc/ghi/xóa;
--  hoặc nếu muốn giữ RLS bật, thay bằng CREATE POLICY FOR ALL TO anon, authenticated USING (true) WITH CHECK (true).)
ALTER TABLE public.ton_tk DISABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.ton_tk TO anon, authenticated, service_role;
GRANT USAGE, SELECT ON SEQUENCE public.ton_tk_id_seq TO anon, authenticated, service_role;

-- Làm mới schema cache của PostgREST để API `/rest/v1/ton_tk` nhận bảng mới ngay lập tức
NOTIFY pgrst, 'reload schema';

# Hướng Dẫn Gia Cố Bảo Mật Vercel (`vercel_hardening.md`)

> **Trạng thái**: Tài liệu thiết kế kỹ thuật (PHA 0 — **CHƯA kích hoạt / CHƯA deploy**).
> Môi trường công khai duy nhất là **Vercel** (không dùng `cloudflared`, không dùng `Render`).
> Giao diện Web (bao gồm cả phân hệ MobileApp Web) và Backend API nằm **cùng MỘT dự án Vercel duy nhất (Same-Origin)**, tuyệt đối không rewrite chéo sang dự án Vercel khác.

---

## 1. Kiến trúc Cùng Dự Án (Same-Origin) & Rewrites Allowlist

### 1.1. Nguyên tắc
- Toàn bộ giao diện Web và các API được phép công khai chạy chung trên **1 project Vercel** (cùng tên miền `https://<domain>`):
  - Giao diện Web dùng cookie phiên `mybae_session` (`HttpOnly; Secure; SameSite=Lax`) cùng origin — không cần mở CORS rộng và không lộ token cho JS.
  - Ứng dụng điện thoại Native (APK/iOS) gọi trực tiếp vào cùng domain `https://<domain>/api/...` (không có header `Origin`/`Referer`) để nhận và dùng `Authorization: Bearer <token>`.
- Chế độ bản công khai bật cờ **`PUBLIC_EDITION=1`**:
  - Chỉ đăng ký đúng 3 nhóm đường dẫn API: `/api/auth/*`, `/api/task/mobile-app/*`, `/api/app/*` (và Dashboard được phép nếu có xác thực).
  - Toàn bộ route QA/QS (MYBAE Auto, Selenium, Inside, Import, Bypass checker cục bộ...) bị **khóa cứng ở tầng Backend** (không mount blueprint / chặn `404` ngay tại `before_request`), không chỉ ẩn trên giao diện.
- Chặn kép 2 lớp (Defense-in-Depth):
  - **Lớp 1 (`vercel.json`)**: Chỉ rewrite `/api/auth/:path*`, `/api/task/mobile-app/:path*`, `/api/app/:path*` về `/api/index.py`; mọi `/api/:path*` khác trả `404`.
  - **Lớp 2 (`api/index.py`)**: Kiểm tra cứng tiền tố đường dẫn + kiểm tra `PUBLIC_EDITION=1`, trả `404` JSON cho mọi đường dẫn ngoài allowlist.

### 1.2. Mẫu `vercel.json` chuẩn (chỉ áp dụng ở Pha 2)
```json
{
  "$schema": "https://openapi.vercel.sh/vercel.json",
  "version": 2,
  "buildCommand": "cd frontend && npm ci && npm run build",
  "outputDirectory": "frontend/dist",
  "functions": {
    "api/index.py": {
      "maxDuration": 30,
      "memory": 1024,
      "excludeFiles": "{tests/**,scratch/**,logs/**,debug_shots/**,downloads/**,graphify-out/**,*.zst,*.pkl,*.exe,*.zip}"
    }
  },
  "rewrites": [
    { "source": "/api/auth/:path*", "destination": "/api/index.py" },
    { "source": "/api/task/mobile-app/:path*", "destination": "/api/index.py" },
    { "source": "/api/app/:path*", "destination": "/api/index.py" },
    { "source": "/api/:path*", "destination": "/404.html" },
    { "source": "/((?!api/|assets/|favicon\\.svg|icons\\.svg|404\\.html).*)", "destination": "/index.html" }
  ],
  "headers": [
    {
      "source": "/api/(.*)",
      "headers": [
        { "key": "Cache-Control", "value": "no-store, max-age=0" },
        { "key": "X-Content-Type-Options", "value": "nosniff" },
        { "key": "X-Frame-Options", "value": "DENY" },
        { "key": "Referrer-Policy", "value": "no-referrer" }
      ]
    },
    {
      "source": "/(.*)",
      "headers": [
        { "key": "Strict-Transport-Security", "value": "max-age=63072000; includeSubDomains; preload" },
        { "key": "X-Content-Type-Options", "value": "nosniff" },
        { "key": "X-Frame-Options", "value": "DENY" },
        { "key": "Referrer-Policy", "value": "strict-origin-when-cross-origin" },
        { "key": "Permissions-Policy", "value": "camera=(self), geolocation=(self), microphone=()" },
        {
          "key": "Content-Security-Policy",
          "value": "default-src 'self'; img-src 'self' data: https:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
        }
      ]
    }
  ]
}
```

---

## 2. Danh Sách Chính Xác Biến Môi Trường Trên Vercel

### 2.1. Các biến ĐƯỢC PHÉP đặt trên Vercel (Tách riêng Production vs Preview)

| Tên biến | Bắt buộc | Production | Preview |
|---|---|---|---|
| `PUBLIC_EDITION` | Có | `1` | `1` |
| `AUTH_TRUST_VERCEL_PROXY` | Có | `true` | `true` |
| `AUTH_SECRET_KEY` | Có | Chuỗi ngẫu nhiên >= 32B (riêng Prod) | Chuỗi ngẫu nhiên >= 32B (**khác Prod**) |
| `FLASK_SECRET_KEY` | Có | Chuỗi ngẫu nhiên >= 32B (riêng Prod) | Chuỗi ngẫu nhiên >= 32B (**khác Prod**) |
| `AUTH_DB_URL` | Có | URL Pooler `:6543` của role `nextsu_auth_app` (chỉ có quyền trên schema `app_auth`) | URL DB Test/Staging (không chạm DB thật) |
| `SHEET_WEBHOOK_URL` | Có | Webhook đọc/ghi cột nhân sự thật | Webhook Sheet bản sao (sandbox test) |
| `SHEET_WEBHOOK_SECRET` | Có | Khóa HMAC/Secret gọi Webhook Sheet thật | Khóa gọi Sheet sandbox |
| `SHEET_GID` | Có | `32204814` | GID của Sheet sandbox |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | Có *(hoặc dùng GAS OTP)* | Hộp thư dịch vụ gửi OTP | Hộp thư test / Mailtrap |
| `AUTH_ALLOW_LEGACY_LOGIN` | Có | **`false`** (ép tắt khi `PUBLIC_EDITION=1`) | **`false`** |
| `AUTH_MIGRATE_LEGACY_ON_LOGIN` | Có | `false` | `false` |
| `BCRYPT_ROUNDS` | Tùy chọn | `12` | `12` |
| `SESSION_HOURS`, `REMEMBER_DAYS`, `AUTH_SESSION_ABSOLUTE_HOURS` | Tùy chọn | `12`, `14`, `168` | `4`, `1`, `24` |
| `AUTH_LOGIN_IP_LIMIT`, `AUTH_LOGIN_IP_WINDOW_SEC`, `AUTH_OTP_REQUEST_IP_LIMIT`, `OTP_MAX_PER_HOUR`, `AUTH_FORCE_REFRESH_COOLDOWN_SEC` | Tùy chọn | `120`, `60`, `30`, `60`, `15` | `60`, `60`, `10`, `20`, `15` |
| `AUTH_CORS_ORIGINS` | Tùy chọn | Chỉ `https://<domain-prod>` | Chỉ `https://<domain-preview>` |
| `MOBILE_APP_DRY_RUN` | Có | `false` (chỉ mở các tác vụ trong `MOBILE_APP_LIVE_TASKS`) | **`true` (ép Dry-run 100%)** |
| `MOBILE_APP_LIVE_TASKS` | Có | `BYPASS,CLEAR,MYBAE` | *(bỏ trống)* |
| `MOBILE_APP_GAS_URL` | Có | URL GAS xử lý tác vụ MobileApp | Bỏ trống hoặc GAS sandbox |
| `MOBILE_APP_GAS_SECRET` | Đề xuất | Khóa nội bộ giữa Flask ↔ GAS (Giai đoạn 2) | Khóa test |
| `MOBILE_APP_MIN_VERSION`, `MOBILE_APP_LATEST_VERSION`, `MOBILE_APP_UPDATE_URL` | Có | Phục vụ `GET /api/app/version` | Giá trị test ép cập nhật |

### 2.2. Các biến TUYỆT ĐỐI KHÔNG ĐẶT trên Vercel (cả Production lẫn Preview)
- **`DEFAULT_DB_URL`**, **`OTHER_UNIT_DB_URL`**, **`OTHER_UNIT_POOLER_URL`**: Chứa quyền superuser/owner đọc ghi toàn bộ bảng `public.*` — tuyệt đối không đưa lên Vercel (Vercel chỉ được dùng `AUTH_DB_URL` với role giới hạn `nextsu_auth_app`).
- **`SUPABASE_KEY`** *(và `SUPABASE_URL` nếu không dùng)*: Tránh dùng khóa REST chung hoặc lộ quyền PostgREST.
- **`INSIDE_ACCOUNT`**, **`INSIDE_PASSWORD`**, **`INSIDE_FPT_URL`**, **`INSIDE_FPT_LOGIN_URL`**: Thông tin đăng nhập FPT Inside nội bộ (chỉ tồn tại trên máy cục bộ chạy MYBAE Auto).
- **`FPT_EMAIL`**, **`FPT_EMAIL_PASSWORD`**: Tài khoản mail cá nhân/bot đọc IMAP cục bộ.
- **`TOTP_SECRET`**: Khóa sinh mã OTP 2 lớp nội bộ của Inside/MyPT.
- **`BYPASS_WEBHOOK_URL`**: Webhook hậu kiểm Bypass của luồng MYBAE cục bộ.
- **`GOOGLE_SERVICE_ACCOUNT_FILE`**: Không đóng gói file JSON khóa riêng Service Account vào bundle Vercel.

---

## 3. Deployment Protection & Quy Trình Kiểm Chứng IP Khách Trên Preview

### 3.1. Bật Deployment Protection
- Tại **Vercel Dashboard → Project Settings → Deployment Protection**: bật **Vercel Authentication (Standard Protection)** cho toàn bộ môi trường **Preview**.

### 3.2. Cách kiểm chứng IP thực của khách trên Preview (chưa deploy, chỉ áp dụng khi kiểm thử Pha 2)
Để xác nhận `_get_client_ip()` đọc đúng IP thật từ `x-vercel-forwarded-for` và không thể bị giả mạo bằng `X-Forwarded-For`:
1. Trong nhánh thử nghiệm Preview, thêm tạm thời 1 route chỉ hoạt động khi `os.getenv("VERCEL_ENV") == "preview"` và yêu cầu phiên `Admin`:
   ```python
   @auth_bp.route("/_debug_ip", methods=["GET"])
   def debug_preview_ip():
       if os.getenv("VERCEL_ENV") != "preview":
           return jsonify({"error": "Not found"}), 404
       user, _ = _verify_current_session()
       if not user or user.get("role") != "Admin":
           return jsonify({"error": "Unauthorized"}), 401
       return jsonify({
           "resolved_ip": _get_client_ip(),
           "has_vercel_ff": bool(request.headers.get("x-vercel-forwarded-for")),
       }), 200
   ```
2. Đứng từ mạng 4G điện thoại hoặc máy ngoài, đăng nhập Admin vào bản Preview và thử gửi kèm header giả mạo:
   ```bash
   curl -H "Cookie: mybae_session=<admin_cookie>" \
        -H "X-Forwarded-For: 1.2.3.4, 5.6.7.8" \
        https://<preview-url>/api/auth/_debug_ip
   ```
3. **Tiêu chí đạt**: `resolved_ip` phải trả đúng IP công khai thật của mạng 4G/ISP đang đứng, **không** bị biến thành `1.2.3.4` hay `5.6.7.8`, và **không** trả `127.0.0.1` / `10.x.x.x`.
4. **Bắt buộc xóa bỏ**: Ngay sau khi xác nhận đạt trên Preview, **xóa hẳn hàm `debug_preview_ip`** khỏi mã nguồn và commit trước khi merge vào nhánh Production.

---

## 4. Hướng Dẫn Kiểm Tra & Hoàn Tác Khẩn Cấp (Cổng Pha 2 a–j)

### 4.1. Danh sách điều kiện bắt buộc trước khi mở Vercel (Pha 2 Gate)
- **(a)** Mọi `/api/*` được mở đều bắt buộc xác thực (trừ `/api/auth/{check_email,request_otp,setup_password,login}` và `GET /api/app/version`).
- **(b)** Toàn bộ trạng thái auth (`OTP`, rate-limit, khóa tạm, `known_good_ips`, `jti`) đã chuyển sang schema `app_auth` trên Postgres, pass đủ test ở cả 2 backend (`memory` & `postgres`).
- **(c)** Mật khẩu `legacy` đã xử lý (`AUTH_ALLOW_LEGACY_LOGIN=false` khi `PUBLIC_EDITION=1`), đã gửi thông báo cho 21 nhân sự còn mật khẩu legacy.
- **(d) & (j)** Mật khẩu database và khóa Supabase đã xoay mới; Vercel chỉ cấu hình `AUTH_DB_URL` (role `nextsu_auth_app`).
- **(e)** Rewrites allowlist và chặn `PUBLIC_EDITION=1` đã kiểm thử tự động (các route `/api/overview`, `/api/bypass/*`, `/api/q360/*`, `/api/supabase/*` đều trả `404`).
- **(f)** Deployment Protection cho Preview đã bật.
- **(g)** Kế hoạch tắt chia sẻ CSV công khai của các Google Sheet đã được duyệt và chuyển qua đọc có xác thực.
- **(h)** Bản KPI công khai trên Vercel (`dashboardsg1.vercel.app`) đã gỡ hoặc đã đặt sau lớp xác thực.
- **(i)** Đã chạy `docs/enable_rls_public.sql` bật RLS và thu hồi quyền `anon`/`authenticated` cho toàn bộ bảng lộ trong `public` (đặc biệt `public.hr`).

### 4.2. Hoàn tác khẩn cấp (< 60 giây)
1. **Khóa ghi tác vụ tức thì**: Đặt `MOBILE_APP_DRY_RUN=true` trên Vercel Production hoặc bấm **Instant Rollback** về deployment trước.
2. **Hủy mọi phiên JWT đang lưu hành**: Xoay mới `AUTH_SECRET_KEY` trên Vercel Production.
3. **Đóng cổng công khai ngay lập tức**: Bật Vercel Authentication cho cả môi trường **Production** trong *Deployment Protection*.

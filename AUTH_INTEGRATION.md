# Hướng dẫn tích hợp xác thực dùng chung với NextSu Caption

Ứng dụng chính (**MYBAE Auto**) cung cấp Blueprint `/api/auth/*` dùng chung nguồn nhân sự từ Google Sheet. **NextSu Caption** không cần đọc Google Sheet hay xử lý bcrypt/OTP riêng.

## 1. Cấu hình `.env` trên máy chủ MYBAE Auto
Tạo file `.env` từ `.env.example` và điền:
- `AUTH_SECRET_KEY`: chuỗi ngẫu nhiên tối thiểu 32 byte. Tạo nhanh bằng:
  ```bash
  python -c "import secrets; print(secrets.token_urlsafe(48))"
  ```
- `AUTH_CORS_ORIGINS`: danh sách origin được phép gọi API xác thực, phân tách bằng dấu phẩy (không dùng `*`), ví dụ:
  ```env
  AUTH_CORS_ORIGINS=http://localhost:5173,https://nextsu.example.com
  ```

## 2. Hai cách NextSu Caption xác thực người dùng

### Cách A: App riêng (khác domain / khác port) dùng Bearer Token
1. Khi đăng nhập từ NextSu Caption, gọi:
   - `POST <MYBAE_URL>/api/auth/login` với `{ "email": "...", "password": "...", "remember": false, "want_token": true }`
   - (Hoặc `POST <MYBAE_URL>/api/auth/setup_password` với `want_token: true` nếu tạo mật khẩu lần đầu.)
2. Backend trả về `token` (JWT HS256, có `exp` và `pwd_version`) cùng `user: { email, name, branch, role }`.
3. Kiểm tra phiên ở các request sau của NextSu Caption bằng một trong hai cách:
   - **Gọi API chung**: `GET <MYBAE_URL>/api/auth/me` kèm header `Authorization: Bearer <token>`. Backend kiểm tra chữ ký, `exp`, allowlist Sheet và `pwd_version` (tự động vô hiệu hóa token cũ nếu user vừa đổi mật khẩu).
   - **Tự verify token offline** (khi cần giảm độ trễ): dùng thư viện `PyJWT` verify HS256 bằng cùng `AUTH_SECRET_KEY` (lưu ý: verify offline không kiểm tra ngay được `pwd_version` nếu user vừa đổi mật khẩu ở nơi khác cho tới khi token hết hạn).

### Cách B: Chạy chung domain / chung server Flask
- Cookie `mybae_session` (`httpOnly`, `SameSite=Lax`, tự bật `Secure` khi qua HTTPS/Cloudflare Tunnel) được trình duyệt tự gửi kèm.
- NextSu Caption chỉ cần gọi `GET /api/auth/me` (với `credentials: 'include'`) để lấy `{ authenticated: true, user: { email, name, branch, role } }`.

## 3. Lưu ý vận hành
- **Đăng xuất với Bearer Token**: `POST /api/auth/logout` xóa cookie `mybae_session` trên trình duyệt, nhưng **không thu hồi được Bearer Token đã phát** trước đó (token chỉ hết hiệu lực khi hết `exp` hoặc khi user đổi mật khẩu làm thay đổi `pwd_version`).
- **Chạy nhiều worker (Gunicorn)**: Cache 60 giây, rate-limit, OTP store và `threading.Lock` hiện lưu trong RAM của từng process; khi mở rộng nhiều worker cần chuyển sang Redis + file/distributed lock.
- **Giảm quyền Google Sheet**: Nên tạo một Sheet phụ dùng `IMPORTRANGE` chỉ kéo các cột cần thiết (`B, E, F, H, K, M, N, AD`) hoặc cấp quyền Editor riêng cho đúng dải/tab cần ghi cột `H` thay vì chia sẻ toàn bộ workbook gốc.
- **Việc phải làm trước khi mở rộng**: Chuyển cấu hình SMTP từ Gmail cá nhân (`smtp.gmail.com:587`) sang hộp thư dịch vụ `@fpt.net`.

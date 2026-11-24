# Theo dõi phụ thuộc & nợ kỹ thuật — Zalo Alert (`services/zalo_alert/`)

## 1. Khóa phiên bản & cài đặt an toàn
- Sử dụng `services/zalo_alert/package-lock.json` (`lockfileVersion: 3`, 104 gói).
- Lệnh cài đặt chuẩn: `npm --prefix services/zalo_alert ci --omit=dev --ignore-scripts`.
- Kiểm tra `hasInstallScript` trên toàn bộ 104 gói trong `package-lock.json`: **0 gói** có install script.

## 2. Danh sách theo dõi `npm audit` (giữ nguyên phiên bản bản gốc)
- `node-cron@3.0.3` → phụ thuộc gián tiếp `uuid < 11.1.1` (GHSA-w5hq-g745-h8pq, mức **moderate**, CVSS 7.5; `critical: 0`, `high: 0`, `low: 0`).
- **Quyết định hiện tại:** Giữ nguyên `node-cron@3.0.3` khớp 100% bản gốc `D:\Tool Zalo` (gợi ý nâng của `npm audit` là major `node-cron@4.6.0`). Theo dõi để đánh giá nâng cấp ở đợt bảo trì riêng sau khi kiểm tra tương thích API `cron.schedule`.

## 3. Nguồn dữ liệu cần chuyển đổi sau
- Google Sheet `17QLc9...` (`gid=1939803573`) hiện đọc qua URL CSV công khai trong `sheet-lookup.js` (giữ nguyên hành vi bản gốc ở Chặng 1); nằm trong danh sách bắt buộc chuyển sang Google Service Account.

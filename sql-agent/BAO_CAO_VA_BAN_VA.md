# Báo cáo rà soát và bản vá theo cấu hình TGVNLWW

## Cấu hình đã chốt
- Database: `TGVNLWW`.
- Bảng nhận log: `dbo.TC3`.
- Cột: `EmpID`, `CheckTime`, `AttNo`.
- `AttNo=99` dành cho điểm danh QR (theo xác nhận của đơn vị).
- Hỗ trợ sự kiện `IN`, `OUT`, `CANCEL_OUT`, `CANCEL_ALL`.

## Bản vá trong agent.py
- Sửa câu UPDATE khi hủy để xử lý được `AttNo IS NULL`: `AND (AttNo IS NULL OR AttNo <> %s)`.
- Không thay đổi dữ liệu chấm công có sẵn; hủy vẫn đánh dấu `AttNo=-1000`, không DELETE vật lý.

## Cấu hình mẫu
- `config.example.json` đặt sẵn `sql.database=TGVNLWW`, `target.table=dbo.TC3`, `attno_value=99`.
- Phải điền `script_url`, `secret`, `sql.server`, `sql.user`, `sql.password` và xác nhận `sql.port`. `pmcc_config_txt` để trống để tránh tự đoán thông tin kết nối. Không thể suy ra các thông tin này từ ảnh chụp.
- Trước khi triển khai, đổi mật khẩu Admin mặc định `Admin123`: sửa `setAdminCredentials()` trong `Code.gs`, chạy hàm một lần và triển khai phiên bản Web App mới. Không dùng mật khẩu mặc định khi vận hành.
- Khuyến nghị bỏ trống `pmcc_config_txt`, không tự đoán vị trí dòng trong Config.txt.

## Kiểm thử đã thực hiện trên gói mã
- Kiểm tra cú pháp Python bằng `py_compile`.
- Kiểm tra sinh câu SQL cho nhánh hủy: câu lệnh có nhánh `AttNo IS NULL`.
- Đây là kiểm tra tĩnh; chưa kết nối được vào SQL Server công ty, chưa chạy transaction thật và chưa xác nhận cách PMCC tính công sau khi nhận log.

## Trình tự trước khi ghi thật
1. Sao lưu database `TGVNLWW`.
2. Chạy `01_KIEM_TRA.sql` trong SSMS và xác nhận database, quyền INSERT/UPDATE, trigger, index, `AttNo=99` và vài Mã AC.
3. Điền cấu hình riêng trên máy agent; không gửi mật khẩu/secret.
4. Chạy `python agent.py ping`, `python agent.py probe --check-ac <MA_AC>`.
5. Tạo một lượt test với nhân viên được phép, chạy `python agent.py run --once` để xem trước.
6. Chỉ khi kết quả đúng mới chạy `python agent.py run --once --commit --limit 1`; kiểm tra trong PMCC trước khi bật chạy liên tục.

**Không chạy `03_LUI_LAI.sql` với `@GHI=1` nếu chưa xác định đúng khoảng ngày và số dòng cần đánh dấu hủy.**

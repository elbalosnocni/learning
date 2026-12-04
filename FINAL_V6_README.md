# QR Attendance – Final V6 (Google Sheets → SQL Server PMCC)

## Chức năng bổ sung

1. **Admin xuất `attlog.dat`** theo khoảng ngày. Dữ liệu lấy từ sheet `ChamCong`, tra mã chấm công `Machamcong` trong sheet `NhanVien`, chỉ xuất lượt vào/ra còn hiệu lực và loại trùng theo Mã AC + thời điểm.
2. **Admin bốc thăm may mắn** theo danh sách điểm danh trong ngày:
   - `Đang có mặt`: có lượt IN hợp lệ và chưa có OUT.
   - `Đã từng điểm danh vào trong ngày`: đã có IN hợp lệ, kể cả đã OUT.
   - Lượt IN thuộc ca đã bị Admin hủy được loại khỏi danh sách.
3. **Chặn OUT độc lập**: nếu không có lượt IN hợp lệ, API từ chối và yêu cầu chọn VÀO CA trước; không tạo log OUT rác/không đẩy OUT vào hàng đợi SQL.
4. **Bảo vệ log máy thật khi Agent hủy**: thao tác hủy ở SQL Agent chỉ tác động dòng có `AttNo` đúng bằng `target.attno_value` (mặc định 99), không sửa/xóa log của máy chấm công khác.
5. **Giảm nguy cơ ghi trùng khi Agent chạy đồng thời**: kiểm tra trùng có `UPDLOCK, HOLDLOCK`, phân biệt dòng QR bằng `AttNo`.

## Định dạng `attlog.dat`

Mặc định xuất mỗi dòng dạng TAB-delimited 5 trường:

`PIN<TAB>DateTime<TAB>Status<TAB>Verify<TAB>WorkCode`

- `PIN`: Mã chấm công `Machamcong` (không dùng Mã NV nội bộ).
- `DateTime`: `YYYY-MM-DD HH:mm:ss` theo giờ Việt Nam của Apps Script.
- `Status`: `0` = vào, `1` = ra.
- `Verify`: `1`.
- `WorkCode`: `0`.

**Quan trọng:** Ronald Jack/PMCC có nhiều phiên bản phần mềm và firmware, không có một cam kết định dạng nhập `.dat` chung cho mọi phiên bản. Bộ V6 dùng cấu trúc 5 trường TAB phổ biến theo kiểu ZK/Ronald Jack. Trước khi nhập hàng loạt, hãy thử file với 1–2 nhân viên trên bản sao dữ liệu hoặc môi trường test của đúng phiên bản PMCC. Nếu phần mềm của công ty yêu cầu cột/giá trị Status khác, cần mẫu `attlog.dat` xuất từ chính PMCC/Ronald Jack để hiệu chỉnh khớp 100%.

## Cài đặt cập nhật

1. Sao lưu Google Sheet và database SQL Server `TGVNLWW`.
2. Thay `Code.gs` trên Apps Script bằng file trong thư mục này.
3. Lưu và **Triển khai → Quản lý bản triển khai → Chỉnh sửa → Phiên bản mới → Triển khai**. Giữ URL `/exec` hiện tại nếu deployment hiện có.
4. Cập nhật `admin.html` trên GitHub Pages cùng các file hiện có. Không thay `config.js` bằng file mẫu; giữ đúng URL API đang dùng.
5. Trên máy Agent, cập nhật `sql-agent/agent.py`; giữ nguyên `config.json` bí mật và cấu hình SQL của công ty.
6. Chạy `python -m py_compile agent.py`, sau đó `python agent.py run --once` để xem trước. Sao lưu SQL trước khi chạy `python agent.py run --once --commit --limit 1`.
7. Kiểm tra trong PMCC: một lượt QR mới, một lượt máy thật cùng nhân viên, và thao tác hủy lượt QR. Xác nhận log máy thật không bị thay đổi.

## Kiểm thử đã thực hiện trên gói mã

- Kiểm tra cú pháp JavaScript `Code.gs` bằng Node.js.
- Kiểm tra cú pháp JavaScript nhúng trong `admin.html` bằng Node.js.
- Biên dịch cú pháp Python `sql-agent/agent.py` bằng `py_compile`.

Chưa thể kiểm thử tích hợp thực tế vì không có quyền truy cập Google Sheet đang chạy, SQL Server công ty hoặc phiên bản PMCC/Ronald Jack đích. Cần thực hiện các bước thử trên dữ liệu sao lưu trước khi vận hành.

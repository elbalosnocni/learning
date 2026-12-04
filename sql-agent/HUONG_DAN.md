# Ghi điểm danh thẳng vào SQL Server của PMCC (chế độ pull)

```
Nhân viên → điểm danh → Apps Script → Google Sheet (nguồn gốc)
                                       └→ HangDoiSQL ←(mỗi phút, agent GỌI RA, ký HMAC)← agent trong LAN → SQL Server PMCC (bảng TC3)
```
Agent chạy trên một máy cùng mạng với SQL Server và **chỉ gọi ra internet**, không mở cổng vào. Vì vậy không cần tên miền, HTTPS hay mở firewall.
Google Sheet vẫn là nguồn gốc: agent hay SQL chết thì điểm danh vẫn chạy, sự kiện nằm chờ trong sheet `HangDoiSQL`.

## Quy tắc Mã AC
PMCC dùng `EmpID` = **Machamcong** (cột F sheet `NhanVien`), không phải Mã NV cột A. Mã AC được tra lại từ `NhanVien` **ngay lúc agent lấy sự kiện** (Mã NV → Machamcong), nên:
- Sheet `ChamCong`, `DaHuy` chỉ cần Mã NV.
- Nhân viên chưa có Machamcong: sự kiện nằm ở trạng thái `THIEU_AC` (xem sheet `HangDoiSQL`), điền Machamcong xong là phút sau tự được ghi.
- Cột F nên để định dạng văn bản để không mất số 0 đầu. Mã AC phải có trong bảng `Employees` của PMCC.

## Cài đặt
**1. Apps Script**: dán `Code.gs` mới → chạy `setupSqlPull()` một lần (cấp quyền) → mở *Nhật ký thực thi* copy dòng `SECRET cho agent` → **Triển khai → Quản lý bản triển khai → Phiên bản mới**.

**2. Máy trong LAN**: cài Python 3.8+ → `pip install pymssql` → chép thư mục `sql-agent` → đổi `config.example.json` thành `config.json`, điền `script_url` (URL `/exec`, như trong `config.js`) và `secret`. `sql.database` đã được đặt sẵn là `TGVNLWW` theo xác nhận. Điền chính xác `server`, `user`, `password` và `port` trong mục `sql` của `config.json`; không dựa vào cách đoán vị trí dòng trong `Config.txt`. `pmcc_config_txt` có thể để trống. Không đưa `config.json` lên GitHub.

## Thử theo thứ tự (đừng bỏ bước)
1. **Sao lưu database** của PMCC.
2. `python agent.py ping` → phải báo `OK`.
3. `python agent.py probe --check-ac 7235 --check-ac 5420` (dùng vài Machamcong thật). Lệnh này chỉ ĐỌC. Xem: bảng TC3 có quyền INSERT không, trigger/unique index, các giá trị `AttNo` đang dùng, Mã AC có trong `Employees` không. Kết quả lưu ở `probe_output.txt`.
4. Kiểm tra `target.attno_value` (đã đặt sẵn **99**). Đây là cột **Số Máy** trong màn hình "Tải dữ liệu" của PMCC: máy chấm công thật là 1 đến 9, nên log QR sẽ hiện **Số Máy 99** và phân biệt được ngay. Chỉ đổi nếu `probe` cho thấy 99 đã có người dùng. Không dùng số âm (PMCC dùng -1..-4, -999, -1000 cho việc riêng). Không thêm "máy 99" vào danh sách thiết bị của PMCC, vì PMCC sẽ cố kết nối thử.
5. Điểm danh thử bằng một nhân viên thử, rồi `python agent.py run --once` (**chạy thử**, in việc sẽ làm, không ghi, không báo đã nhận).
6. `python agent.py run --once --commit --limit 1` ghi thật 1 sự kiện → mở PMCC kiểm tra dòng đó hiện đúng tên, đúng giờ, và bảng công tính đúng.
7. Muốn lùi lại: `python agent.py rollback --since 2026-12-03` (xem trước số dòng QR đã ghi), rồi thêm `--commit` để đặt `AttNo=-1000` cho các dòng đó, PMCC sẽ bỏ qua như dòng đã xóa.
8. Chạy thật: `python agent.py run --commit`. Cho tự chạy khi mở máy bằng Task Scheduler (Trigger "At startup", chương trình `python`, đối số `agent.py run --commit`, thư mục bắt đầu là thư mục `sql-agent`).

## Cách agent ghi (suy ra từ DLL của PMCC, hãy xác nhận ở bước 3 và 6)
- Mỗi lượt VÀO/RA là một dòng `TC3(EmpID, CheckTime, AttNo)`, giờ theo +07:00. PMCC tự xác định vào/ra theo ca. Câu lệnh `IF NOT EXISTS ... INSERT` nên gửi lại không bị trùng.
- Hủy điểm danh: đặt `AttNo = -1000` cho đúng dòng, giống cách PMCC tự "xóa" dòng log (`cancel_mode: mark_deleted`). Bản vá xử lý cả trường hợp `AttNo IS NULL` (SQL Server không coi `NULL <> -1000` là TRUE). Có thể đổi `delete` hoặc `ignore`.
- Trạng thái trong `HangDoiSQL`: `PENDING` chờ, `SENT` đã ghi, `THIEU_AC` thiếu Machamcong, `FAILED` lỗi quá 20 lần (xem cột lỗi, sửa rồi chạy `retrySqlFailed()`).
- Agent chỉ nhận mã AC, giờ và loại sự kiện. Không nhận ảnh hay GPS.

## Ảnh hưởng tới chấm công hiện tại
- PMCC tính công từ `TC3` (cộng `TC4`, `TC5`), chỉ bỏ các dòng `AttNo = -1000`. Dòng QR được tính **như dòng máy**, đó là mục đích. Dòng máy thật không bị sửa hay xóa. Không thấy PMCC xóa dữ liệu `TC3` khi tải log.
- Nếu một nhân viên vừa quét QR vừa quét máy, sẽ có hai lượt cùng ngày. Nên chỉ cho nhóm không quét máy dùng QR, hoặc kiểm tra bảng công của vài người trước khi dùng rộng.
- Cột `AttNo` sẽ hiện 99 ở các màn hình/báo cáo có cột Số Máy. Hãy mở các báo cáo công hay dùng để xem hiển thị đúng ở bước 6.

## Bảo mật
- Chữ ký HMAC-SHA256 có thời gian (lệch quá 5 phút bị từ chối). Giữ kín `secret`, không đưa `config.json` lên GitHub.
- Tài khoản SQL trong `Config.txt` là tài khoản của chính PMCC, thường có quyền rộng. Nếu tạo được tài khoản riêng, chỉ cần cấp `SELECT, INSERT, UPDATE` trên bảng TC3 và `SELECT` trên `Employees`.
- Nên đổi mật khẩu SQL đã nằm trong `Config.txt` nếu file này từng gửi ra ngoài.
- `disableSqlSync()` tắt đồng bộ ngay lập tức.

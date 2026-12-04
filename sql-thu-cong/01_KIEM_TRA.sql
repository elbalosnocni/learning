/* =====================================================================
   01 - KIỂM TRA DATABASE (CHỈ ĐỌC, KHÔNG THAY ĐỔI GÌ)
   Cách dùng: mở file này trong SSMS, bấm F5. Sẽ ra nhiều bảng kết quả (kéo xuống xem hết).
   Chụp màn hình các bảng kết quả gửi lại để kiểm tra trước khi ghi thật.
   Lưu ý: khối (2) quét bảng TC3 hơn 8 triệu dòng nên có thể mất 10-30 giây.
   ===================================================================== */
USE [TGVNLWW];
GO

-- (1) Tài khoản đang dùng và quyền ghi vào TC3 (cột "Quyền INSERT/UPDATE TC3" phải bằng 1)
SELECT SUSER_SNAME() AS [Tài khoản], DB_NAME() AS [Database],
       CAST(SERVERPROPERTY('ProductVersion') AS varchar(30)) AS [Phiên bản SQL],
       IS_SRVROLEMEMBER('sysadmin') AS [Là sysadmin], IS_MEMBER('db_owner') AS [Là db_owner],
       HAS_PERMS_BY_NAME('dbo.TC3', 'OBJECT', 'INSERT') AS [Quyền INSERT TC3],
       HAS_PERMS_BY_NAME('dbo.TC3', 'OBJECT', 'UPDATE') AS [Quyền UPDATE TC3],
       HAS_PERMS_BY_NAME('dbo.Employees', 'OBJECT', 'SELECT') AS [Quyền đọc Employees],
       GETDATE() AS [Giờ máy chủ SQL (phải đúng giờ Việt Nam)];

-- (2) Các giá trị "Số máy" (AttNo) đang có trong TC3. Số 99 (dùng cho QR) phải CHƯA xuất hiện ở đây.
SELECT AttNo AS [Số máy (AttNo)], COUNT(*) AS [Số lượt], MIN(CheckTime) AS [Cũ nhất], MAX(CheckTime) AS [Mới nhất]
FROM dbo.TC3 WITH (NOLOCK)
GROUP BY AttNo
ORDER BY AttNo;

-- (3) Có trigger nào gắn vào các bảng log không? (kết quả trống là tốt)
SELECT t.name AS [Trigger], OBJECT_NAME(t.parent_id) AS [Bảng], t.is_disabled AS [Đang tắt]
FROM sys.triggers t
WHERE t.parent_id IN (OBJECT_ID('dbo.TC3'), OBJECT_ID('dbo.TC2'), OBJECT_ID('dbo.TC5'));

-- (4) View / thủ tục nào của công ty đọc TC3 hoặc dùng cột AttNo (cột "Dùng AttNo" = CÓ thì cần xem kỹ)
SELECT o.type_desc AS [Loại], o.name AS [Tên],
       CASE WHEN m.definition LIKE '%TC3%' THEN N'có' ELSE N'' END AS [Dùng TC3],
       CASE WHEN m.definition LIKE '%AttNo%' THEN N'CÓ' ELSE N'' END AS [Dùng AttNo]
FROM sys.sql_modules m
INNER JOIN sys.objects o ON o.object_id = m.object_id
WHERE m.definition LIKE '%TC3%' OR m.definition LIKE '%AttNo%'
ORDER BY o.type_desc, o.name;

-- (5) Bảng TC5 (log nhập từ file Excel/USB của PMCC): chỉ để tham khảo
SELECT AttNo AS [AttNo trong TC5], COUNT(*) AS [Số lượt], MIN(CheckTime) AS [Cũ nhất], MAX(CheckTime) AS [Mới nhất]
FROM dbo.TC5
GROUP BY AttNo
ORDER BY AttNo;

-- (6) Mã AC có trong PMCC không? SỬA các số trong ngoặc thành vài Machamcong thật (cột F sheet NhanVien)
SELECT EmpID AS [Mã AC (EmpID)], EmpCode AS [Mã NV trong PMCC], DelStatus AS [DelStatus]
FROM dbo.Employees
WHERE EmpID IN (28, 44);

-- (7) 10 nhân viên đầu tiên, để xem Mã NV trong PMCC có giống Mã NV trong sheet không
SELECT TOP 10 EmpID AS [Mã AC (EmpID)], EmpCode AS [Mã NV trong PMCC]
FROM dbo.Employees
ORDER BY EmpID;

-- (8) Nội dung 2 view báo cáo của công ty (chỉ cần nếu khối (4) báo "CÓ" dùng AttNo).
--     Bấm vào ô kết quả, Ctrl+C rồi gửi lại nội dung nếu mình yêu cầu.
SELECT OBJECT_DEFINITION(OBJECT_ID('dbo.rpt_TimeKeeping1')) AS [rpt_TimeKeeping1];
SELECT OBJECT_DEFINITION(OBJECT_ID('dbo.rpt_TimeList')) AS [rpt_TimeList];

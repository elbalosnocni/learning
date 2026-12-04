/* =====================================================================
   03 - LÙI LẠI: gỡ các lượt do QR ghi vào PMCC (Số máy = 99) từ một ngày trở đi.
   Cách làm: đổi AttNo thành -1000 (đúng cách PMCC tự "xóa" một dòng log), PMCC sẽ bỏ qua các dòng này.
   Không đụng tới log của máy chấm công (chỉ dòng có Số máy = 99).
   MẶC ĐỊNH CHỈ XEM TRƯỚC (không thay đổi gì). Muốn thực hiện: đổi @GHI = 1 rồi bấm F5.
   ===================================================================== */
USE [TGVNLWW];
GO
SET NOCOUNT ON;
SET XACT_ABORT ON;
DECLARE @GHI int = 0;                    -- 0 = XEM TRƯỚC ; 1 = THỰC HIỆN
DECLARE @SOMAY int = 99;                 -- phải giống số đã dùng khi ghi
DECLARE @TUNGAY datetime = '20261203';   -- ĐỔI thành ngày bắt đầu (định dạng yyyymmdd)
IF @SOMAY <= 0 BEGIN RAISERROR(N'@SOMAY phải là số dương.', 16, 1); RETURN; END

BEGIN TRAN;
DECLARE @truoc int, @sua int;
SELECT @truoc = COUNT(*) FROM dbo.TC3 WHERE AttNo = @SOMAY AND CheckTime >= @TUNGAY;
UPDATE dbo.TC3 SET AttNo = -1000 WHERE AttNo = @SOMAY AND CheckTime >= @TUNGAY;
SET @sua = @@ROWCOUNT;
SELECT CASE WHEN @GHI = 1 THEN N'ĐÃ THỰC HIỆN' ELSE N'XEM TRƯỚC (chưa thay đổi gì)' END AS [Chế độ],
       @TUNGAY AS [Từ ngày], @truoc AS [Số dòng QR tìm thấy], @sua AS [Số dòng đánh dấu xóa];
IF @GHI = 1 COMMIT TRAN ELSE ROLLBACK TRAN;

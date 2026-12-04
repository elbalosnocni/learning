using System.Globalization;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using Microsoft.Data.SqlClient;

internal static class Program
{
    private static readonly HttpClient Http = new(new HttpClientHandler
    {
        AllowAutoRedirect = true,
        AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate
    }) { Timeout = TimeSpan.FromSeconds(90) };
    private static readonly JsonSerializerOptions JsonOptions = new() { PropertyNameCaseInsensitive = true };
    private static readonly TimeZoneInfo VietnamZone = TimeZoneInfo.FindSystemTimeZoneById(
        OperatingSystem.IsWindows() ? "SE Asia Standard Time" : "Asia/Ho_Chi_Minh");

    public static async Task<int> Main(string[] args)
    {
        try
        {
            Config cfg = LoadConfig(Path.Combine(AppContext.BaseDirectory, "config.json"));
            string command = args.Length > 0 ? args[0].ToLowerInvariant() : "help";

            switch (command)
            {
                case "help": Help(); return 0;
                case "ping":
                    var ping = await CallScript(cfg, "sqlPull", new { limit = 1 });
                    Console.WriteLine($"OK: Apps Script xác thực thành công; hiện có {ping.Events.Count} sự kiện trong lượt kiểm tra.");
                    return 0;
                case "probe":
                    await Probe(cfg, GetMultiArg(args, "--check-ac"));
                    return 0;
                case "run":
                    bool commit = args.Contains("--commit", StringComparer.OrdinalIgnoreCase);
                    bool once = args.Contains("--once", StringComparer.OrdinalIgnoreCase);
                    int limit = GetIntArg(args, "--limit", 0);
                    if (!commit) Console.WriteLine("CHẾ ĐỘ CHẠY THỬ: KHÔNG ghi SQL và KHÔNG báo đã nhận sự kiện.");
                    do
                    {
                        try { await RunCycle(cfg, commit, limit); }
                        catch (Exception ex) { Log("LỖI VÒNG ĐỒNG BỘ: " + ex.Message); }
                        if (!once) await Task.Delay(TimeSpan.FromSeconds(Math.Max(15, cfg.PollSeconds)));
                    } while (!once);
                    return 0;
                case "rollback":
                    string? since = GetArg(args, "--since");
                    if (string.IsNullOrWhiteSpace(since)) throw new Exception("Thiếu --since yyyy-MM-dd");
                    await Rollback(cfg, since, args.Contains("--commit", StringComparer.OrdinalIgnoreCase));
                    return 0;
                default:
                    Help(); return 1;
            }
        }
        catch (Exception ex)
        {
            Console.ForegroundColor = ConsoleColor.Red;
            Console.WriteLine("LỖI: " + ex.Message);
            Console.ResetColor();
            return 1;
        }
    }

    private static void Help() => Console.WriteLine("""
        PMCC – ĐỒNG BỘ ĐIỂM DANH QR
          PMCCAgent.exe ping
          PMCCAgent.exe probe [--check-ac MA_AC]
          PMCCAgent.exe run [--once] [--commit] [--limit N]
          PMCCAgent.exe rollback --since yyyy-MM-dd [--commit]
        """);

    private static Config LoadConfig(string path)
    {
        if (!File.Exists(path)) throw new Exception("Không thấy config.json cạnh chương trình.");
        var c = JsonSerializer.Deserialize<Config>(File.ReadAllText(path, Encoding.UTF8), JsonOptions)
                ?? throw new Exception("config.json không đọc được.");
        if (!Uri.TryCreate(c.ScriptUrl, UriKind.Absolute, out var u) || u.Scheme != "https" ||
            !u.Host.Equals("script.google.com", StringComparison.OrdinalIgnoreCase) ||
            !u.AbsolutePath.StartsWith("/macros/s/", StringComparison.Ordinal) || !u.AbsolutePath.EndsWith("/exec", StringComparison.Ordinal))
            throw new Exception("script_url phải là URL Web App Google Apps Script kết thúc bằng /exec.");
        if (string.IsNullOrWhiteSpace(c.Secret) || c.Secret.Contains("THAY", StringComparison.OrdinalIgnoreCase))
            throw new Exception("Chưa điền secret trong config.json.");
        c.Target ??= new TargetConfig();
        c.Sql ??= new SqlConfig();
        c.Target.Table = string.IsNullOrWhiteSpace(c.Target.Table) ? "TC3" : c.Target.Table;
        c.Target.EmpCol = string.IsNullOrWhiteSpace(c.Target.EmpCol) ? "EmpID" : c.Target.EmpCol;
        c.Target.TimeCol = string.IsNullOrWhiteSpace(c.Target.TimeCol) ? "CheckTime" : c.Target.TimeCol;
        c.Target.AttNoCol = string.IsNullOrWhiteSpace(c.Target.AttNoCol) ? "AttNo" : c.Target.AttNoCol;
        c.Target.ExtraColumns ??= new Dictionary<string, JsonElement>();
        c.PollSeconds = c.PollSeconds <= 0 ? 60 : c.PollSeconds;
        c.Batch = c.Batch <= 0 ? 50 : Math.Clamp(c.Batch, 1, 100);
        c.CancelMode = string.IsNullOrWhiteSpace(c.CancelMode) ? "mark_deleted" : c.CancelMode;
        return c;
    }

    private static string ResolveConnectionString(Config c)
    {
        string server = c.Sql.Server ?? "", database = c.Sql.Database ?? "", user = c.Sql.User ?? "", password = c.Sql.Password ?? "";
        int port = c.Sql.Port <= 0 ? 1433 : c.Sql.Port;
        if ((string.IsNullOrWhiteSpace(server) || string.IsNullOrWhiteSpace(database) ||
             string.IsNullOrWhiteSpace(user) || string.IsNullOrWhiteSpace(password)) &&
            !string.IsNullOrWhiteSpace(c.PmccConfigTxt) && File.Exists(c.PmccConfigTxt))
        {
            var lines = File.ReadAllLines(c.PmccConfigTxt, Encoding.UTF8).Select(x => x.Trim()).ToArray();
            if (lines.Length >= 7)
            {
                database = string.IsNullOrWhiteSpace(database) ? lines[3] : database;
                server = string.IsNullOrWhiteSpace(server) ? lines[4] : server;
                user = string.IsNullOrWhiteSpace(user) ? lines[5] : user;
                password = string.IsNullOrWhiteSpace(password) ? lines[6] : password;
            }
        }
        if (string.IsNullOrWhiteSpace(server) || string.IsNullOrWhiteSpace(database))
            throw new Exception("Thiếu sql.server hoặc sql.database trong config.json.");
        var b = new SqlConnectionStringBuilder
        {
            DataSource = server.Contains(',') || server.Contains('\\') ? server : $"{server},{port}",
            InitialCatalog = database,
            TrustServerCertificate = true,
            Encrypt = true,
            ConnectTimeout = 15,
            ApplicationName = "PMCC QR Sync"
        };
        if (!string.IsNullOrWhiteSpace(user)) { b.UserID = user; b.Password = password; b.IntegratedSecurity = false; }
        else b.IntegratedSecurity = true;
        return b.ConnectionString;
    }

    private static string Sign(string secret, string ts, string action, string data)
    {
        byte[] key = Encoding.UTF8.GetBytes(secret), msg = Encoding.UTF8.GetBytes(ts + "." + action + "." + data);
        return Convert.ToHexString(HMACSHA256.HashData(key, msg)).ToLowerInvariant();
    }

    private static async Task<PullResponse> CallScript(Config c, string action, object data)
    {
        string ts = DateTimeOffset.UtcNow.ToUnixTimeSeconds().ToString(CultureInfo.InvariantCulture);
        string dataStr = JsonSerializer.Serialize(data);
        var payload = new { action, ts, data = dataStr, sig = Sign(c.Secret, ts, action, dataStr) };
        using var content = new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json");
        using var response = await Http.PostAsync(c.ScriptUrl, content);
        string body = await response.Content.ReadAsStringAsync();
        if (!response.IsSuccessStatusCode) throw new Exception($"Apps Script trả HTTP {(int)response.StatusCode}: {body[..Math.Min(body.Length, 300)]}");
        var result = JsonSerializer.Deserialize<PullResponse>(body, JsonOptions) ?? throw new Exception("Apps Script trả kết quả rỗng.");
        if (!result.Ok) throw new Exception("Apps Script báo: " + result.Error);
        return result;
    }

    private static async Task RunCycle(Config c, bool commit, int limit)
    {
        if (c.Target.AttNoValue <= 0) throw new Exception("target.attno_value phải là số nguyên dương (khuyên dùng 99).");
        var pulled = await CallScript(c, "sqlPull", new { limit = limit > 0 ? Math.Clamp(limit, 1, 100) : c.Batch });
        if (pulled.Events.Count == 0) { Log("Không có sự kiện đang chờ."); return; }

        await using var conn = new SqlConnection(ResolveConnectionString(c));
        await conn.OpenAsync();
        var meta = await LoadMeta(conn, c.Target);
        var ack = new List<AckResult>();

        foreach (var ev in pulled.Events)
        {
            await using var tx = await conn.BeginTransactionAsync();
            try
            {
                var descriptions = await ApplyEvent(conn, (SqlTransaction)tx, ev, c, meta);
                if (commit) await tx.CommitAsync(); else await tx.RollbackAsync();
                string note = string.Join("; ", descriptions);
                ack.Add(new AckResult { EventId = ev.EventId, Ok = true, Note = note.Length > 190 ? note[..190] : note });
            }
            catch (Exception ex)
            {
                await tx.RollbackAsync();
                Log($"Lỗi sự kiện {ev.EventId}: {ex.Message}");
                ack.Add(new AckResult { EventId = ev.EventId, Ok = false, Error = ex.Message[..Math.Min(180, ex.Message.Length)] });
            }
        }

        if (commit)
        {
            await CallScript(c, "sqlAck", new { results = ack });
            Log($"Đã gửi kết quả về HangDoiSQL: {ack.Count} sự kiện; lỗi {ack.Count(x => !x.Ok)}.");
        }
        else Log($"Chạy thử {pulled.Events.Count} sự kiện: không ghi SQL.");
    }

    private static async Task<List<string>> ApplyEvent(SqlConnection conn, SqlTransaction tx, AttendanceEvent ev,
        Config c, Dictionary<string, string> meta)
    {
        string table = QIdent(c.Target.Table), empCol = QIdent(c.Target.EmpCol), timeCol = QIdent(c.Target.TimeCol);
        string? attCol = string.IsNullOrWhiteSpace(c.Target.AttNoCol) ? null : QIdent(c.Target.AttNoCol);
        string ac = ev.AcCode?.Trim() ?? "";
        if (ac.Length == 0) throw new Exception("Sự kiện không có Mã AC.");
        object emp = IsNumeric(meta[c.Target.EmpCol.ToLowerInvariant()]) ? ParseNumericAc(ac, meta[c.Target.EmpCol.ToLowerInvariant()]) : ac;
        string timeType = meta[c.Target.TimeCol.ToLowerInvariant()];
        var notes = new List<string>();

        if (ev.EventType is "IN" or "OUT")
        {
            DateTime when = ParseVietnamTime(ev.OccurredAt, timeType);
            var cols = new List<string> { empCol, timeCol };
            var vals = new List<object> { emp, when };
            if (attCol != null) { cols.Add(attCol); vals.Add(c.Target.AttNoValue); }
            foreach (var extra in c.Target.ExtraColumns)
            {
                cols.Add(QIdent(extra.Key));
                vals.Add(extra.Value.ValueKind == JsonValueKind.String && extra.Value.GetString() == "$time" ? when : JsonToSql(extra.Value));
            }

            string sql = $"IF NOT EXISTS (SELECT 1 FROM {table} WITH (UPDLOCK, HOLDLOCK) WHERE {empCol}=@p0 AND {timeCol}=@p1) " +
                         $"INSERT INTO {table} ({string.Join(",", cols)}) VALUES ({string.Join(",", vals.Select((_, i) => "@v" + i))})";
            await using var cmd = new SqlCommand(sql, conn, tx);
            cmd.Parameters.AddWithValue("@p0", emp);
            cmd.Parameters.AddWithValue("@p1", when);
            for (int i = 0; i < vals.Count; i++) cmd.Parameters.AddWithValue("@v" + i, vals[i] ?? DBNull.Value);
            int n = await cmd.ExecuteNonQueryAsync();
            notes.Add($"{ev.EventType} emp={emp} time={when:yyyy-MM-dd HH:mm:ss}: {(n == 0 ? "đã có sẵn" : "đã ghi")}");
        }
        else if (ev.EventType is "CANCEL_OUT" or "CANCEL_ALL")
        {
            if (c.CancelMode == "ignore") return notes;
            if (attCol == null) throw new Exception("Hủy an toàn yêu cầu có target.attno_col để phân biệt log QR.");
            foreach (var cancelled in ev.CancelledEvents)
            {
                DateTime when = ParseVietnamTime(cancelled.OccurredAt, timeType);
                await using var cmd = new SqlCommand("", conn, tx);
                if (c.CancelMode == "delete")
                    cmd.CommandText = $"DELETE FROM {table} WHERE {empCol}=@emp AND {timeCol}=@time AND {attCol}=@att";
                else
                {
                    cmd.CommandText = $"UPDATE {table} SET {attCol}=@deleted WHERE {empCol}=@emp AND {timeCol}=@time AND {attCol}=@att";
                    cmd.Parameters.AddWithValue("@deleted", c.DeletedAttNo);
                }
                cmd.Parameters.AddWithValue("@emp", emp);
                cmd.Parameters.AddWithValue("@time", when);
                cmd.Parameters.AddWithValue("@att", c.Target.AttNoValue);
                int n = await cmd.ExecuteNonQueryAsync();
                notes.Add($"HỦY {cancelled.EventType} emp={emp} time={when:yyyy-MM-dd HH:mm:ss}: {n} dòng");
            }
        }
        else throw new Exception("Loại sự kiện không hỗ trợ: " + ev.EventType);
        return notes;
    }

    private static DateTime ParseVietnamTime(string iso, string sqlType)
    {
        if (!DateTimeOffset.TryParse(iso, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var dto))
            throw new Exception("Thời gian sự kiện không hợp lệ: " + iso);
        var local = DateTime.SpecifyKind(TimeZoneInfo.ConvertTime(dto, VietnamZone).DateTime, DateTimeKind.Unspecified);
        return sqlType.Equals("smalldatetime", StringComparison.OrdinalIgnoreCase)
            ? new DateTime(local.Year, local.Month, local.Day, local.Hour, local.Minute, 0)
            : new DateTime(local.Year, local.Month, local.Day, local.Hour, local.Minute, local.Second);
    }

    private static object JsonToSql(JsonElement e) => e.ValueKind switch
    {
        JsonValueKind.String => e.GetString() ?? "",
        JsonValueKind.Number when e.TryGetInt64(out long l) => l,
        JsonValueKind.Number => e.GetDouble(),
        JsonValueKind.True => true,
        JsonValueKind.False => false,
        JsonValueKind.Null => DBNull.Value,
        _ => e.GetRawText()
    };

    private static bool IsNumeric(string t) => new[] { "int", "bigint", "smallint", "tinyint", "decimal", "numeric", "float", "real", "money", "smallmoney" }.Contains(t);
    private static object ParseNumericAc(string ac, string type)
    {
        if (!Regex.IsMatch(ac, @"^\d+$")) throw new Exception($"Mã AC '{ac}' không phải số.");
        return type switch
        {
            "bigint" => long.Parse(ac, CultureInfo.InvariantCulture),
            "smallint" => short.Parse(ac, CultureInfo.InvariantCulture),
            "tinyint" => byte.Parse(ac, CultureInfo.InvariantCulture),
            "decimal" or "numeric" or "money" or "smallmoney" => decimal.Parse(ac, CultureInfo.InvariantCulture),
            "float" or "real" => double.Parse(ac, CultureInfo.InvariantCulture),
            _ => int.Parse(ac, CultureInfo.InvariantCulture)
        };
    }

    private static async Task<Dictionary<string, string>> LoadMeta(SqlConnection conn, TargetConfig t)
    {
        var (schema, table) = SplitTable(t.Table);
        await using var cmd = new SqlCommand("SELECT COLUMN_NAME, DATA_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=@schema AND TABLE_NAME=@table", conn);
        cmd.Parameters.AddWithValue("@schema", schema); cmd.Parameters.AddWithValue("@table", table);
        var meta = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        await using var rd = await cmd.ExecuteReaderAsync();
        while (await rd.ReadAsync()) meta[rd.GetString(0)] = rd.GetString(1).ToLowerInvariant();
        if (meta.Count == 0) throw new Exception($"Không tìm thấy bảng {t.Table}.");
        var required = new List<string> { t.EmpCol, t.TimeCol };
        if (!string.IsNullOrWhiteSpace(t.AttNoCol)) required.Add(t.AttNoCol);
        required.AddRange(t.ExtraColumns.Keys);
        var missing = required.Where(x => !meta.ContainsKey(x)).ToArray();
        if (missing.Length > 0) throw new Exception($"Bảng {t.Table} thiếu cột: {string.Join(", ", missing)}");
        return meta;
    }

    private static async Task Probe(Config c, List<string> checkAcs)
    {
        await using var conn = new SqlConnection(ResolveConnectionString(c));
        await conn.OpenAsync();
        Console.WriteLine($"Kết nối OK. Database: {conn.Database}; máy chủ: {conn.DataSource}");
        await using var cmd = new SqlCommand("SELECT COLUMN_NAME, DATA_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME='TC3' ORDER BY ORDINAL_POSITION", conn);
        await using var rd = await cmd.ExecuteReaderAsync();
        while (await rd.ReadAsync()) Console.WriteLine($"  TC3.{rd.GetString(0)} ({rd.GetString(1)})");
        await rd.CloseAsync();
        foreach (var ac in checkAcs)
        {
            await using var acCmd = new SqlCommand("SELECT COUNT_BIG(*) FROM dbo.Employees WHERE EmpID=@ac", conn);
            acCmd.Parameters.AddWithValue("@ac", ac);
            Console.WriteLine($"  Employees[{ac}]: {(Convert.ToInt64(await acCmd.ExecuteScalarAsync()) > 0 ? "CÓ" : "KHÔNG THẤY")}");
        }
    }

    private static async Task Rollback(Config c, string since, bool commit)
    {
        if (!DateTime.TryParseExact(since, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var day))
            throw new Exception("--since phải có dạng yyyy-MM-dd.");
        if (c.Target.AttNoValue <= 0 || string.IsNullOrWhiteSpace(c.Target.AttNoCol)) throw new Exception("Cần target.attno_value > 0 và attno_col.");
        await using var conn = new SqlConnection(ResolveConnectionString(c));
        await conn.OpenAsync();
        await LoadMeta(conn, c.Target);
        string t = QIdent(c.Target.Table), time = QIdent(c.Target.TimeCol), att = QIdent(c.Target.AttNoCol);
        await using var count = new SqlCommand($"SELECT COUNT_BIG(*) FROM {t} WHERE {att}=@att AND {time}>=@day", conn);
        count.Parameters.AddWithValue("@att", c.Target.AttNoValue); count.Parameters.AddWithValue("@day", day);
        long n = Convert.ToInt64(await count.ExecuteScalarAsync());
        Console.WriteLine($"Có {n} dòng AttNo={c.Target.AttNoValue} từ {since}.");
        if (n == 0 || !commit) { Console.WriteLine(commit ? "Không có dòng." : "Chạy thử; thêm --commit để thực hiện."); return; }
        await using var update = new SqlCommand($"UPDATE {t} SET {att}=@deleted WHERE {att}=@att AND {time}>=@day", conn);
        update.Parameters.AddWithValue("@deleted", c.DeletedAttNo); update.Parameters.AddWithValue("@att", c.Target.AttNoValue); update.Parameters.AddWithValue("@day", day);
        Console.WriteLine($"Đã đánh dấu xóa {await update.ExecuteNonQueryAsync()} dòng.");
    }

    private static string QIdent(string name)
    {
        if (!Regex.IsMatch(name, @"^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)?$")) throw new Exception("Tên bảng/cột không hợp lệ: " + name);
        return string.Join(".", name.Split('.').Select(x => "[" + x + "]"));
    }
    private static (string Schema, string Table) SplitTable(string name) { var p = name.Split('.'); return p.Length == 1 ? ("dbo", p[0]) : (p[0], p[1]); }
    private static string? GetArg(string[] args, string key) { int i = Array.FindIndex(args, x => x.Equals(key, StringComparison.OrdinalIgnoreCase)); return i >= 0 && i + 1 < args.Length ? args[i + 1] : null; }
    private static int GetIntArg(string[] args, string key, int fallback) => int.TryParse(GetArg(args, key), out int v) ? v : fallback;
    private static List<string> GetMultiArg(string[] args, string key) { var r = new List<string>(); for (int i = 0; i < args.Length - 1; i++) if (args[i].Equals(key, StringComparison.OrdinalIgnoreCase)) r.Add(args[++i]); return r; }
    private static void Log(string msg) => Console.WriteLine($"[{DateTime.Now:yyyy-MM-dd HH:mm:ss}] {msg}");
}

internal sealed class Config
{
    [JsonPropertyName("script_url")] public string ScriptUrl { get; set; } = "";
    [JsonPropertyName("secret")] public string Secret { get; set; } = "";
    [JsonPropertyName("pmcc_config_txt")] public string? PmccConfigTxt { get; set; }
    [JsonPropertyName("sql")] public SqlConfig Sql { get; set; } = new();
    [JsonPropertyName("target")] public TargetConfig Target { get; set; } = new();
    [JsonPropertyName("cancel_mode")] public string CancelMode { get; set; } = "mark_deleted";
    [JsonPropertyName("deleted_attno")] public int DeletedAttNo { get; set; } = -1000;
    [JsonPropertyName("poll_seconds")] public int PollSeconds { get; set; } = 60;
    [JsonPropertyName("batch")] public int Batch { get; set; } = 50;
}
internal sealed class SqlConfig
{
    [JsonPropertyName("server")] public string? Server { get; set; }
    [JsonPropertyName("database")] public string? Database { get; set; }
    [JsonPropertyName("user")] public string? User { get; set; }
    [JsonPropertyName("password")] public string? Password { get; set; }
    [JsonPropertyName("port")] public int Port { get; set; } = 1433;
}
internal sealed class TargetConfig
{
    [JsonPropertyName("table")] public string Table { get; set; } = "TC3";
    [JsonPropertyName("emp_col")] public string EmpCol { get; set; } = "EmpID";
    [JsonPropertyName("time_col")] public string TimeCol { get; set; } = "CheckTime";
    [JsonPropertyName("attno_col")] public string? AttNoCol { get; set; } = "AttNo";
    [JsonPropertyName("attno_value")] public int AttNoValue { get; set; } = 99;
    [JsonPropertyName("extra_columns")] public Dictionary<string, JsonElement> ExtraColumns { get; set; } = new();
}
internal sealed class PullResponse
{
    [JsonPropertyName("ok")] public bool Ok { get; set; }
    [JsonPropertyName("error")] public string? Error { get; set; }
    [JsonPropertyName("events")] public List<AttendanceEvent> Events { get; set; } = new();
}
internal sealed class AttendanceEvent
{
    [JsonPropertyName("eventId")] public string EventId { get; set; } = "";
    [JsonPropertyName("eventType")] public string EventType { get; set; } = "";
    [JsonPropertyName("occurredAt")] public string OccurredAt { get; set; } = "";
    [JsonPropertyName("workDate")] public string WorkDate { get; set; } = "";
    [JsonPropertyName("employeeCode")] public string EmployeeCode { get; set; } = "";
    [JsonPropertyName("acCode")] public string AcCode { get; set; } = "";
    [JsonPropertyName("cancelledEvents")] public List<CancelledEvent> CancelledEvents { get; set; } = new();
}
internal sealed class CancelledEvent
{
    [JsonPropertyName("eventType")] public string EventType { get; set; } = "";
    [JsonPropertyName("occurredAt")] public string OccurredAt { get; set; } = "";
}
internal sealed class AckResult
{
    [JsonPropertyName("eventId")] public string EventId { get; set; } = "";
    [JsonPropertyName("ok")] public bool Ok { get; set; }
    [JsonPropertyName("note")] public string? Note { get; set; }
    [JsonPropertyName("error")] public string? Error { get; set; }
}

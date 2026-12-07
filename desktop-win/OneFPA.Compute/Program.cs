using System.Text.Json;

namespace OneFPA.Compute;

/// <summary>
/// NDJSON bridge for the Windows desktop edition (<c>WI-0096B</c>).
///
/// Protocol: one request per line on stdin, one response per line on stdout, both JSON.
/// Every monetary value crosses the boundary as a canonical decimal **string**, so a JavaScript
/// consumer never receives a binary float (the <c>E1</c> invariant on the Node side).
///
///   {"id":"1","op":"allocate","total":"100.00","scale":2,"weights":["1","1","1"],"currency":"USD"}
///   {"id":"1","ok":true,"allocated":["33.34","33.33","33.33"],"sum":"100.00"}
///
///   {"id":"2","op":"round","value":"2.345","scale":2}
///   {"id":"2","ok":true,"value":"2.35"}
///
///   {"id":"3","op":"read_gl","path":"C:\\ledger\\jan.xlsx","scale":2,"currency":"USD"}
///   {"id":"3","ok":true,"rowCount":4,"totalDebit":"192500.50",...,"balanced":true}
///
///   {"id":"4","op":"write_gl","path":"...","summary":{...},"currency":"USD"}
///   {"id":"4","ok":true,"bytes":12345}
///
/// Errors never crash the process: they return <c>{"ok":false,"error":"CODE: message"}</c>.
/// </summary>
public static class Program
{
    public static int Main(string[] args)
    {
        if (args.Length > 0 && args[0] == "--self-test")
        {
            Console.WriteLine(DecimalEngine.AllocateLargestRemainder("100.00", new[] { "1", "1", "1" }, 2)[0]);
            return 0;
        }

        string? line;
        while ((line = Console.ReadLine()) is not null)
        {
            if (line.Trim().Length == 0)
            {
                continue;
            }

            Console.WriteLine(Handle(line));
        }

        return 0;
    }

    /// <summary>Handles a single bridge request line and returns the single response line.</summary>
    public static string Handle(string line)
    {
        string id = string.Empty;
        try
        {
            using JsonDocument document = JsonDocument.Parse(line);
            JsonElement root = document.RootElement;
            id = root.TryGetProperty("id", out JsonElement idElement) ? idElement.ToString() : string.Empty;
            string op = root.GetProperty("op").GetString() ?? string.Empty;

            switch (op)
            {
                case "round":
                case "round_half_up":
                    {
                        string value = root.GetProperty("value").GetString() ?? "0";
                        int scale = root.GetProperty("scale").GetInt32();
                        return Ok(id, writer =>
                        {
                            writer.WriteString("value", DecimalEngine.RoundHalfUp(value, scale));
                        });
                    }

                case "summarize_gl_rows":
                    {
                        int scale = root.GetProperty("scale").GetInt32();
                        List<string> debits = new List<string>();
                        List<string> credits = new List<string>();
                        foreach (JsonElement row in root.GetProperty("rows").EnumerateArray())
                        {
                            debits.Add(row.GetProperty("debit").GetString() ?? "0");
                            credits.Add(row.GetProperty("credit").GetString() ?? "0");
                        }

                        string totalDebit = DecimalEngine.Sum(debits, scale);
                        string totalCredit = DecimalEngine.Sum(credits, scale);
                        bool balanced = DecimalEngine.Equal(totalDebit, totalCredit);
                        return Ok(id, writer =>
                        {
                            writer.WriteString("totalDebit", totalDebit);
                            writer.WriteString("totalCredit", totalCredit);
                            writer.WriteBoolean("balanced", balanced);
                        });
                    }

                case "allocate":
                    {
                        string total = root.GetProperty("total").GetString() ?? "0";
                        int scale = root.GetProperty("scale").GetInt32();
                        List<string> weights = new List<string>();
                        foreach (JsonElement weight in root.GetProperty("weights").EnumerateArray())
                        {
                            weights.Add(weight.ToString());
                        }

                        string[] allocated = DecimalEngine.AllocateLargestRemainder(total, weights.ToArray(), scale);
                        return Ok(id, writer =>
                        {
                            writer.WriteStartArray("allocated");
                            foreach (string part in allocated)
                            {
                                writer.WriteStringValue(part);
                            }

                            writer.WriteEndArray();
                            writer.WriteString("sum", DecimalEngine.Sum(allocated, scale));
                        });
                    }

                case "read_gl":
                    {
                        string path = root.GetProperty("path").GetString() ?? string.Empty;
                        int scale = root.TryGetProperty("scale", out JsonElement scaleElement) ? scaleElement.GetInt32() : 2;
                        string currency = root.TryGetProperty("currency", out JsonElement currencyElement)
                            ? currencyElement.GetString() ?? "USD"
                            : "USD";
                        GlStreamReader.GlSummary summary = GlStreamReader.ReadWorkbook(path, scale);
                        return Ok(id, writer =>
                        {
                            writer.WriteString("currency", currency);
                            writer.WriteNumber("rowCount", summary.RowCount);
                            writer.WriteString("totalDebit", summary.TotalDebit);
                            writer.WriteString("totalCredit", summary.TotalCredit);
                            writer.WriteBoolean("balanced", summary.Balanced);
                            writer.WriteStartArray("accountCodes");
                            foreach (string code in summary.AccountCodes)
                            {
                                writer.WriteStringValue(code);
                            }

                            writer.WriteEndArray();
                        });
                    }

                case "write_gl":
                    {
                        string path = root.GetProperty("path").GetString() ?? string.Empty;
                        string currency = root.TryGetProperty("currency", out JsonElement currencyElement)
                            ? currencyElement.GetString() ?? "USD"
                            : "USD";
                        GlStreamReader.GlSummary summary = ReadSummary(root.GetProperty("summary"));
                        GlStreamReader.WriteSummaryWorkbook(path, summary, currency);
                        long bytes = new FileInfo(path).Length;
                        return Ok(id, writer =>
                        {
                            writer.WriteNumber("bytes", bytes);
                        });
                    }

                default:
                    return Fail(id, $"BRIDGE_UNKNOWN_OP: '{op}' is not a supported operation.");
            }
        }
        catch (Exception error)
        {
            string code = error is FormatException ? "BRIDGE_INVALID_INPUT" : "BRIDGE_FAILURE";
            return Fail(id, $"{code}: {error.Message}");
        }
    }

    private static GlStreamReader.GlSummary ReadSummary(JsonElement summary)
    {
        int rowCount = summary.TryGetProperty("rowCount", out JsonElement rowCountElement) ? rowCountElement.GetInt32() : 0;
        string totalDebit = summary.GetProperty("totalDebit").GetString() ?? "0";
        string totalCredit = summary.GetProperty("totalCredit").GetString() ?? "0";
        bool balanced = summary.TryGetProperty("balanced", out JsonElement balancedElement) && balancedElement.GetBoolean();
        List<string> codes = new List<string>();
        if (summary.TryGetProperty("accountCodes", out JsonElement codesElement) && codesElement.ValueKind == JsonValueKind.Array)
        {
            foreach (JsonElement code in codesElement.EnumerateArray())
            {
                codes.Add(code.GetString() ?? string.Empty);
            }
        }

        List<GlStreamReader.GlRow> rows = new List<GlStreamReader.GlRow>();
        if (summary.TryGetProperty("rows", out JsonElement rowsElement) && rowsElement.ValueKind == JsonValueKind.Array)
        {
            foreach (JsonElement row in rowsElement.EnumerateArray())
            {
                rows.Add(new GlStreamReader.GlRow(
                    row.GetProperty("entryRef").GetString() ?? string.Empty,
                    row.GetProperty("postingDate").GetString() ?? string.Empty,
                    row.GetProperty("accountCode").GetString() ?? string.Empty,
                    row.GetProperty("debit").GetString() ?? "0",
                    row.GetProperty("credit").GetString() ?? "0"));
            }
        }

        return new GlStreamReader.GlSummary(rowCount, totalDebit, totalCredit, balanced, codes, rows);
    }

    private static string Ok(string id, Action<Utf8JsonWriter> writeBody)
    {
        using MemoryStream buffer = new MemoryStream();
        using (Utf8JsonWriter writer = new Utf8JsonWriter(buffer))
        {
            writer.WriteStartObject();
            writer.WriteString("id", id);
            writer.WriteBoolean("ok", true);
            writeBody(writer);
            writer.WriteEndObject();
        }

        return System.Text.Encoding.UTF8.GetString(buffer.ToArray());
    }

    private static string Fail(string id, string message)
    {
        using MemoryStream buffer = new MemoryStream();
        using (Utf8JsonWriter writer = new Utf8JsonWriter(buffer))
        {
            writer.WriteStartObject();
            writer.WriteString("id", id);
            writer.WriteBoolean("ok", false);
            writer.WriteString("error", message);
            writer.WriteEndObject();
        }

        return System.Text.Encoding.UTF8.GetString(buffer.ToArray());
    }
}

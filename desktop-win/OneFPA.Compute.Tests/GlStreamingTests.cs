using System.Text.Json;
using OneFPA.Compute;
using Xunit;

namespace OneFPA.Compute.Tests;

/// <summary>Streaming GL parity and round-trip (<c>WI-0096B</c>, <c>E10</c>, <c>E2</c>).</summary>
public sealed class GlStreamingTests
{
    [Fact]
    public void StreamedGl_KeepsLeadingZeros_AndBalances()
    {
        using JsonDocument oracle = LoadOracle();
        JsonElement gl = oracle.RootElement.GetProperty("openXmlGlStreamingCase");
        string currency = gl.GetProperty("currency").GetString()!;

        string directory = Path.Combine(Path.GetTempPath(), "onefpa-gl-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(directory);
        try
        {
            string path = Path.Combine(directory, "jan.xlsx");
            List<GlStreamReader.GlRow> rows = gl.GetProperty("rows").EnumerateArray()
                .Select(r => new GlStreamReader.GlRow(
                    r.GetProperty("entryRef").GetString()!,
                    r.GetProperty("postingDate").GetString()!,
                    r.GetProperty("accountCode").GetString()!,
                    r.GetProperty("debit").GetString()!,
                    r.GetProperty("credit").GetString()!))
                .ToList();

            GlStreamReader.GlSummary summary = new GlStreamReader.GlSummary(
                rows.Count,
                gl.GetProperty("expectedTotalDebit").GetString()!,
                gl.GetProperty("expectedTotalCredit").GetString()!,
                gl.GetProperty("expectedBalanced").GetBoolean(),
                rows.Select(r => r.AccountCode).Distinct().ToList(),
                rows);

            GlStreamReader.WriteSummaryWorkbook(path, summary, currency);

            GlStreamReader.GlSummary readBack = GlStreamReader.ReadWorkbook(path);
            Assert.Equal(gl.GetProperty("expectedRowCount").GetInt32(), readBack.RowCount);
            Assert.Equal("192500.50", readBack.TotalDebit);
            Assert.Equal("192500.50", readBack.TotalCredit);
            Assert.True(readBack.Balanced);
            Assert.Contains("01000", readBack.AccountCodes);
            Assert.Contains("04000", readBack.AccountCodes);
            Assert.Contains("05100", readBack.AccountCodes);
        }
        finally
        {
            Directory.Delete(directory, true);
        }
    }

    [Fact]
    public void Bridge_EmitsStringsOnly_AndNeverCrashesOnBadInput()
    {
        string ok = Program.Handle(
            "{\"id\":\"a\",\"op\":\"allocate\",\"total\":\"1000\",\"scale\":0,\"weights\":[\"1\",\"2\",\"3\"],\"currency\":\"JPY\"}");
        using (JsonDocument document = JsonDocument.Parse(ok))
        {
            Assert.True(document.RootElement.GetProperty("ok").GetBoolean());
            JsonElement allocated = document.RootElement.GetProperty("allocated");
            Assert.Equal(JsonValueKind.String, allocated[0].ValueKind);
            Assert.Equal("167", allocated[0].GetString());
            Assert.Equal("333", allocated[1].GetString());
            Assert.Equal("500", allocated[2].GetString());
        }

        string roundOk = Program.Handle(
            "{\"id\":\"r1\",\"op\":\"round_half_up\",\"value\":\"412.1235\",\"scale\":3}");
        using (JsonDocument document = JsonDocument.Parse(roundOk))
        {
            Assert.True(document.RootElement.GetProperty("ok").GetBoolean());
            Assert.Equal("412.124", document.RootElement.GetProperty("value").GetString());
        }

        string sumOk = Program.Handle(
            "{\"id\":\"s1\",\"op\":\"summarize_gl_rows\",\"scale\":2,\"rows\":[{\"debit\":\"100.00\",\"credit\":\"0.00\"},{\"debit\":\"0.00\",\"credit\":\"100.00\"}]}");
        using (JsonDocument document = JsonDocument.Parse(sumOk))
        {
            Assert.True(document.RootElement.GetProperty("ok").GetBoolean());
            Assert.Equal("100.00", document.RootElement.GetProperty("totalDebit").GetString());
            Assert.Equal("100.00", document.RootElement.GetProperty("totalCredit").GetString());
            Assert.True(document.RootElement.GetProperty("balanced").GetBoolean());
        }

        string failure = Program.Handle("{\"id\":\"b\",\"op\":\"allocate\",\"total\":\"10.00\",\"scale\":2,\"weights\":[\"0\"]}");
        using (JsonDocument document = JsonDocument.Parse(failure))
        {
            Assert.False(document.RootElement.GetProperty("ok").GetBoolean());
            Assert.Contains("BRIDGE_INVALID_INPUT", document.RootElement.GetProperty("error").GetString());
        }

        string unknown = Program.Handle("{\"id\":\"c\",\"op\":\"nope\"}");
        Assert.Contains("BRIDGE_UNKNOWN_OP", unknown);
    }

    private static JsonDocument LoadOracle()
    {
        string? directory = AppContext.BaseDirectory;
        while (directory is not null)
        {
            string candidate = Path.Combine(directory, "fixtures", "oracles", "desktop", "desktop_parity_oracle.json");
            if (File.Exists(candidate))
            {
                return JsonDocument.Parse(File.ReadAllText(candidate));
            }

            directory = Path.GetDirectoryName(directory);
        }

        throw new FileNotFoundException("desktop_parity_oracle.json not found above the test binary.");
    }
}

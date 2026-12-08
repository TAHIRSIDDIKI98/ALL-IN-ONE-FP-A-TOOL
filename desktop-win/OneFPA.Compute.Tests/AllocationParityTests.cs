using System.Text.Json;
using OneFPA.Compute;
using Xunit;

namespace OneFPA.Compute.Tests;

/// <summary>
/// Parity assertions against <c>fixtures/oracles/desktop/desktop_parity_oracle.json</c>
/// (<c>WI-0096B</c>, <c>DESK3</c>, <c>E1</c>, <c>E3</c>, <c>E11</c>).
/// </summary>
public sealed class AllocationParityTests
{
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

    [Fact]
    public void AllocationVectors_MatchServerExactly()
    {
        using JsonDocument oracle = LoadOracle();
        foreach (JsonElement vector in oracle.RootElement.GetProperty("allocationParityVectors").EnumerateArray())
        {
            string id = vector.GetProperty("id").GetString()!;
            string total = vector.GetProperty("total").GetString()!;
            int scale = vector.GetProperty("scale").GetInt32();
            string[] weights = vector.GetProperty("weights").EnumerateArray().Select(w => w.GetString()!).ToArray();
            string[] expected = vector.GetProperty("expectedAllocated").EnumerateArray().Select(v => v.GetString()!).ToArray();
            string expectedSum = vector.GetProperty("expectedSum").GetString()!;

            string[] actual = DecimalEngine.AllocateLargestRemainder(total, weights, scale);
            Assert.Equal(expected, actual);
            Assert.Equal(expectedSum, DecimalEngine.Sum(actual, scale));
        }
    }

    [Fact]
    public void Rounding_IsHalfUp_AwayFromZero()
    {
        Assert.Equal("2.35", DecimalEngine.RoundHalfUp("2.345", 2));
        Assert.Equal("-2.35", DecimalEngine.RoundHalfUp("-2.345", 2));
        Assert.Equal("167", DecimalEngine.RoundHalfUp("166.5", 0));
    }

    [Fact]
    public void DecimalRoundingVectors_MatchServerExactly()
    {
        using JsonDocument oracle = LoadOracle();
        foreach (JsonElement vector in oracle.RootElement.GetProperty("decimalRoundingVectors").EnumerateArray())
        {
            string input = vector.GetProperty("input").GetString()!;
            int scale = vector.GetProperty("scale").GetInt32();
            string expected = vector.GetProperty("expectedHalfUp").GetString()!;

            Assert.Equal(expected, DecimalEngine.RoundHalfUp(input, scale));
        }
    }

    [Fact]
    public void Allocation_RejectsDegenerateInput()
    {
        Assert.Throws<ArgumentException>(() => DecimalEngine.AllocateLargestRemainder("10.00", new string[0], 2));
        Assert.Throws<ArgumentException>(() => DecimalEngine.AllocateLargestRemainder("10.00", new[] { "0", "0" }, 2));
        Assert.Throws<ArgumentException>(() => DecimalEngine.AllocateLargestRemainder("10.00", new[] { "-1", "2" }, 2));
        Assert.Throws<ArgumentOutOfRangeException>(() => DecimalEngine.RoundHalfUp("1.23", -1));
        Assert.Throws<ArgumentOutOfRangeException>(() => DecimalEngine.RoundHalfUp("1.23", 7));
        Assert.Throws<ArgumentOutOfRangeException>(() => DecimalEngine.AllocateLargestRemainder("10.00", new[] { "1" }, 7));
        Assert.Throws<ArgumentOutOfRangeException>(() => DecimalEngine.Sum(new[] { "10.00" }, 7));
    }

    [Fact]
    public void Handle_RoundHalfUp_ReturnsCanonicalDecimalString()
    {
        string positiveResponse = Program.Handle("{\"id\":\"r1\",\"op\":\"round_half_up\",\"value\":\"2.345\",\"scale\":2}");
        using JsonDocument posDoc = JsonDocument.Parse(positiveResponse);
        Assert.True(posDoc.RootElement.GetProperty("ok").GetBoolean());
        Assert.Equal("r1", posDoc.RootElement.GetProperty("id").GetString());
        JsonElement posValue = posDoc.RootElement.GetProperty("value");
        Assert.Equal(JsonValueKind.String, posValue.ValueKind);
        Assert.Equal("2.35", posValue.GetString());

        string negativeResponse = Program.Handle("{\"id\":\"r2\",\"op\":\"round_half_up\",\"value\":\"-2.345\",\"scale\":2}");
        using JsonDocument negDoc = JsonDocument.Parse(negativeResponse);
        Assert.True(negDoc.RootElement.GetProperty("ok").GetBoolean());
        Assert.Equal("-2.35", negDoc.RootElement.GetProperty("value").GetString());

        string scaleZeroResponse = Program.Handle("{\"id\":\"r3\",\"op\":\"round_half_up\",\"value\":\"1.5\",\"scale\":0}");
        using JsonDocument zeroDoc = JsonDocument.Parse(scaleZeroResponse);
        Assert.True(zeroDoc.RootElement.GetProperty("ok").GetBoolean());
        Assert.Equal("2", zeroDoc.RootElement.GetProperty("value").GetString());
    }

    [Fact]
    public void Handle_SummarizeGlRows_ReturnsExactBalancedTotals()
    {
        string balancedRequest = "{\"id\":\"g1\",\"op\":\"summarize_gl_rows\",\"scale\":2,\"rows\":[{\"debit\":\"150000.00\",\"credit\":\"0.00\"},{\"debit\":\"42500.50\",\"credit\":\"150000.00\"},{\"debit\":\"0.00\",\"credit\":\"42500.50\"}]}";
        using JsonDocument balancedDoc = JsonDocument.Parse(Program.Handle(balancedRequest));
        Assert.True(balancedDoc.RootElement.GetProperty("ok").GetBoolean());
        Assert.Equal("g1", balancedDoc.RootElement.GetProperty("id").GetString());
        Assert.Equal("192500.50", balancedDoc.RootElement.GetProperty("totalDebit").GetString());
        Assert.Equal("192500.50", balancedDoc.RootElement.GetProperty("totalCredit").GetString());
        Assert.True(balancedDoc.RootElement.GetProperty("balanced").GetBoolean());

        string imbalancedRequest = "{\"id\":\"g2\",\"op\":\"summarize_gl_rows\",\"scale\":2,\"rows\":[{\"debit\":\"100.00\",\"credit\":\"99.99\"}]}";
        using JsonDocument imbalancedDoc = JsonDocument.Parse(Program.Handle(imbalancedRequest));
        Assert.True(imbalancedDoc.RootElement.GetProperty("ok").GetBoolean());
        Assert.Equal("100.00", imbalancedDoc.RootElement.GetProperty("totalDebit").GetString());
        Assert.Equal("99.99", imbalancedDoc.RootElement.GetProperty("totalCredit").GetString());
        Assert.False(imbalancedDoc.RootElement.GetProperty("balanced").GetBoolean());
    }

    [Fact]
    public void Handle_AllocateNdjsonRoundTrip_PreservesDecimalStrings()
    {
        string request = "{\"id\":\"a1\",\"op\":\"allocate\",\"total\":\"100.00\",\"scale\":2,\"weights\":[\"1\",\"1\",\"1\"],\"currency\":\"USD\"}";
        using JsonDocument doc = JsonDocument.Parse(Program.Handle(request));
        Assert.True(doc.RootElement.GetProperty("ok").GetBoolean());
        Assert.Equal("a1", doc.RootElement.GetProperty("id").GetString());
        Assert.Equal("100.00", doc.RootElement.GetProperty("sum").GetString());

        JsonElement allocated = doc.RootElement.GetProperty("allocated");
        Assert.Equal(JsonValueKind.Array, allocated.ValueKind);
        string[] values = allocated.EnumerateArray().Select(item =>
        {
            Assert.Equal(JsonValueKind.String, item.ValueKind);
            return item.GetString()!;
        }).ToArray();
        Assert.Equal(new[] { "33.34", "33.33", "33.33" }, values);
    }
}

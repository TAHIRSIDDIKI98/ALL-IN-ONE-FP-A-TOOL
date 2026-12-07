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
}

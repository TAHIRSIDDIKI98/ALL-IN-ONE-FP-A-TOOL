using System.Globalization;
using System.Text;

namespace OneFPA.Compute;

/// <summary>
/// 128-bit <see cref="decimal"/> money engine for the Windows desktop edition (<c>WI-0096B</c>,
/// <c>DESK3</c>, <c>E1</c>, <c>E3</c>, <c>E11</c>).
///
/// Parity contract with <c>/core/money</c>:
/// - rounding is half-up (away from zero), matching <c>Decimal.ROUND_HALF_UP</c>;
/// - allocation is largest-remainder with a deterministic ascending bucket-key tie-break, so the
///   allocated parts always reconstruct the total exactly (zero penny drift);
/// - negative totals are allocated symmetrically (sign is applied to each part, never lost).
///
/// There is deliberately no <c>double</c> or <c>float</c> anywhere in this file: every monetary value
/// is a <see cref="decimal"/> parsed and formatted with <see cref="CultureInfo.InvariantCulture"/>.
/// </summary>
public static class DecimalEngine
{
    /// <summary>Rounds a canonical decimal string half-up at <paramref name="scale"/> decimals.</summary>
    public static string RoundHalfUp(string input, int scale)
    {
        if (scale < 0 || scale > 6)
        {
            throw new ArgumentOutOfRangeException(nameof(scale), "scale must be between 0 and 6");
        }

        decimal value = decimal.Parse(input, NumberStyles.Float, CultureInfo.InvariantCulture);
        decimal rounded = Math.Round(value, scale, MidpointRounding.AwayFromZero);
        return rounded.ToString("F" + scale.ToString(CultureInfo.InvariantCulture), CultureInfo.InvariantCulture);
    }

    /// <summary>
    /// Largest-remainder allocation of <paramref name="totalStr"/> across <paramref name="weightStrs"/>
    /// at <paramref name="scale"/> decimals. Deterministic tie-break: ascending bucket key.
    /// </summary>
    public static string[] AllocateLargestRemainder(string totalStr, string[] weightStrs, int scale)
    {
        if (scale < 0 || scale > 6)
        {
            throw new ArgumentOutOfRangeException(nameof(scale), "scale must be between 0 and 6");
        }

        if (weightStrs.Length == 0)
        {
            throw new ArgumentException("at least one weight is required", nameof(weightStrs));
        }

        decimal total = decimal.Parse(totalStr, NumberStyles.Float, CultureInfo.InvariantCulture);
        decimal unit = UnitFor(scale);

        decimal[] weights = new decimal[weightStrs.Length];
        decimal weightSum = 0m;
        for (int i = 0; i < weightStrs.Length; i++)
        {
            decimal weight = decimal.Parse(weightStrs[i], NumberStyles.Float, CultureInfo.InvariantCulture);
            if (weight < 0m)
            {
                throw new ArgumentException("weights must be non-negative", nameof(weightStrs));
            }

            weights[i] = weight;
            weightSum += weight;
        }

        if (weightSum == 0m)
        {
            throw new ArgumentException("weights must not all be zero", nameof(weightStrs));
        }

        bool negative = total < 0m;
        decimal magnitude = negative ? -total : total;

        decimal[] floored = new decimal[weights.Length];
        decimal[] remainder = new decimal[weights.Length];
        decimal flooredSum = 0m;

        for (int i = 0; i < weights.Length; i++)
        {
            if (weights[i] == 0m)
            {
                floored[i] = 0m;
                remainder[i] = 0m;
                continue;
            }

            decimal exact = magnitude * weights[i] / weightSum;
            decimal units = decimal.Floor(exact / unit);
            floored[i] = units * unit;
            remainder[i] = exact - floored[i];
            flooredSum += floored[i];
        }

        decimal residualUnits = decimal.Round((magnitude - flooredSum) / unit, 0, MidpointRounding.AwayFromZero);

        // Rank eligible buckets: fractional remainder descending, then index ascending (key order).
        List<int> order = new List<int>();
        for (int i = 0; i < weights.Length; i++)
        {
            if (weights[i] != 0m)
            {
                order.Add(i);
            }
        }

        order.Sort((left, right) =>
        {
            int cmp = remainder[right].CompareTo(remainder[left]);
            return cmp != 0 ? cmp : left.CompareTo(right);
        });

        int residual = (int)residualUnits;
        for (int r = 0; r < residual && order.Count > 0; r++)
        {
            floored[order[r % order.Count]] += unit;
        }

        string[] result = new string[floored.Length];
        for (int i = 0; i < floored.Length; i++)
        {
            decimal signed = negative && floored[i] != 0m ? -floored[i] : floored[i];
            result[i] = signed.ToString("F" + scale.ToString(CultureInfo.InvariantCulture), CultureInfo.InvariantCulture);
        }

        return result;
    }

    /// <summary>Sum of canonical decimal strings, formatted at <paramref name="scale"/>.</summary>
    public static string Sum(IEnumerable<string> values, int scale)
    {
        if (scale < 0 || scale > 6)
        {
            throw new ArgumentOutOfRangeException(nameof(scale), "scale must be between 0 and 6");
        }

        decimal total = 0m;
        foreach (string value in values)
        {
            total += decimal.Parse(value, NumberStyles.Float, CultureInfo.InvariantCulture);
        }

        return total.ToString("F" + scale.ToString(CultureInfo.InvariantCulture), CultureInfo.InvariantCulture);
    }

    /// <summary>Compares two canonical decimal strings exactly (<c>decimal</c>, never a cast).</summary>
    public static bool Equal(string left, string right)
    {
        decimal a = decimal.Parse(left, NumberStyles.Float, CultureInfo.InvariantCulture);
        decimal b = decimal.Parse(right, NumberStyles.Float, CultureInfo.InvariantCulture);
        return a == b;
    }

    /// <summary>Escapes a value for the string-only NDJSON bridge; no numeric JSON is ever emitted.</summary>
    public static string JsonEscape(string value)
    {
        StringBuilder builder = new StringBuilder(value.Length + 2);
        foreach (char ch in value)
        {
            switch (ch)
            {
                case '"':
                    builder.Append("\\\"");
                    break;
                case '\\':
                    builder.Append("\\\\");
                    break;
                case '\n':
                    builder.Append("\\n");
                    break;
                case '\r':
                    builder.Append("\\r");
                    break;
                case '\t':
                    builder.Append("\\t");
                    break;
                default:
                    builder.Append(ch);
                    break;
            }
        }

        return builder.ToString();
    }

    private static decimal UnitFor(int scale)
    {
        decimal unit = 1m;
        for (int i = 0; i < scale; i++)
        {
            unit /= 10m;
        }

        return unit;
    }
}

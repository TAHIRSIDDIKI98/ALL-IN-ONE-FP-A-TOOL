using System.Security.Cryptography;
using System.Text;

namespace OneFPA.Host;

/// <summary>
/// Loopback security primitives for the desktop shell (<c>WI-0097A</c>, <c>DESK1</c>, <c>SEC3</c>,
/// <c>SEC4</c>).
///
/// Two rules, both enforced here and mirrored by <c>server/auth/session.ts</c>:
/// 1. The desktop token is 256 bits from a CSPRNG, rendered as lowercase hex. Never a timestamp, never
///    a GUID, never anything with less than 2^256 of entropy.
/// 2. The shell attaches that token ONLY to <c>http://127.0.0.1:&lt;port&gt;/…</c>. A request to any
///    other host — a LAN address, a remote origin, an <c>https</c> URL — is never loopback, so the
///    token is never attached to it and can never leak off the machine.
/// </summary>
public static class LoopbackSecurity
{
    /// <summary>Canonical loopback host literal. Not <c>localhost</c>: that resolves via DNS.</summary>
    public const string LoopbackHost = "127.0.0.1";

    /// <summary>Generates a fresh desktop token: 32 CSPRNG bytes as lowercase 64-hex.</summary>
    public static string GenerateDesktopToken()
    {
        byte[] bytes = RandomNumberGenerator.GetBytes(32);
        return Convert.ToHexString(bytes).ToLowerInvariant();
    }

    /// <summary>
    /// True only for <c>http://127.0.0.1:{expectedPort}</c>. Rejects <c>localhost</c> (DNS ambiguity),
    /// any non-loopback host (<c>192.168.1.50</c>, <c>evil.example.com</c>), any other port, and any
    /// scheme other than plain <c>http</c> (a local TLS endpoint would be a different deployment).
    /// </summary>
    public static bool IsLoopbackOrigin(Uri uri, int expectedPort)
    {
        if (uri is null)
        {
            return false;
        }

        return uri.Scheme == Uri.UriSchemeHttp
            && string.Equals(uri.Host, LoopbackHost, StringComparison.Ordinal)
            && uri.Port == expectedPort
            && expectedPort > 0
            && expectedPort <= 65535;
    }

    /// <summary>Parses then validates; a malformed URI is simply not loopback.</summary>
    public static bool IsLoopbackOrigin(string uriText, int expectedPort)
    {
        return Uri.TryCreate(uriText, UriKind.Absolute, out Uri? parsed)
            && IsLoopbackOrigin(parsed, expectedPort);
    }

    /// <summary>
    /// Timing-safe token comparison. Length is compared first (it is not secret), then the bytes are
    /// compared with <see cref="CryptographicOperations.FixedTimeEquals"/>.
    /// </summary>
    public static bool TokensMatch(string expected, string provided)
    {
        if (string.IsNullOrEmpty(expected) || string.IsNullOrEmpty(provided))
        {
            return false;
        }

        byte[] expectedBytes = Encoding.UTF8.GetBytes(expected);
        byte[] providedBytes = Encoding.UTF8.GetBytes(provided);
        if (expectedBytes.Length != providedBytes.Length)
        {
            return false;
        }

        return CryptographicOperations.FixedTimeEquals(expectedBytes, providedBytes);
    }

    /// <summary>Stable mutex-safe key for a data directory (never exposes the path itself).</summary>
    public static string DataDirKey(string dataDir)
    {
        string normalized = Path.GetFullPath(dataDir).TrimEnd(Path.DirectorySeparatorChar).ToLowerInvariant();
        byte[] digest = SHA256.HashData(Encoding.UTF8.GetBytes(normalized));
        return Convert.ToHexString(digest)[..16].ToLowerInvariant();
    }
}

using OneFPA.Host;
using Xunit;

namespace OneFPA.Host.Tests;

/// <summary>
/// Host security contract (<c>WI-0097A</c>, <c>DESK1</c>, <c>SEC3</c>, <c>SEC4</c>).
///
/// These tests never touch the network or the real registry: they cover the pure decisions the host
/// makes (token entropy, loopback-only origins, DPAPI round trip, single-instance lock) plus the
/// sidecar contract shape.
/// </summary>
public sealed class HostSecurityTests
{
    [Fact]
    public void DesktopToken_Is256BitLowercaseHex_AndUnique()
    {
        HashSet<string> seen = new HashSet<string>(StringComparer.Ordinal);
        for (int i = 0; i < 32; i++)
        {
            string token = LoopbackSecurity.GenerateDesktopToken();
            Assert.Equal(64, token.Length);
            Assert.Matches("^[0-9a-f]{64}$", token);
            Assert.True(seen.Add(token), "SIDECAR_TOKEN_REUSED: two generated tokens collided.");
        }
    }

    [Theory]
    [InlineData("http://127.0.0.1:43123/", 43123, true)]
    [InlineData("http://127.0.0.1:43123/api/companies", 43123, true)]
    [InlineData("http://192.168.1.50:43123/", 43123, false)]
    [InlineData("http://127.0.0.1:43124/", 43123, false)]
    [InlineData("https://127.0.0.1:43123/", 43123, false)]
    [InlineData("http://localhost:43123/", 43123, false)]
    [InlineData("http://evil.example.com:43123/", 43123, false)]
    [InlineData("http://127.0.0.1/", 80, true)]
    public void IsLoopbackOrigin_OnlyAcceptsExactLoopbackHttpPort(string uri, int port, bool expected)
    {
        Assert.Equal(expected, LoopbackSecurity.IsLoopbackOrigin(uri, port));
        Assert.Equal(expected, LoopbackSecurity.IsLoopbackOrigin(new Uri(uri), port));
    }

    [Fact]
    public void TokensMatch_IsLengthAndContentStrict()
    {
        string token = LoopbackSecurity.GenerateDesktopToken();
        Assert.True(LoopbackSecurity.TokensMatch(token, token));
        Assert.False(LoopbackSecurity.TokensMatch(token, token[..^1]));
        Assert.False(LoopbackSecurity.TokensMatch(token, token.ToUpperInvariant()));
        Assert.False(LoopbackSecurity.TokensMatch(string.Empty, token));
        Assert.False(LoopbackSecurity.TokensMatch(token, string.Empty));
    }

    [Fact]
    public void DpapiVault_EncryptsAtRest_AndRoundTrips()
    {
        string directory = Path.Combine(Path.GetTempPath(), "onefpa-vault-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(directory);
        try
        {
            string vaultPath = Path.Combine(directory, "vault.dat");
            DpapiSecretVault vault = new DpapiSecretVault(vaultPath);
            const string secret = "top-secret-loopback-token-value";

            vault.SaveSecret("desktop_token", secret);
            Assert.Equal(secret, vault.ReadSecret("desktop_token"));
            Assert.Contains("desktop_token", vault.ListKeys());

            // The file on disk must never contain the plaintext secret.
            string raw = File.ReadAllText(vaultPath);
            Assert.DoesNotContain(secret, raw);
            Assert.DoesNotContain("top-secret", raw);

            Assert.True(vault.DeleteSecret("desktop_token"));
            Assert.Null(vault.ReadSecret("desktop_token"));
            Assert.False(vault.DeleteSecret("desktop_token"));

            Assert.Throws<ArgumentException>(() => vault.SaveSecret("", secret));
            Assert.Throws<ArgumentException>(() => vault.SaveSecret("k", ""));
        }
        finally
        {
            Directory.Delete(directory, true);
        }
    }

    [Fact]
    public void SingleInstanceGuard_SecondLockIsRefused()
    {
        string directory = Path.Combine(Path.GetTempPath(), "onefpa-lock-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(directory);
        try
        {
            using SingleInstanceGuard first = new SingleInstanceGuard(directory);
            Assert.True(first.IsFirstInstance);

            using SingleInstanceGuard second = new SingleInstanceGuard(directory);
            Assert.False(second.IsFirstInstance);

            // A different data directory is a different lock.
            using SingleInstanceGuard other = new SingleInstanceGuard(directory + "-other");
            Assert.True(other.IsFirstInstance);
        }
        finally
        {
            if (Directory.Exists(directory))
            {
                Directory.Delete(directory, true);
            }

            string other = directory + "-other";
            if (Directory.Exists(other))
            {
                Directory.Delete(other, true);
            }
        }
    }

    [Fact]
    public void SidecarContract_UsesEnvironmentForTheToken_AndAReadyLine()
    {
        // The token must never be reachable from the command line (process listing / crash dump).
        Assert.Equal("ONEFPA_READY_URL=", NodeSidecarSupervisor.ReadyPrefix);
        Assert.Equal("http://127.0.0.1:0", $"http://{LoopbackSecurity.LoopbackHost}:{0}");

        string source = File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..",
            "OneFPA.Host", "NodeSidecarSupervisor.cs"));
        Assert.Contains("ONEFPA_DESKTOP_TOKEN", source);
        Assert.Contains("startInfo.Environment", source);
        Assert.DoesNotContain("ArgumentList.Add(desktopToken)", source);
        Assert.Contains("ONEFPA_SHUTDOWN", source);
        Assert.Contains("Kill(entireProcessTree: true)", source);
    }

    [Fact]
    public void MainWindow_WiresLoopbackFilter_AndBlocksForeignNavigation()
    {
        string source = File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..",
            "OneFPA.Host", "MainWindow.cs"));
        Assert.Contains("AddWebResourceRequestedFilter(\"http://127.0.0.1:*/*\"", source);
        Assert.Contains("X-OneFPA-Desktop-Token", source);
        Assert.Contains("args.Cancel = true", source);
        Assert.Contains("NewWindowRequested", source);
    }
}

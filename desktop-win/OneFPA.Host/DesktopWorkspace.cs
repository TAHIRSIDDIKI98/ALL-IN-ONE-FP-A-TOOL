namespace OneFPA.Host;

/// <summary>
/// Desktop workspace layout (<c>WI-0097A</c>).
///
/// Everything the offline install writes lives under one directory so a backup (<c>WI-0095A</c>) or a
/// support bundle is a single folder copy:
/// <code>
/// %LOCALAPPDATA%\OneFPA\
///   data\      PGLite store (ONEFPA_DATA_DIR)
///   vault.dat  DPAPI ciphertext only
///   logs\      sidecar stdout/stderr
/// </code>
/// </summary>
public static class DesktopWorkspace
{
    public static string Root =>
        Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "OneFPA");

    public static string DataDirectory => Path.Combine(Root, "data");

    public static string LogDirectory => Path.Combine(Root, "logs");

    public static string VaultPath => Path.Combine(Root, "vault.dat");

    /// <summary>Creates the workspace directories if missing and returns the data directory.</summary>
    public static string EnsureLayout(string? overrideDataDir = null)
    {
        Directory.CreateDirectory(Root);
        Directory.CreateDirectory(LogDirectory);
        string dataDir = overrideDataDir ?? DataDirectory;
        Directory.CreateDirectory(dataDir);
        return dataDir;
    }

    /// <summary>Recovers the desktop token, generating and persisting one on first launch.</summary>
    public static string EnsureDesktopToken(DpapiSecretVault vault)
    {
        string? existing = vault.ReadSecret("desktop_token");
        if (!string.IsNullOrEmpty(existing))
        {
            return existing;
        }

        string token = LoopbackSecurity.GenerateDesktopToken();
        vault.SaveSecret("desktop_token", token);
        return token;
    }
}

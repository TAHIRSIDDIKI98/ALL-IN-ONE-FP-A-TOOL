using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace OneFPA.Host;

/// <summary>
/// DPAPI secret vault for the desktop shell (<c>WI-0097A</c>, <c>DESK1</c>, <c>SEC3</c>, <c>SEC4</c>).
///
/// The desktop build is offline-first and holds a loopback shared secret plus, optionally, the
/// operator's cloud credentials for optional sync (<c>WI-0098A</c>). Those values are stored as
/// **DPAPI ciphertext scoped to the current Windows user** (`DataProtectionScope.CurrentUser`), so
/// another user account on the same machine cannot read them and no plaintext secret is ever written
/// to disk.
///
/// The file itself is a JSON map of key → Base64(ciphertext). Entropy is a fixed app-scoped salt, which
/// binds the ciphertext to OneFP&A; the user scope is what makes it non-portable across accounts.
/// </summary>
public sealed class DpapiSecretVault
{
    private static readonly byte[] Entropy = Encoding.UTF8.GetBytes("OneFPA.Desktop.Vault.v1");

    private readonly string vaultPath;

    public DpapiSecretVault(string vaultPath)
    {
        this.vaultPath = vaultPath;
    }

    /// <summary>Default location: <c>%LOCALAPPDATA%\OneFPA\vault.dat</c>.</summary>
    public static string DefaultVaultPath =>
        Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "OneFPA",
            "vault.dat");

    public string VaultPath => vaultPath;

    /// <summary>Encrypts and stores <paramref name="value"/> under <paramref name="key"/>.</summary>
    public void SaveSecret(string key, string value)
    {
        if (string.IsNullOrWhiteSpace(key))
        {
            throw new ArgumentException("VAULT_KEY_REQUIRED: a secret key is required.", nameof(key));
        }

        if (string.IsNullOrEmpty(value))
        {
            throw new ArgumentException("VAULT_VALUE_REQUIRED: a secret value is required.", nameof(value));
        }

        byte[] ciphertext = ProtectedData.Protect(
            Encoding.UTF8.GetBytes(value),
            Entropy,
            DataProtectionScope.CurrentUser);

        Dictionary<string, string> secrets = Load();
        // Only Base64 ciphertext is ever persisted — never the plaintext.
        secrets[key] = Convert.ToBase64String(ciphertext);
        Persist(secrets);
    }

    /// <summary>Returns the decrypted secret, or null when absent.</summary>
    public string? ReadSecret(string key)
    {
        Dictionary<string, string> secrets = Load();
        if (!secrets.TryGetValue(key, out string? encoded) || encoded is null)
        {
            return null;
        }

        byte[] plaintext = ProtectedData.Unprotect(
            Convert.FromBase64String(encoded),
            Entropy,
            DataProtectionScope.CurrentUser);
        return Encoding.UTF8.GetString(plaintext);
    }

    /// <summary>Removes a secret. Returns true when something was removed.</summary>
    public bool DeleteSecret(string key)
    {
        Dictionary<string, string> secrets = Load();
        if (!secrets.Remove(key))
        {
            return false;
        }

        Persist(secrets);
        return true;
    }

    public IReadOnlyCollection<string> ListKeys()
    {
        return Load().Keys.ToList();
    }

    private Dictionary<string, string> Load()
    {
        if (!File.Exists(vaultPath))
        {
            return new Dictionary<string, string>(StringComparer.Ordinal);
        }

        string json = File.ReadAllText(vaultPath);
        if (string.IsNullOrWhiteSpace(json))
        {
            return new Dictionary<string, string>(StringComparer.Ordinal);
        }

        try
        {
            Dictionary<string, string>? parsed =
                JsonSerializer.Deserialize<Dictionary<string, string>>(json);
            return parsed ?? new Dictionary<string, string>(StringComparer.Ordinal);
        }
        catch (JsonException ex)
        {
            throw new InvalidDataException($"VAULT_CORRUPT: secret vault '{vaultPath}' is not valid JSON.", ex);
        }
    }

    private void Persist(Dictionary<string, string> secrets)
    {
        string? directory = Path.GetDirectoryName(vaultPath);
        if (!string.IsNullOrEmpty(directory))
        {
            Directory.CreateDirectory(directory);
        }

        string json = JsonSerializer.Serialize(secrets);
        string tempPath = $"{vaultPath}.{Guid.NewGuid():N}.tmp";
        File.WriteAllText(tempPath, json);
        File.Move(tempPath, vaultPath, overwrite: true);
    }
}

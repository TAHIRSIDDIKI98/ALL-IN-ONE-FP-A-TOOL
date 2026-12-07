using System.Globalization;
using System.Text;
using Microsoft.Win32;

namespace OneFPA.ExcelBridge;

/// <summary>
/// Zero-administrator Excel add-in sideloader for the desktop edition
/// (<c>WI-0097B</c>, <c>DESK2</c>, <c>CC1</c>, <c>CC2</c>, <c>TASTE4</c>).
///
/// A packaged install must never need UAC. Everything here therefore writes under
/// <c>HKEY_CURRENT_USER</c> and <c>%LOCALAPPDATA%</c> only:
/// <code>
/// %LOCALAPPDATA%\OneFPA\ExcelAddin\manifest.xml          the loopback manifest
/// %LOCALAPPDATA%\OneFPA\ExcelAddin\catalog\               the trusted catalog folder
/// HKCU\Software\Microsoft\Office\16.0\WEF\TrustedCatalogs\&lt;id&gt;   the catalog registration
/// </code>
/// There is deliberately no <c>HKLM</c> write and no elevation prompt anywhere in this class.
/// </summary>
public sealed class ExcelSideloader
{
    /// <summary>Stable catalog id (the WEF key name is a GUID; this one never changes per install).</summary>
    public const string CatalogId = "{2E1C6D1B-9B77-4E2A-9F3D-0F6A6A4C1E71}";

    private const string WeFCatalogKeyPath =
        @"Software\Microsoft\Office\16.0\WEF\TrustedCatalogs\" + CatalogId;

    private readonly string localAppData;

    public ExcelSideloader(string? localAppData = null)
    {
        this.localAppData = localAppData
            ?? Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
    }

    public string AddinDirectory => Path.Combine(localAppData, "OneFPA", "ExcelAddin");

    public string ManifestPath => Path.Combine(AddinDirectory, "manifest.xml");

    public string CatalogDirectory => Path.Combine(AddinDirectory, "catalog");

    /// <summary>
    /// Writes the manifest into the catalog folder. The caller supplies XML that was already built
    /// from <c>buildDesktopLoopbackExcelManifest</c> (the server only ever emits loopback origins), so
    /// this method validates the origin instead of trusting it.
    /// </summary>
    public string InstallManifest(string manifestXml, string loopbackOrigin)
    {
        if (!IsLoopbackOrigin(loopbackOrigin))
        {
            throw new ArgumentException(
                "SIDELOAD_ORIGIN_INVALID: the manifest may only reference http://127.0.0.1:<port>.",
                nameof(loopbackOrigin));
        }

        if (manifestXml.IndexOf(loopbackOrigin, StringComparison.Ordinal) < 0)
        {
            throw new ArgumentException(
                "SIDELOAD_MANIFEST_MISMATCH: the manifest does not reference the supplied loopback origin.",
                nameof(manifestXml));
        }

        System.Xml.XmlDocument xmlDoc = new System.Xml.XmlDocument();
        try
        {
            xmlDoc.LoadXml(manifestXml);
        }
        catch (System.Xml.XmlException ex)
        {
            throw new ArgumentException($"SIDELOAD_MANIFEST_INVALID_XML: {ex.Message}", nameof(manifestXml), ex);
        }

        System.Xml.XmlNodeList? locations = xmlDoc.GetElementsByTagName("SourceLocation");
        if (locations is null || locations.Count == 0)
        {
            throw new ArgumentException(
                "SIDELOAD_MANIFEST_MISSING_SOURCE: the manifest must declare at least one <SourceLocation>.",
                nameof(manifestXml));
        }

        foreach (System.Xml.XmlNode node in locations)
        {
            string? value = node.Attributes?["DefaultValue"]?.Value;
            if (string.IsNullOrWhiteSpace(value)
                || !System.Text.RegularExpressions.Regex.IsMatch(value, @"^http://127\.0\.0\.1:\d+(/|$)", System.Text.RegularExpressions.RegexOptions.CultureInvariant)
                || !value.StartsWith(loopbackOrigin, StringComparison.Ordinal))
            {
                throw new ArgumentException(
                    "SIDELOAD_REMOTE_ORIGIN: every <SourceLocation> in the desktop manifest must target the exact loopback origin.",
                    nameof(manifestXml));
            }
        }

        Directory.CreateDirectory(CatalogDirectory);
        File.WriteAllText(ManifestPath, manifestXml, new UTF8Encoding(encoderShouldEmitUTF8Identifier: false));

        // The catalog entry points at the folder; the manifest file name defines the add-in.
        string catalogManifestCopy = Path.Combine(CatalogDirectory, "onefpa-desktop.xml");
        File.Copy(ManifestPath, catalogManifestCopy, overwrite: true);
        return catalogManifestCopy;
    }

    /// <summary>
    /// Registers the catalog under <c>HKCU</c>. Returns false when Group Policy blocks the write rather
    /// than throwing, so the UI can print the exact manual step.
    /// </summary>
    public bool RegisterTrustedCatalog()
    {
        try
        {
            using RegistryKey? key = Registry.CurrentUser.CreateSubKey(WeFCatalogKeyPath, writable: true);
            if (key is null)
            {
                return false;
            }

            key.SetValue("Id", CatalogId, RegistryValueKind.String);
            key.SetValue("Url", CatalogDirectory, RegistryValueKind.String);
            // 1 == show in the add-in list without an admin-pushed policy.
            key.SetValue("Flags", 1, RegistryValueKind.DWord);
            return true;
        }
        catch (UnauthorizedAccessException)
        {
            return false;
        }
        catch (System.Security.SecurityException)
        {
            return false;
        }
    }

    /// <summary>Removes only the current user's registration and files. Never touches HKLM.</summary>
    public void Uninstall()
    {
        try
        {
            Registry.CurrentUser.DeleteSubKeyTree(WeFCatalogKeyPath, throwOnMissingSubKey: false);
        }
        catch (UnauthorizedAccessException)
        {
            // A locked-down machine keeps the (harmless, user-scoped) key; files are still removed.
        }

        if (Directory.Exists(AddinDirectory))
        {
            Directory.Delete(AddinDirectory, recursive: true);
        }
    }

    /// <summary>True only for <c>http://127.0.0.1:&lt;port&gt;</c> with a valid port.</summary>
    public static bool IsLoopbackOrigin(string origin)
    {
        if (!Uri.TryCreate(origin, UriKind.Absolute, out Uri? parsed))
        {
            return false;
        }

        return parsed.Scheme == Uri.UriSchemeHttp
            && string.Equals(parsed.Host, "127.0.0.1", StringComparison.Ordinal)
            && parsed.Port is > 0 and <= 65535
            && parsed.AbsolutePath == "/";
    }

    /// <summary>Human-readable status, with the exact manual fallback when the key write is refused.</summary>
    public string DescribeStatus(bool registered)
    {
        StringBuilder builder = new StringBuilder();
        builder.AppendLine(CultureInfo.InvariantCulture, $"Manifest: {ManifestPath}");
        builder.AppendLine(CultureInfo.InvariantCulture, $"Catalog:  {CatalogDirectory}");
        builder.AppendLine(
            registered
                ? "Trusted catalog registered for the current user (no administrator rights used)."
                : "Excel blocked the catalog key. Add the catalog folder manually: File > Options > Trust Center > Trusted Add-in Catalogs.");
        return builder.ToString();
    }
}

using System.Diagnostics;

namespace OneFPA.Host;

/// <summary>
/// WinForms entry point for the Windows 11 desktop shell (<c>WI-0097A</c>, <c>DESK1</c>).
///
/// Startup order matters: single-instance lock → workspace layout → DPAPI token → sidecar → window.
/// If a second instance starts against the same data directory it exits immediately rather than
/// opening the PGLite store twice.
/// </summary>
public static class Program
{
    [STAThread]
    public static int Main(string[] args)
    {
        ApplicationConfiguration.Initialize();

        string dataDir = DesktopWorkspace.EnsureLayout();
        using SingleInstanceGuard guard = new SingleInstanceGuard(dataDir);
        if (!guard.IsFirstInstance)
        {
            MessageBox.Show(
                "OneFP&A is already running.\n\nOnly one desktop copy may use a local workspace at a time.",
                "OneFP&A",
                MessageBoxButtons.OK,
                MessageBoxIcon.Information);
            return 0;
        }

        DpapiSecretVault vault = new DpapiSecretVault(DesktopWorkspace.VaultPath);
        string desktopToken = DesktopWorkspace.EnsureDesktopToken(vault);

        string baseDir = AppContext.BaseDirectory;
        string nodeExecutable = Path.Combine(baseDir, "node", "node.exe");
        string compiledEntryPoint = Path.Combine(baseDir, "server", "server", "index.js");
        string flatEntryPoint = Path.Combine(baseDir, "server", "index.js");
        string entryPoint = File.Exists(compiledEntryPoint) ? compiledEntryPoint : flatEntryPoint;
        if (!File.Exists(nodeExecutable) || !File.Exists(entryPoint))
        {
            MessageBox.Show(
                "The OneFP&A local engine is missing from this installation.\n\nReinstall the application.",
                "OneFP&A",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
            return 1;
        }

        try
        {
            using NodeSidecarSupervisor sidecar = NodeSidecarSupervisor
                .StartAsync(nodeExecutable, entryPoint, dataDir, desktopToken, workingDirectory: baseDir)
                .GetAwaiter()
                .GetResult();

            using MainWindow window = new MainWindow(sidecar.LoopbackOrigin, desktopToken, sidecar.Port);
            Application.Run(window);
            sidecar.StopAsync().GetAwaiter().GetResult();
            return 0;
        }
        catch (Exception error)
        {
            MessageBox.Show(
                $"OneFP&A could not start its local engine.\n\n{error.Message}",
                "OneFP&A",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
            return 1;
        }
    }
}

/// <summary>Diagnostics helper: writes host log lines next to the workspace.</summary>
internal static class HostLog
{
    public static void Write(string message)
    {
        try
        {
            Directory.CreateDirectory(DesktopWorkspace.LogDirectory);
            File.AppendAllText(
                Path.Combine(DesktopWorkspace.LogDirectory, "host.log"),
                $"{DateTime.UtcNow:O} {message}{Environment.NewLine}");
        }
        catch (IOException)
        {
            Debug.WriteLine(message);
        }
    }
}

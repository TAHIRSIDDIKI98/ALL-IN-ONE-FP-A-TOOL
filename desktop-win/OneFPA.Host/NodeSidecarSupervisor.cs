using System.Diagnostics;
using System.Text;

namespace OneFPA.Host;

/// <summary>
/// Supervises the bundled Node sidecar that hosts the API and the PGLite store
/// (<c>WI-0097A</c>, <c>DESK1</c>, <c>RES1</c>).
///
/// Contract with <c>server/index.ts</c> in desktop mode:
/// - the sidecar binds <c>127.0.0.1</c> on an ephemeral port and prints
///   <c>ONEFPA_READY_URL=http://127.0.0.1:&lt;port&gt;</c> once listening;
/// - the desktop token reaches it as <c>ONEFPA_DESKTOP_TOKEN</c> (environment, never argv, so it does
///   not appear in a process listing);
/// - on exit the host sends <c>ONEFPA_SHUTDOWN</c> on stdin, which makes the server close the HTTP
///   listener and flush the store, and waits up to <c>ShutdownTimeoutMs</c> for exit code 0 before
///   killing the tree.
/// </summary>
public sealed class NodeSidecarSupervisor : IAsyncDisposable
{
    public const string ReadyPrefix = "ONEFPA_READY_URL=";

    private readonly Process process;
    private readonly int startupTimeoutMs;
    private readonly int shutdownTimeoutMs;

    private NodeSidecarSupervisor(Process process, int port, int startupTimeoutMs, int shutdownTimeoutMs)
    {
        this.process = process;
        this.startupTimeoutMs = startupTimeoutMs;
        this.shutdownTimeoutMs = shutdownTimeoutMs;
        Port = port;
    }

    /// <summary>The port the sidecar reported on stdout (0 until started).</summary>
    public int Port { get; }

    public int StartupTimeoutMs => startupTimeoutMs;

    public int ShutdownTimeoutMs => shutdownTimeoutMs;

    public bool IsRunning => !process.HasExited;

    /// <summary>The origin the WebView2 host may navigate to and nothing else.</summary>
    public string LoopbackOrigin => $"http://{LoopbackSecurity.LoopbackHost}:{Port}";

    /// <summary>
    /// Starts the sidecar and waits for its ready line.
    /// </summary>
    /// <param name="nodeExecutable">Bundled <c>node.exe</c>.</param>
    /// <param name="entryPoint">Compiled <c>dist/server/index.js</c> (or <c>server/index.ts</c> under tsx).</param>
    /// <param name="dataDir">Persistent workspace directory passed as <c>ONEFPA_DATA_DIR</c>.</param>
    /// <param name="desktopToken">Loopback shared secret from <see cref="LoopbackSecurity.GenerateDesktopToken"/>.</param>
    public static async Task<NodeSidecarSupervisor> StartAsync(
        string nodeExecutable,
        string entryPoint,
        string dataDir,
        string desktopToken,
        int startupTimeoutMs = 30_000,
        int shutdownTimeoutMs = 5_000)
    {
        if (!LoopbackSecurity.TokensMatch(desktopToken, desktopToken))
        {
            throw new ArgumentException("SIDECAR_TOKEN_EMPTY: a desktop token is required.", nameof(desktopToken));
        }

        ProcessStartInfo startInfo = new ProcessStartInfo
        {
            FileName = nodeExecutable,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            RedirectStandardInput = true,
            UseShellExecute = false,
            CreateNoWindow = true,
            WorkingDirectory = Path.GetDirectoryName(Path.GetFullPath(entryPoint)) ?? Environment.CurrentDirectory,
        };
        startInfo.ArgumentList.Add(entryPoint);
        // The token travels in the environment, never on the command line.
        startInfo.Environment["ONEFPA_DESKTOP_MODE"] = "1";
        startInfo.Environment["ONEFPA_DESKTOP_TOKEN"] = desktopToken;
        startInfo.Environment["ONEFPA_DATA_DIR"] = dataDir;
        startInfo.Environment["PORT"] = "0";
        startInfo.Environment["HOST"] = LoopbackSecurity.LoopbackHost;
        startInfo.Environment["NODE_ENV"] = "production";

        Process process = new Process { StartInfo = startInfo };
        process.Start();

        TaskCompletionSource<int> ready = new TaskCompletionSource<int>(TaskCreationOptions.RunContinuationsAsynchronously);
        StringBuilder stderr = new StringBuilder();

        process.OutputDataReceived += (_, args) =>
        {
            if (args.Data is null)
            {
                return;
            }

            if (args.Data.StartsWith(ReadyPrefix, StringComparison.Ordinal))
            {
                string url = args.Data[ReadyPrefix.Length..];
                if (Uri.TryCreate(url, UriKind.Absolute, out Uri? parsed))
                {
                    ready.TrySetResult(parsed.Port);
                }
                else
                {
                    ready.TrySetException(new InvalidOperationException(
                        $"SIDECAR_BAD_URL: '{url}' is not an absolute loopback URL."));
                }
            }
        };
        process.ErrorDataReceived += (_, args) =>
        {
            if (args.Data is not null)
            {
                stderr.AppendLine(args.Data);
            }
        };

        process.BeginOutputReadLine();
        process.BeginErrorReadLine();

        Task<int> startup = await Task.WhenAny(ready.Task, process.WaitForExitAsync(), Task.Delay(startupTimeoutMs))
            .ConfigureAwait(false);

        if (startup == process.WaitForExitAsync())
        {
            throw new InvalidOperationException(
                $"SIDECAR_EXITED_EARLY: exit code {process.ExitCode}. {stderr}");
        }

        if (startup != ready.Task)
        {
            process.Kill(entireProcessTree: true);
            throw new TimeoutException(
                $"SIDECAR_START_TIMEOUT: no ready line within {startupTimeoutMs.ToString()} ms. {stderr}");
        }

        int port = await ready.Task.ConfigureAwait(false);
        return new NodeSidecarSupervisor(process, port, startupTimeoutMs, shutdownTimeoutMs);
    }

    /// <summary>
    /// Graceful shutdown: ask the server to flush and exit, wait up to
    /// <see cref="ShutdownTimeoutMs"/>, then kill the tree if it is still stuck.
    /// </summary>
    public async Task<bool> StopAsync()
    {
        if (process.HasExited)
        {
            return true;
        }

        try
        {
            await process.StandardInput.WriteLineAsync("ONEFPA_SHUTDOWN").ConfigureAwait(false);
            await process.StandardInput.FlushAsync().ConfigureAwait(false);
            process.StandardInput.Close();
        }
        catch (IOException)
        {
            // stdin already closed: fall through to the wait/kill path.
        }

        Task exit = process.WaitForExitAsync();
        Task delay = Task.Delay(shutdownTimeoutMs);
        Task finished = await Task.WhenAny(exit, delay).ConfigureAwait(false);
        if (finished == delay)
        {
            process.Kill(entireProcessTree: true);
            return false;
        }

        return process.ExitCode == 0;
    }

    public async ValueTask DisposeAsync()
    {
        try
        {
            await StopAsync().ConfigureAwait(false);
        }
        finally
        {
            process.Dispose();
        }
    }
}

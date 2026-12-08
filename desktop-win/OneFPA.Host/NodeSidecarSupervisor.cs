using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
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
/// - when bundled, <c>ONEFPA_DOTNET_BRIDGE</c> points to <c>compute/OneFPA.Compute.exe</c>;
/// - on Windows, a Job Object (<c>JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE</c>) ensures the sidecar is torn down
///   with the host even on an abrupt termination;
/// - on exit the host sends <c>ONEFPA_SHUTDOWN</c> on stdin, which makes the server close the HTTP
///   listener and flush the store, and waits up to <c>ShutdownTimeoutMs</c> for exit code 0 before
///   killing the tree.
/// </summary>
public sealed class NodeSidecarSupervisor : IAsyncDisposable
{
    public const string ReadyPrefix = "ONEFPA_READY_URL=";

    private readonly Process process;
    private readonly IntPtr jobHandle;
    private readonly int startupTimeoutMs;
    private readonly int shutdownTimeoutMs;

    private NodeSidecarSupervisor(Process process, IntPtr jobHandle, int port, int startupTimeoutMs, int shutdownTimeoutMs)
    {
        this.process = process;
        this.jobHandle = jobHandle;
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
    public static async Task<NodeSidecarSupervisor> StartAsync(
        string nodeExecutable,
        string entryPoint,
        string dataDir,
        string desktopToken,
        int startupTimeoutMs = 30_000,
        int shutdownTimeoutMs = 5_000,
        string? workingDirectory = null)
    {
        if (!LoopbackSecurity.TokensMatch(desktopToken, desktopToken))
        {
            throw new ArgumentException("SIDECAR_TOKEN_EMPTY: a desktop token is required.", nameof(desktopToken));
        }

        string resolvedWorkingDirectory = !string.IsNullOrWhiteSpace(workingDirectory)
            ? workingDirectory
            : AppContext.BaseDirectory;

        ProcessStartInfo startInfo = new ProcessStartInfo
        {
            FileName = nodeExecutable,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            RedirectStandardInput = true,
            UseShellExecute = false,
            CreateNoWindow = true,
            WorkingDirectory = resolvedWorkingDirectory,
        };
        startInfo.ArgumentList.Add(entryPoint);
        // The token travels in the environment, never on the command line.
        startInfo.Environment["ONEFPA_DESKTOP_MODE"] = "1";
        startInfo.Environment["ONEFPA_DESKTOP_TOKEN"] = desktopToken;
        startInfo.Environment["ONEFPA_DATA_DIR"] = dataDir;
        startInfo.Environment["PORT"] = "0";
        startInfo.Environment["HOST"] = LoopbackSecurity.LoopbackHost;
        startInfo.Environment["NODE_ENV"] = "production";

        string bundledComputeExe = Path.Combine(AppContext.BaseDirectory, "compute", "OneFPA.Compute.exe");
        string bundledComputeUnix = Path.Combine(AppContext.BaseDirectory, "compute", "OneFPA.Compute");
        if (File.Exists(bundledComputeExe))
        {
            startInfo.Environment["ONEFPA_DOTNET_BRIDGE"] = bundledComputeExe;
        }
        else if (File.Exists(bundledComputeUnix))
        {
            startInfo.Environment["ONEFPA_DOTNET_BRIDGE"] = bundledComputeUnix;
        }

        Process process = new Process { StartInfo = startInfo };
        process.Start();

        IntPtr jobHandle = BindKillOnCloseJobIfWindows(process);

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

        Task exitTask = process.WaitForExitAsync();
        Task timeoutTask = Task.Delay(startupTimeoutMs);
        Task completed = await Task.WhenAny(ready.Task, exitTask, timeoutTask).ConfigureAwait(false);

        if (completed == exitTask)
        {
            ReleaseJobHandle(jobHandle);
            throw new InvalidOperationException(
                $"SIDECAR_EXITED_EARLY: exit code {process.ExitCode}. {stderr}");
        }

        if (completed != ready.Task)
        {
            process.Kill(entireProcessTree: true);
            ReleaseJobHandle(jobHandle);
            throw new TimeoutException(
                $"SIDECAR_START_TIMEOUT: no ready line within {startupTimeoutMs.ToString()} ms. {stderr}");
        }

        int port = await ready.Task.ConfigureAwait(false);
        return new NodeSidecarSupervisor(process, jobHandle, port, startupTimeoutMs, shutdownTimeoutMs);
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
            ReleaseJobHandle(jobHandle);
            process.Dispose();
        }
    }

    private static IntPtr BindKillOnCloseJobIfWindows(Process child)
    {
        if (!OperatingSystem.IsWindows())
        {
            return IntPtr.Zero;
        }

        IntPtr job = CreateJobObjectW(IntPtr.Zero, null);
        if (job == IntPtr.Zero)
        {
            return IntPtr.Zero;
        }

        try
        {
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION
            {
                BasicLimitInformation = new JOBOBJECT_BASIC_LIMIT_INFORMATION
                {
                    LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
                },
            };
            int size = Marshal.SizeOf<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>();
            IntPtr ptr = Marshal.AllocHGlobal(size);
            try
            {
                Marshal.StructureToPtr(info, ptr, false);
                if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, ptr, (uint)size))
                {
                    throw new Win32Exception(Marshal.GetLastWin32Error());
                }
            }
            finally
            {
                Marshal.FreeHGlobal(ptr);
            }

            if (!AssignProcessToJobObject(job, child.Handle))
            {
                throw new Win32Exception(Marshal.GetLastWin32Error());
            }

            return job;
        }
        catch
        {
            CloseHandle(job);
            return IntPtr.Zero;
        }
    }

    private static void ReleaseJobHandle(IntPtr jobHandle)
    {
        if (jobHandle != IntPtr.Zero && OperatingSystem.IsWindows())
        {
            CloseHandle(jobHandle);
        }
    }

    private const int JobObjectExtendedLimitInformation = 9;
    private const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_BASIC_LIMIT_INFORMATION
    {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct IO_COUNTERS
    {
        public ulong ReadOperationCount;
        public ulong WriteOperationCount;
        public ulong OtherOperationCount;
        public ulong ReadTransferCount;
        public ulong WriteTransferCount;
        public ulong OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateJobObjectW(IntPtr lpJobAttributes, string? lpName);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(
        IntPtr hJob,
        int jobObjectInfoClass,
        IntPtr lpJobObjectInfo,
        uint cbJobObjectInfoLength);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr hObject);
}

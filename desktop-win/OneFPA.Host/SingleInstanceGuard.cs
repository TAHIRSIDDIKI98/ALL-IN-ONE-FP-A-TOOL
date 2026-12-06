using System.Security.Cryptography;
using System.Text;

namespace OneFPA.Host;

/// <summary>
/// Single-instance guard for the desktop shell (<c>WI-0097A</c>).
///
/// Two copies of the host running against the same data directory would open the same PGLite store
/// twice and corrupt it, so the second launch must exit instead of starting a second sidecar. The
/// mutex name is a hash of the normalized data directory, scoped to the user session
/// (<c>Local\</c>) — never <c>Global\</c>, which would require elevation and leak across sessions.
/// </summary>
public sealed class SingleInstanceGuard : IDisposable
{
    private readonly Mutex mutex;
    private bool disposed;

    public SingleInstanceGuard(string dataDir)
    {
        string key = LoopbackSecurity.DataDirKey(dataDir);
        mutex = new Mutex(initiallyOwned: true, name: $@"Local\OneFPA_{key}", out bool createdNew);
        IsFirstInstance = createdNew;
    }

    /// <summary>True when this process owns the lock; false when another instance already runs.</summary>
    public bool IsFirstInstance { get; }

    public void Dispose()
    {
        if (disposed)
        {
            return;
        }

        disposed = true;
        if (IsFirstInstance)
        {
            try
            {
                mutex.ReleaseMutex();
            }
            catch (ApplicationException)
            {
                // Already released (defensive): the OS reclaims it when the process exits anyway.
            }
        }

        mutex.Dispose();
    }
}

using System.ComponentModel;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace OneFPA.Host;

/// <summary>
/// The only window of the desktop shell (<c>WI-0097A</c>, <c>DESK1</c>, <c>SEC3</c>, <c>SEC4</c>).
///
/// The window is a thin WebView2 frame around the local Node sidecar — no business logic, no
/// rendering of its own. Two security rules are enforced structurally:
/// 1. Navigation is confined to the loopback origin. A navigation attempt anywhere else is blocked
///    (a packaged build must never become an embedded browser).
/// 2. The desktop token header is added only for WebResource requests whose origin passes
///    <see cref="LoopbackSecurity.IsLoopbackOrigin(Uri, int)"/> — so the credential cannot be sent to
///    a third party even if a page tries to load one.
/// </summary>
public sealed class MainWindow : Form
{
    private readonly string loopbackOrigin;
    private readonly string desktopToken;
    private readonly int sidecarPort;
    private readonly WebView2 webView;

    public MainWindow(string loopbackOrigin, string desktopToken, int sidecarPort)
    {
        this.loopbackOrigin = loopbackOrigin;
        this.desktopToken = desktopToken;
        this.sidecarPort = sidecarPort;

        Text = "OneFP&A";
        Width = 1440;
        Height = 900;
        MinimumSize = new Size(1024, 720);
        StartPosition = FormStartPosition.CenterScreen;

        webView = new WebView2 { Dock = DockStyle.Fill };
        Controls.Add(webView);
    }

    /// <summary>True when <paramref name="uri"/> may be shown inside this shell.</summary>
    public bool IsNavigationAllowed(Uri? uri) =>
        uri is not null && LoopbackSecurity.IsLoopbackOrigin(uri, sidecarPort);

    /// <summary>
    /// Builds the request headers for one WebResource request: the token is attached only for a
    /// verified loopback origin on the sidecar port.
    /// </summary>
    public IReadOnlyDictionary<string, string> HeadersForRequest(string requestUri)
    {
        Dictionary<string, string> headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        if (LoopbackSecurity.IsLoopbackOrigin(requestUri, sidecarPort))
        {
            headers["X-OneFPA-Desktop-Token"] = desktopToken;
        }

        return headers;
    }

    protected override async void OnShown(EventArgs e)
    {
        base.OnShown(e);
        try
        {
            CoreWebView2Environment environment = await CoreWebView2Environment.CreateAsync(
                browserExecutableFolder: null,
                userDataFolder: Path.Combine(DesktopWorkspace.Root, "webview2"));
            await webView.EnsureCoreWebView2Async(environment);

            CoreWebView2 core = webView.CoreWebView2;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = false;

            // Rule 1: no navigation off the loopback origin.
            core.NavigationStarting += (_, args) =>
            {
                if (!IsNavigationAllowed(Uri.TryCreate(args.Uri, UriKind.Absolute, out Uri? target) ? target : null))
                {
                    args.Cancel = true;
                    HostLog.Write($"blocked_navigation uri={args.Uri}");
                }
            };

            // A new window would escape the frame; open it in a real browser instead of embedding it.
            core.NewWindowRequested += (_, args) =>
            {
                args.Handled = true;
                HostLog.Write($"blocked_new_window uri={args.Uri}");
            };

            // Rule 2: token only on verified loopback requests.
            core.AddWebResourceRequestedFilter("http://127.0.0.1:*/*", CoreWebView2WebResourceContext.All);
            core.WebResourceRequested += (_, args) =>
            {
                foreach (KeyValuePair<string, string> header in HeadersForRequest(args.Request.Uri))
                {
                    args.Request.Headers.SetHeader(header.Key, header.Value);
                }
            };

            webView.Source = new Uri(loopbackOrigin);
        }
        catch (Exception error)
        {
            HostLog.Write($"webview_init_failed {error.Message}");
            MessageBox.Show(
                "The OneFP&A window could not be initialised. The WebView2 runtime may be missing.",
                "OneFP&A",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
            Close();
        }
    }

    protected override void OnClosing(CancelEventArgs e)
    {
        HostLog.Write("window_closing");
        base.OnClosing(e);
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            webView.Dispose();
        }

        base.Dispose(disposing);
    }
}

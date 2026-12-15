using System.Diagnostics;
using System.Drawing;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace ShadowBridgeWin;

internal sealed class MainForm : Form
{
    private readonly WebView2 _webView = new() { Dock = DockStyle.Fill };
    private readonly NotifyIcon _trayIcon;
    private readonly HttpClient _http = new() { Timeout = TimeSpan.FromSeconds(4) };
    private readonly string _projectRoot;
    private readonly bool _silentLaunch;
    private Process? _serverProcess;
    private bool _exiting;
    private const string ApiBase = "http://127.0.0.1:17899";

    public MainForm(bool silentLaunch)
    {
        _silentLaunch = silentLaunch;
        _projectRoot = ResolveProjectRoot();

        Text = "ShadowBridge";
        Width = 1080;
        Height = 760;
        MinimumSize = new Size(720, 520);
        StartPosition = FormStartPosition.CenterScreen;
        BackColor = Color.FromArgb(11, 17, 32);

        Controls.Add(_webView);

        _trayIcon = new NotifyIcon
        {
            Text = "ShadowBridge · 局域网代理与本机代理中心",
            Icon = SystemIcons.Application,
            Visible = true,
            ContextMenuStrip = BuildTrayMenu(),
        };
        _trayIcon.DoubleClick += (_, _) => ShowMainWindow();

        FormClosing += OnFormClosing;
        Shown += async (_, _) => await InitializeAsync();
    }

    private static string ResolveProjectRoot()
    {
        var baseDir = AppContext.BaseDirectory;
        if (File.Exists(Path.Combine(baseDir, "server", "server.mjs")))
            return baseDir;
        var parent = Directory.GetParent(baseDir.TrimEnd(Path.DirectorySeparatorChar))?.FullName;
        if (parent != null && File.Exists(Path.Combine(parent, "server", "server.mjs")))
            return parent;
        return baseDir;
    }

    private ContextMenuStrip BuildTrayMenu()
    {
        var menu = new ContextMenuStrip();
        menu.Items.Add("显示 ShadowBridge 主窗口", null, (_, _) => ShowMainWindow());
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("⚡ 一键优选最快节点", null, async (_, _) => await PostJsonAsync("/api/auto-select", "{}"));
        menu.Items.Add("开启 Windows 本机系统代理", null, async (_, _) => await PostJsonAsync("/api/system-proxy", "{\"enabled\":true}"));
        menu.Items.Add("关闭 Windows 本机系统代理", null, async (_, _) => await PostJsonAsync("/api/system-proxy", "{\"enabled\":false}"));
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("在外部浏览器打开", null, (_, _) => Process.Start(new ProcessStartInfo(ApiBase) { UseShellExecute = true }));
        menu.Items.Add("退出 ShadowBridge", null, (_, _) => ExitApplication());
        return menu;
    }

    private async Task InitializeAsync()
    {
        if (_silentLaunch)
        {
            Hide();
        }

        await EnsureBackendRunningAsync();

        try
        {
            var userDataDir = Path.Combine(_projectRoot, "runtime", "webview2");
            Directory.CreateDirectory(userDataDir);
            var env = await CoreWebView2Environment.CreateAsync(null, userDataDir);
            await _webView.EnsureCoreWebView2Async(env);
            _webView.DefaultBackgroundColor = Color.FromArgb(11, 17, 32);
            _webView.Source = new Uri(ApiBase);
        }
        catch (Exception ex)
        {
            MessageBox.Show(
                $"未能初始化系统 WebView2 组件，将自动在默认浏览器打开控制台。\n原因：{ex.Message}",
                "ShadowBridge",
                MessageBoxButtons.OK,
                MessageBoxIcon.Information
            );
            Process.Start(new ProcessStartInfo(ApiBase) { UseShellExecute = true });
        }
    }

    private async Task EnsureBackendRunningAsync()
    {
        if (await IsBackendAliveAsync()) return;

        var serverScript = Path.Combine(_projectRoot, "server", "server.mjs");
        if (!File.Exists(serverScript)) return;

        var bundledNode = Path.Combine(_projectRoot, "node", "node.exe");
        var nodeExe = File.Exists(bundledNode) ? bundledNode : "node";

        var psi = new ProcessStartInfo
        {
            FileName = nodeExe,
            Arguments = $"\"{serverScript}\"",
            WorkingDirectory = _projectRoot,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };

        var coreExe = Path.Combine(_projectRoot, "cores", "mihomo.exe");
        if (File.Exists(coreExe))
        {
            psi.Environment["SHADOWBRIDGE_MIHOMO_BIN"] = coreExe;
        }

        _serverProcess = Process.Start(psi);

        for (var i = 0; i < 30; i++)
        {
            if (await IsBackendAliveAsync()) break;
            await Task.Delay(300);
        }
    }

    private async Task<bool> IsBackendAliveAsync()
    {
        try
        {
            using var resp = await _http.GetAsync($"{ApiBase}/api/status");
            return resp.IsSuccessStatusCode;
        }
        catch
        {
            return false;
        }
    }

    private async Task PostJsonAsync(string path, string json)
    {
        try
        {
            using var content = new StringContent(json, Encoding.UTF8, "application/json");
            await _http.PostAsync($"{ApiBase}{path}", content);
        }
        catch
        {
            // ignore
        }
    }

    private void ShowMainWindow()
    {
        Show();
        WindowState = FormWindowState.Normal;
        Activate();
    }

    private void OnFormClosing(object? sender, FormClosingEventArgs e)
    {
        if (!_exiting && e.CloseReason == CloseReason.UserClosing)
        {
            e.Cancel = true;
            Hide();
            return;
        }
        CleanupBackend();
    }

    private void CleanupBackend()
    {
        try
        {
            // 通知后端优雅关闭系统代理（最多等 1.5 秒）
            PostJsonAsync("/api/system-proxy", "{\"enabled\":false}").Wait(1500);
        }
        catch
        {
            // ignore
        }

        try
        {
            if (_serverProcess != null && !_serverProcess.HasExited)
            {
                _serverProcess.Kill(entireProcessTree: true);
            }
        }
        catch
        {
            // ignore
        }
    }

    private void ExitApplication()
    {
        _exiting = true;
        _trayIcon.Visible = false;
        CleanupBackend();
        Application.Exit();
    }
}

internal static class Program
{
    [STAThread]
    private static void Main(string[] args)
    {
        ApplicationConfiguration.Initialize();
        var silent = args.Any(a => a.Equals("--silent", StringComparison.OrdinalIgnoreCase));
        Application.Run(new MainForm(silent));
    }
}

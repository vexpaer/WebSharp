using System;
using System.IO;
using System.Linq;
using System.Text;
using System.Drawing;
using System.Reflection;
using System.Diagnostics;
using System.Globalization;
using System.Windows.Forms;
using System.Threading.Tasks;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Web.Script.Serialization;
using Microsoft.Win32;
using Map = System.Collections.Generic.Dictionary<string, object>;

internal class Setup : Form {
    static readonly bool IsZh = CultureInfo.CurrentUICulture.TwoLetterISOLanguageName.Equals("zh", StringComparison.OrdinalIgnoreCase);
    static readonly string UiFont = IsZh ? "Microsoft YaHei UI" : "Segoe UI";
    static string L(string zh, string en) { return IsZh ? zh : en; }

    [DllImport("user32.dll")]
    static extern bool SetProcessDPIAware();

    [DllImport("user32.dll")]
    static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    [DllImport("dwmapi.dll")]
    static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

    static readonly Color LightBg = Color.FromArgb(255, 255, 255);
    static readonly Color DarkBg = Color.FromArgb(22, 22, 31);
    static readonly Color Ink = Color.FromArgb(27, 27, 36);
    static readonly Color Gray = Color.FromArgb(95, 94, 112);
    static readonly Color Accent = Color.FromArgb(86, 72, 216);

    readonly Runtime runtime;
    readonly JavaScriptSerializer json = new JavaScriptSerializer();
    readonly bool darkTheme;
    readonly bool allowWebView;
    WebView2Host webView;
    bool webViewActive;
    bool busy;
    bool polling;
    long mutation;
    readonly Dictionary<string, Button> fbActions = new Dictionary<string, Button>();
    bool fallbackBuilt;

    // Minimal native WinForms fallback controls (used only if WebView2 Runtime is absent or disabled in offscreen tests).
    Label fbStatus;
    Button fbPrimary;
    Button fbSecondary;
    Button fbUninstall;
    readonly List<CheckBox> fbBrowsers = new List<CheckBox>();

    static bool DetectDarkTheme() {
        try {
            object val = Registry.GetValue(@"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize", "AppsUseLightTheme", 1);
            if (val is int) return ((int)val) == 0;
        } catch { }
        return false;
    }

    static string LoadEmbeddedHtml() {
        using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("manager_ui")) {
            if (stream == null) return null;
            using (var reader = new StreamReader(stream, Encoding.UTF8))
                return reader.ReadToEnd();
        }
    }

    static string WebViewUserDataDir() {
        return Path.Combine(Path.GetTempPath(), "WebSharp-Manager-WV2");
    }

    static float GetDpiScale() {
        try {
            using (var g = Graphics.FromHwnd(IntPtr.Zero)) {
                if (g.DpiX > 0) return g.DpiX / 96.0f;
            }
        } catch { }
        return 1.0f;
    }

    internal Setup(Runtime rt) : this(rt, true) { }

    internal Setup(Runtime rt, bool enableWebView) {
        runtime = rt;
        allowWebView = enableWebView;
        darkTheme = DetectDarkTheme();
        AutoScaleMode = AutoScaleMode.None;
        Text = "Web#";
        StartPosition = FormStartPosition.CenterScreen;
        try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }
        float scale = GetDpiScale();
        int targetW = (int)Math.Round(880 * scale);
        int targetH = (int)Math.Round(580 * scale);
        int minW = (int)Math.Round(740 * scale);
        int minH = (int)Math.Round(480 * scale);
        try {
            var work = Screen.PrimaryScreen.WorkingArea;
            if (work.Width > 0 && work.Height > 0) {
                targetW = Math.Min(targetW, (int)(work.Width * 0.88));
                targetH = Math.Min(targetH, (int)(work.Height * 0.88));
                minW = Math.Min(minW, targetW);
                minH = Math.Min(minH, targetH);
            }
        } catch { }
        ClientSize = new Size(targetW, targetH);
        MinimumSize = new Size(minW, minH);
        BackColor = darkTheme ? DarkBg : LightBg;
        FormClosing += (s, e) => {
            if (busy) { e.Cancel = true; return; }
            if (webView != null) { webView.Dispose(); webView = null; }
        };
        Resize += (s, e) => { if (webView != null) webView.Resize(); };
        Move += (s, e) => { if (webView != null) webView.NotifyMoved(); };
        if (!allowWebView) BuildFallbackUi();
    }

    protected override void OnHandleCreated(EventArgs e) {
        base.OnHandleCreated(e);
        try {
            int dark = darkTheme ? 1 : 0;
            // DWMWA_USE_IMMERSIVE_DARK_MODE = 20 (Win10 20H1+/Win11), 19 (older Win10)
            if (DwmSetWindowAttribute(Handle, 20, ref dark, sizeof(int)) != 0)
                DwmSetWindowAttribute(Handle, 19, ref dark, sizeof(int));
        } catch { }
    }

    protected override void OnShown(EventArgs e) {
        base.OnShown(e);
        if (!allowWebView || webView != null) return;
        string html = LoadEmbeddedHtml();
        if (String.IsNullOrEmpty(html)) {
            BuildFallbackUi();
            return;
        }
        var bg = darkTheme
            ? new WebView2Host.CoreWebView2Color { A = 255, R = 22, G = 22, B = 31 }
            : new WebView2Host.CoreWebView2Color { A = 255, R = 255, G = 255, B = 255 };
        webView = new WebView2Host(this, bg, OnWebMessage, OnWebReady, OnWebFallback);
        if (!webView.Start(WebViewUserDataDir(), html)) {
            BuildFallbackUi();
        }
    }

    void OnWebReady() {
        webViewActive = true;
        if (fallbackBuilt) {
            Controls.Clear();
            fallbackBuilt = false;
        }
        webView.Resize();
    }

    void OnWebFallback(string reason) {
        webViewActive = false;
        if (!IsDisposed) BuildFallbackUi();
    }

    Map BuildSnapshot() {
        return runtime.GetStatusSnapshot(darkTheme);
    }

    void SendReply(string id, bool ok, string message, string error, Map state, string latestVersion = null) {
        if (webView == null || !webView.IsReady) return;
        var reply = new Map {
            { "type", "reply" },
            { "id", id ?? "" },
            { "ok", ok }
        };
        if (!String.IsNullOrEmpty(message)) reply["message"] = message;
        if (!String.IsNullOrEmpty(error)) reply["error"] = error;
        if (state != null) reply["state"] = state;
        if (latestVersion != null) reply["latestVersion"] = latestVersion;
        webView.PostJson(json.Serialize(reply));
    }

    void SendState() {
        if (webView == null || !webView.IsReady) return;
        webView.PostJson(json.Serialize(new Map { { "type", "state" }, { "state", BuildSnapshot() } }));
    }

    static bool GetBool(Map m, string key, bool fallback) {
        if (m == null || !m.ContainsKey(key) || m[key] == null) return fallback;
        if (m[key] is bool) return (bool)m[key];
        return fallback;
    }

    static string GetString(Map m, string key) {
        if (m == null || !m.ContainsKey(key) || m[key] == null) return "";
        return m[key].ToString();
    }

    async void OnWebMessage(string rawJson) {
        Map msg;
        try { msg = json.Deserialize<Map>(rawJson); }
        catch { return; }
        if (msg == null) return;
        string id = GetString(msg, "id");
        string action = GetString(msg, "action");
        if (String.IsNullOrEmpty(action)) return;

        if (action == "ready" || action == "poll" || action == "pollBrowsers") {
            if (busy || polling) { SendReply(id, true, null, null, null); return; }
            long started = mutation;
            polling = true;
            try {
                var snap = await Task.Run(() => action == "pollBrowsers" ? runtime.BrowserSnapshot() : BuildSnapshot());
                SendReply(id, true, null, null, busy || mutation != started ? null : snap);
            } catch (Exception ex) {
                SendReply(id, false, null, ex.Message, null);
            } finally { polling = false; }
            return;
        }
        if ((action == "openExtensions" || action == "openLocalExt" || action == "openStore" || action == "reloadBrowser" ||
             action == "setBrowser") && !Runtime.Browsers.Contains(GetString(msg, "browser"))) {
            SendReply(id, false, null, "Unknown browser", null);
            return;
        }
        if (action == "openGuide") {
            OpenUrl(GetString(msg, "engine") == "firefox"
                ? "https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/"
                : "https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked");
            SendReply(id, true, null, null, null);
            return;
        }
        if (action == "checkUpdate") {
            try {
                // Release metadata is independent of the local runtime snapshot.
                var release = await Task.Run(() => runtime.CheckLatestRelease());
                SendReply(id, true, null, null, null, release["latestVersion"] as string);
            } catch (Exception ex) {
                SendReply(id, false, null, ex.Message, null);
            }
            return;
        }
        if (action == "openRelease") {
            OpenUrl(Runtime.ReleasesLatestPage);
            SendReply(id, true, null, null, null);
            return;
        }
        if (action == "openDir") {
            try {
                if (!Directory.Exists(runtime.Root)) Directory.CreateDirectory(runtime.Root);
                Process.Start("explorer.exe", "\"" + runtime.Root + "\"");
                SendReply(id, true, null, null, null);
            } catch (Exception ex) {
                SendReply(id, false, null, ex.Message, null);
            }
            return;
        }
        if (action == "openExtensions") {
            var browser = GetString(msg, "browser");
            bool opened = OpenExtensionsPage(browser);
            SendReply(id, opened, null, opened ? null : L("请在浏览器中打开 ", "Open in the browser ") + Runtime.ExtensionsPageUrl(browser), null);
            return;
        }
        if (action == "openStore") {
            string browser = GetString(msg, "browser");
            OpenUrl(Runtime.StoreUrl(browser));
            SendReply(id, true, null, null, null);
            return;
        }
        if (action == "openLocalExt") {
            string browser = GetString(msg, "browser");
            HandleOpenLocalExtension(id, browser);
            return;
        }
        if (action == "copyDiag") {
            try {
                bool ok;
                string diag = await Task.Run(() => runtime.RunDoctorJson(out ok));
                Clipboard.SetText(diag);
                SendReply(id, true, null, null, null);
            } catch (Exception ex) {
                SendReply(id, false, null, ex.Message, null);
            }
            return;
        }
        if (action == "setOpt") {
            string key = GetString(msg, "key");
            try {
                await Task.Run(() => {
                    if (key == "loginAutoStart") runtime.SetLoginAutoStart(GetBool(msg, "value", false));
                    else if (key == "idleSleep") runtime.SetIdleSleep(GetBool(msg, "value", true));
                    else if (key == "langPref") runtime.SetLanguagePref(GetString(msg, "value"));
                });
                SendReply(id, true, null, null, BuildSnapshot());
            } catch (Exception ex) {
                SendReply(id, false, null, ex.Message, BuildSnapshot());
            }
            return;
        }

        if (busy) {
            SendReply(id, false, null, L("正在执行操作，请稍候。", "Another operation is in progress."), null);
            return;
        }
        mutation++;
        busy = true;
        string okMessage = null;
        string errMessage = null;
        try {
            if (action == "install") {
                bool loginStart = GetBool(msg, "loginAutoStart", false);
                bool idleSleep = GetBool(msg, "idleSleep", true);
                await Task.Run(() => { runtime.InstallAll(loginStart, idleSleep); runtime.Start(); });
            } else if (action == "start") {
                await Task.Run(() => runtime.Start());
            } else if (action == "restart") {
                await Task.Run(() => runtime.Restart());
            } else if (action == "sleep") {
                await Task.Run(() => runtime.StopSupervisor());
            } else if (action == "uninstall") {
                bool keepGrants = GetBool(msg, "keepGrants", true);
                await Task.Run(() => runtime.Uninstall(keepGrants));
            } else if (action == "reloadBrowser") {
                string browser = GetString(msg, "browser");
                if (await Task.Run(() => runtime.ReloadBrowser(browser)))
                    okMessage = L("已请求插件重载。请刷新使用中的网页。", "Reload requested. Refresh pages using Web#.");
                else
                    errMessage = L("未能向所有配置发送重载请求，请检查连接或打开扩展管理页。", "Could not request reload for all profiles. Check connections or open Extensions.");
            } else if (action == "setBrowser") {
                string browser = GetString(msg, "browser");
                bool enabled = GetBool(msg, "enabled", true);
                await Task.Run(() => runtime.SetBrowserBridge(browser, enabled));
                okMessage = enabled
                    ? L(browser + " 已开启连接", browser + " bridge enabled")
                    : L(browser + " 已关闭连接", browser + " bridge disabled");
            } else if (action == "bridgeAll") {
                await Task.Run(() => runtime.BridgeAllDetected());
            } else if (action == "doctor") {
                bool ok = false;
                string diag = await Task.Run(() => runtime.RunDoctorJson(out ok));
                if (ok) {
                    okMessage = L("健康检查通过", "Health check passed");
                } else if (diag.Contains("VERSION_MISMATCH")) {
                    errMessage = L("运行中的服务协议版本不匹配，请点击“立即更新”或“重启”。", "Running runtime protocol mismatch. Click Update or Restart.");
                } else if (diag.Contains("NOT_INSTALLED")) {
                    errMessage = L("安装文件不完整，请点击“修复”重新安装。", "Installation is incomplete. Click Repair to reinstall.");
                } else {
                    okMessage = L("服务未连接（可点击启动）", "Runtime is idle or disconnected");
                }
            }
        } catch (Exception ex) {
            errMessage = ex.Message;
        }
        Map finalSnap = null;
        try {
            finalSnap = await Task.Run(() => BuildSnapshot());
        } catch (Exception ex) {
            if (errMessage == null) errMessage = ex.Message;
        } finally {
            busy = false;
        }
        SendReply(id, errMessage == null, okMessage, errMessage, finalSnap);
    }

    void HandleOpenLocalExtension(string id, string browser) {
        if (browser == "Firefox") {
            if (!File.Exists(runtime.FirefoxPackage)) {
                using (var picker = new OpenFileDialog {
                    Title = L("选择本地 Firefox 扩展 (.xpi)", "Select local Firefox extension (.xpi)"),
                    Filter = L("Firefox 扩展 (*.xpi)|*.xpi", "Firefox Extension (*.xpi)|*.xpi")
                }) {
                    if (picker.ShowDialog(this) != DialogResult.OK) {
                        SendReply(id, true, null, null, null);
                        return;
                    }
                    try {
                        runtime.ImportLocalXpi(picker.FileName);
                    } catch (Exception ex) {
                        SendReply(id, false, null, ex.Message, null);
                        return;
                    }
                }
            }
            ShowExtensionFiles(id, browser, runtime.FirefoxPackage);
            return;
        }

        string folder = runtime.Folder(browser);
        if (!Directory.Exists(folder)) {
            SendReply(id, false, null, L("请先开启该浏览器的开关。", "Enable this browser first."), null);
            return;
        }
        ShowExtensionFiles(id, browser, folder);
    }

    void ShowExtensionFiles(string id, string browser, string path) {
        bool copied = false;
        try { Clipboard.SetText(path); copied = true; } catch { }
        var select = browser == "Firefox" ? "/select," : "";
        try { Process.Start("explorer.exe", select + "\"" + path + "\""); } catch { }
        var page = Runtime.ExtensionsPageUrl(browser);
        var message = copied ? L("已复制扩展路径。", "Extension path copied. ") : path + " ";
        message += OpenExtensionsPage(browser)
            ? L("请在扩展页加载。", "Load it on the extensions page.")
            : L("请在目标浏览器打开 " + page + " 并加载。", "Open " + page + " in your browser to load it.");
        if (webViewActive) SendReply(id, true, message, null, null);
        else MessageBox.Show(this, message);
    }

    static void OpenUrl(string url) {
        try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); }
        catch { }
    }

    internal bool OpenExtensionsPage(string browser) {
        var exe = Runtime.FindBrowserExe(browser);
        var url = Runtime.ExtensionsPageUrl(browser);
        if (exe != null) {
            try {
                Process.Start(new ProcessStartInfo(exe, url) { UseShellExecute = false });
                return true;
            } catch { }
        }
        return false;
    }

    // Minimal native WinForms fallback when WebView2 Runtime is unavailable or disabled in headless tests.
    void BuildFallbackUi() {
        if (fallbackBuilt || webViewActive) return;
        fallbackBuilt = true;
        Controls.Clear();
        BackColor = Color.White;
        fbBrowsers.Clear();

        var title = new Label {
            Text = "Web# Runtime Manager  v" + Runtime.Version,
            Font = new Font(UiFont, 20, FontStyle.Bold, GraphicsUnit.Pixel),
            ForeColor = Ink,
            Bounds = new Rectangle(32, 26, 680, 34)
        };
        Controls.Add(title);

        fbStatus = new Label {
            Font = new Font(UiFont, 14, GraphicsUnit.Pixel),
            ForeColor = Gray,
            Bounds = new Rectangle(32, 68, 680, 26)
        };
        Controls.Add(fbStatus);

        fbPrimary = MakeFallbackButton("", 32, 112, 168, true, OnFallbackPrimary);
        fbSecondary = MakeFallbackButton("", 212, 112, 126, false, OnFallbackSecondary);
        fbUninstall = MakeFallbackButton(L("卸载", "Uninstall"), 596, 112, 116, false, OnFallbackUninstall);
        Controls.Add(fbPrimary);
        Controls.Add(fbSecondary);
        Controls.Add(fbUninstall);

        int y = 180;
        AutoScroll = true;
        foreach (string b in Runtime.Browsers.Where(name => Runtime.FindBrowserExe(name) != null)) {
            string browser = b;
            var cb = new CheckBox {
                Text = "  " + browser,
                Tag = browser,
                Font = new Font(UiFont, 14, GraphicsUnit.Pixel),
                ForeColor = Ink,
                Bounds = new Rectangle(36, y, 220, 32),
                Cursor = Cursors.Hand
            };
            cb.Click += OnFallbackBrowserToggle;
            fbBrowsers.Add(cb);
            Controls.Add(cb);

            var extBtn = MakeFallbackButton(L("打开插件管理页面", "Open Extensions Page"), 280, y - 2, 180, false, (s, e) => OpenExtensionsPage(browser));
            extBtn.Height = 32;
            Controls.Add(extBtn);
            var reload = MakeFallbackButton(L("重新加载", "Reload"), 478, y - 2, 140, false,
                (s, e) => {
                    if (!runtime.ReloadBrowser(browser)) RefreshFallbackUi();
                });
            fbActions[browser] = reload;
            reload.Height = 32;
            Controls.Add(reload);
            y += 46;
        }
        Controls.Add(MakeFallbackButton(L("其他 Chromium 浏览器", "Other Chromium browsers"), 36, y, 220, false,
            (s, e) => HandleFallbackBrowser("Chromium")));
        Controls.Add(MakeFallbackButton(L("其他 Firefox 浏览器", "Other Firefox browsers"), 280, y, 220, false,
            (s, e) => HandleFallbackBrowser("Firefox")));
        RefreshFallbackUi();
    }

    void HandleFallbackBrowser(string browser) {
        try {
            runtime.SetBrowserBridge(browser, true);
            HandleOpenLocalExtension("", browser);
            RefreshFallbackUi();
        } catch (Exception ex) { MessageBox.Show(this, ex.Message); }
    }

    Button MakeFallbackButton(string text, int x, int y, int w, bool primary, EventHandler click) {
        var b = new Button {
            Text = text,
            Bounds = new Rectangle(x, y, w, 40),
            FlatStyle = FlatStyle.Flat,
            Cursor = Cursors.Hand,
            BackColor = primary ? Accent : Color.FromArgb(240, 238, 250),
            ForeColor = primary ? Color.White : Ink,
            Font = new Font(UiFont, 13, primary ? FontStyle.Bold : FontStyle.Regular, GraphicsUnit.Pixel)
        };
        b.FlatAppearance.BorderSize = 0;
        b.Click += click;
        return b;
    }

    internal void RefreshFallbackUi() {
        if (!fallbackBuilt) return;
        var snap = runtime.GetStatusSnapshot(false);
        bool installed = (bool)snap["installed"];
        bool corrupted = snap.ContainsKey("corrupted") && (bool)snap["corrupted"];
        bool running = (bool)snap["running"];
        bool healthy = snap.ContainsKey("healthy") && (bool)snap["healthy"];
        fbStatus.Text = corrupted
            ? L("安装文件不完整 · 点击下方修复并重新部署 Runtime", "Incomplete installation · Click below to repair Web# Runtime")
            : !installed
                ? L("未安装 · 点击下方一键安装并配置全部浏览器", "Not installed · Click below to install and configure browsers")
                : (running
                    ? (healthy
                        ? L("运行中 · Web# Runtime v" + snap["version"], "Running · Web# Runtime v" + snap["version"])
                        : L("服务异常 · 请点击重启或修复", "Unhealthy · Click Restart or Repair"))
                    : L("运行时休眠中，网页连接时自动唤醒", "Runtime asleep, wakes on demand"));
        fbPrimary.Text = corrupted ? L("修复 Runtime", "Repair Runtime") : (!installed ? L("安装 Runtime", "Install Runtime") : (running ? L("重启", "Restart") : L("启动", "Start")));
        fbSecondary.Text = L("休眠", "Sleep");
        fbSecondary.Visible = installed && running;
        fbUninstall.Visible = installed || corrupted;
        var list = snap["browsers"] as Map[];
        if (list != null) {
            foreach (var cb in fbBrowsers) {
                var match = list.FirstOrDefault(x => (string)x["id"] == (string)cb.Tag);
                cb.Enabled = installed && !busy;
                cb.Checked = match != null && (bool)match["bridged"];
                fbActions[(string)cb.Tag].Enabled = cb.Enabled && cb.Checked && GetBool(match,"canReload",false);
                string state = GetString(match,"connection");
                cb.BackColor = state == "connected" ? Color.Honeydew : state == "mismatch" ? Color.LemonChiffon : Color.WhiteSmoke;
                string text = state == "connected" ? L("已连接","Connected") :
                    state == "mismatch" ? L("版本不一致","Mismatch") : state == "missing" ? L("未安装","Not installed") :
                    state == "disconnected" ? L("已安装，未连接","Disconnected") : L("未确认","Unknown");
                cb.Text = "  " + cb.Tag + " · " + text;
            }
        }
    }

    async void OnFallbackPrimary(object sender, EventArgs e) {
        if (busy) return;
        busy = true;
        try {
            if (!runtime.IsInstalled) await Task.Run(() => { runtime.InstallAll(false, true); runtime.Start(); });
            else if (runtime.IsSupervisorRunning()) await Task.Run(() => runtime.Restart());
            else await Task.Run(() => runtime.Start());
        } catch (Exception ex) {
            MessageBox.Show(this, ex.Message, "Web#", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        } finally {
            busy = false;
            RefreshFallbackUi();
        }
    }

    async void OnFallbackSecondary(object sender, EventArgs e) {
        if (busy) return;
        busy = true;
        try { await Task.Run(() => runtime.StopSupervisor()); }
        catch (Exception ex) { MessageBox.Show(this, ex.Message, "Web#", MessageBoxButtons.OK, MessageBoxIcon.Warning); }
        finally { busy = false; RefreshFallbackUi(); }
    }

    async void OnFallbackUninstall(object sender, EventArgs e) {
        if (busy) return;
        if (MessageBox.Show(this, L("确认卸载 Web# Runtime？", "Uninstall Web# Runtime?"), "Web#", MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes) return;
        busy = true;
        try { await Task.Run(() => runtime.Uninstall(true)); }
        catch (Exception ex) { MessageBox.Show(this, ex.Message, "Web#", MessageBoxButtons.OK, MessageBoxIcon.Warning); }
        finally { busy = false; RefreshFallbackUi(); }
    }

    async void OnFallbackBrowserToggle(object sender, EventArgs e) {
        var cb = sender as CheckBox;
        if (cb == null || busy) return;
        busy = true;
        try { await Task.Run(() => runtime.SetBrowserBridge((string)cb.Tag, cb.Checked)); }
        catch (Exception ex) { MessageBox.Show(this, ex.Message, "Web#", MessageBoxButtons.OK, MessageBoxIcon.Warning); }
        finally { busy = false; RefreshFallbackUi(); }
    }

    static void EnableDpiAwareness() {
        try { SetProcessDpiAwarenessContext(new IntPtr(-4)); return; } catch { }
        try { SetProcessDPIAware(); } catch { }
    }

    [STAThread]
    static void Main() {
        EnableDpiAwareness();
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        var root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "WebSharp");
        bool first;
        using (var mutex = new System.Threading.Mutex(true, @"Local\WebSharpManager", out first)) {
            if (!first) {
                MessageBox.Show(L("Web# 管理器已在运行。", "Web# Runtime Manager is already open."), "Web#");
                return;
            }
            Application.Run(new Setup(new Runtime(root, false), true));
        }
    }
}

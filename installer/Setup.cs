using System;
using System.IO;
using System.Linq;
using System.Drawing;
using System.Diagnostics;
using System.Globalization;
using System.Windows.Forms;
using System.Threading.Tasks;
using System.Collections.Generic;
using Microsoft.Win32;

internal class Setup : Form {
    static readonly bool IsZh = CultureInfo.CurrentUICulture.TwoLetterISOLanguageName.Equals("zh", StringComparison.OrdinalIgnoreCase);
    static readonly string UiFont = IsZh ? "Microsoft YaHei UI" : "Segoe UI";
    static string L(string zh, string en) { return IsZh ? zh : en; }

    static readonly Color Ink = Color.FromArgb(27, 28, 36), Gray = Color.FromArgb(92, 95, 111), Accent = Color.FromArgb(92, 79, 226);
    readonly Runtime runtime;
    readonly List<CheckBox> boxes = new List<CheckBox>();
    string[] selected;
    int current;
    bool busy;
    readonly string[] names = { "Microsoft Edge", "Mozilla Firefox", "Opera", "Google Chrome" };
    readonly string[] pages = { "edge://extensions", "about:addons", "opera://extensions", "chrome://extensions" };
    static readonly string[] exes = { "msedge.exe", "firefox.exe", "opera.exe", "chrome.exe" };

    static string Find(int i) {
        var path = @"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\" + exes[i];
        foreach (string prefix in new[] { "HKEY_CURRENT_USER", "HKEY_LOCAL_MACHINE" }) {
            var file = (Registry.GetValue(prefix + @"\" + path, "", null) as string ?? "").Trim('"');
            if (File.Exists(file)) return file;
        }
        foreach (string basePath in new[] {
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData)
        }) {
            var file = Path.Combine(basePath, new[] { @"Microsoft\Edge\Application", @"Mozilla Firefox", @"Opera", @"Google\Chrome\Application" }[i], exes[i]);
            if (File.Exists(file)) return file;
        }
        var opera = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Programs\Opera\opera.exe");
        return i == 2 && File.Exists(opera) ? opera : null;
    }

    T Add<T>(T c, int x, int y, int w, int h, string text, int size, Color color, bool bold = false) where T : Control {
        c.SetBounds(x, y, w, h);
        c.Text = text;
        c.ForeColor = color;
        c.Font = new Font(UiFont, size, bold ? FontStyle.Bold : FontStyle.Regular, GraphicsUnit.Pixel);
        Controls.Add(c);
        return c;
    }

    Label Line(string text, int y, int size = 14, bool bold = false, int height = 30) {
        return Add(new Label { UseMnemonic = false }, 40, y, 540, height, text, size, bold ? Ink : Gray, bold);
    }

    Button Action(string title, int x, int y, int width, bool primary, EventHandler click) {
        var b = Add(new Button {
            FlatStyle = FlatStyle.Flat,
            Cursor = Cursors.Hand,
            BackColor = primary ? Accent : Color.FromArgb(241, 242, 247)
        }, x, y, width, 42, title, 14, primary ? Color.White : Ink, true);
        b.FlatAppearance.BorderSize = 0;
        b.Click += click;
        return b;
    }

    void Header(string step, string title, string sub) {
        while (Controls.Count > 0) Controls[0].Dispose();
        Add(new PictureBox { Image = Icon.ToBitmap(), SizeMode = PictureBoxSizeMode.Zoom }, 40, 30, 32, 32, "", 12, Ink);
        Add(new Label(), 82, 34, 240, 30, "Web#", 18, Ink, true);
        Add(new Label { TextAlign = ContentAlignment.MiddleRight }, 325, 30, 255, 32, step, 13, Gray);
        Line(title, 86, 26, true, 42);
        Line(sub, 134, 14, false, 46);
    }

    internal Setup(Runtime rt) {
        runtime = rt;
        AutoScaleMode = AutoScaleMode.None;
        Text = L("Web# 安装向导", "Web# Setup");
        StartPosition = FormStartPosition.CenterScreen;
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        ClientSize = new Size(620, 570);
        BackColor = Color.White;
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false;
        FormClosing += (s, e) => e.Cancel = busy;
        Choose();
    }

    internal void Choose() {
        Header(
            L("01   /   选择浏览器", "01   /   Choose Browsers"),
            L("在哪些浏览器中使用 Web#？", "Which browsers will use Web#?"),
            L("可多选。仅为当前用户安装，保留已有浏览器和任务记录。", "Select one or more. Installs per-user while keeping existing browser data and tasks.")
        );
        boxes.Clear();
        var next = Action(L("开始安装", "Install"), 428, 496, 152, true, Install);
        for (int i = 0; i < 4; i++) {
            var detected = Find(i) != null;
            var box = Add(new CheckBox {
                BackColor = Color.FromArgb(246, 247, 250),
                Padding = new Padding(14, 0, 0, 0),
                Cursor = Cursors.Hand,
                Tag = Runtime.Browsers[i]
            }, 40, 176 + i * 61, 540, 54, "   " + names[i], 16, Ink, true);
            var statusText = (detected ? L("已检测到", "Detected") : L("未检测到", "Not detected"))
                + "   ·   "
                + (i == 1
                    ? (runtime.HasPackage ? L("140+，正式安装", "140+, signed XPI") : L("140+，需已签名 XPI", "140+, signed XPI required"))
                    : L("加载已解压扩展", "Load unpacked extension"));
            var label = new Label {
                AutoSize = false,
                TextAlign = ContentAlignment.MiddleRight,
                Bounds = new Rectangle(205, 0, 315, 54),
                Font = new Font(UiFont, 13, GraphicsUnit.Pixel),
                ForeColor = Gray,
                Text = statusText
            };
            box.Controls.Add(label);
            label.Click += (s, e) => box.Checked = !box.Checked;
            boxes.Add(box);
            box.CheckedChanged += (s, e) => next.Enabled = boxes.Any(x => x.Checked);
        }
        next.EnabledChanged += (s, e) => next.BackColor = next.Enabled ? Accent : Color.FromArgb(225, 227, 237);
        next.Enabled = false;
        Line(
            L("登录 Windows 时自动启动 Web#。安装后需在浏览器确认一次站点与文件访问权限。",
              "Web# starts automatically when you sign in to Windows. Confirm site and file permissions once in each browser."),
            435, 13, false, 48
        );
        Action(L("取消", "Cancel"), 40, 496, 96, false, (s, e) => Close());
    }

    async void Install(object sender, EventArgs e) {
        selected = boxes.Where(b => b.Checked).Select(b => (string)b.Tag).ToArray();
        if (selected.Contains("Firefox") && !runtime.HasPackage) {
            using (var picker = new OpenFileDialog {
                Title = L("选择 Mozilla 签名的 Web# 扩展", "Select Mozilla-signed Web# extension"),
                Filter = L("Firefox 扩展 (*.xpi)|*.xpi", "Firefox Extension (*.xpi)|*.xpi")
            }) {
                if (picker.ShowDialog(this) != DialogResult.OK) return;
                runtime.ExternalPackage = picker.FileName;
            }
        }
        busy = true;
        Header(
            L("02   /   安装组件", "02   /   Installing"),
            L("正在准备本机服务", "Preparing local runtime"),
            L("正在解压组件、登记所选浏览器并检查连接。", "Extracting components, registering selected browsers, and checking handshake.")
        );
        Add(new ProgressBar { Style = ProgressBarStyle.Marquee }, 40, 210, 540, 8, "", 12, Gray);
        try {
            await Task.Run(() => { runtime.Install(selected); runtime.Start(); });
            current = 0;
            Guide(selected, current);
        } catch (Exception ex) {
            runtime.ExternalPackage = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, Runtime.Xpi);
            MessageBox.Show(
                this,
                ex.Message + "\n" + L("如文件正被占用，请在任务结束后退出相关程序再重试。", "If files are in use, close running Web# tasks and try again."),
                L("安装未完成", "Installation Incomplete"),
                MessageBoxButtons.OK,
                MessageBoxIcon.Warning
            );
            Choose();
        } finally {
            busy = false;
        }
    }

    void Copy(string value, Button b) {
        try {
            Clipboard.SetText(value);
            b.Text = L("已复制", "Copied");
        } catch (Exception e) {
            MessageBox.Show(e.Message);
        }
    }

    void OpenExtensionsPage(int i) {
        var exe = Find(i);
        var url = pages[i];
        if (exe != null) {
            try {
                Process.Start(new ProcessStartInfo(exe, url) { UseShellExecute = false });
                return;
            } catch (Exception err) {
                MessageBox.Show(this, err.Message, L("无法打开插件管理页面", "Could Not Open Extensions Page"), MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
        }
        try { Clipboard.SetText(url); } catch { }
        MessageBox.Show(
            this,
            L("未自动检测到 " + names[i] + " 的安装路径，请手动打开浏览器并访问：\n\n" + url + "\n\n（地址已复制到剪贴板）",
              names[i] + " was not auto-detected. Open the browser manually and navigate to:\n\n" + url + "\n\n(Address copied to clipboard.)"),
            L("打开插件管理页面", "Open Extensions Page"),
            MessageBoxButtons.OK,
            MessageBoxIcon.Information
        );
    }

    internal void Guide(string[] list, int step) {
        selected = list;
        current = step;
        var browser = selected[current];
        int i = Array.IndexOf(Runtime.Browsers, browser);
        bool ff = i == 1;
        Header(
            L("03   /   加载扩展     ", "03   /   Load Extension     ") + (current + 1) + " / " + selected.Length,
            L("连接 ", "Connect ") + names[i],
            L("本机服务已就绪。点击下方按钮直接打开插件管理页面，再加载 Web# 扩展。",
              "Local runtime is ready. Click below to open the browser's extensions page and load Web#.")
        );
        Line(
            L("1    打开 " + names[i] + " 的插件管理页面", "1    Open the " + names[i] + " extensions page"),
            184, 15, true
        );
        Action(L("打开插件管理页面", "Open Extensions Page"), 40, 222, 224, true, (s, e) => OpenExtensionsPage(i));
        Add(new Label { UseMnemonic = false, TextAlign = ContentAlignment.MiddleLeft }, 280, 222, 300, 42, pages[i], 13, Gray);

        Line(
            ff
                ? L("2    点击齿轮 →「从文件安装附加组件」，打开下方文件", "2    Click the gear icon → \"Install Add-on From File…\" and pick this file")
                : L("2    开启开发者模式，选择「加载已解压的扩展」，选择下方目录", "2    Enable Developer Mode → \"Load unpacked\" and choose this folder"),
            290, 15, true, 44
        );
        var folder = runtime.Folder(browser);
        Field(ff ? runtime.FirefoxPackage : folder, 340, ff ? L("复制路径", "Copy Path") : L("复制目录", "Copy Folder"));
        Line(
            ff
                ? L("核对扩展名 Web# 并确认添加。Firefox 会校验签名，安装后重启仍可使用。",
                    "Confirm the extension name Web# and add it. Firefox verifies the signature automatically.")
                : L("升级后点「重新加载」。在扩展详情中开启「允许访问文件网址」，网页即可自动连接。",
                    "After upgrading, click Reload. Enable \"Allow access to file URLs\" in details so local HTML apps can connect."),
            420, 13, false, 58
        );
        Action(L("打开目录", "Open Folder"), 40, 496, 128, false, (s, e) => Process.Start("explorer.exe", "\"" + folder + "\""));
        if (current > 0) Action(L("上一步", "Back"), 288, 496, 124, false, (s, e) => Guide(selected, current - 1));
        Action(
            current + 1 == selected.Length ? L("完成", "Finish") : L("下一个浏览器", "Next Browser"),
            428, 496, 152, true,
            (s, e) => { if (current + 1 == selected.Length) Close(); else Guide(selected, current + 1); }
        );
    }

    void Field(string value, int y, string name) {
        Add(new TextBox { ReadOnly = true, BorderStyle = BorderStyle.None, Multiline = true, BackColor = Color.White }, 40, y, 410, 68, value, 14, Gray);
        Action(name, 466, y, 114, false, (s, e) => Copy(value, (Button)s));
    }

    [STAThread]
    static void Main() {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        var root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Positron");
        bool first;
        using (var mutex = new System.Threading.Mutex(true, @"Local\PositronSetup", out first)) {
            if (!first) {
                MessageBox.Show(L("Web# 安装向导已打开。", "Web# Setup is already running."));
                return;
            }
            Application.Run(new Setup(new Runtime(root, false)));
        }
    }
}

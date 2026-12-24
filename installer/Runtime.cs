using System;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net;
using System.Text;
using System.Collections.Generic;
using System.Reflection;
using System.Diagnostics;
using System.Globalization;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Security.Cryptography;
using System.Web.Script.Serialization;
using Microsoft.Win32;
using Map = System.Collections.Generic.Dictionary<string, object>;

internal sealed class Runtime {
    internal const string Version = "0.1.3";
    internal const string Gecko = "websharp@vexpaer.com";
    internal const string Name = "dev.websharp.runtime";
    internal const string Xpi = "WebSharp-Firefox.xpi";
    internal const string RunValueName = "WebSharp Supervisor";
    internal const string ReleasesLatestApi = "https://api.github.com/repos/vexpaer/WebSharp/releases/latest";
    internal const string ReleasesLatestPage = "https://github.com/vexpaer/WebSharp/releases/latest";

    internal static readonly string[] Browsers = { "Edge", "Firefox", "Opera", "Chrome" };
    internal static readonly string[] DisplayOrder = { "Firefox", "Edge", "Chrome", "Opera" };

    static readonly bool IsZh = CultureInfo.CurrentUICulture.TwoLetterISOLanguageName.Equals("zh", StringComparison.OrdinalIgnoreCase);
    static string L(string zh, string en) { return IsZh ? zh : en; }

    readonly JavaScriptSerializer json = new JavaScriptSerializer();
    readonly string root;
    readonly bool sandbox;
    internal readonly Dictionary<string, string> Registrations = new Dictionary<string, string>();

    internal Runtime(string directory, bool test) {
        root = directory;
        sandbox = test;
        if (test) ExternalPackage = "";
    }

    internal string Root { get { return root; } }
    internal bool IsSandbox { get { return sandbox; } }
    internal string Folder(string browser) { return Path.Combine(root, "extensions", browser); }
    internal string FirefoxPackage { get { return Path.Combine(Folder("Firefox"), Xpi); } }
    internal string ExternalPackage = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, Xpi);
    internal string Config(string name) { return Path.Combine(root, "config", name + ".json"); }
    internal string Bin(string name) { return Path.Combine(root, "bin", name + ".exe"); }
    internal string InstalledManagerExe { get { return Path.Combine(root, "WebSharp.exe"); } }

    internal bool HasPackage {
        get {
            using (var resource = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload"))
            using (var zip = new ZipArchive(resource, ZipArchiveMode.Read))
                return zip.GetEntry(Xpi) != null || File.Exists(ExternalPackage) || File.Exists(FirefoxPackage);
        }
    }

    internal bool IsInstalled {
        get { return File.Exists(Config("install")) && File.Exists(Bin("supervisor")); }
    }

    internal static string FindBrowserExe(string browser) {
        string exeName = null;
        string relDir = null;
        if (browser == "Edge") { exeName = "msedge.exe"; relDir = @"Microsoft\Edge\Application"; }
        else if (browser == "Firefox") { exeName = "firefox.exe"; relDir = @"Mozilla Firefox"; }
        else if (browser == "Opera") { exeName = "opera.exe"; relDir = @"Opera"; }
        else if (browser == "Chrome") { exeName = "chrome.exe"; relDir = @"Google\Chrome\Application"; }
        else return null;

        var appPath = @"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\" + exeName;
        foreach (string prefix in new[] { "HKEY_CURRENT_USER", "HKEY_LOCAL_MACHINE" }) {
            var file = (Registry.GetValue(prefix + @"\" + appPath, "", null) as string ?? "").Trim('"');
            if (File.Exists(file)) return file;
        }
        foreach (string basePath in new[] {
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData)
        }) {
            if (String.IsNullOrEmpty(basePath)) continue;
            var file = Path.Combine(basePath, relDir, exeName);
            if (File.Exists(file)) return file;
        }
        if (browser == "Opera") {
            var opera = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Programs\Opera\opera.exe");
            if (File.Exists(opera)) return opera;
        }
        return null;
    }

    internal static string ExtensionsPageUrl(string browser) {
        if (browser == "Edge") return "edge://extensions";
        if (browser == "Firefox") return "about:addons";
        if (browser == "Opera") return "opera://extensions";
        return "chrome://extensions";
    }

    internal static string StoreUrl(string browser) {
        if (browser == "Firefox") return "https://addons.mozilla.org/firefox/search/?q=WebSharp";
        if (browser == "Edge") return "https://microsoftedge.microsoft.com/addons/search/WebSharp";
        if (browser == "Chrome") return "https://chromewebstore.google.com/search/WebSharp";
        return ReleasesLatestPage;
    }

    // Optional integrity verification when a user explicitly imports a local signed XPI.
    internal static void CheckXpi(ZipArchive zip, byte[] package) {
        using (var xpi = new ZipArchive(new MemoryStream(package), ZipArchiveMode.Read)) {
            var expected = zip.Entries.Where(e => e.FullName.StartsWith("firefox/")).ToDictionary(e => e.Name);
            bool signed = false;
            foreach (var entry in xpi.Entries) {
                if (entry.Name == "") continue;
                if (entry.FullName.StartsWith("META-INF/", StringComparison.OrdinalIgnoreCase)) {
                    if (entry.Name == "mozilla.rsa" || entry.Name == "cose.sig") signed = true;
                    continue;
                }
                ZipArchiveEntry source;
                if (!expected.TryGetValue(entry.FullName, out source) || entry.Length != source.Length ||
                    !Bytes(entry).SequenceEqual(Bytes(source)))
                    throw new InvalidDataException(L("XPI 与当前版本的扩展内容不匹配。", "The XPI file does not match this Web# extension build."));
                expected.Remove(entry.FullName);
            }
            if (!signed || expected.Count != 0)
                throw new InvalidDataException(L("请使用 Mozilla 签名的完整 XPI 文件。", "Please provide a complete Mozilla-signed XPI package."));
        }
    }

    static string Id(string key) {
        using (var hash = SHA256.Create())
            return new string(BitConverter.ToString(hash.ComputeHash(Convert.FromBase64String(key)), 0, 16)
                .Replace("-", "").Select(x => (char)('a' + Convert.ToInt32(x.ToString(), 16))).ToArray());
    }

    static void Guard(string path) {
        if ((Directory.Exists(path) || File.Exists(path)) && (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0)
            throw new IOException(L("无法使用链接目录或文件 ", "Cannot use symlink or reparse point: ") + path);
    }

    static void Save(string path, byte[] data) {
        Guard(path);
        bool exists = File.Exists(path);
        if (exists && File.ReadAllBytes(path).SequenceEqual(data)) return;
        string tmp = path + "." + Guid.NewGuid().ToString("N");
        File.WriteAllBytes(tmp, data);
        if (exists) File.Replace(tmp, path, null); else File.Move(tmp, path);
    }

    void SaveJson(string path, object obj) { Save(path, Encoding.UTF8.GetBytes(json.Serialize(obj))); }

    static byte[] Bytes(ZipArchiveEntry entry) {
        using (var stream = entry.Open())
        using (var buffer = new MemoryStream()) { stream.CopyTo(buffer); return buffer.ToArray(); }
    }

    Map ReadConfigOrNull() {
        var path = Config("install");
        if (!File.Exists(path)) return null;
        try { return json.Deserialize<Map>(File.ReadAllText(path)); }
        catch { return null; }
    }

    static bool ReadBool(Map map, string key, bool fallback) {
        if (map == null || !map.ContainsKey(key) || map[key] == null) return fallback;
        if (map[key] is bool) return (bool)map[key];
        return fallback;
    }

    static string ReadString(Map map, string key, string fallback) {
        if (map == null || !map.ContainsKey(key) || map[key] == null) return fallback;
        var s = map[key] as string;
        return String.IsNullOrEmpty(s) ? fallback : s;
    }

    static HashSet<string> ReadBrowsers(Map map) {
        var set = new HashSet<string>();
        if (map != null && map.ContainsKey("browsers") && map["browsers"] is System.Collections.IEnumerable) {
            foreach (var item in (System.Collections.IEnumerable)map["browsers"]) {
                var s = item as string;
                if (!String.IsNullOrEmpty(s) && Browsers.Contains(s)) set.Add(s);
            }
        }
        return set;
    }

    Process FindRunningSupervisor() {
        var exe = Bin("supervisor");
        if (!File.Exists(exe)) return null;
        foreach (var p in Process.GetProcessesByName("supervisor")) {
            bool match = false;
            try { match = String.Equals(p.MainModule.FileName, exe, StringComparison.OrdinalIgnoreCase); }
            catch { match = false; }
            if (match) return p;
            p.Dispose();
        }
        return null;
    }

    internal bool IsSupervisorRunning() {
        using (var p = FindRunningSupervisor()) return p != null && !p.HasExited;
    }

    internal double GetSupervisorMemoryMb() {
        using (var p = FindRunningSupervisor()) {
            if (p == null) return 0.0;
            try {
                p.Refresh();
                return Math.Round(p.WorkingSet64 / (1024.0 * 1024.0), 1);
            } catch { return 0.0; }
        }
    }

    // Ask the installed supervisor to exit only when the binary changes.
    // Its authenticated shutdown operation refuses active sessions and jobs.
    internal void StopForUpgrade(byte[] replacement) {
        var exe = Bin("supervisor");
        Guard(exe);
        if (!File.Exists(exe) || File.ReadAllBytes(exe).SequenceEqual(replacement)) return;
        StopSupervisor();
    }

    internal void StopSupervisor() {
        var exe = Bin("supervisor");
        Guard(exe);
        using (var running = FindRunningSupervisor()) {
            if (running == null) return;
            var cli = Bin("websharp");
            Guard(cli);
            var info = new ProcessStartInfo(cli, "shutdown --json") { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true };
            using (var p = Process.Start(info)) {
                if (!p.WaitForExit(5000) || p.ExitCode != 0 || !running.WaitForExit(5000))
                    throw new IOException(L("当前服务仍在使用。请先断开网页连接并等待本机任务完成。", "Web# runtime is still in use. Disconnect open web sessions and wait for tasks to finish."));
            }
        }
    }

    static string HostRegistryKey(string vendor) {
        return @"Software\" + vendor + @"\NativeMessagingHosts\" + Name;
    }

    void PrepareRegistration(string vendor, string file) {
        var key = HostRegistryKey(vendor);
        if (!sandbox) {
            using (var existing = Registry.CurrentUser.OpenSubKey(key)) {
                if (existing != null) {
                    var value = existing.GetValue("") as string;
                    if (!String.IsNullOrEmpty(value) && !String.Equals(value, file, StringComparison.OrdinalIgnoreCase))
                        throw new IOException(L("已有其他程序登记此主机，请先检查 ", "Another application registered this host key: ") + key);
                }
            }
        }
        Registrations[key] = file;
    }

    void RemoveHostRegistration(string vendor, string file) {
        var key = HostRegistryKey(vendor);
        Registrations.Remove(key);
        if (!sandbox) {
            try {
                using (var existing = Registry.CurrentUser.OpenSubKey(key)) {
                    if (existing != null) {
                        var value = existing.GetValue("") as string;
                        if (String.Equals(value, file, StringComparison.OrdinalIgnoreCase)) {
                            existing.Close();
                            Registry.CurrentUser.DeleteSubKeyTree(key, false);
                        }
                    }
                }
            } catch { }
        }
        try {
            if (File.Exists(file)) File.Delete(file);
        } catch { }
    }

    void ApplyLoginAutoStartRegistry(bool enabled) {
        if (sandbox) return;
        const string runKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
        using (var run = Registry.CurrentUser.CreateSubKey(runKey)) {
            if (run == null) return;
            if (enabled) {
                run.SetValue(RunValueName, "\"" + Bin("supervisor") + "\"", RegistryValueKind.String);
            } else {
                var current = run.GetValue(RunValueName) as string;
                if (!String.IsNullOrEmpty(current) && String.Equals(current, "\"" + Bin("supervisor") + "\"", StringComparison.OrdinalIgnoreCase))
                    run.DeleteValue(RunValueName, false);
            }
        }
    }

    internal bool ReadLoginAutoStart() {
        var cfg = ReadConfigOrNull();
        if (sandbox) return ReadBool(cfg, "loginAutoStart", false);
        try {
            using (var run = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run")) {
                if (run == null) return ReadBool(cfg, "loginAutoStart", false);
                var val = run.GetValue(RunValueName) as string;
                return !String.IsNullOrEmpty(val) && String.Equals(val, "\"" + Bin("supervisor") + "\"", StringComparison.OrdinalIgnoreCase);
            }
        } catch {
            return ReadBool(cfg, "loginAutoStart", false);
        }
    }

    static string StartMenuShortcutPath() {
        return Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
            @"Microsoft\Windows\Start Menu\Programs\Web#.lnk");
    }

    void InstallManagerSelfAndShortcut() {
        if (sandbox) return;
        try {
            var currentExe = Process.GetCurrentProcess().MainModule.FileName;
            var targetExe = InstalledManagerExe;
            if (!String.IsNullOrEmpty(currentExe) && File.Exists(currentExe) &&
                !String.Equals(Path.GetFullPath(currentExe), Path.GetFullPath(targetExe), StringComparison.OrdinalIgnoreCase)) {
                Save(targetExe, File.ReadAllBytes(currentExe));
            }
            if (!File.Exists(targetExe)) return;
            var lnk = StartMenuShortcutPath();
            var lnkDir = Path.GetDirectoryName(lnk);
            if (!Directory.Exists(lnkDir)) Directory.CreateDirectory(lnkDir);
            var shellType = Type.GetTypeFromProgID("WScript.Shell");
            if (shellType == null) return;
            object shell = Activator.CreateInstance(shellType);
            object shortcut = shellType.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { lnk });
            var scType = shortcut.GetType();
            scType.InvokeMember("TargetPath", BindingFlags.SetProperty, null, shortcut, new object[] { targetExe });
            scType.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, shortcut, new object[] { root });
            scType.InvokeMember("IconLocation", BindingFlags.SetProperty, null, shortcut, new object[] { targetExe + ",0" });
            scType.InvokeMember("Description", BindingFlags.SetProperty, null, shortcut, new object[] { "Web# Runtime Manager" });
            scType.InvokeMember("Save", BindingFlags.InvokeMethod, null, shortcut, null);
        } catch { }
    }

    void RemoveStartMenuShortcut() {
        if (sandbox) return;
        try {
            var lnk = StartMenuShortcutPath();
            if (File.Exists(lnk)) File.Delete(lnk);
        } catch { }
    }

    internal void Install(string[] selected) {
        InstallCore(selected, null, null, true);
    }

    internal void InstallAll(bool loginAutoStart, bool idleSleep) {
        var detected = Browsers.Where(b => FindBrowserExe(b) != null).ToList();
        if (detected.Count == 0) {
            detected.Add("Firefox");
            detected.Add("Edge");
            detected.Add("Chrome");
        }
        InstallCore(detected.ToArray(), loginAutoStart, idleSleep, false);
    }

    void InstallCore(string[] selected, bool? loginAutoStartOpt, bool? idleSleepOpt, bool unionExisting) {
        if (selected == null || selected.Length == 0 || selected.Except(Browsers).Any())
            throw new ArgumentException(L("请选择浏览器", "Please select at least one browser."));
        Guard(root);
        var acl = new DirectorySecurity();
        acl.SetAccessRuleProtection(true, false);
        acl.AddAccessRule(new FileSystemAccessRule(WindowsIdentity.GetCurrent().User, FileSystemRights.FullControl,
            InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
        if (!Directory.Exists(root)) Directory.CreateDirectory(root, acl);
        foreach (string part in new[] { "bin", "config", "spool", "state", "extensions" }) {
            var dir = Path.Combine(root, part); Guard(dir); Directory.CreateDirectory(dir);
        }
        var install = Config("install");
        Guard(install);
        var config = File.Exists(install) ? json.Deserialize<Map>(File.ReadAllText(install)) :
            new Map { { "pipe", @"\\.\pipe\websharp-" + Guid.NewGuid() }, { "secret", Guid.NewGuid().ToString() + Guid.NewGuid() } };
        if (!config.ContainsKey("pipe") || !config.ContainsKey("secret"))
            throw new IOException(L("已有安装配置不完整，未覆盖。", "Existing installation config is incomplete and was not overwritten."));

        var all = new HashSet<string>(selected);
        if (unionExisting && config.ContainsKey("browsers") && config["browsers"] is System.Collections.IEnumerable)
            all.UnionWith(((System.Collections.IEnumerable)config["browsers"]).Cast<string>());
        if (all.Except(Browsers).Any()) throw new IOException(L("未知浏览器配置", "Unknown browser configuration."));

        Registrations.Clear();
        if (all.Contains("Edge")) PrepareRegistration(@"Microsoft\Edge", Config("edge"));
        if (all.Contains("Firefox")) PrepareRegistration("Mozilla", Config(Name));
        if (all.Contains("Opera") || all.Contains("Chrome")) PrepareRegistration(@"Google\Chrome", Config("chromium"));

        var ids = new Dictionary<string, string>();
        using (var resource = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload"))
        using (var zip = new ZipArchive(resource, ZipArchiveMode.Read)) {
            // Optional Firefox XPI staging: never blocks Firefox Native Messaging host registration!
            if (all.Contains("Firefox") && HasPackage) {
                var embedded = zip.GetEntry(Xpi);
                string sourceFile = File.Exists(ExternalPackage) ? ExternalPackage : (File.Exists(FirefoxPackage) ? FirefoxPackage : null);
                if (embedded != null || sourceFile != null) {
                    byte[] xpi = embedded != null ? Bytes(embedded) : File.ReadAllBytes(sourceFile);
                    try {
                        CheckXpi(zip, xpi);
                        Guard(Folder("Firefox")); Directory.CreateDirectory(Folder("Firefox"));
                        Save(FirefoxPackage, xpi);
                    } catch {
                        // Do not fail runtime install if a stale external XPI sits in Downloads.
                    }
                }
            }
            var keys = json.Deserialize<Dictionary<string, string>>(Encoding.UTF8.GetString(Bytes(zip.GetEntry("browser-keys.json"))));
            StopForUpgrade(Bytes(zip.GetEntry("bin/supervisor.exe")));
            foreach (var browser in all) {
                var dest = Folder(browser);
                Guard(dest); Directory.CreateDirectory(dest);
                if (browser == "Firefox") continue;
                var prefix = "extension/";
                foreach (var entry in zip.Entries.Where(x => x.FullName.StartsWith(prefix) && x.Name != "")) {
                    var bytes = Bytes(entry);
                    if (entry.Name == "manifest.json") {
                        var manifest = json.Deserialize<Map>(Encoding.UTF8.GetString(bytes));
                        manifest["key"] = keys[browser];
                        ids[browser] = "chrome-extension://" + Id(keys[browser]) + "/";
                        SaveJson(Path.Combine(dest, entry.Name), manifest);
                    } else Save(Path.Combine(dest, entry.Name), bytes);
                }
                if (!File.Exists(Path.Combine(dest, "manifest.json"))) throw new IOException(L("扩展包不完整", "Extension package is incomplete."));
            }
            foreach (var exe in new[] { "supervisor", "websharp-host", "websharp" })
                Save(Bin(exe), Bytes(zip.GetEntry("bin/" + exe + ".exe")));
            foreach (var script in new[] { "Start.ps1", "Uninstall.ps1" })
                Save(Path.Combine(root, script), Bytes(zip.GetEntry(script)));
        }

        config["browsers"] = all.ToArray();
        config["origins"] = ids.Values.ToArray();
        config["opera"] = all.Contains("Opera");
        config["firefox"] = all.Contains("Firefox");
        config["version"] = Version;
        // Keep autoStart=true so websharp-host always wakes supervisor on demand.
        config["autoStart"] = true;
        bool loginStart = loginAutoStartOpt.HasValue ? loginAutoStartOpt.Value : ReadBool(config, "loginAutoStart", false);
        bool idleSleep = idleSleepOpt.HasValue ? idleSleepOpt.Value : ReadBool(config, "idleSleep", true);
        config["loginAutoStart"] = loginStart;
        config["idleSleep"] = idleSleep;
        if (!config.ContainsKey("idleSleepMinutes")) config["idleSleepMinutes"] = 10;
        if (!config.ContainsKey("langPref")) config["langPref"] = "auto";

        foreach (var path in Registrations.Values) {
            var host = new Map { { "name", Name }, { "description", "Web# Native Host" }, { "type", "stdio" }, { "path", Bin("websharp-host") } };
            if (path == Config(Name)) host["allowed_extensions"] = new[] { Gecko };
            else {
                var origins = ids.Where(x => (x.Key == "Edge") == (path == Config("edge"))).Select(x => x.Value).ToList();
                host["allowed_origins"] = origins;
            }
            SaveJson(path, host);
        }
        SaveJson(install, config);

        ApplyLoginAutoStartRegistry(loginStart);
        if (!sandbox) {
            foreach (var pair in Registrations)
                using (var key = Registry.CurrentUser.CreateSubKey(pair.Key)) key.SetValue("", pair.Value, RegistryValueKind.String);
        }
        InstallManagerSelfAndShortcut();
    }

    internal void SetBrowserBridge(string browser, bool enabled) {
        if (!Browsers.Contains(browser)) throw new ArgumentException("Unknown browser: " + browser);
        if (!IsInstalled) throw new IOException(L("请先安装 Web# Runtime。", "Install Web# Runtime first."));
        var config = ReadConfigOrNull();
        if (config == null) throw new IOException(L("配置文件缺失。", "Configuration file missing."));

        var all = ReadBrowsers(config);
        if (enabled) all.Add(browser); else all.Remove(browser);

        var ids = new Dictionary<string, string>();
        using (var resource = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload"))
        using (var zip = new ZipArchive(resource, ZipArchiveMode.Read)) {
            var keys = json.Deserialize<Dictionary<string, string>>(Encoding.UTF8.GetString(Bytes(zip.GetEntry("browser-keys.json"))));
            foreach (var b in all) {
                var dest = Folder(b);
                Guard(dest); Directory.CreateDirectory(dest);
                if (b == "Firefox") continue;
                ids[b] = "chrome-extension://" + Id(keys[b]) + "/";
                if (!File.Exists(Path.Combine(dest, "manifest.json"))) {
                    foreach (var entry in zip.Entries.Where(x => x.FullName.StartsWith("extension/") && x.Name != "")) {
                        var bytes = Bytes(entry);
                        if (entry.Name == "manifest.json") {
                            var manifest = json.Deserialize<Map>(Encoding.UTF8.GetString(bytes));
                            manifest["key"] = keys[b];
                            SaveJson(Path.Combine(dest, entry.Name), manifest);
                        } else Save(Path.Combine(dest, entry.Name), bytes);
                    }
                }
            }
        }

        Registrations.Clear();
        if (all.Contains("Edge")) {
            PrepareRegistration(@"Microsoft\Edge", Config("edge"));
            var host = new Map {
                { "name", Name }, { "description", "Web# Native Host" }, { "type", "stdio" },
                { "path", Bin("websharp-host") }, { "allowed_origins", new[] { ids["Edge"] } }
            };
            SaveJson(Config("edge"), host);
        } else {
            RemoveHostRegistration(@"Microsoft\Edge", Config("edge"));
        }

        if (all.Contains("Firefox")) {
            PrepareRegistration("Mozilla", Config(Name));
            var host = new Map {
                { "name", Name }, { "description", "Web# Native Host" }, { "type", "stdio" },
                { "path", Bin("websharp-host") }, { "allowed_extensions", new[] { Gecko } }
            };
            SaveJson(Config(Name), host);
        } else {
            RemoveHostRegistration("Mozilla", Config(Name));
        }

        if (all.Contains("Chrome") || all.Contains("Opera")) {
            PrepareRegistration(@"Google\Chrome", Config("chromium"));
            var origins = new List<string>();
            if (ids.ContainsKey("Chrome")) origins.Add(ids["Chrome"]);
            if (ids.ContainsKey("Opera")) origins.Add(ids["Opera"]);
            var host = new Map {
                { "name", Name }, { "description", "Web# Native Host" }, { "type", "stdio" },
                { "path", Bin("websharp-host") }, { "allowed_origins", origins.ToArray() }
            };
            SaveJson(Config("chromium"), host);
        } else {
            RemoveHostRegistration(@"Google\Chrome", Config("chromium"));
        }

        config["browsers"] = all.ToArray();
        config["origins"] = ids.Values.ToArray();
        config["opera"] = all.Contains("Opera");
        config["firefox"] = all.Contains("Firefox");
        SaveJson(Config("install"), config);

        if (!sandbox) {
            foreach (var pair in Registrations)
                using (var key = Registry.CurrentUser.CreateSubKey(pair.Key)) key.SetValue("", pair.Value, RegistryValueKind.String);
        }
    }

    internal void BridgeAllDetected() {
        var detected = Browsers.Where(b => FindBrowserExe(b) != null).ToList();
        if (detected.Count == 0) detected.AddRange(Browsers);
        foreach (var b in detected) SetBrowserBridge(b, true);
    }

    internal void SetLoginAutoStart(bool enabled) {
        var config = ReadConfigOrNull();
        if (config != null) {
            config["loginAutoStart"] = enabled;
            SaveJson(Config("install"), config);
        }
        ApplyLoginAutoStartRegistry(enabled);
    }

    internal void SetIdleSleep(bool enabled) {
        var config = ReadConfigOrNull();
        if (config == null) return;
        config["idleSleep"] = enabled;
        if (!config.ContainsKey("idleSleepMinutes")) config["idleSleepMinutes"] = 10;
        SaveJson(Config("install"), config);
    }

    internal void SetLanguagePref(string pref) {
        if (pref != "auto" && pref != "zh" && pref != "en") return;
        var config = ReadConfigOrNull();
        if (config == null) return;
        config["langPref"] = pref;
        SaveJson(Config("install"), config);
    }

    internal void ImportLocalXpi(string xpiPath) {
        byte[] data = File.ReadAllBytes(xpiPath);
        using (var resource = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload"))
        using (var zip = new ZipArchive(resource, ZipArchiveMode.Read)) {
            CheckXpi(zip, data);
        }
        Guard(Folder("Firefox"));
        Directory.CreateDirectory(Folder("Firefox"));
        Save(FirefoxPackage, data);
    }

    internal string RunDoctorJson(out bool ok) {
        ok = false;
        var cli = Bin("websharp");
        if (!File.Exists(cli)) return "{\"error\":\"NOT_INSTALLED\"}";
        var info = new ProcessStartInfo(cli, "doctor --json") {
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true
        };
        using (var p = Process.Start(info)) {
            string output = p.StandardOutput.ReadToEnd();
            ok = p.WaitForExit(4000) && p.ExitCode == 0;
            return String.IsNullOrWhiteSpace(output) ? "{\"error\":\"NOT_CONNECTED\"}" : output.Trim();
        }
    }

    internal bool Doctor() {
        bool ok;
        RunDoctorJson(out ok);
        return ok;
    }

    internal void Start() {
        if (Doctor()) return;
        // The background runtime must not keep the launcher's standard handles open.
        using (Process.Start(new ProcessStartInfo(Bin("supervisor")) {
            UseShellExecute = true, WindowStyle = ProcessWindowStyle.Hidden,
            WorkingDirectory = Path.Combine(root, "bin")
        })) { }
        for (int i = 0; i < 30; i++) {
            System.Threading.Thread.Sleep(250);
            if (Doctor()) return;
        }
        throw new IOException(L("运行时未响应。请关闭正在使用的 Web# 任务后重试。", "Web# runtime did not respond. Close active tasks and retry."));
    }

    internal void Restart() {
        StopSupervisor();
        Start();
    }

    internal void Uninstall(bool keepGrants) {
        if (!Directory.Exists(root)) return;
        Guard(root);
        foreach (string sub in new[] { "bin", "config", "state", "spool", "extensions" }) {
            var p = Path.Combine(root, sub);
            if (Directory.Exists(p)) Guard(p);
        }

        if (File.Exists(Bin("supervisor"))) StopSupervisor();
        ApplyLoginAutoStartRegistry(false);
        RemoveHostRegistration(@"Microsoft\Edge", Config("edge"));
        RemoveHostRegistration(@"Google\Chrome", Config("chromium"));
        RemoveHostRegistration("Mozilla", Config(Name));
        RemoveStartMenuShortcut();

        var extRoot = Path.Combine(root, "extensions");
        if (Directory.Exists(extRoot)) {
            foreach (var b in Browsers) {
                var dir = Path.Combine(extRoot, b);
                if (!Directory.Exists(dir)) continue;
                Guard(dir);
                try { Directory.Delete(dir, true); } catch { }
            }
            try { if (!Directory.EnumerateFileSystemEntries(extRoot).Any()) Directory.Delete(extRoot); } catch { }
        }

        foreach (var file in new[] {
            @"bin\websharp.exe", @"bin\websharp-host.exe", @"bin\supervisor.exe",
            "Start.ps1", "Uninstall.ps1"
        }) {
            var p = Path.Combine(root, file);
            if (File.Exists(p)) {
                Guard(p);
                File.Delete(p);
            }
        }

        var spool = Path.Combine(root, "spool");
        if (Directory.Exists(spool)) {
            foreach (var f in Directory.GetFiles(spool)) {
                try { File.Delete(f); } catch { }
            }
        }

        if (keepGrants) {
            var cfg = ReadConfigOrNull();
            if (cfg != null) {
                cfg["browsers"] = new string[0];
                cfg["origins"] = new string[0];
                cfg["opera"] = false;
                cfg["firefox"] = false;
                SaveJson(Config("install"), cfg);
            }
        } else {
            foreach (var file in new[] {
                @"config\install.json", @"state\websharp.sqlite", @"state\websharp.sqlite-wal",
                @"state\websharp.sqlite-shm", @"state\lock"
            }) {
                var p = Path.Combine(root, file);
                if (File.Exists(p)) {
                    Guard(p);
                    try { File.Delete(p); } catch { }
                }
            }
        }

        foreach (var dir in new[] { "bin", "spool", "config", "state" }) {
            var p = Path.Combine(root, dir);
            try { if (Directory.Exists(p) && !Directory.EnumerateFileSystemEntries(p).Any()) Directory.Delete(p); } catch { }
        }
        if (!keepGrants) {
            try { if (Directory.Exists(root) && !Directory.EnumerateFileSystemEntries(root).Any()) Directory.Delete(root); } catch { }
        }
    }

    internal Map CheckLatestRelease() {
        ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
        var req = (HttpWebRequest)WebRequest.Create(ReleasesLatestApi);
        req.Method = "GET";
        req.UserAgent = "WebSharp-Manager/" + Version;
        req.Accept = "application/vnd.github+json";
        req.Timeout = 8000;
        req.ReadWriteTimeout = 8000;
        using (var resp = (HttpWebResponse)req.GetResponse())
        using (var reader = new StreamReader(resp.GetResponseStream(), Encoding.UTF8)) {
            var body = reader.ReadToEnd();
            var parsed = json.Deserialize<Map>(body);
            string tag = (parsed.ContainsKey("tag_name") ? parsed["tag_name"] as string : "") ?? "";
            string ver = tag.StartsWith("v", StringComparison.OrdinalIgnoreCase) ? tag.Substring(1) : tag;
            string url = (parsed.ContainsKey("html_url") ? parsed["html_url"] as string : "") ?? ReleasesLatestPage;
            return new Map { { "latestVersion", ver }, { "releaseUrl", url } };
        }
    }

    internal Map GetStatusSnapshot(bool dark) {
        var cfg = ReadConfigOrNull();
        var installed = IsInstalled;
        var running = installed && IsSupervisorRunning();
        var bridgedSet = ReadBrowsers(cfg);
        var browsers = new List<Map>();
        foreach (var b in DisplayOrder) {
            bool regOk = bridgedSet.Contains(b);
            if (installed && !sandbox && regOk) {
                string vendor = b == "Edge" ? @"Microsoft\Edge" : (b == "Firefox" ? "Mozilla" : @"Google\Chrome");
                try {
                    using (var k = Registry.CurrentUser.OpenSubKey(HostRegistryKey(vendor))) {
                        regOk = k != null && !String.IsNullOrEmpty(k.GetValue("") as string);
                    }
                } catch { }
            }
            browsers.Add(new Map {
                { "id", b },
                { "name", b },
                { "detected", FindBrowserExe(b) != null },
                { "bridged", installed && regOk }
            });
        }
        return new Map {
            { "platform", "windows" },
            { "dark", dark },
            { "sysLang", IsZh ? "zh" : "en" },
            { "installed", installed },
            { "running", running },
            { "version", installed ? ReadString(cfg, "version", Version) : Version },
            { "bundledVersion", Version },
            { "memoryMb", running ? GetSupervisorMemoryMb() : 0.0 },
            { "rootPath", root },
            { "loginAutoStart", ReadLoginAutoStart() },
            { "idleSleep", ReadBool(cfg, "idleSleep", true) },
            { "langPref", ReadString(cfg, "langPref", "auto") },
            { "browsers", browsers.ToArray() }
        };
    }
}

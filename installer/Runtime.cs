using System;
using System.IO;
using System.IO.Compression;
using System.IO.Pipes;
using System.IO.MemoryMappedFiles;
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
    internal const string Version = "0.1.13";
    internal const string Gecko = "websharp@vexpaer.com";
    internal const string Name = "dev.websharp.runtime";
    internal const string Xpi = "WebSharp-Firefox.xpi";
    internal const string RunValueName = "WebSharp Supervisor";
    internal const string ReleasesLatestApi = "https://api.github.com/repos/vexpaer/WebSharp/releases/latest";
    internal const string ReleasesLatestPage = "https://github.com/vexpaer/WebSharp/releases/latest";

    internal static readonly string[] Browsers = { "Firefox", "Edge", "Chrome", "Brave", "Vivaldi", "Opera", "Chromium" };
    static bool UsesChromeBridge(string browser) { return browser != "Edge" && browser != "Firefox"; }

    static readonly bool IsZh = CultureInfo.CurrentUICulture.TwoLetterISOLanguageName.Equals("zh", StringComparison.OrdinalIgnoreCase);
    static string L(string zh, string en) { return IsZh ? zh : en; }

    readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 32 * 1024 * 1024 };
    readonly string root;
    readonly bool sandbox;
    internal string BrowserProfileBaseOverride;
    internal readonly Dictionary<string, string> Registrations = new Dictionary<string, string>();
    readonly Dictionary<string, ProfileCacheEntry> profileCache = new Dictionary<string, ProfileCacheEntry>(StringComparer.OrdinalIgnoreCase);

    sealed class ProfileCacheEntry {
        internal DateTime LastWriteUtc;
        internal long Length;
        internal Map Parsed;
    }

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

    internal string[] MissingCoreFiles() {
        var missing = new List<string>();
        if (!File.Exists(Config("install"))) missing.Add(@"config\install.json");
        if (!File.Exists(Bin("supervisor"))) missing.Add(@"bin\supervisor.exe");
        if (!File.Exists(Bin("websharp"))) missing.Add(@"bin\websharp.exe");
        if (!File.Exists(Bin("websharp-host"))) missing.Add(@"bin\websharp-host.exe");
        return missing.ToArray();
    }

    internal bool HasAnyBinary {
        get {
            return File.Exists(Bin("supervisor")) || File.Exists(Bin("websharp")) || File.Exists(Bin("websharp-host"));
        }
    }

    internal bool IsInstalled {
        get { return MissingCoreFiles().Length == 0; }
    }

    internal bool IsCorrupted {
        get { return !IsInstalled && (HasAnyBinary || IsSupervisorRunning()); }
    }

    internal static string FindBrowserExe(string browser) {
        string exeName = null;
        string relDir = null;
        if (browser == "Edge") { exeName = "msedge.exe"; relDir = @"Microsoft\Edge\Application"; }
        else if (browser == "Firefox") { exeName = "firefox.exe"; relDir = @"Mozilla Firefox"; }
        else if (browser == "Opera") { exeName = "opera.exe"; relDir = @"Opera"; }
        else if (browser == "Chrome") { exeName = "chrome.exe"; relDir = @"Google\Chrome\Application"; }
        else if (browser == "Brave") { exeName = "brave.exe"; relDir = @"BraveSoftware\Brave-Browser\Application"; }
        else if (browser == "Vivaldi") { exeName = "vivaldi.exe"; relDir = @"Vivaldi\Application"; }
        else if (browser == "Chromium") { exeName = "chrome.exe"; relDir = @"Chromium\Application"; }
        else return null;

        var appPath = @"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\" + exeName;
        foreach (string prefix in new[] { "HKEY_CURRENT_USER", "HKEY_LOCAL_MACHINE" }) {
            var file = (Registry.GetValue(prefix + @"\" + appPath, "", null) as string ?? "").Trim('"');
            if (File.Exists(file) && (exeName != "chrome.exe" ||
                (file.IndexOf(@"\Chromium\", StringComparison.OrdinalIgnoreCase) >= 0) == (browser == "Chromium"))) return file;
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
        if (UsesChromeBridge(browser)) return "https://chromewebstore.google.com/search/WebSharp";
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

    static HashSet<string> ReadBrowsers(Map map, string field = "browsers") {
        var set = new HashSet<string>();
        if (map != null && map.ContainsKey(field) && map[field] is System.Collections.IEnumerable) {
            foreach (var item in (System.Collections.IEnumerable)map[field]) {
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
        StopSupervisor(true);
    }

    internal void StopSupervisor() {
        StopSupervisor(true);
    }

    internal void StopSupervisor(bool allowForceIfBroken) {
        var exe = Bin("supervisor");
        Guard(exe);
        using (var running = FindRunningSupervisor()) {
            if (running == null) return;
            var cli = Bin("websharp");
            Guard(cli);
            if (!File.Exists(cli)) {
                if (!allowForceIfBroken)
                    throw new IOException(L("缺少 bin\\websharp.exe，请点击“修复”重新安装。", "Missing bin\\websharp.exe. Click Repair to reinstall."));
                try { running.Kill(); running.WaitForExit(5000); } catch { }
                return;
            }
            var info = new ProcessStartInfo(cli, "shutdown --json") {
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true
            };
            using (var p = Process.Start(info)) {
                string output = p.StandardOutput.ReadToEnd();
                bool exited = p.WaitForExit(5000);
                if (exited && p.ExitCode == 0 && running.WaitForExit(5000)) return;
                string errCode = "";
                try {
                    var parsed = json.Deserialize<Map>(output);
                    if (parsed != null && parsed.ContainsKey("error") && parsed["error"] is string)
                        errCode = (string)parsed["error"];
                } catch { }
                if (String.Equals(errCode, "BUSY", StringComparison.OrdinalIgnoreCase))
                    throw new IOException(L("当前服务仍在使用。请先断开网页连接并等待本机任务完成。", "Web# runtime is still in use. Disconnect open web sessions and wait for tasks to finish."));
                if (allowForceIfBroken && (String.Equals(errCode, "VERSION_MISMATCH", StringComparison.OrdinalIgnoreCase) ||
                    String.Equals(errCode, "NOT_CONNECTED", StringComparison.OrdinalIgnoreCase) || String.IsNullOrEmpty(errCode))) {
                    try { running.Kill(); running.WaitForExit(5000); } catch { }
                    if (running.HasExited) return;
                }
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
        foreach (var manual in ReadBrowsers(ReadConfigOrNull(), "manualBrowsers"))
            if (!detected.Contains(manual)) detected.Add(manual);
        InstallCore(detected.ToArray(), loginAutoStart, idleSleep, false);
    }

    void InstallCore(string[] selected, bool? loginAutoStartOpt, bool? idleSleepOpt, bool unionExisting) {
        if (selected == null || (unionExisting && selected.Length == 0) || selected.Except(Browsers).Any())
            throw new ArgumentException(L("请选择浏览器", "Please select at least one browser."));
        Guard(root);
        var acl = new DirectorySecurity();
        acl.SetAccessRuleProtection(true, false);
        acl.AddAccessRule(new FileSystemAccessRule(WindowsIdentity.GetCurrent().User, FileSystemRights.FullControl,
            InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
        if (!Directory.Exists(root)) Directory.CreateDirectory(root, acl);
        foreach (string part in new[] { "bin", "config", "spool", "state", "extensions", "apps" }) {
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
        if (all.Any(UsesChromeBridge)) PrepareRegistration(@"Google\Chrome", Config("chromium"));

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
            if (File.Exists(Bin("websharp-host")) &&
                !File.ReadAllBytes(Bin("websharp-host")).SequenceEqual(Bytes(zip.GetEntry("bin/websharp-host.exe"))))
                SendBrowserCommand(config, null, true);
            foreach (var exe in new[] { "supervisor", "websharp-host", "websharp" })
                Save(Bin(exe), Bytes(zip.GetEntry("bin/" + exe + ".exe")));
            var obsoleteBackend = Bin("websharp-backend");
            if (File.Exists(obsoleteBackend)) {
                try { Guard(obsoleteBackend); File.Delete(obsoleteBackend); } catch { }
            }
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
        var manual = ReadBrowsers(config, "manualBrowsers");
        if (!enabled) manual.Remove(browser);
        else if (FindBrowserExe(browser) == null) manual.Add(browser);
        config["manualBrowsers"] = manual.ToArray();

        var ids = new Dictionary<string, string>();
        using (var resource = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload"))
        using (var zip = new ZipArchive(resource, ZipArchiveMode.Read)) {
            var keys = json.Deserialize<Dictionary<string, string>>(Encoding.UTF8.GetString(Bytes(zip.GetEntry("browser-keys.json"))));
            foreach (var b in all) {
                var dest = Folder(b);
                Guard(dest); Directory.CreateDirectory(dest);
                if (b == "Firefox") continue;
                ids[b] = "chrome-extension://" + Id(keys[b]) + "/";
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

        if (all.Any(UsesChromeBridge)) {
            PrepareRegistration(@"Google\Chrome", Config("chromium"));
            var origins = ids.Where(x => UsesChromeBridge(x.Key)).Select(x => x.Value);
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
        if (!enabled) SendBrowserCommand(config, browser, true);

        if (!sandbox) {
            foreach (var pair in Registrations)
                using (var key = Registry.CurrentUser.CreateSubKey(pair.Key)) key.SetValue("", pair.Value, RegistryValueKind.String);
        }
    }

    internal void BridgeAllDetected() {
        var detected = Browsers.Where(b => FindBrowserExe(b) != null).ToList();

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
        var missing = MissingCoreFiles();
        if (missing.Length > 0)
            throw new IOException(L("安装文件不完整（缺少 ", "Incomplete installation (missing ") + String.Join(", ", missing) + L("），请点击“修复”重新安装。", "). Click Repair to reinstall."));
        if (Doctor()) return;
        // If an incompatible older supervisor is holding the pipe, stop it before starting.
        if (IsSupervisorRunning()) StopSupervisor(true);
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
        var missing = MissingCoreFiles();
        if (missing.Length > 0)
            throw new IOException(L("安装文件不完整（缺少 ", "Incomplete installation (missing ") + String.Join(", ", missing) + L("），请点击“修复”重新安装。", "). Click Repair to reinstall."));
        StopSupervisor(true);
        Start();
    }

    static void DeleteWithRetry(string path) {
        if (!File.Exists(path)) return;
        Guard(path);
        for (int i = 0; i < 20; i++) {
            try {
                File.Delete(path);
                return;
            } catch (IOException) {
                if (i == 19) throw;
                System.Threading.Thread.Sleep(100);
            } catch (UnauthorizedAccessException) {
                if (i == 19) throw;
                System.Threading.Thread.Sleep(100);
            }
        }
    }

    internal void Uninstall(bool keepGrants) {
        if (!Directory.Exists(root)) return;
        Guard(root);
        foreach (string sub in new[] { "bin", "config", "state", "spool", "extensions" }) {
            var p = Path.Combine(root, sub);
            if (Directory.Exists(p)) Guard(p);
        }

        if (File.Exists(Bin("supervisor")) || IsSupervisorRunning()) StopSupervisor(true);
        SendBrowserCommand(ReadConfigOrNull(), null, true);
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

        // Delete supervisor.exe first (with brief handle-release retry) so a locked supervisor
        // never leaves websharp.exe / websharp-host.exe missing in a broken half-uninstalled state.
        foreach (var file in new[] {
            @"bin\supervisor.exe", @"bin\websharp-host.exe", @"bin\websharp.exe", @"bin\websharp-backend.exe",
            "Start.ps1", "Uninstall.ps1"
        }) {
            DeleteWithRetry(Path.Combine(root, file));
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

    internal static bool TryParseReleaseTagUrl(string rawUrl, out string version, out string releaseUrl) {
        version = "";
        releaseUrl = ReleasesLatestPage;
        if (String.IsNullOrWhiteSpace(rawUrl)) return false;
        string abs = rawUrl.Trim();
        try {
            Uri uri;
            if (Uri.TryCreate(abs, UriKind.Absolute, out uri)) abs = uri.AbsoluteUri;
            else if (Uri.TryCreate(new Uri(ReleasesLatestPage), abs, out uri)) abs = uri.AbsoluteUri;
        } catch { }
        const string marker = "/releases/tag/";
        int idx = abs.IndexOf(marker, StringComparison.OrdinalIgnoreCase);
        if (idx < 0) return false;
        string rest = abs.Substring(idx + marker.Length);
        int cut = rest.IndexOfAny(new[] { '?', '#', '/' });
        if (cut >= 0) rest = rest.Substring(0, cut);
        rest = Uri.UnescapeDataString(rest).Trim();
        if (String.IsNullOrEmpty(rest)) return false;
        version = rest.StartsWith("v", StringComparison.OrdinalIgnoreCase) ? rest.Substring(1) : rest;
        releaseUrl = abs;
        return !String.IsNullOrEmpty(version);
    }

    static bool TryFetchRedirectRelease(string method, out string version, out string releaseUrl) {
        version = "";
        releaseUrl = ReleasesLatestPage;
        var req = (HttpWebRequest)WebRequest.Create(ReleasesLatestPage);
        req.Method = method;
        req.AllowAutoRedirect = false;
        req.UserAgent = "WebSharp-Manager/" + Version;
        req.Timeout = 8000;
        req.ReadWriteTimeout = 8000;
        using (var resp = (HttpWebResponse)req.GetResponse()) {
            string loc = resp.Headers["Location"] ?? "";
            if (!String.IsNullOrEmpty(loc) && TryParseReleaseTagUrl(loc, out version, out releaseUrl))
                return true;
            if (resp.ResponseUri != null && TryParseReleaseTagUrl(resp.ResponseUri.AbsoluteUri, out version, out releaseUrl))
                return true;
        }
        return false;
    }

    internal Map CheckLatestRelease() {
        ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
        string ver, url;
        // Prefer GitHub's unthrottled 302 redirect on /releases/latest to avoid 403 API IP rate limits.
        try {
            if (TryFetchRedirectRelease("HEAD", out ver, out url))
                return new Map { { "latestVersion", ver }, { "releaseUrl", url } };
        } catch { }
        try {
            if (TryFetchRedirectRelease("GET", out ver, out url))
                return new Map { { "latestVersion", ver }, { "releaseUrl", url } };
        } catch { }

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
            ver = tag.StartsWith("v", StringComparison.OrdinalIgnoreCase) ? tag.Substring(1) : tag;
            url = (parsed.ContainsKey("html_url") ? parsed["html_url"] as string : "") ?? ReleasesLatestPage;
            return new Map { { "latestVersion", ver }, { "releaseUrl", url } };
        }
    }

    Dictionary<string, string> expectedBrowserIds;
    Dictionary<string, string> GetExpectedBrowserIds() {
        if (expectedBrowserIds != null) return expectedBrowserIds;
        var map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        try {
            using (var resource = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload"))
            using (var zip = new ZipArchive(resource, ZipArchiveMode.Read)) {
                var entry = zip.GetEntry("browser-keys.json");
                if (entry != null) {
                    var keys = json.Deserialize<Dictionary<string, string>>(Encoding.UTF8.GetString(Bytes(entry)));
                    if (keys != null) {
                        foreach (var kv in keys) map[kv.Key] = Id(kv.Value);
                    }
                }
            }
        } catch { }
        expectedBrowserIds = map;
        return map;
    }

    bool CheckBinariesMatchPayload() {
        if (!IsInstalled) return false;
        try {
            using (var resource = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload"))
            using (var zip = new ZipArchive(resource, ZipArchiveMode.Read)) {
                foreach (var exe in new[] { "supervisor", "websharp-host", "websharp" }) {
                    var entry = zip.GetEntry("bin/" + exe + ".exe");
                    if (entry == null) continue;
                    var path = Bin(exe);
                    var fi = new FileInfo(path);
                    if (!fi.Exists || fi.Length != entry.Length) return false;
                    if (!File.ReadAllBytes(path).SequenceEqual(Bytes(entry))) return false;
                }
            }
            return true;
        } catch {
            return true;
        }
    }

    Map ReadJsonCached(string path) {
        if (!File.Exists(path)) return null;
        try {
            var fi = new FileInfo(path);
            ProfileCacheEntry cached;
            if (profileCache.TryGetValue(path, out cached) &&
                cached.LastWriteUtc == fi.LastWriteTimeUtc &&
                cached.Length == fi.Length) {
                return cached.Parsed;
            }
            string text;
            using (var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
            using (var sr = new StreamReader(fs, Encoding.UTF8)) {
                text = sr.ReadToEnd();
            }
            var parsed = json.Deserialize<Map>(text);
            profileCache[path] = new ProfileCacheEntry {
                LastWriteUtc = fi.LastWriteTimeUtc,
                Length = fi.Length,
                Parsed = parsed
            };
            return parsed;
        } catch {
            return null;
        }
    }

    string ReadStagedExtensionVersion(string browser) {
        if (browser == "Firefox") return "";
        var path = Path.Combine(Folder(browser), "manifest.json");
        var m = ReadJsonCached(path);
        return ReadString(m, "version", "");
    }

    static int ReadInt(Map map, string key, int fallback) {
        if (map == null || !map.ContainsKey(key) || map[key] == null) return fallback;
        try { return Convert.ToInt32(map[key]); }
        catch { return fallback; }
    }

    static bool IsWebSharpManifest(Map manifest) {
        if (manifest == null) return false;
        string name = ReadString(manifest, "name", "");
        if (String.Equals(name, "Web#", StringComparison.OrdinalIgnoreCase)) return true;
        if (String.Equals(name, "WebSharp", StringComparison.OrdinalIgnoreCase)) return true;
        string desc = ReadString(manifest, "description", "");
        return desc.IndexOf("Web# runtime", StringComparison.OrdinalIgnoreCase) >= 0;
    }

    internal Map InspectBrowserExtension(string browser, string targetVersion) {
        string stagedVersion = ReadStagedExtensionVersion(browser);
        var result = new Map {
            { "extStatus", "unknown" },
            { "extVersion", "" },
            { "stagedVersion", stagedVersion }
        };
        bool useOverride = !String.IsNullOrEmpty(BrowserProfileBaseOverride);
        if (sandbox && !useOverride) return result;

        if (browser == "Firefox") {
            string baseDir = useOverride
                ? Path.Combine(BrowserProfileBaseOverride, "Firefox")
                : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), @"Mozilla\Firefox\Profiles");
            if (!Directory.Exists(baseDir)) return result;
            var files = new List<string>();
            var direct = Path.Combine(baseDir, "extensions.json");
            if (File.Exists(direct)) files.Add(direct);
            try {
                foreach (var dir in Directory.GetDirectories(baseDir)) {
                    var f = Path.Combine(dir, "extensions.json");
                    if (File.Exists(f)) files.Add(f);
                }
            } catch { }
            if (files.Count == 0) return result;

            bool parsedAny = false;
            string foundVer = "";
            bool foundActive = false;
            bool foundAny = false;
            foreach (var f in files) {
                var doc = ReadJsonCached(f);
                if (doc == null || !doc.ContainsKey("addons")) continue;
                parsedAny = true;
                var addons = doc["addons"] as System.Collections.IEnumerable;
                if (addons == null) continue;
                foreach (var item in addons) {
                    var addon = item as Map;
                    if (addon == null) continue;
                    if (!String.Equals(ReadString(addon, "id", ""), Gecko, StringComparison.OrdinalIgnoreCase)) continue;
                    string ver = ReadString(addon, "version", "");
                    bool active = ReadBool(addon, "active", true) && !ReadBool(addon, "userDisabled", false);
                    if (!foundAny || (active && !foundActive) || (active && ver == targetVersion)) {
                        foundAny = true;
                        foundVer = ver;
                        foundActive = active;
                    }
                }
            }
            if (!parsedAny) return result;
            if (!foundAny) {
                result["extStatus"] = "not_installed";
                return result;
            }
            result["extVersion"] = foundVer;
            if (!foundActive) result["extStatus"] = "disabled";
            else if (!String.IsNullOrEmpty(targetVersion) && foundVer == targetVersion) result["extStatus"] = "ok";
            else result["extStatus"] = "outdated";
            return result;
        }

        // Chromium-family browsers (Edge, Chrome, Opera)
        string expectedId;
        if (!GetExpectedBrowserIds().TryGetValue(browser, out expectedId) || String.IsNullOrEmpty(expectedId))
            return result;

        string userData;
        if (useOverride) {
            userData = Path.Combine(BrowserProfileBaseOverride, browser);
        } else if (browser == "Edge") {
            userData = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Microsoft\Edge\User Data");
        } else if (browser == "Chrome") {
            userData = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Google\Chrome\User Data");
        } else if (browser == "Brave" || browser == "Vivaldi" || browser == "Chromium") {
            string dir = browser == "Brave" ? @"BraveSoftware\Brave-Browser" : browser;
            userData = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), dir, "User Data");
        } else if (browser == "Opera") {
            userData = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), @"Opera Software\Opera Stable");
        } else {
            return result;
        }
        if (!Directory.Exists(userData)) return result;

        var prefFiles = new List<string>();
        var profileDirs = new List<string>();
        if (browser == "Opera" || File.Exists(Path.Combine(userData, "Preferences")) || File.Exists(Path.Combine(userData, "Secure Preferences"))) {
            profileDirs.Add(userData);
        }
        try {
            foreach (var dir in Directory.GetDirectories(userData)) {
                if ((File.GetAttributes(dir) & FileAttributes.ReparsePoint) == 0 &&
                    (File.Exists(Path.Combine(dir, "Preferences")) || File.Exists(Path.Combine(dir, "Secure Preferences"))))
                    profileDirs.Add(dir);
            }
        } catch { }
        foreach (var dir in profileDirs) {
            foreach (var fn in new[] { "Secure Preferences", "Preferences" }) {
                var p = Path.Combine(dir, fn);
                if (File.Exists(p)) prefFiles.Add(p);
            }
        }
        if (prefFiles.Count == 0) return result;

        bool parsedAnyPref = false;
        bool hasExpected = false;
        string expVer = "";
        bool expEnabled = false;
        bool expUnpacked = false;
        bool hasWrongId = false;
        string wrongVer = "";

        foreach (var pf in prefFiles) {
            var doc = ReadJsonCached(pf);
            if (doc == null) continue;
            parsedAnyPref = true;
            var exts = doc.ContainsKey("extensions") ? doc["extensions"] as Map : null;
            var settings = exts != null && exts.ContainsKey("settings") ? exts["settings"] as Map : null;
            if (settings == null) continue;

            foreach (var kv in settings) {
                var entry = kv.Value as Map;
                if (entry == null) continue;
                var manifest = entry.ContainsKey("manifest") ? entry["manifest"] as Map : null;
                // Chromium can omit the manifest for unpacked extensions.
                bool expected = String.Equals(kv.Key, expectedId, StringComparison.OrdinalIgnoreCase);
                if (!expected && manifest == null) continue;
                int state = ReadInt(entry, "state", 1);
                int location = ReadInt(entry, "location", 0);
                string ver = manifest == null ? "" : ReadString(manifest, "version", "");
                var reasons = entry.ContainsKey("disable_reasons") ? entry["disable_reasons"] : null;
                var flags = reasons as System.Collections.IEnumerable;
                bool disabled = flags != null ? flags.Cast<object>().Any() : ReadInt(entry, "disable_reasons", 0) != 0;
                bool enabled = state == 1 && !disabled;
                bool unpacked = location == 4;

                if (expected) {
                    if (!hasExpected || (enabled && !expEnabled) || (enabled && ver == targetVersion)) {
                        hasExpected = true;
                        expVer = ver;
                        expEnabled = enabled;
                        expUnpacked = unpacked;
                    }
                } else if (IsWebSharpManifest(manifest)) {
                    if (!hasWrongId || enabled) {
                        hasWrongId = true;
                        wrongVer = ver;
                    }
                }
            }
        }

        if (!parsedAnyPref) return result;
        if (hasExpected) {
            result["extVersion"] = expVer;
            if (!expEnabled) {
                result["extStatus"] = "disabled";
            } else if (String.IsNullOrEmpty(expVer)) {
                result["extStatus"] = "installed";
            } else if (!String.IsNullOrEmpty(targetVersion) && expVer == targetVersion) {
                result["extStatus"] = "ok";
            } else if (expUnpacked && !String.IsNullOrEmpty(stagedVersion) && stagedVersion == targetVersion && expVer != targetVersion) {
                result["extStatus"] = "reload_needed";
            } else {
                result["extStatus"] = "outdated";
            }
            return result;
        }
        if (hasWrongId) {
            result["extStatus"] = "wrong_id";
            result["extVersion"] = wrongVer;
            return result;
        }
        result["extStatus"] = "not_installed";
        return result;
    }

    // One record per live host, created after authentication (data) or pipe
    // creation (control). These records are observational only. Never use a
    // record as authority to send commands or enable an unregistered browser.
    internal sealed class BrowserPorts {
        internal readonly HashSet<string> Data = new HashSet<string>();
        internal readonly HashSet<string> Control = new HashSet<string>();
        internal readonly HashSet<int> ControlHosts = new HashSet<int>();
        internal readonly SortedSet<string> Versions = new SortedSet<string>(StringComparer.Ordinal);
        internal bool Online { get { return Data.Count + Control.Count != 0; } }
        internal bool Reloadable { get { return Control.Count != 0 && Data.IsSubsetOf(Control); } }
        internal bool Add(string role, string version, string instance) {
            Guid id;
            if ((role != "data" && role != "control") || !Guid.TryParseExact(instance, "D", out id)
                || String.IsNullOrEmpty(version) || version.Length > 32 ||
                version.Split('.').Any(n => n.Length == 0 || !n.All(c => c >= '0' && c <= '9'))) return false;
            Versions.Add(version);
            (role == "control" ? Control : Data).Add(id.ToString("D"));
            return true;
        }
    }

    // The data port and control port have independent lifetimes. A slow or
    // busy command pipe must never affect a snapshot or wake the supervisor.
    Dictionary<string, BrowserPorts> ReadBrowserPorts(Map cfg) {
        var found = Browsers.ToDictionary(b => b, b => new BrowserPorts());
        var pipe = ReadString(cfg, "pipe", "");
        const string prefix = @"\\.\pipe\";
        if (!pipe.StartsWith(prefix + "websharp-", StringComparison.Ordinal)) return found;
        var scope = pipe.Substring(prefix.Length);
        if (!scope.All(c => Char.IsLetterOrDigit(c) || c == '-')) return found;
        var ids = GetExpectedBrowserIds().ToDictionary(x => x.Value, x => x.Key, StringComparer.Ordinal);
        ids[Gecko] = "Firefox";
        foreach (var proc in Process.GetProcessesByName("websharp-host")) {
            using (proc) {
                try {
                    string name = @"Local\" + scope + "-presence-" + proc.Id;
                    using (var record = MemoryMappedFile.OpenExisting(name, MemoryMappedFileRights.Read))
                    using (var view = record.CreateViewAccessor(0, 128, MemoryMappedFileAccess.Read)) {
                        byte[] data = new byte[128];
                        view.ReadArray(0, data, 0, data.Length);
                        int line = Array.IndexOf(data, (byte)10);
                        if (line < 0) continue;
                        string[] fields = Encoding.ASCII.GetString(data, 0, line).Split(' ');
                        string browser;
                        if (fields.Length != 5 || fields[0] != "WS1" || !ids.TryGetValue(fields[2], out browser)) continue;
                        if (found[browser].Add(fields[1], fields[3], fields[4]) && fields[1] == "control")
                            found[browser].ControlHosts.Add(proc.Id);
                    }
                } catch (FileNotFoundException) {
                    // Non-extension CLI host, startup or a concurrent close.
                } catch (UnauthorizedAccessException) {
                    // A different Windows account/session has no accessible mapping.
                } catch (IOException) {
                    // Host exit raced with opening its read-only view.
                }
            }
        }
        return found;
    }

    // This is the single Windows state reducer, shared by both snapshot
    // paths, the WebView and the native fallback. Disk cannot assert liveness.
    internal static void ResolveBrowser(Map info, BrowserPorts ports, string targetVersion) {
        string version = ReadString(info, "extVersion", "");
        string status = ReadString(info, "extStatus", "unknown");
        if (ports.Online) {
            // Deterministic even for multiple profiles with different versions.
            version = ports.Versions.FirstOrDefault(v => v != targetVersion) ?? targetVersion;
            status = version == targetVersion ? "ok" :
                (ReadString(info, "stagedVersion", "") == targetVersion ? "reload_needed" : "outdated");
        }
        bool mismatch = status == "reload_needed" || status == "outdated" ||
            (version.Length > 0 && version != targetVersion);
        info["extVersion"] = version;
        info["extStatus"] = status;
        info["online"] = ports.Online;
        info["dataConnected"] = ports.Data.Count != 0;
        info["controlConnected"] = ports.Control.Count != 0;
        info["canReload"] = ports.Reloadable;
        info["liveVersions"] = ports.Versions.ToArray();
        info["connection"] = mismatch ? "mismatch" : ports.Online ? "connected" :
            status == "not_installed" ? "missing" : status == "unknown" ? "unknown" : "disconnected";
    }

    // Commands still require the host at this installation's executable path,
    // a live pipe in its namespace, and the verified extension identity.
    int SendBrowserCommand(Map cfg, string only, bool detach, HashSet<int> targets = null) {
        int sent = 0;
        var pipe = ReadString(cfg, "pipe", "");
        if (!pipe.StartsWith(@"\\.\pipe\", StringComparison.OrdinalIgnoreCase)) return sent;
        var ids = GetExpectedBrowserIds();
        foreach (var proc in Process.GetProcessesByName("websharp-host")) {
            using (proc) {
                try {
                    // Skip unrelated data hosts. Only detach during replacement or
                    // uninstall needs to find listeners from the previous version.
                    if (targets != null && !targets.Contains(proc.Id)) continue;
                    if (!String.Equals(proc.MainModule.FileName, Bin("websharp-host"), StringComparison.OrdinalIgnoreCase)) continue;
                    using (var client = new NamedPipeClientStream(".", pipe.Substring(@"\\.\pipe\".Length) + "-extension-" + proc.Id,
                        PipeDirection.InOut, PipeOptions.Asynchronous, TokenImpersonationLevel.Anonymous)) {
                        client.Connect(250);
                        var data = new byte[80];
                        int count = 0;
                        while (count < data.Length) {
                            var read = client.ReadAsync(data, count, data.Length - count);
                            if (!read.Wait(300) || read.Result == 0) break;
                            count += read.Result;
                            if (data[count - 1] == 10) break;
                        }
                        if (count == 0 || data[count - 1] != 10) continue;
                        var parts = Encoding.ASCII.GetString(data, 0, count - 1).Split(' ');
                        if (parts.Length != 2 || parts[1].Length > 32 || !parts[1].All(ch => Char.IsDigit(ch) || ch == '.')) continue;
                        string browser = parts[0] == Gecko ? "Firefox" : ids.FirstOrDefault(x => x.Value == parts[0]).Key;
                        if (browser == null || (only != null && browser != only)) continue;
                        client.WriteByte((byte)(detach ? 'X' : 'R'));
                        client.Flush();
                        sent++;
                    }
                    if (detach) proc.WaitForExit(1200);
                } catch (Exception ex) {
                    if (!(ex is IOException || ex is TimeoutException || ex is InvalidOperationException ||
                        ex is UnauthorizedAccessException || ex is System.ComponentModel.Win32Exception ||
                        ex is AggregateException)) throw;
                }
            }
        }
        return sent;
    }

    internal bool ReloadBrowser(string browser) {
        var cfg = ReadConfigOrNull();
        if (!Browsers.Contains(browser) || !ReadBrowsers(cfg).Contains(browser)) return false;
        var ports = ReadBrowserPorts(cfg)[browser];
        return ports.Reloadable && ports.ControlHosts.Count > 0 &&
            SendBrowserCommand(cfg, browser, false, ports.ControlHosts) == ports.ControlHosts.Count;
    }

    internal Map BrowserSnapshot() {
        var cfg = ReadConfigOrNull();
        return new Map { { "browsers", BrowserRows(cfg, IsInstalled) } };
    }

    Map[] BrowserRows(Map cfg, bool installed) {
        // Compare with the installed release. Polls must not alternate between
        // the supervisor, the EXE in Downloads and the installed package.
        string targetExtVersion = installed ? ReadString(cfg, "version", "0.1.0") : Version;
        var live = ReadBrowserPorts(cfg);
        var manual = ReadBrowsers(cfg, "manualBrowsers");
        var bridgedSet = ReadBrowsers(cfg);
        var browsers = new List<Map>();
        foreach (var b in Browsers) {
            bool regOk = bridgedSet.Contains(b);
            if (installed && !sandbox && regOk) {
                string vendor = b == "Edge" ? @"Microsoft\Edge" : (b == "Firefox" ? "Mozilla" : @"Google\Chrome");
                try {
                    using (var k = Registry.CurrentUser.OpenSubKey(HostRegistryKey(vendor))) {
                        regOk = k != null && !String.IsNullOrEmpty(k.GetValue("") as string);
                    }
                } catch { }
            }
            var ports = live[b];
            bool detected = ports.Online || FindBrowserExe(b) != null;
            var extInfo = detected || manual.Contains(b) ? InspectBrowserExtension(b, targetExtVersion) : new Map {
                { "extStatus", "unknown" }, { "extVersion", "" }, { "stagedVersion", "" }
            };
            ResolveBrowser(extInfo, ports, targetExtVersion);
            extInfo["targetVersion"] = targetExtVersion;
            extInfo["id"] = b;
            extInfo["name"] = b;
            extInfo["detected"] = detected;
            extInfo["manual"] = manual.Contains(b);
            extInfo["bridged"] = installed && regOk;
            browsers.Add(extInfo);
        }
        return browsers.ToArray();
    }

    internal Map GetStatusSnapshot(bool dark) {
        var cfg = ReadConfigOrNull();
        var missing = MissingCoreFiles();
        var installed = missing.Length == 0;
        var runningProcess = IsSupervisorRunning();
        var corrupted = !installed && (HasAnyBinary || runningProcess);
        var running = installed && runningProcess;

        bool healthy = false;
        string doctorError = "";
        string liveVersion = "";
        if (installed && running) {
            string docRaw = RunDoctorJson(out healthy);
            try {
                var parsed = json.Deserialize<Map>(docRaw);
                if (parsed != null) {
                    doctorError = ReadString(parsed, "error", "");
                    var hello = parsed.ContainsKey("hello") ? parsed["hello"] as Map : null;
                    if (hello != null) {
                        var hres = hello.ContainsKey("result") ? hello["result"] as Map : null;
                        if (hres != null) liveVersion = ReadString(hres, "version", "");
                        if (String.IsNullOrEmpty(liveVersion)) liveVersion = ReadString(hello, "version", "");
                    }
                }
            } catch { }
            if (!healthy && String.IsNullOrEmpty(doctorError)) doctorError = "NOT_CONNECTED";
        } else if (corrupted) {
            doctorError = "NOT_INSTALLED";
        }

        bool binariesMatch = installed && CheckBinariesMatchPayload();
        string cfgVersion = ReadString(cfg, "version", "");
        // Never pretend an old install.json without a "version" field matches the bundled version.
        string reportedVersion = installed
            ? (!String.IsNullOrEmpty(liveVersion) ? liveVersion : cfgVersion)
            : (corrupted ? cfgVersion : Version);
        if (installed && String.IsNullOrEmpty(reportedVersion)) reportedVersion = "0.1.0";
        bool needsRepair = corrupted || (installed && (!binariesMatch || (running && !healthy)));

        var browsers = BrowserRows(cfg, installed);
        return new Map {
            { "platform", "windows" },
            { "dark", dark },
            { "sysLang", IsZh ? "zh" : "en" },
            { "installed", installed },
            { "corrupted", corrupted },
            { "missingFiles", corrupted ? missing : new string[0] },
            { "binariesMatch", binariesMatch },
            { "needsRepair", needsRepair },
            { "running", running || (corrupted && runningProcess) },
            { "healthy", healthy },
            { "doctorError", doctorError },
            { "version", reportedVersion },
            { "bundledVersion", Version },
            { "memoryMb", runningProcess ? GetSupervisorMemoryMb() : 0.0 },
            { "rootPath", root },
            { "loginAutoStart", ReadLoginAutoStart() },
            { "idleSleep", ReadBool(cfg, "idleSleep", true) },
            { "langPref", ReadString(cfg, "langPref", "auto") },
            { "browsers", browsers }
        };
    }
}

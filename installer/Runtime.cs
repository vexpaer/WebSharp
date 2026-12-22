using System;
using System.IO;
using System.IO.Compression;
using System.Linq;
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
    static readonly bool IsZh = CultureInfo.CurrentUICulture.TwoLetterISOLanguageName.Equals("zh", StringComparison.OrdinalIgnoreCase);
    static string L(string zh, string en) { return IsZh ? zh : en; }

    internal const string Gecko = "positron@dev.positron.runtime";
    internal const string Name = "dev.positron.runtime";
    internal static readonly string[] Browsers = { "Edge", "Firefox", "Opera", "Chrome" };
    readonly JavaScriptSerializer json = new JavaScriptSerializer();
    readonly string root;
    readonly bool sandbox;
    internal readonly Dictionary<string, string> Registrations = new Dictionary<string, string>();
    internal Runtime(string directory, bool test) {
        root = directory;
        sandbox = test;
        if (test) ExternalPackage = "";
    }
    internal string Folder(string browser) { return Path.Combine(root, "extensions", browser); }
    internal const string Xpi = "Positron-Firefox.xpi";
    internal string FirefoxPackage { get { return Path.Combine(Folder("Firefox"), Xpi); } }
    internal string ExternalPackage = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, Xpi);
    internal bool HasPackage {
        get {
            using (var resource = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload"))
            using (var zip = new ZipArchive(resource, ZipArchiveMode.Read))
                return zip.GetEntry(Xpi) != null || File.Exists(ExternalPackage) || File.Exists(FirefoxPackage);
        }
    }
    // Only Firefox can validate Mozilla's signature. Check package identity
    // and exact build contents here before handing the intact archive to it.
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
    string Config(string name) { return Path.Combine(root, "config", name + ".json"); }
    string Bin(string name) { return Path.Combine(root, "bin", name + ".exe"); }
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
    // Ask the installed supervisor to exit only when the binary changes.
    // Its authenticated shutdown operation refuses active sessions and jobs.
    internal void StopForUpgrade(byte[] replacement) {
        var exe = Bin("supervisor");
        Guard(exe);
        if (!File.Exists(exe) || File.ReadAllBytes(exe).SequenceEqual(replacement)) return;
        using (var running = Process.GetProcessesByName("supervisor").FirstOrDefault(p => {
            try { return String.Equals(p.MainModule.FileName, exe, StringComparison.OrdinalIgnoreCase); }
            catch { return false; }
        })) {
            if (running == null) return;
            var cli = Bin("positron");
            Guard(cli);
            var info = new ProcessStartInfo(cli, "shutdown --json") { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true };
            using (var p = Process.Start(info))
                if (!p.WaitForExit(5000) || p.ExitCode != 0 || !running.WaitForExit(5000))
                    throw new IOException(L("当前服务仍在使用。请先断开网页连接并等待本机任务完成。", "Web# runtime is still in use. Disconnect open web sessions and wait for tasks to finish."));
        }
    }
    static byte[] Bytes(ZipArchiveEntry entry) {
        using (var stream = entry.Open())
        using (var buffer = new MemoryStream()) { stream.CopyTo(buffer); return buffer.ToArray(); }
    }
    void Register(string browser, string file) {
        var key = @"Software\" + browser + @"\NativeMessagingHosts\" + Name;
        if (!sandbox) using (var existing = Registry.CurrentUser.OpenSubKey(key)) {
            if (existing != null) {
                var value = existing.GetValue("") as string;
                if (!String.Equals(value, file, StringComparison.OrdinalIgnoreCase))
                    throw new IOException(L("已有其他程序登记此主机，请先检查 ", "Another application registered this host key: ") + key);
            }
        }
        Registrations[key] = file;
    }
    internal void Install(string[] selected) {
        if (selected.Length == 0 || selected.Except(Browsers).Any()) throw new ArgumentException(L("请选择浏览器", "Please select at least one browser."));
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
            new Map { { "pipe", @"\\.\pipe\positron-" + Guid.NewGuid() }, { "secret", Guid.NewGuid().ToString() + Guid.NewGuid() } };
        if (!config.ContainsKey("pipe") || !config.ContainsKey("secret"))
            throw new IOException(L("已有安装配置不完整，未覆盖。", "Existing installation config is incomplete and was not overwritten."));
        var all = new HashSet<string>(selected);
        if (config.ContainsKey("browsers")) all.UnionWith(((System.Collections.IEnumerable)config["browsers"]).Cast<string>());
        if (all.Except(Browsers).Any()) throw new IOException(L("未知浏览器配置", "Unknown browser configuration."));
        if (all.Contains("Edge")) Register(@"Microsoft\Edge", Config("edge"));
        if (all.Contains("Firefox")) Register("Mozilla", Config(Name));
        if (all.Contains("Opera") || all.Contains("Chrome")) Register(@"Google\Chrome", Config("chromium"));
        var ids = new Dictionary<string, string>();
        using (var resource = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload"))
        using (var zip = new ZipArchive(resource, ZipArchiveMode.Read)) {
            if (all.Contains("Firefox") && (HasPackage || !sandbox)) {
                var embedded = zip.GetEntry(Xpi);
                byte[] xpi = embedded != null ? Bytes(embedded) : File.ReadAllBytes(File.Exists(ExternalPackage) ? ExternalPackage : FirefoxPackage);
                CheckXpi(zip, xpi);
                Guard(Folder("Firefox")); Directory.CreateDirectory(Folder("Firefox"));
                Save(FirefoxPackage, xpi);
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
            foreach (var exe in new[] { "supervisor", "positron-host", "positron-backend", "positron" })
                Save(Bin(exe), Bytes(zip.GetEntry("bin/" + exe + ".exe")));
            foreach (var script in new[] { "Start.ps1", "Uninstall.ps1" }) Save(Path.Combine(root, script), Bytes(zip.GetEntry(script)));
        }
        config["browsers"] = all.ToArray(); config["origins"] = ids.Values.ToArray();
        config["opera"] = all.Contains("Opera"); config["firefox"] = all.Contains("Firefox");
        foreach (var path in Registrations.Values) {
            var host = new Map { { "name", Name }, { "description", "Web# Native Host" }, { "type", "stdio" }, { "path", Bin("positron-host") } };
            if (path == Config(Name)) host["allowed_extensions"] = new[] { Gecko };
            else {
                var origins = ids.Where(x => (x.Key == "Edge") == (path == Config("edge"))).Select(x => x.Value).ToList();
                host["allowed_origins"] = origins;
            }
            SaveJson(path, host);
        }
        config["autoStart"] = true;
        SaveJson(install, config);
        if (!sandbox) using (var run = Registry.CurrentUser.CreateSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run"))
            run.SetValue("Positron Supervisor", "\"" + Bin("supervisor") + "\"", RegistryValueKind.String);
        if (!sandbox) foreach (var pair in Registrations)
            using (var key = Registry.CurrentUser.CreateSubKey(pair.Key)) key.SetValue("", pair.Value, RegistryValueKind.String);
    }
    internal bool Doctor() {
        var info = new ProcessStartInfo(Bin("positron"), "doctor --json") { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true };
        using (var p = Process.Start(info)) return p.WaitForExit(3000) && p.ExitCode == 0;
    }
    internal void Start() {
        if (Doctor()) return;
        using (Process.Start(new ProcessStartInfo(Bin("supervisor")) { UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = Path.Combine(root, "bin") })) { }
        for (int i = 0; i < 30; i++) { System.Threading.Thread.Sleep(250); if (Doctor()) return; }
        throw new IOException(L("运行时未响应。请关闭正在使用的 Web# 任务后重试。", "Web# runtime did not respond. Close active tasks and retry."));
    }
}

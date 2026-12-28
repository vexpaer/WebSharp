using System;
using System.IO;
using System.Drawing;
using System.Reflection;
using System.Windows.Forms;
using System.Linq;
using System.Diagnostics;
using System.Web.Script.Serialization;
using System.Collections.Generic;
class Check {
    static void Require(bool ok, [System.Runtime.CompilerServices.CallerLineNumber] int line = 0) {
        if(!ok) throw new Exception("Setup assertion failed at CheckSetup.cs line " + line);
    }
    static void Render(Form f,string name) {
        using(var bmp=new Bitmap(f.Width,f.Height)) {
            f.DrawToBitmap(bmp,new Rectangle(0,0,f.Width,f.Height));
            bmp.Save(Path.Combine("dist",name+".png"));
        }
    }
    static void VerifyBrowserStates() {
        var ports = new Runtime.BrowserPorts();
        var info = new Dictionary<string,object> {
            {"extStatus","installed"}, {"extVersion",""}, {"stagedVersion",Runtime.Version}
        };
        string a=Guid.NewGuid().ToString(), b=Guid.NewGuid().ToString();
        Require(!ports.Add("data","broken",a) && !ports.Add("untrusted",Runtime.Version,b));
        Runtime.ResolveBrowser(info, ports, Runtime.Version);
        Require((string)info["connection"]=="disconnected" && !(bool)info["online"]);
        Require(ports.Add("data",Runtime.Version,a));
        Runtime.ResolveBrowser(info, ports, Runtime.Version);
        Require((string)info["connection"]=="connected" && !(bool)info["canReload"]);
        Require(ports.Add("control",Runtime.Version,b));
        Runtime.ResolveBrowser(info, ports, Runtime.Version);
        Require(!(bool)info["canReload"]); // a second profile cannot reload the first
        Require(ports.Add("control",Runtime.Version,a));
        Runtime.ResolveBrowser(info, ports, Runtime.Version);
        Require((bool)info["canReload"]);
        Require(ports.Add("data","0.1.8",b) && ports.Add("data",Runtime.Version,a));
        Runtime.ResolveBrowser(info, ports, Runtime.Version);
        Require((string)info["connection"]=="mismatch" && (string)info["extVersion"]=="0.1.8");
        Require(((string[])info["liveVersions"]).Length==2);
        Console.WriteLine("PASS connection evidence, multi-profile coverage and version priority");
    }
    [STAThread] static int Main() {try{Run();return 0;}catch(Exception e){Console.WriteLine(e.GetType().Name+" "+e.Message+" "+e.StackTrace);return 1;}} static void Run() {
        VerifyBrowserStates();
        Application.SetUnhandledExceptionMode(UnhandledExceptionMode.ThrowException);
        Application.EnableVisualStyles();
        var temp=Path.GetFullPath(Path.GetTempPath());
        var root=Path.Combine(temp,"websharp-setup-"+Guid.NewGuid());
        var rt=new Runtime(root,true);
        try {
            Console.WriteLine("CheckSetup: embedded manager UI + WebView2 discovery");
            using(var uiStream=Assembly.GetExecutingAssembly().GetManifestResourceStream("manager_ui")) {
                Require(uiStream!=null && uiStream.Length>4000);
            }
            var wvInfo=WebView2Host.TryFindRuntime();
            Console.WriteLine("CheckSetup: WebView2 runtime " + (wvInfo!=null ? (wvInfo.Version + " @ " + wvInfo.DllPath) : "not installed (fallback mode)"));

            Console.WriteLine("CheckSetup: first install (Edge)");
            rt.Install(new[]{"Edge"});
            Require(rt.Registrations.Count==1);
            Require(rt.IsInstalled);
            var binaries = Directory.GetFiles(Path.Combine(root,"bin"), "*.exe").Select(executable => Path.GetFileName(executable));
            Require(new HashSet<string>(binaries, StringComparer.OrdinalIgnoreCase).SetEquals(
                new[] { "websharp.exe", "websharp-host.exe", "supervisor.exe" }));
            var json=new JavaScriptSerializer();
            var schema=json.Deserialize<dynamic>(File.ReadAllText("contracts/request.schema.json"));
            var path=Path.Combine(root,"config","install.json");
            var secret=json.Deserialize<Dictionary<string,object>>(File.ReadAllText(path))["secret"];

            Console.WriteLine("CheckSetup: upgrade + Firefox without XPI");
            rt.Install(Runtime.Browsers);
            rt.Install(new[]{"Edge"});
            Require(rt.Registrations.Count==3);
            var cfg=json.Deserialize<Dictionary<string,object>>(File.ReadAllText(path));
            Require(secret.Equals(cfg["secret"]) && ((System.Collections.IEnumerable)cfg["origins"]).Cast<string>().Distinct().Count()==Runtime.Browsers.Length - 1);
            foreach(var file in rt.Registrations.Values) Require(File.Exists(file));
            var ffManifest=Path.Combine(root,"config",Runtime.Name+".json");
            Require(File.Exists(ffManifest) && File.ReadAllText(ffManifest).Contains(Runtime.Gecko));
            foreach(var name in Runtime.Browsers.Where(n=>n!="Firefox")) Require(File.Exists(Path.Combine(rt.Folder(name),"manifest.json")));

            Console.WriteLine("CheckSetup: browser toggle + settings persistence");
            rt.SetBrowserBridge("Firefox",false);
            Require(!File.Exists(ffManifest));
            rt.SetBrowserBridge("Firefox",true);
            Require(File.Exists(ffManifest));
            rt.SetLoginAutoStart(true);
            Require(rt.ReadLoginAutoStart());
            rt.SetLoginAutoStart(false);
            Require(!rt.ReadLoginAutoStart());
            rt.SetIdleSleep(true);
            rt.SetLanguagePref("en");
            var snap=rt.GetStatusSnapshot(false);
            Require((bool)snap["installed"] && (string)snap["version"]==Runtime.Version && (bool)snap["idleSleep"] && (string)snap["langPref"]=="en");

            Console.WriteLine("CheckSetup: render manager offscreen");
            using(var form=new Setup(rt,false)) {
                form.ShowInTaskbar=false; form.Opacity=0; form.StartPosition=FormStartPosition.Manual;
                form.Location=new Point(-5000,-5000); form.Show();
                form.RefreshFallbackUi();
                Render(form,"setup");
            }

            Console.WriteLine("CheckSetup: start, live memory, and sleep supervisor");
            rt.Start();
            Require(rt.Doctor());
            Require(rt.IsSupervisorRunning());
            Require(rt.GetSupervisorMemoryMb()>0.0);
            rt.StopSupervisor();
            Require(!rt.Doctor());

            Console.WriteLine("CheckSetup: live extension overrides disk; reload is targeted and does not wake supervisor");
            using (var watch = Process.Start(new ProcessStartInfo(rt.Bin("websharp-host"),
                    "chrome-extension://akndfhhbhdnmlmpdpnkppefgkjifliji/") {
                    UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true, RedirectStandardOutput = true })) {
                try {
                    var reader = new BinaryReader(watch.StandardOutput.BaseStream);
                    Func<string> read = () => {
                        int length = reader.ReadInt32();
                        Require(length > 0 && length < 1024);
                        return System.Text.Encoding.UTF8.GetString(reader.ReadBytes(length));
                    };
                    var writer = new BinaryWriter(watch.StandardInput.BaseStream);
                    var message = System.Text.Encoding.UTF8.GetBytes(json.Serialize(new {op="manager.watch", version=Runtime.Version}));
                    writer.Write(message.Length);
                    writer.Write(message);
                    writer.Flush();
                    var ready = System.Threading.Tasks.Task.Run(read);
                    Require(ready.Wait(5000) && ready.Result.Contains("manager.ready"));
                    var rows = (Dictionary<string,object>[])rt.BrowserSnapshot()["browsers"];
                    var edge = rows.Single(row => (string)row["id"] == "Edge");
                    Require((bool)edge["online"] && (string)edge["extStatus"] == "ok");
                    Require((bool)edge["canReload"] && (bool)edge["controlConnected"] && !(bool)edge["dataConnected"]);
                    // A busy command pipe must never change the liveness verdict.
                    using (var held = new System.IO.Pipes.NamedPipeClientStream(".", ((string)cfg["pipe"]).Substring(@"\\.\pipe\".Length) + "-extension-" + watch.Id,
                        System.IO.Pipes.PipeDirection.InOut)) {
                        held.Connect(2000);
                        Require(held.ReadByte() >= 0);
                        var during = (Dictionary<string,object>[])rt.BrowserSnapshot()["browsers"];
                        Require((bool)during.Single(row => (string)row["id"]=="Edge")["online"]);
                        held.WriteByte((byte)'?');
                    }
                    Require(!rt.ReloadBrowser("Chrome"));
                    Require(rt.ReloadBrowser("Edge"));
                    var response = System.Threading.Tasks.Task.Run(read);
                    Require(response.Wait(5000) && response.Result.Contains("manager.reload"));
                    Require(watch.WaitForExit(5000) && watch.ExitCode == 0);
                    Require(!rt.IsSupervisorRunning() && !rt.ReloadBrowser("Edge"));
                } finally {
                    if (!watch.HasExited) watch.Kill();
                }
            }

            // The first authorized native host should recover the runtime on demand.
            foreach(var file in rt.Registrations.Values) {
                Console.WriteLine("CheckSetup: cold start / handshake " + Path.GetFileName(file));
                var host=json.Deserialize<Dictionary<string,object>>(File.ReadAllText(file));
                var args=host.ContainsKey("allowed_extensions") ? new[]{"\""+file+"\" "+Runtime.Gecko} :
                    ((System.Collections.IEnumerable)host["allowed_origins"]).Cast<string>();
                foreach(var arg in args) {
                    var info=new ProcessStartInfo((string)host["path"],arg){UseShellExecute=false,CreateNoWindow=true,RedirectStandardInput=true,RedirectStandardOutput=true};
                    using(var p=Process.Start(info)) {
                        var reply=System.Threading.Tasks.Task.Run(() => {
                            var reader=new BinaryReader(p.StandardOutput.BaseStream);
                            int size=reader.ReadInt32();
                            Require(size>0 && size<=262144);
                            var bytes=reader.ReadBytes(size);
                            Require(bytes.Length==size);
                            return System.Text.Encoding.UTF8.GetString(bytes);
                        });
                        string instance = Guid.NewGuid().ToString();
                        var versionedHello=json.Serialize(new {op="hello",id="setup",v=schema["properties"]["v"]["const"],
                            profile=Guid.NewGuid().ToString(),token=Guid.NewGuid().ToString("N"),
                            instance,extensionVersion=Runtime.Version});
                        var msg=System.Text.Encoding.UTF8.GetBytes(versionedHello);
                        var writer=new BinaryWriter(p.StandardInput.BaseStream);
                        writer.Write(msg.Length);writer.Write(msg);writer.Flush();
                        Require(reply.Wait(10000) && reply.Result.Contains("\"ok\":true"));
                        var before=(Dictionary<string,object>[])rt.BrowserSnapshot()["browsers"];
                        var connected=before.Single(row => (bool)row["online"]);
                        var name=(string)connected["id"];
                        Require((string)connected["connection"]=="connected" && (bool)connected["dataConnected"]);
                        Require(!(bool)connected["controlConnected"] && !(bool)connected["canReload"] && !rt.ReloadBrowser(name));
                        if (file==rt.Config("edge")) Require(name=="Edge");
                        if (file==rt.Config(Runtime.Name)) Require(name=="Firefox");
                        if (name=="Edge") {
                            var full=(Dictionary<string,object>[])rt.GetStatusSnapshot(false)["browsers"];
                            Require((string)full.Single(row=>(string)row["id"]==name)["connection"]=="connected");
                            // Reconnect a real control host while preserving the open data port.
                            Func<Dictionary<string,object>> edgeRow = () =>
                                ((Dictionary<string,object>[])rt.BrowserSnapshot()["browsers"]).Single(row=>(string)row["id"]=="Edge");
                            using (var watch = Process.Start(info)) {
                                try {
                                    var hand = System.Text.Encoding.UTF8.GetBytes(json.Serialize(new {op="manager.watch", version=Runtime.Version, instance}));
                                    var send = new BinaryWriter(watch.StandardInput.BaseStream);
                                    send.Write(hand.Length);send.Write(hand);send.Flush();
                                    var input = new BinaryReader(watch.StandardOutput.BaseStream);
                                    var ready = System.Threading.Tasks.Task.Run(() =>
                                        System.Text.Encoding.UTF8.GetString(input.ReadBytes(input.ReadInt32())));
                                    Require(ready.Wait(5000) && ready.Result.Contains("manager.ready"));
                                    var both=edgeRow();
                                    Require((bool)both["canReload"] && (bool)both["dataConnected"]);
                                    watch.Kill();
                                    Require(watch.WaitForExit(5000));
                                    var dataOnly=edgeRow();
                                    Require((string)dataOnly["connection"]=="connected" && !(bool)dataOnly["canReload"]);
                                    Console.WriteLine("PASS Edge control host crash preserves authenticated data connection");
                                } finally {
                                    if (!watch.HasExited) watch.Kill();
                                }
                            }
                        }
                        Console.WriteLine("PASS authenticated data without manager.watch: " + name);
                        p.StandardInput.Close();
                        if(!p.WaitForExit(15000)){p.Kill();throw new TimeoutException("Native host did not exit");}
                        Require(p.ExitCode==0);
                        var after=(Dictionary<string,object>[])rt.BrowserSnapshot()["browsers"];
                        Require(after.All(row => !(bool)row["online"]));
                    }
                }
            }
            Require(rt.Doctor());

            Console.WriteLine("CheckSetup: 302 redirect tag parser & browser extension version inspection");
            string parsedVer, parsedUrl;
            Require(Runtime.TryParseReleaseTagUrl("https://github.com/vexpaer/WebSharp/releases/tag/v0.1.4", out parsedVer, out parsedUrl) && parsedVer == "0.1.4");
            Require(Runtime.TryParseReleaseTagUrl("/vexpaer/WebSharp/releases/tag/v0.1.5?x=1", out parsedVer, out parsedUrl) && parsedVer == "0.1.5");
            Require(!Runtime.TryParseReleaseTagUrl("https://github.com/vexpaer/WebSharp/releases", out parsedVer, out parsedUrl));

            var fakeProfiles = Path.Combine(root, "_fake_profiles");
            var edgeDef = Path.Combine(fakeProfiles, "Edge", "Default");
            var chromeDef = Path.Combine(fakeProfiles, "Chrome", "Default");
            var ffProf = Path.Combine(fakeProfiles, "Firefox", "abc.default");
            Directory.CreateDirectory(edgeDef);
            Directory.CreateDirectory(chromeDef);
            Directory.CreateDirectory(ffProf);
            rt.BrowserProfileBaseOverride = fakeProfiles;
            File.WriteAllText(Path.Combine(edgeDef, "Preferences"),
                "{\"extensions\":{\"settings\":{\"akndfhhbhdnmlmpdpnkppefgkjifliji\":{\"state\":1,\"location\":4,\"manifest\":{\"name\":\"Web#\",\"version\":\"0.1.2\"}}}}}");
            var edgeReload = rt.InspectBrowserExtension("Edge", Runtime.Version);
            Require((string)edgeReload["extStatus"] == "reload_needed" && (string)edgeReload["extVersion"] == "0.1.2");
            var custom = Path.Combine(fakeProfiles, "Edge", "Work Profile");
            Directory.CreateDirectory(custom);
            File.Delete(Path.Combine(edgeDef, "Preferences"));
            var pref = Path.Combine(custom, "Secure Preferences");
            File.WriteAllText(pref, "{\"extensions\":{\"settings\":{\"akndfhhbhdnmlmpdpnkppefgkjifliji\":{\"location\":4,\"disable_reasons\":[]}}}}");
            Require((string)rt.InspectBrowserExtension("Edge", Runtime.Version)["extStatus"] == "installed");
            File.WriteAllText(pref, File.ReadAllText(pref).Replace("[]", "[1]"));
            Require((string)rt.InspectBrowserExtension("Edge", Runtime.Version)["extStatus"] == "disabled");
            File.WriteAllText(Path.Combine(chromeDef, "Preferences"),
                "{\"extensions\":{\"settings\":{\"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\":{\"state\":1,\"location\":4,\"manifest\":{\"name\":\"Web#\",\"version\":\"" + Runtime.Version + "\"}}}}}");
            var chromeWrong = rt.InspectBrowserExtension("Chrome", Runtime.Version);
            Require((string)chromeWrong["extStatus"] == "wrong_id");
            File.WriteAllText(Path.Combine(ffProf, "extensions.json"),
                "{\"addons\":[{\"id\":\"" + Runtime.Gecko + "\",\"version\":\"0.1.2\",\"active\":true,\"userDisabled\":false}]}");
            var ffOld = rt.InspectBrowserExtension("Firefox", Runtime.Version);
            Require((string)ffOld["extStatus"] == "outdated" && (string)ffOld["extVersion"] == "0.1.2");
            rt.BrowserProfileBaseOverride = null;
            Directory.Delete(fakeProfiles, true);

            Console.WriteLine("CheckSetup: corrupted missing websharp.exe detection & recovery while supervisor runs");
            File.Delete(rt.Bin("websharp"));
            Require(!rt.IsInstalled && rt.IsCorrupted);
            var brokenSnap = rt.GetStatusSnapshot(false);
            Require((bool)brokenSnap["corrupted"] && !(bool)brokenSnap["installed"]);
            // StopSupervisor must recover cleanly even when websharp.exe is missing (no Win32 file-not-found).
            rt.StopSupervisor(true);
            Require(!rt.IsSupervisorRunning());
            rt.Install(new[]{"Edge","Firefox"});
            Require(rt.IsInstalled && !rt.IsCorrupted);
            rt.Start();
            Require(rt.Doctor());
            var healthySnap = rt.GetStatusSnapshot(false);
            Require((bool)healthySnap["healthy"] && (string)healthySnap["version"] == Runtime.Version);

            Console.WriteLine("CheckSetup: uninstall keeping grants, reinstall, full uninstall");
            rt.Uninstall(true);
            Require(!rt.IsInstalled && !rt.IsCorrupted && File.Exists(path));
            rt.Install(new[]{"Firefox"});
            Require(rt.IsInstalled);
            var cfg2=json.Deserialize<Dictionary<string,object>>(File.ReadAllText(path));
            Require(secret.Equals(cfg2["secret"]));
            rt.Uninstall(false);
            Require(!rt.IsInstalled && !File.Exists(path));
        } finally {
            Console.WriteLine("CheckSetup: shutdown and cleanup");
            var cli=Path.Combine(root,"bin","websharp.exe");
            if(File.Exists(cli)) {
                using(var p=Process.Start(new ProcessStartInfo(cli,"shutdown --json"){UseShellExecute=false,CreateNoWindow=true,RedirectStandardOutput=true})) p.WaitForExit(5000);
                System.Threading.Thread.Sleep(700);
            }
            if(Directory.Exists(root) && Path.GetFullPath(root).StartsWith(Path.Combine(temp,"websharp-setup-"),StringComparison.OrdinalIgnoreCase)) {
                for(int attempt=0;;attempt++) {
                    try { Directory.Delete(root,true); break; }
                    catch(IOException) { if(attempt>=24) throw; }
                    catch(UnauthorizedAccessException) { if(attempt>=24) throw; }
                    System.Threading.Thread.Sleep(200);
                }
            }
        }
        Console.WriteLine("PASS manager + Firefox zero-XPI + toggles + cold start + browser handshakes + uninstall");
    }
}

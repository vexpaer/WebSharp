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
    static void Require(bool ok) { if(!ok) throw new Exception("Setup assertion failed"); }
    static void Render(Form f,string name) {
        using(var bmp=new Bitmap(f.Width,f.Height)) {
            f.DrawToBitmap(bmp,new Rectangle(0,0,f.Width,f.Height));
            bmp.Save(Path.Combine("dist",name+".png"));
        }
    }
    [STAThread] static int Main() {try{Run();return 0;}catch(Exception e){Console.WriteLine(e.GetType().Name+" "+e.Message+" "+e.StackTrace);return 1;}} static void Run() {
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
            var hello=json.Serialize(new {op="hello",id="setup",v=schema["properties"]["v"]["const"]});
            var path=Path.Combine(root,"config","install.json");
            var secret=json.Deserialize<Dictionary<string,object>>(File.ReadAllText(path))["secret"];

            Console.WriteLine("CheckSetup: upgrade + Firefox without XPI");
            rt.Install(new[]{"Opera","Chrome","Firefox"});
            rt.Install(new[]{"Edge"});
            Require(rt.Registrations.Count==3);
            var cfg=json.Deserialize<Dictionary<string,object>>(File.ReadAllText(path));
            Require(secret.Equals(cfg["secret"]) && ((System.Collections.IEnumerable)cfg["origins"]).Cast<string>().Distinct().Count()==3);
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
                        var msg=System.Text.Encoding.UTF8.GetBytes(hello);
                        var writer=new BinaryWriter(p.StandardInput.BaseStream);
                        writer.Write(msg.Length);writer.Write(msg);writer.Flush();
                        p.StandardInput.Close();
                        if(!p.WaitForExit(15000)){p.Kill();throw new TimeoutException("Native host did not exit");}
                        Require(p.ExitCode==0 && reply.Wait(5000) && reply.Result.Contains("\"ok\":true"));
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
        Console.WriteLine("PASS manager + Firefox zero-XPI + toggles + cold start + 4 browser handshakes + uninstall");
    }
}

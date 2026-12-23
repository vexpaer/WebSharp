using System;
using System.IO;
using System.Drawing;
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
            Console.WriteLine("CheckSetup: first install");
            rt.Install(new[]{"Edge"});
            Require(rt.Registrations.Count==1);
            var json=new JavaScriptSerializer();
            var schema=json.Deserialize<dynamic>(File.ReadAllText("contracts/request.schema.json"));
            var hello=json.Serialize(new {op="hello",id="setup",v=schema["properties"]["v"]["const"]});
            var path=Path.Combine(root,"config","install.json");
            var secret=json.Deserialize<Dictionary<string,object>>(File.ReadAllText(path))["secret"];
            Console.WriteLine("CheckSetup: upgrade and browser registrations");
            rt.Install(new[]{"Opera","Chrome","Firefox"});
            rt.Install(new[]{"Edge"});
            Require(rt.Registrations.Count==3);
            var cfg=json.Deserialize<Dictionary<string,object>>(File.ReadAllText(path));
            Require(secret.Equals(cfg["secret"]) && ((System.Collections.IEnumerable)cfg["origins"]).Cast<string>().Distinct().Count()==3);
            foreach(var file in rt.Registrations.Values) Require(File.Exists(file));
            foreach(var name in Runtime.Browsers.Where(n=>n!="Firefox")) Require(File.Exists(Path.Combine(rt.Folder(name),"manifest.json")));
            Console.WriteLine("CheckSetup: render wizard offscreen");
            using(var form=new Setup(rt)) {
                form.ShowInTaskbar=false; form.Opacity=0; form.StartPosition=FormStartPosition.Manual;
                form.Location=new Point(-5000,-5000); form.Show();
                Render(form,"setup");
                for(int i=0;i<4;i++) { form.Guide(Runtime.Browsers,i); Render(form,"setup-"+Runtime.Browsers[i]); }
            }
            Console.WriteLine("CheckSetup: start and stop supervisor");
            rt.Start();
            Require(rt.Doctor());
            rt.StopForUpgrade(new byte[0]);
            Require(!rt.Doctor());
            // The first authorized native host should recover the runtime.
            foreach(var file in rt.Registrations.Values) {
                Console.WriteLine("CheckSetup: cold start / handshake " + Path.GetFileName(file));
                var host=json.Deserialize<Dictionary<string,object>>(File.ReadAllText(file));
                var args=host.ContainsKey("allowed_extensions") ? new[]{"\""+file+"\" "+Runtime.Gecko} :
                    ((System.Collections.IEnumerable)host["allowed_origins"]).Cast<string>();
                foreach(var arg in args) {
                    var info=new ProcessStartInfo((string)host["path"],arg){UseShellExecute=false,CreateNoWindow=true,RedirectStandardInput=true,RedirectStandardOutput=true};
                    using(var p=Process.Start(info)) {
                        // Drain the length-prefixed reply concurrently with the host.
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
        Console.WriteLine("PASS setup + upgrade + cold start + 4 browser host handshakes");
    }
}

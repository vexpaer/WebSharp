using System;
using System.IO;
using System.Linq;
using System.Drawing;
using System.Diagnostics;
using System.Windows.Forms;
using System.Threading.Tasks;
using System.Collections.Generic;
using Microsoft.Win32;

internal class Setup : Form {
    static readonly Color Ink=Color.FromArgb(27,28,36), Gray=Color.FromArgb(92,95,111), Accent=Color.FromArgb(92,79,226);
    readonly Runtime runtime;
    readonly List<CheckBox> boxes=new List<CheckBox>();
    string[] selected;
    int current;
    bool busy;
    readonly string[] names={"Microsoft Edge","Mozilla Firefox","Opera","Google Chrome"};
    readonly string[] pages={"edge://extensions","about:addons","opera://extensions","chrome://extensions"};
    static readonly string[] exes={"msedge.exe","firefox.exe","opera.exe","chrome.exe"};
    static string Find(int i) {
        var path=@"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\"+exes[i];
        foreach(string prefix in new[]{"HKEY_CURRENT_USER","HKEY_LOCAL_MACHINE"}) {
            var file=(Registry.GetValue(prefix+@"\"+path,"",null) as string ?? "").Trim('"');
            if(File.Exists(file)) return file;
        }
        foreach(string basePath in new[]{Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData)}) {
            var file=Path.Combine(basePath,new[]{@"Microsoft\Edge\Application",@"Mozilla Firefox",@"Opera",@"Google\Chrome\Application"}[i],exes[i]);
            if(File.Exists(file)) return file;
        }
        var opera=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),@"Programs\Opera\opera.exe");
        return i==2 && File.Exists(opera) ? opera : null;
    }
    T Add<T>(T c,int x,int y,int w,int h,string text,int size,Color color,bool bold=false) where T:Control {
        c.SetBounds(x,y,w,h); c.Text=text; c.ForeColor=color;
        c.Font=new Font("Microsoft YaHei UI",size,bold?FontStyle.Bold:FontStyle.Regular,GraphicsUnit.Pixel);
        Controls.Add(c); return c;
    }
    Label Line(string text,int y,int size=14,bool bold=false,int height=30) {
        return Add(new Label {UseMnemonic=false},40,y,540,height,text,size,bold?Ink:Gray,bold);
    }
    Button Action(string title,int x,int y,int width,bool primary,EventHandler click) {
        var b=Add(new Button {FlatStyle=FlatStyle.Flat,Cursor=Cursors.Hand,BackColor=primary?Accent:Color.FromArgb(241,242,247)},x,y,width,42,title,14,primary?Color.White:Ink,true);
        b.FlatAppearance.BorderSize=0; b.Click+=click; return b;
    }
    void Header(string step,string title,string sub) {
        while(Controls.Count>0) Controls[0].Dispose();
        Add(new PictureBox {Image=Icon.ToBitmap(),SizeMode=PictureBoxSizeMode.Zoom},40,30,32,32,"",12,Ink);
        Add(new Label(),82,34,240,30,"Positron",18,Ink,true);
        Add(new Label{TextAlign=ContentAlignment.MiddleRight},325,30,255,32,step,13,Gray);
        Line(title,86,26,true,42); Line(sub,134,14,false,46);
    }
    internal Setup(Runtime rt) {
        runtime=rt;
        AutoScaleMode=AutoScaleMode.None;
        Text="Positron 安装向导"; StartPosition=FormStartPosition.CenterScreen;
        Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        ClientSize=new Size(620,570); BackColor=Color.White;
        FormBorderStyle=FormBorderStyle.FixedDialog; MaximizeBox=false;
        FormClosing+=(s,e)=>e.Cancel=busy;
        Choose();
    }
    internal void Choose() {
        Header("01   /   选择浏览器","在哪些浏览器中使用？","可多选。仅为当前用户安装，保留已有浏览器和任务记录。");
        boxes.Clear();
        var next=Action("开始安装",428,496,152,true,Install);
        for(int i=0;i<4;i++) {
            var detected=Find(i)!=null;
            var box=Add(new CheckBox{BackColor=Color.FromArgb(246,247,250),Padding=new Padding(14,0,0,0),Cursor=Cursors.Hand,Tag=Runtime.Browsers[i]},40,176+i*61,540,54,"   "+names[i],16,Ink,true);
            var label=new Label{AutoSize=false,TextAlign=ContentAlignment.MiddleRight,Bounds=new Rectangle(205,0,315,54),Font=new Font("Microsoft YaHei UI",13,GraphicsUnit.Pixel),ForeColor=Gray,Text=(detected?"已检测到":"未检测到")+"   ·   "+(i==1?(runtime.HasPackage?"140+，正式安装":"140+，需已签名 XPI"):"加载解压缩扩展")};
            box.Controls.Add(label); label.Click+=(s,e)=>box.Checked=!box.Checked;
            boxes.Add(box); box.CheckedChanged+=(s,e)=>next.Enabled=boxes.Any(x=>x.Checked);
        }
        next.EnabledChanged+=(s,e)=>next.BackColor=next.Enabled?Accent:Color.FromArgb(225,227,237);
        next.Enabled=false;
        Line("登录 Windows 时自动启动 Positron。安装后需在浏览器确认一次站点与文件访问权限。",435,13,false,48);
        Action("取消",40,496,96,false,(s,e)=>Close());
    }
    async void Install(object sender,EventArgs e) {
        selected=boxes.Where(b=>b.Checked).Select(b=>(string)b.Tag).ToArray();
        if(selected.Contains("Firefox") && !runtime.HasPackage) {
            using(var picker=new OpenFileDialog {Title="选择 Mozilla 签名的 Positron 扩展",Filter="Firefox 扩展 (*.xpi)|*.xpi"}) {
                if(picker.ShowDialog(this)!=DialogResult.OK) return;
                runtime.ExternalPackage=picker.FileName;
            }
        }
        busy=true;
        Header("02   /   安装组件","正在准备本机服务","正在解压组件、登记所选浏览器并检查连接。");
        Add(new ProgressBar{Style=ProgressBarStyle.Marquee},40,210,540,8,"",12,Gray);
        try {
            await Task.Run(()=>{runtime.Install(selected);runtime.Start();});
            current=0;Guide(selected,current);
        } catch(Exception ex) {
            runtime.ExternalPackage=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,Runtime.Xpi);
            MessageBox.Show(this,ex.Message+"\n如文件正被占用，请在任务结束后退出相关程序再重试。","安装未完成",MessageBoxButtons.OK,MessageBoxIcon.Warning);
            Choose();
        } finally {busy=false;}
    }
    void Copy(string value,Button b) {
        try {Clipboard.SetText(value);b.Text="已复制";} catch(Exception e){MessageBox.Show(e.Message);}
    }
    internal void Guide(string[] list,int step) {
        selected=list; current=step;
        var browser=selected[current]; int i=Array.IndexOf(Runtime.Browsers,browser);
        bool ff=i==1;
        Header("03   /   加载扩展     "+(current+1)+" / "+selected.Length,"连接 "+names[i],"本机服务已就绪。请在目标浏览器完成以下操作，再打开扩展查看连接状态。");
        Line("1    将此地址粘贴到浏览器地址栏并按回车",185,15,true);
        Field(pages[i],220,"复制地址");
        Line(ff?"2    点击齿轮 →「从文件安装附加组件」，打开下面的文件":"2    开启开发者模式，选择「加载已解压的扩展」，粘贴目录",292,15,true,44);
        var folder=runtime.Folder(browser);
        Field(ff?runtime.FirefoxPackage:folder,340,ff?"复制路径":"复制目录");
        Line(ff?"核对扩展名 Positron 并确认添加。Firefox 会校验签名，安装后重启仍可使用。":"升级后点「重新加载」。在详情中允许站点访问和「允许访问文件网址」。之后网页会自动请求连接。",420,13,false,58);
        Action("打开目录",40,496,110,false,(s,e)=>Process.Start("explorer.exe","\""+folder+"\""));
        var exe=Find(i);
        if(exe!=null) Action("打开浏览器",162,496,120,false,(s,e)=>{try{Process.Start(exe);}catch(Exception err){MessageBox.Show(err.Message);}});
        if(current>0) Action("上一步",298,496,108,false,(s,e)=>Guide(selected,current-1));
        Action(current+1==selected.Length?"完成":"下一个浏览器",428,496,152,true,(s,e)=>{if(current+1==selected.Length) Close();else Guide(selected,current+1);});
    }
    void Field(string value,int y,string name) {
        Add(new TextBox{ReadOnly=true,BorderStyle=BorderStyle.None,Multiline=true,BackColor=Color.White},40,y,410,68,value,14,Gray);
        Action(name,466,y,114,false,(s,e)=>Copy(value,(Button)s));
    }
    [STAThread] static void Main() {
        Application.EnableVisualStyles(); Application.SetCompatibleTextRenderingDefault(false);
        var root=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"Positron");
        bool first;
        using(var mutex=new System.Threading.Mutex(true,@"Local\PositronSetup",out first)) {
            if(!first){MessageBox.Show("安装向导已打开。");return;}
            Application.Run(new Setup(new Runtime(root,false)));
        }
    }
}


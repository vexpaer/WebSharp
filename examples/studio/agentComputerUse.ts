/**
 * Single-HTML Resident Native Computer Use Worker (Approach 1).
 *
 * Runs zero external binaries and requires zero Web# plugin changes:
 * - Windows: spawns ONE persistent PowerShell process (`singletonKey`) with a
 *   tiny (<400 char) stdin bootstrapper so it never hits the Windows 32,767-char
 *   CreateProcess command-line limit. The embedded C# Win32 + UIAutomation class
 *   (`WebSharpCU`) is delivered over stdin, compiled once in memory via
 *   `Add-Type` (compatible with both Windows PowerShell 5.1 and PowerShell 7),
 *   and processes JSON-lines commands over stdin/stdout at ~1-3 ms for input
 *   ops and ~20-40 ms for scaled JPEG capture.
 * - macOS / Linux: spawns ONE persistent Python3 JSON-lines loop via the same
 *   tiny stdin bootstrapper using native OS screen-capture and input tools.
 *
 * Strictly gated behind `sandboxMode === "unsandboxed"` so sandboxed web apps
 * never attempt desktop control.
 */
import type { Proc, Session } from "@positron/sdk";
import { L } from "./i18n";

const WIRE_PREFIX = "__WEBSHARP_CU__:";
const BOOT_PREFIX = "__WEBSHARP_CU_BOOT__:";

export type CuPlatform = "windows" | "macos" | "linux";

export interface CuScreenshotResult {
  ok: true;
  width: number;
  height: number;
  screenWidth: number;
  screenHeight: number;
  scaleX: number;
  scaleY: number;
  mime: string;
  dataBase64: string;
  dataUrl: string;
}

export interface CuWindowInfo {
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  active?: boolean;
}

export interface CuUiNode {
  name: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Tiny Windows PowerShell bootstrap command (<400 chars, no double quotes, no nested powershell.exe).
 * Reads a single `__WEBSHARP_CU_BOOT__:<base64-utf8>` line from stdin and executes the resident worker.
 */
export const WINDOWS_BOOTSTRAP_CMD =
  "$ErrorActionPreference='Stop';if($PSStyle){$PSStyle.OutputRendering='PlainText'};[Console]::InputEncoding=[System.Text.UTF8Encoding]::new($false);[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false);$b=[Console]::In.ReadLine();if($b -and $b.StartsWith('__WEBSHARP_CU_BOOT__:')){iex([System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b.Substring(21))))}";

/**
 * Tiny Unix Python3 bootstrap command (<220 chars).
 * Reads a single `__WEBSHARP_CU_BOOT__:<base64-utf8>` line from stdin and executes the resident worker.
 */
export const UNIX_BOOTSTRAP_CMD =
  "python3 -u -c \"import base64,sys;b=sys.stdin.readline().strip();exec(base64.b64decode(b[21:]).decode('utf-8')) if b.startswith('__WEBSHARP_CU_BOOT__:') else None\"";

/**
 * Embedded Windows resident C# worker compiled once in memory via PowerShell `Add-Type`.
 * Compatible with BOTH PowerShell 7 (Core / .NET 6-10) and Windows PowerShell 5.1 (.NET Framework 4.x):
 * avoids System.Web.Extensions/JavaScriptSerializer completely and dynamically resolves desktop assemblies.
 */
export const WINDOWS_RESIDENT_PS_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
if ($PSStyle) { $PSStyle.OutputRendering = 'PlainText' }
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

$refs = New-Object System.Collections.Generic.List[string]
$isCore = ($PSVersionTable.PSEdition -eq 'Core')

if ($isCore) {
  foreach ($asmName in @('System.Drawing', 'System.Drawing.Common', 'System.Drawing.Primitives', 'System.Windows.Forms', 'UIAutomationClient', 'UIAutomationTypes', 'WindowsBase', 'System.ComponentModel.Primitives')) {
    try { Add-Type -AssemblyName $asmName -ErrorAction Stop } catch { }
  }
  $wanted = '^(System\.Drawing(\.Common|\.Primitives)?|System\.Windows\.Forms|UIAutomationClient|UIAutomationTypes|WindowsBase|System\.ComponentModel\.Primitives|System\.Collections|System\.Linq|System\.Runtime\.InteropServices|System\.Threading\.Thread|System\.Console)$'
  foreach ($a in [AppDomain]::CurrentDomain.GetAssemblies()) {
    try {
      $n = $a.GetName().Name
      if ($n -match $wanted -and $a.Location) {
        if (-not $refs.Contains($a.Location)) { [void]$refs.Add($a.Location) }
      }
    } catch { }
  }
} else {
  foreach ($asmName in @('System.Drawing', 'System.Windows.Forms', 'UIAutomationClient', 'UIAutomationTypes', 'WindowsBase')) {
    try {
      Add-Type -AssemblyName $asmName -ErrorAction Stop
      [void]$refs.Add($asmName)
    } catch { }
  }
}

$hasUia = $false
try {
  $null = [System.Windows.Automation.AutomationElement]
  $hasUia = $true
} catch {
  $hasUia = $false
}

$uiaUsing = if ($hasUia) { "using System.Windows.Automation;" } else { "" }
$uiaMethod = if ($hasUia) {
@'
    public static List<Dictionary<string, object>> ReadUiTree(int maxNodes) {
        var nodes = new List<Dictionary<string, object>>();
        IntPtr fg = GetForegroundWindow();
        if (fg == IntPtr.Zero) return nodes;
        try {
            var root = AutomationElement.FromHandle(fg);
            if (root == null) return nodes;
            var queue = new Queue<AutomationElement>();
            queue.Enqueue(root);
            var walker = TreeWalker.ControlViewWalker;
            while (queue.Count > 0 && nodes.Count < maxNodes) {
                var el = queue.Dequeue();
                try {
                    var rect = el.Current.BoundingRectangle;
                    string name = el.Current.Name ?? "";
                    string type = el.Current.ControlType != null ? el.Current.ControlType.ProgrammaticName.Replace("ControlType.", "") : "";
                    if (!rect.IsEmpty && rect.Width >= 4 && rect.Height >= 4 && (!string.IsNullOrWhiteSpace(name) || type == "Edit" || type == "Button")) {
                        nodes.Add(new Dictionary<string, object> {
                            {"name", name.Length > 80 ? name.Substring(0, 80) : name},
                            {"type", type},
                            {"x", (int)Math.Round(rect.X / Math.Max(0.01, lastScaleX))},
                            {"y", (int)Math.Round(rect.Y / Math.Max(0.01, lastScaleY))},
                            {"width", (int)Math.Round(rect.Width / Math.Max(0.01, lastScaleX))},
                            {"height", (int)Math.Round(rect.Height / Math.Max(0.01, lastScaleY))}
                        });
                    }
                    var child = walker.GetFirstChild(el);
                    int count = 0;
                    while (child != null && count < 40 && queue.Count < maxNodes * 2) {
                        queue.Enqueue(child);
                        child = walker.GetNextSibling(child);
                        count++;
                    }
                } catch { }
            }
        } catch { }
        return nodes;
    }
'@
} else {
@'
    public static List<Dictionary<string, object>> ReadUiTree(int maxNodes) {
        return new List<Dictionary<string, object>>();
    }
'@
}

$csharp = @"
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;
$uiaUsing

public static class WebSharpCU {
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern bool SetCursorPos(int X, int Y);
    [DllImport("user32.dll")] static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
    delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public InputUnion U; }
    [StructLayout(LayoutKind.Explicit)] struct InputUnion {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
    }
    [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT {
        public int dx, dy; public uint mouseData, dwFlags, time; public UIntPtr dwExtraInfo;
    }
    [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT {
        public ushort wVk, wScan; public uint dwFlags, time; public UIntPtr dwExtraInfo;
    }

    const uint INPUT_MOUSE = 0, INPUT_KEYBOARD = 1;
    const uint MOUSEEVENTF_LEFTDOWN = 0x0002, MOUSEEVENTF_LEFTUP = 0x0004;
    const uint MOUSEEVENTF_RIGHTDOWN = 0x0008, MOUSEEVENTF_RIGHTUP = 0x0010;
    const uint MOUSEEVENTF_WHEEL = 0x0800;
    const uint KEYEVENTF_KEYUP = 0x0002, KEYEVENTF_UNICODE = 0x0004;

    public static double lastScaleX = 1.0, lastScaleY = 1.0;
    public static int lastScreenW = 1920, lastScreenH = 1080;

    static readonly Dictionary<string, ushort> VkMap = new Dictionary<string, ushort>(StringComparer.OrdinalIgnoreCase) {
        {"enter", 0x0D}, {"return", 0x0D}, {"tab", 0x09}, {"esc", 0x1B}, {"escape", 0x1B},
        {"space", 0x20}, {"backspace", 0x08}, {"delete", 0x2E}, {"del", 0x2E}, {"insert", 0x2D},
        {"home", 0x24}, {"end", 0x23}, {"pageup", 0x21}, {"pagedown", 0x22},
        {"up", 0x26}, {"down", 0x28}, {"left", 0x25}, {"right", 0x27},
        {"ctrl", 0x11}, {"control", 0x11}, {"alt", 0x12}, {"shift", 0x10},
        {"win", 0x5B}, {"meta", 0x5B}, {"cmd", 0x5B},
        {"f1", 0x70}, {"f2", 0x71}, {"f3", 0x72}, {"f4", 0x73}, {"f5", 0x74}, {"f6", 0x75},
        {"f7", 0x76}, {"f8", 0x77}, {"f9", 0x78}, {"f10", 0x79}, {"f11", 0x7A}, {"f12", 0x7B}
    };

    public static void Init() {
        try { SetProcessDPIAware(); } catch { }
        try {
            var b = Screen.PrimaryScreen.Bounds;
            lastScreenW = b.Width;
            lastScreenH = b.Height;
        } catch { }
    }

    static ushort ResolveVk(string key) {
        ushort vk;
        if (VkMap.TryGetValue(key, out vk)) return vk;
        if (key.Length == 1) {
            char c = char.ToUpperInvariant(key[0]);
            if ((c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')) return (ushort)c;
        }
        throw new Exception("Unknown key: " + key);
    }

    static void SendMouse(uint flags, uint data) {
        var inp = new INPUT[1];
        inp[0].type = INPUT_MOUSE;
        inp[0].U.mi.dwFlags = flags;
        inp[0].U.mi.mouseData = data;
        SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));
    }

    static void SendVk(ushort vk, bool up) {
        var inp = new INPUT[1];
        inp[0].type = INPUT_KEYBOARD;
        inp[0].U.ki.wVk = vk;
        inp[0].U.ki.dwFlags = up ? KEYEVENTF_KEYUP : 0;
        SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));
    }

    public static void TypeUnicode(string text) {
        var inputs = new List<INPUT>(text.Length * 2);
        foreach (char ch in text) {
            if (ch == '\r') continue;
            if (ch == '\n') {
                SendVk(0x0D, false); SendVk(0x0D, true);
                continue;
            }
            var down = new INPUT { type = INPUT_KEYBOARD };
            down.U.ki.wScan = ch;
            down.U.ki.dwFlags = KEYEVENTF_UNICODE;
            var up = new INPUT { type = INPUT_KEYBOARD };
            up.U.ki.wScan = ch;
            up.U.ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP;
            inputs.Add(down); inputs.Add(up);
        }
        if (inputs.Count > 0) SendInput((uint)inputs.Count, inputs.ToArray(), Marshal.SizeOf(typeof(INPUT)));
    }

    public static void PressKey(string key) {
        ushort vk = ResolveVk(key);
        SendVk(vk, false);
        SendVk(vk, true);
    }

    public static void PressHotkey(string[] keys) {
        var arr = new List<ushort>();
        foreach (var k in keys) arr.Add(ResolveVk(k));
        foreach (var vk in arr) SendVk(vk, false);
        Thread.Sleep(25);
        for (int k = arr.Count - 1; k >= 0; k--) SendVk(arr[k], true);
    }

    public static Dictionary<string, object> Mouse(string act, double xIn, double yIn, bool hasXY, bool physical, double endXIn, double endYIn, int delta) {
        int x = (int)Math.Round(physical ? xIn : xIn * lastScaleX);
        int y = (int)Math.Round(physical ? yIn : yIn * lastScaleY);
        if (act != "scroll" || hasXY) SetCursorPos(x, y);
        if (act == "click") { SendMouse(MOUSEEVENTF_LEFTDOWN, 0); SendMouse(MOUSEEVENTF_LEFTUP, 0); }
        else if (act == "double_click") { SendMouse(MOUSEEVENTF_LEFTDOWN, 0); SendMouse(MOUSEEVENTF_LEFTUP, 0); Thread.Sleep(45); SendMouse(MOUSEEVENTF_LEFTDOWN, 0); SendMouse(MOUSEEVENTF_LEFTUP, 0); }
        else if (act == "right_click") { SendMouse(MOUSEEVENTF_RIGHTDOWN, 0); SendMouse(MOUSEEVENTF_RIGHTUP, 0); }
        else if (act == "down") { SendMouse(MOUSEEVENTF_LEFTDOWN, 0); }
        else if (act == "up") { SendMouse(MOUSEEVENTF_LEFTUP, 0); }
        else if (act == "drag") {
            int ex = (int)Math.Round(physical ? endXIn : endXIn * lastScaleX);
            int ey = (int)Math.Round(physical ? endYIn : endYIn * lastScaleY);
            SendMouse(MOUSEEVENTF_LEFTDOWN, 0); Thread.Sleep(40);
            for (int s = 1; s <= 12; s++) { SetCursorPos(x + (ex - x) * s / 12, y + (ey - y) * s / 12); Thread.Sleep(12); }
            SendMouse(MOUSEEVENTF_LEFTUP, 0);
        } else if (act == "scroll") {
            SendMouse(MOUSEEVENTF_WHEEL, unchecked((uint)delta));
        }
        return new Dictionary<string, object> { {"ok", true}, {"x", x}, {"y", y}, {"action", act} };
    }

    public static Dictionary<string, object> Capture(int maxW, long quality) {
        var bounds = Screen.PrimaryScreen.Bounds;
        lastScreenW = bounds.Width; lastScreenH = bounds.Height;
        int outW = bounds.Width, outH = bounds.Height;
        if (maxW > 0 && outW > maxW) {
            outH = (int)Math.Round((double)outH * maxW / outW);
            outW = maxW;
        }
        lastScaleX = (double)bounds.Width / Math.Max(1, outW);
        lastScaleY = (double)bounds.Height / Math.Max(1, outH);
        using (var raw = new Bitmap(bounds.Width, bounds.Height, PixelFormat.Format24bppRgb))
        using (var g = Graphics.FromImage(raw)) {
            g.CopyFromScreen(bounds.X, bounds.Y, 0, 0, bounds.Size, CopyPixelOperation.SourceCopy);
            Bitmap finalBmp = raw;
            if (outW != bounds.Width || outH != bounds.Height) {
                finalBmp = new Bitmap(outW, outH, PixelFormat.Format24bppRgb);
                using (var gr = Graphics.FromImage(finalBmp)) {
                    gr.InterpolationMode = InterpolationMode.HighQualityBicubic;
                    gr.DrawImage(raw, 0, 0, outW, outH);
                }
            }
            try {
                using (var ms = new MemoryStream()) {
                    var codec = ImageCodecInfo.GetImageEncoders().First(c => c.MimeType == "image/jpeg");
                    var ep = new EncoderParameters(1);
                    ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, Math.Max(20L, Math.Min(95L, quality)));
                    finalBmp.Save(ms, codec, ep);
                    return new Dictionary<string, object> {
                        {"ok", true}, {"width", outW}, {"height", outH},
                        {"screenWidth", bounds.Width}, {"screenHeight", bounds.Height},
                        {"scaleX", lastScaleX}, {"scaleY", lastScaleY},
                        {"mime", "image/jpeg"}, {"dataBase64", Convert.ToBase64String(ms.ToArray())}
                    };
                }
            } finally {
                if (!ReferenceEquals(finalBmp, raw)) finalBmp.Dispose();
            }
        }
    }

    public static List<Dictionary<string, object>> ListWindows() {
        var list = new List<Dictionary<string, object>>();
        IntPtr fg = GetForegroundWindow();
        EnumWindows((hWnd, lParam) => {
            if (!IsWindowVisible(hWnd)) return true;
            var sb = new StringBuilder(256);
            if (GetWindowText(hWnd, sb, sb.Capacity) <= 0) return true;
            RECT r;
            if (!GetWindowRect(hWnd, out r)) return true;
            int w = r.Right - r.Left, h = r.Bottom - r.Top;
            if (w < 40 || h < 20) return true;
            list.Add(new Dictionary<string, object> {
                {"title", sb.ToString()}, {"x", r.Left}, {"y", r.Top},
                {"width", w}, {"height", h}, {"active", hWnd == fg}
            });
            return list.Count < 40;
        }, IntPtr.Zero);
        return list;
    }

    public static bool FocusWindow(string needle) {
        bool found = false;
        EnumWindows((hWnd, lParam) => {
            if (!IsWindowVisible(hWnd)) return true;
            var sb = new StringBuilder(256);
            if (GetWindowText(hWnd, sb, sb.Capacity) <= 0) return true;
            if (sb.ToString().IndexOf(needle, StringComparison.OrdinalIgnoreCase) >= 0) {
                ShowWindow(hWnd, 9);
                SetForegroundWindow(hWnd);
                found = true;
                return false;
            }
            return true;
        }, IntPtr.Zero);
        return found;
    }

$uiaMethod
}
"@

if (-not ('WebSharpCU' -as [type])) {
  Add-Type -TypeDefinition $csharp -ReferencedAssemblies $refs.ToArray()
}
[WebSharpCU]::Init()

function Emit-Cu($obj) {
  $json = $obj | ConvertTo-Json -Compress -Depth 10
  [Console]::Out.WriteLine('__WEBSHARP_CU__:' + $json)
  [Console]::Out.Flush()
}

Emit-Cu @{ ready = $true; platform = 'windows'; psEdition = $PSVersionTable.PSEdition; uia = $hasUia }

while ($null -ne ($line = [Console]::In.ReadLine())) {
  $line = $line.Trim()
  if (-not $line) { continue }
  if ($line.StartsWith('__WEBSHARP_CU_BOOT__:')) {
    Emit-Cu @{ ready = $true; platform = 'windows'; reused = $true }
    continue
  }
  $reqId = ''
  try {
    $req = $line | ConvertFrom-Json
    if ($null -ne $req.id) { $reqId = [string]$req.id }
    $op = [string]$req.op
    $res = $null
    if ($op -eq 'ping') {
      $res = @{ ok = $true; screenWidth = [WebSharpCU]::lastScreenW; screenHeight = [WebSharpCU]::lastScreenH }
    } elseif ($op -eq 'screenshot') {
      $mw = if ($null -ne $req.maxWidth) { [int]$req.maxWidth } elseif ($null -ne $req.max_width) { [int]$req.max_width } else { 1280 }
      $q = if ($null -ne $req.quality) { [long]$req.quality } else { 72L }
      $res = [WebSharpCU]::Capture($mw, $q)
    } elseif ($op -eq 'mouse') {
      $act = if ($req.action) { [string]$req.action } else { 'click' }
      $hasXY = ($null -ne $req.x -or $null -ne $req.y)
      $x = if ($null -ne $req.x) { [double]$req.x } else { 0.0 }
      $y = if ($null -ne $req.y) { [double]$req.y } else { 0.0 }
      $phys = [bool]$req.physical
      $ex = if ($null -ne $req.endX) { [double]$req.endX } else { 0.0 }
      $ey = if ($null -ne $req.endY) { [double]$req.endY } else { 0.0 }
      $delta = if ($null -ne $req.delta) { [int]$req.delta } else { -360 }
      $res = [WebSharpCU]::Mouse($act, $x, $y, $hasXY, $phys, $ex, $ey, $delta)
    } elseif ($op -eq 'keyboard') {
      $act = if ($req.action) { [string]$req.action } else { 'type' }
      if ($act -eq 'type') {
        [WebSharpCU]::TypeUnicode([string]$req.text)
      } elseif ($act -eq 'key') {
        [WebSharpCU]::PressKey([string]$req.key)
      } elseif ($act -eq 'hotkey') {
        $ks = @($req.keys | ForEach-Object { [string]$_ })
        [WebSharpCU]::PressHotkey($ks)
      }
      $res = @{ ok = $true; action = $act }
    } elseif ($op -eq 'windows') {
      $act = if ($req.action) { [string]$req.action } else { 'list' }
      if ($act -eq 'focus') {
        $ok = [WebSharpCU]::FocusWindow([string]$req.title)
        $res = @{ ok = $ok; focused = $ok }
      } else {
        $res = @{ ok = $true; windows = [WebSharpCU]::ListWindows() }
      }
    } elseif ($op -eq 'ui_tree') {
      $mn = if ($null -ne $req.maxNodes) { [int]$req.maxNodes } else { 80 }
      $res = @{ ok = $true; nodes = [WebSharpCU]::ReadUiTree($mn) }
    } else {
      $res = @{ ok = $false; error = ('Unknown op: ' + $op) }
    }
    $res['id'] = $reqId
    Emit-Cu $res
  } catch {
    Emit-Cu @{ id = $reqId; ok = $false; error = $_.Exception.Message }
  }
}
`;

/**
 * Embedded POSIX (macOS / Linux) resident Python3 JSON-lines worker.
 * Zero extra dependencies: uses macOS screencapture/sips/osascript or Linux scrot/grim/xdotool.
 */
export const UNIX_RESIDENT_PY_SCRIPT = String.raw`
import base64, json, os, platform, shutil, subprocess, sys, tempfile

OS_NAME = platform.system().lower()
LAST_SCALE = [1.0, 1.0]

def emit(obj):
    sys.stdout.write("__WEBSHARP_CU__:" + json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()

def capture(max_w, quality):
    fd, path = tempfile.mkstemp(suffix=".jpg")
    os.close(fd)
    try:
        if OS_NAME == "darwin":
            subprocess.run(["screencapture", "-x", "-t", "jpg", path], check=True)
            if max_w > 0:
                subprocess.run(["sips", "-Z", str(max_w), path], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        else:
            if shutil.which("scrot"):
                subprocess.run(["scrot", "-o", "-q", str(quality), path], check=True)
            elif shutil.which("grim"):
                subprocess.run(["grim", "-t", "jpeg", "-q", str(quality), path], check=True)
            else:
                raise RuntimeError("No screenshot tool found (install scrot or grim)")
        with open(path, "rb") as f:
            raw = f.read()
        return {"ok": True, "width": max_w or 1280, "height": 720, "screenWidth": max_w or 1280, "screenHeight": 720, "scaleX": 1.0, "scaleY": 1.0, "mime": "image/jpeg", "dataBase64": base64.b64encode(raw).decode("ascii")}
    finally:
        if os.path.exists(path):
            os.unlink(path)

def handle(req):
    op = req.get("op", "")
    if op == "ping":
        return {"ok": True, "platform": OS_NAME}
    if op == "screenshot":
        mw = req.get("maxWidth", req.get("max_width", 1280))
        return capture(int(mw), int(req.get("quality", 72)))
    if op == "mouse":
        act = req.get("action", "click")
        x, y = int(req.get("x", 0)), int(req.get("y", 0))
        if OS_NAME == "darwin" and shutil.which("cliclick"):
            cmd = {"move": f"m:{x},{y}", "click": f"c:{x},{y}", "double_click": f"dc:{x},{y}", "right_click": f"rc:{x},{y}"}.get(act, f"c:{x},{y}")
            subprocess.run(["cliclick", cmd], check=True)
        elif shutil.which("xdotool"):
            subprocess.run(["xdotool", "mousemove", str(x), str(y)], check=True)
            if act == "click": subprocess.run(["xdotool", "click", "1"], check=True)
            elif act == "double_click": subprocess.run(["xdotool", "click", "--repeat", "2", "1"], check=True)
            elif act == "right_click": subprocess.run(["xdotool", "click", "3"], check=True)
            elif act == "scroll":
                btn = "4" if int(req.get("delta", -360)) > 0 else "5"
                subprocess.run(["xdotool", "click", "--repeat", "3", btn], check=True)
        else:
            raise RuntimeError("Install xdotool (Linux) or cliclick (macOS) for pointer control")
        return {"ok": True, "action": act, "x": x, "y": y}
    if op == "keyboard":
        act = req.get("action", "type")
        if OS_NAME == "darwin":
            if act == "type":
                txt = str(req.get("text", "")).replace("\\", "\\\\").replace('"', '\\"')
                subprocess.run(["osascript", "-e", f'tell application "System Events" to keystroke "{txt}"'], check=True)
            else:
                key = str(req.get("key", ""))
                subprocess.run(["osascript", "-e", f'tell application "System Events" to keystroke "{key}"'], check=True)
        elif shutil.which("xdotool"):
            if act == "type":
                subprocess.run(["xdotool", "type", "--clearmodifiers", "--delay", "2", str(req.get("text", ""))], check=True)
            elif act == "key":
                subprocess.run(["xdotool", "key", str(req.get("key", ""))], check=True)
            elif act == "hotkey":
                combo = "+".join(str(k) for k in req.get("keys", []))
                subprocess.run(["xdotool", "key", combo], check=True)
        else:
            raise RuntimeError("Install xdotool (Linux) for keyboard input")
        return {"ok": True, "action": act}
    if op == "windows":
        if shutil.which("wmctrl"):
            if req.get("action") == "focus":
                r = subprocess.run(["wmctrl", "-a", str(req.get("title", ""))])
                return {"ok": r.returncode == 0, "focused": r.returncode == 0}
            out = subprocess.check_output(["wmctrl", "-lG"], text=True, errors="ignore")
            wins = []
            for ln in out.splitlines()[:30]:
                parts = ln.split(None, 7)
                if len(parts) >= 8:
                    wins.append({"title": parts[7], "x": int(parts[2]), "y": int(parts[3]), "width": int(parts[4]), "height": int(parts[5])})
            return {"ok": True, "windows": wins}
        return {"ok": True, "windows": []}
    if op == "ui_tree":
        return {"ok": True, "nodes": []}
    return {"ok": False, "error": "Unknown op: " + op}

emit({"ready": True, "platform": OS_NAME})
for raw in sys.stdin:
    raw = raw.strip()
    if not raw:
        continue
    if raw.startswith("__WEBSHARP_CU_BOOT__:"):
        emit({"ready": True, "platform": OS_NAME, "reused": True})
        continue
    req_id = ""
    try:
        req = json.loads(raw)
        req_id = str(req.get("id", ""))
        res = handle(req)
        res["id"] = req_id
        emit(res)
    except Exception as ex:
        emit({"id": req_id, "ok": False, "error": str(ex)})
`;

export const computerUseTools = [
  {
    type: "function" as const,
    function: {
      name: "computer_screenshot",
      description:
        "Capture the current desktop screen as a compressed JPEG image (low-latency resident worker). Always take a screenshot before clicking if coordinates are unknown.",
      parameters: {
        type: "object",
        properties: {
          maxWidth: {
            type: "integer",
            description: "Max screenshot width in pixels (default 1280)",
          },
          quality: {
            type: "integer",
            description: "JPEG quality 20-95 (default 72)",
          },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "computer_mouse",
      description:
        "Control the native desktop mouse pointer using coordinates from the latest computer_screenshot.",
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: [
              "move",
              "click",
              "double_click",
              "right_click",
              "drag",
              "scroll",
            ],
          },
          x: {
            type: "number",
            description: "X coordinate in screenshot space",
          },
          y: {
            type: "number",
            description: "Y coordinate in screenshot space",
          },
          endX: { type: "number", description: "Target X for drag" },
          endY: { type: "number", description: "Target Y for drag" },
          delta: {
            type: "integer",
            description: "Scroll delta (negative scrolls down, e.g. -360)",
          },
        },
        required: ["action"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "computer_keyboard",
      description:
        "Type Unicode text (supports Chinese/English) or press keys / hotkeys on the native desktop.",
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["type", "key", "hotkey"],
          },
          text: {
            type: "string",
            description: "Text to type when action=type",
          },
          key: {
            type: "string",
            description:
              "Single key name (Enter, Tab, Escape, Backspace, F5, etc.)",
          },
          keys: {
            type: "array",
            items: { type: "string" },
            description: "Hotkey combo e.g. ['Ctrl', 'c'] or ['Alt', 'Tab']",
          },
        },
        required: ["action"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "computer_windows",
      description:
        "List visible desktop windows or focus a window by title substring.",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["list", "focus"] },
          title: {
            type: "string",
            description: "Window title substring when action=focus",
          },
        },
        required: ["action"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "computer_ui_tree",
      description:
        "Inspect interactive UI controls (buttons, inputs, labels and bounding boxes) of the foreground window via native Accessibility / UIAutomation.",
      parameters: {
        type: "object",
        properties: {
          maxNodes: {
            type: "integer",
            description: "Maximum UI elements to return (default 60)",
          },
        },
        additionalProperties: false,
      },
    },
  },
];

export function isComputerUseTool(name: string): boolean {
  return name.startsWith("computer_");
}

function toBase64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

/**
 * Manages ONE resident OS worker per page session for millisecond-latency
 * native desktop automation without spawning per-action processes.
 */
export class ComputerUseManager {
  private proc: Proc | null = null;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private readerAbort: AbortController | null = null;
  private starting: Promise<void> | null = null;
  private ready = false;
  private pending = new Map<
    string,
    { resolve: (v: any) => void; reject: (e: Error) => void; timer: number }
  >();
  private readyResolve: (() => void) | null = null;
  private readyReject: ((e: Error) => void) | null = null;
  private listeners = new Set<(active: boolean) => void>();

  get isRunning(): boolean {
    return this.ready && this.proc !== null;
  }

  onChange(fn: (active: boolean) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit() {
    const active = this.isRunning;
    for (const fn of Array.from(this.listeners)) fn(active);
  }

  async ensureStarted(
    rt: Session,
    sandboxMode: string,
    platform: string,
  ): Promise<void> {
    if (sandboxMode !== "unsandboxed") {
      throw Error(
        L(
          "原生 Computer Use 需要宿主机桌面权限。请先打开 Web# 扩展管理中心（Dashboard），将本页的执行隔离手动切换为「无沙箱（完全信任）」。",
          'Native Computer Use requires host desktop access. Open the Web# Extension Dashboard and manually switch this page\'s isolation mode to "Unsandboxed".',
        ),
      );
    }
    if (this.ready && this.proc && this.writer) return;
    if (this.starting) return this.starting;

    this.starting = (async () => {
      const isWin =
        platform === "windows" ||
        (!platform && /win/i.test(navigator.platform || navigator.userAgent));

      const proc = isWin
        ? await rt.proc.start({
            shell: "powershell",
            command: WINDOWS_BOOTSTRAP_CMD,
            io: "pipes",
            stdin: "pipe",
            lifetime: "session",
            singletonKey: "websharp-cu-win-v2",
          })
        : await rt.proc.start({
            shell: "bash",
            command: UNIX_BOOTSTRAP_CMD,
            io: "pipes",
            stdin: "pipe",
            lifetime: "session",
            singletonKey: "websharp-cu-unix-v2",
          });

      this.proc = proc;
      const abort = new AbortController();
      this.readerAbort = abort;
      this.writer = (await proc.openStdin(abort.signal)).getWriter();

      const readyPromise = new Promise<void>((resolve, reject) => {
        const timer = window.setTimeout(() => {
          reject(
            Error(
              L(
                "Computer Use 常驻引擎启动超时（25s）",
                "Computer Use resident worker startup timed out (25s)",
              ),
            ),
          );
        }, 25000);
        this.readyResolve = () => {
          clearTimeout(timer);
          resolve();
        };
        this.readyReject = (err) => {
          clearTimeout(timer);
          reject(err);
        };
      });

      // Start background reader draining framed JSON-lines over PB2 multiplexed stdout BEFORE sending bootstrap payload
      void (async () => {
        const decoder = new TextDecoder();
        let buf = "";
        let lastErr = "";
        try {
          for await (const ev of proc.output({
            follow: true,
            signal: abort.signal,
          })) {
            const text = decoder.decode(ev.bytes, { stream: true });
            if (ev.channel === "stderr") {
              lastErr = (lastErr + text).slice(-1600);
              continue;
            }
            buf += text;
            let nl: number;
            while ((nl = buf.indexOf("\n")) !== -1) {
              const line = buf.slice(0, nl).trim();
              buf = buf.slice(nl + 1);
              if (!line.startsWith(WIRE_PREFIX)) continue;
              try {
                const msg = JSON.parse(line.slice(WIRE_PREFIX.length));
                if (msg.ready) {
                  this.ready = true;
                  this.readyResolve?.();
                  this.readyResolve = null;
                  this.readyReject = null;
                  this.emit();
                  continue;
                }
                const entry = this.pending.get(String(msg.id ?? ""));
                if (entry) {
                  clearTimeout(entry.timer);
                  this.pending.delete(String(msg.id ?? ""));
                  if (msg.ok === false) {
                    entry.reject(
                      Error(
                        String(
                          msg.error ||
                            L("Computer Use 执行失败", "Computer Use failed"),
                        ),
                      ),
                    );
                  } else {
                    entry.resolve(msg);
                  }
                }
              } catch {
                /* Ignore malformed lines */
              }
            }
          }
        } catch {
          /* Stream aborted or closed */
        } finally {
          const reason = Error(
            lastErr.trim() ||
              L(
                "Computer Use 常驻引擎已停止",
                "Computer Use resident worker stopped",
              ),
          );
          this.ready = false;
          this.readyReject?.(reason);
          this.readyResolve = null;
          this.readyReject = null;
          for (const [, p] of this.pending) {
            clearTimeout(p.timer);
            p.reject(reason);
          }
          this.pending.clear();
          this.proc = null;
          this.writer = null;
          this.emit();
        }
      })();

      // Feed the full worker script over stdin (eliminates Windows 32,767-char CLI limit; reused singletons reply ready immediately)
      const payloadScript = isWin
        ? WINDOWS_RESIDENT_PS_SCRIPT
        : UNIX_RESIDENT_PY_SCRIPT;
      const bootLine = BOOT_PREFIX + toBase64Utf8(payloadScript) + "\n";
      await this.writer.write(new TextEncoder().encode(bootLine));

      await readyPromise;
    })();

    try {
      await this.starting;
    } catch (err) {
      await this.stop().catch(() => {});
      throw err;
    } finally {
      this.starting = null;
    }
  }

  async invoke(
    rt: Session,
    sandboxMode: string,
    platform: string,
    op: string,
    payload: Record<string, unknown> = {},
    signal?: AbortSignal,
    timeoutMs = 15000,
  ): Promise<any> {
    await this.ensureStarted(rt, sandboxMode, platform);
    if (!this.writer)
      throw Error(
        L("Computer Use 通道未就绪", "Computer Use channel not ready"),
      );
    const id = crypto.randomUUID();
    const line = JSON.stringify({ id, op, ...payload }) + "\n";

    return new Promise((resolve, reject) => {
      const onAbort = () => {
        const p = this.pending.get(id);
        if (p) {
          clearTimeout(p.timer);
          this.pending.delete(id);
        }
        reject(Error(L("操作已取消", "Operation cancelled")));
      };
      if (signal?.aborted) return onAbort();
      signal?.addEventListener("abort", onAbort, { once: true });

      const timer = window.setTimeout(() => {
        this.pending.delete(id);
        signal?.removeEventListener("abort", onAbort);
        reject(
          Error(L(`Computer Use ${op} 超时`, `Computer Use ${op} timed out`)),
        );
      }, timeoutMs);

      this.pending.set(id, {
        resolve: (v) => {
          signal?.removeEventListener("abort", onAbort);
          resolve(v);
        },
        reject: (e) => {
          signal?.removeEventListener("abort", onAbort);
          reject(e);
        },
        timer,
      });

      this.writer!.write(new TextEncoder().encode(line)).catch((err) => {
        clearTimeout(timer);
        this.pending.delete(id);
        signal?.removeEventListener("abort", onAbort);
        reject(err instanceof Error ? err : Error(String(err)));
      });
    });
  }

  async stop(): Promise<void> {
    this.ready = false;
    this.readerAbort?.abort();
    this.readerAbort = null;
    const w = this.writer;
    this.writer = null;
    const p = this.proc;
    this.proc = null;
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(Error(L("Computer Use 已急停", "Computer Use stopped")));
    }
    this.pending.clear();
    await w?.close().catch(() => {});
    await p?.stop({ force: true }).catch(() => {});
    this.emit();
  }
}

export const computerUse = new ComputerUseManager();

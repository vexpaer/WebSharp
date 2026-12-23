/**
 * Web# Single-HTML Resident Native Computer Use Engine.
 *
 * Runs zero external binaries and requires zero Web# plugin changes:
 * - Windows: spawns ONE persistent PowerShell process (`singletonKey`) via a
 *   tiny (<420 char) stdin bootstrapper so it never hits the Windows 32,767-char
 *   CreateProcess command-line limit.
 *   The embedded C# engine (`WebSharpCU`) uses ONLY pure Win32 / GDI32 / GDI+
 *   Flat API / OLE32 P/Invoke with ZERO `-ReferencedAssemblies`, ZERO
 *   `System.Drawing`, ZERO `System.Windows.Forms`, and ZERO `System.Collections.Generic`
 *   — compiling cleanly on Windows PowerShell 5.1 (.NET 4.x) AND PowerShell 7.x
 *   (.NET 6–11+) without CS1069 errors, and caching the compiled assembly in
 *   `%TEMP%\websharp-cu\` for ~80ms warm startups.
 *   Includes:
 *   - Dedicated UI thread full-screen ambient blue-violet breathing glow border
 *     (`WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOPMOST | WS_EX_NOACTIVATE`)
 *     marked with `WDA_EXCLUDEFROMCAPTURE` so it is 100% invisible to screenshots
 *   - Smooth 60fps custom vector Agent cursor with click ripple animation
 *   - Bottom-center frosted status pill ("Web# Agent 正在使用电脑 · 按 Esc 取消")
 *   - Global Esc key instant abort (<16ms) canceling queued actions and model turn
 *   - Reusable GDI capture buffers, fast bilinear scaling, 64x36 diff-hash settle
 *     detection (eliminating fixed 140ms + 35ms*N sleeps), clipboard-accelerated
 *     CJK/long text typing, and zero double-serialization raw JSON wire replies
 * - macOS / Linux: persistent Python3 JSON-lines worker via the same tiny stdin
 *   bootstrapper with fast adaptive settle, region crop, hotkeys, clipboard, and
 *   optional lightweight overlay / Esc listener.
 *
 * Strictly gated behind `sandboxMode === "unsandboxed"`.
 */
import type { Proc, Session } from "@websharp/sdk";
import { L, getLang } from "./i18n";

const WIRE_PREFIX = "__WEBSHARP_CU__:";
const BOOT_PREFIX = "__WEBSHARP_CU_BOOT__:";

export type CuPlatform = "windows" | "macos" | "linux";

export interface CuMonitorInfo {
  index: number;
  x: number;
  y: number;
  width: number;
  height: number;
  primary: boolean;
}

export interface CuTimingInfo {
  execMs: number;
  settleMs: number;
  captureMs: number;
  totalMs: number;
}

export interface CuScreenshotResult {
  ok: true;
  width: number;
  height: number;
  originX: number;
  originY: number;
  captureWidth: number;
  captureHeight: number;
  screenWidth: number;
  screenHeight: number;
  scaleX: number;
  scaleY: number;
  cursor?: { x: number; y: number };
  activeWindow?: string;
  monitors?: CuMonitorInfo[];
  captureMs?: number;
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
  minimized?: boolean;
}

export interface CuUiNode {
  name: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  cx?: number;
  cy?: number;
}

export interface CuClickMarker {
  x: number;
  y: number;
  width: number;
  height: number;
  label?: string;
}

export interface CuActionSpec {
  type:
    | "screenshot"
    | "click"
    | "double_click"
    | "triple_click"
    | "right_click"
    | "middle_click"
    | "move"
    | "mouse_down"
    | "mouse_up"
    | "drag"
    | "scroll"
    | "type"
    | "keypress"
    | "wait"
    | "list_windows"
    | "focus_window"
    | "window_action"
    | "ui_tree"
    | "clipboard_read"
    | "clipboard_write";
  x?: number;
  y?: number;
  end_x?: number;
  end_y?: number;
  endX?: number;
  endY?: number;
  path?: { x: number; y: number }[];
  button?: "left" | "right" | "middle";
  modifiers?: string[];
  scroll_x?: number;
  scroll_y?: number;
  delta?: number;
  text?: string;
  press_enter?: boolean;
  key?: string;
  keys?: string[];
  ms?: number;
  title?: string;
  window_op?: "maximize" | "minimize" | "restore" | "close";
  max_nodes?: number;
  max_width?: number;
  quality?: number;
  format?: "jpeg" | "png";
  monitor?: number | "primary" | "all";
  region?: { x: number; y: number; width: number; height: number };
}

export interface CuSnapshotMeta {
  dataUrl: string;
  width: number;
  height: number;
  screenWidth: number;
  screenHeight: number;
  activeWindow?: string;
  cursor?: { x: number; y: number };
  monitors?: CuMonitorInfo[];
  capturedAt: number;
  marker?: CuClickMarker;
  lastAction?: string;
  timing?: CuTimingInfo;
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
 * Embedded Windows resident C# engine compiled once (and cached on disk for instant restarts).
 *
 * CRITICAL COMPATIBILITY DESIGN:
 * - ZERO `-ReferencedAssemblies`, ZERO `System.Drawing`, ZERO `System.Windows.Forms`,
 *   ZERO `System.Collections.Generic`, ZERO `System.Linq`, STRICT C# 5.0 syntax.
 * - Compiles cleanly on BOTH Windows PowerShell 5.1 (.NET 4.x) and PowerShell 7.x (.NET 6–11+).
 * - Full-screen ambient blue-violet breathing glow border + custom Agent pointer +
 *   click ripple + bottom-center status pill ("按 Esc 取消" / "Press Esc to stop") +
 *   global Esc instant abort, excluded from screen capture via WDA_EXCLUDEFROMCAPTURE.
 * - Reusable GDI capture buffers + fast bilinear resize + 64x36 diff-hash settle wait +
 *   clipboard-accelerated text input + raw JSON responses (zero PS double-serialization).
 */
export const WINDOWS_RESIDENT_PS_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
if ($PSStyle) { $PSStyle.OutputRendering = 'PlainText' }
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

function Emit-RawJson([string]$json) {
  [WebSharpCU]::EmitWire($json)
}

function Emit-Cu($obj) {
  $json = if ($obj -is [string]) { $obj } else { $obj | ConvertTo-Json -Compress -Depth 12 }
  [WebSharpCU]::EmitWire($json)
}

$csharp = @'
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class WebSharpCU {
    // --- DPI & Monitors ---
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int nIndex);
    delegate bool MonitorEnumProc(IntPtr hMonitor, IntPtr hdcMonitor, ref RECT lprcMonitor, IntPtr dwData);
    [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr lprcClip, MonitorEnumProc lpfnEnum, IntPtr dwData);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool GetMonitorInfoW(IntPtr hMonitor, ref MONITORINFO lpmi);

    // --- Input & Cursor ---
    [DllImport("user32.dll")] static extern bool SetCursorPos(int X, int Y);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT lpPoint);
    [DllImport("user32.dll")] static extern bool GetCursorInfo(ref CURSORINFO pci);
    [DllImport("user32.dll")] static extern bool GetIconInfo(IntPtr hIcon, out ICONINFO piconinfo);
    [DllImport("user32.dll")] static extern bool DrawIconEx(IntPtr hdc, int xLeft, int yTop, IntPtr hIcon, int cxWidth, int cyWidth, uint istepIfAniCur, IntPtr hbrFlickerFreeDraw, uint diFlags);
    [DllImport("user32.dll")] static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vKey);

    // --- Windows & Layered Overlay ---
    delegate IntPtr WndProcDelegate(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern ushort RegisterClassExW(ref WNDCLASSEX lpwcx);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateWindowExW(uint dwExStyle, string lpClassName, string lpWindowName, uint dwStyle, int x, int y, int nWidth, int nHeight, IntPtr hWndParent, IntPtr hMenu, IntPtr hInstance, IntPtr lpParam);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr DefWindowProcW(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] static extern bool DestroyWindow(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
    [DllImport("user32.dll")] static extern bool SetWindowDisplayAffinity(IntPtr hWnd, uint dwAffinity);
    [DllImport("user32.dll")] static extern bool UpdateLayeredWindow(IntPtr hWnd, IntPtr hdcDst, ref POINT pptDst, ref SIZE psize, IntPtr hdcSrc, ref POINT pptSrc, uint crKey, ref BLENDFUNCTION pblend, uint dwFlags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool PeekMessageW(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax, uint wRemoveMsg);
    [DllImport("user32.dll")] static extern bool TranslateMessage(ref MSG lpMsg);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr DispatchMessageW(ref MSG lpMsg);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr GetModuleHandleW(IntPtr lpModuleName);
    [DllImport("kernel32.dll")] static extern uint GetCurrentProcessId();
    [DllImport("kernel32.dll")] static extern ulong GetTickCount64();
    [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int nStdHandle);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool WriteFile(IntPtr hFile, byte[] lpBuffer, uint nNumberOfBytesToWrite, out uint lpNumberOfBytesWritten, IntPtr lpOverlapped);

    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextW(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
    [DllImport("user32.dll")] static extern bool PostMessageW(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

    // --- Clipboard ---
    [DllImport("user32.dll")] static extern bool OpenClipboard(IntPtr hWndNewOwner);
    [DllImport("user32.dll")] static extern bool CloseClipboard();
    [DllImport("user32.dll")] static extern bool EmptyClipboard();
    [DllImport("user32.dll")] static extern IntPtr GetClipboardData(uint uFormat);
    [DllImport("user32.dll")] static extern IntPtr SetClipboardData(uint uFormat, IntPtr hMem);
    [DllImport("user32.dll")] static extern bool IsClipboardFormatAvailable(uint format);

    // --- GDI32 ---
    [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr hWnd);
    [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr hWnd, IntPtr hDC);
    [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr hdc);
    [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleBitmap(IntPtr hdc, int nWidth, int nHeight);
    [DllImport("gdi32.dll")] static extern IntPtr CreateDIBSection(IntPtr hdc, ref BITMAPINFO pbmi, uint iUsage, out IntPtr ppvBits, IntPtr hSection, uint dwOffset);
    [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr hdc, IntPtr hgdiobj);
    [DllImport("gdi32.dll")] static extern bool BitBlt(IntPtr hdcDest, int nXDest, int nYDest, int nWidth, int nHeight, IntPtr hdcSrc, int nXSrc, int nYSrc, uint dwRop);
    [DllImport("gdi32.dll")] static extern bool StretchBlt(IntPtr hdcDest, int xDest, int yDest, int wDest, int hDest, IntPtr hdcSrc, int xSrc, int ySrc, int wSrc, int hSrc, uint rop);
    [DllImport("gdi32.dll")] static extern int SetStretchBltMode(IntPtr hdc, int mode);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr hObject);
    [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr hdc);

    // --- GDI+ Flat API ---
    [DllImport("gdiplus.dll")] static extern int GdiplusStartup(out IntPtr token, ref GdiplusStartupInput input, IntPtr output);
    [DllImport("gdiplus.dll")] static extern int GdipCreateBitmapFromHBITMAP(IntPtr hbm, IntPtr hpal, out IntPtr bitmap);
    [DllImport("gdiplus.dll")] static extern int GdipCreateBitmapFromScan0(int width, int height, int stride, int format, IntPtr scan0, out IntPtr bitmap);
    [DllImport("gdiplus.dll")] static extern int GdipGetImageGraphicsContext(IntPtr image, out IntPtr graphics);
    [DllImport("gdiplus.dll")] static extern int GdipSetInterpolationMode(IntPtr graphics, int interpolationMode);
    [DllImport("gdiplus.dll")] static extern int GdipSetSmoothingMode(IntPtr graphics, int smoothingMode);
    [DllImport("gdiplus.dll")] static extern int GdipSetTextRenderingHint(IntPtr graphics, int mode);
    [DllImport("gdiplus.dll")] static extern int GdipGraphicsClear(IntPtr graphics, uint color);
    [DllImport("gdiplus.dll")] static extern int GdipDrawImageRectI(IntPtr graphics, IntPtr image, int x, int y, int width, int height);
    [DllImport("gdiplus.dll")] static extern int GdipSaveImageToStream(IntPtr image, IntPtr stream, ref Guid clsidEncoder, IntPtr encoderParams);
    [DllImport("gdiplus.dll")] static extern int GdipDisposeImage(IntPtr image);
    [DllImport("gdiplus.dll")] static extern int GdipDeleteGraphics(IntPtr graphics);
    [DllImport("gdiplus.dll")] static extern int GdipCreateSolidFill(uint color, out IntPtr brush);
    [DllImport("gdiplus.dll")] static extern int GdipCreateLineBrushI(ref POINT point1, ref POINT point2, uint color1, uint color2, int wrapMode, out IntPtr lineGradient);
    [DllImport("gdiplus.dll")] static extern int GdipDeleteBrush(IntPtr brush);
    [DllImport("gdiplus.dll")] static extern int GdipCreatePen1(uint color, float width, int unit, out IntPtr pen);
    [DllImport("gdiplus.dll")] static extern int GdipSetPenLineJoin(IntPtr pen, int lineJoin);
    [DllImport("gdiplus.dll")] static extern int GdipDeletePen(IntPtr pen);
    [DllImport("gdiplus.dll")] static extern int GdipFillRectangleI(IntPtr graphics, IntPtr brush, int x, int y, int width, int height);
    [DllImport("gdiplus.dll")] static extern int GdipFillEllipse(IntPtr graphics, IntPtr brush, float x, float y, float width, float height);
    [DllImport("gdiplus.dll")] static extern int GdipDrawEllipse(IntPtr graphics, IntPtr pen, float x, float y, float width, float height);
    [DllImport("gdiplus.dll")] static extern int GdipCreatePath(int brushMode, out IntPtr path);
    [DllImport("gdiplus.dll")] static extern int GdipDeletePath(IntPtr path);
    [DllImport("gdiplus.dll")] static extern int GdipAddPathArc(IntPtr path, float x, float y, float width, float height, float startAngle, float sweepAngle);
    [DllImport("gdiplus.dll")] static extern int GdipAddPathPolygon(IntPtr path, PointF[] points, int count);
    [DllImport("gdiplus.dll")] static extern int GdipClosePathFigure(IntPtr path);
    [DllImport("gdiplus.dll")] static extern int GdipFillPath(IntPtr graphics, IntPtr brush, IntPtr path);
    [DllImport("gdiplus.dll")] static extern int GdipDrawPath(IntPtr graphics, IntPtr pen, IntPtr path);
    [DllImport("gdiplus.dll", CharSet = CharSet.Unicode)] static extern int GdipCreateFontFamilyFromName(string name, IntPtr fontCollection, out IntPtr fontFamily);
    [DllImport("gdiplus.dll")] static extern int GdipGetGenericFontFamilySansSerif(out IntPtr nativeFamily);
    [DllImport("gdiplus.dll")] static extern int GdipDeleteFontFamily(IntPtr fontFamily);
    [DllImport("gdiplus.dll")] static extern int GdipCreateFont(IntPtr fontFamily, float emSize, int style, int unit, out IntPtr font);
    [DllImport("gdiplus.dll")] static extern int GdipDeleteFont(IntPtr font);
    [DllImport("gdiplus.dll")] static extern int GdipCreateStringFormat(int formatAttributes, ushort language, out IntPtr format);
    [DllImport("gdiplus.dll")] static extern int GdipSetStringFormatAlign(IntPtr format, int align);
    [DllImport("gdiplus.dll")] static extern int GdipSetStringFormatLineAlign(IntPtr format, int align);
    [DllImport("gdiplus.dll")] static extern int GdipDeleteStringFormat(IntPtr format);
    [DllImport("gdiplus.dll", CharSet = CharSet.Unicode)] static extern int GdipMeasureString(IntPtr graphics, string str, int length, IntPtr font, ref RectF layoutRect, IntPtr stringFormat, out RectF boundingBox, out int codepointsFitted, out int linesFilled);
    [DllImport("gdiplus.dll", CharSet = CharSet.Unicode)] static extern int GdipDrawString(IntPtr graphics, string str, int length, IntPtr font, ref RectF layoutRect, IntPtr stringFormat, IntPtr brush);

    // --- OLE32 & Kernel32 Global Memory ---
    [DllImport("ole32.dll")] static extern int CreateStreamOnHGlobal(IntPtr hGlobal, bool fDeleteOnRelease, out IntPtr ppstm);
    [DllImport("ole32.dll")] static extern int GetHGlobalFromStream(IntPtr pstm, out IntPtr phglobal);
    [DllImport("kernel32.dll")] static extern IntPtr GlobalAlloc(uint uFlags, UIntPtr dwBytes);
    [DllImport("kernel32.dll")] static extern IntPtr GlobalLock(IntPtr hMem);
    [DllImport("kernel32.dll")] static extern bool GlobalUnlock(IntPtr hMem);
    [DllImport("kernel32.dll")] static extern UIntPtr GlobalSize(IntPtr hMem);
    [DllImport("kernel32.dll")] static extern IntPtr GlobalFree(IntPtr hMem);

    [StructLayout(LayoutKind.Sequential)] struct POINT { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] struct SIZE { public int cx, cy; }
    [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] struct RectF { public float X, Y, Width, Height; }
    [StructLayout(LayoutKind.Sequential)] struct PointF { public float X, Y; }
    [StructLayout(LayoutKind.Sequential)] struct BLENDFUNCTION { public byte BlendOp, BlendFlags, SourceConstantAlpha, AlphaFormat; }
    [StructLayout(LayoutKind.Sequential)] struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public POINT pt; }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct WNDCLASSEX {
        public uint cbSize; public uint style; public IntPtr lpfnWndProc;
        public int cbClsExtra; public int cbWndExtra; public IntPtr hInstance;
        public IntPtr hIcon; public IntPtr hCursor; public IntPtr hbrBackground;
        public IntPtr lpszMenuName; [MarshalAs(UnmanagedType.LPWStr)] public string lpszClassName; public IntPtr hIconSm;
    }
    [StructLayout(LayoutKind.Sequential)] struct BITMAPINFOHEADER {
        public uint biSize; public int biWidth; public int biHeight;
        public ushort biPlanes; public ushort biBitCount; public uint biCompression;
        public uint biSizeImage; public int biXPelsPerMeter; public int biYPelsPerMeter;
        public uint biClrUsed; public uint biClrImportant;
    }
    [StructLayout(LayoutKind.Sequential)] struct BITMAPINFO { public BITMAPINFOHEADER bmiHeader; public uint bmiColors; }
    [StructLayout(LayoutKind.Sequential)] struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }
    [StructLayout(LayoutKind.Sequential)] struct CURSORINFO { public int cbSize; public int flags; public IntPtr hCursor; public POINT ptScreenPos; }
    [StructLayout(LayoutKind.Sequential)] struct ICONINFO { public bool fIcon; public int xHotspot; public int yHotspot; public IntPtr hbmMask; public IntPtr hbmColor; }
    [StructLayout(LayoutKind.Sequential)] struct GdiplusStartupInput { public uint GdiplusVersion; public IntPtr DebugEventCallback; public int SuppressBackgroundThread; public int SuppressExternalCodecs; }
    [StructLayout(LayoutKind.Sequential)] struct EncoderParameter { public Guid Guid; public uint NumberOfValues; public uint Type; public IntPtr Value; }
    [StructLayout(LayoutKind.Sequential)] struct EncoderParameters { public uint Count; public EncoderParameter Parameter; }
    [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public InputUnion U; }
    [StructLayout(LayoutKind.Explicit)] struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
    [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public UIntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public UIntPtr dwExtraInfo; }

    const uint INPUT_MOUSE = 0, INPUT_KEYBOARD = 1;
    const uint MOUSEEVENTF_LEFTDOWN = 0x0002, MOUSEEVENTF_LEFTUP = 0x0004;
    const uint MOUSEEVENTF_RIGHTDOWN = 0x0008, MOUSEEVENTF_RIGHTUP = 0x0010;
    const uint MOUSEEVENTF_MIDDLEDOWN = 0x0020, MOUSEEVENTF_MIDDLEUP = 0x0040;
    const uint MOUSEEVENTF_WHEEL = 0x0800, MOUSEEVENTF_HWHEEL = 0x01000;
    const uint KEYEVENTF_EXTENDEDKEY = 0x0001, KEYEVENTF_KEYUP = 0x0002, KEYEVENTF_UNICODE = 0x0004;
    const uint SRCCOPY_CAPTUREBLT = 0x40CC0020;
    const uint SRCCOPY = 0x00CC0020;
    const uint CF_UNICODETEXT = 13;
    const uint GMEM_MOVEABLE = 0x0002;
    const uint WM_CLOSE = 0x0010;
    const int PixelFormat24bppRGB = 0x00021808;
    const int PixelFormat32bppPARGB = 0x000E200B;
    const uint WS_POPUP = 0x80000000;
    const uint WS_EX_LAYERED = 0x00080000;
    const uint WS_EX_TRANSPARENT = 0x00000020;
    const uint WS_EX_TOPMOST = 0x00000008;
    const uint WS_EX_TOOLWINDOW = 0x00000080;
    const uint WS_EX_NOACTIVATE = 0x08000000;
    const uint WDA_EXCLUDEFROMCAPTURE = 0x00000011;
    const uint ULW_ALPHA = 0x00000002;
    const uint SWP_NOACTIVATE = 0x0010;
    const uint SWP_SHOWWINDOW = 0x0040;
    const int VK_ESCAPE = 0x1B;

    static Guid JPEG_CLSID = new Guid("557CF401-1A04-11D3-9A73-0000F81EF32E");
    static Guid PNG_CLSID = new Guid("557CF406-1A04-11D3-9A73-0000F81EF32E");
    static Guid ENCODER_QUALITY = new Guid("1D5BE4B5-FA4A-452D-9CDD-5DB35105E7EB");

    static readonly object wireLock = new object();
    static readonly object capLock = new object();
    static readonly object overlayLock = new object();

    static IntPtr gdipToken = IntPtr.Zero;
    public static int lastOriginX = 0, lastOriginY = 0;
    public static int lastCapW = 1920, lastCapH = 1080;
    public static int lastOutW = 1024, lastOutH = 576;
    public static double lastScaleX = 1.0, lastScaleY = 1.0;

    // Reusable full-res capture surface & 64x36 diff-hash surface
    static IntPtr cacheCapDc = IntPtr.Zero;
    static IntPtr cacheCapBmp = IntPtr.Zero;
    static IntPtr cacheCapOld = IntPtr.Zero;
    static int cacheCapW = 0, cacheCapH = 0;

    static IntPtr hashDc = IntPtr.Zero;
    static IntPtr hashBmp = IntPtr.Zero;
    static IntPtr hashOld = IntPtr.Zero;
    static IntPtr hashBits = IntPtr.Zero;
    static byte[] hashBuf = new byte[64 * 36 * 4];

    // Overlay & global Esc abort state
    static WndProcDelegate wndProcRef;
    static Thread overlayThread;
    static volatile bool overlayRunning = false;
    static volatile bool overlayActive = false;
    static volatile bool overlayDirty = false;
    static volatile bool overlayExcluded = false;
    static volatile bool userAborted = false;
    static long suppressEscUntilMs = 0;

    static string ovMainText = "Web# Agent 正在使用电脑";
    static string ovEscHint = "按 Esc 取消";
    static string ovActionTag = "";
    static int ovMonX = 0, ovMonY = 0, ovMonW = 1920, ovMonH = 1080;
    static float curStartX = -100, curStartY = -100;
    static float curTargetX = -100, curTargetY = -100;
    static float curVisX = -100, curVisY = -100;
    static long curMoveStartMs = 0;
    static bool curVisible = false;
    static float rippleX = -100, rippleY = -100;
    static long rippleStartMs = 0;
    static uint rippleColor = 0xFF8B5CF6;
    static long boostUntilMs = 0;
    static IntPtr ovHwnd = IntPtr.Zero;

    public static void EmitWire(string json) {
        byte[] data = Encoding.UTF8.GetBytes("__WEBSHARP_CU__:" + json + "\n");
        lock (wireLock) {
            IntPtr hOut = GetStdHandle(-11);
            if (hOut != IntPtr.Zero && hOut != new IntPtr(-1)) {
                uint written;
                WriteFile(hOut, data, (uint)data.Length, out written, IntPtr.Zero);
            }
        }
    }

    public static bool IsAborted() {
        return userAborted;
    }

    public static void ResetAbort() {
        userAborted = false;
    }

    public static long NowMs() {
        return unchecked((long)GetTickCount64());
    }

    public static void Init() {
        try {
            if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) {
                SetProcessDPIAware();
            }
        } catch {
            try { SetProcessDPIAware(); } catch { }
        }
        if (gdipToken == IntPtr.Zero) {
            var si = new GdiplusStartupInput { GdiplusVersion = 1 };
            GdiplusStartup(out gdipToken, ref si, IntPtr.Zero);
        }
        int w = GetSystemMetrics(0);
        int h = GetSystemMetrics(1);
        if (w > 0 && h > 0) {
            lastCapW = w; lastCapH = h;
            lastOutW = Math.Min(1024, w);
            lastOutH = Math.Max(1, (int)Math.Round((double)h * lastOutW / w));
            lastScaleX = (double)w / lastOutW;
            lastScaleY = (double)h / lastOutH;
            ovMonW = w; ovMonH = h;
        }
        EnsureOverlayThread();
    }

    static IntPtr OverlayWndProc(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam) {
        return DefWindowProcW(hWnd, msg, wParam, lParam);
    }

    static void EnsureOverlayThread() {
        if (overlayThread != null) return;
        overlayRunning = true;
        overlayThread = new Thread(OverlayLoop);
        overlayThread.IsBackground = true;
        overlayThread.Name = "WebSharpOverlay";
        overlayThread.Start();
    }

    public static void SetOverlay(bool active, string mainText, string escHint, string actionTag) {
        lock (overlayLock) {
            if (!string.IsNullOrEmpty(mainText)) ovMainText = mainText;
            if (!string.IsNullOrEmpty(escHint)) ovEscHint = escHint;
            if (actionTag != null) ovActionTag = actionTag;
            if (active) {
                userAborted = false;
                if (!overlayActive) {
                    POINT pt;
                    if (GetCursorPos(out pt)) {
                        curStartX = pt.X; curStartY = pt.Y;
                        curTargetX = pt.X; curTargetY = pt.Y;
                        curVisX = pt.X; curVisY = pt.Y;
                        curVisible = true;
                    }
                    // Refresh primary monitor bounds for overlay
                    string dummy;
                    int[] mb = GetMonitorBounds("primary", out dummy);
                    ovMonX = mb[0]; ovMonY = mb[1]; ovMonW = mb[2]; ovMonH = mb[3];
                }
                boostUntilMs = NowMs() + 600;
            } else {
                curVisible = false;
                ovActionTag = "";
            }
            overlayActive = active;
            overlayDirty = true;
        }
    }

    public static void SetOverlayStatus(string mainText, string escHint, string actionTag) {
        lock (overlayLock) {
            if (!overlayActive || userAborted) return;
            if (!string.IsNullOrEmpty(mainText)) ovMainText = mainText;
            if (!string.IsNullOrEmpty(escHint)) ovEscHint = escHint;
            if (actionTag != null) ovActionTag = actionTag;
            boostUntilMs = NowMs() + 600;
            overlayDirty = true;
        }
    }

    public static void SetOverlayActionTag(string actionTag) {
        lock (overlayLock) {
            if (!overlayActive || userAborted) return;
            ovActionTag = actionTag ?? "";
            boostUntilMs = NowMs() + 700;
            overlayDirty = true;
        }
    }

    public static void SetOverlayCursor(int physX, int physY, bool triggerRipple, bool secondary, string tag) {
        lock (overlayLock) {
            long now = NowMs();
            if (!curVisible) {
                curStartX = physX; curStartY = physY;
                curVisX = physX; curVisY = physY;
                curVisible = true;
            } else {
                curStartX = curVisX; curStartY = curVisY;
            }
            curTargetX = physX;
            curTargetY = physY;
            curMoveStartMs = now;
            if (triggerRipple) {
                rippleX = physX;
                rippleY = physY;
                rippleStartMs = now;
                rippleColor = secondary ? 0xFF38BDF8u : 0xFF8B5CF6u;
            }
            if (!string.IsNullOrEmpty(tag)) ovActionTag = tag;
            boostUntilMs = now + 700;
            overlayDirty = true;
        }
    }

    static uint Argb(int a, int r, int g, int b) {
        if (a < 0) a = 0; if (a > 255) a = 255;
        return ((uint)a << 24) | ((uint)r << 16) | ((uint)g << 8) | (uint)b;
    }

    static IntPtr CreateRoundedRectPath(float x, float y, float w, float h, float r) {
        IntPtr path;
        GdipCreatePath(0, out path);
        float d = r * 2f;
        GdipAddPathArc(path, x, y, d, d, 180f, 90f);
        GdipAddPathArc(path, x + w - d, y, d, d, 270f, 90f);
        GdipAddPathArc(path, x + w - d, y + h - d, d, d, 0f, 90f);
        GdipAddPathArc(path, x, y + h - d, d, d, 90f, 90f);
        GdipClosePathFigure(path);
        return path;
    }

    static void DrawEdgeGlow(IntPtr gfx, int w, int h, float pulse) {
        int band = Math.Max(16, Math.Min(32, w / 80));
        int edgeA = (int)(145 * pulse);
        int midA = (int)(120 * pulse);
        int rimA = (int)(225 * pulse);

        // Top edge: soft electric blue-indigo glow downward
        POINT p1 = new POINT { X = 0, Y = 0 }, p2 = new POINT { X = 0, Y = band };
        IntPtr br;
        if (GdipCreateLineBrushI(ref p1, ref p2, Argb(edgeA, 56, 189, 248), Argb(0, 99, 102, 241), 3, out br) == 0) {
            GdipFillRectangleI(gfx, br, 0, 0, w, band);
            GdipDeleteBrush(br);
        }
        // Bottom edge: soft violet-indigo glow upward
        p1 = new POINT { X = 0, Y = h }; p2 = new POINT { X = 0, Y = h - band };
        if (GdipCreateLineBrushI(ref p1, ref p2, Argb(edgeA, 139, 92, 246), Argb(0, 99, 102, 241), 3, out br) == 0) {
            GdipFillRectangleI(gfx, br, 0, h - band, w, band);
            GdipDeleteBrush(br);
        }
        // Left edge: soft sky-to-indigo glow rightward
        p1 = new POINT { X = 0, Y = 0 }; p2 = new POINT { X = band, Y = 0 };
        if (GdipCreateLineBrushI(ref p1, ref p2, Argb(midA, 99, 102, 241), Argb(0, 56, 189, 248), 3, out br) == 0) {
            GdipFillRectangleI(gfx, br, 0, 0, band, h);
            GdipDeleteBrush(br);
        }
        // Right edge: soft violet-to-sky glow leftward
        p1 = new POINT { X = w, Y = 0 }; p2 = new POINT { X = w - band, Y = 0 };
        if (GdipCreateLineBrushI(ref p1, ref p2, Argb(midA, 139, 92, 246), Argb(0, 99, 102, 241), 3, out br) == 0) {
            GdipFillRectangleI(gfx, br, w - band, 0, band, h);
            GdipDeleteBrush(br);
        }

        // Crisp 2.5px gradient luminous perimeter line
        POINT r1 = new POINT { X = 0, Y = 0 }, r2 = new POINT { X = w, Y = h };
        if (GdipCreateLineBrushI(ref r1, ref r2, Argb(rimA, 96, 165, 250), Argb(rimA, 167, 139, 250), 3, out br) == 0) {
            GdipFillRectangleI(gfx, br, 0, 0, w, 3);
            GdipFillRectangleI(gfx, br, 0, h - 3, w, 3);
            GdipFillRectangleI(gfx, br, 0, 0, 3, h);
            GdipFillRectangleI(gfx, br, w - 3, 0, 3, h);
            GdipDeleteBrush(br);
        }
    }

    static void DrawBottomPill(IntPtr gfx, int w, int h, float pulse, string mainText, string escHint, string actionTag, IntPtr fontMain, IntPtr fontSub, IntPtr fmtLeft) {
        if (fontMain == IntPtr.Zero || fontSub == IntPtr.Zero || fmtLeft == IntPtr.Zero) return;
        string leftStr = string.IsNullOrEmpty(actionTag) ? mainText : (mainText + " · " + actionTag);
        string rightStr = escHint;
        RectF layout = new RectF { X = 0, Y = 0, Width = 900f, Height = 44f };
        RectF bLeft, bRight;
        int fitted, lines;
        GdipMeasureString(gfx, leftStr, leftStr.Length, fontMain, ref layout, fmtLeft, out bLeft, out fitted, out lines);
        GdipMeasureString(gfx, rightStr, rightStr.Length, fontSub, ref layout, fmtLeft, out bRight, out fitted, out lines);

        float padX = 18f;
        float dotArea = 22f;
        float gap = 16f;
        float kbdPadX = 10f;
        float kbdW = bRight.Width + kbdPadX * 2f;
        float pillW = Math.Max(280f, Math.Min(w - 80f, padX + dotArea + bLeft.Width + gap + kbdW + padX));
        float pillH = 44f;
        float pillX = (w - pillW) * 0.5f;
        float pillY = h - pillH - 46f;

        // Soft ambient shadow behind pill
        IntPtr shPath = CreateRoundedRectPath(pillX - 3f, pillY + 2f, pillW + 6f, pillH + 6f, (pillH + 6f) * 0.5f);
        IntPtr shBrush;
        if (GdipCreateSolidFill(Argb((int)(90 * pulse), 79, 70, 229), out shBrush) == 0) {
            GdipFillPath(gfx, shBrush, shPath);
            GdipDeleteBrush(shBrush);
        }
        GdipDeletePath(shPath);

        // Dark frosted capsule background + luminous blue-violet border
        IntPtr pillPath = CreateRoundedRectPath(pillX, pillY, pillW, pillH, pillH * 0.5f);
        IntPtr bgBrush;
        if (GdipCreateSolidFill(0xE8101320u, out bgBrush) == 0) {
            GdipFillPath(gfx, bgBrush, pillPath);
            GdipDeleteBrush(bgBrush);
        }
        IntPtr borderPen;
        if (GdipCreatePen1(Argb((int)(195 * pulse), 139, 132, 255), 1.4f, 2, out borderPen) == 0) {
            GdipDrawPath(gfx, borderPen, pillPath);
            GdipDeletePen(borderPen);
        }
        GdipDeletePath(pillPath);

        // Pulsing blue-violet indicator dot
        float dotX = pillX + padX;
        float dotY = pillY + (pillH - 10f) * 0.5f;
        IntPtr haloBrush;
        if (GdipCreateSolidFill(Argb((int)(95 * pulse), 99, 102, 241), out haloBrush) == 0) {
            GdipFillEllipse(gfx, haloBrush, dotX - 4f, dotY - 4f, 18f, 18f);
            GdipDeleteBrush(haloBrush);
        }
        IntPtr dotBrush;
        if (GdipCreateSolidFill(0xFF818CF8u, out dotBrush) == 0) {
            GdipFillEllipse(gfx, dotBrush, dotX, dotY, 10f, 10f);
            GdipDeleteBrush(dotBrush);
        }

        // Main status text
        float textX = dotX + dotArea;
        float textW = Math.Max(40f, pillW - padX * 2f - dotArea - gap - kbdW + 6f);
        RectF leftRect = new RectF { X = textX, Y = pillY, Width = textW, Height = pillH };
        IntPtr textBrush;
        if (GdipCreateSolidFill(0xF5F4F6FFu, out textBrush) == 0) {
            GdipDrawString(gfx, leftStr, leftStr.Length, fontMain, ref leftRect, fmtLeft, textBrush);
            GdipDeleteBrush(textBrush);
        }

        // Right Esc hint badge
        float kbdX = pillX + pillW - padX - kbdW;
        float kbdY = pillY + 9f;
        float kbdH = pillH - 18f;
        IntPtr kbdPath = CreateRoundedRectPath(kbdX, kbdY, kbdW, kbdH, kbdH * 0.5f);
        IntPtr kbdBg;
        if (GdipCreateSolidFill(0x368B5CF6u, out kbdBg) == 0) {
            GdipFillPath(gfx, kbdBg, kbdPath);
            GdipDeleteBrush(kbdBg);
        }
        IntPtr kbdPen;
        if (GdipCreatePen1(0x88A78BFAu, 1f, 2, out kbdPen) == 0) {
            GdipDrawPath(gfx, kbdPen, kbdPath);
            GdipDeletePen(kbdPen);
        }
        GdipDeletePath(kbdPath);

        RectF rightRect = new RectF { X = kbdX + kbdPadX - 1f, Y = kbdY, Width = kbdW, Height = kbdH };
        IntPtr escBrush;
        if (GdipCreateSolidFill(0xFFD8CCFFu, out escBrush) == 0) {
            GdipDrawString(gfx, rightStr, rightStr.Length, fontSub, ref rightRect, fmtLeft, escBrush);
            GdipDeleteBrush(escBrush);
        }
    }

    static void DrawCustomCursor(IntPtr gfx, float cx, float cy, long nowMs, float rx, float ry, long rStartMs, uint rCol, IntPtr fontTag, IntPtr fmtLeft) {
        // Click ripple ring (expanding over 340ms)
        long rAge = nowMs - rStartMs;
        if (rStartMs > 0 && rAge >= 0 && rAge < 340) {
            float prog = rAge / 340f;
            float ease = 1f - (1f - prog) * (1f - prog);
            float rad = 7f + ease * 30f;
            int a = (int)((1f - prog) * 220f);
            uint c = ((uint)a << 24) | (rCol & 0x00FFFFFFu);
            IntPtr pen;
            if (GdipCreatePen1(c, 2.4f - prog * 1.2f, 2, out pen) == 0) {
                GdipDrawEllipse(gfx, pen, rx - rad, ry - rad, rad * 2f, rad * 2f);
                GdipDeletePen(pen);
            }
            if (prog < 0.55f) {
                float rad2 = 4f + ease * 15f;
                int a2 = (int)((1f - prog / 0.55f) * 140f);
                IntPtr fb;
                if (GdipCreateSolidFill(((uint)a2 << 24) | 0x0038BDF8u, out fb) == 0) {
                    GdipFillEllipse(gfx, fb, rx - rad2, ry - rad2, rad2 * 2f, rad2 * 2f);
                    GdipDeleteBrush(fb);
                }
            }
        }

        if (cx < -40f || cy < -40f) return;

        // Subtle shadow behind custom pointer
        PointF[] shPts = new PointF[] {
            new PointF { X = cx + 1.5f, Y = cy + 2f },
            new PointF { X = cx + 1.5f, Y = cy + 23.5f },
            new PointF { X = cx + 7.2f, Y = cy + 18.2f },
            new PointF { X = cx + 11.4f, Y = cy + 26.8f },
            new PointF { X = cx + 14.8f, Y = cy + 25.1f },
            new PointF { X = cx + 10.6f, Y = cy + 16.7f },
            new PointF { X = cx + 17.8f, Y = cy + 16.5f }
        };
        IntPtr shPath;
        GdipCreatePath(0, out shPath);
        GdipAddPathPolygon(shPath, shPts, shPts.Length);
        GdipClosePathFigure(shPath);
        IntPtr shBr;
        if (GdipCreateSolidFill(0x660A0D18u, out shBr) == 0) {
            GdipFillPath(gfx, shBr, shPath);
            GdipDeleteBrush(shBr);
        }
        GdipDeletePath(shPath);

        // Custom Web# blue-violet vector pointer with crisp white border
        PointF[] pts = new PointF[] {
            new PointF { X = cx, Y = cy },
            new PointF { X = cx, Y = cy + 21.5f },
            new PointF { X = cx + 5.8f, Y = cy + 16.4f },
            new PointF { X = cx + 10.0f, Y = cy + 25.0f },
            new PointF { X = cx + 13.4f, Y = cy + 23.3f },
            new PointF { X = cx + 9.2f, Y = cy + 14.9f },
            new PointF { X = cx + 16.4f, Y = cy + 14.7f }
        };
        IntPtr path;
        GdipCreatePath(0, out path);
        GdipAddPathPolygon(path, pts, pts.Length);
        GdipClosePathFigure(path);

        POINT g1 = new POINT { X = (int)cx, Y = (int)cy };
        POINT g2 = new POINT { X = (int)(cx + 16), Y = (int)(cy + 25) };
        IntPtr fillBr;
        if (GdipCreateLineBrushI(ref g1, ref g2, 0xFF38BDF8u, 0xFF8B5CF6u, 3, out fillBr) == 0) {
            GdipFillPath(gfx, fillBr, path);
            GdipDeleteBrush(fillBr);
        }
        IntPtr outPen;
        if (GdipCreatePen1(0xFFFFFFFFu, 1.8f, 2, out outPen) == 0) {
            GdipSetPenLineJoin(outPen, 2);
            GdipDrawPath(gfx, outPen, path);
            GdipDeletePen(outPen);
        }
        GdipDeletePath(path);

        // Tiny "Web#" cursor pill badge beside pointer tail
        float bx = cx + 16f, by = cy + 19f, bw = 44f, bh = 18f;
        IntPtr bPath = CreateRoundedRectPath(bx, by, bw, bh, 9f);
        IntPtr bFill;
        if (GdipCreateSolidFill(0xE04F46E5u, out bFill) == 0) {
            GdipFillPath(gfx, bFill, bPath);
            GdipDeleteBrush(bFill);
        }
        IntPtr bPen;
        if (GdipCreatePen1(0xCCFFFFFFu, 1f, 2, out bPen) == 0) {
            GdipDrawPath(gfx, bPen, bPath);
            GdipDeletePen(bPen);
        }
        GdipDeletePath(bPath);
        if (fontTag != IntPtr.Zero && fmtLeft != IntPtr.Zero) {
            RectF bRect = new RectF { X = bx + 6f, Y = by, Width = bw, Height = bh };
            IntPtr bText;
            if (GdipCreateSolidFill(0xFFFFFFFFu, out bText) == 0) {
                GdipDrawString(gfx, "Web#", 4, fontTag, ref bRect, fmtLeft, bText);
                GdipDeleteBrush(bText);
            }
        }
    }

    static void OverlayLoop() {
        IntPtr hwnd = IntPtr.Zero;
        IntPtr hdcScr = IntPtr.Zero, hdcMem = IntPtr.Zero, hDib = IntPtr.Zero, hOld = IntPtr.Zero, dibBits = IntPtr.Zero;
        IntPtr gdiBmp = IntPtr.Zero, gfx = IntPtr.Zero;
        IntPtr fontFam = IntPtr.Zero, fontMain = IntPtr.Zero, fontSub = IntPtr.Zero, fontTag = IntPtr.Zero, fmtLeft = IntPtr.Zero;
        int curW = 0, curH = 0;
        bool escWasDown = false;
        bool shown = false;

        try {
            wndProcRef = new WndProcDelegate(OverlayWndProc);
            string cls = "WebSharpCUOverlay_" + GetCurrentProcessId();
            IntPtr hInst = GetModuleHandleW(IntPtr.Zero);
            var wc = new WNDCLASSEX {
                cbSize = (uint)Marshal.SizeOf(typeof(WNDCLASSEX)),
                lpfnWndProc = Marshal.GetFunctionPointerForDelegate(wndProcRef),
                hInstance = hInst,
                lpszClassName = cls
            };
            RegisterClassExW(ref wc);

            uint exStyle = WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE;
            hwnd = CreateWindowExW(exStyle, cls, "", WS_POPUP, 0, 0, 1, 1, IntPtr.Zero, IntPtr.Zero, hInst, IntPtr.Zero);
            if (hwnd != IntPtr.Zero) {
                ovHwnd = hwnd;
                try {
                    overlayExcluded = SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE);
                } catch {
                    overlayExcluded = false;
                }
            }

            if (GdipCreateFontFamilyFromName("Microsoft YaHei UI", IntPtr.Zero, out fontFam) != 0 || fontFam == IntPtr.Zero) {
                if (GdipCreateFontFamilyFromName("Segoe UI", IntPtr.Zero, out fontFam) != 0 || fontFam == IntPtr.Zero) {
                    GdipGetGenericFontFamilySansSerif(out fontFam);
                }
            }
            if (fontFam != IntPtr.Zero) {
                GdipCreateFont(fontFam, 13.5f, 0, 2, out fontMain);
                GdipCreateFont(fontFam, 12f, 0, 2, out fontSub);
                GdipCreateFont(fontFam, 10.5f, 1, 2, out fontTag);
            }
            GdipCreateStringFormat(0, 0, out fmtLeft);
            if (fmtLeft != IntPtr.Zero) {
                GdipSetStringFormatAlign(fmtLeft, 0);
                GdipSetStringFormatLineAlign(fmtLeft, 1);
            }

            while (overlayRunning) {
                MSG m;
                while (hwnd != IntPtr.Zero && PeekMessageW(out m, hwnd, 0, 0, 1)) {
                    TranslateMessage(ref m);
                    DispatchMessageW(ref m);
                }

                bool active = overlayActive;
                long now = NowMs();

                // Global Esc instant cancel listener (edge-triggered, ignores self-injected Escape)
                if (active) {
                    bool escDown = (GetAsyncKeyState(VK_ESCAPE) & 0x8000) != 0;
                    if (escDown && !escWasDown && now > suppressEscUntilMs) {
                        userAborted = true;
                        overlayActive = false;
                        active = false;
                        EmitWire("{\"event\":\"user_abort\",\"reason\":\"esc\"}");
                    }
                    escWasDown = escDown;
                } else {
                    escWasDown = false;
                }

                if (!active) {
                    if (shown && hwnd != IntPtr.Zero) {
                        ShowWindow(hwnd, 0);
                        shown = false;
                    }
                    Thread.Sleep(25);
                    continue;
                }

                if (hwnd == IntPtr.Zero) {
                    Thread.Sleep(20);
                    continue;
                }

                int mx, my, mw, mh;
                string txtMain, txtEsc, txtAct;
                float sx, sy, tx, ty, rx, ry;
                long mStart, rStart, bUntil;
                bool showCur;
                lock (overlayLock) {
                    mx = ovMonX; my = ovMonY; mw = ovMonW; mh = ovMonH;
                    txtMain = ovMainText; txtEsc = ovEscHint; txtAct = ovActionTag;
                    sx = curStartX; sy = curStartY; tx = curTargetX; ty = curTargetY;
                    mStart = curMoveStartMs; showCur = curVisible;
                    rx = rippleX; ry = rippleY; rStart = rippleStartMs;
                    bUntil = boostUntilMs;
                    overlayDirty = false;
                }

                if (mw < 64 || mh < 64) { Thread.Sleep(30); continue; }

                // Allocate / resize 32-bit premultiplied ARGB layered surface once
                if (mw != curW || mh != curH || hdcMem == IntPtr.Zero) {
                    if (gfx != IntPtr.Zero) { GdipDeleteGraphics(gfx); gfx = IntPtr.Zero; }
                    if (gdiBmp != IntPtr.Zero) { GdipDisposeImage(gdiBmp); gdiBmp = IntPtr.Zero; }
                    if (hOld != IntPtr.Zero && hdcMem != IntPtr.Zero) { SelectObject(hdcMem, hOld); hOld = IntPtr.Zero; }
                    if (hDib != IntPtr.Zero) { DeleteObject(hDib); hDib = IntPtr.Zero; }
                    if (hdcMem != IntPtr.Zero) { DeleteDC(hdcMem); hdcMem = IntPtr.Zero; }
                    if (hdcScr != IntPtr.Zero) { ReleaseDC(IntPtr.Zero, hdcScr); hdcScr = IntPtr.Zero; }

                    hdcScr = GetDC(IntPtr.Zero);
                    hdcMem = CreateCompatibleDC(hdcScr);
                    var bmi = new BITMAPINFO();
                    bmi.bmiHeader.biSize = (uint)Marshal.SizeOf(typeof(BITMAPINFOHEADER));
                    bmi.bmiHeader.biWidth = mw;
                    bmi.bmiHeader.biHeight = -mh; // top-down
                    bmi.bmiHeader.biPlanes = 1;
                    bmi.bmiHeader.biBitCount = 32;
                    bmi.bmiHeader.biCompression = 0;
                    hDib = CreateDIBSection(hdcMem, ref bmi, 0, out dibBits, IntPtr.Zero, 0);
                    if (hDib != IntPtr.Zero && dibBits != IntPtr.Zero) {
                        hOld = SelectObject(hdcMem, hDib);
                        GdipCreateBitmapFromScan0(mw, mh, mw * 4, PixelFormat32bppPARGB, dibBits, out gdiBmp);
                        GdipGetImageGraphicsContext(gdiBmp, out gfx);
                        GdipSetSmoothingMode(gfx, 4);
                        GdipSetTextRenderingHint(gfx, 3);
                        curW = mw; curH = mh;
                    }
                }

                if (gfx != IntPtr.Zero) {
                    // Interpolate custom cursor glide smoothly (150ms cubic ease-out)
                    float visX = tx, visY = ty;
                    bool animating = false;
                    if (showCur) {
                        long age = now - mStart;
                        if (age >= 0 && age < 150) {
                            float p = age / 150f;
                            float e = 1f - (1f - p) * (1f - p) * (1f - p);
                            visX = sx + (tx - sx) * e;
                            visY = sy + (ty - sy) * e;
                            animating = true;
                        }
                        lock (overlayLock) { curVisX = visX; curVisY = visY; }
                    }
                    if (rStart > 0 && now - rStart < 340) animating = true;

                    float basePulse = 0.70f + 0.30f * (float)Math.Sin(now * 0.0022);
                    float pulse = now < bUntil ? Math.Max(basePulse, 0.94f) : basePulse;

                    GdipGraphicsClear(gfx, 0x00000000u);
                    DrawEdgeGlow(gfx, mw, mh, pulse);
                    DrawBottomPill(gfx, mw, mh, pulse, txtMain, txtEsc, txtAct, fontMain, fontSub, fmtLeft);
                    if (showCur) {
                        DrawCustomCursor(gfx, visX - mx, visY - my, now, rx - mx, ry - my, rStart, rippleColor, fontTag, fmtLeft);
                    }

                    if (!shown) {
                        SetWindowPos(hwnd, new IntPtr(-1), mx, my, mw, mh, SWP_NOACTIVATE | SWP_SHOWWINDOW);
                        shown = true;
                    }
                    POINT dstPt = new POINT { X = mx, Y = my };
                    SIZE sz = new SIZE { cx = mw, cy = mh };
                    POINT srcPt = new POINT { X = 0, Y = 0 };
                    BLENDFUNCTION bf = new BLENDFUNCTION { BlendOp = 0, BlendFlags = 0, SourceConstantAlpha = 255, AlphaFormat = 1 };
                    UpdateLayeredWindow(hwnd, hdcScr, ref dstPt, ref sz, hdcMem, ref srcPt, 0, ref bf, ULW_ALPHA);

                    Thread.Sleep(animating ? 16 : 33);
                } else {
                    Thread.Sleep(33);
                }
            }
        } catch {
            // Gracefully degrade in non-interactive / Session 0 headless environments
        } finally {
            if (fmtLeft != IntPtr.Zero) GdipDeleteStringFormat(fmtLeft);
            if (fontTag != IntPtr.Zero) GdipDeleteFont(fontTag);
            if (fontSub != IntPtr.Zero) GdipDeleteFont(fontSub);
            if (fontMain != IntPtr.Zero) GdipDeleteFont(fontMain);
            if (fontFam != IntPtr.Zero) GdipDeleteFontFamily(fontFam);
            if (gfx != IntPtr.Zero) GdipDeleteGraphics(gfx);
            if (gdiBmp != IntPtr.Zero) GdipDisposeImage(gdiBmp);
            if (hOld != IntPtr.Zero && hdcMem != IntPtr.Zero) SelectObject(hdcMem, hOld);
            if (hDib != IntPtr.Zero) DeleteObject(hDib);
            if (hdcMem != IntPtr.Zero) DeleteDC(hdcMem);
            if (hdcScr != IntPtr.Zero) ReleaseDC(IntPtr.Zero, hdcScr);
            if (hwnd != IntPtr.Zero) DestroyWindow(hwnd);
            ovHwnd = IntPtr.Zero;
        }
    }

    public static IntPtr GetFgHwnd() {
        return GetForegroundWindow();
    }

    public static string JsonEsc(string s) {
        if (s == null) return "";
        var sb = new StringBuilder(s.Length + 8);
        for (int i = 0; i < s.Length; i++) {
            char c = s[i];
            if (c == '\\') sb.Append("\\\\");
            else if (c == '"') sb.Append("\\\"");
            else if (c == '\n') sb.Append("\\n");
            else if (c == '\r') sb.Append("\\r");
            else if (c == '\t') sb.Append("\\t");
            else if (c < 0x20) sb.Append("\\u").Append(((int)c).ToString("x4"));
            else sb.Append(c);
        }
        return sb.ToString();
    }

    static string GetWindowTitle(IntPtr hWnd) {
        if (hWnd == IntPtr.Zero) return "";
        var sb = new StringBuilder(256);
        int len = GetWindowTextW(hWnd, sb, sb.Capacity);
        return len > 0 ? sb.ToString(0, len) : "";
    }

    static int[] GetMonitorBounds(string monSpec, out string monitorsJson) {
        int[] xs = new int[16]; int[] ys = new int[16];
        int[] ws = new int[16]; int[] hs = new int[16];
        bool[] prim = new bool[16];
        int count = 0;
        EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, (IntPtr hMon, IntPtr hdc, ref RECT r, IntPtr data) => {
            if (count >= 16) return false;
            var mi = new MONITORINFO { cbSize = Marshal.SizeOf(typeof(MONITORINFO)) };
            if (GetMonitorInfoW(hMon, ref mi)) {
                xs[count] = mi.rcMonitor.Left;
                ys[count] = mi.rcMonitor.Top;
                ws[count] = mi.rcMonitor.Right - mi.rcMonitor.Left;
                hs[count] = mi.rcMonitor.Bottom - mi.rcMonitor.Top;
                prim[count] = (mi.dwFlags & 1) != 0;
                count++;
            }
            return true;
        }, IntPtr.Zero);

        var sb = new StringBuilder("[");
        int primIdx = 0;
        for (int i = 0; i < count; i++) {
            if (prim[i]) primIdx = i;
            if (i > 0) sb.Append(',');
            sb.Append("{\"index\":").Append(i)
              .Append(",\"x\":").Append(xs[i])
              .Append(",\"y\":").Append(ys[i])
              .Append(",\"width\":").Append(ws[i])
              .Append(",\"height\":").Append(hs[i])
              .Append(",\"primary\":").Append(prim[i] ? "true" : "false")
              .Append('}');
        }
        sb.Append(']');
        monitorsJson = sb.ToString();

        if (monSpec == "all") {
            int vx = GetSystemMetrics(76), vy = GetSystemMetrics(77);
            int vw = GetSystemMetrics(78), vh = GetSystemMetrics(79);
            if (vw > 0 && vh > 0) return new int[] { vx, vy, vw, vh };
        }
        if (count > 0) {
            int idx = primIdx;
            int parsed;
            if (!string.IsNullOrEmpty(monSpec) && monSpec != "primary" && int.TryParse(monSpec, out parsed)) {
                if (parsed >= 0 && parsed < count) idx = parsed;
            }
            return new int[] { xs[idx], ys[idx], ws[idx], hs[idx] };
        }
        int pw = Math.Max(1, GetSystemMetrics(0));
        int ph = Math.Max(1, GetSystemMetrics(1));
        return new int[] { 0, 0, pw, ph };
    }

    static bool IsExtendedVk(ushort vk) {
        return (vk >= 0x21 && vk <= 0x28) || vk == 0x2D || vk == 0x2E || vk == 0x5B || vk == 0x5C || vk == 0xA3 || vk == 0xA5;
    }

    static ushort ResolveVk(string rawKey) {
        if (string.IsNullOrEmpty(rawKey)) throw new Exception("Empty key name");
        string k = rawKey.Trim().ToLowerInvariant();
        if (k == "enter" || k == "return") return 0x0D;
        if (k == "tab") return 0x09;
        if (k == "esc" || k == "escape") return 0x1B;
        if (k == "space" || k == "spacebar" || k == " ") return 0x20;
        if (k == "backspace" || k == "back") return 0x08;
        if (k == "delete" || k == "del") return 0x2E;
        if (k == "insert" || k == "ins") return 0x2D;
        if (k == "home") return 0x24;
        if (k == "end") return 0x23;
        if (k == "pageup" || k == "pgup" || k == "page_up") return 0x21;
        if (k == "pagedown" || k == "pgdn" || k == "page_down") return 0x22;
        if (k == "up" || k == "arrowup") return 0x26;
        if (k == "down" || k == "arrowdown") return 0x28;
        if (k == "left" || k == "arrowleft") return 0x25;
        if (k == "right" || k == "arrowright") return 0x27;
        if (k == "ctrl" || k == "control") return 0x11;
        if (k == "alt" || k == "option") return 0x12;
        if (k == "shift") return 0x10;
        if (k == "win" || k == "meta" || k == "cmd" || k == "command" || k == "super") return 0x5B;
        if (k == "capslock" || k == "caps") return 0x14;
        if (k == "printscreen" || k == "prtsc") return 0x2C;
        if (k == "f1") return 0x70; if (k == "f2") return 0x71; if (k == "f3") return 0x72; if (k == "f4") return 0x73;
        if (k == "f5") return 0x74; if (k == "f6") return 0x75; if (k == "f7") return 0x76; if (k == "f8") return 0x77;
        if (k == "f9") return 0x78; if (k == "f10") return 0x79; if (k == "f11") return 0x7A; if (k == "f12") return 0x7B;
        if (k == ";") return 0xBA; if (k == "=") return 0xBB; if (k == ",") return 0xBC; if (k == "-") return 0xBD;
        if (k == ".") return 0xBE; if (k == "/") return 0xBF; if (k == "\u0060" || k == "backquote" || k == "grave") return 0xC0; if (k == "[") return 0xDB;
        if (k == "\\") return 0xDC; if (k == "]") return 0xDD; if (k == "'") return 0xDE;
        if (k.Length == 1) {
            char c = char.ToUpperInvariant(k[0]);
            if ((c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')) return (ushort)c;
        }
        throw new Exception("Unknown key: " + rawKey);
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
        uint flags = up ? KEYEVENTF_KEYUP : 0;
        if (IsExtendedVk(vk)) flags |= KEYEVENTF_EXTENDEDKEY;
        inp[0].U.ki.dwFlags = flags;
        SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));
    }

    static int ToPhysX(double xIn, bool physical) {
        return physical ? (int)Math.Round(xIn) : lastOriginX + (int)Math.Round(xIn * lastScaleX);
    }
    static int ToPhysY(double yIn, bool physical) {
        return physical ? (int)Math.Round(yIn) : lastOriginY + (int)Math.Round(yIn * lastScaleY);
    }

    static string TryReadClipboard() {
        try {
            if (IsClipboardFormatAvailable(CF_UNICODETEXT) && OpenClipboard(IntPtr.Zero)) {
                try {
                    IntPtr hData = GetClipboardData(CF_UNICODETEXT);
                    if (hData != IntPtr.Zero) {
                        IntPtr p = GlobalLock(hData);
                        if (p != IntPtr.Zero) {
                            try { return Marshal.PtrToStringUni(p) ?? ""; }
                            finally { GlobalUnlock(hData); }
                        }
                    }
                } finally { CloseClipboard(); }
            }
        } catch { }
        return null;
    }

    static bool TryWriteClipboard(string val) {
        try {
            if (!OpenClipboard(IntPtr.Zero)) return false;
            try {
                EmptyClipboard();
                int bytes = (val.Length + 1) * 2;
                IntPtr hMem = GlobalAlloc(GMEM_MOVEABLE, (UIntPtr)bytes);
                if (hMem == IntPtr.Zero) return false;
                IntPtr p = GlobalLock(hMem);
                if (p == IntPtr.Zero) { GlobalFree(hMem); return false; }
                try {
                    Marshal.Copy(val.ToCharArray(), 0, p, val.Length);
                    Marshal.WriteInt16(p, val.Length * 2, 0);
                } finally { GlobalUnlock(hMem); }
                if (SetClipboardData(CF_UNICODETEXT, hMem) == IntPtr.Zero) {
                    GlobalFree(hMem);
                    return false;
                }
                return true;
            } finally { CloseClipboard(); }
        } catch { return false; }
    }

    public static void TypeUnicode(string text, bool pressEnter) {
        if (!string.IsNullOrEmpty(text)) {
            bool hasNonAscii = false;
            for (int i = 0; i < text.Length; i++) {
                if (text[i] > 127 || text[i] == '\n') { hasNonAscii = true; break; }
            }
            // Fast path: clipboard paste for long strings or CJK/multi-line text (10x faster, zero IME glitches)
            bool pasted = false;
            if (text.Length >= 8 || hasNonAscii) {
                string prev = TryReadClipboard();
                if (TryWriteClipboard(text)) {
                    SendVk(0x11, false); // Ctrl
                    SendVk(0x56, false); // V
                    Thread.Sleep(10);
                    SendVk(0x56, true);
                    SendVk(0x11, true);
                    Thread.Sleep(24);
                    pasted = true;
                    if (prev != null) {
                        string expected = text;
                        string restoreVal = prev;
                        Thread rt = new Thread(delegate() {
                            Thread.Sleep(140);
                            if (TryReadClipboard() == expected) TryWriteClipboard(restoreVal);
                        });
                        rt.IsBackground = true;
                        rt.Start();
                    }
                }
            }
            if (!pasted) {
                // Single batched SendInput syscall for short ASCII text (< 1ms)
                int sz = Marshal.SizeOf(typeof(INPUT));
                var batch = new INPUT[text.Length * 2];
                int n = 0;
                for (int i = 0; i < text.Length; i++) {
                    char ch = text[i];
                    if (ch == '\r') continue;
                    if (ch == '\n' || ch == '\t') {
                        ushort vk = ch == '\n' ? (ushort)0x0D : (ushort)0x09;
                        batch[n].type = INPUT_KEYBOARD; batch[n].U.ki.wVk = vk; n++;
                        batch[n].type = INPUT_KEYBOARD; batch[n].U.ki.wVk = vk; batch[n].U.ki.dwFlags = KEYEVENTF_KEYUP; n++;
                    } else {
                        batch[n].type = INPUT_KEYBOARD; batch[n].U.ki.wScan = ch; batch[n].U.ki.dwFlags = KEYEVENTF_UNICODE; n++;
                        batch[n].type = INPUT_KEYBOARD; batch[n].U.ki.wScan = ch; batch[n].U.ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP; n++;
                    }
                }
                if (n > 0) SendInput((uint)n, batch, sz);
            }
        }
        if (pressEnter) {
            Thread.Sleep(10);
            SendVk(0x0D, false); SendVk(0x0D, true);
        }
    }

    public static void PressKeys(string[] keys) {
        if (keys == null || keys.Length == 0) return;
        ushort[] vks = new ushort[keys.Length];
        for (int i = 0; i < keys.Length; i++) {
            vks[i] = ResolveVk(keys[i]);
            if (vks[i] == VK_ESCAPE) {
                suppressEscUntilMs = NowMs() + 260;
            }
        }
        for (int i = 0; i < vks.Length; i++) SendVk(vks[i], false);
        Thread.Sleep(14);
        for (int i = vks.Length - 1; i >= 0; i--) SendVk(vks[i], true);
    }

    public static string Mouse(string act, string button, double xIn, double yIn, bool hasXY, bool physical, double endXIn, double endYIn, int scrollX, int scrollY, string[] modifiers) {
        int x = ToPhysX(xIn, physical);
        int y = ToPhysY(yIn, physical);
        ushort[] modVks = null;
        if (modifiers != null && modifiers.Length > 0) {
            modVks = new ushort[modifiers.Length];
            for (int i = 0; i < modifiers.Length; i++) modVks[i] = ResolveVk(modifiers[i]);
            for (int i = 0; i < modVks.Length; i++) SendVk(modVks[i], false);
            Thread.Sleep(8);
        }
        try {
            if (hasXY) {
                bool isClick = act == "click" || act == "double_click" || act == "triple_click" || act == "right_click" || act == "middle_click" || act == "mouse_down" || act == "down" || act == "drag";
                bool isSec = button == "right" || act == "right_click";
                SetOverlayCursor(x, y, isClick, isSec, null);
                SetCursorPos(x, y);
                Thread.Sleep(6);
            } else {
                POINT pt;
                if (GetCursorPos(out pt)) { x = pt.X; y = pt.Y; }
            }
            uint downF = MOUSEEVENTF_LEFTDOWN, upF = MOUSEEVENTF_LEFTUP;
            if (button == "right" || act == "right_click") { downF = MOUSEEVENTF_RIGHTDOWN; upF = MOUSEEVENTF_RIGHTUP; }
            else if (button == "middle" || act == "middle_click") { downF = MOUSEEVENTF_MIDDLEDOWN; upF = MOUSEEVENTF_MIDDLEUP; }

            if (act == "click" || act == "right_click" || act == "middle_click") {
                SendMouse(downF, 0); Thread.Sleep(8); SendMouse(upF, 0);
            } else if (act == "double_click") {
                SendMouse(downF, 0); SendMouse(upF, 0); Thread.Sleep(28);
                SendMouse(downF, 0); SendMouse(upF, 0);
            } else if (act == "triple_click") {
                SendMouse(downF, 0); SendMouse(upF, 0); Thread.Sleep(24);
                SendMouse(downF, 0); SendMouse(upF, 0); Thread.Sleep(24);
                SendMouse(downF, 0); SendMouse(upF, 0);
            } else if (act == "mouse_down" || act == "down") {
                SendMouse(downF, 0);
            } else if (act == "mouse_up" || act == "up") {
                SendMouse(upF, 0);
            } else if (act == "drag") {
                int ex = ToPhysX(endXIn, physical);
                int ey = ToPhysY(endYIn, physical);
                SendMouse(downF, 0); Thread.Sleep(18);
                for (int s = 1; s <= 8; s++) {
                    if (userAborted) break;
                    int nx = x + (ex - x) * s / 8;
                    int ny = y + (ey - y) * s / 8;
                    SetCursorPos(nx, ny);
                    SetOverlayCursor(nx, ny, false, false, null);
                    Thread.Sleep(6);
                }
                SendMouse(upF, 0);
                x = ex; y = ey;
                SetOverlayCursor(ex, ey, true, false, null);
            } else if (act == "scroll") {
                if (scrollY != 0) SendMouse(MOUSEEVENTF_WHEEL, unchecked((uint)scrollY));
                if (scrollX != 0) SendMouse(MOUSEEVENTF_HWHEEL, unchecked((uint)scrollX));
            }
        } finally {
            if (modVks != null) {
                for (int i = modVks.Length - 1; i >= 0; i--) SendVk(modVks[i], true);
            }
        }
        return "{\"ok\":true,\"action\":\"" + JsonEsc(act) + "\",\"x\":" + x + ",\"y\":" + y + "}";
    }

    public static string DragPath(double[] coords, bool physical) {
        if (coords == null || coords.Length < 4) throw new Exception("drag path needs at least 2 points");
        int sx = ToPhysX(coords[0], physical);
        int sy = ToPhysY(coords[1], physical);
        SetOverlayCursor(sx, sy, true, false, null);
        SetCursorPos(sx, sy); Thread.Sleep(8);
        SendMouse(MOUSEEVENTF_LEFTDOWN, 0); Thread.Sleep(16);
        int lx = sx, ly = sy;
        for (int i = 2; i + 1 < coords.Length; i += 2) {
            if (userAborted) break;
            int nx = ToPhysX(coords[i], physical);
            int ny = ToPhysY(coords[i + 1], physical);
            for (int s = 1; s <= 5; s++) {
                int px = lx + (nx - lx) * s / 5;
                int py = ly + (ny - ly) * s / 5;
                SetCursorPos(px, py);
                SetOverlayCursor(px, py, false, false, null);
                Thread.Sleep(6);
            }
            lx = nx; ly = ny;
        }
        SendMouse(MOUSEEVENTF_LEFTUP, 0);
        return "{\"ok\":true,\"action\":\"drag\",\"x\":" + lx + ",\"y\":" + ly + "}";
    }

    // Ultra-fast 64x36 downsampled screen fingerprint (~1-2ms) for adaptive settle detection
    public static ulong SampleScreenHash() {
        lock (capLock) {
            IntPtr hdcScreen = GetDC(IntPtr.Zero);
            if (hdcScreen == IntPtr.Zero) return 0;
            try {
                if (hashDc == IntPtr.Zero) {
                    hashDc = CreateCompatibleDC(hdcScreen);
                    var bmi = new BITMAPINFO();
                    bmi.bmiHeader.biSize = (uint)Marshal.SizeOf(typeof(BITMAPINFOHEADER));
                    bmi.bmiHeader.biWidth = 64;
                    bmi.bmiHeader.biHeight = -36;
                    bmi.bmiHeader.biPlanes = 1;
                    bmi.bmiHeader.biBitCount = 32;
                    hashBmp = CreateDIBSection(hashDc, ref bmi, 0, out hashBits, IntPtr.Zero, 0);
                    if (hashBmp != IntPtr.Zero) hashOld = SelectObject(hashDc, hashBmp);
                }
                if (hashDc == IntPtr.Zero || hashBits == IntPtr.Zero) return 0;
                SetStretchBltMode(hashDc, 3); // COLORONCOLOR
                int sw = Math.Max(1, lastCapW);
                int sh = Math.Max(1, lastCapH);
                if (!StretchBlt(hashDc, 0, 0, 64, 36, hdcScreen, lastOriginX, lastOriginY, sw, sh, SRCCOPY)) {
                    return 0;
                }
                Marshal.Copy(hashBits, hashBuf, 0, hashBuf.Length);
                ulong h = 14695981039346656037UL;
                for (int i = 0; i < hashBuf.Length; i += 8) {
                    h ^= (ulong)(hashBuf[i] & 0xF0);
                    h *= 1099511628211UL;
                    h ^= (ulong)(hashBuf[i + 1] & 0xF0);
                    h *= 1099511628211UL;
                    h ^= (ulong)(hashBuf[i + 2] & 0xF0);
                    h *= 1099511628211UL;
                }
                return h;
            } finally {
                ReleaseDC(IntPtr.Zero, hdcScreen);
            }
        }
    }

    // Waits until UI visibly reacts and stabilizes (typically 22-45ms instead of fixed 140ms)
    public static int WaitForSettle(ulong beforeHash, int maxWaitMs) {
        long t0 = NowMs();
        if (beforeHash == 0) {
            Thread.Sleep(Math.Min(45, maxWaitMs));
            return (int)(NowMs() - t0);
        }
        bool changed = false;
        ulong lastH = beforeHash;
        int stableCount = 0;
        while (!userAborted && (NowMs() - t0) < maxWaitMs) {
            Thread.Sleep(16);
            ulong h = SampleScreenHash();
            if (h == 0) break;
            if (h != beforeHash) changed = true;
            if (changed) {
                if (h == lastH) {
                    stableCount++;
                    if (stableCount >= 1) break;
                } else {
                    stableCount = 0;
                }
            }
            lastH = h;
        }
        return (int)(NowMs() - t0);
    }

    public static string CaptureJson(int maxW, int quality, string format, string monSpec, bool hasRegion, double rx, double ry, double rw, double rh) {
        long capT0 = NowMs();
        string monitorsJson;
        int[] mb = GetMonitorBounds(monSpec, out monitorsJson);
        int capX = mb[0], capY = mb[1], capW = mb[2], capH = mb[3];

        if (hasRegion && rw >= 16 && rh >= 16) {
            int px = ToPhysX(rx, false);
            int py = ToPhysY(ry, false);
            int pw = Math.Max(16, (int)Math.Round(rw * lastScaleX));
            int ph = Math.Max(16, (int)Math.Round(rh * lastScaleY));
            capX = px; capY = py; capW = pw; capH = ph;
        }

        int outW = capW, outH = capH;
        if (maxW > 0 && outW > maxW) {
            outH = Math.Max(1, (int)Math.Round((double)outH * maxW / outW));
            outW = maxW;
        }
        lastOriginX = capX; lastOriginY = capY;
        lastCapW = capW; lastCapH = capH;
        lastOutW = outW; lastOutH = outH;
        lastScaleX = (double)capW / Math.Max(1, outW);
        lastScaleY = (double)capH / Math.Max(1, outH);

        // Fallback hide only if OS lacked WDA_EXCLUDEFROMCAPTURE
        bool tempHid = false;
        if (overlayActive && !overlayExcluded && ovHwnd != IntPtr.Zero) {
            ShowWindow(ovHwnd, 0);
            tempHid = true;
            Thread.Sleep(8);
        }

        lock (capLock) {
            IntPtr hdcScreen = GetDC(IntPtr.Zero);
            IntPtr srcImg = IntPtr.Zero, finalImg = IntPtr.Zero, gfx = IntPtr.Zero, pStream = IntPtr.Zero;
            IntPtr qPtr = IntPtr.Zero, epPtr = IntPtr.Zero;
            try {
                if (hdcScreen == IntPtr.Zero) throw new Exception("GetDC(0) failed");

                // Reuse persistent capture DC & HBITMAP whenever capture dimensions match
                if (cacheCapDc == IntPtr.Zero || cacheCapBmp == IntPtr.Zero || cacheCapW != capW || cacheCapH != capH) {
                    if (cacheCapOld != IntPtr.Zero && cacheCapDc != IntPtr.Zero) { SelectObject(cacheCapDc, cacheCapOld); cacheCapOld = IntPtr.Zero; }
                    if (cacheCapBmp != IntPtr.Zero) { DeleteObject(cacheCapBmp); cacheCapBmp = IntPtr.Zero; }
                    if (cacheCapDc != IntPtr.Zero) { DeleteDC(cacheCapDc); cacheCapDc = IntPtr.Zero; }
                    cacheCapDc = CreateCompatibleDC(hdcScreen);
                    cacheCapBmp = CreateCompatibleBitmap(hdcScreen, capW, capH);
                    cacheCapOld = SelectObject(cacheCapDc, cacheCapBmp);
                    cacheCapW = capW; cacheCapH = capH;
                }

                if (!BitBlt(cacheCapDc, 0, 0, capW, capH, hdcScreen, capX, capY, SRCCOPY_CAPTUREBLT)) {
                    throw new Exception("BitBlt failed (desktop may be locked or UAC secure desktop active)");
                }

                // Draw live mouse cursor onto captured frame so Vision model sees exact pointer
                int curShotX = -1, curShotY = -1;
                var ci = new CURSORINFO { cbSize = Marshal.SizeOf(typeof(CURSORINFO)) };
                if (GetCursorInfo(ref ci)) {
                    curShotX = (int)Math.Round((ci.ptScreenPos.X - capX) / Math.Max(0.001, lastScaleX));
                    curShotY = (int)Math.Round((ci.ptScreenPos.Y - capY) / Math.Max(0.001, lastScaleY));
                    if ((ci.flags & 1) != 0 && ci.hCursor != IntPtr.Zero) {
                        ICONINFO ii;
                        int hx = 0, hy = 0;
                        if (GetIconInfo(ci.hCursor, out ii)) {
                            hx = ii.xHotspot; hy = ii.yHotspot;
                            if (ii.hbmMask != IntPtr.Zero) DeleteObject(ii.hbmMask);
                            if (ii.hbmColor != IntPtr.Zero) DeleteObject(ii.hbmColor);
                        }
                        int drawX = ci.ptScreenPos.X - capX - hx;
                        int drawY = ci.ptScreenPos.Y - capY - hy;
                        if (drawX >= -64 && drawY >= -64 && drawX < capW + 64 && drawY < capH + 64) {
                            DrawIconEx(cacheCapDc, drawX, drawY, ci.hCursor, 0, 0, 0, IntPtr.Zero, 3);
                        }
                    }
                }

                // Deselect briefly while GDI+ snapshots HBITMAP, then re-select for reuse
                SelectObject(cacheCapDc, cacheCapOld);
                int st = GdipCreateBitmapFromHBITMAP(cacheCapBmp, IntPtr.Zero, out srcImg);
                cacheCapOld = SelectObject(cacheCapDc, cacheCapBmp);
                if (st != 0 || srcImg == IntPtr.Zero) throw new Exception("GdipCreateBitmapFromHBITMAP failed: " + st);

                if (outW != capW || outH != capH) {
                    st = GdipCreateBitmapFromScan0(outW, outH, 0, PixelFormat24bppRGB, IntPtr.Zero, out finalImg);
                    if (st != 0 || finalImg == IntPtr.Zero) throw new Exception("GdipCreateBitmapFromScan0 failed: " + st);
                    st = GdipGetImageGraphicsContext(finalImg, out gfx);
                    if (st != 0) throw new Exception("GdipGetImageGraphicsContext failed: " + st);
                    // Bilinear (3) is ~3x faster than HighQualityBicubic (7) with sharp UI legibility
                    GdipSetInterpolationMode(gfx, hasRegion ? 6 : 3);
                    GdipDrawImageRectI(gfx, srcImg, 0, 0, outW, outH);
                } else {
                    finalImg = srcImg;
                }

                int hr = CreateStreamOnHGlobal(IntPtr.Zero, true, out pStream);
                if (hr != 0 || pStream == IntPtr.Zero) throw new Exception("CreateStreamOnHGlobal failed: " + hr);

                bool isPng = format == "png";
                string mime = isPng ? "image/png" : "image/jpeg";
                if (isPng) {
                    Guid clsid = PNG_CLSID;
                    st = GdipSaveImageToStream(finalImg, pStream, ref clsid, IntPtr.Zero);
                    if (st != 0) throw new Exception("GdipSaveImageToStream(PNG) failed: " + st);
                } else {
                    Guid clsid = JPEG_CLSID;
                    uint qVal = (uint)Math.Max(25, Math.Min(95, quality));
                    qPtr = Marshal.AllocHGlobal(4);
                    Marshal.WriteInt32(qPtr, (int)qVal);
                    var ep = new EncoderParameters {
                        Count = 1,
                        Parameter = new EncoderParameter {
                            Guid = ENCODER_QUALITY,
                            NumberOfValues = 1,
                            Type = 4,
                            Value = qPtr
                        }
                    };
                    epPtr = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(EncoderParameters)));
                    Marshal.StructureToPtr(ep, epPtr, false);
                    st = GdipSaveImageToStream(finalImg, pStream, ref clsid, epPtr);
                    if (st != 0) {
                        st = GdipSaveImageToStream(finalImg, pStream, ref clsid, IntPtr.Zero);
                        if (st != 0) throw new Exception("GdipSaveImageToStream(JPEG) failed: " + st);
                    }
                }

                IntPtr hGlobal;
                hr = GetHGlobalFromStream(pStream, out hGlobal);
                if (hr != 0 || hGlobal == IntPtr.Zero) throw new Exception("GetHGlobalFromStream failed: " + hr);
                int byteLen = (int)GlobalSize(hGlobal).ToUInt64();
                byte[] bytes = new byte[byteLen];
                IntPtr pData = GlobalLock(hGlobal);
                try {
                    if (pData == IntPtr.Zero) throw new Exception("GlobalLock failed");
                    Marshal.Copy(pData, bytes, 0, byteLen);
                } finally {
                    GlobalUnlock(hGlobal);
                }

                string b64 = Convert.ToBase64String(bytes);
                string activeWin = GetWindowTitle(GetForegroundWindow());
                long capMs = NowMs() - capT0;
                var sb = new StringBuilder(b64.Length + 540);
                sb.Append("{\"ok\":true,\"width\":").Append(outW)
                  .Append(",\"height\":").Append(outH)
                  .Append(",\"originX\":").Append(capX)
                  .Append(",\"originY\":").Append(capY)
                  .Append(",\"captureWidth\":").Append(capW)
                  .Append(",\"captureHeight\":").Append(capH)
                  .Append(",\"screenWidth\":").Append(mb[2])
                  .Append(",\"screenHeight\":").Append(mb[3])
                  .Append(",\"scaleX\":").Append(lastScaleX.ToString("0.####", System.Globalization.CultureInfo.InvariantCulture))
                  .Append(",\"scaleY\":").Append(lastScaleY.ToString("0.####", System.Globalization.CultureInfo.InvariantCulture))
                  .Append(",\"cursor\":{\"x\":").Append(curShotX).Append(",\"y\":").Append(curShotY).Append("}")
                  .Append(",\"activeWindow\":\"").Append(JsonEsc(activeWin)).Append("\"")
                  .Append(",\"monitors\":").Append(monitorsJson)
                  .Append(",\"captureMs\":").Append(capMs)
                  .Append(",\"mime\":\"").Append(mime).Append("\"")
                  .Append(",\"dataBase64\":\"").Append(b64).Append("\"}");
                return sb.ToString();
            } finally {
                if (epPtr != IntPtr.Zero) Marshal.FreeHGlobal(epPtr);
                if (qPtr != IntPtr.Zero) Marshal.FreeHGlobal(qPtr);
                if (pStream != IntPtr.Zero) Marshal.Release(pStream);
                if (gfx != IntPtr.Zero) GdipDeleteGraphics(gfx);
                if (finalImg != IntPtr.Zero && finalImg != srcImg) GdipDisposeImage(finalImg);
                if (srcImg != IntPtr.Zero) GdipDisposeImage(srcImg);
                if (hdcScreen != IntPtr.Zero) ReleaseDC(IntPtr.Zero, hdcScreen);
                if (tempHid && overlayActive && ovHwnd != IntPtr.Zero) {
                    ShowWindow(ovHwnd, 4);
                }
            }
        }
    }

    public static string ListWindowsJson() {
        IntPtr fg = GetForegroundWindow();
        var sb = new StringBuilder("[");
        int count = 0;
        EnumWindows((hWnd, lParam) => {
            if (hWnd == ovHwnd || !IsWindowVisible(hWnd)) return true;
            string title = GetWindowTitle(hWnd);
            if (string.IsNullOrWhiteSpace(title)) return true;
            RECT r;
            if (!GetWindowRect(hWnd, out r)) return true;
            int w = r.Right - r.Left, h = r.Bottom - r.Top;
            bool iconic = IsIconic(hWnd);
            if (!iconic && (w < 40 || h < 20)) return true;
            if (count > 0) sb.Append(',');
            sb.Append("{\"title\":\"").Append(JsonEsc(title.Length > 120 ? title.Substring(0, 120) : title))
              .Append("\",\"x\":").Append(r.Left)
              .Append(",\"y\":").Append(r.Top)
              .Append(",\"width\":").Append(w)
              .Append(",\"height\":").Append(h)
              .Append(",\"active\":").Append(hWnd == fg ? "true" : "false")
              .Append(",\"minimized\":").Append(iconic ? "true" : "false")
              .Append('}');
            count++;
            return count < 45;
        }, IntPtr.Zero);
        sb.Append(']');
        return "{\"ok\":true,\"windows\":" + sb.ToString() + "}";
    }

    static bool ForceFocus(IntPtr hWnd) {
        if (IsIconic(hWnd)) ShowWindow(hWnd, 9);
        IntPtr fg = GetForegroundWindow();
        uint pid;
        uint fgTid = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, out pid) : 0;
        uint curTid = GetCurrentThreadId();
        uint tgtTid = GetWindowThreadProcessId(hWnd, out pid);
        if (fgTid != 0 && fgTid != curTid) AttachThreadInput(curTid, fgTid, true);
        if (tgtTid != 0 && tgtTid != curTid) AttachThreadInput(curTid, tgtTid, true);
        try {
            BringWindowToTop(hWnd);
            ShowWindow(hWnd, 5);
            return SetForegroundWindow(hWnd);
        } finally {
            if (tgtTid != 0 && tgtTid != curTid) AttachThreadInput(curTid, tgtTid, false);
            if (fgTid != 0 && fgTid != curTid) AttachThreadInput(curTid, fgTid, false);
        }
    }

    public static string FocusWindowJson(string needle, string winOp) {
        IntPtr matched = IntPtr.Zero;
        string matchedTitle = "";
        if (string.IsNullOrWhiteSpace(needle) && !string.IsNullOrWhiteSpace(winOp)) {
            matched = GetForegroundWindow();
            matchedTitle = GetWindowTitle(matched);
        } else {
            EnumWindows((hWnd, lParam) => {
                if (hWnd == ovHwnd || !IsWindowVisible(hWnd)) return true;
                string title = GetWindowTitle(hWnd);
                if (!string.IsNullOrEmpty(title) && title.IndexOf(needle, StringComparison.OrdinalIgnoreCase) >= 0) {
                    matched = hWnd;
                    matchedTitle = title;
                    return false;
                }
                return true;
            }, IntPtr.Zero);
        }
        if (matched == IntPtr.Zero) {
            return "{\"ok\":false,\"focused\":false,\"error\":\"Window not found: " + JsonEsc(needle) + "\"}";
        }
        if (winOp == "maximize") ShowWindow(matched, 3);
        else if (winOp == "minimize") ShowWindow(matched, 6);
        else if (winOp == "restore") ShowWindow(matched, 9);
        else if (winOp == "close") PostMessageW(matched, WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
        else ForceFocus(matched);
        return "{\"ok\":true,\"focused\":true,\"title\":\"" + JsonEsc(matchedTitle) + "\"}";
    }

    public static string ClipboardReadJson() {
        string text = TryReadClipboard() ?? "";
        if (text.Length > 32768) text = text.Substring(0, 32768);
        return "{\"ok\":true,\"text\":\"" + JsonEsc(text) + "\"}";
    }

    public static string ClipboardWriteJson(string text) {
        string val = text ?? "";
        if (!TryWriteClipboard(val)) throw new Exception("Clipboard write failed");
        return "{\"ok\":true,\"length\":" + val.Length + "}";
    }
}
'@

try {
  if (-not ('WebSharpCU' -as [type])) {
    # Cache compiled DLL per source hash & .NET runtime version for ~80ms instant warm startups
    $loadedFromCache = $false
    try {
      $sha = [System.Security.Cryptography.SHA256]::Create()
      $hashKey = $csharp + '|' + [Environment]::Version.ToString() + '|' + $PSVersionTable.PSEdition
      $hb = $sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($hashKey))
      $hex = ([BitConverter]::ToString($hb)).Replace('-', '').Substring(0, 14).ToLowerInvariant()
      $cacheDir = [System.IO.Path]::Combine([System.IO.Path]::GetTempPath(), 'websharp-cu')
      if (-not (Test-Path -LiteralPath $cacheDir)) { New-Item -ItemType Directory -Path $cacheDir -Force | Out-Null }
      $dllPath = [System.IO.Path]::Combine($cacheDir, ('WebSharpCU_' + $hex + '.dll'))
      if (Test-Path -LiteralPath $dllPath) {
        Add-Type -Path $dllPath
        if ('WebSharpCU' -as [type]) { $loadedFromCache = $true }
      } else {
        Add-Type -TypeDefinition $csharp -OutputAssembly $dllPath
        if (-not ('WebSharpCU' -as [type]) -and (Test-Path -LiteralPath $dllPath)) {
          Add-Type -Path $dllPath
        }
        if ('WebSharpCU' -as [type]) { $loadedFromCache = $true }
      }
    } catch {
      $loadedFromCache = $false
    }
    if (-not $loadedFromCache -and -not ('WebSharpCU' -as [type])) {
      Add-Type -TypeDefinition $csharp
    }
  }
  [WebSharpCU]::Init()
} catch {
  $errJson = (@{ ready = $false; fatal = $true; error = ('WebSharpCU init failed: ' + $_.Exception.Message) } | ConvertTo-Json -Compress)
  [Console]::Out.WriteLine('__WEBSHARP_CU__:' + $errJson)
  [Console]::Out.Flush()
  exit 1
}

$script:uiaTried = $false
$script:hasUia = $false

function Read-UiTreeJson($maxNodes) {
  if (-not $script:uiaTried) {
    $script:uiaTried = $true
    try {
      Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes -ErrorAction Stop
      $script:hasUia = $true
    } catch {
      $script:hasUia = $false
    }
  }
  $nodes = New-Object System.Collections.ArrayList
  if (-not $script:hasUia) {
    return '{"ok":true,"nodes":[],"note":"UIAutomation assembly unavailable in this PowerShell host"}'
  }
  try {
    $fg = [WebSharpCU]::GetFgHwnd()
    if ($fg -eq [IntPtr]::Zero) { return '{"ok":true,"nodes":[]}' }
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($fg)
    if ($null -eq $root) { return '{"ok":true,"nodes":[]}' }
    $queue = New-Object System.Collections.Queue
    $queue.Enqueue($root)
    $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
    $ox = [WebSharpCU]::lastOriginX
    $oy = [WebSharpCU]::lastOriginY
    $sx = [Math]::Max(0.01, [WebSharpCU]::lastScaleX)
    $sy = [Math]::Max(0.01, [WebSharpCU]::lastScaleY)
    while ($queue.Count -gt 0 -and $nodes.Count -lt $maxNodes) {
      $el = $queue.Dequeue()
      try {
        $rect = $el.Current.BoundingRectangle
        $nm = [string]$el.Current.Name
        $ct = if ($el.Current.ControlType) { $el.Current.ControlType.ProgrammaticName.Replace('ControlType.', '') } else { '' }
        if (-not $rect.IsEmpty -and $rect.Width -ge 4 -and $rect.Height -ge 4 -and (-not [string]::IsNullOrWhiteSpace($nm) -or $ct -eq 'Edit' -or $ct -eq 'Button' -or $ct -eq 'TabItem' -or $ct -eq 'MenuItem')) {
          $rx = [int][Math]::Round(($rect.X - $ox) / $sx)
          $ry = [int][Math]::Round(($rect.Y - $oy) / $sy)
          $rw = [int][Math]::Round($rect.Width / $sx)
          $rh = [int][Math]::Round($rect.Height / $sy)
          [void]$nodes.Add(@{
            name = if ($nm.Length -gt 80) { $nm.Substring(0, 80) } else { $nm }
            type = $ct
            x = $rx; y = $ry; width = $rw; height = $rh
            cx = [int][Math]::Round($rx + $rw / 2.0)
            cy = [int][Math]::Round($ry + $rh / 2.0)
          })
        }
        $child = $walker.GetFirstChild($el)
        $cnt = 0
        while ($null -ne $child -and $cnt -lt 36 -and $queue.Count -lt ($maxNodes * 2)) {
          $queue.Enqueue($child)
          $child = $walker.GetNextSibling($child)
          $cnt++
        }
      } catch { }
    }
    return (@{ ok = $true; nodes = [object[]]$nodes.ToArray() } | ConvertTo-Json -Compress -Depth 6)
  } catch {
    return ('{"ok":true,"nodes":[],"note":"' + [WebSharpCU]::JsonEsc($_.Exception.Message) + '"}')
  }
}

function Run-SingleActionJson($a) {
  $type = [string]$a.type
  if (-not $type) { $type = [string]$a.action }
  if ($type -eq 'screenshot') {
    $mw = if ($null -ne $a.max_width) { [int]$a.max_width } elseif ($null -ne $a.maxWidth) { [int]$a.maxWidth } else { 1024 }
    $q = if ($null -ne $a.quality) { [int]$a.quality } else { 70 }
    $fmt = if ($a.format) { [string]$a.format } else { 'jpeg' }
    $mon = if ($null -ne $a.monitor) { [string]$a.monitor } else { 'primary' }
    $hasR = $null -ne $a.region
    $rx = if ($hasR) { [double]$a.region.x } else { 0.0 }
    $ry = if ($hasR) { [double]$a.region.y } else { 0.0 }
    $rw = if ($hasR) { [double]$a.region.width } else { 0.0 }
    $rh = if ($hasR) { [double]$a.region.height } else { 0.0 }
    return [WebSharpCU]::CaptureJson($mw, $q, $fmt, $mon, $hasR, $rx, $ry, $rw, $rh)
  } elseif ($type -in @('click','double_click','triple_click','right_click','middle_click','move','mouse_down','mouse_up','down','up','drag','scroll')) {
    $hasXY = ($null -ne $a.x -and $null -ne $a.y)
    $x = if ($null -ne $a.x) { [double]$a.x } else { 0.0 }
    $y = if ($null -ne $a.y) { [double]$a.y } else { 0.0 }
    $phys = [bool]$a.physical
    if ($type -eq 'drag' -and $a.path -and $a.path.Count -ge 2) {
      $coords = New-Object double[] ($a.path.Count * 2)
      for ($i = 0; $i -lt $a.path.Count; $i++) {
        $coords[$i * 2] = [double]$a.path[$i].x
        $coords[$i * 2 + 1] = [double]$a.path[$i].y
      }
      return [WebSharpCU]::DragPath($coords, $phys)
    }
    $ex = if ($null -ne $a.end_x) { [double]$a.end_x } elseif ($null -ne $a.endX) { [double]$a.endX } else { 0.0 }
    $ey = if ($null -ne $a.end_y) { [double]$a.end_y } elseif ($null -ne $a.endY) { [double]$a.endY } else { 0.0 }
    $btn = if ($a.button) { [string]$a.button } else { 'left' }
    $sx = if ($null -ne $a.scroll_x) { [int]$a.scroll_x } else { 0 }
    $sy = if ($null -ne $a.scroll_y) { [int]$a.scroll_y } elseif ($null -ne $a.delta) { [int]$a.delta } else { if ($type -eq 'scroll' -and $sx -eq 0) { -360 } else { 0 } }
    $mods = if ($a.modifiers) { [string[]]@($a.modifiers | ForEach-Object { [string]$_ }) } else { $null }
    return [WebSharpCU]::Mouse($type, $btn, $x, $y, $hasXY, $phys, $ex, $ey, $sx, $sy, $mods)
  } elseif ($type -eq 'type') {
    $txt = [string]$a.text
    [WebSharpCU]::TypeUnicode($txt, [bool]$a.press_enter)
    return ('{"ok":true,"action":"type","length":' + $txt.Length + '}')
  } elseif ($type -eq 'keypress' -or $type -eq 'key' -or $type -eq 'hotkey') {
    $ks = if ($a.keys -and $a.keys.Count -gt 0) { [string[]]@($a.keys | ForEach-Object { [string]$_ }) } elseif ($a.key) { [string[]]@([string]$a.key) } else { [string[]]@() }
    [WebSharpCU]::PressKeys($ks)
    $kParts = New-Object System.Collections.ArrayList
    foreach ($k in $ks) { [void]$kParts.Add('"' + [WebSharpCU]::JsonEsc($k) + '"') }
    return ('{"ok":true,"action":"keypress","keys":[' + ($kParts -join ',') + ']}')
  } elseif ($type -eq 'wait') {
    $ms = if ($null -ne $a.ms) { [Math]::Max(20, [Math]::Min(10000, [int]$a.ms)) } else { 500 }
    $left = $ms
    while ($left -gt 0 -and -not [WebSharpCU]::IsAborted()) {
      $step = [Math]::Min(25, $left)
      [System.Threading.Thread]::Sleep($step)
      $left -= $step
    }
    return ('{"ok":true,"action":"wait","ms":' + $ms + '}')
  } elseif ($type -eq 'list_windows') {
    return [WebSharpCU]::ListWindowsJson()
  } elseif ($type -eq 'focus_window' -or $type -eq 'window_action') {
    $wop = if ($a.window_op) { [string]$a.window_op } else { '' }
    return [WebSharpCU]::FocusWindowJson([string]$a.title, $wop)
  } elseif ($type -eq 'ui_tree') {
    $mn = if ($null -ne $a.max_nodes) { [int]$a.max_nodes } elseif ($null -ne $a.maxNodes) { [int]$a.maxNodes } else { 80 }
    return (Read-UiTreeJson $mn)
  } elseif ($type -eq 'clipboard_read') {
    return [WebSharpCU]::ClipboardReadJson()
  } elseif ($type -eq 'clipboard_write') {
    return [WebSharpCU]::ClipboardWriteJson([string]$a.text)
  } else {
    return ('{"ok":false,"error":"Unknown computer action: ' + [WebSharpCU]::JsonEsc($type) + '"}')
  }
}

Emit-RawJson ('{"ready":true,"platform":"windows","psEdition":"' + [WebSharpCU]::JsonEsc([string]$PSVersionTable.PSEdition) + '","screenWidth":' + [WebSharpCU]::lastCapW + ',"screenHeight":' + [WebSharpCU]::lastCapH + '}')

while ($null -ne ($line = [Console]::In.ReadLine())) {
  $line = $line.Trim()
  if (-not $line) { continue }
  if ($line.StartsWith('__WEBSHARP_CU_BOOT__:')) {
    Emit-RawJson ('{"ready":true,"platform":"windows","reused":true,"screenWidth":' + [WebSharpCU]::lastCapW + ',"screenHeight":' + [WebSharpCU]::lastCapH + '}')
    continue
  }
  $reqId = ''
  try {
    $req = $line | ConvertFrom-Json
    if ($null -ne $req.id) { $reqId = [string]$req.id }
    $idEsc = [WebSharpCU]::JsonEsc($reqId)
    $op = [string]$req.op
    if ($op -eq 'ping') {
      Emit-RawJson ('{"id":"' + $idEsc + '","ok":true,"screenWidth":' + [WebSharpCU]::lastCapW + ',"screenHeight":' + [WebSharpCU]::lastCapH + '}')
    } elseif ($op -eq 'overlay_show') {
      $mt = if ($req.main_text) { [string]$req.main_text } else { '' }
      $eh = if ($req.esc_hint) { [string]$req.esc_hint } else { '' }
      $at = if ($null -ne $req.action_tag) { [string]$req.action_tag } else { '' }
      [WebSharpCU]::SetOverlay($true, $mt, $eh, $at)
      Emit-RawJson ('{"id":"' + $idEsc + '","ok":true,"overlay":true}')
    } elseif ($op -eq 'overlay_status') {
      $mt = if ($req.main_text) { [string]$req.main_text } else { '' }
      $eh = if ($req.esc_hint) { [string]$req.esc_hint } else { '' }
      $at = if ($null -ne $req.action_tag) { [string]$req.action_tag } else { '' }
      [WebSharpCU]::SetOverlayStatus($mt, $eh, $at)
      Emit-RawJson ('{"id":"' + $idEsc + '","ok":true,"overlay":true}')
    } elseif ($op -eq 'overlay_hide') {
      [WebSharpCU]::SetOverlay($false, '', '', '')
      Emit-RawJson ('{"id":"' + $idEsc + '","ok":true,"overlay":false}')
    } elseif ($op -eq 'batch') {
      $tStart = [WebSharpCU]::NowMs()
      if ([WebSharpCU]::IsAborted()) {
        Emit-RawJson ('{"id":"' + $idEsc + '","ok":false,"aborted":true,"error":"Cancelled by user (Esc)"}')
        continue
      }
      if ($req.action_tag) {
        [WebSharpCU]::SetOverlayActionTag([string]$req.action_tag)
      }
      $needAuto = ($req.auto_screenshot -eq $true)
      $preHash = [uint64]0
      if ($needAuto) { $preHash = [WebSharpCU]::SampleScreenHash() }
      $resParts = New-Object System.Collections.ArrayList
      $actList = if ($req.actions) { @($req.actions) } else { @() }
      $actCount = $actList.Count
      $idx = 0
      foreach ($act in $actList) {
        if ([WebSharpCU]::IsAborted()) { break }
        $rJson = Run-SingleActionJson $act
        [void]$resParts.Add($rJson)
        if ($rJson.Contains('"ok":false')) { break }
        $idx++
        if ($idx -lt $actCount -and $act.type -ne 'wait' -and $act.type -ne 'screenshot' -and $act.type -ne 'move' -and $act.type -ne 'scroll') {
          [System.Threading.Thread]::Sleep(10)
        }
      }
      $execMs = [WebSharpCU]::NowMs() - $tStart
      if ([WebSharpCU]::IsAborted()) {
        Emit-RawJson ('{"id":"' + $idEsc + '","ok":false,"aborted":true,"error":"Cancelled by user (Esc)"}')
        continue
      }
      $settleMs = 0
      $captureMs = 0
      $shotJson = 'null'
      if ($needAuto) {
        $settleMs = [WebSharpCU]::WaitForSettle($preHash, 110)
        if (-not [WebSharpCU]::IsAborted()) {
          $c0 = [WebSharpCU]::NowMs()
          $mw = if ($null -ne $req.max_width) { [int]$req.max_width } else { 1024 }
          $q = if ($null -ne $req.quality) { [int]$req.quality } else { 70 }
          $mon = if ($null -ne $req.monitor) { [string]$req.monitor } else { 'primary' }
          $shotJson = [WebSharpCU]::CaptureJson($mw, $q, 'jpeg', $mon, $false, 0.0, 0.0, 0.0, 0.0)
          $captureMs = [WebSharpCU]::NowMs() - $c0
        }
      }
      $totalMs = [WebSharpCU]::NowMs() - $tStart
      Emit-RawJson ('{"id":"' + $idEsc + '","ok":true,"results":[' + ($resParts -join ',') + '],"screenshot":' + $shotJson + ',"timing":{"execMs":' + $execMs + ',"settleMs":' + $settleMs + ',"captureMs":' + $captureMs + ',"totalMs":' + $totalMs + '}}')
    } elseif ($op -eq 'screenshot') {
      $req | Add-Member -NotePropertyName type -NotePropertyValue 'screenshot' -Force
      $rJson = Run-SingleActionJson $req
      Emit-RawJson ($rJson.Insert(1, '"id":"' + $idEsc + '",'))
    } elseif ($op -eq 'mouse') {
      $actType = if ($req.action) { [string]$req.action } else { 'click' }
      $req | Add-Member -NotePropertyName type -NotePropertyValue $actType -Force
      $rJson = Run-SingleActionJson $req
      Emit-RawJson ($rJson.Insert(1, '"id":"' + $idEsc + '",'))
    } elseif ($op -eq 'keyboard') {
      $actType = if ($req.action) { [string]$req.action } else { 'type' }
      $req | Add-Member -NotePropertyName type -NotePropertyValue $actType -Force
      $rJson = Run-SingleActionJson $req
      Emit-RawJson ($rJson.Insert(1, '"id":"' + $idEsc + '",'))
    } elseif ($op -eq 'windows') {
      $actType = if ($req.action -eq 'focus') { 'focus_window' } else { 'list_windows' }
      $req | Add-Member -NotePropertyName type -NotePropertyValue $actType -Force
      $rJson = Run-SingleActionJson $req
      Emit-RawJson ($rJson.Insert(1, '"id":"' + $idEsc + '",'))
    } elseif ($op -eq 'ui_tree') {
      $req | Add-Member -NotePropertyName type -NotePropertyValue 'ui_tree' -Force
      $rJson = Run-SingleActionJson $req
      Emit-RawJson ($rJson.Insert(1, '"id":"' + $idEsc + '",'))
    } else {
      $req | Add-Member -NotePropertyName type -NotePropertyValue $op -Force
      $rJson = Run-SingleActionJson $req
      Emit-RawJson ($rJson.Insert(1, '"id":"' + $idEsc + '",'))
    }
  } catch {
    Emit-RawJson ('{"id":"' + [WebSharpCU]::JsonEsc($reqId) + '","ok":false,"error":"' + [WebSharpCU]::JsonEsc($_.Exception.Message) + '"}')
  }
}
[WebSharpCU]::SetOverlay($false, '', '', '')
`;

/**
 * Embedded POSIX (macOS / Linux) resident Python3 JSON-lines worker.
 * Zero extra dependencies: parses real JPEG/PNG dimensions, supports batched actions,
 * adaptive settle timing, overlay lifecycle events, hotkeys, clipboard, and window management.
 */
export const UNIX_RESIDENT_PY_SCRIPT = String.raw`
import base64, json, os, platform, shutil, struct, subprocess, sys, tempfile, time

OS_NAME = platform.system().lower()
STATE = {"originX": 0, "originY": 0, "capW": 1024, "capH": 576, "outW": 1024, "outH": 576, "scaleX": 1.0, "scaleY": 1.0}

def emit(obj):
    sys.stdout.write("__WEBSHARP_CU__:" + json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()

def img_dims(raw):
    if raw[:8] == b"\x89PNG\r\n\x1a\n" and len(raw) >= 24:
        w, h = struct.unpack(">II", raw[16:24])
        return w, h
    i = 2
    while i + 9 < len(raw):
        if raw[i] != 0xFF:
            break
        marker = raw[i + 1]
        if marker in (0xC0, 0xC1, 0xC2):
            h, w = struct.unpack(">HH", raw[i + 5:i + 9])
            return w, h
        seg_len = struct.unpack(">H", raw[i + 2:i + 4])[0]
        if seg_len < 2:
            break
        i += 2 + seg_len
    return 1024, 576

def to_phys(x, y, physical=False):
    if physical:
        return int(round(x)), int(round(y))
    return int(round(STATE["originX"] + x * STATE["scaleX"])), int(round(STATE["originY"] + y * STATE["scaleY"]))

def capture(max_w=1024, quality=70, fmt="jpeg", region=None):
    t0 = time.monotonic()
    ext = ".png" if fmt == "png" else ".jpg"
    mime = "image/png" if fmt == "png" else "image/jpeg"
    fd, path = tempfile.mkstemp(suffix=ext)
    os.close(fd)
    try:
        ox, oy = 0, 0
        if OS_NAME == "darwin":
            args = ["screencapture", "-x", "-C", "-t", "png" if fmt == "png" else "jpg"]
            if region and region.get("width", 0) >= 16 and region.get("height", 0) >= 16:
                rx, ry = to_phys(float(region["x"]), float(region["y"]))
                rw = max(16, int(round(float(region["width"]) * STATE["scaleX"])))
                rh = max(16, int(round(float(region["height"]) * STATE["scaleY"])))
                ox, oy = rx, ry
                args += ["-R", f"{rx},{ry},{rw},{rh}"]
            args.append(path)
            subprocess.run(args, check=True)
            with open(path, "rb") as f:
                raw0 = f.read()
            cap_w, cap_h = img_dims(raw0)
            if max_w > 0 and cap_w > max_w:
                subprocess.run(["sips", "-Z", str(max_w), path], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        else:
            if shutil.which("scrot"):
                subprocess.run(["scrot", "-p", "-o", "-q", str(quality), path], check=True)
            elif shutil.which("grim"):
                subprocess.run(["grim", "-t", "png" if fmt == "png" else "jpeg", "-q", str(quality), path], check=True)
            else:
                raise RuntimeError("No screenshot tool found (install scrot or grim)")
            with open(path, "rb") as f:
                raw0 = f.read()
            cap_w, cap_h = img_dims(raw0)
        with open(path, "rb") as f:
            raw = f.read()
        out_w, out_h = img_dims(raw)
        sx = cap_w / max(1, out_w)
        sy = cap_h / max(1, out_h)
        STATE.update({"originX": ox, "originY": oy, "capW": cap_w, "capH": cap_h, "outW": out_w, "outH": out_h, "scaleX": sx, "scaleY": sy})
        cap_ms = int(round((time.monotonic() - t0) * 1000))
        return {
            "ok": True, "width": out_w, "height": out_h,
            "originX": ox, "originY": oy, "captureWidth": cap_w, "captureHeight": cap_h,
            "screenWidth": cap_w, "screenHeight": cap_h,
            "scaleX": round(sx, 4), "scaleY": round(sy, 4),
            "captureMs": cap_ms,
            "mime": mime, "dataBase64": base64.b64encode(raw).decode("ascii")
        }
    finally:
        if os.path.exists(path):
            os.unlink(path)

def run_action(a):
    act = a.get("type") or a.get("action") or ""
    if act == "screenshot":
        mw = int(a.get("max_width", a.get("maxWidth", 1024)))
        q = int(a.get("quality", 70))
        fmt = str(a.get("format", "jpeg"))
        return capture(mw, q, fmt, a.get("region"))
    if act in ("click", "double_click", "triple_click", "right_click", "middle_click", "move", "mouse_down", "mouse_up", "down", "up", "drag", "scroll"):
        px, py = to_phys(float(a.get("x", 0)), float(a.get("y", 0)), bool(a.get("physical", False)))
        if OS_NAME == "darwin" and shutil.which("cliclick"):
            if act == "drag":
                ex, ey = to_phys(float(a.get("end_x", a.get("endX", 0))), float(a.get("end_y", a.get("endY", 0))), bool(a.get("physical", False)))
                subprocess.run(["cliclick", f"dd:{px},{py}", f"du:{ex},{ey}"], check=True)
            else:
                btn = a.get("button", "left")
                cmd = {"move": f"m:{px},{py}", "click": f"rc:{px},{py}" if btn == "right" else f"c:{px},{py}", "double_click": f"dc:{px},{py}", "triple_click": f"tc:{px},{py}", "right_click": f"rc:{px},{py}", "mouse_down": f"dd:{px},{py}", "mouse_up": f"du:{px},{py}"}.get(act, f"c:{px},{py}")
                subprocess.run(["cliclick", cmd], check=True)
        elif shutil.which("xdotool"):
            if a.get("x") is not None and a.get("y") is not None:
                subprocess.run(["xdotool", "mousemove", str(px), str(py)], check=True)
            btn_num = "3" if (act == "right_click" or a.get("button") == "right") else ("2" if (act == "middle_click" or a.get("button") == "middle") else "1")
            if act in ("click", "right_click", "middle_click"):
                subprocess.run(["xdotool", "click", btn_num], check=True)
            elif act == "double_click":
                subprocess.run(["xdotool", "click", "--repeat", "2", btn_num], check=True)
            elif act == "triple_click":
                subprocess.run(["xdotool", "click", "--repeat", "3", btn_num], check=True)
            elif act in ("mouse_down", "down"):
                subprocess.run(["xdotool", "mousedown", btn_num], check=True)
            elif act in ("mouse_up", "up"):
                subprocess.run(["xdotool", "mouseup", btn_num], check=True)
            elif act == "drag":
                ex, ey = to_phys(float(a.get("end_x", a.get("endX", 0))), float(a.get("end_y", a.get("endY", 0))), bool(a.get("physical", False)))
                subprocess.run(["xdotool", "mousedown", "1", "mousemove", "--sync", str(ex), str(ey), "mouseup", "1"], check=True)
            elif act == "scroll":
                sy = int(a.get("scroll_y", a.get("delta", -360)))
                sx = int(a.get("scroll_x", 0))
                if sy != 0:
                    subprocess.run(["xdotool", "click", "--repeat", str(max(1, abs(sy) // 120)), "4" if sy > 0 else "5"], check=True)
                if sx != 0:
                    subprocess.run(["xdotool", "click", "--repeat", str(max(1, abs(sx) // 120)), "7" if sx > 0 else "6"], check=True)
        else:
            raise RuntimeError("Install xdotool (Linux) or cliclick (macOS) for pointer control")
        return {"ok": True, "action": act, "x": px, "y": py}
    if act == "type":
        txt = str(a.get("text", ""))
        if OS_NAME == "darwin":
            esc = txt.replace("\\", "\\\\").replace('"', '\\"')
            subprocess.run(["osascript", "-e", f'tell application "System Events" to keystroke "{esc}"'], check=True)
            if a.get("press_enter"):
                subprocess.run(["osascript", "-e", 'tell application "System Events" to key code 36'], check=True)
        elif shutil.which("xdotool"):
            subprocess.run(["xdotool", "type", "--clearmodifiers", "--delay", "2", txt], check=True)
            if a.get("press_enter"):
                subprocess.run(["xdotool", "key", "Return"], check=True)
        else:
            raise RuntimeError("Install xdotool (Linux) for keyboard input")
        return {"ok": True, "action": "type", "length": len(txt)}
    if act in ("keypress", "key", "hotkey"):
        keys = [str(k) for k in (a.get("keys") or ([a.get("key")] if a.get("key") else []))]
        if OS_NAME == "darwin":
            mods = []
            main_k = ""
            for k in keys:
                kl = k.lower()
                if kl in ("cmd", "command", "meta", "super"): mods.append("command down")
                elif kl in ("ctrl", "control"): mods.append("control down")
                elif kl in ("alt", "option"): mods.append("option down")
                elif kl == "shift": mods.append("shift down")
                else: main_k = k
            code_map = {"enter": 36, "return": 36, "tab": 48, "space": 49, "backspace": 51, "escape": 53, "esc": 53, "left": 123, "right": 124, "down": 125, "up": 126}
            using = f" using {{{', '.join(mods)}}}" if mods else ""
            if main_k.lower() in code_map:
                subprocess.run(["osascript", "-e", f'tell application "System Events" to key code {code_map[main_k.lower()]}{using}'], check=True)
            elif main_k:
                subprocess.run(["osascript", "-e", f'tell application "System Events" to keystroke "{main_k}"{using}'], check=True)
        elif shutil.which("xdotool"):
            xmap = {"enter": "Return", "return": "Return", "esc": "Escape", "escape": "Escape", "tab": "Tab", "backspace": "BackSpace", "delete": "Delete", "space": "space", "ctrl": "ctrl", "alt": "alt", "shift": "shift", "meta": "super", "win": "super", "up": "Up", "down": "Down", "left": "Left", "right": "Right"}
            combo = "+".join(xmap.get(k.lower(), k) for k in keys)
            subprocess.run(["xdotool", "key", combo], check=True)
        else:
            raise RuntimeError("Install xdotool (Linux) for keyboard input")
        return {"ok": True, "action": "keypress", "keys": keys}
    if act == "wait":
        ms = max(20, min(10000, int(a.get("ms", 500))))
        time.sleep(ms / 1000.0)
        return {"ok": True, "action": "wait", "ms": ms}
    if act == "list_windows":
        if shutil.which("wmctrl"):
            out = subprocess.check_output(["wmctrl", "-lG"], text=True, errors="ignore")
            wins = []
            for ln in out.splitlines()[:35]:
                parts = ln.split(None, 7)
                if len(parts) >= 8:
                    wins.append({"title": parts[7], "x": int(parts[2]), "y": int(parts[3]), "width": int(parts[4]), "height": int(parts[5])})
            return {"ok": True, "windows": wins}
        return {"ok": True, "windows": []}
    if act in ("focus_window", "window_action"):
        if shutil.which("wmctrl"):
            r = subprocess.run(["wmctrl", "-a", str(a.get("title", ""))])
            return {"ok": r.returncode == 0, "focused": r.returncode == 0}
        return {"ok": False, "error": "wmctrl not installed"}
    if act == "clipboard_read":
        for cmd in (["pbpaste"] if OS_NAME == "darwin" else [["xclip", "-o", "-selection", "clipboard"], ["xsel", "-ob"], ["wl-paste"]]):
            if shutil.which(cmd[0]):
                out = subprocess.check_output(cmd, text=True, errors="ignore")
                return {"ok": True, "text": out[:32768]}
        return {"ok": True, "text": ""}
    if act == "clipboard_write":
        txt = str(a.get("text", ""))
        for cmd in (["pbcopy"] if OS_NAME == "darwin" else [["xclip", "-selection", "clipboard"], ["xsel", "-ib"], ["wl-copy"]]):
            if shutil.which(cmd[0]):
                subprocess.run(cmd, input=txt, text=True, check=True)
                return {"ok": True, "length": len(txt)}
        raise RuntimeError("No clipboard CLI available (pbcopy / xclip / wl-copy)")
    if act == "ui_tree":
        return {"ok": True, "nodes": []}
    return {"ok": False, "error": "Unknown computer action: " + act}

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
        op = req.get("op", "")
        if op == "ping":
            res = {"ok": True, "platform": OS_NAME}
        elif op in ("overlay_show", "overlay_status"):
            res = {"ok": True, "overlay": True}
        elif op == "overlay_hide":
            res = {"ok": True, "overlay": False}
        elif op == "batch":
            t0 = time.monotonic()
            results = []
            acts = req.get("actions", [])
            for idx, act in enumerate(acts):
                r = run_action(act)
                results.append(r)
                if r.get("ok") is False:
                    break
                if idx + 1 < len(acts) and act.get("type") not in ("wait", "screenshot", "move", "scroll"):
                    time.sleep(0.012)
            exec_ms = int(round((time.monotonic() - t0) * 1000))
            settle_ms = 0
            cap_ms = 0
            shot = None
            if req.get("auto_screenshot"):
                s0 = time.monotonic()
                time.sleep(0.055)
                settle_ms = int(round((time.monotonic() - s0) * 1000))
                c0 = time.monotonic()
                shot = capture(int(req.get("max_width", 1024)), int(req.get("quality", 70)))
                cap_ms = int(round((time.monotonic() - c0) * 1000))
            total_ms = int(round((time.monotonic() - t0) * 1000))
            res = {"ok": True, "results": results, "screenshot": shot, "timing": {"execMs": exec_ms, "settleMs": settle_ms, "captureMs": cap_ms, "totalMs": total_ms}}
        elif op == "windows":
            req["type"] = "focus_window" if req.get("action") == "focus" else "list_windows"
            res = run_action(req)
        elif op in ("mouse", "keyboard"):
            req["type"] = req.get("action", "click" if op == "mouse" else "type")
            res = run_action(req)
        else:
            req["type"] = op
            res = run_action(req)
        res["id"] = req_id
        emit(res)
    except Exception as ex:
        emit({"id": req_id, "ok": False, "error": str(ex)})
`;

/**
 * Unified Web# `computer` tool definition.
 * Supports single action OR batched `actions[]` sequence with adaptive post-action
 * verification screenshot, region crop zoom, multi-monitor, hotkeys, clipboard,
 * window management, and UIAutomation accessibility tree inspection.
 */
export const computerUseTools = [
  {
    type: "function" as const,
    function: {
      name: "computer",
      description:
        "Web# native desktop Computer Use controller (resident in-memory engine with full-screen takeover overlay and global Esc cancel). Execute one action or a batched sequence of `actions[]` (click, double_click, triple_click, right_click, middle_click, move, drag, scroll, type, keypress, wait, screenshot, list_windows, focus_window, window_action, ui_tree, clipboard_read, clipboard_write). Batch deterministic multi-step sub-flows into one call to minimize round-trips. Mutating actions automatically capture and return an updated desktop screenshot unless `auto_screenshot: false`.",
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: [
              "screenshot",
              "click",
              "double_click",
              "triple_click",
              "right_click",
              "middle_click",
              "move",
              "mouse_down",
              "mouse_up",
              "drag",
              "scroll",
              "type",
              "keypress",
              "wait",
              "list_windows",
              "focus_window",
              "window_action",
              "ui_tree",
              "clipboard_read",
              "clipboard_write",
            ],
            description:
              "Single action shorthand (omit when using batched `actions` array).",
          },
          actions: {
            type: "array",
            description:
              "Batched sequence of actions to run smoothly in one turn (e.g. focus_window -> click input -> keypress ['ctrl','a'] -> type text -> keypress ['Enter'] -> wait 400). Automatically returns a verification screenshot afterward.",
            items: {
              type: "object",
              properties: {
                type: {
                  type: "string",
                  enum: [
                    "screenshot",
                    "click",
                    "double_click",
                    "triple_click",
                    "right_click",
                    "middle_click",
                    "move",
                    "mouse_down",
                    "mouse_up",
                    "drag",
                    "scroll",
                    "type",
                    "keypress",
                    "wait",
                    "list_windows",
                    "focus_window",
                    "window_action",
                    "ui_tree",
                    "clipboard_read",
                    "clipboard_write",
                  ],
                },
                x: { type: "number" },
                y: { type: "number" },
                end_x: { type: "number" },
                end_y: { type: "number" },
                path: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: { x: { type: "number" }, y: { type: "number" } },
                    required: ["x", "y"],
                  },
                },
                button: { type: "string", enum: ["left", "right", "middle"] },
                modifiers: { type: "array", items: { type: "string" } },
                scroll_x: { type: "integer" },
                scroll_y: { type: "integer" },
                text: { type: "string" },
                press_enter: { type: "boolean" },
                key: { type: "string" },
                keys: { type: "array", items: { type: "string" } },
                ms: { type: "integer" },
                title: { type: "string" },
                window_op: {
                  type: "string",
                  enum: ["maximize", "minimize", "restore", "close"],
                },
                max_nodes: { type: "integer" },
                region: {
                  type: "object",
                  properties: {
                    x: { type: "number" },
                    y: { type: "number" },
                    width: { type: "number" },
                    height: { type: "number" },
                  },
                },
              },
              required: ["type"],
            },
          },
          x: { type: "number", description: "X coordinate in screenshot space" },
          y: { type: "number", description: "Y coordinate in screenshot space" },
          end_x: { type: "number", description: "Target X for drag" },
          end_y: { type: "number", description: "Target Y for drag" },
          path: {
            type: "array",
            description: "Multi-point drag path in screenshot space",
            items: {
              type: "object",
              properties: { x: { type: "number" }, y: { type: "number" } },
              required: ["x", "y"],
            },
          },
          button: { type: "string", enum: ["left", "right", "middle"] },
          modifiers: {
            type: "array",
            items: { type: "string" },
            description: "Optional held modifiers e.g. ['ctrl'] or ['shift']",
          },
          scroll_x: {
            type: "integer",
            description: "Horizontal scroll delta (positive right, negative left)",
          },
          scroll_y: {
            type: "integer",
            description: "Vertical scroll delta (negative scrolls down, e.g. -360)",
          },
          text: {
            type: "string",
            description: "Unicode text for type or clipboard_write",
          },
          press_enter: {
            type: "boolean",
            description: "Press Enter right after typing text",
          },
          key: { type: "string", description: "Single key name e.g. 'Enter', 'Escape'" },
          keys: {
            type: "array",
            items: { type: "string" },
            description: "Key or hotkey chord e.g. ['ctrl', 'l'] or ['Alt', 'Tab']",
          },
          ms: {
            type: "integer",
            description: "Wait duration in milliseconds (20-10000, default 500)",
          },
          title: {
            type: "string",
            description: "Window title substring for focus_window / window_action",
          },
          window_op: {
            type: "string",
            enum: ["maximize", "minimize", "restore", "close"],
          },
          max_nodes: {
            type: "integer",
            description: "Max UIAutomation elements for ui_tree (default 80)",
          },
          max_width: {
            type: "integer",
            description: "Max screenshot width in pixels (default 1024; use 1280 or region PNG for tiny text)",
          },
          quality: {
            type: "integer",
            description: "JPEG quality 25-95 (default 70)",
          },
          format: {
            type: "string",
            enum: ["jpeg", "png"],
            description: "Image format (default jpeg; use png for tiny zoomed text)",
          },
          monitor: {
            description: "Target monitor: 'primary' (default), 0/1/..., or 'all'",
          },
          region: {
            type: "object",
            description:
              "Optional crop rectangle {x, y, width, height} in current screenshot space to zoom in 1:1 on small UI elements.",
            properties: {
              x: { type: "number" },
              y: { type: "number" },
              width: { type: "number" },
              height: { type: "number" },
            },
          },
          auto_screenshot: {
            type: "boolean",
            description:
              "Automatically capture an updated screenshot after mutating actions (default true).",
          },
        },
        additionalProperties: false,
      },
    },
  },
];

export function isComputerUseTool(name: string): boolean {
  return name === "computer" || name.startsWith("computer_");
}

const READONLY_CU_ACTIONS = new Set([
  "screenshot",
  "list_windows",
  "ui_tree",
  "wait",
  "clipboard_read",
]);

export function isReadOnlyComputerAction(
  toolName: string,
  args: Record<string, unknown>,
): boolean {
  if (toolName === "computer_screenshot" || toolName === "computer_ui_tree") {
    return true;
  }
  if (toolName === "computer_windows") {
    return String(args.action || "list") === "list";
  }
  if (toolName === "computer") {
    if (Array.isArray(args.actions) && args.actions.length > 0) {
      return args.actions.every((a: any) =>
        READONLY_CU_ACTIONS.has(String(a?.type || "")),
      );
    }
    return READONLY_CU_ACTIONS.has(String(args.action || "screenshot"));
  }
  return false;
}

export function isDangerousComputerAction(
  toolName: string,
  args: Record<string, unknown>,
): boolean {
  const checkKeys = (keys: unknown): boolean => {
    if (!Array.isArray(keys)) return false;
    const norm = keys.map((k) => String(k).trim().toLowerCase());
    const has = (x: string) => norm.includes(x);
    if (has("alt") && has("f4")) return true;
    if ((has("ctrl") || has("control")) && has("alt") && (has("del") || has("delete")))
      return true;
    if ((has("win") || has("meta") || has("super")) && has("r")) return true;
    return false;
  };
  if (toolName === "computer_keyboard") {
    return checkKeys(args.keys);
  }
  if (toolName === "computer") {
    if (args.action === "window_action" && args.window_op === "close") return true;
    if (checkKeys(args.keys)) return true;
    if (Array.isArray(args.actions)) {
      for (const a of args.actions as any[]) {
        if (a?.type === "window_action" && a?.window_op === "close") return true;
        if (checkKeys(a?.keys)) return true;
      }
    }
  }
  return false;
}

/** Normalize both unified `computer` calls and legacy `computer_*` tool calls into an action list. */
export function normalizeComputerActions(
  toolName: string,
  args: Record<string, unknown>,
): {
  actions: CuActionSpec[];
  autoScreenshot: boolean;
  maxWidth: number;
  quality: number;
  monitor: number | "primary" | "all";
} {
  const maxWidth = Number(args.max_width ?? args.maxWidth ?? 1024) || 1024;
  const quality = Number(args.quality ?? 70) || 70;
  const monitor =
    args.monitor === "all" || typeof args.monitor === "number"
      ? (args.monitor as number | "all")
      : "primary";

  if (toolName === "computer_screenshot") {
    return {
      actions: [
        {
          type: "screenshot",
          max_width: maxWidth,
          quality,
          format: args.format === "png" ? "png" : "jpeg",
          monitor,
          region: args.region as CuActionSpec["region"],
        },
      ],
      autoScreenshot: false,
      maxWidth,
      quality,
      monitor,
    };
  }
  if (toolName === "computer_mouse") {
    const act = String(args.action || "click") as CuActionSpec["type"];
    return {
      actions: [
        {
          type: act,
          x: args.x !== undefined ? Number(args.x) : undefined,
          y: args.y !== undefined ? Number(args.y) : undefined,
          end_x: args.endX !== undefined ? Number(args.endX) : undefined,
          end_y: args.endY !== undefined ? Number(args.endY) : undefined,
          scroll_y: args.delta !== undefined ? Number(args.delta) : undefined,
        },
      ],
      autoScreenshot: true,
      maxWidth,
      quality,
      monitor,
    };
  }
  if (toolName === "computer_keyboard") {
    const act = String(args.action || "type");
    return {
      actions: [
        act === "type"
          ? { type: "type", text: String(args.text || "") }
          : {
              type: "keypress",
              key: args.key ? String(args.key) : undefined,
              keys: Array.isArray(args.keys)
                ? args.keys.map((k) => String(k))
                : undefined,
            },
      ],
      autoScreenshot: true,
      maxWidth,
      quality,
      monitor,
    };
  }
  if (toolName === "computer_windows") {
    const isFocus = String(args.action || "list") === "focus";
    return {
      actions: [
        isFocus
          ? { type: "focus_window", title: String(args.title || "") }
          : { type: "list_windows" },
      ],
      autoScreenshot: isFocus,
      maxWidth,
      quality,
      monitor,
    };
  }
  if (toolName === "computer_ui_tree") {
    return {
      actions: [
        {
          type: "ui_tree",
          max_nodes: Number(args.maxNodes ?? args.max_nodes ?? 80) || 80,
        },
      ],
      autoScreenshot: false,
      maxWidth,
      quality,
      monitor,
    };
  }

  // Unified `computer` tool
  const rawActions: CuActionSpec[] =
    Array.isArray(args.actions) && args.actions.length > 0
      ? (args.actions as CuActionSpec[])
      : [
          {
            type: (String(args.action || "screenshot") as CuActionSpec["type"]),
            x: args.x !== undefined ? Number(args.x) : undefined,
            y: args.y !== undefined ? Number(args.y) : undefined,
            end_x:
              args.end_x !== undefined
                ? Number(args.end_x)
                : args.endX !== undefined
                  ? Number(args.endX)
                  : undefined,
            end_y:
              args.end_y !== undefined
                ? Number(args.end_y)
                : args.endY !== undefined
                  ? Number(args.endY)
                  : undefined,
            path: Array.isArray(args.path)
              ? (args.path as { x: number; y: number }[])
              : undefined,
            button: args.button as CuActionSpec["button"],
            modifiers: Array.isArray(args.modifiers)
              ? args.modifiers.map((m) => String(m))
              : undefined,
            scroll_x:
              args.scroll_x !== undefined ? Number(args.scroll_x) : undefined,
            scroll_y:
              args.scroll_y !== undefined
                ? Number(args.scroll_y)
                : args.delta !== undefined
                  ? Number(args.delta)
                  : undefined,
            text: args.text !== undefined ? String(args.text) : undefined,
            press_enter: Boolean(args.press_enter),
            key: args.key !== undefined ? String(args.key) : undefined,
            keys: Array.isArray(args.keys)
              ? args.keys.map((k) => String(k))
              : undefined,
            ms: args.ms !== undefined ? Number(args.ms) : undefined,
            title: args.title !== undefined ? String(args.title) : undefined,
            window_op: args.window_op as CuActionSpec["window_op"],
            max_nodes:
              args.max_nodes !== undefined ? Number(args.max_nodes) : undefined,
            max_width: maxWidth,
            quality,
            format: args.format === "png" ? "png" : "jpeg",
            monitor,
            region: args.region as CuActionSpec["region"],
          },
        ];

  const hasMutating = rawActions.some((a) => !READONLY_CU_ACTIONS.has(a.type));
  const endsWithShot =
    rawActions.length > 0 && rawActions[rawActions.length - 1].type === "screenshot";
  const autoScreenshot =
    args.auto_screenshot === false
      ? false
      : args.auto_screenshot === true
        ? !endsWithShot
        : hasMutating && !endsWithShot;

  return { actions: rawActions, autoScreenshot, maxWidth, quality, monitor };
}

export function summarizeComputerActions(actions: CuActionSpec[]): string {
  return actions
    .map((a) => {
      switch (a.type) {
        case "screenshot":
          return a.region
            ? L(
                `局部放大 (${Math.round(a.region.x)},${Math.round(a.region.y)} ${Math.round(a.region.width)}×${Math.round(a.region.height)})`,
                `zoom (${Math.round(a.region.x)},${Math.round(a.region.y)} ${Math.round(a.region.width)}×${Math.round(a.region.height)})`,
              )
            : L("截屏", "screenshot");
        case "click":
        case "double_click":
        case "triple_click":
        case "right_click":
        case "middle_click":
        case "move": {
          const verb =
            a.type === "click"
              ? L("点击", "click")
              : a.type === "double_click"
                ? L("双击", "double-click")
                : a.type === "triple_click"
                  ? L("三击", "triple-click")
                  : a.type === "right_click"
                    ? L("右键", "right-click")
                    : a.type === "middle_click"
                      ? L("中键", "middle-click")
                      : L("移动", "move");
          const mod = a.modifiers?.length ? `${a.modifiers.join("+")}+` : "";
          return a.x !== undefined && a.y !== undefined
            ? `${mod}${verb} (${Math.round(a.x)}, ${Math.round(a.y)})`
            : `${mod}${verb}`;
        }
        case "drag":
          return a.x !== undefined && a.y !== undefined
            ? L(
                `拖拽 (${Math.round(a.x)},${Math.round(a.y)})→(${Math.round(a.end_x ?? a.endX ?? 0)},${Math.round(a.end_y ?? a.endY ?? 0)})`,
                `drag (${Math.round(a.x)},${Math.round(a.y)})→(${Math.round(a.end_x ?? a.endX ?? 0)},${Math.round(a.end_y ?? a.endY ?? 0)})`,
              )
            : L("拖拽", "drag");
        case "scroll":
          return L(
            `滚动 (${a.scroll_x ?? 0}, ${a.scroll_y ?? a.delta ?? -360})`,
            `scroll (${a.scroll_x ?? 0}, ${a.scroll_y ?? a.delta ?? -360})`,
          );
        case "type": {
          const txt = String(a.text || "");
          const short = txt.length > 26 ? txt.slice(0, 26) + "…" : txt;
          return `${L("输入", "type")} "${short}"${a.press_enter ? " ↵" : ""}`;
        }
        case "keypress": {
          const ks = a.keys?.length ? a.keys.join("+") : String(a.key || "");
          return `${L("按键", "key")} ${ks}`;
        }
        case "wait":
          return L(`等待 ${a.ms ?? 500}ms`, `wait ${a.ms ?? 500}ms`);
        case "list_windows":
          return L("枚举窗口", "list windows");
        case "focus_window":
          return `${L("聚焦窗口", "focus")} ${a.title || ""}`.trim();
        case "window_action":
          return `${L("窗口操作", "window")} ${a.window_op || ""} ${a.title || ""}`.trim();
        case "ui_tree":
          return L("读取控件树", "UI tree");
        case "clipboard_read":
          return L("读剪贴板", "read clipboard");
        case "clipboard_write":
          return L("写剪贴板", "write clipboard");
        default:
          return a.type;
      }
    })
    .join(" → ");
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
 * Manages ONE resident OS worker per page session for low-latency native desktop
 * automation, full-screen glow overlay, global Esc abort events, and live snapshot state.
 */
export class ComputerUseManager {
  private proc: Proc | null = null;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private readerAbort: AbortController | null = null;
  private starting: Promise<void> | null = null;
  private ready = false;
  private overlayShown = false;
  private lastSnapshot: CuSnapshotMeta | null = null;
  private pending = new Map<
    string,
    { resolve: (v: any) => void; reject: (e: Error) => void; timer: number }
  >();
  private readyResolve: (() => void) | null = null;
  private readyReject: ((e: Error) => void) | null = null;
  private listeners = new Set<(active: boolean) => void>();
  private snapshotListeners = new Set<(snap: CuSnapshotMeta | null) => void>();
  private abortListeners = new Set<(reason: string) => void>();

  get isRunning(): boolean {
    return this.ready && this.proc !== null;
  }

  get latestSnapshot(): CuSnapshotMeta | null {
    return this.lastSnapshot;
  }

  onChange(fn: (active: boolean) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  onSnapshot(fn: (snap: CuSnapshotMeta | null) => void): () => void {
    this.snapshotListeners.add(fn);
    return () => this.snapshotListeners.delete(fn);
  }

  onUserAbort(fn: (reason: string) => void): () => void {
    this.abortListeners.add(fn);
    return () => this.abortListeners.delete(fn);
  }

  private emit() {
    const active = this.isRunning;
    for (const fn of Array.from(this.listeners)) fn(active);
  }

  private emitSnapshot(snap: CuSnapshotMeta | null) {
    this.lastSnapshot = snap;
    for (const fn of Array.from(this.snapshotListeners)) fn(snap);
  }

  private emitUserAbort(reason: string) {
    this.overlayShown = false;
    const err = Error(
      L(
        "已按 Esc 取消桌面接管",
        "Desktop control cancelled by user (Esc)",
      ),
    );
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
    for (const fn of Array.from(this.abortListeners)) fn(reason);
  }

  recordSnapshot(
    shot: any,
    extra?: { marker?: CuClickMarker; lastAction?: string; timing?: CuTimingInfo },
  ): string | undefined {
    if (!shot || !shot.dataBase64) return undefined;
    const mime = String(shot.mime || "image/jpeg");
    const dataUrl = `data:${mime};base64,${shot.dataBase64}`;
    this.emitSnapshot({
      dataUrl,
      width: Number(shot.width || 1024),
      height: Number(shot.height || 576),
      screenWidth: Number(shot.screenWidth || shot.width || 1024),
      screenHeight: Number(shot.screenHeight || shot.height || 576),
      activeWindow: shot.activeWindow ? String(shot.activeWindow) : undefined,
      cursor: shot.cursor,
      monitors: Array.isArray(shot.monitors) ? shot.monitors : undefined,
      capturedAt: Date.now(),
      marker: extra?.marker,
      lastAction: extra?.lastAction,
      timing: extra?.timing,
    });
    return dataUrl;
  }

  async ensureStarted(
    rt: Session,
    sandboxMode: string,
    platform: string,
  ): Promise<void> {
    if (sandboxMode !== "unsandboxed") {
      throw Error(
        L(
          "原生桌面接管需要宿主机桌面权限。请先打开 Web# 扩展管理中心（Dashboard），将本页的执行隔离手动切换为「无沙箱（完全信任）」。",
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
            singletonKey: "websharp-cu-win-v4",
          })
        : await rt.proc.start({
            shell: "bash",
            command: UNIX_BOOTSTRAP_CMD,
            io: "pipes",
            stdin: "pipe",
            lifetime: "session",
            singletonKey: "websharp-cu-unix-v4",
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
                "桌面接管常驻引擎启动超时（25s）",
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
              lastErr = (lastErr + text).slice(-2000);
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
                if (msg.event === "user_abort") {
                  this.emitUserAbort(String(msg.reason || "esc"));
                  continue;
                }
                if (msg.fatal) {
                  const err = Error(
                    String(
                      msg.error ||
                        L(
                          "桌面接管初始化失败",
                          "Computer Use worker initialization failed",
                        ),
                    ),
                  );
                  this.readyReject?.(err);
                  this.readyResolve = null;
                  this.readyReject = null;
                  continue;
                }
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
                            L("桌面操作执行失败", "Computer Use failed"),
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
                "桌面接管常驻引擎已停止",
                "Computer Use resident worker stopped",
              ),
          );
          this.ready = false;
          this.overlayShown = false;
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

  /** Show or update the full-screen blue-violet breathing glow border + status pill. */
  async setOverlay(
    rt: Session,
    sandboxMode: string,
    platform: string,
    active: boolean,
    actionTag = "",
  ): Promise<void> {
    if (!active && !this.isRunning) {
      this.overlayShown = false;
      return;
    }
    const isZh = getLang() === "zh";
    const mainText = isZh
      ? "Web# Agent 正在使用电脑"
      : "Web# Agent is controlling your computer";
    const escHint = isZh ? "按 Esc 取消" : "Press Esc to stop";
    try {
      if (active) {
        await this.ensureStarted(rt, sandboxMode, platform);
        await this.invoke(
          rt,
          sandboxMode,
          platform,
          this.overlayShown ? "overlay_status" : "overlay_show",
          { main_text: mainText, esc_hint: escHint, action_tag: actionTag },
          undefined,
          8000,
        );
        this.overlayShown = true;
      } else if (this.isRunning) {
        await this.invoke(
          rt,
          sandboxMode,
          platform,
          "overlay_hide",
          {},
          undefined,
          4000,
        );
        this.overlayShown = false;
      }
    } catch {
      if (!active) this.overlayShown = false;
    }
  }

  async invoke(
    rt: Session,
    sandboxMode: string,
    platform: string,
    op: string,
    payload: Record<string, unknown> = {},
    signal?: AbortSignal,
    timeoutMs = 20000,
  ): Promise<any> {
    await this.ensureStarted(rt, sandboxMode, platform);
    if (!this.writer)
      throw Error(
        L("桌面接管通道未就绪", "Computer Use channel not ready"),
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
          Error(L(`桌面操作 ${op} 超时`, `Computer Use ${op} timed out`)),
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

  /** Convenience helper: capture one fresh screenshot and update live monitor state. */
  async captureNow(
    rt: Session,
    sandboxMode: string,
    platform: string,
    opts?: { maxWidth?: number; quality?: number; signal?: AbortSignal },
  ): Promise<CuSnapshotMeta> {
    const res = await this.invoke(
      rt,
      sandboxMode,
      platform,
      "screenshot",
      { max_width: opts?.maxWidth ?? 1024, quality: opts?.quality ?? 70 },
      opts?.signal,
      20000,
    );
    this.recordSnapshot(res, { lastAction: L("实时截屏", "Live snapshot") });
    return this.lastSnapshot!;
  }

  async stop(): Promise<void> {
    const proc = this.proc;
    const writer = this.writer;
    if (this.overlayShown && writer) {
      try {
        const hideLine =
          JSON.stringify({ id: "hide-" + Date.now(), op: "overlay_hide" }) + "\n";
        await writer.write(new TextEncoder().encode(hideLine));
      } catch {
        /* ignore */
      }
    }
    this.overlayShown = false;
    this.proc = null;
    this.writer = null;
    this.ready = false;
    this.readerAbort?.abort();
    this.readerAbort = null;
    try {
      await writer?.close();
    } catch {
      /* ignore */
    }
    try {
      await proc?.closeStdin();
    } catch {
      /* ignore */
    }
    try {
      await proc?.stop({ force: true });
    } catch {
      /* ignore */
    }
    this.emit();
  }
}

export const computerUse = new ComputerUseManager();

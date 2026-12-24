using System;
using System.IO;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using Microsoft.Win32;

internal sealed class WebView2Host : IDisposable {
    const string EvergreenClientId = "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
    const uint LoadWithAlteredSearchPath = 0x00000008;

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr LoadLibraryExW(string lpLibFileName, IntPtr hFile, uint dwFlags);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr LoadLibraryW(string lpLibFileName);

    [DllImport("kernel32.dll", CharSet = CharSet.Ansi, SetLastError = true)]
    static extern IntPtr GetProcAddress(IntPtr hModule, string procName);

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    delegate int CreateWebViewEnvironmentWithOptionsInternalFn(
        int checkRunningInstance,
        int runtimeType,
        [MarshalAs(UnmanagedType.LPWStr)] string userDataFolder,
        [MarshalAs(UnmanagedType.Interface)] ICoreWebView2EnvironmentOptions environmentOptions,
        [MarshalAs(UnmanagedType.Interface)] ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler handler);

    [StructLayout(LayoutKind.Sequential)]
    internal struct Rect {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct CoreWebView2Color {
        public byte A;
        public byte R;
        public byte G;
        public byte B;
    }

    [ComImport, Guid("2fde08a8-1e9a-4766-8c05-95a9ceb9d1c5"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface ICoreWebView2EnvironmentOptions {
        [PreserveSig] int get_AdditionalBrowserArguments([MarshalAs(UnmanagedType.LPWStr)] out string value);
        [PreserveSig] int put_AdditionalBrowserArguments([MarshalAs(UnmanagedType.LPWStr)] string value);
        [PreserveSig] int get_Language([MarshalAs(UnmanagedType.LPWStr)] out string value);
        [PreserveSig] int put_Language([MarshalAs(UnmanagedType.LPWStr)] string value);
        [PreserveSig] int get_TargetCompatibleBrowserVersion([MarshalAs(UnmanagedType.LPWStr)] out string value);
        [PreserveSig] int put_TargetCompatibleBrowserVersion([MarshalAs(UnmanagedType.LPWStr)] string value);
        [PreserveSig] int get_AllowSingleSignOnUsingOSPrimaryAccount([MarshalAs(UnmanagedType.Bool)] out bool value);
        [PreserveSig] int put_AllowSingleSignOnUsingOSPrimaryAccount([MarshalAs(UnmanagedType.Bool)] bool value);
    }

    [ComImport, Guid("4e8a3389-c9d8-4bd2-b6b5-124fee6cc14d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler {
        [PreserveSig] int Invoke(int errorCode, [MarshalAs(UnmanagedType.Interface)] ICoreWebView2Environment createdEnvironment);
    }

    [ComImport, Guid("6c4819f3-c9b7-4260-8127-c9f5bde7f68c"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface ICoreWebView2CreateCoreWebView2ControllerCompletedHandler {
        [PreserveSig] int Invoke(int errorCode, [MarshalAs(UnmanagedType.Interface)] ICoreWebView2Controller createdController);
    }

    [ComImport, Guid("b96d755e-0319-4e92-a296-23436f46a1fc"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface ICoreWebView2Environment {
        void CreateCoreWebView2Controller(IntPtr parentWindow, [MarshalAs(UnmanagedType.Interface)] ICoreWebView2CreateCoreWebView2ControllerCompletedHandler handler);
        void CreateWebResourceResponse(IntPtr content, int statusCode, [MarshalAs(UnmanagedType.LPWStr)] string reasonPhrase, [MarshalAs(UnmanagedType.LPWStr)] string headers, out IntPtr response);
        void get_BrowserVersionString([MarshalAs(UnmanagedType.LPWStr)] out string versionInfo);
        void add_NewBrowserVersionAvailable(IntPtr eventHandler, out long token);
        void remove_NewBrowserVersionAvailable(long token);
    }

    [ComImport, Guid("0f99a40c-e962-4207-9e92-e3d542eff849"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface ICoreWebView2WebMessageReceivedEventArgs {
        void get_Source([MarshalAs(UnmanagedType.LPWStr)] out string source);
        void get_WebMessageAsJson([MarshalAs(UnmanagedType.LPWStr)] out string webMessageAsJson);
        void TryGetWebMessageAsString([MarshalAs(UnmanagedType.LPWStr)] out string webMessageAsString);
    }

    [ComImport, Guid("57213f19-00e6-49fa-8e07-898ea01ecbd2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface ICoreWebView2WebMessageReceivedEventHandler {
        [PreserveSig] int Invoke([MarshalAs(UnmanagedType.Interface)] ICoreWebView2 sender, [MarshalAs(UnmanagedType.Interface)] ICoreWebView2WebMessageReceivedEventArgs args);
    }

    [ComImport, Guid("34acb11c-fc37-4418-9132-f9c21d1eafb9"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface ICoreWebView2NewWindowRequestedEventArgs {
        void get_Uri([MarshalAs(UnmanagedType.LPWStr)] out string uri);
        void put_NewWindow([MarshalAs(UnmanagedType.Interface)] ICoreWebView2 newWindow);
        void get_NewWindow([MarshalAs(UnmanagedType.Interface)] out ICoreWebView2 newWindow);
        void put_Handled([MarshalAs(UnmanagedType.Bool)] bool handled);
        void get_Handled([MarshalAs(UnmanagedType.Bool)] out bool handled);
        void get_IsUserInitiated([MarshalAs(UnmanagedType.Bool)] out bool isUserInitiated);
        void GetDeferral(out IntPtr deferral);
        void get_WindowFeatures(out IntPtr features);
    }

    [ComImport, Guid("d4c185fe-c81c-4989-97af-2d3fa7ab5651"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface ICoreWebView2NewWindowRequestedEventHandler {
        [PreserveSig] int Invoke([MarshalAs(UnmanagedType.Interface)] ICoreWebView2 sender, [MarshalAs(UnmanagedType.Interface)] ICoreWebView2NewWindowRequestedEventArgs args);
    }

    [ComImport, Guid("e562e4f0-d7fa-43ac-8d71-c05150499f00"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface ICoreWebView2Settings {
        void get_IsScriptEnabled([MarshalAs(UnmanagedType.Bool)] out bool isScriptEnabled);
        void put_IsScriptEnabled([MarshalAs(UnmanagedType.Bool)] bool isScriptEnabled);
        void get_IsWebMessageEnabled([MarshalAs(UnmanagedType.Bool)] out bool isWebMessageEnabled);
        void put_IsWebMessageEnabled([MarshalAs(UnmanagedType.Bool)] bool isWebMessageEnabled);
        void get_AreDefaultScriptDialogsEnabled([MarshalAs(UnmanagedType.Bool)] out bool enabled);
        void put_AreDefaultScriptDialogsEnabled([MarshalAs(UnmanagedType.Bool)] bool enabled);
        void get_IsStatusBarEnabled([MarshalAs(UnmanagedType.Bool)] out bool enabled);
        void put_IsStatusBarEnabled([MarshalAs(UnmanagedType.Bool)] bool enabled);
        void get_AreDevToolsEnabled([MarshalAs(UnmanagedType.Bool)] out bool enabled);
        void put_AreDevToolsEnabled([MarshalAs(UnmanagedType.Bool)] bool enabled);
        void get_AreDefaultContextMenusEnabled([MarshalAs(UnmanagedType.Bool)] out bool enabled);
        void put_AreDefaultContextMenusEnabled([MarshalAs(UnmanagedType.Bool)] bool enabled);
        void get_AreHostObjectsAllowed([MarshalAs(UnmanagedType.Bool)] out bool allowed);
        void put_AreHostObjectsAllowed([MarshalAs(UnmanagedType.Bool)] bool allowed);
        void get_IsZoomControlEnabled([MarshalAs(UnmanagedType.Bool)] out bool enabled);
        void put_IsZoomControlEnabled([MarshalAs(UnmanagedType.Bool)] bool enabled);
        void get_IsBuiltInErrorPageEnabled([MarshalAs(UnmanagedType.Bool)] out bool enabled);
        void put_IsBuiltInErrorPageEnabled([MarshalAs(UnmanagedType.Bool)] bool enabled);
    }

    // Exact MIDL slot layout from Microsoft WebView2 SDK WebView2.h.
    [ComImport, Guid("76eceacb-0462-4d94-ac83-423a6793775e"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface ICoreWebView2 {
        void get_Settings([MarshalAs(UnmanagedType.Interface)] out ICoreWebView2Settings settings);
        void get_Source([MarshalAs(UnmanagedType.LPWStr)] out string uri);
        void Navigate([MarshalAs(UnmanagedType.LPWStr)] string uri);
        void NavigateToString([MarshalAs(UnmanagedType.LPWStr)] string htmlContent);
        void add_NavigationStarting(IntPtr eventHandler, out long token);
        void remove_NavigationStarting(long token);
        void add_ContentLoading(IntPtr eventHandler, out long token);
        void remove_ContentLoading(long token);
        void add_SourceChanged(IntPtr eventHandler, out long token);
        void remove_SourceChanged(long token);
        void add_HistoryChanged(IntPtr eventHandler, out long token);
        void remove_HistoryChanged(long token);
        void add_NavigationCompleted(IntPtr eventHandler, out long token);
        void remove_NavigationCompleted(long token);
        void add_FrameNavigationStarting(IntPtr eventHandler, out long token);
        void remove_FrameNavigationStarting(long token);
        void add_FrameNavigationCompleted(IntPtr eventHandler, out long token);
        void remove_FrameNavigationCompleted(long token);
        void add_ScriptDialogOpening(IntPtr eventHandler, out long token);
        void remove_ScriptDialogOpening(long token);
        void add_PermissionRequested(IntPtr eventHandler, out long token);
        void remove_PermissionRequested(long token);
        void add_ProcessFailed(IntPtr eventHandler, out long token);
        void remove_ProcessFailed(long token);
        void AddScriptToExecuteOnDocumentCreated([MarshalAs(UnmanagedType.LPWStr)] string javaScript, IntPtr handler);
        void RemoveScriptToExecuteOnDocumentCreated([MarshalAs(UnmanagedType.LPWStr)] string id);
        void ExecuteScript([MarshalAs(UnmanagedType.LPWStr)] string javaScript, IntPtr handler);
        void CapturePreview(int imageFormat, IntPtr imageStream, IntPtr handler);
        void Reload();
        void PostWebMessageAsJson([MarshalAs(UnmanagedType.LPWStr)] string webMessageAsJson);
        void PostWebMessageAsString([MarshalAs(UnmanagedType.LPWStr)] string webMessageAsString);
        void add_WebMessageReceived([MarshalAs(UnmanagedType.Interface)] ICoreWebView2WebMessageReceivedEventHandler handler, out long token);
        void remove_WebMessageReceived(long token);
        void CallDevToolsProtocolMethod([MarshalAs(UnmanagedType.LPWStr)] string methodName, [MarshalAs(UnmanagedType.LPWStr)] string parametersAsJson, IntPtr handler);
        void get_BrowserProcessId(out uint value);
        void get_CanGoBack([MarshalAs(UnmanagedType.Bool)] out bool canGoBack);
        void get_CanGoForward([MarshalAs(UnmanagedType.Bool)] out bool canGoForward);
        void GoBack();
        void GoForward();
        void GetDevToolsProtocolEventReceiver([MarshalAs(UnmanagedType.LPWStr)] string eventName, out IntPtr receiver);
        void Stop();
        void add_NewWindowRequested([MarshalAs(UnmanagedType.Interface)] ICoreWebView2NewWindowRequestedEventHandler eventHandler, out long token);
        void remove_NewWindowRequested(long token);
        void add_DocumentTitleChanged(IntPtr eventHandler, out long token);
        void remove_DocumentTitleChanged(long token);
        void get_DocumentTitle([MarshalAs(UnmanagedType.LPWStr)] out string title);
        void AddHostObjectToScript([MarshalAs(UnmanagedType.LPWStr)] string name, ref object rawObject);
        void RemoveHostObjectFromScript([MarshalAs(UnmanagedType.LPWStr)] string name);
        void OpenDevToolsWindow();
        void add_ContainsFullScreenElementChanged(IntPtr eventHandler, out long token);
        void remove_ContainsFullScreenElementChanged(long token);
        void get_ContainsFullScreenElement([MarshalAs(UnmanagedType.Bool)] out bool containsFullScreenElement);
        void add_WebResourceRequested(IntPtr eventHandler, out long token);
        void remove_WebResourceRequested(long token);
        void AddWebResourceRequestedFilter([MarshalAs(UnmanagedType.LPWStr)] string uri, int resourceContext);
        void RemoveWebResourceRequestedFilter([MarshalAs(UnmanagedType.LPWStr)] string uri, int resourceContext);
        void add_WindowCloseRequested(IntPtr eventHandler, out long token);
        void remove_WindowCloseRequested(long token);
    }

    // Exact MIDL slot layout from Microsoft WebView2 SDK WebView2.h.
    [ComImport, Guid("4d00c0d1-9434-4eb6-8078-8697a560334f"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface ICoreWebView2Controller {
        void get_IsVisible([MarshalAs(UnmanagedType.Bool)] out bool isVisible);
        void put_IsVisible([MarshalAs(UnmanagedType.Bool)] bool isVisible);
        void get_Bounds(out Rect bounds);
        void put_Bounds(Rect bounds);
        void get_ZoomFactor(out double zoomFactor);
        void put_ZoomFactor(double zoomFactor);
        void add_ZoomFactorChanged(IntPtr eventHandler, out long token);
        void remove_ZoomFactorChanged(long token);
        void SetBoundsAndZoomFactor(Rect bounds, double zoomFactor);
        void MoveFocus(int reason);
        void add_MoveFocusRequested(IntPtr eventHandler, out long token);
        void remove_MoveFocusRequested(long token);
        void add_GotFocus(IntPtr eventHandler, out long token);
        void remove_GotFocus(long token);
        void add_LostFocus(IntPtr eventHandler, out long token);
        void remove_LostFocus(long token);
        void add_AcceleratorKeyPressed(IntPtr eventHandler, out long token);
        void remove_AcceleratorKeyPressed(long token);
        void get_ParentWindow(out IntPtr parentWindow);
        void put_ParentWindow(IntPtr parentWindow);
        void NotifyParentWindowPositionChanged();
        void Close();
        void get_CoreWebView2([MarshalAs(UnmanagedType.Interface)] out ICoreWebView2 coreWebView2);
    }

    [ComImport, Guid("c979903e-d4ca-4228-92eb-47ee3fa96eab"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface ICoreWebView2Controller2 {
        void get_IsVisible([MarshalAs(UnmanagedType.Bool)] out bool isVisible);
        void put_IsVisible([MarshalAs(UnmanagedType.Bool)] bool isVisible);
        void get_Bounds(out Rect bounds);
        void put_Bounds(Rect bounds);
        void get_ZoomFactor(out double zoomFactor);
        void put_ZoomFactor(double zoomFactor);
        void add_ZoomFactorChanged(IntPtr eventHandler, out long token);
        void remove_ZoomFactorChanged(long token);
        void SetBoundsAndZoomFactor(Rect bounds, double zoomFactor);
        void MoveFocus(int reason);
        void add_MoveFocusRequested(IntPtr eventHandler, out long token);
        void remove_MoveFocusRequested(long token);
        void add_GotFocus(IntPtr eventHandler, out long token);
        void remove_GotFocus(long token);
        void add_LostFocus(IntPtr eventHandler, out long token);
        void remove_LostFocus(long token);
        void add_AcceleratorKeyPressed(IntPtr eventHandler, out long token);
        void remove_AcceleratorKeyPressed(long token);
        void get_ParentWindow(out IntPtr parentWindow);
        void put_ParentWindow(IntPtr parentWindow);
        void NotifyParentWindowPositionChanged();
        void Close();
        void get_CoreWebView2([MarshalAs(UnmanagedType.Interface)] out ICoreWebView2 coreWebView2);
        void get_DefaultBackgroundColor(out CoreWebView2Color backgroundColor);
        void put_DefaultBackgroundColor(CoreWebView2Color backgroundColor);
    }

    [ClassInterface(ClassInterfaceType.None)]
    sealed class EnvironmentOptionsImpl : ICoreWebView2EnvironmentOptions {
        string targetVersion;
        string extraArgs;
        string lang;
        bool allowSso;
        internal EnvironmentOptionsImpl(string version) {
            targetVersion = version;
        }
        public int get_AdditionalBrowserArguments(out string value) { value = extraArgs; return 0; }
        public int put_AdditionalBrowserArguments(string value) { extraArgs = value; return 0; }
        public int get_Language(out string value) { value = lang; return 0; }
        public int put_Language(string value) { lang = value; return 0; }
        public int get_TargetCompatibleBrowserVersion(out string value) { value = targetVersion; return 0; }
        public int put_TargetCompatibleBrowserVersion(string value) { targetVersion = value; return 0; }
        public int get_AllowSingleSignOnUsingOSPrimaryAccount(out bool value) { value = allowSso; return 0; }
        public int put_AllowSingleSignOnUsingOSPrimaryAccount(bool value) { allowSso = value; return 0; }
    }

    [ClassInterface(ClassInterfaceType.None)]
    sealed class EnvCompletedHandler : ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler {
        readonly Action<int, ICoreWebView2Environment> cb;
        internal EnvCompletedHandler(Action<int, ICoreWebView2Environment> callback) { cb = callback; }
        public int Invoke(int errorCode, ICoreWebView2Environment createdEnvironment) {
            try { cb(errorCode, createdEnvironment); } catch { }
            return 0;
        }
    }

    [ClassInterface(ClassInterfaceType.None)]
    sealed class ControllerCompletedHandler : ICoreWebView2CreateCoreWebView2ControllerCompletedHandler {
        readonly Action<int, ICoreWebView2Controller> cb;
        internal ControllerCompletedHandler(Action<int, ICoreWebView2Controller> callback) { cb = callback; }
        public int Invoke(int errorCode, ICoreWebView2Controller createdController) {
            try { cb(errorCode, createdController); } catch { }
            return 0;
        }
    }

    [ClassInterface(ClassInterfaceType.None)]
    sealed class WebMessageHandler : ICoreWebView2WebMessageReceivedEventHandler {
        readonly Action<string> cb;
        internal WebMessageHandler(Action<string> callback) { cb = callback; }
        public int Invoke(ICoreWebView2 sender, ICoreWebView2WebMessageReceivedEventArgs args) {
            try {
                string json;
                args.get_WebMessageAsJson(out json);
                if (!String.IsNullOrEmpty(json)) cb(json);
            } catch { }
            return 0;
        }
    }

    [ClassInterface(ClassInterfaceType.None)]
    sealed class NewWindowHandler : ICoreWebView2NewWindowRequestedEventHandler {
        public int Invoke(ICoreWebView2 sender, ICoreWebView2NewWindowRequestedEventArgs args) {
            try { args.put_Handled(true); } catch { }
            return 0;
        }
    }

    internal sealed class RuntimeInfo {
        internal string DllPath;
        internal string Version;
        internal bool Fixed;
    }

    readonly Control host;
    readonly Action<string> onMessage;
    readonly Action onReady;
    readonly Action<string> onFallback;
    readonly CoreWebView2Color bgColor;
    string initialHtml;
    bool disposed;
    bool ready;
    IntPtr moduleHandle;
    ICoreWebView2Environment environment;
    ICoreWebView2Controller controller;
    ICoreWebView2 webview;
    // Keep COM callback references alive for the controller lifetime.
    EnvironmentOptionsImpl envOptions;
    EnvCompletedHandler envHandler;
    ControllerCompletedHandler ctrlHandler;
    WebMessageHandler msgHandler;
    NewWindowHandler newWinHandler;

    internal bool IsReady { get { return ready && webview != null && !disposed; } }

    internal WebView2Host(Control hostControl, CoreWebView2Color backgroundColor, Action<string> messageCallback, Action readyCallback, Action<string> fallbackCallback) {
        host = hostControl;
        bgColor = backgroundColor;
        onMessage = messageCallback;
        onReady = readyCallback;
        onFallback = fallbackCallback;
    }

    static bool IsInstalledVersion(string v) {
        if (String.IsNullOrWhiteSpace(v)) return false;
        string trimmed = v.Trim();
        if (trimmed == "0.0.0.0") return false;
        Version parsed;
        return Version.TryParse(trimmed, out parsed) && (parsed.Major > 0 || parsed.Minor > 0 || parsed.Build > 0 || parsed.Revision > 0);
    }

    static int CompareVersionStrings(string a, string b) {
        Version va, vb;
        bool okA = Version.TryParse(a, out va);
        bool okB = Version.TryParse(b, out vb);
        if (okA && okB) return va.CompareTo(vb);
        return String.Compare(a, b, StringComparison.OrdinalIgnoreCase);
    }

    static string ProbeClientDll(string folder) {
        if (String.IsNullOrEmpty(folder) || !Directory.Exists(folder)) return null;
        string[] candidates = {
            Path.Combine(folder, "EBWebView", "x64", "EmbeddedBrowserWebView.dll"),
            Path.Combine(folder, "x64", "EmbeddedBrowserWebView.dll"),
            Path.Combine(folder, "EmbeddedBrowserWebView.dll")
        };
        foreach (string c in candidates) {
            if (File.Exists(c)) return c;
        }
        return null;
    }

    static void ProbeRegistryClient(RegistryKey hive, RegistryView view, string subkey, List<RuntimeInfo> found) {
        try {
            using (var baseKey = RegistryKey.OpenBaseKey(hive == Registry.LocalMachine ? RegistryHive.LocalMachine : RegistryHive.CurrentUser, view))
            using (var key = baseKey.OpenSubKey(subkey)) {
                if (key == null) return;
                string pv = key.GetValue("pv") as string;
                if (!IsInstalledVersion(pv)) return;
                pv = pv.Trim();
                string loc = (key.GetValue("location") as string ?? "").Trim();
                var dirs = new List<string>();
                if (loc.Length > 0 && Path.IsPathRooted(loc)) {
                    dirs.Add(Path.Combine(loc, pv));
                    dirs.Add(loc);
                }
                string pf86 = Environment.GetEnvironmentVariable("ProgramFiles(x86)");
                string pf = Environment.GetEnvironmentVariable("ProgramFiles");
                string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                if (!String.IsNullOrEmpty(pf86)) dirs.Add(Path.Combine(pf86, @"Microsoft\EdgeWebView\Application", pv));
                if (!String.IsNullOrEmpty(pf)) dirs.Add(Path.Combine(pf, @"Microsoft\EdgeWebView\Application", pv));
                if (!String.IsNullOrEmpty(local)) dirs.Add(Path.Combine(local, @"Microsoft\EdgeWebView\Application", pv));
                foreach (string d in dirs) {
                    string dll = ProbeClientDll(d);
                    if (dll != null) {
                        found.Add(new RuntimeInfo { DllPath = dll, Version = pv, Fixed = false });
                        return;
                    }
                }
            }
        } catch { }
    }

    static void ScanDirectoryForRuntime(string appRoot, List<RuntimeInfo> found) {
        try {
            if (String.IsNullOrEmpty(appRoot) || !Directory.Exists(appRoot)) return;
            foreach (string sub in Directory.GetDirectories(appRoot)) {
                string name = Path.GetFileName(sub);
                if (!IsInstalledVersion(name)) continue;
                string dll = ProbeClientDll(sub);
                if (dll != null) found.Add(new RuntimeInfo { DllPath = dll, Version = name, Fixed = false });
            }
        } catch { }
    }

    internal static RuntimeInfo TryFindRuntime() {
        string pinned = Environment.GetEnvironmentVariable("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER");
        if (!String.IsNullOrWhiteSpace(pinned)) {
            string dll = ProbeClientDll(pinned.Trim());
            if (dll != null) {
                string ver = Path.GetFileName(pinned.Trim().TrimEnd('\\', '/'));
                if (!IsInstalledVersion(ver)) ver = "120.0.0.0";
                return new RuntimeInfo { DllPath = dll, Version = ver, Fixed = true };
            }
            return null;
        }
        var found = new List<RuntimeInfo>();
        string clientPath = @"SOFTWARE\Microsoft\EdgeUpdate\Clients\" + EvergreenClientId;
        ProbeRegistryClient(Registry.CurrentUser, RegistryView.Default, @"Software\Microsoft\EdgeUpdate\Clients\" + EvergreenClientId, found);
        ProbeRegistryClient(Registry.LocalMachine, RegistryView.Registry32, clientPath, found);
        ProbeRegistryClient(Registry.LocalMachine, RegistryView.Registry64, clientPath, found);
        if (found.Count == 0) {
            string pf86 = Environment.GetEnvironmentVariable("ProgramFiles(x86)");
            string pf = Environment.GetEnvironmentVariable("ProgramFiles");
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            if (!String.IsNullOrEmpty(pf86)) {
                ScanDirectoryForRuntime(Path.Combine(pf86, @"Microsoft\EdgeWebView\Application"), found);
                ScanDirectoryForRuntime(Path.Combine(pf86, @"Microsoft\Edge\Application"), found);
            }
            if (!String.IsNullOrEmpty(pf)) {
                ScanDirectoryForRuntime(Path.Combine(pf, @"Microsoft\EdgeWebView\Application"), found);
                ScanDirectoryForRuntime(Path.Combine(pf, @"Microsoft\Edge\Application"), found);
            }
            if (!String.IsNullOrEmpty(local)) {
                ScanDirectoryForRuntime(Path.Combine(local, @"Microsoft\EdgeWebView\Application"), found);
            }
        }
        if (found.Count == 0) return null;
        RuntimeInfo best = found[0];
        for (int i = 1; i < found.Count; i++) {
            if (CompareVersionStrings(found[i].Version, best.Version) > 0) best = found[i];
        }
        return best;
    }

    internal bool Start(string userDataFolder, string html) {
        if (disposed) return false;
        initialHtml = html;
        try {
            RuntimeInfo info = TryFindRuntime();
            if (info == null) {
                Fail("WebView2 Runtime not installed");
                return false;
            }
            Directory.CreateDirectory(userDataFolder);
            moduleHandle = LoadLibraryExW(info.DllPath, IntPtr.Zero, LoadWithAlteredSearchPath);
            if (moduleHandle == IntPtr.Zero) moduleHandle = LoadLibraryW(info.DllPath);
            if (moduleHandle == IntPtr.Zero) {
                Fail("Failed to load EmbeddedBrowserWebView.dll");
                return false;
            }
            IntPtr proc = GetProcAddress(moduleHandle, "CreateWebViewEnvironmentWithOptionsInternal");
            if (proc == IntPtr.Zero) {
                Fail("WebView2 entry point missing");
                return false;
            }
            var createEnv = (CreateWebViewEnvironmentWithOptionsInternalFn)Marshal.GetDelegateForFunctionPointer(
                proc, typeof(CreateWebViewEnvironmentWithOptionsInternalFn));
            envOptions = new EnvironmentOptionsImpl(info.Version);
            envHandler = new EnvCompletedHandler(OnEnvironmentCreated);
            int hr = createEnv(1, info.Fixed ? 1 : 0, userDataFolder, envOptions, envHandler);
            if (hr < 0) {
                Fail("CreateWebViewEnvironment failed: 0x" + hr.ToString("X8"));
                return false;
            }
            return true;
        } catch (Exception ex) {
            Fail(ex.Message);
            return false;
        }
    }

    void OnEnvironmentCreated(int hr, ICoreWebView2Environment env) {
        if (disposed || host.IsDisposed || !host.IsHandleCreated) return;
        if (hr < 0 || env == null) {
            Fail("WebView2 environment error: 0x" + hr.ToString("X8"));
            return;
        }
        try {
            environment = env;
            ctrlHandler = new ControllerCompletedHandler(OnControllerCreated);
            environment.CreateCoreWebView2Controller(host.Handle, ctrlHandler);
        } catch (Exception ex) {
            Fail(ex.Message);
        }
    }

    void OnControllerCreated(int hr, ICoreWebView2Controller ctrl) {
        if (disposed || host.IsDisposed) return;
        if (hr < 0 || ctrl == null) {
            Fail("WebView2 controller error: 0x" + hr.ToString("X8"));
            return;
        }
        try {
            controller = ctrl;
            try {
                var ctrl2 = ctrl as ICoreWebView2Controller2;
                if (ctrl2 != null) ctrl2.put_DefaultBackgroundColor(bgColor);
            } catch { }

            ICoreWebView2 view;
            controller.get_CoreWebView2(out view);
            webview = view;

            try {
                ICoreWebView2Settings settings;
                webview.get_Settings(out settings);
                if (settings != null) {
                    settings.put_IsScriptEnabled(true);
                    settings.put_IsWebMessageEnabled(true);
                    settings.put_AreDefaultScriptDialogsEnabled(false);
                    settings.put_IsStatusBarEnabled(false);
                    settings.put_AreDevToolsEnabled(false);
                    settings.put_AreDefaultContextMenusEnabled(false);
                    settings.put_AreHostObjectsAllowed(false);
                    settings.put_IsZoomControlEnabled(false);
                    settings.put_IsBuiltInErrorPageEnabled(false);
                }
            } catch { }

            long token;
            msgHandler = new WebMessageHandler(HandleWebMessage);
            webview.add_WebMessageReceived(msgHandler, out token);
            newWinHandler = new NewWindowHandler();
            try { webview.add_NewWindowRequested(newWinHandler, out token); } catch { }

            Resize();
            controller.put_IsVisible(true);
            ready = true;
            if (!String.IsNullOrEmpty(initialHtml)) webview.NavigateToString(initialHtml);
            if (onReady != null) onReady();
        } catch (Exception ex) {
            Fail(ex.Message);
        }
    }

    void HandleWebMessage(string json) {
        if (disposed || onMessage == null) return;
        onMessage(json);
    }

    internal void Resize() {
        if (disposed || controller == null || host.IsDisposed) return;
        try {
            var sz = host.ClientSize;
            if (sz.Width <= 0 || sz.Height <= 0) return;
            var rect = new Rect { Left = 0, Top = 0, Right = sz.Width, Bottom = sz.Height };
            controller.put_Bounds(rect);
        } catch { }
    }

    internal void NotifyMoved() {
        if (disposed || controller == null) return;
        try { controller.NotifyParentWindowPositionChanged(); } catch { }
    }

    internal void PostJson(string json) {
        if (!IsReady || String.IsNullOrEmpty(json)) return;
        try {
            if (host.InvokeRequired) {
                host.BeginInvoke((Action)(() => PostJson(json)));
                return;
            }
            webview.PostWebMessageAsJson(json);
        } catch { }
    }

    void Fail(string reason) {
        if (disposed || onFallback == null) return;
        try {
            if (host.IsHandleCreated && host.InvokeRequired) host.BeginInvoke((Action)(() => onFallback(reason)));
            else onFallback(reason);
        } catch { }
    }

    public void Dispose() {
        if (disposed) return;
        disposed = true;
        ready = false;
        try {
            if (controller != null) {
                controller.Close();
                Marshal.ReleaseComObject(controller);
            }
        } catch { }
        try { if (webview != null) Marshal.ReleaseComObject(webview); } catch { }
        try { if (environment != null) Marshal.ReleaseComObject(environment); } catch { }
        controller = null;
        webview = null;
        environment = null;
    }
}

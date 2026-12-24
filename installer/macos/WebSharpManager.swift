import Cocoa
import Foundation
import Security
import WebKit

private let kVersion = "0.1.2"
private let kHostName = "dev.websharp.runtime"
private let kFirefoxGecko = "websharp@vexpaer.com"
private let kStudioUrl = "https://vexpaer.github.io/websharp-studio/"
private let kReleasesApi = "https://api.github.com/repos/vexpaer/WebSharp/releases/latest"
private let kReleasesPage = "https://github.com/vexpaer/WebSharp/releases/latest"

private let kBrowserIds: [String: String] = [
    "Chrome": "eabkhmniagfalhaghnicjfgnccniiiob",
    "Edge": "akndfhhbhdnmlmpdpnkppefgkjifliji",
    "Opera": "idjoimjbhclinaeeindfkdkljjpbbmco"
]
private let kDisplayOrder = ["Firefox", "Safari", "Chrome", "Edge", "Opera"]

private func isZhLocale() -> Bool {
    if let first = Locale.preferredLanguages.first?.lowercased() {
        return first.hasPrefix("zh")
    }
    return false
}

private func L(_ zh: String, _ en: String) -> String {
    return isZhLocale() ? zh : en
}

final class MacRuntimeManager {
    let fm = FileManager.default
    let homeDir: URL
    let rootDir: URL
    let plistUrl: URL
    let bundleMacOS: URL
    let bundleResources: URL

    init() {
        self.homeDir = fm.homeDirectoryForCurrentUser
        self.rootDir = homeDir
            .appendingPathComponent("Library/Application Support/WebSharp", isDirectory: true)
        self.plistUrl = homeDir
            .appendingPathComponent("Library/LaunchAgents/dev.websharp.supervisor.plist")
        self.bundleMacOS = Bundle.main.bundleURL.appendingPathComponent("Contents/MacOS", isDirectory: true)
        self.bundleResources = Bundle.main.bundleURL.appendingPathComponent("Contents/Resources", isDirectory: true)
    }

    func binUrl(_ name: String) -> URL {
        return rootDir.appendingPathComponent("bin/\(name)")
    }

    func configUrl(_ name: String) -> URL {
        return rootDir.appendingPathComponent("config/\(name).json")
    }

    var isInstalled: Bool {
        return fm.fileExists(atPath: configUrl("install").path)
            && fm.isExecutableFile(atPath: binUrl("supervisor").path)
    }

    func readConfig() -> [String: Any]? {
        let url = configUrl("install")
        guard let data = try? Data(contentsOf: url),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return nil
        }
        return obj
    }

    func saveJson(_ obj: Any, to url: URL, mode: Int = 0o644) throws {
        try fm.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        let data = try JSONSerialization.data(withJSONObject: obj, options: [.prettyPrinted, .sortedKeys])
        try data.write(to: url, options: .atomic)
        try? fm.setAttributes([.posixPermissions: mode], ofItemAtPath: url.path)
    }

    func nativeHostPaths(for browser: String) -> [URL] {
        let appSup = homeDir.appendingPathComponent("Library/Application Support", isDirectory: true)
        switch browser {
        case "Chrome":
            return [
                appSup.appendingPathComponent("Google/Chrome/NativeMessagingHosts/\(kHostName).json"),
                appSup.appendingPathComponent("Chromium/NativeMessagingHosts/\(kHostName).json")
            ]
        case "Edge":
            return [appSup.appendingPathComponent("Microsoft Edge/NativeMessagingHosts/\(kHostName).json")]
        case "Opera":
            return [appSup.appendingPathComponent("com.operasoftware.Opera/NativeMessagingHosts/\(kHostName).json")]
        case "Firefox":
            return [appSup.appendingPathComponent("Mozilla/NativeMessagingHosts/\(kHostName).json")]
        default:
            return []
        }
    }

    func isBrowserInstalled(_ browser: String) -> Bool {
        let appName: String
        switch browser {
        case "Firefox": appName = "Firefox.app"
        case "Safari": appName = "Safari.app"
        case "Chrome": appName = "Google Chrome.app"
        case "Edge": appName = "Microsoft Edge.app"
        case "Opera": appName = "Opera.app"
        default: return false
        }
        let candidates = [
            "/Applications/\(appName)",
            "/System/Applications/\(appName)",
            homeDir.appendingPathComponent("Applications/\(appName)").path
        ]
        return candidates.contains { fm.fileExists(atPath: $0) }
    }

    @discardableResult
    func runProcess(_ exe: String, _ args: [String], timeoutSec: TimeInterval = 5.0) -> (Int32, String) {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: exe)
        p.arguments = args
        let pipe = Pipe()
        p.standardOutput = pipe
        p.standardError = Pipe()
        do {
            try p.run()
        } catch {
            return (-1, "")
        }
        let deadline = Date().addingTimeInterval(timeoutSec)
        while p.isRunning && Date() < deadline {
            Thread.sleep(forTimeInterval: 0.05)
        }
        if p.isRunning {
            p.terminate()
            return (-1, "")
        }
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        let out = String(data: data, encoding: .utf8) ?? ""
        return (p.terminationStatus, out.trimmingCharacters(in: .whitespacesAndNewlines))
    }

    func runningSupervisorPid() -> Int32? {
        let supPath = binUrl("supervisor").path
        guard fm.fileExists(atPath: supPath) else { return nil }
        let (code, out) = runProcess("/usr/bin/pgrep", ["-f", supPath], timeoutSec: 2.0)
        guard code == 0, let first = out.split(separator: "\n").first, let pid = Int32(first) else {
            return nil
        }
        return pid
    }

    func supervisorMemoryMb() -> Double {
        guard let pid = runningSupervisorPid() else { return 0.0 }
        let (code, out) = runProcess("/bin/ps", ["-o", "rss=", "-p", "\(pid)"], timeoutSec: 2.0)
        guard code == 0, let kb = Double(out.trimmingCharacters(in: .whitespacesAndNewlines)) else {
            return 0.0
        }
        return (kb / 1024.0 * 10.0).rounded() / 10.0
    }

    func runDoctorJson() -> (Bool, String) {
        let cli = binUrl("websharp").path
        guard fm.isExecutableFile(atPath: cli) else {
            return (false, "{\"error\":\"NOT_INSTALLED\"}")
        }
        let (code, out) = runProcess(cli, ["doctor", "--json"], timeoutSec: 4.0)
        return (code == 0, out.isEmpty ? "{\"error\":\"NOT_CONNECTED\"}" : out)
    }

    func stopSupervisor() throws {
        guard runningSupervisorPid() != nil else { return }
        let cli = binUrl("websharp").path
        guard fm.isExecutableFile(atPath: cli) else { return }
        let (code, _) = runProcess(cli, ["shutdown", "--json"], timeoutSec: 5.0)
        if code != 0 {
            throw NSError(domain: "WebSharp", code: 1, userInfo: [
                NSLocalizedDescriptionKey: L(
                    "当前服务仍在使用。请先断开网页连接并等待本机任务完成。",
                    "Web# runtime is still in use. Disconnect open web sessions and wait for tasks to finish."
                )
            ])
        }
        for _ in 0..<25 {
            if runningSupervisorPid() == nil { return }
            Thread.sleep(forTimeInterval: 0.1)
        }
    }

    func startSupervisor() throws {
        if runDoctorJson().0 { return }
        let sup = binUrl("supervisor")
        guard fm.isExecutableFile(atPath: sup.path) else {
            throw NSError(domain: "WebSharp", code: 2, userInfo: [
                NSLocalizedDescriptionKey: L("未找到 Runtime 可执行文件，请重新安装。", "Runtime binary missing; please reinstall.")
            ])
        }
        let p = Process()
        p.executableURL = sup
        p.currentDirectoryURL = rootDir.appendingPathComponent("bin", isDirectory: true)
        p.standardInput = FileHandle.nullDevice
        p.standardOutput = FileHandle.nullDevice
        p.standardError = FileHandle.nullDevice
        try p.run()
        for _ in 0..<30 {
            Thread.sleep(forTimeInterval: 0.2)
            if runDoctorJson().0 { return }
        }
        throw NSError(domain: "WebSharp", code: 3, userInfo: [
            NSLocalizedDescriptionKey: L("运行时未响应，请重试。", "Web# runtime did not respond. Please retry.")
        ])
    }

    func writeLaunchAgent(enabled: Bool) {
        if enabled {
            let plist = """
            <?xml version="1.0" encoding="UTF-8"?>
            <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
            <plist version="1.0">
            <dict>
              <key>Label</key>
              <string>dev.websharp.supervisor</string>
              <key>ProgramArguments</key>
              <array>
                <string>\(binUrl("supervisor").path)</string>
              </array>
              <key>RunAtLoad</key>
              <true/>
              <key>KeepAlive</key>
              <false/>
            </dict>
            </plist>
            """
            try? fm.createDirectory(at: plistUrl.deletingLastPathComponent(), withIntermediateDirectories: true)
            try? plist.write(to: plistUrl, atomically: true, encoding: .utf8)
            _ = runProcess("/bin/launchctl", ["unload", plistUrl.path], timeoutSec: 3.0)
            _ = runProcess("/bin/launchctl", ["load", plistUrl.path], timeoutSec: 3.0)
        } else {
            if fm.fileExists(atPath: plistUrl.path) {
                _ = runProcess("/bin/launchctl", ["unload", plistUrl.path], timeoutSec: 3.0)
                try? fm.removeItem(at: plistUrl)
            }
        }
    }

    func randomHex(_ bytes: Int) -> String {
        var buf = [UInt8](repeating: 0, count: bytes)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes, &buf)
        return buf.map { String(format: "%02x", $0) }.joined()
    }

    func syncBrowserManifests(enabledBrowsers: Set<String>) throws {
        let hostBin = binUrl("websharp-host").path
        let chromiumManifestUrl = configUrl("chromium")
        let firefoxManifestUrl = configUrl(kHostName)

        let enabledChromiumOrigins: [String] = ["Chrome", "Edge", "Opera"].compactMap { b in
            guard enabledBrowsers.contains(b), let id = kBrowserIds[b] else { return nil }
            return "chrome-extension://\(id)/"
        }
        if !enabledChromiumOrigins.isEmpty {
            let manifest: [String: Any] = [
                "name": kHostName,
                "description": "Web# Native Host",
                "path": hostBin,
                "type": "stdio",
                "allowed_origins": enabledChromiumOrigins
            ]
            try saveJson(manifest, to: chromiumManifestUrl)
        } else {
            try? fm.removeItem(at: chromiumManifestUrl)
        }

        for b in ["Chrome", "Edge", "Opera"] {
            for target in nativeHostPaths(for: b) {
                if enabledBrowsers.contains(b), let id = kBrowserIds[b] {
                    let m: [String: Any] = [
                        "name": kHostName,
                        "description": "Web# Native Host",
                        "path": hostBin,
                        "type": "stdio",
                        "allowed_origins": ["chrome-extension://\(id)/"]
                    ]
                    try saveJson(m, to: target)
                } else {
                    try? fm.removeItem(at: target)
                }
            }
        }

        if enabledBrowsers.contains("Firefox") {
            let ffManifest: [String: Any] = [
                "name": kHostName,
                "description": "Web# Native Host",
                "path": hostBin,
                "type": "stdio",
                "allowed_extensions": [kFirefoxGecko]
            ]
            try saveJson(ffManifest, to: firefoxManifestUrl)
            for target in nativeHostPaths(for: "Firefox") {
                try fm.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
                try? fm.removeItem(at: target)
                try fm.createSymbolicLink(at: target, withDestinationURL: firefoxManifestUrl)
            }
        } else {
            for target in nativeHostPaths(for: "Firefox") {
                try? fm.removeItem(at: target)
            }
            try? fm.removeItem(at: firefoxManifestUrl)
        }
    }

    func installAll(loginAutoStart: Bool, idleSleep: Bool) throws {
        for sub in ["bin", "config", "state", "spool", "extensions"] {
            let d = rootDir.appendingPathComponent(sub, isDirectory: true)
            try fm.createDirectory(at: d, withIntermediateDirectories: true)
        }
        try? fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: rootDir.path)
        try? fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: rootDir.appendingPathComponent("state").path)
        try? fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: rootDir.appendingPathComponent("config").path)

        try stopSupervisor()

        for bin in ["websharp", "supervisor", "websharp-host", "websharp-backend"] {
            let src = bundleMacOS.appendingPathComponent(bin)
            if fm.fileExists(atPath: src.path) {
                let dst = binUrl(bin)
                try? fm.removeItem(at: dst)
                try fm.copyItem(at: src, to: dst)
                try? fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: dst.path)
            }
        }

        let extSrc = bundleResources.appendingPathComponent("extensions", isDirectory: true)
        let extDst = rootDir.appendingPathComponent("extensions", isDirectory: true)
        if fm.fileExists(atPath: extSrc.path) {
            try? fm.removeItem(at: extDst)
            try fm.copyItem(at: extSrc, to: extDst)
        }

        var cfg = readConfig() ?? [:]
        if cfg["secret"] == nil { cfg["secret"] = randomHex(32) }
        if cfg["socket"] == nil { cfg["socket"] = rootDir.appendingPathComponent("state/supervisor.sock").path }

        var detected = Set(kDisplayOrder.filter { isBrowserInstalled($0) })
        if detected.isEmpty { detected = Set(["Firefox", "Safari", "Chrome"]) }
        try syncBrowserManifests(enabledBrowsers: detected)

        let origins = ["Chrome", "Edge", "Opera"].compactMap { b -> String? in
            guard detected.contains(b), let id = kBrowserIds[b] else { return nil }
            return "chrome-extension://\(id)/"
        }
        cfg["browsers"] = Array(detected)
        cfg["origins"] = origins
        cfg["firefox"] = detected.contains("Firefox")
        cfg["opera"] = detected.contains("Opera")
        cfg["safari"] = detected.contains("Safari")
        cfg["autoStart"] = true
        cfg["loginAutoStart"] = loginAutoStart
        cfg["idleSleep"] = idleSleep
        if cfg["idleSleepMinutes"] == nil { cfg["idleSleepMinutes"] = 10 }
        if cfg["langPref"] == nil { cfg["langPref"] = "auto" }
        cfg["version"] = kVersion

        try saveJson(cfg, to: configUrl("install"), mode: 0o600)
        writeLaunchAgent(enabled: loginAutoStart)
        try startSupervisor()
    }

    func setBrowser(_ browser: String, enabled: Bool) throws {
        guard var cfg = readConfig(), isInstalled else {
            throw NSError(domain: "WebSharp", code: 4, userInfo: [
                NSLocalizedDescriptionKey: L("请先安装 Web# Runtime。", "Install Web# Runtime first.")
            ])
        }
        var set = Set((cfg["browsers"] as? [String]) ?? [])
        if enabled { set.insert(browser) } else { set.remove(browser) }
        try syncBrowserManifests(enabledBrowsers: set)

        let origins = ["Chrome", "Edge", "Opera"].compactMap { b -> String? in
            guard set.contains(b), let id = kBrowserIds[b] else { return nil }
            return "chrome-extension://\(id)/"
        }
        cfg["browsers"] = Array(set)
        cfg["origins"] = origins
        cfg["firefox"] = set.contains("Firefox")
        cfg["opera"] = set.contains("Opera")
        cfg["safari"] = set.contains("Safari")
        try saveJson(cfg, to: configUrl("install"), mode: 0o600)
    }

    func bridgeAllDetected() throws {
        var targets = kDisplayOrder.filter { isBrowserInstalled($0) }
        if targets.isEmpty { targets = kDisplayOrder }
        for b in targets { try setBrowser(b, enabled: true) }
    }

    func setOption(key: String, value: Any) throws {
        guard var cfg = readConfig() else { return }
        if key == "loginAutoStart", let b = value as? Bool {
            cfg["loginAutoStart"] = b
            try saveJson(cfg, to: configUrl("install"), mode: 0o600)
            writeLaunchAgent(enabled: b)
        } else if key == "idleSleep", let b = value as? Bool {
            cfg["idleSleep"] = b
            if cfg["idleSleepMinutes"] == nil { cfg["idleSleepMinutes"] = 10 }
            try saveJson(cfg, to: configUrl("install"), mode: 0o600)
        } else if key == "langPref", let s = value as? String, ["auto", "zh", "en"].contains(s) {
            cfg["langPref"] = s
            try saveJson(cfg, to: configUrl("install"), mode: 0o600)
        }
    }

    func uninstall(keepGrants: Bool) throws {
        try stopSupervisor()
        writeLaunchAgent(enabled: false)
        try syncBrowserManifests(enabledBrowsers: [])

        for sub in ["bin", "extensions", "spool"] {
            try? fm.removeItem(at: rootDir.appendingPathComponent(sub))
        }
        if keepGrants {
            if var cfg = readConfig() {
                cfg["browsers"] = []
                cfg["origins"] = []
                cfg["firefox"] = false
                cfg["opera"] = false
                cfg["safari"] = false
                try? saveJson(cfg, to: configUrl("install"), mode: 0o600)
            }
        } else {
            try? fm.removeItem(at: rootDir)
        }
    }

    func checkLatestRelease() throws -> (String, String) {
        guard let url = URL(string: kReleasesApi) else { return ("", kReleasesPage) }
        var req = URLRequest(url: url, timeoutInterval: 8.0)
        req.setValue("WebSharp-Manager/\(kVersion)", forHTTPHeaderField: "User-Agent")
        req.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
        let sem = DispatchSemaphore(value: 0)
        var outVer = ""
        var outUrl = kReleasesPage
        var outErr: Error?
        URLSession.shared.dataTask(with: req) { data, _, err in
            defer { sem.signal() }
            if let err = err { outErr = err; return }
            guard let data = data,
                  let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }
            if let tag = obj["tag_name"] as? String {
                outVer = tag.hasPrefix("v") || tag.hasPrefix("V") ? String(tag.dropFirst()) : tag
            }
            if let html = obj["html_url"] as? String, !html.isEmpty {
                outUrl = html
            }
        }.resume()
        _ = sem.wait(timeout: .now() + 9.0)
        if let err = outErr { throw err }
        return (outVer, outUrl)
    }

    func storeUrl(for browser: String) -> String {
        switch browser {
        case "Firefox": return "https://addons.mozilla.org/firefox/search/?q=WebSharp"
        case "Edge": return "https://microsoftedge.microsoft.com/addons/search/WebSharp"
        case "Chrome": return "https://chromewebstore.google.com/search/WebSharp"
        default: return kReleasesPage
        }
    }

    func snapshot(dark: Bool, latestVersion: String, releaseUrl: String) -> [String: Any] {
        let cfg = readConfig()
        let installed = isInstalled
        let running = installed && runningSupervisorPid() != nil
        let bridgedSet = Set((cfg?["browsers"] as? [String]) ?? [])
        let browsers: [[String: Any]] = kDisplayOrder.map { b in
            return [
                "id": b,
                "name": b,
                "detected": isBrowserInstalled(b),
                "bridged": installed && bridgedSet.contains(b)
            ]
        }
        var snap: [String: Any] = [
            "platform": "macos",
            "dark": dark,
            "sysLang": isZhLocale() ? "zh" : "en",
            "installed": installed,
            "running": running,
            "version": installed ? ((cfg?["version"] as? String) ?? kVersion) : kVersion,
            "bundledVersion": kVersion,
            "memoryMb": running ? supervisorMemoryMb() : 0.0,
            "rootPath": rootDir.path,
            "loginAutoStart": fm.fileExists(atPath: plistUrl.path),
            "idleSleep": (cfg?["idleSleep"] as? Bool) ?? true,
            "langPref": (cfg?["langPref"] as? String) ?? "auto",
            "browsers": browsers
        ]
        if !latestVersion.isEmpty { snap["latestVersion"] = latestVersion }
        if !releaseUrl.isEmpty { snap["releaseUrl"] = releaseUrl }
        return snap
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate, WKScriptMessageHandler, WKNavigationDelegate {
    var window: NSWindow!
    var webView: WKWebView!
    let manager = MacRuntimeManager()
    let workQueue = DispatchQueue(label: "dev.websharp.manager.work")
    var latestVersion = ""
    var releaseUrl = ""

    func isDarkMode() -> Bool {
        return NSApp.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        return true
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        setupMenus()
        let config = WKWebViewConfiguration()
        config.userContentController.add(self, name: "websharp")
        config.preferences.setValue(false, forKey: "developerExtrasEnabled")

        let rect = NSRect(x: 0, y: 0, width: 880, height: 580)
        window = NSWindow(
            contentRect: rect,
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.title = "Web#"
        window.minSize = NSSize(width: 740, height: 480)
        window.center()

        webView = WKWebView(frame: rect, configuration: config)
        webView.navigationDelegate = self
        webView.autoresizingMask = [.width, .height]
        window.contentView = webView

        if let htmlUrl = Bundle.main.url(forResource: "manager-ui", withExtension: "html"),
           let html = try? String(contentsOf: htmlUrl, encoding: .utf8) {
            webView.loadHTMLString(html, baseURL: nil)
        } else {
            webView.loadHTMLString("<html><body style='font-family:-apple-system;padding:32px'>Web# UI resource missing.</body></html>", baseURL: nil)
        }

        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func setupMenus() {
        let mainMenu = NSMenu()
        let appItem = NSMenuItem()
        mainMenu.addItem(appItem)
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: L("退出 Web#", "Quit Web#"), action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = appMenu

        let editItem = NSMenuItem()
        mainMenu.addItem(editItem)
        let editMenu = NSMenu(title: "Edit")
        editMenu.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editItem.submenu = editMenu
        NSApp.mainMenu = mainMenu
    }

    func sendReply(id: String, ok: Bool, message: String? = nil, error: String? = nil, state: [String: Any]? = nil) {
        var payload: [String: Any] = ["type": "reply", "id": id, "ok": ok]
        if let message = message, !message.isEmpty { payload["message"] = message }
        if let error = error, !error.isEmpty { payload["error"] = error }
        if let state = state { payload["state"] = state }
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let jsonStr = String(data: data, encoding: .utf8) else { return }
        DispatchQueue.main.async { [weak self] in
            self?.webView?.evaluateJavaScript("window.__websharpReceive(\(jsonStr))", completionHandler: nil)
        }
    }

    func openUrl(_ raw: String) {
        if let url = URL(string: raw) {
            NSWorkspace.shared.open(url)
        }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any],
              let action = body["action"] as? String else { return }
        let id = (body["id"] as? String) ?? ""
        let dark = isDarkMode()

        switch action {
        case "ready", "poll":
            workQueue.async {
                let snap = self.manager.snapshot(dark: dark, latestVersion: self.latestVersion, releaseUrl: self.releaseUrl)
                self.sendReply(id: id, ok: true, state: snap)
            }
        case "openStudio":
            openUrl(kStudioUrl)
            sendReply(id: id, ok: true)
        case "openRelease":
            let u = (body["url"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? kReleasesPage
            openUrl(u)
            sendReply(id: id, ok: true)
        case "openDir":
            try? manager.fm.createDirectory(at: manager.rootDir, withIntermediateDirectories: true)
            NSWorkspace.shared.open(manager.rootDir)
            sendReply(id: id, ok: true)
        case "openStore":
            let b = (body["browser"] as? String) ?? ""
            if b == "Safari" {
                NSWorkspace.shared.open(URL(fileURLWithPath: "/Applications/Safari.app"))
            } else {
                openUrl(manager.storeUrl(for: b))
            }
            sendReply(id: id, ok: true)
        case "openLocalExt":
            let b = (body["browser"] as? String) ?? ""
            if b == "Safari" {
                NSWorkspace.shared.open(URL(fileURLWithPath: "/Applications/Safari.app"))
                sendReply(id: id, ok: true, message: L("请在 Safari 设置 → 扩展中勾选 Web#", "Enable Web# in Safari Settings → Extensions"))
            } else if b == "Firefox" {
                let xpi = manager.rootDir.appendingPathComponent("extensions/websharp-firefox.xpi")
                if manager.fm.fileExists(atPath: xpi.path) {
                    NSWorkspace.shared.activateFileViewerSelecting([xpi])
                } else {
                    NSWorkspace.shared.open(manager.rootDir.appendingPathComponent("extensions"))
                }
                sendReply(id: id, ok: true, message: L("已定位本地 .xpi 目录", "Located local .xpi folder"))
            } else {
                let extDir = manager.rootDir.appendingPathComponent("extensions/chromium")
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(extDir.path, forType: .string)
                NSWorkspace.shared.open(extDir)
                sendReply(id: id, ok: true, message: L("已复制扩展目录并在 Finder 打开", "Copied extension folder path and opened in Finder"))
            }
        case "copyDiag":
            workQueue.async {
                let (_, diag) = self.manager.runDoctorJson()
                DispatchQueue.main.async {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(diag, forType: .string)
                    self.sendReply(id: id, ok: true)
                }
            }
        case "setOpt":
            let key = (body["key"] as? String) ?? ""
            let val = body["value"] as Any
            workQueue.async {
                do {
                    try self.manager.setOption(key: key, value: val)
                    let snap = self.manager.snapshot(dark: dark, latestVersion: self.latestVersion, releaseUrl: self.releaseUrl)
                    self.sendReply(id: id, ok: true, state: snap)
                } catch {
                    let snap = self.manager.snapshot(dark: dark, latestVersion: self.latestVersion, releaseUrl: self.releaseUrl)
                    self.sendReply(id: id, ok: false, error: error.localizedDescription, state: snap)
                }
            }
        case "install":
            let loginStart = (body["loginAutoStart"] as? Bool) ?? false
            let idleSleep = (body["idleSleep"] as? Bool) ?? true
            workQueue.async {
                do {
                    try self.manager.installAll(loginAutoStart: loginStart, idleSleep: idleSleep)
                    let snap = self.manager.snapshot(dark: dark, latestVersion: self.latestVersion, releaseUrl: self.releaseUrl)
                    self.sendReply(id: id, ok: true, state: snap)
                } catch {
                    let snap = self.manager.snapshot(dark: dark, latestVersion: self.latestVersion, releaseUrl: self.releaseUrl)
                    self.sendReply(id: id, ok: false, error: error.localizedDescription, state: snap)
                }
            }
        case "start":
            workQueue.async {
                do {
                    try self.manager.startSupervisor()
                    let snap = self.manager.snapshot(dark: dark, latestVersion: self.latestVersion, releaseUrl: self.releaseUrl)
                    self.sendReply(id: id, ok: true, state: snap)
                } catch {
                    let snap = self.manager.snapshot(dark: dark, latestVersion: self.latestVersion, releaseUrl: self.releaseUrl)
                    self.sendReply(id: id, ok: false, error: error.localizedDescription, state: snap)
                }
            }
        case "restart":
            workQueue.async {
                do {
                    try self.manager.stopSupervisor()
                    try self.manager.startSupervisor()
                    let snap = self.manager.snapshot(dark: dark, latestVersion: self.latestVersion, releaseUrl: self.releaseUrl)
                    self.sendReply(id: id, ok: true, state: snap)
                } catch {
                    let snap = self.manager.snapshot(dark: dark, latestVersion: self.latestVersion, releaseUrl: self.releaseUrl)
                    self.sendReply(id: id, ok: false, error: error.localizedDescription, state: snap)
                }
            }
        case "sleep":
            workQueue.async {
                do {
                    try self.manager.stopSupervisor()
                    let snap = self.manager.snapshot(dark: dark, latestVersion: self.latestVersion, releaseUrl: self.releaseUrl)
                    self.sendReply(id: id, ok: true, state: snap)
                } catch {
                    let snap = self.manager.snapshot(dark: dark, latestVersion: self.latestVersion, releaseUrl: self.releaseUrl)
                    self.sendReply(id: id, ok: false, error: error.localizedDescription, state: snap)
                }
            }
        case "uninstall":
            let keepGrants = (body["keepGrants"] as? Bool) ?? true
            workQueue.async {
                do {
                    try self.manager.uninstall(keepGrants: keepGrants)
                    let snap = self.manager.snapshot(dark: dark, latestVersion: self.latestVersion, releaseUrl: self.releaseUrl)
                    self.sendReply(id: id, ok: true, state: snap)
                } catch {
                    let snap = self.manager.snapshot(dark: dark, latestVersion: self.latestVersion, releaseUrl: self.releaseUrl)
                    self.sendReply(id: id, ok: false, error: error.localizedDescription, state: snap)
                }
            }
        case "setBrowser":
            let b = (body["browser"] as? String) ?? ""
            let en = (body["enabled"] as? Bool) ?? true
            workQueue.async {
                do {
                    try self.manager.setBrowser(b, enabled: en)
                    let msg = en ? L("\(b) 已开启连接", "\(b) bridge enabled") : L("\(b) 已关闭连接", "\(b) bridge disabled")
                    let snap = self.manager.snapshot(dark: dark, latestVersion: self.latestVersion, releaseUrl: self.releaseUrl)
                    self.sendReply(id: id, ok: true, message: msg, state: snap)
                } catch {
                    let snap = self.manager.snapshot(dark: dark, latestVersion: self.latestVersion, releaseUrl: self.releaseUrl)
                    self.sendReply(id: id, ok: false, error: error.localizedDescription, state: snap)
                }
            }
        case "bridgeAll":
            workQueue.async {
                do {
                    try self.manager.bridgeAllDetected()
                    let snap = self.manager.snapshot(dark: dark, latestVersion: self.latestVersion, releaseUrl: self.releaseUrl)
                    self.sendReply(id: id, ok: true, state: snap)
                } catch {
                    let snap = self.manager.snapshot(dark: dark, latestVersion: self.latestVersion, releaseUrl: self.releaseUrl)
                    self.sendReply(id: id, ok: false, error: error.localizedDescription, state: snap)
                }
            }
        case "doctor":
            workQueue.async {
                let (ok, _) = self.manager.runDoctorJson()
                let msg = ok ? L("健康检查通过", "Health check passed") : L("服务未连接（可点击启动）", "Runtime is idle or disconnected")
                let snap = self.manager.snapshot(dark: dark, latestVersion: self.latestVersion, releaseUrl: self.releaseUrl)
                self.sendReply(id: id, ok: true, message: msg, state: snap)
            }
        case "checkUpdate":
            workQueue.async {
                do {
                    let (ver, url) = try self.manager.checkLatestRelease()
                    self.latestVersion = ver
                    self.releaseUrl = url
                    let snap = self.manager.snapshot(dark: dark, latestVersion: ver, releaseUrl: url)
                    let cur = (snap["version"] as? String) ?? kVersion
                    let msg = (!ver.isEmpty && ver != cur)
                        ? L("发现新版本 v\(ver)", "New version v\(ver) available")
                        : L("已是最新版本 v\(cur)", "Up to date (v\(cur))")
                    self.sendReply(id: id, ok: true, message: msg, state: snap)
                } catch {
                    let snap = self.manager.snapshot(dark: dark, latestVersion: self.latestVersion, releaseUrl: self.releaseUrl)
                    self.sendReply(id: id, ok: false, error: error.localizedDescription, state: snap)
                }
            }
        default:
            sendReply(id: id, ok: false, error: "Unknown action")
        }
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let delegate = AppDelegate()
app.delegate = delegate
app.run()

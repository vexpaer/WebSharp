import Cocoa
import Foundation
import Security
import WebKit

private let kVersion = "0.1.12"
private let kHostName = "dev.websharp.runtime"
private let kFirefoxGecko = "websharp@vexpaer.com"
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

    func missingCoreFiles() -> [String] {
        var missing: [String] = []
        if !fm.fileExists(atPath: configUrl("install").path) { missing.append("config/install.json") }
        if !fm.isExecutableFile(atPath: binUrl("supervisor").path) { missing.append("bin/supervisor") }
        if !fm.isExecutableFile(atPath: binUrl("websharp").path) { missing.append("bin/websharp") }
        if !fm.isExecutableFile(atPath: binUrl("websharp-host").path) { missing.append("bin/websharp-host") }
        return missing
    }

    var hasAnyBinary: Bool {
        return fm.fileExists(atPath: binUrl("supervisor").path)
            || fm.fileExists(atPath: binUrl("websharp").path)
            || fm.fileExists(atPath: binUrl("websharp-host").path)
    }

    var isInstalled: Bool {
        return missingCoreFiles().isEmpty
    }

    var isCorrupted: Bool {
        return !isInstalled && (hasAnyBinary || runningSupervisorPid() != nil)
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

    func stopSupervisor(allowForceIfBroken: Bool = true) throws {
        guard let pid = runningSupervisorPid() else { return }
        let cli = binUrl("websharp").path
        if !fm.isExecutableFile(atPath: cli) {
            if allowForceIfBroken {
                _ = runProcess("/bin/kill", ["-TERM", "\(pid)"], timeoutSec: 2.0)
                for _ in 0..<20 {
                    if runningSupervisorPid() == nil { return }
                    Thread.sleep(forTimeInterval: 0.1)
                }
                _ = runProcess("/bin/kill", ["-KILL", "\(pid)"], timeoutSec: 2.0)
                return
            }
            throw NSError(domain: "WebSharp", code: 1, userInfo: [
                NSLocalizedDescriptionKey: L("缺少 bin/websharp，请点击“修复”重新安装。", "Missing bin/websharp. Click Repair to reinstall.")
            ])
        }
        let (code, out) = runProcess(cli, ["shutdown", "--json"], timeoutSec: 5.0)
        if code != 0 {
            var errCode = ""
            if let data = out.data(using: .utf8),
               let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               let err = obj["error"] as? String {
                errCode = err
            }
            if errCode != "BUSY" && allowForceIfBroken && (errCode == "VERSION_MISMATCH" || errCode == "NOT_CONNECTED" || errCode.isEmpty) {
                _ = runProcess("/bin/kill", ["-TERM", "\(pid)"], timeoutSec: 2.0)
                for _ in 0..<20 {
                    if runningSupervisorPid() == nil { return }
                    Thread.sleep(forTimeInterval: 0.1)
                }
                _ = runProcess("/bin/kill", ["-KILL", "\(pid)"], timeoutSec: 2.0)
                return
            }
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
        let missing = missingCoreFiles()
        if !missing.isEmpty {
            throw NSError(domain: "WebSharp", code: 2, userInfo: [
                NSLocalizedDescriptionKey: L("安装文件不完整（缺少 \(missing.joined(separator: ", "))），请点击“修复”重新安装。", "Incomplete installation (missing \(missing.joined(separator: ", "))). Click Repair to reinstall.")
            ])
        }
        if runDoctorJson().0 { return }
        if runningSupervisorPid() != nil {
            try stopSupervisor(allowForceIfBroken: true)
        }
        let sup = binUrl("supervisor")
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
        for sub in ["bin", "config", "state", "spool", "extensions", "apps"] {
            let d = rootDir.appendingPathComponent(sub, isDirectory: true)
            try fm.createDirectory(at: d, withIntermediateDirectories: true)
        }
        try? fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: rootDir.path)
        try? fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: rootDir.appendingPathComponent("state").path)
        try? fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: rootDir.appendingPathComponent("config").path)
        try? fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: rootDir.appendingPathComponent("apps").path)

        try stopSupervisor()

        for bin in ["websharp", "supervisor", "websharp-host"] {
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

    final class NoRedirectDelegate: NSObject, URLSessionTaskDelegate {
        func urlSession(
            _ session: URLSession,
            task: URLSessionTask,
            willPerformHTTPRedirection response: HTTPURLResponse,
            newRequest request: URLRequest,
            completionHandler: @escaping (URLRequest?) -> Void
        ) {
            completionHandler(nil)
        }
    }

    static func parseReleaseTagUrl(_ rawUrl: String) -> (String, String)? {
        let trimmed = rawUrl.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        let abs: String
        if let u = URL(string: trimmed), u.scheme != nil {
            abs = u.absoluteString
        } else if let base = URL(string: kReleasesPage), let u = URL(string: trimmed, relativeTo: base)?.absoluteURL {
            abs = u.absoluteString
        } else {
            abs = trimmed
        }
        guard let range = abs.range(of: "/releases/tag/", options: .caseInsensitive) else { return nil }
        var rest = String(abs[range.upperBound...])
        if let cut = rest.firstIndex(where: { $0 == "?" || $0 == "#" || $0 == "/" }) {
            rest = String(rest[..<cut])
        }
        rest = (rest.removingPercentEncoding ?? rest).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !rest.isEmpty else { return nil }
        let ver = (rest.hasPrefix("v") || rest.hasPrefix("V")) ? String(rest.dropFirst()) : rest
        return ver.isEmpty ? nil : (ver, abs)
    }

    func fetchRedirectRelease(method: String) -> (String, String)? {
        guard let url = URL(string: kReleasesPage) else { return nil }
        var req = URLRequest(url: url, timeoutInterval: 8.0)
        req.httpMethod = method
        req.setValue("WebSharp-Manager/\(kVersion)", forHTTPHeaderField: "User-Agent")
        let delegate = NoRedirectDelegate()
        let session = URLSession(configuration: .ephemeral, delegate: delegate, delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        let sem = DispatchSemaphore(value: 0)
        var parsed: (String, String)?
        session.dataTask(with: req) { _, resp, _ in
            defer { sem.signal() }
            if let http = resp as? HTTPURLResponse {
                if let loc = http.value(forHTTPHeaderField: "Location"), let res = Self.parseReleaseTagUrl(loc) {
                    parsed = res
                    return
                }
                if let finalUrl = http.url?.absoluteString, let res = Self.parseReleaseTagUrl(finalUrl) {
                    parsed = res
                }
            }
        }.resume()
        _ = sem.wait(timeout: .now() + 9.0)
        return parsed
    }

    func checkLatestRelease() throws -> (String, String) {
        if let res = fetchRedirectRelease(method: "HEAD") { return res }
        if let res = fetchRedirectRelease(method: "GET") { return res }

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

    func readStagedExtensionVersion(_ browser: String) -> String {
        if browser == "Firefox" || browser == "Safari" { return "" }
        let url = rootDir.appendingPathComponent("extensions/chromium/manifest.json")
        guard let data = try? Data(contentsOf: url),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let ver = obj["version"] as? String else { return "" }
        return ver
    }

    func inspectBrowserExtension(_ browser: String, targetVersion: String) -> (String, String, String) {
        let staged = readStagedExtensionVersion(browser)
        if browser == "Safari" { return ("unknown", "", "") }
        let appSup = homeDir.appendingPathComponent("Library/Application Support", isDirectory: true)
        if browser == "Firefox" {
            let profilesDir = appSup.appendingPathComponent("Firefox/Profiles", isDirectory: true)
            guard let dirs = try? fm.contentsOfDirectory(at: profilesDir, includingPropertiesForKeys: nil) else {
                return ("unknown", "", staged)
            }
            var parsedAny = false
            var foundAny = false
            var foundActive = false
            var foundVer = ""
            for d in dirs {
                let f = d.appendingPathComponent("extensions.json")
                guard let data = try? Data(contentsOf: f),
                      let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                      let addons = obj["addons"] as? [[String: Any]] else { continue }
                parsedAny = true
                for a in addons {
                    guard (a["id"] as? String)?.lowercased() == kFirefoxGecko.lowercased() else { continue }
                    let ver = (a["version"] as? String) ?? ""
                    let active = ((a["active"] as? Bool) ?? true) && !((a["userDisabled"] as? Bool) ?? false)
                    if !foundAny || (active && !foundActive) || (active && ver == targetVersion) {
                        foundAny = true
                        foundActive = active
                        foundVer = ver
                    }
                }
            }
            if !parsedAny { return ("unknown", "", staged) }
            if !foundAny { return ("not_installed", "", staged) }
            if !foundActive { return ("disabled", foundVer, staged) }
            return (foundVer == targetVersion ? "ok" : "outdated", foundVer, staged)
        }

        guard let expectedId = kBrowserIds[browser] else { return ("unknown", "", staged) }
        let userData: URL
        switch browser {
        case "Chrome": userData = appSup.appendingPathComponent("Google/Chrome", isDirectory: true)
        case "Edge": userData = appSup.appendingPathComponent("Microsoft Edge", isDirectory: true)
        case "Opera": userData = appSup.appendingPathComponent("com.operasoftware.Opera", isDirectory: true)
        default: return ("unknown", "", staged)
        }
        guard fm.fileExists(atPath: userData.path) else { return ("unknown", "", staged) }

        var profileDirs: [URL] = []
        if browser == "Opera" { profileDirs.append(userData) }
        if let subs = try? fm.contentsOfDirectory(at: userData, includingPropertiesForKeys: nil) {
            for sub in subs {
                let n = sub.lastPathComponent
                if n == "Default" || n.hasPrefix("Profile ") { profileDirs.append(sub) }
            }
        }
        var parsedAny = false
        var hasExpected = false
        var expVer = ""
        var expEnabled = false
        var expUnpacked = false
        var hasWrongId = false
        var wrongVer = ""

        for dir in profileDirs {
            for fn in ["Secure Preferences", "Preferences"] {
                let pf = dir.appendingPathComponent(fn)
                guard let data = try? Data(contentsOf: pf),
                      let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { continue }
                parsedAny = true
                guard let exts = obj["extensions"] as? [String: Any],
                      let settings = exts["settings"] as? [String: Any] else { continue }
                for (id, raw) in settings {
                    guard let entry = raw as? [String: Any],
                          let manifest = entry["manifest"] as? [String: Any] else { continue }
                    let ver = (manifest["version"] as? String) ?? ""
                    let state = (entry["state"] as? Int) ?? 1
                    let loc = (entry["location"] as? Int) ?? 0
                    let enabled = state == 1
                    let unpacked = loc == 4
                    if id.lowercased() == expectedId.lowercased() {
                        if !hasExpected || (enabled && !expEnabled) || (enabled && ver == targetVersion) {
                            hasExpected = true
                            expVer = ver
                            expEnabled = enabled
                            expUnpacked = unpacked
                        }
                    } else {
                        let name = (manifest["name"] as? String) ?? ""
                        let desc = (manifest["description"] as? String) ?? ""
                        if name.caseInsensitiveCompare("Web#") == .orderedSame
                            || name.caseInsensitiveCompare("WebSharp") == .orderedSame
                            || desc.range(of: "Web# runtime", options: .caseInsensitive) != nil {
                            if !hasWrongId || enabled {
                                hasWrongId = true
                                wrongVer = ver
                            }
                        }
                    }
                }
            }
        }
        if !parsedAny { return ("unknown", "", staged) }
        if hasExpected {
            if !expEnabled { return ("disabled", expVer, staged) }
            if !targetVersion.isEmpty && expVer == targetVersion { return ("ok", expVer, staged) }
            if expUnpacked && !staged.isEmpty && staged == targetVersion && expVer != targetVersion {
                return ("reload_needed", expVer, staged)
            }
            return ("outdated", expVer, staged)
        }
        if hasWrongId { return ("wrong_id", wrongVer, staged) }
        return ("not_installed", "", staged)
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
        let missing = missingCoreFiles()
        let installed = missing.isEmpty
        let runningProc = runningSupervisorPid() != nil
        let corrupted = !installed && (hasAnyBinary || runningProc)
        let running = installed && runningProc

        var healthy = false
        var doctorError = ""
        var liveVersion = ""
        if installed && running {
            let (ok, raw) = runDoctorJson()
            healthy = ok
            if let data = raw.data(using: .utf8),
               let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                doctorError = (obj["error"] as? String) ?? ""
                if let hello = obj["hello"] as? [String: Any] {
                    if let res = hello["result"] as? [String: Any], let v = res["version"] as? String {
                        liveVersion = v
                    } else if let v = hello["version"] as? String {
                        liveVersion = v
                    }
                }
            }
            if !healthy && doctorError.isEmpty { doctorError = "NOT_CONNECTED" }
        } else if corrupted {
            doctorError = "NOT_INSTALLED"
        }

        let cfgVer = (cfg?["version"] as? String) ?? ""
        var reportedVersion = installed ? (!liveVersion.isEmpty ? liveVersion : cfgVer) : (corrupted ? cfgVer : kVersion)
        if installed && reportedVersion.isEmpty { reportedVersion = "0.1.0" }
        let needsRepair = corrupted || (installed && running && !healthy)
        let targetExtVer = !reportedVersion.isEmpty ? reportedVersion : kVersion

        let bridgedSet = Set((cfg?["browsers"] as? [String]) ?? [])
        let browsers: [[String: Any]] = kDisplayOrder.map { b in
            let (extStatus, extVersion, stagedVersion) = inspectBrowserExtension(b, targetVersion: targetExtVer)
            return [
                "id": b,
                "name": b,
                "detected": isBrowserInstalled(b),
                "bridged": installed && bridgedSet.contains(b),
                "extStatus": extStatus,
                "extVersion": extVersion,
                "stagedVersion": stagedVersion
            ]
        }
        var snap: [String: Any] = [
            "platform": "macos",
            "dark": dark,
            "sysLang": isZhLocale() ? "zh" : "en",
            "installed": installed,
            "corrupted": corrupted,
            "missingFiles": corrupted ? missing : [],
            "needsRepair": needsRepair,
            "running": running || (corrupted && runningProc),
            "healthy": healthy,
            "doctorError": doctorError,
            "version": reportedVersion,
            "bundledVersion": kVersion,
            "memoryMb": runningProc ? supervisorMemoryMb() : 0.0,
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
                let (ok, raw) = self.manager.runDoctorJson()
                let snap = self.manager.snapshot(dark: dark, latestVersion: self.latestVersion, releaseUrl: self.releaseUrl)
                if ok {
                    self.sendReply(id: id, ok: true, message: L("健康检查通过", "Health check passed"), state: snap)
                } else if raw.contains("VERSION_MISMATCH") {
                    self.sendReply(id: id, ok: false, error: L("运行中的服务协议版本不匹配，请点击“立即更新”或“重启”。", "Running runtime protocol mismatch. Click Update or Restart."), state: snap)
                } else if raw.contains("NOT_INSTALLED") {
                    self.sendReply(id: id, ok: false, error: L("安装文件不完整，请点击“修复”重新安装。", "Installation is incomplete. Click Repair to reinstall."), state: snap)
                } else {
                    self.sendReply(id: id, ok: true, message: L("服务未连接（可点击启动）", "Runtime is idle or disconnected"), state: snap)
                }
            }
        case "checkUpdate":
            workQueue.async {
                do {
                    let (ver, url) = try self.manager.checkLatestRelease()
                    self.latestVersion = ver
                    self.releaseUrl = url
                    let snap = self.manager.snapshot(dark: dark, latestVersion: ver, releaseUrl: url)
                    let curRaw = (snap["version"] as? String) ?? ""
                    let cur = curRaw.isEmpty ? kVersion : curRaw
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

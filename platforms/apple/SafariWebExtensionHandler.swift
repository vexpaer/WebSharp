import Foundation
import SafariServices

/// Shared Safari Web Extension native messaging handler for macOS and iOS.
///
/// - On **macOS**: forwards length-prefixed Protocol v2 frames to `positron-host --safari dev.positron.runtime.SafariExtension`
///   (which connects to the local Rust `supervisor` over a 0600 Unix Domain Socket).
/// - On **iOS**: evaluates requests directly inside the embedded Rust `MobileRuntime`
///   (App Group container + Document Picker Security-Scoped Bookmarks + optional
///   encrypted Desktop Relay).
final class SafariWebExtensionHandler: NSObject, NSExtensionRequestHandling {
    private static let appGroupId = "group.dev.positron.runtime"
    private static let safariBundleId = "dev.positron.runtime.SafariExtension"

    func beginRequest(with context: NSExtensionContext) {
        let item = context.inputItems.first as? NSExtensionItem
        let rawMessage = item?.userInfo?[SFExtensionMessageKey]
        let response = NSExtensionItem()

        guard
            let dict = rawMessage as? [String: Any],
            let payload = try? JSONSerialization.data(withJSONObject: dict)
        else {
            response.userInfo = [
                SFExtensionMessageKey: [
                    "ok": false,
                    "error": ["code": "INVALID_ARGUMENT"]
                ]
            ]
            context.completeRequest(returningItems: [response], completionHandler: nil)
            return
        }

        #if os(macOS)
        let reply = Self.forwardToMacSupervisor(payload: payload)
        #else
        let origin = (dict["origin"] as? String) ?? "https://safari.ios"
        let reply = Self.evaluateInMobileCore(origin: origin, payload: payload)
        #endif

        response.userInfo = [SFExtensionMessageKey: reply]
        context.completeRequest(returningItems: [response], completionHandler: nil)
    }

    #if os(macOS)
    private static func forwardToMacSupervisor(payload: Data) -> [String: Any] {
        let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
        let hostBin = appSupport
            .appendingPathComponent("Positron/bin/positron-host")

        let process = Process()
        process.executableURL = hostBin
        process.arguments = ["--safari", safariBundleId]

        let stdinPipe = Pipe()
        let stdoutPipe = Pipe()
        process.standardInput = stdinPipe
        process.standardOutput = stdoutPipe

        do {
            try process.run()
            var len = UInt32(payload.count).littleEndian
            let header = Data(bytes: &len, count: 4)
            stdinPipe.fileHandleForWriting.write(header)
            stdinPipe.fileHandleForWriting.write(payload)
            try stdinPipe.fileHandleForWriting.close()

            let lenData = stdoutPipe.fileHandleForReading.readData(ofLength: 4)
            guard lenData.count == 4 else {
                return ["ok": false, "error": ["code": "HOST_MISSING"]]
            }
            let replyLen = lenData.withUnsafeBytes { $0.load(as: UInt32.self).littleEndian }
            let body = stdoutPipe.fileHandleForReading.readData(ofLength: Int(replyLen))
            if let json = try JSONSerialization.jsonObject(with: body) as? [String: Any] {
                return json
            }
            return ["ok": false, "error": ["code": "IO_ERROR"]]
        } catch {
            return ["ok": false, "error": ["code": "HOST_MISSING"]]
        }
    }
    #else
    private static let mobileQueue = DispatchQueue(label: "dev.positron.mobile.core")
    private static var runtimePtr: OpaquePointer?

    private static func evaluateInMobileCore(origin: String, payload: Data) -> [String: Any] {
        return mobileQueue.sync {
            if runtimePtr == nil {
                let container = FileManager.default
                    .containerURL(forSecurityApplicationGroupIdentifier: appGroupId)?
                    .path ?? NSTemporaryDirectory()
                runtimePtr = "ios".withCString { plat in
                    container.withCString { home in
                        positron_mobile_create(plat, home)
                    }
                }
            }
            guard let rt = runtimePtr, let rawJson = String(data: payload, encoding: .utf8) else {
                return ["ok": false, "error": ["code": "NOT_CONNECTED"]]
            }
            let outPtr: UnsafeMutablePointer<CChar>? = origin.withCString { o in
                rawJson.withCString { req in
                    positron_mobile_handle_json(rt, o, req)
                }
            }
            guard let ptr = outPtr else {
                return ["ok": false, "error": ["code": "IO_ERROR"]]
            }
            defer { positron_mobile_free_string(ptr) }
            let str = String(cString: ptr)
            if let data = str.data(using: .utf8),
               let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                return json
            }
            return ["ok": false, "error": ["code": "IO_ERROR"]]
        }
    }
    #endif
}

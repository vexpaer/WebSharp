# WebSharp Apple Container (macOS Safari + iOS Safari)

This directory contains the thin Swift native bridge for **Safari on macOS** and **Safari on iOS**, sharing the exact same `dist/safari/` MV3 Web Extension built by `pnpm build:web`.

## Architecture

- **macOS (`WebSharp.app`)**:
  - Embeds `dist/safari/` as a Safari Web Extension (`dev.websharp.runtime.SafariExtension`).
  - `SafariWebExtensionHandler.swift` forwards Protocol v2 native messages directly to `~/Library/Application Support/WebSharp/bin/websharp-host --safari dev.websharp.runtime.SafariExtension`.
  - Managed child processes run under **macOS Seatbelt / App Sandbox** (`crates/runtime/src/platform/macos.rs`) by default; users can opt trusted apps into unsandboxed mode in the Dashboard.
  - Packaged & notarized via `installer/macos-package.sh` (Developer ID + `xcrun notarytool`).

- **iOS (`WebSharp iOS`)**:
  - Links `libwebsharp.a` (compiled with `cargo build --release --target aarch64-apple-ios`) using the C-ABI header [`websharp_mobile.h`](./websharp_mobile.h).
  - Runs the shared Rust `MobileRuntime` inside the App Group (`group.dev.websharp.runtime`), storing user-selected files via [`DocumentBookmarkStore.swift`](./DocumentBookmarkStore.swift) (`selection:<id>`).
  - Honestly advertises iOS-safe capabilities (`fs.*`, `network.open`) and unlocks full desktop execution (`proc.start`, `terminal.open`, `artifact.ensure`) when paired to the user's desktop WebSharp Supervisor over an encrypted relay.

## Build Steps (Xcode 16+)

1. Run `pnpm build:web` from repo root to produce `dist/safari/`.
2. Generate the Safari Web Extension container project (first time):
   ```bash
   xcrun safari-web-extension-converter dist/safari \
     --project-location platforms/apple/XcodeProject \
     --app-name WebSharp \
     --bundle-identifier dev.websharp.runtime \
     --swift
   ```
3. Replace the generated `SafariWebExtensionHandler.swift` with [`SafariWebExtensionHandler.swift`](./SafariWebExtensionHandler.swift), include [`DocumentBookmarkStore.swift`](./DocumentBookmarkStore.swift) and [`websharp_mobile.h`](./websharp_mobile.h) (bridging header for iOS target), and enable App Group `group.dev.websharp.runtime`.
4. For macOS distribution, run `bash installer/macos-package.sh`.

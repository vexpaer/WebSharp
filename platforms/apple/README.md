# Positron Apple Container (macOS Safari + iOS Safari)

This directory contains the thin Swift native bridge for **Safari on macOS** and **Safari on iOS**, sharing the exact same `dist/safari/` MV3 Web Extension built by `pnpm build:web`.

## Architecture

- **macOS (`Positron.app`)**:
  - Embeds `dist/safari/` as a Safari Web Extension (`dev.positron.runtime.SafariExtension`).
  - `SafariWebExtensionHandler.swift` forwards Protocol v2 native messages directly to `~/Library/Application Support/Positron/bin/positron-host --safari dev.positron.runtime.SafariExtension`.
  - Managed child processes run under **macOS Seatbelt / App Sandbox** (`crates/runtime/src/platform/macos.rs`) by default; users can opt trusted apps into unsandboxed mode in the Dashboard.
  - Packaged & notarized via `installer/macos-package.sh` (Developer ID + `xcrun notarytool`).

- **iOS (`Positron iOS`)**:
  - Links `libpositron.a` (compiled with `cargo build --release --target aarch64-apple-ios`) using the C-ABI header [`positron_mobile.h`](./positron_mobile.h).
  - Runs the shared Rust `MobileRuntime` inside the App Group (`group.dev.positron.runtime`), storing user-selected files via [`DocumentBookmarkStore.swift`](./DocumentBookmarkStore.swift) (`selection:<id>`).
  - Honestly advertises iOS-safe capabilities (`fs.*`, `network.open`) and unlocks full desktop execution (`proc.start`, `terminal.open`, `artifact.ensure`) when paired to the user's desktop Positron Supervisor over an encrypted relay.

## Build Steps (Xcode 16+)

1. Run `pnpm build:web` from repo root to produce `dist/safari/`.
2. Generate the Safari Web Extension container project (first time):
   ```bash
   xcrun safari-web-extension-converter dist/safari \
     --project-location platforms/apple/XcodeProject \
     --app-name Positron \
     --bundle-identifier dev.positron.runtime \
     --swift
   ```
3. Replace the generated `SafariWebExtensionHandler.swift` with [`SafariWebExtensionHandler.swift`](./SafariWebExtensionHandler.swift), include [`DocumentBookmarkStore.swift`](./DocumentBookmarkStore.swift) and [`positron_mobile.h`](./positron_mobile.h) (bridging header for iOS target), and enable App Group `group.dev.positron.runtime`.
4. For macOS distribution, run `bash installer/macos-package.sh`.

# WebSharp Android Companion & Firefox Android

WebSharp supports **all major Android browsers** through two complementary paths that expose the exact same `@websharp/sdk` Protocol v2 surface:

1. **Firefox Android**: Installs [`dist/websharp-firefox.xpi`](../../dist/websharp-firefox.xpi) directly (`browser_specific_settings.gecko_android.strict_min_version = "140.0"`).
2. **Android Chrome / Edge / Opera** (which do not support WebExtensions): Runs against the lightweight **WebSharp Android Companion App** (`WebSharpCompanionService.kt`) listening on loopback `ws://127.0.0.1:<port>/companion` with a user-paired token and strict `Origin` check. Web apps pass `connect({ companion: { url, token } })` or rely on `globalThis.__WEBSHARP_COMPANION__` injected by the Companion launcher — **zero app business-logic changes required**.

## Building the Shared Rust Core for Android (`cargo-ndk`)

```bash
rustup target add aarch64-linux-android armv7-linux-androideabi x86_64-linux-android
cargo install cargo-ndk
cargo ndk -t arm64-v8a -t x86_64 -o platforms/android/app/src/main/jniLibs build -p websharp --lib --release
```

## Capabilities

- **Local Android Sandbox**: `fs.*` (`app`, `cache`, SAF `selection:<id>`), `artifact.ensure` / `remove` / `list` (verified NDK binaries & assets), `network.open`. Direct `root: "host"` is blocked with `SANDBOX_RESTRICTED`.
- **Encrypted Desktop Relay** (optional): Pair with your Windows / macOS / Linux desktop WebSharp Supervisor to transparently unlock `proc.start`, `terminal.open`, and desktop GPU compute from Android.

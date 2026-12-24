# Safari container

The Safari handler contains host integration code for macOS and the mobile C ABI on iOS. The embedding app is responsible for signing, entitlements and trusted browser identity. Building the JavaScript extension alone does not install a Safari app extension.

On iOS the Rust core advertises sessions, app storage and random file handles. A document bookmark is container data only. The web protocol currently exposes no iOS picker, network proxy, desktop relay or local process execution. See [the operation declarations](../../contracts/request.schema.json) and [the mobile runtime](../../crates/runtime/src/mobile.rs).

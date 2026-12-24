# Android container

The Kotlin service is a JNI integration skeleton. The Rust core exposes app storage, random file handles and artifacts through its [C ABI](../../crates/runtime/src/mobile.rs). See the [operation declarations](../../contracts/request.schema.json) for the Android subset.

The embedding app must supply a verified origin and an authenticated transport. This directory does not ship a paired Companion server, desktop relay, browser registration or a WebSharp file picker. Persisting a SAF URI in Android does not grant a web session access to it.

---
name: websharp-dev
description: Build new Web# (WebSharp) local-capable HTML apps or migrate Electron, Tauri, Python, and CLI tools into standalone single-HTML Web# apps using @websharp/sdk, PathRef, OS sandbox rules, and Ed25519 signing.
---

# Web# App Development & Migration Skill

Use this skill whenever the user wants to **create a new Web# web/HTML application**, **add local native capabilities to an existing web app**, or **migrate an Electron / Tauri / Python / Node desktop tool into a single-file HTML Web# app**.

## Core Architecture & Non-Negotiable Redlines

1. **Current SDK and runtime contract**:
   - The SDK package name is `@websharp/sdk` (local workspace or vendored SDK; exports `probe`, `connect`, `autoConnect`, `WebSharpError`).
   - Do **NOT** rename internal protocol names (`websharp.request`, `websharp.response`, `dev.websharp.runtime`, `WebSharpError` error codes).
   - Check optional features dynamically via `session.has("capability.name")` instead of branching on version numbers.
2. **Unified 3-Tier Local Access & OS Kernel Sandbox by Default**:
   - Every site starts in `localAccess: "sandbox"` (Windows AppContainer / macOS App Sandbox / Linux Landlock), confining BOTH file operations and program/terminal execution.
   - **Never** hardcode host absolute paths like `C:\Users\...` or `/Users/...` for normal storage.
   - Use `rt.fs.requestStorage()` (or first `app`/`cache` access) to allocate the site's isolated workspace folder, and `rt.fs.select(...)` (implicit directory picker authorization) to open a user-chosen workspace folder.
   - Only apps that genuinely require host-wide access (e.g., AI Agents, system utilities) should call `rt.access.requestGlobal()` inside a live user click/gesture handler (`USER_GESTURE_REQUIRED` otherwise), which prompts a sensitive confirmation.
3. **Progressive Enhancement**:
   - Apps MUST work cleanly in a plain browser without Web# installed (e.g., IndexedDB drafts, File API downloads, Canvas/WebAudio), and upgrade seamlessly when `autoConnect()` or `connect()` succeeds.
4. **Zero-Intrusion Extension Detection**:
   - Importing `@websharp/sdk` automatically announces passive presence to the Web# extension so the toolbar icon lights up without extra markup.
   - If the app **lazy-loads** `@websharp/sdk` only on button click, optionally add `<meta name="websharp" content="runtime">` in `<head>` so the extension recognizes the page immediately on load.
5. **Security Hygiene**:
   - Never persist raw API keys or secrets into `localStorage`.
   - Never pass untrusted user input directly into shell command strings; prefer `executable` + `args` arrays.
   - `fs.select()`, `terminal.open`, and `access.requestGlobal()` MUST be called inside a live user click/gesture handler (`USER_GESTURE_REQUIRED` otherwise).

---

## Verified `@websharp/sdk` API Surface (Do NOT Invent Methods)

### Connection & Lifecycle
- `probe(options?: ConnectOptions): Promise<ProbeResult>` — Side-effect-free millisecond check (`available`, `extensionInstalled`, `hostConnected`, `localAccess`, `capabilities`, `identity`).
- `connect(options?: ConnectOptions): Promise<Session>` — Opens a session.
- `autoConnect(update: (session: Session | undefined, mode: "basic" | "full" | "") => void): () => void` — Recommended lifecycle helper; handles reconnects, permission changes, and bfcache restore.
- `session.info(): Promise<SessionInfo>` (`localAccess: "none" | "sandbox" | "global"`, `storageGranted?: boolean`)
- `session.access.requestGlobal(): Promise<GlobalAccessResult>` — Requests sensitive `global` (unsandboxed) access inside a user gesture handler.
- `session.has(capability: string): boolean`
- `session.on("state" | "close" | "revoked", listener): () => void`
- `session.disconnect(): Promise<void>`

### Unified `PathRef` Model
```ts
type PathRef = {
  root: "app" | "cache" | "host" | `selection:${string}` | `artifact:${string}`;
  path: string;
};
```
- Use `{ root: "app", path: "data.json" }` for persistent isolated app workspace data (allocated after user approves storage via `rt.fs.requestStorage()` or first access).
- Use `{ root: "cache", path: "thumb.bin" }` for disposable caches.
- Use `const dir = await rt.fs.select({ kind: "directory", access: "readwrite" })` and **`rt.fs.child(dir.ref, "sub/file.txt")`** for user-selected files/folders (implicit authorization; choosing a folder from `none` directly enters `sandbox`). (There is NO `rt.fs.pickDir()`!)
- Use `root: "host"` ONLY when `info.localAccess === "global"`.

### Filesystem (`rt.fs`)
- `rt.fs.requestStorage(): Promise<WorkspaceStorage>` — Explicitly requests allocation of the site's isolated `app`/`cache` sandbox workspace folder.
- `rt.fs.select({ kind: "file" | "directory", access: "read" | "readwrite" | "create" }): Promise<{ ref: PathRef, displayPath: string, localAccess?: LocalAccess }>`
- `rt.fs.child(parent: PathRef, relativePath: string): PathRef`
- `rt.fs.list(ref, { cursor?, limit? }): Promise<{ items: FileEntry[]; next?: string }>`
- `rt.fs.stat(ref): Promise<FileEntry>`
- `rt.fs.read(ref, { offset?, length?, signal? }): Promise<ReadableStream<Uint8Array>>`
  - Convenience text read: `await new Response(await rt.fs.read(ref)).text()`
- `rt.fs.write(ref, { mode: "create" | "replace" | "append", signal? }): Promise<WritableStream<Uint8Array>>`
  - Convenience write: `await new Blob([text]).stream().pipeTo(await rt.fs.write(ref, { mode: "replace" }))`
- `rt.fs.open(ref, { mode?: "read" | "readwrite" | "create" | "truncate", signal? }): Promise<FileHandle>` (`fh.readAt(offset, length)`, `fh.writeAt(offset, data, opts)`, `fh.close()`)
- `rt.fs.mkdir(ref, { recursive? })`, `rt.fs.move(from, to, { replace? })`, `rt.fs.remove(ref, { recursive? })`
- `rt.fs.watch(ref, { recursive?, signal? }): AsyncIterable<{ kind: string; paths?: string[] }>`

### Unified Processes, Terminals & Resident Workers (`rt.proc`)
- `rt.proc.start(options: ProcStartOptions, call?: LaunchOptions): Promise<Proc>`
  - Options: `{ executable?: string | PathRef, args?: string[], shell?: "powershell"|"cmd"|"bash"|"wsl"|"sh"|"zsh", command?: string, cwd?: string | PathRef, env?, io?: "pipes"|"pty"|"framed", cols?, rows?, lifetime?: "session"|"persistent", singletonKey?: string, stdin?: "pipe"|"closed", timeoutMs?, window?: "default"|"native" }`
- `proc.output({ channel?, from?, follow?: boolean, signal? }): AsyncIterable<OutputEvent>`
- `proc.write(bytes | string)`, `proc.openStdin(signal?)`, `proc.closeStdin()`, `proc.resize(cols, rows)`, `proc.wait()`, `proc.stop({ force? })`
- `singletonKey` reuses a running process only in the same session with the same launch parameters and isolation mode. A conflicting launch returns `CONFLICT`.
- `rt.environment.inspect()` returns system metadata. Use `rt.environment.resolve(toolName)` to look up a specific tool.
- `rt.system.snapshot()` and `rt.system.watch(signal?)`

### Controlled Streaming HTTP (`rt.network`)
- `rt.network.fetch(url, { method?, headers?, bearer?, body?, redirect?: "error"|"same-origin", proxy?: "direct"|"system", signal? }): Promise<Response>`
- Allowed targets: canonical `https://` and loopback `http://127.0.0.1` / `http://localhost` / `http://[::1]`.
- Forbidden headers (`Cookie`, `Host`, `Origin`, `Proxy-*`, `Sec-*`) are rejected by the runtime.

### Decentralized Read-Only Artifacts (`rt.artifact`)
- `rt.artifact.ensure({ url, sha256, format?: "raw"|"zip", filename?, proxy? }): Promise<ArtifactInfo>` -> returns `info.ref` (`root: "artifact:<sha256>"`)
- `rt.artifact.list()`, `rt.artifact.remove(sha256)`

---

## Critical Platform Pitfalls to Avoid

1. **Windows 32,767-Char `CreateProcess` Limit**:
   - Never pass large inline scripts via PowerShell `-EncodedCommand` (UTF-16LE Base64 expands 2.67×; >12 KB fails with Win32 error 206).
   - Instead, launch with a tiny bootstrap command (< 400 chars) + `io: "pipes", stdin: "pipe", singletonKey: "..."`, and write the full script payload to `stdin` after start.
2. **Windows PowerShell 5.1 Compatibility**:
   - Do not assume PowerShell 7 (`pwsh`) is installed; if using C# via `Add-Type`, keep C# valid **C# 5.0** (no `$"..."`, no `?.`, no `out var`) so Windows PowerShell 5.1 compiles it cleanly.
3. **Single-HTML Script Escaping**:
   - When inlining bundled JS into `<script>...</script>`, always replace `/<\/script/gi` with `"<\\/script"`.
4. **Canonical Error Handling**:
   - Check `err instanceof WebSharpError` and branch on `err.code` (`NOT_CONNECTED`, `HOST_MISSING`, `USER_GESTURE_REQUIRED`, `INACTIVE_TAB`, `DENIED`, `SANDBOX_RESTRICTED`, `CANCELLED`, `BUSY`, `SESSION_EXPIRED`, `REVOKED`, `TOOL_MISSING`, `NOT_FOUND`, `IO_ERROR`). Display `err.message` for diagnostics.

---

## Single-HTML Build & Distribution Workflow

1. Start from `examples/minimal-single-html/` (Vite library IIFE bundle + inline CSS/JS into one zero-CDN `.html` file).
2. Add inline SVG favicon (`data:image/svg+xml,...`) and optional `<meta name="websharp" content="runtime">`.
3. Test both **without extension** (pure browser fallback) and **with Web# connected** (sandboxed `app` + `selection:*` + `proc` + `network`).
4. By default, identical local HTML files share permissions and private data by SHA-256. To preserve that identity across updates, optionally sign local releases with the same Ed25519 key and app ID. Generate the private key only once and keep it outside the project. HTTPS pages must confirm reuse of existing grants when their contents cannot be verified.
   ```bash
   websharp keygen --out dev.key
   websharp sign dist/app.html --key dev.key --app com.example.myapp
   websharp verify dist/app.html
   ```

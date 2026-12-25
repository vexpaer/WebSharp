# Security Policy · 安全策略

## Supported Versions / 支持版本

| Version | Supported |
| --- | --- |
| Current development revision (Protocol v4) | ✅ Yes / 支持 |

## Security Model & Trust Boundaries / 安全模型与信任边界

Web# gives **explicitly authorized** HTTPS websites and local HTML documents controlled access to local files, processes, terminals, and network requests through a browser extension + local Rust runtime. Please review these core invariants before filing a security report:

Web# 通过浏览器扩展与本机 Rust 运行时，为**经过用户明确授权**的 HTTPS 站点和本地 HTML 文档提供受控的文件、进程、终端与网络能力。提交漏洞前请了解以下核心边界：

1. **Unified 3-Tier Local Access & OS Kernel Sandbox by Default（三档本地访问与默认 OS 内核沙箱）**：
   - Every site uses a mutually exclusive 3-tier `localAccess` boundary (`"none"` / `"sandbox"` / `"global"`), defaulting to `"sandbox"` (Windows AppContainer, macOS Seatbelt, Linux Landlock). The sandbox uniformly confines **both** file operations and program/terminal execution to approved workspace storage (`app`/`cache`), content-addressed `artifact` cache, and user-picked `selection:*` directories.
   - Switching a site to `"global"` (sensitive permission) requires explicit user approval via a sensitive confirmation prompt (`access.global.request`) or manual toggle in the Extension Popup/Dashboard; `"none"` blocks both file and process access. **Never grant `full` or `global` to untrusted sites, public demos, or shared hosting domains.**
2. **Per-Origin & Local HTML Isolation（同源与本地 HTML 隔离）**：
   - Ordinary `https://` sites cannot silently obtain host capabilities; third-party/nested iframes, incognito windows, plain `http://`, and UNC paths are rejected.
   - Local `file://` apps use dual-mode identity (SHA-256 content hash or Ed25519 signature footer) so replacing an unsigned file does not silently hijack a signed app's identity. Unverified or external-script local HTML files cannot request or receive `global` access.
3. **In-Scope Vulnerabilities（有效安全漏洞范围）**：
   - Sandbox escapes from `sandbox` mode (AppContainer / Seatbelt / Landlock bypasses) or bypassing `none` local access.
   - Permission bypasses, cross-origin/cross-document grant leakage, or unauthorized elevation from `basic` / `sandbox` to `full` / `global`.
   - Native Messaging, loopback WebSocket (`PB2`), ticket replay, or `file://` identity/Ed25519 verification bypasses.
   - Installer privilege escalation, DLL/binary hijacking, or arbitrary file overwrite during install/upgrade/uninstall.
4. **Out of Scope（非漏洞边界）**：
   - Arbitrary command execution or desktop control on a site that the user explicitly approved for `full` + `global` mode (this is expected by design and warned in the UI and README).
   - Vulnerabilities requiring physical access to an unlocked host OS account that already owns `%LOCALAPPDATA%\WebSharp` / `~/.local/share/websharp`.

## Reporting a Vulnerability / 报告安全漏洞

**Please do NOT open a public GitHub Issue for security vulnerabilities.**

**请勿通过公开 GitHub Issue 披露未修复的安全漏洞。**

Instead, please report privately via **GitHub Security Advisories**:

- 👉 https://github.com/vexpaer/WebSharp/security/advisories/new

Please include as much of the following as possible:

- Affected component (`crates/runtime`, `packages/extension`, `packages/web-sdk`, `installer/`, or `examples/studio`) and version (e.g. `0.1.0`)
- Target OS & browser version
- Minimal reproduction steps or proof-of-concept
- Expected security boundary vs. observed behavior

We aim to acknowledge reports within **72 hours** and coordinate disclosure once a fix and release are ready.

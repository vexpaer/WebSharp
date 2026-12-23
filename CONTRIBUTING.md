# Contributing to Web# · 贡献指南

感谢你对 **Web#（原 Positron）** 的关注！欢迎提交 Issue、改进文档、修复 Bug 或贡献跨平台能力。  
Thank you for your interest in contributing to **Web#**! Bug reports, documentation improvements, and cross-platform PRs are all welcome.

---

## 1. Repository Layout / 仓库结构

| Directory | Purpose |
| --- | --- |
| `crates/runtime/` | Local Rust runtime (`positron-host` Native Messaging host, `positron-supervisor`, `positron` CLI, OS sandbox drivers under `src/platform/`) |
| `packages/extension/` | Browser extension (Chrome / Edge / Opera / Firefox / Safari MV3 core + popup/dashboard/trust UI) |
| `packages/web-sdk/` | `@positron/sdk` TypeScript SDK (`probe()`, `connect()`, `autoConnect()`, `PB2` binary data plane) |
| `contracts/` | Frozen Protocol v2 JSON schemas (`request.schema.json`, etc.) |
| `installer/` | Windows Setup wizard (`Setup.cs`, `Runtime.cs`), Linux `.deb`/`.tar.gz`, macOS `.dmg`, and 5-browser extension packager |
| `platforms/` | Apple (macOS/iOS Safari Web Extension container) & Android companion bridge skeletons |
| `examples/` | Minimal single-HTML template (`examples/minimal-single-html/`), basic SDK demos, and Studio integration apps |
| `docs/` & `skills/` | Architecture, API specs, developer migration guides, and AI coding skill (`skills/websharp-dev/SKILL.md`) |
| `tests/` | Unit tests, Protocol v2 frozen compatibility fixtures (`tests/compat/v2/`), and Playwright E2E suites |

> Official end-user Studio apps are also developed and published in [vexpaer/websharp-studio](https://github.com/vexpaer/websharp-studio).

---

## 2. Hard Compatibility Rules / 不可破坏的兼容红线

Before modifying core protocols, packaging, or installers, please keep these invariants intact:

1. **Protocol v2 & Legacy Identifiers**: User-facing branding uses **Web#**, while wire protocol envelopes (`positron.request`, `positron.response`, `positron.state`), Native Messaging host ID (`dev.positron.runtime`), Firefox add-on ID (`positron@dev.positron.runtime`), and SDK package name (`@positron/sdk`) **must NOT be renamed** to guarantee 10-year backward compatibility.
2. **Frozen Compatibility Fixture**: `tests/compat/v2/sdk-v2.0.js` is a frozen historical client fixture; all changes to the extension or runtime must keep `pnpm test` (`conformance.test.mjs`) passing without modifying historical expectations.
3. **Plumbing Only**: Keep the runtime focused on safe, composable OS primitives (filesystem, handles, network, processes/PTY, artifacts). Do not duplicate standard Web APIs or embed application-specific logic into the supervisor.
4. **Windows Installer C# 5.0 Constraint**: `installer/Setup.cs` and `installer/Runtime.cs` are compiled with inbox .NET Framework 4.x `csc.exe` (C# 5.0). Avoid C# 6+ syntax (`$""`, `?.`, `out var`).
5. **No Hardcoded Secrets or First-Party Credentials**: Never commit API keys, private `.pem`/`.key` files, or hardcoded third-party OAuth `client_id` values.

---

## 3. Local Development & Verification / 本地构建与测试

### Prerequisites

- **Node.js 22+** & **pnpm 11+**
- **Rust stable** (see `rust-toolchain.toml`)
- On Ubuntu/Debian Linux: `sudo apt-get install -y pkg-config libwayland-dev`

### Common Commands

```bash
pnpm install --frozen-lockfile
pnpm build:web              # TypeScript + Vite build (SDK, extensions, examples)
pnpm build                  # Full build (Web + Rust workspace)
pnpm test                   # SDK unit tests + Protocol v2 conformance tests
cargo test --workspace --locked
```

Browser & Studio Playwright verification (optional for docs-only PRs, required for UI/extension changes):

```bash
pnpm exec playwright install chromium --no-shell
pnpm test:studio
pnpm test:e2e               # Full native host + extension E2E (Windows / full setup)
```

---

## 4. Submitting Pull Requests / 提交 PR 规范

- Keep PRs focused on one clear topic and include tests for behavior changes or bug fixes.
- Ensure `pnpm test` and `cargo test --workspace --locked` pass before opening a PR.
- For security vulnerabilities, **do not open a public PR or Issue** — follow [SECURITY.md](SECURITY.md).
- By submitting a contribution, you agree that your work will be licensed under the repository's [MIT License](LICENSE).

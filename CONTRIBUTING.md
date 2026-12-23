# Contributing to Web# · 贡献指南

感谢你对 **Web#** 的关注！欢迎提交 Issue、改进文档、修复 Bug 或贡献跨平台能力。  
Thank you for your interest in contributing to **Web#**! Bug reports, documentation improvements, and cross-platform PRs are all welcome.

---

## 1. Repository Layout / 仓库结构

| Directory | Purpose |
| --- | --- |
| `crates/runtime/` | Local Rust runtime (`websharp-host` Native Messaging host, `websharp-supervisor`, `websharp` CLI, OS sandbox drivers under `src/platform/`) |
| `packages/extension/` | Browser extension (Chrome / Edge / Opera / Firefox / Safari MV3 core + popup/dashboard/trust UI) |
| `packages/web-sdk/` | `@websharp/sdk` TypeScript SDK (`probe()`, `connect()`, `autoConnect()`, `PB2` binary data plane) |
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

1. **Protocol v2 & Stable Identifiers**: Starting from `0.1.0`, wire protocol envelopes (`websharp.request`, `websharp.response`, `websharp.state`), Native Messaging host ID (`dev.websharp.runtime`), Firefox add-on ID (`websharp@vexpaer.com`), and SDK package name (`@websharp/sdk`) **must NOT be renamed** to guarantee 10-year backward compatibility.
2. **Frozen Compatibility Fixture**: `tests/compat/v2/sdk-v2.0.js` is a frozen historical client fixture; all changes to the extension or runtime must keep `pnpm test` (`conformance.test.mjs`) passing without modifying historical expectations.
3. **Plumbing Only**: Keep the runtime focused on safe, composable OS primitives (filesystem, handles, network, processes/PTY, artifacts). Do not duplicate standard Web APIs or embed application-specific logic into the supervisor.
4. **Windows Installer C# 5.0 Constraint**: `installer/Setup.cs` and `installer/Runtime.cs` are compiled with inbox .NET Framework 4.x `csc.exe` (C# 5.0). Avoid C# 6+ syntax (`$""`, `?.`, `out var`).
5. **No Hardcoded Secrets or First-Party Credentials**: Never commit API keys, private `.pem`/`.key` files, or hardcoded third-party OAuth `client_id` values.

---

## 3. Versioning Policy / 版本管理规则

- **Linear `0.1.x` Sequence**: Web# and Web# Studio start fresh from **`0.1.0`**. Every subsequent release or versioned change increments strictly by **`0.1.(i+1)`** (`0.1.0` → `0.1.1` → `0.1.2` → `0.1.3` → …). Do not jump minor/major numbers unless explicitly approved by maintainers.
- **Git Tags & Releases**: Tag format is `v0.1.<i+1>` (e.g., `v0.1.0`, `v0.1.1`). Pushing an annotated tag triggers `.github/workflows/release.yml` to build and upload Windows, Linux, and macOS release assets.
- **Mandatory Version-Sync Checklist** (all places must match `0.1.<n>` before tagging, verified by `conformance.test.mjs`):
  1. `crates/runtime/Cargo.toml` (+ run `cargo check --workspace` to sync `Cargo.lock`)
  2. `packages/web-sdk/package.json`
  3. `packages/extension/manifest.json` (`pnpm build:web` propagates to `dist/extension`, `dist/firefox`, `dist/safari`; Linux/macOS packaging scripts read from here)
  4. `tests/compat/v2/conformance.test.mjs` (version assertions) and `tests/agent-ux.mjs` (`runtimeVersion`)
  5. Docs: `README.md`, `ARCHITECTURE.md`, `docs/API.md`, `docs/permissions.md`, `docs/HANDOFF.md`
  6. Companion repo `vexpaer/websharp-studio`: `package.json`, `sdk/package.json`, `src/index.tsx`, `src/privacy.html`

---

## 4. Local Development & Verification / 本地构建与测试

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

## 5. Submitting Pull Requests / 提交 PR 规范

- Keep PRs focused on one clear topic and include tests for behavior changes or bug fixes.
- Ensure `pnpm test` and `cargo test --workspace --locked` pass before opening a PR.
- For security vulnerabilities, **do not open a public PR or Issue** — follow [SECURITY.md](SECURITY.md).
- By submitting a contribution, you agree that your work will be licensed under the repository's [MIT License](LICENSE).

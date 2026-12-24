# Contributing to Web# · 贡献指南

请先阅读[开发规范](DEVELOPMENT.md)。它规定变更归属、权限边界、旧实现删除和合并条件。

感谢你对 **Web#** 的关注！欢迎提交 Issue、改进文档、修复 Bug 或贡献跨平台能力。  
Thank you for your interest in contributing to **Web#**! Bug reports, documentation improvements, and cross-platform PRs are all welcome.

---

## 1. Repository Layout / 仓库结构

| Directory | Purpose |
| --- | --- |
| `crates/runtime/` | Local Rust runtime (`websharp-host` Native Messaging host, `websharp-supervisor`, `websharp` CLI, OS sandbox drivers under `src/platform/`) |
| `packages/extension/` | Browser extension (Chrome / Edge / Opera / Firefox / Safari MV3 core + popup/dashboard/trust UI) |
| `packages/web-sdk/` | `@websharp/sdk` TypeScript SDK (`probe()`, `connect()`, `autoConnect()`, `PB2` binary data plane) |
| `contracts/` | Public JSON schemas (`request.schema.json`, etc.) |
| `installer/` | Windows Setup wizard (`Setup.cs`, `Runtime.cs`), Linux `.deb`/`.tar.gz`, macOS `.dmg`, and 5-browser extension packager |
| `platforms/` | Apple (macOS/iOS Safari Web Extension container) & Android companion bridge skeletons |
| `examples/` | Minimal single-HTML template (`examples/minimal-single-html/`), basic SDK demos and native backend |
| `docs/` & `skills/` | Architecture, API specs, developer migration guides, and AI coding skill (`skills/websharp-dev/SKILL.md`) |
| `tests/` | Unit tests, current protocol tests (`tests/protocol.test.mjs`), and Playwright E2E suites |

> Official end-user Studio apps are also developed and published in [vexpaer/websharp-studio](https://github.com/vexpaer/websharp-studio).

---

## 2. Development contract / 开发期协议

Follow the [development standard](DEVELOPMENT.md) and the [verification guide](docs/HANDOFF.md). Explain which layer owns the change, what it removes, how user decisions change, and which failure cases you verified. Keep platform tests independent of Studio.

## 3. Versioning policy / 版本管理规则

Use `packages/web-sdk/package.json` for the development version and `installer/browser-keys.json` for Chromium identities. Run `node tools/sync-release.mjs --write` after changing them. The web build checks the generated native constants, manifests and lockfile. Use `pnpm build:web` and `npm pack ./packages/web-sdk` to deliver an offline SDK package to independent consumers. Protocol compatibility guarantees start with an explicit stable release.

## 4. Local Development & Verification / 本地构建与测试

### Prerequisites

- **Node.js 22+** & **pnpm 11+**
- **Rust stable** (see `rust-toolchain.toml`)
- On Ubuntu/Debian Linux: `sudo apt-get install -y pkg-config libwayland-dev`

### Common Commands

```bash
pnpm install --frozen-lockfile
pnpm build:web              # TypeScript + Vite build (SDK and extensions)
pnpm build:examples         # Optional example pages and native test fixture
pnpm build                  # Full build (Web + Rust workspace)
pnpm test                   # Architecture, SDK and protocol tests
cargo test --workspace --locked
```

Browser Playwright verification (optional for docs-only PRs, required for UI/extension changes):

```bash
pnpm exec playwright install chromium --no-shell
pnpm test:e2e               # Full native host + extension E2E (Windows / full setup)
```

---

## 5. Submitting Pull Requests / 提交 PR 规范

- Keep PRs focused on one clear topic and include tests for behavior changes or bug fixes.
- For platform code changes, build first and run `pnpm test` and `cargo test --workspace --locked`. For documentation-only changes, check links and command examples.
- For security vulnerabilities, **do not open a public PR or Issue** — follow [SECURITY.md](SECURITY.md).
- By submitting a contribution, you agree that your work will be licensed under the repository's [MIT License](LICENSE).

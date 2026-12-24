# Web# 项目交接文档（Handoff）

**Web# 0.1.1 · 全栈纯 Web# 标识基线 · Material 3 Expressive Runtime 管理器**

**已有常规文档**：[README.md](../README.md)、[ARCHITECTURE.md](../ARCHITECTURE.md)、[FUTURE.md](../FUTURE.md)、[SPEC.md](../SPEC.md)、[DESIGN.md](../DESIGN.md)、[CONTRIBUTING.md](../CONTRIBUTING.md)、[SECURITY.md](../SECURITY.md)、[docs/API.md](API.md)、[docs/permissions.md](permissions.md)、[docs/studio.md](studio.md)、[docs/guides/migration.md](guides/migration.md)。  
**本文档定位**：专门记录**上述文档没有展开、但在设计与开发对话中已经拍板或踩过坑的关键上下文**——包括架构取舍、不可破的兼容红线、版本管理规则（`0.1.0` → `0.1.(i+1)`）、Computer Use / GPT OAuth 设计细节、Windows 安装器硬约束与 CI/测试排障经验。

---

## 1. 架构演进背景与未明写的设计取舍

### 1.1 “十年不腐”诊断与四阶段重塑的来龙去脉
0.3.0 的重构起点是基线 `4f3252a`（0.2 阶段）。对话中对其作为“未来 10 年所有网页 App 共同底座”的能力做过全面体检，定位出 6 个底层结构性缺口：
1. 缺少协议协商与细粒度 `capabilities` 特征检测（原扩展硬编码 `methods` 列表与 `v: 1`）；
2. 公开 SDK 缺少毫秒级 `probe()` 与生命周期事件，示例页被迫直接监听私有 `window.postMessage`；
3. 数据面存在轮询债（`job.wait` 100ms、`fs.watch` 200ms、`job.output` 频繁重建 WS）和 30 秒静默断流；
4. 权限模型两极分化（`basic` 过碎，`full` 过宽）；
5. `file:///[a-z]:/` 等 Windows 路径假设散落三处；
6. 缺少冻结历史 SDK 的回归夹具（只用新代码测新代码无法保障十年兼容）。

双方拍板**绝不打补丁堆史山**，因此拆成 4 个 Phase 连续落地并全部合入 `main`：
- **Phase 1（`d077ec8`）**：冻结 Protocol v2 契约、`probe()` / 生命周期事件、`file://` 双模式身份（SHA-256 + Ed25519 尾注签名）、首批冻结夹具 `tests/compat/v2/sdk-v2.0.js`。
- **Phase 2（`e44e70b`）**：`tokio` 异步 + 分片细锁 + PB2 单连接多路复用、`PathRef`、4 步随机文件句柄、可控 `network`、统一 `proc`（含 `singletonKey`）。
- **Phase 3（`319b238`）**：OS 内核沙箱（默认 `sandbox`）+ 手动 `unsandboxed` 切换 + `artifact.ensure` 内容寻址只读缓存。
- **Phase 4（`0713ab8`）**：全浏览器 × 全系统兼容专项（5 浏览器扩展矩阵、Linux Landlock、macOS Seatbelt、移动端核心与桥接骨架、3-OS CI）。

### 1.2 刻意克制的设计决策（不要随意“优化”翻车）
- **不提前过度拆 Crate**：Rust 核心保持在 `crates/runtime` 内通过 `mod platform` Trait 隔离，不拆一堆空壳子 Crate；扩展端保持 `extension-core` + 极薄浏览器胶水。
- **不与标准 Web API 重复造轮子**：剪贴板、系统通知等浏览器原生已有能力不塞进内核原语，坚持 *Plumbing Only*。
- **诚实接受扩展形态的物理边界**：3A 全屏 GPU 零拷贝合成、拦截浏览器全局热键（如 `Ctrl+W`）、内核反作弊等能力不在扩展层强行 hack，通过 `window: "native"` 独立原生窗口承接，留待未来自带原生能力的浏览器形态解决。
- **5 浏览器 × 5 系统的硬物理红线（架构依据）**：
  - **Safari（macOS / iOS）** 不能使用 Chrome/Firefox 的 stdio Native Messaging，必须通过 Swift 容器 App + `SafariWebExtensionHandler`（XPC / App Group）桥接；macOS 完整版必须走 **Developer ID 公证 DMG** 独立分发，不能走 Mac App Store（MAS App Sandbox 禁止任意 `process.spawn`）。
  - **iOS** 仅允许 Safari 扩展且严禁任意进程执行；因此 iOS 定位为「Document Picker 持久化书签 + 本地原生硬件/媒体加速 + **加密远程中继驱动用户自己的桌面 Web#**」。
  - **Android** 上 Chrome 官方不支持第三方扩展（仅 Firefox Android 支持 WebExtensions）；因此 Android 定位为「Firefox 扩展 + 轻量 Android Companion App（SAF + NDK + 受控本地配对桥）」，让无扩展浏览器也能通过同一份 `@websharp/sdk` 零改动接入。

---

## 2. 品牌统一「Web#」与绝对不可修改的兼容红线（自 `0.1.0` 起）

开源前已将全栈历史旧名彻底清理并统一为 **Web# / WebSharp**。自 **`0.1.0`** 起，所有对外与底层标识永久锁定，严禁再改名：

| 层级 | 约定 | 具体标识 |
|---|---|---|
| **用户可见层（一律用 Web#）** | 界面、文档、窗口标题、扩展名、发行包 | `Web#`、`WebSharp-Setup.exe`、`WebSharp-Windows-x64.zip`、`WebSharp-Studio.zip`、`websharp-firefox.xpi`、`manifest.json` 的 `name: "Web#"` |
| **底层协议与兼容层（严禁改名！）** | 保证 2026 年写的网页 10 年后不改代码直接跑 | `websharp.request` / `websharp.response` / `websharp.state` / `websharp.presence`、`dev.websharp.runtime`、`websharp@vexpaer.com`、`@websharp/sdk`、全局 `WebSharp`、`WebSharpError`、`websharp-sig:v1`、`tests/compat/v2/sdk-v2.0.js` |
| **二进制与本机路径** | 安装与运行路径 | `websharp` / `websharp-host` / `supervisor` / `websharp-backend`、`%LOCALAPPDATA%\WebSharp`、`state/websharp.sqlite` |

---

## 3. Computer Use / Browser Use / Skydive 决策与实现细节

对话中围绕「Agent 如何实现单 HTML、低延迟的原生桌面操控」与 Browser Use 做过明确取舍：

1. **Browser Use 暂缓**：用户明确指示「先不管 browser use」。不要往扩展注入 CDP 代理或跨站 DOM 自动化指令，避免破坏当前最小信任边界。
2. **为什么不把 Win32 GUI 操控吸进插件内核**：
   - 保持插件 *Plumbing Only*，避免将 Win32/UIAutomation/截屏编码/键鼠模拟的跨平台维护与安全审计面硬绑进核心运行时。
3. **选定的「做法 1」：单 HTML 内嵌常驻原生 Worker（零插件改动）**
   - 核心文件：[examples/studio/agentComputerUse.ts](../examples/studio/agentComputerUse.ts)、[examples/studio/agent.tsx](../examples/studio/agent.tsx)、[examples/studio/agentSettings.tsx](../examples/studio/agentSettings.tsx)。
   - **Windows 机制**：通过 `rt.proc.start`（带 `singletonKey`）拉起**唯一一个常驻 PowerShell 进程**，经 stdin 分块引导编译纯 Win32/GDI+/OLE32 P/Invoke（零 `-ReferencedAssemblies`，规避 .NET 11 `CS1069` 与 Windows 32K 命令行限制），之后全程走 stdin/stdout JSON-lines 协议复用常驻进程，提供 Codex 风格 `/cu` 模式与统一 `computer` 批处理工具。
   - **macOS / Linux 机制**：同架构，经单个常驻 Python3 JSON-lines 循环调用系统原生截屏与输入自动化工具。
   - **安全铁律**：严格门控在 `sandboxMode === "unsandboxed"`；在默认 `sandbox` 模式下禁止启动并在设置页提示原因。

---

## 4. ChatGPT / OpenAI 账号 OAuth 登录实现细节

核心文件：[examples/studio/agentGptAuth.ts](../examples/studio/agentGptAuth.ts)、[examples/studio/agentSettings.tsx](../examples/studio/agentSettings.tsx)、[examples/studio/agent.tsx](../examples/studio/agent.tsx)。

- **BYO Client ID（开源合规）**：不硬编码第一方 OAuth `client_id`，用户在设置页填入自己的 OAuth Client ID 并保存在 `localStorage`（`websharp.agent.gptOAuthConfig.v1`）。
- **认证流**：OAuth 2.0 PKCE（`S256`），端点为 `https://auth.openai.com/oauth/authorize` 与 `https://auth.openai.com/oauth/token`，`redirect_uri` 为 `http://localhost:1455/auth/callback`。
- **双通道回调**：连接 Web# 时自动监听本机 1455 端口并输出 `__WEBSHARP_OAUTH__:<json>`；未连接或端口受限时可手动粘贴回调链接完成换取 Token。
- **推理接口**：在 `agent.tsx` 的 `runCompletion()` 统一路由，经 Web# `rt.network.fetch`（零 CORS）直连配置的 Responses SSE 端点。

---

## 5. Windows 安装程序（`WebSharp-Setup.exe`）需求与硬约束

核心文件：[installer/Setup.cs](../installer/Setup.cs)、[installer/Runtime.cs](../installer/Runtime.cs)、[installer/build-setup.ps1](../installer/build-setup.ps1)、[tests/CheckSetup.cs](../tests/CheckSetup.cs)。

- **用户已拍板的 UI 需求**（已在 [conformance.test.mjs](../tests/compat/v2/conformance.test.mjs) 锁定回归检查）：
  1. 依据 `CultureInfo.CurrentUICulture.TwoLetterISOLanguageName` 自动切换简体中文 / 英文（字体自动切 `Microsoft YaHei UI` / `Segoe UI`）；
  2. **彻底移除旧的「复制地址」和「打开浏览器」按钮**；
  3. 新增**「打开插件管理页面 / Open Extensions Page」**按钮（`OpenExtensionsPage`），点击直接拉起对应浏览器进入 `edge://extensions` / `about:addons` / `opera://extensions` / `chrome://extensions`。
- **C# 5.0 语法红线（高频踩坑）**：
  - 打包使用 Windows 自带 .NET Framework 4.x `csc.exe`，**仅支持 C# 5.0**。
  - `installer/Setup.cs` 与 `installer/Runtime.cs` 中**严禁使用** `$""` 插值、`?.` 空条件、`out var` 等 C# 6+ 语法（`conformance.test.mjs` 会主动扫描拦截）。
- **已修复的两个 CheckSetup 历史坑（勿回退）**：
  1. **`65de011`**：`dist/CheckSetup.exe` 运行目录里存在未签名的 `dist/websharp-firefox.xpi`，因 NTFS 大小写不敏感被 `Runtime.cs` 自动匹配成 `WebSharp-Firefox.xpi` 导致验签报错；现已在 `Runtime` 构造函数中对 `test == true` 清空 `ExternalPackage`。
  2. **`aca8093`**：`CheckSetup.cs` 曾先 `p.WaitForExit(5000)` 再读 `StandardOutput` 导致管道死锁，且离屏渲染调用 `Application.DoEvents()` 在 headless CI 挂死；现已改为 `Task.Run` 并发排空 stdout、移除 `Application.DoEvents()`、加 15 秒主机超时与删除重试，并在 `build-setup.ps1` 加了 120 秒总超时。

---

## 6. 开发、测试、版本管理与 CI/CD 踩坑速查

1. **版本管理规则（硬性约定）**：
   - 全项目（`vexpaer/WebSharp` 与 `vexpaer/websharp-studio`）从 **`0.1.0`** 重新起步，**以后每次发布或版本化更改统一按 `0.1.(i+1)` 递增**（`0.1.0` → `0.1.1` → `0.1.2` → `0.1.3` → …），历史旧 Release 已全部清理。
   - **升级版本号时的完整同步清单**（漏改任何一处都会导致 CI 失败）：
     - `crates/runtime/Cargo.toml` + `Cargo.lock`（`cargo check --workspace` 同步）
     - `packages/web-sdk/package.json`
     - `packages/extension/manifest.json`（`pnpm build:web` 会自动复制到 `dist/extension`、`dist/firefox`、`dist/safari`；`installer/linux-package.sh` 与 `installer/macos-package.sh` 自动从此文件读版本）
     - `tests/compat/v2/conformance.test.mjs`（版本号断言）与 `tests/agent-ux.mjs`（`runtimeVersion`）
     - 文档标题/版本说明：`README.md`、`ARCHITECTURE.md`、`docs/API.md`、`docs/permissions.md`、`docs/HANDOFF.md`
     - `vexpaer/websharp-studio`：`package.json`、`sdk/package.json`、`src/index.tsx`、`src/privacy.html`
2. **Agent / Studio 的 `useProject` 脏写竞态（`5e15af4` 已修）**：
   - [examples/studio/common.tsx](../examples/studio/common.tsx) 中 `useProject` 仅在有真实变更（dirty ref）时在 `pagehide` 落盘，避免空白标签关闭冲掉 IndexedDB。
3. **Ubuntu CI 必须装 Wayland/pkg-config 开发包（`9c6c43c` 已修）**：
   - `crates/runtime` 依赖 `pkg-config` 和 `libwayland-dev`，`.github/workflows/ci.yml` 与 `.github/workflows/release.yml` 均已加入安装步骤。
4. **Playwright 浏览器路径与视频编码环境差异**：
   - `studio.mjs`、`ppt-save.mjs`、`code-agent.mjs`、`agent-ux.mjs` 均支持 `CHROME_PATH` 指定本机 Chrome；无头 Linux 缺少 H.264/AAC WebCodecs 编码器属正常环境限制（Windows CI 完整验证）。
5. **GitHub Release 资产上传与 CLI 注意事项**：
   - 受限 OAuth 代理 Token 往往无法直接向 `uploads.github.com` 传附件（会 HTTP 401），正式发版应通过推 tag（如 `v0.1.0`）触发 `.github/workflows/release.yml` 由 `GITHUB_TOKEN`（`contents: write`）自动三端构建并上传。
   - 用 `gh release create` 写包含反引号的 Release Notes 时，务必使用 `--notes-file - <<'EOF'`。

---

## 7. Web# 0.3.1 修复与发布验收

### 7.1 Windows AppContainer

- [jobs.rs](../crates/runtime/src/bin/supervisor/jobs.rs) 在沙箱中遍历 PATH，检查 PowerShell 7 的系统安装路径，排除 WindowsApps，找不到时使用系统 Windows PowerShell 5.1。测试保留原始 PATH。如果 PowerShell 未能进入进程工作目录，运行时会把该目录映射为仅在本次会话中存在的 `WebSharp:\` 驱动器，避免向上级目录授予权限。
- [windows.rs](../crates/runtime/src/platform/windows.rs) 在已授权给该应用 SID 的数据和缓存目录下准备配置、模块缓存和临时目录。在创建进程前用 `GetLongPathNameW` 展开工作目录和配置目录的 8.3 别名。否则 .NET Framework 在读取 CurrentDirectory 时尝试展开 `RUNNER~1`，会因无法列举父目录而报拒绝访问，连 Write-Output 都可能失败。Windows 启动时会重写部分环境变量，PowerShell 管道启动脚本会恢复调用方显式指定的 TEMP、TMP、LOCALAPPDATA。
- 子进程只继承三个标准句柄。关闭输入时读到 EOF。PowerShell 格式化表格可能在显式 exit 前来不及刷新，管道模式逐个完成对象格式化。直接启动 powershell.exe 或 pwsh.exe 的标准内联命令也使用这条管道，默认从该引擎的 Modules 目录显式加载 Management 和 Utility 模块。无输出的已连接通道保留空日志段，测试仍校验实际输出内容和退出码。
- [integration.mjs](../tests/integration.mjs) 覆盖标准 cmdlet、退出码、目录写入、环境覆写和 OAuth 状态。监听成功时用本地模拟回调，拒绝监听时检查错误消息。浏览器和本地 HTML 用例也使用真实 cmdlet。

### 7.2 0.3.1 发布流程

保留旧标签 `v0.3.0`（`65de011`）及其已补齐的资产。0.3.1 先验证 main 同一提交上的 Windows 和 Cross-Platform Conformance，再推送附注标签 `v0.3.1`。用 `--notes-file` 创建中文 Release，由 Release Assets 构建并上传 Windows 六项、Linux 两项和 macOS 一项。以 [Actions](https://github.com/vexpaer/WebSharp/actions) 和 [Release](https://github.com/vexpaer/WebSharp/releases/tag/v0.3.1) 的实际结果为准。

### 7.3 Web# 0.3.2 演进与发布验收

- **扩展三态自动页面检测 + 弹窗 590px 高度约束**：[bridge.ts](../packages/extension/bridge.ts) + [worker.ts](../packages/extension/worker.ts) + [ui.tsx](../packages/extension/ui.tsx) 实现零侵入运行时检测（SDK 加载 / `probe` / `connect` 自动上报 `tab.signal`）、历史授权兜底与可选 `<meta name="websharp">` 提示；普通网页显示平静未启用态，不再误显权限开关。弹窗内状态文案直接复用 `<header> <small>`，避免额外占行导致 `tests/local-html.mjs` 校验 8 个开关在 `max-height: 590px` 内溢出的问题；离线提示卡新增「下载本机 Web# 运行时」直达按钮。
- **Windows Computer Use 32K 命令上限修复**：[agentComputerUse.ts](../examples/studio/agentComputerUse.ts) 改为经 stdin 分块引导（`__WEBSHARP_CU_BOOT__:`）加载常驻 C# Worker，彻底绕开 Windows `CreateProcess` 32,767 字符限制；[main.rs](../crates/runtime/src/bin/supervisor/main.rs) 保留原始错误详情，不再把底层错误折叠成字面量 `IO_ERROR`。
- **Web# Studio 与开发者生态**：新增 Illustrator 矢量编辑器与 Prompt Notebook、升级 Agent（无上限步骤、默认折叠思考/汇报过程、工作时可改设置、90ms 平滑淡出、Codex 风格模型/推理强度浮窗、`/swarm` 蜂群与 `subagent` 工具、右侧 Inspector 含 Diff/Subagents/Context、自动中英多语言）；补充 [FUTURE.md](../FUTURE.md)、[迁移指南](guides/migration.md)、[AI Skill](../skills/websharp-dev/SKILL.md) 与最小单文件模板；Studio 独立仓托管于 `vexpaer/websharp-studio`（含 Notion 风格导航页与 `privacy.html` 隐私政策）。

---

## 8. 后续长期路线图（已达成共识但尚未开工）

1. **商店上架与签名分发**：Chrome Web Store / Edge Add-ons / Opera Add-ons / Firefox AMO 正式签名并固定扩展 ID；Windows 安装器与二进制 Authenticode 代码签名；macOS Developer ID 公证 DMG。
2. **Apple 与 Android 真实容器工程化**：基于 `platforms/apple/` 补齐 Xcode 工程与 iOS 远程桌面中继；基于 `platforms/android/` 补齐可构建 APK 的 Companion App。
3. **Browser Use**：保持观望，待明确跨域安全边界后再单独立项评估。

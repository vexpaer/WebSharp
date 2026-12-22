# Web#（原 Positron）项目交接文档（Handoff）

**最后更新：2026-12-22 · 基线提交：`b890954`（`main`）**  
**已有常规文档**：[README.md](../README.md)、[ARCHITECTURE.md](../ARCHITECTURE.md)、[SPEC.md](../SPEC.md)、[DESIGN.md](../DESIGN.md)、[docs/API.md](API.md)、[docs/permissions.md](permissions.md)、[docs/studio.md](studio.md)。  
**本文档定位**：专门记录**上述文档没有展开、但在设计与开发对话中已经拍板或踩过坑的关键上下文**——包括架构取舍、不可破的兼容红线、Computer Use / GPT OAuth 设计细节、Windows 安装器硬约束、CI/测试排障经验、当前精确状态以及 `0.3.1` 必修遗留项。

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
  - **Android** 上 Chrome 官方不支持第三方扩展（仅 Firefox Android 支持 WebExtensions）；因此 Android 定位为「Firefox 扩展 + 轻量 Android Companion App（SAF + NDK + 受控本地配对桥）」，让无扩展浏览器也能通过同一份 `@positron/sdk` 零改动接入。

---

## 2. 品牌改名「Web#」与绝对不可修改的兼容红线

用户已将产品正式改名为 **Web#**（`5e15af4` 完成 UI、文档、单 HTML 标题、安装包和扩展名称更名）。后续维护必须严格区分**用户可见品牌层**与**底层十年兼容层**：

| 层级 | 约定 | 具体标识 |
|---|---|---|
| **用户可见层（一律用 Web#）** | 界面、文档、窗口标题、扩展名、新包名 | `Web#`、`WebSharp-Setup.exe`、`WebSharp-Studio.zip`、`manifest.json` 的 `name: "Web#"` |
| **底层协议与兼容层（严禁改名！）** | 保证 2026 年写的网页 10 年后不改代码直接跑 | `positron.request` / `positron.response` / `positron.state`、`dev.positron.runtime`、`positron@dev.positron.runtime`、`@positron/sdk`、全局 `Positron`、`tests/compat/v2/sdk-v2.0.js` |
| **过渡双轨产物（同时保留）** | 兼容老脚本与下载链接 | `release/WebSharp-Setup.exe` + `release/Positron-Setup.exe`；`release/WebSharp-Studio.zip` + `release/Positron-Studio.zip` |

- **GitHub 仓库名说明**：GitHub 仓库名不允许包含 `#` 字符，因此仓库仍保持 `vexpaer/positron`，**未经用户确认新 slug（如 `websharp` 或 `web-sharp`）不要自行调用 `gh repo rename`**。

---

## 3. Computer Use / Browser Use / Skydive 决策与实现细节

对话中围绕「Agent 如何实现单 HTML、低延迟的原生桌面操控」与 Browser Use 做过明确取舍：

1. **Browser Use 暂缓**：用户明确指示「先不管 browser use」。不要往扩展注入 CDP 代理或跨站 DOM 自动化指令，避免破坏当前最小信任边界。
2. **为什么不把 Win32 GUI 操控吸进插件内核**：
   - 保持插件 *Plumbing Only*，避免将 Win32/UIAutomation/截屏编码/键鼠模拟的跨平台维护与安全审计面硬绑进核心运行时。
3. **选定的「做法 1」：单 HTML 内嵌常驻原生 Worker（零插件改动）**
   - 核心文件：[examples/studio/agentComputerUse.ts](../examples/studio/agentComputerUse.ts)、[examples/studio/agent.tsx](../examples/studio/agent.tsx)、[examples/studio/agentSettings.tsx](../examples/studio/agentSettings.tsx)。
   - **Windows 机制**：通过 `rt.proc.start`（带 `singletonKey`）拉起**唯一一个常驻 PowerShell 进程**，首次启动时用 `Add-Type` 在内存中一次性编译内嵌的 C# 类 `WebSharpCU`（调用 `user32.dll` `SendInput`/`SetCursorPos`/`EnumWindows`、`System.Drawing` DPI-aware 截屏与 JPEG 缩放、`System.Windows.Automation` UIA 树），冷启动 ~1–2s；之后全程走 stdin/stdout JSON-lines 协议（行前缀 `__WEBSHARP_CU__:`）复用该常驻进程，键鼠/窗口操作延迟约 **1–3ms**，缩放截屏约 **20–40ms**。
   - **macOS / Linux 机制**：同架构，经单个常驻 Python3 JSON-lines 循环调用系统原生截屏与输入自动化工具。
   - **安全铁律**：
     - 严格门控在 `sandboxMode === "unsandboxed"`；在默认 `sandbox` 模式下禁止启动并在设置页提示原因。
     - 前端提供截图内联预览（同时作为 Vision `image_url` 传给多模态模型）、权限页「截屏自测」与「立即急停引擎」按钮、对话页红色急停条（`cuStopBar`）以及 `/cu shot` / `/cu stop` 命令。
   - **后续升级路线（可选）**：若未来需要免冷编译的更低延迟后端，应通过 Phase 3 的 `artifact.ensure({ url, sha256 })` 下载并校验独立原生二进制，通过 `rt.proc.start` 拉起，依然无需修改插件协议。

---

## 4. ChatGPT / OpenAI 账号 OAuth 登录实现细节

核心文件：[examples/studio/agentGptAuth.ts](../examples/studio/agentGptAuth.ts)、[examples/studio/agentSettings.tsx](../examples/studio/agentSettings.tsx)、[examples/studio/agent.tsx](../examples/studio/agent.tsx)。

- **认证流**：OAuth 2.0 PKCE（`S256`），端点为 `https://auth.openai.com/oauth/authorize` 与 `https://auth.openai.com/oauth/token`，`client_id` 为 `app_EMoamEEZ73f0CkXaXp7hrann`，`redirect_uri` 为 `http://localhost:1455/auth/callback`（`codex_cli_simplified_flow=true`）。
- **双通道回调**：
  1. **自动回调（连接 Web# 时）**：经 `rt.proc.start` 启动一次性本机 `localhost:1455` 监听进程，收到回调后向 stdout 输出 `__WEBSHARP_OAUTH__:<json>` 并自动退出。
  2. **手动兜底（全环境可用）**：用户可直接把浏览器跳转后的 `http://localhost:1455/auth/callback?...` 地址粘贴进设置页输入框完成换取 Token。
- **推理接口**：在 `agent.tsx` 的 `runCompletion()` 统一路由；GPT 账号模式通过 Web# `rt.network.fetch`（零 CORS）直连 `https://chatgpt.com/backend-api/codex/responses` 解析 Responses SSE 流。
- **当前关联风险**：`agentGptAuth.ts` 的 Windows 监听脚本在 290/306 行使用 `Write-Output '__WEBSHARP_OAUTH__:...'`，受第 7 节所述「Windows AppContainer PowerShell 输出问题」影响，修复运行时后务必验证默认沙箱下的自动回调路径。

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
  1. **`65de011`**：`dist/CheckSetup.exe` 运行目录里存在未签名的 `dist/positron-firefox.xpi`，因 NTFS 大小写不敏感被 `Runtime.cs` 自动匹配成 `Positron-Firefox.xpi` 导致验签报错；现已在 `Runtime` 构造函数中对 `test == true` 清空 `ExternalPackage`。
  2. **`aca8093`**：`CheckSetup.cs` 曾先 `p.WaitForExit(5000)` 再读 `StandardOutput` 导致管道死锁，且离屏渲染调用 `Application.DoEvents()` 在 headless CI 挂死；现已改为 `Task.Run` 并发排空 stdout、移除 `Application.DoEvents()`、加 15 秒主机超时与删除重试，并在 `build-setup.ps1` 加了 120 秒总超时。

---

## 6. 开发、测试与 CI/CD 踩坑速查

1. **Agent / Studio 的 `useProject` 脏写竞态（`5e15af4` 已修）**：
   - [examples/studio/common.tsx](../examples/studio/common.tsx) 中 `useProject` 原本在 `pagehide` 无条件写回 IndexedDB，导致未做修改的标签页关闭时把已保存的状态冲掉（曾引发 `tests/agent-ux.mjs` `.turnWorkTray` 超时）；已引入 dirty ref 仅在有真实变更时落盘。
2. **Ubuntu CI 必须装 Wayland/pkg-config 开发包（`9c6c43c` 已修）**：
   - `crates/runtime` 的依赖链需要 `pkg-config` 和 `libwayland-dev`，`.github/workflows/ci.yml` 与 `.github/workflows/release.yml` 均已加入 `apt-get install -y pkg-config libwayland-dev`。
3. **Playwright 浏览器路径与视频编码环境差异**：
   - `studio.mjs`、`ppt-save.mjs`、`code-agent.mjs`、`agent-ux.mjs` 均已支持通过环境变量 `CHROME_PATH` 指定本机 Chrome（例如无 Playwright 缓存的 Linux 环境用 `CHROME_PATH=/usr/bin/google-chrome`）。
   - 无头 Linux Chrome 通常缺少 H.264/AAC WebCodecs 编码器，`tests/studio.mjs` 的视频导出用例会报「当前设备不支持 H.264/AAC 编码」，这是无头环境限制，不是代码回归（Windows CI 上已通过）。
4. **GitHub Release 资产上传与 CLI 注意事项**：
   - 受限 OAuth 代理 Token 往往无法直接向 `uploads.github.com` 传附件（会 HTTP 401），正式发版应通过推 tag 触发 `.github/workflows/release.yml` 由 `GITHUB_TOKEN`（`contents: write`）自动三端构建并上传。
   - 用 `gh release create` 写包含反引号的 Release Notes 时，不要用双引号内联 `--notes "..."`，应使用 `--notes-file - <<'EOF'`。
5. **升级版本号时的完整同步清单**（漏改任何一处都会导致 CI 失败）：
   - `crates/runtime/Cargo.toml` + `Cargo.lock`
   - `packages/web-sdk/package.json`
   - `packages/extension/manifest.json`（`pnpm build:web` 会自动复制到 `dist/extension`、`dist/firefox`、`dist/safari`；`installer/linux-package.sh` 与 `installer/macos-package.sh` 自动从此文件读版本）
   - `tests/compat/v2/conformance.test.mjs`（约 1099–1115 行硬编码断言版本号）
   - 文档标题/版本说明：`README.md`、`ARCHITECTURE.md`、`docs/API.md`、`docs/permissions.md`（可选同步 `tests/agent-ux.mjs` 日志文案）

---

## 7. 当前精确状态与 `0.3.1` 必修遗留项

### 7.1 当前代码与发布状态（截至 `b890954`）
- **主分支 `main`**：`b890954` 上 `Windows` 和 `Cross-Platform Conformance` 两个 CI 工作流全部绿灯。
- **GitHub Release `v0.3.0`**：9 个资产均已存在，但存在两点不规范：
  - 远端 tag `v0.3.0` 仍停在旧提交 `65de011`（落后 `main` 3 个提交：`aca8093`、`c67d580`、`b890954`）；
  - `Release Assets` 工作流在 `v0.3.0` 上没有成功跑完过（`51032336329` 为 `cancelled`），Windows 6 个产物为本地手动上传。
  - **结论**：不再折腾重打 `v0.3.0`，直接在修完下方两个源码问题后发 **`v0.3.1`**，走完整 tag → `Release Assets` 全自动三端构建上传。

### 7.2 两个必须从源码根治的 Windows AppContainer 运行时 Bug（`0.3.1` 目标）

在 `aca8093`～`b890954` 中，为了先跑通 Windows CI，改动仅落在 `tests/*`（绕开了失败用例），**尚未修复 Rust 运行时源码**：

1. **Bug 1 · 沙箱模式下无条件选用用户目录下的 `pwsh.exe` 导致启动失败**
   - **位置**：[crates/runtime/src/bin/supervisor/jobs.rs](../crates/runtime/src/bin/supervisor/jobs.rs#L437-L442)
   - **现象**：`shell: "powershell"` 无条件调用 `which::which("pwsh")`。当用户通过 Microsoft Store（`%LOCALAPPDATA%\Microsoft\WindowsApps\pwsh.exe`）或用户级目录安装 PowerShell 7 时，AppContainer 进程无权读取/执行 `%USERPROFILE%` 下的可执行映像，导致 `PROCESS_FAILED`。
   - **之前临时绕过**：仅在 [tests/runtime.mjs](../tests/runtime.mjs) 启动测试 supervisor 时从 `PATH` 过滤掉了含 `pwsh.exe` 的用户目录；正式版 `supervisor.exe` 仍受影响。
   - **根治方向**：在 `jobs.rs`（配合 `platform/windows.rs`）解析 `shell == "powershell"` 且 `use_os_sandbox` 为真时，遍历 `which::which_all("pwsh")` 选择 AppContainer 可访问的系统路径 `pwsh.exe`（或排除 `%USERPROFILE%` / `WindowsApps` 不可执行路径），找不到则自动回退到系统 `powershell.exe`（`%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe`）。同时移除 `tests/runtime.mjs` 里的临时 `PATH` 过滤 hack，由运行时自身兜底。

2. **Bug 2 · Windows AppContainer 下标准 PowerShell cmdlet（`Write-Output` / `Start-Sleep` / `Get-Location` 等）管道输出缺失或异常**
   - **位置**：[crates/runtime/src/platform/windows.rs](../crates/runtime/src/platform/windows.rs#L287-L311)（`build_env_block` / `spawn_sandboxed`）与 `crates/runtime/src/bin/supervisor/output.rs`
   - **现象**：
     - `WindowsSandbox::spawn_sandboxed` 将宿主的 `USERPROFILE`、`LOCALAPPDATA`、`APPDATA`、`TEMP`、`TMP` 原样继承进了 AppContainer，容器内进程对宿主用户目录无读写权限，导致 PowerShell 宿主初始化、模块加载与默认输出管道（`Write-Output`、`Start-Sleep`、`Get-Location` 等）失败或输出为空；
     - 另一方面，`output::drain` 在子进程无任何字节输出时不创建 `spool/<id>.stdout.0`，容易暴露 ENOENT。
   - **业务影响**：正式版 `agent.html` 中 [agentGptAuth.ts](../examples/studio/agentGptAuth.ts#L290-L306)（GPT OAuth 自动回调）、[agentTools.ts](../examples/studio/agentTools.ts#L621-L625)（`grep_search`）和 [agent.tsx](../examples/studio/agent.tsx#L2314)（首页推荐 `/run Get-Location`）都直接依赖标准 PowerShell cmdlet，绝非仅测试问题。
   - **之前临时绕过**：`aca8093` 将 `tests/integration.mjs` 改为 `node -e`，将 `tests/browser.mjs` 和 `tests/local-html.mjs` 中的 `Write-Output` / `Start-Sleep` 改为 `[Console]::WriteLine` / `[Threading.Thread]::Sleep`。
   - **根治方向**：
     - 在 `WindowsSandbox::spawn_sandboxed` 中为 AppContainer 准备可写隔离目录（位于 `spec.cache_dir` 或 `spec.app_dir` 下，如 `temp/`、`home/`、`appdata/`、`localappdata/`），在 `build_env_block` 里将 `TEMP`/`TMP`/`USERPROFILE`/`HOME`/`LOCALAPPDATA`/`APPDATA`/`PSModuleAnalysisCachePath` 等重定向到这些已授予 AppContainer 读写 ACL 的目录（除非调用方显式通过 `env_overrides` 覆写），并排查/修复 PowerShell 5.1 / `pwsh` 在 AppContainer 无控制台管道下的 stdout 管道输出问题（含验证 stdin/console/formatter 行为）；
     - 将 `tests/integration.mjs`、`tests/browser.mjs`、`tests/local-html.mjs` 恢复为真实测试标准 PowerShell cmdlet（`Write-Output`、`Start-Sleep` 等），确保回归被真验证而非绕过。

---

## 8. 后续长期路线图（已达成共识但尚未开工）

1. **商店上架与签名分发**：Chrome Web Store / Edge Add-ons / Opera Add-ons / Firefox AMO 正式签名并固定扩展 ID；Windows 安装器与二进制 Authenticode 代码签名；macOS Developer ID 公证 DMG。
2. **Apple 与 Android 真实容器工程化**：基于 `platforms/apple/` 补齐 Xcode 工程与 iOS 远程桌面中继；基于 `platforms/android/` 补齐可构建 APK 的 Companion App。
3. **Browser Use**：保持观望，待明确跨域安全边界后再单独立项评估。
4. **GitHub 仓库改名**：等用户确认合法 slug（如 `websharp` 或 `web-sharp`）后执行改名并同步文档链接。

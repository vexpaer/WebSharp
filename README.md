# Web#

**Web# 0.1.0** — 跨平台 Web App 本地运行时底座（支持 **Windows / macOS / Linux / Android / iOS** 与 **Chrome / Edge / Opera / Firefox / Safari**）。基于冻结的 Protocol v2 契约、PB2 单连接异步多路复用通道、默认 OS 内核沙箱（AppContainer / Seatbelt / Landlock）+ 手动无沙箱模式、`file://` 双模式身份（SHA-256 / Ed25519）与去中心化内容寻址制品缓存（`artifact`），为经过授权的本地 HTML 文档和 HTTPS 站点提供原生文件、随机句柄、可控网络、统一进程与终端能力。接口与权限以 [API](docs/API.md)、[架构文档](ARCHITECTURE.md) 和 [公开操作表](contracts/request.schema.json) 为准。

0.1.0 统一全栈 Web# 原生标识（`websharp.*` 协议信封、`dev.websharp.runtime` 本机主机、`websharp@vexpaer.com` Firefox 扩展 ID、`@websharp/sdk`），支持扩展三态自动页面感知与离线运行时下载引导、Codex 风格 `/cu` 原生桌面自动化、Web# Studio 全套单文件应用（含 Illustrator 矢量编辑器、Prompt Notebook 与升级版 Agent，独立仓见 [vexpaer/websharp-studio](https://github.com/vexpaer/websharp-studio)），并附带开发者迁移指南、AI Skill 与最小单文件模板。

> **十年向后兼容与版本规则**：底层通信协议信封（`websharp.*`）、本机主机 ID（`dev.websharp.runtime`）、Firefox 扩展 ID（`websharp@vexpaer.com`）与包名 `@websharp/sdk` 自 `0.1.0` 起长期保持稳定；项目版本统一从 **`0.1.0`** 起步，后续每次发布/改动均按 **`0.1.(i+1)`** 顺序递增（`0.1.0` → `0.1.1` → `0.1.2` → …），详见 [CONTRIBUTING.md](CONTRIBUTING.md#3-versioning-policy--版本管理规则)。

**默认全部站点运行在 OS 内核沙箱（`sandbox`）中；只对自己控制并审查过的网页授予 Full 或在管理中心手动开启无沙箱（`unsandboxed`）。** 同源后续代码、第三方脚本或 XSS 都可能利用已授权限操作本机。不要将 Full 或无沙箱授给公共演示站、公共托管域名或共享开发服务器。

## Windows 开发快速启动

在已具备下方开发依赖的 Windows 电脑上双击 `快速启动.cmd`。每次启动都从本地工作区检查并构建运行时和扩展，调用项目安装器同步当前用户的 Chrome 版 Web#，随后打开独立的测试浏览器和 Code。已有任务会阻止替换正在使用的运行时。请先保存工作再退出旧窗口。此命令不执行 Git 拉取。

在命令行按 1–5 切换代码、Agent、文稿、演示和剪辑。应用源码保存后自动构建，按 F5 载入。扩展和 Rust 改动需要重启启动器。**每次启动使用全新的临时测试配置。** 当前测试窗口里记住的权限和网页草稿不会带到下次启动。请先导出重要内容。P 打开当前测试应用的权限管理中心，Q 关闭测试窗口。普通浏览器仍可跨会话记住选择。

启动器在测试浏览器中直接响应五个独立的 `https://应用名.websharp.test/` 来源。资源来自本机构建，无需开放端口或安装证书。仅在这个浏览器的测试来源中准备回环 WebSocket 所需的浏览器许可。文件、程序和终端等操作仍由 Web# 判权。日常 Chrome 中已加载的旧扩展可能需要在扩展管理页重新加载并确认 Chrome 要求的权限。

## 安装向导（Windows / macOS / Linux）

- **Windows**：双击 `release/WebSharp-Setup.exe`，界面自动跟随 Windows 系统语言切换中/英文。选择一个或多个浏览器安装完成后，点击**「打开插件管理页面」**即可一键直达对应浏览器的扩展管理页并加载扩展目录。
- **macOS / Linux**：运行 `bash installer/install-unix.sh`（卸载运行 `bash installer/uninstall-unix.sh`），自动完成 Chrome / Chromium / Edge / Opera / Firefox（macOS 含 Safari）的 Native Messaging 注册与登录自启；打包使用 `pnpm package:macos` / `pnpm package:linux`。

| 浏览器 | 插件管理页 | 加载方式 |
| --- | --- | --- |
| Edge | `edge://extensions` | 点击安装器「打开插件管理页面」，开启开发人员模式并加载指定目录 |
| Opera | `opera://extensions` | 点击安装器「打开插件管理页面」，开启开发者模式并加载指定目录 |
| Chrome | `chrome://extensions` | 点击安装器「打开插件管理页面」，开启开发者模式并加载指定目录 |
| Firefox 140+ | `about:addons` | 点击安装器「打开插件管理页面」，从文件安装已签名 `.xpi`（含 Firefox Android） |
| Safari（macOS / iOS） | Safari → 设置 → 扩展 | 使用 [`platforms/apple/`](platforms/apple/README.md) 容器与 `dist/safari/` |

Chrome 和 Opera 共用 Chrome Native Messaging 注册位置，向导为各浏览器生成独立扩展 ID。Edge 独立登记。Firefox 的已签名文件可放在 EXE 旁命名为 `WebSharp-Firefox.xpi`，也可以在向导中选择。打包前放入 release 目录会自动嵌入。向导比对内容，由 Firefox 验证签名。不要将未签名的 ZIP 改名安装。

## 自动连接与授权

开发版的扩展、SDK 和运行时需一起更新。运行时使用 `state/websharp.sqlite`，不导入旧授权或旧任务。以前的授权、拒绝和阻止设置都需重新决定。用户主动保存到磁盘的文件保持原样。

升级前请结束正在运行的任务，关闭使用旧版扩展的网页和管理中心。用安装器更新，保留原浏览器配置和扩展 ID，在扩展管理页点「重新加载」。若浏览器提示新增站点权限，需要确认启用。将站点访问设为「在所有网站上」或允许指定站点，保持「仅在单击时」会阻止自动连接。访问本地页面还需开启「允许访问文件 URL」。

扩展在 HTTPS 和本地 HTML 顶层页面准备通信。网页请求连接时自动建立会话。默认只在需要实际操作且没有匹配决定时询问。扩展不在隐私窗口、嵌套页面和普通 HTTP 页面工作。浏览器内置页和受保护的域名也可能无法使用。

| 操作 | 效果 |
| --- | --- |
| 打开网页 | 默认自动连接，未授权的来源只能申请操作。连接本身不写入许可。已阻止的网站仍无法连接。 |
| 网站请求选择文件或文件夹 | 首次在浏览器右上角确认网站能做什么，再用系统选择器指定对象。仅选中项对本页开放。刷新或断开后须重选。 |
| 仅本次 | 只用一次。批准启动任务也允许当前会话控制该任务并读取输出。 |
| 始终允许 / 拒绝 | 记住该网站在相应范围内的决定。选择文件时，始终允许仍需手动选取，增加访问能力会再问。命令、启动程序、移动和删除仅提供本次允许或拒绝。关闭提示不记住。 |
| 点击工具栏中的 WebSharp | 直接查看当前网站的八类权限。开启允许网站按需申请，关闭会阻止这类请求、清除已记住的决定。重新开启后回到按需询问。 |
| 打开权限管理中心 → 按网站 | 选择已连接或已保存的网站，也可粘贴 HTTPS 网址或本地 HTML 文件网址提前设置。展开对应权限可以限制访问范围、移除所选文件夹。 |
| 打开权限管理中心 → 按权限 | 选择一种权限，逐站查看和调整。完全访问和已阻止的网站需先改回「按权限管理」。 |
| 进程 | 查看和停止已启动的进程。关闭「后台运行」时如有后台任务，确认后会停止本站的受管后台任务。 |

网站可以申请文件与文件夹、文件活动监控、终端、运行应用程序、后台运行、网络连接、系统信息和任务管理。网站不用为连接 WebSharp 申请网络权限。

任务默认随当前页面会话结束。网站申请关页后继续运行时，启动和后台运行在同一个面板中确认。「网络连接」管理通过 WebSharp 发起的 HTTP 请求，按目标地址和请求方式记住。浏览器自己的请求和获准程序自行联网不经过这个开关。

「文件与文件夹」能查看已记住的访问方式和当前选中的项目。重置会结束该网站对所有已选项目的访问。也可选「仅限所选项目」，拒绝该范围之外的文件请求。终端与运行应用程序有独立权限，能够访问项目以外的文件。对不受信任的网站请保持这两项关闭。完全访问会跳过分类权限判断，仅在管理中心的权限模式中提供。

需要询问时，WebSharp 从浏览器工具栏弹出授权面板。浏览器不允许自动展开时，点带问号的扩展图标即可查看。命令内容默认折叠。PowerShell 终端可以在文件夹以外读写、运行命令和联网，只有信任该网站时才允许。

工具栏图标绿点表示正常，紫点表示正在使用额外权限、刚完成调用或仍有活动任务，红点表示服务异常。浏览器可在空闲时挂起扩展后台，网页请求和定期检查会唤醒它。使用 SDK 的页面无需手动连接。

## 直接打开本地 HTML

1. 安装或更新 0.2.0 的运行时、扩展和网页。已加载的扩展在管理页点一次「重新加载」。
2. 在浏览器的 WebSharp 扩展详情中开启「允许访问文件网址」。解压 WebSharp-Studio.zip，双击任意 HTML。
3. 页面自动连接。申请具体操作时核对弹窗里的文件路径和操作内容。

仅允许顶层本地盘符路径的 .html / .htm 文件。不会授予整个目录或所有 file: 页面本机权限。若原文件被替换，新内容将继承同路径授权。Full 允许当前文档的全部脚本操作本机，包括网页引入的远程脚本。请只授权你信任的文件。连接模型仍受服务端 CORS 限制。

## 从 Windows ZIP 手动安装 Chrome 版

1. 将整个 ZIP 解压到固定目录。在 Chrome 打开 `chrome://extensions`，启用开发者模式，选择“加载已解压的扩展程序”，选择包内 `extension` 目录，复制扩展 ID。
2. 在解压目录用普通用户 PowerShell 运行以下命令。安装脚本创建用户专属目录与 Chrome 的 HKCU Native Messaging 登记，启动独立 Supervisor。无需安装 Node 或 Rust。扩展路径改变导致 ID 改变时需重新登记。

```powershell
.\Install.ps1 -ExtensionId '替换为扩展ID'
& "$env:LOCALAPPDATA\WebSharp\bin\websharp.exe" doctor --json
```

3. 安装完成后服务会随当前用户登录启动。
4. 将包内 `examples` 目录作为静态文件放到你控制的独立 HTTPS 测试站点，使用浏览器正常信任的证书。站点 CSP 需允许连接本机随机端口 `ws://127.0.0.1:*`。若浏览器要求本地网络访问权限，需正常授权。不要关闭 TLS 或浏览器安全功能。
5. 打开示例页，检查连接状态。确认具体操作时核对网站地址。可在扩展管理中心撤权、查看或停止任务。
6. 卸载时先关闭网页会话并处理任务，再运行 `& "$env:LOCALAPPDATA\WebSharp\Uninstall.ps1"` 并在 Chrome 移除扩展。卸载会清除授权、历史和平台日志。未知状态的外部进程需自行核查。没有运行过的安装器和卸载器需先在隔离环境验证。

## 开发者文档、AI Skill 与最小模板

- **快速上手与迁移**：[开发者快速上手](docs/guides/quickstart.md) · [Electron / Tauri / CLI 迁移指南](docs/guides/migration.md) · [单文件打包与 Ed25519 签名](docs/guides/packaging-and-signing.md)
- **AI Coding Skill & LLM 索引**：[skills/websharp-dev/SKILL.md](skills/websharp-dev/SKILL.md)（可直接提供给 Claude Code / Antigravity / Cursor / Codex / Web# Agent 使用）· [llms.txt](llms.txt)
- **最小单文件 HTML 模板**：[examples/minimal-single-html/](examples/minimal-single-html/README.md)（零框架依赖，演示 `probe()` / `autoConnect()` / `PathRef` / 浏览器降级与单文件打包）
- **未来原生浏览器蓝图**：[FUTURE.md](FUTURE.md)（零拷贝 `<websharp-surface>` 3A GPU 架构、Direct Flip、Chunked CAS 流式资产与 Game Mode 输入设计）

## 官方应用套件（Web# Studio）

官方全套单文件 HTML 应用（Agent、Code、Illustrator 矢量绘图、提示词记录本、剪辑、文稿、演示与权限试炼小游戏）已迁入独立仓库 **[vexpaer/websharp-studio](https://github.com/vexpaer/websharp-studio)** 持续迭代。当前主仓库仍保留 [Studio 构建入口与说明](docs/studio.md) 以确保兼容性与本地集成测试闭环。运行 `pnpm build:web` 可生成单文件 HTML 与 `release/WebSharp-Studio.zip`。本地 HTML 和受信 HTTPS 站点均可连接。

## 基础 SDK 示例

- `terminal-workspace.html` 选择目录、分页浏览、编辑不超过 1 MiB 的 UTF-8 文件，使用 xterm.js 连接 ConPTY。
- `data-lab.html` 将后端路径设为安装目录 bin 下的 websharp-backend.exe 完整路径。读取 64 KiB 分页预览，对简单数字 CSV 的行数、总和和均值做原生聚合。未支持引号、转义或嵌套换行。
- `compute-agent.html` 可指定 Python、工作目录和 JSON 参数列表。模型请求为可选的 HTTPS POST，仅发送输入的 prompt，不自动执行返回文本。Restore last job 使用当前来源保存在 localStorage 的任务 ID。

## SDK

网页使用 `connect()` 建立一次会话。需要跟随权限变化、页面恢复自动更新连接状态时，调用 `autoConnect((session, mode) => { /* 更新页面 */ })`，卸载组件时调用返回的取消订阅函数。

包内 `sdk/dist/index.js` 是 ESM，`index.iife.js` 暴露全局 WebSharp，类型声明位于同一目录。仓库使用本地包 @websharp/sdk。未发布 npm 包。

```js
import { connect } from './sdk/dist/index.js'
const rt = await connect()
const job = await rt.process.spawn({executable: 'python', args: ['-c', 'print(42)']})
const decode = new TextDecoder()
for await (const event of job.output({follow:true})) {
  console.log(decode.decode(event.bytes, {stream:true}))
}
console.log(await job.wait())
await rt.disconnect()
```

## 开发构建

使用 Windows 11 x64、Rust GNU 工具链及 MinGW-w64 GCC。实测 Rust 1.96.0、Node 22.23.1、pnpm 11.5.0。工具链文件选择 stable GNU，CI 使用指定版本。原生代码集中在 crates/runtime，按二进制和模块划分。数据通道使用独立阻塞线程和每块确认。SDK、扩展、示例由 Vite 构建并在本地打包。

```powershell
pnpm install --frozen-lockfile
pnpm build
pnpm test
cargo test --workspace --locked
pnpm exec playwright install chromium --no-shell
pnpm test:e2e
pnpm package:windows
# 可选。Python 需已装 PyTorch，CUDA 测试需要真实的 NVIDIA CUDA 环境
pnpm benchmark
```

输出为 `release/WebSharp-Setup.exe`、`release/WebSharp-Windows-x64.zip`、`release/WebSharp-Studio.zip`、`release/extension.zip` 与 `dist/websharp-firefox.xpi`。向导使用 Windows .NET Framework 4.x 的 csc.exe 编译。打包时在临时目录验证安装、追加浏览器、重复运行与主机握手，跳过真实注册表写入。请阅读仓库内 [接口与边界](docs/API.md)、[验收记录](reports/validation.md)、[短基准原始数据](reports/benchmark.json) 和 [技术规格](SPEC.md)。

## 安全、贡献与开源协议

- **版本规则**：从 **`0.1.0`** 起步，每次发布/改动按 **`0.1.(i+1)`** 递增（`0.1.0` → `0.1.1` → `0.1.2` → …），详见 [CONTRIBUTING.md](CONTRIBUTING.md#3-versioning-policy--版本管理规则)。
- **开源协议**：本项目基于 **[MIT License](LICENSE)** 开源。
- **安全策略**：发现沙箱逃逸、权限绕过或本机通道安全问题，请勿公开提交 Issue，请按 [SECURITY.md](SECURITY.md) 通过 GitHub Security Advisories 私密报告。
- **参与贡献**：欢迎提交 Issue 与 PR，贡献前请阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 中的 Protocol v2 兼容红线与本地测试说明。


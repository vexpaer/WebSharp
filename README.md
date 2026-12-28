# Web#

Web# 让第三方网页在用户授权后使用本机文件、进程、终端和网络。网页通过 `@websharp/sdk` 发起请求。浏览器验证当前页面并展示授权面板，Rust 运行时执行权限检查和原生操作。

**开发版 0.1.12** 使用控制协议 v4 和 PB2 数据通道。SDK、扩展和运行时需要一起更新，离线 HTML 需要重新打包。开发阶段允许删除旧接口，不迁移旧数据。详见 [架构边界](ARCHITECTURE.md)、[API](docs/API.md) 和[操作表](contracts/request.schema.json)。

Windows 使用 AppContainer，macOS 和 Linux 有各自的进程隔离实现。Android 与 iOS 仅提供移动核心及容器接入代码。以会话返回的能力为准。「本地访问权限」三档互斥（禁止访问 / 沙箱访问 / 全局访问 ⚠️）同时约束文件操作与程序运行，完全访问与全局访问请仅对你掌握并信任的代码使用。

开发前先读[开发规范](DEVELOPMENT.md)。[贡献指南](CONTRIBUTING.md)列出构建与测试命令，[验收手册](docs/HANDOFF.md)说明不同改动需要验证的场景。

## Windows 开发快速启动

准备 Node.js、pnpm、Rust 和 Playwright Chromium 后，双击 `快速启动.cmd`。它会编译工作区代码、调用安装器更新当前用户的 Chrome 运行时与扩展，使用该工作区独立的 Chromium 开发配置打开启动页。浏览器配置保存在 `%LOCALAPPDATA%\WebSharp-Dev` 下，重复启动保留已记住的授权和浏览器数据。同一工作区一次只能打开一个测试浏览器。重新启动前先关闭上一次的测试窗口。已有任务可能阻止替换运行时。命令不会执行 Git 拉取。

可在仓库根目录放一份仅本机使用的 `quick-start.local.json`，双击后直接打开指定网页。示例配置适用于已安装依赖的本地项目。

```json
{
  "root": "../my-web-app",
  "page": "dist/index.html",
  "buildScript": "build"
}
```

`page` 相对 `root` 解析。设置 `buildScript` 后，启动器在目标项目目录执行 `node --run <脚本名>`。由目标项目判断是否需要重建并验证完整产物。只对可信项目启用。打开静态 HTML 时省略该字段。启动器等待扩展就绪后再打开网页，不预先授予设备权限。

`快速启动.cmd --check` 只编译、打包并用临时 Chromium 验证扩展和启动页加载，不执行安装。未配置启动页时使用 `https://starter.websharp.test/`，不监听本机 HTTP 端口。浏览器本地回环许可仅用于这个测试来源。

## 安装向导（Windows / macOS / Linux）

- **Windows**：双击 `release/WebSharp.exe`，界面自动跟随 Windows 系统语言切换中/英文。安装后打开「浏览器」，通过「离线加载」选取扩展。未识别的浏览器可用「找不到浏览器？」手动开启连接并查看内核教程。
- **macOS / Linux**：运行 `bash installer/install-unix.sh`（卸载运行 `bash installer/uninstall-unix.sh`），自动完成 Chrome / Chromium / Edge / Opera / Firefox（macOS 含 Safari）的 Native Messaging 注册与登录自启；打包使用 `pnpm package:macos` / `pnpm package:linux`。

| 浏览器 | 插件管理页 | 加载方式 |
| --- | --- | --- |
| Edge | `edge://extensions` | 点击安装器「打开插件管理页面」，开启开发人员模式并加载指定目录 |
| Opera | `opera://extensions` | 点击安装器「打开插件管理页面」，开启开发者模式并加载指定目录 |
| Chrome | `chrome://extensions` | 点击安装器「打开插件管理页面」，开启开发者模式并加载指定目录 |
| Brave、Vivaldi、Chromium（Windows） | `chrome://extensions` | 使用各自的离线目录。其他 Chromium 浏览器可尝试 Chromium 目录，需支持 Chrome 原生消息注册位置 |
| Firefox 140+ | `about:addons` | 点击安装器「打开插件管理页面」，从文件安装已签名 `.xpi`（含 Firefox Android） |
| Safari（macOS / iOS） | Safari → 设置 → 扩展 | 使用 [`platforms/apple/`](platforms/apple/README.md) 容器与 `dist/safari/` |

Windows 管理器将插件的实时连接、自动重载能力和浏览器注册开关分别显示。绿底表示存在活动连接，黄底表示版本不一致。打开「⋯」可查看数据与重载通道的状态。自动重载将断开该浏览器中同一扩展 ID 的在线配置，请保存工作，重载后刷新网页。首次升级到 0.1.12 时，请在浏览器的扩展管理页手动重载一次，Firefox 需安装新版签名包。

Chrome、Opera、Brave、Vivaldi 和 Chromium 共用 Chrome Native Messaging 注册位置，向导为各浏览器生成独立扩展 ID。Edge 独立登记。Firefox 的已签名文件可放在 EXE 旁命名为 `WebSharp-Firefox.xpi`，也可以在向导中选择。打包前放入 release 目录会自动嵌入。向导比对内容，由 Firefox 验证签名。不要将未签名的 ZIP 改名安装。

## 自动连接与授权

开发版的扩展、SDK 和运行时需一起更新。运行时使用 `state/websharp.sqlite`，不导入旧授权或旧任务。以前的授权、拒绝和阻止设置都需重新决定。用户主动保存到磁盘的文件保持原样。

升级前请结束正在运行的任务，关闭使用旧版扩展的网页和管理中心。用安装器更新，保留原浏览器配置和扩展 ID，在扩展管理页点「重新加载」。若浏览器提示新增站点权限，需要确认启用。将站点访问设为「在所有网站上」或允许指定站点，保持「仅在单击时」会阻止自动连接。访问本地页面还需开启「允许访问文件 URL」。

扩展在 HTTPS 和本地 HTML 顶层页面准备通信。网页请求连接时自动建立会话。默认只在需要实际操作且没有匹配决定时询问。扩展不在隐私窗口、嵌套页面和普通 HTTP 页面工作。浏览器内置页和受保护的域名也可能无法使用。

| 操作 | 效果 |
| --- | --- |
| 打开网页 | 默认自动连接并处于「沙箱访问」，未授权的来源只能申请具体操作。连接本身不创建工作目录也不写入许可。已阻止的网站仍无法连接。 |
| 申请专属工作目录 / 选择本地文件夹 | 网站首次访问专属工作目录（`app`）时会弹窗请求存储权限，获准后才分配目录；调用目录选择器（`fs.select`）则直接打开系统选框，选定目录即视为授权（从「禁止访问」选择目录会直接进入「沙箱访问」）。 |
| 申请全局访问 ⚠️ | 网页可申请敏感权限「全局访问（关闭沙箱）」，弹出带风险警告的确认窗；用户可在「仅本次会话 / 始终允许 / 拒绝」中选择，或随时在弹窗与管理中心切换三档本地访问权限。 |
| 仅本次 | 只用一次。批准启动任务也允许当前会话控制该任务并读取输出。 |
| 始终允许 / 拒绝 | 记住该网站在相应范围内的决定。命令、启动程序、移动和删除仅提供本次允许或拒绝。关闭提示不记住。 |
| 点击工具栏中的 WebSharp | 直接查看和切换当前网站的「本地访问权限」（禁止访问 / 沙箱访问 / 全局访问 ⚠️）及八类能力开关。 |
| 打开权限管理中心 → 按网站 | 选择已连接或已保存的网站，也可粘贴 HTTPS 网址或本地 HTML 文件网址提前设置三档本地访问与各类开关，展开可限制访问范围、移除所选文件夹。 |
| 打开权限管理中心 → 按权限 | 选择「本地访问权限」或任意能力分类，逐站查看和调整。完全访问和已阻止的网站需先改回「按权限管理」。 |
| 进程 | 查看和停止已启动的进程。关闭「后台运行」时如有后台任务，确认后会停止本站的受管后台任务。 |

网站可以申请文件与文件夹、文件活动监控、终端、运行应用程序、后台运行、网络连接、系统信息和任务管理，也可以在必要时申请敏感的「全局访问」。网站不用为连接 WebSharp 申请网络权限。

任务默认随当前页面会话结束。网站申请关页后继续运行时，启动和后台运行在同一个面板中确认。「网络连接」管理通过 WebSharp 发起的 HTTP 请求，按目标地址和请求方式记住。浏览器自己的请求和获准程序自行联网不经过这个开关。

「本地访问权限」同时作为文件管理边界与程序运行边界：在「禁止访问」下无法访问工作目录也无法运行程序；在「沙箱访问」下，文件读写与已批准运行的程序/终端均被系统内核沙箱约束在专属工作目录及选定目录内；仅「全局访问 ⚠️」允许访问宿主机任意文件并以当前用户权限运行程序。

需要询问时，WebSharp 从浏览器工具栏弹出授权面板。浏览器不允许自动展开时，点带问号的扩展图标即可查看。命令内容默认折叠。PowerShell 与运行程序需独立授权，请只向可信站点开放全局访问或运行程序权限。

工具栏图标绿点表示正常，紫点表示正在使用额外权限、刚完成调用或仍有活动任务，红点表示服务异常。浏览器可在空闲时挂起扩展后台。有活动任务时扩展按需检查状态。使用 SDK 的页面无需手动连接。

## 直接打开本地 HTML

1. 同时更新运行时、扩展和网页。已加载的扩展在管理页点一次「重新加载」。
2. 在浏览器的 WebSharp 扩展详情中开启「允许访问文件网址」。解压 WebSharp-Studio.zip，双击任意 HTML。
3. 页面自动连接。申请具体操作时核对弹窗里的文件路径和操作内容。

仅允许顶层本地绝对路径的 HTML 文档。默认以完整文件的 SHA-256 识别应用。相同内容使用同一份授权，修改内容会得到新身份。频繁更新的单文件应用可以选择[开发者签名](docs/guides/packaging-and-signing.md)。签名校验失败会阻止连接。

HTTPS 来源相同但无法核实网页版本，或本地文件暂时无法读取时，沿用原许可前会出现[身份风险提示](docs/permissions.md)。网页报告的版本号和摘要都不能作为授权依据。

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

官方全套单文件 HTML 应用（Agent、Code、Illustrator 矢量绘图、提示词记录本、剪辑、文稿、演示与权限试炼小游戏）独立维护在 **[vexpaer/websharp-studio](https://github.com/vexpaer/websharp-studio)**，在线访问地址：[Web# Studio Portal](https://vexpaer.github.io/websharp-studio/)。本仓库专注于 Web# 本地运行时、浏览器扩展、`@websharp/sdk` 与最小示例模板。

## 基础 SDK 示例

在源码目录运行 `pnpm build` 和 `pnpm build:examples`，然后打开 `dist/examples` 中的页面。安装包只包含平台组件，示例及演示后端单独构建。

- `terminal-workspace.html` 选择目录、分页浏览、编辑不超过 1 MiB 的 UTF-8 文件，使用 xterm.js 连接 ConPTY。
- `data-lab.html` 在 Windows 上将后端路径设为 `examples/native-backend/target/debug/websharp-backend.exe` 的绝对路径。读取 64 KiB 分页预览，对简单数字 CSV 的行数、总和和均值做原生聚合。未支持引号、转义或嵌套换行。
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

使用 Windows 11 x64、Rust GNU 工具链及 MinGW-w64 GCC。实测 Rust 1.96.0、Node 22.23.1、pnpm 11.5.0。工具链文件选择 stable GNU，CI 使用指定版本。原生代码集中在 crates/runtime，按二进制和模块划分。每个会话按需建立一条多路复用数据通道。SDK 和扩展由 Vite 构建并在本地打包。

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

输出为 `release/WebSharp.exe`、`release/WebSharp-Windows-x64.zip`、`release/extension.zip` 与 `dist/websharp-firefox.xpi`。向导使用 Windows .NET Framework 4.x 的 csc.exe 编译。打包时在临时目录验证安装、追加浏览器、重复运行与主机握手，跳过真实注册表写入。请阅读仓库内 [接口与边界](docs/API.md)、[验收记录](reports/validation.md)、[短基准原始数据](reports/benchmark.json) 和 [技术规格](SPEC.md)。

## 安全、贡献与开源协议

- 开发版本和构建检查见 [贡献指南](CONTRIBUTING.md)。
- **开源协议**：本项目基于 **[MIT License](LICENSE)** 开源。
- **安全策略**：发现沙箱逃逸、权限绕过或本机通道安全问题，请勿公开提交 Issue，请按 [SECURITY.md](SECURITY.md) 通过 GitHub Security Advisories 私密报告。
- **参与贡献**：欢迎提交 Issue 与 PR，贡献前请阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 中的 协议演进规则与本地测试说明。


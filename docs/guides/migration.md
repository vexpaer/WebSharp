# 从 Electron / Tauri / 本地 CLI 迁移到 Web# 单文件 HTML

本指南帮助你把现有的 Electron、Tauri、Python GUI 或 Node.js 本地工具迁移成 **零安装、单文件 HTML（或静态 HTTPS 站点）** 的 Web# 应用，同时保持跨平台与 OS 内核沙箱安全。

---

## 1. 能力对照迁移表

| 原桌面框架 API | Web# 等价原语 | 迁移要点 |
| --- | --- | --- |
| Electron `ipcRenderer` + `preload.js` / Tauri `invoke` | 直接在前端调用 `@websharp/sdk` | 无需自建 preload / IPC 通道；前端直接消费强类型异步原语。 |
| `fs.readFile` / `fs.writeFile`（应用配置与数据库） | `rt.fs.read` / `rt.fs.write` + `{ root: "app", path: "..." }` | 放弃 `os.homedir()` / `%APPDATA%` 拼接，直接用 `root: "app"` 隔离存储。 |
| `dialog.showOpenDialog` + 读写用户工程 | `rt.fs.select({ kind: "directory", access: "readwrite" })` + `rt.fs.child(dir.ref, rel)` | 必须在用户点击回调（User Gesture）内调用；仅选区范围内可读可写，刷新后需重选。 |
| SQLite / 随机大文件读写 | `rt.fs.open` → `readAt` / `writeAt` → `close` | 4 步随机句柄，无需把几百 MB 文件整块读入内存。 |
| `chokidar` / `fs.watch` | `for await (const ev of rt.fs.watch(dir, { recursive: true, signal }))` | 事件驱动零轮询，记得传 `AbortSignal` 及时释放。 |
| `child_process.spawn` / `node-pty` | `rt.proc.start({ ..., io: "pipes" \| "pty" \| "framed", singletonKey })` | 进程、终端、常驻守护服务全部统一到 `proc.start`；同一会话以相同参数复用活动进程时传 `singletonKey`。 |
| 绕过 CORS 请求本地模型/内网 API | `rt.network.fetch(url, { method, headers, body, bearer })` | 按目标来源 + HTTP Method 授权；严禁传 `Cookie`、`Host`、`Origin` 等受限头。 |
| 内置大体积二进制（如 FFmpeg / Python / 模型工具） | `rt.artifact.ensure({ url, sha256, format: "zip" })` | 不必塞进 200 MB 安装包；按需下载、SHA-256 校验、全机跨站只读去重。 |
| Electron BrowserWindow + 主进程 | 浏览器标签页本身 + 可选 `proc.start({ ..., window: "native" })` | 界面全部用 HTML/CSS；重型原生窗口用 `window: "native"` 承接。 |

---

## 2. 典型架构迁移步骤（4 步完成）

### 第 1 步：把主进程拆分为「纯前端逻辑 + 极薄原生边界」
- 原本写在 Electron Main 里的状态管理、JSON/Markdown/Office 解析、Canvas 渲染、UI 路由全部留在浏览器端（纯 JS/WASM）。
- 只有真正必须触碰 OS 的部分（读写本机大工程、执行本机 CLI/编译工具、访问无 CORS 的本机 HTTP 服务）才调用 `rt.*`。

### 第 2 步：去掉所有绝对路径硬编码，全面改用 `PathRef`
错误写法（在默认沙箱模式会报 `SANDBOX_RESTRICTED`）：
```ts
// 错误：硬编码宿主路径
await rt.fs.write({ root:"host", path: "C:\\Users\\Alice\\my-app\\config.json" }, { mode: "replace" });
```
正确写法：
```ts
// 正确：应用私有目录，Windows / macOS / Linux 全自动隔离
await rt.fs.write({ root: "app", path: "config.json" }, { mode: "replace" });

// 正确：用户目录用 select() + child()
const projectDir = await rt.fs.select({ kind: "directory", access: "readwrite" });
const configRef = rt.fs.child(projectDir.ref, "src/index.ts");
```

### 第 3 步：处理长驻后台脚本 / CLI 工具（避开 Windows 32K 命令行坑）
如果你原来在 Electron 里启动过内联 PowerShell / Python Worker 脚本：
- **切勿**把超过几 KB 的脚本通过 `-EncodedCommand` 或 `-Command "..."` 塞进命令行参数！Windows `CreateProcess` 硬上限为 **32,767 字符**，UTF-16LE Base64 会膨胀 2.67 倍，超过约 12 KB 脚本就会直接启动失败。
- **正确模式**：使用极短命令行（< 400 字符）+ `stdin: "pipe"`，进程拉起后把完整脚本文本或 Base64 通过 `proc.write(...)` 从 stdin 喂入执行，并配合 `singletonKey` 在当前会话内复用常驻 worker。

### 第 4 步：尊重安全红线与用户控制权
1. **优先在默认沙箱内完成功能，仅在确有必要时申请全局访问**：普通应用 95% 的场景用 `app`（按需申请工作目录）+ `selection:*`（目录选择即授权）+ `artifact:*` + `network` 即可完全跑通；只有确实需要全盘宿主机访问（如桌面自动化 Computer Use 或系统级 AI Agent）时，才在用户点击后调用 `rt.access.requestGlobal()` 申请敏感的「全局访问」权限，并在拒绝时诚实展示沙箱降级能力。
2. **永远不要把敏感 API Key 写进 `localStorage`**：敏感密钥保留在内存或会话态中，或者使用 OAuth 令牌刷新机制。
3. **支持无插件降级与特征检测**：先用 `rt.has("fs.open")` / `rt.has("artifact.ensure")` 检测能力，避免在能力受限平台（如移动端）直接崩溃。

---

## 3. 从 Tauri / Python 桌面工具迁移的常见模式

### 场景 A：Python 数据分析 / AI 工具
- **前端**：单文件 HTML（React/Vanilla + 图表/表单）。
- **后端**：若用户机器已有 Python，使用 `rt.environment.resolve("python3")` 检查可用性；若需自带运行时，用 `rt.artifact.ensure` 拉取便携版 Python 或编译好的单文件后端二进制，再通过 `rt.proc.start({ io: "pipes", stdin: "pipe", singletonKey: "py-worker" })` 用 JSON-Lines 与网页双向高速通信。

### 场景 B：本地编辑器 / 文档 / 媒体工具（参考 `websharp-studio`）
- **离线草稿**：浏览器 IndexedDB 自动保存（无插件也能直接编辑与导出）。
- **连接 Web# 后增强**：打开本机目录树、原路径 `Ctrl+S` 写回、调用本机 `ffmpeg` / 编译器 / 终端。
- **单文件分发**：打包成单个离线 `.html` 文件，用户双击即可打开运行，无需安装 150 MB 的 Electron 运行时。

继续阅读：[单文件打包与 Ed25519 签名发布指南](packaging-and-signing.md)。

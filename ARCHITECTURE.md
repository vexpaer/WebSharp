# Web#（原 Positron）— Platform Architecture

**版本：0.3.1（Protocol v2）· 2026-12-22**

**演进基线：`4f3252a`（Protocol v2 · 分类权限 · 零轮询事件流 · `network.fetch`）**  
**配套文档：[PRD.md](PRD.md) · [DESIGN.md](DESIGN.md) · [SPEC.md](SPEC.md) · [docs/API.md](docs/API.md) · [docs/permissions.md](docs/permissions.md)**

Windows AppContainer 子进程只继承标准输入、输出和错误句柄。未请求输入时，管道返回 EOF。PowerShell 文本管道逐个完成对象格式化，避免显式退出时丢失缓冲的表格。

> 目标：用极少几个高度正交的原语，构建像 **Git** 和 **Node.js** 一样稳定、克制、优雅的 Web App 本地底座——今天写的网页，十年后无需修改即可直接运行。

---

## 1. 四条地基铁律

1. **如无必要，勿增原语（Plumbing Only）**  
   内核只保留不可再分的系统原语。浏览器已有标准 Web API（如通知、剪贴板）不重复造轮子；业务逻辑（LLM、音视频、Office、游戏引擎）一律留在网页或应用自有原生后端。
2. **一通道、一模型（One Transport, One Stream）**  
   每个会话只维持 **1 条持久全双工异步多路复用连接**（带 `stream_id`、信用窗口流控与心跳）。小文件、大文件、终端、滚动日志、目录监听、HTTP 流、原生服务全部跑在这同一条通道上，消除多套传输并存和每连接一线程。
3. **永久单一信封 + 能力演进（Freeze Envelope, Evolve via Capabilities）**  
   不搞多版本路由地狱。永久冻结外层协议信封（`v: 2`），所有未来演进严格遵循 **Additive-Only**（只增可选字段与新能力名），网页通过 `session.has(capability)` 做特征检测，并用锁定在 `tests/compat/` 的历史 SDK 产物做永久 CI 回归。
4. **安全由 OS 内核强制，双模式泾渭分明**  
   所有站点默认运行在 **OS 内核沙箱（Sandbox Mode）** 中；仅允许用户在扩展管理中心手动二次确认切入 **无沙箱模式（Unsandboxed Mode）**，网页永无权申请或诱导切换。

> **物理边界声明**：3A 独占全屏 GPU 零拷贝合成、无劫持全局热键（如 `Ctrl+W`）与内核反作弊属于普通浏览器的物理边界，留待后续自带 Positron 原生能力的浏览器彻底解决；扩展阶段以独立原生窗口（`window: "native"`）诚实承接。

---

## 2. 统一核心模型：只有 1 个路径抽象 + 5 个正交原语

### 2.1 统一 `PathRef`（贯通桌面、移动端、沙箱与缓存的核心抽象）

彻底消灭 OS 盘符泄漏和 `fs.appDir()` 等特例 API，所有文件与可执行体引用统一收敛为一种结构：

```ts
type PathRef = {
  root:
    | "app"                // 本应用的隔离持久化数据目录（卸载可一键清理）
    | "cache"              // 本应用的可回收缓存目录（LRU）
    | `selection:${string}`// 用户显式选择的文件/目录（对应 Win ACL / macOS Bookmark / Android SAF / iOS Picker）
    | `artifact:${string}` // 只读内容寻址包（sha256 全局去重，沙箱可安全执行但不可改写）
    | "host";              // 完整宿主绝对路径（仅 Unsandboxed 模式可用）
  path: string;            // 统一 POSIX 风格相对路径（由 Runtime 规范化并强制防越界）
};
```

这一种结构同时统一了：应用私有存储、缓存、用户选区权限、去中心化二进制/资源包、以及跨 OS/移动端路径表示。

### 2.2 五大正交原语族

| 原语族 | 精简职责 | 关键能力 |
|---|---|---|
| **`session`** | 身份、能力发现、生命周期 | `probe()` 毫秒探测、`connect()` 返回 `capabilities: string[]` 与 `sandboxMode`、`on("state" \| "close" \| "revoked")` |
| **`fs`** | 基于 `PathRef` 的文件与目录 | 整文件流 `read/write`（原子落盘）、`list/stat/mkdir/move/remove`、事件驱动 `watch`、以及极简 4 步随机句柄 `open / readAt / writeAt / close`（解锁 SQLite/大工程/暂存盘） |
| **`proc`** | **统一进程、终端、后台任务与原生服务** | 一套生命周期模型覆盖全部执行：`io: "pipes" \| "pty" \| "framed"`、`lifetime: "session" \| "persistent"`、可选 `singletonKey`（多标签自动复用同一后端）、滚动偏移日志断线续读（SDK 可保留 `process/terminal/services` 语法糖别名） |
| **`network`** | 按目标 Origin 授权的可控流式 HTTP | `GET/POST/PUT/PATCH/DELETE/HEAD`、query string、安全请求头、流式大请求/响应体、同源或已授权目标的安全重定向、可配系统代理（回环强制直连）、严禁浏览器 Cookie 与危险头 |
| **`artifact`** | 去中心化内容寻址只读存储（零商店） | `ensure({ url, sha256, format?: "raw" \| "zip" }) -> PathRef("artifact:<sha256>")` + `remove`。无中心化服务器、无依赖图解析；强制 SHA-256 校验、Range 断点续传、全机跨站只读去重、LRU 回收 |

---

## 3. 四层清晰边界（绝不提前过度拆包）

```text
Layer 1 · 契约与公开 SDK     contracts/request.schema.json + packages/web-sdk/
                             (单一真相源；网页完全不感知底层传输通道)
          │
Layer 2 · 薄宿主适配层        packages/extension/ (extension-core + 极薄浏览器胶水)
                             Chromium / Firefox / Safari(Swift XPC) / Mobile Companion / 未来自研浏览器
          │
Layer 3 · 跨平台微内核 (Rust)  Supervisor Core：协议路由、身份与权限引擎、分片细锁、
                             每站点配额、tokio 异步多路复用流引擎
          │  (内部 Rust Trait 边界：mod platform，暂不提前拆 6 个空 Crate)
Layer 4 · 平台驱动实现         windows.rs (AppContainer, JobObject, ConPTY, Win32)
                             后续按需填入 macos.rs / linux.rs / android / ios
```

### 跨平台真实能力矩阵（诚实降级，按 `capabilities` 声明）
- **Windows / macOS / Linux**：完整 5 原语 + 内核沙箱 / 手动无沙箱；macOS 完整版采用 Developer ID 公证 DMG（内嵌 Safari 扩展与 XPC 桥）。
- **Android**：Firefox 扩展 + 轻量 Companion App（服务不支持扩展的 Android Chrome/Edge）；能力聚焦 `fs(SAF)`、`artifact(NDK)`、`network` 及可选远程中继至桌面 Positron。
- **iOS**：Safari Web Extension（Swift 容器 + App Group）；严格遵循系统限制，聚焦 `fs(Document Picker)`、原生计算/硬件服务及**加密远程中继至用户桌面 Positron**。

---

## 4. 双模式安全：OS 内核沙箱 + `file://` 双模式身份

### 4.1 执行隔离：默认 Sandbox vs 手动 Unsandboxed
- **Sandbox Mode（默认）**：子进程由 OS 内核强制隔离（Windows **AppContainer**、macOS **App Sandbox**、Linux **Landlock LSM**）。物理上看不到用户主目录、SSH 密钥、浏览器 Cookie 或其他 App 数据，仅可访问：`root: "app" | "cache"`、用户显式授权的 `selection:*`、只读的 `artifact:*`，以及已授权的 `network`。
- **Unsandboxed Mode（手动）**：仅能在扩展管理中心由用户手动开启并二次确认，以当前 OS 用户完整权限运行（开放 `root: "host"` 与自由命令行），面向自研工具和重度开发场景。

### 4.2 应用身份持久化：只在缺失身份的地方补签名
- **HTTPS 站点**：直接由浏览器 TLS `origin` 认证身份，**不叠加多余的 HTTPS 二次签名层**。
- **本地 HTML（`file://`）**——分两种模式，全部由 **Rust Supervisor 直接读取磁盘文件校验**（绝不采信网页自报）：
  - **无签名模式（Unsigned · 默认）**：主键绑定 `path + SHA-256`。
    - 同路径同哈希 → 静默放行；
    - 移动/改名但哈希相同 → 自动识别并允许平滑迁移授权；
    - 同路径但哈希变化 → **阻断静默继承**，弹窗告知文件已变更并要求确认（防同名覆盖提权）。
  - **有签名模式（Signed · 开发者可选）**：通过 `positron sign app.html` 在文件末尾追加单行 HTML 尾注（签名覆盖尾注前全部字节，不破坏双击打开）：
    ```html
    <!-- positron-sig:v1 app=dev.positron.agent pub=<ed25519_pub> sig=<ed25519_sig> -->
    ```
    授权主键升级为 **`signed:<pub_fingerprint>:<appId>`**。同一私钥签发的新版本或移动路径后**免重复授权且保留 `root: "app"` 数据目录**；任何 1 字节篡改即验签失败。若文件内含未带 SRI 的远程脚本，授权界面如实标示。

---

## 5. 统一异步多路复用数据面与隔离

- **单连接多路复用**：每会话 1 条持久全双工异步连接（`tokio`），24 字节对齐帧头含 `stream_id` 与信用窗口 `credit` + `PING/PONG` 心跳。
  - 读小文件只需在复用连接上发 **1 个带 `FIN` 标记的数据帧**（天然单次 RTT，无需另设独立“Fast Path 协议”或 `*Batch` RPC）。
  - 彻底消除 `MAX_STREAMS = 64` 限制与每连接开 OS 线程的开销。
- **分片细锁 + 单站点配额**：拆分全局 `Mutex<State>`（Sessions / Grants / Procs / Artifacts / Streams 独立加锁，I/O 零持全局锁）；按应用身份限制并发逻辑流、内存缓冲与 `fs.watch` 数量，杜绝坏邻居互相拖死。

---

## 6. 十年兼容与分阶段落地（从基线 `4f3252a` 起步）

### 兼容性保障
- 协议外层永远停留在冻结契约，新增功能只加可选字段与新 `capability`；
- 每次发稳定版，将编译后的 `@positron/sdk` 锁定进 `tests/compat/`，CI 强制跑通全部历史版本 SDK。

### 精简 4 阶段实施顺序（前置去耦合 + 独立全兼容阶段）

> **前置纪律**：Phase 1～3 期间所有新增代码严格遵守平台无关（`PathRef` 相对路径、同时兼容 Windows 盘符与 POSIX `file:///` 路径、Rust 内部先立 `mod platform` Trait、扩展保持 `browser.ts` 薄适配），避免在进入兼容阶段时返工。

1. **Phase 1 · 身份与契约硬化**  
   `probe()` + 能力位图 `capabilities` + 生命周期事件 + `file://` 双模式身份（默认磁盘 SHA-256 + 可选 Ed25519 尾注签名与 `positron sign`）+ 冻结首个 `tests/compat/` 兼容夹具（同时解除 `file://` 的 Windows 盘符硬编码，预留 POSIX 绝对路径）。
2. **Phase 2 · 统一复用数据面与核心原语**  
   `tokio` 异步 + 分片细锁 + 单连接多路复用流（替代每操作建 WS / 开线程）+ 统一 `PathRef`（`app / cache / selection / host`）+ `fs` 4 步随机句柄 + 完整可控 `network` + `proc`（合并进程/终端/任务/服务与 `singletonKey`）。
3. **Phase 3 · 内核沙箱与内容寻址分发**  
   Windows **AppContainer** 默认沙箱 + 管理中心手动无沙箱切换 + `artifact.ensure(url, sha256)` 内容寻址只读缓存（直接产出 `PathRef("artifact:<sha256>")`）。
4. **Phase 4 · 全浏览器 × 全系统兼容（5 浏览器 × 5 系统独立专项阶段）**
   - **4A · 三大桌面 OS × 五大桌面浏览器全矩阵**：
     - **OS 驱动补全**：沿 `mod platform` Trait 完成 **macOS**（App Sandbox / Security-Scoped Bookmarks / Unix PTY / Metal 指标 / Developer ID 公证 DMG）与 **Linux**（Landlock LSM / Namespace / Unix PTY / XDG Desktop Portal / `.deb` & AppImage）驱动，补齐与 Windows 同等的 5 大原语。
     - **五浏览器全覆盖与签名分发**：补齐 **Chrome / Edge / Opera** 三端 Native Messaging 登记与商店固定 ID、**Firefox** 签名 XPI 与全套端到端本机授权回归、以及 **Safari（macOS）** Swift 容器 App + `SafariWebExtensionHandler` XPC 桥接。
     - **跨平台 Conformance CI**：GitHub Actions 在 `windows-latest`、`macos-latest`、`ubuntu-latest` 上跑同一套冻结 `tests/compat/` 测试。
   - **4B · 两大移动 OS 全兼容（Android / iOS）**：
     - 同一份 Rust 核心经 UniFFI/JNI 嵌入移动端容器，彻底复用协议、权限引擎与 `PathRef`。
     - **iOS**：Safari Web Extension（Swift + App Group + Document Picker 书签）+ 加密远程中继至用户桌面 Positron。
     - **Android**：Firefox 扩展 + 轻量 Companion App（SAF 目录树 + NDK/原生库 + 为不支持扩展的 Android Chrome/Edge/Opera 提供受控本地配对桥，保持 `@positron/sdk` 零改动接入）。


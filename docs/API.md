# Web# 接口与限制

开发期以[当前操作表](../contracts/request.schema.json)为准。SDK、扩展和运行时使用同一版控制协议。

Windows 沙箱中使用 `shell: "powershell"`、`io: "pipes"` 时，运行时优先选择系统安装的 PowerShell 7，回退到 Windows PowerShell 5.1。命令以非交互文本模式运行，显式 `exit` 的退出码保留在作业状态中。若 `Get-Location` 显示会话驱动器 `WebSharp:\`，可用 `(Get-Location).ProviderPath` 获取对应的本机目录。

当前控制协议为 v4，版本不符时返回 `VERSION_MISMATCH`。SDK 只接受会话声明的能力列表，首次结果见 `session.initial`，需要刷新时再调用 `session.info()`。

每个会话按需建立一条 PB2 连接。单应用并发流上限为 256，文件监控上限为 32，随机读写句柄上限为 64。流量由信用窗口控制。连接关闭或会话撤销会中止对应流。

需要持续传输原生进程标准输入时，使用 `const writer = (await job.openStdin(signal)).getWriter()`。依次等待 `writer.write(bytes)`、`writer.close()` 和 `job.closeStdin()`。前者关闭当前数据通道，最后一步才向子进程发送 EOF。该通道应由一个写入者独占。

发现运行时推荐先调用无副作用的 `await probe()`：不弹窗、默认 800ms 快速返回 `{ available, extensionInstalled, hostConnected, protocolVersion, runtimeVersion, platform, mode, localAccess, identity, capabilities, reason }`。自动连接可调用 `autoConnect((session, mode) => { /* 更新页面 */ })`。会话支持同步能力探测 `session.has(capability)` 与官方生命周期订阅 `session.on("state" | "close" | "revoked", fn)`。请求 ID 用于关联响应，跨连接重复启动只按显式 `operationKey` 去重。

完整类型见 [types.ts](../packages/web-sdk/types.ts)。以下为当前实现边界。

- `connect` / `probe` 支持顶层 HTTPS 以及 Windows / POSIX 本地 `file:///` HTML 文档。本地文件采用双模式身份（全部在 Rust Supervisor 直接读取磁盘字节校验，不信任页面输入）：
  - **无签名模式（默认）**使用 `sha256:<完整摘要>`。相同字节的副本共享授权、应用存储和撤销操作。新内容使用独立身份，原路径只能帮助识别变化和保留拒绝。
  - **可选 Ed25519 签名**使用 `signed:<完整公钥指纹>:<应用 ID>`。使用 `websharp keygen --out dev.key`、`websharp sign app.html --key dev.key --app com.example.app`、`websharp verify app.html`。签名错误返回 `SIGNATURE_INVALID`。
  - **无法核实**。单文件上限为 64 MiB。无法读取或超过上限时，`identity.mode` 为 `unverified`。引用外部脚本的文件标记 `hasExternalScripts`。两者均锁定在沙箱内（不可申请或切换全局访问），新申请只支持本次允许。
  - **身份复核**。HTTPS 同源页面或无法读取的旧文件尝试复用已保存的权限时，由运行时要求扩展复核。关闭提示取消当前请求，拒绝返回 `DENIED`。详情见[授权设计](permissions.md)。复核通道仅供浏览器扩展使用。
- **三档互斥本地访问权限（`localAccess: "none" | "sandbox" | "global"`）与统一沙箱边界**：
  - **默认 `sandbox`（沙箱访问，推荐）**：统一约束文件操作与程序/终端运行边界（Windows AppContainer + Job Object、Linux Landlock、macOS Seatbelt；沙箱交互终端目前只在 Windows 使用 ConPTY）。如果平台不能提供所需隔离，启动会失败。沙箱模式下，`root: "host"` 会被硬拦截并返回 `SANDBOX_RESTRICTED`（即使处于 `mode: "full"`）。
  - **`none`（禁止访问）**：不分配工作目录；即使先前已分配工作目录，切换为 `none` 后也将立即无法访问（不会删除磁盘上的已有文件），同时阻止本地文件读写、监控、制品写入和程序/终端运行。用户在 `none` 状态下通过 `fs.select()` 选择目录时，会直接进入 `sandbox` 模式。
  - **`global`（全局访问 ⚠️，敏感权限）**：关闭沙箱隔离，允许访问任意宿主机文件（`root: "host"`）并以当前用户权限运行已批准的程序和终端。开发者可通过 `rt.access.requestGlobal()`（需前台用户手势）弹出敏感权限确认，用户可选择「仅本次会话」「始终允许」或「拒绝」；用户也可以在扩展弹窗或管理中心通过管理接口 `grant.localAccess` 手动在三档之间切换。
- **应用专属沙箱工作目录按需授权（`fs.storage.request`）**：
  - 安装插件时预先建立根目录 `apps/`，但**单个站点的专属工作目录（`app` / `cache`）不会在连接时自动创建**。只有在站点显式调用 `rt.fs.requestStorage()` 或首次读写 `app` / `cache` 并获得用户同意后，才为其分配专属目录。
  - 在 `sandbox` 模式下，如果站点未申请存储权限但获准运行程序，子进程不会获得或创建 `apps/<hash>/data`，而是使用随任务结束即自动清理的临时沙箱目录（或已选目录）。
- `PathRef` 必须提供 `root` 和 `path`。虚拟根包括 `app`、`cache`、`selection:<id>`、`artifact:<sha256>`。仅 `localAccess === "global"` 时可请求 `host`。缓存按修改时间在后台合并清理，512 MiB 是每个应用的软目标。
- 4 步随机访问文件句柄：`fs.open(ref, { mode: "read" | "readwrite" | "create" | "truncate" })` → `handle.readAt(offset, length)` / `handle.writeAt(offset, data, { sync, truncate })` → `handle.close()`。句柄级独立加锁、脱离全局控制锁执行，撤销文件权限或关闭会话时立即返回 `REVOKED`。
- `proc.start` 是 SDK 便利方法。传入 `shell` 和 `command` 执行单条命令，传入 `shell`、`io: "pty"` 和尺寸启动交互终端。普通程序使用 `executable` 和 `args`，帧服务额外设置 `io: "framed"`。`singletonKey` 只在当前会话内复用活动进程。同一键对应的启动参数或隔离模式不一致时返回 `CONFLICT`。另一个会话使用同一键会独立启动进程。用 `jobs.get/list/forget` 管理任务。
- `session.info()` 返回 `origin`、`mode`、`localAccess`、`storageGranted`、`capabilities` 以及 `protocolVersion`、`runtimeVersion`、`platform`、`identity`。`mode` 为 `basic` 或 `full`，`localAccess` 为 `none`、`sandbox` 或 `global`。`capabilities` 列出运行时实现的公开操作，列入清单不代表已获许可。没有现有许可时自动建立 `basic` 会话，连接和仅本次均不创建持久许可。阻止状态仍拒绝连接。需要另行确认时使用浏览器工具栏面板。网页不能设置授权决定。持久规则按来源、操作和参数摘要匹配，忽略终端行列数和列表分页参数。每个来源最多 256 条规则，管理中心按类别重置。拒绝后返回 DENIED，关闭提示返回 CANCELLED。可否记住允许由本机运行时统一决定。process.shell、process.spawn、service.launch、fs.remove 和 fs.move 等不接受始终允许。
- 扩展弹窗与管理页可通过 `grant.localAccess` 在三档本地访问权限（`none` / `sandbox` / `global`）间切换，并通过 `grant.policy` 设置单个来源和类别的权限。普通网页和 SDK 不暴露这些管理接口。deny 阻止访问，ask 恢复按需询问，设置会清除该类别已记住的决定。files 另有 selected，仅允许选择器及已选项目内的操作（阻止默认 `app` 存储与 `host` 路径）。system 的 metrics 仅自动放行 system.snapshot，tasks 的 list 仅自动放行本站的任务与服务清单。terminal 和 programs 不支持整类自动放行。完全访问或已阻止的网站要先切回 basic。
- 管理页使用 grant.release 移除一个选择。移除会使该页正在传输的文件流、目录游标和监视失效，其他选中项可重新发起访问。关闭文件类或将本地访问切为 `none` 会移除本站所有页面的选择。修改权限或本地访问级别会作废该来源未决的授权提示，扩展重试时回传运行时签发的 revision，旧决定得到 REVOKED。关闭程序或终端访问或切为 `none` 会中断其数据通道，需在「进程」里单独停止已运行的任务。
- `fs.select`、`terminal.open` 和 `access.global.request` 要求前台顶层页面近期的用户操作。请在按钮事件中直接调用，避免先等待其他授权。USER_GESTURE_REQUIRED 或 INACTIVE_TAB 表示需要用户重新发起。basic 下每个会话最多保留 64 个选中项，刷新、断开或在管理中心结束此页访问时释放，同源的其他标签页不继承。
- **目录选择即授权（`fs.select`）**：`fs.select` 只接受 `FileSelection` 的 `kind` 和 `access`，只要文件类别未被关闭，即直接调用本机系统选择器，**不再弹出多余的前置浏览器确认窗**。用户取消选择返回 `CANCELLED`。若当前站点处于 `none`（禁止访问），选择目录后会直接切换为 `sandbox` 模式并获得该选定目录的沙箱管理权；在 `global` 模式下仅起到路径选择作用。
- 在 `sandbox` 下，文件或目录的 `read` 覆盖 `stat`、`read` 和目录的 `list`（含子目录）；`readwrite` 授予选定目录内的完整工作区管理权（`stat`、`list`、`read`、`write` 新建/替换/追加、`open`、`mkdir`、目录内 `move` 与 `remove`，但绝不允许删除或移走选定的根目录锚点）；导出专用的目录 `create` 仅可在目标目录直接新建文件。所选目录同时构成程序运行的沙箱工作目录边界，但不自动授予运行程序、终端或文件监控权限。仅支持本地盘符下的非根路径，目录复用时校验目录标识，排除重解析点、向上遍历和多硬链接文件。
- fs.watch.subscribe 使用 monitor 权限。按路径和递归选项记住，`fs.watch()` 使用一条数据流等待系统通知，最多排队 512 条，溢出返回 reset，收到后应重读目录。localAccess 为 `none` 或 files 设为 deny/selected 或监控未获授权的 `app` 目录时拒绝监控。重置文件或监控权限会关闭订阅。
- 终端开关管理 `terminal.open`、`process.shell`。运行应用程序开关管理 `process.spawn`、`service.launch`。后台运行另受后台开关约束。「能否运行程序」与「本地访问权限（`none`/`sandbox`/`global`）」正交解耦：前者决定是否允许启动，后者决定程序在何处运行及可影响哪些资源。Windows 沙箱终端在恢复执行前加入 Job Object。
- 启动进程、终端和服务时，省略 lifetime 默认使用 `session`，断开即停止受管任务。需要在关页后继续时显式传 `lifetime: "persistent"`，服务在 process 内传。basic 模式同时检查启动类别和 background，一次确认。关闭 background 时若还有受管后台任务，grant.policy 返回 CONFLICT，管理页确认后带 stop: true 重试。重新开启后，原来的后台许可不再有效。
- 启动类操作可用第二参数 {operationKey} 在相同来源与 profile 下避免重复启动。SQLite 保存键、参数摘要及回执。请不要将密钥放入键。日志可能包含应用输出的敏感数据。普通输出各通道保留两个 16 MiB 分段。job.output 从十进制字节偏移开始，若首个 offset 较请求值大，历史已滚动。`job.output({follow:true})` 用同一条流跟随各个输出通道，每个通道独立计算偏移。`job.wait()` 等待进程树退出和输出排空，返回最终状态。两者都使用一次性数据票据，等待支持 AbortSignal。stop 默认关闭 stdin 或向终端发送 Ctrl+C，可能停留在 stopping，明确传 force 才终止受控进程树。session 生命周期例外，断开自动终止。
- jobs.get、jobs.list 恢复同一来源任务。forget 只清理结束任务和日志。Supervisor 重启后未确认完成的任务标为 unknown，不复用 PID 控制现有进程。
- `fs.select()` 返回 `{ ref, displayPath, localAccess }`。读取选中的文件用 `fs.read(ref)`，访问目录内文件用 `fs.child(ref, "sub/file.txt")`。`displayPath` 只用于展示。选区在撤销或结束会话后失效。目录分页游标绑定连接和目录，一次有效。
- fs.read 返回 ReadableStream，fs.write 返回 WritableStream。create 不覆盖，replace 经同目录临时文件提交，append 可部分生效。必须等待 writer.close()。WebSocket 认证一次有效，30 秒内使用。DATA_CHANNEL_BLOCKED 时检查 CSP 和浏览器的本地网络访问权限。PB2 单连接多路复用每帧上限 1 MiB、默认滑动窗口 2 MiB。
- services.launch 与 `proc.start({ io: "framed" })` 支持 stdio-framed-v1。示例先读取 ready 帧，然后每次写入一条小于或等于 1 MiB 的消息。响应超过 1 MiB 时分片。同一服务同时只允许一个通道消费者，重复打开返回 `BUSY`。ready 超时由应用处理。服务和终端输入可以长时间静默。握手、未使用票据和数据确认仍有各自的超时。
- `environment.inspect()` 返回平台、架构、运行时和操作系统版本及 GPU 信息。按需调用 `environment.resolve(tool)` 查询指定工具的路径与可用性，不探测工具版本。system.snapshot 和 watch 使用 CPU、内存、可用的 NVML 数据。无驱动时 GPU 为 unknown。当前缺少进程级 GPU/内存归因、完整状态事件订阅和 WSL 路径转换。
- 安装目录仅当前用户访问。浏览器管理入口由扩展校验，网页方法见 [请求协议](../contracts/request.schema.json)。不防同一用户下已取得执行权限的程序。请勿将生产凭据、训练日志或个人文件放进仓库。

## 通过本机发起网络请求

```ts
const rt = await WebSharp.connect();
const response = await rt.network.fetch(
  "https://api.example.com/v1/items?limit=10",
  {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Client": "studio" },
    body: JSON.stringify({ ok: true }),
    redirect: "same-origin",
    proxy: "system",
  },
);
if (response.ok) console.log(await response.json());
```

`rt.network.fetch(url, options)` 返回流式 Response。支持 `GET`、`POST`、`PUT`、`PATCH`、`DELETE`、`HEAD`，支持 query string、安全请求头 `headers`（严禁 `Cookie`/`Host`/`Origin`/`Referer`/`Proxy-*`/`Sec-*` 等危险头）、`bearer` 令牌，以及 `string | Uint8Array | ReadableStream<Uint8Array>` 流式请求体。支持 `redirect: "error" | "same-origin"`（默认拒绝 3xx，选 `same-origin` 时最多安全跟随 5 跳同源重定向）与 `proxy: "direct" | "system"`（默认直连，回环地址 `127.0.0.1`/`localhost`/`[::1]` 始终强制直连）。响应剥离 `Set-Cookie`，不带浏览器 Cookie。取消或撤销可立即中断后续交付。

目标支持 HTTPS 和回环 HTTP（`127.0.0.1`、`localhost`、`[::1]`）。`localhost` 固定到 IPv4 回环。地址最多 2048 字节，不接受账号信息或片段。请勿将凭据放进 URL。`network.open` 控制消息只含规范化 URL、方法与策略选项，安全头、Bearer 令牌与请求体全部经由一次性票据的数据通道传输，永不落盘至权限数据库。

该权限约束 WebSharp 网络接口。浏览器直连、扩展与运行时之间的内部通信、已经允许的进程自行发出的请求各自独立。

## 去中心化内容寻址制品存储（Artifact Store）

```ts
const rt = await WebSharp.connect();
const engine = await rt.artifact.ensure({
  url: "https://cdn.example.com/releases/ffmpeg-7.1-win64.zip",
  sha256: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  format: "zip",
});
// 在默认 OS 沙箱中直接执行已校验的只读制品二进制
const proc = await rt.proc.start({
  executable: rt.fs.child(engine.ref, "bin/ffmpeg.exe"),
  args: ["-version"],
});
```

WebSharp 不维护中心化包注册表或依赖树，仅提供内容寻址只读制品原语：

- `rt.artifact.ensure({ url, sha256, format?: "raw" | "zip", filename?, proxy? })`：先检查全局共享缓存，命中同 SHA-256 时直接登记当前应用引用并返回 `{ ref: { root: "artifact:<sha256>", path }, sha256, format, bytes, cached: true }`（零网络请求、无需重复触发网络确认）。未命中时在全局锁之外执行 HTTPS/回环下载，支持 HTTP `Range` 断点续传（`206 Partial Content`），落盘后强制校验完整文件 SHA-256（不匹配立即丢弃并返回 `HASH_MISMATCH`）。`format: "zip"` 解压时防御 Zip-Slip 路径穿越、符号链接与 Zip Bomb（文件数与解压体积上限）。
- 制品目录默认只读、按 SHA-256 全局跨应用去重共享，并在全局 4 GiB 容量阈值上对无活跃引用的制品执行 LRU 回收。
- `rt.artifact.list()` 返回当前应用引用的所有制品；`rt.artifact.remove(sha256)` 解除当前应用引用，仅当所有应用均不再引用时才物理清理底层只读目录。

## 平台范围

桌面扩展生成 Chromium、Firefox 和 Safari 产物。实际安装需要相应的本机桥、签名和系统支持。请用 `session.has("terminal.open")` 等方法判断能力。展示有效授权仍以管理中心和调用结果为准。

移动核心通过 C ABI 提供会话、应用内文件操作和随机句柄，Android 还提供制品操作。详见[移动调度](../crates/runtime/src/mobile.rs)和操作表的 `x-mobile` 字段。浏览器容器、配对传输及原生选择器需单独接入。SDK 的 `companion` 参数只能连接已有服务。当前移动核心不提供桌面中继、交互终端或通用网络代理。
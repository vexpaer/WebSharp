# Web# 0.1.0 接口与限制

> **兼容约定**：自 `0.1.0` 起，底层通信信封（`websharp.*`）、本机主机名（`dev.websharp.runtime`）、Firefox 扩展 ID（`websharp@vexpaer.com`）与 `@websharp/sdk` 包名保持长期稳定，遵循 Protocol v2 十年向后兼容承诺。

Windows 沙箱中使用 `shell: "powershell"`、`io: "pipes"` 时，运行时优先选择系统安装的 PowerShell 7，回退到 Windows PowerShell 5.1。命令以非交互文本模式运行，显式 `exit` 的退出码保留在作业状态中。若 `Get-Location` 显示会话驱动器 `WebSharp:\`，可用 `(Get-Location).ProviderPath` 获取对应的本机目录。

开发版统一使用[操作表](../contracts/request.schema.json)声明的控制协议版本 2（对外遵循 Additive-Only 演进，仅追加字段与操作）。版本不符时返回 `VERSION_MISMATCH`。

每个会话在 PB2 单连接多路复用通道（`session.mux.open`）上支持最多 256 个并发逻辑流（单应用并发流上限 256，文件监控上限 32，随机读写文件句柄上限 64），小文件单帧 `DATA|FIN` 一次 RTT 返回，基于信用窗口滑动流控与心跳保活；同时完整保留 PB1 单流通道以向后兼容旧版 SDK。

需要持续传输原生进程标准输入时，使用 `const writer = (await job.openStdin(signal)).getWriter()`。依次等待 `writer.write(bytes)`、`writer.close()` 和 `job.closeStdin()`。前者关闭当前数据通道，最后一步才向子进程发送 EOF。该通道应由一个写入者独占。

发现运行时推荐先调用无副作用的 `await probe()`：不弹窗、默认 800ms 快速返回 `{ available, extensionInstalled, hostConnected, protocolVersion, runtimeVersion, platform, mode, sandboxMode, identity, capabilities, reason }`。自动连接可调用 `autoConnect((session, mode) => { /* 更新页面 */ })`。会话支持同步能力探测 `session.has(capability)` 与官方生命周期订阅 `session.on("state" | "close" | "revoked", fn)`。请求 ID 用于关联响应，跨连接重复启动只按显式 `operationKey` 去重。

完整类型见 [types.ts](../packages/web-sdk/types.ts)。以下为当前实现边界。

- `connect` / `probe` 支持顶层 HTTPS 以及 Windows / POSIX 本地 `file:///` HTML 文档。本地文件采用双模式身份（全部在 Rust Supervisor 直接读取磁盘字节校验，不信任页面输入）：
  - **无签名模式（默认）**：按磁盘文件 SHA-256 哈希绑定授权。同路径同哈希静默复用；移动文件但哈希不变时自动迁移复用已有授权；同路径文件内容变化时阻止静默继承（`full` 降级为 `basic`、`sandboxMode` 自动回退为 `sandbox`、暂停旧 `always` 规则，并在 `identity.contentChanged` 与授权面板提示重新确认）。
  - **签名模式（开发者可选）**：开发者可用 `websharp keygen` / `websharp sign <file.html> --key <key.json> --app <appId>` / `websharp verify <file.html>` 在 HTML 末尾追加单行 Ed25519 注释签名。校验通过后授权键与路径和版本解耦（`signed:<fingerprint>:<appId>`），移动文件或升级新版无需重复授权；文件被篡改时直接拒绝（`SIGNATURE_INVALID`）。
- **默认 OS 内核沙箱与手动无沙箱模式（`sandboxMode: "sandbox" | "unsandboxed"`）**：
  - 所有网站和本地应用默认运行于 `"sandbox"` 模式（Windows 上使用 OS 内核 **AppContainer** 隔离令牌 + 最小权限 NTFS DACL + Job Object，非 Windows 平台由 `mod platform` 边界统一承接）。
  - 沙箱模式下，子进程与文件系统仅能触达本应用的 `app` / `cache` 目录、用户通过选择器授权的 `selection:<id>` 目录以及只读 `artifact:<sha256>` 目录；显式请求 `root: "host"` 会被硬拦截并返回 `SANDBOX_RESTRICTED`（即使应用处于 `mode: "full"`）。
  - 网页与 SDK **绝不暴露**任何切换或退出沙箱的接口；仅用户在扩展管理页（Dashboard）通过管理员专用 `grant.sandbox` 动作完成二次确认后，才可将完全信任的自制软件手动切换为 `"unsandboxed"`。
- 统一 `PathRef`：`{ root?: "app" | "cache" | "host" | "selection:<id>" | "artifact:<sha256>", path: string }`。省略 `root` 时兼容旧版宿主路径。`app`（本应用隔离数据目录）与 `cache`（LRU 512 MiB 配额可回收缓存）在未禁用文件权限时自动授权且严防路径穿越与符号链接逃逸；`artifact:<sha256>` 为全局内容寻址只读目录，禁止任何写入/修改；`fs.select()` 返回 `{ path, selectionId }`，可通过 `fs.child(picked, "sub/a.txt")` 构造跨平台 `selection:<id>` 相对引用。
- 4 步随机访问文件句柄：`fs.open(ref, { mode: "read" | "readwrite" | "create" | "truncate" })` → `handle.readAt(offset, length)` / `handle.writeAt(offset, data, { sync, truncate })` → `handle.close()`。句柄级独立加锁、脱离全局控制锁执行，撤销文件权限或关闭会话时立即返回 `REVOKED`。
- 统一进程原语 `session.proc`：`proc.start({ executable?: string | PathRef, shell?, io?: "pipes" | "pty" | "framed", cwd?: string | PathRef, lifetime?, singletonKey? })` 统一进程、终端与 framed 服务生命周期，支持 `executable` 直接指向 `artifact:<sha256>` 中的已校验可执行文件，并支持 `singletonKey` 跨标签自动复用同一运行中实例；原有 `process` / `terminal` / `jobs` / `services` 接口作为向后兼容别名保留。
- `session.info()` 返回 `origin`、`mode`、`sandboxMode`、`capabilities` 以及 `protocolVersion`、`runtimeVersion`、`platform`、`identity`。`mode` 为 `basic` 或 `full`，`sandboxMode` 为 `sandbox` 或 `unsandboxed`。`capabilities` 列出运行时实现的公开操作，列入清单不代表已获许可。没有现有许可时自动建立 `basic` 会话，连接和仅本次均不创建持久许可。阻止状态仍拒绝连接。需要另行确认时使用浏览器工具栏面板。网页不能设置授权决定。持久规则按来源、操作和参数摘要匹配，忽略终端行列数和列表分页参数。每个来源最多 256 条规则，管理中心按类别重置。拒绝后返回 DENIED，关闭提示返回 CANCELLED。可否记住允许由本机运行时统一决定。process.shell、process.spawn、service.launch、proc.start、fs.remove 和 fs.move 等不接受始终允许。
- 扩展管理页可通过 grant.policy 设置单个来源和类别的权限，通过 `grant.sandbox` 切换单来源的 `sandbox` / `unsandboxed` 隔离级别。普通网页和 SDK 不暴露这些管理接口。deny 阻止访问，ask 恢复按需询问，设置会清除该类别已记住的决定。files 另有 selected，仅允许选择器及已选项目内的受限操作。system 的 metrics 仅自动放行 system.snapshot，tasks 的 list 仅自动放行本站的任务与服务清单。terminal 和 programs 不支持整类自动放行。完全访问或已阻止的网站要先切回 basic。
- 管理页使用 grant.release 移除一个选择。移除会使该页正在传输的文件流、目录游标和监视失效，其他选中项可重新发起访问。关闭文件类会移除本站所有页面的选择。修改权限或隔离级别会作废该来源未决的授权提示，扩展重试时回传运行时签发的 revision，旧决定得到 REVOKED。关闭程序或终端访问会中断其数据通道，需在「进程」里单独停止已运行的任务。
- fs.select 和 terminal.open 要求前台顶层页面近期的用户操作。请在按钮事件中直接调用，避免先等待其他授权。USER_GESTURE_REQUIRED 或 INACTIVE_TAB 表示需要用户重新发起。basic 下每个会话最多保留 64 个选中项，刷新、断开或在管理中心结束此页访问时释放，同源的其他标签页不继承。
- basic 下，fs.select 只接受 FileSelection 的 kind 和 access。首次请求先通过浏览器工具栏申请权限，获准后调用本机选择器。拒绝返回 DENIED，关闭面板或取消选择返回 CANCELLED。即使网站处于 selected 策略下，首次也需确认。
- 始终允许在选取成功后保存访问方式，不持久化所选路径。相同或更窄的请求仍会打开选择器。directory 覆盖 file，readwrite 覆盖 read 和 create。read 与 create 互不覆盖。拒绝阻止相同及包含该能力的更大请求。直接路径的独立规则不继承选择器许可。重置或更改文件策略会清除本站所有文件决定和当前选择。
- 在 basic 下，文件或目录的 read 覆盖 stat、read 和目录的 list，目录包含子目录。readwrite 增加 replace 和目录内的 create。导出专用的目录 create 仅可在目标目录直接新建文件。上述范围不包含删除、移动、追加、监视、运行程序或终端。超出选中范围的请求仍需独立判权。仅支持本地盘符下的非根路径，目录复用时校验目录标识，排除重解析点、向上遍历和多硬链接文件。单文件范围绑定父目录和文件名，原地替换后可继续编辑。
- fs.watch.subscribe 使用 monitor 权限。按路径和递归选项记住，`fs.watch()` 使用一条数据流等待系统通知，最多排队 512 条，溢出返回 reset，收到后应重读目录。用 AbortSignal 中断等待，结束迭代即释放监听。files 设为 deny 或 selected 时拒绝监控。重置文件或监控权限会关闭订阅。
- terminal 管理 terminal.open 和 process.shell，programs 管理 process.spawn、service.launch 和 proc.start（`proc.start` 含 `io: "pty"` 或 `shell` 时同时受 terminal 开关约束）。spawn 使用结构化 argv，shell 直接执行调用者给出的命令。PowerShell 优先 pwsh。无对应工具时报 TOOL_MISSING。Windows 和 WSL 进程不保证能一并终止。普通进程先挂起，再加入 Job Object 并恢复。ConPTY 由 portable-pty 创建后加入，存在时间窗口。
- 启动进程、终端和服务时，省略 lifetime 默认使用 `session`，断开即停止受管任务。需要在关页后继续时显式传 `lifetime: "persistent"`，服务在 process 内传。basic 模式同时检查启动类别和 background，一次确认。关闭 background 时若还有受管后台任务，grant.policy 返回 CONFLICT，管理页确认后带 stop: true 重试。重新开启后，原来的后台许可不再有效。
- 启动类操作可用第二参数 {operationKey} 在相同来源与 profile 下避免重复启动。SQLite 保存键、参数摘要及回执。请不要将密钥放入键。日志可能包含应用输出的敏感数据。普通输出各通道保留两个 16 MiB 分段。job.output 从十进制字节偏移开始，若首个 offset 较请求值大，历史已滚动。`job.output({follow:true})` 用同一条流跟随各个输出通道，每个通道独立计算偏移。`job.wait()` 等待进程树退出和输出排空，返回最终状态。两者都使用一次性数据票据，等待支持 AbortSignal。stop 默认关闭 stdin 或向终端发送 Ctrl+C，可能停留在 stopping，明确传 force 才终止受控进程树。session 生命周期例外，断开自动终止。
- jobs.get、jobs.list 恢复同一来源任务。forget 只清理结束任务和日志。Supervisor 重启后未确认完成的任务标为 unknown，不复用 PID 控制现有进程。
- `fs.select()` 返回 `{ path, selectionId }`，读取时可传入相同结构或 `fs.child(ref, relPath)` 构造的 `selection:<id>` 引用。目录游标只使用一次，绑定连接和目录，120 秒过期，CONFLICT 时重新列举。
- fs.read 返回 ReadableStream，fs.write 返回 WritableStream。create 不覆盖，replace 经同目录临时文件提交，append 可部分生效。必须等待 writer.close()。WebSocket 认证一次有效，30 秒内使用。DATA_CHANNEL_BLOCKED 时检查 CSP 和浏览器的本地网络访问权限。PB2 单连接多路复用每帧上限 1 MiB、默认滑动窗口 2 MiB。
- services.launch 与 `proc.start({ io: "framed" })` 支持 stdio-framed-v1。示例先读取 ready 帧，然后每次写入一条小于或等于 1 MiB 的消息。响应超过 1 MiB 时分片。同一服务同时只允许一个通道消费者，重复打开返回 `BUSY`。ready 超时由应用处理。服务和终端输入可以长时间静默。握手、未使用票据和数据确认仍有各自的超时。
- environment.inspect、resolve 返回实际路径与可用性，不探测工具版本。system.snapshot 和 watch 使用 CPU、内存、可用的 NVML 数据。无驱动时 GPU 为 unknown。当前缺少进程级 GPU/内存归因、完整状态事件订阅和 WSL 路径转换。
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

## 全浏览器 × 全系统兼容矩阵（5 浏览器 × 5 系统）

WebSharp 跨平台微内核与扩展矩阵遵循「一套冻结协议 + 诚实能力声明（`session.has(capability)`）」原则，支持全部 5 大浏览器与 5 大操作系统：

| 操作系统    | 浏览器接入方式                                                         | 默认内核沙箱                                          | 控制面传输                                   | 本地文件选区与安装                                                                    |
| ----------- | ---------------------------------------------------------------------- | ----------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------- |
| **Windows** | Chrome / Edge / Opera（MV3）· Firefox（XPI）                           | **AppContainer** + NTFS DACL + Job Object             | Named Pipe（`\\.\pipe\...`）                 | `BY_HANDLE_FILE_INFORMATION` + `installer/Install.ps1`                                |
| **macOS**   | Chrome / Edge / Opera · Firefox · **Safari（Swift XPC 容器）**         | **Seatbelt / App Sandbox（SBPL）** + 进程组           | `0600` Unix Domain Socket                    | Security-Scoped Bookmarks + `O_NOFOLLOW` + `installer/macos-package.sh`               |
| **Linux**   | Chrome / Chromium / Edge / Opera · Firefox                             | **Landlock LSM**（`pre_exec` 异步信号安全）+ 进程组   | `0600` Unix Domain Socket                    | `O_NOFOLLOW` inode 校验 + `installer/linux-package.sh`（`.deb`/tarball）              |
| **Android** | **Firefox Android（XPI）** · Chrome/Edge/Opera（**Companion 本地桥**） | Android App Sandbox（禁用 `root: "host"`）            | JNI 共享 Rust 核心 / `ws://127.0.0.1` 配对桥 | Storage Access Framework（SAF `selection:<id>`）+ `artifact`（NDK）+ 可选桌面加密中继 |
| **iOS**     | **Safari Web Extension（Swift + App Group）**                          | iOS App Sandbox（禁用 `root: "host"` 与本地任意进程） | C-ABI 共享 Rust 核心 + 加密桌面中继          | Document Picker Bookmarks（`selection:<id>`）+ 桌面加密中继解锁完整能力               |

针对不支持浏览器扩展的移动端 Chromium 浏览器（Android Chrome / Edge / Opera），`@websharp/sdk` 原生支持可选 `companion` 配对参数（严格限制回环 `ws://127.0.0.1` 或 `wss://`，拒绝明文远程地址），网页业务逻辑无需任何修改：

```ts
const rt = await WebSharp.connect({
  companion: {
    url: "ws://127.0.0.1:45679/companion",
    token: pairedToken,
  },
});
if (rt.has("proc.start")) {
  // 已配对桌面中继时自动可用
}
```

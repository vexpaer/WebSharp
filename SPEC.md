# Positron — Technical Specification

> 本文记录 2026 年 12 月 20 日的设计。当前开发版以[操作表](contracts/request.schema.json)、[SDK 类型](packages/web-sdk/types.ts)、[接口说明](docs/API.md)和[权限规则](docs/permissions.md)为准。下文旧授权模式、资源句柄及服务选项已停用。

**版本 1.0 · 2026-12-20**  
**对应需求：[PRD v1.2](PRD.md) · [DESIGN v1.0](DESIGN.md)**  
**交付范围：Chrome Extension + Windows Native Runtime + Web SDK + 真实示例与验收工具**

本文是直接实现契约，不是开发路线图。MUST 表示交付条件，SHOULD 表示默认实现（选择等效方案需说明证据）。PRD 决定产品边界、性能与信任原则；DESIGN 决定界面；本文件决定接口、系统语义及实现默认值。不得以占位服务、模拟进程或待实现功能冒充交付。目标数字均须实测；普通扩展的物理限制不能通过文字声明消除。

## 1. 实现边界与默认技术栈

- Windows 11 x64、桌面 Chrome MV3，支持当前稳定版和上一受支持稳定主版本的实测组合。Edge 通过同等测试后声明支持。其他平台保留适配接口，不在此次实现范围。
- Extension / Web SDK / 示例：TypeScript strict、React、Vite、Tailwind CSS、Lucide；终端用 xterm.js。扩展打包所有执行代码，MV3 CSP 下运行。SDK 不依赖 React，ESM + IIFE 单文件 + `.d.ts`，SSR 导入不访问 DOM。
- Runtime：Rust stable、Cargo workspace、Tokio 异步 I/O、Serde、Windows Win32 API (`windows` crate)、SQLite（WAL）持久元数据；本地二进制服务用 Tokio/Axum 或等效实现。ConPTY 真实 PTY；Windows Job Objects 管理受控进程树；普通原生程序可自带独立窗口。
- Node.js LTS 与 pnpm 仅作为构建工具，不是 Runtime 安装依赖。锁定工具链和依赖（`rust-toolchain.toml`、Cargo.lock、packageManager 字段、pnpm-lock.yaml）；选择实际兼容版本，记录到构建报告，不使用漂移的 `latest`。
- 全部原生任务在现有 OS 用户权限下执行；Full 模式没有强制沙箱、命令白名单、逐命令审批或计算资源上限。仅在创建连接、调度与控制操作时检查信任；原生进程计算、显存和磁盘 I/O 不通过桥接。应用可通过独立原生后端实现任意合法的 OS 功能，无须等待 Positron 增加专门 API。
- 不实现独立浏览器、启动器、应用商店、系统服务管理 GUI、云端账号、模型供应商绑定。禁止把打开原生窗口宣称为已在浏览器 DOM 内实现原生 GPU 零拷贝合成。

## 2. 单仓库结构与依赖关系

```text
positron/
  PRD.md  DESIGN.md  SPEC.md  README.md
  pnpm-workspace.yaml  package.json  pnpm-lock.yaml
  Cargo.toml  Cargo.lock  rust-toolchain.toml
  contracts/             # JSON Schema, wire fixtures, API definitions
  packages/
    web-sdk/             # public browser SDK, types, ESM/IIFE
    extension/           # MV3 worker, isolated bridge, trusted pages
    ui/                  # DESIGN tokens & shared components
  crates/
    contracts/           # validated Rust protocol types
    native-host/         # Chrome stdio adapter only
    supervisor/          # independent broker, grants, jobs, sessions
    platform-windows/    # processes, ConPTY, fs, telemetry, installer helpers
    data-plane/          # authenticated binary streams & service channels
    storage/             # SQLite, log spool, recovery
    cli/                 # doctor, install diagnostics, benchmark harness
  examples/
    terminal-workspace/
    data-lab/
    compute-agent/
    native-backend/       # real sample native service
  installer/              # user-level Windows install/uninstall
  docs/                   # quickstart, API, permissions, known limitations
  tests/                  # contract, integration, browser e2e, adversarial inputs
  benchmarks/             # direct/Positron paired workloads
  reports/                # actual machine-readable results + summary
```

`contracts` 不依赖浏览器或 Win32；`platform-windows` 不决定网站信任；业务后端不依赖 Extension 私有协议。SDK 只使用公开契约。UI 禁止直接读 SQLite、扫描进程或访问本地文件。授权判断由 Supervisor 执行，Extension 负责可信 UI 和浏览器身份。CLI 不提供绕过授权的网页接口；本机用户主动运行 CLI 是独立的本地管理路径。

## 3. 进程与传输拓扑

```text
Web App / SDK (origin A, origin B ...)
  | window message (small control only)
isolated content script (top frame)
  | chrome.runtime.Port (JSON)
MV3 worker / trusted extension pages
  | chrome.runtime.connectNative (JSON)
Native Host (stdio adapter, lifetime of Chrome connection)
  | local authenticated IPC (Windows named pipe)
Supervisor (independent per Windows user)
  | native process creation / ConPTY / file handles / service IPC
  +-- process trees / Python / CUDA / C++ / native UI / custom backend
  +-- SQLite + bounded output spool
  +-- authenticated loopback binary streams (SDK <-> supervisor)
```

Host 只做 framing、连接认证及转发，不持有任务唯一状态，不是训练进程的父级管理者。Supervisor 是同一 Windows 用户的独立常驻按需 broker：用户级安装注册独立启动入口（可采用当前用户交互式计划任务按需启动）；用独立启动路径避免 Chrome/Host Job Object 生命周期连带终止。若系统策略禁止独立自动启动，Setup 引导用户运行已安装的 Supervisor，不静默提权。必须实测关闭所有 Chrome 进程后训练/任务仍在运行，不能只验证关闭标签页。无任务且无连接时允许空闲退出；有持久任务、服务或待处理提交时继续运行。

单实例锁按 Windows 用户 SID 隔离；本地控制 IPC 限于同用户，连接以安装级随机凭据认证。禁止在普通 TCP 端口公开原生执行控制 API。安装级凭据保存在当前用户可访问、其他用户不可访问的本机目录，不交给网页。威胁边界不涵盖已在同一 Windows 用户下取得任意代码执行的恶意本地程序。浏览器配置使用独立的随机 profileId 和注册凭据，存于扩展本地存储；不同 profile 的授权和任务视图隔离，不能通过网页参数选择 profile。不要将 Chrome 扩展 ID 误当成 profile ID。

### 3.1 Native Messaging

主机名 `dev.positron.runtime`，manifest `type: stdio`，`allowed_origins` 只登记实际正式/开发扩展 ID；安装时显式配置侧载 ID。Windows 用户级注册表登记主机 manifest 路径。Native Host 必须核验调用来源参数并绑定连接；manifest 限制与 broker 身份认证并用。按 Chrome 规定使用 32-bit 本机字节序长度（目标 x64 为 little-endian）+ UTF-8 JSON，双向应用预算 256 KiB/条（包含完整 envelope），先检查长度再分配；stdout 仅协议数据，日志输出到 stderr/本地日志。循环读写处理短读、EOF、破损 JSON、未知字段版本兼容。禁止用 Native Messaging 承载大文件、训练张量或视频帧。

### 3.2 浏览器连接与持久信任

Manifest 必须包含 `nativeMessaging`、`storage`、`activeTab`、`scripting`；按实际需求使用 `webNavigation` 与按站点申请的 optional host permissions。不静默要求所有站点的永久访问。首次连接流程：SDK 在顶层 HTTPS 页发出发现请求；未注入时返回 NOT_CONNECTED 并提示用户打开扩展，不能推测本机是否安装。用户工具栏点击后，`activeTab` 注入隔离 content script，扩展根据浏览器提供的 `sender.tab`、`sender.url/origin`、`frameId=0`、`documentId` 与导航状态建立文档通道。授权 UI 显示实际完整 origin。Remember 模式经用户操作申请对应 Chrome host permission 并注册顶层 content script，使已授权页面刷新后可重新握手；host match pattern 可能比精确 origin 更宽，必须再次核验 scheme/host/port，不能将该权限视为 Positron 授权。若 Chrome 权限未授予或被撤回，则提示工具栏连接，不能假装自动连接。

`window.postMessage` / MessagePort 只承载公开请求，消息必须来自本窗口、当前精确 origin，且后台以浏览器提供的发送者身份覆盖网页自报身份。拒绝 iframe、opaque origin、非 HTTPS 生产网页、浏览器内部页、未支持的隐身上下文。页面刷新/跨文档导航废止旧 session，持久 grant 保留；新页面创建新 session 并恢复任务。MV3 worker 被回收时恢复连接和状态，不重放有副作用请求。扩展内部 UI 操作使用独立消息入口，验证扩展自身页面身份；网页不能调用 grant/approve/管理操作。服务端不把页面隐藏当撤权。

## 4. 信任、会话、身份与最低边界

| 对象 | 唯一标识 / 内容 |
|---|---|
| AppKey | `(profileId, canonicalOrigin)`；标准 URL 序列化，非默认端口保留；名称、favicon 仅显示 |
| Grant | `grantId, appKey, mode, remember, generation, createdAt, lastUsedAt, limitedResources` |
| Session | `sessionId, appKey, documentId, tabId, generation, connectionId, createdAt` |
| Job | `jobId, appKey, lifetime, processIdentity, state, createdAt`；不依赖某个 session |
| Stream | `streamId, appKey, sessionId, generation, resourceRef, direction, expiry` |

随机 ID 至少 128 bit；时间戳 UTC ISO 8601；顺序号与字节偏移用十进制字符串避免 JS 53-bit 精度问题。会话、stream ticket 仅内存保存。grant 持久化只在用户明确 Remember 时发生；临时 grant 随文档/连接生命周期结束。默认 Full 不预选；用户选择后由可信 Extension 发起授权；导航或授权请求过期（建议 120 秒）则废止。拒绝不自动重弹。origin A 不得读取 B 的 Runtime 管理记录；Full 应用拥有真实 OS 用户权限，故不能声称其原生程序被强制隔离于 B 的磁盘数据。

- Full：所有通用原生 API 可用，无强制路径限制/算力限制/命令白名单。用户级权限不等于管理员。不得由 Runtime 静默提权，需 OS 自身的确认流程。
- Limited：仅支持可信 UI 选择的目录/文件和明确选择的读写/list/watch 操作、受限资源句柄及必要的会话信息。禁用进程、shell、终端、通用原生 service、任意路径与任意环境读取。目录操作使用实际对象验证、拒绝链接/重解析点越界；读取与验证使用同一打开对象，写入/重命名检查实际父对象；未能实现可验证边界的操作不在 Limited UI 中显示。不能用字符串前缀或过滤 shell 文本冒充隔离。
- None/Denied：所有本机资源和任务 API 拒绝，仅允许发现与提出连接意图。

撤销 grant：Supervisor 串行递增 generation、拒绝旧 session/stream 新操作、取消尚未提交的 broker 请求、关闭连接并广播事件；已在执行的 Full 原生进程不等同于 broker 请求，是否终止由用户选择。关闭会话/浏览器不撤销持久 grant、不终止 persistent job。撤销不能保证回收已传出数据和脱管进程副作用。断线或不确定时不显示虚假成功；不对同用户本地恶意代码声称强隔离。可信 UI 支持单站撤销及撤销并停止关联受管任务。

## 5. 控制协议 v1

每个 transport 先握手，再接受请求。协议版本与 SDK 版本独立，主版本不兼容则仅诊断，禁止降级到未验证协议。次版本仅增加可选字段与能力；新增权限不得自动开启。`hello` 请求含 supported major/minor、组件版本；响应选定版本、capabilities、maxControlBytes、connectionId。浏览器侧不得自行指定可信身份字段。

```ts
// 规范化逻辑 envelope；具体 schema 必须在 contracts/ 中定义
interface Request { v: 1; type: 'request'; id: string; sessionId: string;
  op: string; params: unknown }
interface Success { v: 1; type: 'response'; id: string; ok: true; result: unknown }
interface Failure { v: 1; type: 'response'; id: string; ok: false;
  error: { code: ErrorCode; message: string; retryable: boolean; requestId: string } }
interface Event { v: 1; type: 'event'; subscriptionId: string;
  seq: string; topic: string; data: unknown }
```

Host/Extension 将可信上下文附加于内部 envelope，不接受网页伪造的 profileId、origin、grantId、generation。消息操作名白名单仅表示协议解析，不是 Full 模式的原生命令白名单。所有 params 按操作 schema 校验；路径、参数数量、env、日志游标等按控制消息预算检查。大型输入走二进制通道。请求 ID 在会话内唯一：相同 ID + 相同 payload 返回缓存的响应或任务 ID，不同 payload 返回 CONFLICT。保存有副作用请求的 dedupe 索引至会话结束或记录过期；遇到未确定的提交不自动重试，SDK 显示 COMMIT_UNKNOWN 并允许查询已知 jobId。跨重连使用调用者明确提供的 `operationKey`（同 AppKey 下唯一），持久提交记录防止重复启动/写入，原子提交状态不能确认时保留 unknown。普通读请求可由 SDK 显式重试；不可重试项不自动 replay。

控制队列：控制帧总长 256 KiB；默认单连接 64 个 outstanding 控制请求，超出返回 BUSY；取消/撤销/状态保留独立高优先级通道。该限制只防消息堆积，不限制原生任务的 CPU/GPU、数量或持续时间；OS 资源耗尽以真实错误返回。握手默认 5 s，普通 RPC 10 s，超时仅意味着响应未确认；长作业返回 jobId，不阻塞 RPC，等待作业由 SDK `wait()` 完成。订阅事件包含单调序号；gap 时客户端先取快照再补日志，不能猜状态。

错误枚举（必须稳定）：`NOT_CONNECTED`, `HOST_MISSING`, `UNSUPPORTED_PLATFORM`, `VERSION_MISMATCH`, `AUTH_REQUIRED`, `DENIED`, `REVOKED`, `SESSION_EXPIRED`, `INVALID_ARGUMENT`, `NOT_SUPPORTED`, `NOT_FOUND`, `ALREADY_EXISTS`, `CONFLICT`, `BUSY`, `TIMEOUT`, `CANCELLED`, `IO_ERROR`, `ACCESS_DENIED`, `TOOL_MISSING`, `PROCESS_FAILED`, `RESOURCE_EXHAUSTED`, `DATA_CHANNEL_BLOCKED`, `STREAM_CLOSED`, `COMMIT_UNKNOWN`, `INTERNAL`。网页错误不返回本机堆栈、其他来源信息或未经请求的凭据；本机诊断可包含必要系统错误码。

## 6. 二进制数据面

选择独立 loopback WebSocket 二进制流，默认随机可用端口，仅监听 `127.0.0.1`（若实现 IPv6，另绑定 `::1`，禁止 wildcard）。Native Messaging 只负责签发已授权操作的数据描述符。浏览器 HTTPS 页连接 loopback 可能需要 Chrome Local Network Access/loopback 权限及站点 CSP 放行；SDK 在连接失败时返回 DATA_CHANNEL_BLOCKED，Setup 给出正常授权或 CSP 配置说明。不得用关闭浏览器安全机制、伪造证书或跨站开放代理作为实现方法。

Data plane 仅处理已通过控制面创建的资源流，不提供通用 shell RPC、文件路径或授权 API。握手校验 Host、浏览器 WebSocket Origin（精确匹配）、session、grant generation 与随机一次性短期 ticket；ticket 由控制面返回给已授权 SDK，首次认证消息提交，不放 URL/日志。ticket 未使用有效期 30 s；成功后绑定该 socket、方向、资源、AppKey、session；不得重放或用于别的流。认证前限制时间/缓冲；未通过立即关闭，不交付数据。控制会话断开/撤销时停止关联流；原生作业保持独立。未授权网页不可借 loopback 或伪造 Host/Origin 获取访问。无网络 API 透传到任意第三方本地服务；service 流仅引用已登记的本应用 service 对象。所有这些校验位于建立连接与分块交付边界，不进入原生计算内循环。

二进制协议 `PB1`：一条 WebSocket binary message = 24 字节 little-endian header + payload。

| Offset | 类型 | 内容 |
|---|---|---|
| 0 | u32 | magic `0x00314250`（字节 `P B 1 0`） |
| 4 | u8 | kind: 1 DATA, 2 ACK, 3 END, 4 CANCEL, 5 ERROR |
| 5 | u8 | flags（v1=0） |
| 6 | u16 | reserved=0 |
| 8 | u64 | DATA byte offset / ACK next expected offset |
| 16 | u32 | payload length |
| 20 | u32 | reserved=0 |

每个 socket 绑定单一流；DATA 最大 1 MiB，初始发送窗口 8 MiB（可协商 1–32 MiB）；ACK 为已消费连续偏移量，不能确认尚未消费的字节；发送者结合 ACK 与 socket backpressure 暂停生产。END 带小型 UTF-8 JSON 摘要（length、可选 SHA-256、提交状态）；ERROR 为同错误结构；CANCEL 幂等。错误长度/越序/超窗拒绝。无 progress 30 s 关闭流，长时间计算通过独立 job 而非占用无数据 socket。哈希校验用于测试与应用明确要求的数据完整性，不强制为全部原生 I/O 额外计算哈希。读取/日志允许从已确认偏移恢复（文件身份变化时报 CONFLICT）；写入流采用临时文件或明确的 append 语义，断线不猜提交结果。Web SDK 暴露 `ReadableStream<Uint8Array>` / `WritableStream<Uint8Array>`，避免整文件缓冲或 base64。小控制/错误可走原通道；大数据不能静默降级为 JSON。

对网页高吞吐工作负载单独测试 LNA、CSP、浏览器版本及实际复制次数；本机任务内部直接传文件句柄、mmap、GPU 指针等原生对象，不通过 SDK 序列化。普通扩展不支持将任意 CUDA/DirectX 原生句柄直接导入网页 WebGPU；独立原生窗口、低频预览或编解码流是现实路径，必须报告与内嵌 UI 的差距。

## 7. Public SDK v1

包名 `@positron/sdk`（发布前核验 npm 命名可用性；本仓库使用 workspace 解析）。API 必须可从独立网站通过 ESM 或 IIFE 使用。以下 TypeScript 是规范接口；所有返回对象的运行时 schema、类型及文档必须一致。`connect()` 在未授权时拒绝并给出可信界面操作提示，不自行授予权限。`disconnect()` 仅结束会话，不杀任务。

```ts
export type JobState = 'queued' | 'starting' | 'running' | 'stopping' |
  'exited' | 'failed' | 'cancelled' | 'detached' | 'unknown';
export type Lifetime = 'persistent' | 'session';
export type Offset = string; // non-negative decimal integer
export type Env = Record<string, string | null>; // null deletes inherited key
export interface CallOptions { signal?: AbortSignal; timeoutMs?: number; operationKey?: string }
export interface SpawnOptions {
  executable: string; args?: string[]; cwd?: string; env?: Env;
  inheritEnv?: boolean; lifetime?: Lifetime; stdin?: 'pipe' | 'closed';
  timeoutMs?: number; window?: 'default' | 'native';
}
export interface ShellOptions extends Omit<SpawnOptions, 'executable' | 'args'> {
  shell: 'powershell' | 'cmd' | 'bash' | 'wsl'; command: string;
  distribution?: string; // optional WSL distro
}
export interface JobInfo {
  id: string; state: JobState; pid?: number; startedAt?: string; endedAt?: string;
  exitCode?: number; reason?: string; lifetime: Lifetime; outputTruncated: boolean;
}
export interface OutputEvent {
  channel: 'stdout' | 'stderr' | 'pty'; offset: Offset; bytes: Uint8Array;
}
export interface Job {
  id: string;
  info(): Promise<JobInfo>;
  wait(options?: CallOptions): Promise<JobInfo>;
  output(options?: { channel?: OutputEvent['channel']; from?: Offset; follow?: boolean;
    signal?: AbortSignal }): AsyncIterable<OutputEvent>;
  write(bytes: Uint8Array | string): Promise<void>;
  closeStdin(): Promise<void>;
  stop(options?: { force?: boolean; graceMs?: number }): Promise<JobInfo>;
}
export interface Terminal extends Job { resize(cols: number, rows: number): Promise<void> }
export interface PathRef { path?: string; resourceId?: string; relative?: string }
export interface FileEntry { name: string; kind: 'file' | 'directory' | 'other';
  size?: Offset; modifiedAt?: string; relative?: string }
export interface FileStat extends FileEntry { createdAt?: string; identity?: string }
export interface Session {
  info(): Promise<{ origin: string; mode: 'full' | 'limited'; capabilities: string[] }>;
  disconnect(): Promise<void>;
  process: { spawn(options: SpawnOptions, call?: CallOptions): Promise<Job>;
    shell(options: ShellOptions, call?: CallOptions): Promise<Job> };
  terminal: { open(options: { shell: ShellOptions['shell']; cwd?: string;
    env?: Env; cols: number; rows: number; lifetime?: Lifetime; distribution?: string },
    call?: CallOptions): Promise<Terminal> };
  jobs: { list(options?: { cursor?: string; limit?: number }): Promise<{ items: JobInfo[]; next?: string }>;
    get(id: string): Promise<Job>; forget(id: string): Promise<void> };
  fs: {
    select(options: { kind: 'file' | 'directory'; access: 'read' | 'readwrite' }): Promise<PathRef>;
    stat(ref: PathRef): Promise<FileStat>;
    list(ref: PathRef, options?: { cursor?: string; limit?: number }): Promise<{ items: FileEntry[]; next?: string }>;
    read(ref: PathRef, options?: { offset?: Offset; length?: Offset; signal?: AbortSignal }): Promise<ReadableStream<Uint8Array>>;
    write(ref: PathRef, options: { mode: 'create' | 'replace' | 'append'; signal?: AbortSignal }): Promise<WritableStream<Uint8Array>>;
    mkdir(ref: PathRef, options?: { recursive?: boolean }): Promise<void>;
    move(from: PathRef, to: PathRef, options?: { replace?: boolean }): Promise<void>;
    remove(ref: PathRef, options?: { recursive?: boolean }): Promise<void>;
    watch(ref: PathRef, options?: { recursive?: boolean; signal?: AbortSignal }): AsyncIterable<unknown>;
  };
  services: { launch(options: ServiceLaunch, call?: CallOptions): Promise<Service>;
    get(id: string): Promise<Service>; list(): Promise<ServiceInfo[]> };
  environment: { inspect(): Promise<EnvironmentInfo>; resolve(tool: string): Promise<ToolInfo> };
  system: { snapshot(): Promise<SystemSnapshot>; watch(signal?: AbortSignal): AsyncIterable<SystemSnapshot> };
}
export function connect(options?: { signal?: AbortSignal; timeoutMs?: number }): Promise<Session>;
```

`PathRef` 在 Full 模式必须恰好为 `{path}` 或 `{resourceId,relative}`，Limited 模式仅后者；选择单文件时 relative 可为空。路径由 Windows adapter 解析，不按 URL 拼接。SDK 不自行用 shell 拼接 `executable` 和 argv。`Job.output()` 的 bytes 由二进制流提供，SDK 支持增量 TextDecoder（调用者可处理原始编码）；`wait()` 返回终态，非零 exitCode 由调用者判断，不伪造成功。AbortSignal 默认取消等待或流，不隐式终止已启动持久任务；调用 `stop()` 才停止作业。`forget()` 仅允许已结束任务，删除平台历史而不删除用户产物。服务接口见 §10；环境/指标字段见 §11。

SDK 示例（真实工具已安装时）：

```ts
import { connect } from '@positron/sdk';
const rt = await connect();
const job = await rt.process.spawn({ executable: 'python',
  args: ['train.py'], cwd: projectDirectory, lifetime: 'persistent' });
const decoder = new TextDecoder();
for await (const { bytes } of job.output({ channel: 'stdout', follow: true })) {
  appendLog(decoder.decode(bytes, { stream: true }));
}
const result = await job.wait();
```

用户无需为每个合法 Full 应用命令点击确认；通用执行只在已授权 AppKey 的会话中开放。

### 7.1 操作映射

| 控制 op | 返回 / 语义 |
|---|---|
| `session.open`, `session.info`, `session.close` | 会话、能力、关闭确认 |
| `process.spawn`, `process.shell`, `terminal.open` | jobId 与初始状态 |
| `job.get`, `job.list`, `job.stop`, `job.forget` | 当前快照、分页、停止回执、历史清理 |
| `job.output.open`, `job.stdin.open`, `job.stdin.close`, `terminal.resize` | stream descriptor 或操作回执 |
| `fs.select`, `fs.stat`, `fs.list`, `fs.mkdir`, `fs.move`, `fs.remove` | 资源引用、元数据、分页或提交状态 |
| `fs.read.open`, `fs.write.open`, `fs.watch.subscribe` | 二进制流或订阅 ID |
| `service.launch`, `service.get`, `service.list`, `service.channel.open`, `service.stop` | service handle、jobId、资源流或停止回执 |
| `environment.inspect`, `environment.resolve`, `system.snapshot`, `system.subscribe` | 实际能力与资源数据 |
| `subscription.close` | 停止订阅，不停止底层任务 |

可信管理 ops 与网页 op namespace 分离：grant.pending/approve/revoke/list、admin.jobs.list/stop、admin.runtime.shutdown、admin.diagnostics.export 等只能由可信扩展页经内部通道调用。管理命令不能通过网页 Session 对象访问。接口不依赖示例域名，新增网站不改核心代码。

## 8. 原生进程、Shell、PTY 和作业状态

### 8.1 原生创建

结构化 spawn 使用 Windows 原生进程创建接口，按 OS 规则编码 argv（记录 Windows 命令行参数语义差异）；解析明确可执行文件或用户 PATH 中工具，返回实际选择的 executable。不得隐式插入 shell 或把 argv 简单用空格拼接。shell 模式则显式接受完整 shell 语法：PowerShell（优先 pwsh，回退 Windows PowerShell 并说明）、cmd、已安装 Git Bash/兼容 Bash、WSL；使用实际对应工具的命令参数和 cwd 语义。Bash/WSL 未安装返回 TOOL_MISSING，禁止用 cmd 模拟 Bash。WSL 路径采用明确转换/显式 Linux 路径，不能假定 Windows 路径自动可用；Windows PID 与 WSL 内部 PID/进程树语义分开标记。系统 PATH、Conda 环境和用户自定义 executable 均可使用，环境变量覆盖可控，密钥不默认出现在 UI/日志。Runtime 不下载模型或驱动作为启动前提。

创建进程、登记 Job Object、记录进程标识的顺序须防止受管进程在尚未登记时创建无法追踪子进程；使用适当的 Win32 启动/分配顺序并测试。Job Object 仅用于生命周期管理，不配置 CPU rate、RAM、进程数或 GPU 限额。默认 `persistent`，任务不依赖浏览器连接；`session` 由创建者显式选择，会话结束时停止。不要将 Job Object kill-on-close 与 Native Host 生命周期耦合；Supervisor 崩溃后的实际行为须通过测试记录。无法管理或重新接管的子进程报告 detached/unknown，不承诺跨 WSL/外部服务强制终止一切副作用。原生窗口按应用请求正常显示，不强制所有进程无窗口。

### 8.2 状态机与停止

```text
queued -> starting -> running -> exited
   |         |           |  -> failed
   |         |           +-> stopping -> cancelled / exited / unknown
   +-> cancelled
starting / running / stopping -> detached / unknown (identity or recovery uncertain)
unknown / detached -> running / exited (only verified evidence)
```

`exited` 表示确认进程自然结束，可带非零退出码；`failed` 表示启动失败或平台故障；`cancelled` 仅在确认受管任务停止后使用。保存 PID + 创建时间及内部 handle，不仅按 PID 终止，以防 PID 重用。`stop(force=false)` 尝试适用的正常退出信号/终端关闭，默认 grace 5 s；到期返回 stopping 或提示 force，不默默升级为破坏性操作；`force=true` 才终止已核实的受管进程树。浏览器关机/进程崩溃不是作业完成证据。Supervisor 重启读取 SQLite 并核验已知进程身份；无法取得原日志或 Job Object 时如实降级，不自动重跑脚本。系统重启后不自动复活命令。后台任务启动后，用户可在另一个同 AppKey 文档恢复输出；其他来源不得通过 jobId 接管。

### 8.3 PTY 与日志

ConPTY 必须提供真实交互终端、ANSI、UTF-8 终端输出、双向输入、Ctrl+C/控制序列、resize；xterm.js 负责呈现。使用独立异步读写任务防止 pipe/ConPTY 阻塞，退出时 drain 输出、关闭资源。PTY stdout/stderr 合并为 `pty`；普通 spawn 分开记录原始 stdout/stderr，不能假设所有原生进程输出为 UTF-8。日志按 channel byte offset 顺序存储，默认每任务最多 64 MiB 可配置滚动 spool；超限丢弃旧输出并报告 earliestOffset/truncated，禁止阻塞 GPU 训练以等待浏览器消费。正在执行任务的输入、日志与控制相互独立；多个文档读取日志不争抢同一消费游标，交互输入采用明确的当前终端控制者或串行化写入。实时输出优先二进制流；控制面仅低频状态/通知。

## 9. 文件系统与工作区

Full 模式可用 OS 当前用户有权访问的文件、目录、UNC 和已安装文件系统；路径支持 Unicode、空格、长路径、合法盘符，OS 不支持或权限不足时报原生错误。Limited 只接受用户在可信入口选择的对象引用，逐级执行实际对象边界验证；不允许通过 reparse point、符号链接、alternate stream 或设备路径绕过。使用 IFileOpenDialog 或等效可信系统选择器，拒绝时不泄露候选路径。Windows 目录监听用 ReadDirectoryChangesW 或同等原生机制，事件携带 added/modified/removed/renamed/reset，合并/溢出发 reset；初始清单与监听有一致性窗口，发生溢出重新核对。目录列表默认每页 200 项、最大 1000 项且满足控制大小；游标不透明、绑定会话与目录，变化过大返回 reset/CONFLICT。10 万文件目录采用增量遍历与虚拟列表。

读取使用异步分块、range 和流控，不整文件载入 RAM。写入 `create` 不覆盖，`replace` 默认同目录临时文件 + flush + 原子替换（文件系统支持时），`append` 明确非事务且可出现部分成功；断线时返回 COMMIT_UNKNOWN 或明确已提交偏移。Windows 共享模式、文件锁与跨卷 move 错误保持真实语义；禁止未授权的静默覆盖。Full 允许用户明确指定递归删除、替换，不强制逐次确认，但示例 UI 对破坏性操作提供正常确认；Limited 只开放已实现安全边界的操作。文件权限失败不自动切换为管理员。

## 10. 自定义原生后端与服务协议

服务不是平台预设能力集合。Full 应用可以启动任意合法本机 executable 及依赖，自行使用 C++/Rust/Python/Node、CUDA、FFI、数据库、USB/串口、原生渲染、原生窗口等。Supervisor 负责启动、持久任务、连接及资源交换，不解释应用业务协议。

```ts
interface ServiceLaunch {
  process: SpawnOptions;
  protocol: 'stdio-framed-v1' | 'registered-loopback-v1';
  startupTimeoutMs?: number; // default 15 s, configurable
}
interface ServiceInfo { id: string; jobId: string; state: JobState;
  protocol: ServiceLaunch['protocol']; version?: string }
interface Service {
  id: string; info(): Promise<ServiceInfo>;
  openChannel(options?: CallOptions): Promise<{
    readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array> }>;
  stop(options?: { force?: boolean }): Promise<JobInfo>;
}
```

`stdio-framed-v1`：独立服务的 stdin/stdout 承载小端 u32 长度 + 原始 payload，默认 max frame 16 MiB（可协商），stderr 记录日志。服务启动先回送版本/ready frame；之后消息内容由应用决定，Runtime 只处理 framing 和背压。使用双方向独立授权流，避免进程输出与日志混淆。`registered-loopback-v1`：由新启动的应用后端在专用启动管道登记其本机端点及版本；broker 只为该 serviceId 建立通道，限制目标为其声明的 loopback 监听地址，不接受网页传入任意本机 URL 进行通用代理。应用后端也可以使用独立 OS IPC；对 SDK 可见的是同一 service handle。大块数据尽量由后端直接读本地路径、mmap 或设备，UI 只取结果。第三方依赖/EXE 下载由受信应用明确管理，平台不引入无需用户知情的远程更新执行链；支持真实版本、哈希校验和可重复构建的示例。

## 11. 环境探测与真实资源监控

`EnvironmentInfo` 包含 platform、arch、osVersion、runtimeVersion、工具列表、GPU 设备与能力状态；`ToolInfo` 包含 name、available、resolvedPath、version（无法确定为 null）、reason。探测 PowerShell/cmd/Bash/WSL/Python/Conda/Node/Git/CUDA 等工具，版本探测有短超时；工具路径仅在 Full 或可信管理 UI 按权限显示，不向未授权网页枚举已安装软件。Python/Conda 路径可由 App 选择，Runtime 不将用户固定在某个虚拟环境。

`SystemSnapshot` 采用 timestamp、sampleIntervalMs、CPU（逻辑核数/总使用率）、memory（usedBytes/totalBytes）、GPU 数组（deviceId/name/engineUtilization/vramUsed/vramTotal/backend）、受管任务指标（jobId/pid/cpuPercent/memoryBytes/gpuPerDevice）及每字段 `available|unknown|unsupported|stale` 状态。大小以十进制字符串传递；百分比 0–100 归一化并说明采样口径。Windows CPU/RAM 使用实际系统计数器；进程 CPU 基于采样窗口/逻辑核归一化；NVIDIA GPU 使用可用的 NVML（动态发现已安装库）或 Windows GPU 性能计数器，其他厂商用受支持 OS 指标。WDDM/驱动不提供每进程 VRAM 或 GPU 归因时显示 unknown，不用设备总值冒充进程值。多 GPU 分列，不直接相加百分比。设备满负载由原生任务决定，监控不设资源限额。

Popup/Dashboard 可见时默认 1 Hz，共享同一采样器；没有订阅时停止高频采样。读取慢或失败保留时间戳并显示 stale。性能基准同时运行 UI 监控开/关两组，报告附加开销。日志和性能数据默认本机留存，不自动上传。

## 12. 持久化与恢复

安装目录建议 `%LOCALAPPDATA%/Positron/`，分离 `bin/`, `config/`, `state/`, `logs/`, `spool/`；按 OS 用户 ACL 管理，不写入全局敏感目录。SQLite schema 至少包括 profiles、grants、grant_resources、jobs、services、operations（幂等键）、diagnostic_events、schema_version；事务更新 grant generation/状态，启用 WAL，migrations 前备份本平台元数据。session/ticket 不持久化；不得在日志保存授权凭据或环境密钥。原始 stdout/stderr 只保存本机，因其可能含用户数据，提供清除/导出；默认已结束作业日志保留 7 天（用户可调整），活动作业 spool 不因历史清理被删除。数据库损坏时保留原件、进入诊断/恢复，禁止重跑不确定命令。

运行中持久作业不依附 UI。断连后 SDK 可重建 session、获取 job 快照及按 offset 恢复日志；已结束/unknown 状态依据系统证据。Runtime 版本更新需要确认正在运行任务，不能默默杀死训练或重新启动未知操作。卸载删除自身授权、启动登记和安装文件，用户明确选择处理受管任务；保留工作区/用户导出和应用原件。

## 13. Extension 与 UI 绑定

实现 DESIGN.md 全部页面与状态，不额外设计 App Launcher 或浏览器。Popup 宽度 360–384 px，Electric Violet `#7367F0`，System/Light/Dark、Inter/系统字体、Geist Mono/等宽回退，Lucide 图标，所有组件静态打包。独立 Dashboard 页面最大宽度 1120 px，Applications / Processes / Settings；Setup 与 Trust 在扩展可信页面。状态 store 将 connection、grant、job、telemetry 分离，所有变更依据 Runtime 回执，不能使用一个布尔量推断全部状态。

| UI 动作 | 真实实现 |
|---|---|
| Connect/Manage | 当前顶层 origin 与可信 grant 流程；首次未选 Full |
| Stop / Disconnect only | 结束连接、保留 persistent jobs，显示真实 supervisor 状态 |
| Stop managed tasks & runtime | 确认后请求受管任务停止，核实退出后关闭 broker；未停项单列 |
| Revoke | grant generation 作废；与停止任务为独立选择 |
| Processes / Logs | 分页快照、offset 恢复、真实终态、虚拟化输出 |
| Appearance / Language | chrome.storage.local 持久化，默认 System/English，支持中文 |
| Diagnostics | doctor 真实检查，预览后导出，不自动上传 |

Popup/页面隐藏时取消 UI 订阅，不影响原生执行。未连接、版本不匹配、无授权、未知资源、无作业、输出截断、停止未确认等状态必须可触达。生产 bundle 不含演示数据回退。按 DESIGN D01–D08 验收，包含键盘操作、长文本、200% 缩放、明暗主题与慢响应。

## 14. 示例软件（全部连接真实 Runtime）

| 示例 | 必须完成的功能与证据 |
|---|---|
| Terminal/Workspace | 原生目录选择、文件树/编辑保存、实际 PTY、shell 选择、工作目录、停止/重连；对 10 万文件目录做分页测试 |
| Data Lab | 实际读取大型 CSV/二进制文件、原生后端统计/聚合、分页/流式表格、结果保存；含可生成 1 GiB 合成数据及百万行测试 |
| Compute/Agent | 原生 CPU/GPU 任务启动、真实日志、任务控制、保存/恢复状态；可配置用户选择的模型接口，有模型时才显示真实 Agent 响应；无模型时手动执行仍可用 |
| Native Backend | 独立编译的真实数据处理服务，使用 §10 协议，至少被两个不同 origin 调用；新增第二服务不修改 Runtime 核心 |

GPU 示例支持用户提供实际 Python executable、项目路径与训练脚本，提供可复现 PyTorch GPU benchmark；没有 CUDA/GPU 明确提示未验证，不能用 CPU 回退冒充 GPU 训练。样例不需要 OpenAI、Codex 或其他特定服务的账号才能运行基本本地功能。模型接入默认关闭，凭据不进入样例仓库/日志；由用户选择是否调用外部网络。至少两份示例部署到不同 HTTPS origin；本地 e2e 可使用测试 CA 签发的独立 HTTPS 域名/端口并正常信任证书。禁止关闭 TLS 校验、浏览器 LNA 或安全启动参数换取测试通过。

## 15. 安装、构建与诊断契约

交付可构建源代码、Chrome 可侧载扩展目录/zip、Windows 用户级 Runtime 安装物、SDK ESM/IIFE 包、文档及示例。安装器登记 `dev.positron.runtime`、真实路径、允许的扩展 ID、独立 Supervisor 启动入口；不要求管理员或手工装 Node/Rust。开发者侧载流程明确获取扩展 ID 并登记；生产分发使用固定身份，签名状态如实标注（无商业证书不能伪称已签名）。禁止修改安全软件、关闭 TLS、开放 LAN 监听或用全局管理员服务便利安装。

仓库根目录必须提供等效、可复制执行的命令，并由 CI 调用；默认命名如下，实际实现须与 README 一致：

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm test
cargo test --workspace --locked
pnpm package:windows
pnpm test:e2e
pnpm benchmark
```

`pnpm build` 构建 Web 和 Rust 产物；Windows 打包命令在 Windows runner 执行。原生 CLI 提供 `positron doctor --json`、`positron status --json`、安装/卸载及 benchmark 入口，必须输出实际版本、OS、扩展注册、启动路径、握手状态、工具链、数据通道与错误码。开发说明含证书信任、HTTPS/CSP/LNA、Bash/WSL、GPU 驱动的正常配置，不要求用户自行调试内部协议。CI 固定依赖、类型检查、Lint、Rust fmt/clippy、单元测试、协议一致性、打包、Windows 集成；真实 GPU 主机测试独立运行并出报告，普通 CI 不假装具备 GPU。

## 16. 性能基准与验收

所有指标对应 PRD §5，属于验收目标而不是已取得结果。比较同一实际程序、硬件、驱动、算法、精度、缓存、线程、工作目录和系统负载。记录完整机器配置、浏览器/扩展/Runtime 版本、原生依赖、功耗模式和样本。报告 `direct`、`positron` 两组，以及 `positron+monitor`；对纯原生计算使用稳态吞吐，另列启动/端到端时间。不得用不同算法或 GPU/CPU 混比。冷启动至少 30 次、热 RPC 至少 1000 次、训练稳态至少 30 分钟并重复；高精度比例目标用重复及置信区间判断，噪声过大则不确定。

| ID | Workload | 核心指标 / 目标 |
|---|---|---|
| B01 | Native CPU: fixed matrix/FFT/compile workload | 同原生稳态吞吐 ≥90% |
| B02 | CUDA/PyTorch: 固定模型、batch、精度，原生训练 | ≥90% samples/s 或 tokens/s，GPU/VRAM 使用无平台限额；关浏览器继续 |
| B03 | Native disk: sequential/random read/write | ≥98% 原生直接吞吐，区分缓存与落盘 |
| B04 | Binary: 1 GiB 与更大流，read/write/cancel | ≥95% 同路径原生 IPC 基线；另报浏览器端到端、复制次数、峰值内存、SHA-256 验证 |
| B05 | Control ping 1 KiB / cold start | 热 P95≤25 ms，冷 P95≤1.5 s |
| B06 | ConPTY: echo/resize/input flood | 附加 P95≤10 ms、真实回显、输出洪泛时控制仍可用 |
| B07 | Native GPU scene | 同画质 FPS/1% low ≥98%，附加显示延迟目标≤2 ms；原生窗口与网页预览分开 |
| B08 | Audio/video/device workload | 同设置无新增 underrun/丢包；实测延迟、抖动、4K60 路径 |
| B09 | Cached App / Runtime idle | 首屏≤2 s，Runtime 基础私有内存≤60 MiB，浏览器增量另列 |
| B10 | Multi-app: two origins, active GPU + heavy logs + large data | 独立任务、真实吞吐、控制响应、资源与公平性；不人为分配计算配额 |

渲染延迟须使用合适帧时序/输入到显示测量方法，不能以 RPC 延迟替代。IPC 基线使用同类协议/加密/缓冲语义，另报告 raw local IPC，不能通过选择较慢基线掩盖损失。运行时自身在原生任务中不插入计时钩子、模型 wrapper 或资源限制；需要监控时低频外部采样。无 GPU、音频或硬件环境的指标标记 `UNVERIFIED`，附复跑命令；`PASS`、`FAIL`、`UNVERIFIED`、`INCONCLUSIVE` 四态明确区分。原型性能差距不许归为 UI 实现问题。

`reports/benchmark.json` 至少含：schemaVersion、timestamp、machine、versions、workload、parameters、sampleCount、directSamples、positronSamples、units、P50/P95、ratio、CI/误差范围、resourceUsage、failures、status、reason、reproduceCommand。文本报告总结真实数值并链接原始记录。PRD 全软件压力测试覆盖账本按 `web/native/hybrid/external-prerequisite/gap` 标记；对每类能力注明可复现引擎、性能证据或缺口。不以运行一个 shell 即证明所有 GUI、驱动或实时渲染已无损迁移。

## 17. 发布验收映射

PRD A01–A14 与 DESIGN D01–D08 均为当前交付门槛。测试必须操作真实对象，并核查实际磁盘/进程/字节而不只核查界面。

| 测试组 | 必须验证 |
|---|---|
| Install (A01) | 干净标准 Windows 用户、侧载登记、Host missing、版本不兼容、修复、卸载 |
| Identity (A02/A11) | A/B 两个精确 origin、同域不同端口、同源刷新、第三站/iframe、撤销、跨配置、旧 token 重放、拒绝后二次授权 |
| Process/PTY (A03/A04) | 真 PowerShell/Bash/Node/Python/EXE，argv/空格/Unicode、cwd/env、stdin/out/err、退出码、PTY resize、退出树、PID 重用防护 |
| File/data (A05) | 真实二进制读写 hash、1 GiB 流、取消、背压、监听溢出、临时文件恢复、同名目标、Limited 越界拒绝 |
| Persistence (A06) | 刷新、worker 回收、关闭全部 Chrome 进程、Host 崩溃、重连；实际原生作业未重跑、日志 offset 一致；Supervisor 故障状态如实 |
| Extensibility (A07/A12/A14) | 第三方两 origin 同一 SDK、自定义服务、三份真实示例、无模型依赖、可复现安装与 API 文档 |
| Performance/GPU (A08/A09) | §16 报告；真实 CUDA 进程与驱动、无配额、硬件可用时全量测试；缺设备明确未验证 |
| UI (A10 + D01–D08) | Popup/Trust/Dashboard/Setup 真数据、所有按钮、明暗、缩放、键盘、资源 unknown、进程终止确认 |
| Faults (A13) | 消息破损、异常版本、输出洪泛、进程崩溃、日志截断、磁盘满、写入提交未知、LNA 拒绝、断线重连不重复副作用 |

最终必须交付：可安装产物、源代码和锁文件、API 契约与文档、真实示例、测试报告、性能报告、已知缺口及复现。所有按钮真实生效；未实现或测试失败不可当作通过。当前没有真实测试数据，SPEC 不声称达到任何性能门槛。Windows/Chrome 实机及 GPU 是验收所需环境，不能仅凭静态代码检查宣布全部完成。

## 18. 平台依据与实现决策

- Chrome Native Messaging：[官方文档](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging)；Chrome 扩展消息 [JSON serialization](https://developer.chrome.com/docs/extensions/develop/concepts/messaging)；[worker 生命周期](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)；[scripting API](https://developer.chrome.com/docs/extensions/reference/api/scripting)。
- Chrome [Local Network Access](https://developer.chrome.com/docs/modern-web-guidance/guides/security/local-network-access)：HTTPS 到 loopback WebSocket 受浏览器许可及站点 CSP 约束，必须用目标版本实测；不得假定 loopback 天然免授权。
- Windows [ConPTY](https://learn.microsoft.com/en-us/windows/console/creating-a-pseudoconsole-session)、[Job Objects](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects)：用于终端及进程生命周期；实际 Chrome 退出、WSL 及 Supervisor 恢复语义需要验证。
- [CUDA Graphics Interoperability](https://docs.nvidia.com/cuda/cuda-programming-guide/04-special-topics/graphics-interop.html)：原生 GPU API 互操作不等于 Chrome 网页可以直接导入任意 GPU 资源。

本 SPEC 固化 Rust/TS、Windows 用户级独立 Supervisor、Native Messaging 控制面、认证二进制 loopback WebSocket 数据面、SQLite 状态库和公开 SDK v1 作为实现默认决策。这些是工程选型而非实测结论；等效替换须保持 API/产品语义与基准要求，记录理由。命名 Positron 沿用 PRD，公共分发前需核验已有同名产品及包名冲突。本文不包含开发阶段、里程碑或额外实施计划。

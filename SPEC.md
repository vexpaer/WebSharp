# Web# 技术契约

本文件定义跨层约束。具体方法见 [TypeScript 类型](packages/web-sdk/types.ts)，授权行为见 [API 与限制](docs/API.md)。开发期只接受当前协议。原型需求和历史评测不构成兼容承诺。

## 控制面

网页通过 SDK 请求顶层文档的会话。扩展从浏览器取得来源与文档身份，Native Messaging Host 与运行时建立受当前配置约束的连接。网页不可指定授权来源、修订号、授权决定或管理命令。允许的网页操作由[公开操作表](contracts/request.schema.json)给出。控制协议 v4 的版本不匹配返回 `VERSION_MISMATCH`。

`session.probe` 查询就绪状态。`session.open` 返回会话 ID，随后一次 `session.info` 获取当前能力与 `localAccess` / `storageGranted` 状态，SDK 以 `initial` 暴露首次结果。`has(op)` 反映可用操作，授权仍由每次请求决定。连接不得隐式获得工作目录存储、全局访问、终端、程序、网络或后台权限。

## 文件引用与本地访问边界

本地访问权限为三档互斥：`none`（禁止访问）、`sandbox`（沙箱访问，默认）与 `global`（全局访问 ⚠️，敏感权限，可通过 `access.global.request` 申请或由用户在扩展切换）。该边界同时约束文件访问与程序/终端运行。

`PathRef` 仅含 `root` 与 `path`。虚拟根下的路径采用相对路径，拒绝绝对路径、上级跳转和链接越界。应用私有数据使用 `app`，可丢弃数据使用 `cache`（二者均在站点申请存储权限并获准后分配），制品使用只读的 `artifact:<sha256>`。`none` 与 `sandbox` 均禁止直接使用 `host`。系统选择器 `fs.select` 直接调用原生选择器（目录选择即授权；从 `none` 选择目录会直接进入 `sandbox`），返回 `{ref,displayPath,localAccess}`，其中 `ref.root` 为绑定会话的 `selection:<id>`。关闭或撤销选择后不得通过路径文本恢复访问。

## 启动与撤销

| SDK 意图 | 操作 | 分类 |
| --- | --- | --- |
| 交互终端 | `terminal.open` | 终端，需要用户手势 |
| 单条 Shell 命令 | `process.shell` | 终端，每次确认 |
| 可执行程序 | `process.spawn` | 运行应用程序 |
| 帧服务 | `service.launch` | 运行应用程序，要求 `stdio-framed-v1` |

`proc.start` 是 SDK 的便利方法。运行时拒绝与操作不符的执行参数。默认生命周期为会话，`persistent` 额外受后台开关控制。任务归属和撤销使用原启动操作的权限类别。本地访问边界在启动前确定：`none` 拒绝启动，`sandbox` 启用平台隔离（无法满足时拒绝），`global` 以当前用户权限运行。操作去重仅对显式 `operationKey` 生效。

## 数据面

`session.mux.open` 返回回环 `/mux` 地址、单次票据和会话 ID。服务器校验浏览器来源、会话和有效期。文件、任务和网络操作只返回资源票据，客户端在此连接开逻辑流。服务端校验票据归属和授权存活状态。PB2 按流使用信用窗口，允许背压、取消和独立错误。关闭会话触发流清理。原生帧服务与 PB2 各自保留消息边界。

## 验收

- [协议测试](tests/protocol.test.mjs) 覆盖能力协商、启动映射、随机句柄、服务通道和扩展产物。
- [原生集成](tests/integration.mjs) 验证权限类别、沙箱、后台控制、重连和撤销。
- [浏览器](tests/browser.mjs) 验证票据、空闲流、交互终端及取消。[本地网页](tests/local-html.mjs) 验证连续授权、拒绝、记忆、管理中心和来源隔离。
- 运行命令见 [CONTRIBUTING.md](CONTRIBUTING.md)。实际平台支持范围由会话返回。移动端容器与各浏览器的分发、签名和系统安装需要单独验收。

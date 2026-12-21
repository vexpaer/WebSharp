# 0.2.0 接口与限制

需要持续传输原生进程标准输入时，使用 `const writer = (await job.openStdin(signal)).getWriter()`。依次等待 `writer.write(bytes)`、`writer.close()` 和 `job.closeStdin()`。前者关闭当前数据通道，最后一步才向子进程发送 EOF。该通道应由一个写入者独占。

完整类型见 [types.ts](../packages/web-sdk/types.ts)。以下为当前实现边界。

- connect 支持顶层 HTTPS 和 Windows 本地 HTML。file: 的授权键为不含查询和片段的文件 URL，授权可持久化，调用时检查浏览器当前文档 ID。数据通道为本地会话单独检查一次性票据、会话 ID 和有效期，浏览器发出的 null 或 file:// 不作为授权标识。NOT_CONNECTED 表示检查扩展、站点权限和服务状态，AUTH_REQUIRED 表示需要授权，SESSION_EXPIRED 后显式重新连接。断线不重放写入。COMMIT_UNKNOWN 后先核对任务或目标文件。发现与握手默认 5 秒，一般调用 10 秒。默认超时在出现授权窗口时延长，明确指定的 timeoutMs 保持不变。
- session.info 返回 basic、full 或旧版 limited。首次同意后默认 basic，敏感方法由扩展窗口逐项确认。网页不能设置授权决定。持久规则按操作名和参数摘要匹配，不保存命令正文作为规则。每个来源最多 256 条规则。拒绝后返回 DENIED，关闭提示返回 CANCELLED。
- Full 可运行 process.spawn、process.shell、terminal.open。spawn 使用结构化 argv，shell 直接执行调用者给出的命令。PowerShell 优先 pwsh。无对应工具时报 TOOL_MISSING。Windows 和 WSL 进程不保证能一并终止。普通进程先挂起，再加入 Job Object 并恢复。ConPTY 由 portable-pty 创建后加入，存在时间窗口。
- 启动类操作可用第二参数 {operationKey} 在相同来源与 profile 下避免重复启动。SQLite 保存键、参数摘要及回执。请不要将密钥放入键。日志可能包含应用输出的敏感数据。普通输出各通道保留两个 16 MiB 分段。job.output 从十进制字节偏移开始，若首个 offset 较请求值大，历史已滚动。job.wait 返回真实退出状态。stop 默认关闭 stdin 或向终端发送 Ctrl+C，可能停留在 stopping，明确传 force 才终止受控进程树。session 生命周期例外，断开自动终止。
- jobs.get、jobs.list 恢复同一来源任务。forget 只清理结束任务和日志。Supervisor 重启后未确认完成的任务标为 unknown，不复用 PID 控制现有进程。
- Full 的 fs.select 返回本机路径。Limited 的 fs.select({kind:'file',access:'read'}) 返回单文件引用，fs.read 只接受该引用，禁止任意路径、写入、环境探测与执行。目录游标只使用一次，绑定连接和目录，120 秒过期，CONFLICT 时重新列举。watch 返回 Windows 事件及溢出 reset。
- fs.read 返回 ReadableStream，fs.write 返回 WritableStream。create 不覆盖，replace 经同目录临时文件提交，append 可部分生效。必须等待 writer.close()。WebSocket 认证一次有效，30 秒内使用。DATA_CHANNEL_BLOCKED 时检查 CSP 和浏览器的本地网络访问权限。每帧 1 MiB，当前窗口一帧。暂不支持文件身份校验续传。
- services.launch 支持 stdio-framed-v1。示例先读取 ready 帧，然后每次写入一条小于或等于 1 MiB 的消息。响应超过 1 MiB 时分片。一个服务只应使用一个通道消费者。ready 超时由应用处理。registered-loopback-v1 返回 NOT_SUPPORTED。
- environment.inspect、resolve 返回实际路径与可用性，工具版本可能为空。system.snapshot 和 watch 使用 CPU、内存、可用的 NVML 数据。无驱动时 GPU 为 unknown。当前缺少进程级 GPU/内存归因、完整状态事件订阅和 WSL 路径转换。
- 安装目录仅当前用户访问。浏览器管理入口由扩展校验，网页方法见 [请求协议](../contracts/request.schema.json)。不防同一用户下已取得执行权限的程序。请勿将生产凭据、训练日志或个人文件放进仓库。

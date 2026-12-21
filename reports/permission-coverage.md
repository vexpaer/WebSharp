# Positron 已有能力与权限管理对照

核对日期为 2026 年 12 月 22 日。范围为本地 Windows 0.2.0 开发工作区、Chrome 扩展和公开 SDK。以下只统计已实现行为。默认模式为「按权限管理」。

**结论**　网站自动连接。八类开关覆盖当前公开调用，文件活动监控、后台运行、网络连接均可单独关闭。后台运行与启动合并确认。已获准执行的 PowerShell 或本机程序自行读盘和联网时，仍遵循其 Windows 账户的能力范围。

## 1. 谁在执行，谁在授权

| 层次 | 当前职责 | 由谁管理 |
| --- | --- | --- |
| 网页原生 API | 浏览器文件选择器、网页通知、媒体设备、剪贴板等 | 浏览器和 Windows，具体能力取决于浏览器支持和系统设置 |
| 扩展自身 | 在允许的网站注入通信脚本，核实来源，连接本机服务，展示可信面板 | 浏览器扩展权限和站点访问设置 |
| Positron 网页 API | 文件与文件夹、文件活动监控、终端、运行应用程序、后台运行、网络连接、系统信息、任务管理 | 用户按网站或按类别管理，Rust 运行时执行最终判定 |
| 启动后的本机进程 | 程序可以使用其 Windows 安全上下文允许的资源 | Windows、程序本身和实际的隔离措施。Positron 可管理任务生命周期与数据通道 |

网页通过 TypeScript SDK 发请求，经扩展转交给 Native Messaging 主机，再由 Rust Supervisor 在 Windows 上执行。大块数据通过带一次性票据的本机 WebSocket 传输。Node.js 参与开发构建和快速启动，网页没有获得 Node.js 的全局模块接口。详见 [授权设计](../docs/permissions.md)、[技术规格](../SPEC.md)、[扩展后台](../packages/extension/worker.ts)、[本机主机](../crates/runtime/src/bin/positron-host.rs)和[数据通道](../crates/runtime/src/bin/supervisor/streams.rs)。

[扩展清单](../packages/extension/manifest.json)里的 `nativeMessaging`、`storage`、`alarms`、`scripting`、`webNavigation` 是浏览器给扩展的五项权限，另有 HTTPS 和本地文件的站点访问范围。这些授权和用户给网站的八个开关各自独立。参见 [Chrome Native Messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging)。

## 2. 公开调用和用户控制逐项对照

「可记住」指运行时允许保存对匹配请求的长期同意。拒绝也可保存。开关开启表示网站有申请资格。未匹配已有决定时，仍可能要求用户确认。不同网站和浏览器配置分别判定。

| 已实现功能 | 公开协议操作 | 对应管理 | 实际边界 |
| --- | --- | --- | --- |
| 连接、查询自身会话、断开 | `session.open`、`session.info`、`session.close` | 网站级模式 | 默认自动连接，不授予设备能力。可阻止整个网站 |
| 选择文件或文件夹 | `fs.select` | 文件与文件夹 | 首次确认只读、读写或仅新建。可记住访问方式，每次仍须用户选取，具体选择仅本页有效 |
| 列目录、看属性、读取 | `fs.list`、`fs.stat`、`fs.read.open` | 文件与文件夹 | 可复用本页选中范围。直接路径也可单独申请并记住。「仅限所选项目」拦截范围外请求 |
| 新建文件、覆盖、追加 | `fs.write.open` | 文件与文件夹 | 按写入模式判定，可记住。选择器的读写范围覆盖新建及覆盖，不含追加 |
| 新建目录 | `fs.mkdir` | 文件与文件夹 | 单独判定，可记住。选中目录的读写不自动涵盖建目录 |
| 移动、删除 | `fs.move`、`fs.remove` | 文件与文件夹 | 独立确认，只能允许本次或拒绝。没有独立的删除开关 |
| 持续观察文件变化 | `fs.watch.subscribe`、`fs.watch.next`、`subscription.close` | 文件活动监控 | 按路径和递归范围记住。关闭文件、仅限所选项目或关闭监控均会结束监听。轮询已有订阅和结束订阅不重复询问，订阅归所属连接 |
| 打开交互式终端 | `terminal.open` | 终端 | PowerShell、CMD、Bash、WSL 共用开关。可按启动参数记住，窗口行列数变化不重问 |
| 启动指定程序 | `process.spawn` | 运行应用程序 | 每次启动需批准。可指定参数、工作目录、环境和生命周期 |
| 执行一条解释器命令 | `process.shell` | 终端 | 每次运行单独批准，不能沿用交互式终端的授权 |
| 启动自定义后端 | `service.launch` | 运行应用程序 | 每次启动需批准。已支持标准输入输出分帧通信，类型中列出的 `registered-loopback-v1` 当前返回 `NOT_SUPPORTED` |
| 关页后继续运行 | 上述四类启动请求的 `lifetime`，服务在 `process` 内声明 | 后台运行 | 默认随会话结束。显式请求持久任务时与启动合并确认，关闭时有在运行的后台任务需确认停止 |
| 通过本机发起请求 | `network.open` | 网络连接 | 限 HTTPS 及回环 HTTP。按规范化地址和 GET 或 POST 记住。禁止重定向，正文和令牌走单次票据 |
| 设备负载和持续查看 | `system.snapshot` | 系统信息 | 可记住或预设「允许查看电脑负载」。SDK 的 `system.watch()` 每秒请求一次快照，没有独立的持续监控许可 |
| 操作系统、架构、GPU、工具及安装路径 | `environment.inspect`、`environment.resolve` | 系统信息 | 可分别询问和记住。允许查看负载不会自动授予软件清单和路径访问 |
| 本站任务和服务列表 | `job.list`、`service.list` | 任务管理 | 可分别记住，也可预设「允许查看任务列表」。只列本站任务，包含历史记录 |
| 查询状态、停止、读输出、写输入和调整终端 | `job.get`、`job.stop`、`job.output.open`、`job.input.open`、`job.closeStdin`、`terminal.resize` | 原启动授权或任务管理 | 当前会话拥有的任务沿用启动授权。管理此前任务时需检查任务权限和原启动类别，不能长期允许这些操作 |
| 服务状态、双向通道、停止 | `service.get`、`service.channel.open`、`service.stop` | 原启动授权或任务管理 | 同上。服务内部如何使用消息由后端程序决定，平台没有逐条业务命令授权 |
| 清除已结束任务记录及日志 | `job.forget` | 任务管理 | 单独判定，不能长期允许 |

依据为[公开协议](../contracts/request.schema.json)、[SDK 实现](../packages/web-sdk/index.ts)、[权限规则](../crates/runtime/src/bin/supervisor/permissions.rs)、[文件范围](../crates/runtime/src/bin/supervisor/selection.rs)、[运行时操作](../crates/runtime/src/bin/supervisor/ops.rs)、[进程启动](../crates/runtime/src/bin/supervisor/jobs.rs)和[权限中心](../packages/extension/permissions.tsx)。

### 已经能管理，仍有边界的地方

- **网站模式**有按权限管理、阻止和完全访问。完全访问会跳过八类判定，仍受 Windows 权限和扩展对操作入口的限制。旧版单文件只读模式仍可识别，当前权限中心不提供新建这一模式的入口。
- **记忆和撤销**支持逐类重置、逐项移除当前选择、结束页面访问和整站重置。选择器规则可看到访问方式，多数其他持久规则只显示允许和拒绝的数量，无法逐条查看目标并单独撤销。
- **任务管理**主要管理列表、旧任务和历史。关掉它不会取消当前页面刚获准启动的任务。关掉原启动类别会中断对应的网页控制与通道，持久进程可能继续运行。可在「进程」页停止，或整站重置时选择停止受管任务。
- **扩展管理页**可查看本浏览器配置下的状态、日志、进程和设备负载，更新策略、停止任务。这些管理接口没有开放给普通网页。安装器设置的登录启动和扩展的健康检查属于平台自身行为。

## 3. 对照用户资料中的 14 项常见权限

Apple 在[隐私与安全](https://support.apple.com/zh-cn/guide/mac-help/mchl211c911f/mac)列出蓝牙、本地网络等项目，并在 [Safari 网站设置](https://support.apple.com/zh-cn/guide/safari/ibrwe2159f50/mac)中提供按网站管理。下表按 Positron 是否直接提供独立接口来判断。

| 参考项目 | Positron 的实际状态 |
| --- | --- |
| 文件与文件夹 | 有专门 API、分类开关、已选项目和范围策略。网页另用浏览器文件 API 时，遵循浏览器自己的决定 |
| 完全磁盘访问权限 | 无等价的系统授权。Positron 的「完全访问」放宽本站的整套平台权限，并不授予管理员身份 |
| 通知、摄像头、麦克风、定位 | 无 Positron 专用接口。网页可通过浏览器支持的 Web API 申请相应能力 |
| 录屏与系统录音 | 无 Positron 专用接口。网页屏幕共享由浏览器选择和授权，音频取决于支持情况。录制网页自己的画布与采集桌面不同 |
| 辅助功能、输入监控、自动化 | 无专用的全局输入监听、控制窗口或按目标应用授权接口。向自己获准启动的终端写入字符属于进程通信 |
| 通讯录、日历、提醒事项、照片 | 无对应的数据服务接口。读取一张选中的图片属于文件访问，未取得系统照片库权限 |

[Chrome 网站权限](https://support.google.com/chrome/answer/114662?hl=zh-Hans)还覆盖剪贴板、部分设备和网络访问。[网页屏幕捕获](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getDisplayMedia)由浏览器选择共享内容。扩展与运行时的回环 WebSocket 用于传输已获准的数据。网站经 Positron 的[本机网络接口](../crates/runtime/src/bin/supervisor/network.rs)请求地址时，使用「网络连接」授权。

## 4. 最需要区分的能力

1. **解释器与执行入口。** 关闭「终端」会阻止交互式终端和单条解释器命令。「运行应用程序」允许用户另外批准直接运行可执行文件或自定义服务。它们也可能调用解释器。
2. **启动许可与运行时隔离。** 文件开关能控制 Positron 文件接口。已批准的本机程序能在 Windows 允许的范围内自行读写文件、联网。当前没有逐进程的目录沙盒或按网络目的地的强制限制。Windows 对新进程使用的安全上下文见 [Microsoft CreateProcessW](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-createprocessw)。
3. **一次启动与后台运行。** 前台任务随会话结束。持久任务同时受启动类别和后台运行控制，关闭后台运行只停止该网站的受管后台任务。
4. **业务功能与底层权限。** 同一个网页可通过浏览器直连模型，也可通过 Positron 网络连接访问。后者无需授权 PowerShell。调用 FFmpeg 使用「运行应用程序」，导出视频不会获得录屏权限。所有规则与示例应用名称无关。

### 核验范围

比对协议、SDK 和扩展，三者的 **34 个操作名一致**。使用 [独立测试运行时](../tests/runtime.mjs)和空白授权库，在默认模式下核对了首次请求、各类关闭和范围预设。29 种操作在没有匹配授权或可继承任务时返回需确认，其中 14 种支持记住允许。另外 5 种为会话建立、查询、断开、读取已有订阅事件及关闭订阅。分类测试没有启动程序。任务相关请求使用无所属任务的测试 ID，结果仅说明判权分支，不代表 29 次弹窗或每个操作均完成了业务执行。

相关测试见[本机授权与生命周期](../tests/integration.mjs)、[扩展工具栏与撤销](../tests/local-html.mjs)、[示例应用与本机模型](../tests/studio-native.mjs)。

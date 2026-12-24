# Web# v0.1.2 架构审查

2026-12-24 · `origin/main` · [a1bd443](https://github.com/vexpaer/WebSharp/tree/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2) · Windows x64

## 结论

**Studio 拆仓是正确的。下一轮应优先统一权限判定、能力协商和资源生命周期，再删除多余协议。** 在主仓库的授权与任务调度代码里，没有发现针对 Agent、Code 或特定业务网站的白名单。仍能找到 Studio 的开发入口、依赖、测试和文档残留。更大的维护成本来自同一条规则在多处分别实现，结果已经出现偏差。

本次按内部开发阶段、不要求历史资料和旧客户端继续可用的前提评估。上游 [贡献规范 §2](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/CONTRIBUTING.md#L26-L33) 已明确承诺十年兼容。**先统一开发期的支持范围，再移除旧协议并同步重建独立 Studio。** 兼容性承诺和实际生产代码均未在此次审查中修改。

| 优先级 | 问题与影响 | 建议的完成标准 |
| --- | --- | --- |
| 最高 | 交互终端的实际隔离方式与站点沙箱承诺不一致，进程入口各自翻译权限 | 每种执行方式在请求、弹窗、启动和返回结果中使用同一份执行计划 |
| 高 | 能力查询失败时 SDK 声明全部能力，移动核心也存在声明与执行不符 | 声明的能力均有可用实现，连接失败和无权限分别表达 |
| 高 | 缓存全量扫描阻塞其他连接，健康检查重置空闲计时 | 文件数量增加不再拖慢无关请求，空闲服务能休眠 |
| 高 | 连续授权时只出现问号，网页等待用户处理 | 两个紧邻的请求都能被处理，取消或切换标签时不串到其他页面 |
| 高 | 快速启动脚本断链，根包保留 33 个可裁剪依赖 | 新检出可构建、可启动，主仓库不需要 Studio 源码，Studio 只依赖一个 SDK 产物 |
| 中 | PB1 与 PB2 双栈、旧路径表示、重复调度、平台配置和字符串测试 | 删除一套旧实现，每种行为只有一个判定点和可执行回归 |

## 一、授权与调用链

### 1. 终端的实际隔离级别应在授权之前确定

[API 说明第 20–23 行](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/docs/API.md#L20-L23) 把站点沙箱描述为默认的系统级隔离。运行时在 [ops.rs](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/crates/runtime/src/bin/supervisor/ops.rs#L295-L337) 构造隔离策略，随后 [jobs.rs](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/crates/runtime/src/bin/supervisor/jobs.rs#L527-L546) 按 I/O 模式决定是否使用平台沙箱，交互终端走单独的 PTY 分支。[任务实际模式](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/crates/runtime/src/bin/supervisor/jobs.rs#L669-L673) 与站点显示的模式可能不同。[终端弹窗](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/packages/extension/consent.tsx#L205-L229) 已告知文件与网络影响，但用户无法从站点开关判断这次执行是否被系统隔离。

**建议**　由运行时先确定请求的执行类型、权限类别、后台寿命、所需用户操作和实际隔离级别。要求沙箱但平台无法提供时，明确返回不支持。只有用户在管理中心主动选择相应隔离模式后，才按该模式执行。不可静默放宽隔离。测试须同时检查站点策略、弹窗含义和任务结果，覆盖三种桌面平台。这里是源代码与产品承诺的一致性检查，未做操作系统隔离强度测试。

### 2. 同一个进程意图被翻译了多次

- [操作表](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/contracts/request.schema.json#L38-L59) 同时保留通用启动、普通程序、单条命令和交互终端。[SDK](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/packages/web-sdk/index.ts#L798-L824) 将便利方法发成不同的线上操作。
- [授权模块](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/crates/runtime/src/bin/supervisor/permissions.rs#L697-L714) 除静态类别外，又按参数追加部分策略判断。扩展的[用户操作检查](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/packages/extension/worker.ts#L527-L545)、[弹窗分类](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/packages/extension/consent.tsx#L205-L251)和[运行时启动](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/crates/runtime/src/bin/supervisor/jobs.rs#L527-L546)各自判断同一组参数。
- [任务授权范围](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/crates/runtime/src/bin/supervisor/permissions.rs#L67-L89) 与[记忆规则](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/crates/runtime/src/bin/supervisor/permissions.rs#L91-L133)也要与上述分类保持一致。只改其中一处很容易让授权、提示和撤销表达不同。

**建议**　保留用户能理解的终端、程序、后台三类决定。把同义的启动参数在入口规范化，SDK 可以保留具有使用价值的便利方法，线上只保留必要的执行语义。扩展仍负责验证前台文档与用户手势，展示运行时给出的授权意图。服务专用的帧协议及任务控制语义要独立验证，不能单凭名称相似就删掉。

### 3. 连续授权与应用业务无关

[扩展后台](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/packages/extension/worker.ts#L292-L355) 使用全局单个待处理请求，忙时返回 `BUSY`。新申请调用一次浏览器的 [openPopup](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/packages/extension/browser.ts#L29-L36)，失败后标记问号。前一次用户已经做决定，与浏览器完全关闭前一个面板是两个不同的时刻。

使用项目自己的 [浏览器测试夹具](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/tests/local-html.mjs#L14-L42)，普通本地 HTML 连续读取两个不同的临时文件。第一个都选择「仅本次」，第二个请求在第一次成功后发出。没有使用 Agent、模型、业务域名或生产浏览器配置。

| 触发间隔 | 第二次自动弹出 | 实际结果 |
| --- | --- | --- |
| 立即 | 0 / 2 | 两轮均出现 `?`，900 毫秒后面板数量为零，第二次读仍未交付 |
| 550 毫秒 | 2 / 2 | 两次分别确认后均收到文件内容 |

这是一次可复现的时序对照。550 毫秒只是实验条件。应让扩展统一管理面板关闭、下一次展示和请求取消，按窗口及当前文档核对归属。仅对可恢复的展示失败做有限重试，明确拒绝或关闭后不再自动重弹。不要在 Agent 或 SDK 中添加固定延时。

## 二、兼容层和接口收敛

### 4. PB1 仍是完整的第二套数据实现

[架构目标](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/ARCHITECTURE.md#L15-L23)要求每个会话一条多路复用数据连接。现有 [SDK 传输层](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/packages/web-sdk/pb.ts#L389-L548)和 [Rust 数据服务](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/crates/runtime/src/bin/supervisor/streams.rs#L370-L381)仍支持 PB1。Rust 分别维护 [PB1 资源循环](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/crates/runtime/src/bin/supervisor/streams.rs#L627)与 [PB2 资源循环](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/crates/runtime/src/bin/supervisor/streams.rs#L1123)，两边都处理文件、日志、监听、服务和网络流。每改一次超时、撤销或错误映射，都有两处要核对。

**删除条件**　用当前 SDK、独立 Studio 和最小模板验证 PB2，再同时删除 SDK 的旧传输回退、服务端 PB1 分派和只为旧帧实现存在的测试。保留 v2 控制协议、PB2、流量控制、票据和撤权测试。控制协议版本与数据帧格式是两个维度，删除 PB1 不要求把控制协议升级到 v3。旧版 HTML 需要重新构建，不能继续承诺原文件可用。

**性能边界**　PB2 已复用网络连接。其[资源执行](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/crates/runtime/src/bin/supervisor/streams.rs#L1000-L1048)仍会调度阻塞任务，部分[网络上传](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/crates/runtime/src/bin/supervisor/streams.rs#L1162-L1192)另起线程。后续应基于多会话下的线程数、队列占用与取消延迟决定哪些任务值得异步化。尚未做并发容量压测。

### 5. 文件选择结果混合了显示路径和授权引用

[PathRef 解析](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/crates/runtime/src/pathref.rs#L21-L57)保留省略根目录的旧式引用与 `legacy_host` 标记。[选择器结果](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/crates/runtime/src/bin/supervisor/permissions.rs#L866-L884)同时带绝对路径和选择 ID，[SDK 的 child()](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/packages/web-sdk/index.ts#L567-L585)再判断是哪一种表示。[授权](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/crates/runtime/src/bin/supervisor/permissions.rs#L657-L678)和[文件解析](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/crates/runtime/src/bin/supervisor/ops.rs#L85-L117)需要共同理解这些差别。

**建议**　授权引用只表达根与相对位置。显示名等信息单独返回。选中项默认绑定当前会话，继续支持即时撤销、目录身份复核、用户主动选取与同范围复用。先迁移主仓库示例、最小模板和 Studio，再删除旧式宿主路径的解释分支。当前版本内部根据相同内容识别移动过的本地 HTML 属于用户授权体验，应单独评估，不应仅因代码含有 `migrated` 字样就删除。

### 6. SDK 把操作词表当作当前会话的能力

[连接逻辑](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/packages/web-sdk/index.ts#L443-L459)在 `session.open` 后调用 `session.info`，捕获所有异常并保留从操作表推断的默认集合。注释明确提到兼容简化的测试桥。[自动连接](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/packages/web-sdk/index.ts#L883-L903)随后再读取一次信息。本地文件还会触发[扩展额外查询身份](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/packages/extension/worker.ts#L423-L446)。

用当前 SDK 构建产物和项目的模拟窗口测得两种行为。

- 正常的 `autoConnect` 从网页依次发出 `session.open → session.info → session.info`。不含扩展侧附加请求。
- 让首次 `session.info` 返回 `NOT_CONNECTED`，直接 `connect()` 仍返回会话。抽查 `has("session.mux.open")`、`has("fs.open")` 和 `has("proc.start")` 均为真。这是能力误报，不代表获得了系统权限。

**建议**　首次握手只生成一份会话信息，自动连接和身份展示复用该结果。查询失败时清理临时连接并返回实际错误。测试桥实现完整握手。显式刷新可以保留。操作表表示协议认识什么，运行时能力表示当前平台能做什么，权限决定这次是否允许，三者应各有清晰来源。

### 7. 移动核心的能力列表领先于执行代码

[移动端能力声明](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/crates/runtime/src/mobile.rs#L50-L103)、[会话状态](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/crates/runtime/src/mobile.rs#L209-L232)和[请求分派](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/crates/runtime/src/mobile.rs#L271-L390)分别维护。用编译出的 Rust 库在 Windows 上分别构造 Android、iOS 两种 `MobileRuntime`，打开独立测试会话后对照声明与响应。

| 能力 | 两种平台的声明 | 共用 Rust 核心的返回 |
| --- | --- | --- |
| `fs.select`、`fs.move`、`network.open` | 均列入 | 均为 `NOT_SUPPORTED` |
| 仅设置测试中继配置后查询 `job.list` | `relayConnected=true` 且列入能力 | `NOT_SUPPORTED` |

中继配置使用保留的无效测试域名，未连接任何远端桌面。现有[中继测试](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/crates/runtime/src/mobile.rs#L533-L550)只检查能力字段。此处验证了共享核心，没有在真机或配套应用上执行。

**建议**　由本机已注册的执行器和已握手成功的中继共同提供能力。断连即撤掉远端能力。每项能力须有一次真实分派测试。暂时只在容器层实现的能力，应在容器就绪后加入。发布说明应区分桌面已交付、移动核心可用和真机端到端已验证。

## 三、性能与生命周期

### 8. 一个应用整理缓存会拖住另一条连接

[控制请求](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/crates/runtime/src/bin/supervisor/main.rs#L124-L131)持有全局状态锁进入 [State::request](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/crates/runtime/src/bin/supervisor/main.rs#L237)。[可写缓存引用解析](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/crates/runtime/src/bin/supervisor/ops.rs#L97-L105)会同步调用[缓存回收](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/crates/runtime/src/pathref.rs#L186-L229)，先递归取每个文件的元数据，再判断是否超额。即使没有任何文件需要淘汰，也会遍历目录。

**本机测量**　两个独立 Native Host 共用一个测试 Supervisor。A 打开一个缓存文件用于写入，约 3 毫秒后 B 发出 `admin.ping`。每组 9 次，预热后取中位数。缓存中额外的文件均为空文件。最后一组保留全部缓存内容，仅将打开目标改到应用数据目录。

| 目标 | 缓存额外文件数 | A 打开耗时 | B 查询耗时 |
| --- | ---: | ---: | ---: |
| cache | 0 | 4.08 ms | 0.81 ms |
| cache | 1,000 | 187.06 ms | 178.12 ms |
| cache | 3,000 | 527.06 ms | 519.29 ms |
| app | 3,000 | 3.11 ms | 0.72 ms |

第一次独立测量的 3,000 文件组分别为 531.57 和 524.77 毫秒。该对照显示无关请求也会排队，数值只代表这台 Windows 机器的调试构建。没有测量发布包吞吐量。

**建议**　先拆出全局锁内的磁盘遍历。按应用记录已提交容量，写入时增量更新，接近配额、启动恢复或记录不一致时在锁外校准。回收与提交按应用协调，最终提交前复核授权。现实现按修改时间排序，若继续使用应明确叫作按修改时间淘汰。验收时复跑上述四组，检查 B 的延迟是否仍随目录规模线性增长。

### 9. 周期健康检查与空闲休眠互相抵消

[扩展后台](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/packages/extension/worker.ts#L214-L265)每分钟执行健康检查，即使没有活动任务也会连接 Native Host。[Supervisor](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/crates/runtime/src/bin/supervisor/main.rs#L60-L116)在接受连接、请求和断开时重置活跃时间。[Windows 安装配置](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/installer/Runtime.cs#L441-L444)默认空闲阈值为 10 分钟。健康检查持续运行时，计时很难达到阈值。

**缩时对照**　两个临时实例均开启休眠，阈值设为 1 分钟，关闭自动拉起。没有打开网页会话，也没有任务。A 无流量，B 在约第 24、45、68、91 秒各建立一次管理连接并发送 `admin.ping`，四次均返回无活动任务。第 98–99 秒 A 已退出，B 仍在线。验证的是计时行为，未等待默认 10 分钟。

**建议**　区分管理面探测与真实工作负载。健康状态优先来自已有连接和任务变化通知，无会话、无任务时停止主动唤醒服务。测试同时覆盖管理页可见、后台任务存活、浏览器空闲和用户再次调用。

### 10. 调度层与业务执行层重复分派

[main.rs](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/crates/runtime/src/bin/supervisor/main.rs#L181-L237)对选择器、制品拉取和随机句柄操作提前分派，以便释放锁。[ops.rs](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/crates/runtime/src/bin/supervisor/ops.rs#L255-L266)仍有另一份制品拉取实现，[句柄操作](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/crates/runtime/src/bin/supervisor/ops.rs#L449-L456)也存在第二个入口。经普通控制通道发送的制品请求已在前面返回。维护者只改通用分派时，线上路径不一定改变。

**建议**　每种操作保留一个处理入口。耗时工作统一遵循短暂持锁准备、锁外执行、必要时持锁复核和提交。选择器已有的撤销复核值得保留。无需增设通用消息总线或拆分服务进程。

## 四、仓库、安装与验收

### 11. Studio 拆分后的残留可以直接量化

- [快速启动.cmd 第 13 行](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/快速启动.cmd#L13)引用了已不存在的 `tools/quick-start.mjs`。[README](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/README.md#L11-L17)仍描述五个应用和快捷键。保留用户的一键入口，改为从主仓库构建扩展、运行时和最小应用。五应用选择器、应用热更新归 Studio。未调用的 [Chrome 更新器](../tools/update-chrome.mjs)与构建缓存要么并入统一入口，要么随重复打包步骤一起移除。
- [打包工具](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/tools/bundle.mjs#L5-L25)保留了七个 Studio 应用图标。主仓库仅需平台图标和基础示例资源。管理器中打开 Studio 的普通外链可保留，且不应成为授权依据。
- [根依赖清单](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/package.json#L22-L71)包含已无引用的编辑器、文档、演示和媒体依赖。隔离副本中仅保留 `dependencies` 的 `jszip`，去掉 `devDependencies` 的 `monaco-editor`，其余开发依赖不变。保留原锁文件中各包的解析版本，调整根导入项并离线冻结安装，阻断回退到父目录被删的同名包。
- 22 份受版本控制的 Markdown 中有 13 处本地链接指向不存在的文件，涉及 [HANDOFF](../docs/HANDOFF.md)、[权限文档](../docs/permissions.md)、[权限对照](permission-coverage.md)、[旧平台报告](platform-review.md)和 [Studio 报告](studio.md)。现行说明改为新位置，历史记录使用固定提交链接。

| Windows 隔离构建 | 原版 | 去除 Studio 残留的副本 |
| --- | ---: | ---: |
| 根直接依赖合计 | 46 | 13 |
| 本次 pnpm 新安装的包数 | 187 | 55 |
| SDK 和契约测试 | 17 通过 | 17 通过 |
| 扩展、Firefox、Safari、基础示例和 SDK 产物 | 73 个文件 | 73 个文件内容完全一致 |

精简副本另通过最小单文件模板构建。对比范围不含压缩包时间戳、安装器和 Rust 二进制。减少的是开发安装负担，不能据此推断终端用户的运行内存或扩展体积下降。

### 12. 三端管理器可共享数据，保留各自原生桥

[构建工具](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/installer/extensions.mjs#L129-L151)已经从浏览器公钥生成扩展 ID 表。相同 ID 又写入 [Swift](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/installer/macos/WebSharpManager.swift#L13-L17)、[Linux 管理器](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/crates/runtime/src/bin/websharp-manager.rs#L39-L47)和 [Unix 安装脚本](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/installer/install-unix.sh#L36-L45)。本次核对三端常量与生成表一致。问题是换一处数据需要同步维护多处。版本号也分散在 Rust、SDK、扩展、管理器和测试里。

**建议**　由同一份发布元数据生成各端需要的常量或嵌入资源。管理器共用状态字段与动作语义。注册表、启动项、原生窗口、系统路径和浏览器入口继续由各平台适配层负责。保留系统 API 差异和必要的运行环境降级，不为统一技术栈引入另一套服务。

### 13. 测试应约束用户能观察到的结果

[兼容测试](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/tests/compat/v2/conformance.test.mjs#L1099-L1215)把版本号、内部变量、界面英文文案、构建输出和协议测试捆绑。形状常量改名会触发失败，快速启动入口缺失却未触发失败。[浏览器测试](https://github.com/vexpaer/WebSharp/blob/a1bd443c6a02d0ac6f7bce6fd378bf5c3c3fd4e2/tests/browser.mjs#L109)用固定的 PB1 日志描述传输，不能据此确定实际协商出的传输层。旧客户端测试使用模拟窗口，不能单独证明端到端兼容。

**建议**　把协议与授权测试、打包一致性、管理器动作、启动器冒烟测试分开。版本比较读取同一发布值。断言实际协商的传输及连接数量。业务相关的 OAuth 过程留在 Studio，主仓库保留通用进程输入输出、取消、文本编码和回环服务测试。保留撤权中止写入、来源隔离、任务回收和关闭网页后权限释放。

### 14. Studio 拆走了应用，却复制了 SDK 和操作表

另行只读检查独立仓库 [websharp-studio@0e0dad4](https://github.com/vexpaer/websharp-studio/tree/0e0dad43f0f20a2d6b37655ff7dfa818b5bd0a0d)。[打包别名](https://github.com/vexpaer/websharp-studio/blob/0e0dad43f0f20a2d6b37655ff7dfa818b5bd0a0d/tools/bundle.mjs#L38)和 [TypeScript 解析路径](https://github.com/vexpaer/websharp-studio/blob/0e0dad43f0f20a2d6b37655ff7dfa818b5bd0a0d/tsconfig.json#L11)都把 `@websharp/sdk` 指向该仓库自带的 `sdk/index.ts`。本次逐文件比对，两个仓库的 `pb.ts`、`types.ts`、`request.schema.json` 的 Git 对象相同，`index.ts` 仅第一行相对路径不同。**当前逻辑一致，但主仓库未来的 SDK 修复不会自动进入 Studio。**

| 消费方 | 当前调用 | 清理前的要求 |
| --- | --- | --- |
| [Agent 工具](https://github.com/vexpaer/websharp-studio/blob/0e0dad43f0f20a2d6b37655ff7dfa818b5bd0a0d/src/agentTools.ts#L767-L958) | 旧式路径、单条命令接口 | 迁移工作区引用，确保单条命令仍逐次授权 |
| [Code](https://github.com/vexpaer/websharp-studio/blob/0e0dad43f0f20a2d6b37655ff7dfa818b5bd0a0d/src/code.tsx#L132) | 交互终端、目录选择和路径读写 | 覆盖目录打开、写回、释放和终端生命周期 |
| [视频渲染](https://github.com/vexpaer/websharp-studio/blob/0e0dad43f0f20a2d6b37655ff7dfa818b5bd0a0d/src/render.ts#L103-L211) | 使用普通进程接口调用外部工具 | 验证参数、取消、输出与授权范围 |
| [公共文件导出](https://github.com/vexpaer/websharp-studio/blob/0e0dad43f0f20a2d6b37655ff7dfa818b5bd0a0d/src/common.tsx#L648-L665) | 已用选择结果和 `fs.child` | 可作为新接口的消费示范 |

**建议**　由主仓库产出一个版本化的自包含 SDK 包，连同类型及实际需要的操作信息一起交付。Studio 固定一个明确版本或不可变的本地构建包，构建时继续内联到单文件 HTML，不引入运行时联网依赖。移除源码副本前，先让 Studio 的构建和测试确实消费该包。保留便利方法与保留多套线上协议是两件独立的事。当前使用旧方法名并不能证明 Studio 需要 PB1。本轮只做跨仓库静态比对，未构建独立 Studio 或验证所有已分发的 HTML。

## 五、建议执行顺序

| 批次 | 改动 | 验收边界 |
| --- | --- | --- |
| 1 | 把终端隔离、连续提示、能力误报、空闲休眠及跨连接阻塞变成行为回归 | 原始版本可复现，修复后按同样路径通过。业务应用不添加特殊判断 |
| 2 | 恢复通用快速启动，清理依赖、图标、失效引用，修订开发期兼容承诺 | 干净检出可启动，构建依赖收敛，主仓库独立运行 |
| 3 | 统一执行计划、选择引用、能力协商及锁外执行，修复上述回归 | 权限在运行时统一判定，浏览器继续核对来源和手势，撤权不倒退 |
| 4 | 同步更新独立 Studio 与模板，移除 PB1、旧路径和重复的线上启动入口 | 用当前 SDK 重新构建的应用通过端到端测试，旧产物得到明确版本提示 |
| 5 | 统一发布信息和跨平台管理器动作，移动端按已验证能力发布 | 三端元数据一致，各平台已声明的能力有真实执行证据 |

**保留的架构边界**　网页只依赖 SDK。扩展确认来源、前台状态和用户决定。运行时拥有能力清单、授权、隔离策略、配额与撤销。系统驱动落实本地差异。Studio 决定模型、编辑器、应用工作流和业务确认。通用代码只因可复用的系统能力变化而改动。

## 验证范围

- 本地使用 Node 24.15、pnpm 11.5、Rust 1.96 GNU 工具链。原始工作区通过 Web 构建、17 项 SDK 与契约测试、33 项 Rust 测试、格式检查、Clippy 严格检查及调试构建。
- [集成](../tests/integration.mjs)、[管理](../tests/management.mjs)、[浏览器数据通道](../tests/browser.mjs)、[扩展页面](../tests/extension.mjs)、[本地 HTML 与授权](../tests/local-html.mjs)五个测试脚本通过。浏览器使用现有 Chromium 148，通过临时加载脚本指定可执行文件。工具栏测试使用隔离的原生主机发现转接和真实 Rust 进程。
- 集成测试的 OAuth 回调监听返回 `listener_unavailable`，走了测试允许的分支，未验证成功回调。未进行系统安装、真实商店加载、跨系统真机测试、正式包性能测试或第三方安全审计。
- 本报告中的新实验使用隔离目录、测试文件和临时实例。没有修改产品代码、安装配置、主分支或远端。报告以所列提交为准。

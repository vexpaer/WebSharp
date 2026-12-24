# WebSharp 与 Studio 架构复审 · 2026-12-25

## 整改结果

本轮六项发现均已有对应修改和本机回归。WebSharp 与 Studio 仍独立构建。平台没有新增应用专用操作、权限类别或自动放行规则。[开发规范](../DEVELOPMENT.md)记录后续准入条件，[验收手册](../docs/HANDOFF.md)记录复测方法。

| 发现 | 修改和验收依据 |
| --- | --- |
| 授权入口不一致 | [运行时](../crates/runtime/src/bin/supervisor/permissions.rs)统一处理分类策略和弹窗记住的许可。[复核逻辑](../crates/runtime/src/bin/supervisor/review.rs)跟踪尚未确认的范围。[身份回归](../tests/identity.mjs)验证已开、新开、参与决定、拒绝、重新询问和已核验本地页面 |
| Studio 遗留工具语法 | 只保留 `computer`，删除旧工具名和字段别名。单步和批量动作共用 Studio 的 `src/agentComputerUse.ts` 声明与解析。`tests/agent-policy.test.mjs` 覆盖旧参数、非法动作、混合输入与角色限制 |
| 任务与系统调用耦合 | [调度](../crates/runtime/src/bin/supervisor/jobs.rs)保留任务寿命、复用和控制，平台层处理[进程与终端](../crates/runtime/src/platform/process/mod.rs)。[集成测试](../tests/integration.mjs)和[重启测试](../tests/browser.mjs)覆盖 Windows 运行路径 |
| 目录操作阻塞其他连接 | [分页和删除](../crates/runtime/src/bin/supervisor/directory.rs)在锁外处理磁盘操作。[目录测试](../tests/directory.mjs)验证跨会话、重放、修改和同时间戳替换。[原生测试](../crates/runtime/src/bin/supervisor/selection.rs)验证撤销后丢弃未交付的结果，断连后阻止未提交的删除。系统已开始执行的删除无法回滚 |
| 同名授权难以区分 | [权限中心](../packages/extension/permissions.tsx)只在重名时增补标识。[扩展](../packages/extension/worker.ts)按当前文档对应身份查询标签页。[浏览器测试](../tests/local-html.mjs)验证同路径两版可分别查看和撤销 |
| 启动时漏查缺失产物 | [启动器](../tools/quick-start.mjs)只按配置调用项目构建脚本。Studio 的 `tools/build-cache.mjs` 负责全部产物，签名时始终重新构建。`tests/build-cache.test.mjs` 覆盖产物缺失、篡改和输入变化 |

### 目录操作的实测结果

Windows 本机调试构建，前后均使用[相同脚本](../benchmarks/directory.mjs)。每轮新建 1,000 个空文件，分别列举和递归删除。请求发出约 2 毫秒后由另一条连接发送 `admin.ping`，计时从发送探活请求开始。预热 1 轮，统计其后 7 轮。单位为毫秒，箭头从整改前指向整改后。

| 操作 | 操作耗时中位数 | 另一连接响应中位数 | 另一连接响应最大值 |
| --- | ---: | ---: | ---: |
| 列举目录 | 11.01 → 9.48 | 0.43 → 0.32 | 4.80 → 0.40 |
| 递归删除 | 132.07 → 133.99 | 126.37 → 0.41 | 130.07 → 0.64 |

主要改善是删除期间其他连接能及时响应。删除耗时中位数略有增加，单机小样本不足以判断磁盘吞吐趋势。

### 整改后的验证范围

Windows 本机通过平台 Web 构建、18 项 Node 测试、34 项 Rust 测试、格式与 Clippy 检查，另通过身份、集成、管理、目录（3,500 项）、扩展、本地 HTML、浏览器重启和空闲退出八组回归。安装包通过临时配置验证。Studio 通过 8 项单元测试和完整 `pnpm test`。签名和无签名各核对 9 个页面与 ZIP 的内容，最终开发产物为无签名。

`快速启动.cmd --check` 通过。原工作区的浏览器当时仍在使用开发配置，第二个进程无法同时打开该配置。保留原窗口，另用同一份独立测试配置连续启动两次，验证门户就绪、代码与 Agent 建立会话且扩展身份保持一致。

本轮使用 Chromium 148。未操控用户实际桌面，未运行远程 CI。macOS、Linux、Firefox、Safari 和移动端仍需对应环境验证。

## 一、整改前的发现

以下保留用于对照的原始审查记录，范围为本地 WebSharp `review/architecture`（基于 `a1bd443`）和独立 Studio `review/consume-sdk`（基于 `0e0dad4`）的工作树，包含未提交变更。行号对应整改前的快照。Studio 文件名相对其仓库根目录。

### 1. 高优先级 · 管理中心和弹窗对其他已打开页面的影响不同

**已复现。** 在独立临时配置中，用同一 HTTPS 来源打开两个会话，管理端修改“任务管理”后，再打开第三个会话。通过原生测试夹具调用公开的列出任务操作。

| 操作 | 已打开的 A | 已打开的 B | 修改后新开的 C |
| --- | --- | --- | --- |
| 初始未授权 | 需要申请 | 需要申请 | 尚未打开 |
| 管理中心允许列出任务 | 直接成功 | 直接成功 | 身份存疑，需要复核 |
| 管理中心拒绝 | 拒绝 | 拒绝 | 拒绝 |

用户确实修改了站点设置。问题是同一许可对无法核实内容的页面是否需要复核，取决于页面打开顺序和授权入口。没有观察到撤销失效。

[建立会话](../crates/runtime/src/bin/supervisor/permissions.rs#L264)会读取已有允许。[弹窗记住授权](../crates/runtime/src/bin/supervisor/permissions.rs#L668)会标记其他受影响连接。[管理中心修改策略](../crates/runtime/src/bin/supervisor/permissions.rs#L359)只对这些连接执行[旧决定和资源失效处理](../crates/runtime/src/bin/supervisor/permissions.rs#L331)。后者没有重新计算身份复核状态。已有[分类策略测试](../crates/runtime/src/bin/supervisor/permissions.rs#L753)还明确期望部分新设置即时生效。

**收敛建议**　写入决定后，由运行时的同一处逻辑判断哪些连接失效、哪些必须复核。网页弹窗能标识亲自参与决定的连接，管理中心的站点级操作不能自动证明每个页面的身份。收紧即时生效，放宽后仅在受影响的存疑页面第一次使用相关许可时复核。已经选择重新询问或拒绝的连接不得自动恢复。不要在扩展增加第二份判定。

**完成条件**　延伸[身份测试](../tests/identity.mjs)。交叉覆盖管理中心和网页弹窗、已开和新开页面、任务列表和系统信息、拒绝和撤销。已验证的本地文件、与变更无关的权限及重复设置同一值不能多弹窗。后续处理及验证结果见文首。

### 2. 中优先级 · Studio 的统一工具入口仍保留上一代分支

**代码核对。** Studio 的 `src/agentComputerUse.ts:2261` 只发布 `computer`，`src/agentTools.ts:333–335` 在策略入口校验实际发布的名字。与此同时，`src/agentComputerUse.ts:2466、2529` 仍识别和解析旧的 `computer_*`，`src/agentTypes.ts:744` 与 `src/agentComponents.tsx:181` 仍各自解释这些名称。当前策略会拒绝未发布的名字，不能据此认定旧操作仍可执行。

**完成条件**　一次删除旧名字在分类、解析、风险说明和展示中的分支。用当前动作结构驱动审批和呈现，验证未知调用被明确拒绝、合法动作保持可用、主任务与子任务仍执行各自策略。改动只发生在 Studio。

### 3. 中优先级 · 通用任务生命周期和系统进程细节仍交织

**代码核对。** [任务模块](../crates/runtime/src/bin/supervisor/jobs.rs#L8)同时处理启动意图、任务复用、进程组、Windows 原生句柄及 [PowerShell 环境](../crates/runtime/src/bin/supervisor/jobs.rs#L67)。[平台层](../crates/runtime/src/platform/mod.rs)已存在。Windows PowerShell 和 PowerShell 7 是现实环境差异，变量名 `legacy` 本身不能证明存在旧协议债务。

**完成条件**　下一次更改进程启动时，将系统相关的启动准备、进程树控制和终端细节放入现有系统模块。通用层保留授权、寿命、复用和撤销。按目标系统验证服务、终端、退出、取消和后台行为，禁止添加平行启动路径或为示例保留专用命令。

### 4. 中优先级 · 部分文件系统操作仍占用共享状态锁

**代码核对，尚无本轮延时数据。** [请求分派](../crates/runtime/src/bin/supervisor/main.rs#L135)已经把文件身份检查、系统选择器、制品下载和随机读写移到锁外。仍有[递归删除](../crates/runtime/src/bin/supervisor/ops.rs#L506)、[目录读取与逐项元数据查询](../crates/runtime/src/bin/supervisor/ops.rs#L567)在持锁调用链内。分页限制了单次条目数，慢盘和大目录仍可能拖慢无关会话。

**完成条件**　先用同一组目录观测操作延时和另一会话的响应分布。锁内获取受限资源与修订号，锁外处理慢操作，交付前重新校验归属与撤销。对不可逆操作单独定义提交时机，不能只在写入后检查。覆盖并发分页、取消、撤销和目录替换。不得把上一轮缓存基准当作本项实测。

### 5. 中优先级 · 权限中心可能给不同身份显示相同标签

**代码核对。** 同一路径的未签名文件更新后，新旧内容可以各有记录。[列表标签](../packages/extension/permissions.tsx#L73)优先使用当前路径或最近路径，[详情](../packages/extension/permissions.tsx#L449)再区分摘要。用户可能在列表里看到两个难以区分的项目。旧记录仍可能属于其他相同内容的副本，不能仅凭路径覆盖或删除。

**完成条件**　只在重名时补充短摘要或当前连接标记。验证同路径两版可区分、同内容副本共用一条记录、撤销仅影响目标身份。普通弹窗无需增加一段技术说明。

### 6. 低优先级 · 快速启动缓存只验证入口文件

**代码核对。** [启动器](../tools/quick-start.mjs#L35)把入口页作为唯一输出交给[缓存](../tools/build-cache.mjs)。对多页面应用，入口存在无法说明其他产物也在。Studio 的可选签名配置同样不在当前来源文件列表中。

**完成条件**　多产物完整性由构建方掌握。可由项目输出可核对的产物清单，或对无法验证的构建禁用复用。验证遗失次级页面、切换签名模式和无变化启动。平台不能硬编码 Studio 文件名、应用数量、签名变量或私钥路径。

## 二、现有边界的复核

| 关注点 | 证据和判断 |
| --- | --- |
| 为示例特设逻辑 | 检查了公开操作、扩展、授权与调度、安装器和构建入口。未发现按 Studio、Agent、示例 HTML、固定业务端口或模型名称授予平台权限的生产分支。测试夹具中的应用名不构成生产依赖 |
| 应用与平台权限 | Studio 的 `src/agentTools.ts` 负责应用策略，`src/workspace.ts` 保存会话内选择引用。应用可以继续收紧平台能力。工作区和主子任务测试通过 |
| SDK 分发 | 对比平台构建产物与 Studio 安装的 SDK，六个 JS 与声明文件逐字节一致。Studio 依赖独立包和锁文件，平台构建不需要 Studio 源码 |
| 浏览器和平台支持 | [浏览器适配层](../packages/extension/browser.ts)集中处理文档识别和面板打开。移动能力由[移动核心](../crates/runtime/src/mobile.rs#L43)选择子集。构建出扩展不代表完成设备验收 |
| 空闲工作 | 管理探活不延长休眠，本轮实测通过。[可见管理页](../packages/extension/ui.tsx#L111)在进程页或存在任务时有定时刷新，[休眠检查](../crates/runtime/src/bin/supervisor/main.rs#L71)定期读取配置。不能把现状称为绝对零轮询 |

## 三、本轮已落实的防回归措施

- 将[开发规范](../DEVELOPMENT.md)接入开发入口和两个仓库的变更模板。规范只维护一份，历史审查不参与运行时判定。
- [架构测试](../tests/architecture.test.mjs)替换测试里手写的权限分类清单。公开操作必须唯一，管理通道不得公开，实际权限中心与声明必须对应。按 TypeScript 配置解析本地导入，限制 SDK 和扩展的依赖方向。测试已纳入平台既有的 `pnpm test`。
- Studio 的工作区与 Agent 策略测试原先只在本地总测试中运行，CI 单独列举测试而漏掉这两组。现在共用 `pnpm test:unit`，并在 CI 使用冻结锁文件安装。
- 静态检查不证明业务通用性，也不遍历原生代码、运行时动态依赖或外部包内部。评审还要做“删除示例后能否独立工作”的判断。

## 四、原始审查的验证范围

Windows 本机复核。平台 Web 构建、18 项 Node 测试、34 项 Rust 测试、格式检查与 Clippy 通过。身份、集成、管理、Chromium 本地 HTML 和休眠五组回归通过。Studio 的 6 项单元测试和完整 `pnpm test` 通过。

在临时副本加入 9 个反例，分别覆盖 4 种内部操作、缺失管理入口的分类、设备操作误归会话、SDK 反向依赖扩展、SDK 引用示例、扩展通过别名导入 SDK 实现。每个反例均独立触发预期失败，干净副本通过。未运行远程 CI，未在其他操作系统、Firefox、Safari 或移动设备进行本轮实机验证。

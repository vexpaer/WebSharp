# Positron — Product Requirements

**版本：1.2 · 2026-12-20**  
**当前交付：浏览器扩展 + 本地 Runtime + Web SDK + 示例网页**  
**配套文件：[`DESIGN.md`](DESIGN.md)**

> 打开网页，就是打开应用。

本文定义一次完整交付所需的产品能力、约束与验收标准。所有 MUST 条款均为当前交付要求，不能用演示数据、未实现按钮、空壳 API 或未来计划代替。性能数字是待实测的验收目标，不是既有成绩。本文与 DESIGN.md 一起作为实现输入；技术实现可根据实测选择等效方案。

## 1. 产品定义

Positron 是面向任意软件类别的通用 Web App 本地运行平台。用户安装一次 Positron 后，独立网站可以通过统一 JavaScript SDK 使用本机能力；网页承担 UI 和应用入口，原生后端承担适合本机执行的业务、计算、设备访问与渲染。应用可选择纯 Web、纯原生后端或混合模式，不限定业务类型、技术栈、模型供应商。

最终愿景是让 URL 成为通用软件入口，并可通过自带 Positron 能力的浏览器消除普通扩展的剩余平台限制。当前交付只包含现有浏览器中的扩展与共享 Runtime；不开发自研浏览器、App Launcher、应用商店、统一桌面、强制云账号或独立桌面客户端。应用的原生依赖允许按需下载或复用已安装组件；无需分别安装应用壳不等于无需下载软件代码、模型、驱动。

### 1.1 不可妥协的原则

| 优先级 | 原则 | 要求 |
|---|---|---|
| P0 | 功能完整性 | SDK 未包装的系统功能可通过通用原生后端获得；不建立封闭能力白名单。 |
| P0 | 性能 | 核心计算、实时渲染、音频及硬件访问不强制经浏览器或 JSON 桥接；使用最佳可用原生路径。 |
| P0 | 硬件利用 | 受信任务能使用 OS 允许的全部 CPU、GPU、显存、RAM、磁盘和设备，不设置平台默认计算配额。 |
| P0 | 可实际使用 | 从安装、授权、调用到关闭、重连、诊断均须可运行；支持真实外部网站。 |
| P0 | 最低信任边界 | 未授权网页不得获得本机执行权，可信授权、精确身份与连接认证必须成立。 |
| P1 | 使用及开发体验 | 打开 URL 即可连接；支持持久授权、稳定 SDK、独立后端和清晰错误。 |
| P1 | 开放互操作 | 不强制官方模型或应用目录；允许第三方独立托管前端和原生服务。 |

性能与能力优先于额外的安全治理。完全信任模式不强制沙箱、逐命令审批、命令白名单、逐字节审计、CPU/GPU 配额或工作区路径限制；安全措施不得进入高吞吐计算热路径。最低授权边界仍不可关闭或被网站自行绕过。企业级审计、强隔离、复杂权限策略不是本次交付门槛。

### 1.2 平台责任

假定应用开发者已有合法可用的业务引擎和 UI，若 Positron 仍造成原生功能缺失、硬件利用下降或不可接受的性能损耗，即为平台缺口。UI 美术与交互复刻、业务算法、第三方源码/协议/许可证、操作系统或设备本身不具备的能力属于外部前置条件。应用不是由平台自动移植；启动已有原生程序与将其 UI 移植到网页是不同兼容级别。

扩展无法在网页中直接嵌入某些原生 GPU 表面时，必须允许从 URL 启动独立原生窗口并管理其进程；不得将其宣称为已实现浏览器内无损合成。未达标的路径要记录真实差距和替代方式，不承诺一次交付解决所有操作系统及浏览器限制。

## 2. 交付范围与支持环境

- 默认首发环境：Windows 11 x64、桌面 Chrome MV3；Edge Chromium 兼容性通过测试后声明。macOS、Linux、Firefox 不作为当前发布门槛，但 SDK/协议不得依赖 Windows 特有类型。
- Extension：安装引导、网站连接、可信授权、状态 Popup、管理中心、任务和资源管理。
- Runtime：用户级安装、Native Messaging host、独立任务监督进程、原生执行、文件系统、二进制数据路径、环境探测、服务连接及诊断。
- Web SDK：TypeScript/ESM 与浏览器单文件构建，接口、事件、错误、版本协商、真实示例及文档。
- 示例网页：Terminal/Workspace、Data Lab、Compute/Agent；均使用同一公开 SDK，至少两个独立 HTTPS origin，不为示例写 Runtime 特判。用户未配置模型仍能执行本地操作；Agent 使用用户自选合法接口。
- 分发：可开源侧载扩展、用户级本机安装和卸载；提供可重复构建的安装物与操作说明。商店审核、商业签名证书不是本地开发验收的前提；发布签名或校验机制须如实标明状态。

## 3. 用户场景

1. 用户安装扩展与 Runtime，打开任意兼容网站，点击连接，首次从可信扩展界面批准站点。再次打开同一受信来源时自动连接，无须重新安装或逐次确认。
2. 用户打开开发工具或 Agent 网页，在本机项目目录执行 Bash、PowerShell、Python、Node、编译器、Git 或自带 EXE。允许完整 shell 语义及交互式 PTY，不限定为预置业务工具。
3. 用户打开数据、图像或科研网页，前端调用本机程序读取大文件、启动计算、调用设备、返回结果或低频预览；数据保持本地，除非应用主动选择联网。
4. 用户启动长任务或后台服务，关闭网页或整个浏览器后任务继续；重开页面恢复任务状态、输出与控制。停止调用与停止进程是不同操作。
5. 用户从插件查看本机运行情况、授权来源、正在运行的进程和真实资源占用，可撤销站点后续调用权或独立停止任务。
6. 新的第三方网站只发布网页和可选原生后端，复用已安装的 Positron，不要求修改核心或重新安装另一套运行时。

## 4. 通用架构与能力契约

```text
Independent Web Apps (HTML/CSS/JS/WASM/WebGPU)
       | Public SDK: control / events / data handles
Chrome Extension (identity + trusted UI)
       | Native Messaging: authenticated control plane
Local Runtime + persistent supervisor
       | direct native execution / authenticated binary data path
Arbitrary native programs / application-specific services
       | native OS API / drivers / libraries
CPU · GPU · RAM · NVMe · devices · network
```

Runtime 负责连接、启动、任务状态、资源监控、日志与数据交换，不成为每条原生系统调用的代理。推荐 TypeScript 扩展/SDK、Rust Host 与 Supervisor；第三方服务可使用任意语言。实现不得要求安装 Node.js 才能启动本机 Runtime。Host 与持久进程职责分开，扩展 Service Worker 被回收不应终止持久作业。

| 接口族（命名可由 SPEC 固化） | 必须实现的行为 |
|---|---|
| `connect / app` | 发现、协议/能力协商、授权状态、应用身份、断开/重连、版本错误。 |
| `process / shell` | 结构化 argv 与 shell 字符串两种语义；cwd/env、stdin/stdout/stderr、退出码、取消、超时可选、进程树、后台；支持当前用户任意合法程序。 |
| `terminal` | 真正 PTY/ConPTY、窗口尺寸调整、ANSI、交互输入、回显与结束。Windows Bash 可复用 Git Bash 或 WSL，未安装时报明确错误；PowerShell 可直接使用。 |
| `fs / workspace` | 文件/目录读写、列表分页、删除/移动、元数据、监听、二进制读取和写入、文件选择；受信 App 可用完整 OS 用户文件权限。 |
| `jobs` | 独立任务 ID、状态、历史输出、重连订阅、取消/停止、退出码、已结束任务清理；支持持续运行。 |
| `native / services` | 启动自定义 EXE、C++/Rust/Python/Node 后端，描述版本、请求响应/流，连接本地服务；库/FFI 可由应用自有进程封装。 |
| `environment / system` | OS/架构、工具链探测、环境选择、真实 CPU/RAM/GPU/VRAM 指标（不可用时明确 unknown）、应用资源状态；使用已安装依赖或应用管理的私有环境。 |

应用可自行调用 SDK 未包装的原生 OS 接口，例如 CUDA、Vulkan、DirectX、OpenGL、USB、串口、BLE、音频、数据库、Docker/WSL、打印、通知、系统托盘及独立原生窗口。平台须提供通用执行和服务通信路径，不要求逐一重新实现这些 API。正常 OS 权限及驱动依赖仍适用。

示意（非固定 API 签名）：

```ts
const rt = await connect(); // 已由可信界面授权
const task = await rt.process.spawn({
  executable: 'python', args: ['train.py'],
  cwd: projectPath, lifetime: 'persistent'
});
for await (const event of task.events()) render(event);
```

禁止用模拟命令、浏览器 WASM 替代实际要求的原生执行。用户主动执行的安装依赖、训练或系统命令可由受信应用调用，但 Runtime 自身不静默提权或下载不明二进制。

## 5. 性能与数据面

### 5.1 数据路径

- 本机计算直接使用原生文件、库、驱动和 GPU；只跨 Bridge 发送必要控制、状态及结果。网页热路径优先 Worker、WASM、WebGPU、OffscreenCanvas，避免每帧 RPC。
- Native Messaging 只作为小控制消息通道。Chrome 原生端单条发往浏览器消息上限 1 MB；采用有界分批、背压和独立高优先级控制，消息预算建议 256 KiB。不得将大型数据强制 Base64/JSON 化。
- 大数据使用经过授权和认证的本地二进制流；协议支持分块、取消、背压、完整性、重连及明确结果未知状态。若选择 loopback 通道，绑定 loopback、短期会话凭据、验证来源/会话、拒绝未授权连接，并实测浏览器网络限制；不得仅凭 localhost 即认定可信。
- 对无法直接高效呈现的原生渲染采用独立原生窗口。普通扩展不能承诺向网页提供任意原生共享内存/GPU 句柄；将嵌入合成的性能缺口单列。4K RGBA8 60 fps 原始吞吐约 1.85 GiB/s，不可采用逐帧 JSON 通道。
- 日志消费慢时限的是日志队列而非训练或渲染算力。明确日志截断/落盘、序号、内存界限；取消和状态查询不能被输出洪泛阻塞。

### 5.2 GPU 与原生性能

允许本机 Python/Conda/PyTorch/JAX/CUDA/cuDNN/NCCL、自定义 Kernel、多 GPU、混合精度及任意原生计算库直接执行；不转译训练为 JavaScript，不将训练张量送进网页，不设默认 GPU/VRAM/CPU 限额。用户可以自行设置限制；GPU 实际利用率取决于工作负载、驱动和系统调度。任务不因隐藏页面而降速。

| 指标 | 目标 |
|---|---|
| 原生 CPU/GPU 计算、训练、推理稳态吞吐 | ≥ 同一原生直接运行基线的 99% |
| 原生磁盘 I/O 吞吐 | ≥ 98% 同一基线 |
| 二进制流吞吐 | ≥ 同路径原生 IPC 基线的 95%，单列浏览器端到端耗时 |
| 热控制调用 1 KiB P95 | ≤ 25 ms |
| PTY 回显附加延迟 P95 | ≤ 10 ms |
| Runtime 冷启动 P95 | ≤ 1.5 s |
| 已缓存示例 App 可交互首屏 | ≤ 2 s |
| 基础 Runtime 空闲私有内存 | ≤ 60 MiB，另报浏览器/扩展增量 |
| 同画质原生渲染 FPS / 1% low | ≥ 原生基线 98%，显示附加延迟目标 ≤ 2 ms；独立窗口与网页内呈现分别标注 |
| 原生实时音频/采集 | 同设置无新增 underrun/丢包；单报延迟和抖动 |

同硬件、OS、驱动、工作负载、算法、输出精度、缓存、资源竞争条件进行基准；冷启动至少 30 次、热 RPC 至少 1000 次、训练稳态至少 30 分钟并重复。报告 P50/P95、吞吐、误差、失败、CPU/RAM/VRAM、功耗、复制次数及全进程资源。99% 目标需足够重复或置信区间；不能用噪声宣称等价。无 GPU 或驱动时标记未验证，不能伪造通过；提供可在 GPU 主机复跑的测试命令。任何实测缺口都必须明确报告，不默认为通过。

## 6. 全软件类别的压力测试

以下均为开放式参考工作负载，不是 App 白名单。平台需能启动对应合法引擎并交换数据；本次不要求实现所有参考软件的完整业务逻辑。测试覆盖尽量使用可复现的合成负载/开源引擎，记录实际依赖及缺口。

| 类别 | 必须提供的原生路径 | 代表压力测试 |
|---|---|---|
| Photoshop 类图像 | GPU、原生插件宿主、色彩/字体、文件 I/O | 8K、多层图像、分块预览/处理；比较同滤镜吞吐和笔刷延迟 |
| 微信类通讯 | 后台、网络、原生通知、摄像头/麦克风 | 后台重连、1 GiB 附件、通话与资源占用 |
| PowerPoint/Word | 格式引擎、字体、打印/PDF、多窗口 | 100 页文档、离线保存、保真输出 |
| Excel/数据库 | 原生数据库、mmap、公式/计算引擎、列式数据 | 百万行×20 列、1 GiB CSV、聚合与增量视口 |
| VS Code/IDE | 完整文件、PTY、Git、LSP/DAP、编译、扩展宿主 | 10 万文件仓库、构建、调试、终端取消 |
| Agent/AI | 原生 shell、模型训练、工具与长任务 | CUDA 训练、关闭页面再接管、模型无关接口 |
| 游戏/XR | 原生 GPU、独立窗口、手柄、输入及音频 | FPS/1% low、输入延迟、原生窗口控制 |
| 视频/直播 | 原生编解码、硬件加速、采集设备 | 4K60、音画同步、丢帧、编码吞吐 |
| DAW | ASIO/CoreAudio 等目标 OS 驱动、实时音频、MIDI | 48 kHz/64 samples、延迟与 underrun |
| Blender/CAD/CAE/EDA | 原生引擎、插件、GPU/CPU 求解器 | 固定场景渲染、网格、求解性能 |
| 科学与工程 | BLAS/SIMD、MPI、Python/R/Julia、原生库 | FFT、矩阵、仿真、相同精度性能 |
| 仪器/工业/EEG | USB/BLE/串口、厂商 SDK、原生控制器 | 连续采集、时间戳、丢包、抖动 |
| 文件与系统工具 | 本机文件权限、文件锁、系统服务、正常 OS 提权 | 大目录、文件读写、进程与服务 |
| 虚拟化/基础设施 | WSL、Docker、VM、网络与编译链 | 镜像构建、容器启动、I/O |
| 未来任意应用 | 自定义原生程序、库、协议、设备后端 | 独立开发者添加新后端不修改核心 |

私有账号服务、商业格式/插件许可、DRM/反作弊、认证与硬实时闭环是外部边界，不以绕过厂商或 OS 限制为实现要求。硬实时或安全关键控制留在专用原生控制器。维护能力覆盖账本：`web / native / hybrid / external-prerequisite / gap`，每个 gap 记录复现和实测影响，不用“支持所有软件”替代实际证据。

## 7. 授权和生命周期

默认普通网页只能使用标准 Web API。用户在扩展可信 UI 确认精确 origin（scheme/host/port）后可选择 Full access 或 Limited access；网页只可提出连接意图，不可自行授予权限。拒绝后不反复弹窗。持久授权默认支持，刷新/关闭不自动撤销。全信任必须显式选择；不能预勾选或让任意网页无感取得它。

- **Full access**：当前 OS 用户权限下通用原生执行、文件和设备访问；无强制沙箱、逐命令确认或默认算力上限。管理员权限只通过 OS 原生 UAC/sudo 机制由用户批准。远程来源代码更新、同源脚本和依赖亦可使用已授予能力，应在授权界面告知。
- **Limited access**：仅允许平台实际能执行检查的文件范围和有限操作；不允许任意 shell/原生程序逃逸。不得把路径/命令过滤当作强沙箱；如未实现可验证隔离，只能提供明确受限 API，不虚构能力。
- **Denied / not authorized**：所有本机调用拒绝；网站不能读取其他应用授权、进程或文件信息。

连接由扩展核验浏览器提供的 origin/顶层文档与会话上下文；原生主机仅接收配置允许的扩展身份；运行时按连接认证、授权来源与权限校验请求，拒绝跨来源/重放。开发侧载使用显式登记的扩展 ID，不能通过关闭身份验证解决连接问题。

授权与任务生命周期独立。断开 UI 连接不等于停止任务；撤销立即阻止未来通过 Runtime 的调用，并提供独立停止所管理任务入口（可一并停止）。已经运行的完全信任程序可能创建脱管进程或其他副作用，撤销无法收回已传出数据或保证终止所有外部进程。任务状态真实显示 queued/running/stopping/exited/failed/detached/unknown；不能因断线将任务标为成功或已停止。系统重启后不擅自重跑具有副作用的命令。

## 8. 界面、安装与开发者体验

以 DESIGN.md 为 UI/UX 规范。Popup、可信授权页、管理中心（Applications / Processes / Settings）、安装说明、开发者文档与示例网页均须真实可用。无独立本机管理 GUI 要求；通过插件完成日常管理。安装检测区分未连接、主机缺失、版本不匹配和故障，不误报任务状态。卸载保留用户文件和应用原件，清理平台自身的注册项/缓存/授权；持久任务处理向用户说明。SDK 支持取消、错误码、类型、流和独立版本协商；日志/诊断默认留本机，不自动上传文件内容、命令输出或凭据。

## 9. 一次性交付验收

| ID | 必须通过的真实用例 |
|---|---|
| A01 | 清洁 Windows 标准账户安装扩展与 Runtime；握手、修复提示、版本信息、卸载可验证。 |
| A02 | 两个独立 HTTPS 网站复用同一安装；未经授权的第三站、iframe 或错误来源请求不得执行本机代码。 |
| A03 | Full access 下运行实际 PowerShell、已装 Bash、Python、Node 和测试 EXE，验证 cwd/env/输出/退出码。工具缺失时报可操作错误。 |
| A04 | PTY 交互、ANSI、resize、stdin、取消与进程退出；不以单次 exec 假装终端。 |
| A05 | 实际创建、修改、移动、读取、监听、删除测试目录文件，验证大文件哈希和二进制流、取消与背压。 |
| A06 | 持久任务在页面刷新、扩展回收、浏览器关闭后继续；重连日志与状态一致、可终止。 |
| A07 | 自定义本机后端由两个独立示例调用，不改核心；实际数据处理而非 mock。 |
| A08 | CPU/磁盘/IPC/PTY 基准及 CUDA（设备可用时）按第 5 节跑完，记录实际数值与原生基线；未实测项单列。 |
| A09 | GPU 训练直接使用本机框架与驱动，无平台配额；浏览器关闭仍运行；验证吞吐和资源监控。 |
| A10 | Popup、授权、管理中心操作真实生效；资源采样、任务状态、断线和 unknown 明确；浅/深色、键盘与滚动可用。 |
| A11 | 拒绝、撤销、持久信任、独立停止、跨来源隔离及异常消息测试；不以 UI 假装安全控制。 |
| A12 | Terminal/Workspace、Data Lab、Compute/Agent 示例按说明可启动；模型未配置时本地工具仍可用。 |
| A13 | 输出洪泛、磁盘错误、进程崩溃、连接丢失和版本错配不造成虚假成功或自动重放。 |
| A14 | 全新开发者只用公开 SDK 完成接入；提供安装、运行、测试、基准命令以及已知限制，所有示例依赖可说明。 |

交付物必须含可构建源代码、可安装扩展和 Runtime、SDK、示例、自动化测试及实测报告。未满足项目必须明确列为失败或未验证，不得用未来开发阶段代替交付。

## 10. 平台事实与参考

- [Chrome Native Messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging)、[Message passing](https://developer.chrome.com/docs/extensions/develop/concepts/messaging)、[Extension service worker lifecycle](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)
- [VS Code Web](https://code.visualstudio.com/docs/remote/vscode-web)、[Web Extensions](https://code.visualstudio.com/api/extension-guides/web-extensions)
- [NVIDIA CUDA Graphics Interoperability](https://docs.nvidia.com/cuda/cuda-programming-guide/04-special-topics/graphics-interop.html)
- [Positron IDE](https://github.com/posit-dev/positron)：同名产品存在，公开分发前需检查命名及商标；当前保留指定项目名。

本版取代 v1.1 中的分阶段交付、应用启动器及自研浏览器当前工作项。保留完整软件生态愿景、原生兼容责任、性能目标和最低授权边界。

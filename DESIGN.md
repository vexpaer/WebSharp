# Positron — UI / UX Design

**版本：1.0 · 2026-12-20**  
**适用范围：Positron Extension、可信授权界面、管理中心、安装/文档及示例页面**  
**产品依据：[`PRD.md`](PRD.md)**

以已确认的 Midnight / Violet 交互原型为视觉参考。本文件是可直接实现的 UI 规范，不要求第三方 App 使用 Positron 的视觉语言。所有 UI 必须连接真实 Runtime；原型数值只能用于明确标记的测试 fixture，生产环境不可显示伪造的 CPU/GPU 或进程状态。

## 1. 设计理念

Positron 平时几乎没有存在感。用户使用自己打开的软件网页，仅在授权、诊断、资源监控、进程管理时打开插件。视觉简洁、精密、系统级；参考 Linear 的信息层级、macOS 的设置逻辑、Chrome 扩展的紧凑布局。无应用启动器、自研浏览器 UI、社交、商店、营销浮层或独立桌面控制台。

- 默认英文 UI，文案集中存放支持 i18n，中文可选。默认跟随浏览器/系统主题，用户可切换 Light/Dark/System。
- 颜色用于交互与状态，不用高饱和背景堆叠；信息密度适中，重要动作有文本，图标不单独承担含义。
- Popup 快速打开，管理中心按需查询/订阅；关闭页面立即停止 UI 轮询，不影响后台任务。

## 2. 品牌及 Design Tokens

| Token | Dark | Light |
|---|---|---|
| `brand` | `#7367F0` | `#7367F0` |
| `brand-hover` | `#887DFA` | `#6558D9` |
| `page` | `#090A0D` | `#F5F6F8` |
| `surface` | `#17181C` | `#FFFFFF` |
| `surface-raised` | `#202126` | `#F4F5F8` |
| `border` | `#34353B` | `#E0E2E8` |
| `text` | `#F3F4F6` | `#17181C` |
| `muted` | `#A5A7B0` | `#596273` |
| `success` | `#4AC98B` | `#157D51` |
| `warning` | `#E5B95C` | `#925B08` |
| `danger` | `#F08086` | `#B92C3A` |
| `focus` | `#A99FFF` | `#5145C5` |

主色 Electric Violet；浅色使用足够对比度的文字色，不将品牌色小字直接用于所有文本。成功/警告/错误必须同时有文字或图标。Logo 采用紫色圆角方形与白色双交叉粒子轨道、中心点，可实现为 SVG；扩展图标提供 16/32/48/128 px，16 px 版本简化细线。Logo 是当前设计决定，不使用外部同名产品标志。

字体：Inter（本地打包或 system fallback），中文系统字体，日志/命令/路径使用 Geist Mono 或系统等宽。禁止依赖远程字体才能渲染。正文 13–14 px，说明 12 px，区域标题 11 px/medium，主标题 18–22 px，资源数值 22–26 px/tabular-nums。间距 4/8/12/16/24/32 px；控件圆角 6/8 px，卡片 10/12 px，边框 1 px，尽量无厚阴影、玻璃拟态或大渐变。交互过渡 100–150 ms，遵循 reduced-motion。

技术建议：React + TypeScript + Tailwind CSS（也可用等效 CSS tokens），Lucide SVG 图标。所有 UI 依赖随扩展打包，遵守 MV3 CSP，不动态执行远程脚本。页面缩放 200% 和键盘操作下仍可访问全部操作。

## 3. 信息架构

| 页面 | 入口 | 主要职责 |
|---|---|---|
| Popup | 浏览器工具栏图标 | 当前站点、Runtime 状态、资源、任务概览、管理入口 |
| Trust | Popup Connect/Manage 或扩展内部受控导航 | 首次授权及变更信任范围 |
| Dashboard | Popup Settings / Open dashboard | Applications、Processes、Settings |
| Setup | Host 未安装或版本错误 | 安装、检测、恢复、错误诊断 |
| Docs / Examples | 外部官方网页或本地文档 | SDK 接入与实际功能示例 |

本地 Runtime 不要求常规独立 GUI。授权页是扩展自己的可信页面，不能由网站自行绘制或传入授权说明文案。长表单与日志使用独立扩展标签页/窗口，不受 Popup 高度限制。

## 4. Popup（首要界面）

### 4.1 布局

360 px 宽度（建议 360–384 px），左右内边距 16 px，垂直间距 16 px；高度随内容，目标 460–560 px，超高纵向滚动。顶部固定 Logo、Positron、Runtime 版本和 Settings 图标；下方按顺序显示连接、当前网站、资源、任务与管理入口。

```text
┌──────────────────────────────────┐
│ [logo] Positron             [⚙] │
│        Runtime 0.1.0             │
├──────────────────────────────────┤
│ ● Runtime connected       [Stop] │
│ Local host · Windows x64         │
│                                  │
│ CURRENT WEBSITE                  │
│ ┌──────────────────────────────┐ │
│ │ [icon] Studio          [icon]│ │
│ │        studio.positron.dev   │ │
│ │ Full access granted   Manage │ │
│ └──────────────────────────────┘ │
│ LOCAL RESOURCES             Live │
│ ┌────────┐ ┌────────┐ ┌────────┐│
│ │ CPU    │ │ GPU    │ │ RAM    ││
│ │ 18%    │ │ 98%    │ │ 64%    ││
│ │ ━━     │ │ ━━━━━━ │ │ ━━━━   ││
│ └────────┘ └────────┘ └────────┘│
│ [activity] 3 active processes  › │
│            Python · Node · Bash │
│ [       Open dashboard ↗       ] │
│       Documentation · v0.1.0     │
└──────────────────────────────────┘
```

上面数值与域名仅是布局样例。Header Logo 32–36 px，当前站点图标 38 px，资源卡片三等分，进度条 4 px。状态圆点直径 8 px。当前网站必须取真实顶层 origin；长域名在卡片中允许截断但完整来源可查看，授权页不能省略关键域名/非默认端口。站点名称或 favicon 仅作为辅助信息，不能代替身份。

### 4.2 状态与操作

| 条件 | 显示 | 动作 |
|---|---|---|
| 探测中 | Checking runtime…，骨架/占位 | 取消或关闭 Popup |
| 正常连接 | Runtime connected、真实版本/平台 | Stop（明确语义见 §7） |
| Host 缺失 | Runtime not installed | Install / Setup，重试 |
| 断线 | Runtime disconnected | Reconnect / Start；任务状态 unknown 或 last seen |
| 版本不兼容 | Update required | 打开诊断/安装说明 |
| 站点未授权 | Not authorized | Connect → Trust |
| 已授权 | Full access granted / Limited access | Manage → Trust/Applications |
| 不支持页面 | Browser page / unavailable | 禁用连接并解释 |
| 资源不支持 | `—` + Unavailable | 不填 0%；提示原因 |
| 无任务 | No active processes | Open dashboard 可用 |

Popup 的 Stop 不等于静默杀掉所有工作。如果有任务，打开确认，提供 Disconnect only（保留持久任务）或 Stop managed tasks & runtime；默认不执行破坏性动作。如果 Runtime 无法确认任务状态，提示先查看任务或重试。关闭 Popup 本身永远不停止任务。

## 5. 授权页面（Trust）

可信扩展页面：上部为应用图标、`Connect <App>`、完整 origin，下方两个选择卡片、影响说明、确认/拒绝按钮。原型采用紫色选中边框、低饱和紫背景、左侧 Zap/Shield 图标、右侧选择指示；实际初始不预选 Full access。允许选择后才启用确认。

```text
             [App icon]
            Connect Studio
       https://studio.positron.dev
 This application requests local runtime access.

 ( ) Full access
     Run native programs, access files and hardware
     with your current OS user's permissions.

 ( ) Limited access
     Use only the selected supported capabilities.

 [ ] Remember this decision (可默认勾选，仍需显式选择模式)
 [与选中模式对应的说明]
 [             Allow access              ]
 [              Don't allow              ]
```

Full access 文案明确：该站点及其后续同源代码能够像当前用户运行本地程序、执行 Bash/PowerShell、读写可访问文件、调用 GPU 和网络；不会逐条要求确认。授权保持可见可撤销，但撤销不回收历史副作用。Limited access 只显示实际可执行限制，例如指定目录列表/读写；不支持的能力不得可选或显示已授权。拒绝后回到 Popup 或关闭页面，向网页返回 DENIED，站点不能强制连续弹窗。

授权流程：网页请求连接 → 扩展显示待授权状态 → 用户从工具栏打开可信页面 → 验证 origin/文档 → 用户选择并确认 → Runtime 保存授权并返回连接状态。授权完成前发生导航、来源变化、超时则要求重新核对。持久授权可在下一次打开相同来源时复用。拒绝、关闭、Esc 都不产生新权限。键盘焦点有可见边框，确认不可由网页触发。

## 6. Dashboard

独立扩展标签页；桌面最大内容宽度 1120 px，居中，边距 24 px；窄屏 640 px 以下改为单列。顶部 Logo、版本、Overview、连接状态。下面 CPU / GPU / Memory 三张资源卡；有多 GPU 时 GPU 卡显示聚合摘要及设备列表详情，不能将设备百分比无意义相加。默认三个 Tab：Applications、Processes、Settings。使用真实数据，保持样式与 Popup 一致。

### 6.1 Applications

行布局：应用图标（36 px）+ 名称与完整 origin + 授权状态 + Manage。详情显示授权模式、首次/最近授权时间、持久性、连接状态及相关任务；可选择变更信任、撤销或撤销并停止相关任务。

状态：Trusted (Full)、Limited、Not authorized、Revoking、Revoked、Unknown。撤销先阻止新 Runtime 调用，等待回执后更新；不把脱管进程标为已清除。不提供按任意站点名称猜测的授权管理；所有来源由 Runtime/扩展记录取得。

空状态：No authorized applications / Open a compatible website and connect from the extension. 不展示虚构默认应用。

### 6.2 Processes

桌面表格、窄屏卡片：

| Process | Application | PID | Status | CPU | GPU | Memory | Elapsed | Action |
|---|---|---|---|---|---|---|---|---|
| python train.py | Studio | 18420 | Running | 12% | 98% | 6.4 GB | 24m | Stop / Logs |

示例行仅解释布局。展示平台管理的实际任务及可归属的子进程；不假装能完整追踪所有脱管进程。进程详情包括命令、cwd、实际环境标识（不展示全部环境变量值/密钥）、stdout/stderr、退出码、任务 ID、启动时间和资源趋势。支持日志分页/虚拟化、跟随尾部、暂停显示、复制与下载日志；关闭日志不暂停进程。日志截断与遗漏显示明确提示。

任务操作：Stop 单任务、Stop all 管理任务、重连日志、清理已结束历史。停止须显示 Stopping，收到实际退出确认后才显示 Exited/Cancelled；无法确认时显示 Unknown/Detached，允许刷新或查看 OS 状态。Stop all 有确认及受影响任务数；无任务则隐藏或禁用。长任务默认可独立于浏览器继续。

### 6.3 Settings

| 设置 | 行为 |
|---|---|
| Local runtime | 连接、启动、重连、断开；显示版本/平台/主机信息 |
| Appearance | System / Light / Dark，持久保存 |
| Language | English / 简体中文，未提供翻译时回退英文 |
| Performance | Native / no runtime-imposed compute quota；状态说明，不放未实现的性能滑块 |
| Diagnostics | 复制版本、连接状态、错误码；预览后导出诊断，不默认上传 |
| Documentation | SDK 文档、示例、安装和卸载说明 |

不放置尚未实现的权限滑块、GPU 分配器、系统更新按钮、App Store 或自研浏览器配置。确需展示不可用功能时明确禁用并解释。

## 7. 交互契约与真实状态

| 操作 | 预期结果 |
|---|---|
| Close popup / tab | 关闭 UI、停止订阅；持久任务继续 |
| Disconnect | 断开此 UI 会话；不撤销信任、不停止持久任务 |
| Reconnect | 核对已有信任、恢复任务快照和事件；不重复执行命令 |
| Revoke | 阻止该 App 后续 Runtime 调用；不声称收回数据或脱管副作用 |
| Stop task | 发出实际终止请求，显示等待状态，退出回执后确认 |
| Stop managed tasks & runtime | 用户明确确认后停止受管理任务并关闭 Runtime；失败显示未停止项 |
| Refresh | 重新获取真实状态，不重建已运行任务 |

页面数据来源区分连接状态、授权状态、任务状态、监控状态，不用一个 `connected` 布尔值替代全部。通信中断时显示时间戳和 Unknown/stale，不以 0% 或 No active processes 伪装。所有破坏性操作等待回执，错误保留可用上下文。

资源监控：Popup 可见时建议 1 Hz，Dashboard 可见时 1 Hz（详情可按需更高但须实测）；无可见订阅停止采样或采用 Runtime 极低频策略。CPU 总量按逻辑核/采样窗口明确归一化；GPU 总量与各设备、显存明确区分；RAM 显示已用/总量。进程指标不可归属或不支持时显示 `—`。进程表虚拟化/分页，避免任务日志导致 UI 卡顿；监控不得显著降低计算性能。

## 8. Setup / 开发者网页

Setup 依次展示 Extension、Runtime、Connection 状态，主操作始终唯一（Install/Retry/Open settings）。提供可验证的安装包或本地构建路径、扩展侧载方法、所需 OS/架构、安装/卸载说明。错误包括 Host missing、Permission denied、Protocol mismatch、Runtime unreachable、Unsupported OS。站点 SDK 只获得必要的连接错误，详细诊断留在可信 UI。

Docs 提供快速开始、API、权限语义、故障恢复、实际示例与基准报告。Terminal/Workspace 示例含真实文件树、编辑/文件操作、PTY、工作目录、任务输出；Data Lab 含大文件选择、原生数据处理和结果表格；Compute/Agent 含真实执行、可配置模型接口、训练状态/日志、取消及恢复。示例 UI 可以使用相同 tokens，但不强制第三方软件跟随设计。模型或 GPU 未配置明确提示，不生成假输出。

## 9. 验收清单

- D01：360 px Popup 无横向溢出，长域名/版本/进程名处理合理；管理中心桌面及窄屏布局可用。
- D02：明暗/System 切换实时生效并跨会话保存，颜色与字体遵循 tokens；200% 缩放、键盘焦点、读屏标签和 reduced-motion 有效。
- D03：所有界面读写真实 Runtime；未连接、安装缺失、无授权、空任务、运行、停止中、失败、未知、版本不兼容状态可复现。
- D04：授权明确来源和 Full access 后果；无预选完全信任、无网页伪造确认；拒绝后不会自动重弹。
- D05：授权撤销与停止任务独立可测；刷新或关闭浏览器后持久任务仍可重新接管。
- D06：资源采样真实、断线显示 stale/unknown，多个 GPU 正确区分；页面隐藏不持续高频轮询。
- D07：所有按钮有功能与失败反馈，无静态模拟进程、无不可达菜单、无未声明 placeholder。示例域名/资源数值仅存在于明确标记的测试 fixture。
- D08：提供可重复的截图/自动化 UI 测试（Popup 深浅、Trust、Applications、Processes、Settings、Setup），验证键盘、长文本、慢响应和断线。

本规范不增加应用启动器、自研浏览器、商店或额外本机 GUI 的交付需求。与 PRD 冲突时以 PRD 的能力、性能及信任边界为准，具体界面按本文实现。

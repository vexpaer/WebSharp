# Web# Future Architecture — Native Browser & Zero-Copy 3A GPU Runtime

> **定位**：本文档承接 [ARCHITECTURE.md](ARCHITECTURE.md) 第 1 章的物理边界声明，系统设计下一代 **Web# Native Browser（`websharp-browser`）** 的浏览器与图形渲染架构，目标是在保留 Web「**点开即玩、关掉即净、跨站强隔离**」体验的前提下，彻底突破普通浏览器在 GPU、大资产流式 I/O 与输入延迟上的物理天花板，让真正的 3A 级游戏与重型专业图形应用直接运行在浏览器标签页中。

---

## 1. 为什么普通浏览器跑不动真正的 3A 大作？

在标准 Chromium / Firefox / Safari 架构下，网页应用面临四堵不可通过 JS/WASM 优化绕过的物理墙：

| 物理墙 | 普通浏览器的现状与限制 | 对 3A 大作 / 重型渲染的直接影响 |
| --- | --- | --- |
| **1. GPU API 与跨进程 IPC 墙** | WebGL / WebGPU 必须经由 Mojo IPC 跨越浏览器 GPU 进程边界，受限于 WGSL 校验子集与抽象层（ANGLE / Dawn） | 缺失原生硬件光追（DXR / `VK_KHR_ray_tracing`）、Mesh Shaders、无绑定描述符（Bindless）、DLSS / FSR / XeSS / Frame Generation、NVIDIA Reflex，且显存配额受限。 |
| **2. 合成器拷贝与显示延迟墙** | 网页帧必须先渲染到离屏共享纹理，再进入浏览器 Viz 合成器与 OS 桌面窗口管理器（DWM / Quartz / Wayland）做多重合成 | 强制额外 1–3 帧合成延迟，无法启用硬件 **Independent / Direct Flip**、VRR（G-Sync / FreeSync）与原生全屏 HDR10。 |
| **3. 超大资产流式 I/O 墙** | 浏览器存储（IndexedDB / OPFS / Cache API）面向中小文件，无内核级异步直通 DMA | 无法像 DirectStorage / `io_uring` + `mmap` 那样流式加载 50–150 GB 的虚拟纹理（Nanite / MegaTexture）与开放世界地形分块。 |
| **4. 输入与窗口控制墙** | 浏览器强制劫持 `Ctrl+W`、`Alt+F4`、`F11`、`F12`，Pointer Lock 随时因系统事件退出，缺少原始 HID 通道 | 误触快捷键直接关闭游戏标签页；高回报率鼠标（1000–8000 Hz）丢包抖动；无法使用手柄自适应扳机与精细震动。 |

---

## 2. Web# Native Browser 总体四层架构

浏览器阶段**绝不另起一套分裂协议**，而是将 Web# Rust 微内核原生内嵌进浏览器进程模型，并在冻结的 Protocol v2 契约上以 **Additive-Only 能力位（Capabilities）** 增量扩展 `surface.*`、`chunked_artifact` 与 `game_input` 能力。

```text
┌────────────────────────────────────────────────────────────────────────────┐
│ Layer 1 · Web Tab / UI 层 (Blink + V8 — HTML / CSS / React / WebAudio)     │
│   · 负责游戏大厅、启动器、HUD、背包、地图、聊天、商城与模组工坊 UI           │
│   · 声明原生图形宿主元素 <websharp-surface> 与能力特征检测 session.has(...) │
├─────────────────────────────────────┬──────────────────────────────────────┤
│ Layer 2 · 浏览器原生合成器 (Viz+)    │ Layer 3 · 内嵌 Web# 微内核 (Rust)    │
│   · 窗口/叠加态: 零拷贝显存句柄合成  │   · 统一 PathRef + 权限/身份引擎      │
│   · 全屏独占态: Bypass → Direct Flip│   · 分块内容寻址存储 (Chunked CAS)   │
│   · 系统级不可伪造逃生键安全浮层     │   · 着色器管线缓存 (root: "cache")   │
├─────────────────────────────────────┴──────────────────────────────────────┤
│ Layer 4 · OS 沙箱化原生渲染/引擎进程 (AppContainer / Landlock / AppSandbox) │
│   · 直连真实硬件 D3D12 / Vulkan / Metal Device 与 SwapChain                 │
│   · 只读挂载 artifact:<sha256> 资产块 + 隔离存档 root: "app"                │
│   · 可选直通 DirectStorage / Raw Input / HID / Audio Exclusive             │
└────────────────────────────────────────────────────────────────────────────┘
```

### 内核选型策略
- **短期与中期务实落地**：基于 **Chromium Content API（轻定制层 / 补丁集）** 承载 HTML/CSS/V8 与标准 Web 生态，不重复造排版与 JS 引擎轮子，把全部工程投入集中在：
  1. 原生零拷贝 `<websharp-surface>` 合成层；
  2. 内嵌 Rust Web# Supervisor 与去中心化块级资产引擎；
  3. 硬件级全屏直出（Direct Flip）与 Game Input 通道。

---

## 3. 核心突破设计

### 3.1 原生零拷贝渲染表面：`surface` 原语与 `<websharp-surface>`

扩展阶段（标准 Chrome/Edge）通过独立原生窗口（`window: "native"`）承接重型图形进程；浏览器阶段通过 `session.has("surface.zerocopy")` 解锁原生嵌入式零拷贝表面：

```ts
if (session.has("surface.zerocopy")) {
  const surface = await session.surface.create({
    element: document.querySelector("#game-surface")!,
    backend: "auto", // "d3d12" | "vulkan" | "metal"
    hdr: true,
    vrr: true,
    lowLatency: true,
  });

  const game = await session.proc.start({
    executable: engineBinaryRef, // PathRef("artifact:<sha256>")
    args: ["--surface-token", surface.token],
    lifetime: "session",
  });
}
```

#### 三大桌面平台的零拷贝合成路径

| 操作系统 | 引擎渲染后端 | 窗口 / HUD 叠加模式（零 CPU 拷贝） | 独占 / 无边框全屏模式（零合成器延迟） |
| --- | --- | --- | --- |
| **Windows** | DirectX 12 / Vulkan | `ID3D12Device::CreateSharedHandle` + **DirectComposition** (`IDCompositionVisual` / `CreateSurfaceFromHandle`) 直接挂入浏览器视觉树 | 检测到 `<websharp-surface>` 铺满屏幕且无透明 HTML 遮挡时，自动切换 **DXGI Flip Model + Hardware Independent Flip**，支持 G-Sync / FreeSync、HDR10 与 NVIDIA Reflex |
| **macOS** | Metal | `IOSurface` + `CALayerHost` / `CAMetalLayer` 跨进程零拷贝嵌入 | 全屏下自动启用 **Direct-to-Display (`CAMetalLayer` direct presentation)** 与 ProMotion VRR |
| **Linux** | Vulkan | **DMA-BUF** (`VK_EXT_external_memory_dma_buf`) + **Wayland Subsurface** 零拷贝合成 | Wayland **Direct Scanout** + `tearing-control-v1` / VRR 协议直出显示器 |

**架构收益**：
- **HTML HUD 零阻力叠加**：游戏开发团队无需再在 C++ 里痛苦维护两套 UI（如 Scaleform / Slate UI），直接用 React / CSS 写菜单、排行榜、聊天和 HUD，透明叠在原生 3D 画面上；进入战斗隐去 HUD 时自动切入硬件直出全屏。
- **不绑定特定引擎**：Unreal Engine 5、Unity、Godot、Bevy、自研 C++/Rust 引擎、甚至兼容层（DXVK / Proton 风格运行时）都能直接对接同一个 `surface.token` 协议。

---

### 3.2 面向新一代纯 Web / WASM 3A 的并行通道

除原生引擎进程外，Web# Browser 也为纯 Web 3A 提供**增强型原生 WebGPU 扩展**：
- 解禁硬件特性位（在用户授予 `gpu.native` 能力后）：`bindless_resources`、`ray_query`、`mesh_shader`、`shader_f16`、`subgroup_operations`、`timestamp_query`。
- 支持 **WebAssembly Memory64（> 4 GiB 寻址）** + 零拷贝 `SharedArrayBuffer` 工作线程池。
- 提供 `artifact` 只读文件映射到 GPU 上传缓冲（`queue.writeBufferFromPathRef`），彻底避免把 GB 级纹理经 JS `ArrayBuffer` 来回拷贝。

---

### 3.3 100 GB 级资产流式加载：分块内容寻址存储（Chunked CAS）+ 着色器缓存

现有 `artifact.ensure({ url, sha256 })` 适合几十 MB 到数 GB 的整包；面向 3A 大作，在协议中增量扩展 **Manifest + 分块内容寻址（Chunked CAS）**：

1. **按场景块按需流式下载**：
   - 游戏发布一个极小的签名清单（`manifest.json`，记录 4 MiB / 16 MiB 分块的 SHA-256 树与 CDN / P2P 镜像列表）。
   - 玩家点击链接后 **10–30 秒即可进入主菜单与新手村**（仅下载首屏必需块），其余大世界资产在后台按优先级流式预取。
2. **内核级只读挂载与 DirectStorage 直通**：
   - Rust 微内核将已校验块暴露为沙箱内只读块设备 / 虚拟文件系统（Windows ProjFS / 只读 mmap，Linux FUSE/dm-verity，macOS FileProvider/mmap），供引擎直接通过 **DirectStorage / `io_uring`** 将压缩纹理（BC7 / ASTC / GDeflate）直接 DMA 送入显存解压。
3. **跨站去重与增量热更**：
   - 公共资产（例如同一版本的 Unreal Runtime、常用物理/音频库、通用材质包）全机只存一份只读副本；版本更新只需下载变更的几个块，告别动辄重下 80 GB。
4. **零卡顿着色器缓存**：
   - 利用 `root: "cache"` 按 `GPU Vendor + Driver Version + Artifact Hash` 隔离存放预编译 PSO / Pipeline Cache，支持随 Manifest 分发预热缓存，彻底消除首次进图着色器编译掉帧。

---

### 3.4 浏览器级 Game Input 与窗口接管

进入 `<websharp-surface>` 全屏且获得用户授权后，启用 **Game Mode Input**：
- **Raw Input 零延迟直通**：鼠标原始位移（支持 1000–8000 Hz）、键盘原始扫描码（Scancode）、XInput / DualSense / Switch Pro 手柄与自适应扳机数据通过共享环形缓冲（Shared Ring Buffer）直接交付给沙箱内引擎进程，绕过 DOM 事件队列与 GC 停顿。
- **快捷键全面放行 + 硬件级安全逃生键**：
  - 放行 `Ctrl+W`、`Ctrl+T`、`Ctrl+R`、`Alt+Tab`（可选）、`F1`–`F12`、`Esc` 给游戏逻辑；
  - 仅在浏览器内核层保留唯一不可被网页/游戏拦截的逃生组合（如 **长按 `Esc` 1.5 秒** 或 `Win/Cmd + Shift + Esc`），进入全屏瞬间用系统级不可伪造浮层提示退出方式，杜绝钓鱼全屏锁死。

---

### 3.5 安全模型与反作弊边界（保持诚实）

| 安全维度 | Web# Native Browser 的保证 |
| --- | --- |
| **默认 OS 内核沙箱** | 3A 引擎虽然直通 GPU 与只读资产块，但进程仍强制关在 **AppContainer / Landlock / App Sandbox** 内：零宿主机文档访问、零浏览器 Cookie、零注册表/自启动写入。 |
| **一键彻底卸载** | 关掉标签页即终止进程；在管理中心清理站点数据即可 100% 回收 `root: "app"` 存档、`root: "cache"` 着色器缓存与未被引用的 `artifact` 块，永无桌面残留垃圾。 |
| **内核反作弊边界声明** | Web# 架构**永远不会**允许网页安装 Ring-0 内核反作弊驱动。竞技类 3A 应采用服务端权威校验 + OS 沙箱进程完整性证明（Attestation）路线；若某商业游戏强制依赖 Ring-0 驱动，应保持桌面原生客户端分发。 |

---

## 4. 三仓库开源演进路线图

随着能力边界清晰，Web# 生态自然形成三个职责单一、发版解耦的仓库：

1. **`vexpaer/WebSharp`（核心底座）**：Rust Runtime 微内核 + 5 浏览器扩展 + `@positron/sdk` + 冻结 Protocol v2 契约与 Conformance CI + 开发者指南与 AI Skill。
2. **`vexpaer/websharp-studio`（官方单 HTML 应用套件）**：Agent、Code、Illustrator、Prompt Notebook、Video、Word、Slides 与 Permission Quest 权限试炼小游戏，消费公开 SDK 并独立高频迭代。
3. **`vexpaer/websharp-browser`（未来原生浏览器）**：基于 Chromium Content 轻定制层，直接内置 Web# 微内核并分阶段交付以下里程碑：
   - **M0 · 内置 Runtime 零安装体验**：浏览器内置 Web# Supervisor 与信任 UI，免装扩展、免装独立宿主即可直接运行所有 Web# Studio 与第三方 HTML 应用。
   - **M1 · `<websharp-surface>` 零拷贝合成（Windows D3D12 / DirectComposition 优先）**：实现原生 3D 进程零拷贝嵌入标签页 + HTML HUD 透明叠加。
   - **M2 · 全屏 Direct Flip + Game Mode Raw Input**：补齐 VRR、HDR10、低延迟直出与安全逃生键。
   - **M3 · Chunked CAS 流式资产 + macOS Metal / Linux Vulkan DMA-BUF**：验证数十 GB 级开源 3D 场景与商业引擎 Demo 在浏览器标签页内秒级冷启动与原生帧率运行。

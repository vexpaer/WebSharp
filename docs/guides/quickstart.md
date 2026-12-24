# Web# 开发者快速上手（Quickstart）

使用 Web#（SDK 包 `@websharp/sdk`），你可以把普通网页或单个离线 `.html` 文件升级为拥有本机文件、随机读写句柄、进程/终端、受控网络与去中心化制品缓存的桌面级应用，同时保留浏览器零安装与 OS 内核沙箱保护。

---

## 1. 核心理念：渐进增强，而非绑架运行环境

好的 Web# 应用应当遵守两条基本原则：
1. **无插件时优雅降级**：先在纯浏览器里跑通核心体验（Canvas / IndexedDB / File API / 下载），再用 `probe()` 或 `autoConnect()` 检测 Web# 运行时，有插件时自动解锁本机目录、原生 CLI、大文件随机读写与回环网络。
2. **零侵入自动被扩展识别**：引入 `@websharp/sdk` 后，SDK 会自动向本地扩展发送无副作用的被动信号；如果你采用了**懒加载 SDK**（点击按钮才加载），也可以可选地在 `<head>` 放一行静态提示，让浏览器工具栏图标一打开页面即点亮：

```html
<meta name="websharp" content="runtime" />
```

> 不写这行 `<meta>` 也完全不影响运行，只是在调用 `probe()` / `connect()` 或加载 SDK 时再点亮。

---

## 2. 探测与连接（`probe` / `autoConnect` / `connect`）

```ts
import { probe, autoConnect, connect, WebSharpError } from "@websharp/sdk";

// 1) 毫秒级只读探测（绝不触发授权弹窗、绝不拉起业务进程）
const p = await probe();
console.log(p.available, p.sandboxMode, p.capabilities);

// 2) 推荐：跟随权限变更、断线重连和 bfcache 恢复自动维护会话
const stop = autoConnect(async (rt, mode) => {
  if (!rt) {
    console.log("已断开或未安装 Web#，处于纯浏览器模式");
    return;
  }
  const info = await rt.info();
  console.log("已连接:", mode, info.sandboxMode, info.platform);

  // 监听用户撤销权限或断开
  rt.on("revoked", () => console.log("权限已撤销，切回纯浏览器模式"));
});

// 3) 或者在用户点击按钮时手动连接
async function connectManually() {
  const rt = await connect();
  return rt;
}
```

---

## 3. 五大正交原语速查

### 3.1 统一路径引用 `PathRef`

**永远不要硬编码 `C:\Users\...` 宿主机路径**（默认 OS 沙箱会拒绝越界绝对路径）。优先使用可移植的 `PathRef`：

| `root` | 用途 | 是否需要用户选区 |
| --- | --- | --- |
| `"app"` | 本应用隔离持久化目录（存档、配置、数据库） | 否（自动隔离） |
| `"cache"` | 可回收缓存目录（LRU） | 否（自动隔离） |
| `"selection:<id>"` | 用户通过 `fs.select()` 显式选中的文件或目录 | 是（系统选框，最小范围） |
| `"artifact:<sha256>"` | 通过 `artifact.ensure()` 下载并校验的只读工具/资源包 | 首次按域名授权 |
| `"host"` | 宿主机绝对路径 | 仅用户手动开启「无沙箱模式」后可用 |

### 3.2 文件与随机读写（`fs`）

```ts
// 1) 读写应用私有目录（无需弹窗，跨平台安全）
const saveRef = { root: "app" as const, path: "state/save.json" };
const writer = await rt.fs.write(saveRef, { mode: "replace" });
await new Blob([JSON.stringify({ score: 100 })]).stream().pipeTo(writer);
const text = await new Response(await rt.fs.read(saveRef)).text();

// 2) 在按钮点击事件内请求用户选择本地目录（User Gesture 必须）
const dir = await rt.fs.select({ kind: "directory", access: "readwrite" });
const entry = rt.fs.child(dir.ref, "notes.md"); // 始终用 child() 拼接子路径
const { items } = await rt.fs.list(dir);

// 3) 4 步大文件随机读写句柄（适合 SQLite / 工程包 / 大二进制）
const fh = await rt.fs.open(entry, { mode: "readwrite" });
try {
  await fh.writeAt(0, "Hello Web#\n");
  const { bytes } = await fh.readAt(0, 64);
  console.log(new TextDecoder().decode(bytes));
} finally {
  await fh.close();
}
```

### 3.3 统一进程、终端与常驻服务（`proc`）

```ts
const proc = await rt.proc.start({
  executable: "python3", // 或使用 PathRef("artifact:<sha256>")
  args: ["-u", "-c", "print('hello from local runtime')"],
  io: "pipes",           // 可执行程序用 pipes，帧服务用 framed
  lifetime: "session",   // 关闭标签页自动清理；跨页后台需 "persistent"
  singletonKey: "my-worker-v1", // 可选：当前会话内用相同启动参数复用活动进程
});

const decoder = new TextDecoder();
for await (const ev of proc.output({ follow: true })) {
  console.log(ev.channel, decoder.decode(ev.bytes, { stream: true }));
}
const finalInfo = await proc.wait();
console.log("exit:", finalInfo.exitCode);
```

### 3.4 受控流式网络（`network`）

用于绕过浏览器 CORS 访问本机回环服务（如 `http://127.0.0.1:11434`）或受控 HTTPS 接口（严禁携带浏览器 Cookie）：

```ts
const res = await rt.network.fetch("http://127.0.0.1:11434/api/tags", {
  method: "GET",
  redirect: "error",
});
const data = await res.json();
```

### 3.5 去中心化制品缓存（`artifact`）

```ts
if (rt.has("artifact.ensure")) {
  const pkg = await rt.artifact.ensure({
    url: "https://example.com/releases/tool-win-x64.zip",
    sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    format: "zip",
  });
  // pkg.ref 即 { root: "artifact:<sha256>", path: "" }，只读且可直接在沙箱中执行
  const exe = rt.fs.child(pkg.ref, "tool.exe");
}
```

---

## 4. 标准错误处理模板

```ts
function explainError(e: unknown): string {
  if (e instanceof WebSharpError) {
    switch (e.code) {
      case "NOT_CONNECTED":
      case "HOST_MISSING":
        return "本机 Web# 运行时未连接，请先启动 Web# 或检查扩展状态。";
      case "USER_GESTURE_REQUIRED":
      case "INACTIVE_TAB":
        return "请在当前标签页通过点击按钮触发此操作。";
      case "DENIED":
        return "权限已被拒绝，可在 Web# 扩展中重新调整。";
      case "SANDBOX_RESTRICTED":
        return "默认 OS 沙箱已阻止访问宿主机绝对路径；请改用 PathRef 或由用户在管理中心手动切换无沙箱。";
      case "CANCELLED":
        return ""; // 用户主动取消，通常静默处理
      case "SESSION_EXPIRED":
      case "REVOKED":
        return "当前会话已失效，请重新连接。";
    }
  }
  return e instanceof Error ? e.message : String(e);
}
```

下一步：
- 如果你是从 Electron / Tauri / Python 桌面端迁移，继续看 [迁移指南](migration.md)；
- 如果你想打成可双击运行的单 HTML 并签名发布，继续看 [单文件打包与签名发布](packaging-and-signing.md)；
- 也可以直接复制最小模板 [examples/minimal-single-html](../../examples/minimal-single-html/README.md) 开工。

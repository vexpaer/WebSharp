# Web# 最小单文件 HTML 模板（Minimal Single-HTML Starter）

这是一个零框架依赖、可直接复制开工的 **Web# 单文件 HTML 应用模板**，完整演示：
- **渐进增强**：在没有安装 Web# 的普通浏览器中自动使用 `localStorage` 与文件下载；连接 Web# 后自动解锁本机能力。
- **零侵入自动识别**：引入 `@positron/sdk` 自动被 Web# 扩展识别，同时在 `<head>` 附带可选 `<meta name="websharp" content="v2">`。
- **标准 `PathRef` 用法**：私密草稿存于 `{ root: "app", path: "note.txt" }`（无需弹窗），打开/导出用户文件夹使用 `rt.fs.select()` + `rt.fs.child()`。
- **单文件构建**：`node build.mjs` 输出零 CDN、可双击直接打开的 `dist/app.html`。

## 构建方式

在仓库根目录（已执行 `pnpm install`）运行：

```bash
node examples/minimal-single-html/build.mjs
```

或在独立拷贝的目录中安装 `vite` 并设置 `@positron/sdk` 路径后运行：

```bash
pnpm build
```

生成的 `dist/app.html` 可直接双击打开，或部署到任意 HTTPS 静态托管服务。如需保留版本升级后的用户授权与 `root: "app"` 目录，可用 Web# CLI 进行 Ed25519 签名：

```bash
positron sign dist/app.html --key dev.key --app-id com.example.minimal
```

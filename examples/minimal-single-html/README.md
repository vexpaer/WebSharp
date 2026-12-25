# Web# 最小单文件 HTML 模板（Minimal Single-HTML Starter）

这是一个零框架依赖、可直接复制开工的 **Web# 单文件 HTML 应用模板**，完整演示：
- **渐进增强**：在没有安装 Web# 的普通浏览器中自动使用 `localStorage` 与文件下载；连接 Web# 后自动解锁本机能力。
- **零侵入自动识别**：引入 `@websharp/sdk` 自动被 Web# 扩展识别，同时在 `<head>` 附带可选 `<meta name="websharp" content="runtime">`。
- **标准 `PathRef` 用法**：私密草稿存于 `{ root: "app", path: "note.txt" }`（首次存取时向用户申请专属沙箱工作目录），打开/导出用户文件夹通过 `rt.fs.select()` 直接调起系统目录选择器并自动获得选定目录的沙箱管理权。
- **单文件构建**：`node build.mjs` 输出零 CDN、可双击直接打开的 `dist/app.html`。

## 构建方式

在仓库根目录（已执行 `pnpm install`）运行：

```bash
node examples/minimal-single-html/build.mjs
```

或在独立拷贝的目录中安装 `vite` 并设置 `@websharp/sdk` 路径后运行：

```bash
pnpm build
```

生成的 `dist/app.html` 可直接双击打开，也可以部署到 HTTPS 网站。默认情况下，本地文件按内容识别。只有希望跨版本保留本地授权和 `root: "app"` 数据时才需[配置签名](../../docs/guides/packaging-and-signing.md)。首次生成私钥后请妥善保存，后续版本只需重复签名和验证。

```bash
websharp keygen --out dev.key
websharp sign dist/app.html --key dev.key --app com.example.minimal
websharp verify dist/app.html
```

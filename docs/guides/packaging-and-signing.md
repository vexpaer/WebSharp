# 单文件 HTML 打包与 Ed25519 签名发布指南

Web# 的独特优势之一，是允许你把整个桌面级应用打包成**单个离线 `.html` 文件**（无 CDN 依赖、双击即可在浏览器打开），也可以部署到你控制的 HTTPS 静态托管站点。

---

## 1. 单文件 HTML 打包规范

一个高质量的 Web# 单文件 HTML 应当满足：
1. **零外部 CDN 依赖**：所有 JS、CSS 和图标均内联到 HTML 中，既能离线运行，也能在 Web# 本地文件审计中显示为纯净本地应用（无未带 SRI 的远程脚本警告）。
2. **正确转义 `</script>`**：将打包后的 JS 内联到 `<script>...</script>` 前，必须执行 `.replace(/<\/script/gi, "<\\/script")`。
3. **内联 SVG Favicon 与可选静态声明**：
   ```html
   <meta name="websharp" content="v2" />
   <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,..." />
   ```
4. **使用最小单文件模板**：参考 [examples/minimal-single-html](../../examples/minimal-single-html/README.md)，通过 Vite `lib` 模式输出 IIFE JS + CSS，再由 20 行 `build.mjs` 合并成单个 `dist/app.html`。

---

## 2. 本地 HTML 双模式身份与 Ed25519 签名

当用户双击本地 `file:///.../app.html` 打开应用时，Web# Rust Supervisor 会**直接读取磁盘字节做身份校验**（绝不信任网页自报）：

| 模式 | 授权主键 | 升级/移动文件行为 | 适用场景 |
| --- | --- | --- | --- |
| **无签名模式（默认）** | 文件路径 + SHA-256 | 移动文件且哈希不变可平滑迁移；**只要更新版本改了 1 字节，出于安全会阻断静默继承并重新弹窗确认**。 | 个人自用脚本、临时工具、原型开发 |
| **Ed25519 签名模式（推荐发布）** | `signed:<pub_fingerprint>:<appId>` | 同一开发者私钥签发的新版本、或用户把 HTML 移动到新目录，**均自动保留授权与 `root: "app"` 私有数据目录**；任何第三方篡改 1 字节即验签失败！ | 对外发布的正式单文件应用 |

### 如何为你的单文件 HTML 签名

使用 Web# 运行时内置 CLI（`positron`）：

```bash
# 1. 生成开发者 Ed25519 密钥对（私钥务必离线妥善保管，切勿提交到 Git）
positron keygen --out dev.key

# 2. 为打包好的单文件 HTML 附加单行尾注签名（不破坏浏览器双击打开）
positron sign dist/my-app.html --key dev.key --app-id com.example.myapp

# 3. 校验签名完整性
positron verify dist/my-app.html
```

签名后文件末尾会追加一行标准 HTML 注释（签名覆盖该尾注之前的全部字节）：

```html
<!-- positron-sig:v1 app=com.example.myapp pub=<base64_ed25519_pub> sig=<base64_ed25519_sig> -->
```

> **注意**：不要在签名之后再对 HTML 做格式化、换行转换（LF ↔ CRLF）或压缩，否则会导致字节变化而验签失败。

---

## 3. HTTPS 静态托管部署注意事项

如果你希望用户通过网址直接访问应用（如 GitHub Pages、Cloudflare Pages、自建 Nginx）：
1. **必须使用受信任证书的 HTTPS**（普通 HTTP 不会被扩展注入桥接脚本）。
2. **隔离不同应用的 Origin**：Web# 授权按 Origin 生效，高权限工具与普通静态页面请使用独立子域名（如 `agent.example.com` vs `docs.example.com`）。
3. **配置 CSP 允许本机回环数据通道**：如果你的站点启用了严格的 `Content-Security-Policy`，需要在 `connect-src` 中允许 `ws://127.0.0.1:*`（仅用于 PB2 本机多路复用二进制流通道）。
4. **避免引入不可控第三方脚本**：同源脚本共享当前站点的 Web# 权限，任何外部脚本必须锁定子资源完整性（SRI）或直接打包内联。

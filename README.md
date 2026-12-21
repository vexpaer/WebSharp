# Positron

Windows x64 开发预览版 0.2.0。MV3 扩展为经过授权的本地 HTML 文档和 HTTPS 来源提供本机进程、交互终端、文件流和自定义后端。项目处于开发验证阶段，尚未达到 PRD 发布标准。安装包未签名。

**只对自己控制并审查过的网页授予 Full。** 同源后续代码、第三方脚本或 XSS 都可直接以当前 Windows 用户权限执行程序、读写文件和联网。撤权不会撤销已产生的副作用。基础权限默认按操作询问。不要将 Full 授给公共演示站、公共托管域名或共享开发服务器。

## Windows 安装向导

双击 <code>release/Positron-Setup.exe</code>，选择一个或多个浏览器。程序将运行时和扩展解压到当前用户的 <code>%LOCALAPPDATA%\Positron</code>，登记 Native Messaging，启动服务并检查握手。再次运行可以追加浏览器，未勾选的已有配置会保留。安装器在当前用户 Windows 启动项登记 Positron Supervisor。登录时自动运行，浏览器连接时若未启动会尝试恢复。卸载会移除该启动项。

| 浏览器 | 加载方式 |
| --- | --- |
| Edge | 在 <code>edge://extensions</code> 开启开发人员模式并加载向导指定的目录 |
| Opera | 在 <code>opera://extensions</code> 开启开发者模式并加载指定目录 |
| Chrome | 在 <code>chrome://extensions</code> 开启开发者模式并加载指定目录 |
| Firefox 140+ | 当前缺少 Mozilla 签名。正式安装需同一构建的已签名 XPI，在 <code>about:addons</code> 选择从文件安装 |

Chrome 和 Opera 共用 Chrome Native Messaging 注册位置，向导为各浏览器生成独立扩展 ID。Edge 独立登记。Firefox 的已签名文件可放在 EXE 旁命名为 <code>Positron-Firefox.xpi</code>，也可以在向导中选择。打包前放入 release 目录会自动嵌入。向导比对内容，由 Firefox 验证签名。不要将未签名的 ZIP 改名安装。

## 自动连接与授权

升级前请结束正在运行的任务，关闭使用旧版扩展的网页和管理中心。用安装器更新，保留原浏览器配置和扩展 ID，在扩展管理页点「重新加载」。若浏览器提示新增站点权限，需要确认启用。将站点访问设为「在所有网站上」或允许指定站点，保持「仅在单击时」会阻止自动连接。访问本地页面还需开启「允许访问文件 URL」。

扩展在 HTTPS 和本地 HTML 顶层页面准备通信。只有使用 Positron 的网页实际请求连接时才会询问。扩展不在隐私窗口、嵌套页面和普通 HTTP 页面工作。浏览器内置页和受保护的域名也可能无法使用。

| 操作 | 效果 |
| --- | --- |
| 首次允许 | 后续自动以基础模式连接。按浏览器配置分别保存，HTTPS 按来源，本地按文件路径。 |
| 仅本次 | 只用一次。批准启动任务也允许当前会话控制该任务并读取输出。 |
| 始终 / 拒绝 | 持久记住此操作和相同参数。换命令、路径或写入模式将重新询问。拒绝首次连接则阻止整个来源。 |
| 扩展 → 管理中心 → 应用 | 查看、重置规则，切换基础权限、完全访问或拒绝。撤销会移除已有权限并断开连接。 |
| 设置 → 网页权限 | 输入可信 URL 后可手动启用完全访问。该模式跳过具体调用询问。 |

工具栏图标绿点表示正常，紫点表示正在使用额外权限、刚完成调用或仍有活动任务，红点表示服务异常。浏览器可在空闲时挂起扩展后台，网页请求和定期检查会唤醒它。网页第一次允许后不需要手动点击 Connect。

## 直接打开本地 HTML

1. 安装或更新 0.2.0 的运行时、扩展和网页。已加载的扩展在管理页点一次「重新加载」。
2. 在浏览器的 Positron 扩展详情中开启「允许访问文件网址」。解压 Positron-Studio.zip，双击任意 HTML。
3. 在扩展弹窗核对完整文件路径后允许。刷新或重启后会自动连接。

仅允许顶层本地盘符路径的 .html / .htm 文件。不会授予整个目录或所有 file: 页面本机权限。若原文件被替换，新内容将继承同路径授权。Full 允许当前文档的全部脚本操作本机，包括网页引入的远程脚本。请只授权你信任的文件。连接模型仍受服务端 CORS 限制。

## 从 Windows ZIP 手动安装 Chrome 版

1. 将整个 ZIP 解压到固定目录。在 Chrome 打开 `chrome://extensions`，启用开发者模式，选择“加载已解压的扩展程序”，选择包内 `extension` 目录，复制扩展 ID。
2. 在解压目录用普通用户 PowerShell 运行以下命令。安装脚本创建用户专属目录与 Chrome 的 HKCU Native Messaging 登记，启动独立 Supervisor。无需安装 Node 或 Rust。扩展路径改变导致 ID 改变时需重新登记。

```powershell
.\Install.ps1 -ExtensionId '替换为扩展ID'
& "$env:LOCALAPPDATA\Positron\bin\positron.exe" doctor --json
```

3. 安装完成后服务会随当前用户登录启动。
4. 将包内 `examples` 目录作为静态文件放到你控制的独立 HTTPS 测试站点，使用浏览器正常信任的证书。站点 CSP 需允许连接本机随机端口 `ws://127.0.0.1:*`。若浏览器要求本地网络访问权限，需正常授权。不要关闭 TLS 或浏览器安全功能。
5. 打开示例页，核对首次连接弹窗的地址。可在扩展管理中心撤权、查看或停止任务。
6. 卸载时先关闭网页会话并处理任务，再运行 `& "$env:LOCALAPPDATA\Positron\Uninstall.ps1"` 并在 Chrome 移除扩展。卸载会清除授权、历史和平台日志。未知状态的外部进程需自行核查。没有运行过的安装器和卸载器需先在隔离环境验证。

## 官方应用示例

[Code、Agent、剪辑、文稿和演示使用说明](docs/studio.md)。运行 `pnpm build:web` 生成五个可独立打开的 HTML 文件和 `release/Positron-Studio.zip`。本地 HTML 和受信 HTTPS 站点均可连接。Windows 包的 examples 目录也包含这些页面。

## 基础 SDK 示例

- `terminal-workspace.html` 选择目录、分页浏览、编辑不超过 1 MiB 的 UTF-8 文件，使用 xterm.js 连接 ConPTY。
- `data-lab.html` 将后端路径设为安装目录 bin 下的 positron-backend.exe 完整路径。读取 64 KiB 分页预览，对简单数字 CSV 的行数、总和和均值做原生聚合。未支持引号、转义或嵌套换行。
- `compute-agent.html` 可指定 Python、工作目录和 JSON 参数列表。模型请求为可选的 HTTPS POST，仅发送输入的 prompt，不自动执行返回文本。Restore last job 使用当前来源保存在 localStorage 的任务 ID。

## SDK

包内 `sdk/dist/index.js` 是 ESM，`index.iife.js` 暴露全局 Positron，类型声明位于同一目录。仓库使用本地包 @positron/sdk。未发布 npm 包。

```js
import { connect } from './sdk/dist/index.js'
const rt = await connect()
const job = await rt.process.spawn({executable: 'python', args: ['-c', 'print(42)']})
const decode = new TextDecoder()
for await (const event of job.output({follow:true})) {
  console.log(decode.decode(event.bytes, {stream:true}))
}
console.log(await job.wait())
await rt.disconnect()
```

## 开发构建

使用 Windows 11 x64、Rust GNU 工具链及 MinGW-w64 GCC。实测 Rust 1.96.0、Node 22.23.1、pnpm 11.5.0。工具链文件选择 stable GNU，CI 使用指定版本。原生代码集中在 crates/runtime，按二进制和模块划分。数据通道使用独立阻塞线程和每块确认。SDK、扩展、示例由 Vite 构建并在本地打包。

```powershell
pnpm install --frozen-lockfile
pnpm build
pnpm test
cargo test --workspace --locked
pnpm exec playwright install chromium --no-shell
pnpm test:e2e
pnpm package:windows
# 可选。Python 需已装 PyTorch，CUDA 测试需要真实的 NVIDIA CUDA 环境
pnpm benchmark
```

输出为 `release/Positron-Setup.exe`、`release/Positron-Windows-x64.zip` 和 `release/extension.zip`。向导使用 Windows .NET Framework 4.x 的 csc.exe 编译。打包时在临时目录验证安装、追加浏览器、重复运行与主机握手，跳过真实注册表写入。请阅读仓库内 [接口与边界](docs/API.md)、[验收记录](reports/validation.md)、[短基准原始数据](reports/benchmark.json) 和 [技术规格](SPEC.md)。

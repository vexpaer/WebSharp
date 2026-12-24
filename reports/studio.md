# WebSharp Studio 验证记录

在 Windows x64、Playwright Chromium 143 上执行。桌面视口 1440 × 900，移动视口 390 × 844。测试使用全新浏览器上下文。移动视口验证布局，主要交互在桌面完成。

| 应用 | 验证内容 |
|---|---|
| Agent | 流式响应测试接口、Markdown 渲染、切换会话、密钥未写入 localStorage。经 SDK 运行 PowerShell 输出 WebSharpTest 并取得退出码 0 |
| 文稿 | 添加粗体、插入表格并增加行、导出 DOCX、重新导入、查找替换、刷新恢复。本地 python-docx 独立解析确认表格为 4 行。经 SDK 向临时目录写入 DOCX |
| 演示 | 添加页面、文字与矩形、复制删除、演讲者备注、PPTX 导出与重新导入、放映翻页。python-pptx 检查 5 页和第 2 页的备注。经 SDK 写入 PPTX |
| 剪辑 | 分割、撤销、添加字幕、打包和重开 .pfilm、播放暂停、导出。另导入 640 × 360 VP9/Opus 测试文件并导出 H.264/AAC |

## FFprobe 检查

| 输出路径 | 画面 | 时长 | 音轨 |
|---|---|---|---|
| 浏览器 WebCodecs | H.264 1280 × 720，360 帧，30 fps | 12.000 秒 | AAC 12.011 秒 |
| WebSharp 连接本地 FFmpeg | H.264 1280 × 720，360 帧，30 fps | 12.000 秒 | AAC 12.000 秒 |
| 浏览器导入 2.008 秒测试片后再编码 | H.264 1280 × 720，61 帧，30 fps | 2.033 秒 | AAC 2.027 秒 |

浏览器实时录制路径曾出现掉帧，保留作兼容选项。默认使用离线逐帧编码。本机模式以二进制数据通道将画面写入 FFmpeg 标准输入。实测 12 秒样片可完成并移除临时渲染目录，速度慢于实时播放。

## 复现及边界

- 参考 [使用说明](https://github.com/vexpaer/websharp-studio)。运行 pnpm test:studio、pnpm test:studio:native 和 node tests/studio-view.mjs。STUDIO_DIR 可指向解压后的独立 HTML 目录。可选视频输入为 dist/qa/fixture.webm。
- Native 测试以受控适配器转发浏览器消息，临时目录代替系统选择器，实际调用 Native Host、Supervisor、WebSocket、PowerShell 和 FFmpeg。Chrome 正式注册授权、真实云端模型和 Office 桌面软件的兼容性没有由该测试覆盖。
- Office 编辑器支持常用内容，导入复杂格式会有损失。视频使用单画面轨、独立定时字幕和单配乐，不提供专业多轨合成。没有对外发布网页或自动注册本机插件。

## 0.1.1 本地 HTML

在隔离 Chromium 中用 file: 打开带中文和空格路径的独立 Agent，核验扩展授权界面、真实 PowerShell 输出、SDK 文件读写及刷新失效。拒绝记住本地授权、跨文件或跨文档复用、UNC 和普通 HTTP。tests/local-html.mjs 仅为测试副本显式赋予文件注入权限，并用测试传输将扩展的 Native Messaging 端口连接到临时 Host，未改用户浏览器配置。

运行 node tests/studio-native.mjs --local 验证四个独立 HTML 文件。使用测试控制通道、模拟文件夹选择和真实的 Host、Supervisor 与数据通道，验证 Agent 命令、DOCX 和 PPTX 写盘及 360 帧视频输出。尚未在已安装的 Edge、Opera、Chrome 上逐一点击工具栏验证。

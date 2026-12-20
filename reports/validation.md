# Windows 开发预览验证记录

2026-12-20，Windows 11 10.0.26100 x64，i9-13900HX，RTX 4060 Laptop，Chromium 143.0.7499.4。测试只使用隔离的临时运行目录。发布包未签名，未在本机安装或修改 Chrome 注册。

| 检查 | 实测结果 | 范围 |
|---|---|---|
| 构建与测试 | PASS | pnpm 冻结安装、TypeScript strict、Vite、Cargo debug/release、fmt、Clippy、Rust 单测、SDK 测试、Windows ZIP 解压内容逐文件哈希 |
| Native Host / Supervisor | PASS | 真正的 stdio、用户命名管道和 SQLite。不同端口、配置隔离，重复 operationKey 冲突，断开宿主后重连读取 stdout 与退出码 7，撤权失效。CLI 有活跃会话时拒绝关闭 |
| Limited | PASS | 测试传入真实文件句柄，原文件改名后替换同名文件仍读取原对象。拒绝路径、越界、写入、进程和环境读取。文件选择器交互未测 |
| MV3 加载 | PASS | 实际侧载 Chromium，检查 Popup、Dashboard 的未连接状态，Trust 默认无法确认 |
| SDK 与文件流 | PASS | Chromium 到 Rust WebSocket，1,073,741,824 字节创建、读取和逐字节校验，错误来源和票据重放均拒绝。未测相对 IPC 吞吐 |
| 文件列表 | PASS | 临时目录实际创建 100,000 个文件。原生控制通道 100 页，100,000 个唯一名称，1.259 秒，旧游标拒绝。未包含网页渲染时间 |
| 终端、服务和恢复 | PASS | ConPTY 调整尺寸、光标应答、写入与输出，两个测试来源分别经独立后端汇总 CSV 得到 10。测试 Chromium 退出重启后可恢复持久任务输出 |
| Chrome 完整链路 | UNVERIFIED | 浏览器 SDK 测试用 Playwright 提供两个 HTTPS 测试页面和控制消息适配器，连接真实 Native Host。未经过 Chrome 系统注册、正式授权交互、真实部署站点或两代稳定版 Chrome |
| 发布验收 | INCONCLUSIVE | 没有覆盖全部 PRD A01–A14、DESIGN D01–D08 或 SPEC B01–B10 |

## 性能

按用户确认，CPU/GPU 计算、训练和推理的稳态目标为直接运行的 **90%**。磁盘、渲染和二进制流门槛保持原值。

[原始结果](benchmark.json) 为开发构建，PyTorch 2.9.1+cu130。每组进行 2048 × 2048 FP32 矩阵乘法，预热后约 4 秒，每种模式仅一次。监控通过每秒查询一次 system.snapshot 实现。采样期间存在其他构建和测试活动。

| 设备 | 直接运行，次/秒 | Positron，次/秒 | 相对吞吐 | 开启监控，次/秒 | 结论 |
|---|---:|---:|---:|---:|---|
| CPU，4 线程 | 9.19 | 10.33 | 112.35% | 12.40 | INCONCLUSIVE |
| CUDA | 389.10 | 380.39 | 97.76% | 384.04 | INCONCLUSIVE |

两项短测点估计都超过 90%。CPU 结果波动明显，不能推断提速。CUDA 矩阵测试未覆盖模型训练。缺少固定负载下至少 30 分钟的重复训练、置信区间和完整资源采样。热 session.info 调用 1,000 次，P50 0.1095 ms，P95 0.2505 ms，仅测 Node 经 Native Host 到 Supervisor 往返，不用于判定完整 Chrome 1 KiB RPC 指标。

## 复现

完成 README 的构建步骤后运行以下命令。大目录和 1 GiB 测试会临时占用磁盘空间。

```powershell
$env:POSITRON_BIN = "$PWD\release\Positron-Windows-x64\bin"
$env:PB_BYTES = '1073741824'
pnpm test:e2e
node tests/management.mjs
node tests/directory.mjs
Remove-Item Env:POSITRON_BIN
pnpm benchmark
```

## 仍待完成

- 独立干净用户的安装、修复和卸载，Chrome 两个稳定主版本下真实工具栏与 Remember、导航、权限撤回、worker 回收及全浏览器退出验证。尚未验证 Edge。
- [接口限制](../docs/API.md) 中列出的服务协议、全量日志、重启身份恢复、控制队列优先级、推送订阅、单文件授权之外的受限资源。当前由线程服务请求，共享状态锁下的慢磁盘操作有可能拖延管理请求。
- 完整遥测和故障注入、并发压力、训练性能、磁盘、音视频、渲染与设备负载、真实模型接入、示例站点公开部署、可访问性和全界面交互检查均未完成。

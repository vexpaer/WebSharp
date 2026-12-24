# 开发与验收

先按[开发规范](../DEVELOPMENT.md)确定改动归属和验收范围。阅读 [架构边界](../ARCHITECTURE.md)、[协议约束](../SPEC.md) 和 [API](API.md)。[贡献指南](../CONTRIBUTING.md) 记录构建、打包和验证命令。SDK 是主仓库与 [Studio](https://github.com/vexpaer/websharp-studio) 的交付边界。

## 先做基础检查

安装依赖与工具链见[贡献指南](../CONTRIBUTING.md)。在仓库根目录运行以下命令。

```sh
pnpm build
pnpm test
cargo fmt --all --check
cargo clippy --workspace --locked --all-targets -- -D warnings
cargo test --workspace --locked
```

`pnpm test` 会执行[架构检查](../tests/architecture.test.mjs)。它核对公开操作唯一性、内部命令隔离、会话分类、权限分类覆盖，以及 TypeScript 本地静态导入的方向。后台运行是启动行为的附加约束，会话生命周期不出现在权限开关里。检查无法判断业务语义、动态载入、系统端的判权或真实设备体验，评审仍需核对这些边界。

## 修改能力时

1. 在[操作表](../contracts/request.schema.json)声明权限、手势和支持平台。同步调整 SDK 类型、原生授权与调度。只有运行时实际提供的能力才应进入会话。
2. 在 [Rust 测试](../crates/runtime/src/bin/supervisor/selection.rs) 和 [JS 协议测试](../tests/protocol.test.mjs) 覆盖成功、拒绝、撤销与生命周期。平台行为以独立的合成网页验收。
3. 在 Windows 执行 `pnpm test:e2e`。另用 `快速启动.cmd --check` 验证启动器。正常启动会更新当前用户的安装。发布前在目标系统执行安装、签名和完整设备验收。
4. 如果协议变更，重建扩展、运行时、SDK 和内嵌 SDK 的所有离线 HTML。Studio 安装版本化 SDK 包后独立构建。核对包文件、锁文件和实际打包入口，避免复用旧产物。

## 休眠和缓存测量

Windows 下完成调试构建后运行 `node tests/idle.mjs`。它创建独立配置，在第 45 秒发送健康检查，到第 96 秒验证实例已经休眠。运行 `node benchmarks/cache.mjs` 可比较不同缓存文件数下的打开延时及另一条连接的响应中位数。这些脚本均使用独立临时目录。

文件操作改动后运行 `node tests/directory.mjs` 检查跨会话使用、游标重放、目录变动和同时间戳替换。默认创建 10 万个临时文件，Windows CI 通过 `FILE_COUNT=3500` 运行小规模回归。撤销与断连时机另由 [Rust 测试](../crates/runtime/src/bin/supervisor/selection.rs)覆盖。

运行 `node benchmarks/directory.mjs` 同时记录目录操作和另一条连接的响应时间。前后对比应使用相同的构建模式、目录规模和本机环境。测量方法及本次结果见[架构复审与整改记录](../reports/architecture-review-2026-12-25.md)。

## 需要单独验证

- 站点沙箱与应用级授权分别测试。Windows 测试不能证明 macOS 或 Linux 的系统隔离行为。
- 移动端在具备真实容器、来源认证和设备验收前，仅声明 Rust 核心已实现的操作。
- 历史报告只反映对应快照。当前行为以可执行测试与控制协议为准。

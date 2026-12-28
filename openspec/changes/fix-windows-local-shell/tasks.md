## 1. Shell 选择与回归

- [x] 1.1 实现 Windows DSHELL / COMSPEC / cmd.exe 选择及按程序识别参数；加入跨平台纯函数回归，覆盖空白值、大小写、两种路径分隔符、含空格路径、PowerShell / pwsh / CMD / 未知 shell，测试通过且不修改全局环境。
- [x] 1.2 更新 README 本地终端说明，明确默认 CMD、DSHELL 覆盖与 npm.cmd 临时处理方式；检查链接与文案和实现一致。

## 2. 工程与实机验证

- [x] 2.1 在 src-tauri 运行 cargo fmt --check、cargo clippy --all-targets -- -D warnings 和 cargo test，记录实际结果与失败边界。
- [ ] 2.2 在 Windows 完整安装包上对照外部 CMD 验证 npm --version、npm run、pnpm、中文输出、Ctrl+C、分屏、重连和关闭；显式 DSHELL=PowerShell 仍保留执行策略，未知或无效程序不误传参数或静默降级，记录系统与安装包版本。 [Windows 11 验收](../../../docs/verification/windows-installer-2026-12-28.md)中，安装版已验默认 CMD、分屏、重连、关闭和 DSHELL 覆盖及失败。命令与 Ctrl+C 为独立 ConPTY 对照，仍需安装版键盘输入复验。
- [ ] 2.3 在 macOS 原生本地终端验证登录环境、常用命令与关闭仍正常，记录结果；未执行的平台验收保持未完成。

## 验证记录

2026-12-03，macOS 开发工作区：

- `cargo test windows_local_shell`：2 项通过，覆盖默认选择、覆盖优先级、空白环境值和实际程序参数。
- `cargo fmt --check`、`cargo clippy --all-targets -- -D warnings`：通过。
- `cargo test`：323 项通过、0 项失败、8 项忽略；包括 Unix login shell 参数和真实 PTY 前台任务关闭回归。
- `openspec validate fix-windows-local-shell --type change --strict`、`git diff --check`：通过。
- 本次只修改 Rust shell 选择、README 与变更进度，无前端修改。未构建或运行包含此次修改的原生应用，未执行 Windows 完整安装包或 macOS 原生窗口验收；单元测试和 PTY 回归不替代上述验收。

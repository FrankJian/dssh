## Context

动机见 [proposal](proposal.md)。`session_manager.rs` 的 `default_shell` 在 Windows 固定回退到 PowerShell，且对任何 DSHELL 都附加 `-NoLogo`；`run_local_session` 通过 portable-pty 启动此程序。本机为 macOS，不能证明 Windows 现场已修复。

## Goals / Non-Goals

将选择规则抽为可在任意平台测试的纯函数，环境读取留在调用边界。不新增设置 UI、数据库字段、IPC 或自动命令包装；保持现有 PTY 与输出处理路径。

## Decisions

- Windows 选择顺序为有效 DSHELL、有效 COMSPEC、cmd.exe。有效指非空且不全为空白，非空路径保留原值；DSHELL 仍表示单个可执行路径，不解析命令行。
- 根据程序 basename（兼容反斜杠与正斜杠、不区分大小写、接受省略 .exe）识别 powershell / pwsh，仅对其附加 -NoLogo；CMD 与其他 shell 默认不附加参数。不为 CMD 强制添加 /D，以保留用户正常 CMD 初始化行为。
- 默认 CMD 可沿用用户已验证可用的 npm.cmd 工具链。保持 PowerShell 并让用户每次输入 npm.cmd 只能临时处理；自动添加 ExecutionPolicy Bypass 会隐式改变脚本限制，因此不采用。
- Unix 分支继续使用既有 login_shell_args。回归测试不修改全局环境，避免与并行 Rust 测试互相干扰。

## Risks / Trade-offs

- [默认语法变化] → README 明示新终端使用 CMD，PowerShell 用户可设置 DSHELL；不重启现有终端。
- [COMSPEC 或 DSHELL 指向无效程序] → 沿用 AppError 启动失败，不静默降级或猜测工具安装路径。
- [PATH、版本管理器或终端编码仍可能有独立问题] → Windows 安装包使用与外部 CMD 相同账户和环境做 npm、pnpm、中文输出及交互中断对照，不把单元测试当作实机证据。

## Migration Plan

无持久化迁移。升级后只影响新建或重连的本地终端。回退可恢复原默认值；用户也可通过 DSHELL 显式选择 PowerShell。

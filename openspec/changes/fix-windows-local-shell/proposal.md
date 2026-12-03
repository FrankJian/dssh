## Why

Windows 本地终端当前默认启动 `powershell.exe -NoLogo`。用户报告 npm 在 CMD 可运行，在内置终端却出现禁止运行脚本的错误，与 PowerShell 解析到 `npm.ps1` 并受执行策略限制的现象一致；尚未取得 Windows 现场复现。

## What Changes

- **BREAKING**：未设置 `DSHELL` 时，Windows 新建本地终端默认使用 CMD，命令语法随默认 shell 改变；已有终端保持原进程。
- 保留 `DSHELL` 覆盖，按实际 shell 选择启动参数，避免把 `-NoLogo` 传给 CMD 或其他 shell。
- 保留 macOS / Linux 的 `$SHELL` 与 login shell 行为。
- 不修改 PowerShell 执行策略，不添加 Bypass，不自动改写用户输入。
- 更新使用说明，说明 PowerShell 用户可显式使用 `npm.cmd`。

## Capabilities

### New Capabilities

- `local-terminal`: 本地终端的跨平台 shell 选择、启动参数及策略边界。

### Modified Capabilities

无。现有 workspace-layout 只约定工作区布局和会话所有权，不拥有本地 shell 启动规则。

## Impact

涉及 `src-tauri/src/ssh/session_manager.rs` 的本地 shell 选择与回归、README 使用说明。无需修改 IPC、数据库或界面控件；Windows 正式安装包上的 npm 和会话生命周期需单独实机验证。已有工作区改动全部保留。

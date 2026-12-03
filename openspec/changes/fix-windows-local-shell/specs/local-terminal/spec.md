## Purpose

定义本地终端在不同操作系统上的 shell 选择与启动约定，使常用命令遵循选定 shell 的正常行为，同时保留用户覆盖配置、系统脚本执行策略和现有会话的生命周期边界。

## ADDED Requirements

### Requirement: Windows 默认本地 shell

系统 SHALL 在 Windows 未设置有效 `DSHELL` 时，为新建或重连的本地终端启动 CMD，优先使用非空 `COMSPEC`，否则使用 `cmd.exe`。空白环境变量视为未设置。已打开的终端 SHALL 保留原 shell。

#### Scenario: npm 的 CMD 入口

- **GIVEN** Windows 的 PATH 包含可用的 npm.cmd，PowerShell 禁止运行 npm.ps1，且未设置 DSHELL
- **WHEN** 用户新建本地终端并输入 `npm --version`
- **THEN** 命令通过 CMD 的正常解析执行，不因 PowerShell 脚本执行策略失败。

#### Scenario: 缺少 COMSPEC

- **WHEN** Windows 的 DSHELL 与 COMSPEC 均未设置或只有空白
- **THEN** 新建本地终端使用 cmd.exe。

### Requirement: 自定义 shell 与平台兼容

系统 SHALL 优先使用 Windows 非空 `DSHELL` 指定的程序，仅向 PowerShell / pwsh 传入 `-NoLogo`，不向 CMD 或未知 shell 传递 PowerShell 参数。无效的显式程序 SHALL 沿用本地终端失败反馈，不静默替换。macOS / Linux SHALL 保留现有 SHELL 与 login shell 启动行为。

#### Scenario: 用户显式指定 shell

- **WHEN** DSHELL 指向 PowerShell、pwsh、CMD 或其他 shell 的可执行程序路径
- **THEN** 使用指定程序启动，参数符合实际 shell，含空格路径作为单个程序路径处理。

#### Scenario: 指定程序不可启动

- **WHEN** DSHELL 指向不存在或不可执行的程序
- **THEN** 本地终端报告启动失败，不悄悄改用 CMD。

#### Scenario: Unix 平台回归

- **WHEN** macOS / Linux 用户打开本地终端
- **THEN** 仍使用 SHELL 或 /bin/sh，已支持的 login shell 仍加载登录环境。

### Requirement: 系统策略与输入边界

系统 SHALL 不为命令兼容性修改 PowerShell 执行策略、注入 Bypass 或改写用户输入；显式选择 PowerShell 时继续遵守其策略。默认 shell 的调整 SHALL 不改变本地终端的会话归属、分屏、重连和关闭确认语义。

#### Scenario: PowerShell 仍保留策略

- **WHEN** 用户通过 DSHELL 显式选择 PowerShell 并运行受策略限制的脚本
- **THEN** 原限制仍生效，用户可主动选择 npm.cmd，不由应用自动绕过。

#### Scenario: 分屏和重连

- **WHEN** 用户新建本地分屏或重连本地终端
- **THEN** 新 shell 遵循相同选择规则，原有会话归属及关闭确认保持。

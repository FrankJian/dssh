# 当前需求基线

本文按能力导航。正文定义当前工作区约定，发布与真实环境验收以 [验证记录](verification/README.md)为准。通用界面规则见 [docs/design.md](design.md)，VNC 尚未实施，原生窗口材质仍在变更中。

| 能力 | 要求 |
| --- | --- |
| 终端外观与配色 | [terminal-appearance](../openspec/specs/terminal-appearance/spec.md) |
| 终端输出与历史 | [terminal-output](../openspec/specs/terminal-output/spec.md) |
| 命令输出预览与复制 | [terminal-command-output](../openspec/specs/terminal-command-output/spec.md) |
| 终端文件传输 | [terminal-file-transfer](../openspec/specs/terminal-file-transfer/spec.md) |
| 助手后台会话 | [assistant-sessions](../openspec/specs/assistant-sessions/spec.md) |
| 工作区布局与助手停靠 | [workspace-layout](../openspec/specs/workspace-layout/spec.md) |
| 助手 JumpServer 交互 | [assistant-jumpserver](../openspec/specs/assistant-jumpserver/spec.md) |
| 助手模型配置 | [assistant-model-config](../openspec/specs/assistant-model-config/spec.md) |
| SFTP 连接库 | [sftp-connections](../openspec/specs/sftp-connections/spec.md) |
| SFTP 双栏工作台 | [sftp-workspace](../openspec/specs/sftp-workspace/spec.md) |
| 远程 Explorer | [remote-explorer](../openspec/specs/remote-explorer/spec.md) |
| 远程文本编辑器 | [remote-editor](../openspec/specs/remote-editor/spec.md) |
| RDP 工作台 | [rdp-workspace](../openspec/specs/rdp-workspace/spec.md) |
| RDP 剪贴板 | [rdp-clipboard](../openspec/specs/rdp-clipboard/spec.md) |
| Artifactory 构件工作台 | [artifactory-workspace](../openspec/specs/artifactory-workspace/spec.md) |
| JumpServer 资产工作台 | [jumpserver-workspace](../openspec/specs/jumpserver-workspace/spec.md) |
| 内置浏览器 | [webview-browser](../openspec/specs/webview-browser/spec.md) |
| 应用快捷键 | [keyboard-shortcuts](../openspec/specs/keyboard-shortcuts/spec.md) |
| 工具模块加载 | [tool-loading](../openspec/specs/tool-loading/spec.md) |
| 助手规划与工具授权 | [assistant-tool-modes](../openspec/specs/assistant-tool-modes/spec.md) |
| 控件操作反馈 | [control-affordances](../openspec/specs/control-affordances/spec.md) |
| 浮层与弹窗布局 | [ui-overlay-layout](../openspec/specs/ui-overlay-layout/spec.md) |
| 启动与按需加载 | [startup-loading](../openspec/specs/startup-loading/spec.md) |

新增能力或行为变化先建立 change，避免直接覆盖主规格而丢失决策和验收过程。

## 实施中的工作区

[数据库工作区增量规格](../openspec/changes/add-database-workspace/specs/database-workspace/spec.md)与[编辑器工作区增量规格](../openspec/changes/add-editor-workspace/specs/editor-workspace/spec.md)仍在验收，分别见[数据库记录](verification/database-workspace.md)和[编辑器记录](verification/editor-workspace.md)。

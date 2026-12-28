# 在助手中使用本地 Agent

在助手输入区的引擎菜单选择 **Claude Code**、**Codex** 或 **DeepSeek Harness** 后即可直接发送消息。Duo SSH 会在应用数据目录中为每个对话、每个引擎自动创建独立工作目录，并在后续使用时复用。不需要在 Duo SSH 中另外创建模型 API 服务。

模型留空时使用该 Agent 自己的默认配置。DSH 如需指定模型，填写 `provider/model`。它们沿用各自已有的认证和模型服务配置；Duo SSH 不导入 CLI 的认证文件，也不自动传递已保存的模型 API key。

DSH 的会话“Agent 设置”和本地 Agent 配置支持搜索下拉选择模型：读取当前 Profile 的 `cordis.yml` / `cordis.patch.yml` 中显式配置的 pi-ai 服务商模型，包括 Magpie。列表仅包含本机声明的模型，不查询厂商在线目录；未收录的模型可以选择“手动填写”，已有填写值会保留。默认配置目录为 `$DSH_HOME` 或 `~/.dsh`，Profile 默认是 `sdk`；桌面端和 SDK 的模型配置可能不同。

引擎菜单中的“内置”使用 Duo SSH 已配置的模型服务。输入区将模型和推理档位放在同一行，引擎切换与发送放在底行；本地引擎的模型调整在“Agent 设置”中完成。

## 安装与检测

在“设置 → AI 配置 → 本地 Agent”查看版本、重新检测，或配置程序和 Node.js 的绝对路径。每个引擎可以单独指定默认模型；DSH 使用 SDK profile，默认名为 `sdk`。

| 组件 | 本次接入的最低版本 | 传输 |
| --- | --- | --- |
| Claude Code | 2.1.341 | 固定 Claude Agent SDK 0.3.347，调用本机 CLI |
| Codex | 0.173.0 | app-server stdio JSON-RPC |
| DeepSeek Harness | 0.2.2-rc.5 | SDK stdio JSON-RPC 与本次运行的工具插件 |
| Node.js | 18.14.0 | 本地 helper 运行环境，三个引擎均需要 |

低于上述基线会显示版本不兼容。更新版本仍需通过启动时的协议检查；检测到程序不代表已经认证成功。应用不会自动安装或升级 CLI/Node，也不会在检测时调用模型。

从 Finder/开始菜单启动时，应用会补充常见安装目录（包括 Homebrew、fnm、nvm、Volta、npm 入口）查找程序。仍找不到时使用“浏览”指定实际文件；路径可以包含空格，不能填写 shell 命令或命令参数。Windows npm `.cmd` 启动器会依据受支持包的 `package.json` 解析原生或 JS 入口，兼容新版 Claude Code 的 `bin/claude.exe`，也兼容旧版 `cli.js`。

Windows 使用 DeepSeek Harness 桌面版时，可在 Application（应用）菜单中选择 Manage dsh Command（管理 dsh 命令）→ Install（安装）。命令注册是可选项，仅安装桌面端可能还没有 `dsh`。安装后重启 Duo SSH 并重新检测；自定义安装位置可直接指定该安装目录下的 `resources/runtime/cli/bin/dsh.cmd`。应用识别官方命令布局，以桌面端自带 Electron 运行 CLI；不要选择直接打开桌面的 `DeepSeek Harness.exe`。SDK profile 与模型配置仍由运行时检查，不保证自动沿用桌面端登录。[官方命令说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/apps/desktop/README.md#terminal-command)。

认证错误会显示修复提示和可展开的脱敏详情：Claude Code 使用其官方 `claude auth login`，Codex 使用 `codex login`；DSH 在本机 `dsh` 中检查所选 profile 的模型服务配置。完成后重试，不要把密码或令牌发给助手。

早期本地 Agent 数据库缺少 `initial_context` 字段的问题已补充升级迁移。更新后重启整个应用会自动补齐字段，保留已有配置和聊天记录。

## 对话、目录与权限

每个 Duo SSH 对话保存自己的原生会话 ID。继续对话时只恢复这个 ID，不接管 CLI 最近使用的其他会话。切换引擎或显式模型会开始新的原生会话；可选择带入可见聊天记录，并再次确认。工具输出和隐藏过程不会被转交。

原生历史被删除或无法恢复时，可点击输入区的“Agent 设置”，启用“开始新的 Agent 会话”。原有可见聊天记录保留；是否带入由你选择。清空聊天同时重置原生上下文，删除对话不会删除 CLI 自己保存的会话文件和专属工作目录中的文件。

旧会话中手动选择过的目录，会在下一次运行时切换到应用专属目录并开始新的原生会话；可见聊天记录及原目录文件保留。专属目录缺失时自动重建，创建失败会显示错误，不要求重新选目录。

当前引擎无法识别的原生工具和参数格式会被直接拒绝。新插件或新版本引入的工具需要单独适配。本地命令与写入需要在助手中逐次批准，卡片显示引擎、实际工作目录和参数。Codex 使用工作目录写入沙箱，并强制检查 Duo SSH 批准 hook 已启用；Claude 使用执行前 hook；DSH 使用执行前监听与强制工具 guard。原生自动允许配置不能代替 Duo SSH 的本次批准。原生插件仍属于你本机安装的工具，独立工作目录不等于文件系统容器隔离。

SSH、终端和 JumpServer 通过 Duo SSH 工具桥接，继续使用原来的批准、主机信任及登录界面。工具只获得当前对话权限，保存的连接密码、私钥和登录认证材料不交给本地 Agent。浏览器和应用快捷操作暂未桥接。

运行时显示流式内容、批准和问题；问题支持自定义输入。完成后默认折叠过程，只保留最终答复。停止会先尝试协议取消，随后清理该运行的进程树，不按程序名关闭其他 Agent。最多同时运行 4 个本地 Agent。

本次验证范围和平台限制见[验证记录](../verification/assistant-local-agents.md)。行为要求和剩余验收见 [OpenSpec 变更](../../openspec/changes/add-local-agent-backends/tasks.md)。

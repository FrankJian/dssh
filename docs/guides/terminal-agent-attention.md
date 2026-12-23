# 编程智能体交互提醒

终端交互提醒已接入源码，发布及真实 CLI 兼容性验收尚未完成。行为约定见 [变更规格](../../openspec/changes/add-agent-interaction-alerts/specs/terminal-agent-attention/spec.md)，实际验证见 [验证记录](../verification/terminal-agent-attention.md)。

在「设置 → 终端 → 交互 → 通知」中：

- **编程智能体通知**默认开启。识别到后台终端的问题或批准请求时显示可点击消息，并给标签添加“需要处理”标记。点击回到同一会话和具体分屏。
- **后台桌面通知**默认关闭。用户主动开启时检查系统授权，macOS 未决定时才弹出授权请求；拒绝后不反复申请，可使用“打开系统通知设置”入口调整后点击“重新检查”。所属窗口最小化或不在前台时尝试发送；是否呈现还取决于系统通知设置、勿扰模式及安装包身份。
- Windows 首次启用时若系统尚无此应用的通知设置，会静默初始化发送方并立即撤回初始化通知，再检查实际权限；单纯打开设置或重新检查不会发送通知，也不会更改系统通知开关。
- 关闭消息不取消 CLI 请求；选择目标终端、开始输入或请求结束后清除标记。同一请求重绘不反复提醒。
- 通知只负责导航，问题、答案和批准仍在 CLI 中处理；系统消息不展示问题正文、命令、路径或终端标签名。

任务完成也沿用该开关和桌面通知设置：收到 Claude Code / Codex 明确的 OSC 完成事件后显示“编程智能体任务已完成”，点击返回原终端；前台可见终端不额外弹出消息，也不会添加“需要处理”标记。同一完成信号去重，下一次提交或新的交互请求后可再次提醒；回放历史不触发通知。仅返回 shell、普通完成文案或输出静默不触发。见[完成通知变更](../../openspec/changes/add-agent-completion-alerts/specs/terminal-agent-completion/spec.md)及[验证记录](../verification/terminal-agent-completion.md)。

## 识别范围

检测器支持跨包 OSC 9 / OSC 777 通知，区分输入等待与任务完成，并对已知 CLI 的选择、输入和批准界面进行保守识别。已看到的 CLI 标识可供同一次运行的后续界面使用；收到 shell 命令边界后清理识别上下文。普通问号、单独 BEL 响铃、输出静默或日志里的工具名不会单独触发。

| 来源 | 当前实现 | 验证程度 |
| --- | --- | --- |
| `OSC 777;notify;Claude Code;agent_needs_input`、`permission_prompt`、`elicitation_dialog` | 输入等待 / 批准提醒 | 合成序列回归通过 |
| 带 Codex 标识或已识别 Codex 运行上下文的 OSC 9 输入 / 批准通知 | 输入等待 / 批准提醒 | 合成序列回归通过 |
| Claude Code / Codex 当前屏幕中的选择项、问题及 Enter / Esc 操作提示 | 选择、自由输入、批准的保守适配 | 合成屏幕 / ANSI 重绘回归通过 |
| 带 CLI 标识或已知运行上下文的 OSC 9 / OSC 777 `agent-turn-complete`、`task_completed`、`任务完成` | 独立任务完成提醒 | 合成序列及浏览器回归；真实 CLI / 正式包待验收 |
| 无启动标题的 Claude AskUserQuestion 面板：选中编号项、`Type something.`、`Chat about this` 和完整导航页脚 | 不依赖启动标题或 OSC 的选择提醒 | 用户截图转写、ANSI 重绘及浏览器通知请求回归通过；截图未提供 CLI 版本 |
| Claude Code 2.1.335、Codex CLI 0.173.0 | 本机查询到的版本，尚未采集完整真实提问样本 | 不宣称端到端兼容已通过 |
| 其他 CLI、不同语言 / 定制界面、tmux / screen | 仅当实际转发并符合已知通知形式时才可能识别 | 未验收 |

没有足够依据时不提醒，不承诺识别任意 CLI、每种 AskUserQuestion / request_user_input 界面或所有版本。屏幕检测积压超出预算后停止该屏幕模型并清理旧提示，真实终端继续；明确的 OSC 通知仍继续解析，新输出订阅会重新建立屏幕检测。不得据此把没有提醒解释为“CLI 没有等待”。

## Claude Code 默认完成通知

Claude Code 2.1.295 起支持 OSC 7501 状态上报；Duo SSH 应答该协议，并将根 done 状态作为整轮完成，子任务完成不代替主任务完成。但本机 Windows Claude 2.1.357 实测可能只有能力查询，没有状态报告，不能只依赖握手。

对此版本增加了当前界面适配：带耗时和完成时间的摘要、空输入框上下边框及模式底栏同时成立时通知，支持实际输入框的不换行空格。旧摘要重绘与历史恢复不通知；新运行阶段后的完成可再次提醒。无需修改 CLI 配置，也不要求已运行的 Claude 重新完成协议握手。

`CLAUDE_CODE_DISABLE_TERMINAL_TITLE=1` 会使 Claude 跳过状态探测；界面适配仍要求能确认当前是 Claude。tmux 内是否转发及启用此协议取决于 tmux 本身，不能据普通 SSH 的支持推断。

本机查询到 Claude Code 2.1.357；版本支持依据见 [Claude 终端文档](https://code.claude.com/docs/en/terminal-config)。在同一窗口的其他标签可看到应用内消息；当前终端前台可见时不额外通知，最小化或后台桌面提醒需开启桌面通知并获得系统授权。

## CLI 侧可选配置

Duo SSH 不修改本机或远端的 CLI 配置，也不向终端自动输入安装命令。

[Codex 配置文档](https://learn.chatgpt.com/docs/config-file/config-advanced)区分外部 `notify` 和 TUI 通知。可在自行维护的 Codex 配置中按所用版本选择 OSC 9、`approval-requested` 和通知焦点条件；外部 `agent-turn-complete` 回调不能代替问题等待事件。不同版本提供的事件不同，未发送的事件只能依赖界面适配。Windows 本地终端保留普通 shell 的焦点报告兼容保护；如所用 CLI 支持，可自行选择始终发送 TUI 通知的条件，不能据当前实现宣称所有焦点协议形式已验收。

[Claude Code hooks 文档](https://code.claude.com/docs/en/hooks)支持 Notification 事件与 `terminalSequence`。如果自行配置 hook，可将明确的等待事件转换为下列 JSON 输出；`permission_prompt` 可改为对应事件类型，但不要把任意 Notification 都转换成输入等待，也不要输出问题正文。

```json
{"terminalSequence":"\u001b]777;notify;Claude Code;agent_needs_input\u0007"}
```

此 hook 只输出通知，不能返回答案、允许决策或改写工具输入。实际 CLI 版本是否产生所需事件、是否支持此字段，以及 tmux / screen 是否转发序列，需要在用户环境验证。Duo SSH 也不会自动修改 tmux / screen 配置。

## 系统通知限制

macOS 采用固定版本 `tauri-plugin-notification 2.8.1` 发送和接收点击，使用 `UNUserNotificationCenter` 查询真实授权；Windows 使用 WinRT 原生 Toast、`ToastNotifier.Setting` 和持续保留的 Activated 处理器。通知发出前校验终端归属；点击后重新查所属工作台，并由原应用锁流程拦截内容访问。

- Windows 桌面通知需要安装版应用身份。横幅超时不会取消当前请求的 Activated 订阅，因此同一运行进程中可处理通知中心中的点击；回答、查看、失效或替换请求时撤回该通知并释放回调。该模块已通过 Windows 目标类型检查，**实际 Windows 安装包与通知中心点击尚未验收**。
- macOS 只在用户主动启用且授权未决定时申请权限；拒绝后应在系统通知设置中允许 Duo SSH，再点击“重新检查”。应用退出后不恢复旧请求。开发模式或缺少应用 bundle 时显示“系统通知不可用”，不能用开发模式证明安装包行为。
- macOS 当前发送依赖不能撤回已显示的旧通知，但内部目标在回答、退出和重连后会失效；旧通知不会重发命令或新建会话。每次启动的独立校验标识也防止旧通知数字 ID 与新请求重复时误跳转。
- 勿扰、横幅样式和系统策略可能抑制通知，授权通过不保证立即显示。回到应用后仍可从标签待处理标记进入。

系统请求等待时会显示状态。macOS 屏幕共享可能静音首次授权提示，可在系统通知设置中允许 Duo SSH 后重新检查；不要通过清理配置或缓存重置权限。安装版修复及实际验证见 [macOS 运行验证](../verification/macos-installed-runtime.md)。


### Windows 通知报错排查

Windows 的运行时、身份、权限查询、点击注册和发送错误会显示固定失败阶段及 HRESULT（例如 `0x80070490`）；不要仅凭旧版通用错误判断为缓存问题。源码仓库提供只读 `scripts/diagnose-windows-notifications.ps1`，可复制到 Windows 后在 Windows PowerShell 5.1 中执行：

```powershell
powershell -NoProfile -File .\diagnose-windows-notifications.ps1
```

将输出的失败阶段和 HRESULT 用于定位，不需要清空配置、重置通知权限或绕过 PowerShell 的现有执行策略。若系统策略不允许脚本执行，保留原策略并反馈该限制。Windows 桌面通知的应用身份/开始菜单快捷方式要求见 [Microsoft 文档](https://learn.microsoft.com/en-us/windows/win32/shell/enable-desktop-toast-with-appusermodelid)；这不代表当前报错必然由快捷方式缺失引起。

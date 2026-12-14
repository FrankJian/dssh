# 编程智能体交互提醒验证记录

日期：2026-12-10。当前为源码实施与自动检查，不代表已发布或真实 CLI / 原生系统通知验收通过。任务唯一维护于 [tasks.md](../../openspec/changes/add-agent-interaction-alerts/tasks.md)。使用范围和系统限制见 [指南](../guides/terminal-agent-attention.md)。

## 已执行检查

| 检查 | 结果与实际范围 |
| --- | --- |
| `pnpm test:agent-attention` | 12 项通过：通知分类、OSC 全拆包位置 / BEL / ST / 超限、保守屏幕识别、请求去重、headless 重绘及快照抑制、偏好默认值 / 同源窗口同步；另覆盖 shell 返回后旧屏幕抑制、不同 CLI 标题的控制区隔离与四路 64 MB 检测洪流。样本为合成数据及用户提供的无秘密提问截图转写，不是原始 PTY 实录。 |
| `pnpm exec playwright test --config playwright.agent-attention.config.ts` | 19 项通过：使用真实提醒、设置、标签组件、工作区/分屏 hooks 的隔离浏览器 fixture；后台标记、点击选择 session、重绘去重、下一请求、关闭/锁定/过期目标、设置保存、授权拒绝/撤销/重新检查、锁定时原生点击与解锁路由（合成事件）、键盘 Enter、深浅与自定义配色、640/1100 宽度。另覆盖分屏/文件视图/放大恢复、同名标签及重新附着保留请求 ID 且不重播提醒、异步附着期间点击保留、延迟焦点查询、锁定中目标失效及通用失效提示。IPC 为模拟实现，真实原生窗口不在该检查范围。 |
| 组件截图观察 | 检查实际 Chrome 生成的深浅、窄宽布局截图；使用语义 token，底部浮层不遮挡标签，按钮和标签标记可见。初次捕获处于 150ms 入场动画中，最终截图禁用动画后复查。不是 Tauri 主/独立窗口截图。 |
| `pnpm test:command-output` | 21 项通过，包括既有四路输出 / ACK 的 64 MB 洪流与 shell 集成回归。该洪流不包含新检测器的原生最小化调度。 |
| `pnpm test:interactive-input` | 3 项通过。 |
| `pnpm test:workspace-tabs` | 12 项通过。 |
| `pnpm test:browser` | 10 项通过。 |
| `pnpm exec tsc --noEmit`、`pnpm build` | 通过。headless 检测器独立懒加载；构建仍报告既有的大 chunk 和部分无效动态导入提示。 |
| `cargo fmt --check`、`cargo clippy --all-targets -- -D warnings` | macOS 主机检查通过；Windows transport 源文件另有独立交叉类型检查，不代表完整 Windows Tauri 应用已编译。 |
| `cargo test` | 465 通过、29 忽略，含通知注册表、权限策略及导航策略 9 项测试：重绘/已查看去重、限流后保留最新目标、代次/请求过期与错误会话拒绝、点击状态清理、camelCase/未知字段拒绝、移窗竞争重试和重试前失效、已关闭窗口/重复点击、应用重启后数字 ID 重复时的独立启动标识校验；另有新增窗口归属切换/冲突回归。首次沙箱执行的本地服务器与文件监听测试因权限失败，允许本地测试能力后完整重跑通过。 |
| OpenSpec 严格校验、链接与 diff 格式 | 严格校验、受影响本地 Markdown 链接及 git diff --check 均通过；未勾选实机任务。 |

## 实施边界

检测位于实时输出入口，快照仅建立屏幕基线。单会话额外屏幕限制 240×100、零 scrollback；检测未处理文本与附着期间缓存上限 64 KiB，OSC 上限 8 KiB，稳定屏幕等待 300ms。屏幕积压超限时仅停止屏幕模型并结束旧候选，OSC 明确信号仍持续解析；检测异常不改变原始显示、输入和 ACK。原生注册表每个存活终端至多保留一条当前目标；通知同会话至少间隔两秒。

通知目标不持久化问题、命令或输入，移窗保留后端同会话目标，点击按实时工作台归属校验。前端仅在解锁后执行导航，后端打开命令再次检查应用锁。输出通道状态转为断开、重连、退出时在原生侧撤销内部目标；关闭命令也会撤销。没有任何自动回答或批准动作。

自动检查未覆盖：真实 Claude Code / Codex 的完整提问样本、本地和远端真实 CLI、SSH 与 tmux/screen 组合、macOS 安装包通知权限及点击、Windows 安装包及历史消息点击、独立窗口实际 handoff/恢复、锁定点击后解锁的原生路由、最小化长等待及与真实 PTY 同时运行的新检测器吞吐。Windows 历史点击处理及系统权限查询的代码已补齐；仍未经过两平台原生实测，不把当前实现称为完整发布版本。

## 原生能力补充检查

- Windows 使用 `windows 0.62.2`，按会话保留 Toast 对象及 Activated 订阅；没有在横幅 TimedOut 时释放监听。清理时注销事件、隐藏并撤回历史项。
- `python3 scripts/check-agent-attention-windows.py` 已通过：使用 rustup stable 的 Windows 标准库直接编译仓库中的实际 transport 源文件，并检查 Send/Sync。检查不构建完整 Windows Tauri/C++ 依赖、不执行 Windows API；需要 Windows 安装包复验。
- macOS 使用 `objc2-user-notifications 0.3.2` 的真实授权状态，并限制只有主动开启且 NotDetermined 时申请；被拒绝、撤销或查询失败时保持应用内标记，通知发送不阻塞 PTY。授权策略 Rust 回归和设置页面的合成状态回归通过。
- 点击路由在窗口主线程进行；统一复用持锁校验的会话归属查询，拒绝重复归属并支持从主窗口移到独立窗口。移窗前等待已检测状态完成 IPC 同步。生产导航策略的移窗竞争/失效重试、原生注册表的旧目标校验与前端异步附着点击缓存已自动回归；原生整窗 handoff 的连续输出与竞态仍需实测。
- 本机真实 Claude Code 2.1.335 已在独立临时配置、空目录及仅本地合成模型服务下启动，但测试未到达 AskUserQuestion；本次没有把启动/信任界面当作有效提问样本，没有连接真实模型账户或批准工具。

现有 Windows 本地终端的焦点报告过滤仍予保留，避免向普通 shell 注入不兼容的焦点响应；该平台上 CLI 焦点协议的完整兼容性未验收，任务 2.2 保持未完成。

## 本轮检测吞吐检查

四个独立检测器消费共 64,000,000 字节合成普通输出，触发屏幕预算保护后仍能消费明确的提问 OSC，并在输入提交后接受下一请求。本机一次运行解析约 1ms、额外 JS heap 约 0.5MB；该数据仅反映 Node 合成输入与超限降级路径，不包含 headless 完整屏幕渲染、真实 PTY、ACK 或最小化 WebView 调度，不作为桌面性能承诺。既有输出/ACK 的独立洪流回归仍单独记录。

## 用户截图漏报修复

用户报告应用最小化或切到其他应用时没有通知。截图中的 AskUserQuestion 面板无 Claude 启动标题；旧识别器在没有保留身份上下文时返回 null。先新增截图转写回归确认失败，再通过选中编号项、`Type something.`、`Chat about this`、问题和完整导航页脚的组合识别该面板；不依赖问题正文、启动标题或通知 OSC。样本保存在 `tests/agent-attention/samples.ts`，内容仅为用户提供的午餐问题，不包含账户、路径或秘密，截图未提供版本。

新增回归确认：跨包与 ANSI 重绘可识别、方向键不重复、下一请求可提醒、旧快照不通知；缺失专用操作或页脚后出现普通 shell 输出时不识别。浏览器分别验证该面板触发应用内消息并定位终端，以及在模拟最小化且用户已开启桌面通知时提交一次不含问题正文的原生请求。系统通知呈现与原生 WebView 最小化调度仍需安装包实测；本轮未修改 Rust，沿用上次原生检查结果。

本轮重新运行 `pnpm test:agent-attention`（12 通过）、Playwright 交互提醒回归（19 通过）、类型检查和生产构建，均通过。桌面通知默认关闭的既有设置保持；用户需在设置主动开启并获得系统授权，开发模式无 bundle 时仍不可用。


## Windows 通知失败诊断补充（2026-12-14）

用户报告 Windows 设置中也出现“交互提醒暂不可用”。源码确认权限查询和发送路径曾将原始 WinRT 错误统一映射为通用 AppError，无法据此确认现场原因。现在实际 transport 将 runtime、identity、permission、content、activation、send 固定阶段及 HRESULT 交给服务层，界面显示阶段和十六进制代码；不展示 COM 原始消息、路径或终端内容。已知 ElementNotFound、ClassNotRegistered、AccessDenied 分别提供身份/快捷方式、系统组件、权限/策略检查建议，这些建议不构成现场根因已确认的证据。

验证：安全错误映射回归、实际 Windows transport 的 x86_64-pc-windows-msvc 类型检查，以及通知浏览器回归 22 项通过。Windows 权限开关失败后保持关闭，仍可打开系统通知设置。宿主为 macOS，未运行 Windows API、未生成或部署 Windows 安装包。

现有 Windows 安装版可使用 `scripts/diagnose-windows-notifications.ps1`（Windows PowerShell 5.1）只读检查通知身份登记、开始菜单中的匹配身份及 ToastNotifier.Setting，失败时仅输出阶段和 HRESULT。脚本不写注册表、不发送通知、不申请权限、不重启服务、不清理配置或缓存；当前未在 Windows 实机执行，实际结果继续维护在任务 4.4。

本次收尾：类型检查、生产构建、Rust fmt / 严格 Clippy / 全量测试通过（471 通过、27 忽略），OpenSpec 严格校验、链接及 diff 格式通过。Windows 现场诊断仍需用户提供脚本输出，未据此勾选实机任务。

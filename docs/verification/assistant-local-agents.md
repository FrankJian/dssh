# 本地 Agent 后端验证

## Harness 模型下拉选择

在会话 Agent 设置和本地 Agent 配置增加共享可搜索模型菜单，从所选 Profile 的本机 pi-ai 显式模型配置读取服务商及显示名称。Rust 仅返回 value/label，不返回地址、请求头或凭据；模型 ID 中的斜线保留，未知已保存模型仍可手填。动态插件目录不在离线列表范围。

验证：新增两项 Rust 回归覆盖 Magpie 模型投影、重复项、路径拒绝、缺文件、无效 YAML、配置大小上限和 patch 模型覆盖；全量 Rust 测试 500 passed、23 ignored。类型检查、生产构建、AI 配置 15 项回归通过；原助手浏览器全量 31 项通过，随后增加全局配置场景，最终 Harness 专项 4 项通过。深浅与自定义配色、420px 窄窗口、搜索/键盘焦点、默认/手填、跨重开保留和 Profile 传递通过浏览器模拟检查，菜单截图已人工复核。截图位于本机 `test-results/harness-model-menu-light.png` / `harness-model-menu-dark.png`，不入库。尚未在新原生应用版本中调用真实 Magpie 模型，本记录不代替安装包和跨平台验收。


日期：2026-12-15。环境：macOS arm64、Rust 1.100.1、Node.js 24.18.0。此记录区分源码/协议测试、真实 CLI 联调和安装包验收，不代替[变更任务](../../openspec/changes/add-local-agent-backends/tasks.md)的进度。

## 接入与真实 CLI 证据

| 引擎 | 本机路径 | 版本 | 实际执行范围 |
| --- | --- | --- | --- |
| Claude Code | `~/.local/bin/claude` | 2.1.341 | 真实模型流式回复；发布 helper、最小 PATH 两轮精确恢复；执行前拒绝；临时目录中设置原生自动允许 Bash/Write/Edit 后仍拒绝写入，目标文件未创建；真实 AskUserQuestion 自定义回答与等待时取消；批准 pwd 后收到实际完成回执 |
| Codex | `/opt/homebrew/bin/codex` | 0.173.0 | 真实模型流式回复；发布 helper、最小 PATH 两轮精确恢复；拒绝命令/写入；精确 `pwd` 单次批准后收到原生完成回执 |
| DeepSeek Harness | `~/.local/share/fnm/node-versions/v24.18.0/installation/bin/dsh` | 0.2.2-rc.5 | 隔离 `DSH_HOME` 中 SDK profile/插件就绪、initialize/session 初始化；缺少模型密钥时报告失败，不冒充成功。未使用真实 DSH 模型账号完成多轮任务 |

两轮恢复在第一轮提供虚构标识，第二轮重新启动发布 helper，只传入精确原生 ID，并确认它能回忆该标识。helper 的环境 PATH 仅保留 `/usr/bin:/bin`，Node 使用明确路径；这验证了 helper 子进程的 PATH 补齐，不等价于 Finder/安装包的整体验收。

发现阶段仅使用 `--version`，未读取认证文件或提交模型任务。DSH 的 profile 初始化只发生在显式运行阶段，兼容探测不使用会初始化配置的 profile 帮助命令。

Codex 有两个已实测的协议差异：会话注入的 hook 初始为未信任；`PreToolUse` 返回无 `updatedInput` 的 `allow` 会被视为不支持。因此实现通过 `hooks/list` 获取本次固定策略的 hash，只在本次配置中信任这一项，再检查实际 thread 的信任状态。批准时返回非阻断空对象，拒绝时返回 `deny`，异常按 `onFailure=block` 阻止。没有改用户的全局 hook 配置，也没有使用跳过 hook 信任或全部权限的开关。[Codex hooks 文档](https://learn.chatgpt.com/docs/hooks)、[原生协议实现](https://github.com/openai/codex/blob/main/codex-rs/hooks/src/events/pre_tool_use.rs)。

Claude SDK 固定为 0.3.347，要求 Node >=18.14；helper 构建携带 SDK 许可说明。代码按保守基线拒绝低版本 CLI，更新版本还必须完成运行时协议/批准检查。

## 自动检查

- Rust：编号迁移重复执行、旧 API 对话兼容、本地配置独立、重启恢复、原生 ID 清除、跨窗口所有权拒绝、删除级联、仅转交可见上下文及一次性消费；版本/路径/输出上限/超时；Unix 仅清理所属进程组；拆分 UTF-8 和残缺协议帧。完整测试还覆盖原有审批、后台终端归属、TOFU、JumpServer 授权及登录边界。
- Node：MCP 生命周期和错误能力 token 拒绝、Codex/DSH 固定协议 fixture、精确恢复、应用工具转发、执行前拒绝、自由输入、流式去重/顺序、取消、错误不得转为完成、hook 未信任不得开始模型任务、批准后须有实际回执，以及敏感格式脱敏。
- 浏览器：无 API 服务可发送；批准/拒绝与零候选自由输入；深浅、自定义配色、380/420px 窄面板、底部宽面板；工作目录错误保留输入；键盘焦点与 Esc；模拟主/独立窗口中的多对话输出隔离。截图位于本机 `/tmp/dssh-local-agent-light.png`、`/tmp/dssh-local-agent-dark.png`，属临时证据，不入库。
- 最终结果：TypeScript 检查、前端生产构建与 helper 构建通过；Node 协议 16 项、浏览器 10 项通过；完整 Rust 测试 479 项通过、27 项既有场景忽略；fmt 与严格 Clippy 通过；OpenSpec 全部 39 项严格校验通过。原有 AI 配置和停靠回归也通过。CI 的 macOS/Windows quality 已加入 helper 构建与协议测试，但此次没有触发远端 CI。

Node fixture 不调用真实模型，不使用真实密码和网络目标。它证明协议契约与拒绝行为，不证明各真实厂商、SSH 或 JumpServer 资产可用。

## 实现边界

每个运行最多 1 MiB 协议帧、2 MiB 文本、32 个等待交互；审批参数超过 128 KiB 时拒绝，允许范围内不会静默截掉命令尾部。stderr 仅保留有界前缀，进入诊断前过滤敏感格式。外部 CLI 自己的认证由它管理，不导入 Duo SSH。

本次运行提供独立 argv/管道、临时认证 IPC 和临时 MCP/DSH 插件配置。Rust 固定 conversation/window/run，模型不能通过伪造归属扩大授权。取消先尝试协议通知，500ms 后清理 Unix 进程组或 Windows Job Object；写入管道最多等待 5s。实际已执行的远端操作不保证撤回，缺少回执的工具标为结果未确认。

真实 macOS 安装包、Windows 安装包、Windows npm shim/Job Object，以及三引擎通过真实 SSH/JumpServer 的端到端联调尚未完成。DSH 的真实模型认证、多轮/取消恢复也仍需有相应账号环境。实施代码和组件测试不据此标记发布验收完成；剩余项只在变更任务文件维护。

## 2026-12-16：引擎菜单越界修复

新增的引擎菜单曾沿用通用选择框向下展开，在输入区底部超出可视范围。现与输入区其他选择框一致向上展开，按窗口及停靠容器限制宽高，长列表内部滚动。修复前底部菜单末端达到 y=386，窗口高仅 260px；修复后六组左右/底部、深浅色边界回归通过，最后一项可通过键盘滚动选中。完整助手浏览器回归 16 项、前端生产构建（含类型检查）通过。截图为 `/tmp/dssh-engine-menu-light.png`、`/tmp/dssh-engine-menu-dark.png`；属浏览器模拟检查，未替代原生平台验收。

## 2026-12-16：“内置”命名和输入区排版

API 引擎显示为“内置”，内部 api 标识保留。输入区模型/推理单独成行，引擎/设置/发送成组；统一选择控件高度、字号、悬停和焦点，Agent 设置的标签/开关/权限信息对齐。底部停靠启用真实容器布局后，修复未配置状态的对话区与输入区重叠。保存操作与新会话确认文案按实际动作显示。

22 项浏览器回归通过，包括三种停靠、深浅/自定义色、长模型名与菜单边界、键盘焦点、设置开关行对齐；最终保存/新会话确认另复验通过。类型检查与生产构建通过。截图为 `/tmp/dssh-assistant-layout-right-light.png`、`/tmp/dssh-assistant-layout-bottom-dark.png`、`/tmp/dssh-assistant-agent-settings.png`。这些仍为浏览器模拟证据，不代表两平台原生安装包验收。

## 2026-12-16：早期会话表字段升级

早期已创建的 `ai_local_agent_sessions` 表没有 `initial_context`；仅修改 024 建表语句无法升级已有表，曾导致选择引擎时报缺少列。现增加 025 编号迁移，在同一启动事务中检测字段，缺少时以 ALTER TABLE 补齐，已有字段时跳过。

回归先构造含旧原生会话、配置、标题、草稿与消息的旧表，修复前复现同一缺列错误；修复后保留这些数据，新上下文可读写，重复启动和清空会话正常。5 项本地配置/迁移回归通过；完整 Rust 测试 483 项通过、27 项忽略，fmt、严格 Clippy 和变更严格校验通过。用户更新后重启整个应用即可执行升级，无需重置配置或手动修改数据库。

## 2026-12-16：自动专属工作目录

后端在应用数据目录下按 conversation/engine 分配并复用目录，前端不再提交或选择 cwd，新会话选择引擎后直接可用。旧会话启动时迁移目录引用并重置原生 ID，原目录文件及可见历史保留；新目录被删除后自动重建，遇到文件或链接占位时拒绝，不回退到用户项目。新建 Unix 目录权限为 0700。启动同步 PWD、清除外层项目目录变量，并限制默认 Git 向上查找。

新增三项 Rust 回归验证目录分离、文件保留、目录复用/重建、无效 ID、占位冲突、Unix 权限/链接拒绝、旧会话迁移和恢复。完整 Rust 测试 482 项通过、27 项忽略；fmt 和严格 Clippy 通过。16 项浏览器回归验证直接选择引擎、无目录入口、失败重试、模型/会话设置、窗口与多会话隔离及深浅/窄布局，类型检查和生产构建通过。此记录仍不代表 Windows 安装包或真实 SSH/JumpServer 验收。

## 2026-12-18：Windows 启动入口修复

用户报告 Claude Code 的 npm 入口无法定位、DSH 找不到命令。旧实现固定查找 Claude 的 cli.js；官方 npm 2.1.341 元数据的 bin 实际为 bin/claude.exe。现读取受支持包的 package.json bin，直接执行原生入口或以 Node 执行 JS，兼容旧版布局和 pnpm 字面相对路径；损坏 shim 不再阻止继续查找其他安装。不执行 cmd/bat 内容，不把请求拼接进 shell。

补充 Windows fnm 的 installation 根目录、nvm 环境目录及 DSH 常见桌面命令目录，优先使用 USERPROFILE。DSH 按[官方桌面命令](https://github.com/deepseek-ai/deepseek-harness/blob/master/apps/desktop/cli/dsh.cmd)的固定资源布局转换为 Electron Node 模式与 ASAR CLI 参数，将必要的模式标志传给 helper 子进程；ASAR 内部入口不使用普通文件存在检查。缺命令时显示官方 Manage dsh Command 安装入口，检测状态保留路径解析原因。此兼容不读取桌面端认证，不保证 SDK profile 自动复用桌面登录。

验证：完整 Rust 测试 489 项通过、27 项既有场景忽略；新增 6 项回归覆盖新版 npm 原生 bin、旧 JS、pnpm、空格/特殊字符路径、未知批处理拒绝、越界 manifest 拒绝、Windows 版本目录和 DSH ASAR 启动参数。fmt 与严格 Clippy 通过；Node 协议 17 项通过，包含 helper 的 Electron 模式传递；helper 构建、TypeScript 检查和前端生产构建通过。使用 /tmp 独立最小 crate 引用真实 discovery/entrypoint/types 源文件，以 rustup stable 的 x86_64-pc-windows-msvc 目标完成含测试代码的 cargo check；只验证这些模块的 Windows 条件编译，不等同于完整 Windows 包编译或执行。OpenSpec 严格校验通过。

此次环境为 macOS，未执行真实 Windows 的 Claude/DSH 安装包启动、模型多轮和桌面命令 SDK 初始化；平台实机验收继续由变更中的 6.3 跟踪。

## 助手输入框拼音回车修复

原输入框仅检查键盘事件的 isComposing；现同时维护 compositionstart/end 状态，并检查输入法键码 229，失焦时清除组合状态。确认拼音或候选的回车不发送、不清空草稿、不阻止输入法的默认行为；普通回车发送、Shift+回车换行保持。

新增 6 项浏览器模拟回归，分别在内置与 Codex 模式验证组合输入期间原生标志缺失、原生 isComposing、compositionend 提前发生但键码仍为 229；断言既有草稿保留、无请求发送、随后完成文字输入且只发送一次完整消息，以及 Shift+回车换行。完整助手浏览器 28 项通过，包含既有深浅色、窄布局、三种停靠和键盘焦点检查；TypeScript 检查、前端生产构建、OpenSpec 严格校验通过。此改动不改变外观；浏览器合成事件不能代替 Windows/macOS 原生拼音输入法的实机验收。

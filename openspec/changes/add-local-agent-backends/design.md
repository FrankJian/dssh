# 本地 Agent 接入设计

## Context

目标见 [proposal.md](proposal.md)，行为要求见 [增量规格](specs/assistant-local-agents/spec.md)。实现与实际验证边界见[验证记录](../../../docs/verification/assistant-local-agents.md)，安装包验收独立跟踪。

源码中 `ai/agent.rs` 驱动模型 API 循环，`AiManager` 管理 run、批准和问答通道；`useAiChat.ts` 维护多对话、事件卡和保存；`AiConversation.selection` 仅描述 API provider/model。变更前外部 Agent 没有会话映射或进程管理入口。现有终端 Agent 提醒只识别终端输出，不能承担双向对话协议。

本次实现使用 Claude Code 2.1.341 / SDK 0.3.347、Codex 0.173.0、DSH 0.2.2-rc.5 作为最低兼容基线。Claude/Codex 已完成真实 CLI 和发布 helper 的双轮恢复；DSH 完成 SDK 初始化及错误路径，真实模型与安装包验证尚未完成。认证文件由 CLI 自己管理，应用不读取或复制。

## Goals / Non-Goals

**Goals**

- 将已安装 Agent 作为用户当前对话的执行引擎，复用现有助手布局和过程呈现。
- 每个适配器以经过验证的真实协议提供会话、输出、批准和取消，后端对能力缺口给出明确状态。
- 本地工作目录由后端在应用数据目录中按对话和引擎自动分配，SSH 操作通过 Duo SSH 工具桥接。

**Non-Goals**

- 本变更不部署远端 Docker Runtime，不自动安装或升级 Agent，不管理用户其他 CLI 会话。
- 首期不自动让内置 Agent 将任务分派给多个本地 Agent，不提供任意 shell 命令模板适配器。
- 本地执行不宣称具备 Docker 级隔离，不承诺各引擎的 Skill、插件、MCP 和全部 slash command 都有统一 UI。

## Decisions

### 1. 后端选择独立于模型服务

引入带类型的对话 backend 引用，`api` 沿用 provider/model，`localAgent` 引用本地配置、工作目录和原生 session。旧对话缺省为 API 后端。API 的温度、最大轮次和上下文压缩不套用给本地引擎，其上下文由引擎维护。

API 后端的界面显示名称为“内置”，兼容标识 `api` 和已保存配置保持原值。输入区将模型/推理与引擎/发送分行分组；发送位于右侧固定列，左侧控件允许按可用宽度排列。Agent 设置的开关和权限信息沿同一行对齐；保存与新会话确认使用对应动作名称。

输入框的回车发送同时检查组件组合输入标记、原生 isComposing 与输入法键码 229，组合输入期间不 preventDefault，让输入法完成候选确认；compositionend 和失焦清除组合状态。内置与本地引擎共用此逻辑，普通回车发送和 Shift+回车换行保持。

UI 在现有助手输入区选择引擎，当前引擎支持的模型列表由适配器提供；无可靠列表时允许引擎默认值及经校验的显式模型。模型配置页新增本地 Agent 分组，包含检测、程序路径和状态。工作目录为 `<appData>/local-agent-workspaces/<conversation>/<engine>`，新建对话选择引擎后直接切换，不弹出目录选择；“Agent 设置”保留模型与会话重置。新建本地对话无需 API key。API 标题生成和本地固定问候捷径仅用于 API 模式，本地模式直接传给选定引擎。标题初期由首条用户消息生成可编辑本地标题，避免偷偷使用另一模型 API。

前端只提交 engine/model 选择，实际目录由后端确认对话归属后准备。启动环境的 PWD 与专属目录一致，清除外层 INIT_CWD/PROJECT_CWD，并通过 GIT_CEILING_DIRECTORIES 限制默认 Git 向上查找；不修改父进程的环境。

更换引擎创建新原生会话并保留已有可见历史分界。可见上下文传递必须确认，不传递隐藏过程、凭据或原生会话文件。专属目录在重启和后续请求中复用，不同对话和引擎分开。旧会话中的手动目录在启动时切换到专属目录并重置原生会话引用，保留可见历史和原目录文件，不自动转交旧请求。目录缺失时重建，失败时报告错误；不回退到进程当前目录或用户主目录。

### 2. 三个显式适配器

| 引擎 | 接入接口 | 实施验证重点 |
| --- | --- | --- |
| Codex | `codex app-server --listen stdio://` | initialize、thread/start/resume、turn/start/interrupt、事件、执行前批准与用户输入 |
| Claude Code | 官方 Agent SDK 指定已安装 CLI 路径，双向流式交互 | 多轮输入、canUseTool/执行前 hooks、AskUserQuestion、interrupt 和明确 session resume |
| DSH | DeepSeek Harness SDK stdio JSON-RPC runtime | initialize、session 方法、approvalRequests、用户提问、恢复与取消 |

Claude SDK 宿主采用固定版本 0.3.347 的 Node helper，Rust 管理其进程与协议，显式传入本机 CLI 路径。Node >=18.14 由本机安装/已知目录/手动路径解析，发布包包含构建后的 helper 和 SDK 许可，不附带 Node 二进制；未满足依赖显示需要配置。打包时应解决 helper 的受支持 Node 运行时，不能假设 Finder 启动应用就拥有终端的 Node/PATH，也不能在线下载未固定的依赖。若无法提供该宿主，可评估按固定 CLI 版本实现相同双向协议，但必须重新验证全部能力后再改变选择。

DSH 的普通 headless 输出不是可交互批准通道。须验证已安装版本的 SDK runtime/profile 及插件实际存在，按用户明确配置的 profile 启动；缺组件显示“需要配置”。不能仅凭网上最新协议推定本机安装包已支持，不自动修改用户 profile 或安装插件。

DSH 模型选择使用共享可搜索菜单。后端在阻塞工作线程读取 `$DSH_HOME`（未设置时为 `~/.dsh`）中所选 Profile 的 `cordis.yml` / `cordis.patch.yml`，只投影显式 `llm-pi-ai` 服务商的模型 ID 与显示名称；单文件限制 2 MiB，列表最多 2000 项。读取不执行 CLI、不初始化 Profile、不查询在线模型及认证文件。动态插件内置目录和其他配置组合不在离线读取范围，保留默认与手动输入，已有未知模型不被自动清除。会话与全局设置复用同一控件，选择值为完整 provider/model；模型 ID 内可含斜线。更换模型继续通过现有会话切换和历史传递边界。

通用层仅统一事件与生命周期，协议字段及版本差异留在适配器中。首个实施阶段先形成三引擎兼容矩阵及本地握手证据，再锁定最低版本、helper 依赖和参数。

技术依据为 [Codex app-server](https://developers.openai.com/codex/app-server)、[Claude SDK 会话输入](https://code.claude.com/docs/en/agent-sdk/streaming-vs-single-mode)、[Claude SDK 批准和提问](https://code.claude.com/docs/en/agent-sdk/user-input)、[DSH SDK server](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/sdk/server/README.md) 和 [DSH protocol](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/sdk/protocol/README.md)。这些是调研依据，尚非三端联调证据。

### 3. 安装发现与进程归属

Rust 负责查找 PATH 和已知安装目录，并接受显式路径。探测有时间、输出和进程数上限，仅运行版本与不会初始化配置的帮助命令；配置检查与会话初始化发生在用户选择使用后。安装状态、协议状态和认证状态分开维护，无法无副作用确认认证时标为待启动检查。

启动使用固定 argv 和独立 stdin/stdout/stderr，提示词不拼入 shell。Windows 依据已知包的 package.json bin 识别 npm shim 的原生或 JS 入口，兼容 pnpm 的字面相对包路径，通过参数数组执行；拒绝任意命令字符串。补充 Windows fnm/nvm 与桌面版 DSH 的常见命令目录。DSH 官方 resources/runtime/cli/bin/dsh.cmd 按固定资源布局转换为 Electron + --expose-internals + ASAR CLI 路径，ELECTRON_RUN_AS_NODE=1 作为独立布尔启动标志穿过 helper；不执行批处理内容、不提取桌面登录凭据。未知布局不自动降级执行 shell。macOS 覆盖 GUI PATH 与应用签名/打包资源定位。可执行文件在启动前重新校验；专属目录由后端准备，各级不允许文件或链接占用；Unix 新目录使用 0700，Windows 沿用用户应用数据目录的访问权限。

每个本地对话拥有独立受管进程/会话，通用管理器复用窗口和 run 归属规则。Unix 使用进程组，Windows 使用 Job Object 或等价的后代清理。协议取消有界，随后关闭输入、正常退出、强制清理。窗口关闭、清空/删除对话及异常退出回收桥接。客户端重启后只恢复原生会话记录，不自动续跑中断请求。

### 4. 有序事件与持续交互

扩展助手事件契约，使文字 delta、工具生命周期、提问和最终答复均有稳定消息标识及序号，按 run 归属发送。Rust 持续消费 helper 协议 stdout，helper 在后台有界读取 CLI stderr，不能在等待 turn 结果时停止读取反向请求。stdout 按协议分帧，设定帧大小、缓冲区和日志上限。完成帧与 delta 去重，进程退出不能冒充工具成功。

沿用现有问答卡、批准卡和过程折叠，问题始终允许自由输入。迟到决定按原请求状态拒绝，不把旧回答用到新运行。中断时保留已确认的部分文本与工具状态，未完成结果显示为中断/未知。

### 5. 执行前批准是适配器兼容门槛

原生默认权限或用户已配置的自动允许规则不能代替 Duo SSH 的逐次远端批准。启动会话使用本次明确的权限策略，通过官方执行前 hooks/批准 RPC 对命令、写入和破坏性工具统一送审，并覆盖子 Agent 的工具。未知工具、安全相关字段不足或无法阻止先执行后通知的版本，拒绝该操作并说明。

每个批准绑定可执行配置快照、工作目录、窗口、conversation、run 和调用 ID。批准是一次性的。取消、归属变化及客户端断开立即使待批准动作失效。外部引擎问答和错误同样经过校验和脱敏。

该门槛必须通过“用户原生配置含自动允许时仍能阻止写入/远端命令”的负向测试验证。若某引擎无法覆盖，保持该适配器未就绪，不启用跳过权限参数作为降级。Codex 启动先列出本次固定 hook，只在会话配置中信任其当前 hash，并再次验证 thread 中策略已启用；批准使用非阻断空对象，拒绝返回 deny，失败阻断。沙箱为 workspace-write，原生额外提权仍走用户批准。

### 6. 应用工具桥接

抽取现有 `tools.rs`、terminal、background 和 JumpServer 的可复用工具边界，内置和外部 Agent 共用参数检查、目标解析、确认、TOFU 和会话归属。首期桥接服务器列表、终端列表/读取/输入、后台连接、SSH exec 及 JumpServer 查询/直连。其他应用快捷动作按适配能力显式列出，不承诺所有原生工具互通。

采用受管 stdio MCP helper 连接 Rust 私有 IPC，外部引擎通过其会话内临时 MCP 配置加载。配置仅为本次启动提供，不改用户全局 MCP 配置。IPC 授权是短期随机能力，只能访问绑定 conversation/run 的工具，初始化材料经受控管道传递；服务不开放无认证公共端口。MCP helper 退出或 run 取消撤销授权。

桥接调用不接受模型提供的归属作为授权依据。批准仅由后端执行一次，外部引擎如果还需原生批准，不能将一次确认扩大为后续所有工具许可。内置可信登录/主机信任界面仍由 Duo SSH 展示。当前终端内容仅在实际读取工具触发时提供，连接密码、私钥和 API key 不进入外部 Agent。

### 7. 认证与诊断

用户显式使用本地引擎即选择该引擎现有认证和配置。应用不读取、复制或展示其认证文件，不把 Duo SSH 保存的 API 密钥自动注入外部进程。缺登录时给出官方登录入口，经用户操作启动认证，结果仍以引擎检查为准。

stderr 和协议错误可包含任意敏感内容。应用自身持有的秘密经过现有脱敏器，外部引擎输出再采用结构化允许字段和敏感格式过滤，禁用未经筛选的 raw dump。错误详情包含引擎、版本、阶段、退出状态和有界安全片段，不记录完整环境与提示词。

## Risks / Trade-offs

- CLI 和 SDK 版本快速变化 → 固定支持矩阵，握手/协议回归及明确不兼容状态。
- 用户原生 hooks/MCP 会执行代码且可能扩大权限 → 启动时明确生效配置，批准覆盖工具执行前边界，受管桥接只授予本对话能力。
- 本地模型输出和外部工具流量包含秘密 → UI 显示和诊断分别校验，隐藏认证流，不以敏感词过滤替代访问控制。
- Node/helper 增加安装包复杂度 → 首阶段同时验证 macOS/Windows 打包及无终端环境启动，不将开发机 PATH 当发行依赖。
- 各会话默认工作目录分开 → 不进入用户已有项目目录；目录分开不等于容器级文件系统隔离，显式访问其他位置仍经过原生工具权限和逐次批准。
- 取消时远端命令可能已执行 → 标记未知结果，先观察真实状态，再由用户决定是否重试。

## Migration Plan

新增编号迁移保存 backend 配置和精确原生会话引用，旧对话和 API 模型服务保持兼容读取。恢复记录含引擎种类及版本，不扫描认领外部会话。SQLite 与 API 导入导出既有语义保留，本地可执行路径和原生 session 不夹带到原模型服务导出。回滚不删除原生会话文件或外部工作目录。

按兼容性探测、进程/协议、会话/UI、批准与工具桥接顺序实施。每引擎的真实任务、拒绝、取消和恢复全部验收后才标记可用，三引擎发布状态分别记录。

## 已确定的运行边界

- 兼容基线与 Node 依赖见上文；版本探测 5s，输出 4 KiB，禁止发现时初始化 profile。
- 进程并发上限为全应用 4 个；每对话仍通过 AiManager 互斥并绑定所属窗口。
- 单帧 1 MiB、单轮文本 2 MiB、待交互 32；权限参数最大 128 KiB，超出时拒绝，不截断后批准。
- 协议取消宽限 500ms，管道写入 5s；发布包和 Windows 验收继续在任务文件跟踪。

## 会话权限与侧栏空间
沿用面板宽度存储键，按窗口实时裁剪。工具权限取发送时的会话覆盖值或默认偏好。Bypass 只在当前面板的当前对话明确授权，不写入持久化配置。后端按实际工具与参数判断，未知风险要求确认，定时巡检保持逐次审批。认证、锁定、工具白名单及只读约束独立执行。

## 代码块
复用助手 Markdown 渲染、编辑器主题色与应用剪贴板服务。代码块只渲染文本与高亮标记，复制使用原文，长行仅在块内滚动。高亮模块按需加载，超长内容直接显示原文。

## 终端回复阅读
沿用应用系统字体和编辑器等宽字体，正文 14px、章节 15–18px、代码 13px、语言标签 12px。通过间距区分正文和命令，命令使用终端图标，复制沿用 IconButton，反馈留在原位。参考 Apple Design 技能的 Typography、Layout、Buttons 和 Feedback。颜色复用 bg-panel、text-base、text-strong、text-muted、accent-strong 和编辑器主题变量，避免在内容上叠加透明玻璃。

```text
宽  章节标题                   窄  章节标题
    终端图标  ls     Bash  复制     终端图标 ls Bash 复制
    目录输出               复制     目录输出 ↔    复制
```

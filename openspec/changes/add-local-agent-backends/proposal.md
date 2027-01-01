# 本地 Agent 作为助手后端

## Why

Duo SSH 的助手目前由内置 Agent 循环调用模型 API，用户已安装并配置的 Claude Code、Codex 和 DeepSeek Harness 无法直接在助手面板接管多轮对话。增加本地 Agent 后端后，用户可以在现有助手里选择引擎，使用它自己的登录、模型和上下文管理能力。

## What Changes

- 检测本机 Claude Code、Codex、DeepSeek Harness（dsh）的路径、版本和协议能力，允许手动指定可执行文件并重新检测。
- 在助手中选择“内置”助手或本地 Agent 和该引擎实际支持的模型；后端自动分配各对话和引擎的专属工作目录，本地 Agent 由 Rust 管理的后台进程提供对话。
- 接入流式回复、工具过程、用户提问、操作批准、取消与指定会话恢复，绑定对话和窗口归属。
- 本地 Agent 沿用用户已有认证和模型配置，登录通过相应工具的官方流程完成，界面区分安装、协议兼容和认证状态。
- 为本地 Agent 提供会话受限的 Duo SSH 工具桥接，访问服务器、终端与 JumpServer 时经过既有后端授权和连接池。
- 新对话可直接选本地 Agent；已有对话切换引擎时建立新引擎会话，仅在用户确认后传递可见上下文。
- 本变更已进入实施；源码、协议/组件回归与真实安装包验收分别记录。安装成功不代表协议、审批或恢复已经可用。

## Capabilities

### New Capabilities

- `assistant-local-agents`：本地引擎发现与选择、进程和多轮会话、流式交互、审批、应用工具桥接、取消恢复与诊断。

### Modified Capabilities

无。现有模型服务与后台 SSH 会话契约继续生效，本地 Agent 的引擎配置通过独立对象引用，新增运行和桥接语义由新能力维护。

## Impact

- 涉及 `src/ai/`、`src/models/ai.ts`、`src/services/aiService.ts`，以及 Rust 的 `ai/`、`commands/ai.rs`、DTO、命令注册和编号迁移。
- 复用 `AiManager` 的窗口/对话归属，现有审批和问答卡、过程折叠及 SSH/JMS 工具执行层。工具定义和派发需从内置循环中提取可复用边界。
- Codex 拟使用 app-server，Claude Code 拟使用官方 Agent SDK 指定本机 CLI，DSH 拟使用 SDK JSON-RPC。准确依赖、版本与跨平台启动参数在兼容验证后锁定。
- 与 `add-remote-agent-workspace` 的远端 Docker Runtime 规划独立，与终端 Agent 提醒变更复用展示原则，不改其终端检测协议。
- 实施与 macOS/Windows 真实客户端验收分别记录，具体证据见使用指南链接的验证记录。

本次增量同时调整共用助手侧栏的宽度限制，为内置与本地引擎提供按对话选择审批策略的入口。

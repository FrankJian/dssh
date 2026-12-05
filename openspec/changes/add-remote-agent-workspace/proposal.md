# 远程 Agent 工作区

## Why

Duo SSH 已有本地智能助手及经批准操作 SSH 会话的能力，但尚不具备在远端隔离工作区内运行 Agent、部署 Skill/MCP 和持久恢复对话的产品契约。新增远程 Agent，让用户通过同一客户端管理远端任务环境和多轮交互，无需在宿主机额外部署管理服务。

## What Changes

- **审查稿，尚未实施**：用户已确认首版主要处理沙箱工作区任务；其余细化行为是本变更提出的方案，待审查，不表示用户已经逐项确认。未决问题集中维护于 [design.md](design.md#open-questions)。
- 引入 Agent 配置、运行实例、会话、单次运行和审批请求五类对象，避免将 Agent、容器和 SDK 会话混为一体。
- 支持版本化 Agent 指令、模型服务引用及 Skill/MCP 配置；保存配置不触发部署，凭据只保存后端引用。
- 首版仅通过已有 SSH 连接管理 Docker 运行实例；一个实例绑定一个工作区，多个会话共享文件但上下文独立，同实例串行执行。
- 支持流式对话、工具过程、逐次审批、取消、断线补取和指定会话恢复；外部操作结果不确定时不自动重放。
- 远端工作文件和 SDK 会话记录持久化，配置同步可重试；停止、删除配置、删除会话、销毁实例和删除数据分别处理。
- 采用 SSH 隧道内的 Runtime 通信，复用现有连接池、TOFU 和错误边界；远端容器内允许常驻 Runtime，宿主机不新增调度守护进程。
- 不纳入宿主机运维通道、本机 Agent、多 Agent 协作、多客户端协作控制、Kubernetes 和物理目录运行。MCP 可调用授权业务服务，但不得借此获得宿主机管理能力。

## Capabilities

### New Capabilities

- `remote-agent-config`: Agent 配置及版本、Skill/MCP 定义来源、模型兼容性与凭据引用。
- `remote-agent-runtime`: Docker 实例部署、隔离、配置同步、持久资源、发现和清理。
- `remote-agent-sessions`: 对话与运行归属、串行控制、事件恢复、审批、取消及重启恢复。

### Modified Capabilities

无。远程 Agent 是独立执行模式，不改变现有 `assistant-sessions` 的 PTY 归属、接管和回收语义，也不把 `assistant-model-config` 的三协议支持自动扩展为远端 SDK 的兼容承诺；既有工作区布局规则保持适用。

## Impact

- 未来涉及 `src/ai/`、Rust 新增远程 Agent 管理模块、`ssh/connection_pool.rs` 的通道复用、编号 SQLite 迁移、DTO 和服务层；本变更当前仅新增规划文档。
- 新增可独立构建和固定版本的远端镜像、Python Runtime、Agent SDK 及 Skill/MCP 依赖描述；具体 SDK/镜像版本待兼容性验证后确定。
- 需要真实 Linux SSH/Docker 主机、公司 LLM 网关和 MCP 服务进行验收；客户端覆盖 macOS/Windows。已有终端、SFTP 和本地助手不得受实例操作影响。
- 新凭据安全存储与项目尚未完成的系统钥匙串迁移有关，但本变更不宣称完成全库迁移，不更改已有配置导入导出语义。

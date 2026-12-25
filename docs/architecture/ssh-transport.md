# SSH 传输与安全边界

从根 AGENTS.md 迁入的连接路径、验证和恢复说明（2026-11-21）。实现机制和常量在本文件及相关源码维护，根规则仅保留编码行为约束。改变外部行为前按 [OpenSpec 流程](../openspec-workflow.md)提出变更。

## 连接、主机身份与凭据

- SSH features acquire transports from `SshConnectionPool` (`ssh/connection_pool.rs`) using a non-secret connection key that includes profile version, authentication kind, and proxy route. Terminal PTY, SFTP subsystem, host tools / AI exec, and all forwarding modes open independent channels on the shared transport. Channel ownership and limits are explicit; do not bypass the pool with a new ad-hoc connection path.
- Every pooled transport holds the shared `Arc<HostKeyVerifier>` (`ssh/host_keys.rs`, `AppState.host_keys`). **Host keys are verified TOFU** — first use prompts (`ssh://hostkey-prompt` → `HostKeyPrompt` modal → `respond_host_key_prompt`), matches connect silently, a changed key is rejected (`ssh://hostkey-changed`). Never reintroduce an "accept any key" handler.
- SSH terminals auto-reconnect within a 30s grace window with exponential backoff (`ssh/session_manager.rs`, `SessionStatus::Reconnecting`, `cancel_reconnect`); a clean `exit` does not reconnect.
- The pool also performs single-flight transport recovery and emits `ssh://transport-status`; terminal panes still reconnect their shell channel separately. Real-host, low-`MaxSessions`, network-jitter, and cross-platform acceptance remains tracked in TODO.md.
- Never expose SSH passwords, private keys, passphrases, S3 secret keys, API keys, or updater signing keys to the frontend, logs, tests, or commits. Resolve saved credentials in Rust only (currently stored in SQLite; OS-keychain migration is a planned follow-up).
- Destructive or remote-command AI actions require an explicit user approval flow.
- Treat backend error payloads as user-facing errors: use the project `AppError` conventions and normalize Tauri rejections in the frontend service layer.

## 关联文档

- [终端输出与流控](terminal-output-flow-control.md)
- [助手后台会话](assistant-sessions.md)
- [待完成的真实环境验收与凭据存储演进](../../TODO.md)

## 连接性能诊断

共享连接池的诊断快照保留最近完成的握手和认证耗时，单位为微秒。握手包含 TCP / 代理建立、密钥交换和主机身份确认，认证包含密码、私钥和交互式认证的等待。数值均包含用户响应时间，多连接并发时两个阶段可能来自不同连接。该快照不保存目标地址、用户名或凭据，不能把阶段耗时直接解释为网络延迟。

直连与代理路径均启用 TCP_NODELAY，以便小型交互包及时发送。本机回环分片测试中开关两种模式的中位数均约 1.33ms，未观察到可量化的收益。真实网络的 SSH 握手、PTY 和首屏指标仍需在对应平台测量。

已认证 transport 的句柄使用读写锁：申请 session / direct-tcpip 通道、转发请求及连接状态查询共享读锁，避免一个通道等待服务器确认时令独立请求排队。创建、替换和断开 transport 使用写锁，仍等待正在使用句柄的请求结束；排队的写锁也会阻止后续读锁，不能据此保证服务器无响应时的操作延迟。通道数量限制、租约释放、认证和主机身份校验保持原有边界。

## SFTP 删除规划与取消

递归删除在执行前重新校验目标并收集完整计划，保留根目录、主目录、深度与条目上限及符号链接保护。取消检查覆盖目标校验和计划收集，操作入口保留已经到达的取消标记，退出时清理；尚未进入删除阶段时返回已取消及零删除数，删除阶段仍在项目边界处理取消。条目预算在子项排队时检查，已知超限的目录不会再逐项读取所有子项属性。

扫描使用共享 SFTP 会话。当前库的 `read_dir` 在完整读取目录后关闭句柄，因此检查点放在该调用返回之后，避免丢弃进行中的读取而遗留远端目录句柄。取消仍可能等待当前目录读取完成或网络超时，不通过断开其他会话来缩短等待。`READDIR` 后继续读取真实元数据，以处理条目变为符号链接等情况；子项先于父目录的删除顺序保持不变。

## 终端通道数量限制

新终端在已有通道的传输上被服务器拒绝时，从连接池的新获取入口移出该传输，再通过正常主机验证和认证获取新传输，仅重试一次通道打开。原终端、文件工具和转发仍持有原传输。并发拒绝通过条目身份比较保护新的池入口，后续窗口可复用新传输。此过程在 PTY、shell 和输入发送前完成，可能需要再次输入密码或多因子验证码。空传输拒绝、JumpServer 一次性授权和网络错误不触发该回退。

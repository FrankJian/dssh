## Decisions

沿用现有 attention service，以枚举 `interaction | completion` 区分通知；Rust 旧请求缺省为 interaction。系统文案固定，不接收终端正文。所有权、锁定、点击导航及两秒限流保持现有边界。

识别 OSC 9 / OSC 777 中带明确 CLI 标识或已知运行上下文的完成事件（如 `agent-turn-complete` / `task_completed`），并接入 Claude Code 默认使用的 OSC 7501 状态协议。完成状态去重到下一次提交、明确 working 状态或独立交互请求；方向键与重复通知不重发。恢复快照只建立去重基线，不通知。没有完成事件时不根据屏幕静默猜测。

OSC 7501 在 live 输出中处理能力探测，每会话最多每秒应答一次，并匹配 BEL / ST 终止符。新增 `agent_attention_reply` 只接收 sessionId / generation / terminator 枚举，由 Rust 验证可信 WebView、实时 owner、会话代次与连接状态后写入固定能力响应，不接受自定义输入，不走用户作答路径。回放不应答；已启动的 Claude 需重新启动以重新探测。

协议解析对序列、id、app、base64 文本设定大小及字符边界，最多保留 64 个不含正文的状态记录。只将受支持 app 的根 done 作为整轮完成，子任务 done 不推断主任务完成；working / idle / error / clear 清理过期提醒，blocked 的 permission / question / auth 仅提醒用户，不授予权限或回答。未知 app 和无法确认的状态不通知。规则来源为 [Claude 终端文档](https://code.claude.com/docs/en/terminal-config)与[协议定义](https://www.superlogical.com/rex/docs/build/program-status)。

通知偏好继续使用 `dssh.terminal.agentAttention` 的 enabled / desktop，关闭同时清除交互与完成通知。完成通知不显示“需要处理”标签标记，查看或输入清除其目标状态；新交互或完成事件替换会话的旧通知。前台可见终端不弹消息，其他标签显示现有非阻塞浮层，后台窗口按现有授权发送桌面消息。

## Validation limits

Windows 开发版实际排查发现：当前用户会话只有 OSC 7501 能力查询，没有后续状态报告，通知偏好和授权都已开启。因此不能把“实现探测应答”等同于真实 Claude 已启用状态协议。为本机 Claude Code 2.1.357 增加保守屏幕适配：完成摘要（含耗时与 done 时间）必须紧邻完整的空输入框边框与已知模式底栏，NBSP 作为空白处理；运行提示仍在时不判完成。只在内存保留摘要结构的去重键，不包含对话正文，不写入日志或通知载荷。回放建立基线，旧摘要重绘不重新通知，明确运行后允许同形的后续完成。

合成 OSC、模拟原生 IPC 与浏览器交互分别验证。Windows / macOS 正式包、真实 CLI 版本及 tmux / screen 转发需实机验收，不以自动测试代替。

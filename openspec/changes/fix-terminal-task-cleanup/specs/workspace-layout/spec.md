## ADDED Requirements

### Requirement: 终端关闭时核验清理结果
系统 SHALL 在关闭终端时清理所属会话，向调用方报告清理失败。

#### Scenario: Windows 关闭运行中任务
- **WHEN** 用户关闭带前台任务的 Windows 本地终端
- **THEN** 终止该会话的受管进程树并核验活动进程数，无法绑定时检查树终止命令结果。

#### Scenario: SSH 关闭运行中任务
- **WHEN** 用户关闭 SSH 或 JumpServer 终端
- **THEN** 中断并挂断当前通道，限时等候对端退出或关闭响应，未确认时提示风险，保留其他通道。

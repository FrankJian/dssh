## Why

SSH 通道关闭后，忽略中断与挂断的前台任务仍可能存活。

## What Changes

用户主动关闭普通 SSH 标签时直接执行清理，不再选择断开方式，核验并终止所属终端的前台任务。保留其他标签和后台作业。

## Capabilities

### Modified Capabilities
- `workspace-layout`: SSH 终端关闭时的进程隔离与反馈。

## Impact

涉及关闭确认、会话命令和 SSH 通道。无需持久化变更。

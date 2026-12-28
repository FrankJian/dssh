## Why

关闭标签后，Windows 子进程可能残留，SSH 会话也可能在未收到对端响应时报告成功。

## What Changes

- 终止并核验 Windows 会话进程树，检查 SSH 挂断请求与对端响应，反馈清理失败。

## Capabilities

### Modified Capabilities
- `workspace-layout`: 终端关闭时的清理回执。

## Impact

影响终端后端及 Windows 依赖特性，沿用现有关闭接口。

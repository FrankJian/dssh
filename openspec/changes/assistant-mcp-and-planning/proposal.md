## Why

内置助手缺少外部工具入口，用户也需要能保证不执行操作的规划模式。

## What Changes

- 提供会话级规划模式、多服务 MCP、设置页 MCP 管理、HTTP 自定义请求头加密持久化、stdio 和任务草稿。
- 提供引用、附件、指令模板、长期偏好、流式进度和当前会话定时巡检。

- 输入区工具栏按可用宽度排列，模型选择器收起时显示限宽短名。

## Capabilities

### New Capabilities

- `assistant-tool-modes` 支持内置助手工具控制。

### Modified Capabilities

无。

## Impact

涉及助手输入区、发送 DTO、Rust 工具派发与 HTTP 客户端。

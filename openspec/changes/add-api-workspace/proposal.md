# Proposal

## Why
Duo SSH 缺少开发和运维常用的 API 调试工作区，需要切换外部客户端。参考 Bruno 的本地集合与请求编辑流程，在现有主题内提供完整的 HTTP 调试闭环。

## What Changes
- 新增与工具箱同级的独立 API 测试工作区，提供集合、请求切换、参数、认证、请求体和环境变量。
- Rust 原生 HTTP 执行，展示状态、耗时、大小、响应头及正文，支持取消和简单断言。
- 本地保存非敏感请求结构、JSON 导入导出和会话内历史；敏感值仅留内存。

## Capabilities
### New Capabilities
- `api-workspace`: 本地 HTTP 请求组织、执行与验证。
### Modified Capabilities
无。

## Impact
新增前端 api 模块、主导航入口与 Tauri HTTP 命令，复用 reqwest，不修改现有连接配置。

## 用户修订
API 测试改为与工具箱并列的独立工作区，以 Bruno 开源客户端为完整对照，补齐 Collection/Folder 实体、分层配置、pre/post scripts、测试与运行、代码生成和响应工具。原有第一轮基础实现不再代表功能完成，全部未实现能力在 tasks 中跟踪。

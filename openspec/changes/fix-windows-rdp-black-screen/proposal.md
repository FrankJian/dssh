# Proposal

## Why

Windows 上首次连接 RDP 偶发持续黑屏，改变窗口大小后仍无画面，断开再连才恢复。当前连接成功只表示完成 PostConnect，无法证明桌面已经显示。

## What Changes

- 在 Windows 原生客户端区分桌面更新、合成与呈现，针对启动阶段缺失的画面做有限次刷新。
- 保留同一连接、认证策略、锁屏和手动重连语义。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `rdp-workspace` 增加 Windows 初始画面恢复及停止条件。

## Impact

涉及 FreeRDP SDL3 构建适配、原生渲染与回归测试。无需配置迁移或新增 Tauri 接口。

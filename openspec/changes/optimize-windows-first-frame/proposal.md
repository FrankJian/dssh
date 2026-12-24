## Why
Windows 主窗口在 WebView2 准备好前显示空边框，入口还加载多个暂未使用的连接管理界面。

## What Changes
延迟 Windows 主窗口首次显示，慢启动时展示进度环，跳过主窗口的独立工作区检查，减少首屏依赖和新库初始化提交次数。

## Capabilities
### New Capabilities
- `startup-loading`：补充首帧显示和异常恢复约束，衔接 improve-startup-loading。

## Impact
Tauri 主窗口、React 入口、SQLite 初始化及启动回归。保留现有窗口配置、锁屏和凭据边界。

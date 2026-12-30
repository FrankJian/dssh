## Why
本地终端空闲时持续唤醒线程，密集小包触发大量影子屏幕扫描，API 集合检查重复传送全文。

## What Changes
- 按待输出数据调度刷新，合并普通日志的中间检测。
- 集合检查只返回版本，保留显式重载。
- 延迟加载终端创建代码，紧凑保存短输出并减少分发开销。
- Windows 工作区在后台请求 WebView2 低内存模式，按需载入对话历史、壁纸和浏览器界面。

## Capabilities
### New Capabilities
无。
### Modified Capabilities
- startup-loading
- terminal-output
- api-workspace

## Impact
本地 PTY、SSH、Agent 提醒检测、集合文件服务、Windows 工作区窗口和助手首次加载。无存储迁移。

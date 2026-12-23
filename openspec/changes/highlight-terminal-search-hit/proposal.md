## Why
未启用搜索高亮的 Vim 只移动光标，细竖线在密集文本中难以定位。

## What Changes
在备用屏幕中为可确认的当前搜索命中添加本地标记，跟随正向、反向和重复查找。保留原光标、选区和程序输出。

## Capabilities
### New Capabilities
无。

### Modified Capabilities
- `terminal-appearance` 增加全屏终端搜索落点显示约束。

## Impact
仅涉及前端 xterm 显示和隔离回归，不更改远端配置、输入或存储。

## Why
终端滚轮缩放偶发单向失效，中文输入和缩放后可能出现字距异常或残留字符。频繁调整尺寸还会触发昂贵的历史重排。

## What Changes
- 优先处理匹配的终端滚轮快捷键，合并连续变化。
- 隔离中文输入法组合阶段，校准字符网格与首次显示和缩放后的布局。

## Capabilities
### New Capabilities
无。

### Modified Capabilities
- `terminal-appearance` 约束终端缩放、组合输入和画面同步。

## Impact
涉及前端终端实例、样式和浏览器回归。保持现有设置与 PTY 协议。

## 全屏终端搜索落点（原 highlight-terminal-search-hit）

### Why
未启用搜索高亮的 Vim 只移动光标，细竖线在密集文本中难以定位。

### What Changes
在备用屏幕中为可确认的当前搜索命中添加本地标记，跟随正向、反向和重复查找。保留原光标、选区和程序输出。

### Capabilities
#### New Capabilities
无。

#### Modified Capabilities
- `terminal-appearance` 增加全屏终端搜索落点显示约束。

### Impact
仅涉及前端 xterm 显示和隔离回归，不更改远端配置、输入或存储。

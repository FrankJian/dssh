## Why
终端右侧出现白色细长条。xterm 6 已使用内部自绘滚动条，但其外层旧 CSS 仍设 overflow-y: scroll，在本机实际占据额外 11px 原生滚动条槽。
## What Changes
隐藏终端及配色预览外层重复的原生滚动条，保留 xterm 的内部滚动与交互；不改变历史行数或输出处理。
## Capabilities
修复已有显示行为，`skip_specs: true`，不新增产品行为。
## Impact
主题 CSS 和终端隔离验证夹具。验证空终端、历史输出、滚动和深浅外观。

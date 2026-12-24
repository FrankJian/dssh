## Why
彩色输出紧跟控制序列时逐字符处理，大段粘贴反复切片；非基本平面汉字退格后可能残留半个字符。不同浏览器内核需要同步检查输入与网格布局。
## What Changes
- 批量解析普通文本，保证控制序列、输入与回显边界。
- 修复中英混排编辑及显示问题，补充 WebKit 验证。
## Capabilities
### New Capabilities
无。
### Modified Capabilities
- `terminal-output` 约束混合文本处理和输入兼容性。
## Impact
前端终端追踪器、xterm 显示与回归；不改变会话、协议、配置持久化和授权。

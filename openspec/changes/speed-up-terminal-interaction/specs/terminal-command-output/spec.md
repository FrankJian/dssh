## ADDED Requirements

### Requirement: 长行改写开销
命令记录器 SHALL 避免对长行的每次退格或逐字符覆盖都扫描或复制整行，继续按 UTF-8 字节数限制记录。

#### Scenario: 持续输出进度
- **WHEN** 大段 ASCII 后连续退格或回车改写行首
- **THEN** 保留改写结果和未覆盖的尾部，仍排除交互式提示。

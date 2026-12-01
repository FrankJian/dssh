## Why

用户报告 sz/rz 超过约 500 MiB 失败。现有路径没有该硬编码上限，但协议小块导致上传逐块查询元数据和 seek、下载逐块写盘，影响持续传输性能；文件树进度可滚出视口，SFTP 进度可能被编辑视图覆盖。

## What Changes

- sz/rz 不新增应用级文件大小上限；保留协议 32 位字段的安全转换，无法表示的文件建议走 SFTP；总批次仍用 u64。
- sz 下载避免逐协议块的临时分配与队列尾部搬移；不增加主动速率限制，不取消 CRC 与完整性检查。
- 有界缓冲顺序读写，保留远端重定位、文件变化校验、冲突确认和取消。
- 下载完成前刷新缓冲并同步磁盘，失败不得显示成功。
- 文件树和 SFTP 共用固定可见的进度条，显示名称、字节、百分比及取消；未知大小显示不定进度。

## Capabilities

### New Capabilities

### Modified Capabilities

- `terminal-file-transfer`: 大文件协议边界及有界读写。
- `sftp-workspace`: 文件列表、编辑模式下视口内的传输进度。

## Impact

Rust SSH ZMODEM IO 与测试、React 文件管理进度组件和布局。不更改 Tauri DTO、持久化配置或 SFTP 文件大小边界。用户已撤销最初提出的 3 GiB 上限；真实 Windows/lrzsz 网络验收单独记录。

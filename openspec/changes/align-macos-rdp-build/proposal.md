## Why

CI #169 将面向 macOS 26 的依赖链接进目标为 12 的 RDP 客户端，完整包的系统要求与依赖不一致。

## What Changes

- **BREAKING** 含 RDP 的 macOS 安装包最低要求调整为 26.0。
- 固定打包环境和 OpenSSL 3，清理原生测试、Rust 和前端构建警告。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `rdp-workspace` 完整包的部署版本和依赖选择。

## Impact

仅更新完整包的系统要求。旧系统用户应保留原版本，发布前需检查更新分发。

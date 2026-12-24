## ADDED Requirements

### Requirement: macOS 完整包兼容性

含 RDP 的 macOS 安装包 SHALL 声明最低系统 26.0，使用相同目标编译原生客户端及 SDL_ttf，并使用 OpenSSL 3。

#### Scenario: 多版本并存

- **WHEN** 构建机同时提供 OpenSSL 3 和 4
- **THEN** 完整包使用 OpenSSL 3 的头文件和静态库

#### Scenario: 缺失依赖

- **WHEN** 只有 OpenSSL 4
- **THEN** 构建失败并指出缺失依赖

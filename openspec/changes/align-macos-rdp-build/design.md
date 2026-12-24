## Context

CI 和 Release 共享 RDP 构建脚本，旧 CMake 缓存可能保留 OpenSSL 4。

## Goals / Non-Goals

统一完整包部署目标，保留开发构建、Windows 链接策略及 TLS 验证。

## Decisions

以 tauri.rdp.conf.json 为版本来源，Tauri CLI 和两次 CMake 配置共用。两条打包流水线固定 macos-26。明确提供 OpenSSL 3 的头文件及两个静态库，缺失时停止构建。

## Risks / Trade-offs

旧系统无法运行新完整包。发布前检查旧客户端更新路径。保留上游告警，依赖升级后复查。

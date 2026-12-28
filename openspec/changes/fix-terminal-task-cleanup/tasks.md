## 1. 实施
- [x] 1.1 Windows 会话进程树终止与核验
- [x] 1.2 SSH 限时关闭与清理错误回传

## 2. 验证
- [x] 2.1 回归测试、格式、Clippy、Rust 测试及 OpenSpec 校验
- [ ] 2.2 安装包及真实 SSH / JumpServer 前台任务、共享连接验收

Windows 本机 CMD 前台子进程与 Shell 清空回归通过，SSH 回执使用模拟事件。cargo fmt --check、严格 Clippy 和变更严格校验通过。沙箱内两项文件权限测试失败，获准在沙箱外重跑 cargo test --offline --quiet 后 530 通过、24 忽略、0 失败。

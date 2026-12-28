## 1. 实施
- [x] 1.1 Windows 主窗口首次显示与异常兜底
- [x] 1.2 拆分可选模块并合并初始建表事务
- [x] 1.3 校验构建、入口体积、相关回归和规格
- [ ] 1.4 Windows 安装版冷暖启动、锁屏、深浅配色及独立窗口验收 [Windows 11 验收](../../../docs/verification/windows-installer-2026-12-28.md)中，已验首次启动、深浅切换、重启恢复和独立窗口，锁屏及首帧时序待验。
- [x] 1.5 慢启动时显示进度环并验证减少动态效果与重试

## 验证记录

- 生产入口静态 JS 从 759,051 降到 670,208 字节，gzip 从 231,253 降到 208,590 字节。统计不含 HTML 和 CSS。
- 类型检查、生产构建、startup、connection-library、sidebar、browser、workspace-tabs 和 sftp 回归通过。Rust 格式、严格 Clippy 和 cargo test 通过，510 项通过，23 项忽略。
- 构建后运行 `node --test tests/startup/main-window.test.mjs`。Chromium 模拟 IPC 覆盖宽窄、深浅、自定义色、减少动态效果、锁屏焦点、键盘重试、加载延迟和首次打开连接管理。
- Windows 调试程序使用隔离标识、本地服务和生产前端。两次复启动通过进程窗口标题观察到主窗口约 0.68 秒出现。另将入口 JS 延迟 1.5 秒，WebView2 记录到进度环在工作区前绘制并使用 ui-spin。无同条件旧版耗时对照，不能推断安装版提速比例。WebView2 初始化至 HTML 可用前不显示网页动画。

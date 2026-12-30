# Tasks

## 1. Windows 原生客户端

- [x] 1.1 记录有效桌面更新与最终呈现结果，原生测试注入首次呈现失败，确认空白重绘不会误判成功。
- [x] 1.2 接入有界刷新与本地整帧重绘，使用可控时钟和模拟刷新回调验证空闲、持续事件、服务端不支持、窗口隐藏、锁屏、断开和达到上限。
- [x] 1.3 接入固定版本构建与测试目标，运行 pnpm rdp:build、pnpm test:rdp-build 和 pnpm test:rdp-worker，核对适配锚点、渲染及会话回归。

## 2. 实机验收

- [ ] 2.1 在 Windows 完整包上连接真实 Windows Server，分别以固定和动态分辨率重复冷启动与重连，记录各阶段结果和黑屏次数，确认恢复时连接未更换、锁屏时窗口未露出。未复现时明确标注。

## 验证记录

本机 macOS 的 pnpm rdp:build 通过，包括首帧时钟、模拟提交失败、窗口尺寸变化与像素回归。pnpm test:rdp-build（9 项）、pnpm test:rdp（6 项）、pnpm test:rdp-worker（7 项）、pnpm exec tsc --noEmit 和 pnpm build 通过。链接器提示本地部分依赖构建版本高于 macOS 目标版本，Vite 提示部分分块较大。当前未构建 Windows 包，未连接真实 Windows Server，无法判定现场根因或恢复率。

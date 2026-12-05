# Proposal

## Why

用户希望 Duo SSH 具有 macOS 27 液态玻璃质感。现有 CSS 磨砂不能透出桌面，旧原生材质方案对 NSGlassEffectView 的私有 API 判断已过时；本次更新并实施该变更。

## What Changes

- 升级 Tauri 核心、API、CLI、build 及配套 dialog 到最新稳定版，更新锁文件。
- 重整标题栏、导航、标签与浮层的语义材质、圆角和层次，保留深浅外观及自定义应用配色。
- 外观设置增加默认关闭的原生玻璃 off/window 及 low/medium/high 强度，保存并跨窗口同步。
- macOS 26+ 使用原生 Liquid Glass，旧 macOS 回退 Vibrancy；Windows 11 使用 Mica，不支持或减少透明度时回退实色。
- 内容表面保持原有背景配置；实现与实机发布验收分开记录，不以自动测试替代两平台验收。

## Capabilities

### New Capabilities

- `native-window-material`：原生材质偏好、能力探测、跨窗口同步、内容隔离及液态玻璃控制层。

### Modified Capabilities

无。

## Impact

影响全局主题、外观设置、Tauri 窗口创建、Rust 命令/DTO、前端服务及依赖锁文件。通过 GitHub Releases 分发；Tauri 2.13 透明窗口不再需要旧 macos-private-api 特性或配置开关，Mac App Store 分发兼容性仍未验收。见 [design.md](design.md)。

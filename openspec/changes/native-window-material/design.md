# Design

## Context

现有 React 控件由统一语义 token 与 is-glass-chrome/is-glass-overlay 管理。窗口未启用透明。沿用这些边界，避免重新实现终端或工作区。

## Goals / Non-Goals

- 控制层采用柔和玻璃、嵌套圆角和轻高光，内容层保持稳定；不改变 SSH、授权、会话和终端配色语义。
- 原生模式默认 off，保持已有配置兼容；应用内视觉刷新始终可用。
- 不引入持续折射动画、全屏模糊、Acrylic 高级开关或分区原生视图。

## Decisions

1. Tauri 使用最新稳定 2.13.0，build 2.8.0，API/CLI 2.13.0，dialog 2.9.0，保留其他插件已是最新的版本。
2. 主窗口、独立工作台和独立浏览器以透明窗口创建。off 时 HTML 底板不透明；window 时仅清空 html/body/root 祖先，每个窗口外壳绘制一次由 bg-app 派生的半透明底色，再叠加 chrome。避免系统 Regular 玻璃把深色导航抬亮成灰色；三档强度的底色不透明度为 94%/88%/82%。无需修改透明创建属性即可运行时切换系统材质。
3. Rust 命令只作用调用窗口，DTO camelCase；能力结果含可用性、材质类型、减少透明度和原因。macOS 26+ 选择 LiquidGlassRegular，旧版选择 UnderWindowBackground；Windows 11/DWM 支持时选择 Mica。不暴露任意平台材质或跨窗口句柄。
4. 系统减少透明度/高对比与前端媒体查询共同阻止材质。能力在启动、窗口重新聚焦、媒体查询变化及偏好切换时重查；错误恢复实色并在设置显示。异步施加串行化，旧响应不能覆盖新选择。
5. 偏好使用 dssh.appearance.glassMode / glassIntensity，本机存储和 storage 同步；清空存储恢复默认。主题变化重施加。强度只控制 chrome tint，不改终端 alpha 或强迫 WebGL 透明。
6. 设置复用 SegmentedControl。UI 不展示常驻技术说明，仅在不可用或失败时说明原因。主/独立窗口共享 hook；成功施加后才置 data-window-material=window。最大化/全屏外壳无圆角。
7. 复用全局 token，圆角与高光克制，不给长列表、终端、Monaco 或原生浏览器内容追加 backdrop-filter。嵌套模糊上限两层。减少透明度、不支持滤镜及 forced-colors 时使用实色回退。

## Risks / Trade-offs

- 透明创建可能改变缩放、首帧和系统预览 → 原生手工验证保留为发布门槛；出现不可接受回归时不发布。
- Liquid Glass 的系统效果并不自动把 HTML 控件变成原生 AppKit 控件 → 应用控件依靠一致的语义样式贴合，不承诺逐像素复制。
- Tauri 2.13 已默认提供透明窗口相关能力，旧 macos-private-api 特性和配置是冗余声明；保留单侧声明会使另一平台的直接 Cargo 检查失败 → 同时移除旧特性和开关，继续现有 GitHub Releases 路线，Mac App Store 兼容性另行验收。
- Windows 本机不可用 → 运行可行的静态/模拟验证，保留 Windows 安装包、多 DPI 与性能验收未完成。

## Migration Plan

无数据库迁移。新偏好默认 off，已有应用配色、终端背景、导入导出不变。关闭原生玻璃可立即恢复实色；回滚代码及依赖锁文件不影响业务数据。

# 液态玻璃与原生窗口材质验证

日期：2026-12-05。实现与待验收工作唯一维护于 [native-window-material 任务](../../openspec/changes/native-window-material/tasks.md)，本文记录实际证据，不代表已发布。

## 环境与版本

- 本机 macOS 27.2.1，Apple Silicon。
- Tauri Rust/API/CLI 2.13.0，tauri-build 2.8.0，dialog 2.9.0；从 npm/crates.io 核对稳定版本，未采用 3.0 alpha。两个锁文件已更新。
- 原生验收使用独立应用标识 `com.dssh.glassqa` 的未签名 debug .app，不使用正式应用配置、数据库或 SSH 会话。原生材质默认关闭，入口「设置 → 外观 → 液态玻璃」。

## 自动验证

- TypeScript 类型检查与生产构建通过。构建仍有较大 chunk 提示，无构建错误。
- `pnpm test:appearance` 9 项通过：配色对比度、偏好容错、串行施加、旧响应隔离、失败清理、减少透明度与卸载保护。
- 工作区标签逻辑 12 项、终端主题 16 项通过；终端渲染和背景设置路径未修改。
- Playwright 35 项通过：玻璃设置与跨窗口同步/失败恢复、浅深外观与 1280/620 宽度、标签宽度/关闭/拖拽/分组、标题栏原生拖动区域。最终重试按钮及自定义蓝紫配色矩阵额外复验 4 项通过。
- 目视检查隔离浏览器的浅色默认配色、深色默认及自定义蓝紫配色、宽窄设置与工作区截图。未向内容区域添加 backdrop-filter；焦点、选中、错误与不可用状态均覆盖。
- Rust `cargo fmt --check`、`cargo clippy --all-targets -- -D warnings` 通过；`cargo test` 为 332 通过、8 忽略、0 失败。
- OpenSpec 全量严格校验 34 项通过。变更文件空白检查通过。

## macOS 原生观察

通过本机 UI 操作真实 debug .app，观察到：

- 原生玻璃开启/关闭正常，无设置错误；开启后 chrome 呈现系统材质，关闭回到应用底板。
- 浅色、深色、适中和通透切换正常，正文与设置文字保持可读；未做最不利合成背景的量化对比度测量。
- 将空编辑器工作台拆为独立窗口成功；独立窗口读取现有深色偏好，在独立窗口开启玻璃并改为浅色后，主窗口同步为浅色材质。
- 独立窗口通过系统「窗口 → 缩放」最大化并恢复，内容和布局保持；独立窗口关闭后主窗口继续工作。
- 尝试标题栏拖动后窗口仍可操作；边缘缩放的自动化坐标未命中窗口，不能据此确认边缘缩放已通过。

原生观察不等于系统性能或正式安装包验收。Windows 代码本机未编译/运行；Windows 10/11 安装包、多屏 DPI、贴边、中文输入、Dock/任务栏预览、首帧闪烁、持续终端输出性能，以及两平台最不利背景对比度仍未验证。对应任务保持未完成。

## 实现边界与分发

原生调用仅作用调用者所属的可信应用窗口，不开放远端浏览器内容权限。材质成功后才清空 HTML 底板；失败保留实色并可重试。减少透明度和高对比从系统探测与媒体查询共同降级。

Tauri 的 `set_effects` 会记录部分原生错误但返回成功，因此实现直接调用同一官方 `window-vibrancy` 材质库以获得真实错误。macOS 仅为材质视图设置深浅 appearance，不覆盖整个应用的系统 appearance，保留「跟随系统」语义。

Liquid Glass 使用公开的 NSGlassEffectView；Tauri 2.13 的透明 WebView 不再需要旧 `macos-private-api` 特性或配置开关，当前延续 GitHub Releases 分发，未验证 Mac App Store 兼容性。

## 终端与外壳色差修正（2026-12-05）

用户截图显示深色海玻璃终端旁的标题栏/侧栏被系统材质提亮成灰色。原先 window 模式把整个外壳清空，chrome 的透明度直接叠在系统 Regular 材质上，缺少应用色调约束。现仅清空 html/body/root，每个窗口外壳绘制一次由 `--bg-app` 派生的半透明底色；三档强度分别保留 94%/88%/82% 的应用底色，再叠加原有 chrome。终端方案、文字色、背景与 alpha 均未修改。

本次类型检查、生产构建、外观 9 项与终端主题 16 项回归、OpenSpec 严格校验通过。玻璃浏览器回归 5 项通过，新增真实 xterm 组件旁的截图像素检查：纯白/纯黑模拟原生底图 × 三档强度 × 默认深色/自定义蓝紫深色/默认浅色。采样标题栏、活动栏和侧栏；底图切换导致的各 RGB 通道变化小于 22，深色采样各通道低于 80，浅色高于 180；返回深色后终端背景/透明表面 token 与开启玻璃前一致。

更新独立标识的原生 debug .app 后，在 macOS 27 中打开真实本地终端，验证 Graphite Dark 和 Sea Glass Dark；最通透档下标题栏、导航与侧栏已保持深色，海玻璃终端旁不再出现截图中的亮灰色块。测试过程中未连接任何远端主机。Windows 原生及量化最不利背景对比度仍属于前述未验收范围。

## Windows CI 配置校验修复（2026-12-05）

[CI 47519877805](https://github.com/FrankJian/dssh/actions/runs/47519877805) 在提交 `5effdb7` 的 Windows quality / Run Clippy 失败。日志表明不是 Rust lint，而是 `build.rs` 中 tauri-build 的特性一致性检查：共享 Cargo 依赖声明了 `macos-private-api`，但只有 macOS 平台配置声明 `macOSPrivateApi`。Windows 直接运行 Cargo 时两者不一致，构建脚本退出 101，后续 Windows 测试未执行。同一提交的 macOS quality、Windows/macOS 打包及 Release 均成功，不能将打包成功当成 Windows quality 通过。

核对锁定的 Tauri 2.13 源码：tauri-utils 的 AppConfig 文档注明该配置自 2.12.1 起已无效果，透明窗口能力默认提供；tauri-runtime 的旧特性为空，tauri-runtime-wry 仅转发它，但 tauri-build 仍检查特性名。修复同时删除 Cargo 中的旧特性及 macOS 配置中的旧开关，保留所有 `transparent: true` 窗口配置。

本机 macOS 下，默认配置和 `TAURI_CONFIG='{"app":{"macOSPrivateApi":false}}'` 覆盖配置的严格 Clippy 均通过；后者验证与 Windows 相同的关闭开关条件不会再触发原失败检查，但不是 Windows 交叉编译。远端修复后的 Windows CI 仍需新提交触发，不能据此标为已通过。

修复后 `cargo fmt --check`、两种配置的严格 Clippy、OpenSpec 严格校验与 `cargo test` 通过（332 通过、8 忽略）。首次沙箱运行测试有 14 项因回环端口或文件监视权限受限失败；在正常本地权限环境完整重跑通过。Windows 本机没有交叉编译目标，修复未推送，不能声称远端 Windows CI 已复验。

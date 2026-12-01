# 终端多配色方案与自定义颜色

## 2026-12-01：滚轮和滑块指针回归

在 `tests/startup/index.html?scroll` 使用真实 xterm 6 引擎、200 行合成输出复现：引擎 CSS 后加载并切换到 DOM 渲染器时，应用给旧 `.xterm-viewport` 的 z-index: 1 让透明空层盖住正文。`elementFromPoint(500, 400)` 命中旧 viewport；真实滚轮后滑块 y=613 不变，内部滚动层收不到悬停，自动隐藏的滑块也无法被唤出。之前只检查单一渲染状态不足以覆盖该问题。

此次移除旧 viewport 的应用定位/层级覆盖；仅当 xterm 6 新滚动容器存在时，旧层使用 `overflow: hidden; pointer-events: none`。较旧 DOM 结构不被一并禁止原生滚动；设置预览共享此规则。未改动滚动历史配置、终端输入或输出流控。

验证结果：

- Chromium：DOM 模式命中目标变为 `.xterm-screen`；滚轮后滑块从 y=613 到 606；真实拖动后到 276。把应用样式重新加载到引擎样式之后，滚轮仍正常。
- macOS WKWebView：使用临时隔离原生窗口承载同一页面；GPU/DOM 模式均观察到真实滚轮上下移动。DOM 滑块从 y=523 到 461，拖动从 461 到 259；反向滚动从 259 到 299。点击终端后输入 `ok` 可到达模拟输入处理器。
- 480×640：深浅与自定义紫色配色截图检查，无水平溢出；滑块真实拖动从 y=556 到 341，Shift+PageUp 继续回看。viewport 的 offsetWidth/clientWidth 同为 432，没有重新出现原生白色槽位。
- 类型检查、生产构建和 `test:startup` 通过（3 项加载恢复测试；静态首屏资源边界检查通过）。生产构建仍有既有大 chunk 提示。CSS/测试夹具改动不涉及 Rust。

这些是浏览器及原生 WKWebView 隔离验证，不是完整安装包验收。Windows WebView2、真实 SSH/TUI 鼠标协议及物理多指触控手势尚未实机复验；此次未更改 TUI 自有鼠标协议或系统手势设置。

## 2026-11-29：重复滚动条白色槽位

`fix-terminal-scrollbar-gutter` 修复 xterm 6 自绘滚动条外层仍强制 `overflow-y: scroll` 的旧样式。隔离浏览器中原 viewport 的 offsetWidth=1232、clientWidth=1221，产生额外 11px 原生槽位；修复后两者均为 1232，外层 overflow=hidden。选择器优先级高于按需加载的 xterm CSS，避免加载顺序覆盖修复。

在 `tests/startup/` 观察浅色和深色终端，空终端无重复槽位；注入 200 行合成输出后自绘滑块出现，Shift+PageUp 和滚轮能回看历史，输入 `ok` 正常。类型检查、生产构建和启动资源回归通过。设置配色预览使用同一 overflow 约束，但未复验其原生窗口；Windows 安装包、窄窗口及自定义背景仍需实机观察。没有改动历史行数、输入、输出消费或持久化设置。

> 迁入的说明与实现记录；行为要求以关联 OpenSpec 主规格为准。
> [迁移记录（2026-11-21）](../history/documentation-migration-map-2026-11-21.md)；保留原文时间与验收限定语。


## 7. 验收与测试

| 类别 | 必须验证的结果 |
| --- | --- |
| 兼容升级 | 无新 key 时与原 Graphite 逐字段相同；已有字体、背景设置不变 |
| 35 套预设 | 基础色与 16 ANSI 均完整；深浅背景、光标、选区可读；第三方来源可追溯 |
| 编辑闭环 | 新建/复制/编辑/重命名/重置/删除/取消正确；重启后名称与颜色一致 |
| 颜色边界 | 非法 HEX 不生效；null 选中文字清除前值；真彩色不被默认文字设置覆盖 |
| 背景 | 0/50/100% 不透明度、壁纸开关、磨砂开关下画布与边缘一致，文字不随背景变透明 |
| 生命周期 | 当前/隐藏标签、四格分屏、欢迎页、两个独立窗口均更新；切换期间 scrollback、选区、滚动位置、输入和 Vim alternate screen 不丢失 |
| 跨窗口 | 主窗口选择与删除当前方案立即传播；新开独立窗口读最新值；无事件写回循环或旧状态覆盖 |
| 健壮性 | 损坏 JSON、未知版本、缺字段、重复 ID、容量/权限错误、编辑冲突不崩溃或静默丢数据 |
| 渲染 | macOS/Windows，GPU 开/关及上下文丢失回退；特别检查选区字重观感、中英文、粗体、细线和浅色 ANSI |
| 资源/性能 | 连续切换 100 次与反复开关编辑器，无 terminal/listener/context 持续增长；无 SSH 重连或额外 PTY resize |

首轮已增加 Node 24 原生测试入口 `pnpm test:terminal-themes`，现覆盖 35 套预设完整性、Graphite 兼容、HEX 边界、透明主题解析、自定义方案保存/删除及无效数据保留。registry 生命周期、冲突和跨窗口传播仍需补充自动覆盖或人工验收；真实 GPU 和 Tauri 多窗口必须实机验证。

发布门槛：自动测试、`pnpm exec tsc --noEmit`、`pnpm build` 通过，`pnpm tauri dev` 完成双平台矩阵并记录证据。预计不涉及 Rust；若同步方案确需 Rust 变更，再执行 Rust fmt、严格 clippy 和 cargo test。未完成真实平台验收的项目不能勾选为通过。

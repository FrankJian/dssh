# Ctrl + 方向键标签切换验证

2026-12-05。行为与任务以 [add-arrow-tab-shortcuts](../../openspec/changes/add-arrow-tab-shortcuts/proposal.md)及其[任务文件](../../openspec/changes/add-arrow-tab-shortcuts/tasks.md)为准。

## 自动检查

- `pnpm exec tsc --noEmit`、`pnpm build` 通过；构建仍提示部分 chunk 大于 500 kB。
- `pnpm test:shortcuts` 的 macOS / Windows 独立运行时均通过，覆盖新默认值、旧自定义、恢复默认、自定义优先、Control / Command 区分、Windows 等效修饰键冲突和原生菜单 accelerator。
- `pnpm test:workspace-tabs` 的 12 项模型回归与 `src/editor/nativeMenu.test.mjs` 的 2 项菜单回归通过。
- 新增 `tests/editor/arrow-tab-shortcuts.browser.spec.mjs` 的 9 项 Chromium 回归通过：运行真实 App、标签栏、xterm、Monaco 和设置组件，使用模拟 Tauri IPC；用不同 user-agent 检查双平台分支。包含重排后的 SSH / SFTP / 编辑器 / 浏览器混合顺序及首尾循环、标签栏焦点入口与目标终端焦点、单标签和其他页面不被切换、锁屏、弹窗、录制、菜单、输入法组字及重复事件保护。终端输入 IPC 对照证明切换没有写入方向键序列；普通地址输入及 Monaco 文本保持。
- 44 项相关浏览器回归全部通过。完整命令：`pnpm exec playwright test --config playwright.editor.config.ts arrow-tab-shortcuts.browser.spec.mjs welcome-shortcuts.browser.spec.mjs workspace-tabs.browser.spec.mjs`。
- 本变更 OpenSpec 严格校验及 `git diff --check` 通过。

## 界面检查

使用自定义应用色 `#6b72c4`，覆盖 light / dark、1280px / 490px 视口及双平台键帽显示。检查 Control 的录制、重开保留、冲突反馈、恢复默认和键盘焦点；设置正文无横向溢出。已查看浅色窄窗、深色宽窗的 macOS 截图及深色窄窗 Windows 截图，组合键和共享设置行正常显示。截图由 Playwright 保存到 `/tmp/dssh-editor-playwright/`。

标签栏在极窄窗口中可用空间可能小于单个标签宽度，检查活动标签已滚入可视区域；不将标签被截短误报为完整显示。原有普通方向键导航继续保留，带修饰键的按键交给快捷键分发处理。

## 验证边界

以上是 Chromium 组件与模拟 IPC 检查，不是 macOS / Windows 原生安装包或真实 SSH 验收。两平台主窗口和独立工作台的系统热键占用、真实会话焦点与原生子 WebView 事件边界仍未实测，对应任务保持未完成。macOS 系统可能优先截获 Control + 方向键；用户可以在现有快捷键设置中重新绑定。

绑定继续使用原存储键，旧结构无需迁移。独立 Control 字段只由新版本识别，旧版本不能准确解释 macOS 新录制的 Control 组合；不宣称降级后的新组合兼容。

## 三键组合调整

2026-12-05：根据用户反馈，两平台默认组合改为实际 Control + Shift + 左右方向键，保留已有自定义绑定。类型检查、生产构建、双平台快捷键模型测试及全部 9 项快捷键浏览器回归再次通过。已查看更新后的 macOS 浅色窄窗、深色宽窗截图，三键显示正常；macOS / Windows 原生实机验收仍待完成。以上首轮检查中的两键默认值已被三键取代。

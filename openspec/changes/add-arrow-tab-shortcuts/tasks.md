# Tasks

## 1. 修饰键与默认组合

- [x] 1.1 扩展绑定解析、录制、展示及冲突判断以兼容实际 Control；补充双平台旧配置、Windows 等效修饰键、macOS Control / Command 区分和持久化回归，运行 `pnpm test:shortcuts`。
- [x] 1.2 将标签切换默认值改为 Ctrl + Shift + ← / →，保留自定义优先与恢复默认语义；补充默认组合及冲突回归，更新 `docs/guides/keyboard-shortcuts.md` 并检查链接。

## 2. 工作台交互

- [x] 2.1 复用当前窗口标签调度，验证重排后的混合标签、首尾循环、单标签、焦点和溢出显露；补充浏览器交互回归并验证终端触发时不发送方向键序列。
- [x] 2.2 验证输入框、Monaco、锁屏、模态、菜单、录制、输入法组字和长按保护；浏览器回归须断言不切换标签及已有输入行为保留。
- [x] 2.3 按设计清单检查设置中 Control 组合的显示、录制、冲突反馈与焦点，覆盖深浅、自定义配色及宽窄布局；记录模拟检查与截图结论。

## 3. 集成与实机验证

- [x] 3.1 运行 `pnpm exec tsc --noEmit`、`pnpm build`、`pnpm test:shortcuts`、`pnpm test:workspace-tabs` 与相关浏览器回归；运行本变更 OpenSpec 严格校验并记录实际结果。
- [ ] 3.2 在 macOS / Windows 原生主窗口及独立工作台验证终端、SFTP 等允许上下文的标签切换、焦点与系统热键占用，记录原生子 WebView 的事件边界；未实测平台保持未完成，不以模拟结果代替。 [Windows 补测](../../../docs/verification/windows-installer-2026-12-28.md)中，已测主窗口和独立窗口空编辑器标签切换，终端、SFTP 和原生子 WebView 待验。

验证证据见 [Ctrl + 方向键标签切换验证](../../../docs/verification/arrow-tab-shortcuts.md)。3.2 的原生双平台验收尚未执行，不以模拟 IPC 或 user-agent 分支覆盖替代。

## 4. 三键组合调整

- [x] 4.1 按用户反馈将默认组合改为 Ctrl + Shift + ← / →，同步规格、指南、模型和浏览器回归；验证旧两键默认不再触发、设置三键显示及输入保护，运行类型检查、生产构建、快捷键测试与相关浏览器回归，并查看深浅宽窄截图。

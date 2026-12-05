# Proposal

## Why

现有标签切换默认使用主修饰键 + Alt + 上下方向键，不容易与标签的水平排列建立对应。用户希望用三键组合直接切换标签，避开 macOS 用于切换桌面的 Control + 左右方向键。

## What Changes

- 将未自定义的“上一个 / 下一个标签”默认组合改为 Ctrl + Shift + ← / →，Windows 与 macOS 均使用实际 Control 键。
- 沿用当前窗口标签显示顺序与首尾循环，复用现有标签激活路径。
- 设置录制、显示和冲突检测支持 macOS Control；保留既有自定义绑定及其优先级。
- 保留输入框、编辑器、锁屏、弹窗、菜单及输入法保护。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `keyboard-shortcuts`：增加明确的水平标签切换默认组合及 Control 修饰键兼容约定。

## Impact

- `src/app/shortcuts.ts` 的默认组合、修饰键模型、录制、展示及冲突检测。
- 复用 `src/app/useActionShortcuts.ts`、`src/app/App.tsx` 与终端按键拦截的既有调度，不新增标签状态。
- 更新快捷键测试、浏览器交互回归及 `docs/guides/keyboard-shortcuts.md`；不修改 Rust 契约或数据库。

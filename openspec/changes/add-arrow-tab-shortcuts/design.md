# Design

## Context

动机见 [proposal](proposal.md)。`shortcuts.ts` 已集中维护默认组合、冲突、录制和显示；当前 primary 在 macOS 映射 Command，无法表达独立 Control。`useActionShortcuts` 负责上下文隔离，App 的标签切换使用当前 workspaceTabs 顺序与 cycleItem，终端使用共享匹配规则拦截应用动作。

## Goals / Non-Goals

**Goals:** 复用现有动作与激活路径，让 Control 默认组合、设置和终端拦截使用一致规则。

**Non-Goals:** 不新增快捷键动作、标签状态或系统级全局热键；不扩展编辑器和远程原生子视图的键盘接管范围。

## Decisions

1. 在现有绑定结构增加可选的独立 Control 修饰信息，缺省视为 false，保留 primary 原语义。Windows 的 primary 与实际 Control 在比较、录制和冲突判断时须归一为同一有效组合；macOS 则区分 Control 与 Command。直接用 primary 会在 macOS 变成 Command，不符合本次组合要求。
2. 默认使用 Ctrl + Shift + ← / →，两平台均指实际 Control 键，避开 macOS Control + ← / → 的桌面切换。只替换 nextTab / previousTab 的默认值，不额外注册隐藏别名。这样设置能完整表达生效组合，用户修改后不会遗留不可配置的热键。旧自定义读写继续使用原存储键。
3. 继续通过现有动作分发和终端自定义按键处理匹配组合；成功触发时阻止按键继续写入终端。保留全部上下文保护，不在输入框或 Monaco 中接管词级光标移动。
4. 复用已有标签焦点、溢出显露和顺序逻辑，不另建循环列表。设置沿用当前控件和语义样式，无新增常驻说明。

## Risks / Trade-offs

- macOS 的 Control + 方向键与桌面切换冲突，已改用 Control + Shift + 方向键 → 仍需原生验收检查用户自定义系统热键占用，不修改系统设置。
- Windows Control 与 primary 表示重合 → 以实际修饰键比较，加入保存、录制、冲突与旧配置回归。
- 默认值变化影响习惯及终端词级移动 → 保留自定义与输入保护，在指南明确默认组合变化。
- 原生浏览器子 WebView 事件不一定送到工作台 → 不把模拟 DOM 检查当作子 WebView 验收，不扩大本次键盘代理范围。

## Migration Plan

不批量改写用户配置；新增字段可选，读取旧值时按原语义解析。上线后未覆盖的标签切换默认值更新。回退时恢复默认定义，忽略新增字段的旧版本兼容范围须在实施测试中确认，不修改数据库。

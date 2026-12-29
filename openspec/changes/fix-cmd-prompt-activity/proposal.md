## Why

Windows CMD 切盘或切目录后提示符改变，标签持续显示任务运行中。

## What Changes

识别返回的默认 CMD 路径提示符，恢复标签空闲状态。

## Impact

涉及 workspace-layout 的终端活动判断，无需修改 PTY 或标签样式。

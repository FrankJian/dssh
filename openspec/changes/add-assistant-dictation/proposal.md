## Why
助手当前需要键入草稿。用户希望能直接口述，也能先整理口语。

## What Changes
增加原生麦克风录音、直接转写和可选的模型整理，结果由用户检查和发送。

## Capabilities
### New Capabilities
- `assistant-dictation`：语音生成可编辑草稿。

## Impact
涉及助手输入区、Tauri 命令、麦克风权限、已保存服务和本机偏好。

增量支持按需安装本地 SenseVoice INT8 模型，在不具备外网访问能力的环境可通过镜像获取模型。语音输入由用户显式开启。

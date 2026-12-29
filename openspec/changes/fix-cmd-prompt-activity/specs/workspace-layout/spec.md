## ADDED Requirements

### Requirement: CMD 路径变化后的标签状态
系统 SHALL 在无 shell 集成标记的 Windows 本地 CMD 返回默认路径提示符时清除命令运行指示。

#### Scenario: 切换盘符或目录
- **WHEN** 用户切盘或切目录，CMD 换行显示新的默认路径提示符
- **THEN** 标签恢复空闲，后续命令仍可正常显示运行状态

#### Scenario: 普通输出以大于号结尾
- **WHEN** 运行中程序输出普通文本 progress>
- **THEN** 标签保持运行状态

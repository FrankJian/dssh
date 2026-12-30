## ADDED Requirements

### Requirement: 集合版本检查
系统 SHALL 在定期文件检查时仅向前端返回内容版本，显式重载才传送正文。

#### Scenario: 打开的集合被外部改写
- **WHEN** 打开的集合被外部改写
- **THEN** 版本差异触发提示，未确认前保留草稿。

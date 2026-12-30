## ADDED Requirements

### Requirement: 终端 GPU 加速默认关闭

系统 SHALL 在缺少有效 GPU 加速偏好时默认关闭终端 GPU 加速，并保留已保存的有效选择。

#### Scenario: 无有效偏好
- **WHEN** 首次使用或保存值无效
- **THEN** 设置开关关闭，终端使用 DOM 渲染

#### Scenario: 已保存选择
- **WHEN** 用户已开启或关闭 GPU 加速并重新启动应用
- **THEN** 开关保持原值，开启时允许尝试 WebGL 并保留现有回退机制

## ADDED Requirements

### Requirement: 补全绘制与输入解耦
系统 SHALL 逐次发送有效输入，同帧连续输入仅为最后的前缀计算和绘制一次历史菜单。

#### Scenario: 快速输入后选择历史
- **WHEN** 用户在下一帧前输入多个字符并按方向键
- **THEN** 根据最新前缀选择，Tab 仅接受显式选择的候选。

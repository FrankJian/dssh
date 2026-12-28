## ADDED Requirements

### Requirement: Windows 主窗口首帧
系统 SHALL 在 Windows 主窗口准备好工作区、锁屏或启动反馈后显示窗口，跳过主窗口独立工作区加载提示，并在就绪信号缺失时提供有界等待。

#### Scenario: 正常启动
- **WHEN** Windows 主窗口完成应用锁状态读取和首屏提交
- **THEN** 显示工作区或锁屏，不等待可选连接管理界面

#### Scenario: 前端无法发送信号
- **WHEN** 渲染失败或就绪信号丢失
- **THEN** 原生窗口在超时后仍可见，迟到的信号不再次激活窗口

#### Scenario: 初始化较慢
- **WHEN** Windows 主窗口启动等待较久
- **THEN** 显示不包含连接信息的旋转进度提示，首屏就绪后立即替换提示

# 数据库工作区

## Why

Duo SSH 已有 SSH 连接池、转发、凭据后端和多窗口工作台，但尚无数据库连接、SQL 查询与结果浏览能力。用户需要在同一客户端访问直连或 SSH 后的数据库，在大结果、宽表及数据编辑时保持响应、资源有界与明确授权。

## What Changes

- 新增数据库连接库与工作区，支持 PostgreSQL、MySQL/MariaDB 和本地 SQLite；分阶段交付，所有必选阶段完成前不宣称本变更整体完成。
- 连接支持测试、保存、环境标记、TLS 和网络数据库的 SSH 隧道；引用现有 SSH profile，复用连接池、TOFU、认证和通道配额。数据库密码使用系统凭据库，配置仅保存引用。
- 参考 locus 的连接/对象导航、上下编辑器与结果区、按需详情面板；保留 Duo SSH 统一标签及视觉规范，不复制其 GPUI 页面或重做全应用导航。
- 新增 SQL 编辑、流式结果、多结果集、服务端取消、表数据/结构浏览、分页过滤排序、流式导出、查询历史与收藏；任意 SQL 不被静默改写。
- Console 单表结果支持有界待提交增删改、还原、预览、主键与原始值校验、参数绑定和事务回滚，提交前展示实际值 SQL。
- 所有连接使用一致的执行行为，移除环境与空间；目录、浏览和导出保留独立只读用途、会话归属校验、事务关闭保护和脱敏操作记录。
- 新增基于外键的关系图、围绕表展开、外键行跳转和 JOIN 预览插入；扩展现有命令面板搜索连接、标签、表、历史和收藏。
- 将驱动读取、批次队列、IPC 消费确认、前后端缓存与渲染分别设限；表格双向虚拟化，大值按需查看，测量原生两平台响应、内存平台期和资源回收。
- 不纳入：数据导入、独立事务管理界面、全量结果临时落盘回看、数据库 AI/MCP 操作、Redis/Oracle/SQL Server、全应用项目空间、数据库面板混合分屏。用户 SQL 中的事务仍需正确维护会话与关闭保护。

## Capabilities

### New Capabilities

- `database-connections`：数据库配置、驱动能力、系统凭据、直连/TLS/SSH 与会话生命周期。
- `database-workspace`：连接、对象导航、SQL 编辑、历史收藏、命令搜索与详情布局。
- `database-query-results`：查询语义、多结果集、取消、分页、类型保真、流控、缓存、虚拟表格与导出。
- `database-production-safety`：执行归属、独立读取约束、操作记录与事务失败边界。
- `database-schema-navigation`：表结构、外键跳转、关系图范围和 JOIN 辅助。

### Modified Capabilities

- `terminal-appearance`：增加 DataGrip 浅色/深色与纯黑方案，内置显示名称中英双语，保留既有稳定 ID 和自定义保存语义。

- `workspace-layout`：新增数据库标签的状态保留、窗口归属和安全移窗/关闭要求；沿用原有终端分屏与助手停靠契约。
- `keyboard-shortcuts`：数据库编辑器、结果和命令面板的上下文动作，保持用户绑定及终端输入优先级。

## Impact

- 前端新增 `src/database/`、`src/models/database.ts`、`src/services/database.ts`，接入 App、useWorkspace、WorkspaceTabStrip、导航偏好、命令面板与快捷键；复用现有 Monaco 本地加载和主题能力，按模块懒加载。
- Rust 新增 `database/` 管理器/驱动/查询/结果/导出/保护模块、commands 与 DTO，注册到现有 app state/command 边界；配置通过 repository 和编号迁移持久化，保留旧配置及导入导出格式。
- 依赖候选为 `tokio-postgres`、`mysql_async`、已有 `rusqlite`/`keyring`/`zeroize` 与 `@tanstack/react-virtual`；版本、TLS feature 和打包兼容在实施时固定，不承诺未经验证的性能。
- 与 `add-editor-workspace`、`group-and-reorder-workspace-tabs`、`native-window-material` 叠加，不覆盖其任务或已实现行为；不扩大 JumpServer 仅交互终端的授权。
- 参考 dbdelve 的驱动/结果机制和 locus 的布局/保护/批次协议，固定参考提交见 design；独立实现，直接复用前逐文件核对许可证。当前处于实施中；完成情况只维护在 tasks，构建和模拟检查不代表发布或两平台实机验收。

## 数据库连接反馈与刷新（原 refine-database-connect）

解决临时密码错误被对话框遮挡、连接配置字段过窄及窗口恢复重复请求，保留连接配置和凭据保存语义。

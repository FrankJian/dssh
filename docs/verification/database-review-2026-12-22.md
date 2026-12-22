# 数据库全面审查与 dbx 对照（2026-12-22）

本轮检查连接、表浏览、分页、排序筛选、结果编辑/批量删除、重新查询、导出、取消、关闭和移窗路径。审查对象是当前工作区（包含尚未提交的大表优化），不代表已发布安装包或所有真实引擎均已验收。

## 确定问题与修复

| 问题 | 影响 | 本轮处理与证据 |
| --- | --- | --- |
| PostgreSQL 键集页投影切回原生类型，`run_bound` 却按 `Option<String>` 解码 | 数值主键翻页失败，和 MySQL 协议问题同源 | 所有生成分页维持文本投影，WHERE/ORDER BY 保留原列；生成 SQL 回归核对首页/下一页一致 |
| PostgreSQL/SQLite 比较过滤把数值列转换为文本 | `10 > 2` 可能不成立，页数据与统计均错误，还影响索引 | SQLite 使用原列类型亲和性；PostgreSQL 依据完整列元数据把参数转换为真实列类型，页面和 COUNT 共用过滤构造；SQLite 真实临时库验证返回 10、20，PG 核对参数化生成 SQL |
| PostgreSQL 键集列类型缺失时使用空类型字符串 | 特殊类型/不完整目录下生成非法 CAST | 无法得到合法参数类型时回退有界 OFFSET |
| 超时在清理前通过 `?` 返回，且连接建立阶段未监听用户取消 | 主动取消/栅栏路径未运行，后台任务不及时停止 | 超时进入统一错误清理；连接和读取阶段同时监听取消与会话失效，读取失败主动 cancel/fence 后丢弃连接；本轮未实测真实远端 15 秒超时资源回收 |
| MySQL 首次握手错误使用执行期错误映射 | 未执行 SQL 却提示“结果未知”，SSL/账号错误难定位 | 区分服务器不支持 TLS、TLS 握手、身份验证和一般网络连接错误；保持 TLS 默认与用户选择，不自动降级，不回显服务端敏感正文 |
| 复合主键优先采用物理列顺序 | `PRIMARY KEY(b,a)` 被显示为 `(a,b)`，默认排序可能放弃索引 | 优先使用完整且成员数量一致的主键索引顺序；目录截断时保留原有列元数据回退，增加顺序回归 |
| 表标签只取第一页 200 列目录 | 宽表后续列被遗漏，选择列不完整 | 提取有界列目录加载器，最多三页/512 列；检测重复游标与版本变化，截断给出说明；真实页面夹具验证 260 列进入请求，模型回归覆盖 512 列 |
| 切换结果标签时无条件清空单元格编辑器 | 字节预算拒绝暂存后丢失尚未提交的输入 | 只有暂存成功才结束编辑；浏览器验证 1 MiB 草稿在切换输出/结果后仍保留且未写入 |

未发现其他有证据支持的新增缺陷，不据此声明功能完全无误。重查清理、排序筛选后的稳定行身份、批量删除原子预算、提交失败/未知保护、导出暂存文件与取消、窗口归属和旧事件拒绝已纳入现有回归。

## dbx 的实现依据

固定源码：[t8y2/dbx @ 9307b2a](https://github.com/t8y2/dbx/tree/9307b2a05608f2ff57e56b0d7e18c0fa5f3755b6)，Apache-2.0。本轮再次阅读如下实现，独立实现修复，未复制其源码：

另外重新获取了本轮上游 HEAD `6a43a6930e5c0ccff2b2fe9a3e36247cddba96ab`，并对照关键文件；PostgreSQL/MySQL 连接池实现、后台计数控制器、SQL 高亮与根依赖清单没有变化。

最新版本的 `tableMetadataCache.ts` 则补充了 PostgreSQL 关系类型检查：通过 `pg_table_is_visible` 解析未限定 schema 的对象，并区分普通表、分区表、外部表和视图，避免把不适用的物理行定位符注入无主键对象。Duo SSH 当前不伪造 ctid 主键，这部分适合作为将来扩展无主键编辑能力的约束，不能直接把物理行定位符当成通用唯一键。

- `crates/dbx-driver-postgres/src/postgres.rs`：`deadpool-postgres` 池、借出超时、schema/search_path 清理；其 Fast 回收和 ReconnectAndRetry 依赖完整执行器，不可独立照搬。
- `crates/dbx-driver-mysql/src/mysql.rs`：对 `mysql_async::Pool` 再封装，保存最大连接数、借出超时、字符集和元数据能力探测。
- `crates/dbx-types`、`dbx-driver-support`、`dbx-sql-dialect`、`dbx-sql-data`、`dbx-drivers`：契约、协议驱动、SQL 生成、数据操作和入口分层。
- `apps/desktop/src/stores/query/resultCounts.ts`：按目标、执行代次和事务上下文维护计数归属，WeakMap 复用进行中的同目标任务，独立会话清理，拒绝过期回执。
- `apps/desktop/src/lib/metadata/tableMetadataCache.ts`、`tableMetadataReads.ts`：元数据读取/缓存层；Duo SSH 已有后端 CatalogCache/单飞/版本校验，适合补齐调用端分页与失效处理，而非重建另一套缓存。
- `apps/desktop/src/lib/sql/sqlHighlighter.ts`、根 `package.json`：共享延迟 Shiki 高亮、CodeMirror/Lezer、sql-formatter 和 vue-virtual-scroller。

## 后续改造优先级与库复用

下表区分已落地范围与待验证建议。原生性能验收仍需独立实测。

| 优先级 | 建议 | 复用与约束 |
| --- | --- | --- |
| 部分落地 | 只读浏览连接复用 | 直连分页与后台统计采用[会话级空闲槽](../architecture/database-workspace.md#表浏览连接复用)，复用现有驱动的重置能力和 Tokio，避免双层池破坏取消控制或跨会话借用。目录、SSH 路由复用和远程延迟基线仍待验证 |
| 优先验证 | 类型与协议契约测试矩阵 | 保留当前 `tokio-postgres`、`mysql_async`、`rusqlite`。增加真实三引擎首页/后续页、数值/日期/NULL、精确小数、大值与取消矩阵；浏览器模拟 IPC 不能替代协议验证。MySQL 翻页实库专项已补，但当前环境未运行 |
| 后续整理 | 页面数据与后台统计拆分为独立控制器 | 将 `DatabaseBrowsePanel` 的页面游标、计数状态和 UI 分离，保持 owner/generation/filter/refresh 身份。可借鉴 dbx 的任务单飞，但只共享同归属的进行中只读任务，不能把旧精确计数永久缓存或跨窗口共享会话 |
| 后续整理 | 公共生成 SQL/类型绑定层 | 继续使用已有 Rust `sqlparser`、数据库元数据和参数绑定；让筛选、计数、分页共用同一类型信息与编码规则，减少仅某个引擎/后续页改变投影的情况。不为统一 API 全量换成 SQLx，避免精确值、取消和私有 SSH 桥接重新适配 |
| 保留并复用 | SQL 排版、编辑器、虚拟表格 | 当前已有 sql-formatter、Monaco、@tanstack/react-virtual。无需为了 dbx 的 Vue 实现新增 vue-virtual-scroller 或替换 React/Monaco；要提高复杂方言高亮时优先复用现有 Monaco token，再评估共享 Shiki/Lezer 的加载体积与收益，避免同时维护多套编辑器和主题 |
| 后续完善 | 类型契约与参数错误可定位性 | 继续保留 Rust/TS DTO 和运行时 IPC 校验；新增字段必须覆盖兼容载荷与无效组合。不要将代码生成类型当成运行时验证，也不要把驱动原始错误/SQL/密码写入日志。当前握手错误分类已独立 |

不建议照搬：dbx 的多数据库支持全量依赖、特定兼容数据库的驱动 fork、legacy TLS 策略，以及执行器的自动重连重试。Duo SSH 的四引擎范围、严格 TLS、会话归属、原生窗口、结果未知与共享 SSH 生命周期有独立约束。

## 验证结果与边界

最终验证结果在关联的[工作区验证记录](database-workspace.md)登记。模块回归覆盖真实 SQLite 临时文件与生成 SQL；页面回归使用模拟 IPC。当前 Docker/OrbStack socket 不可用，本轮未执行真实 MySQL/MariaDB/PostgreSQL 网络测试；未验证 Windows 安装包、真实睡眠唤醒或原生 release 性能阈值。长期未完成任务保持原状态。

本轮最终通过：前端类型检查、生产构建、119 项数据库模块测试、160 项完整页面回归、19 项宽表/编辑专项（与完整回归重叠，不相加）、Rust 格式与严格 Clippy、510 项 Rust 测试（29 项既有外部场景忽略），以及 OpenSpec 严格校验和差异空白检查。首轮页面回归曾因两个命令共用临时输出目录导致 trace 文件被清理而报错，使用独立目录后完整回归通过，不将该测试环境冲突当成产品缺陷。

目录连接复用、AST 共享层和状态控制器拆分属于后续独立改造，需要先按上表约束建立验证基线。

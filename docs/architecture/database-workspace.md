# 数据库工作区实现

行为与范围以 [数据库变更](../../openspec/changes/add-database-workspace/proposal.md)及其增量规格为准，实施进度只维护在该变更的 [tasks](../../openspec/changes/add-database-workspace/tasks.md)。本文记录已落地的模块边界，不表示完整数据库工作区已经可用。

## 契约

Rust DTO 位于 `src-tauri/src/models/database.rs`，TypeScript 位于 `src/models/database.ts`。公共 profile 不含密码及秘密引用；密码更新请求只有反序列化能力，没有 Serialize/Debug。引擎标识使用可保留未知字符串的类型，未知引擎不能默认落到 PostgreSQL。

查询身份包含会话代次、订阅代次、任务及窗口；控制请求不接受客户端声明 owner，后端命令必须从调用 WebView 校验。序号、修订号、影响行数和耗时使用十进制字符串，避免 JavaScript 安全整数范围丢失精度。共享 ABI golden 由 TypeScript 类型检查与 Rust serde 双向校验。

## 批次和消费确认

`database/batch.rs` 使用列式字节缓冲、偏移及 NULL/截断位图，IPC 时编码为有界 base64 列。偏移按字节计算，不能用 JavaScript 字符下标切片；数值按精确文本传输。预览大值截断后保留标识，不能把预览冒充完整值。

`database/flow.rs` 在投递前预留未确认额度，确认绑定实际批次边界、结果集、任务及调用窗口。查询任务在完整批次预留额度后发送 Channel 事件，消费者将批次纳入受限缓存后按连续序号 ACK；单查询最多 4 批/2 MiB，应用合计 16 MiB。额度耗尽等待，15 秒无确认则取消并清理协议；终态事件不依赖批次额度，已结束任务仍保留额度直至确认或隔离。关闭和 drop 归还额度。此行为不是原生进程 RSS 已验收的证明。

各层初始预算与性能测量口径维护在 [design](../../openspec/changes/add-database-workspace/design.md)，真实驱动的内部预读、序列化临时分配和 JS heap 都需后续测量，不能把这里的字节配额当作整个进程 RSS 限额。

## 查询与页面

`postgres_query.rs` 逐条消费简单查询协议事件，原样提交脚本；不先 collect 全部行，不通过 JS number 解释精确值。`postgres_metadata.rs` 捕获该驱动 API 丢弃的 RowDescription OID，单描述 256 KiB、队列 512 KiB/128 项，未知类型显示 OID，origin 名称没有解析前不猜测。元数据/消息每任务合计最多 1 MiB。

`manager/runtime.rs` 每会话只允许一个任务，全局最多 8 个；任务控制绑定实际 WebView owner 和两种代次。取消传输在发送后等待服务端关闭控制 socket，再等待原响应排空与空语句栅栏；失败或 10 秒超时隔离会话，不重放 SQL。显示额度耗尽后丢弃后续显示载荷并有界排空，不伪报写入完成。普通 SQL 最长客户端执行 120 秒，连接初始服务端 statement_timeout 为 30 秒；这些初值不是强制查询优化器。

`DatabaseQueryPane` 使用本地 Monaco 的独立 SQL model；`resultStore.ts` 保留列式批次、二分行索引及 LRU，每标签 16 MiB、窗口 64 MiB。`DatabaseResultGrid` 只创建视口附近行列，列宽最多采样前 200 行，不在更新时复制整张表。隐藏页面取消渲染订阅，但继续受限接收与 ACK。淘汰范围可见，不自动重跑原 SQL。

当前连接库、统一工作区标签、空闲 SQL 标签移窗及 MySQL/MariaDB 已接入 App；原生窗口销毁/共享 SSH 隔离和完整未连接标签恢复仍以 tasks 中未完成项为准。后端生产只读检查不可由前端 approvalId 绕过。

## PostgreSQL 生产保护

`approvals.rs` 为每个物理会话持有独立 gate、随机密钥和至多一个待审批项。nonce 绑定实际 WebView owner、会话/配置代次、完整配置、实际数据库/current_user/current_schema/search_path 及 SQL 原文的 keyed HMAC；摘要与密钥不出后端。参数输入当前不开放，输入 DTO 拒绝未声明字段。审批阶段为 prepared/confirming/approved，确认写前记录成功后才能批准；消费或失败会烧毁 nonce，不能作为重试凭据。

单次默认，限时最多 900 秒，审批最多 60 秒；只使用单调时钟。沿用限时授权不续期，依赖原限时授权的审批不会因改选单次而延长原截止时间。应用锁通过 `AppLockManager::emit` 撤销各会话授权；过期检查器、配置修改、窗口关闭和断线均撤销未消费授权。已接受任务不因到期自动回放、提交或撤销。

`manager/production.rs` 在审批准备时读取实际会话上下文，同会话期间独占短暂准备状态；读取失败或请求被丢弃时不让不确定协议会话继续复用。`postgres.rs` 发送前将只读验证与上下文观察合并，提交与审批上下文不同则拒绝。每次受保护读取验证引擎只读；已批准写入临时允许写，空闲后恢复并验证只读。执行后检查实际身份/schema，变更撤销限时授权。失败事务不尝试元数据读取，保留明确 ROLLBACK 路径。

`manager/close.rs` 的回滚关闭只发送固定 ROLLBACK，校验真实事务终态后关闭；不接受用户 SQL，不发送 COMMIT，不重连或重放。异常、超时、窗口销毁或 IPC future 丢弃使其连接隔离关闭，结果不能当作回滚证明。普通关闭拒绝活跃任务或仍连接的未结束事务；已失效连接允许在未知提示后关闭页面。

`020_database_audit_scope.sql` 以事务迁移增加授权范围和非授权操作关联 ID；旧记录保留。审计输入没有 SQL/参数/结果/凭据/nonce，按 90 天及 10,000 条淘汰，有限字段载荷小于 16 MiB。写前确认与发送记录失败阻止新写入；完成记录失败保留原 SQL 结果并设全局/会话不完整标记。worker 被关闭时用独立轻量任务保存已知结果或保守未知，不保留传输和 SQL。操作 ID + 阶段唯一索引避免 drop 清理覆盖已知终态。它是本机可修改记录，不能替代服务端审计或最小权限。

保护引入必要的引擎检查往返；原生首屏与高 RTT 测量必须计入这些开销，不能通过信任 SQL 前缀或永久缓存只读状态来换取基准数字。其他引擎的只读与事务语义仍按后续引擎任务分别验证，不由 PostgreSQL 结果推断。

## 合成数据

当前 PostgreSQL 连接与取消使用独立控制路径；SSH 数据通过回环私有桥接复用连接池，TLS 校验名与拨号地址分离。`database/postgres_stream.rs` 在驱动解码前校验帧长度，并从 ReadyForQuery 读取事务状态；超限和未知状态必须由查询管理层展示为失败/未知，不能继续复用会话。命令入口接入应用锁和 trusted WebView 检查，窗口销毁回收所属连接。

配置迁移为 `019_database_workspace.sql`，不会修改旧连接表或导入导出格式。凭据更换通过独立新引用、SQLite 引用提交和持久清理日志协调；清理日志仅存引用，失败不会将密码写进 SQLite。当前保存返回 `credentialCleanupPending`，供界面提示并明确重试，不能忽略此标记。

`scripts/database-fixtures.mjs` 按固定种子逐行生成测试 SQL，生成目标必须不存在，默认只打印摘要而不创建文件：

```sh
node scripts/database-fixtures.mjs postgres 24 12
node scripts/database-fixtures.mjs postgres 1000000 100 /tmp/dssh-synthetic-wide.sql
```

数据含 Unicode、空字符串、NULL 和稳定主键，完全为合成内容。脚本的服务器系列矩阵是待覆盖范围，不是已测服务器版本；实际镜像 digest、引擎版本和运行结果写入 [验证记录](../verification/database-workspace.md)。

## 参考与边界

底层协议参考 dbdelve/locus 的设计思路，独立实现；固定提交与许可核对边界见变更 design。数据库密码直接使用系统凭据库，不能复用旧明文 app_secrets。SSH 必须复用现有连接池和 TOFU，不扩大 JumpServer 的仅交互终端权限。

## 编辑器运行范围与空间排序

`sqlScope.ts` 使用与 Monaco 一致的 UTF-16 偏移识别当前语句，保留原始片段；支持嵌套 PostgreSQL 注释、显式 E 字符串及 dollar quote。不猜测 SQL 标准 BEGIN ATOMIC、MySQL 复合过程/可执行注释或依赖会话字符串模式的边界。完整脚本和显式选区直接交给后端，不经前端分句器改写。此模块用于选择范围，不是生产安全分类器。

格式化使用本地 `sql-formatter` Worker，输入最多 2 MiB、输出最多 4 MiB，3 秒截止后终止 Worker。每编辑器最多一个格式任务；应用结果前检查 model 版本，编辑/撤销均使旧结果失效。通过 Monaco edit/undo stop 应用，不替换 model，不自动执行。Worker 随标签销毁释放。

空间保存使用 SQLite immediate 事务：校验引用，按请求位置插入，统一编号，再提交名称/颜色/图标及引用。重排任一步失败时全部回滚，避免重复 position 或部分保存。位置为已有契约的目标索引，不修改既有导入导出。

## 表格交互与按需计算

行高固定 30px，行/列分别虚拟化；采样只看最初 200 行且总计最多 20,000 格。手动列宽覆盖采样结果，拖动只调整列尺寸，不重新遍历结果。固定列限前四列，通过虚拟 range extractor 保留并使用 sticky 定位；表头/正文共用列偏移。选择保存 anchor/focus 坐标，Shift 扩选和全选均不创建单元格集合。新 query 身份使 grid 状态重建，避免相同 resultSetId 复用旧选区/详情。

`selectionData.ts` 在读取前检查 10,000 格限额，并逐格预留 UTF-8/TSV 转义字节；8 MiB、已淘汰或截断项均拒绝整次复制，不产生半份剪贴板。`resultAnalysis.worker.ts` 按需计算选区统计和 JSON 详情，3 秒截止、切换选择/隐藏/销毁终止。数值统计使用 Decimal 的独立精度配置；只统计已知数值列，超过 1024 字符或绝对指数 1000 的值单独计为 excluded，4096 位精度覆盖接受范围的精确求和。

JSON 只在用户打开详情并选择解析时校验和排版；输入最多 8192 字符、深度 64、输出 128 KiB，保留数字 token，所有内容放入只读文本框。Hex 为按需编码，不在滚动路径转换整列。值详情关闭后由共享 Dialog 恢复网格焦点；截断内容始终保留预览标识。

执行消息使用同一 owner/会话/查询/订阅身份校验，描述与消息共用 1 MiB 元数据预算、单条消息最多 32 KiB 内存估算、事件列表最多 2000 项。消息采用固定高度虚拟列表，原文只放文本元素；首个 terminal 为终态，后续消息和重复完成均拒绝。此视图显示当前事件协议的消息及语句完成数；原生 PostgreSQL NOTICE 捕获尚未接入。

## 临时连接与失联消费者

连接测试采用应用共享的独立四槽额度；超额直接返回 `database_test_limit`，不建立无限握手队列。许可覆盖凭据读取、SSH/数据库握手和测试连接销毁；后台凭据读取持有共享许可，即使调用方中止也不会提前释放仍在执行的阻塞工作。测试许可与查询数据额度、服务端取消路径分开，测试饱和不会阻止取消。

运行中的消费者 15 秒不确认导致明确的消费超时，走独立取消和协议栅栏。终态不受批次额度阻塞；终态后未确认额度仅保留最多 5 秒，仍无 ACK 则隔离连接、销毁任务并归还额度。服务端结果已经确定时保持原终态，隔离不是自动重发授权，也不把未送达的预览当完整结果。

预览终态区分单值、行数及字节上限：超过 4 KiB 的值保留 cell 截断位并设置 valueLimit；若随后丢弃额外行则升级为 rowLimit，若批次字节额度耗尽则为 byteLimit。达到上限仍消费真实 CommandComplete/协议结束，包括不安全语句的 RETURNING 和后续脚本；错误或未知不能由显示上限改成成功。

## 构造预留与大值转换

`FlowBudget` 将未确认投递和正在构造的批次分别计费：投递沿用每查询 2 MiB / 应用 16 MiB；构造每个查询预留 2 MiB、应用总计 16 MiB。在创建列缓冲前取得构造许可，许可覆盖 raw builder、编码和序列化临时对象，发送或丢弃后释放。八个并发用户查询各持有至多一个构造许可，超额明确拒绝，不先构造再检查全局额度。该保守预留不是进程 RSS 上限；驱动单帧仍单独受 16 MiB 限制。

文本先检查完整逻辑长度，不复制完整值；仅借用合法 UTF-8 的至多 4 KiB 前缀。bytea 两种文本编码均扫描验证完整尾部、拒绝超过 8 MiB 的逻辑值，但只分配至多 4 KiB 的预览，独立保存截断位。每行预览原始字节超过批次可容纳范围时提前拒绝，避免先解码全行大二进制。`BatchBuilder` 接收预览和截断标识，不将裁剪后的字节误认为原值。任务 abort 的构造许可在 worker future 实际析构时归还，按异步资源回收观察，而非假设同步 close 调用立即完成全部析构。

## 预算诊断与运行脚本

`database_diagnostics` / `getDatabaseDiagnostics` 为已解锁的可信 WebView 返回只读快照。应用级投递/构造额度和临时连接测试数为全局计数；查询 ID、会话 ID、未确认批次数/字节及元数据队列只返回当前 owner 的项目，最多受会话数量约束。没有 SQL、参数、结果、主机、用户名、凭据或审批 token。读取不查询远端库、不保留历史快照、不记录内容日志；快照字段不保证在不同队列之间原子一致，也不等于实际进程 RSS。

构造计费为每个活跃 builder 的保守预留；投递计费是已发送而未连续确认的编码批次。驱动帧、元数据队列分别保留独立上限，后续进程树测量须同时观察这些缓冲，不能仅凭计数器推断全部内存。

`pnpm test:database-runtime --port <合成回环 PostgreSQL 端口> --scenario flow` 执行背压、owner 过滤、迟到控制和真实消费者失联测试；其他 scenario 为 `preview`、`cancel`、`production`。脚本只连接固定合成数据库夹具，必须显式提供端口，默认离线运行 Cargo；不会启动服务或读取保存的配置。输出各测试退出码和测试总墙钟时间（包括可能的编译），不是查询延迟/P95，也不是原生性能采样。持续额度回归以八个任务、16,000 次批次周转检查固定 4 批 / 每查询 2 MiB / 应用 16 MiB 平台，真实流控测试补充 socket、取消及失联路径。


## SQLite 后台会话

`connection.rs` 分派 PostgreSQL、MySQL/MariaDB 与 SQLite，其他标识保留但拒绝连接；共用 owner、审批、任务、ACK、构造预留与终态管理。SQLite 不接受网络密码或 SSH。`sqlite.rs` 为每个物理会话创建单独后台线程，应用最多 20 个原生工作线程（16 个会话与四个连接测试），两项控制队列；许可在线程真正退出后归还。打开/准备/步进均不占 UI 或异步运行时线程。

文件打开不使用 CREATE 或 URI 模式，先校验真实既有路径，拒绝应用配置目录与配置库硬链接；ATTACH 同样检查已有字面路径，动态路径保守拒绝。生产初始物理只读，首次批准写入且无事务时才能重新以读写打开；之后保留物理连接及临时表，通过 query_only 与 authorizer 重锁。实际 database_list 进入审批上下文，ATTACH 等变化撤销旧授权。保护性 PRAGMA、load_extension 即使获批也不可绕过。路径检查不是对本机恶意并发替换文件的通用沙箱。

原生 Batch 顺序准备脚本，保留触发器/字符串中的分号；输出经容量一的异步通道逐项应答，后台线程等待流控后才构造下一批。数值按实际存储类型传输，整数不经浮点；BLOB/文本只复制最多 4 KiB 预览。达到显示上限仍步进到原生结束，RETURNING 不提前成功。SQLite 自身可能为排序或 RETURNING 缓冲数据：单值/SQL/列数/VM 指令数限制、2 MiB 页缓存、禁用 mmap、临时数据写文件共同控制工作集；进度回调及每行边界采样进程内 SQLite 分配量，超过 128 MiB 则中断当前外部查询。该指标包含应用配置库和其他会话，阈值检查存在采样间隔，不是精确 RSS 上限，不设置会影响应用配置库的全局 allocator 上限。

取消采用递增代次及 InterruptHandle；迟到的排队任务不能重置取消状态，后继任务先等待原生队列屏障确认旧 statement 已释放。忙锁最多等待两秒；普通 busy/readonly 错误可清理后复用，I/O、损坏或磁盘满返回未知并隔离，不重发。线程释放时原生连接关闭并回滚未提交事务；网络文件系统阻塞等不可中断系统调用不承诺即时退出。

诊断中的帧上限与 RowDescription 队列属于 PostgreSQL；SQLite 元数据队列计数为零，不代表其原生内存为零。普通查询依然受统一 120 秒截止和所有前后端批次预算限制。


## MySQL / MariaDB 驱动基础

固定 `mysql_async = 0.37.1`，关闭默认 feature，仅启用 minimal-rust、rustls-tls、ring；不启用可能记录 SQL 的 tracing。驱动使用内置 WebPKI 根与显式 CA，CA 输入最多 1 MiB；应用显式初始化 Rustls ring 默认 provider（已有 provider 不覆盖）。验证使用配置中的真实数据库主机，SSH 桥接时通过 resolved_ips 指定回环地址，不改变 TLS 身份；配置 TLS 后服务端缺少 SSL 能力时拒绝认证，不能降级。依据见 [驱动选项](https://docs.rs/mysql_async/0.37.1/mysql_async/struct.OptsBuilder.html)及 [TLS 选项](https://docs.rs/mysql_async/0.37.1/mysql_async/struct.SslOpts.html)。

每物理连接由独立 Tokio actor 持有，两项请求队列、容量一的结果通道逐项应答。丢弃 UI future 不丢弃正在读取的驱动 future，取消控制不等待数据 actor 的会话锁；真实完成后再通过 PING 和 OK packet 状态栅栏观察事务。MariaDB 可能留下一个已收到的服务器错误，栅栏只消费该错误后再要求新的 PING OK，不重复原 SQL。关闭走显式 disconnect，避免驱动默认 Drop 自动无界排空。连接握手和会话初始化各 15 秒截止，原生 worker 许可在执行任务退出后释放。

原始脚本经 COM_QUERY 顺序流式读取多结果；服务端文本协议值保留原字节，不转换整数、小数和日期为浮点。按真实列类型/字符集区别文本与 BLOB，借用至多 4 KiB 的预览；接收包上限 16 MiB、逻辑单值上限 8 MiB、列数 4096，并使用共同的构造和投递预算。驱动在应用预览前仍会分配一个受限完整包和该行值。固定本地补丁后的驱动全局 buffer pool 默认最多 16 个缓存项，每项归还时尝试收缩至 512 KiB（名义 8 MiB）；这些缓存、行解码和当前列描述不属于 IPC 额度，原生进程树测量必须包含它们，不宣称现有批次额度就是整个驱动内存限制。MySQL/MariaDB 不使用 PostgreSQL RowDescription 队列，相关诊断计数为零。

实际引擎必须与配置相符；当前基础要求 MySQL 8.0+ / MariaDB 10.6+ 的角色和会话能力，但实测版本仅以验证记录为准，不因版本满足下限声称已验收。会话设为 utf8mb4、UTC；MySQL 初始 max_execution_time=30000（仅适用其支持的 SELECT），MariaDB max_statement_time=30；共同客户端截止仍为 120 秒。生产策略核对各自的 transaction_read_only / tx_read_only 与真实事务标志，CURRENT_ROLE / sql_mode 纳入实际上下文。可执行注释不能按解析器忽略后的表面 SELECT 自动放行。

当前控制取消核对目标连接的随机连接属性后发送 KILL QUERY，需读取本会话连接属性的权限；数据栅栏完成前不接纳后继查询。合成 SSH、目标线程替换、取消权限不足及生产保护矩阵已分别回归；原生窗口、真实 TOFU/系统凭据及生产部署仍按后续验收记录。界面已启用四种引擎，版本与取消权限见能力面板；原生验收和完整工作区交付仍需完成后续任务。


## 网络引擎的只读和取消补强

函数自动读取白名单按引擎区分，不能把 PostgreSQL 的 `json_agg` 等名称当作 MySQL 内建函数。普通 EXPLAIN 也检查其中的函数/表函数/自定义类型；MySQL/MariaDB 可执行注释及网络引擎含反斜杠的提交按未知语句处理，避免会话字符串模式与解析器假设不一致。未知提交需明确审批，原文仍不改写。当前事务使用实际 IN_TRANS_READONLY 标志；空闲时才核对下一事务的只读默认值。

MySQL/MariaDB 单独 ROLLBACK 返回警告时，不以空闲状态证明完整回滚；回滚关闭返回未确认。混合脚本中已观察到的零列 OK 包警告会成为受限、脱敏消息，后续 SELECT 不抹去该提示。不会把警告原文中的数据或 SQL 回显到用户。非事务表、临时表差异和 DDL 自动提交遵循实际引擎行为，不能由 ROLLBACK 保证全部撤销，参见 [MySQL 8.4 事务说明](https://dev.mysql.com/doc/refman/8.4/en/commit.html)和 [MariaDB 事务说明](https://mariadb.com/docs/server/reference/sql-statements/transactions/start-transaction)。未知 UDF、外部副作用及管理员行为仍需最小权限账号约束。

`mysql/control.rs` 以配置键和弱引用注册同一目标的单槽控制额度，过期条目在插入前清理；应用合计四个物理控制连接，不为每标签保留空闲控制 socket。许可随控制连接实际断开/一秒关闭截止清理后归还。控制读取目标随机握手属性后才发送 KILL QUERY，数据屏障完成前不运行后继 SQL；权限不足、身份不符或期限内无法确认时隔离并报告未知，不重发。用户可看到经过归一化的取消失败原因。

TLS 请求能力修复和空闲缓冲池预算由 [本地依赖补丁](../../src-tauri/vendor/mysql_async/DUO_PATCHES.md)维护；只改两份驱动源码，保留上游 MIT / Apache-2.0 许可和原包摘要。初次 SslRequest 和后续握手均声明 CLIENT_CONNECT_ATTRS，避免 TLS 下丢弃取消用会话标识；不能通过去掉 TLS 或跳过 nonce 核对来修复此问题。

共享 SSH 池将交互服务收进内部服务对象，生产构造仍必须提供原有 TOFU、认证与应用句柄。无界面测试只注入已经过严格公钥固定和密码认证的加密 transport；不存在交互服务时不允许建立/重连新 transport，失败的 Connecting 项会清理。固定测试公钥及该构造仅在 cfg(test) 编译，生产身份验证规则保持原样。


## 引擎能力与统一契约

`database_list_capabilities` 返回后端支持目录；`database_get_capabilities(target)` 返回当前 owner 与会话代次对应的缓存快照，命令仍要求可信且已解锁的调用方。快照不查询远端，不争用运行中的数据连接，也不返回目标、用户名、凭据、SQL 或内部 owner。Rust/TypeScript 共享严格 camelCase golden，未知引擎保留标识且所有执行能力为 false。引擎支持计划语法不代表结构导航/计划界面已经完成。

PostgreSQL 缓存启动参数的服务端版本，MySQL/MariaDB 缓存 VERSION() 与初次连接属性身份探测，SQLite 使用 bundled 原生版本。MySQL/MariaDB 建连先验证只读约束，再按环境恢复可写策略；取消属性探测权限不足不阻止普通连接，能力面板明确显示未确认。能力是连接时快照，每次实际取消仍独立核对身份与权限，后续授权变化不会被缓存绕过。

界面从后端目录决定已知引擎是否可以连接，避免未知引擎回退；四种引擎的表单草稿分别保留端口、Schema 或文件路径。能力对话框复用共享 Dialog 与语义 token，窄屏只在表格内部横向滚动，关闭恢复焦点。详情读取失败可重试并保留 SQL 草稿。

统一真实引擎入口为 `pnpm test:database-runtime --scenario engines --port <PG 回环端口> --mysql-port <MySQL 回环端口> --mariadb-port <MariaDB 回环端口> --ca <合成公共 CA 绝对路径>`。准备可丢弃的合成服务后，可用 [MySQL/MariaDB 初始化夹具](../../tests/fixtures/database-mysql-setup.sql)设置测试账号与权限，再配置两个服务的 localhost TLS 证书。MariaDB 需启用 performance_schema，配置文件需非全局可写，重启后重新读取实际映射端口。脚本组合跨语言契约、真实 SQLite、PostgreSQL、多结果/TLS/SSH/权限受限取消/生产只读及字符串模式场景，不创建服务或读取用户配置。输出耗时包含编译，不是原生性能数据。


本机收藏以最多 1,000 条和 16 MiB 双限额保护；SQL、名称、引用的 UTF-8 字节和固定记录开销均计费，空正文也消耗额度。保存使用 immediate 事务，超限/无效标识/约束失败不会覆盖已有内容。读取先在同一快照检查数量与容量，再物化正文，避免旧版或异常本机数据触发无界分配。历史以 1,000 条、8 MiB 载荷和 30 天限制，读取也在事务内清理过期内容，不依赖下一次执行 SQL；关闭 SQL 历史开关不隐式删除已有记录，立即清除使用独立动作。历史/收藏管理界面及运行记录已接入；空间、编辑器比例与关系图几何恢复已接入，完整标签列布局和未连接标签恢复仍未完成。


## 查询库索引与运行历史

`database_library.rs` 提供最多 100 条的本机游标页；界面每页 50 条。收藏索引只有名称与空间/配置引用，历史索引只有时间、状态、耗时及正文存在标记。索引/搜索不选择或匹配 SQL 正文；完整正文通过独立 get 命令在用户明确打开/编辑时读取。命令要求可信且已解锁的调用方，本机库按配置引用共享，不接受客户端 owner。DTO 以 Rust/TypeScript golden 检查严格 camelCase、精确字符串 ID/耗时及不混入正文或凭据。

执行分类阶段捕获历史许可，许可不包含 SQL。编号迁移 `021_database_history_privacy.sql` 增加清理/同意代次默认值与分页索引，幂等且与原迁移共用事务。开始记录在 immediate 事务内比较当前代次：清理代次改变则放弃排队中的旧记录；同意代次改变则只记录元数据，不能补存旧 SQL。默认不开正文时不为历史额外克隆 SQL；用户启用后副本受原提交 2 MiB、八个活跃查询的限制。初始历史为 unknown；正常结束只按记录 ID UPDATE 状态/耗时，清除、配额淘汰或到期后不会重新 INSERT。worker 中断保留 unknown，不把它当作已执行成功。

历史失败不改变实际 SQL 终态或重发原文，终态附带脱敏的本机保存警告；生产写前审计仍是独立的强制保护。查询库读取失败不改草稿；打开前比较 Monaco 版本，替换通过 undoable edit，取消替换保留编辑器。表单保存失败保留名称/正文，收藏不隐式改变 SQL 历史开关。焦点切回窗口时读取权威开关；异步读取代次阻止旧响应覆盖刚修改的偏好。

当前查询库入口在已连接 SQL 页；持久记录可以在手动重连后重新打开，不代表未连接标签、完整布局或统一标签恢复已经实现。


## 统一标签与窗口内布局

`workspaceBridge.ts` 仅向 App 发布 SQL 标签的标题/来源、dirty/running 和选中状态；没有 SQL、结果、凭据或生产授权。主窗口使用既有 WorkspaceTabStrip 选择、排序、改名、复制、移窗和关闭，数据库控制器仍持有实际会话及 pane。标签没有 SSH connectionKey，连接分组/批量关闭某 SSH 主机不包含 SQL；命令面板也不将 SQL 误当作终端。运行任务或未结束事务的 SQL 标签不会进入移窗路径。

每个 SQL pane 的 React key、Monaco model 与结果 store 在全局标签切换时保持不变。隐藏后停止表格订阅及虚拟化观察；恢复时以仅保存在内存中的行列偏移初始化虚拟器，并在布局完成后恢复 DOM 滚动。若后台已淘汰行，按首个保留行修正偏移，不自动补查；选区和列宽保留在原组件。运行状态信号只在开始/结束更新外层标签，不把批次或 SQL 提交到 App 状态。现有助手仍由 AppLayout 的共享 dock 挂载，移动方向只改变布局，不另建数据库专用助手。隐藏导航图标不会使已打开的 SQL 标签不可达。

双击复制在点击时捕获至多 2 MiB 草稿，通过正常连接流程建立新的物理会话，缺密码时沿用本次密码弹窗；草稿在新 pane 初始化，不复制结果或授权。初始内容迟到时仅能写入尚未编辑的空文档。编号在状态 updater 外分配，避免 React StrictMode 重复执行 updater 引起副作用。连接操作有同步互斥标记，复制快照不依赖可变的后续输入。

单标签/批量关闭共用新鲜会话状态和草稿确认；任务仍运行或清理时保留页面。确认前后比较 Monaco 版本，改变则重新确认；提交关闭期间冻结编辑器，错误后恢复编辑，不在慢 IPC 期间丢弃新输入。批量动作按现有标签条规则逐项处理，某项取消不关闭该项。窗口/应用退出使用下面的准备协议；空闲标签移窗使用下一节的 owner 交接协议，但原生窗口销毁与共享 SSH 隔离仍需实机验收。

## 空闲 SQL 标签移窗交接

移窗使用后端单次 token，而不是由渲染层直接改 owner。源窗口 `prepare_session_handoff` 校验目标会话仍归调用者、没有运行任务/取消清理/失效状态、事务为 idle 且物理连接可用，然后设置 `Entry.handoff` 冻结查询与生产审批。冻结期间源窗口不能再启动 SQL、准备/确认审批或回滚关闭；token 60 秒后过期，但过期本身不自动解冻，源窗口必须显式 abort 或由窗口销毁清理，避免并发恢复旧代次。

新窗口只能 claim 被 token 指定的目标标签，并复核源 owner、旧 generation、配置 revision、事务和冻结标记。commit 再次核对后转移逻辑 owner、生成新 generation、撤销旧审批与 ACK 身份并清除冻结；旧的 source generation 立即不再匹配。成功提交后 abort 被拒绝，源窗口不能“恢复”已被目标接管的会话。目标窗口加载失败、claim/commit 失败或等待超时则由源窗口 abort 并保留本地标签；源窗口以 `handoff_status` 轮询 prepared/claimed/committed/expired/missing，只有 `committed` 才 `forget` 原标签。窗口销毁清理与 token 绑定的 source/target 冻结，未提交的物理连接仍由后端回收。

该协议验证逻辑 owner 的唯一性和源端本地标签保留；7.2 的合成/窗口状态机部分已完成。原生窗口销毁、跨进程共享 SSH 隔离及真实设备验收仍由 7.3 跟踪。

布局使用 `dssh.database.layout.v1.<窗口标识>` 本机偏好，严格允许 version、spaceId 与每配置的编辑器比例。最多 64 KiB / 256 个比例，范围 20%–75%；拒绝正文、结果、会话与解锁字段，未知版本或存储错误使用默认布局并提示。只在用户确认调整/选择空间时保存，不在窗口缩放或 dock 拟合时回写。分隔条按动画帧更新局部视图，取消恢复原比例；单列 minmax(0,1fr) 防止 Monaco 的旧宽度把缩小后的主区撑开。空间与编辑器比例按窗口恢复已实现；完整标签列布局和未连接标签的持久恢复仍未完成，未保存 SQL 仍不落盘。

关系图几何独立保存于 `dssh.database.relation.v1.<窗口>.<配置>.<schema>.<表>`，严格允许 positions、scale 与 pan，最多 64 KiB / 100 个节点位置，坐标和缩放范围受限；不混入编辑器比例，也拒绝 SQL、行、选中单元格或秘密字段。关系图布局在独立 Worker 中计算，节点/边变更会终止上一 Worker 或使其 generation 失效；5 秒超时或 Worker 不可用时回退到同一 100 节点上限的确定性布局，旧结果不会写入新目标。渲染按当前平移/缩放裁剪可见节点，缩小时隐藏字段/结构文本；小地图只绘制同一受限图，不读取额外数据。

跨 schema 的“打开关联行”先切换对象目录 schema，再等待该 schema 的对象页加载完成并通过 `loadedScope` 核对后才选中目标表；不会用新 schema 的旧对象列表按同名误选。关联行过滤器只接受结果列 origin、完整键值、非 NULL 且未截断的单元格，跨 schema/复合键按目标列顺序绑定；继续使用参数化只读浏览，不改变当前事务。表结构工作区的详情抽屉按窗口保存开关，索引/外键/DDL 按需打开，关闭后焦点返回触发按钮。


`windowClose.ts` 将数据库关闭拆为 prepare / valid / commit / cancel。准备阶段持有本窗口操作锁，先同步冻结 pane，再读取本 owner 的会话列表并逐项收集草稿/事务决定；不执行关闭。pane 身份用稳定内存 token，版本用 Monaco revision，不依赖 React ref 句柄对象身份。正在执行、提交审批或等待确认的 pane 不可准备关闭。异步响应后和提交前复核身份、代次、事务状态及全部 pane；取消/跨窗口退出 abort 恢复可编辑状态，迟到准备响应不能继续关闭。

App 将该计划与已有编辑器/终端退出协调器组合。只有所有本窗口决定齐备才返回可验证计划，应用退出仍通过原有跨窗口 prepare / validate / commit 协议；没有 SQL 或结果跨窗。commit 先处理数据库，失败不提前关闭 SSH/编辑器；事务回滚未知时停止后续数据库关闭并保留窗口。已完成关闭不能撤销，后续错误不会重建会话或重放 SQL。正常/异常原生 owner 销毁清理仍沿用后端，真实窗口交互和共享 SSH 隔离需原生验收。

## 有界对象目录与结构读取

`database_catalog` 接收严格 camelCase 的会话 target、结构 section、schema/object、文字搜索和游标，不接收 SQL。`catalog/plan.rs` 为四种引擎生成固定只读计划；目录按名字的二进制顺序键集分页，每页最多 200 条并只多取一条判断后续，搜索使用文字子串而非 LIKE 模式。MySQL/MariaDB 的 schema/table 条件使用二进制精确比较，避免系统目录的大小写不敏感排序规则混入另一张表。结构按单个对象读取列、主键/索引、真实复合外键和可获得的 DDL，不在连接时逐表 describe 或 COUNT。SQLite 仅读取配置文件 main，临时表/用户 ATTACH 不进入独立元数据会话。实现依据为 [SQLite PRAGMA](https://www.sqlite.org/pragma.html)、[PostgreSQL 系统目录](https://www.postgresql.org/docs/17/catalogs.html)与 [MySQL INFORMATION_SCHEMA](https://dev.mysql.com/doc/refman/8.4/en/information-schema.html)；MySQL/MariaDB 的索引表达式与可见/忽略字段分别查询，不能直接共用不存在的列。

PostgreSQL 当前没有完整 CREATE TABLE 的保真渲染，DDL section 返回 unsupported，不拼出遗漏约束/分区/存储属性的定义。SQLite 与 MySQL/MariaDB 从实际 schema/SHOW CREATE 读取；超过 4 KiB 的单值标记预览截断。每页明确区分 complete、truncated、permissionRequired、unsupported 与 unavailable。详情先检查对象存在性，不可见或失效时不伪报“没有外键”；所有目录只代表当前账号可见范围。游标标识不受支持时停止翻页并提示缩小搜索。

`manager/catalog.rs` 使用同一路由/TLS 和独立的物理只读连接，不修改 SQL 标签的事务、会话上下文或临时表。用户会话内额外保留一份 `Arc<Zeroizing<String>>` 凭据，供后端创建元数据连接；本次密码与保存密码采用相同的 64 KiB 字节上限，超限在创建连接/额外副本前拒绝；不进入 DTO、缓存、日志或持久化，最后持有者释放时清零。Entry 的目录生命周期 token 在关闭窗口/会话或配置失效删除 Entry 时取消；排队中的工作随之退出，迟到结果必须再次通过 owner/generation 与持久配置 revision 检查。IPC 消费方消失不会丢弃清理责任；读失败/取消时持有容量直到受限取消和 fence 完成，连接不复用。

`catalog/cache.rs` 限制应用四个活跃元数据连接、每配置一个连接、总计 32 个已接纳请求（含运行及排队）；同配置先串行，再检查缓存，使同页并发请求合并读取。每页响应最多 1 MiB，复用驱动原有批次/构造预算；查询总期限 10 秒，错误后清理最多再等待 5 秒。缓存最多 128 页 / 8 MiB，计入键、范围及固定开销，30 秒过期。范围版本最多 128 项，配置锁最多 32 项；淘汰再创建的范围分配新版本，不能让旧请求恢复写入。

缓存范围含 owner、物理会话代次、配置 revision、section 及 schema/object；页键另含搜索/游标。刷新只使该结构范围失效，不清空其他表或 section。刷新发生在读取期间时，旧 ticket 无法发布；返回和命中缓存前仍核对原生会话及持久配置。元数据不写查询历史，也不持久保存目录或结果。对象浏览器、表数据/结构入口、详情抽屉和 schema 补全已接入；真实大 schema 延迟、权限差异和原生 WebView 仍按验证记录限定。

专项入口为 `pnpm test:database-runtime --scenario catalog --port <PG 回环端口> --mysql-port <MySQL 回环端口> --mariadb-port <MariaDB 回环端口>`。它只针对使用公开合成账号的临时回环服务，组合契约、缓存/SQLite、manager 及真实网络目录测试；网络目录专项使用明确的无 TLS 夹具，不提供 TLS 证据。原有 engines 场景也包含这些检查，并继续要求合成 CA 与既有 TLS/SSH 回归。

## 表浏览、索引感知分页与流式导出

`database_browse` 把当前表结构换算为生成查询：选择列、字面值过滤、排序、键集分页或受限 OFFSET。列与表名只来自已验证目录，过滤值全部通过驱动参数绑定；不把单元格文本或用户输入拼接进 SQL。页大小固定 500，先多取一条判断后续，默认不发 COUNT；计数使用独立可取消任务，取消仍尝试服务端取消与 fence。

`browse_index.rs` 从目录索引元数据选择完整唯一键，不按列名猜测：要求索引非 partial、非表达式、无前缀长度、非 invisible，并包含全部排序列；主键/唯一索引可为复合键。SQLite 的 `INTEGER PRIMARY KEY` 回退为 rowid。无完整唯一键时不使用伪键集，退回最多 10,000 行的 OFFSET 并在响应中标识实际分页方式。键集投影保持键列原值，PostgreSQL 对文本参数先 `CAST(... AS text)` 再转为实际类型以保留索引选择；MySQL/MariaDB 用 `<=>` 处理 NULL；SQLite 用 `IS`。非原生 NULL 顺序使用 `(col IS NULL)` 组成组键，避免假装引擎支持 `NULLS FIRST/LAST`。前端只在 Keyset 页使用 `after` 游标，OFFSET 按实际行数推进，不提供虚假总页数。索引感知仅在 SQLite 真库执行验证；PostgreSQL/MySQL 目前只验证生成 SQL 与绑定形状，真实网络引擎覆盖仍需验收。

导出分两种明确范围。已加载范围只编码前端当前驻留的行，CSV 与 JSON Lines 都在后端流式写出；精确数值不经过 JS number，NULL 与空字符串分离，二进制按既有显示/十六进制约定，截断预览使用显式标记，不冒充完整值。全量导出必须由用户显式选择，并重新执行当前提交的单条只读 SQL；它使用独立只读连接与独立受限任务，不接受脚本、写入或未知语句，有未结束事务的会话也拒绝自动重执行。导出结果可能与当前预览不同，界面在开始前提示。

全量导出仍经过同一 Schema/权限、只读策略与路由，不改变交互会话事务或临时表。输出写目标同目录的唯一临时文件，成功后才原子替换；覆盖已有目标需明确确认，取消、磁盘满、无权限或失败会清理临时文件并保留原目标。进度只上报行数与字节数，前端不接收完整导出内容；完成任务在 30 秒后回收，避免状态无界增长。真实大结果并发终端/SFTP 的峰值与取消验证仍属未完成的原生性能验收。

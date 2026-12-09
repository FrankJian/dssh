# 数据库工作区验证记录

日期：2026-12-07；生产保护、空间与编辑器/表格补充：2026-12-08。需求见 [变更提案](../../openspec/changes/add-database-workspace/proposal.md)，进度只维护在 [tasks](../../openspec/changes/add-database-workspace/tasks.md)，模块边界见 [架构](../architecture/database-workspace.md)，当前操作方法见 [使用指南](../guides/database.md)。

当前已有连接库、空间和 PostgreSQL / SQLite SQL/结果基础页面；完整变更仍在实施中，未发布，也未完成两平台安装包验收。

## 前端与浏览器

- `pnpm exec tsc --noEmit`、`pnpm build` 通过；数据库为独立懒加载 chunk，Monaco 复用本地加载器。构建仍有已有的大 chunk 提示，未宣称应用包体已全面优化。
- `pnpm test:database`：21 项通过，覆盖跨语言 ABI golden、未知引擎、公共响应无秘密字段、可重复合成数据、服务错误归一化、修订号、packed cell 保真、旧代次/未来序号拒绝、16 MiB 标签缓存及 64 MiB 窗口 LRU 淘汰。
- `pnpm test:database-browser`：29 项通过。连接库验证深浅主题、测试/保存失败保留输入、复制无密码、删除取消、1000 连接仅渲染视口及 560px 窄布局。SQL 页面验证事件早于 invoke 返回、10,000 行 × 100 列的双向虚拟滚动、末行末列可见、表头横向对齐、单元格 DOM 少于 1600/表头少于 20、50 个批次均确认、生产拒绝、Cmd/Ctrl+Enter、取消身份及草稿关闭取消。
- 页面截图由该浏览器脚本写入系统临时目录的 `dssh-database-{wide,narrow,query-wide,query-narrow}.png`；已人工查看连接库深浅/宽窄及 SQL 结果截图。这些为 Chromium 合成 IPC 页面，不是 WKWebView/WebView2 或真实数据库页面联调。
- 受影响模块回归：连接库 41、统一标签 12、侧栏 8、快捷键 2、助手停靠 9、文本编辑器 101 项通过。快捷键两平台用例是事件模拟，不能当作原生键盘验收。

## Rust 与迁移

- `cargo fmt --check`、`cargo clippy --offline --all-targets -- -D warnings` 与完整 `cargo test --offline` 通过：394 项通过、23 项 ignored，主程序和 doctest 均通过。数据库基线 3 项 ignored 场景、生产保护补充 1 项及资源/预览补充 5 项已在合成环境另行显式执行通过；其余 ignored 不作为已验证证据。

- 数据库筛选回归覆盖 ABI、帧上限、UTF-8 预览、NULL/空值/二进制、大整数、SQL 分类（含 CTE、锁、FROM/LATERAL 函数）、生产默认只读、逐查询/全局额度、错误 ACK、归属/代次与配置失效只发送一次未知终态。
- 迁移回归使用临时旧库，子进程在迁移事务中途 `exit(17)`，绕过 Rust Drop；重启后旧秘密保留，8 张新表完整创建、外键检查通过，旧 SSH 导出没有混入数据库连接。另覆盖重复启动、乐观修订、未知引擎保留及空间删除不拥有凭据。
- 凭据使用内存 mock 注入系统库写入/移除失败和 SQLite 提交失败，验证新旧引用清理重试、复制不继承密码、删除一个配置不删除另一个密码及配置库没有明文密码；这不是系统钥匙串实机测试。
- `cargo metadata --offline --locked --format-version 1 --filter-platform ...` 在 `aarch64-apple-darwin` 与 `x86_64-pc-windows-msvc` 依赖图均解析成功；本机仅安装 macOS Rust target，Windows 未编译或原生运行。

## 合成 PostgreSQL 实测

使用两个仅监听 `127.0.0.1` 的临时 PostgreSQL 容器，固定用户名/密码/数据库均为合成夹具值；不读取用户配置或真实凭据。服务端版本 `17.12 (Debian 17.12-1.pgdg13+1)`；镜像 `postgres:17`，下载 digest `sha256:97fb53376be3e4fb1a8a61421daa69dcc3bf2fa39bda3259f5245f9a455af1a9`。TLS 夹具在容器内生成一天有效的合成 CA 与仅含 `DNS:localhost` 的服务器证书，证书私钥不复制到仓库或日志。

显式执行以下 ignored 测试均通过：

- `synthetic_postgres_connect_read_only_cancel_and_no_tls_downgrade`：服务端只读建表拒绝、BEGIN/ROLLBACK 协议事务状态、pg_sleep 服务端取消、取消后读取及严格 TLS 拒绝明文服务。
- `synthetic_tls_verifies_ca_hostname_and_cancel_eof`：正确 CA/名称成功，错误主机名及系统不信任合成 CA 均拒绝；显式不验证模式可以连接；TLS 控制路径取消并等待 EOF，再通过协议栅栏复用。
- `synthetic_streaming_preserves_types_multisets_and_exact_preview_boundary`：真实 int8/numeric/bytea 类型和精确内容、微秒级带时区时间、Unicode、NULL/空字符串、多结果集、第二条运行失败保留第一条完成事件并停止后继、恰好 10,000 行不截断及观察到第 10,001 行才标记截断。

复现时显式设置仅指向合成回环服务的 `DSSH_DATABASE_TEST_PORT`、`DSSH_DATABASE_TLS_TEST_PORT` 和公开 CA 路径 `DSSH_DATABASE_TLS_TEST_CA`，执行 `cargo test --offline --lib synthetic_ -- --ignored --nocapture`。不设置变量时默认测试不会接触外部数据库。

## 2026-12-08 生产保护补充

`synthetic_production_pipeline_checks_nonce_read_only_transactions_and_audit_failures` 在仅回环、独立临时配置库的真实 PostgreSQL 17.12 上通过。没有使用保存的用户配置、系统秘密或真实远程库。场景覆盖：直接调用无审批写入拒绝、SET / set_config 绕过拒绝、SQL 改动/重复 nonce 拒绝、跨窗口/会话审批隔离、实际限时到期但事务仍未提交、COMMIT 再审批、ROLLBACK 与回滚关闭、授权记录/发送记录失败不写入、完成记录失败仍只执行一次。

故障注入在看到 INSERT 完成事件后终止该合成后端进程，结果为 unknown，相关授权锁定，回滚不能伪报成功，其他会话继续读取且无 SQL 重放。脚本通过一段有界结果促使服务器刷新协议后再注入，不用固定睡眠假定写入已到达。

上下文验证覆盖发送前私有连接被测试代码切换到另一个含同名表的 schema：旧审批返回失效且另一张表保持空；正常 SET search_path / SET ROLE 后限时授权被撤销，下一审批展示实际 schema/身份。还验证 PostgreSQL DDL 自动提交不被之后的 ROLLBACK 撤销，EXPLAIN ANALYZE INSERT 只在审批后产生真实写入，失败事务可直接回滚。

生产保护单元测试覆盖单调时钟、最长 900 秒、60 秒审批、确认中到期、单次不能延长原限时权限、重复确认、目标/窗口/配置/实际上下文绑定、原子 nonce 消费和风险分类。共享生产 ABI golden 核对严格输入与不携带 owner/digest/秘密字段。

存储回归验证 020 迁移保留旧审计行且可重复启动；确认记录失败回滚整组授权记录，操作阶段幂等，不以未知覆盖已知完成；超过 10,000 条和 90 天的记录被淘汰，受限字段载荷保持预算内。

生产浏览器回归新增深浅主题确认、实际目标/完整 SQL、无 WHERE 风险、默认单次/最长 15 分钟、每次写入仍确认、立即重锁、过期、输入保留、SQL 修改废弃 nonce，以及事务关闭取消/回滚未知显示。页面截图为系统临时目录的 `dssh-production-{dark,light}.png`，已人工查看；确认内容使用不透明语义表面，避免后方 SQL 透出干扰判断。这仍是 Chromium 合成 IPC，不是原生数据库页面端到端验收。

## 局限

真实驱动与浏览器 IPC 夹具分别验证，尚未完成原生页面到驱动的端到端联调。SSH 数据库通路、TOFU/变更密钥、真实密码/私钥认证、系统凭据库及后台睡眠恢复仍需独立验收。MySQL/MariaDB、统一标签及移窗、结构/关系图、历史收藏界面和导出均不能宣称已交付。

百万行持续读取、32 MiB 后端预览字节边界、超大值峰值、慢消费者、跨窗口、取消与完成竞态及并发终端/SFTP 尚未完成原生 release 测量。字节额度不等于进程 RSS 限额；必须采样驱动内部预读、序列化临时对象及全部 WebView。单值最多 8 MiB 仍受 PostgreSQL 单帧 16 MiB 限制，较大的 bytea 文本编码可能先触发帧拒绝，不能承诺每种 8 MiB 值都可读取。

自定义配色、减少透明度、多 DPI、IME、屏幕阅读器、macOS/Windows 完整安装包、真实 SSH 和数据库场景仍未验收；不以构建、依赖解析或浏览器模拟代替。

## 空间与 SQL 编辑器/表格补充

空间排序使用真实 SQLite 临时库验证保存后重启顺序、连续位置、引用失败及重排中途触发器失败全部回滚。560px 浏览器验证新建/排序/引用/编辑入口与内联失败保留输入。导航回归保留已有偏好。

SQL 编辑器回归覆盖 PostgreSQL 引号、嵌套注释、E 字符串、dollar quote、Unicode 偏移、无法可靠分句提示，浏览器验证当前语句原文进入生产审批、选区仅提交所选内容、本地 Worker 格式化保留注释/撤销/错误草稿及慢结果不覆盖新编辑。双会话 model/草稿独立，本地查找无查询副作用。

表格浏览器补充覆盖深浅主题列宽键盘/拖动、固定四列后表头/单元格对齐、末行末列可见、Shift 矩形选区、精确 TSV 复制和全选超限。统计 Worker 保留 18014398509481987 合计；JSON 详情保留 9007199254740993，恶意 HTML 作为文本、按需 Hex 与关闭焦点返回。节点仍随视口有界；这不是原生滚动延迟或内存平台期测量。

消息视图回归覆盖 1000 条合成消息的虚拟列表（少于 30 条 DOM）、两结果集切换与视图保留、未知/失败终态、单值截断标识及新查询后的旧回调拒绝；原生服务端 NOTICE 捕获不在本次证据内。首个终态固定，迟到重复完成不覆盖取消。消息/描述共用 1 MiB 元数据预算，仅驻留内存，不新增 SQL/参数持久化。

扩展真实流式场景在临时 PostgreSQL 17.12（仅回环 32771，完成后清理）再次通过：保留 DO dollar quote 过程体内分号；过程体完成后 nextval 推进一次，随后错误停止，末尾 nextval 未执行，读取 last_value=1。序列变化不随事务回滚，避免用普通事务表回滚掩盖误执行；此证据验证脚本原样提交、首错停止与无自动重发。

最后的工具栏紧凑布局调整后，SQL/表格相关 6 项浏览器回归再次通过，类型检查及生产构建通过。已检查临时截图 `dssh-database-query-wide.png`、`dssh-database-query-narrow.png`、`dssh-database-grid-pinned-light.png` 与 `dssh-database-value-detail.png`；深浅/宽窄、固定列及详情层可读。截图来自隔离浏览器，不是 macOS/Windows 原生验收。受影响的 16 份 Markdown 文件相对链接检查无缺失，变更严格校验及 `git diff --check` 通过。

截图复核发现并修正固定列子层越过表头的问题：行建立独立堆叠上下文，所有单元格显式顶部对齐；后续回归同时检查横滚及纵滚后的表头纵坐标和命中层。固定表面与值详情使用语义表面叠加不透明应用底色，防止半透明 token 透出其他行。4 项表格回归再次通过；详情截图等待共享弹窗入场动画结束，避免将动画中间态误判为最终表面。

## 临时连接、背压和取消隔离补充

`connection_tests_reject_overload_and_caller_abort_releases_the_handshake_slot` 使用只监听回环且不认证的合成服务：四个真实握手占满测试许可，第五次明确拒绝且未新增 socket；中止后可复用槽位，全部中止后四个许可恢复，未创建用户会话。合成凭据不读取系统秘密。

在本次仅回环 PostgreSQL 17.12（端口 32772）上，`synthetic_backpressure_cancel_fence_and_late_controls_never_cancel_successors` 验证四批无 ACK 后没有第五批，投递字节保持平台；错误 owner/代次拒绝，取消在测试许可占满时仍完成，ACK 后预算归零，旧取消/ACK 不影响后继查询。另运行八组完成/取消竞态并立即复用，后继查询均完成。销毁生产者窗口后额度释放且真实 backend PID 消失，其他 owner 会话仍可执行。

`synthetic_cancel_transport_timeout_isolates_the_session_without_replaying_sql` 通过仅回环协议代理故意接受取消但不返回 EOF；结果为 unknown，连接隔离且拒绝后继 SQL，不能把“取消请求已发送”当作取消成功。代理只用于合成夹具，不采集或记录协议凭据。

`synthetic_disappeared_consumer_has_bounded_wait_and_reclaims_credit_after_stop` 真实等待消费者失联：四批后停止确认，15 秒后收到消费超时终态，等待 ACK 宽限后连接隔离且投递预算归零；终态后回收在 7 秒测试截止内。测试观察总耗时约 20 秒，不使用暂停时间模拟真实服务器。该结果仅验证任务/连接/额度的功能回收，不替代原生进程树内存测量。

`synthetic_returning_finishes_all_writes_after_row_byte_and_value_preview_limits` 真实验证 INSERT … RETURNING：10,000 行恰好完整、10,001 行行数截断、4096 字节完整/4097 字节单值预览、单值再触发行数上限的优先级，以及 10,001 行 × 5000 字节触发 32 MiB 编码预算。记录仅保留计数，不收集全部结果；每批不超过 512 KiB，确认后投递预算归零，独立计数核对全部写入行数。每段正常脚本还必须观察到尾部 DO 完成；超限后尾部除零仍返回错误，不能提前成功。

取消代理故障场景已扩展为实际返回 10,001 行、只显示 10,000 行后取消。前一语句完成信息保留，尾部还在运行；取消通道不确认 EOF 时仍报告 unknown 并隔离，不因预览截断声称脚本已结束。`exact_preview_byte_boundary_admits_the_last_batch_without_spending_credit_for_rejection` 验证字节恰好上限可接受最后一批，额外批被拒绝时不新增投递额度。

本轮最终检查：Rust 格式、严格 Clippy、完整测试（371 passed / 16 ignored）通过；新增四项 ignored 合成场景均显式通过，生产保护真实场景再次通过，前端数据库模块 20 项通过。本轮未修改界面或 IPC DTO，先前浏览器及生产构建证据保留为对应版本记录；真实 SSH、原生平台和进程树性能验收继续保持未完成。

## 构造预算与大值转换补充

构造许可覆盖八个并发 builder 的填充、编码和序列化；第九个在列缓冲分配之前拒绝，全部线程结束后额度归零。单元测试还核对大文本只借用 4 KiB 前缀（指针与原输入一致）、8 MiB 以上拒绝、过宽行拒绝、两种 bytea 尾部校验及至多 4096 字节容量、截断位和失败路径许可归还。

`synthetic_large_values_keep_bounded_text_and_binary_previews` 在新临时 PostgreSQL 17.12（回环 32773）上通过：3 MiB Unicode 文本和 1 MiB 二进制分别使用 hex / escape 输出，均仅投递合法的最多 4 KiB 预览并保持截断标识；大于 8 MiB 的文本拒绝，栅栏后预算归零。真实 RETURNING 行/字节边界再次通过。背压窗口销毁验证补充等待 worker future 析构，构造许可在 3 秒观察范围内归还；不将同步 abort 请求等同于实际析构完成。

构造预算改动后的完整 Rust 回归为 376 passed / 17 ignored，格式、严格 Clippy 通过；新增的大值场景及已有 RETURNING 场景均在回环 PostgreSQL 上显式通过。构造预留数值为保守工作集额度，不作为驱动、分配器及进程树的 RSS 测量替代。

诊断 ABI 使用 Rust/TypeScript 共享 golden，拒绝混入 SQL 字段；真实背压场景检查本 owner 的四批计数、构造/投递额度及其他 owner 无查询或元数据条目。持续周转测试在八个任务、16,000 次补充/确认后仍固定应用 16 MiB、每查询四批，未来 ACK 拒绝且 drop 后归零。该证据证明应用队列计费有界，不证明进程 RSS 已达原生验收阈值。

新运行入口 `pnpm test:database-runtime --port 32773 --scenario flow` 已用于仅回环合成库；非法端口 0 在连接前以退出码 2 拒绝。运行摘要仅含固定场景/测试名称、退出码和墙钟耗时，不含 SQL 或凭据。脚本不创建数据库、不改变保存的连接，也不把编译时间当查询性能。

预算诊断最终检查：Rust 全量 378 passed / 17 ignored、严格 Clippy、格式检查、TypeScript 类型检查、生产构建及前端数据库模块 21 项通过。运行脚本 flow 两项均通过（包括真实约 20 秒消费者超时），非法场景在连接前以退出码 2 拒绝。UI 未变化，没有把本轮静态/协议检查当作原生视觉或 RSS 验收。


## SQLite 文件引擎补充（2026-12-08）

SQLite 使用项目 bundled 原生库，在独立临时数据目录运行真实文件与 SQL，不连接用户数据。新增后端回归覆盖每会话事务/临时表隔离、精确大整数/NULL/空值/BLOB、多结果、已有文件打开且缺失文件不创建、应用配置库及硬链接隔离、字面 ATTACH 与动态路径拒绝、生产审批/nonce/PRAGMA 保护、只读权限文件、真实递归查询 interrupt 后紧接后继任务、两秒文件忙锁后复用、10,001 行 RETURNING 排空及全部实际写入。堆保护测试将仅测试阈值降低到一字节，证明拒绝和错误路径，不声称测量了真实 128 MiB 峰值。I/O 未知隔离通过注入原生 SQLITE_IOERR 错误验证，未模拟真实磁盘故障。

四项 SQLite 浏览器场景验证深浅主题、560px 文件表单、模拟原生选择器、无网络认证字段/密码弹窗、测试无 TLS 文案、切换引擎保留各自草稿、失败保留路径，以及旧密码转换必须确认清除。已人工检查临时截图 `dssh-sqlite-file-{light,dark}.png`，弹窗内容与按钮可读。选择器返回值是 IPC mock，未宣称原生选择器或正式包已验收。

前端类型检查、生产构建、数据库 21 项模块回归和全部 29 项浏览器回归通过。原生 release 内存、Windows 文件权限及网络文件系统仍未验证；SQLite 上线能力不代表整个多引擎工作区已交付。

SQLite 收尾增加回滚关闭、拒绝普通关闭未结束事务、销毁一个 owner 后释放文件写锁且另一 owner 继续读取，以及直接测试请求携带网络密码拒绝。十项 SQLite 专项通过，最终完整 Rust 为 388 passed / 17 ignored，格式和严格 Clippy 通过。八项 PostgreSQL 合成回归在回环 32774 再次通过，包括约 20 秒失联消费者回收；独立 TLS 场景本轮没有配置证书夹具，批量首次调用因缺变量失败，修正为显式排除后八项通过，先前 TLS 证据不扩大为本轮重测。


## MySQL / MariaDB 后端基础补充（2026-12-08）

新增两个 ignored 集成场景均显式执行，每个场景分别访问两个真实、仅回环的临时服务端：MySQL `8.4.13`，镜像 `mysql:8.4` digest `sha256:32e5836cf9530d670b55a27114f647c7d6bca27efacb87b47f83b41e7362c378`；MariaDB `11.4.14-MariaDB-ubu2404`，镜像 `mariadb:11.4` digest `sha256:221c31c85c2243416cd7067326bc803694243bcf1d1edd3e655bee3e3124a476`。账号、SQL 与数据全部为合成内容。运行端口 MySQL 32775、MariaDB 最终 32777；MariaDB 证书夹具重启后端口变化，旧端口失败不记为驱动回归通过。

`synthetic_mysql_and_mariadb_sessions_stream_types_cancel_and_production_policy` 核对 int8/unsigned 与 18 位小数精度、NULL/空值/BLOB/Unicode、微秒日期、零行与多结果集、临时表隔离、真实事务状态、服务端确认 SLEEP 已开始后取消、栅栏后立即后继查询及迟到取消拒绝；还覆盖恰好 10,000 行与第 10,001 行、大文本/二进制只投递最多 4 KiB、超过 8 MiB 值拒绝、已完成 INSERT 的影响行事件、脚本首错停止且计数仅为一次写入，以及生产无审批写入/COMMIT 拒绝和 ROLLBACK。取消测试账号显式具有读取 performance_schema.session_connect_attrs 的权限，不据此声称最小权限账号的全部取消路径已验收。

`synthetic_mysql_and_mariadb_tls_verify_ca_and_real_hostname` 使用一天有效的临时 CA 和仅含 DNS:localhost 的服务器证书。两引擎分别验证正确 CA/名称通过、IP 名称不匹配拒绝、未信任 CA 拒绝、显式不验证模式、明确关闭 TLS 及引擎配置不匹配拒绝。回环代理去掉真实 greeting 的 SSL 能力，严格 TLS 连接必须在发送认证响应之前退出；该场景验证不自动回退明文。证书私钥只在临时目录/合成容器，不进入仓库。初次测试发现 Rustls provider feature 歧义及 MariaDB 取消后残留错误，已修正后重跑通过，不将失败运行计作通过证据。

复现时准备上述合成服务、为两服务配置本地 CA 并读取实际映射端口，显式设置 `DSSH_DATABASE_MYSQL_TEST_PORT`、`DSSH_DATABASE_MARIADB_TEST_PORT` 与公开 `DSSH_DATABASE_MYSQL_TEST_CA`，运行 `cargo test --offline --manifest-path src-tauri/Cargo.toml synthetic_mysql_and_mariadb -- --ignored --nocapture`。默认全量测试不会访问这些外部服务。

普通回归新增列类型/二进制字符集/元数据上限及 UTF-8 检查、错误分类无服务器 SQL/密码回显、MySQL/MariaDB 可执行注释不能隐藏只读设置变更。Windows 目标离线 locked 依赖图解析通过，包含 mysql_async 0.37.1 / mysql_common 0.37.3；未编译或原生运行 Windows。界面未改，本轮不新增浏览器或安装包验收宣称；MySQL SSH、完整生产矩阵、能力 UI 与进程树内存仍未验收。

MySQL 基础适配最终检查：Rust 格式、严格 Clippy 和完整回归通过（391 passed / 19 ignored）；上述两项新增 ignored 双引擎场景另行显式通过。前端数据库模块 21 项通过，Windows 目标 locked 依赖解析通过；OpenSpec 变更严格校验、受影响文档相对链接及 git diff --check 通过。本轮没有修改页面或公共 DTO，现有浏览器/原生证据不扩大为 MySQL 页面验收。


## MySQL / MariaDB 生产保护与 SSH 补充（2026-12-08）

本轮在新建的回环 MySQL 8.4.13（32778）和 MariaDB 11.4.14（最终 32780）重跑基础、TLS 与三项新增集成场景，共五项 ignored 场景显式通过，每项分别覆盖两种服务端。镜像 digest 同上。MariaDB 配置临时 TLS 证书后的重启改变映射端口，读取实际端口后再测试；不把旧端口连接失败计为通过。

`synthetic_mysql_and_mariadb_readonly_settings_functions_ddl_and_rollback_warnings` 真实验证设置/可执行注释/未知函数与计划不绕过审批，直接 native 路径的 INSERT 和有副作用存储函数也被只读约束拒绝；批准后只执行一次。另覆盖显式只读事务、COMMIT 再审批、事务内错误后回滚、DDL 自动提交不被后续回滚撤销、MyISAM 写入回滚后仍保留、单独回滚失败提示/回滚关闭未确认，以及混合 ROLLBACK + SELECT 的警告不丢失。实际 USE 和 sql_mode 改动使旧上下文/限时授权失效，旧 nonce 不复用。

`synthetic_mysql_and_mariadb_ssh_bridge_pins_tls_cancels_and_reclaims_only_its_channels` 使用严格固定临时 Ed25519 公钥、验证合成密码的真实 russh 加密协议 peer；SSH 字节流在内存双工管道，数据库与私有桥是真实回环 TCP。经正常共享池 acquire / direct-tcpip / 通道许可路径访问服务端，TLS 仍核对 localhost，错 IP 证书名拒绝。测试等待两个真实 SLEEP 出现在服务端后，将控制目标替换为另一个活跃线程；nonce 不符拒绝且两查询仍活跃，随后正常并发取消、屏障和紧接后继查询均成功。私有地址实际为 127.0.0.1，第三 socket 被拒绝且不新增 SSH 通道；关闭数据库后，五秒观察截止内数据库通道与 peer 资源释放，仅保留的终端归属会话通道仍可收发，最后关闭后归零。该 peer 不是 OpenSSH 部署，也未验收原生 TOFU 弹窗或真实 SFTP 传输。

`synthetic_mysql_and_mariadb_cancel_permission_failure_reports_unknown_without_replay` 使用真实缺少连接属性 SELECT 权限的合成账号。确认 SQL 在服务端执行后取消，结果为 unknown，显示脱敏权限原因、会话失效，拒绝后继 SQL、错误 owner 和迟到控制；不会因取消请求已发送报告取消成功。夹具另行用该账号清理已知自有线程，不把测试清理当应用已确认服务端停止的证据。

集成测试发现 mysql_async 0.37.1 在 TLS SslRequest 中遗漏 CLIENT_CONNECT_ATTRS，普通明文连接可见的 nonce 在 TLS 下不可见。固定本地依赖补丁后，两种引擎隧道中的实际属性均与随机值相符，严格核对后取消通过；没有删掉身份验证。核对本地依赖与原始包，仅 `opts/mod.rs` 和 `buffer_pool.rs` 两份源码不同。缓冲池默认从 128 × 4 MiB 改为 16 × 512 KiB，并同步设计；这是静态默认缓存预算，不是原生 RSS 或长时间平台期实测。

`synthetic_network_string_modes_cannot_hide_writes_inside_a_read_submission` 在 PostgreSQL 17.12（32781）、MySQL 和 MariaDB 三种实际引擎上通过：合法切换字符串模式后，同一含隐藏写入的原文未经审批被拒绝、表计数保持零；完整审批后计数恰为一。这证明夹具确实含实际副作用，不能只用解析器单元测试推断安全。PostgreSQL 的八项既有合成场景也再次通过，含真实约 20 秒消费者失联回收；独立 PostgreSQL TLS 夹具未在本轮重建。

普通回归补充引擎函数白名单、EXPLAIN 内未知函数、字符串模式保守分类、同配置控制单槽与弱引用回收。前端数据库 21 项、SFTP 41 项回归通过。Windows locked 依赖图确认使用本地 mysql_async 0.37.1 补丁，仍未编译或原生运行 Windows；本轮没有页面变更，不扩大现有截图或正式包证据。

本轮最终检查：完整 Rust 394 passed / 23 ignored，主程序与 doctest 通过；格式和严格 Clippy 通过。上述五项双引擎、三网络引擎字符串模式及八项既有 PostgreSQL 场景分别显式通过，不将其余 ignored 计入实测。数据库 21 项、SFTP 41 项模块回归通过，Windows locked 依赖图解析使用本地补丁；OpenSpec 严格校验、受影响文档链接和 diff 空白检查均通过。


## 扩展引擎能力与界面接入（2026-12-08）

连接库与编辑表单已启用 PostgreSQL、MySQL、MariaDB、SQLite，未知引擎不回退。新增后端能力目录与 owner/代次约束的当前连接快照，版本来自真实启动信息/查询或 bundled SQLite。MySQL/MariaDB 连接时验证只读并探测本会话属性权限；缺权限仍可连接，能力为 permissionRequired，实际取消继续重新核对。真实长查询运行期间读取能力不改变 Running 状态，不等待查询结束；错误 owner 或旧代次均被拒绝。Rust/TypeScript golden 包含四种引擎、未知引擎和取消受限的快照，不包含连接目标、用户名、密码或 SQL。

统一运行器 engines 场景使用新建的仅回环 PostgreSQL 17.12（32782）、MySQL 8.4.13（32783）及 MariaDB 11.4.14（最终 32787）；镜像摘要与前文相同，初始化采用仓库合成账号夹具。临时 CA 与 localhost 证书沿用当天测试夹具。首次运行暴露 MariaDB 配置文件被全局可写权限忽略，以及默认未启用 performance_schema；修正权限、启用属性表并读取重启后的实际端口后重跑。先前失败运行不计通过。

engines 顺序执行跨语言契约、能力目录、九项 SQLite 原生文件测试、PostgreSQL 类型/多结果场景、五项 MySQL/MariaDB 双服务场景及三网络引擎字符串模式场景。原有 TLS 正确名称/错误名称/不信任 CA/拒绝明文降级、SSH 通道清理、生产只读与回滚限制、取消权限不足不重放均包含在该入口。非法端口 0 在建连前退出 2。此证据是原生 Rust 后端与合成服务集成，不是原生安装包端到端验收。

前端模块回归 24 项、完整浏览器回归 38 项通过（46.3 秒）；类型检查与生产构建通过。新增九项浏览器用例覆盖 MySQL/MariaDB 表单端口、Schema 差异、测试/保存/连接、各引擎草稿恢复、真实版本字段的模拟响应、权限提示、错误重试不改 SQL、未知引擎拒绝，以及深浅/自定义配色与焦点返回。已人工检查宽屏自定义紫色与 560px 深浅能力弹窗截图：内容保持不透明，表格内部横向滚动，操作可见。浏览器 IPC 使用 mock，不将 synthetic 版本文案计为服务端实测；真实版本验证来自上面的 Rust 场景。

原生系统凭据、正式包 WKWebView/WebView2、Windows、真实部署 SSH/SFTP 及进程树性能平台期仍未验收；关系图、表浏览键集分页、导出和统一标签等未完成任务保持原状态。

最终无临时诊断代码的复测：Rust 396 passed / 23 ignored，格式与严格 Clippy 通过；统一 engines 六组入口全部退出 0。临时容器仅用于合成数据，测试输出不包含 SQL 正文或凭据。


## 本机历史与收藏存储边界补充（2026-12-08）

历史读取在事务中执行 30 天、1,000 条与 8 MiB 清理，覆盖长时间未新增记录时的过期 SQL；容量计入 UTF-8 正文及元数据。关闭 SQL 历史开关保留既有记录，清除为独立操作。收藏限制 1,000 条与 16 MiB，空 SQL 的名称/引用/固定开销也计费；读取在物化正文前检查预算，保存校验受限标识并以事务保证拒绝不覆盖原收藏。

新增三项测试验证空闲读清理已提交且重开仍生效、Unicode 字节计费、关闭开关与清除的区别、1,001 条空收藏拒绝、上限内更新、超容量失败保留原 SQL、控制字符标识拒绝、收藏不启用 SQL 历史及删除空间不删连接。存储专项十项通过；修改后的完整 Rust 399 passed / 23 ignored，格式与严格 Clippy 通过。该改动没有新增界面或迁移，不改变既有导入导出格式。收藏/历史管理页、运行历史接入和布局恢复尚未完成，任务 2.4 保持未勾选。


## 查询历史与收藏接入（2026-12-08）

SQL 页新增命名收藏保存及查询库对话框，支持当前连接的收藏搜索/分页/编辑/删除，历史元数据分页、明确启用 SQL 正文及全局清除。索引每页 50 条（后端最多 100），只选择名称/引用或时间/状态/耗时，不取 SQL 正文。完整正文由独立 get 动作读取；打开只进行可撤销的编辑器替换，不执行 SQL。迟到正文与 Monaco 版本不符时拒绝覆盖。

执行路径捕获历史许可，初始写入 unknown；正常结束只 UPDATE 既有 ID。迁移 021 提供持久的清理与同意代次，测试验证旧排队记录遇到清理时跳过、关闭/重新启用不补存旧 SQL、清除后完成不重建记录。迁移失败注入确认事务回滚，重复启动不重置代次或旧历史开关。默认不克隆历史 SQL；启用后额外副本仍受提交大小及八任务上限约束，不作为 RSS 验收。

真实 SQLite 运行路径验证默认 SQL 字面量不保存、显式启用后保存原文、错误 owner 不记录，开始/结束历史写入失败后 INSERT 均只发生一次，并在成功 SQL 终态附带历史失败提示。重开配置库后收藏 SQL、历史与用户开关仍可读，新建 manager 没有自动会话；配置库及可用 WAL 不包含默认未保存的 SQL 字面量或仅在结果中生成的标记。该检查验证本次本机存储路径，不是系统钥匙串、正式安装包或取证擦除验收。

Rust/TypeScript 共享 library golden 验证 camelCase、严格拒绝索引 SQL 字段、精确 ID 与 u64 耗时字符串；分页测试遍历 105 条收藏，无重复或遗漏，并验证 SQL 字面量与通配字符不被当作正文搜索。原有容量/保留/空间删除隔离回归继续通过。

前端模块 26 项、完整浏览器 48 项、Rust 完整 405 passed / 23 ignored 通过；类型检查、生产构建、格式与严格 Clippy 通过。浏览器新增十项覆盖明确保存及刷新恢复、1,000 条收藏只渲染 50 条页、失败保留输入、替换取消/撤销、历史开关确认/清除、正文按需打开、编辑删除与迟到响应；IPC 为 mock，不计为原生包端到端验收。已人工检查 560px 自定义紫色深浅历史面板，正文区域不透明且关闭/分页可访问。

修改后的统一 engines 入口全部通过：PostgreSQL 17.12（32788）、MySQL 8.4.13（32789）、MariaDB 11.4.14（最终 32791），镜像摘要及临时 localhost CA 同前。包含真实 SQLite 十项、跨语言能力契约、PG 类型/多结果、五项双 MySQL/MariaDB TLS/SSH/取消/生产场景和三网络引擎字符串模式。flow 入口两项通过，消费者失联约 20 秒后有界回收。临时容器与匿名卷已清理。

查询库当前从已连接 SQL 页打开，重启后需手动连接；未连接标签、全局布局与统一标签恢复仍按未完成任务跟踪。Windows、真实部署 SSH/SFTP、原生窗口/凭据及进程树性能证据未扩大。

收尾补强：真实 SQLite 重开测试明确恢复命名收藏及 SQL 历史开关；浏览器先手动产生结果再刷新，两主题均确认进入页面没有自动连接、重连后编辑器与结果为空、仅明确打开收藏恢复 SQL 且没有重跑。两项复测通过。十项查询库专项通过，保存表单宽/窄深浅截图已人工检查，正文/焦点/取消/保存均可见。最后 Rust 格式及严格 Clippy 通过；OpenSpec 严格校验、受影响文档链接及 diff 空白检查通过。任务 9.4 完成，布局与未连接标签恢复仍由 2.4 / 6.2 跟踪。


## 统一 SQL 标签与窗口内布局（2026-12-08）

SQL 会话已接入主窗口共享标签条，支持选择、排序、重命名、双击复制及单项/批量关闭。数据库标签无 SSH connectionKey，不参与终端连接分组。复制只捕获受 2 MiB 限制的草稿并通过正常流程新建会话，不复制结果或生产授权，不自动执行。关闭读取新鲜会话状态，运行或清理阶段拒绝；事务沿用回滚确认，确认期间 SQL 变化则保留草稿并要求重新确认，提交关闭时冻结编辑器直到结果返回。

编辑器/结果分隔条支持拖动、键盘、取消和恢复默认。按窗口保存所选空间及按配置保存比例，严格允许字段、64 KiB / 256 项上限，拒绝 SQL/结果/会话/授权。损坏读取或保存失败显示提示，保留当前 SQL。刷新不自动连接、不恢复未保存 SQL。隐藏 SQL pane 保留原 Monaco model、结果 store、列与选区状态；停止结果订阅和虚拟化观察，以内存偏移恢复可见区域，避免只恢复 DOM 滚动却丢失虚拟器可见范围。后台淘汰行时修正偏移，不补查 SQL。

类型检查、生产构建及数据库模块 31 项通过；完整数据库浏览器 57 项通过。新增九项覆盖比例边界/拖动取消/失败重试/按窗口隔离、共享标签切换后 model/结果/选区/横纵滚动保持、独立复制、重命名/排序、运行关闭拒绝、批量取消及确认期间编辑保护。回归发现并修复 StrictMode updater 重复分配复制编号，以及暂停虚拟器后仅还原 DOM 偏移而未恢复可见范围的问题；修复后完整复测通过。

共享标签条浏览器 30 项通过，覆盖终端连接分组、重排、非 SSH 标签不归组、编辑器/SFTP 及运行关闭保护。受影响模块：workspace-tabs 12、connection-library 41、shortcuts 2、assistant-dock 9、sftp 41 项通过。人工检查 680px 深浅自定义紫色截图：工具栏换行、分隔条居中、内容不透明，页面无横向溢出；表格保留自身横向滚动。

统一布局夹具使用实际 AppLayout、WorkspaceTabStrip、Monaco 和数据库 pane，但终端/SFTP/助手内容为合成占位，IPC 为 mock；验证 DOM 复用和停靠布局，不代替真实 SSH、原生助手或 Tauri 窗口验收。本轮未改 Rust，未重新运行 Rust 全套；此前原生驱动证据仍按前节限定。Windows、正式包 WebView、原生窗口关闭/移窗及进程树性能验收未扩大。任务 7.1 完成；离线标签引用/完整布局、表数据与结构入口、原子移窗和窗口/应用退出保护继续保留未完成状态。


## 数据库窗口关闭准备协议（2026-12-08）

主窗口关闭与应用退出已组合数据库计划和现有编辑器/终端退出协调器。数据库先同步冻结草稿，读取本 owner 会话，逐项确认草稿或回滚；准备阶段不关闭任何会话。所有决定齐备后才返回可验证计划，提交前复核全部会话身份、代次、事务状态及 pane 文档版本。数据库关闭失败不提前释放 SSH/编辑器；回滚结果未知时停止后续关闭并保留窗口，已隔离关闭的会话不伪装为恢复。运行、取消清理、正在提交或等待审批的任务需先处理。

新增七项模块测试覆盖逐项取消、冻结恢复、读取失败、任务状态、新会话/代次/事务变化、文档或 owner 变化、提交失败停止及仅关闭确认会话。六项浏览器检查覆盖多草稿后续取消、准备完成后外部撤销、应用退出 abort 关闭待定弹窗、运行任务拒绝、显式事务回滚及未知回滚保留其余会话。React ref 回调会重建句柄，初测暴露直接比较句柄对象导致有效确认被拒绝；改用 pane 内存 token 与版本后复测通过。

类型检查、生产构建、数据库模块 38 项、编辑器模块 101 项及完整数据库浏览器 63 项通过。浏览器通过实际数据库关闭控制器，但窗口协调调用由夹具模拟，不调用原生 destroy 或真实全应用跨窗口退出。Windows、WKWebView/WebView2、正式包 owner 销毁、跨窗口提交失败与共享 SSH 隔离仍需原生验证，不能据此勾选整个任务 7.3；任务进度仍为 36/73。本轮未改 Rust；未扩大此前 Rust/真实数据库证据。


窗口确认补充：560px 自定义紫色的深浅主题截图已人工检查，弹窗完整位于视口内，正文可读，取消与关闭按钮可见；初始焦点位于取消。该项浏览器复测通过，外部 abort 后弹窗消失、草稿恢复编辑且没有关闭 RPC。OpenSpec 严格校验、受影响文档链接及 diff 空白检查通过。

后端补充：`running_task_and_open_transaction_block_handoff_and_close_keeps_other_windows` 验证运行任务禁止移窗/关闭、未结束事务禁止移窗、关闭报 busy、仅回收被关闭 owner 的会话且另一窗口继续查询、目标窗口销毁后 token 不可 claim、配置不因窗口销毁删除。`closing_one_database_owner_keeps_other_windows_and_exec_on_the_shared_transport` 使用进程内真实 russh 服务端与两个 `DatabaseBridge`：关闭一个数据库租约后，另一数据库桥和 exec 命令仍复用同一 SSH transport（`transports_opened=1`），证明释放单个窗口不会断开共享 SSH。两项均通过。

该证据覆盖管理器和共享 transport 的生命周期，不包含 Tauri 原生窗口 `destroy`、真实跨窗口前端 ACK 拒绝或双平台运行。这些仍保留在 7.3/13.x，因此任务 7.3 不勾选。

原生窗口自动化边界：本轮尝试用 CUA 打开 release 构建的数据库页面。截图可见数据库导航图标，但辅助功能树未暴露该按钮，按坐标点击会命中相邻工具箱图标；同时 `/Applications/dssh.app` 与本地 bundle 共用标识，`open` 会优先启动安装副本。已确认 WebKit 缓存可能长期保留旧 chunk，需在变更资源后清理 `~/Library/Caches/dssh/WebKit/NetworkCache`。这些是工具/环境观察，不是数据库页面验收，也未据截图宣称原生功能通过。

## 对象目录与结构查询后端（2026-12-08）

新增结构专用 DTO、固定只读查询计划、独立读连接、缓存及原生命令。目录每页最多 200 条，二进制键集排序与文字搜索；只多取一条判断后续，无默认 COUNT。结构仅按选中对象读取，包含原生列/主键或索引、复合外键及可获得的 DDL。对象不存在或账号不可见为 unavailable，不将空外键结果当成已确认无约束；明确权限错误、截断、不支持分别返回。PostgreSQL 完整建表 DDL 为 unsupported，SQLite/MySQL/MariaDB 使用实际定义，长定义显式标记预览。

确定性 SQLite 夹具创建 2,500 张业务表及父子表/视图，逐页验证无重复、无遗漏；单对象读取检查生成列、索引、复合外键的键配对，以及带引号/分号/Unicode 的合法名称不会注入其他语句。生产只读 SQLite 原生通道验证详情可读、长 DDL 截断及失效对象状态。查询计划未访问业务行或执行逐表 describe，未把这些测试计为进程树性能验收。

缓存测试覆盖每配置串行合并、应用四连接及总 32 请求上限、128 页 / 8 MiB、30 秒失效、范围版本淘汰后不接受旧 ticket、刷新不清空其他结构 section。manager 使用实际 SQLite 会话验证用户事务仍打开、临时表不可见、缓存命中不读取随后新增的表、明确刷新后可见、配置 revision 改变拒绝旧缓存、错误 owner/代次拒绝、另一个窗口不受关闭影响。排队测试先确认请求确实占据接纳额度，再销毁 owner，验证其不依赖释放占用锁而退出。

跨语言 golden 检查 camelCase、精确字符串版本/序号、复合键顺序、NULL/空字符串及严格拒绝额外 SQL/凭据字段；前端拒绝超过页数/列数/值长度/总字节预算的响应。数据库前端模块 40 项、类型检查和生产构建通过。此轮没有结构页面改动，原 63 项浏览器证据保持先前范围，不能将新 API 计为结构页验收。

真实合成服务：PostgreSQL 17.12（32792）、MySQL 8.4.13（32793）、MariaDB 11.4.14（32794），仅绑定 127.0.0.1。镜像标识分别为 `sha256:97fb53376be3e4fb1a8a61421daa69dcc3bf2fa39bda3259f5245f9a455af1a9`、`sha256:32e5836cf9530d670b55a27114f647c7d6bca27efacb87b47f83b41e7362c378`、`sha256:221c31c85c2243416cd7067326bc803694243bcf1d1edd3e655bee3e3124a476`。每引擎另外创建 230 张目录表与复合主/外键表，验证分页、schema/database 目录、列、索引、DDL 状态及用户事务隔离；MySQL/MariaDB 分别验证不可见对象和明确 SHOW CREATE 权限错误。首测发现 MySQL `generated` 别名需要引用，以及 MariaDB 无类型 NULL 的二进制类型标记；修正后重跑三引擎通过。夹具等待真实 Ready 状态再发后续语句，初始化失败不再被仅收到 finished 事件掩盖。

统一 catalog 入口四组全部退出 0；非法端口、缺少扩展端口及未使用 CA 参数均在访问服务前退出 2。该专项使用显式无 TLS 合成连接，TLS/SSH 的证据仍由原有场景限定；没有扩大正式包、真实部署或 Windows 验收。完整 Rust 回归 416 passed / 24 ignored，格式及严格 Clippy 通过。首次在沙箱执行时，回环监听/文件监视相关 15 项受系统权限限制失败；在正常本机权限下完整重跑通过，不计受限失败为成功。任务 9.1 仅覆盖本节后端与查询验证，结构页面/表浏览等继续由未完成任务跟踪。

三个临时目录数据库及匿名卷已清理，未修改已有 Jenkins 服务；本次后端任务完成后进度为 37/73。


目录收尾复测使用同镜像重新建立 PostgreSQL / MySQL / MariaDB（32795 / 32796 / 32797），增加仅大小写不同的两张表，逐一确认列不混合；MySQL/MariaDB 目录筛选改为二进制精确比较。统一 catalog 四组再次通过，加入的临时密码测试确认 UTF-8 字节超出 64 KiB 时，open/test 均在创建运行时资源前拒绝，随后正常会话和目录读取不受影响。三个临时容器及匿名卷再次清理，原有服务保留。类型检查、生产构建、40 项前端数据库模块、格式与严格 Clippy 通过。


最终代码完整 Rust 复测为 417 passed / 24 ignored；严格 Clippy、格式、OpenSpec 严格校验、受影响文档链接和 diff 空白检查通过。目录并发测试验证准入许可和每配置锁，不将其替代驱动异步关闭、原生进程树内存平台期及 12.x 的性能/回收证据。当前进度保持 37/73，尚未增加结构浏览页面或自动连接行为。

## 结构对象浏览器与表浏览界面补充（2026-12-08）

SQL 页工具栏新增“对象浏览器”入口。对话框按 schema 分页搜索对象，选中后合并列、主键、索引、外键与可获得 DDL；结构读取使用独立只读连接，不改变当前事务，也不访问用户临时表。对象列表只请求目录页，结构按选中对象单独有界读取；权限不足、截断、不可见与不支持分别显示，DDL 不支持不会掩盖可读的列/索引/外键。

浏览区提供选择列、字面值过滤（等于/不等于/比较/包含/空值）、多列排序（方向与 NULL 位置）、每页 500 行、加载下一页与显式计数。默认不发 COUNT；计数可取消：取消令牌只作用于该 owner/会话的浏览请求，取消后仍尝试服务端 cancel 与 fence（最多 5 秒）才释放连接，不上报虚假完成。界面始终标注“实时分页，不是一致快照”，不提供虚假总页数；刷新或切换对象重置游标。插入 SELECT 只改写本地编辑器文本（可撤销），不自动执行。

本轮修复了三处实现缺陷：对象浏览器 `target` 每次渲染新建导致 effect 无限重渲染；响应校验错误地把 keyset 游标长度绑定到所选列数（应按排序列数）；MySQL/MariaDB 不支持 `CAST(... AS TEXT)`，浏览投影、比较、游标与计数统一改用 `CHAR`。还为被浏览器测试暴露的详情区滚动裁切调整了桌面/560px 布局：桌面加宽并让左右列独立滚动，窄屏对象列表固定高度纵向显示。

验证结果：`pnpm test:database` 46 项通过（新增草稿请求构建与游标形状用例）；`pnpm exec tsc --noEmit`、`pnpm build` 通过；完整数据库浏览器 66 项通过，其中对象浏览器 3 项覆盖结构读取、过滤/翻页/计数、失败保留草稿与窄屏无横向溢出。Rust 完整套件 426 passed / 24 ignored，`cargo fmt --check` 与 `cargo clippy --offline --all-targets -- -D warnings` 通过；新增 SQLite 真实键集分页、跨引擎 CAST 与计数取消注册/清理测试。截图 `dssh-database-objects-panel.png`、`dssh-database-objects-narrow.png` 已人工查看。

迁移 022 新增 `database_browse_state`，崩溃恢复测试的旧表计数由 8 更新为 9，并纳入清理列表。仍未验证真实 PostgreSQL/MySQL/MariaDB 上的浏览器端到端分页、深 OFFSET 性能、原生 WKWebView/WebView2、Windows 与进程树内存平台期；9.3 勾选代表合成与 SQLite 行为及浏览器 IPC 证据。

## 命令面板与补全补充（2026-12-09）

`databasePalette` 回归覆盖同名表按连接与 schema 区分、选中对象/收藏/历史只打开编辑器而不执行 SQL、最多 200 个对象索引、超过八个 schema 的远程搜索有界、旧搜索在切走后不回填，以及不可用连接不进入索引。`completion` 回归覆盖语句边界、字符串/注释内不提示、schema/表/列按需字段读取与缓存复用；浏览器 2 项验证补全候选来自目录且不改变实际提交文本。以上为 Chromium 合成 IPC，真实网络引擎的补全延迟和权限差异仍待实机验收。

## 执行计划与执行分析入口（2026-12-09）

SQL 工具栏新增“查看计划”和“执行分析”。二者都把编辑器当前语句或选区包装成单条引擎语法（PostgreSQL `EXPLAIN` / `EXPLAIN ANALYZE`、MySQL/MariaDB `EXPLAIN` / `EXPLAIN ANALYZE`、SQLite `EXPLAIN QUERY PLAN`），再走正常 `database_execute_query`；不新增绕过审批的通道。空输入、超过 2 MiB、多语句、重复 `EXPLAIN/DESCRIBE` 和未知引擎在提交前拒绝。SQLite 只提供普通计划，实际执行分析按钮禁用。

本轮修复了一处生产保护缺口：此前 `EXPLAIN ANALYZE SELECT nextval(...)` 等 SELECT 形态的实际执行分析被归为只读，生产环境可能不要求审批就执行。现在 `ProductionGate::requires_approval` 把带 `ExecutesAnalysis` 风险的提交视为写入；普通 `EXPLAIN` 仍可作为只读操作。`EXPLAIN ANALYZE UPDATE/DELETE` 由分类器继承真实语句风险并显示 `ExecutesAnalysis` 与缺 WHERE/DDL 等风险。

验证：新增前端纯函数用例 2 项（包装形状与拒绝规则）；浏览器 3 项覆盖只读计划精确包装、生产 DELETE 执行分析必须弹审批且未审批前不发送 SQL、SQLite 禁用执行分析且使用 `EXPLAIN QUERY PLAN`。数据库模块 48 项、完整数据库浏览器 69 项、`pnpm exec tsc --noEmit`、`pnpm build` 通过；Rust 完整 426 passed / 24 ignored，格式和严格 Clippy 通过，其中新增单元测试验证 SELECT 形态的分析需要审批、普通 EXPLAIN 不需要。

仍未验证真实 PostgreSQL/MySQL/MariaDB 服务上的计划输出形态、计划输出列在真实驱动中的形状、原生包与 Windows；计划结果目前显示在普通结果表格中，未做图形化计划视图或耗时热点样式。

## 索引感知分页与全量导出补充（2026-12-09）

表浏览在真实 SQLite 临时文件库验证复合主键键集分页：首屏不含 COUNT；后续页以完整键值作为绑定参数，升降序及 NULL 位置生成对应条件；没有完整唯一索引时退回 OFFSET 并返回实际分页方式，不伪造键集游标。`browse_index` 单元回归覆盖复合键、反扫方向、SQLite `INTEGER PRIMARY KEY` rowid、PostgreSQL 类型名限制，以及拒绝 partial/表达式/前缀/不可见索引。PostgreSQL/MySQL/MariaDB 只验证生成 SQL、绑定与 CAST 形状，本轮没有启动真实网络引擎，因此不能宣称这些引擎的索引选择与浏览器端到端分页已经实机验收。

导出新增“仅已加载结果”和“重新执行完整只读查询”两种范围。已加载范围验证 CSV 特殊字符/Unicode/精确大整数/NULL/空值/二进制约定和预览截断标记，JSON Lines 同样保留精确字符串与预览标记；后端按块追加，不要求前端持有完整文件。全量导出使用真实 SQLite 重执行，验证接受单条明确只读 SQL、拒绝写入与多语句脚本、有未结束事务时拒绝自动重执行；成功后只提交一次原子替换，失败或取消清理临时文件并保留旧目标。

浏览器回归 `tests/database/export.browser.spec.mjs` 8 项通过（深浅主题、失败保留旧文件、原生保存取消、覆盖确认、慢导出取消、全量重执行与写入拒绝）；`pnpm test:database` 63 项、`pnpm exec tsc --noEmit`、`pnpm build` 通过；`cargo fmt --check`、`cargo clippy --offline --all-targets -- -D warnings` 与完整 `cargo test --offline`（在沙箱外运行）通过：440 passed / 24 ignored。真实网络数据库导出、磁盘满/权限故障注入、百万行内存平台期及 Windows 原生行为仍未验收。

## 关系图、关联行与交接补充（2026-12-09）

关系图现按节点增量读取真实外键，点击节点或 Enter/Space 只展开该表一层；加载后由独立 Worker 布局，切换图/关闭会终止旧 Worker 或使 generation 失效，5 秒超时回退受限确定性布局。画布按视口裁剪节点/边、缩放低于 0.55 隐藏字段与结构明细，并绘制小地图；边线增加 18px 透明命中路径。几何单独存入 `dssh.database.relation.v1.*`（最多 64 KiB/100 节点），不混入编辑器比例。

跨 schema 关联行跳转在对象目录切 schema 后使用 `loadedScope` 等待新页，再选中目标表；新增浏览器回归验证 `public.orders → sales.customers` 自动选中及提示。JOIN 预览新增 MariaDB/PostgreSQL 引号、跨 schema、复合键及别名冲突用例，均只验证生成文本，不执行 SQL。结构工作区新增按需“详情”侧栏，索引/外键/DDL 在侧栏读取，开关按窗口保存并在关闭后回到触发按钮；浏览器验证抽屉、焦点和 localStorage 标识。

验证：`pnpm test:database` 91 项通过；`relation.browser.spec.mjs` 6 项通过；`objects.browser.spec.mjs` 4 项通过；`pnpm exec tsc --noEmit`、`pnpm build` 通过。关联行仍使用合成 IPC 与 mock 外键，真实数据库权限、真实大 schema 布局耗时、两平台 WebView 与 Windows 未验证。

## 移窗交接状态机验证（2026-12-09）

源窗口移窗现在 prepare 后冻结会话，禁止新查询、生产审批和回滚关闭；目标窗口 claim/commit 复核 owner、generation、配置 revision 与冻结标记，commit 生成新 generation 并清除冻结。源窗口通过 `handoff_status` 轮询 prepared/claimed/committed/expired/missing，仅在 committed 后 `forget` 本地标签；目标打开失败、超时或未提交都会 abort 并保留源标签。

`cargo test --offline --lib handoff` 与完整 `cargo test --offline` 通过（445 passed / 24 ignored），格式与严格 Clippy 通过；`detachSource.test.mjs` 6 项通过。尚未验证原生新窗创建/销毁、跨进程共享 SSH 通道隔离及真实窗口 ACK 拒绝，因此 7.2/7.3 仍不应勾选。

## 数据库性能采样工具（2026-12-09）

新增 `scripts/database-performance.mjs` 与单元测试：可按固定种子生成最多 200 万行/256 列的合成负载摘要，也可用 `workload <name>` 实际生成标准、宽表、大值、多结果与大目录五类负载的尺寸摘要。进程采样按目标 PID 递归包含子孙进程，并通过 macOS `lsappinfo` 应用注册表把 WKWebView 的 `Web Content`/`Networking`/`Graphics and Media`/`AutoFill` 助手归到所属应用；同名 debug/release/安装副本按启动时间与路径区分，不扫描其他应用。新增 `attach <pid> <seconds>` 可对运行中实例采样并输出中位数/峰值 RSS。

实测：对运行中的开发实例（PID 92924）采样 5 个进程（应用 + 4 个 WebKit 助手），6 秒 12 个样本的 RSS 中位数/峰值均为 `186335232` 字节；同一时刻 `lsappinfo` 也只登记该实例的 5 个条目。`pnpm test:database-performance` 12 项通过（含百万行 12 列、百万行 100 列真实全量生成、重复应用实例隔离与 RSS 汇总）；`pnpm database:fixture 1000 100` 生成摘要，非法 0 行退出码 2。五类负载实测摘要：标准 `1000000×12` 为 `126990336` 字节、宽表 `1000000×100` 为 `1155927859` 字节、大值 `64×12×1 MiB` 为 `805292544` 字节、多结果 `8×10000` 行、大目录 `2500` 个对象。

这些是工具与负载生成能力的证据，不是 12.2–12.5 的界面性能、连续 5 分钟平台期、慢链路或停止回收测量。原生自动化另受限制：CUA 对当前 WKWebView 窗口的辅助功能树未包含截图中的“数据库”导航按钮，按坐标点击会命中相邻图标，因此不能用该树可靠执行数据库页面流程；本轮未据此宣称原生 UI 验收。

## 实现收尾与全量回归（2026-12-09）

本轮补齐关系图极限规模与失焦/关闭竞态、空间删除和断开/配置变化失效回归，并把过时文档改为实际状态。关系图夹具使用 100 张表、每表 4 条真实外键，超过 300 边上限后明确显示 `truncated`；浏览器在深浅两主题验证节点/边上限、小地图、定位/适合视图/缩放、外键键盘选择、关闭后不写回旧布局及页面无横向溢出。延迟 Worker 回归确认关闭对话框后，迟到布局不会更新本地几何。统一标签仅对 `ready` 且事务为 `idle`、没有运行任务的 SQL 标签发布 `detachable`，运行或事务中的标签不再显示移窗入口；模块和浏览器回归均覆盖。

`sqlite_lost_connection_and_configuration_revision_invalidate_without_replay` 使用真实临时 SQLite：写入一次后移除物理连接，会话变为 `invalidated`，事务状态未知且生产重新锁定，旧 generation 的写入被拒绝且文件保持一次写入；随后配置 revision 变化使会话移除，旧目标不可再用。该场景模拟传输丢失，不等同于操作系统睡眠/唤醒或真实 PostgreSQL 断线。

最终验证：

- `pnpm test:database`：96 项通过（随后的唤醒失效轮次增至 100 项）；`pnpm test:database-performance`：12 项通过。
- `pnpm test:database-browser`：95 项通过（随后的轮次增至 98 项），覆盖空间删除、关系图延迟关闭、100 表/300 边极限与两主题、运行/事务标签移窗拒绝。
- 受影响模块：SFTP 41、统一标签 12、快捷键 2、助手停靠 9、侧栏 8、工具 46、浏览器 10、编辑器 101、连接库 41；均通过。
- `pnpm exec tsc --noEmit`、`pnpm build` 通过；构建仍有既有大 chunk 与无效动态导入提示。
- Rust：`cargo fmt --check`、`cargo clippy --offline --all-targets -- -D warnings`、完整 `cargo test --offline` 通过，450 passed / 26 ignored（唤醒失效轮次增至 454 passed / 28 ignored）；沙箱内回环/文件监视相关测试因权限失败部分需在正常本机权限下复跑，不计为代码失败。
- `openspec validate --all --strict --no-interactive` 36 项通过，`git diff --check` 无问题。

任务清单当前为 **63/73**，仍保留 10 项未完成：运行任务/事务关闭保护与原生窗口回收的 7.3；原生 release 首屏/内存平台期/慢链路/回收的 12.2–12.5；以及 macOS/Windows 完整安装包与实机交付的 13.1–13.5。浏览器结果来自 Chromium 合成 IPC，不是 WKWebView/WebView2、真实数据库或正式安装包验收。

## 真实 SSH、TOFU 与大结果导出并发（2026-12-09）

`synthetic_postgres_over_ssh_tofu_password_key_change_and_tls_name` 在进程内启动真实 russh 加密 SSH 服务端，经生产 `SshConnectionPool`、`HostKeyVerifier` 与 `SshAuthPromptManager` 路径连接 Docker 中的 PostgreSQL `17.12`。覆盖首信提示、接受后写入 `known_hosts.json`、同指纹不再提示、变更指纹拒绝、密码与 Ed25519 私钥认证、错误密码/错误私钥拒绝、`direct-tcpip` 私有回环桥、`VerifyFull` 正确服务器名通过及错误主机名/不可达目标拒绝。SSH peer 不是 OpenSSH 部署；首信确认通过测试观察器而非原生弹窗；宿主侧另用真实 OpenSSH 容器验证了密码通路。未覆盖 Windows 或原生发布包。

`synthetic_large_export_runs_beside_exec_and_sftp_over_one_ssh_pool` 在同一共享 SSH 池上并发运行：50 万行 PostgreSQL 全量 CSV 导出（独立只读连接经 `direct-tcpip`）、阻塞中的 exec 终端命令和真实 `russh-sftp` 子系统的上传/读取/元数据。导出产物与独立查询核对：

- 行数 `500000`，文件字节 `12227805`，CSV 头/首行/末行逐字节正确，SHA-256 `063927684fb735382effa423147bec3fff1181af23b26aa00b0d5f3892239bca`。
- 导出任务行数与文件内容一致，页面侧只轮询 `DatabaseExportJob` 的行数/字节数/终态，没有把 50 万行批次投递到前端；诊断同时记录 database、exec、sftp 三类通道。
- 测试进程（仅主测试进程，不含 WebView）RSS 采样：开始 `40272 KiB`、峰值 `47008 KiB`、结束 `59360 KiB`。峰值增量约 `6.7 MiB`，不随 50 万行近似线性增长；这是单次短窗口采样，不是 12.3 要求的两个连续 5 分钟平台期或全部 WebView 进程树测量。
- 第二次导出在启动后立即取消：`cancelled=true`，既有目标文件内容保持 `keep-me`，同目录没有残留 `.duo-ssh-export-*` 暂存文件。

该场景发现并修复了一个真实缺陷：全量导出沿用交互结果的四批在途窗口，但写盘后从不确认，15 秒后误报“结果页面未及时确认”。修复为每个批次同步落盘后立即确认，导出不再依赖前端 ACK，也未放宽全局/每查询额度。常规数据库 Rust 回归 95 项通过；唯一回环绑定测试在沙箱内因权限被拒，沙箱外重跑通过。使用说明已补充已加载范围/全量重执行、临时文件替换、取消与“不把批次发回前端”的边界。

复现命令（仅合成回环服务）：

```bash
DSSH_DATABASE_TEST_PORT=32798 \
DSSH_DATABASE_TLS_TEST_CA=/tmp/dssh-synthetic-pg-ca.pem \
cargo test --offline --lib synthetic_large_export -- --ignored --nocapture
```

该证据是原生 Rust 后端与合成服务器集成，不是 WebView/安装包端到端验收；Windows、原生窗口销毁与共享 SSH 跨窗口隔离仍按 7.3/13.x 保留。

前端侧新增 `export.browser.spec.mjs` 用例：全量导出只轮询 `DatabaseExportJob` 的行数/字节数，没有 `database_export_append` 调用；点击取消会调用 `database_export_cancel_full` 且不提交目标文件。该套件 9 项通过，仍是 Chromium 合成 IPC。

## 性能工具、慢链路与服务停止回收（2026-12-09）

任务 12.1 的脚本与采样已复测：`pnpm test:database-performance` 12 项通过，固定种子生成百万行 12 列、百万行 100 列、1 MiB 大值、多结果和 2,500 对象目录摘要；`attach <pid> <seconds>` 在 macOS 上通过应用注册表归并目标进程树及 `Web Content`/`Networking`/`Graphics and Media`/`AutoFill` 助手，同名安装/调试副本按启动顺序与路径隔离。这是采样工具能力，不是 12.2/12.3 的界面首屏或连续 5 分钟平台期结果。

`synthetic_slow_link_keeps_cancel_handoff_and_disconnect_isolated` 以真实回环 TCP 代理构造约 `100 ms` RTT、`128 KiB/s` 吞吐，使用生产驱动/取消/流控路径验证：

- 移窗交接冻结期间拒绝新查询。
- 慢链路取消到达终态（取消或未知），不会把已发送取消当作成功。
- 断线后任务终态、额度归还，旧 generation 的后继 SQL 被拒绝，owner 清理后诊断会话为零。

该场景通过，总耗时约 11.5 秒。它覆盖慢链路、断线和消费者死亡下的任务终态，但仍缺操作系统睡眠/唤醒以及审批弹窗在慢链路下的原生交互，因此 12.4 不勾选。

服务停止回收新增 `synthetic_server_stop_reclaims_tasks_sequences_and_leases_within_ten_seconds`：4 个 owner 各自持有活动查询，由管理员连接对真实 PostgreSQL 执行 `pg_terminate_backend`，验证：

- 4 个任务在 `4.97 s` 内全部终态，低于设计 10 秒回收目标。
- 投递/构造额度归零，活动查询/元数据诊断清空，旧 generation 拒绝后继 SQL，关闭 owner 后会话为零。
- 测试进程 RSS 采样：停止前 `43,319,296` 字节，10 秒后 `43,925,504` 字节，30 秒后同值；仅为测试进程样本，不含 WKWebView 进程树，不能替代 12.3 的原生平台期测量。

该测试专项通过（约 50.6 秒，含 30 秒内存观察）。无消费者且服务端断开的组合仍可能在 ACK 等待窗口内延迟到批次超时，未被计为 12.5 的通过条件；正常消费路径的 10 秒回收已实测。

前端新增可选的 `performanceProbe`：默认关闭，仅在 `globalThis.__DSSH_DATABASE_PERF__ === true` 时记录“驱动首批到达→结果首帧可见”和“输入→下一帧”延迟，不采集 SQL、值、主机或凭据。4 项单元测试通过；当前未在原生 release 中完成 30 次 P95、滚动/输入与终端并发基线，12.2 保持未完成。

本轮检查：`pnpm exec tsc --noEmit`、`pnpm build` 通过（保留既有大 chunk/无效动态导入提示）；Rust 相关回环慢链路、服务停止回收专项通过。12.1 的证据已完成，12.2～12.5 的阈值测量仍需原生 release 与更多场景。

## 系统唤醒后的保守失效（2026-12-09）

新增 `src-tauri/src/suspend.rs`：macOS 监听 `NSWorkspaceDidWakeNotification`，回调只设置一个原子标志；`MainEventsCleared` 在主线程消费标志并调用 `DatabaseManager::suspend_all()`，不在通知回调里执行数据库清理。Windows 尚无对应唤醒实现。

`suspend_all()` 的行为：

- 所有现有会话置为 `invalidated`，事务状态置为 `unknown`，生产锁重新锁定；会话行保留，供前端提示重新连接。
- 活动查询发布 `Unknown` 终态并唤醒等待中的 worker，不自动重放 SQL；清理物理连接、目录密码、移窗 handoff、浏览任务和空闲额度。
- 取消普通导出与全量导出，删除暂存文件；目录缓存清空并推进版本，使迟到响应失效。
- `open()` 先回收同窗口已失效/关闭的空会话，避免失效行永久占用会话额度。

前端在 `focus`、`visibilitychange`、`pageshow` 时刷新会话；失效会话显示“事务、临时表和执行结果可能未知”，运行按钮与快捷键被禁用。`DatabaseQueryPane` 会在会话失效时清除本地运行/提交状态，父级刷新也会丢弃失效或已关闭会话的运行标记。

验证：

- `cargo test --offline --lib suspend_tests`：2 项通过，覆盖多窗口会话全部失效且 profile 不被改写、事务未知、活动查询发布 unknown、导出取消并清理暂存文件、额度归零。
- `cargo test --offline --lib suspend::tests`：1 项通过，唤醒标志只被消费一次。
- `tests/database/resume.browser.spec.mjs`：2 项通过，覆盖从后台回到前台时刷新失效会话、禁用运行入口、保留草稿并显示警告。

边界：上述测试通过显式调用 `suspend_all()` 或浏览器夹具注入失效会话，不等于真实 macOS 睡眠/唤醒，也未覆盖慢链路下的原生审批交互；Windows 唤醒通知尚未实现。因此 12.4 仍不勾选。

本轮完整验证：`cargo fmt --check`、`cargo clippy --offline --all-targets -- -D warnings`、完整 `cargo test --offline` 通过（455 passed / 29 ignored，沙箱内回环/文件监视测试需在正常权限下复跑）；`pnpm exec tsc --noEmit`、`pnpm build` 通过（保留既有大 chunk/无效动态导入提示）；`pnpm test:database` 100 项、`pnpm test:database-browser` 98 项通过。任务仍为 **63/73**。

## 真实服务停止回收与传输丢失（2026-12-09）

为补齐 12.5 的“真实服务停止”，新增 `synthetic_container_stop_reclaims_tasks_and_rejects_new_connections`：连接一个一次性合成的 PostgreSQL 17 容器，取 2 个已确认批次后用 `docker stop -t 1` 停止整个容器（监听进程与端口一并消失），由该测试进程直接执行 `docker stop`，不使用管理员连接或 `pg_terminate_backend`。主测试进程对外部 docker/回环访问需在本机权限下运行。

首轮暴露出一个真实缺陷：容器停止后任务在 **20.1 s** 才终态，超过设计 10 s 回收目标。原因是 `tokio-postgres` 驱动在 SIGKILL 后不会及时唤醒，SQL 结果流只在读到数据或收尾时返回；同时 worker 的大批次等待（15 s）和取消/围栏（5 s）串行发生。修复：

- `PostgresConnection` 新增 `transport_lost` watch，驱动未来结束时置位；查询 worker 以 `wait_for` 监听并在 SQL 执行期间以 biased select 立即转为 `database_transport_lost`。
- 传输已丢失时跳过无意义的取消/围栏拨号，避免额外 5–10 s。
- 结果流改为“流数据 vs 显式 50 ms 定时器”竞速，小结果在约 100 ms 内发布，不再把整个结果缓存到批次填满。
- `QueryFlow` 新增完成信号，正在等待消费额度的读取会被查询终态立即唤醒，而不是固定等满 15 s。

修复后同一场景：任务在 **1.3 s** 内终态并按 `Unknown` 报告，活动查询、投递/构造额度、元数据队列全部归零；旧 generation 拒绝后继 SQL，服务停止期间新开会话失败；10 s 与 30 s 进程 RSS 为 `30,867,456`、`31,277,056`、`31,277,056` 字节，仅为测试进程样本，不含 WebView 进程树。

复现：

```bash
docker run -d --name dssh-pg-stop-test \
  -e POSTGRES_USER=dssh_synthetic -e POSTGRES_PASSWORD=dssh_synthetic -e POSTGRES_DB=dssh_synthetic \
  -p 127.0.0.1:32809:5432 postgres:17
DSSH_DATABASE_STOP_TEST_PORT=32809 DSSH_DATABASE_STOP_TEST_CONTAINER=dssh-pg-stop-test \
  cargo test --offline --lib synthetic_container_stop -- --ignored --nocapture
```

边界：这是真实容器停止与真实驱动/取消路径，但仍是合成回环容器、非安装包、非 Windows，内存样本不含 WKWebView 进程树，也不是 12.3 要求的两个连续 5 分钟平台期。服务端停止确认后的 10 s 内回收已实测通过；12.3 的整套原生平台期测量仍未完成。

本轮同一提交的最终回归：完整 `cargo test --offline` 455 passed / 29 ignored（新增 `finishing_a_query_wakes_a_credit_wait_without_the_15s_timeout` 与容器停止测试）；真实 PostgreSQL 的背压/取消、慢链路、流式多结果、RETURNING 和大值边界专项均通过；`pnpm exec tsc --noEmit`、`pnpm build`、`pnpm test:database` 100 项、`pnpm test:database-browser` 98 项通过；`openspec validate --all --strict` 36 项通过，`git diff --check` 无问题。因 12.4 仍缺真实睡眠/唤醒、Windows 与慢链路原生审批，12.2/12.3 仍缺原生 release 阈值，整体任务不勾选。

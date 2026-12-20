# Bruno 功能对照

目标是与工具箱同级的完整 API 工作区；此表区分已接入与尚未完成，不代表 Bruno 全量兼容。任务来源为 `openspec/changes/add-api-workspace/tasks.md`，此处仅记录验证边界。

参考源码：本次只读检出 `https://github.com/usebruno/bruno` 的 main（`6378f9ac5ab55fbd81602e85b264326fcd087eed`）；检查了 `bruno-app/src/components/CollectionSettings`、`FolderSettings`、`RequestPane`、`RequestTabPanel`、`utils/codegenerator/targets.js`，`WorkspaceHome/WorkspaceEnvironments/EnvironmentList/EnvironmentDetails` 及其 `EnvironmentVariables` 的草稿/应用与普通/敏感变量分组，以及 `bruno-js/src/sandbox/quickjs/shims/bruno-request.js`、`bruno-response.js` 与 `bruno-lang` 解析器。使用 MIT 发布包 `@usebruno/lang`，未复制 Bruno 商标或商业服务。

| 领域 | 已接入 | 尚未完成的兼容范围 |
| --- | --- | --- |
| 导航 | 独立 API 主导航、设置开关、命令面板、后台快捷键隔离、页面保留、总览/环境首页、可关闭请求标签与会话恢复 | 原生多窗口完整验收 |
| Collection / Folder | 独立实体、多层折叠树/键盘/右键菜单、图标新建与悬停搜索、子树重命名/克隆/确认删除/运行/忽略、结构自动保存及单请求保存隔离、Markdown 文档生成、请求归属、公共配置、Duo JSON 文件打开/保存/外部修改检测 | Bruno 目录实时双向同步、Git、拖拽排序、独立 App/JS 文件、系统文件定位/终端菜单 |
| 环境 / 变量 | 独立环境工作台、搜索/增删复制、启停、描述、普通/敏感变量、草稿保存/重置、环境 JSON 导入导出、插值、公共变量、运行变量、响应提取；v3 显式保存普通值、敏感值仅内存 | Secret providers、进程环境、动态变量、全部作用域 API |
| 脚本 / 测试 | QuickJS、2 秒同步片段/30 秒等待/16 MiB 限制、常用 bru/req/res、同步/异步 test/expect、console、skipRequest、await 与 bru.sendRequest 请求链 | 完整 Chai、内建/外部库、完整 Bruno API |
| Runner | Collection / Folder 子树顺序运行、逐请求状态/测试、变量传递、JSON/CSV 数据迭代、JSON/HTML/JUnit 报告 | 并发/重试、CLI/CI |
| HTTP | 方法、query/header、JSON/text/form、严格 TLS、状态/耗时/大小、原生取消/窗口清理、multipart/文件/二进制、Cookie jar、代理、mTLS/CA、超时与同源重定向 | 完整两平台及真实企业网络验收 |
| 认证 | Bearer / UTF-8 Basic | OAuth1/2、Digest、NTLM、SigV4、API Key、WSSE、EdgeGrid 和继承 |
| 请求代码 | curl、Python requests、JS/Node fetch、Go、raw HTTP，复制/下载 | Bruno httpsnippet 其余语言/客户端、curl 导入 |
| 响应 | JSON Pretty/Raw、点/数组路径查询、头/状态/耗时/大小、复制/下载、内存历史、二进制原样下载及图片预览 | 完整 JSONPath、JSON 折叠、HTML 预览、示例/可视化、timeline |
| 格式互通 | 总览打开/导入 Duo v1/v2/v3、基础 HTTP .bru（官方 parser）、OpenAPI/Swagger；集合右键导出 OpenAPI，不兼容配置明确拒绝 | 侧栏更多文件菜单按用户要求移除，目录转换及 Postman 导出模块保留但无对应界面入口；完整 .bru / OpenCollection YAML、WSDL 仍待兼容，Postman 导入不在范围内 |
| 其他协议 | 尚未接入 | GraphQL schema explorer、gRPC/proto/streams、WebSocket、SSE、SOAP 专用界面 |
| 其他产品 | 尚未接入 | Mock、API 文档发布、AI/MCP/Apps；商业授权与外部云服务不包含在已交付能力中 |

官方目录：[Bruno 文档索引](https://docs.usebruno.com/llms.txt)。上表未接入项保留在 OpenSpec 未完成任务内。

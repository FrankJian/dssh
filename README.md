# Duo SSH

Duo SSH 是一个轻量、跨平台（Windows / macOS）的 SSH 管理桌面应用，使用 Rust + Tauri 2 + React + TypeScript 构建。仓库、内部包名和部分构建产物仍使用 `dssh`。

界面采用**工作区布局**——左侧活动栏、会话树侧栏、顶部标签页、可停靠助手面板（左 / 右 / 底部）与右侧主机工具——以柔和的矿物灰、海玻璃绿和少量暖色细节建立层次。导航与浮层带轻量玻璃质感，控件和页面使用协调的圆角，同时保持桌面工具的清晰与效率。

SFTP 可从左侧独立入口打开，支持复用 SSH 配置、保存独立 SFTP 连接、目录与标签分组，并可随时打开同主机 SSH 终端。

## 文档与需求

[文档导航](docs/README.md) · [当前需求](docs/requirements.md) · [OpenSpec 工作流与变更](docs/openspec-workflow.md) · [待验收记录](docs/verification/README.md) · [未排期待办](TODO.md)

## 功能

**连接与会话**
- **JumpServer 资产工作台（试验版）**：在新建连接中选择 JumpServer 类型，保存的平台与 SSH / RDP 一起展示；点击平台打开资产页，使用用户名和密码登录 Core，并在要求时输入 OTP，也可使用获准的 Access Key，以网格 / 列表 / 目录分组、搜索和分页浏览当前组织的授权资产，选择账号后经 KoKo 打开终端；支持分屏、新建终端、重新授权重连及跨窗口退出清理。密码 / Secret 可保存在系统凭据库，OTP 不保存；可关联已有 SSH 连接，沿用原来的密码 + OTP 交互终端。当前资产模式仅开放 SSH PTY，SSO / 审批、SFTP 与其他协议待适配；真实部署与 Windows 仍待验收，见[设计与实施边界](docs/architecture/jumpserver-workspace.md#10-首版实施情况)。
- **RDP 远程桌面（试验版）**：连接管理中新增独立 RDP 配置与 Windows 原生桌面窗口，支持账号 / 域、分辨率预设、系统凭据库保存密码、证书 SHA-256 固定信任、活动会话与手动重连。剪贴板默认关闭，可按连接选择双向文本或文本和文件，不映射磁盘。当前面向 Windows Server 内网直连；本地原生边界测试已通过，真实 Windows Server 的双端剪贴板传输和 Windows 完整安装包仍待验收。原生引擎需随安装包构建，详见 [RDP 实施说明](docs/architecture/rdp.md)。
- **网络共享 (SMB，试验版)**：在连接管理中保存 `\\server\share` 或 `smb://server/share` 共享根路径。macOS 通过 Finder 登录、挂载和推出共享卷。Windows 使用系统凭据映射盘符，并在文件资源管理器中打开。
- SSH 连接配置的本地管理（增删改查，SQLite 存储），密码 / 密钥认证、keyboard-interactive OTP / 多因子认证，SOCKS5 / HTTP 代理
- **会话树**：连接后按主机聚合成节点，展开即可新建终端 / 打开 SFTP / 端口转发 / 断开；一台主机可并行多个终端；下方提供收藏的快捷启动入口
- **连接管理器**：搜索、排序（最近 / 名称 / 主机）、网格·列表·分组视图、最近使用、连接卡片、独立标签与多级目录（填写 `a/b/c`，左侧展开并查看包含子目录的连接列表）、YAML 明文 + 加密（Argon2id + AES-256-GCM）导入导出
- **按键重连**：SSH 会话意外断开后保留标签页与终端输出，聚焦终端后按键重新连接。主动退出 Shell 会关闭对应终端
- **共享连接池**：同一连接配置的终端、SFTP、端口转发、主机工具与 AI exec 复用 SSH transport，并使用彼此独立的 channel；transport 故障可统一恢复
- **主机密钥 TOFU 校验**：首次连接确认指纹并记住，指纹变更时拒绝并告警
- 多会话终端、内置本地终端（Windows 默认 CMD，macOS / Linux 使用系统 shell），基于 xterm.js（ANSI 颜色、UTF-8 / 中文、复制粘贴、自适应尺寸、`Ctrl`+滚轮 与 `Ctrl` ± / 0 调整字号、可选 WebGL 渲染）

**终端与工作区**
- **全局历史命令补全**：默认关闭，可在「设置 → 终端」开启。单行命令在终端正常回显后，按回车立即记录，不判断执行结果；密码提示、隐藏或掩码输入不记录，历史在本机跨服务器共享。设置中可查看已存数量、调整上限或清空历史，清空后继续记录。未选择历史项时 Tab 保持系统补全，用上下键选中历史项后再按 Tab 填入。密码记录修复会一次性清除旧版未验证的历史，保留开关和条数设置。
- **分屏**：同一标签内可针对当前面板继续左右或上下拆分并拖拽调整比例；新分出的面板**自动连接到当前所在主机**（本地面板则开本地 shell）
- **标签页**：终端、SFTP 与浏览器统一在顶部标签条，支持拖拽重排、中键关闭，以及拆到完整独立工作台；分离保留原会话和分屏布局，关闭窗口结束其中的会话
- **命令面板（⌘K / Ctrl+K）**：模糊搜索连接、目录 / 标签分组、已打开的标签页，以及各类动作（分屏、重连、打开 SFTP / 端口转发、切换面板与主题、折叠侧栏、禅模式等）
- **工具箱**：从连接管理旁的活动栏或命令面板打开。支持 JSON 格式化与压缩、JSON ↔ YAML、文本转 PNG 和带语法高亮的代码截图（预览、复制和另存），另有 TOML / XML / YAML 格式与转换、SQL 格式化、Docker Compose 转换、二维码和 Wi-Fi 二维码、编码和文件转换、网络计算、密码学与系统参考工具。所有处理在本机完成，工具草稿仅保留在当前窗口。
- **快捷键**：设置中可自定义 26 项操作，包含左右 / 上下分屏、面板与标签切换、新建终端、关闭标签和常用导航；详见[快捷键说明](docs/guides/keyboard-shortcuts.md)。
- **液态玻璃外观**：控制层采用柔和圆角、轻高光和半透明材质。「设置 → 外观 → 液态玻璃」可开启原生玻璃（默认关闭）并选择强度；macOS 26+ 使用 Liquid Glass，旧 macOS 回退系统磨砂，Windows 11 使用 Mica。不支持或减少透明度/高对比时恢复实色，终端和代码正文保留原有背景设置。实现与实机验收范围见[验证记录](docs/verification/window-material.md)。
- **终端外观**：在「设置 → 终端 → 光标」选择竖线、下划线、粗下划线或块状光标，独立开关闪烁，即时生效并保存在本机；退出 Vim 等全屏程序后恢复所选光标。粗下划线使用兼容渲染器，其他形状沿用 GPU 设置。可选背景图片、磨砂开关与模糊度、背景不透明度调节；仅在当前系统 WebView 支持背景模糊时显示图片
- **禅模式**：一键隐藏所有外壳，专注终端（Esc 退出）

**文件、对象存储与运维**
- SFTP 可直接从连接管理的 SSH 卡片 / 列表点击“打开 SFTP”文件夹按钮启动，无需先打开终端；支持双栏详情列表、排序与筛选、可选递归模糊搜索、隐藏文件切换、前进 / 后退、快捷键多选、双栏拖拽、Finder / 资源管理器文件与文件夹拖入服务器栏上传、批量与目录上传 / 下载、逐项传输状态与取消；默认下载到本机当前目录，也可“下载到…”另选位置。同名项目可覆盖 / 跳过 / 取消，支持新建、重命名、确认删除及双击编辑 / 预览，以标签页形式按主机打开（[操作说明与边界](docs/guides/sftp.md)）
- **远程 Explorer**：树状目录、路径根节点、多选、本机拖入上传、新建 / 重命名 / 移动 / 递归删除 / 权限属性；支持文本编辑、图片显示和可拖拽的 Markdown 预览
- **Monaco 远程编辑器**：代码高亮、行号、折叠、查找替换、多光标、手动语言选择、未保存保护和快捷保存
- S3 / S3-compatible 对象浏览器（详见下文）
- 端口转发（本地 `-L` / 远程 `-R` / 动态 SOCKS5），随 SSH 会话自动清理
- **多显示器工作区**：右键终端、SFTP 或浏览器标签选择“拆分为独立窗口”，再直接拖到其他屏幕。独立窗口与主窗口共用完整工作台，可继续新建 SSH / 本地终端、浏览器、SFTP，使用连接管理、设置和助手；各窗口独立管理标签和分屏。关闭窗口结束其中的会话，正在运行的命令会先确认，不再合并回主窗口。
- **内置浏览器**：原生 WebView 默认使用统一标签，支持保留页面状态移至独立窗口、AI 经确认读取与操作、终端 URL 按偏好使用内置 / 系统默认 / Chrome / Edge，以及从本地端口转发一键打开远端 Web 服务；详见[浏览器说明](docs/guides/browser.md)。
- **主机工具面板**：在当前连接上执行只读命令，查看监控 / 进程 / 服务 / 日志 / 端口
- 内置 AI 运维助手（基于 ReAct 的 Agent，详见下文）

**其他**
- 设置中心：外观、终端（字体 / 光标 / 鼠标 / GPU 渲染 / 背景）、S3 并发、AI 后端、配置文件导入导出
- 自定义无边框窗口、深色 / 浅色 / 跟随系统主题、自动更新（支持配置代理）

## AI 助手

内置一个基于 **ReAct（推理 + 行动）** 的 AI 运维助手，以对话的方式帮助你排查问题、查看状态与执行运维操作：

- **模型服务可配置**：提供 DeepSeek、OpenAI、Anthropic、OpenRouter、Kimi、百炼、硅基流动、Gemini、智谱、MiniMax 和本地服务预设，也支持直接填写自定义网关地址。显式选择 OpenAI Chat Completions、OpenAI Responses 或 Anthropic Messages 协议；手动维护或获取模型列表，在对话输入区搜索并跨厂商切换模型。API Key 只写入本机 SQLite，后端解析且不向前端回显；旧版配置会自动迁移。
- **助手停靠位置**：支持右侧、左侧或底部，在标题栏 / 设置中切换，位置与尺寸自动记忆；底部按可用宽度调整聊天和输入布局。详见 [停靠布局](docs/architecture/assistant-docking.md)。
- **代理访问**：每个模型后端可单独配置代理（`http` / `https` / `socks5`），便于在受限网络下访问。
- **工具调用（Agent）**：助手可调用工具完成实际操作——
  - `list_servers`：列出已保存的服务器配置；
  - `run_command`：通过 SSH 在指定服务器上执行命令（**执行前需用户确认**）；
  - `read_terminal`：读取当前交互式终端中的输出内容，遇到报错时无需手动复制粘贴，助手可自动读取并分析。
  - `open_ssh_session`：后台建立或复用 SSH 交互会话，不打开标签、不切换页面；可随时从助手中接管原终端，详见 [后台会话说明](docs/guides/assistant-sessions.md)。
  - `list_terminal_sessions` / `write_terminal`：定位可见终端或本对话后台会话，确认后输入一行并回车，支持 JumpServer 文本选服菜单中的目标 IP、资产及账号选择；详见 [JumpServer 交互说明](docs/guides/assistant-jumpserver.md)。
- **富文本回答**：回答以 Markdown 渲染，支持表格、代码块、列表等。

> 首次使用：点击活动栏的 AI 图标打开**助手面板** → 打开「模型配置」填写后端信息并选择模型 → 开始对话，可让助手后台连接已保存的 SSH 服务器。

## S3 对象浏览器

左侧活动栏的 S3 入口提供独立的对象存储工作区：左侧管理 AWS S3 或 S3-compatible 连接，右侧浏览存储桶、前缀与对象。连接配置采用 WinSCP 风格的主机名、端口和 TLS 加密选项，并支持 Access Key、可选 Session Token 与 path-style；Secret Access Key 不会返回前端，并随配置文件密码加密导入导出。

- 上传、拖拽上传与流式下载，大文件自动使用 multipart upload；
- 新建目录标记、删除、复制和移动对象，支持分页列出大量对象；
- 上传 / 下载进度显示；
- 可为配置指定默认存储桶和默认上传 canned ACL；
- 对单个对象设置 `private`、`public-read`、`public-read-write` 或 `authenticated-read`。若存储端禁用了 ACL，错误原因会直接显示且不影响其他操作。

## 技术栈

| 层 | 技术 |
| --- | --- |
| 桌面框架 | Tauri 2 |
| 后端 | Rust edition 2024（`russh` SSH 共享连接池 + 主机密钥 TOFU、`russh-sftp` 文件传输、`portable-pty` 本地终端、`rusqlite` 存储、`aws-sdk-s3`、`argon2` + `aes-gcm` 加密导出） |
| AI | `genai`（多后端 LLM 客户端）、`reqwest`（HTTP / 代理） |
| 前端 | React 19 + TypeScript + Vite 8 |
| 终端 | xterm.js（`@xterm/xterm` + fit / web-links / webgl 插件） |
| 编辑器 | Monaco Editor（ESM + 独立 worker） |
| Markdown | `react-markdown` + `remark-gfm` |
| 包管理 | pnpm |

## 环境要求

- [Node.js](https://nodejs.org/) 18+ 与 [pnpm](https://pnpm.io/)（`npm i -g pnpm`）
- [Rust](https://www.rust-lang.org/tools/install) 稳定版工具链（含 `cargo`）
- Tauri 平台依赖（见官方文档 [Prerequisites](https://tauri.app/start/prerequisites/)）：
  - **Windows**：Microsoft Visual Studio C++ Build Tools、WebView2 Runtime
  - **macOS**：Xcode Command Line Tools（`xcode-select --install`）

## 快速开始

安装依赖：

```sh
pnpm install
```

启动开发环境（同时拉起 Vite 前端与 Tauri 桌面窗口，支持热重载）：

```sh
pnpm tauri dev
```

> 开发时改动前端会即时热更新；改动 `src-tauri` 下的 Rust 代码会自动重新编译并重启窗口。
> 修改 `src-tauri/capabilities/` 后需要完全停止并重新运行 `pnpm tauri dev`，仅刷新或等待前端热更新不会加载新的窗口权限。

## 常用命令

| 命令 | 说明 |
| --- | --- |
| `pnpm tauri dev` | 启动桌面开发环境（推荐日常开发使用） |
| `pnpm dev` | 仅启动 Vite 前端（浏览器打开无 Tauri 后端桥接，`invoke` 不可用，仅用于纯前端调试） |
| `pnpm build` | 类型检查并构建前端产物（`tsc && vite build`，输出到 `dist/`） |
| `pnpm exec tsc --noEmit` | 仅做前端类型检查 |
| `pnpm test:tools` | 运行工具箱和导航升级回归测试 |
| `cd src-tauri && cargo check` | 快速检查 Rust 后端能否编译 |
| `cd src-tauri && cargo fmt` | 格式化 Rust 代码 |
| `cd src-tauri && cargo clippy --all-targets -- -D warnings` | Lint（与 CI 一致） |
| `cd src-tauri && cargo test` | 运行 Rust 测试 |

## Windows 本地终端

新建或重连的本地终端默认使用 CMD（优先读取 `COMSPEC`，未设置时使用 `cmd.exe`），可按 CMD 的语法运行 `npm`、`pnpm` 等命令。已有终端保持原 shell；从默认 PowerShell 的旧版本升级后，请新建本地终端以使用 CMD。

需要其他 shell 时，在启动 Duo SSH 前设置环境变量 `DSHELL`，值为可执行程序名或完整路径，例如 `powershell.exe` 或 `C:\Program Files\PowerShell\7\pwsh.exe`。路径含空格时也只填写路径本身，不在值中附加引号或启动参数；设置后完全退出并重新启动应用。应用仅向 PowerShell / pwsh 传入 `-NoLogo`，不修改系统脚本执行策略。

若使用 PowerShell 时出现“无法加载文件，因为在此系统上禁止运行脚本”，且报错指向 `npm.ps1`，可主动运行 `npm.cmd`（例如 `npm.cmd --version` 或 `npm.cmd install`），或先输入 `cmd` 再运行原命令。命令仍不可用时，请检查 PATH 与工具安装环境是否和外部 CMD 一致。

## 打包（生成安装包 / 可执行文件）

```sh
pnpm tauri build
```

产物位于 `src-tauri/target/release/`：

- 可执行文件：`src-tauri/target/release/dssh.exe`（Windows）
- 安装包：`src-tauri/target/release/bundle/` 下的 MSI / NSIS（Windows）或 `.dmg` / `.app`（macOS）

> 若处于受限网络，`cargo` 可能需要代理才能拉取依赖，例如：
>
> ```powershell
> $env:HTTP_PROXY='http://<proxy-host>:<port>'; $env:HTTPS_PROXY='http://<proxy-host>:<port>'; pnpm tauri build
> ```

含 RDP 的 Apple Silicon 完整安装包要求 macOS 26.0 或更高版本。本地构建完整包前运行 `brew install cmake ninja sdl3 openssl@3 freetype json-c`，再运行 `pnpm rdp:package`。

### macOS 访问内网

首次连接内网 SSH / SFTP / RDP 时，如系统询问本地网络访问权限，请选择允许。若 `tauri dev` 可连接，而安装包提示 `No route to host (os error 65)` 或 RDP 无法连接，请先检查 **系统设置 → 隐私与安全性 → 本地网络 → Duo SSH（或 dssh）**，允许后完全退出并重新打开应用，再重连。仍失败时检查当前网络、VPN、目标主机及端口。

开发工具和正式 `.app` 的网络授权归属不同；终端能连通不代表安装包已经获得授权。正式包包含 `NSLocalNetworkUsageDescription` 用途声明；升级不会自动替用户打开已关闭的权限。参考 [Apple 本地网络隐私说明](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy)。

## 持续集成

`.github/workflows/ci.yml` 在 PR 与各分支推送时于 macOS 和 Windows 上运行：

- `cargo fmt --check`、`cargo clippy --all-targets -- -D warnings`、`cargo test`
- `pnpm exec tsc --noEmit`、`pnpm build`
- 编辑器、快捷键、SFTP、连接库、工具和 RDP 等模块逻辑回归。

日常 Actions 不安装浏览器、不启动编辑器测试宿主，也不执行模拟点击。已删除 49 项浏览器压力、慢加载/慢 CPU 故障注入和重复布局/配色/截图测试。保留的 109 项功能界面测试仅供按需运行：本地执行 `pnpm test:editor-browser`，或在 Actions 的 **Editor UI regression → Run workflow** 选择分支手动运行 macOS/Windows 回归。

首次本地运行前执行 `pnpm exec playwright install chromium --only-shell`。可选界面工作流按操作系统、架构和 Playwright 精确版本缓存无头浏览器，逐项打印结果并生成 `test-results/editor-results.json`，归档可用的结果及失败截图/trace，保留 7 天。剩余界面回归不覆盖已删除的性能与视觉矩阵，布局/配色/性能需按需人工验收；Chromium 隔离宿主测试也不能替代 Tauri/WebView2 或真实 SSH 验收。

提交前建议本地跑一遍相同命令（见上方「常用命令」），避免 CI 红灯。

## 自动更新（Auto Update）

应用默认不在启动时访问更新源；在「设置 → 关于」开启“启动时自动检查更新”后，启动时会读取 GitHub Release 上的 `latest.json`，若发现更高版本则弹出提示，可直接下载、校验签名、安装并自动重启。无论该选项是否开启，都可以手动检查更新。

- **更新源**：仅检查 GitHub Release
  （`https://github.com/FrankJian/dssh/releases/latest/download/latest.json`），配置在
  `src-tauri/tauri.conf.json` 的 `plugins.updater.endpoints`。
- **代理**：若因网络问题检查失败，可在「设置 → 关于 → 更新代理」填写代理地址
  （如 `http://127.0.0.1:7890` 或 `socks5://127.0.0.1:1080`）后重试；该地址同时用于下载更新包，留空表示直连。
- 更新失败时会逐条列出每个更新源的访问结果，便于判断是网络、代理还是清单签名的问题。

> 自动更新仅在**已安装的正式版本**中可用，`pnpm tauri dev` 下无法真正执行更新。

### 签名密钥

更新包必须使用私钥签名，客户端用内置公钥校验，防止更新包被篡改。

- 私钥：`release/updater/dssh_updater.key`（**务必保密**）。
- 公钥：`release/updater/dssh_updater.key.pub`，其内容已写入 `src-tauri/tauri.conf.json` 的 `plugins.updater.pubkey`。
- 该密钥生成时未设置密码；如需更强安全性，可用 `pnpm tauri signer generate` 重新生成并同步更新公钥。

> ⚠️ 私钥一旦丢失且无备份，将无法再为老版本推送可被验证的更新。

### 发布新版本（打 tag 触发）

`.github/workflows/release.yml` 会在推送 `v*` tag 时构建 **macOS Apple Silicon** 与 **Windows x64**，生成自动更新签名后上传到一个**草稿 Release**；全部平台构建完成后再自动取消草稿正式发布——这样更新器不会在构建过程中读到只包含部分平台的 `latest.json`。

这里的 `TAURI_SIGNING_PRIVATE_KEY` 仅用于 Duo SSH 自动更新包的完整性校验，不是 Windows Authenticode 代码签名。当前工作流未配置 Windows 发布者代码签名，Action 测试包与正式 Release 不能据此视为已获得 Windows 发布者信任。Chrome 的危险下载提示也不能仅凭“未签名”判定为误报，需要针对实际文件和检测结果复核；代码签名本身不保证解除恶意内容检测。

**一次性准备**：在仓库 **Settings → Secrets and variables → Actions** 中新增 secret：

- `TAURI_SIGNING_PRIVATE_KEY`：私钥内容（`release/updater/dssh_updater.key` 的**全部文本**）。
- `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`：密钥密码。当前密钥为空密码，**可不创建**（未配置时 Actions 会以空字符串传入）。

**发布流程**：

```sh
# 1. 修改 src-tauri/Cargo.toml 的 version（如 0.4.10 → 0.5.0）并提交
# 2. 打一个与版本号一致的 tag（前缀 v）并推送
git tag v0.5.0
git push origin v0.5.0
```

工作流会先校验 **tag（去掉 `v`）与 `Cargo.toml` 的 `version` 一致**（若 `tauri.conf.json` 显式写了 `version` 也一并校验），不一致直接失败，防止误发。

发布使用 `GITHUB_TOKEN` 的 `contents: write` 权限。创建 Release 时，`releaseCommitish` 指向仓库默认分支：已存在的 tag 仍保持原来的提交，安装包也仍从触发事件的 tag 构建。这样可避免 tag 提交的工作流与默认分支不同而触发额外的 `workflows: write` 限制，无需为发布配置更高权限的个人 token。

如果旧工作流在创建草稿 Release 时出现 `Resource not accessible by integration`，单纯重跑旧 tag 不会加载修改后的工作流。可在 GitHub Releases 页面为**已经存在的同名 tag**手动创建草稿 Release，再重跑失败任务，让其上传到该草稿；或者用包含工作流修正的新版本 tag 发布。看到 `Couldn't parse --config flag as inline JSON` 时，若参数是实际存在的配置文件路径，该提示可忽略；应以随后具体的构建 / API 错误为准。

> 触发方式仅为**打 tag**，普通 `git push` 不会触发发布。

### 本地带签名构建（可选）

需要在本地产出带 `.sig` 的安装包时，构建前设置签名环境变量：

macOS / Linux（bash）：

```sh
export TAURI_SIGNING_PRIVATE_KEY="$(cat ./release/updater/dssh_updater.key)"
export TAURI_SIGNING_PRIVATE_KEY_PASSWORD=""
pnpm tauri build
```

Windows PowerShell：

```powershell
# 用 .Trim() 去掉可能的换行，否则签名会报 "Invalid symbol 10"
$env:TAURI_SIGNING_PRIVATE_KEY = (Get-Content ".\release\updater\dssh_updater.key" -Raw).Trim()
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = ""
pnpm tauri build
```

产物位于 `src-tauri/target/release/bundle/`：Windows 为 `nsis/dssh_<版本>_x64-setup.exe` 及其 `.sig`；macOS 为 `macos/dssh.app.tar.gz` 及其 `.sig`（更新用的是 `.app.tar.gz`，不是 `.dmg`）。

> PowerShell 中给环境变量赋空字符串等于删除该变量，Tauri 会弹出 `Password:` —— **直接回车即可**（空密码）。
> 想完全免交互可改用 Git Bash 构建，或给密钥设置一个非空密码。

Tauri 2.13 的透明窗口不再需要旧的 `macos-private-api` 特性及配置开关。当前仍沿用 GitHub Releases 分发，未验证 Mac App Store 兼容性。Liquid Glass 材质本身使用系统公开 API。

## 数据与安全

- SSH 配置保存在操作系统的应用数据目录（SQLite），不会写入仓库。已信任的主机密钥指纹保存在同目录的 `known_hosts.json`。
- **主机密钥校验（TOFU）**：首次连接某主机会弹出指纹确认，信任后记住；之后指纹若变更会被拒绝并告警，可防中间人攻击。
- 密码、密钥内容及口令目前以明文形式存储于本地数据库；配置文件导出的 YAML 同样包含上述敏感信息。**接入系统密钥链（keychain）是计划中的改进**（见 [TODO.md](TODO.md)）——在此之前请勿存放敏感生产凭据，并妥善保管导出的配置文件。
- 已保存的密码、私钥与口令仅在 Rust 侧解析使用，不会下发到前端或写入日志。keyboard-interactive 验证信息由用户在认证弹窗中临时输入，提交后立即交给当前 SSH 握手，不会持久化或写入日志。

## 推荐 IDE

- [VS Code](https://code.visualstudio.com/) + [Tauri](https://marketplace.visualstudio.com/items?itemName=tauri-apps.tauri-vscode) + [rust-analyzer](https://marketplace.visualstudio.com/items?itemName=rust-lang.rust-analyzer)

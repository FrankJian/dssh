# macOS 0.8.0 安装版修复验证

日期：2026-12-13。任务唯一维护于 [变更任务](../../openspec/changes/fix-macos-installed-runtime/tasks.md)。本机验证为 Apple Silicon、macOS 27.2.1；不代表 Windows 或 Apple 公证发布验收。

## 本地终端

旧安装版进程缺少 LANG/LC_CTYPE/LC_ALL。隔离 zsh 验证：无 locale 时 charmap=US-ASCII，提示符 `❯` 长度为 3；en_US.UTF-8 下 charmap=UTF-8、长度为 1。现在仅在本地 PTY 无显式 locale 时设置 UTF-8，TERM 缺失/为 dumb 时补齐 xterm-256color，不改全局环境及 shell 文件。回归覆盖空值、显式 LANG/LC_ALL/LC_CTYPE 和 TERM 保持。

修复后的 /Applications/dssh.app 已实测：输入 qqqq 后连续退格三次正确保留一个 q，光标紧随字符；中文输入/退格入口也已操作。提示符不再显示问号。首次新建仍观察到一行 zsh 的 `%` 换行标记，未以清屏隐藏，保留后续尺寸/启动输出排查范围。

## 通知与应用包

旧包 `codesign --verify --strict` 报资源签名不完整，代码签名标识为 dssh，Info.plist Bundle ID 为 com.dssh.desktop。新 macOS 默认完整 ad-hoc 应用签名，最终包严格 deep/strict 校验通过，身份一致，RDP 资源和本地网络用途声明保留；这是本机临时签名包，未公证、未远端发布。CI/发布新增最终应用身份与资源校验；正式证书构建须显式覆盖 signingIdentity。

通知 NSError 只保留已知安全域/数字代码，未知域替换为 OtherErrorDomain，不拷贝 localizedDescription/userInfo。查询/授权超时和回调中断分别显示受控错误。设置新增授权等待反馈和固定系统通知设置入口，无任意 URL/命令参数，仍校验可信工作台及应用锁。

旧包实测授权立即返回 didGrant=0、hasError=1；完整签名新包不再立即返回该错误。系统 usernoted 日志确认授权提示成功生成并投递；同时记录 `resolutionReason: display shared` / `interruptionSuppression: silence`，当前屏幕共享使提示被静音。最终安装版查询状态为“系统通知未允许”（Denied）；授权允许、真实通知显示和点击仍需用户完成系统授权后复测；没有重置系统授权或绕过系统策略。UserNotificationCenter 系统授权窗口不允许通过当前 UI 工具操作。

## 退出

通过 UI 正常退出并用进程列表确认，不用强制终止：空工作台通过；本地终端+设置打开+通知授权等待时通过；稳定后的未保存临时编辑器显示保存确认，取消后原文本保留，确认放弃本次合成文档后进程结束。

刚输入测试文档后立即退出曾自动取消；稳定重试可正常显示确认，暂未定位该快速操作路径，不声称原退出问题全部修复。未修改退出保护、锁定保护或未保存文档审批。

## 设置布局

默认窗口设置内容宽度约 810 CSS px，旧双栏将配色控件与预览并排，压缩左栏。断点调整为内容宽度 900px，双栏控制区最小宽度提高；默认窗口原生观察确认已变成单栏，配色选择器和背景控件不再挤在预览旁。预览原本已有字号相关高度，本轮未重写该机制。

浏览器使用生产设置组件验证浅/深/自定义配色、490/1280 以及 960/1100/1440 窗口、无横向溢出和错误状态，6 项通过。原生观察为默认窗口浅色；其他原生配色/尺寸未以组件测试冒充实测。

## 自动检查

- 前端类型检查与生产构建通过；既有 chunk/无效动态导入警告保留。
- 交互提醒模块 12 项、终端输出 21 项、交互输入 3 项通过。
- Rust fmt、严格 Clippy、全量测试通过：470 项通过、27 忽略；包含 locale 及安全错误诊断新增用例。
- 通知浏览器回归 21 项通过，包括等待反馈、固定系统设置入口及错误显示；系统设置命令已在最终安装版点击调用，无应用错误，系统面板自动观察超时，未自动修改系统权限。

## 数据保留与回退

没有清理或迁移配置、缓存、凭据、数据库，没有改变存储键及导入导出语义。仅更新应用包；原安装包保存在 /private/tmp/dssh-0.8.0-before-runtime-fix.app。替换须按完整目录处理，不能合并覆盖留下旧资源；最终 /Applications/dssh.app 亦独立校验。外观偏好保留验证使用五个现有设置值的 SHA-256，比对不读取或记录秘密。

最终产物：`src-tauri/target/release/bundle/macos/dssh.app` 与 `src-tauri/target/release/bundle/dmg/dssh_0.8.0_aarch64.dmg`。DMG 已只读挂载，内部 .app 的严格资源签名再次通过；最终 /Applications/dssh.app 完整替换并重新验证。五项既有外观设置哈希核对一致。

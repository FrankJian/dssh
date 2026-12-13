# Design

## Context

动机见 proposal.md。现场安装版缺少 LANG/LC_CTYPE，zsh 在 US-ASCII 下将提示符计为三个字节；安装包只有 linker ad-hoc 签名且严格校验失败。通知错误回调目前只保留 error.is_null，无法区分失败。退出单次 ⌘Q 已成功，布局尚未完成同尺寸对照。

## Goals / Non-Goals

Goals：为单个 PTY 补齐缺省环境；提供安全通知诊断；校验完整包；原生复测退出与布局。
Non-Goals：不清缓存，不修改 shell 配置、存储键或账户，不关闭退出时的未保存保护，不发布远端版本。

## Decisions

- 使用 CommandBuilder 的子进程环境；优先保留非空 LC_ALL / LC_CTYPE / LANG。无配置时使用 macOS 存在的 en_US.UTF-8，避免修改全局环境的线程竞争。
- 原生 NSError 只提取 domain/code，映射 AppError；不给界面展示未知 localizedDescription，避免敏感内部内容。超时与回调中断使用独立错误码。界面显示授权等待状态，并通过无 URL 参数、受可信工作台和应用锁保护的命令打开固定系统通知设置。
- 本机完整包使用 ad-hoc 签名，覆盖 Info.plist 与资源并保持 com.dssh.desktop；正式证书构建可显式覆盖身份。增加签名检查，不把 updater 签名当作系统代码签名。
- 退出和设置先在相同窗口/内容下复现；未复现不虚构修复。若出现错误，修复仍保持现有窗口归属及保存确认。

## Risks / Trade-offs

- 本机 ad-hoc 包未经 Apple 公证 → 仅作本机验收，不声称远端发布完成。
- WebKit 与 Chromium 布局差异 → 以原生安装版和同尺寸截图验证，构建成功不足以验收。
- 替换应用可影响存活终端 → 先正常退出并保留应用回退副本；不触碰数据目录。

## Migration Plan

不迁移数据库。构建新包并校验，正常退出后替换应用，仅写应用包；保留原包供回退。记录实际验证范围。

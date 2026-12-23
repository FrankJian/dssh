# 编程智能体任务完成通知验证

范围与待办以 [OpenSpec 任务](../../openspec/changes/add-agent-completion-alerts/tasks.md)为准；使用方法见[终端智能体通知](../guides/terminal-agent-attention.md)。本记录区分源码检查、合成信号与正式包实机验收。

## 自动验证

- `pnpm test:agent-attention`：20/20 通过。覆盖完成类型、OSC 9 / 777 / 7501 拆包、能力查询终止符及限流、根 / 子任务、非法字段与 base64、重复完成、方向键、新提交、历史回放，以及原交互检测与有界洪流处理。新增实际 Claude 2.1.357 完成界面的结构转写、NBSP 空白、旧摘要去重、下一轮、负例及 OSC / 屏幕双来源迟到重绘去重。
- `pnpm exec playwright test --config playwright.agent-attention.config.ts`：31/31 通过。新增无 OSC 完成界面的前台其他标签与模拟最小化通知、点击和去重，保留授权、分屏、失效目标及既有协议测试。迟到重绘去重调整后，相关 completion / Claude 浏览器用例 9/9 复跑通过。
- 修正“提交后移交不应沿用上一轮完成去重状态”的边界后，单独重跑 completion 的 6 项浏览器用例全部通过，包含移交前后两轮任务。
- `pnpm test:command-output`：17 通过、4 跳过。Windows 环境未执行 bash / zsh 真实 PTY 项；64 MB 输出 / ACK 回归通过。
- `pnpm test:interactive-input`：3/3 通过。
- `pnpm exec tsc --noEmit`、`pnpm build`：通过。构建仍有现有 browser externalization、动态导入和大 chunk 提示。
- `cargo fmt --check`、`cargo clippy --all-targets -- -D warnings`：Windows 当前目标通过。
- `cargo test`：503 通过、23 ignored、0 失败；主程序及文档测试通过。包含完成类型、旧点击目标失效、枚举白名单、旧载荷缺省兼容、固定文案，以及协议应答的固定字节与过期 generation 检查。
- OpenSpec 本变更严格校验、受影响 Markdown 链接及 `git diff --check` 通过。

## 界面检查

浏览器 fixture 覆盖深色 / 浅色、640 / 1100 宽度、默认与自定义色、键盘 Enter 操作和消息边界。已查看深色自定义色 640 与浅色自定义色 1100 的完成通知截图：使用原浮层样式，文案与终端名清晰，消息未超出窗口。没有新增颜色、CSS 或控件样式。

这是浏览器组件 / 模拟 IPC 检查，不是原生工作台观察。完整原生主窗口、独立窗口、减少透明度、真实系统横幅及通知中心点击仍待验收。

## 实机限制

### Windows 开发版实际排查与局部验证

- 实际运行的是仓库 debug 构建；Claude Code 版本为 2.1.357。读取现有会话的协议元数据时，通知 enabled / desktop 都为 true，系统权限为 granted，历史输出只有一次 OSC 7501 查询、没有后续状态报告，也没有 OSC 9 / 777 通知。未输出完整终端数据或保存真实对话。
- 以实际终端尺寸 92×41 对该会话当前画面做隔离检测，补充前无法识别完成，补充后检测到一次 completion。当前空输入框的提示符后有 U+00A0；该空白已被纳入识别。
- 在同一开发版进程中创建独立本地 PTY，运行真实 Claude，禁用工具，仅提交公开的短回复测试输入；测试期间 Duo SSH 位于后台。实测提交后约 3.3 秒检测到 completion，约 86 毫秒后 Windows 原生通知调用成功返回。没有用模拟 Claude 或伪造 OSC 替代这一局部链路。
- 临时诊断模块、HTML 入口、元数据接收器及测试 PTY 均已清理；原有用户 Claude 会话未发送测试输入或被关闭。系统横幅呈现、通知中心点击、正式安装包与多平台矩阵仍未据此勾选。

本机 `claude --version` 查询为 2.1.357。已核对 [Claude 终端文档](https://code.claude.com/docs/en/terminal-config)中的默认通知通道、2.1.295 起的状态协议及禁用标题变量限制，并按 [OSC 7501 定义](https://www.superlogical.com/rex/docs/build/program-status)实现能力应答与根状态通知。之前只接收 OSC 9 / 777，未应答探测，因此默认 Claude 完成时可以没有通知。仅协议能力的重新探测需要重新运行 Claude；新增界面适配不依赖该握手。

除上述局部开发版检查外，没有修改 CLI / hook / tmux 配置。完成依据是支持的 OSC 信号或已适配的当前完成界面，不能由静默、普通完成文案或 shell 返回推定。Windows / macOS 正式包及真实 SSH、移窗、锁定完整矩阵仍未验收，不据局部检查宣称发布完成。

## 1. 文本处理
- [x] 1.1 优化彩色输出与混合粘贴，验证回显和记录边界
- [x] 1.2 修复中英编辑和跨内核显示，回归缩放及输入
- [x] 1.3 性能对照、测试、类型、构建和规格验证
- [ ] 1.4 原生 Windows / macOS 系统输入法及远程高负载验收

## 验证记录
- `node --experimental-strip-types scripts/benchmark-terminal-trackers.mjs --baseline 86b3d81` 每场景 7 次中位数。1,200 行中英 ANSI 命令记录 39.71 → 2.12 ms，135,000 个中英文字符输入活动追踪 5.99 → 0.054 ms。仅计前端追踪器，不含 IPC、网络或绘制。旧基线 1b0f358 可运行原有场景。
- `pnpm test:terminal-browser` 对应 Chrome 套件 18 项通过，`TERMINAL_WEBKIT=1 pnpm test:terminal-browser` 对应 WebKit 15 项通过、3 项依赖 CDP 跳过。验证长拼音末尾可见、取消不发空输入、缩放和中英文混排、无尺寸变化不重复适配。未替代系统输入法和实机验收。
- 终端、设置、主题及快捷键单元回归 168 项通过，TypeScript、生产构建、变更严格校验通过。

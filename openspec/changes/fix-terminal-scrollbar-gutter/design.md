## Context
xterm-viewport 的 offsetWidth=1232、clientWidth=1221，内部 xterm-scrollable-element 宽度仍为 1232。旧 native overflow 产生重复槽位；xterm 6 的内部 ScrollableElement 自行处理滚轮、滑块及 scrollTop。
## Decisions
只将外层 viewport overflow 设为 hidden，不隐藏自绘 scrollbar、不改动引擎/历史/持久化。主终端及设置预览都应用此约束；保留其他定位和背景规则。
## Risks / Trade-offs
避免把隐藏重复 native 槽误实现为禁止终端滚动；通过 200 行合成输出和内部 scrollTop/滑块可见性验证，原生 Windows 仍需复验。

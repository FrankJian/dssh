## Context
xterm-viewport 的 offsetWidth=1232、clientWidth=1221，内部 xterm-scrollable-element 宽度仍为 1232。旧 native overflow 产生重复槽位；xterm 6 的内部 ScrollableElement 自行处理滚轮、滑块及 scrollTop。
## Decisions
仅当新 xterm-scrollable-element 存在时，将旧 viewport overflow 设为 hidden 且 pointer-events: none；移除应用对该层 position/z-index 的旧覆盖，定位回归引擎 CSS。不隐藏自绘 scrollbar，不改动引擎/历史/持久化。主终端及设置预览都应用此约束，保留没有新滚动层时的原生滚动。
## Risks / Trade-offs
避免把隐藏重复 native 槽误实现为禁止终端滚动；通过 200 行合成输出和内部 scrollTop/滑块可见性验证，原生 Windows 仍需复验。


## 2026-12-01 交互回归

DOM 渲染器且引擎样式后加载时，旧 viewport 的应用 z-index: 1 盖住正文，鼠标命中 xterm-viewport，滚轮后滑块 y=613 不变；内部滚动层无法收到悬停，隐藏滑块也无法被唤出。GPU 的 link-layer 层级更高，掩盖了该问题。检查必须覆盖 GPU/DOM 两种渲染器及两种 CSS 顺序，不能只验证程序调用滚动或滑块存在。

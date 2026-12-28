# Context
共享 SelectMenu 直接在 overflow 容器内展开，API 地址栏裁切直接暴露此问题。ComboBox 的 body portal 在原生 dialog 中可能被隔离。API ScopeEditor 的六个分段选项及表格缺少独立边界。
# Decisions
- 使用可复用定位层：支持原生 Popover 时保留 DOM 作用域并进入 top layer；旧 WebView 使用最近原生 dialog 或 body portal 回退，处理父弹窗裁切和坐标原点。
- 统一视口限制、上下翻转、滚动空间、窗口变化重定位和外部滚动关闭；选项列表独立滚动，保留搜索、禁用、键盘及焦点返回。
- Dialog 保持共享头/正文/底栏职责；正文可滚动，弹窗及直接子项不因 min-content 撑宽。API 公共配置采用可滚动标签与自适应表格/编辑器，不更改配置保存行为。
- 浏览器模拟检查覆盖共享组件及代表模块，不宣称替代全部原生平台、系统缩放、远端或账户相关状态验收。
- 文件新建成功先解除 busy 再通知宿主打开文档，避免打开动作被保护状态拦截。工作区标签选择按数据库、编辑器、浏览器、SFTP、终端类型路由，避免非终端标识被当成 session ID 后回退到首个终端。
- 请求工具栏以自身可用宽度适配；450px 以下将方法/URL 与代码/保存/发送分行，不依赖整个窗口宽度，避免在窄主面板内挤压 URL。
- macOS WebKit 点击选择按钮可能不将焦点移入选择器。打开菜单时在 document 捕获阶段处理 Escape，阻止原生 dialog 取消并恢复触发控件焦点；菜单关闭后卸载该监听，保留下一次 Escape 关闭父弹窗的行为。
# Risks
Top layer 依赖 WebView 能力，必须测试无 Popover 回退。共享控件变更需要跨模块回归，避免改变选择、搜索及 Escape 的行为。

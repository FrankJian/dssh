import type { ReactNode } from "react";

export function ErrorDetails({ code, children }: { code: string; children?: ReactNode }) {
  const explanations: Record<string, string> = {
    page_render_failed: "页面渲染时发生异常。重新加载后仍出现时，请记录操作步骤和软件版本以便排查。",
    tool_render_failed: "工具模块未能加载或显示。可重试加载工具，或切换其他工具后再次尝试。",
    background_picker_failed: "系统文件选择窗口未能完成操作。请关闭其他文件选择窗口后重试；原背景设置未改变。",
    file_picker_failed: "系统文件选择窗口未能完成操作。请关闭其他文件选择窗口后重试；尚未创建本次传输任务。",
    update_check_failed: "检查阶段未能取得可用的更新清单。请核对网络与代理；地址探测结果仅表示连通性，不代表清单或签名校验通过。",
    update_install_failed: "更新包下载、校验、安装或应用重启未能完成。可重新检查更新后重试。",
    ssh_authentication: "服务器未接受当前认证信息或认证流程未完成。请检查连接所用的账号、密码或私钥。",
    ssh_proxy: "连接经过配置的 HTTP 或 SOCKS5 代理时失败，请检查代理服务及其认证信息。",
    ssh_connection_refused: "连接目标返回了拒绝响应，通常需要检查目标端口是否有 SSH 服务监听。",
    ssh_timeout: "等待连接响应超过时限，需要检查主机可达性和沿途网络策略。",
    ssh_host_identity: "客户端未接受服务器提供的主机身份，请通过可信渠道核对主机指纹。",
    ssh_session: "建立 SSH 传输或打开终端通道时失败，请核对主机地址、账号权限和服务器 SSH 配置。",
  };
  return (
    <details className="error-details">
      <summary>错误详情</summary>
      <p>错误代码 <code>{code}</code></p>
      {explanations[code] ? <p>{explanations[code]}</p> : null}
      {children}
    </details>
  );
}

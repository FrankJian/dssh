import type { ReactNode } from "react";
import { CommandError } from "../services/tauri";
import { ErrorDetails } from "../ui/ErrorDetails";

export interface JumpServerFailure { summary: string; code: string }

export function jumpServerFailure(cause: unknown, summary: string, fallbackCode: string): JumpServerFailure {
  const code = cause instanceof CommandError ? cause.code ?? fallbackCode : fallbackCode;
  const summaries: Record<string, string> = {
    jumpserver_auth_expired: "登录已失效，请退出后重新登录。",
    jumpserver_permission_denied: "当前账号没有此项权限，请检查资产和组织授权。",
    jumpserver_rate_limit: "请求过于频繁，请稍后重试。",
    jumpserver_network: "无法连接 JumpServer，请检查网络和证书后重试。",
    jumpserver_server: "JumpServer 服务暂不可用，请稍后重试。",
    jumpserver_otp_invalid: "验证码不正确或已过期，请输入当前验证码。",
    jumpserver_otp_expired: "验证会话已过期，请重新登录。",
    jumpserver_login_denied: "登录未通过，请核对账号、密码及平台登录策略。",
    jumpserver_secret_required: "请输入本次登录所需的密码或 Access Key Secret。",
    jumpserver_auth_unsupported: "此登录策略需要官方 Web 或已关联的 SSH 连接。",
    jumpserver_policy: "当前平台策略不支持此操作，请使用官方 Web。",
    jumpserver_method_unavailable: "当前平台未提供此操作，请检查版本及服务配置。",
    jumpserver_redirect: "平台要求跳转登录，请使用官方 Web 或核对 Core 根地址。",
    jumpserver_credential: "无法读取保存的凭据，请重新输入或更新连接配置。",
    jumpserver_cancelled: "本次登录已取消，可以重新登录。",
    jumpserver_approval_required: "此操作需要登录审批，请先在官方 Web 完成审批。",
    jumpserver_target_missing: "所选资产已失效或不在授权范围内，请刷新资产列表。",
  };
  return { summary: Object.prototype.hasOwnProperty.call(summaries, code) ? summaries[code] : summary, code };
}

export function JumpServerError({ failure, children }: { failure: JumpServerFailure; children?: ReactNode }) {
  return <div className="jumpserver__error" role="alert"><p>{failure.summary}</p><ErrorDetails key={failure.code} code={failure.code} />{children}</div>;
}

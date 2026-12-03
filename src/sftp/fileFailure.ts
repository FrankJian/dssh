import { CommandError } from "../services/tauri.ts";

export interface FileFailure { summary: string; code: string }

export function isFileCancellation(cause: unknown): boolean {
  if (cause instanceof CommandError && cause.code) return cause.code === "sftp_cancelled";
  return cause instanceof Error && cause.message === "传输已取消。";
}

export function fileFailure(cause: unknown, fallback: string, fallbackCode: string): FileFailure {
  const code = cause instanceof CommandError ? cause.code ?? fallbackCode : fallbackCode;
  const summaries: Record<string, string> = {
    ssh_transport_unavailable: "SSH 连接暂不可用，请重新连接后重试。",
    ssh_transport_reconnecting: "SSH 连接正在恢复，请稍后重试。",
    ssh_channel_open_rejected: "服务器拒绝新的文件通道，请检查会话数量限制。",
    sftp_subsystem_error: "服务器未能打开 SFTP，请检查服务和账号权限。",
    sftp_invalid_path: "目录路径无效，请检查输入格式。",
    sftp_invalid_name: "名称无效，请检查名称中是否包含路径分隔符或保留字符。",
    sftp_protected_path: "此路径受保护，请选择其他目录。",
    io_error: "文件系统操作失败，请检查访问权限和可用空间后重试。",
    sftp_cancelled: "传输已取消。",
    sftp_copy_cleanup: "复制后的清理未完成，目标可能保留部分文件，请检查目标目录。",
    sftp_copy_exists: "目标目录存在同名项目，请选择其他名称或处理冲突后重试。",
    sftp_copy_same_path: "源路径和目标路径相同，请选择其他目标目录。",
    sftp_copy_read: "无法读取复制源，请检查源文件和读取权限。",
    sftp_copy_write: "无法写入复制目标，请检查目标权限和可用空间。",
    sftp_copy_limit: "复制项目过多，请分批选择后重试。",
    sftp_delete_limit: "待删除项目过多，请分批选择后重试。",
    file_drop_invalid_path: "拖入的本机路径无效，请重新选择文件或文件夹。",
    file_drop_root: "不能上传文件系统根目录，请选择具体文件或文件夹。",
    file_drop_missing: "无法读取拖入的项目，文件可能已移动或删除，请重新选择。",
    file_drop_duplicate_name: "拖入的项目中存在同名文件，请分批上传以避免互相覆盖。",
    jumpserver_auth_expired: "JumpServer 登录已失效，请重新登录后再打开资产文件。",
    jumpserver_permission_denied: "当前账号没有资产文件访问权限，请检查授权。",
  };
  return { summary: Object.prototype.hasOwnProperty.call(summaries, code) ? summaries[code] : fallback, code };
}

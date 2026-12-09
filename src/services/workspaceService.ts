import { listen } from "@tauri-apps/api/event";
import type {
  DetachedWorkspace,
  OpenDetachedSftpRequest,
  OpenDetachedTerminalRequest,
  OpenDetachedDatabaseRequest,
} from "../models";
import { invokeCommand } from "./tauri";

export function listDetachedWorkspaces() {
  return invokeCommand<DetachedWorkspace[]>("list_detached_workspaces");
}

export function getDetachedWorkspace(label: string) {
  return invokeCommand<DetachedWorkspace | null>("get_detached_workspace", { label });
}

export function openDetachedTerminalWorkspace(request: OpenDetachedTerminalRequest) {
  return invokeCommand<DetachedWorkspace>("open_detached_terminal_workspace", { request });
}

export function openDetachedDatabaseWorkspace(request: OpenDetachedDatabaseRequest) {
  return invokeCommand<DetachedWorkspace>("open_detached_database_workspace", { request });
}

export function openDetachedSftpWorkspace(request: OpenDetachedSftpRequest) {
  return invokeCommand<DetachedWorkspace>("open_detached_sftp_workspace", { request });
}

export function updateDetachedTerminalWorkspace(
  label: string,
  terminal: OpenDetachedTerminalRequest["terminal"],
) {
  return invokeCommand<void>("update_detached_terminal_workspace", { request: { label, terminal } });
}

export function discardDetachedWorkspace() {
  return invokeCommand<void>("discard_detached_workspace");
}

export function onDetachedWorkspaceClosed(handler: (workspace: DetachedWorkspace) => void) {
  return listen<DetachedWorkspace>("workspace://detached-window-closed", (event) => handler(event.payload));
}

export function onDetachedWorkspaceUpdated(handler: (workspace: DetachedWorkspace) => void) {
  return listen<DetachedWorkspace>("workspace://detached-window-updated", (event) => handler(event.payload));
}

export function updateDetachedWorkbench(workbench: import("../models/workspace").DetachedWorkbench) {
  return invokeCommand<void>("update_detached_workbench", { workbench });
}


/** One-time body handoff addressed by the invoking window, never by a supplied label. */
export function takeTerminalCommandOutputs() {
  return invokeCommand<Record<string, import("../terminal/commandOutput").CommandOutputRecord[]>>("take_terminal_command_outputs");
}

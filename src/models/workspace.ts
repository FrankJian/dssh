import type { PaneLayout } from "../terminal/usePaneLayout";
import type { TerminalSnapshot } from "./terminal";

export type DetachedWorkspaceKind = "terminal" | "sftp" | "workbench" | "database";

export interface DetachedTerminalWorkspace {
  tabSessionId: string;
  sessionIds: string[];
  /** Known command state from the source window; absent in older descriptors. */
  runningSessionIds?: string[];
  layout: PaneLayout | null;
  /** Keep the label in sync with the connected host unless the user renamed it. */
  autoTitle?: boolean;
  /** Latest screen state, used once when this workspace returns to its parent. */
  terminalSnapshots?: Record<string, TerminalSnapshot>;
}

export interface DetachedSftpWorkspace {
  profileId: string;
  asset?: import("../terminal/terminalTarget").JumpServerSftpTarget;
  remotePath?: string;
  localPath?: string;
}

export interface DetachedWorkspace {
  label: string;
  parentLabel: string;
  kind: DetachedWorkspaceKind;
  title: string;
  terminal: DetachedTerminalWorkspace | null;
  sftp: DetachedSftpWorkspace | null;
  workbench?: DetachedWorkbench | null;
}

export interface OpenDetachedTerminalRequest {
  commandOutputs?: Record<string, readonly import("../terminal/commandOutput").CommandOutputRecord[]>;
  parentLabel: string;
  title: string;
  terminal: DetachedTerminalWorkspace;
}

export interface OpenDetachedDatabaseRequest {
  parentLabel: string;
  title: string;
  handoffId: string;
  profileName: string;
  tabTitle: string;
}

export interface OpenDetachedSftpRequest extends DetachedSftpWorkspace {
  parentLabel: string;
  title: string;
}

export interface DetachedWorkbench {
  editorHandoffId?: string;
  databaseHandoffId?: string;
  databaseProfileName?: string;
  databaseTabTitle?: string;
  editorWorkspaces?: import("../editor/layoutReferences").EditorWorkspaceReference[];
  sessionIds: string[];
  runningSessionIds?: string[];
  layouts: PaneLayout[];
  terminalNames: Record<string, string>;
  paneNames: Record<string, string>;
  terminalSnapshots: Record<string, TerminalSnapshot>;
  sftpTabs: import("../app/useWorkspace").SftpTab[];
  tabOrder: string[];
  s3ProfileIds: string[];
}

export function workspaceSessionIds(workspace: DetachedWorkspace): string[] {
  return workspace.workbench?.sessionIds ?? workspace.terminal?.sessionIds ?? [];
}

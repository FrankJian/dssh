export type SessionStatus =
  | "connecting"
  | "connected"
  | "reconnecting"
  | "disconnecting"
  | "disconnected"
  | "exited"
  | "failed";

export interface SshSessionFailure {
  code: "ssh_authentication" | "ssh_proxy" | "ssh_session" | "ssh_connection_refused" | "ssh_timeout" | "ssh_host_identity";
  summary: string;
}

export interface TerminalSize {
  cols: number;
  rows: number;
}

/**
 * A transient xterm screen capture used only while a terminal workspace moves
 * between native windows. It is never persisted to disk or sent to a server.
 */
export interface TerminalSnapshot {
  data: string;
  cols: number;
  rows: number;
}

export interface TerminalSession {
  id: string;
  kind: "local" | "ssh";
  profileId: string;
  title: string;
  status: SessionStatus;
  failure?: SshSessionFailure;
}

import { Channel } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { SessionStatus, TerminalSession, TerminalSize } from "../models";
import type { SshSessionFailure } from "../models/terminal";
import { invokeCommand } from "./tauri";

export interface StartSshSessionRequest {
  profileId: string;
  size: TerminalSize;
  waitForInitialResize?: boolean;
}

export interface StartLocalSessionRequest {
  size: TerminalSize;
}

export interface WriteSshSessionRequest {
  sessionId: string;
  data: string;
}

export interface ResizeSshSessionRequest {
  sessionId: string;
  size: TerminalSize;
}

export interface TerminalOutputEvent {
  sessionId: string;
  subscriptionId: string;
  data: string;
  startOffset: number;
  endOffset: number;
}

export interface TerminalOutputSubscription {
  session: TerminalSession;
  data: string;
  startOffset: number;
  endOffset: number;
}

export type TerminalStreamEvent = (TerminalOutputEvent & { type: "output" })
  | (TerminalStatusEvent & { type: "status"; subscriptionId: string })
  | { type: "paused"; sessionId: string; subscriptionId: string };

export interface TerminalInputEvent {
  sessionId: string;
  data: string;
}

export interface TerminalStatusEvent {
  sessionId: string;
  status: SessionStatus;
  message?: string;
  failure?: SshSessionFailure;
}

export interface TerminalTransferPromptEvent {
  sessionId: string;
  detectionId: string;
  direction: "upload" | "download";
}

export interface TerminalTransferConflictEvent {
  sessionId: string;
  detectionId: string;
  fileName: string;
  fileSize: number;
  fileIndex: number;
}

export interface TerminalTransferStatusEvent extends TerminalTransferPromptEvent {
  state: "awaitingSelection" | "awaitingConflict" | "transferring" | "completed" | "cancelled" | "failed";
  fileName?: string;
  fileIndex?: number;
  fileCount?: number;
  transferred: number;
  total?: number | null;
  message?: string;
}

export function listSshSessions() {
  return invokeCommand<TerminalSession[]>("list_ssh_sessions");
}

export function readSshSessionOutput(sessionId: string) {
  return invokeCommand<string>("read_ssh_session_output", { sessionId });
}

export function subscribeTerminalOutput(sessionId: string, subscriptionId: string, handler: (event: TerminalStreamEvent) => void, afterOffset?: number) {
  const onOutput = new Channel<TerminalStreamEvent>(handler);
  return invokeCommand<TerminalOutputSubscription>("subscribe_terminal_output", { sessionId, subscriptionId, onOutput, afterOffset });
}

export function unsubscribeTerminalOutput(sessionId: string, subscriptionId: string) {
  return invokeCommand<void>("unsubscribe_terminal_output", { sessionId, subscriptionId });
}

export function acknowledgeTerminalOutput(sessionId: string, subscriptionId: string, endOffset: number) {
  return invokeCommand<void>("acknowledge_terminal_output", { sessionId, subscriptionId, endOffset });
}

export function startSshSession(request: StartSshSessionRequest) {
  return invokeCommand<TerminalSession>("start_ssh_session", { request });
}

export function startLocalSession(request: StartLocalSessionRequest) {
  return invokeCommand<TerminalSession>("start_local_session", { request });
}

export function writeSshSession(request: WriteSshSessionRequest) {
  return invokeCommand<void>("write_ssh_session", { request });
}

export function respondZmodemPrompt(
  sessionId: string,
  detectionId: string,
  paths: string[] | null,
) {
  return invokeCommand<void>("respond_zmodem_prompt", { sessionId, detectionId, paths });
}

export function cancelZmodemTransfer(sessionId: string, detectionId: string) {
  return invokeCommand<void>("cancel_zmodem_transfer", { sessionId, detectionId });
}

export function respondZmodemConflict(sessionId: string, detectionId: string, overwrite: boolean) {
  return invokeCommand<void>("respond_zmodem_conflict", { sessionId, detectionId, overwrite });
}

export function resizeSshSession(request: ResizeSshSessionRequest) {
  return invokeCommand<void>("resize_ssh_session", { request });
}

export function closeSshSession(sessionId: string, cleanupForeground = false, backgroundCleanup = false) {
  return invokeCommand<void>("close_ssh_session", { sessionId, cleanupForeground, backgroundCleanup });
}

export function reconnectSshSession(sessionId: string, size: ResizeSshSessionRequest["size"]) {
  return invokeCommand<void>("reconnect_ssh_session", { sessionId, size });
}

export function cancelReconnect(sessionId: string) {
  return invokeCommand<void>("cancel_reconnect", { sessionId });
}

export interface HostKeyPromptEvent {
  promptId: string;
  host: string;
  port: number;
  fingerprint: string;
}

export interface HostKeyChangedEvent {
  host: string;
  port: number;
  storedFingerprint: string;
  presentedFingerprint: string;
}

export interface SshAuthPromptField {
  prompt: string;
  echo: boolean;
}

export interface SshAuthPromptEvent {
  promptId: string;
  profileId: string;
  host: string;
  port: number;
  username: string;
  name: string;
  instructions: string;
  retryMessage?: string;
  prompts: SshAuthPromptField[];
}

export interface SshTransportStatusEvent {
  profileId: string;
  state: "connecting" | "ready" | "reconnecting" | "failed";
  message?: string;
}

export function respondHostKeyPrompt(promptId: string, accept: boolean) {
  return invokeCommand<void>("respond_host_key_prompt", { promptId, accept });
}

export function respondSshAuthPrompt(promptId: string, responses: string[] | null) {
  return invokeCommand<void>("respond_ssh_auth_prompt", { promptId, responses });
}

export function onHostKeyPrompt(handler: (event: HostKeyPromptEvent) => void) {
  return listen<HostKeyPromptEvent>("ssh://hostkey-prompt", (event) => handler(event.payload));
}

export function onHostKeyChanged(handler: (event: HostKeyChangedEvent) => void) {
  return listen<HostKeyChangedEvent>("ssh://hostkey-changed", (event) => handler(event.payload));
}

export function onSshAuthPrompt(handler: (event: SshAuthPromptEvent) => void) {
  return listen<SshAuthPromptEvent>("ssh://auth-prompt", (event) => handler(event.payload));
}

export function onSshAuthPromptClosed(handler: (event: { promptId: string }) => void) {
  return listen<{ promptId: string }>("ssh://auth-prompt-closed", (event) => handler(event.payload));
}

export function onSshTransportStatus(handler: (event: SshTransportStatusEvent) => void) {
  return listen<SshTransportStatusEvent>("ssh://transport-status", (event) => handler(event.payload));
}

/** Observe input already sent by Rust; never send it a second time. */
export function onTerminalInputObserved(handler: (event: TerminalInputEvent) => void) {
  return listen<TerminalInputEvent>("terminal-input-observed", (event) => handler(event.payload));
}

export function onTerminalStatus(handler: (event: TerminalStatusEvent) => void) {
  return listen<TerminalStatusEvent>("terminal-status", (event) => handler(event.payload));
}

export function onTerminalTransferPrompt(handler: (event: TerminalTransferPromptEvent) => void) {
  return listen<TerminalTransferPromptEvent>("terminal://zmodem-prompt", (event) => handler(event.payload));
}

export function onTerminalTransferStatus(handler: (event: TerminalTransferStatusEvent) => void) {
  return listen<TerminalTransferStatusEvent>("terminal://zmodem-status", (event) => handler(event.payload));
}

export function onTerminalTransferConflict(handler: (event: TerminalTransferConflictEvent) => void) {
  return listen<TerminalTransferConflictEvent>("terminal://zmodem-conflict", (event) => handler(event.payload));
}

export type ShellIntegrationShell = "bash" | "zsh";
export interface ShellIntegrationApproval {
  windowLabel: string;
  sessionId: string;
  label: string;
  inputRevision: number;
  outputRevision: number;
}
export function prepareShellIntegration(sessionId: string) {
  return invokeCommand<ShellIntegrationApproval>("prepare_shell_integration", { sessionId });
}
export function enableShellIntegration(approval: ShellIntegrationApproval, shell: ShellIntegrationShell) {
  return invokeCommand<void>("enable_shell_integration", { request: { approval, shell } });
}

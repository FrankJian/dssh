import { invoke, type InvokeArgs } from "@tauri-apps/api/core";

export class CommandError extends Error {
  readonly code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
    this.name = "CommandError";
  }
}

/**
 * Backend commands reject with a serialized `AppError` (`{ code, message }`)
 * rather than a JS `Error`, so `error instanceof Error` checks in the UI would
 * otherwise miss the real reason. Normalize every rejection into an `Error`
 * carrying the backend message so callers can surface it directly.
 */
export async function invokeCommand<T>(command: string, args?: InvokeArgs): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
    throw new CommandError(
      extractErrorMessage(error),
      typeof code === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(code) ? code : undefined,
    );
  }
}

function extractErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  if (typeof error === "string") {
    return error;
  }
  if (error && typeof error === "object") {
    const record = error as { message?: unknown; code?: unknown };
    if (typeof record.message === "string" && record.message.trim()) {
      return record.message;
    }
    if (typeof record.code === "string" && record.code.trim()) {
      return record.code;
    }
  }
  return "操作失败，请稍后再试。";
}

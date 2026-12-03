import { useEffect, useRef } from "react";
import { CommandError } from "../services/tauri";
import { ErrorDetails } from "./ErrorDetails";

export function ConnectionSaveError({ error, message: fallbackMessage }: { error: Error; message?: string }) {
  const messageRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    messageRef.current?.focus();
  }, [error]);
  const code = error instanceof CommandError ? error.code : undefined;
  const message = code === "storage_error" || code === "io_error"
    ? "无法写入连接配置，请检查本机存储权限和可用空间后重试。"
    : fallbackMessage ?? error.message;
  return (
    <div className="form-errors">
      <p ref={messageRef} role="alert" tabIndex={-1}>{message}</p>
      {code ? <ErrorDetails code={code} /> : null}
    </div>
  );
}

import { ErrorDetails } from "../ui/ErrorDetails";
import { Icon } from "../ui/Icon";
import type { FileFailure } from "./fileFailure";

export function FileTreeFailure({ failure, onRetry, onDismiss, retryLabel = "重试读取目录" }: { failure: FileFailure | string; onRetry?: () => void; onDismiss?: () => void; retryLabel?: string }) {
  const { summary, code } = typeof failure === "string" ? { summary: failure, code: undefined } : failure;
  return <div className="file-tree-failure" role="alert">
    <div className="file-tree-failure__summary">
      <Icon name="info" width="14" height="14" aria-hidden="true" />
      <span>{summary}</span>
      {onRetry ? <button type="button" className="remote-file-tree__refresh" aria-label={retryLabel} title={retryLabel} onClick={onRetry}>
        <Icon name="refresh" width="14" height="14" />
      </button> : null}
      {onDismiss ? <button type="button" className="remote-file-tree__refresh" aria-label="关闭错误提示" title="关闭错误提示" onClick={onDismiss}>
        <Icon name="close" width="14" height="14" />
      </button> : null}
    </div>
    {code ? <ErrorDetails key={code} code={code} /> : null}
  </div>;
}

import { WorkspaceLoading } from "../ui/WorkspaceLoading";
import { Component, Suspense, lazy, useMemo, useState, type ComponentType, type ReactNode } from "react";
import { Button } from "../ui/Button";
import { ErrorDetails } from "../ui/ErrorDetails";

class ToolBoundary extends Component<{ children: ReactNode; onRetry(): void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (!this.state.failed) return this.props.children;
    return <div className="tools-workspace__load-error" role="alert">
      <h3>工具暂时无法打开</h3>
      <p>请重试，或选择其他工具。</p>
      <ErrorDetails code="tool_render_failed" />
      <Button onClick={this.props.onRetry}>重试加载工具</Button>
    </div>;
  }
}

/** A retry must recreate React.lazy: a rejected lazy payload cannot recover. */
export function lazyTool<P extends object>(load: () => Promise<{ default: ComponentType<P> }>) {
  return function RecoverableTool(props: P) {
    const [attempt, setAttempt] = useState(0);
    const Loaded = useMemo(() => lazy(load), [attempt]);
    return <ToolBoundary key={attempt} onRetry={() => setAttempt(value => value + 1)}>
      <Suspense fallback={<WorkspaceLoading name="工具" />}><Loaded {...props} /></Suspense>
    </ToolBoundary>;
  };
}

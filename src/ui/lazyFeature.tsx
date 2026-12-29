import { WorkspaceLoading } from "./WorkspaceLoading";
import { Component, Suspense, lazy, useMemo, useState, type ComponentType, type ErrorInfo, type ReactNode } from "react";
import { Button } from "./Button";
import { createLazyResource } from "./lazyResource";

class FeatureBoundary extends Component<{ children: ReactNode; name: string; retry(): void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error, info: ErrorInfo) { console.error("Feature failed to load:", error, info.componentStack); }
  render() {
    if (!this.state.failed) return this.props.children;
    return <div className="feature-load-state" role="alert"><p>{this.props.name}暂时无法打开</p><Button onClick={this.props.retry}>重试加载</Button></div>;
  }
}

/** Module-level feature boundaries preserve other mounted workspaces on failure. */
export function lazyFeature<P extends object>(name: string, loader: () => Promise<{ default: ComponentType<P> }>) {
  const resource = createLazyResource(loader);
  function DeferredFeature(props: P) {
    const [attempt, setAttempt] = useState(0);
    // Choose once per mount so a parent render after loading keeps child state.
    const Loaded = useMemo(() => {
      const ready = resource.get();
      if (ready) return attempt === 0 ? ready.default : lazy(loader);
      return lazy(resource.load);
    }, [attempt]);
    return <FeatureBoundary key={attempt} name={name} retry={() => setAttempt(value => value + 1)}>
      <Suspense fallback={<WorkspaceLoading name={name} />}><Loaded {...props} /></Suspense>
    </FeatureBoundary>;
  }
  return Object.assign(DeferredFeature, { preload: resource.load });
}

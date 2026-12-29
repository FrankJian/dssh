export function WorkspaceLoading({ name }: { name: string }) {
  return <span className="workspace-loading" role="status" aria-label={`正在加载${name}`} />;
}

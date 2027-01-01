import { lazy, Suspense, useEffect, useRef, useState } from "react";
import type { ExtraProps } from "react-markdown";
import { copyToolText } from "../services/toolsService";
import { IconButton } from "../ui/IconButton";
import { Icon } from "../ui/Icon";

type HighlightProps = { source: string; language: string };
const Highlight = lazy<React.ComponentType<HighlightProps>>(() => import("./HighlightCode").catch(() => ({
  default: ({ source }: HighlightProps) => <>{source}</>,
})));

const names = new Map(Object.entries({
  js: "JavaScript", javascript: "JavaScript", ts: "TypeScript", typescript: "TypeScript",
  bash: "Bash", shell: "Shell", sh: "Shell", zsh: "Zsh", py: "Python", python: "Python",
  ps1: "PowerShell", pwsh: "PowerShell", powershell: "PowerShell", sql: "SQL", json: "JSON", jsonc: "JSONC",
  yml: "YAML", yaml: "YAML", html: "HTML", xml: "XML", css: "CSS", go: "Go", rust: "Rust",
  cpp: "C++", csharp: "C#", java: "Java", dockerfile: "Dockerfile", nginx: "Nginx",
  text: "纯文本", plaintext: "纯文本", txt: "纯文本",
}));

function CopyCode({ source }: { source: string }) {
  const [status, setStatus] = useState<"idle" | "pending" | "done" | "error">("idle");
  const pending = useRef(0);
  useEffect(() => {
    pending.current++;
    setStatus("idle");
  }, [source]);
  useEffect(() => {
    if (status !== "done" && status !== "error") return;
    const timer = window.setTimeout(() => setStatus("idle"), 2200);
    return () => window.clearTimeout(timer);
  }, [status]);

  async function copy() {
    const id = ++pending.current;
    setStatus("pending");
    try {
      await copyToolText(source);
      if (id === pending.current) setStatus("done");
    } catch {
      if (id === pending.current) setStatus("error");
    }
  }
  const feedback = status === "done" ? "已复制" : status === "error" ? "复制失败" : "";
  return <div className="ai-code-copy" data-status={status}>
    <IconButton label={feedback || "复制代码"} disabled={!source} busy={status === "pending"} onClick={copy}
      title={status === "error" ? "复制失败，请手动选择代码复制" : "复制代码"}>
      <Icon name={status === "done" ? "check" : "copy"} width="16" height="16" />
    </IconButton>
    <span role="status">{feedback}</span>
  </div>;
}

export function AssistantCodeBlock({ node, children }: React.ComponentProps<"pre"> & ExtraProps) {
  const code = node?.children[0];
  if (code?.type !== "element" || code.tagName !== "code") return <pre>{children}</pre>;
  const classes = code.properties.className;
  const language = Array.isArray(classes)
    ? String(classes.find(value => String(value).startsWith("language-")) ?? "").slice(9).toLowerCase() : "";
  // Markdown adds a final newline to nonempty code nodes. Keep all other whitespace.
  const source = code.children.map(child => child.type === "text" ? child.value : "").join("").replace(/\n$/, "");
  const label = names.get(language) ?? (language || "代码");
  const highlight = language && label !== "纯文本" && source.length <= 50000;
  const shell = /^(bash|sh|shell|zsh|ps1|powershell|pwsh|cmd|bat|console)$/.test(language);
  const output = !language || label === "纯文本";
  // Keep the full line available to long snippets on narrow docks.
  const compact = output || (!source.includes("\n") && (shell || source.length <= 24));
  return <div className="ai-code-block" data-compact={compact}>
    {shell && compact && <Icon name="terminalTool" width="16" height="16" aria-hidden="true" />}
    {!output && <span className="ai-code-language" title={label}>
      {!compact && <Icon name={shell ? "terminalTool" : "code"} width="16" height="16" aria-hidden="true" />}
      <span>{label}</span>
    </span>}
    <CopyCode source={source} />
    <pre tabIndex={0} aria-label={output ? "代码块" : label + " 代码块"}><code>{highlight
      ? <Suspense fallback={source}><Highlight language={language} source={source} /></Suspense>
      : source}</code></pre>
  </div>;
}

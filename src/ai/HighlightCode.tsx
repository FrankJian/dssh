import { memo, type ReactNode } from "react";
import { common, createLowlight } from "lowlight";
import powershell from "highlight.js/lib/languages/powershell";
import dockerfile from "highlight.js/lib/languages/dockerfile";
import nginx from "highlight.js/lib/languages/nginx";
import dos from "highlight.js/lib/languages/dos";
import properties from "highlight.js/lib/languages/properties";

const grammar = createLowlight({ ...common, powershell, dockerfile, nginx, dos, properties });
grammar.registerAlias({bash: ["sh", "zsh"], powershell: ["ps1", "pwsh"], dos: ["cmd", "bat"], json: ["jsonc"], typescript: ["tsx"], javascript: ["jsx"]});

type Nodes = ReturnType<typeof grammar.highlight>["children"];

// Only emit text and spans, never interpret markup returned by the model.
function render(nodes: Nodes): ReactNode {
  return nodes.map((node, index) => {
    if (node.type === "text") return node.value;
    if (node.type !== "element") return null;
    const classes = node.properties.className;
    return <span key={index} className={Array.isArray(classes) ? classes.join(" ") : undefined}>
      {render(node.children)}
    </span>;
  });
}

export default memo(function HighlightCode({ source, language }: {source: string; language: string}) {
  try {
    // Shell session syntax expects a prompt. Bare scripts use the bash grammar.
    const syntax = language === "shell" && !/^\s*[$#%>] /m.test(source) ? "bash" : language;
    if (grammar.registered(syntax)) return <>{render(grammar.highlight(syntax, source).children)}</>;
  } catch { /* Leave unsupported or malformed snippets readable. */ }
  return <>{source}</>;
});

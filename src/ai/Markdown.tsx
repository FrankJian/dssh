import { AssistantCodeBlock } from "./AssistantCodeBlock";
import { memo, useDeferredValue } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

interface MarkdownProps {
  content: string;
  preview?: boolean;
}

/**
 * Renders assistant output as GitHub-flavored Markdown (headings, lists,
 * tables, fenced code). Raw HTML is intentionally not rendered to avoid XSS
 * from model output; the styling lives in `.ai-markdown` in global.css.
 */
function MarkdownImpl({ content, preview }: MarkdownProps) {
  return (
    <div className="ai-markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          pre: AssistantCodeBlock,
          p: ({ node, ...props }) => {
            const only = node?.children.length === 1 ? node.children[0] : null;
            const heading = only?.type === "element" && only.tagName === "strong";
            return <p {...props} className={heading ? "ai-section-label" : undefined} />;
          },
          ...(preview ? { img: () => null } : {}),
          a: ({ node: _node, ...props }) => (
            <a {...props} rel="noreferrer" target="_blank" />
          ),
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}

export const Markdown = memo(MarkdownImpl);

export function MarkdownPreview({ content }: { content: string }) {
  const text = useDeferredValue(content);
  return <div className="ai-preview">
    {/^[ \t]*(?:```|~~~)/m.test(text) ? <Markdown content={text} preview /> : text}
  </div>;
}

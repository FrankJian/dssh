import { useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { Schema, type Node as DocNode } from "@tiptap/pm/model";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { EditorView } from "@tiptap/pm/view";
import { history, undo, redo } from "@tiptap/pm/history";
import { keymap } from "@tiptap/pm/keymap";
import { Icon, type IconName } from "../ui/Icon";

const reference = /@\[((?:服务器|终端|数据库) · [^\]\r\n]+)\]/u;
export function hasMention(text: string) {
  return reference.test(text);
}

export function targetInfo(label: string) {
  const separator = label.indexOf(" · ");
  const type = label.slice(0, separator);
  const icon: IconName = type === "终端" ? "terminalTool" : type === "数据库" ? "database" : "server";
  return { type, icon, name: label.slice(separator + 3) };
}

export function MentionText({ text }: { text: string }) {
  return text.split(reference).map((part, i) => {
    if (!(i % 2)) return part;
    const { name, icon } = targetInfo(part);
    return <span key={i} className="ai-mention" title={part} aria-label={part}>
      <Icon name={icon} width="14" height="14" /><span>{name}</span>
    </span>;
  });
}

// Keep the plain draft as the source of truth. Only drafts containing references
// need an editor with inline atoms. Each atom occupies one cursor position.
const schema = new Schema({ nodes: {
  doc: { content: "paragraph" },
  paragraph: { content: "inline*", whitespace: "pre", toDOM: () => ["div", 0] },
  text: { group: "inline" },
  mention: {
    inline: true, group: "inline", atom: true, selectable: false,
    attrs: { label: {} },
    leafText: node => "@[" + node.attrs.label + "]",
    toDOM: node => ["span", node.attrs.label],
  },
} });

function documentFor(text: string) {
  const parts = text.split(reference).flatMap((part, i) => !part ? [] :
    [i % 2 ? schema.node("mention", {label:part}) : schema.text(part)]);
  return schema.node("doc", null, schema.node("paragraph", null, parts));
}

function plain(doc: DocNode) {
  return doc.textBetween(0, doc.content.size, "\n");
}

interface Props {
  value: string;
  disabled: boolean;
  rows: number;
  onChange: (text:string, caret:number) => void;
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  onComposing: (active:boolean) => void;
  focusOnMount: boolean;
}

export function MentionInput(props: Props) {
  const host = useRef<HTMLDivElement>(null);
  const icons = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const latest = useRef(props);
  latest.current = props;
  useLayoutEffect(() => {
    const doc = documentFor(latest.current.value);
    const editor = new EditorView(host.current!, {
      state: EditorState.create({
        doc, selection: TextSelection.atEnd(doc),
        plugins: [history(), keymap({"Mod-z":undo,"Mod-Shift-z":redo,"Mod-y":redo})],
      }),
      attributes: {role:"textbox","aria-label":"向 AI 提问","aria-multiline":"true",spellcheck:"false"},
      editable: () => !latest.current.disabled,
      nodeViews: {
        mention(node) {
          const label = node.attrs.label;
          const { name, icon } = targetInfo(label);
          const dom = document.createElement("span");
          dom.className = "ai-mention";
          dom.title = label;
          dom.setAttribute("aria-label", label);
          const text = document.createElement("span");
          text.textContent = name;
          dom.append(icons.current!.querySelector('[data-icon="'+icon+'"]')!.cloneNode(true), text);
          return {dom};
        },
      },
      clipboardTextSerializer: slice => slice.content.textBetween(0, slice.content.size, "\n"),
      handlePaste(editor, event) {
        const text = event.clipboardData?.getData("text/plain");
        if (text) {
          const {from,to} = editor.state.selection;
          const content = documentFor(text).firstChild!.content;
          editor.dispatch(editor.state.tr.replaceWith(from,to,content).scrollIntoView());
        }
        return true;
      },
      handleKeyDown(editor,event) {
        if (event.isComposing || event.keyCode === 229 || editor.composing) return false;
        const {selection,tr} = editor.state;
        const pos = selection.from;
        if (event.key === "Enter" && event.shiftKey) {
          editor.dispatch(tr.insertText("\n").scrollIntoView());
          return true;
        }
        if (event.key === "Backspace" && selection.empty) {
          const prev = selection.$from.nodeBefore;
          const space = prev?.text === " " ? 1 : 0;
          if (tr.doc.resolve(pos-space).nodeBefore?.type === schema.nodes.mention) {
            editor.dispatch(tr.delete(pos-space-1,pos).scrollIntoView());
            return true;
          }
        }
        return false;
      },
      dispatchTransaction(tr) {
        const next = editor.state.apply(tr);
        editor.updateState(next);
        if (tr.docChanged) {
          const text = plain(next.doc);
          if (text !== latest.current.value) {
            const caret = hasMention(text) ? 0 : next.doc.textBetween(0, next.selection.from, "\n").length;
            latest.current.onChange(text, caret);
          }
        }
      },
    });
    view.current = editor;
    if (latest.current.focusOnMount) editor.focus();
    return () => { editor.destroy(); view.current = null; };
  }, []);
  useLayoutEffect(() => {
    const editor = view.current!;
    if (editor.editable === props.disabled) editor.setProps({editable:()=>!latest.current.disabled});
    if (plain(editor.state.doc) !== props.value) {
      const doc = documentFor(props.value);
      const tr = editor.state.tr.replaceWith(0,editor.state.doc.content.size,doc.content);
      editor.dispatch(tr.setSelection(TextSelection.atEnd(tr.doc)).scrollIntoView());
      editor.focus();
    }
  },[props.value,props.disabled]);
  return <>
    <div hidden ref={icons}>{(["server","terminalTool","database"] as const).map(icon=>
      <Icon key={icon} name={icon} width="14" height="14"/>)}</div>
    <div ref={host} className="ai-chat__input ai-mention-editor" style={{height:props.rows*1.5+"em"}}
      onCompositionStart={()=>props.onComposing(true)} onCompositionEnd={()=>props.onComposing(false)}
      onBlur={()=>props.onComposing(false)} onKeyDown={props.onKeyDown}/>
  </>;
}

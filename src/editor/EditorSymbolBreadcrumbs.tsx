import { useEffect, useState } from "react";
import type * as Monaco from "monaco-editor";
import { Icon } from "../ui/Icon";
import { Fragment } from "react";
import { EditorActionMenu, type EditorMenuItem } from "./EditorActionMenu";
import { editorSymbolChain, requestEditorSymbols, type EditorSymbol } from "./documentSymbols";
export function EditorSymbolBreadcrumbs({ monaco, model, view, enabled, onSelect }: {
  monaco: typeof Monaco; model: Monaco.editor.ITextModel; view?: Monaco.editor.IStandaloneCodeEditor; enabled: boolean; onSelect(line: number, column: number): void;
}) {
  const [symbols, setSymbols] = useState<EditorSymbol[]>([]);
  const [position, setPosition] = useState<Monaco.IPosition>({ lineNumber: 1, column: 1 });
  useEffect(() => {
    if (!enabled || !symbols.length || view?.getModel() !== model) return;
    setPosition(view.getPosition() ?? { lineNumber: 1, column: 1 });
    const listener = view.onDidChangeCursorPosition(event => setPosition(event.position));
    return () => listener.dispose();
  }, [view, model, enabled, symbols]);
  useEffect(() => {
    let alive = true; let generation = 0; let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      const request = ++generation; if (timer) clearTimeout(timer); setSymbols([]);
      if (enabled) {
        const load = async (isRetry: boolean) => {
          // A cold language worker may take longer than the first request budget.
          const items = await requestEditorSymbols(monaco, model, isRetry ? 3000 : 1000);
          if (!alive || generation !== request) return;
          setSymbols(items);
          if (!items.length && !isRetry && model.getLanguageId() !== "plaintext") timer = setTimeout(() => void load(true), 600);
        };
        timer = setTimeout(() => void load(false), 300);
      }
    };
    const content = model.onDidChangeContent(schedule); const language = model.onDidChangeLanguage(schedule); schedule();
    return () => { alive = false; ++generation; if (timer) clearTimeout(timer); content.dispose(); language.dispose(); };
  }, [monaco, model, enabled]);
  const chain = editorSymbolChain(symbols, position.lineNumber, position.column);
  const entries = (items: EditorSymbol[]): EditorMenuItem[] => items.map((symbol, index) => ({ id: String(index), label: symbol.name, run: () => onSelect(symbol.selection.startLineNumber, symbol.selection.startColumn) }));
  if (!enabled || !chain.length) return null;
  return <span className="editor-symbol-breadcrumbs" aria-label="符号面包屑">
    {chain.map((symbol, index) => <Fragment key={`${index}:${symbol.name}`}>{index ? <Icon name="chevron-right" width="12" height="12" /> : null}<EditorActionMenu label={symbol.name} items={() => entries(index ? chain[index - 1].children : symbols)} /></Fragment>)}
  </span>;
}

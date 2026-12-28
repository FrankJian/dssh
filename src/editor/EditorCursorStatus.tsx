import { useCallback, useSyncExternalStore } from "react";
import type { editor } from "monaco-editor";
import { Button } from "../ui/Button";

export function EditorCursorStatus({ view, model, onClick }: {
  view?: editor.IStandaloneCodeEditor;
  model?: editor.ITextModel;
  onClick: () => void;
}) {
  const subscribe = useCallback((notify: () => void) => {
    const listener = view?.onDidChangeCursorSelection(notify);
    return () => listener?.dispose();
  }, [view]);
  const label = useSyncExternalStore(subscribe, () => {
    if (!model || view?.getModel() !== model) return "转到行";
    const selections = view.getSelections();
    if (!selections?.length) return "转到行";
    const { positionLineNumber, positionColumn } = selections[0];
    const length = selections.reduce((total, range) => total + (range.isEmpty() ? 0 : model.getValueLengthInRange(range)), 0);
    return `行 ${positionLineNumber}，列 ${positionColumn}`
      + (selections.length > 1 ? ` · ${selections.length} 个光标` : "")
      + (length ? ` · 已选 ${length}` : "");
  });
  return <Button variant="ghost" disabled={!model} onClick={onClick}>{label}</Button>;
}

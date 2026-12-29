import { WorkspaceLoading } from "../ui/WorkspaceLoading";
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { editor } from "monaco-editor";
import type { OnMount } from "@monaco-editor/react";
import { DocumentRegistry } from "./documentRegistry";
import { loadMonacoReact } from "./monacoReact";
import { loadMonaco, refreshMonacoTheme } from "../sftp/monacoLoader";
import { Button } from "../ui/Button";

export type MonacoDocuments = DocumentRegistry<editor.ITextModel, editor.ICodeEditorViewState>;

// The enclosing loader handles retry before these components are rendered.
const Editor = lazy(async () => ({ default: (await loadMonacoReact()).Editor }));
const DiffEditor = lazy(async () => ({ default: (await loadMonacoReact()).DiffEditor }));
// Chinese punctuation is ordinary document text; keep other Unicode warnings.
const unicodeHighlight = { allowedLocales: { _os: true, _vscode: true, "zh-hans": true, "zh-hant": true } } as const;

function useMonacoReady() {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ ready: boolean; theme?: string; failed?: boolean }>({ ready: false });
  useEffect(() => {
    let active = true;
    let observer: MutationObserver | undefined;
    setState({ ready: false });
    void loadMonacoReact().then(async () => {
      const monaco = await loadMonaco();
      if (!active) return;
      const update = () => setState({ ready: true, theme: refreshMonacoTheme(monaco) });
      update();
      observer = new MutationObserver(update);
      observer.observe(document.documentElement, {
        attributes: true, attributeFilter: ["data-theme", "style", "class"],
      });
    }).catch(() => { if (active) setState({ ready: false, failed: true }); });
    return () => { active = false; observer?.disconnect(); };
  }, [attempt]);
  return { ...state, retry: () => setAttempt((value) => value + 1) };
}

function LoadMessage({ failed, retry }: { failed?: boolean; retry: () => void }) {
  if (!failed) return <WorkspaceLoading name="编辑器" />;
  return <div role="alert" className="remote-file-editor__message">
    编辑器加载失败。<Button onClick={retry}>重试</Button>
  </div>;
}

interface DocumentViewProps {
  registry: MonacoDocuments;
  documentId: string;
  viewId: string;
  language: string;
  options?: editor.IStandaloneEditorConstructionOptions;
  onSave: () => void;
  saveShortcut?: boolean;
  onMount?: OnMount;
}

/** One mounted view. Its owner keeps the registry alive when navigating away. */
export function MonacoDocumentView(props: DocumentViewProps) {
  // A new view component for each document keeps cleanup bound to the right model.
  return <DocumentView key={`${props.viewId}:${props.documentId}`} {...props} />;
}

function DocumentView({ registry, documentId, viewId, language, options, onSave, onMount, saveShortcut = true }: DocumentViewProps) {
  useSyncExternalStore(registry.subscribe, registry.getSnapshot);
  const document = registry.get(documentId);
  const loaded = useMonacoReady();
  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null);
  const saveRef = useRef(onSave);
  saveRef.current = onSave;

  // Capture the final selection and scroll before the wrapper disposes Monaco.
  // Serializing all contributions on every scroll event is unnecessary.
  useLayoutEffect(() => {
    if (!registry.get(documentId)) return;
    registry.retainView(documentId, viewId);
    return () => {
      const instance = editorRef.current;
      if (instance && registry.get(documentId) && instance.getModel()) {
        registry.saveViewState(documentId, viewId, instance.saveViewState());
      }
      registry.releaseView(documentId, viewId);
      editorRef.current = null;
    };
  }, [registry, documentId, viewId]);

  const viewOptions = useMemo<editor.IStandaloneEditorConstructionOptions>(() => ({
    automaticLayout: true, unicodeHighlight, accessibilitySupport: "on", scrollBeyondLastLine: false,
    ...options, ...(document?.largeFile ? { minimap: { enabled: false }, folding: false,
      bracketPairColorization: { enabled: false }, occurrencesHighlight: "off" as const,
      selectionHighlight: false, codeLens: false, colorDecorators: false,
      quickSuggestions: false, suggestOnTriggerCharacters: false, wordBasedSuggestions: "off" as const,
      renderValidationDecorations: "off" as const, links: false } : {}),
    readOnly: document?.readOnly || options?.readOnly,
  }), [options, document?.largeFile, document?.readOnly]);
  if (!document) return null;
  if (!loaded.ready) return <LoadMessage failed={loaded.failed} retry={loaded.retry} />;
  return <Suspense fallback={<LoadMessage retry={loaded.retry} />}>
    <Editor
      loading={<WorkspaceLoading name="编辑器" />}
      path={document.uri}
      language={document.largeFile ? "plaintext" : language}
      keepCurrentModel
      saveViewState={false}
      theme={loaded.theme}
      options={viewOptions}
      onMount={(instance, monaco) => {
        editorRef.current = instance;
        // The React wrapper reuses registry-owned models without applying its
        // initial language prop; its update effect only handles later changes.
        monaco.editor.setModelLanguage(document.model, document.largeFile ? "plaintext" : language);
        const state = registry.retainView(documentId, viewId);
        if (state) instance.restoreViewState(state);
        if (saveShortcut) instance.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => saveRef.current());
        onMount?.(instance, monaco);
      }}
    />
  </Suspense>;
}

export function MonacoComparisonView({ original, modified, language, inline = false, onMount }: {
  original: string; modified: string; language: string; inline?: boolean;
  onMount?: (instance: editor.IStandaloneDiffEditor) => void;
}) {
  const loaded = useMonacoReady();
  const instanceRef = useRef<editor.IStandaloneDiffEditor | null>(null);
  const modelsRef = useRef<editor.IDiffEditorModel | null>(null);
  useEffect(() => () => {
    // The wrapper disposes models before detaching them. Own these temporary
    // models so Monaco 0.56 never observes a disposed model still attached to a diff.
    instanceRef.current?.setModel(null);
    const models = modelsRef.current;
    // Monaco 0.56 releases the previous diff view model (and cancels its
    // worker request) in a timer after setModel. Keep the text alive until
    // that cancellation runs, even when the user immediately opens another diff.
    if (models) window.setTimeout(() => {
      models.original.dispose();
      models.modified.dispose();
    }, 0);
    instanceRef.current = null; modelsRef.current = null;
  }, []);
  if (!loaded.ready) return <LoadMessage failed={loaded.failed} retry={loaded.retry} />;
  return <Suspense fallback={<LoadMessage retry={loaded.retry} />}>
    <DiffEditor loading={<WorkspaceLoading name="编辑器" />} original={original} modified={modified} language={language} theme={loaded.theme}
      keepCurrentOriginalModel keepCurrentModifiedModel
      options={{ automaticLayout: true, unicodeHighlight, readOnly: true, originalEditable: false,
        renderSideBySide: !inline, accessibilitySupport: "on" }}
      onMount={(instance) => { instanceRef.current = instance; modelsRef.current = instance.getModel(); onMount?.(instance); }} />
  </Suspense>;
}

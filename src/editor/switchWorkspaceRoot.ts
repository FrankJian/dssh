import type { EditorWorkspace } from "../models/editor.ts";
import type { ClosePlan } from "./editorActions.ts";

interface RootSwitchHandle {
  prepareClose(): Promise<ClosePlan | null>;
  validClose(plan: ClosePlan): boolean;
  validFrozenClose(plan: ClosePlan): boolean;
  freeze(): void;
  thaw(): void;
}

/** Validate the new directory before asking to leave the current workspace. */
export async function switchWorkspaceRoot(options: {
  handle: RootSwitchHandle;
  allowed(): boolean;
  open(): Promise<EditorWorkspace>;
  replace(workspace: EditorWorkspace): boolean;
  release(id: string): Promise<void>;
}): Promise<boolean> {
  if (!options.allowed()) return false;
  const workspace = await options.open();
  let adopted = false;
  let frozen = false;
  try {
    if (!options.allowed()) return false;
    const plan = await options.handle.prepareClose();
    if (!plan || !options.allowed() || !options.handle.validClose(plan)) return false;
    options.handle.freeze(); frozen = true;
    if (!options.allowed() || !options.handle.validFrozenClose(plan)) return false;
    adopted = options.replace(workspace);
    return adopted;
  } finally {
    if (!adopted) {
      if (frozen) options.handle.thaw();
      await options.release(workspace.id);
    }
  }
}

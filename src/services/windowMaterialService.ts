import type { WindowMaterialRequest, WindowMaterialSupport } from "../theme/glassPreferences";
import { invokeCommand } from "./tauri";

export function windowMaterialSupport() {
  return invokeCommand<WindowMaterialSupport>("window_material_support");
}

// Serial across effect cleanup/remount as well as rapid settings changes.
let queue: Promise<unknown> = Promise.resolve();
export function applyWindowMaterial(material: WindowMaterialRequest): Promise<WindowMaterialSupport> {
  const result = queue.then(() => invokeCommand<WindowMaterialSupport>("apply_window_material", { material }));
  queue = result.catch(() => {});
  return result;
}

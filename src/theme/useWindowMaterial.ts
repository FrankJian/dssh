import { useLayoutEffect, useSyncExternalStore } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { applyWindowMaterial } from "../services/windowMaterialService";
import {
  appearanceGlassIntensityKey, appearanceGlassModeKey, createMaterialController,
  parseGlassPreferences, type GlassPreferences, type WindowMaterialSupport,
} from "./glassPreferences";

function readPreferences() {
  try { return parseGlassPreferences(localStorage.getItem(appearanceGlassModeKey), localStorage.getItem(appearanceGlassIntensityKey)); }
  catch { return parseGlassPreferences(null, null); }
}
let state: GlassPreferences & { support: WindowMaterialSupport | null; error: string | null; ready: boolean; retry: number } = {
  ...readPreferences(), support: null, error: null, ready: false, retry: 0,
};
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
function update(change: Partial<typeof state>) { state = { ...state, ...change }; for (const listener of listeners) listener(); }
const snapshot = () => state;

export function setGlassPreferences(change: Partial<GlassPreferences>) {
  const next = { mode: change.mode ?? state.mode, intensity: change.intensity ?? state.intensity };
  try {
    // Write only the changed key; simultaneous windows cannot overwrite the other preference.
    if (change.mode !== undefined) localStorage.setItem(appearanceGlassModeKey, next.mode);
    if (change.intensity !== undefined) localStorage.setItem(appearanceGlassIntensityKey, next.intensity);
    update({ ...next, error: null });
  } catch { update({ error: "保存玻璃外观失败，请检查本机存储权限。" }); }
}
export function useGlassPreferences() { return useSyncExternalStore(subscribe, snapshot); }
export function retryWindowMaterial() { update({ retry: state.retry + 1, error: null }); }

/** Mount once at the app root, including independent workbenches and browser chrome. */
export function useWindowMaterial() {
  useLayoutEffect(() => {
    const root = document.documentElement;
    const reduced = matchMedia("(prefers-reduced-transparency: reduce)");
    const contrast = matchMedia("(forced-colors: active)");
    let disposed = false;
    const controller = createMaterialController(applyWindowMaterial, (enabled, support, error) => {
      if (support && (reduced.matches || contrast.matches)) support = { ...support, windowMode: false, reducedTransparency: true, reason: "系统已启用减少透明度或高对比度。" };
      root.dataset.windowMaterial = enabled ? "window" : "off";
      root.dataset.reducedTransparency = String(reduced.matches || contrast.matches || !!support?.reducedTransparency);
      update({ support, error, ready: true });
    });
    const apply = () => {
      // Never expose the desktop before native material has successfully applied.
      root.dataset.windowMaterial = "off";
      root.dataset.windowMaterialIntensity = state.intensity;
      const reducedTransparency = reduced.matches || contrast.matches;
      root.dataset.reducedTransparency = String(reducedTransparency || !!state.support?.reducedTransparency);
      if (!isTauri()) {
        update({ ready: true, support: { windowMode: false, kind: "none", reducedTransparency, reason: "原生玻璃仅在桌面应用中可用。" } });
        return;
      }
      controller.request({ enabled: state.mode === "window", dark: root.dataset.theme !== "light", reducedTransparency });
    };
    // Only preference changes trigger this subscriber; status publication does not recurse.
    let previous = `${state.mode}/${state.retry}`;
    const unsubscribe = subscribe(() => {
      root.dataset.windowMaterialIntensity = state.intensity;
      const next = `${state.mode}/${state.retry}`;
      if (next !== previous) { previous = next; apply(); }
    });
    const sync = (event: StorageEvent) => {
      if (event.key === null || event.key === appearanceGlassModeKey || event.key === appearanceGlassIntensityKey) update(readPreferences());
    };
    const observer = new MutationObserver(apply);
    observer.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
    let geometryRevision = 0;
    const nativeWindow = isTauri() ? getCurrentWindow() : null;
    const syncGeometry = async () => {
      const revision = ++geometryRevision;
      try {
        const [maximized, fullscreen] = await Promise.all([nativeWindow!.isMaximized(), nativeWindow!.isFullscreen()]);
        if (!disposed && revision === geometryRevision) root.dataset.windowExpanded = String(maximized || fullscreen);
      } catch { /* The window may close while the native query is pending. */ }
    };
    const unlisten = nativeWindow?.onResized(() => { void syncGeometry(); });
    if (nativeWindow) void syncGeometry();
    reduced.addEventListener("change", apply);
    contrast.addEventListener("change", apply);
    window.addEventListener("storage", sync);
    window.addEventListener("focus", apply);
    apply();
    return () => {
      disposed = true;
      controller.dispose(); unsubscribe(); observer.disconnect();
      reduced.removeEventListener("change", apply); contrast.removeEventListener("change", apply);
      window.removeEventListener("storage", sync); window.removeEventListener("focus", apply);
      void unlisten?.then(stop => stop()).catch(() => {});
    };
  }, []);
}

export type GlassMode = "off" | "window";
export type GlassIntensity = "low" | "medium" | "high";
export interface GlassPreferences { mode: GlassMode; intensity: GlassIntensity }
export const appearanceGlassModeKey = "dssh.appearance.glassMode";
export const appearanceGlassIntensityKey = "dssh.appearance.glassIntensity";
export const GLASS_DEFAULTS: GlassPreferences = { mode: "off", intensity: "medium" };
export function parseGlassPreferences(mode: string | null, intensity: string | null): GlassPreferences {
  return { mode: mode === "window" ? "window" : "off", intensity: intensity === "low" || intensity === "high" ? intensity : "medium" };
}

export interface WindowMaterialSupport {
  windowMode: boolean;
  kind: "liquidGlass" | "vibrancy" | "mica" | "none";
  reducedTransparency: boolean;
  reason: string | null;
}
export interface WindowMaterialRequest { enabled: boolean; dark: boolean; reducedTransparency: boolean }

/** Coalesce pending choices; a slow native reply must never restore an old choice. */
export function createMaterialController(
  apply: (request: WindowMaterialRequest) => Promise<WindowMaterialSupport>,
  publish: (enabled: boolean, support: WindowMaterialSupport | null, error: string | null) => void,
) {
  let revision = 0;
  let pending: WindowMaterialRequest | null = null;
  let running = false;
  let disposed = false;
  async function drain() {
    if (running) return;
    running = true;
    while (pending && !disposed) {
      const request = pending;
      const current = revision;
      pending = null;
      try {
        const support = await apply(request);
        if (!disposed && current === revision) publish(request.enabled && !request.reducedTransparency && support.windowMode, support, null);
      } catch {
        // Keep HTML opaque immediately and clear any partially applied system effect.
        if (!disposed && current === revision) publish(false, null, "无法应用原生玻璃，已恢复实色外观，请重试。");
        try { await apply({ ...request, enabled: false }); } catch { /* Opaque HTML remains the fallback. */ }
      }
    }
    running = false;
  }
  return {
    request(request: WindowMaterialRequest) { revision++; pending = request; void drain(); },
    dispose() { disposed = true; pending = null; revision++; },
  };
}

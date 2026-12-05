import { SegmentedControl } from "../ui/SegmentedControl";
import { retryWindowMaterial, setGlassPreferences, useGlassPreferences } from "../theme/useWindowMaterial";
import { Button } from "../ui/Button";
import type { GlassIntensity, GlassMode } from "../theme/glassPreferences";

export function WindowMaterialSettings() {
  const state = useGlassPreferences();
  const unavailable = !state.ready || !state.support?.windowMode;
  return <section className="window-material-settings" aria-label="液态玻璃">
    <div className="settings-section__head"><h3>液态玻璃</h3></div>
    <div className="window-material-settings__row">
      <span className="settings-field__label">原生玻璃</span>
      <SegmentedControl<GlassMode> label="原生玻璃" value={state.mode} onChange={mode => setGlassPreferences({ mode })}
        options={[{ value: "off", label: "关闭" }, { value: "window", label: "开启", disabled: unavailable }]} />
    </div>
    {state.mode === "window" && !unavailable && <div className="window-material-settings__row">
      <span className="settings-field__label">玻璃强度</span>
      <SegmentedControl<GlassIntensity> label="玻璃强度" value={state.intensity} onChange={intensity => setGlassPreferences({ intensity })}
        options={[{ value: "low", label: "轻柔" }, { value: "medium", label: "适中" }, { value: "high", label: "通透" }]} />
    </div>}
    {state.error ? <div className="window-material-settings__row"><p role="alert" className="window-material-settings__error">{state.error}</p><Button variant="ghost" onClick={retryWindowMaterial}>重试</Button></div>
      : state.ready && state.support?.reason ? <p role="status" className="window-material-settings__status">{state.support.reason}</p> : null}
  </section>;
}

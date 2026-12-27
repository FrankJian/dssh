import { useCallback, useEffect, useState } from "react";
import {
  clampBgOpacity, clampTerminalBgGlassBlur, parseBoolean,
  terminalBgImageKey, terminalBgOpacityKey, terminalBgGlassEnabledKey, terminalBgGlassBlurKey,
  TERMINAL_BG_OPACITY_DEFAULT, TERMINAL_BG_GLASS_ENABLED_DEFAULT, TERMINAL_BG_GLASS_BLUR_DEFAULT,
} from "./settings";

const changedEvent = "dssh:terminal-background-changed";
const keys = [terminalBgImageKey, terminalBgOpacityKey, terminalBgGlassEnabledKey, terminalBgGlassBlurKey];

function readBackground() {
  return {
    terminalBgImage: localStorage.getItem(terminalBgImageKey) ?? "",
    terminalBgOpacity: clampBgOpacity(Number.parseInt(localStorage.getItem(terminalBgOpacityKey) ?? String(TERMINAL_BG_OPACITY_DEFAULT), 10)),
    terminalBgGlassEnabled: parseBoolean(localStorage.getItem(terminalBgGlassEnabledKey), TERMINAL_BG_GLASS_ENABLED_DEFAULT),
    terminalBgGlassBlur: clampTerminalBgGlassBlur(Number.parseInt(localStorage.getItem(terminalBgGlassBlurKey) ?? String(TERMINAL_BG_GLASS_BLUR_DEFAULT), 10)),
  };
}

/** Keep legacy storage keys; external updates never write stale values back. */
export function useTerminalBackground() {
  const [background, setBackground] = useState(readBackground);
  const [terminalBackgroundError, setTerminalBackgroundError] = useState<string | null>(null);
  useEffect(() => {
    const sync = () => setBackground(readBackground());
    const storage = (event: StorageEvent) => {
      if (event.storageArea === localStorage && (event.key === null || keys.includes(event.key))) sync();
    };
    window.addEventListener("storage", storage);
    window.addEventListener(changedEvent, sync);
    sync();
    return () => {
      window.removeEventListener("storage", storage);
      window.removeEventListener(changedEvent, sync);
    };
  }, []);
  const save = useCallback((key: string, value: string | number | boolean) => {
    try {
      localStorage.setItem(key, String(value));
      setTerminalBackgroundError(null);
      window.dispatchEvent(new Event(changedEvent));
    } catch {
      setTerminalBackgroundError("无法保存背景设置，当前设置已保留。请重试。");
    }
  }, []);
  const setTerminalBgImage = useCallback((value: string) => save(terminalBgImageKey, value), [save]);
  const setTerminalBgOpacity = useCallback((value: number) => save(terminalBgOpacityKey, clampBgOpacity(value)), [save]);
  const setTerminalBgGlassEnabled = useCallback((value: boolean) => save(terminalBgGlassEnabledKey, value), [save]);
  const setTerminalBgGlassBlur = useCallback((value: number) => save(terminalBgGlassBlurKey, clampTerminalBgGlassBlur(value)), [save]);
  return { ...background, terminalBackgroundError, setTerminalBgImage, setTerminalBgOpacity, setTerminalBgGlassEnabled, setTerminalBgGlassBlur };
}

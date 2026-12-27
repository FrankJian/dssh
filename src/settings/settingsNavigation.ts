import { SETTINGS_CATEGORIES, type SettingsCategory } from "./settingsCategories";

export const settingsNavigationKey = "dssh.settings.navigation.v1";
export const appearanceSections = [
  { value: "app", label: "应用" }, { value: "colors", label: "终端配色" },
  { value: "background", label: "终端背景" }, { value: "workspace", label: "工作区" },
] as const;
export type AppearanceSection = typeof appearanceSections[number]["value"];
export type TerminalSection = "display" | "interaction" | "background";
export interface SettingsNavigation {
  category: SettingsCategory;
  appearance: AppearanceSection;
  terminal: TerminalSection;
}

export function readSettingsNavigation(): SettingsNavigation {
  const fallback: SettingsNavigation = { category: "appearance", appearance: "app", terminal: "display" };
  try {
    const value = JSON.parse(localStorage.getItem(settingsNavigationKey) ?? "null");
    if (!value || typeof value !== "object") return fallback;
    return {
      category: SETTINGS_CATEGORIES.some((item) => item.id === value.category) ? value.category : fallback.category,
      appearance: appearanceSections.some((item) => item.value === value.appearance) ? value.appearance : fallback.appearance,
      terminal: ["display", "interaction", "background"].includes(value.terminal) ? value.terminal : fallback.terminal,
    };
  } catch { return fallback; }
}

export function saveSettingsNavigation(value: SettingsNavigation) {
  try { localStorage.setItem(settingsNavigationKey, JSON.stringify(value)); }
  catch { /* Navigation remains usable when optional history cannot be saved. */ }
}

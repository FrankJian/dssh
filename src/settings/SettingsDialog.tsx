import type {AppPalettePresetId} from '../theme/appPalettePresets';
import { AgentAttentionSettings } from "./AgentAttentionSettings";
import { SETTINGS_CATEGORIES, type SettingsCategory } from "./settingsCategories";
export { SETTINGS_CATEGORIES } from "./settingsCategories";
export type { SettingsCategory } from "./settingsCategories";
import { SegmentedControl } from "../ui/SegmentedControl";
import { useDialogFocus } from "../ui/useDialogFocus";
import { NavigationIconSettings } from "./NavigationIconSettings";
import { SettingsSwitch } from "../ui/SettingsSwitch";
import { BrowserLinkSettings } from "./BrowserLinkSettings";
import { WorkspaceTabSettings } from "./WorkspaceTabSettings";
import { open, save } from "@tauri-apps/plugin-dialog";
import { type PointerEvent as ReactPointerEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AiSettingsSection } from "../ai/AiSettingsSection";
import type { AssistantDockControls } from "../app/useAssistantDock";
import type { AiConfig } from "../ai/useAiConfig";
import { AboutSection } from "./AboutSection";
import { ConfigPasswordDialog } from "./ConfigPasswordDialog";
import { ShortcutSettingsSection } from "./ShortcutSettingsSection";
import type { EditorSettings } from "./useEditorSettings";
import { TerminalColorSettings } from "./TerminalColorSettings";
import { AppearancePreview } from "./AppearancePreview";
import { useTerminalTheme } from "./useTerminalTheme";
import { getActiveTerminalColors } from "./terminalThemeStore";
import type { TerminalColors } from "../terminal/themes/types";
import { appearanceSections, readSettingsNavigation, saveSettingsNavigation, type AppearanceSection, type TerminalSection } from "./settingsNavigation";
import { AppPaletteSettings } from "./AppPaletteSettings";
import { TerminalCursorSettings } from "./TerminalCursorSettings";
import { TerminalSuperKeySettings } from "./TerminalSuperKeySettings";
import { TerminalScrollbackSettings } from "./TerminalScrollbackSettings";
import { WindowMaterialSettings } from "./WindowMaterialSettings";
import {
  clampCommandHistoryLimit,
  clearCommandHistory,
  commandHistoryChangedEvent,
  getCommandHistoryCount,
  COMMAND_HISTORY_DEFAULT_LIMIT,
  COMMAND_HISTORY_MAX_LIMIT,
  COMMAND_HISTORY_MIN_LIMIT,
} from "../terminal/commandCompletion";
import { AppLockSettings } from "./AppLockSettings";
import type { AppLockStatus, UpdateAppLockSettingsRequest } from "../services/appLockService";
import {
  exportProfilesEncrypted,
  exportProfilesYaml,
  importProfilesEncrypted,
  importProfilesYaml,
  readTextFile,
  writeTextFile,
} from "../services/configService";
import { listSystemFontFamilies } from "../services/appService";
import type { ThemeMode } from "../theme/useTheme";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { SelectMenu } from "../ui/SelectMenu";
import { ErrorDetails } from "../ui/ErrorDetails";
import type { NavigationIconId } from "../app/ActivityBar";
import {
  FONT_FAMILY_OPTIONS,
  RECENT_CONNECTIONS_DEFAULT_LIMIT,
  RECENT_CONNECTIONS_MIN_LIMIT,
  RECENT_CONNECTIONS_MAX_LIMIT,
  FONT_SIZE_DEFAULT,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  EDITOR_TAB_SIZE_MAX,
  EDITOR_TAB_SIZE_MIN,
  RIGHT_CLICK_OPTIONS,
  S3_TRANSFER_CONCURRENCY_MAX,
  S3_TRANSFER_CONCURRENCY_MIN,
  TERMINAL_BG_GLASS_BLUR_MAX,
  TERMINAL_BG_GLASS_BLUR_MIN,
  TERMINAL_BG_OPACITY_MAX,
  TERMINAL_BG_OPACITY_MIN,
  TERMINAL_LETTER_SPACING_DEFAULT,
  TERMINAL_LETTER_SPACING_MAX,
  TERMINAL_LETTER_SPACING_MIN,
  TERMINAL_LINE_HEIGHT_DEFAULT,
  TERMINAL_LINE_HEIGHT_MAX,
  TERMINAL_LINE_HEIGHT_MIN,
  TERMINAL_WORKSPACE_INSET_MAX,
  TERMINAL_WORKSPACE_INSET_MIN,
  type EditorRenderWhitespace,
  type FontFamilyOption,
  type RightClickAction,
  systemFontFamilyValue,
} from "./settings";

interface SettingsDialogProps {
  recentConnectionsLimit: number;
  onRecentConnectionsLimitChange: (value: number) => void;
  commandCompletion: boolean;
  onCommandCompletionChange: (value: boolean) => void;
  commandHistoryLimit: number;
  onCommandHistoryLimitChange: (value: number) => void;
  aiConfig: AiConfig;
  assistantDock?: AssistantDockControls;
  appLockStatus: AppLockStatus | null;
  onAppLockSettingsChange: (request: UpdateAppLockSettingsRequest) => Promise<void>;
  initialCategory?: SettingsCategory;
  themeMode: ThemeMode;
  onThemeChange: (mode: ThemeMode) => void;
  appPalettePreset: AppPalettePresetId | null;
  onAppPalettePresetChange:(preset:AppPalettePresetId|null)=>void;
  appPaletteColor: string | null;
  onAppPaletteColorChange: (color: string | null) => void;
  navigationIcons: readonly NavigationIconId[];
  onNavigationIconsChange: (icons: NavigationIconId[]) => void;
  editorSettings: EditorSettings;
  fontSize: number;
  onFontSizeChange: (size: number) => void;
  onResetFontSize: () => void;
  fontFamily: string;
  onFontFamilyChange: (value: string) => void;
  lineHeight: number;
  onLineHeightChange: (value: number) => void;
  onLineHeightStep: (direction: 1 | -1) => void;
  onResetLineHeight: () => void;
  letterSpacing: number;
  onLetterSpacingChange: (value: number) => void;
  onResetLetterSpacing: () => void;
  copyOnSelect: boolean;
  commandNotifications: boolean;
  onCommandNotificationsChange: (value: boolean) => void;
  onCopyOnSelectChange: (value: boolean) => void;
  rightClick: RightClickAction;
  onRightClickChange: (value: RightClickAction) => void;
  gpuAcceleration: boolean;
  onGpuAccelerationChange: (value: boolean) => void;
  terminalBgImage: string;
  terminalBgDataUrl?: string | null;
  terminalBackgroundError?: string | null;
  onTerminalBgImageChange: (value: string) => void;
  terminalBgOpacity: number;
  onTerminalBgOpacityChange: (value: number) => void;
  terminalBgGlassEnabled: boolean;
  onTerminalBgGlassEnabledChange: (value: boolean) => void;
  terminalBgGlassBlur: number;
  onTerminalBgGlassBlurChange: (value: number) => void;
  terminalWorkspaceRightInset: number;
  onTerminalWorkspaceRightInsetChange: (value: number) => void;
  terminalWorkspaceBottomInset: number;
  onTerminalWorkspaceBottomInsetChange: (value: number) => void;
  s3UploadConcurrency: number;
  onS3UploadConcurrencyChange: (value: number) => void;
  s3DownloadConcurrency: number;
  onS3DownloadConcurrencyChange: (value: number) => void;
  onProfilesImported: () => void | Promise<void>;
  onClose: () => void;
}

const ENCRYPTED_PREFIX = "DSSH-ENCRYPTED-1:";
const EXPORT_FILTERS = [{ extensions: ["dsshenc"], name: "加密配置" }];
const IMPORT_FILTERS = [
  { extensions: ["dsshenc", "yaml", "yml", "txt"], name: "配置文件" },
];

const themeOptions: Array<{
  mode: ThemeMode;
  label: string;
  icon: "system" | "sun" | "moon";
}> = [
  { icon: "system", label: "跟随系统", mode: "system" },
  { icon: "sun", label: "浅色", mode: "light" },
  { icon: "moon", label: "深色", mode: "dark" },
];

function buildFontOptions(systemFamilies: readonly string[], currentValues: readonly string[]): FontFamilyOption[] {
  const options = [...FONT_FAMILY_OPTIONS];
  const values = new Set(options.map((option) => option.value));

  for (const family of systemFamilies) {
    const value = systemFontFamilyValue(family);
    if (values.has(value)) {
      continue;
    }
    values.add(value);
    options.push({ id: `system:${family}`, label: family, value });
  }

  // Keep a saved custom font selectable while the system-font request is still
  // loading, or if it was removed from the operating system after being saved.
  for (const value of currentValues) {
    if (values.has(value)) {
      continue;
    }
    values.add(value);
    options.push({ id: `current:${value}`, label: `${value}（当前）`, value });
  }

  return options;
}

export function SettingsDialog({
  recentConnectionsLimit,
  onRecentConnectionsLimitChange,
  commandCompletion,
  onCommandCompletionChange,
  commandHistoryLimit,
  onCommandHistoryLimitChange,
  aiConfig,
  assistantDock,
  appLockStatus,
  copyOnSelect,
  commandNotifications,
  onCommandNotificationsChange,
  editorSettings,
  fontFamily,
  fontSize,
  lineHeight,
  letterSpacing,
  gpuAcceleration,
  initialCategory,
  onClose,
  onCopyOnSelectChange,
  onAppLockSettingsChange,
  onFontFamilyChange,
  onFontSizeChange,
  onLetterSpacingChange,
  onLineHeightStep,
  onResetLetterSpacing,
  onResetLineHeight,
  onGpuAccelerationChange,
  onS3DownloadConcurrencyChange,
  onS3UploadConcurrencyChange,
  onProfilesImported,
  onResetFontSize,
  onRightClickChange,
  onTerminalBgImageChange,
  onTerminalBgOpacityChange,
  onTerminalBgGlassEnabledChange,
  onTerminalBgGlassBlurChange,
  onTerminalWorkspaceRightInsetChange,
  onTerminalWorkspaceBottomInsetChange,
  onThemeChange,
  appPalettePreset,
  onAppPalettePresetChange,
  appPaletteColor,
  onAppPaletteColorChange,
  navigationIcons,
  onNavigationIconsChange,
  rightClick,
  s3DownloadConcurrency,
  s3UploadConcurrency,
  terminalBgImage,
  terminalBgDataUrl = null,
  terminalBackgroundError = null,
  terminalBgOpacity,
  terminalBgGlassEnabled,
  terminalBgGlassBlur,
  terminalWorkspaceRightInset,
  terminalWorkspaceBottomInset,
  themeMode,
}: SettingsDialogProps) {
  const terminalTheme = useTerminalTheme();
  const [previewColors, setPreviewColors] = useState<TerminalColors | null>(null);
  const s3NavigationEnabled = navigationIcons.includes("s3");
  const aiNavigationEnabled = navigationIcons.includes("assistant");
  const [rememberedNavigation] = useState(readSettingsNavigation);
  const requestedCategory = initialCategory ?? rememberedNavigation.category;
  const visibleCategories = SETTINGS_CATEGORIES.filter(
    (item) => (item.id !== "s3" || s3NavigationEnabled) && (item.id !== "ai" || aiNavigationEnabled),
  );
  const [category, setCategory] = useState<SettingsCategory>(
    () => (
      (requestedCategory === "s3" && !s3NavigationEnabled) ||
      (requestedCategory === "ai" && !aiNavigationEnabled)
        ? "appearance"
        : requestedCategory
    ),
  );
  const [appearanceSection, setAppearanceSection] = useState<AppearanceSection>(rememberedNavigation.appearance);
  const [terminalSection, setTerminalSection] = useState<TerminalSection>(rememberedNavigation.terminal);
  useEffect(() => {
    saveSettingsNavigation({ category, appearance: appearanceSection, terminal: terminalSection });
  }, [category, appearanceSection, terminalSection]);
  const currentCategoryLabel = SETTINGS_CATEGORIES.find((item) => item.id === category)?.label;
  const currentSectionLabel = category === "appearance"
    ? appearanceSections.find((item) => item.value === appearanceSection)?.label
    : category === "terminal" ? { display: "字体与光标", interaction: "输入与交互", background: "渲染与布局" }[terminalSection] : null;
  const [commandHistoryLimitDraft, setCommandHistoryLimitDraft] = useState(String(commandHistoryLimit));
  const [confirmClearCommandHistory, setConfirmClearCommandHistory] = useState(false);
  const [commandHistoryCleared, setCommandHistoryCleared] = useState(false);
  const [commandHistoryCount, setCommandHistoryCount] = useState(0);
  const showHistory = category === "terminal" && terminalSection === "interaction" && commandCompletion;
  useEffect(() => {
    if (!showHistory) return;
    const refresh = () => {
      const count = getCommandHistoryCount();
      setCommandHistoryCount(count);
      if (count > 0) setCommandHistoryCleared(false);
    };
    refresh();
    window.addEventListener(commandHistoryChangedEvent, refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener(commandHistoryChangedEvent, refresh);
      window.removeEventListener("storage", refresh);
    };
  }, [showHistory]);
  useEffect(() => setCommandHistoryLimitDraft(String(commandHistoryLimit)), [commandHistoryLimit]);
  const commitCommandHistoryLimit = () => {
    const next = commandHistoryLimitDraft.trim()
      ? clampCommandHistoryLimit(Number(commandHistoryLimitDraft))
      : commandHistoryLimit;
    setCommandHistoryLimitDraft(String(next));
    if (next !== commandHistoryLimit) onCommandHistoryLimitChange(next);
  };
  const [systemFontFamilies, setSystemFontFamilies] = useState<string[]>([]);
  const [yamlText, setYamlText] = useState("");
  const [configMessage, setConfigMessage] = useState<string | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [isPickingBackground, setIsPickingBackground] = useState(false);
  const [backgroundError, setBackgroundError] = useState(false);
  const [passwordMode, setPasswordMode] = useState<"export" | "import" | null>(null);
  const [pendingImportText, setPendingImportText] = useState<string | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [dialogBusy, setDialogBusy] = useState(false);
  const windowOffset = useRef({ x: 0, y: 0 });
  const [isDraggingWindow, setIsDraggingWindow] = useState(false);
  const windowRef = useDialogFocus();
  const navigationFocus = useRef<HTMLElement | null>(null);
  const windowDragCleanup = useRef<(() => void) | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const terminalDraftGuardRef = useRef<(proceed: () => void) => void>((proceed) => proceed());
  const requestClose = useCallback(() => {
    terminalDraftGuardRef.current(onClose);
  }, [onClose]);
  const fontOptions = useMemo(
    () => buildFontOptions(systemFontFamilies, [fontFamily, editorSettings.fontFamily]),
    [editorSettings.fontFamily, fontFamily, systemFontFamilies],
  );

  useLayoutEffect(() => {
    const element = windowRef.current;
    if (!element) return;
    const keepVisible = () => {
      windowDragCleanup.current?.();
      // Container queries swap the navigation controls. A hidden focused
      // button otherwise leaves focus on body, outside this modal.
      const nav = navigationFocus.current;
      if (nav && !nav.getClientRects().length &&
          (document.activeElement === document.body || nav.contains(document.activeElement))) {
        const target = nav.classList.contains("settings-nav")
          ? ".settings-nav-compact .select-menu__trigger"
          : '.settings-nav [aria-current="page"]';
        element.querySelector<HTMLElement>(target)?.focus();
      }
      const bounds = element.getBoundingClientRect();
      // The settings grid centers the untransformed window. Limit only the
      // drag offset, so responsive CSS continues to own its size and layout.
      const limitX = Math.max(0, (window.innerWidth - bounds.width) / 2 - 12);
      const limitY = Math.max(0, (window.innerHeight - bounds.height) / 2 - 12);
      const current = windowOffset.current;
      const x = Math.max(-limitX, Math.min(limitX, current.x));
      const y = Math.max(-limitY, Math.min(limitY, current.y));
      windowOffset.current = { x, y };
      element.style.transform = `translate(${x}px, ${y}px)`;
    };
    keepVisible();
    const observer = new ResizeObserver(keepVisible);
    observer.observe(element);
    window.addEventListener("resize", keepVisible);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", keepVisible);
      windowDragCleanup.current?.();
    };
  }, [windowRef]);

  useEffect(() => {
    contentRef.current?.scrollTo({ top: 0 });
    windowRef.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [category, windowRef]);

  const needsFonts = category === "editor" || (category === "terminal" && terminalSection === "display");
  const fontRequest = useRef<Promise<string[]> | null>(null);
  useEffect(() => {
    if (!needsFonts) return;
    let cancelled = false;
    fontRequest.current ??= listSystemFontFamilies();
    void fontRequest.current
      .then((families) => {
        if (!cancelled) {
          setSystemFontFamilies(families);
        }
      })
      .catch(() => {
        fontRequest.current = null;
        // The preset list remains available if the host cannot enumerate fonts.
      });
    return () => {
      cancelled = true;
    };
  }, [needsFonts]);

  useEffect(() => {
    if (
      (!s3NavigationEnabled && category === "s3") ||
      (!aiNavigationEnabled && category === "ai")
    ) {
      setCategory("appearance");
    }
  }, [aiNavigationEnabled, category, s3NavigationEnabled]);

  const loadYaml = useCallback(async () => {
    setConfigError(null);
    try {
      setYamlText(await exportProfilesYaml());
    } catch (error) {
      setConfigError(error instanceof Error ? error.message : "读取配置失败。");
    }
  }, []);

  useEffect(() => {
    if (category === "config") {
      setConfigMessage(null);
      void loadYaml();
    }
  }, [category, loadYaml]);

  async function pickBackgroundImage() {
    setBackgroundError(false);
    setIsPickingBackground(true);
    try {
      const selected = await open({
        directory: false,
        filters: [{ extensions: ["png", "jpg", "jpeg", "gif", "webp", "bmp"], name: "图片" }],
        multiple: false,
        title: "选择终端背景图片",
      });
      if (typeof selected === "string") onTerminalBgImageChange(selected);
    } catch {
      setBackgroundError(true);
    } finally {
      setIsPickingBackground(false);
    }
  }

  function handleExport() {
    setConfigError(null);
    setConfigMessage(null);
    setDialogError(null);
    setPasswordMode("export");
  }

  // Encrypt with the chosen password, then let the user pick where to save.
  async function performEncryptedExport(password: string) {
    setDialogError(null);
    setDialogBusy(true);
    try {
      const blob = await exportProfilesEncrypted(password);
      const path = await save({
        defaultPath: "dssh-profiles.dsshenc",
        filters: EXPORT_FILTERS,
        title: "导出加密配置",
      });
      if (!path) {
        return;
      }
      await writeTextFile(path, blob);
      setPasswordMode(null);
      setConfigMessage(`已加密导出到 ${path}`);
    } catch (error) {
      setDialogError(error instanceof Error ? error.message : "导出配置失败。");
    } finally {
      setDialogBusy(false);
    }
  }

  async function handleImport() {
    setConfigError(null);
    setConfigMessage(null);
    setDialogError(null);
    try {
      const selected = await open({
        directory: false,
        filters: IMPORT_FILTERS,
        multiple: false,
        title: "导入配置",
      });
      if (typeof selected !== "string") {
        return;
      }
      const text = await readTextFile(selected);
      if (text.trimStart().startsWith(ENCRYPTED_PREFIX)) {
        // Encrypted file: ask for the password before importing.
        setPendingImportText(text);
        setPasswordMode("import");
        return;
      }
      // Plaintext (legacy) YAML import.
      setIsBusy(true);
      const created = await importProfilesYaml(text);
      setConfigMessage(`已导入 ${created.length} 个配置。`);
      await onProfilesImported();
      await loadYaml();
    } catch (error) {
      setConfigError(error instanceof Error ? error.message : "导入配置失败。");
    } finally {
      setIsBusy(false);
    }
  }

  async function performEncryptedImport(password: string) {
    if (!pendingImportText) {
      return;
    }
    setDialogError(null);
    setDialogBusy(true);
    try {
      const created = await importProfilesEncrypted(pendingImportText, password);
      setPasswordMode(null);
      setPendingImportText(null);
      setConfigMessage(`已导入 ${created.length} 个配置。`);
      await onProfilesImported();
      await loadYaml();
    } catch (error) {
      setDialogError(error instanceof Error ? error.message : "解密或导入失败。");
    } finally {
      setDialogBusy(false);
    }
  }

  function closePasswordDialog() {
    setPasswordMode(null);
    setPendingImportText(null);
    setDialogError(null);
  }

  function beginWindowDrag(event: ReactPointerEvent<HTMLElement>) {
    if (event.button !== 0 || (event.target as HTMLElement).closest("button, input, select, textarea")) {
      return;
    }
    const windowElement = windowRef.current;
    if (!windowElement) {
      return;
    }
    windowDragCleanup.current?.();
    event.preventDefault();
    const bounds = windowElement.getBoundingClientRect();
    const startX = event.clientX;
    const startY = event.clientY;
    const startOffset = windowOffset.current;
    let frame: number | null = null;
    const applyOffset = () => {
      frame = null;
      const { x, y } = windowOffset.current;
      windowElement.style.transform = `translate(${x}px, ${y}px)`;
    };
    const margin = 12;
    setIsDraggingWindow(true);

    const handleMove = (moveEvent: PointerEvent) => {
      const deltaX = Math.min(
        window.innerWidth - margin - bounds.right,
        Math.max(margin - bounds.left, moveEvent.clientX - startX),
      );
      const deltaY = Math.min(
        window.innerHeight - margin - bounds.bottom,
        Math.max(margin - bounds.top, moveEvent.clientY - startY),
      );
      windowOffset.current = { x: startOffset.x + deltaX, y: startOffset.y + deltaY };
      frame ??= requestAnimationFrame(applyOffset);
    };
    const handleUp = () => {
      if (frame !== null) {
        cancelAnimationFrame(frame);
        applyOffset();
      }
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
      window.removeEventListener("pointercancel", handleUp);
      window.removeEventListener("blur", handleUp);
      window.removeEventListener("keydown", handleKey, true);
      windowDragCleanup.current = null;
      setIsDraggingWindow(false);
    };
    const handleKey = (keyEvent: KeyboardEvent) => {
      if (keyEvent.key !== "Escape") return;
      keyEvent.preventDefault();
      keyEvent.stopPropagation();
      handleUp();
    };
    windowDragCleanup.current = handleUp;
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    window.addEventListener("pointercancel", handleUp);
    window.addEventListener("blur", handleUp);
    window.addEventListener("keydown", handleKey, true);
  }

  async function handleCopy() {
    try {
      await navigator.clipboard?.writeText(yamlText);
      setConfigMessage("已复制脱敏配置到剪贴板（不含密码/密钥）。");
    } catch {
      setConfigError("复制失败。");
    }
  }

  return (
    <div className="profile-editor-backdrop settings-window-backdrop" role="presentation">
      <section
        aria-label="设置"
        role="dialog"
        aria-modal="true"
        className={`settings-window${isDraggingWindow ? " is-dragging" : ""}`}
        ref={windowRef}
        onFocusCapture={(event) => {
          navigationFocus.current = event.target.closest(".settings-nav, .settings-nav-compact");
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape" && !event.defaultPrevented && (event.target as HTMLElement).closest('[role="dialog"]') === event.currentTarget) requestClose();
        }}
      >
        <header className="settings-window__header" onPointerDown={beginWindowDrag} title="拖动以移动窗口">
          <div className="settings-window__heading"><h2>设置</h2><span>{currentCategoryLabel}{currentSectionLabel ? ` · ${currentSectionLabel}` : ""}</span></div>
          <button
            aria-label="关闭设置"
            className="icon-button"
            onClick={(event) => { event.currentTarget.focus({ preventScroll: true }); requestClose(); }}
            type="button"
          >
            <Icon name="close" height="16" width="16" />
          </button>
        </header>

        <div className="settings-window__body">
          <div className="settings-nav-compact">
            <SelectMenu ariaLabel="设置分类" value={category} selectOnArrowKeys
              options={visibleCategories.map((item) => ({ value: item.id, label: item.label }))}
              onChange={(next) => terminalDraftGuardRef.current(() => setCategory(next as SettingsCategory))} />
          </div>
          <nav className="settings-nav" aria-label="设置分类">
            {visibleCategories.map((item) => (
              <button
                aria-current={category === item.id ? "page" : undefined}
                className={`settings-nav__item ${category === item.id ? "is-active" : ""}`.trim()}
                key={item.id}
                onClick={(event) => {
                  if (category === item.id) return;
                  event.currentTarget.focus({ preventScroll: true });
                  terminalDraftGuardRef.current(() => { setCategory(item.id); contentRef.current?.scrollTo({ top: 0 }); });
                }}
                type="button"
              >
                <Icon name={item.icon} height="16" width="16" />
                <span>{item.label}</span>
              </button>
            ))}
          </nav>

          <div ref={contentRef} className="settings-content">
            {category === "appearance" ? (
              <section className="settings-section appearance-settings" aria-label="外观">
                <div className="settings-section__head"><h3>外观</h3></div>
                <div className="appearance-settings__group-nav"><SegmentedControl label="外观设置分组" value={appearanceSection}
                  onChange={(next) => terminalDraftGuardRef.current(() => { setAppearanceSection(next); contentRef.current?.scrollTo({ top: 0 }); })}
                  options={appearanceSections} /></div>
                {appearanceSection !== "workspace" ? <AppearancePreview
                  colors={appearanceSection === "colors" && previewColors ? previewColors : getActiveTerminalColors(terminalTheme.preferences)}
                  fontFamily={fontFamily} fontSize={fontSize} image={terminalBgDataUrl} imagePath={terminalBgImage}
                  opacity={terminalBgOpacity} glass={terminalBgGlassEnabled} blur={terminalBgGlassBlur} /> : null}
                <div className="appearance-settings__panel" hidden={appearanceSection !== "app"}>
                <div className="appearance-settings__top">
                  <section className="appearance-settings__theme" aria-label="主题">
                    <div className="settings-section__head">
                      <h3>主题</h3>
                    </div>
                    <SegmentedControl
                      label="应用主题"
                      value={themeMode}
                      onChange={onThemeChange}
                      options={themeOptions.map((option) => ({
                        value: option.mode,
                        label: option.label,
                        content: <><Icon name={option.icon} height="16" width="16" /><span>{option.label}</span></>,
                      }))}
                    />
                  </section>
                  <AppPaletteSettings color={appPaletteColor} preset={appPalettePreset} onChange={onAppPaletteColorChange} onPresetChange={onAppPalettePresetChange} onThemeChange={onThemeChange} />
                </div>

                <WindowMaterialSettings />
                </div>
                <div className="appearance-settings__panel" hidden={appearanceSection !== "colors"}>
                <TerminalColorSettings
                  fontFamily={fontFamily}
                  fontSize={fontSize}
                  showPreview={false}
                  onPreviewColorsChange={setPreviewColors}
                  onCloseGuardChange={(guard) => { terminalDraftGuardRef.current = guard; }}
                />
                </div>
                <div className="appearance-settings__panel" hidden={appearanceSection !== "background"}>
                <section className="terminal-settings__background" aria-label="终端背景设置">
                  {terminalBackgroundError ? <p className="settings-config__error" role="alert">{terminalBackgroundError}</p> : null}
                  <div className="terminal-settings__group-head"><h4>终端背景</h4></div>
                  <div className="terminal-settings__background-body">
                    <div className="terminal-settings__ranges">
                      <label className="settings-field" title="调低后透出应用背景；启用磨砂图片且系统支持时透出图片。">
                        <span className="terminal-settings__range-label">终端表面不透明度<output>{terminalBgOpacity}%</output></span>
                        <input aria-label="背景不透明度" className="settings-range" max={TERMINAL_BG_OPACITY_MAX} min={TERMINAL_BG_OPACITY_MIN} onChange={(event) => onTerminalBgOpacityChange(Number(event.currentTarget.value))} type="range" value={terminalBgOpacity} />
                      </label>
                    </div>
                    <div className="settings-bg__row">
                      <Button disabled={isPickingBackground} onClick={() => void pickBackgroundImage()}>选择背景图</Button>
                      <span className="settings-bg__path" title={terminalBgImage}>{terminalBgImage.split(/[\\/]/).pop() || "未设置图片"}</span>
                      <Button disabled={!terminalBgImage} onClick={() => onTerminalBgImageChange("")} variant="ghost">清除</Button>
                    </div>
                    {backgroundError ? <div className="settings-config__error" role="alert">
                      无法打开图片选择窗口，请重试。
                      <ErrorDetails code="background_picker_failed" />
                    </div> : null}
                    <label className="terminal-settings__toggle-row" title="背景图仅以磨砂形式显示；关闭此项或系统不支持时会隐藏图片。">
                      <span><strong>背景图磨砂</strong></span>
                      <SettingsSwitch aria-label="背景图磨砂" checked={terminalBgGlassEnabled} onChange={(event) => onTerminalBgGlassEnabledChange(event.currentTarget.checked)} />
                    </label>
                    <label className="settings-field">
                      <span className="terminal-settings__range-label">模糊度<output>{terminalBgGlassBlur}px</output></span>
                      <input aria-label="背景模糊度" className="settings-range" disabled={!terminalBgImage || !terminalBgGlassEnabled} max={TERMINAL_BG_GLASS_BLUR_MAX} min={TERMINAL_BG_GLASS_BLUR_MIN} onChange={(event) => onTerminalBgGlassBlurChange(Number(event.currentTarget.value))} type="range" value={terminalBgGlassBlur} />
                    </label>
                  </div>
                </section>
                </div>
                <div className="appearance-settings__panel" hidden={appearanceSection !== "workspace"}>
                <div className="appearance-settings__recent" title={`默认 ${RECENT_CONNECTIONS_DEFAULT_LIMIT} 个，调整后立即生效，不会删除连接记录。`}>
                  <span className="settings-field__label">最近连接显示数量</span>
                  <SelectMenu
                    ariaLabel="最近连接显示数量"
                    value={String(recentConnectionsLimit)}
                    options={Array.from({ length: RECENT_CONNECTIONS_MAX_LIMIT - RECENT_CONNECTIONS_MIN_LIMIT + 1 }, (_, index) => {
                      const count = index + RECENT_CONNECTIONS_MIN_LIMIT;
                      return { value: String(count), label: `${count} 个${count === RECENT_CONNECTIONS_DEFAULT_LIMIT ? "（默认）" : ""}` };
                    })}
                    onChange={(value) => onRecentConnectionsLimitChange(Number(value))}
                  />
                </div>

                <WorkspaceTabSettings />
                <div className="settings-section__head">
                  <h3>左侧导航栏</h3>
                </div>
                <NavigationIconSettings value={navigationIcons} onChange={onNavigationIconsChange} />
                </div>
              </section>
            ) : null}

            {category === "terminal" ? (
              <section className="settings-section terminal-settings" aria-label="终端设置">
                <div className="settings-section__head">
                  <h3>终端</h3>
                </div>
                <div className="terminal-settings__tabs" role="tablist" aria-label="终端设置分组">
                  {([
                    { id: "display", label: "字体与光标", icon: "sun" },
                    { id: "interaction", label: "输入与交互", icon: "terminalTool" },
                    { id: "background", label: "渲染与布局", icon: "monitor" },
                  ] as const).map((item) => <button key={item.id} type="button" role="tab" id={`terminal-preferences-tab-${item.id}`}
                    aria-selected={terminalSection === item.id} aria-controls={`terminal-preferences-${item.id}`} tabIndex={terminalSection === item.id ? 0 : -1}
                    onClick={(event) => { setTerminalSection(item.id); event.currentTarget.closest(".settings-content")?.scrollTo({ top: 0 }); }} onKeyDown={(event) => {
                      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                      event.preventDefault();
                      const tabs = Array.from(event.currentTarget.parentElement!.querySelectorAll<HTMLButtonElement>("[role=tab]"));
                      const index = tabs.indexOf(event.currentTarget);
                      const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
                      tabs[next].click(); tabs[next].focus();
                    }}><Icon name={item.icon} width="14" height="14" /><span>{item.label}</span></button>)}
                </div>
                <div className="terminal-settings__panel" role="tabpanel" id="terminal-preferences-display" aria-labelledby="terminal-preferences-tab-display" hidden={terminalSection !== "display"}>


                  <div className="terminal-settings__appearance-grid">
                <section className="terminal-settings__group" aria-label="终端字体设置">
                  <h4>字体与排版</h4>
                  <SelectMenu
                    ariaLabel="终端字体"
                    className="settings-select-menu"
                    onChange={onFontFamilyChange}
                    options={fontOptions}
                    searchable
                    searchPlaceholder="搜索字体名称"
                    value={fontFamily}
                  />
                  <div className="terminal-settings__metrics">
                    {[
                      { label: "字号", value: `${fontSize}px`, min: fontSize <= FONT_SIZE_MIN, max: fontSize >= FONT_SIZE_MAX,
                        decrease: () => onFontSizeChange(fontSize - 1), increase: () => onFontSizeChange(fontSize + 1),
                        reset: onResetFontSize, isDefault: fontSize === FONT_SIZE_DEFAULT, hint: "字号快捷键和滚轮组合可在快捷键设置中修改。" },
                      { label: "行高", value: lineHeight.toFixed(2), min: lineHeight <= TERMINAL_LINE_HEIGHT_MIN, max: lineHeight >= TERMINAL_LINE_HEIGHT_MAX,
                        decrease: () => onLineHeightStep(-1), increase: () => onLineHeightStep(1),
                        reset: onResetLineHeight, isDefault: lineHeight === TERMINAL_LINE_HEIGHT_DEFAULT, hint: "行高按字号倍数计算。" },
                      { label: "字间距", value: `${letterSpacing}px`, min: letterSpacing <= TERMINAL_LETTER_SPACING_MIN, max: letterSpacing >= TERMINAL_LETTER_SPACING_MAX,
                        decrease: () => onLetterSpacingChange(letterSpacing - 1), increase: () => onLetterSpacingChange(letterSpacing + 1),
                        reset: onResetLetterSpacing, isDefault: letterSpacing === TERMINAL_LETTER_SPACING_DEFAULT, hint: "按整像素增加每个字符格的宽度。" },
                    ].map((metric) => (
                      <div className="terminal-settings__metric" key={metric.label} role="group" aria-label={metric.label}>
                        <span className="settings-field__label" title={metric.hint}>{metric.label}</span>
                        <div className="settings-stepper">
                          <button aria-label={`减小${metric.label}`} className="settings-stepper__button" disabled={metric.min} onClick={metric.decrease} type="button">
                            <Icon name="minimize" height="14" width="14" />
                          </button>
                          <output className="settings-stepper__value">{metric.value}</output>
                          <button aria-label={`增大${metric.label}`} className="settings-stepper__button" disabled={metric.max} onClick={metric.increase} type="button">
                            <Icon name="plus" height="14" width="14" />
                          </button>
                          <Button className="terminal-settings__reset" aria-label={`重置${metric.label}`} title={`重置${metric.label}`} disabled={metric.isDefault} onClick={metric.reset} variant="ghost">
                            <Icon name="refresh" height="14" width="14" />
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>

                <TerminalCursorSettings />

                  </div>
                <TerminalScrollbackSettings />
                </div>
                <div className="terminal-settings__panel" role="tabpanel" id="terminal-preferences-interaction" aria-labelledby="terminal-preferences-tab-interaction" hidden={terminalSection !== "interaction"}>
                <section className="terminal-settings__group" aria-label="终端交互设置">
                  <h4>鼠标与复制</h4>
                  <TerminalSuperKeySettings />
                  <label className="terminal-settings__toggle-row">
                    <span><strong>选中即复制</strong></span>
                    <SettingsSwitch checked={copyOnSelect} onChange={(event) => onCopyOnSelectChange(event.currentTarget.checked)} aria-label="选中即复制" />
                  </label>
                  <label className="terminal-settings__inline-field">
                    <span className="settings-field__label">右键操作</span>
                    <SelectMenu ariaLabel="右键点击" className="settings-select-menu" onChange={(value) => onRightClickChange(value as RightClickAction)} options={RIGHT_CLICK_OPTIONS} value={rightClick} />
                  </label>
                </section>

                <section className="terminal-settings__group" aria-label="终端通知">
                  <h4>通知</h4>
                  <AgentAttentionSettings />
                  <label className="terminal-settings__toggle-row">
                    <span><strong>后台任务完成通知</strong><small>后台标签的命令完成后显示通知，点击可切回该标签。</small></span>
                    <SettingsSwitch
                      aria-label="后台任务完成通知"
                      checked={commandNotifications}
                      onChange={(event) => onCommandNotificationsChange(event.currentTarget.checked)}
                    />
                  </label>
                </section>

                <section className="terminal-settings__group" aria-label="命令补全设置">
                  <h4>命令补全</h4>
                  <label className="terminal-settings__toggle-row" title="正常回显的命令按回车后记录，所有终端共享。历史仅保存在本机，密码提示、隐藏或掩码输入、敏感信息和多行输入不记录。">
                    <span><strong>启用命令补全</strong><small>基于本机历史，所有终端共享。</small></span>
                    <SettingsSwitch aria-label="启用命令补全"
                      checked={commandCompletion}
                      onChange={(event) => {
                        const enabled = event.currentTarget.checked;
                        if (!enabled) {
                          setConfirmClearCommandHistory(false);
                          setCommandHistoryCleared(false);
                        }
                        onCommandCompletionChange(enabled);
                      }}
                    />
                  </label>
                  {commandCompletion ? (
                    <div className="command-history-settings">
                      <div className="command-history-settings__row">
                        <div className="command-history-settings__limit" title={`${COMMAND_HISTORY_MIN_LIMIT}–${COMMAND_HISTORY_MAX_LIMIT} 条，默认 ${COMMAND_HISTORY_DEFAULT_LIMIT} 条。降低上限会删除超出的旧记录。`}>
                          <label htmlFor="command-history-limit">历史上限</label>
                          <input
                            id="command-history-limit"
                            className="settings-number"
                            max={COMMAND_HISTORY_MAX_LIMIT}
                            min={COMMAND_HISTORY_MIN_LIMIT}
                            onBlur={commitCommandHistoryLimit}
                            onChange={(event) => setCommandHistoryLimitDraft(event.currentTarget.value)}
                            onKeyDown={(event) => {
                              if (event.key === "Enter") event.currentTarget.blur();
                            }}
                            step="1"
                            type="number"
                            value={commandHistoryLimitDraft}
                          />
                          <span>条</span>
                        </div>
                        <span className="command-history-settings__help" title="重复命令只保留一条，最近输入的排在前面。">已记录 <output className="command-history-settings__count" aria-live="polite">{commandHistoryCount}</output> 条</span>
                        <Button disabled={commandHistoryCount === 0 || confirmClearCommandHistory} onClick={() => {
                          setCommandHistoryCleared(false);
                          setConfirmClearCommandHistory(true);
                        }} variant="ghost">清空历史</Button>
                      </div>
                      {confirmClearCommandHistory ? (
                        <div className="settings-history-clear__confirm" role="group" aria-label="确认清空历史命令">
                          <span>确定清空所有历史命令？此操作无法撤销。</span>
                          <Button autoFocus onClick={() => {
                            clearCommandHistory();
                            setConfirmClearCommandHistory(false);
                            setCommandHistoryCleared(true);
                          }}>确认清空</Button>
                          <Button onClick={() => setConfirmClearCommandHistory(false)} variant="ghost">取消</Button>
                        </div>
                      ) : null}
                      {commandHistoryCleared ? <p className="command-history-settings__help" role="status">历史已清空</p> : null}
                    </div>
                  ) : null}
                </section>

                  <BrowserLinkSettings />
                </div>
                <div className="terminal-settings__panel" role="tabpanel" id="terminal-preferences-background" aria-labelledby="terminal-preferences-tab-background" hidden={terminalSection !== "background"}>
                  <section className="terminal-settings__group" aria-label="终端渲染设置">
                    <h4>渲染</h4>
                    <label className="terminal-settings__toggle-row">
                      <span><strong>GPU 加速</strong></span>
                      <SettingsSwitch checked={gpuAcceleration} onChange={(event) => onGpuAccelerationChange(event.currentTarget.checked)} aria-label="GPU 加速" />
                    </label>
                  </section>
                  <section className="terminal-settings__group" aria-label="终端留白设置">
                    <h4>终端留白</h4>
                      <label className="settings-field" title="终端底部的留白，历史命令提示可利用这部分空间。">
                        <span className="terminal-settings__range-label">下边距<output>{terminalWorkspaceBottomInset}px</output></span>
                        <input aria-label="终端下边距" className="settings-range" max={TERMINAL_WORKSPACE_INSET_MAX} min={TERMINAL_WORKSPACE_INSET_MIN} onChange={(event) => onTerminalWorkspaceBottomInsetChange(Number(event.currentTarget.value))} type="range" value={terminalWorkspaceBottomInset} />
                      </label>
                      <label className="settings-field" title="终端右侧的留白，与下边距独立调整。">
                        <span className="terminal-settings__range-label">右边距<output>{terminalWorkspaceRightInset}px</output></span>
                        <input aria-label="终端右边距" className="settings-range" max={TERMINAL_WORKSPACE_INSET_MAX} min={TERMINAL_WORKSPACE_INSET_MIN} onChange={(event) => onTerminalWorkspaceRightInsetChange(Number(event.currentTarget.value))} type="range" value={terminalWorkspaceRightInset} />
                      </label>
                  </section>
                </div>
              </section>
            ) : null}

            {category === "editor" ? (
              <section className="settings-section editor-settings" aria-label="文件编辑器设置">
                <div className="settings-section__head">
                  <h3>文件编辑器</h3>
                </div>

                <div className="settings-control-group">
                  <label className="settings-control-row">
                    <span>字体和字号跟随终端</span>
                    <SettingsSwitch
                      checked={editorSettings.inheritTerminal}
                      onChange={(event) => editorSettings.setInheritTerminal(event.currentTarget.checked)}
                    />
                  </label>
                </div>

                <div className="editor-settings__font-fields">
                  <label className="settings-field">
                    <span className="settings-field__label">字体</span>
                    <SelectMenu
                      ariaLabel="编辑器字体"
                      className="settings-select-menu"
                      disabled={editorSettings.inheritTerminal}
                      onChange={editorSettings.setFontFamily}
                      options={fontOptions}
                      searchable
                      searchPlaceholder="搜索字体名称"
                      value={editorSettings.fontFamily}
                    />
                  </label>
                  <label className="settings-field">
                    <span className="settings-field__label">字号</span>
                    <input
                      aria-label="编辑器字号"
                      className="settings-number"
                      disabled={editorSettings.inheritTerminal}
                      max={FONT_SIZE_MAX}
                      min={FONT_SIZE_MIN}
                      onChange={(event) => editorSettings.setFontSize(Number(event.currentTarget.value))}
                      type="number"
                      value={editorSettings.fontSize}
                    />
                  </label>
                </div>

                <div className="editor-settings__display">
                  <h4>显示与缩进</h4>
                  <div className="settings-control-group" role="group" aria-label="编辑器显示">
                    <label className="settings-control-row">
                      <span>自动换行</span>
                      <SettingsSwitch
                        checked={editorSettings.wordWrap}
                        onChange={(event) => editorSettings.setWordWrap(event.currentTarget.checked)}
                      />
                    </label>
                    <label className="settings-control-row">
                      <span>显示行号</span>
                      <SettingsSwitch
                        checked={editorSettings.lineNumbers}
                        onChange={(event) => editorSettings.setLineNumbers(event.currentTarget.checked)}
                      />
                    </label>
                    <label className="settings-control-row">
                      <span>显示小地图</span>
                      <SettingsSwitch
                        checked={editorSettings.minimap}
                        onChange={(event) => editorSettings.setMinimap(event.currentTarget.checked)}
                      />
                    </label>
                  </div>
                  <div className="editor-settings__editing-fields">
                    <label className="settings-field">
                      <span className="settings-field__label">Tab 宽度</span>
                      <input
                        className="settings-number"
                        max={EDITOR_TAB_SIZE_MAX}
                        min={EDITOR_TAB_SIZE_MIN}
                        onChange={(event) => editorSettings.setTabSize(Number(event.currentTarget.value))}
                        type="number"
                        value={editorSettings.tabSize}
                      />
                    </label>
                    <label className="settings-field">
                      <span className="settings-field__label">显示空白字符</span>
                      <SelectMenu
                        ariaLabel="显示空白字符"
                        className="settings-select-menu"
                        onChange={(value) => editorSettings.setRenderWhitespace(value as EditorRenderWhitespace)}
                        options={[
                          { value: "none", label: "不显示" },
                          { value: "selection", label: "仅选中时显示" },
                          { value: "boundary", label: "仅行尾显示" },
                          { value: "all", label: "始终显示" },
                        ]}
                        value={editorSettings.renderWhitespace}
                      />
                    </label>
                  </div>
                </div>
              </section>
            ) : null}

            {category === "shortcuts" ? <ShortcutSettingsSection disabled={appLockStatus?.locked ?? false} /> : null}

            {category === "security" ? (
              <AppLockSettings status={appLockStatus} onSave={onAppLockSettingsChange} />
            ) : null}

            {s3NavigationEnabled && category === "s3" ? (
              <section className="settings-section" aria-label="对象存储传输">
                <div className="settings-section__head">
                  <h3>传输并发</h3>
                  <p>提高并发会增加网络和系统负载。</p>
                </div>
                <div className="settings-control-group" role="group" aria-label="传输并发">
                  <label className="settings-control-row">
                    <span>并行上传数</span>
                    <input
                      className="settings-number settings-control-row__number"
                      max={S3_TRANSFER_CONCURRENCY_MAX}
                      min={S3_TRANSFER_CONCURRENCY_MIN}
                      onChange={(event) => onS3UploadConcurrencyChange(Number(event.currentTarget.value))}
                      type="number"
                      value={s3UploadConcurrency}
                    />
                  </label>
                  <label className="settings-control-row">
                    <span>并行下载数</span>
                    <input
                      className="settings-number settings-control-row__number"
                      max={S3_TRANSFER_CONCURRENCY_MAX}
                      min={S3_TRANSFER_CONCURRENCY_MIN}
                      onChange={(event) => onS3DownloadConcurrencyChange(Number(event.currentTarget.value))}
                      type="number"
                      value={s3DownloadConcurrency}
                    />
                  </label>
                </div>
              </section>
            ) : null}

            {aiNavigationEnabled && category === "ai" ? <AiSettingsSection aiConfig={aiConfig} assistantDock={assistantDock} /> : null}

            {category === "config" ? (
              <section className="settings-section" aria-label="配置文件">
                <div className="settings-section__head">
                  <h3>配置文件</h3>
                  <p>
                    预览与复制均已脱敏。导出文件使用密码加密，导入时需用同一密码解密。
                  </p>
                </div>
                <div className="settings-config__actions">
                  <Button disabled={isBusy} onClick={handleImport} variant="primary">
                    <Icon name="upload" height="16" width="16" />导入
                  </Button>
                  <Button disabled={isBusy} onClick={handleExport} variant="ghost">
                    <Icon name="download" height="16" width="16" />加密导出
                  </Button>
                  <Button disabled={isBusy || !yamlText} onClick={handleCopy} variant="ghost">
                    <Icon name="copy" height="16" width="16" />复制
                  </Button>
                  <Button disabled={isBusy} onClick={loadYaml} variant="ghost">
                    <Icon name="refresh" height="16" width="16" />刷新
                  </Button>
                </div>
                {configError ? (
                  <div className="settings-config__error" role="alert">
                    {configError}
                  </div>
                ) : null}
                {configMessage ? (
                  <div className="settings-config__message">{configMessage}</div>
                ) : null}
                <textarea
                  aria-label="配置 YAML"
                  className="settings-config__text"
                  readOnly
                  spellCheck={false}
                  value={yamlText}
                />
              </section>
            ) : null}

            {category === "about" ? <AboutSection /> : null}
          </div>
        </div>
      </section>
      {passwordMode ? (
        <ConfigPasswordDialog
          busy={dialogBusy}
          error={dialogError}
          mode={passwordMode}
          onCancel={closePasswordDialog}
          onSubmit={(password) =>
            passwordMode === "export"
              ? void performEncryptedExport(password)
              : void performEncryptedImport(password)
          }
        />
      ) : null}
    </div>
  );
}

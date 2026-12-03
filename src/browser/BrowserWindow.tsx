import { useEffect, useRef, useState, type FormEvent } from "react";
import { browserAction, detachBrowserTab, mountBrowser, openBrowser, resizeBrowser, type BrowserTab } from "../services/browserService";
import { isMacOS } from "../platform";
import { useTheme } from "../theme/useTheme";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/IconButton";
import { WorkspaceToolbar } from "../ui/WorkspaceToolbar";
import { useBrowserTabs } from "./useBrowserTabs";
import { CommandError } from "../services/tauri";
import { ErrorDetails } from "../ui/ErrorDetails";
import "./browser.css";

interface BrowserFailure { summary: string; code: string }
function browserFailure(cause: unknown, summary: string, fallbackCode: string): BrowserFailure {
  const code = cause instanceof CommandError ? cause.code ?? fallbackCode : fallbackCode;
  const messages: Record<string, string> = {
    browser_url: "请使用不含用户名和密码的 HTTP / HTTPS 地址，并确认不是应用内部地址。",
    browser_missing: "网页尚未打开或已关闭，请从地址栏重新打开。",
    browser_access: "网页可能已移至其他窗口，请在所属窗口操作。",
    browser_bounds: "浏览区域暂不可用，请调整窗口大小后重试。",
  };
  return { summary: Object.prototype.hasOwnProperty.call(messages, code) ? messages[code] : summary, code };
}

export function BrowserWindow() {
  useTheme();
  const tabs = useBrowserTabs();
  return <div className="browser-native-window">
    {isMacOS ? <header className="browser-titlebar" data-tauri-drag-region>浏览器 · Duo SSH</header> : null}
    {tabs[0] ? <BrowserWorkspace key={tabs[0].id} tab={tabs[0]} visible /> : <p>正在移动浏览器页面…</p>}
  </div>;
}

// Native views sit above HTML. Hide them when inactive or covered by an HTML
// overlay; retain their process, history and DOM while other tabs are selected.
export function BrowserWorkspace({ tab, visible }: { tab: BrowserTab; visible: boolean }) {
  const [address, setAddress] = useState(tab.url);
  const [loading, setLoading] = useState(tab.loading);
  const [opened, setOpened] = useState(false);
  const [error, setError] = useState<BrowserFailure | null>(null);
  const mounted = useRef(false);
  const ready = useRef(false);
  const region = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const syncRef = useRef<() => void>(() => {});
  const visibleRef = useRef(visible);
  visibleRef.current = visible;

  function focusAddress() {
    if (visibleRef.current && !document.querySelector('[aria-modal="true"], dialog[open]')) input.current?.focus({ preventScroll: true });
  }

  useEffect(() => {
    if (!opened && !tab.url) focusAddress();
  }, [tab.id, tab.url, visible, opened]);

  function bounds() {
    const rect = region.current!.getBoundingClientRect();
    return { x: Math.max(0, rect.x), y: Math.max(0, rect.y), width: Math.max(1, rect.width), height: Math.max(1, rect.height) };
  }
  async function navigate(value: string, explicit = true) {
    setError(null); setLoading(true);
    mounted.current = true;
    try {
      await mountBrowser(tab.id, value, bounds(), explicit);
      ready.current = true;
      setOpened(true);
      syncRef.current();
    } catch (cause) {
      mounted.current = false;
      setError(browserFailure(cause, "无法打开网页，请检查地址与网络后重试。", "browser_navigation_failed")); setLoading(false);
      focusAddress();
    }
  }
  useEffect(() => {
    if (tab.url && !mounted.current) void navigate(tab.url, false);
  }, [tab.id, tab.url]);
  useEffect(() => {
    setLoading(tab.loading);
    if (document.activeElement !== input.current) setAddress(tab.url);
  }, [tab.url, tab.loading]);

  useEffect(() => {
    let disposed = false;
    let pending = false;
    let dirty = false;
    let frame = 0;
    function covered() {
      if (!visibleRef.current || !region.current?.getClientRects().length) return true;
      const r = region.current.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return true;
      // Explicit modal/menu rectangles catch small floating overlays, including
      // ones which cover only a corner of the web content.
      for (const overlay of document.querySelectorAll<HTMLElement>('[role="dialog"], [role="menu"], [aria-modal="true"], .profile-editor-backdrop, .palette-backdrop, .app-lock-backdrop')) {
        const b = overlay.getBoundingClientRect();
        if (b.width && b.height && getComputedStyle(overlay).visibility !== "hidden" && b.left < r.right && b.right > r.left && b.top < r.bottom && b.bottom > r.top) return true;
      }
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return Boolean(top && !region.current.contains(top));
    }
    let last = "";
    async function sync() {
      if (disposed || !ready.current) return;
      if (pending) { dirty = true; return; }
      const geometry = bounds(); const show = !covered();
      const key = JSON.stringify([geometry, show]);
      if (key === last) return;
      pending = true;
      try { await resizeBrowser(tab.id, geometry, show); last = key; }
      catch { /* Ownership may have changed during detach/close. */ }
      finally { pending = false; if (dirty && !disposed) { dirty = false; void sync(); } }
    }
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => { frame = 0; void sync(); });
    };
    const scheduleVisible = () => { if (visibleRef.current) schedule(); };
    const observer = new ResizeObserver(scheduleVisible);
    observer.observe(region.current!);
    const mutations = new MutationObserver(scheduleVisible);
    syncRef.current = () => {
      if (visibleRef.current) mutations.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "hidden", "open"] });
      else mutations.disconnect();
      schedule();
    };
    window.addEventListener("resize", scheduleVisible);
    syncRef.current();
    return () => {
      disposed = true; observer.disconnect(); mutations.disconnect(); cancelAnimationFrame(frame);
      window.removeEventListener("resize", scheduleVisible);
      void resizeBrowser(tab.id, { x: 0, y: 0, width: 1, height: 1 }, false).catch(() => {});
    };
  }, [tab.id]);
  useEffect(() => { syncRef.current(); }, [visible, opened]);
  useEffect(() => {
    if (!loading) return;
    const timeout = window.setTimeout(() => { setLoading(false); setError({ summary: "页面长时间未完成加载，请检查地址、SSH 转发或证书后刷新重试。", code: "browser_load_timeout" }); }, 30000);
    return () => window.clearTimeout(timeout);
  }, [loading, tab.url]);

  async function action(value: "back" | "forward" | "reload" | "stop") {
    setError(null);
    try { await browserAction(tab.id, value); if (value === "stop") setLoading(false); }
    catch (cause) { setError(browserFailure(cause, "浏览器操作未完成，请重新打开网页后重试。", "browser_action_failed")); }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!address.trim()) return;
    input.current?.blur();
    void navigate(address);
  }

  return <main className="browser-window" aria-label="内置浏览器">
    <WorkspaceToolbar label="浏览器导航" className="browser-toolbar" identity={<>
      {opened ? <div className="browser-toolbar__navigation" role="group" aria-label="页面导航">
        <IconButton label="后退" onClick={() => void action("back")}><Icon name="arrowLeft" /></IconButton>
        <IconButton label="前进" onClick={() => void action("forward")}><Icon name="arrowRight" /></IconButton>
        <IconButton label={loading ? "停止加载" : "刷新"} onClick={() => void action(loading ? "stop" : "reload")}><Icon name={loading ? "stop" : "refresh"} /></IconButton>
      </div> : null}
      <form className="browser-address" onSubmit={submit}>
        <Icon name="globe" height="14" width="14" />
        <input ref={input} aria-label="网页地址" placeholder="https://example.com 或 http://127.0.0.1:8080" value={address} onChange={(event) => setAddress(event.target.value)} onFocus={(event) => event.currentTarget.select()} spellCheck={false} autoComplete="off" />
      </form>
    </>}>
      <IconButton label="移至独立窗口" onClick={() => void detachBrowserTab(tab.id).catch((cause: unknown) => setError(browserFailure(cause, "无法移动网页，请稍后重试。", "browser_move_failed")))}><Icon name="externalWindow" /></IconButton>
      <IconButton label="新建浏览器标签" onClick={() => void openBrowser().catch((cause: unknown) => setError(browserFailure(cause, "无法新建浏览器标签，请稍后重试。", "browser_open_failed")))}><Icon name="plus" /></IconButton>
    </WorkspaceToolbar>
    {error ? <div className="browser-status browser-status--error" role="alert">
      <Icon name="info" height="16" width="16" />
      <div className="browser-status__message"><p>{error.summary}</p><ErrorDetails key={error.code} code={error.code} /></div>
      <IconButton label="关闭浏览器提示" onClick={() => { setError(null); focusAddress(); }}><Icon name="close" height="14" width="14" /></IconButton>
    </div> : null}
    {/* Loading must not change this region's geometry: native page-load events
        can arrive repeatedly during redirects or embedded content loads. */}
    <div className="browser-content" ref={region} aria-busy={loading}>
      {!opened ? (
        <div className="browser-empty" role="img" aria-label="浏览器空白页，请在地址栏输入网址">
          <Icon name="windowGlobe" className="browser-empty__watermark" aria-hidden="true" />
        </div>
      ) : null}
    </div>
  </main>;
}

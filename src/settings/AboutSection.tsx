import { SettingsSwitch } from "../ui/SettingsSwitch";
import { getTauriVersion, getVersion } from "@tauri-apps/api/app";
import { openUrl } from "@tauri-apps/plugin-opener";
import { relaunch } from "@tauri-apps/plugin-process";
import type { Update } from "@tauri-apps/plugin-updater";
import { useEffect, useRef, useState } from "react";
import { isMacOS } from "../platform";
import {
  checkForUpdate,
  isUpdateCheckOnStartupEnabled,
  UPDATE_CHECK_ON_STARTUP_KEY,
  UPDATE_PROXY_KEY,
  type UpdateEndpointDiagnostic,
} from "../services/appUpdateService";
import { invokeCommand } from "../services/tauri";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { ErrorDetails } from "../ui/ErrorDetails";

interface AppInfo {
  version: string;
  tauriVersion: string;
}

type UpdateState =
  | { phase: "idle" }
  | { phase: "checking" }
  | { phase: "uptodate" }
  | { phase: "available"; update: Update }
  | { phase: "downloading"; version: string; downloaded: number; total: number | null }
  | { phase: "installing" }
  | { phase: "error"; stage: "check" | "install"; attempts?: UpdateEndpointDiagnostic[] };

const ISSUE_TRACKER_URL = "https://github.com/FrankJian/dssh/issues";
const APP_DISPLAY_NAME = "Duo SSH";

function detectPlatform(): string {
  if (isMacOS) {
    return "macOS";
  }
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  if (/Windows/i.test(ua)) {
    return "Windows";
  }
  if (/Linux/i.test(ua)) {
    return "Linux";
  }
  return "未知";
}

function formatSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value.toFixed(1)} ${units[index]}`;
}

export function AboutSection() {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [copied, setCopied] = useState(false);
  const [update, setUpdate] = useState<UpdateState>({ phase: "idle" });
  const updateResource = useRef<Update | null>(null);
  const checkGeneration = useRef(0);
  const [proxy, setProxy] = useState<string>(() => localStorage.getItem(UPDATE_PROXY_KEY) ?? "");
  const [checkOnStartup, setCheckOnStartup] = useState(isUpdateCheckOnStartupEnabled);

  useEffect(() => () => {
    checkGeneration.current++;
    const resource = updateResource.current;
    updateResource.current = null;
    void resource?.close().catch(() => {});
  }, []);

  useEffect(() => {
    localStorage.setItem(UPDATE_PROXY_KEY, proxy);
  }, [proxy]);

  useEffect(() => {
    localStorage.setItem(UPDATE_CHECK_ON_STARTUP_KEY, String(checkOnStartup));
  }, [checkOnStartup]);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([getVersion(), getTauriVersion()])
      .then(([version, tauriVersion]) => {
        if (!cancelled) {
          setInfo({ version, tauriVersion });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setInfo({ version: "未知", tauriVersion: "未知" });
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const platform = detectPlatform();
  const rows: Array<{ label: string; value: string }> = [
    { label: "Tauri 运行时", value: info?.tauriVersion ?? "…" },
    { label: "运行平台", value: platform },
  ];

  async function handleCopy() {
    const text = [
      `${APP_DISPLAY_NAME} ${info?.version ?? ""}`.trim(),
      `Tauri ${info?.tauriVersion ?? ""}`.trim(),
      `平台 ${platform}`,
    ].join("\n");
    try {
      await navigator.clipboard?.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable; ignore */
    }
  }

  function handleReportIssue() {
    void openUrl(ISSUE_TRACKER_URL).catch(() => {
      window.open(ISSUE_TRACKER_URL, "_blank", "noopener,noreferrer");
    });
  }

  async function handleCheckUpdate() {
    const generation = ++checkGeneration.current;
    setUpdate({ phase: "checking" });
    const trimmedProxy = proxy.trim();
    const previous = updateResource.current;
    updateResource.current = null;
    await previous?.close().catch(() => {});
    try {
      // The same proxy is reused for the download, so an update found through
      // it can also be installed through it.
      const found = await checkForUpdate(trimmedProxy);
      if (generation !== checkGeneration.current) {
        await found?.close().catch(() => {});
        return;
      }
      updateResource.current = found;
      if (!found) {
        setUpdate({ phase: "uptodate" });
        return;
      }
      setUpdate({ phase: "available", update: found });
    } catch {
      if (generation !== checkGeneration.current) return;
      let attempts: UpdateEndpointDiagnostic[] | undefined;
      try {
        attempts = await invokeCommand<UpdateEndpointDiagnostic[]>(
          "app_update_endpoint_diagnostics",
          { proxy: trimmedProxy || null },
        );
      } catch {
        // A failed probe does not prevent retrying the updater.
      }
      if (generation !== checkGeneration.current) return;
      setUpdate({
        phase: "error",
        stage: "check",
        attempts,
      });
    }
  }

  async function handleInstall(found: Update) {
    const version = found.version;
    let downloaded = 0;
    let total: number | null = null;
    setUpdate({ phase: "downloading", version, downloaded, total });
    try {
      await found.downloadAndInstall((event) => {
        if (event.event === "Started") {
          total = event.data.contentLength ?? null;
        } else if (event.event === "Progress") {
          downloaded += event.data.chunkLength;
        } else if (event.event === "Finished") {
          setUpdate({ phase: "installing" });
          return;
        }
        setUpdate({ phase: "downloading", version, downloaded, total });
      });
      setUpdate({ phase: "installing" });
      // Restart into the freshly installed version.
      await relaunch();
    } catch {
      setUpdate({
        phase: "error",
        stage: "install",
      });
    }
  }

  const isWorking = update.phase === "checking" || update.phase === "downloading" ||
    update.phase === "installing";

  return (
    <section className="settings-section about-settings" aria-label="关于">
      <header className="about-hero">
        <div className="about-hero__identity">
          <img className="about-hero__logo" src="/icon.png" alt="" width={64} height={64} />
          <div className="about-hero__meta">
            <h3 className="about-hero__name">{APP_DISPLAY_NAME}</h3>
            <p className="about-hero__version">版本 <span>{info?.version ?? "…"}</span></p>
          </div>
        </div>

        <dl className="about-info">
          {rows.map((row) => (
            <div className="about-info__row" key={row.label}>
              <dt className="about-info__label">{row.label}</dt>
              <dd className="about-info__value">{row.value}</dd>
            </div>
          ))}
        </dl>
      </header>

      <section className="about-updates" aria-label="软件更新">
        <header className="about-updates__header">
          <h3><Icon name="download" height="16" width="16" />软件更新</h3>
          <Button
            disabled={isWorking}
            onClick={handleCheckUpdate}
            variant={update.phase === "available" ? "ghost" : "primary"}
          >
            <Icon name="refresh" height="14" width="14" />
            {update.phase === "checking" ? "检查中…" : "检查更新"}
          </Button>
        </header>

        {update.phase === "uptodate" ? (
          <div className="about-update about-update--ok" role="status"><Icon name="check" height="15" width="15" />已是最新版本。</div>
        ) : null}

        {update.phase === "available" ? (
          <div className="about-update">
            <div className="about-update__head">
              <span className="about-update__title">发现新版本 {update.update.version}</span>
              <Button onClick={() => void handleInstall(update.update)} variant="primary">
                下载并安装
              </Button>
            </div>
            {update.update.body ? (
              <p className="about-update__notes">{update.update.body}</p>
            ) : null}
          </div>
        ) : null}

        {update.phase === "downloading" ? (
          <div className="about-update">
            <div className="about-update__title">正在下载 {update.version}…</div>
            <div className="about-update__track">
              <div
                className="about-update__bar"
                data-indeterminate={update.total == null}
                style={
                  update.total
                    ? { width: `${Math.min(100, Math.round((update.downloaded / update.total) * 100))}%` }
                    : undefined
                }
              />
            </div>
            <div className="about-update__meta">
              {formatSize(update.downloaded)}
              {update.total != null ? ` / ${formatSize(update.total)}` : ""}
            </div>
          </div>
        ) : null}

        {update.phase === "installing" ? (
          <div className="about-update about-update--ok" role="status"><Icon name="check" height="15" width="15" />安装完成，正在重启应用…</div>
        ) : null}

        {update.phase === "error" ? (
          <div className="about-update about-update--error" role="alert">
            <div>{update.stage === "check" ? "无法检查更新，请检查网络与代理后重试。" : "更新未能完成，请重新检查更新后重试。"}</div>
            <ErrorDetails key={update.stage} code={update.stage === "check" ? "update_check_failed" : "update_install_failed"}>
              {update.attempts?.length ? (
                <ul className="about-update__attempts">
                  {update.attempts.map((attempt) => (
                    <li key={attempt.url}>
                      <code>{attempt.url}</code>
                      {attempt.httpStatus != null ? <span>HTTP {attempt.httpStatus}</span> : null}
                      {attempt.failure ? <code>{attempt.failure}</code> : null}
                      <span>{attempt.error ?? "地址可访问；更新清单和签名的校验结果以更新检查为准。"}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </ErrorDetails>
          </div>
        ) : null}

        <label className="about-updates__startup">
          <span>启动时自动检查更新</span>
          <SettingsSwitch
            checked={checkOnStartup}
            onChange={(event) => setCheckOnStartup(event.currentTarget.checked)}
          />
        </label>

        <label className="settings-field about-update__proxy">
          <span className="settings-field__label">更新代理（可选）</span>
          <input
            className="settings-number"
            disabled={isWorking}
            onChange={(event) => setProxy(event.currentTarget.value)}
            placeholder="http://127.0.0.1:7890 或 socks5://127.0.0.1:1080"
            spellCheck={false}
            type="text"
            value={proxy}
          />
          <span className="settings-field__hint">
            留空直连；代理同时用于检查和下载更新。
          </span>
        </label>
      </section>

      <footer className="about-settings__actions">
        <Button disabled={isWorking} onClick={handleCopy} variant="ghost">
          <Icon name={copied ? "check" : "copy"} height="15" width="15" />
          {copied ? "已复制" : "复制版本信息"}
        </Button>
        <Button onClick={handleReportIssue} variant="ghost" title="在 GitHub Issues 报告问题">
          <Icon name="externalWindow" height="15" width="15" />报告问题
        </Button>
      </footer>
    </section>
  );
}

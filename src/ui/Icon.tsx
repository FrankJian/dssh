import type { SVGProps } from "react";

export type IconName =
  | "globe"
  | "windowGlobe"
  | "arrowUp"
  | "arrowLeft"
  | "arrowRight"
  | "arrowDownRight"
  | "bell"
  | "bot"
  | "check"
  | "microphone"
  | "clock"
  | "bucket"
  | "chevron-down"
  | "chevron-right"
  | "chevrons-right"
  | "collapse-all"
  | "close"
  | "code"
  | "api"
  | "command"
  | "connections"
  | "centos"
  | "download"
  | "copy"
  | "database"
  | "edit"
  | "editor"
  | "saveAll"
  | "saveAs"
  | "compare"
  | "selection"
  | "ellipsis"
  | "eye"
  | "externalWindow"
  | "expand-all"
  | "undock"
  | "arrowIntoWindow"
  | "file"
  | "fileArchive"
  | "fileBraces"
  | "fileCode"
  | "fileImage"
  | "fileKey"
  | "fileMusic"
  | "filePdf"
  | "fileSpreadsheet"
  | "fileTerminal"
  | "fileText"
  | "fileVideo"
  | "filter"
  | "folder"
  | "folderOpen"
  | "tag"
  | "folderPlus"
  | "filePlus"
  | "fileInput"
  | "fileAdd"
  | "folderAdd"
  | "locate"
  | "refreshCw"
  | "eyeOff"
  | "house"
  | "forward"
  | "gauge"
  | "gitBranch"
  | "info"
  | "maximize"
  | "minimize"
  | "monitor"
  | "moon"
  | "panelLeft"
  | "panelLeftOpen"
  | "panelLeftClose"
  | "panelRight"
  | "panelTop"
  | "panelBottom"
  | "pin"
  | "play"
  | "pause"
  | "minus"
  | "undo"
  | "plus"
  | "power"
  | "refresh"
  | "restore"
  | "save"
  | "search"
  | "send"
  | "sessions"
  | "shield"
  | "settings"
  | "sort"
  | "lock"
  | "linux"
  | "splitH"
  | "splitV"
  | "ssh"
  | "star"
  | "stackedHexagon"
  | "stop"
  | "sun"
  | "system"
  | "server"
  | "serverFolder"
  | "terminalTool"
  | "columns"
  | "tree"
  | "mcp"
  | "toolbox"
  | "trash"
  | "unplug"
  | "upload"
  | "ubuntu"
  | "windows"
  | "zap";

interface IconProps extends SVGProps<SVGSVGElement> {
  name: IconName;
}

// These glyphs have asymmetric artwork bounds. Center the visible outline in
// its viewport so flex alignment also aligns the drawing with adjacent text.
const centeredViewBoxes: Partial<Record<IconName, string>> = {
  ubuntu: "0 -2 24 24",
  centos: "0 -1.5 24 24",
  linux: "0 1 24 24",
};

const sheetDetails: Partial<Record<IconName, string>> = {
  file: "",
  fileText: "M8.5 12h7M8.5 16h5",
  fileCode: "m10 12-2 2 2 2m4-4 2 2-2 2",
  fileBraces: "M10.5 10.5H10a1 1 0 0 0-1 1v1.3l-1 1.2 1 1.2v1.3a1 1 0 0 0 1 1h.5m3-7h.5a1 1 0 0 1 1 1v1.3l1 1.2-1 1.2v1.3a1 1 0 0 1-1 1h-.5",
  fileImage: "m8 17 3-3 2 2 2-2 2 3M9.5 11.5h.01",
  fileArchive: "M11 7.5h2m-1 3h2m-3 3h2m-1 3h2",
  fileMusic: "M10 16.8a1.4 1.4 0 1 0 2.8 0v-6l3.2 1.7",
  fileVideo: "m10 11.5 5.5 3-5.5 3z",
  fileSpreadsheet: "M8.5 11.5h7v6h-7zM8.5 14.5h7m-3.5-3v6",
  fileTerminal: "m8.5 12 2.5 2.5L8.5 17m5 0h2.5",
  fileKey: "M12.8 14a2 2 0 1 0-2.8-2.8 2 2 0 0 0 2.8 2.8Zm0 0 3 3m-1.5-1.5 1.2-1.2",
  filePdf: "M8.5 16.7c2.6-1.1 4.9-4.6 4.6-6.1-.1-.5-.7-.4-.8.2-.4 2.7 2 5 3.8 5.4.6.1.8-.5.2-.7-1.6-.6-5.6.1-7.8 1.2",
};

export function Icon({ name, ...props }: IconProps) {
  const sheetDetail = sheetDetails[name];
  return (
    <svg
      data-icon={name}
      aria-hidden="true"
      fill="none"
      height="18"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.8"
      viewBox={centeredViewBoxes[name] ?? "0 0 24 24"}
      width="18"
      {...props}
    >
      {name === "undock" ? <><path d="M6 17H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h13a1 1 0 0 1 1 1v2M3 7h15" /><rect x="8" y="10" width="13" height="10" rx="1.2" /><path d="M8 13h13" /></> : null}
      {name === "fileAdd" ? <><path d="M13 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h7M13 3v6h6l-6-6ZM19 13v8m-4-4h8" /></> : null}
      {name === "folderAdd" ? <><path d="M13 20H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h4l2 3h8a2 2 0 0 1 2 2v3M18 14v8m-4-4h8" /></> : null}
      {name === "locate" ? <><circle cx="12" cy="12" r="6" /><circle cx="12" cy="12" r="1.5" /><path d="M12 2v4m0 12v4M2 12h4m12 0h4" /></> : null}
      {name === "refreshCw" ? <><path d="M20 7a8 8 0 0 0-13.7-1L3 9m0-5v5h5M4 17a8 8 0 0 0 13.7 1L21 15m0 5v-5h-5" /></> : null}
      {name === "eyeOff" ? <><path d="m3 3 18 18M10.6 6.1 12 6c5.9 0 9.2 6 9.2 6a18 18 0 0 1-2.5 3.2M6.3 6.4A20 20 0 0 0 2.8 12s3.3 6 9.2 6a12 12 0 0 0 5-1.1M10.1 10.1a2.7 2.7 0 0 0 3.8 3.8" /></> : null}
      {name === "editor" ? <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 9h18M7 13h4m-4 3h2m5.5-1.5 3-3 2 2-3 3-3 1z" /></> : null}
      {name === "saveAll" ? <><path d="M6 3h12l3 3v12H6zM9 3v6h8V3M10 18v-6h7v6M3 7v14h14" /></> : null}
      {name === "saveAs" ? <><path d="M13 21H4V3h13l3 3v5M7 3v6h9V3M8 20v-7h4m2 5 5-5 2 2-5 5-3 1z" /></> : null}
      {name === "compare" ? <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M12 4v16M6 9h3m-3 4h3m6-3h3m-3 4h3" /></> : null}
      {name === "selection" ? <><path d="M8 3H4v4m12-4h4v4M4 16v5h4m12-5v5h-4M4 11v1m7-9h2m-2 18h2m7-10v1M9 8v8m6-8v8M7 8h4m2 8h4" /></> : null}
      {name === "windowGlobe" ? (
        <>
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <path d="M3 9h18M6 6.5h1M9 6.5h1" />
          <circle cx="12" cy="14.5" r="3.5" />
          <ellipse cx="12" cy="14.5" rx="1.5" ry="3.5" />
          <path d="M8.5 14.5h7" />
        </>
      ) : null}
      {name === "globe" ? <>
        <circle cx="12" cy="12" r="9" /><ellipse cx="12" cy="12" rx="4" ry="9" /><path d="M3 12h18" />
      </> : null}
      {name === "monitor" ? (
        <>
          <rect height="12" rx="2" width="18" x="3" y="4" />
          <path d="M8 20h8M12 16v4" />
        </>
      ) : null}
      {name === "ellipsis" ? <>
        <circle cx="5" cy="12" r="1" />
        <circle cx="12" cy="12" r="1" />
        <circle cx="19" cy="12" r="1" />
      </> : null}
      {name === "arrowLeft" ? <path d="M19 12H5m6-6-6 6 6 6" /> : null}
      {name === "fileInput" ? (
        <>
          <path d="M8 8V4a1 1 0 0 1 1-1h6l5 5v12a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1v-2M15 3v5h5" />
          <path d="M3 13h11m-4-4 4 4-4 4" />
        </>
      ) : null}
      {name === "arrowRight" ? <path d="M5 12h14m-6-6 6 6-6 6" /> : null}
      {name === "microphone" ? (
        <>
          <rect x="9" y="2" width="6" height="13" rx="3" />
          <path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M9 22h6" />
        </>
      ) : null}
      {name === "clock" ? (
        <>
          <circle cx="12" cy="12" r="8.5" />
          <path d="M12 7v5l3.5 2" />
        </>
      ) : null}
      {name === "edit" ? (
        <>
          <path d="M12 20h9" />
          <path d="m16.5 3.5 4 4L8 20H4v-4L16.5 3.5Z" />
        </>
      ) : null}
      {name === "eye" ? (
        <>
          <path d="M2.8 12s3.3-6 9.2-6 9.2 6 9.2 6-3.3 6-9.2 6-9.2-6-9.2-6Z" />
          <circle cx="12" cy="12" r="2.7" />
        </>
      ) : null}
      {name === "moon" ? <path d="M20 15.4A8 8 0 0 1 8.6 4 7 7 0 1 0 20 15.4Z" /> : null}
      {name === "play" ? <path d="m8 5 11 7-11 7V5Z" /> : null}
      {name === "pause" ? <path d="M9 5v14M15 5v14" /> : null}
      {name === "minus" ? <path d="M5 12h14"/> : null}
      {name === "undo" ? <><path d="M9 5 4 10l5 5M4 10h10a6 6 0 0 1 0 12"/></> : null}
      {name === "plus" ? <path d="M12 5v14M5 12h14" /> : null}
      {name === "settings" ? (
        <>
          <path d="M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z" />
          <path d="M11.12 3.04 L12.88 3.04 L14.03 5.30 L15.30 5.83 L17.71 5.04 L18.96 6.29 L18.17 8.70 L18.70 9.97 L20.96 11.12 L20.96 12.88 L18.70 14.03 L18.17 15.30 L18.96 17.71 L17.71 18.96 L15.30 18.17 L14.03 18.70 L12.88 20.96 L11.12 20.96 L9.97 18.70 L8.70 18.17 L6.29 18.96 L5.04 17.71 L5.83 15.30 L5.30 14.03 L3.04 12.88 L3.04 11.12 L5.30 9.97 L5.83 8.70 L5.04 6.29 L6.29 5.04 L8.70 5.83 L9.97 5.30Z" />
        </>
      ) : null}
      {name === "lock" ? (
        <>
          <rect height="10" rx="1.5" width="13" x="5.5" y="10" />
          <path d="M8.5 10V7.5a3.5 3.5 0 0 1 7 0V10" />
          <path d="M12 14.5v2" />
        </>
      ) : null}
      {name === "ssh" ? (
        <>
          <rect height="14" rx="2.5" width="18" x="3" y="5" />
          <path d="M7 9h10M8 13h3M13 13h3" />
        </>
      ) : null}
      {name === "server" ? (
        <>
          <rect height="6" rx="1.5" width="18" x="3" y="4" />
          <rect height="6" rx="1.5" width="18" x="3" y="14" />
          <path d="M7 7h.01M7 17h.01M11 7h6M11 17h6" />
        </>
      ) : null}
      {name === "serverFolder" ? (
        <>
          <rect x="3" y="4" width="18" height="6" rx="1.5" />
          <path d="M6.5 7h.01M10 7h7.5M3 13.5v4A1.5 1.5 0 0 0 4.5 19H6" />
          <path fill="var(--icon-wash, none)" d="M9 14a1 1 0 0 1 1-1h3l1.4 1.5H20a1 1 0 0 1 1 1V20a1 1 0 0 1-1 1H10a1 1 0 0 1-1-1z" />
        </>
      ) : null}
      {/* Outline adaptation of the JumpServer layered hexagon mark:
          https://download.jumpserver.org/images/jumpserver-logo.svg */}
      {name === "stackedHexagon" ? (
        <g strokeWidth="1.5">
          <path d="m12 2 8.5 5v10L12 22l-8.5-5V7L12 2Z" />
          <path d="m12 5-5 3 7 4-2 1-7-4M17 9l-7-4M19 11l-7 4-7-4M19 15l-7 4-7-4" />
        </g>
      ) : null}
      {name === "linux" ? (
        <>
          <path d="M8 10.5c0-3 1.8-5.5 4-5.5s4 2.5 4 5.5v3.2c0 3.5-1.8 6.3-4 6.3s-4-2.8-4-6.3v-3.2Z" />
          <path d="M8.5 14 5 17.5M15.5 14l3.5 3.5M9 20l-2 1M15 20l2 1" />
          <path d="M10.2 11.5h.01M13.8 11.5h.01M10.5 15.2h3" />
        </>
      ) : null}
      {name === "centos" ? (
        <>
          <path d="m12 3 6.4 3.7v7.6L12 18l-6.4-3.7V6.7L12 3Z" />
          <path d="M12 3v7m6.4-3.3L12 10 5.6 6.7M12 10v8M5.6 14.3 12 10l6.4 4.3" />
        </>
      ) : null}
      {name === "ubuntu" ? (
        <>
          <circle cx="12" cy="12" r="5.2" />
          <circle cx="12" cy="4.2" r="1.6" />
          <circle cx="5.25" cy="15.9" r="1.6" />
          <circle cx="18.75" cy="15.9" r="1.6" />
          <path d="M10.4 7.1 11.1 5.8M7.6 14.7l-1.4.5M16.4 14.7l1.4.5" />
        </>
      ) : null}
      {name === "windows" ? (
        <>
          <path d="m4 5.2 7-1v7H4v-6Zm9 5.9V3.9l7-1v8.2h-7Zm-9 2h7v7.7l-7-1v-6.7Zm9 0h7v8.2l-7-1v-7.2Z" />
        </>
      ) : null}
      {name === "sun" ? (
        <>
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
        </>
      ) : null}
      {name === "star" ? (
        <path d="m12 3.8 2.45 4.96 5.48.8-3.96 3.86.93 5.45L12 16.3l-4.9 2.57.93-5.45-3.96-3.86 5.48-.8L12 3.8Z" />
      ) : null}
      {name === "system" ? (
        <>
          <rect height="12" rx="2" width="18" x="3" y="4" />
          <path d="M8 20h8M12 16v4M7 8h4M7 11h7" />
        </>
      ) : null}
      {name === "trash" ? (
        <>
          <path d="M3 6h18M9 6V3h6v3" />
          <path d="M5 6v13a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V6M10 10v7M14 10v7" />
        </>
      ) : null}
      {name === "refresh" ? (
        <>
          <path d="M20 11a8 8 0 1 0-.9 4.5" />
          <path d="M20 4v6h-6" />
        </>
      ) : null}
      {name === "minimize" ? <path d="M6 12h12" /> : null}
      {name === "maximize" ? <rect height="13" rx="1.5" width="13" x="5.5" y="5.5" /> : null}
      {name === "restore" ? (
        <>
          <rect height="10" rx="1.5" width="10" x="8" y="8" />
          <path d="M8 8V6.5A1.5 1.5 0 0 1 9.5 5H17a1.5 1.5 0 0 1 1.5 1.5V14a1.5 1.5 0 0 1-1.5 1.5H16" />
        </>
      ) : null}
      {name === "close" ? <path d="M6 6l12 12M18 6 6 18" /> : null}
      {name === "tag" ? (
        <>
          <path d="M3 3h7l11 11-7 7L3 10V3Z" />
          <circle cx="7.5" cy="7.5" r="1" />
        </>
      ) : null}
      {name === "folder" ? (
        <path fill="var(--icon-wash, none)" d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />
      ) : null}
      {name === "folderOpen" ? (
        <>
          <path d="M3 17.5V7a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v2" />
          <path fill="var(--icon-wash, none)" d="M3 18.3 5.2 12a1.5 1.5 0 0 1 1.4-1h14.2a1 1 0 0 1 .9 1.3l-2.2 6A1.8 1.8 0 0 1 17.8 19.5H4a1 1 0 0 1-1-1.2Z" />
        </>
      ) : null}
      {name === "house" ? (
        <>
          <path d="m3 10 9-7 9 7" />
          <path d="M5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9M9 20v-7h6v7" />
        </>
      ) : null}
      {name === "filePlus" ? (
        <>
          <path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8l-5-5Z" />
          <path d="M14 3v5h5M12 11v6M9 14h6" />
        </>
      ) : null}
      {name === "folderPlus" ? (
        <>
          <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />
          <path d="M12 10v6M9 13h6" />
        </>
      ) : null}
      {name === "tree" ? (
        <>
          <rect height="5" rx="1" width="7" x="3" y="3" />
          <rect height="5" rx="1" width="7" x="14" y="10" />
          <rect height="5" rx="1" width="7" x="14" y="17" />
          <path d="M10 5.5h2a2 2 0 0 1 2 2V19" />
          <path d="M14 12.5h-2" />
        </>
      ) : null}
      {name === "filter" ? (
        <path d="M3.5 5h17l-6.6 7.2v5.6L10.1 20v-7.8L3.5 5Z" />
      ) : null}
      {name === "sort" ? (
        <>
          <path d="M7 4v16m-3-3 3 3 3-3" />
          <path d="M14 7h6M14 12h4M14 17h2" />
        </>
      ) : null}
      {name === "columns" ? (
        <>
          <rect height="16" rx="2" width="17" x="3.5" y="4" />
          <path d="M9 4v16M15 4v16" />
        </>
      ) : null}
      {name === "database" ? (
        <>
          <ellipse cx="12" cy="5" rx="8" ry="3" />
          <path d="M4 5v6c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 11v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6" />
        </>
      ) : null}
      {name === "bucket" ? (
        <>
          <path d="M5 7h14l-1.5 13h-11L5 7Z" />
          <path d="M8 7V5a4 4 0 0 1 8 0v2" />
        </>
      ) : null}
      {name === "copy" ? (
        <>
          <rect height="13" rx="2" width="13" x="8" y="8" />
          <path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3" />
        </>
      ) : null}
      {name === "shield" ? (
        <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" />
      ) : null}
      {sheetDetail !== undefined ? (
        <>
          <path fill="var(--icon-wash, none)" d="M7 3h6.5L19 8.5V19a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z" />
          <path d="M13.5 3v4a1.5 1.5 0 0 0 1.5 1.5h4" />
          {sheetDetail ? <path d={sheetDetail} /> : null}
        </>
      ) : null}
      {name === "download" ? (
        <>
          <path d="M12 4v11" />
          <path d="m7 11 5 5 5-5" />
          <path d="M5 20h14" />
        </>
      ) : null}
      {name === "save" ? (
        <>
          <path d="M5 3h12l3 3v15H5V3Z" />
          <path d="M8 3v6h8V3M8 21v-7h8v7" />
        </>
      ) : null}
      {name === "upload" ? (
        <>
          <path d="M12 20V9" />
          <path d="m7 13 5-5 5 5" />
          <path d="M5 4h14" />
        </>
      ) : null}
      {/* Port forwarding: traffic routed between two endpoints. */}
      {name === "forward" ? (
        <>
          <circle cx="6" cy="19" r="3" />
          <circle cx="18" cy="5" r="3" />
          <path d="M9 19h6.5a3.5 3.5 0 0 0 0-7h-6a3.5 3.5 0 0 1 0-7H15" />
        </>
      ) : null}
      {name === "arrowUp" ? (
        <>
          <path d="M12 20V6" />
          <path d="m6 12 6-6 6 6" />
        </>
      ) : null}
      {name === "chevron-right" ? <path d="m9 6 6 6-6 6" /> : null}
      {name === "chevrons-right" ? <path d="m6 6 6 6-6 6m6-12 6 6-6 6" /> : null}
      {name === "chevron-down" ? <path d="m6 9 6 6 6-6" /> : null}
      {name === "expand-all" ? (
        <>
          <path d="M6.75 8.25 12 3l5.25 5.25" />
          <path d="M6.75 15.75 12 21l5.25-5.25" />
        </>
      ) : null}
      {name === "collapse-all" ? (
        <>
          <path d="M6.75 3.75 12 9l5.25-5.25" />
          <path d="M6.75 20.25 12 15l5.25 5.25" />
        </>
      ) : null}
      {name === "check" ? <path d="m5 12 5 5 9-11" /> : null}
      {name === "send" ? (
        <>
          <path d="M4.5 12 20 4l-3.5 16-4.5-6-7.5-2Z" />
          <path d="m12 13 4.5-9" />
        </>
      ) : null}
      {name === "stop" ? <rect height="10" rx="1.5" width="10" x="7" y="7" /> : null}
      {name === "arrowIntoWindow" ? (
        <>
          <path d="M20 4 10 14M10 8v6h6" />
          <path d="M18 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h5" />
        </>
      ) : null}
      {name === "externalWindow" ? (
        <>
          <path d="M14 4h6v6" />
          <path d="M20 4 12 12" />
          <path d="M18 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h5" />
        </>
      ) : null}
      {/* AI assistant: a bot head. */}
      {name === "bot" ? (
        <>
          <rect height="11" rx="3" width="16" x="4" y="8" />
          <path d="M12 4.8V8" />
          <circle cx="12" cy="3.4" r="1.4" />
          <path d="M2 13.5h1.5M20.5 13.5H22" />
          <path d="M9.5 12.5h.01M14.5 12.5h.01M9.5 16h5" />
        </>
      ) : null}
      {name === "terminalTool" ? (
        <>
          <rect height="15" rx="2" width="18" x="3" y="4.5" />
          <path d="m7 9 3 3-3 3M12.5 15h4" />
        </>
      ) : null}
      {name === "pin" ? (
        <>
          <path d="M12 17v5" />
          <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1v3.76z" />
        </>
      ) : null}
      {name === "info" ? (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 11v5" />
          <path d="M12 8h.01" />
        </>
      ) : null}
      {/* Active sessions: a hub radiating to live nodes. */}
      {name === "sessions" ? (
        <>
          <circle cx="12" cy="12" r="2.6" />
          <circle cx="5" cy="5.5" r="2" />
          <circle cx="19" cy="5.5" r="2" />
          <circle cx="12" cy="20" r="2" />
          <path d="m6.5 7 3.6 3.3M17.5 7l-3.6 3.3M12 14.6V18" />
        </>
      ) : null}
      {/* Saved connections: a stack of server racks. */}
      {name === "connections" ? (
        <>
          <rect height="7" rx="2" width="18" x="3" y="4" />
          <rect height="7" rx="2" width="18" x="3" y="13" />
          <path d="M7 7.5h.01M7 16.5h.01M11 7.5h6M11 16.5h6" />
        </>
      ) : null}
      {name === "mcp" ? (
        <path d="M9 3v5m6-5v5M5 8h14M6 8v3a6 6 0 0 0 12 0V8m-6 9v4" />
      ) : null}
      {/* Host tools: a toolbox. */}
      {name === "toolbox" ? (
        <>
          <path d="M3 10a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-8Z" />
          <path d="M9 8V6a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2" />
          <path d="M3 13h18M10.5 13v2.5h3V13" />
        </>
      ) : null}
      {name === "gauge" ? (
        <>
          <path d="m12 14 4-4" />
          <path d="M3.34 19a10 10 0 1 1 17.32 0" />
        </>
      ) : null}
      {name === "gitBranch" ? (
        <>
          <path d="M6 3v12" />
          <circle cx="18" cy="6" r="3" />
          <circle cx="6" cy="18" r="3" />
          <path d="M18 9a9 9 0 0 1-9 9" />
        </>
      ) : null}
      {name === "bell" ? (
        <>
          <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
          <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
        </>
      ) : null}
      {name === "panelLeft" || name === "panelLeftOpen" || name === "panelLeftClose" ? (
        <>
          <rect height="18" rx="2" width="18" x="3" y="3" />
          <path d="M9 3v18" />
          {name === "panelLeftOpen" ? <path d="m14 9 3 3-3 3" /> : null}
          {name === "panelLeftClose" ? <path d="m17 9-3 3 3 3" /> : null}
        </>
      ) : null}
      {name === "panelRight" ? (
        <>
          <rect height="18" rx="2" width="18" x="3" y="3" />
          <path d="M15 3v18" />
        </>
      ) : null}
      {name === "panelTop" ? (
        <>
          <rect height="18" rx="2" width="18" x="3" y="3" />
          <path d="M3 9h18" />
        </>
      ) : null}
      {name === "panelBottom" ? (
        <>
          <rect height="18" rx="2" width="18" x="3" y="3" />
          <path d="M3 15h18" />
        </>
      ) : null}
      {name === "zap" ? <path d="M13 2 3 14h9l-1 8 10-12h-9l1-8Z" /> : null}
      {name === "search" ? (
        <>
          <circle cx="11" cy="11" r="7" />
          <path d="m21 21-4.3-4.3" />
        </>
      ) : null}
      {name === "command" ? (
        <path d="M15 6v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3V6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3" />
      ) : null}
      {name === "splitH" ? (
        <>
          <path d="M8 19H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h3" />
          <path d="M16 5h3a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-3" />
          <path d="M12 4v16" />
        </>
      ) : null}
      {name === "splitV" ? (
        <>
          <path d="M19 8V5a2 2 0 0 0-2-2H7a2 2 0 0 0-2 2v3" />
          <path d="M5 16v3a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-3" />
          <path d="M4 12h16" />
        </>
      ) : null}
      {/* Disconnect: a plug pulled apart. */}
      {name === "unplug" ? (
        <>
          <path d="m19 5 3-3" />
          <path d="m2 22 3-3" />
          <path d="M6.3 20.3a2.4 2.4 0 0 0 3.4 0L12 18l-6-6-2.3 2.3a2.4 2.4 0 0 0 0 3.4Z" />
          <path d="M7.5 13.5 10 11" />
          <path d="M10.5 16.5 13 14" />
          <path d="m12 6 6 6 2.3-2.3a2.4 2.4 0 0 0 0-3.4l-2.6-2.6a2.4 2.4 0 0 0-3.4 0Z" />
        </>
      ) : null}
      {name === "power" ? (
        <>
          <path d="M12 2v10" />
          <path d="M18.4 6.6a9 9 0 1 1-12.8 0" />
        </>
      ) : null}
      {name === "arrowDownRight" ? (
        <>
          <path d="m7 7 10 10" />
          <path d="M17 7v10H7" />
        </>
      ) : null}
      {name === "api" ? (
        <>
          <rect x="3" y="3" width="6" height="6" rx="1.5" />
          <rect x="15" y="15" width="6" height="6" rx="1.5" />
          <path d="M9 6h6a3 3 0 0 1 3 3v6M15 18H9a3 3 0 0 1-3-3V9" />
        </>
      ) : null}
      {name === "code" ? (
        <>
          <path d="m16 18 6-6-6-6" />
          <path d="m8 6-6 6 6 6" />
        </>
      ) : null}
    </svg>
  );
}

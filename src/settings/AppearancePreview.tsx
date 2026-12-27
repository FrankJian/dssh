import type { CSSProperties } from "react";
import type { TerminalColors } from "../terminal/themes/types";
import { hexToRgbTriplet } from "../terminal/themes/resolve";
import { supportsTerminalWallpaperGlass } from "../terminal/wallpaperGlass";
import { TerminalColorPreview } from "./TerminalColorSettings";

export function AppearancePreview({ colors, fontFamily, fontSize, image, imagePath, opacity, glass, blur }: {
  colors: TerminalColors; fontFamily: string; fontSize: number;
  image: string | null; imagePath: string; opacity: number; glass: boolean; blur: number;
}) {
  const wallpaper = Boolean(image) && glass && supportsTerminalWallpaperGlass();
  return <section className="appearance-preview" aria-label="外观实时预览" style={{
    "--preview-image": wallpaper ? `url("${image}")` : "none",
    "--preview-surface": `rgb(${hexToRgbTriplet(colors.background)} / ${opacity}%)`,
    "--preview-blur": `${wallpaper ? blur : 0}px`,
    "--preview-solid": colors.background,
    "--preview-height": `${Math.max(166, fontSize * 14 + 12)}px`,
  } as CSSProperties}>
    <div className="appearance-preview__toolbar">
      <span className="appearance-preview__mark" aria-hidden="true" />
      <strong>Duo SSH</strong><span>实时预览</span>
      <span className="appearance-preview__status">已连接</span>
    </div>
    <div className="appearance-preview__body">
      <div className="appearance-preview__wallpaper" aria-hidden="true" />
      <div className="appearance-preview__terminal" aria-label="终端配色预览">
        <TerminalColorPreview colors={colors} fontFamily={fontFamily} fontSize={fontSize} transparent />
      </div>
    </div>
    <p className="appearance-preview__caption">应用配色 · 终端配色 · 背景与磨砂
      <span>{imagePath && !image ? "图片未加载，使用应用背景" : "本地示例 · 不连接服务器"}</span>
    </p>
  </section>;
}

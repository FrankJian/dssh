import { Button } from "../ui/Button";

interface FileTransferProgressProps {
  direction: "upload" | "download" | "copy" | "delete";
  name: string;
  transferred: number;
  total: number | null;
  detail?: string;
  onCancel: () => void;
}

/** Kept outside scrolling file content so progress and cancellation stay reachable. */
export function FileTransferProgress({ direction, name, transferred, total, detail, onCancel }: FileTransferProgressProps) {
  const known = total !== null && total > 0;
  const percentage = known ? Math.min(100, Math.max(0, Math.floor(transferred / total * 100))) : undefined;
  const action = { upload: "上传", download: "下载", copy: "复制", delete: "删除" }[direction];
  return (
    <section className="file-transfer-progress" aria-label={`正在${action}`}>
      <span className="file-transfer-progress__name" title={name}>正在{action}：{name}</span>
      <Button variant="ghost" onClick={onCancel}>取消{direction === "delete" ? "删除" : "传输"}</Button>
      <div className="file-transfer-progress__details">
        <span>{direction === "delete" ? `${transferred}${total === null ? "" : ` / ${total}`} 项` : `${formatBytes(transferred)}${total === null ? "" : ` / ${formatBytes(total)}`}`}{detail ? ` · ${detail}` : ""}</span>
        <span>{percentage === undefined ? "处理中…" : `${percentage}%`}</span>
      </div>
      <progress aria-label={`当前${action}进度`} max={100} value={percentage} />
    </section>
  );
}

function formatBytes(bytes: number): string {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let value = Math.max(0, bytes);
  let index = 0;
  while (value >= 1024 && index < units.length - 1) { value /= 1024; index += 1; }
  return `${value.toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

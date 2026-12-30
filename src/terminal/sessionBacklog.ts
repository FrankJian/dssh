import { RETAINED_OUTPUT_CHARS } from "../settings/settings.ts";

// Pack small transport fragments once, without changing their eviction boundaries.
// At most one partially consumed block is retained at the front of each session.
const BLOCK_SIZE = 256;
interface PackedBlock {
  text: string;
  lengths: Uint8Array;
  index: number;
  offset: number;
}

export interface SessionBacklog {
  chunks: (string | PackedBlock)[];
  head: number;
  length: number;
  smallTail: number;
}

export function createBacklog(initial?: string): SessionBacklog {
  return { chunks: initial ? [initial] : [], head: 0, length: initial?.length ?? 0, smallTail: 0 };
}

export function appendToBacklog(backlog: SessionBacklog, data: string) {
  if (!data) return;
  const chunks = backlog.chunks;
  chunks.push(data);
  backlog.length += data.length;
  backlog.smallTail = data.length <= 255 ? backlog.smallTail + 1 : 0;
  // Even a full block is smaller than the retention limit, so its members
  // are still live and have never been partially evicted.
  if (backlog.smallTail === BLOCK_SIZE) {
    const start = chunks.length - BLOCK_SIZE;
    const tail = chunks.slice(start) as string[];
    const lengths = new Uint8Array(BLOCK_SIZE);
    for (let i = 0; i < BLOCK_SIZE; i++) lengths[i] = tail[i].length;
    chunks.length = start;
    chunks.push({ text: tail.join(""), lengths, index: 0, offset: 0 });
    backlog.smallTail = 0;
  }

  while (backlog.length > RETAINED_OUTPUT_CHARS) {
    const oldest = chunks[backlog.head];
    const size = typeof oldest === "string" ? oldest.length : oldest.lengths[oldest.index];
    if (backlog.length - size < RETAINED_OUTPUT_CHARS) break;
    backlog.length -= size;
    if (typeof oldest !== "string") {
      oldest.offset += size;
      if (++oldest.index < oldest.lengths.length) continue;
    }
    chunks[backlog.head++] = "";
  }
  if (backlog.head >= 256 && backlog.head * 2 >= chunks.length) {
    backlog.chunks = chunks.slice(backlog.head);
    backlog.head = 0;
  }
}

export function readBacklog(backlog: SessionBacklog): string {
  const parts: string[] = [];
  for (let i = backlog.head; i < backlog.chunks.length; i++) {
    const chunk = backlog.chunks[i];
    parts.push(typeof chunk === "string" ? chunk : chunk.text.slice(chunk.offset));
  }
  return parts.join("");
}

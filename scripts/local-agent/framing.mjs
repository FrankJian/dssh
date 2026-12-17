/** Bounded UTF-8 JSON-line framing. A split multibyte character stays intact. */
export function readLines(stream, onLine, onError, limit = 1024 * 1024) {
  let chunks = [];
  let length = 0;
  let failed = false;
  const fail = (error) => {
    if (failed) return;
    failed = true;
    chunks = [];
    onError(error);
  };
  stream.on("data", (value) => {
    if (failed) return;
    const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value);
    let start = 0;
    for (let index = 0; index <= bytes.length; index++) {
      if (index < bytes.length && bytes[index] !== 10) continue;
      const part = bytes.subarray(start, index);
      if (length + part.length > limit) return fail(new Error("协议帧超过限制"));
      if (part.length) { chunks.push(part); length += part.length; }
      if (index < bytes.length) {
        const line = Buffer.concat(chunks, length).toString("utf8").replace(/\r$/, "");
        chunks = []; length = 0;
        if (line) onLine(line);
      }
      start = index + 1;
    }
  });
  stream.on("end", () => { if (length) fail(new Error("协议帧未完整结束")); });
  stream.on("error", fail);
}

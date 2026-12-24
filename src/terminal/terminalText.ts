/** Track the shell's code-point edits without leaving half of a UTF-16 pair. */
export function dropLastCodePoint(value: string): string {
  const last = value.length - 1;
  return value.slice(0, last > 0 && value.codePointAt(last - 1)! > 0xffff ? last - 1 : Math.max(0, last));
}

/** Keep the tracker bounded even when one paste is many megabytes. */
export function appendTail(previous: string, text: string, limit: number): string {
  if (text.length + previous.length <= limit) return previous + text;
  const source = text.length >= limit ? text : previous + text;
  const start = source.length - limit;
  const first = source.charCodeAt(start);
  return source.slice(first >= 0xdc00 && first <= 0xdfff ? start + 1 : start);
}

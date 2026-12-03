/** Compare JSON DTO values, treating omitted optional fields like undefined. */
function sameValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length
      && left.every((value, index) => sameValue(value, right[index]));
  }
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  const a = left as Record<string, unknown>;
  const b = right as Record<string, unknown>;
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every(key => sameValue(a[key], b[key]));
}

/** Reuse unchanged records and the list itself across deserialized IPC snapshots. */
export function reconcileRecords<T extends { id: string }>(previous: T[], incoming: T[]): T[] {
  const byId = new Map(previous.map(record => [record.id, record]));
  const next = incoming.map(record => {
    const existing = byId.get(record.id);
    return existing && sameValue(existing, record) ? existing : record;
  });
  return next.length === previous.length && next.every((record, index) => record === previous[index]) ? previous : next;
}

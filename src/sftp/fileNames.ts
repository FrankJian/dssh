/** A name field identifies one child, never a path to another directory. */
export function validFileName(name: string): boolean {
  const trimmed = name.trim();
  return Boolean(trimmed && ![".", ".."].includes(trimmed) && !/[\\/\0]/.test(trimmed));
}

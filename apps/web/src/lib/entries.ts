const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

/**
 * `list` with one entry added (`original` null), replaced, or removed (`next`
 * null). Null when `original` is no longer in the list: somebody else changed
 * it, and saving would hit the wrong entry.
 */
export function withEntry<T>(
  list: readonly T[],
  original: T | null,
  next: T | null,
): T[] | null {
  if (original === null) return next === null ? [...list] : [...list, next];
  const at = list.findIndex((entry) => same(entry, original));
  if (at < 0) return null;
  return next === null ? list.toSpliced(at, 1) : list.with(at, next);
}

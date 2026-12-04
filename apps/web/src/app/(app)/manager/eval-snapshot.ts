/**
 * Merge a server snapshot of eval examples into the client's current list.
 *
 * Eval examples are only ever upserted or resolved, never deleted, and every
 * row carries updatedAt. A router.refresh() started before a promote can land
 * after it, so its snapshot may be missing the example the user just added or
 * hold an older version of it. Keeping the newer row per key means a stale
 * snapshot can never erase a newer local change, while a genuinely newer server
 * row still wins.
 */
export function mergeEvalSnapshot<T extends { updatedAt: string }>(
  current: T[] | null,
  snapshot: T[] | null,
  keyOf: (item: T) => string
): T[] | null {
  if (snapshot === null) return null;
  if (current === null) return snapshot;
  const merged = new Map<string, T>();
  for (const item of snapshot) merged.set(keyOf(item), item);
  for (const item of current) {
    const key = keyOf(item);
    const fromServer = merged.get(key);
    if (!fromServer || Date.parse(item.updatedAt) > Date.parse(fromServer.updatedAt)) merged.set(key, item);
  }
  return Array.from(merged.values());
}

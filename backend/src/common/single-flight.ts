/**
 * Small in-process cache with single-flight: while a value is being built, every caller waits for
 * the same promise instead of starting its own copy of the work (no stampede on expiry or restart).
 */
const entries = new Map<string, { at: number; ttl?: number; value?: unknown; pending?: Promise<unknown> }>();
const MAX_ENTRIES = 500;

type CachedOpts<T> = {
  /** A failed refresh keeps serving the last good value instead of throwing. */
  staleOnError?: boolean;
  /** Shorter (or longer) life for one particular value, e.g. a degraded build; undefined keeps `ttlMs`. */
  ttlFor?: (value: T) => number | undefined;
};

export async function cached<T>(key: string, ttlMs: number, build: () => Promise<T>, opts?: CachedOpts<T>): Promise<T> {
  const now = Date.now();
  const e = entries.get(key);
  if (e && e.value !== undefined && now - e.at < (e.ttl ?? ttlMs)) return e.value as T;
  if (e?.pending) return e.pending as Promise<T>;
  const pending = build().then(
    (value) => {
      entries.set(key, { at: Date.now(), ttl: opts?.ttlFor?.(value), value });
      return value;
    },
    (err) => {
      const cur = entries.get(key);
      if (cur?.pending === pending) {
        if (cur.value !== undefined) entries.set(key, { at: cur.at, ttl: cur.ttl, value: cur.value });
        else entries.delete(key);
      }
      // staleOnError: a failed refresh keeps serving the last good value (still expired, so the next call retries).
      if (opts?.staleOnError && e?.value !== undefined) return e.value as T;
      throw err;
    },
  );
  entries.set(key, { at: e?.at ?? 0, ttl: e?.ttl, value: e?.value, pending });
  if (entries.size > MAX_ENTRIES) {
    for (const [k, v] of entries) {
      if (!v.pending) entries.delete(k);
      if (entries.size <= MAX_ENTRIES / 2) break;
    }
  }
  return pending;
}

/** Drops cached values whose key starts with `prefix` (after an admin change). */
export function invalidateCached(prefix: string) {
  for (const k of entries.keys()) if (k.startsWith(prefix)) entries.delete(k);
}

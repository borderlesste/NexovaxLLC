import 'server-only';
import { unstable_cache } from 'next/cache';
import { after } from 'next/server';

const API = process.env.API_INTERNAL_URL ?? 'http://localhost:4000';

/**
 * One GET to the API, with its own time limit and one retry when the connection drops
 * ("other side closed" on a reused connection). A timeout is not retried: the page must not wait twice.
 * Throws on any failure or non-200 answer, so a cache never stores a failed answer.
 */
export function apiJson<T>(path: string, headers: Record<string, string>, timeoutMs: number): Promise<T> {
  const call = fetchApiJson<T>(path, headers, timeoutMs);
  // A stale cache entry is refreshed in the background, sometimes after Next has already handed its pending
  // work to Vercel. Vercel then pauses the function with this call still open; on the next visit its time
  // limit has long passed and it fails at once ("TimeoutError" in under 0.5 s). Keep the function awake
  // until the call ends. Outside a request (build) there is nothing to keep awake.
  try {
    after(call.catch(() => undefined));
  } catch {
    /* no request scope */
  }
  return call;
}

async function fetchApiJson<T>(path: string, headers: Record<string, string>, timeoutMs: number): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(`${API}/api${path}`, { cache: 'no-store', headers, signal: AbortSignal.timeout(timeoutMs) });
      if (res.status !== 200) throw new Error(`API ${res.status} on GET ${path}`);
      return (await res.json()) as T;
    } catch (e) {
      const timedOut = (e as Error)?.name === 'TimeoutError' || (e as Error)?.name === 'AbortError';
      const dropped = (e as Error)?.name === 'TypeError'; // undici: "fetch failed" (socket closed, reset, refused)
      if (attempt >= 2 || timedOut || !dropped) throw e;
      await new Promise((r) => setTimeout(r, 250));
    }
  }
}

/**
 * Cached GET to the API, kept `revalidate` seconds (0: not cached). Next's own fetch cache drops the
 * AbortSignal when it refreshes a stale entry in the background, so a hanging API held that refresh for
 * 300 s and logged "fetch failed". unstable_cache runs our function instead, with its time limit intact;
 * when a refresh fails, the previous answer stays in the cache.
 */
export function cachedApiJson<T>(path: string, headers: Record<string, string>, revalidate: number, timeoutMs: number): Promise<T> {
  if (revalidate <= 0) return apiJson<T>(path, headers, timeoutMs);
  const key = ['api-json', path, JSON.stringify(headers)];
  return unstable_cache(() => apiJson<T>(path, headers, timeoutMs), key, { revalidate })();
}

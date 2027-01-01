import 'server-only';
import http from 'node:http';
import https from 'node:https';
import { unstable_cache } from 'next/cache';
import { after } from 'next/server';

const API = process.env.API_INTERNAL_URL ?? 'http://localhost:4000';

/**
 * Connections to the API are kept open between calls while the site is busy, and dropped after a quiet
 * spell. On Vercel an idle instance is paused; a connection kept from before the pause can be dead without
 * the function knowing, and a call sent on it waits for its whole time limit while nothing reaches the API
 * (19/12: 8 TimeoutError in 3 visits after 7 quiet minutes, no matching request in the API's log). So after
 * IDLE_RESET_MS without a call, the next call opens a fresh connection. Date.now() also counts the paused time.
 */
const IDLE_RESET_MS = 15_000;
const API_IS_HTTPS = API.startsWith('https:');
let agent: http.Agent | null = null;
let lastUse = 0;

function apiAgent(): { agent: http.Agent; idleMs: number } {
  const now = Date.now();
  const idleMs = lastUse ? now - lastUse : 0;
  if (agent && idleMs > IDLE_RESET_MS) {
    agent.destroy();
    agent = null;
  }
  lastUse = now;
  agent ??= API_IS_HTTPS ? new https.Agent({ keepAlive: true }) : new http.Agent({ keepAlive: true });
  return { agent, idleMs };
}

/** The API answered, but not with 200: `status` tells «it does not exist» (404) from «it failed». */
export class ApiStatusError extends Error {
  constructor(
    public status: number,
    path: string,
  ) {
    super(`API ${status} on GET ${path}`);
  }
}

/**
 * Who is opening the page (browser or robot), so that Admin → Capacidad can tell visitors from robots: to the API every
 * call made here looks like ours. Always sent, even empty: that is how the API knows that it comes from this server.
 */
const VISITOR_AGENT = 'x-nx-visitor-agent';
/** Header values are plain ASCII, and the start is enough to know who it is. */
const agentValue = (v: string | null | undefined) => (v ?? '').replace(/[^\x20-\x7e]/g, '').slice(0, 300);

/** GET + JSON over node:http(s), so we control which connection a call uses (fetch keeps its own pool). */
function getJson<T>(path: string, headers: Record<string, string>, timeoutMs: number, visitor?: string | null): Promise<T> {
  const { agent: a, idleMs } = apiAgent();
  const started = Date.now();
  return new Promise<T>((resolve, reject) => {
    const req = (API_IS_HTTPS ? https : http).get(
      `${API}/api${path}`,
      { headers: { accept: 'application/json', ...headers, [VISITOR_AGENT]: agentValue(visitor) }, agent: a, signal: AbortSignal.timeout(timeoutMs) },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          reject(new ApiStatusError(res.statusCode ?? 0, path));
          return;
        }
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('error', reject);
        res.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as T);
          } catch (e) {
            reject(e);
          }
        });
      },
    );
    req.on('error', (e) => {
      if (isTimeout(e)) {
        // Says which connection the call waited on, so a repeat shows whether a kept connection was dead.
        console.warn(
          `[api] GET ${path} timed out after ${Date.now() - started} ms (reused connection: ${req.reusedSocket ? 'yes' : 'no'}, idle before: ${Math.round(idleMs / 1000)} s)`,
        );
      }
      reject(e);
    });
  }).finally(() => {
    lastUse = Date.now();
  });
}

function isTimeout(e: unknown): boolean {
  const err = e as { name?: string; cause?: { name?: string } } | null;
  return err?.name === 'TimeoutError' || err?.name === 'AbortError' || err?.cause?.name === 'TimeoutError';
}

/** A connection that dropped under the call ("socket hang up", reset, refused): safe to try once more. */
function isDropped(e: unknown): boolean {
  const code = (e as { code?: string } | null)?.code;
  return code === 'ECONNRESET' || code === 'EPIPE' || code === 'ECONNREFUSED';
}

/**
 * One GET to the API, with its own time limit and one retry when the connection drops
 * (reset on a reused connection). A timeout is not retried: the page must not wait twice.
 * Throws on any failure or non-200 answer, so a cache never stores a failed answer.
 */
export function apiJson<T>(path: string, headers: Record<string, string>, timeoutMs: number, visitor?: string | null): Promise<T> {
  const call = fetchApiJson<T>(path, headers, timeoutMs, visitor);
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

async function fetchApiJson<T>(path: string, headers: Record<string, string>, timeoutMs: number, visitor?: string | null): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await getJson<T>(path, headers, timeoutMs, visitor);
    } catch (e) {
      if (attempt >= 2 || isTimeout(e) || !isDropped(e)) throw e;
      await new Promise((r) => setTimeout(r, 250));
    }
  }
}

/**
 * Cached GET to the API, kept `revalidate` seconds (0: not cached). Next's own fetch cache drops the
 * AbortSignal when it refreshes a stale entry in the background, so a hanging API held that refresh for
 * 300 s and logged "fetch failed". unstable_cache runs our function instead, with its time limit intact;
 * when a refresh fails, the previous answer stays in the cache.
 * `visitor` (user agent) is not part of the key: the answer is the same for everybody.
 */
export function cachedApiJson<T>(path: string, headers: Record<string, string>, revalidate: number, timeoutMs: number, visitor?: string | null): Promise<T> {
  if (revalidate <= 0) return apiJson<T>(path, headers, timeoutMs, visitor);
  const key = ['api-json', path, JSON.stringify(headers)];
  return unstable_cache(() => apiJson<T>(path, headers, timeoutMs, visitor), key, { revalidate })();
}

import 'server-only';
import { headers } from 'next/headers';
import { getServerLocale } from './i18n/server';
import { ApiStatusError, cachedApiJson } from './server-fetch';

/** A sleeping or failing API must not hang the page render (Vercel kills functions after 300 s). */
export const SERVER_API_TIMEOUT_MS = 8000;

/** Paths carry values from the page URL (slugs): never let them climb to another API route. */
const climbs = (path: string) => /(^|\/)(\.|%2e){1,2}(\/|$|\?)/i.test(path) || path.includes('\\');

/**
 * Server-side fetch for public catalog data (SSR), in the request language. Null when the API says that it does
 * not exist (404); throws when the API fails or takes too long. For pages that live or die by this answer: a
 * failure must never look like «página no encontrada», neither to people nor to search engines.
 */
export async function serverFind<T = any>(path: string, revalidate = 30): Promise<T | null> {
  if (climbs(path)) return null;
  try {
    const locale = await getServerLocale();
    const visitor = (await headers()).get('user-agent');
    return await cachedApiJson<T>(path, { 'x-locale': locale }, revalidate, SERVER_API_TIMEOUT_MS, visitor);
  } catch (e) {
    if (e instanceof ApiStatusError && e.status === 404) return null;
    throw e;
  }
}

/** Same, but null on any failure too: for data the page can do without. */
export async function serverGet<T = any>(path: string, revalidate = 30): Promise<T | null> {
  try {
    return await serverFind<T>(path, revalidate);
  } catch {
    return null;
  }
}

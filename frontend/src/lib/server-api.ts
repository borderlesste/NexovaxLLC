import 'server-only';
import { getServerLocale } from './i18n/server';
import { cachedApiJson } from './server-fetch';

/** A sleeping or failing API must not hang the page render (Vercel kills functions after 300 s). */
export const SERVER_API_TIMEOUT_MS = 8000;

/** Server-side fetch for public catalog data (SSR), in the request language. */
export async function serverGet<T = any>(path: string, revalidate = 30): Promise<T | null> {
  // Paths carry values from the page URL (slugs): never let them climb to another API route.
  if (/(^|\/)(\.|%2e){1,2}(\/|$|\?)/i.test(path) || path.includes('\\')) return null;
  try {
    const locale = await getServerLocale();
    return await cachedApiJson<T>(path, { 'x-locale': locale }, revalidate, SERVER_API_TIMEOUT_MS);
  } catch {
    return null;
  }
}

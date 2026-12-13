/**
 * One store's Google Merchant Center feed (/feeds/google-merchant/<store>.xml), for a Marketplace
 * advanced account with one sub-account per store. Enabled in Admin → Configuración → Google → Marketplace.
 */
export const revalidate = 900;

const API = process.env.API_INTERNAL_URL ?? 'http://localhost:4000';
const text = (body: string, status: number, extra: Record<string, string> = {}) =>
  new Response(body, { status, headers: { 'content-type': 'text/plain; charset=utf-8', ...extra } });

export async function GET(_req: Request, { params }: { params: Promise<{ file: string }> }) {
  const { file } = await params;
  if (!/^[a-z0-9][a-z0-9-]{0,99}\.xml$/.test(String(file ?? '').toLowerCase())) return text('Feed no encontrado.', 404);
  try {
    const res = await fetch(`${API}/api/feeds/google-merchant/${encodeURIComponent(file.toLowerCase())}`, { next: { revalidate: 900 }, signal: AbortSignal.timeout(60_000) });
    if (res.status === 404) return text('Feed no encontrado.', 404);
    if (!res.ok) return text('Feed no disponible.', 503, { 'retry-after': '600' });
    return new Response(await res.text(), { headers: { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'public, max-age=900, s-maxage=900' } });
  } catch {
    return text('Feed no disponible.', 503, { 'retry-after': '600' });
  }
}

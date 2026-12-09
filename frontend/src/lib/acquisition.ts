'use client';
import { analyticsAllowed, CONSENT_EVENT } from './consent';

/**
 * Campaign of the visitor's first visit (utm_* in the URL), sent with a store registration so
 * Admin → Captación can tell which channel recruited each store. Only campaign labels are kept.
 * - Always for the current tab (sessionStorage), so a visit that registers right away is counted.
 * - Across visits (localStorage) only with analytics consent. First visit wins.
 */
const KEY = 'nx.src';
type Src = { source: string; medium?: string; campaign?: string; content?: string; landingPath: string; firstSeenAt: string };

const clean = (v: string | null) => (v ?? '').trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || undefined;

function fromUrl(): Src | null {
  const q = new URLSearchParams(window.location.search);
  const source = clean(q.get('utm_source'));
  if (!source) return null;
  return { source, medium: clean(q.get('utm_medium')), campaign: clean(q.get('utm_campaign')), content: clean(q.get('utm_content')), landingPath: window.location.pathname.slice(0, 200), firstSeenAt: new Date().toISOString() };
}

const parse = (raw: string | null): Src | null => {
  try {
    const v = JSON.parse(raw ?? 'null');
    return v && typeof v.source === 'string' ? v : null;
  } catch {
    return null;
  }
};

function persist() {
  try {
    const tab = parse(sessionStorage.getItem(KEY));
    if (tab && analyticsAllowed() && !localStorage.getItem(KEY)) localStorage.setItem(KEY, JSON.stringify(tab));
  } catch {
    /* storage unavailable */
  }
}

/** Call on every page view: keeps the first campaign seen. */
export function rememberAcquisition() {
  if (typeof window === 'undefined') return;
  try {
    const src = fromUrl();
    if (src && !sessionStorage.getItem(KEY) && !localStorage.getItem(KEY)) sessionStorage.setItem(KEY, JSON.stringify(src));
  } catch {
    /* storage unavailable */
  }
  persist();
}

/** Keeps the tab's campaign once the visitor accepts analytics cookies. */
export function watchAcquisitionConsent() {
  const on = () => persist();
  window.addEventListener(CONSENT_EVENT, on);
  return () => window.removeEventListener(CONSENT_EVENT, on);
}

/** What to send with the store registration (null when there is no campaign). */
export function readAcquisition(): Src | null {
  if (typeof window === 'undefined') return null;
  try {
    return parse(localStorage.getItem(KEY)) ?? parse(sessionStorage.getItem(KEY));
  } catch {
    return null;
  }
}

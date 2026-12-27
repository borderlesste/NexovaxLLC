import type { CapacitySettings } from './capacity-settings';

export const RESOURCES = ['MEMORY', 'CPU', 'DB_CONNECTIONS', 'EMAILS_DAY', 'EMAILS_MONTH', 'DB_SIZE', 'STORAGE'] as const;
export type ResourceCode = (typeof RESOURCES)[number];
export const SERVICES = ['WEB', 'PAYMENTS', 'DATABASE', 'EMAIL', 'MESSAGING', 'SHIPPING', 'JOBS'] as const;
export type ServiceCode = (typeof SERVICES)[number];
export type Subject = ResourceCode | ServiceCode;

/** OFF: not set up, so there is nothing to check. UNKNOWN: it could not be measured. */
export type CapacityState = 'OK' | 'WATCH' | 'INCREASE' | 'FAILING' | 'OFF' | 'UNKNOWN';

/** Judged by the highest value of the last days: a peak at night matters as much as the value of now. */
export const JUDGED_BY_PEAK: readonly ResourceCode[] = ['MEMORY', 'CPU', 'DB_CONNECTIONS', 'EMAILS_DAY'];
/** At 100 % something stops right away (new e-mails or connections are refused); the others are charged as extra. */
const STOPS_AT_LIMIT: readonly ResourceCode[] = ['DB_CONNECTIONS', 'EMAILS_DAY', 'EMAILS_MONTH'];

export const percentOf = (used: number, limit: number | null | undefined) => (limit && limit > 0 ? (used / limit) * 100 : null);

export function resourceState(code: ResourceCode, used: number | null, limit: number | null, peak: number | null, s: Pick<CapacitySettings, 'watchPercent' | 'increasePercent'>): CapacityState {
  if (used === null) return 'UNKNOWN';
  const now = percentOf(used, limit);
  if (now === null) return 'OK';
  if (now >= 100 && STOPS_AT_LIMIT.includes(code)) return 'FAILING';
  const judged = JUDGED_BY_PEAK.includes(code) ? Math.max(now, percentOf(peak ?? 0, limit) ?? 0) : now;
  return judged >= s.increasePercent ? 'INCREASE' : judged >= s.watchPercent ? 'WATCH' : 'OK';
}

export type StoredState = { state: CapacityState; since: Date; pending: CapacityState | null; pendingCount: number };

/**
 * Next stored state after one check. A change counts only after `confirmations` checks in a row say the same, so one
 * slow answer neither alarms nor calms anybody. The first check starts from «OK».
 */
export function nextState(prev: StoredState | null, seen: CapacityState, confirmations: number, now: Date): { row: StoredState; from?: CapacityState } {
  const cur: StoredState = prev ?? { state: 'OK', since: now, pending: null, pendingCount: 0 };
  if (seen === 'UNKNOWN') return { row: cur }; // nothing learned
  if (seen === cur.state) return { row: { ...cur, pending: null, pendingCount: 0 } };
  // Switched on or off in its settings: not a failure, nothing to confirm nor to announce.
  if (seen === 'OFF' || cur.state === 'OFF') return { row: { state: seen === 'OFF' ? 'OFF' : 'OK', since: now, pending: seen === 'OFF' || seen === 'OK' ? null : seen, pendingCount: seen === 'OFF' || seen === 'OK' ? 0 : 1 } };
  const count = seen === cur.pending ? cur.pendingCount + 1 : 1;
  if (count < confirmations) return { row: { ...cur, pending: seen, pendingCount: count } };
  return { row: { state: seen, since: now, pending: null, pendingCount: 0 }, from: cur.state };
}

/** Why this process started. The same machine again without a new version: it was restarted because something failed. */
export function startReason(prev: { instance: string | null; version: string | null } | null, cur: { instance: string; version: string | null }): 'FIRST' | 'RESTART' | 'DEPLOY' | 'START' {
  if (!prev) return 'FIRST';
  if (prev.instance === cur.instance) return 'RESTART';
  return cur.version && prev.version !== cur.version ? 'DEPLOY' : 'START';
}

/**
 * The weekly summary goes out from its day and hour until the end of that day. Returns the date it belongs to
 * («2026-12-28», what makes it go out once), or null when it is not the moment.
 */
export function weeklyDue(now: Date, s: Pick<CapacitySettings, 'weeklyDay' | 'weeklyHour'>, timeZone: string): string | null {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit' }).formatToParts(now).map((x) => [x.type, x.value]));
  const day = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(p.weekday) + 1;
  return day === s.weeklyDay && Number(p.hour) >= s.weeklyHour ? `${p.year}-${p.month}-${p.day}` : null;
}

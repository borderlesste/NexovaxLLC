/**
 * Monthly accounting close (Admin → Configuración → Comisiones → Cierre contable).
 *
 * - `timeZone`: months are cut at midnight of this zone (the company's books; NEXOVAX LLC is in Pennsylvania).
 * - `closeAfterDays`: days that must pass after the month ends before it can be closed (late fees, payouts
 *   and refunds of the last days usually arrive in that window).
 * - `requireSequential`: a month can only be closed when every earlier month with movements is closed, and only
 *   the latest closed month can be reopened.
 * - `excludeTestOrders`: once payments are live, movements of TEST orders (Stripe test mode, sandbox) are left
 *   out of the trial balance, like everywhere else in finance.
 */
export interface PeriodCloseSettings {
  timeZone: string;
  closeAfterDays: number;
  requireSequential: boolean;
  excludeTestOrders: boolean;
}

export const PERIOD_CLOSE_LIMITS = { closeAfterDays: [0, 60] } as const;

export const DEFAULT_PERIOD_CLOSE: PeriodCloseSettings = {
  timeZone: 'America/New_York',
  closeAfterDays: 5,
  requireSequential: true,
  excludeTestOrders: true,
};

export function validTimeZone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || !tz.trim() || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function normalizePeriodClose(v: unknown): PeriodCloseSettings {
  const o = (v && typeof v === 'object' ? v : {}) as Partial<PeriodCloseSettings>;
  const d = DEFAULT_PERIOD_CLOSE;
  const [min, max] = PERIOD_CLOSE_LIMITS.closeAfterDays;
  const n = Number(o.closeAfterDays);
  return {
    timeZone: validTimeZone(o.timeZone) ? o.timeZone.trim() : d.timeZone,
    closeAfterDays: o.closeAfterDays != null && Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : d.closeAfterDays,
    requireSequential: o.requireSequential !== false,
    excludeTestOrders: o.excludeTestOrders !== false,
  };
}

/** Message for the admin when a value is invalid (null = valid). */
export function invalidPeriodClose(v: unknown): string | null {
  if (!v || typeof v !== 'object') return 'Configuración del cierre contable inválida.';
  const o = v as Record<string, unknown>;
  if (o.timeZone != null && !validTimeZone(o.timeZone)) return 'Zona horaria no válida (por ejemplo, America/New_York).';
  if (o.closeAfterDays != null) {
    const n = Number(o.closeAfterDays);
    const [min, max] = PERIOD_CLOSE_LIMITS.closeAfterDays;
    if (!Number.isInteger(n) || n < min || n > max) return `Los días de espera deben estar entre ${min} y ${max}.`;
  }
  return null;
}

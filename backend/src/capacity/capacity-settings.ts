/**
 * Admin → Capacidad (setting platform.capacity): when to warn and what each plan includes.
 *
 * - `watchPercent` / `increasePercent`: from this share of the limit a resource is «Vigilar» / «Necesita aumento».
 * - `peakDays`: memory, processor, connections and daily e-mails are judged by their highest value in these days,
 *   not by the value of the moment.
 * - `confirmations`: checks in a row (one every 5 minutes) before a change of state is recorded and announced.
 * - `historyDays`: days that measurements and events are kept.
 * - `emailAlerts` (failures and restarts), `emailIncrease` (needs an increase, and the day's e-mails running out),
 *   `emailRecovered` and `emailWeekly`: which e-mails the administrators get.
 * - `weeklyDay` (1 = Monday … 7 = Sunday) and `weeklyHour`: when the weekly summary goes out, in the panel's time zone.
 * - `repeatEmails`: e-mails about the same thing in 24 hours, failures and recoveries together; from there on only the bell warns.
 * - `outageMinutes`: with no sign of life from any server for this long, it is an outage. A server leaves one every
 *   minute, and in a new version the new server starts before the old one stops.
 * - `limits`: what the current plans include (0 = no limit). The server's own limits are read from the server;
 *   serverMemoryMb and serverCpu are used only when it does not say them.
 * - `next`: size and price of the next plan, shown in the advice.
 * - `growth`: thresholds of the growth plan (second server, shared cache).
 * - `causes`: from when a peak is put down to an attack (requests refused in 5 minutes), to a robot (its share of the
 *   requests) or to many visits (times the usual, and at least so many requests a minute).
 * - `photoCacheMb`: memory each server may use to keep photos ready, so they are not prepared again for every visitor.
 */
export interface CapacitySettings {
  enabled: boolean;
  watchPercent: number;
  increasePercent: number;
  peakDays: number;
  confirmations: number;
  historyDays: number;
  bellAlerts: boolean;
  emailAlerts: boolean;
  emailIncrease: boolean;
  emailRecovered: boolean;
  emailWeekly: boolean;
  weeklyDay: number;
  weeklyHour: number;
  repeatEmails: number;
  outageMinutes: number;
  limits: { serverMemoryMb: number; serverCpu: number; databaseGb: number; storageGb: number; emailsPerDay: number; emailsPerMonth: number };
  next: { serverMemoryMb: number; serverMonthlyUsd: number; emailsPerMonth: number; emailsMonthlyUsd: number };
  growth: { secondServerCpuPercent: number; cacheDatabasePercent: number };
  causes: { attackRefused: number; robotPercent: number; busyTimes: number; busyPerMinute: number };
  photoCacheMb: number;
}

export const DEFAULT_CAPACITY: CapacitySettings = {
  enabled: true,
  watchPercent: 70,
  increasePercent: 85,
  peakDays: 7,
  confirmations: 2,
  historyDays: 90,
  bellAlerts: true,
  emailAlerts: true,
  emailIncrease: true,
  emailRecovered: true,
  emailWeekly: true,
  weeklyDay: 1,
  weeklyHour: 9,
  repeatEmails: 3,
  outageMinutes: 3,
  limits: { serverMemoryMb: 512, serverCpu: 0.5, databaseGb: 8, storageGb: 100, emailsPerDay: 100, emailsPerMonth: 3000 },
  next: { serverMemoryMb: 2048, serverMonthlyUsd: 25, emailsPerMonth: 50_000, emailsMonthlyUsd: 20 },
  growth: { secondServerCpuPercent: 60, cacheDatabasePercent: 60 },
  causes: { attackRefused: 100, robotPercent: 50, busyTimes: 3, busyPerMinute: 30 },
  photoCacheMb: 48,
};

type Rule = { label: string; min: number; max: number; decimals?: boolean };

/** Limits of every number, by path. Labels are the ones of the form (messages are translated in i18n-extra.ts). */
export const CAPACITY_RULES: Record<string, Rule> = {
  watchPercent: { label: 'Vigilar desde', min: 10, max: 98 },
  increasePercent: { label: 'Necesita aumento desde', min: 11, max: 99 },
  peakDays: { label: 'Días que se miran hacia atrás', min: 1, max: 30 },
  confirmations: { label: 'Comprobaciones seguidas antes de avisar', min: 1, max: 12 },
  historyDays: { label: 'Días que se guarda el historial', min: 30, max: 730 },
  weeklyDay: { label: 'Día del resumen semanal', min: 1, max: 7 },
  weeklyHour: { label: 'Hora del resumen semanal', min: 0, max: 23 },
  repeatEmails: { label: 'Correos por el mismo aviso en un día', min: 1, max: 50 },
  outageMinutes: { label: 'Minutos sin respuesta para contar un corte', min: 2, max: 60 },
  'limits.serverMemoryMb': { label: 'Memoria del servidor', min: 128, max: 1_048_576 },
  'limits.serverCpu': { label: 'Procesador', min: 0.1, max: 256, decimals: true },
  'limits.databaseGb': { label: 'Espacio de la base de datos', min: 0, max: 100_000, decimals: true },
  'limits.storageGb': { label: 'Fotos, videos y archivos', min: 0, max: 1_000_000, decimals: true },
  'limits.emailsPerDay': { label: 'Correos por día', min: 0, max: 100_000_000 },
  'limits.emailsPerMonth': { label: 'Correos por mes', min: 0, max: 1_000_000_000 },
  'next.serverMemoryMb': { label: 'Memoria del siguiente servidor', min: 128, max: 1_048_576 },
  'next.serverMonthlyUsd': { label: 'Precio del siguiente servidor', min: 0, max: 100_000, decimals: true },
  'next.emailsPerMonth': { label: 'Correos por mes del siguiente plan', min: 0, max: 1_000_000_000 },
  'next.emailsMonthlyUsd': { label: 'Precio del siguiente plan de correos', min: 0, max: 100_000, decimals: true },
  'growth.secondServerCpuPercent': { label: 'Segundo servidor con el procesador desde', min: 10, max: 100 },
  'growth.cacheDatabasePercent': { label: 'Redis con la base de datos desde', min: 10, max: 100 },
  'causes.attackRefused': { label: 'Posible ataque desde', min: 10, max: 1_000_000 },
  'causes.robotPercent': { label: 'Un robot desde', min: 10, max: 100 },
  'causes.busyTimes': { label: 'Muchas visitas desde', min: 1.5, max: 100, decimals: true },
  'causes.busyPerMinute': { label: 'Peticiones por minuto como mínimo', min: 1, max: 1_000_000 },
  photoCacheMb: { label: 'Memoria para fotos ya preparadas', min: 8, max: 4096 },
};

const SWITCHES = ['enabled', 'bellAlerts', 'emailAlerts', 'emailIncrease', 'emailRecovered', 'emailWeekly'] as const;

const at = (o: any, path: string) => path.split('.').reduce((v, k) => v?.[k], o);
const valid = (v: unknown, r: Rule): boolean => {
  if (v === null || v === undefined || typeof v === 'boolean' || String(v).trim() === '') return false;
  const n = Number(v);
  return Number.isFinite(n) && n >= r.min && n <= r.max && (r.decimals || Number.isInteger(n));
};

/** Stored value over the defaults: a missing or impossible number falls back to its default. */
export function normalizeCapacity(v: unknown): CapacitySettings {
  const o = (v && typeof v === 'object' ? v : {}) as any;
  const d = DEFAULT_CAPACITY;
  const out: any = {
    ...d,
    limits: { ...d.limits }, next: { ...d.next }, growth: { ...d.growth }, causes: { ...d.causes },
    ...Object.fromEntries(SWITCHES.map((k) => [k, o[k] === undefined ? d[k] : o[k] === true])),
  };
  for (const [path, rule] of Object.entries(CAPACITY_RULES)) {
    const x = at(o, path);
    if (!valid(x, rule)) continue;
    const [a, b] = path.split('.');
    if (b) out[a][b] = Number(x);
    else out[a] = Number(x);
  }
  if (out.watchPercent >= out.increasePercent) {
    out.watchPercent = d.watchPercent;
    out.increasePercent = d.increasePercent;
  }
  return out;
}

/** Message for the admin when a value is invalid (null = valid). Only the values sent are checked. */
export function invalidCapacity(v: unknown): string | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return 'Ajustes de capacidad inválidos.';
  for (const [path, rule] of Object.entries(CAPACITY_RULES)) {
    const x = at(v, path);
    if (x !== undefined && !valid(x, rule)) return `${rule.label}: debe ser un número entre ${rule.min} y ${rule.max}.`;
  }
  const o = v as any;
  if (o.watchPercent !== undefined && o.increasePercent !== undefined && Number(o.watchPercent) >= Number(o.increasePercent))
    return '«Necesita aumento» debe empezar en un porcentaje mayor que «Vigilar».';
  return null;
}

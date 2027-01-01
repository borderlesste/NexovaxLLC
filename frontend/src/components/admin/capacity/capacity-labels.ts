import { Bot, Cpu, CreditCard, Database, Globe, ImageIcon, Mail, MemoryStick, MessageSquare, Plug, Truck } from 'lucide-react';
import { t } from '@/lib/i18n';
import type { Tone } from '@/lib/status';
import { fmtDate, fmtDateTime, money, num } from '@/lib/utils';

export type CapacityState = 'OK' | 'WATCH' | 'INCREASE' | 'FAILING' | 'OFF' | 'UNKNOWN';
export type ResourceCode = 'MEMORY' | 'CPU' | 'DB_CONNECTIONS' | 'EMAILS_DAY' | 'EMAILS_MONTH' | 'DB_SIZE' | 'STORAGE';
export type Resource = { code: ResourceCode; state: CapacityState; used: number | null; limit: number | null; percent: number | null; peak: { used: number; at: string; percent: number | null } | null; cause?: Cause | null };
/** Why it got so high, in the panel's language (the API looks it up). `more`: a bigger plan is the answer; otherwise paying more does not fix it. */
export type Cause = { code: string; text: string; todo: string; more: boolean };
export type Service = { code: string; state: CapacityState; reason?: string; names?: string[]; since: string | null };
/** OUTAGE: a time without measurements, `minutes` long at most. */
export type CapacityEvent = { id: string; at: string; kind: 'STATE' | 'START' | 'OUTAGE'; subject: string; from: CapacityState | null; to: CapacityState | null; reason: string | null; percent: number | null; minutes?: number; cause?: { code: string; name?: string } | null };
export type CapacityReport = {
  checkedAt: string; ready: boolean; enabled: boolean;
  counts: { failing: number; increase: number; watch: number; ok: number };
  resources: Resource[]; services: Service[]; events: CapacityEvent[];
  restarts: number; lastRestart: { at: string; percent: number | null } | null;
  growth: { memory: boolean; secondServer: boolean; cache: boolean; cpuDayPercent: number | null; secondServerCpuPercent: number; cacheDatabasePercent: number };
  next: { serverMemoryMb: number; serverMonthlyUsd: number; emailsPerMonth: number; emailsMonthlyUsd: number };
  thresholds: { watchPercent: number; increasePercent: number; peakDays: number };
};

export const STATE: Record<CapacityState, { label: string; service: string; tone: Tone }> = {
  FAILING: { label: 'Fallando', service: 'Fallando', tone: 'red' },
  INCREASE: { label: 'Necesita aumento', service: 'Necesita aumento', tone: 'red' },
  WATCH: { label: 'Vigilar', service: 'Con problemas', tone: 'amber' },
  OK: { label: 'Bien', service: 'Funciona', tone: 'green' },
  OFF: { label: 'Sin configurar', service: 'Sin configurar', tone: 'gray' },
  UNKNOWN: { label: 'Sin datos', service: 'Sin datos', tone: 'gray' },
};

/** At its limit, but a bigger plan would not fix what fills it. */
export const notUse = (r: Resource) => r.state === 'INCREASE' && r.cause?.more === false;

/** The reason in two words, for the history. */
export function causeLabel(c: { code: string; name?: string }): string {
  switch (c.code) {
    case 'ATTACK': return t('posible ataque');
    case 'ROBOT': return c.name ? t('un robot ({a})', { a: c.name }) : t('un robot');
    case 'VISITS': return t('muchas visitas');
    case 'TASK': return t('una tarea automática ({a})', { a: c.name ?? '' });
    case 'STARTUP': return t('el arranque del servidor');
    case 'FILLING': return t('memoria que el servidor no suelta');
    case 'MAILS': return t('los correos enviados');
    case 'GROWTH': return t('crece con el uso');
    default: return t('no se pudo saber');
  }
}

export const RESOURCE: Record<ResourceCode, { label: string; short: string; icon: any; provider: string }> = {
  MEMORY: { label: 'Memoria del servidor', short: 'Memoria', icon: MemoryStick, provider: 'Render' },
  CPU: { label: 'Procesador', short: 'Procesador', icon: Cpu, provider: 'Render' },
  DB_CONNECTIONS: { label: 'Conexiones a la base de datos', short: 'Conexiones', icon: Plug, provider: 'Supabase' },
  EMAILS_DAY: { label: 'Correos por día', short: 'Correos por día', icon: Mail, provider: 'Resend' },
  EMAILS_MONTH: { label: 'Correos por mes', short: 'Correos por mes', icon: Mail, provider: 'Resend' },
  DB_SIZE: { label: 'Espacio de la base de datos', short: 'Base de datos', icon: Database, provider: 'Supabase' },
  STORAGE: { label: 'Fotos, videos y archivos', short: 'Archivos', icon: ImageIcon, provider: 'Supabase' },
};

export const SERVICE: Record<string, { label: string; icon: any }> = {
  WEB: { label: 'Página web', icon: Globe },
  PAYMENTS: { label: 'Pagos', icon: CreditCard },
  DATABASE: { label: 'Base de datos', icon: Database },
  EMAIL: { label: 'Correos', icon: Mail },
  MESSAGING: { label: 'Mensajes', icon: MessageSquare },
  SHIPPING: { label: 'Envíos y guías', icon: Truck },
  JOBS: { label: 'Tareas automáticas', icon: Bot },
};
export const subjectLabel = (code: string) => t(RESOURCE[code as ResourceCode]?.label ?? SERVICE[code]?.label ?? code);

/** Where each provider is managed. */
const PANEL: Record<string, string> = {
  Render: 'https://dashboard.render.com/', Supabase: 'https://supabase.com/dashboard', Resend: 'https://resend.com/', Vercel: 'https://vercel.com/dashboard',
};
const STATUS_PAGE: Record<string, string> = { Stripe: 'https://status.stripe.com/', PayPal: 'https://www.paypal-status.com/', Shippo: 'https://status.goshippo.com/' };

export const pct = (v: number | null | undefined) => (v === null || v === undefined ? '—' : v > 0 && v < 1 ? '< 1 %' : `${num(Math.round(v))} %`);
/** «35 min», «3 h 20 min», «2 días». */
export const duration = (m: number) => (m < 60 ? `${m} min` : m < 48 * 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}` : t('{n} días', { n: Math.round(m / 1440) }));
const GB_MB = 1024;
/** Megabytes, or gigabytes from one up: 512 MB, 2 GB, 1.5 GB. */
export const size = (mb: number) => (mb >= GB_MB ? `${num(Math.round((mb / GB_MB) * 10) / 10)} GB` : `${num(Math.round(mb))} MB`);
export const amount = (code: ResourceCode, v: number): string =>
  code === 'CPU' ? num(Math.round(v * 100) / 100) : code === 'MEMORY' ? size(v) : code === 'DB_SIZE' || code === 'STORAGE' ? size(v * GB_MB) : num(Math.round(v));

/** «254 de 512 MB», «154 MB de 8 GB». The processor has no unit people know: only its percentage. */
export function usage(r: Resource): string {
  if (r.used === null) return t('No se pudo medir');
  if (r.limit === null) return t('{a}, sin límite en el plan', { a: amount(r.code, r.used) });
  const [a, b] = [amount(r.code, r.used), amount(r.code, r.limit)];
  const unit = b.slice(-3);
  return t('{a} de {b}', { a: / [MG]B/.test(unit) && a.endsWith(unit) ? a.slice(0, -3) : a, b });
}

/** `why`: the reason, when it is known apart from `text`. */
export type Advice = { text: string; why?: string; todo: string; link?: { href: string; label: string } };
const open = (provider: string) => ({ href: PANEL[provider], label: t('Abrir {a}', { a: provider }) });
const usd = (v: number) => money(v, 'USD');

/** Why a resource is on the list and what to do about it, in plain words. An older API does not say the reason. */
export function resourceAdvice(r: Resource, c: CapacityReport): Advice {
  const a = usageAdvice(r, c);
  if (!r.cause) return a;
  const link = r.cause.code === 'ATTACK' || r.cause.code === 'ROBOT' ? open('Vercel') : r.cause.code === 'STARTUP' ? undefined : a.link;
  return r.state === 'INCREASE' ? { text: a.text, why: r.cause.text, todo: r.cause.todo, link } : { ...a, why: r.cause.text };
}

function usageAdvice(r: Resource, c: CapacityReport): Advice {
  const link = open(RESOURCE[r.code].provider);
  const watching = r.state === 'WATCH' ? t('Nada por ahora. Te avisaremos si llega al {n} %.', { n: c.thresholds.increasePercent }) : null;
  const p = pct(r.peak?.percent ?? r.percent);
  const d = r.peak ? fmtDateTime(r.peak.at) : '';
  const serverMb = c.resources.find((x) => x.code === 'MEMORY')?.limit ?? null;
  const bigger = serverMb !== null && c.next.serverMemoryMb > serverMb;
  const seePrice = (todo: string) => `${todo} ${t('Mira allí el precio antes de cambiar.')}`;
  switch (r.code) {
    case 'MEMORY': {
      const restarts = !c.restarts ? '' : ` ${c.restarts === 1 ? t('El servidor se reinició solo una vez en los últimos {n} días.', { n: c.thresholds.peakDays }) : t('El servidor se reinició solo {a} veces en los últimos {n} días.', { a: c.restarts, n: c.thresholds.peakDays })}`;
      return {
        text: `${t('Llegó al {p} el {d}. Ahora está al {a}.', { p, d, a: pct(r.percent) })}${restarts}`,
        todo: watching ?? (bigger ? t('Pasar el servidor de {a} a {b}. Cuesta {c} al mes.', { a: size(r.limit!), b: size(c.next.serverMemoryMb), c: usd(c.next.serverMonthlyUsd) }) : seePrice(t('Pasar al siguiente tamaño del servidor en Render.'))),
        link,
      };
    }
    case 'CPU':
      return { text: `${t('Llegó al {p} el {d}. Ahora está al {a}.', { p, d, a: pct(r.percent) })} ${t('Con el procesador lleno la tienda va más lenta.')}`, todo: watching ?? (bigger ? `${t('Pasar a un servidor con más procesador en Render.')} ${t('El siguiente, con {b} de memoria, cuesta {c} al mes.', { b: size(c.next.serverMemoryMb), c: usd(c.next.serverMonthlyUsd) })}` : seePrice(t('Pasar a un servidor con más procesador en Render.'))), link };
    case 'DB_CONNECTIONS':
      return r.state === 'FAILING'
        ? { text: t('No quedan conexiones libres: la tienda puede dar errores.'), todo: t('Reiniciar el servidor en Render para liberarlas y, si se repite, pasar a un plan de Supabase con más conexiones.'), link }
        : { text: t('Llegó al {p} el {d}. Ahora está al {a}.', { p, d, a: pct(r.percent) }), todo: watching ?? seePrice(t('Pasar a un plan de Supabase con más conexiones.')), link };
    case 'EMAILS_DAY':
    case 'EMAILS_MONTH': {
      const day = r.code === 'EMAILS_DAY';
      const upgrade = t('Pasar al plan de {a} correos al mes en Resend. Cuesta {c} al mes.', { a: num(c.next.emailsPerMonth), c: usd(c.next.emailsMonthlyUsd) });
      if (r.state === 'FAILING') return { text: day ? t('Se llegó al límite de hoy: los correos nuevos no salen hasta mañana.') : t('Se llegó al límite del mes: los correos nuevos no salen hasta el mes que viene.'), todo: upgrade, link };
      return { text: day ? t('El {d} se envió el {p} de los correos permitidos en un día.', { d: fmtDate(r.peak?.at ?? c.checkedAt), p }) : t('Este mes se envió el {p} de los correos permitidos.', { p }), todo: watching ?? upgrade, link };
    }
    default:
      return { text: t('Se usa el {p} de lo que incluye el plan: {a}.', { p, a: usage(r) }), todo: watching ?? t('Revisar el plan y el precio en Supabase: lo que pase de lo incluido se cobra aparte.'), link };
  }
}

export function serviceAdvice(s: Service, c: CapacityReport): Advice {
  const names = (s.names ?? []).join(', ');
  const status = s.names?.[0] && STATUS_PAGE[s.names[0]] ? { href: STATUS_PAGE[s.names[0]], label: t('Ver estado de {a}', { a: s.names[0] }) } : undefined;
  const back = t('Te avisamos por la campana cuando vuelva.');
  switch (`${s.code}:${s.reason ?? ''}`) {
    case 'WEB:NO_ANSWER': return { text: t('La página de la tienda no responde.'), todo: `${t('Revisar en Vercel la última publicación.')} ${back}`, link: open('Vercel') };
    case 'WEB:ERROR': return { text: t('La página de la tienda da error al abrirse.'), todo: `${t('Revisar en Vercel la última publicación.')} ${back}`, link: open('Vercel') };
    case 'WEB:SLOW': {
      const text = t('La portada tarda demasiado en abrir.');
      const busy = c.resources.filter((r) => (r.code === 'MEMORY' || r.code === 'CPU') && (r.percent ?? 0) >= c.thresholds.watchPercent);
      return busy.length
        ? { text, why: t('El servidor va justo ahora mismo: {a}.', { a: busy.map((r) => `${t(RESOURCE[r.code].short).toLowerCase()} ${pct(r.percent)}`).join(', ') }), todo: t('Mira en esta página el motivo de ese uso y qué hacer.') }
        : { text, why: t('No es el servidor: su memoria y su procesador están bien ahora mismo.'), todo: t('Si sigue así, revisar en Vercel y en Supabase si tienen un problema.'), link: open('Vercel') };
    }
    case 'PAYMENTS:NO_ANSWER': return { text: t('{a} no responde. Los compradores no pueden pagar por ahí; el resto de la tienda funciona.', { a: names }), todo: `${t('Revisar el estado de {a}.', { a: names })} ${back}`, link: status };
    case 'PAYMENTS:WEBHOOKS': return { text: t('Alguna confirmación de pago de la última hora falló.'), todo: t('Revisar si hay pedidos pagados que sigan pendientes.'), link: { href: '/admin/pedidos', label: t('Ver pedidos') } };
    case 'DATABASE:NO_ANSWER': return { text: t('La base de datos no responde: la tienda no puede trabajar.'), todo: `${t('Revisar el estado del proyecto en Supabase.')} ${back}`, link: open('Supabase') };
    case 'DATABASE:SLOW': return { text: t('La base de datos responde lento.'), todo: t('Revisar el estado del proyecto en Supabase.'), link: open('Supabase') };
    case 'EMAIL:REFUSED': return { text: t('Los últimos correos no salieron.'), todo: t('Revisar en Resend si se llegó al límite del plan o si el dominio tiene un problema.'), link: open('Resend') };
    case 'MESSAGING:NO_ANSWER': return { text: t('El chat entre compradores y tiendas no responde.'), todo: `${t('Revisar el estado del proyecto en Supabase.')} ${back}`, link: open('Supabase') };
    case 'SHIPPING:NO_ANSWER': return { text: t('Shippo no responde: no se pueden comprar guías ni ver tarifas de transportadoras.'), todo: `${t('Revisar el estado de {a}.', { a: 'Shippo' })} ${back}`, link: status };
    case 'JOBS:STALLED': return { text: t('Las tareas automáticas dejaron de ejecutarse: avisos, seguimiento de envíos y liberación de dinero.'), todo: t('Reiniciar el servidor en Render.'), link: open('Render') };
    case 'JOBS:TASKS': return { text: t('Falla una y otra vez: {a}.', { a: names }), todo: t('Se reintenta sola. Si mañana sigue aquí, pide ayuda técnica con ese nombre.') };
    default: return { text: t('Este servicio tiene un problema.'), todo: back };
  }
}

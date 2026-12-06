import { Injectable, Logger } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { SettingsService } from '../settings/settings.service';
import { config } from '../config';
import { badRequest, conflict, notFound } from '../common/errors';
import { FxProvider, FxRateSettings } from './fx-settings';

/**
 * Daily exchange rates (Admin → Configuración → Monedas).
 *
 * - A background job fetches the rates of the enabled currencies against the marketplace currency
 *   every `refreshHours` from the chosen provider (fallback provider when it fails).
 * - Every fetch and every rate is kept (nx_fx_rate_fetches / nx_fx_rates): rates are never overwritten.
 * - A rate that moves more than `maxChangePercent` against the current one is HELD until an
 *   administrator approves it; until then the previous rate stays in use.
 * - The margin is applied when a rate is read, so changing it takes effect at once.
 * - Read-only for money: orders, ledger, commissions and payouts stay in the marketplace currency.
 */
export interface ProviderSnapshot {
  provider: FxProvider;
  /** Currency the provider's rates are quoted against (1 base = rate units of the currency). */
  base: string;
  rates: Record<string, number>;
  rateAt: Date;
}

const TIMEOUT_MS = 20_000;

/** https://docs.openexchangerates.org/reference/latest-json */
export function parseOpenExchangeRates(json: any): ProviderSnapshot {
  if (!json || json.error || typeof json.base !== 'string' || !json.rates || typeof json.rates !== 'object')
    throw new Error(`Open Exchange Rates: ${json?.description || json?.message || 'respuesta inválida'}`);
  return { provider: 'OPEN_EXCHANGE_RATES', base: json.base.toUpperCase(), rates: cleanRates(json.rates), rateAt: unixDate(json.timestamp) };
}

/** https://www.exchangerate-api.com/docs/free */
export function parseExchangeRateApi(json: any): ProviderSnapshot {
  if (!json || json.result !== 'success' || typeof json.base_code !== 'string' || !json.rates || typeof json.rates !== 'object')
    throw new Error(`ExchangeRate-API: ${json?.['error-type'] || 'respuesta inválida'}`);
  return { provider: 'EXCHANGERATE_API', base: json.base_code.toUpperCase(), rates: cleanRates(json.rates), rateAt: unixDate(json.time_last_update_unix) };
}

const cleanRates = (raw: Record<string, unknown>) => {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw)) if (/^[A-Z]{3}$/.test(k) && typeof v === 'number' && Number.isFinite(v) && v > 0) out[k] = v;
  return out;
};
const unixDate = (s: unknown) => (typeof s === 'number' && s > 0 ? new Date(s * 1000) : new Date());

/** Rates of `codes` against `base`, crossing through the provider's own base when they differ. */
export function crossRates(snap: ProviderSnapshot, base: string, codes: string[]): { rates: Record<string, number>; missing: string[] } {
  const baseRate = base === snap.base ? 1 : snap.rates[base];
  if (!baseRate) throw new Error(`El proveedor no publica la moneda del marketplace (${base}).`);
  const rates: Record<string, number> = {};
  const missing: string[] = [];
  for (const code of codes) {
    const r = code === snap.base ? 1 : snap.rates[code];
    if (r) rates[code] = Number((r / baseRate).toPrecision(12));
    else missing.push(code);
  }
  return { rates, missing };
}

/** Percentage change from `previous` to `next` (absolute value), or null without a previous rate. */
export const changePercent = (previous: number | null | undefined, next: number) =>
  previous && previous > 0 ? Math.abs((next - previous) / previous) * 100 : null;

/** The rate a buyer sees: market rate plus the currency's margin. */
export const effectiveRate = (rate: number, marginPercent: number) => Number((rate * (1 + marginPercent / 100)).toPrecision(12));

@Injectable()
export class FxRatesService {
  private readonly logger = new Logger(FxRatesService.name);

  constructor(
    private readonly db: DbService,
    private readonly settings: SettingsService,
  ) {}

  keyConfigured(provider: FxProvider) {
    return provider === 'EXCHANGERATE_API' || !!config.openExchangeRatesAppId;
  }

  async fetchProvider(provider: FxProvider): Promise<ProviderSnapshot> {
    if (provider === 'OPEN_EXCHANGE_RATES') {
      const key = config.openExchangeRatesAppId;
      if (!key) throw new Error('Falta la clave OPEN_EXCHANGE_RATES_APP_ID en el servidor.');
      // The key goes in a header, never in the URL (URLs end up in logs).
      const res = await fetch('https://openexchangerates.org/api/latest.json', { headers: { authorization: `Token ${key}` }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      const json: any = await res.json().catch(() => null);
      if (!res.ok) throw new Error(`Open Exchange Rates ${res.status}: ${json?.description || json?.message || 'error'}`);
      return parseOpenExchangeRates(json);
    }
    const res = await fetch('https://open.er-api.com/v6/latest/USD', { signal: AbortSignal.timeout(TIMEOUT_MS) });
    const json: any = await res.json().catch(() => null);
    if (!res.ok) throw new Error(`ExchangeRate-API ${res.status}`);
    return parseExchangeRateApi(json);
  }

  /** True when the last successful fetch is older than the refresh interval (or there is none). */
  private async due(s: FxRateSettings) {
    const r = await this.db.one(
      `select max(created_at) as at from public.nx_fx_rate_fetches where status = 'OK'`,
    );
    // Five minutes of slack so an hourly job does not skip a whole hour.
    return !r?.at || Date.now() - new Date(r.at).getTime() >= s.refreshHours * 3600_000 - 5 * 60_000;
  }

  /**
   * Fetches and stores the rates. The job calls it every hour and it only fetches when due;
   * an administrator can force it (button «Actualizar ahora»). Returns a summary, or null when nothing ran.
   */
  async refresh(opts: { force?: boolean; actorUserId?: string } = {}) {
    const s = await this.settings.get('fx.rates');
    if (!opts.force && (!s.enabled || !(await this.due(s)))) return null;
    const base = await this.settings.currency();
    const codes = s.currencies.map((c) => c.code).filter((c) => c !== base);
    if (!codes.length) return null;

    const providers = [s.provider, ...(s.fallbackProvider !== 'NONE' ? [s.fallbackProvider] : [])];
    let snap: ProviderSnapshot | null = null;
    const errors: string[] = [];
    for (const p of providers) {
      try {
        snap = await this.fetchProvider(p);
        break;
      } catch (e: any) {
        const msg = String(e?.message ?? e).slice(0, 1000);
        errors.push(msg);
        await this.db.exec(
          `insert into public.nx_fx_rate_fetches (provider, status, base_currency, error, triggered_by) values ($1, 'FAILED', $2, $3, $4)`,
          [p, base, msg, opts.actorUserId ?? null],
        );
      }
    }
    if (!snap) throw new Error(`No se pudieron obtener las tasas: ${errors.join(' · ')}`);
    const { rates, missing } = crossRates(snap, base, codes);

    const summary = await this.db.tx(async (c) => {
      const fetch = await this.db.one<{ id: string }>(
        `insert into public.nx_fx_rate_fetches (provider, status, base_currency, rate_at, error, triggered_by)
         values ($1, 'OK', $2, $3, $4, $5) returning id`,
        [snap!.provider, base, snap!.rateAt, missing.length ? `Sin tasa para: ${missing.join(', ')}` : null, opts.actorUserId ?? null],
        c,
      );
      const current = await this.db.many<{ currency_code: string; rate: string }>(
        `select distinct on (currency_code) currency_code, rate::text as rate
           from public.nx_fx_rates where base_currency = $1 and status = 'ACTIVE' and currency_code = any($2)
          order by currency_code, created_at desc`,
        [base, Object.keys(rates)],
        c,
      );
      const prev = new Map(current.map((r) => [r.currency_code, Number(r.rate)]));
      let active = 0;
      let held = 0;
      for (const [code, rate] of Object.entries(rates)) {
        const change = changePercent(prev.get(code), rate);
        const status = change != null && change > s.maxChangePercent ? 'HELD' : 'ACTIVE';
        status === 'HELD' ? held++ : active++;
        await this.db.exec(
          `insert into public.nx_fx_rates (fetch_id, base_currency, currency_code, rate, previous_rate, change_percent, status, rate_at)
           values ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [fetch!.id, base, code, rate, prev.get(code) ?? null, change == null ? null : Number(change.toFixed(4)), status, snap!.rateAt],
          c,
        );
      }
      return { active, held };
    });
    if (summary.held) this.logger.warn(`FX rates held for approval (moved more than ${s.maxChangePercent} %): ${summary.held}`);
    return `FX rates from ${snap.provider}: ${summary.active} updated, ${summary.held} held${missing.length ? `, missing ${missing.join(',')}` : ''}`;
  }

  /**
   * Usable rates now: latest ACTIVE rate of each enabled currency, with its margin, no older than
   * maxAgeHours. Empty when the feature is off. Phase 2 (buyer prices) reads this.
   */
  async current() {
    const s = await this.settings.get('fx.rates');
    const base = await this.settings.currency();
    const rows = await this.rows(base, s);
    return { enabled: s.enabled, base, rates: s.enabled ? rows.filter((r) => !r.stale) : [] };
  }

  private async rows(base: string, s: FxRateSettings) {
    const codes = s.currencies.map((c) => c.code);
    const latest = await this.db.many(
      `select distinct on (r.currency_code) r.currency_code as code, r.rate::text as rate, r.rate_at, r.created_at as fetched_at, f.provider
         from public.nx_fx_rates r join public.nx_fx_rate_fetches f on f.id = r.fetch_id
        where r.base_currency = $1 and r.status = 'ACTIVE' and r.currency_code = any($2)
        order by r.currency_code, r.created_at desc`,
      [base, codes],
    );
    const byCode = new Map(latest.map((r: any) => [r.code, r]));
    const maxAgeMs = s.maxAgeHours * 3600_000;
    return s.currencies.map((c) => {
      const r: any = byCode.get(c.code);
      if (!r) return { code: c.code, marginPercent: c.marginPercent, countries: c.countries, rate: null, effectiveRate: null, rateAt: null, fetchedAt: null, provider: null, stale: true };
      const rate = Number(r.rate);
      return {
        code: c.code,
        marginPercent: c.marginPercent,
        countries: c.countries,
        rate,
        effectiveRate: effectiveRate(rate, c.marginPercent),
        rateAt: r.rate_at,
        fetchedAt: r.fetched_at,
        provider: r.provider,
        stale: Date.now() - new Date(r.fetched_at).getTime() > maxAgeMs,
      };
    });
  }

  /**
   * What buyers' browsers need to show local prices (public, GET /fx/display): only current rates
   * (with margin) of currencies tied to at least one country, and nothing at all while it is off.
   * Payments are charged in `base`; these rates only show an equivalent.
   */
  async display() {
    const s = await this.settings.get('fx.rates');
    const base = await this.settings.currency();
    if (!s.enabled || !s.showToBuyers) return { enabled: false, base, showSelector: false, currencies: [], attribution: null };
    const rows = (await this.rows(base, s)).filter((r) => !r.stale && r.effectiveRate && r.countries.length && r.code !== base);
    return {
      enabled: rows.length > 0,
      base,
      showSelector: s.showSelector,
      currencies: rows.map((r) => ({ code: r.code, rate: r.effectiveRate, countries: r.countries, rateAt: r.rateAt })),
      // ExchangeRate-API's open endpoint asks for a credit wherever its rates are shown.
      attribution: rows.some((r) => r.provider === 'EXCHANGERATE_API') ? { text: 'Rates By Exchange Rate API', url: 'https://www.exchangerate-api.com' } : null,
    };
  }

  /** Admin screen: current rates, rates waiting for approval and the last fetches. */
  async status() {
    const s = await this.settings.get('fx.rates');
    const base = await this.settings.currency();
    const [rates, held, fetches] = await Promise.all([
      this.rows(base, s),
      this.db.many(
        `select id, currency_code as code, rate::text as rate, previous_rate::text as "previousRate", change_percent::float as "changePercent", rate_at as "rateAt", created_at as "fetchedAt"
           from public.nx_fx_rates where base_currency = $1 and status = 'HELD' order by created_at desc limit 50`,
        [base],
      ),
      this.db.many(
        `select provider, status, rate_at as "rateAt", error, created_at as "createdAt" from public.nx_fx_rate_fetches order by created_at desc limit 10`,
      ),
    ]);
    return {
      base,
      enabled: s.enabled,
      keyConfigured: this.keyConfigured(s.provider),
      fallbackKeyConfigured: s.fallbackProvider === 'NONE' || this.keyConfigured(s.fallbackProvider),
      rates,
      held,
      fetches,
    };
  }

  /** Approves a HELD rate: it becomes the current one; older held rates of that currency are rejected. */
  async review(id: string, approve: boolean, actorUserId: string) {
    return this.db.tx(async (c) => {
      const r = await this.db.one(`select id, base_currency, currency_code, status, created_at from public.nx_fx_rates where id = $1 for update`, [id], c);
      if (!r) throw notFound('Tasa de cambio');
      if (r.status !== 'HELD') throw conflict('FX_RATE_NOT_HELD', 'Esta tasa ya fue revisada.');
      if (approve) {
        const newer = await this.db.one(
          `select 1 from public.nx_fx_rates where base_currency = $1 and currency_code = $2 and status = 'ACTIVE' and created_at > $3 limit 1`,
          [r.base_currency, r.currency_code, r.created_at],
          c,
        );
        if (newer) throw badRequest('FX_RATE_OUTDATED', 'Ya hay una tasa más reciente en uso para esta moneda.');
      }
      await this.db.exec(
        `update public.nx_fx_rates set status = $2, reviewed_by = $3, reviewed_at = now() where id = $1`,
        [id, approve ? 'ACTIVE' : 'REJECTED', actorUserId],
        c,
      );
      if (approve)
        await this.db.exec(
          `update public.nx_fx_rates set status = 'REJECTED', reviewed_by = $4, reviewed_at = now()
            where base_currency = $1 and currency_code = $2 and status = 'HELD' and created_at < $3`,
          [r.base_currency, r.currency_code, r.created_at, actorUserId],
          c,
        );
      return { ok: true };
    });
  }
}

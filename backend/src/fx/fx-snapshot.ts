import { Logger } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { SettingsService } from '../settings/settings.service';
import { currencyDigits } from '../common/currencies';
import { FxRatesService } from './fx-rates.service';

/**
 * Local-currency equivalent frozen when the buyer places the order (receipt, confirmation e-mail).
 * Informative only: the order is charged and accounted in the marketplace currency. Every call here
 * is best effort: a missing table or rate never blocks a checkout, a receipt or an e-mail.
 */
export interface OrderFxSnapshot {
  baseCurrency: string;
  currency: string;
  /** 1 base = rate local, margin included (the rate the buyer saw) */
  rate: number;
  rateAt: string;
  baseTotal: string;
  localTotal: string;
}

const logger = new Logger('FxSnapshot');

/** Saves the equivalent for a checkout (delivery country → its local currency), once. */
export async function saveCheckoutFxSnapshot(db: DbService, settings: SettingsService, checkoutSessionId: string, country: string | null | undefined) {
  try {
    if (!country) return;
    const display = await new FxRatesService(db, settings).display();
    if (!display.enabled) return;
    const cc = country.toUpperCase();
    const cur = display.currencies.find((c) => c.countries.includes(cc));
    if (!cur?.rate) return;
    const pay = await db.one(
      `select expected_amount::text as amount, currency_code from public.payments where checkout_session_id = $1 order by created_at desc limit 1`,
      [checkoutSessionId],
    );
    if (!pay || pay.currency_code !== display.base) return;
    const digits = currencyDigits(cur.code);
    const local = (Math.round(Number(pay.amount) * cur.rate * 10 ** digits) / 10 ** digits).toFixed(digits);
    await db.exec(
      `insert into public.nx_checkout_fx_snapshots (checkout_session_id, country_code, base_currency, currency_code, rate, rate_at, base_total, local_total)
       values ($1, $2, $3, $4, $5, $6, $7, $8) on conflict (checkout_session_id) do nothing`,
      [checkoutSessionId, cc, display.base, cur.code, cur.rate, cur.rateAt, pay.amount, local],
    );
  } catch (e: any) {
    logger.warn(`Local-currency snapshot skipped for checkout ${checkoutSessionId}: ${e?.message ?? e}`);
  }
}

/** The equivalent frozen for an order, or null (none, or the feature/table is not there). */
export async function orderFxSnapshot(db: DbService, orderId: string): Promise<OrderFxSnapshot | null> {
  try {
    const r = await db.one(
      `select fx.base_currency, fx.currency_code, fx.rate::float as rate, fx.rate_at, fx.base_total::text as base_total, fx.local_total::text as local_total
         from public.orders o join public.nx_checkout_fx_snapshots fx on fx.checkout_session_id = o.checkout_session_id
        where o.id = $1`,
      [orderId],
    );
    return r
      ? { baseCurrency: r.base_currency, currency: r.currency_code, rate: r.rate, rateAt: new Date(r.rate_at).toISOString(), baseTotal: r.base_total, localTotal: r.local_total }
      : null;
  } catch {
    return null;
  }
}

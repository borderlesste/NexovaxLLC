import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DbService } from '../db/db.service';
import { SettingsService } from '../settings/settings.service';
import { StripeService, fromStripeAmount } from './stripe.service';
import { PaypalService } from './paypal.service';
import { MoncashService } from './moncash.service';
import { applyRate, fromMinor, toMinor } from '../common/money';

/** Longest wait between two lookups of the same charge, whatever the attempt number. */
const MAX_DELAY_MINUTES = 24 * 60;

type ChargeRow = { payment_id: string; charge_id: string; provider: 'STRIPE' | 'PAYPAL' | 'MONCASH'; external_charge_id: string; amount: string; paid_at: Date; currency: string; attempts: number };
type Evidence = { id: string; gross: string; fee: string; net: string; currency: string; status: string | null; availableAt: Date | null; createdAt: Date | null; details: unknown[]; exchangeRate?: number | null };
/** What a provider lookup found: the evidence to book, a reason to look again later, or a reason a person must look. */
type Lookup = { ev: Evidence } | { wait: string } | { review: string };
export type ProcessorFeeSyncResult = { recorded: number; waiting: number; review: number; failed: number };

/** Minutes until the next lookup after `attempts` unsuccessful ones: retry, 2×retry, 4×retry… capped at a day. */
export function nextDelayMinutes(retryMinutes: number, attempts: number) {
  return Math.min(MAX_DELAY_MINUTES, retryMinutes * 2 ** Math.max(0, Math.min(attempts - 1, 20)));
}

/**
 * Books what Stripe, PayPal and MonCash really charged for each captured payment.
 *
 * The fee is only known once the provider settles the charge (Stripe's balance transaction,
 * PayPal's seller_receivable_breakdown), so a scheduled job looks up captured charges, stores the
 * evidence (`record_payment_balance_transaction`, which also fills `payments.processor_fee_actual`
 * and the reconciliation record) and posts it to the ledger as DEBIT PROCESSOR_FEE_EXPENSE /
 * CREDIT PROCESSOR_CLEARING. Both database functions are idempotent, so a retried run never books
 * a fee twice, and evidence stored earlier without its ledger entry is posted on the next pass.
 *
 * MonCash does not tell its commission: it is the percentage of the merchant contract (setting `payments.moncash`).
 *
 * Each charge's progress lives in `processor_fee_sync`: a charge that isn't settled yet or whose
 * lookup failed is retried later with a growing delay, so it never takes the place of the others in
 * the batch; one settled in another currency, with PayPal amounts that don't add up or that keeps
 * failing goes to manual review (Admin → Finanzas). A fee is never assumed to be zero.
 */
@Injectable()
export class ProcessorFeesService {
  private readonly logger = new Logger(ProcessorFeesService.name);

  constructor(
    private readonly db: DbService,
    private readonly stripe: StripeService,
    private readonly paypal: PaypalService,
    private readonly settings: SettingsService,
    private readonly moncash: MoncashService,
  ) {}

  async syncPending(): Promise<ProcessorFeeSyncResult> {
    const out: ProcessorFeeSyncResult = { recorded: 0, waiting: 0, review: 0, failed: 0 };
    const envs: string[] = [];
    if (this.stripe.enabled) envs.push(`STRIPE:${this.stripe.environment}`);
    if (this.paypal.enabled) envs.push(`PAYPAL:${this.paypal.environment}`);
    const moncashFee = this.moncash.enabled ? (await this.settings.get('payments.moncash'))?.feePercent ?? null : null;
    if (moncashFee !== null) envs.push(`MONCASH:${this.moncash.environment}`);
    if (!envs.length) return out;
    const sc = await this.settings.get('security.controls');
    // Only charges of the environment the current keys can read (a live key can't see test charges),
    // never tried first, then the ones whose retry is due: a charge that keeps waiting can't starve the rest.
    const rows = await this.db.many<ChargeRow>(
      `select c.payment_id, c.id as charge_id, c.provider_code as provider, c.external_charge_id, p.expected_amount::text as amount, p.paid_at, p.currency_code as currency,
              coalesce(s.attempts, 0) as attempts
         from public.payment_charges c join public.payments p on p.id = c.payment_id
         left join public.processor_fee_sync s on s.payment_charge_id = c.id
        where p.paid_at is not null and c.external_charge_id is not null
          and (c.provider_code || ':' || c.environment) = any($1)
          and coalesce(s.status, 'PENDING') = 'PENDING' and (s.next_attempt_at is null or s.next_attempt_at <= now())
        order by s.next_attempt_at asc nulls first, p.paid_at
        limit $2`,
      [envs, sc.processorFeeBatchSize],
    );
    for (const r of rows) {
      let found: Lookup;
      try {
        found = r.provider === 'STRIPE' ? await this.stripeEvidence(r.external_charge_id)
          : r.provider === 'MONCASH' ? this.moncashEvidence(r, moncashFee!) : await this.paypalEvidence(r.external_charge_id);
      } catch (e: any) {
        found = { wait: `ERROR: ${String(e?.message ?? e).slice(0, 300)}` };
        out.failed++;
      }
      if ('ev' in found && found.ev.currency !== r.currency) {
        const rate = found.ev.exchangeRate ? ` (tipo de cambio ${found.ev.exchangeRate})` : '';
        found = { review: `CURRENCY_MISMATCH: liquidado en ${found.ev.currency}, pago en ${r.currency}; comisión ${found.ev.fee} ${found.ev.currency}${rate}` };
      }
      if ('ev' in found) {
        const ev = found.ev;
        try {
          await this.db.tx(async (c) => {
            const corr = randomUUID();
            const bt = await this.db.one<{ id: string }>(
              `select public.record_payment_balance_transaction($1,$2,$3,'CHARGE',$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12::jsonb,$13) as id`,
              [r.payment_id, r.charge_id, ev.id, ev.gross, ev.fee, ev.net, ev.currency, ev.status, ev.availableAt, ev.createdAt,
               JSON.stringify(ev.details), JSON.stringify({ source: 'processor-fee-sync' }), corr],
              c,
            );
            // Returns null without a ledger entry when the fee is a confirmed zero.
            await this.db.exec(`select public.post_processor_fee_balance_transaction_to_ledger($1,$2,null,$3)`, [bt!.id, `processor-fee:${bt!.id}`, corr], c);
            await this.mark(r.charge_id, 'DONE', r.attempts + 1, null, null, c);
          });
          out.recorded++;
          continue;
        } catch (e: any) {
          // Rolled back as a whole (evidence included): retried like any other failure.
          found = { wait: `ERROR: ${String(e?.message ?? e).slice(0, 300)}` };
          out.failed++;
        }
      }
      const attempts = r.attempts + 1;
      const wait = 'wait' in found ? found.wait : '';
      if ('review' in found || attempts >= sc.processorFeeMaxAttempts) {
        const reason = 'review' in found ? found.review : `MAX_ATTEMPTS (${attempts}): ${wait}`;
        this.logger.warn(`Processor fee for payment ${r.payment_id} needs manual review: ${reason}`);
        await this.mark(r.charge_id, 'MANUAL_REVIEW', attempts, null, reason).catch((e) => this.logger.warn(`processor_fee_sync ${r.charge_id}: ${e?.message ?? e}`));
        out.review++;
      } else {
        const next = new Date(Date.now() + nextDelayMinutes(sc.processorFeeRetryMinutes, attempts) * 60_000);
        await this.mark(r.charge_id, 'PENDING', attempts, next, wait).catch((e) => this.logger.warn(`processor_fee_sync ${r.charge_id}: ${e?.message ?? e}`));
        if (wait.startsWith('ERROR')) this.logger.warn(`Processor fee for payment ${r.payment_id}: ${wait}`);
        else out.waiting++;
      }
    }
    return out;
  }

  /** Admin «Reintentar» on a charge in manual review (or a pending one): looked up again on the next run. */
  async retry(chargeId: string) {
    const n = await this.db.exec(
      `update public.processor_fee_sync set status = 'PENDING', attempts = 0, next_attempt_at = null, updated_at = now()
        where payment_charge_id = $1 and status <> 'DONE'`,
      [chargeId],
    );
    return { ok: n > 0 };
  }

  private mark(chargeId: string, status: 'PENDING' | 'DONE' | 'MANUAL_REVIEW', attempts: number, next: Date | null, error: string | null, c?: any) {
    return this.db.exec(
      `insert into public.processor_fee_sync (payment_charge_id, status, attempts, next_attempt_at, last_error, updated_at)
       values ($1,$2,$3,$4,$5,now())
       on conflict (payment_charge_id) do update set status = excluded.status, attempts = excluded.attempts,
         next_attempt_at = excluded.next_attempt_at, last_error = excluded.last_error, updated_at = now()`,
      [chargeId, status, attempts, next, error],
      c,
    );
  }

  /**
   * Stripe: the charge's balance transaction. The stored id is normally the charge (ch_/py_); a
   * PaymentIntent id (pi_, when Stripe sent no latest_charge) is resolved to its latest charge.
   */
  private async stripeEvidence(id: string): Promise<Lookup> {
    let ch: any;
    if (id.startsWith('pi_')) {
      const pi: any = await this.stripe.retrieveIntent(id);
      ch = pi.latest_charge;
      if (!ch) return { wait: 'NOT_SETTLED: el PaymentIntent aún no tiene cargo' };
      if (typeof ch === 'string') ch = await this.stripe.api.charges.retrieve(ch, { expand: ['balance_transaction'] });
    } else {
      ch = await this.stripe.api.charges.retrieve(id, { expand: ['balance_transaction'] });
    }
    const bt: any = ch.balance_transaction;
    if (!bt || typeof bt !== 'object') return { wait: 'NOT_SETTLED: Stripe aún no creó la balance transaction' };
    const cur = String(bt.currency).toUpperCase();
    return {
      ev: {
        id: bt.id,
        gross: fromStripeAmount(bt.amount, cur),
        fee: fromStripeAmount(bt.fee, cur),
        net: fromStripeAmount(bt.net, cur),
        currency: cur,
        status: bt.status ?? null,
        availableAt: bt.available_on ? new Date(bt.available_on * 1000) : null,
        createdAt: bt.created ? new Date(bt.created * 1000) : null,
        details: (bt.fee_details ?? []).map((f: any) => ({ type: f.type, amount: fromStripeAmount(f.amount, String(f.currency).toUpperCase()), description: f.description ?? null })),
        exchangeRate: bt.exchange_rate ?? null,
      },
    };
  }

  /** MonCash: the percentage of the contract on what was charged, in the marketplace currency. */
  private moncashEvidence(r: ChargeRow, feePercent: number): Lookup {
    const gross = toMinor(r.amount);
    const fee = applyRate(gross, (feePercent / 100).toFixed(4));
    return {
      ev: {
        id: `moncash:${r.external_charge_id}`, gross: fromMinor(gross), fee: fromMinor(fee), net: fromMinor(gross - fee), currency: r.currency,
        status: null, availableAt: null, createdAt: r.paid_at, details: [{ type: 'moncash_fee', amount: fromMinor(fee), description: `${feePercent} %` }],
      },
    };
  }

  /**
   * PayPal: the capture's seller_receivable_breakdown. A missing paypal_fee means "not known", never zero;
   * every amount must be in the gross currency and net_amount, when PayPal sends it, must equal gross − fee.
   */
  private async paypalEvidence(captureId: string): Promise<Lookup> {
    const cap: any = await this.paypal.getCapture(captureId);
    const b = cap?.seller_receivable_breakdown;
    if (!b?.gross_amount?.value) return { wait: `NOT_SETTLED: PayPal aún no liquidó la captura (estado ${cap?.status ?? '?'})` };
    const cur = String(b.gross_amount.currency_code).toUpperCase();
    if (b.paypal_fee?.value == null) return { wait: 'PAYPAL_FEE_MISSING: PayPal no informó la comisión' };
    const feeCur = String(b.paypal_fee.currency_code ?? cur).toUpperCase();
    if (feeCur !== cur || b.exchange_rate || b.receivable_amount)
      return { review: `CURRENCY_MISMATCH: PayPal convirtió la moneda (bruto ${b.gross_amount.value} ${cur}, comisión ${b.paypal_fee.value} ${feeCur}${b.exchange_rate?.value ? `, tipo de cambio ${b.exchange_rate.value}` : ''})` };
    const gross = toMinor(b.gross_amount.value);
    const fee = toMinor(b.paypal_fee.value);
    if (b.net_amount?.value != null) {
      const netCur = String(b.net_amount.currency_code ?? cur).toUpperCase();
      if (netCur !== cur || toMinor(b.net_amount.value) !== gross - fee)
        return { review: `PAYPAL_NET_MISMATCH: bruto ${b.gross_amount.value} − comisión ${b.paypal_fee.value} ≠ neto ${b.net_amount.value} ${netCur} (otras deducciones)` };
    }
    return {
      ev: {
        id: `paypal-capture:${captureId}`,
        gross: fromMinor(gross),
        fee: fromMinor(fee),
        net: fromMinor(gross - fee),
        currency: cur,
        status: cap.status ?? null,
        availableAt: null,
        createdAt: cap.create_time ? new Date(cap.create_time) : null,
        details: [{ type: 'paypal_fee', amount: fromMinor(fee) }],
      },
    };
  }
}

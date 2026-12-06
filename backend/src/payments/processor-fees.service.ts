import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DbService } from '../db/db.service';
import { StripeService, fromStripeAmount } from './stripe.service';
import { PaypalService } from './paypal.service';
import { fromMinor, toMinor } from '../common/money';

/** At most this many charges are looked up per run, so a backlog can't hold the job for long. */
const BATCH = 25;

type ChargeRow = { payment_id: string; charge_id: string; provider: 'STRIPE' | 'PAYPAL'; external_charge_id: string; currency: string };
type Evidence = { id: string; gross: string; fee: string; net: string; currency: string; status: string | null; availableAt: Date | null; createdAt: Date | null; details: unknown[] };

/**
 * Books what Stripe and PayPal really charged for each captured payment.
 *
 * The fee is only known once the provider settles the charge (Stripe's balance transaction,
 * PayPal's seller_receivable_breakdown), so a scheduled job looks up every captured charge
 * that has no fee evidence yet, stores it (`record_payment_balance_transaction`, which also
 * fills `payments.processor_fee_actual` and the reconciliation record) and posts it to the
 * ledger as DEBIT PROCESSOR_FEE_EXPENSE / CREDIT PROCESSOR_CLEARING. Both database functions
 * are idempotent, so a retried run never books a fee twice.
 */
@Injectable()
export class ProcessorFeesService {
  private readonly logger = new Logger(ProcessorFeesService.name);

  constructor(
    private readonly db: DbService,
    private readonly stripe: StripeService,
    private readonly paypal: PaypalService,
  ) {}

  async syncPending(): Promise<{ recorded: number; waiting: number }> {
    const envs: string[] = [];
    if (this.stripe.enabled) envs.push(`STRIPE:${this.stripe.environment}`);
    if (this.paypal.enabled) envs.push(`PAYPAL:${this.paypal.environment}`);
    if (!envs.length) return { recorded: 0, waiting: 0 };
    // Only charges of the environment the current keys can read (a live key can't see test charges).
    const rows = await this.db.many<ChargeRow>(
      `select c.payment_id, c.id as charge_id, c.provider_code as provider, c.external_charge_id, p.currency_code as currency
         from public.payment_charges c join public.payments p on p.id = c.payment_id
        where p.paid_at is not null and c.external_charge_id is not null
          and (c.provider_code || ':' || c.environment) = any($1)
          and not exists (select 1 from public.payment_provider_balance_transactions bt
                           where bt.payment_id = c.payment_id and bt.transaction_type = 'CHARGE')
        order by p.paid_at limit ${BATCH}`,
      [envs],
    );
    let recorded = 0;
    let waiting = 0;
    for (const r of rows) {
      try {
        const ev = r.provider === 'STRIPE' ? await this.stripeEvidence(r.external_charge_id) : await this.paypalEvidence(r.external_charge_id);
        if (!ev) { waiting++; continue; }
        if (ev.currency !== r.currency) {
          // Settled in another currency (currency conversion by the provider): needs a person.
          this.logger.warn(`Processor fee for payment ${r.payment_id} settled in ${ev.currency}, payment in ${r.currency}: not booked`);
          waiting++;
          continue;
        }
        await this.db.tx(async (c) => {
          const corr = randomUUID();
          const bt = await this.db.one<{ id: string }>(
            `select public.record_payment_balance_transaction($1,$2,$3,'CHARGE',$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12::jsonb,$13) as id`,
            [r.payment_id, r.charge_id, ev.id, ev.gross, ev.fee, ev.net, ev.currency, ev.status, ev.availableAt, ev.createdAt,
             JSON.stringify(ev.details), JSON.stringify({ source: 'processor-fee-sync' }), corr],
            c,
          );
          await this.db.exec(`select public.post_processor_fee_balance_transaction_to_ledger($1,$2,null,$3)`, [bt!.id, `processor-fee:${bt!.id}`, corr], c);
        });
        recorded++;
      } catch (e: any) {
        this.logger.warn(`Processor fee for payment ${r.payment_id}: ${e?.message ?? e}`);
      }
    }
    return { recorded, waiting };
  }

  /** Stripe: the charge's balance transaction (null while Stripe hasn't created it yet). */
  private async stripeEvidence(chargeId: string): Promise<Evidence | null> {
    const ch = await this.stripe.api.charges.retrieve(chargeId, { expand: ['balance_transaction'] });
    const bt: any = ch.balance_transaction;
    if (!bt || typeof bt !== 'object') return null;
    const cur = String(bt.currency).toUpperCase();
    return {
      id: bt.id,
      gross: fromStripeAmount(bt.amount, cur),
      fee: fromStripeAmount(bt.fee, cur),
      net: fromStripeAmount(bt.net, cur),
      currency: cur,
      status: bt.status ?? null,
      availableAt: bt.available_on ? new Date(bt.available_on * 1000) : null,
      createdAt: bt.created ? new Date(bt.created * 1000) : null,
      details: (bt.fee_details ?? []).map((f: any) => ({ type: f.type, amount: fromStripeAmount(f.amount, String(f.currency).toUpperCase()), description: f.description ?? null })),
    };
  }

  /** PayPal: the capture's seller_receivable_breakdown (null while PayPal hasn't settled it). */
  private async paypalEvidence(captureId: string): Promise<Evidence | null> {
    const cap: any = await this.paypal.getCapture(captureId);
    const b = cap?.seller_receivable_breakdown;
    if (!b?.gross_amount?.value) return null;
    const cur = String(b.gross_amount.currency_code).toUpperCase();
    const gross = toMinor(b.gross_amount.value);
    const fee = toMinor(b.paypal_fee?.value ?? '0');
    return {
      id: `paypal-capture:${captureId}`,
      gross: fromMinor(gross),
      fee: fromMinor(fee),
      // What PayPal keeps for itself; other deductions (none today) are not a processor fee.
      net: fromMinor(gross - fee),
      currency: cur,
      status: cap.status ?? null,
      availableAt: null,
      createdAt: cap.create_time ? new Date(cap.create_time) : null,
      details: [{ type: 'paypal_fee', amount: fromMinor(fee) }],
    };
  }
}

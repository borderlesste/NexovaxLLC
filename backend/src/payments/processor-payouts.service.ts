import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DbService } from '../db/db.service';
import { SettingsService } from '../settings/settings.service';
import { StripeService, fromStripeAmount } from './stripe.service';

export type ProcessorPayoutSyncResult = { booked: number; reversed: number; skipped: number };

/**
 * Books Stripe's transfers of the marketplace balance to the bank account (payouts).
 *
 * Captures are booked DEBIT PROCESSOR_CLEARING and fees/refunds CREDIT it, so PROCESSOR_CLEARING is the money
 * Stripe holds for the marketplace. When Stripe pays it out, the money moves to the bank:
 * DEBIT BANK_CASH / CREDIT PROCESSOR_CLEARING. A payout that later fails (the bank returns it) is reversed.
 * Each posting is keyed by the payout id (`stripe-payout:<id>`, `stripe-payout-failed:<id>`), so the job can
 * look at the same payouts on every run without booking them twice. Payouts in a currency other than the
 * marketplace's are only logged (the ledger keeps the marketplace currency).
 */
@Injectable()
export class ProcessorPayoutsService {
  private readonly logger = new Logger(ProcessorPayoutsService.name);

  constructor(
    private readonly db: DbService,
    private readonly stripe: StripeService,
    private readonly settings: SettingsService,
  ) {}

  async syncStripePayouts(): Promise<ProcessorPayoutSyncResult> {
    const out: ProcessorPayoutSyncResult = { booked: 0, reversed: 0, skipped: 0 };
    if (!this.stripe.enabled) return out;
    const [currency, sc] = await Promise.all([this.settings.currency(), this.settings.get('security.controls')]);
    const since = Math.floor(Date.now() / 1000) - sc.processorPayoutLookbackDays * 86400;
    const payouts: any[] = [];
    await this.stripe.api.payouts.list({ created: { gte: since }, limit: 100 }).autoPagingEach((p: any) => { payouts.push(p); });
    for (const p of payouts) {
      if (p.status !== 'paid' && p.status !== 'failed') continue; // pending / in_transit / canceled: nothing moved yet
      const cur = String(p.currency).toUpperCase();
      if (cur !== currency) {
        this.logger.warn(`Stripe payout ${p.id} in ${cur}, marketplace in ${currency}: not booked`);
        out.skipped++;
        continue;
      }
      try {
        if (p.status === 'paid') out.booked += (await this.post(p, currency, false)) ? 1 : 0;
        // Failed after being paid: the bank sent it back to Stripe. Only reversed if it had been booked.
        else if (await this.booked(`stripe-payout:${p.id}`)) out.reversed += (await this.post(p, currency, true)) ? 1 : 0;
      } catch (e: any) {
        this.logger.warn(`Stripe payout ${p.id}: ${e?.message ?? e}`);
      }
    }
    return out;
  }

  private async booked(key: string) {
    return !!(await this.db.one(`select 1 from public.ledger_batches where idempotency_key = $1 and status = 'POSTED'`, [key]));
  }

  /** Posts the payout (or its reversal); false when it was already booked. */
  private post(p: any, currency: string, reversal: boolean): Promise<boolean> {
    const key = `${reversal ? 'stripe-payout-failed' : 'stripe-payout'}:${p.id}`;
    const amount = fromStripeAmount(p.amount, currency);
    return this.db.tx(async (c) => {
      const exists = await this.db.one(`select 1 from public.ledger_batches where idempotency_key = $1 for update`, [key], c);
      if (exists) return false;
      const bank = await this.db.one<{ id: string }>(`select public.get_or_create_ledger_account('BANK_CASH',$1,null,null,null) as id`, [currency], c);
      const clearing = await this.db.one<{ id: string }>(`select public.get_or_create_ledger_account('PROCESSOR_CLEARING',$1,null,null,null) as id`, [currency], c);
      const batch = await this.db.one<{ id: string }>(
        `insert into public.ledger_batches (batch_type, status, currency_code, source_type, idempotency_key, correlation_id, description, metadata)
         values ($1,'DRAFT',$2,'PROCESSOR_PAYOUT',$3,$4,$5,$6::jsonb) returning id`,
        [reversal ? 'PROCESSOR_PAYOUT_REVERSAL' : 'PROCESSOR_PAYOUT', currency, key, randomUUID(),
         reversal ? 'Stripe payout returned by the bank' : 'Stripe payout to the bank account',
         JSON.stringify({ provider: 'STRIPE', environment: this.stripe.environment, payoutId: p.id, arrivalDate: p.arrival_date ? new Date(p.arrival_date * 1000).toISOString() : null, failureCode: p.failure_code ?? null })],
        c,
      );
      const [debit, credit] = reversal ? [clearing!.id, bank!.id] : [bank!.id, clearing!.id];
      await this.db.exec(`select public.add_ledger_entry($1,$2,'DEBIT',$3,$4,null,null,$5,'{}'::jsonb)`, [batch!.id, debit, amount, `${key}:debit`, reversal ? 'Payout devuelto a Stripe' : 'Depósito de Stripe en el banco'], c);
      await this.db.exec(`select public.add_ledger_entry($1,$2,'CREDIT',$3,$4,null,null,$5,'{}'::jsonb)`, [batch!.id, credit, amount, `${key}:credit`, reversal ? 'Payout fallido' : 'Salida del saldo de Stripe'], c);
      await this.db.exec(`select public.post_ledger_batch($1)`, [batch!.id], c);
      return true;
    });
  }
}

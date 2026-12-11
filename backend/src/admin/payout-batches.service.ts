import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PoolClient } from 'pg';
import { DbService } from '../db/db.service';
import { SettingsService } from '../settings/settings.service';
import { MailService } from '../mail/mail.service';
import { RequestUser } from '../auth/auth';
import { badRequest, conflict, notFound } from '../common/errors';
import { decrypt } from '../common/crypto';
import { planBatches, PayoutBatchSettings } from './payout-batch-settings';

type Candidate = {
  id: string; number: string; amount: string; currency: string; method: string; requestedAt: Date; status: string;
  sellerId: string; seller: string; accountId: string | null; accountLabel: string | null; accountLast4: string | null;
  accountStatus: string | null; verification: string | null;
};
export type SkipReason = 'NO_ACCOUNT' | 'ACCOUNT_NOT_ACTIVE' | 'ACCOUNT_NOT_VERIFIED' | 'PENDING_APPROVAL';

const PENDING = ['REQUESTED', 'APPROVAL_REQUIRED'];

/**
 * Batch payouts (Admin → Finanzas → Pagos por lote).
 *
 * Payouts ready to pay are cut into batches (one currency and payout method each, at most N payouts and,
 * optionally, at most an amount; see payout-batch-settings.ts). The team downloads the batch file, uploads it
 * to the bank or PayPal, marks the batch as sent (payouts go PROCESSING) and, when the bank confirms, marks it
 * paid, listing the payouts the bank rejected. Every step uses the same payout functions as paying one by one.
 */
@Injectable()
export class PayoutBatchesService {
  private readonly logger = new Logger(PayoutBatchesService.name);
  private ready?: boolean;

  constructor(
    private readonly db: DbService,
    private readonly settings: SettingsService,
    private readonly mail: MailService,
  ) {}

  /** False until the migration that creates the batch tables has run. */
  async tablesReady(): Promise<boolean> {
    if (this.ready) return true;
    const r = await this.db.one<{ ok: boolean }>(`select to_regclass('public.nx_payout_batch_items') is not null as ok`);
    this.ready = !!r?.ok;
    return this.ready;
  }

  private async requireReady() {
    if (!(await this.tablesReady())) throw conflict('PAYOUT_BATCHES_NOT_READY', 'Falta aplicar la migración de pagos por lote.');
  }

  /** Active batch of a payout (OPEN or SENT), or null. Used to stop paying it one by one meanwhile. */
  async activeBatchOf(payoutId: string, c?: PoolClient): Promise<string | null> {
    if (!(await this.tablesReady())) return null;
    const r = await this.db.one<{ number: string }>(
      `select b.number from public.nx_payout_batch_items i join public.nx_payout_batches b on b.id = i.batch_id where i.payout_id = $1 and i.active`,
      [payoutId],
      c,
    );
    return r?.number ?? null;
  }

  private async candidates(s: PayoutBatchSettings, f: { currency?: string; method?: string }, c?: PoolClient) {
    // Pending ones are listed too: they go in when approvePendingOnBuild is on, otherwise they show as skipped.
    const statuses = ['APPROVED', ...PENDING];
    const rows = await this.db.many<Candidate>(
      `select p.id, 'PO-' || p.public_number as number, p.requested_amount::text as amount, p.currency_code as currency,
              coalesce(a.method_code, 'UNKNOWN') as method, p.requested_at as "requestedAt", p.status,
              p.seller_id as "sellerId", coalesce(ssp.display_name, s.slug) as seller,
              a.id as "accountId", a.display_label as "accountLabel", a.display_last4 as "accountLast4",
              a.status as "accountStatus", a.verification_status as verification
         from public.payouts p join public.sellers s on s.id = p.seller_id
         left join public.seller_store_profiles ssp on ssp.seller_id = s.id
         left join public.seller_payout_accounts a on a.id = p.seller_payout_account_id
        where p.status = any($1::text[])
          and not exists (select 1 from public.nx_payout_batch_items i where i.payout_id = p.id and i.active)
          and ($2::text is null or p.currency_code = $2) and ($3::text is null or a.method_code = $3)
        order by p.requested_at
        ${c ? 'for update of p' : ''}`,
      [statuses, f.currency ?? null, f.method ?? null],
      c,
    );
    const eligible: Candidate[] = [];
    const skipped: (Candidate & { reason: SkipReason })[] = [];
    for (const r of rows) {
      const reason: SkipReason | null = !r.accountId ? 'NO_ACCOUNT'
        : r.accountStatus !== 'ACTIVE' ? 'ACCOUNT_NOT_ACTIVE'
        : s.requireVerifiedAccount && !['VERIFIED', 'NOT_REQUIRED'].includes(r.verification ?? '') ? 'ACCOUNT_NOT_VERIFIED'
        : PENDING.includes(r.status) && !s.approvePendingOnBuild ? 'PENDING_APPROVAL'
        : null;
      if (reason) skipped.push({ ...r, reason });
      else eligible.push(r);
    }
    return { eligible, skipped };
  }

  private view(r: Candidate) {
    return {
      id: r.id, number: r.number, amount: r.amount, currency: r.currency, method: r.method, requestedAt: r.requestedAt, status: r.status,
      seller: { id: r.sellerId, name: r.seller }, account: { id: r.accountId, label: r.accountLabel, last4: r.accountLast4 },
    };
  }

  /** How the payouts ready today would be cut, without creating anything. */
  async preview(f: { currency?: string; method?: string } = {}) {
    await this.requireReady();
    const s = await this.settings.get('finance.payout_batches');
    const { eligible, skipped } = await this.candidates(s, f);
    const plan = planBatches(eligible, s);
    return {
      settings: s,
      batches: plan.map((b) => ({ currency: b.currency, method: b.method, total: b.total, count: b.items.length, oversize: b.oversize, payouts: b.items.map((i) => this.view(i)) })),
      skipped: skipped.map((r) => ({ ...this.view(r), reason: r.reason })),
    };
  }

  private async nextNumber(prefix: string, c: PoolClient) {
    const year = new Date().getUTCFullYear();
    const r = await this.db.one<{ n: number }>(
      `insert into public.nx_payout_batch_counters (prefix, year, last_number) values ($1, $2, 1)
       on conflict (prefix, year) do update set last_number = nx_payout_batch_counters.last_number + 1 returning last_number as n`,
      [prefix, year],
      c,
    );
    return `${prefix}-${year}-${String(r!.n).padStart(4, '0')}`;
  }

  /** Creates the batches for the payouts ready to pay. */
  async build(admin: RequestUser, f: { currency?: string; method?: string } = {}) {
    await this.requireReady();
    const s = await this.settings.get('finance.payout_batches');
    if (!s.enabled) throw conflict('PAYOUT_BATCHES_DISABLED', 'Los pagos por lote están desactivados en Configuración.');
    const created = await this.db.tx(async (c) => {
      await this.db.exec(`select pg_advisory_xact_lock(hashtext('nexovax:payout-batches'))`, [], c);
      const { eligible } = await this.candidates(s, f, c);
      if (!eligible.length) throw conflict('NO_PAYOUTS_READY', 'No hay retiros listos para pagar en lote.');
      const corr = randomUUID();
      for (const p of eligible.filter((x) => PENDING.includes(x.status)))
        await this.db.exec(`select public.approve_payout($1,$2,$3,$4,now())`, [p.id, admin.id, 'Aprobado al crear el lote de pagos', corr], c);
      const out: { id: string; number: string; count: number; total: string; currency: string; method: string; oversize: boolean }[] = [];
      for (const b of planBatches(eligible, s)) {
        const number = await this.nextNumber(s.numberPrefix, c);
        const row = await this.db.one<{ id: string }>(
          `insert into public.nx_payout_batches (number, currency_code, method_code, payout_count, total_amount, limits, oversize, created_by)
           values ($1,$2,$3,$4,$5,$6::jsonb,$7,$8) returning id`,
          [number, b.currency, b.method, b.items.length, b.total, JSON.stringify({ maxPayoutsPerBatch: s.maxPayoutsPerBatch, maxAmountPerBatch: s.maxAmountPerBatch }), b.oversize, admin.id],
          c,
        );
        for (const i of b.items)
          await this.db.exec(`insert into public.nx_payout_batch_items (batch_id, payout_id, seller_id, amount) values ($1,$2,$3,$4)`, [row!.id, i.id, i.sellerId, i.amount], c);
        out.push({ id: row!.id, number, count: b.items.length, total: b.total, currency: b.currency, method: b.method, oversize: b.oversize });
      }
      return out;
    });
    for (const b of created) await this.audit(admin.id, 'PAYOUT.BATCH.CREATED', b.id, { number: b.number, count: b.count, total: b.total, currency: b.currency, method: b.method });
    this.logger.log(`payout batches ${created.map((b) => b.number).join(', ')} created by ${admin.id}`);
    return { batches: created };
  }

  async list(q: { status?: string } = {}) {
    if (!(await this.tablesReady())) return { ready: false, batches: [] };
    const rows = await this.db.many(
      `select id, number, currency_code as currency, method_code as method, status, payout_count as count, total_amount::text as total, oversize,
              created_at as "createdAt", sent_at as "sentAt", completed_at as "completedAt", cancelled_at as "cancelledAt", file_downloaded_at as "fileDownloadedAt",
              (select count(*)::int from public.nx_payout_batch_items i where i.batch_id = b.id and i.status = 'PAID') as paid,
              (select count(*)::int from public.nx_payout_batch_items i where i.batch_id = b.id and i.status = 'FAILED') as failed
         from public.nx_payout_batches b where ($1::text is null or status = $1) order by created_at desc limit 200`,
      [q.status ?? null],
    );
    return { ready: true, batches: rows };
  }

  async get(id: string) {
    await this.requireReady();
    const b = await this.db.one(
      `select id, number, currency_code as currency, method_code as method, status, payout_count as count, total_amount::text as total, oversize, limits,
              created_at as "createdAt", sent_at as "sentAt", bank_reference as "bankReference", completed_at as "completedAt",
              cancelled_at as "cancelledAt", cancel_reason as "cancelReason", file_downloaded_at as "fileDownloadedAt"
         from public.nx_payout_batches b where id = $1`,
      [id],
    );
    if (!b) throw notFound('Lote de pagos');
    const items = await this.db.many(
      `select i.payout_id as "payoutId", 'PO-' || p.public_number as number, i.amount::text as amount, i.status, i.failure_reason as "failureReason",
              p.status as "payoutStatus", p.seller_id as "sellerId", coalesce(ssp.display_name, s.slug) as seller,
              a.display_label as "accountLabel", a.display_last4 as "accountLast4"
         from public.nx_payout_batch_items i join public.payouts p on p.id = i.payout_id
         join public.sellers s on s.id = p.seller_id left join public.seller_store_profiles ssp on ssp.seller_id = s.id
         left join public.seller_payout_accounts a on a.id = p.seller_payout_account_id
        where i.batch_id = $1 order by i.status = 'REMOVED', p.requested_at`,
      [id],
    );
    return { ...b, items };
  }

  private async lockBatch(id: string, c: PoolClient) {
    const b = await this.db.one<{ id: string; number: string; status: string; currency_code: string; method_code: string }>(
      `select id, number, status, currency_code, method_code from public.nx_payout_batches where id = $1 for update`,
      [id],
      c,
    );
    if (!b) throw notFound('Lote de pagos');
    return b;
  }

  private async refreshTotals(id: string, c: PoolClient) {
    await this.db.exec(
      `update public.nx_payout_batches b set payout_count = x.n, total_amount = x.t
         from (select count(*)::int as n, coalesce(sum(amount), 0) as t from public.nx_payout_batch_items where batch_id = $1 and status <> 'REMOVED') x
        where b.id = $1`,
      [id],
      c,
    );
  }

  /**
   * Rows of the file to upload to the bank / PayPal (full destination, decrypted). Every download is audited.
   */
  async file(admin: RequestUser, id: string) {
    await this.requireReady();
    const b = await this.db.one<{ number: string; status: string; currency_code: string; method_code: string }>(
      `select number, status, currency_code, method_code from public.nx_payout_batches where id = $1`,
      [id],
    );
    if (!b) throw notFound('Lote de pagos');
    if (!['OPEN', 'SENT'].includes(b.status)) throw conflict('BATCH_CLOSED', 'Este lote ya está cerrado.');
    const rows = await this.db.many<{ number: string; seller: string; amount: string; method_code: string; country_code: string; ct: Buffer | null; external: string | null; metadata: any }>(
      `select 'PO-' || p.public_number as number, coalesce(ssp.display_name, s.slug) as seller, i.amount::text as amount,
              a.method_code, a.country_code, a.destination_details_ciphertext as ct, a.external_destination_id as external, a.metadata
         from public.nx_payout_batch_items i join public.payouts p on p.id = i.payout_id
         join public.sellers s on s.id = p.seller_id left join public.seller_store_profiles ssp on ssp.seller_id = s.id
         join public.seller_payout_accounts a on a.id = p.seller_payout_account_id
        where i.batch_id = $1 and i.status = 'INCLUDED' order by p.requested_at`,
      [id],
    );
    if (!rows.length) throw conflict('BATCH_EMPTY', 'El lote no tiene retiros.');
    const header = ['reference', 'payout', 'store', 'method', 'holder_name', 'email', 'phone', 'bank_name', 'routing_or_swift', 'account_number', 'account_type', 'document_id', 'country', 'amount', 'currency', 'memo'];
    const data = rows.map((r) => {
      let d: Record<string, string | undefined> = {};
      if (r.ct) {
        try {
          d = JSON.parse(decrypt(r.ct));
        } catch {
          throw conflict('PAYOUT_DETAILS_UNREADABLE', `No se pudieron leer los datos cifrados del retiro ${r.number}.`);
        }
      }
      return [
        `${b.number}/${r.number}`, r.number, r.seller, r.method_code, d.holder_name ?? r.metadata?.holder_name ?? '', d.email ?? (r.method_code === 'PAYPAL' ? r.external ?? '' : ''),
        d.phone ?? '', d.bank_name ?? '', d.routing_or_swift ?? '', d.account_number ?? '', d.account_type ?? '', d.document_id ?? '', r.country_code ?? '',
        r.amount, b.currency_code, `Nexovax ${r.number}`,
      ];
    });
    await this.db.exec(`update public.nx_payout_batches set file_downloaded_at = now(), file_downloaded_by = $2 where id = $1`, [id, admin.id]);
    await this.audit(admin.id, 'PAYOUT.BATCH.FILE_DOWNLOADED', id, { number: b.number, rows: rows.length });
    this.logger.log(`payout batch ${b.number} file downloaded by ${admin.id}`);
    return { filename: `${b.number}-${b.method_code.toLowerCase()}-${b.currency_code.toLowerCase()}.csv`, header, rows: data };
  }

  /** Takes a payout out of an OPEN batch (it goes back to the ready list). */
  async removeItem(admin: RequestUser, id: string, payoutId: string) {
    await this.requireReady();
    await this.db.tx(async (c) => {
      const b = await this.lockBatch(id, c);
      if (b.status !== 'OPEN') throw conflict('BATCH_NOT_OPEN', 'Solo se pueden quitar retiros de un lote abierto.');
      const r = await this.db.one(`update public.nx_payout_batch_items set status = 'REMOVED', active = false, updated_at = now() where batch_id = $1 and payout_id = $2 and status = 'INCLUDED' returning id`, [id, payoutId], c);
      if (!r) throw notFound('Retiro');
      await this.refreshTotals(id, c);
    });
    await this.audit(admin.id, 'PAYOUT.BATCH.ITEM_REMOVED', id, { payoutId });
    return this.get(id);
  }

  async cancel(admin: RequestUser, id: string, reason: string) {
    await this.requireReady();
    await this.db.tx(async (c) => {
      const b = await this.lockBatch(id, c);
      if (b.status !== 'OPEN') throw conflict('BATCH_NOT_OPEN', 'Solo se puede cancelar un lote que aún no se envió al banco.');
      await this.db.exec(`update public.nx_payout_batch_items set status = 'REMOVED', active = false, updated_at = now() where batch_id = $1 and status = 'INCLUDED'`, [id], c);
      await this.db.exec(`update public.nx_payout_batches set status = 'CANCELLED', cancelled_at = now(), cancelled_by = $2, cancel_reason = $3 where id = $1`, [id, admin.id, reason.trim()], c);
    });
    await this.audit(admin.id, 'PAYOUT.BATCH.CANCELLED', id, { reason });
    return this.get(id);
  }

  /** The file was uploaded to the bank: every payout of the batch goes PROCESSING. */
  async markSent(admin: RequestUser, id: string, bankReference?: string) {
    await this.requireReady();
    await this.db.tx(async (c) => {
      const b = await this.lockBatch(id, c);
      if (b.status !== 'OPEN') throw conflict('BATCH_NOT_OPEN', 'El lote ya fue enviado o está cerrado.');
      const items = await this.db.many<{ payout_id: string; number: string }>(
        `select i.payout_id, 'PO-' || p.public_number as number from public.nx_payout_batch_items i join public.payouts p on p.id = i.payout_id
          where i.batch_id = $1 and i.status = 'INCLUDED' order by p.requested_at for update of p`,
        [id],
        c,
      );
      if (!items.length) throw conflict('BATCH_EMPTY', 'El lote no tiene retiros.');
      const corr = randomUUID();
      for (const i of items) {
        const p = await this.db.one<{ status: string }>(`select status from public.payouts where id = $1`, [i.payout_id], c);
        if (p!.status !== 'APPROVED') throw conflict('PAYOUT_NOT_APPROVED', `El retiro ${i.number} ya no está aprobado. Quítalo del lote antes de enviarlo.`);
        const a = await this.db.one<{ id: string }>(`select public.begin_payout_processing($1,$2,$3,now()) as id`, [i.payout_id, `batch:${b.number}:${i.payout_id}`, corr], c);
        await this.db.exec(
          `select public.record_payout_provider_submission($1,$2,$3,$4::jsonb,now())`,
          [a!.id, `batch-${b.number}-${i.payout_id}`, `${b.number}/${i.number}`, JSON.stringify({ method: 'BATCH_FILE', batch: b.number, bank_reference: bankReference?.trim() || null, recorded_by: admin.id })],
          c,
        );
      }
      await this.db.exec(`update public.nx_payout_batches set status = 'SENT', sent_at = now(), sent_by = $2, bank_reference = $3 where id = $1`, [id, admin.id, bankReference?.trim() || null], c);
    });
    await this.audit(admin.id, 'PAYOUT.BATCH.SENT', id, { bankReference: bankReference?.trim() || null });
    return this.get(id);
  }

  /**
   * The bank confirmed the batch: every payout is marked paid except the ones listed as failed, whose money
   * goes back to the store's available balance.
   */
  async settle(admin: RequestUser, id: string, input: { bankReference?: string; failed?: { payoutId: string; reason: string }[] }) {
    await this.requireReady();
    const failed = new Map((input.failed ?? []).map((f) => [f.payoutId, f.reason.trim()]));
    const done: { payoutId: string; paid: boolean; reason?: string }[] = [];
    let number = '';
    await this.db.tx(async (c) => {
      const b = await this.lockBatch(id, c);
      number = b.number;
      if (b.status !== 'SENT') throw conflict('BATCH_NOT_SENT', 'Marca primero el lote como enviado al banco.');
      const items = await this.db.many<{ payout_id: string; amount: string }>(
        `select i.payout_id, p.requested_amount::text as amount from public.nx_payout_batch_items i join public.payouts p on p.id = i.payout_id
          where i.batch_id = $1 and i.status = 'INCLUDED' order by p.requested_at for update of p`,
        [id],
        c,
      );
      for (const k of failed.keys()) if (!items.some((i) => i.payout_id === k)) throw badRequest('PAYOUT_NOT_IN_BATCH', 'Uno de los retiros marcados como fallidos no está en este lote.');
      const corr = randomUUID();
      for (const i of items) {
        const attempt = await this.db.one<{ id: string }>(`select id from public.payout_attempts where payout_id = $1 order by created_at desc limit 1`, [i.payout_id], c);
        if (!attempt) throw conflict('NO_ATTEMPT', 'El retiro no está en procesamiento.');
        const reason = failed.get(i.payout_id);
        if (reason) {
          await this.db.exec(`select public.fail_payout_processing($1,$2,'BATCH_REJECTED',$3,now())`, [i.payout_id, attempt.id, reason], c);
          await this.db.exec(`update public.nx_payout_batch_items set status = 'FAILED', active = false, failure_reason = $3, updated_at = now() where batch_id = $1 and payout_id = $2`, [id, i.payout_id, reason], c);
          done.push({ payoutId: i.payout_id, paid: false, reason });
        } else {
          await this.db.exec(`select public.confirm_payout_paid($1,$2,null,$3,0,$3,$4,$5,now())`, [i.payout_id, attempt.id, i.amount, admin.id, corr], c);
          await this.db.exec(`update public.nx_payout_batch_items set status = 'PAID', active = false, updated_at = now() where batch_id = $1 and payout_id = $2`, [id, i.payout_id], c);
          done.push({ payoutId: i.payout_id, paid: true });
        }
      }
      await this.db.exec(
        `update public.nx_payout_batches set status = 'COMPLETED', completed_at = now(), completed_by = $2, bank_reference = coalesce($3, bank_reference) where id = $1`,
        [id, admin.id, input.bankReference?.trim() || null],
        c,
      );
    });
    for (const d of done)
      this.mail.fire(() => this.mail.payoutUpdated(d.payoutId, d.paid ? 'MARK_PAID' : 'FAIL', d.paid ? `${number}${input.bankReference?.trim() ? ` · ${input.bankReference.trim()}` : ''}` : d.reason));
    await this.audit(admin.id, 'PAYOUT.BATCH.COMPLETED', id, { paid: done.filter((d) => d.paid).length, failed: done.filter((d) => !d.paid).length });
    return this.get(id);
  }

  private async audit(userId: string, action: string, id: string, meta: Record<string, unknown>) {
    try {
      await this.db.exec(
        `select public.record_audit_event('USER', $1::uuid, null::uuid, 'API', $2, 'payout_batch', $3::uuid, null::text, null::uuid, null::uuid,
                null::text, null::text, null::text, null::jsonb, null::jsonb, $4::jsonb, '[]'::jsonb, null::bytea, null::bytea)`,
        [userId, action, id, JSON.stringify(meta)],
      );
    } catch (e: any) {
      this.logger.warn(`payout batch audit ${action}: ${e?.message ?? e}`);
    }
  }
}

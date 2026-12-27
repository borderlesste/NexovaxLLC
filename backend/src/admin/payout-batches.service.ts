import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { PoolClient } from 'pg';
import { DbService } from '../db/db.service';
import { SettingsService } from '../settings/settings.service';
import { MailService } from '../mail/mail.service';
import { RequestUser } from '../auth/auth';
import { AppError, badRequest, conflict, notFound } from '../common/errors';
import { decrypt, encrypt, fingerprint } from '../common/crypto';
import { planBatches, PayoutBatchSettings } from './payout-batch-settings';
import {
  buildFile, destinationOf, Excluded, fileBlocker, fileDate, fileIdModifier, NACHA_FILE_IDS, nachaScope, painMessageId, PayoutFilePlan, PayoutFileRow, planPayoutFiles,
} from './payout-files';

/** Changes whenever the file builder changes what it writes; stored with each export. */
export const PAYOUT_FILE_GENERATOR = 'payout-files/2026-12-14';
const sha256 = (v: string) => createHash('sha256').update(v, 'utf8').digest('hex');

type ItemRow = PayoutFileRow & { accountId: string | null; accountStatus: string | null; verification: string | null; payoutStatus: string; disputed: boolean };
type LiveExport = { id: string; revision: number; status: 'ACTIVE' | 'SUBMITTED' };

type Candidate = {
  id: string; number: string; amount: string; currency: string; method: string; requestedAt: Date; status: string;
  sellerId: string; seller: string; accountId: string | null; accountLabel: string | null; accountLast4: string | null;
  accountStatus: string | null; verification: string | null; accountCountry?: string | null; disputed?: boolean;
};
export type SkipReason = 'NO_ACCOUNT' | 'ACCOUNT_NOT_ACTIVE' | 'ACCOUNT_NOT_VERIFIED' | 'PENDING_APPROVAL' | 'NO_FILE_FORMAT' | 'FILE_SETUP_MISSING' | 'STORE_DISPUTE';
type Skipped = Candidate & { reason: SkipReason; format?: string; missing?: string[] };

const PENDING = ['REQUESTED', 'APPROVAL_REQUIRED'];

/**
 * The store of payout `p` has an open chargeback, dispute or external refund: the same rule as the database's payout
 * guard, which refuses to approve, send or mark paid any payout of that store until it is resolved. Asking first
 * keeps one store from stopping a whole batch.
 */
const DISPUTED = `(exists (select 1 from public.nx_payment_incidents pi join public.seller_orders po on po.order_id = pi.order_id where po.seller_id = p.seller_id and pi.status = 'OPEN')
               or exists (select 1 from public.seller_orders po where po.seller_id = p.seller_id and po.dispute_status in ('OPEN','ACTION_REQUIRED','UNDER_REVIEW')))`;
const names = (rows: { number: string; seller: string }[]) => rows.map((r) => `${r.number} (${r.seller})`).join(', ');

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

  private exportsOk?: boolean;
  /** False until the migration that stores the issued files (20261214010000) has run. */
  private async exportsReady(): Promise<boolean> {
    if (this.exportsOk) return true;
    const r = await this.db.one<{ ok: boolean }>(`select to_regclass('public.nx_payout_batch_export_items') is not null as ok`);
    this.exportsOk = !!r?.ok;
    return this.exportsOk;
  }

  /** Files can only be issued (and batches sent) once issued files can be stored. */
  private async requireExports() {
    if (!(await this.exportsReady())) throw conflict('PAYOUT_EXPORTS_NOT_READY', 'Falta aplicar la migración de los archivos emitidos de pagos por lote.');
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
              a.status as "accountStatus", a.verification_status as verification, a.country_code as "accountCountry",
              ${DISPUTED} as disputed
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
    const skipped: Skipped[] = [];
    for (const r of rows) {
      const reason: SkipReason | null = r.disputed ? 'STORE_DISPUTE'
        : !r.accountId ? 'NO_ACCOUNT'
        : r.accountStatus !== 'ACTIVE' ? 'ACCOUNT_NOT_ACTIVE'
        : s.requireVerifiedAccount && !['VERIFIED', 'NOT_REQUIRED'].includes(r.verification ?? '') ? 'ACCOUNT_NOT_VERIFIED'
        : PENDING.includes(r.status) && !s.approvePendingOnBuild ? 'PENDING_APPROVAL'
        : null;
      // Inside a batch a payout can't be paid one by one: it only goes in if its bank file can be made.
      const blocker = reason ? null : fileBlocker({ method: r.method, country: r.accountCountry ?? null }, r.currency, s.files);
      if (reason) skipped.push({ ...r, reason });
      else if (blocker) skipped.push({ ...r, ...blocker });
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
      skipped: skipped.map((r) => ({ ...this.view(r), reason: r.reason, format: r.format ?? null, missing: r.missing ?? [] })),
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
      const { eligible, skipped } = await this.candidates(s, f, c);
      if (!eligible.length && skipped.some((x) => x.reason === 'FILE_SETUP_MISSING'))
        throw conflict('PAYOUT_FILE_SETUP_MISSING', 'Faltan los datos bancarios de tu empresa para hacer el archivo de estos retiros. Complétalos en Admin → Pagos por lote o paga los retiros uno por uno en Solicitudes de retiro.');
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
              a.display_label as "accountLabel", a.display_last4 as "accountLast4", a.country_code as "accountCountry", a.method_code as "accountMethod",
              i.status = 'INCLUDED' and ${DISPUTED} as disputed
         from public.nx_payout_batch_items i join public.payouts p on p.id = i.payout_id
         join public.sellers s on s.id = p.seller_id left join public.seller_store_profiles ssp on ssp.seller_id = s.id
         left join public.seller_payout_accounts a on a.id = p.seller_payout_account_id
        where i.batch_id = $1 order by i.status = 'REMOVED', p.requested_at`,
      [id],
    );
    const live = await this.liveExport(id);
    const exportView = live ? { id: live.id, revision: live.revision, status: live.status, files: await this.exportFiles(live.id) } : null;
    return { ...b, items, export: exportView };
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

  /** Payouts of the batch with their destination decrypted (kept in memory only). */
  private async fileRows(id: string) {
    const b = await this.db.one<{ number: string; status: string; currency_code: string; method_code: string }>(
      `select number, status, currency_code, method_code from public.nx_payout_batches where id = $1`,
      [id],
    );
    if (!b) throw notFound('Lote de pagos');
    return { batch: b, rows: await this.itemRows(id) };
  }

  /**
   * INCLUDED payouts of the batch with their destination decrypted (kept in memory only) and the state of the
   * payout and its account now. With a client the payouts are locked until the transaction ends.
   */
  private async itemRows(id: string, c?: PoolClient): Promise<ItemRow[]> {
    const rows = await this.db.many<{
      id: string; number: string; seller: string; amount: string; method_code: string; country_code: string | null; ct: Buffer | null; external: string | null; metadata: any;
      account_id: string | null; account_status: string | null; verification: string | null; payout_status: string; disputed: boolean;
    }>(
      `select p.id, 'PO-' || p.public_number as number, coalesce(ssp.display_name, s.slug) as seller, i.amount::text as amount,
              a.method_code, a.country_code, a.destination_details_ciphertext as ct, a.external_destination_id as external, a.metadata,
              a.id as account_id, a.status as account_status, a.verification_status as verification, p.status as payout_status,
              ${DISPUTED} as disputed
         from public.nx_payout_batch_items i join public.payouts p on p.id = i.payout_id
         join public.sellers s on s.id = p.seller_id left join public.seller_store_profiles ssp on ssp.seller_id = s.id
         join public.seller_payout_accounts a on a.id = p.seller_payout_account_id
        where i.batch_id = $1 and i.status = 'INCLUDED' order by p.requested_at
        ${c ? 'for update of p' : ''}`,
      [id],
      c,
    );
    return rows.map((r) => {
      let details: Record<string, string | undefined> | null = {};
      if (r.ct) {
        try {
          details = JSON.parse(decrypt(r.ct));
        } catch {
          details = null;
        }
      }
      if (details && !details.holder_name && r.metadata?.holder_name) details.holder_name = r.metadata.holder_name;
      return {
        payoutId: r.id, number: r.number, seller: r.seller, amount: r.amount, method: r.method_code, country: r.country_code, details, external: r.external,
        accountId: r.account_id, accountStatus: r.account_status, verification: r.verification, payoutStatus: r.payout_status, disputed: r.disputed,
      };
    });
  }

  /**
   * File plan for the payouts as they are now: the payout must still be approved and its account active (and
   * verified when the setting asks for it); anything else is left out with its reason, like bad bank data.
   */
  private plan(rows: ItemRow[], currency: string, s: PayoutBatchSettings): PayoutFilePlan {
    const stale: Excluded[] = [];
    const ok: ItemRow[] = [];
    for (const r of rows) {
      const reason = r.payoutStatus !== 'APPROVED' ? 'PAYOUT_NOT_APPROVED'
        : r.disputed ? 'STORE_DISPUTE'
        : r.accountStatus !== 'ACTIVE' ? 'ACCOUNT_NOT_ACTIVE'
        : s.requireVerifiedAccount && !['VERIFIED', 'NOT_REQUIRED'].includes(r.verification ?? '') ? 'ACCOUNT_NOT_VERIFIED'
        : null;
      if (reason) stale.push({ payoutId: r.payoutId, number: r.number, seller: r.seller, amount: r.amount, country: r.country, format: 'NONE', reason });
      else ok.push(r);
    }
    const plan = planPayoutFiles(ok, currency, s.files);
    return { ...plan, excluded: [...stale, ...plan.excluded] };
  }

  /** The live export of a batch (files issued and not voided), if any. */
  private async liveExport(id: string, c?: PoolClient): Promise<LiveExport | null> {
    if (!(await this.exportsReady())) return null;
    return this.db.one<LiveExport>(
      `select id, revision, status from public.nx_payout_batch_exports where batch_id = $1 and status in ('ACTIVE', 'SUBMITTED') ${c ? 'for update' : ''}`,
      [id],
      c,
    );
  }

  /** Files of an export, without content (safe to show). */
  private async exportFiles(exportId: string, c?: PoolClient) {
    return this.db.many<{
      id: string; seq: number; format: string; country: string | null; count: number; total: string; filename: string; bankFileId: string | null;
      sha256: string; bytes: number; status: string; submittedAt: Date | null; bankReference: string | null; voidedAt: Date | null; voidReason: string | null;
    }>(
      `select id, seq, format, country_code as country, payout_count as count, total_amount::text as total, filename, bank_file_id as "bankFileId",
              content_sha256 as sha256, content_bytes as bytes, status, submitted_at as "submittedAt", bank_reference as "bankReference",
              voided_at as "voidedAt", void_reason as "voidReason"
         from public.nx_payout_batch_export_files where export_id = $1 order by seq`,
      [exportId],
      c,
    );
  }

  /** Next NACHA file id modifier for that origin/destination and day: atomic, never reused. */
  private async nextNachaFileId(s: PayoutBatchSettings, now: Date, c: PoolClient) {
    const r = await this.db.one<{ n: number }>(
      `insert into public.nx_payout_file_id_counters (scope, file_date, last_index) values ($1, $2::date, 1)
       on conflict (scope, file_date) do update set last_index = nx_payout_file_id_counters.last_index + 1 returning last_index as n`,
      [nachaScope(s.files), fileDate(now, s.files.timezone)],
      c,
    );
    if (!r || r.n > NACHA_FILE_IDS)
      throw conflict('NACHA_FILE_IDS_EXHAUSTED', 'Ya se emitieron hoy los 36 archivos NACHA permitidos para este banco. Emite el archivo mañana.');
    return fileIdModifier(r.n);
  }

  /** Public view of a file plan: no account data, only counts, totals and the reasons a payout is left out. */
  private planView(plan: PayoutFilePlan) {
    return {
      files: plan.files.map((f) => ({ format: f.format, country: f.country, count: f.count, total: f.total })),
      excluded: plan.excluded,
      errors: plan.errors,
      ready: !plan.excluded.length && !plan.errors.length && plan.files.length > 0,
    };
  }

  /**
   * Which files the batch will produce (one per format and account country) and which payouts are left out
   * and why. No account data is returned, so it is not audited.
   */
  async checkFiles(id: string) {
    await this.requireReady();
    const s = await this.settings.get('finance.payout_batches');
    const live = await this.liveExport(id);
    if (live) {
      // Files already issued: what counts is what is in them, not what the settings would build today.
      const files = await this.exportFiles(live.id);
      const kept = files.filter((f) => f.status !== 'VOIDED');
      return {
        files: kept.map((f) => ({ format: f.format, country: f.country, count: f.count, total: f.total })),
        excluded: [], errors: [], ready: true, requireMfa: s.files.requireMfa,
        export: { id: live.id, revision: live.revision, status: live.status, files },
      };
    }
    const { batch, rows } = await this.fileRows(id);
    const plan = this.plan(rows, batch.currency_code, s);
    return { ...this.planView(plan), requireMfa: s.files.requireMfa, export: null };
  }

  private requireAal2(admin: RequestUser, s: PayoutBatchSettings, message: string) {
    if (s.files.requireMfa && admin.aal !== 'aal2') throw new AppError('MFA_REQUIRED', message, HttpStatus.FORBIDDEN);
  }

  /**
   * The files to upload to the bank / PayPal (NACHA, ISO 20022 pain.001 or CSV, one per account country),
   * with the full destination. Admin only, second factor when the setting asks for it; every download is
   * audited.
   *
   * The first download issues an export under the batch lock: every payout must fit in a file (state rechecked
   * now), the bytes of each file are stored encrypted with their SHA-256 and the payouts are tied to it. Every
   * later download returns those same bytes, whatever the settings say today. A batch that was sent before
   * exports existed is not rebuilt.
   */
  async file(admin: RequestUser, id: string) {
    await this.requireReady();
    const s = await this.settings.get('finance.payout_batches');
    this.requireAal2(admin, s, 'Para descargar los archivos de pago escribe el código de tu app de autenticación.');
    await this.requireExports();
    const out = await this.db.tx(async (c) => {
      const b = await this.lockBatch(id, c);
      if (!['OPEN', 'SENT'].includes(b.status)) throw conflict('BATCH_CLOSED', 'Este lote ya está cerrado.');
      const live = await this.liveExport(id, c);
      if (live) {
        const stored = await this.db.many<{ id: string; seq: number; format: string; country: string | null; count: number; total: string; filename: string; mime: string; bankFileId: string | null; sha256: string; status: string; ct: Buffer }>(
          `select id, seq, format, country_code as country, payout_count as count, total_amount::text as total, filename, mime, bank_file_id as "bankFileId",
                  content_sha256 as sha256, status, content_ciphertext as ct
             from public.nx_payout_batch_export_files where export_id = $1 and status <> 'VOIDED' order by seq`,
          [live.id],
          c,
        );
        const files = stored.map((f) => {
          const content = decrypt(f.ct);
          if (sha256(content) !== f.sha256) throw conflict('EXPORT_CORRUPT', 'El archivo guardado no coincide con su huella. No lo uses y avisa a soporte técnico.');
          return { id: f.id, seq: f.seq, filename: f.filename, mime: f.mime, format: f.format, country: f.country, count: f.count, total: f.total, bankFileId: f.bankFileId, sha256: f.sha256, status: f.status, content };
        });
        return { batch: b, exportId: live.id, revision: live.revision, reissued: false, files, excluded: [] as Excluded[] };
      }
      if (b.status === 'SENT')
        throw conflict('EXPORT_MISSING', 'Este lote se envió antes de que se guardaran los archivos emitidos. No se vuelve a generar para no crear instrucciones distintas a las que recibió el banco.');
      const rows = await this.itemRows(id, c);
      if (!rows.length) throw conflict('BATCH_EMPTY', 'El lote no tiene retiros.');
      const plan = this.plan(rows, b.currency_code, s);
      if (plan.excluded.length || plan.errors.length || !plan.files.length)
        throw conflict('BATCH_HAS_EXCLUDED', 'Hay retiros que no entran en ningún archivo para el banco. Corrige sus datos o quítalos del lote antes de descargar los archivos.');
      const prev = await this.db.one<{ n: number }>(`select coalesce(max(revision), 0)::int as n from public.nx_payout_batch_exports where batch_id = $1`, [id], c);
      const revision = (prev?.n ?? 0) + 1;
      const now = new Date();
      const count = plan.files.reduce((n, f) => n + f.count, 0);
      const total = plan.files.reduce((t, f) => t + Math.round(Number(f.total) * 100), 0) / 100;
      const ex = await this.db.one<{ id: string }>(
        `insert into public.nx_payout_batch_exports (batch_id, revision, currency_code, method_code, payout_count, total_amount, settings_sha256, generator_version, created_by)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
        [id, revision, b.currency_code, b.method_code, count, total.toFixed(2), sha256(JSON.stringify(s.files)), PAYOUT_FILE_GENERATOR, admin.id],
        c,
      );
      const files = [];
      let seq = 0;
      for (const f of plan.files) {
        seq++;
        const built = buildFile(f, b.number, b.method_code, b.currency_code, s.files, now, {
          revision,
          nachaFileId: f.format === 'NACHA' ? await this.nextNachaFileId(s, now, c) : undefined,
          msgId: f.format === 'PAIN001' ? painMessageId(b.number, revision, seq) : undefined,
        });
        const hash = sha256(built.content);
        const row = await this.db.one<{ id: string }>(
          `insert into public.nx_payout_batch_export_files (export_id, batch_id, seq, format, country_code, currency_code, payout_count, total_amount, filename, mime,
                  bank_file_id, content_sha256, content_bytes, content_ciphertext)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) returning id`,
          [ex!.id, id, seq, built.format, built.country, b.currency_code, built.count, built.total, built.filename, built.mime, built.bankFileId, hash, Buffer.byteLength(built.content, 'utf8'), encrypt(built.content)],
          c,
        );
        for (const r of f.rows)
          await this.db.exec(
            `insert into public.nx_payout_batch_export_items (export_id, file_id, batch_id, payout_id, payout_account_id, amount, destination_fingerprint) values ($1,$2,$3,$4,$5,$6,$7)`,
            [ex!.id, row!.id, id, r.payoutId, (r as unknown as ItemRow).accountId, r.amount, fingerprint(destinationOf(r))],
            c,
          );
        files.push({ id: row!.id, seq, ...built, sha256: hash, status: 'PENDING' });
      }
      return { batch: b, exportId: ex!.id, revision, reissued: true, files, excluded: plan.excluded };
    });
    await this.db.exec(`update public.nx_payout_batches set file_downloaded_at = now(), file_downloaded_by = $2 where id = $1`, [id, admin.id]);
    await this.audit(admin.id, out.reissued ? 'PAYOUT.BATCH.FILES_ISSUED' : 'PAYOUT.BATCH.FILE_DOWNLOADED', id, {
      number: out.batch.number,
      exportId: out.exportId,
      revision: out.revision,
      rows: out.files.reduce((n, f) => n + f.count, 0),
      files: out.files.map((f) => ({ id: f.id, name: f.filename, format: f.format, country: f.country, count: f.count, total: f.total, bankFileId: f.bankFileId, sha256: f.sha256 })),
      mfa: admin.aal === 'aal2',
    });
    this.logger.log(`payout batch ${out.batch.number} export r${out.revision} (${out.files.map((f) => f.filename).join(', ')}) ${out.reissued ? 'issued' : 'downloaded again'} by ${admin.id}`);
    return { exportId: out.exportId, revision: out.revision, files: out.files, excluded: out.excluded, errors: [], ready: true };
  }

  /**
   * Voids issued files that were NOT uploaded to the bank (the admin states it; audited, second factor).
   * - Nothing of the export uploaded yet: the whole export is voided; the payouts stay in the batch, so it can be
   *   fixed (remove payouts, change settings) and downloaded again as a new revision, or cancelled.
   * - Some files already uploaded: only the named file is voided and its payouts leave the batch (back to the
   *   ready list); the batch goes on with the files that were uploaded.
   */
  async voidExport(admin: RequestUser, id: string, exportId: string, input: { fileId?: string; reason: string }) {
    await this.requireReady();
    const s = await this.settings.get('finance.payout_batches');
    this.requireAal2(admin, s, 'Para anular archivos de pago escribe el código de tu app de autenticación.');
    await this.requireExports();
    const reason = input.reason.trim();
    const result = await this.db.tx(async (c) => {
      const b = await this.lockBatch(id, c);
      if (b.status !== 'OPEN') throw conflict('BATCH_NOT_OPEN', 'El lote ya fue enviado o está cerrado.');
      const live = await this.liveExport(id, c);
      if (!live || live.id !== exportId || live.status !== 'ACTIVE') throw conflict('EXPORT_NOT_CURRENT', 'Esos archivos ya no son los vigentes del lote. Vuelve a cargar la página.');
      const files = await this.exportFiles(exportId, c);
      const submitted = files.some((f) => f.status === 'SUBMITTED');
      if (!submitted) {
        await this.db.exec(
          `update public.nx_payout_batch_export_files set status = 'VOIDED', voided_at = now(), voided_by = $2, void_reason = $3 where export_id = $1 and status = 'PENDING'`,
          [exportId, admin.id, reason],
          c,
        );
        await this.db.exec(`update public.nx_payout_batch_exports set status = 'VOIDED', voided_at = now(), voided_by = $2, void_reason = $3 where id = $1`, [exportId, admin.id, reason], c);
        return { scope: 'EXPORT' as const, files: files.filter((f) => f.status === 'PENDING').map((f) => f.id), released: 0 };
      }
      const f = files.find((x) => x.id === input.fileId);
      if (!f || f.status !== 'PENDING') throw conflict('FILE_NOT_PENDING', 'Elige un archivo pendiente de subir al banco.');
      await this.db.exec(`update public.nx_payout_batch_export_files set status = 'VOIDED', voided_at = now(), voided_by = $2, void_reason = $3 where id = $1`, [f.id, admin.id, reason], c);
      const released = await this.db.exec(
        `update public.nx_payout_batch_items i set status = 'REMOVED', active = false, updated_at = now()
           from public.nx_payout_batch_export_items e
          where e.file_id = $2 and i.batch_id = $1 and i.payout_id = e.payout_id and i.status = 'INCLUDED'`,
        [id, f.id],
        c,
      );
      await this.refreshTotals(id, c);
      await this.closeExportIfDone(id, exportId, admin, null, c);
      return { scope: 'FILE' as const, files: [f.id], released };
    });
    await this.audit(admin.id, 'PAYOUT.BATCH.FILES_VOIDED', id, { exportId, ...result, reason, mfa: admin.aal === 'aal2' });
    return this.get(id);
  }

  /** When no file of the export is pending any more, the export is SUBMITTED and the batch SENT. */
  private async closeExportIfDone(id: string, exportId: string, admin: RequestUser, bankReference: string | null, c: PoolClient) {
    const left = await this.db.one<{ pending: number; submitted: number }>(
      `select count(*) filter (where status = 'PENDING')::int as pending, count(*) filter (where status = 'SUBMITTED')::int as submitted
         from public.nx_payout_batch_export_files where export_id = $1`,
      [exportId],
      c,
    );
    if (left!.pending > 0 || left!.submitted === 0) return false;
    await this.db.exec(`update public.nx_payout_batch_exports set status = 'SUBMITTED' where id = $1`, [exportId], c);
    await this.db.exec(
      `update public.nx_payout_batches set status = 'SENT', sent_at = now(), sent_by = $2, bank_reference = coalesce($3, bank_reference) where id = $1`,
      [id, admin.id, bankReference],
      c,
    );
    return true;
  }

  /** Takes a payout out of an OPEN batch (it goes back to the ready list). */
  async removeItem(admin: RequestUser, id: string, payoutId: string) {
    await this.requireReady();
    await this.db.tx(async (c) => {
      const b = await this.lockBatch(id, c);
      if (b.status !== 'OPEN') throw conflict('BATCH_NOT_OPEN', 'Solo se pueden quitar retiros de un lote abierto.');
      if (await this.liveExport(id, c)) throw conflict('EXPORT_ACTIVE', 'Los archivos de este lote ya se descargaron. Anúlalos primero (confirmando que no los subiste al banco) o márcalos como enviados.');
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
      if (await this.liveExport(id, c)) throw conflict('EXPORT_ACTIVE', 'Los archivos de este lote ya se descargaron. Anúlalos primero (confirmando que no los subiste al banco) o márcalos como enviados.');
      await this.db.exec(`update public.nx_payout_batch_items set status = 'REMOVED', active = false, updated_at = now() where batch_id = $1 and status = 'INCLUDED'`, [id], c);
      await this.db.exec(`update public.nx_payout_batches set status = 'CANCELLED', cancelled_at = now(), cancelled_by = $2, cancel_reason = $3 where id = $1`, [id, admin.id, reason.trim()], c);
    });
    await this.audit(admin.id, 'PAYOUT.BATCH.CANCELLED', id, { reason });
    return this.get(id);
  }

  /**
   * Files of the batch's export were uploaded to the bank: only the payouts written in those files go
   * PROCESSING. The export must be the live one (the admin names it), so nothing that was not in a downloaded
   * file is ever marked as sent. When every file is uploaded the batch is SENT.
   */
  async markSent(admin: RequestUser, id: string, input: { exportId?: string; fileIds?: string[]; bankReference?: string }) {
    await this.requireReady();
    await this.requireExports();
    const bankReference = input.bankReference?.trim() || null;
    let done: { sent: boolean; files: string[]; payouts: number } = { sent: false, files: [], payouts: 0 };
    await this.db.tx(async (c) => {
      const b = await this.lockBatch(id, c);
      if (b.status !== 'OPEN') throw conflict('BATCH_NOT_OPEN', 'El lote ya fue enviado o está cerrado.');
      if (!input.exportId) throw conflict('EXPORT_REQUIRED', 'Descarga primero los archivos del lote y súbelos al banco.');
      const live = await this.liveExport(id, c);
      if (!live || live.id !== input.exportId || live.status !== 'ACTIVE') throw conflict('EXPORT_NOT_CURRENT', 'Esos archivos ya no son los vigentes del lote. Vuelve a cargar la página.');
      const pending = (await this.exportFiles(live.id, c)).filter((f) => f.status === 'PENDING');
      const wanted = input.fileIds?.length ? input.fileIds : pending.map((f) => f.id);
      for (const f of wanted) if (!pending.some((p) => p.id === f)) throw conflict('FILE_NOT_PENDING', 'Uno de los archivos ya se marcó como enviado o se anuló.');
      if (!wanted.length) throw conflict('FILE_NOT_PENDING', 'Elige un archivo pendiente de subir al banco.');
      const items = await this.db.many<{ payout_id: string; number: string; seller: string; file_id: string; item_status: string | null; disputed: boolean }>(
        `select e.payout_id, 'PO-' || p.public_number as number, e.file_id, i.status as item_status, coalesce(ssp.display_name, s.slug) as seller, ${DISPUTED} as disputed
           from public.nx_payout_batch_export_items e join public.payouts p on p.id = e.payout_id
           join public.sellers s on s.id = p.seller_id left join public.seller_store_profiles ssp on ssp.seller_id = s.id
           left join public.nx_payout_batch_items i on i.batch_id = e.batch_id and i.payout_id = e.payout_id and i.active
          where e.export_id = $1 and e.file_id = any($2::uuid[]) order by p.requested_at for update of p`,
        [live.id, wanted],
        c,
      );
      const disputed = items.filter((i) => i.disputed);
      if (disputed.length)
        throw conflict('BATCH_STORE_DISPUTE', `Hay una disputa, contracargo o reembolso abierto en la tienda de estos retiros: ${names(disputed)}. Si ya subiste el archivo al banco, no lo anules: márcalo como enviado cuando se resuelva.`);
      const corr = randomUUID();
      for (const i of items) {
        if (i.item_status !== 'INCLUDED') throw conflict('PAYOUT_NOT_IN_BATCH', `El retiro ${i.number} ya no está en este lote.`);
        const p = await this.db.one<{ status: string }>(`select status from public.payouts where id = $1`, [i.payout_id], c);
        if (p!.status !== 'APPROVED') throw conflict('PAYOUT_NOT_APPROVED', `El retiro ${i.number} ya no está aprobado. Anula su archivo antes de enviarlo.`);
        const a = await this.db.one<{ id: string }>(`select public.begin_payout_processing($1,$2,$3,now()) as id`, [i.payout_id, `batch:${b.number}:${i.payout_id}`, corr], c);
        await this.db.exec(
          `select public.record_payout_provider_submission($1,$2,$3,$4::jsonb,now())`,
          [a!.id, `batch-${b.number}-${i.payout_id}`, `${b.number}/${i.number}`, JSON.stringify({ method: 'BATCH_FILE', batch: b.number, export_id: live.id, file_id: i.file_id, bank_reference: bankReference, recorded_by: admin.id })],
          c,
        );
      }
      for (const f of wanted)
        await this.db.exec(
          `update public.nx_payout_batch_export_files set status = 'SUBMITTED', submitted_at = now(), submitted_by = $2, bank_reference = $3, submission_key = $4 where id = $1 and status = 'PENDING'`,
          [f, admin.id, bankReference, `${live.id}:${f}`],
          c,
        );
      const sent = await this.closeExportIfDone(id, live.id, admin, bankReference, c);
      done = { sent, files: wanted, payouts: items.length };
    });
    await this.audit(admin.id, done.sent ? 'PAYOUT.BATCH.SENT' : 'PAYOUT.BATCH.FILES_SENT', id, { exportId: input.exportId, files: done.files, payouts: done.payouts, bankReference });
    return this.get(id);
  }

  /**
   * The bank confirmed the batch: every payout is marked paid except the ones listed as failed, whose money
   * goes back to the store's available balance (they are closed; the store can request the money again).
   * A store with an open dispute doesn't stop the rest: its payout stays in the batch, locked, and the batch stays
   * SENT until it can be recorded too.
   */
  async settle(admin: RequestUser, id: string, input: { bankReference?: string; failed?: { payoutId: string; reason: string }[]; failedConfirmed?: boolean }) {
    await this.requireReady();
    const failed = new Map((input.failed ?? []).map((f) => [f.payoutId, f.reason.trim()]));
    // A rejected payout becomes payable again, so a blank reason must never fall through to «paid» nor go unchecked.
    if ([...failed.values()].some((r) => !r)) throw badRequest('REASON_REQUIRED', 'Escribe el motivo.');
    if (failed.size && input.failedConfirmed !== true) throw badRequest('NOT_PAID_CONFIRMATION_REQUIRED', 'Confirma que revisaste el banco y que la transferencia no salió o fue devuelta.');
    const done: { payoutId: string; paid: boolean; reason?: string }[] = [];
    let number = '';
    let blocked: { number: string; seller: string }[] = [];
    await this.db.tx(async (c) => {
      const b = await this.lockBatch(id, c);
      number = b.number;
      if (b.status !== 'SENT') throw conflict('BATCH_NOT_SENT', 'Marca primero el lote como enviado al banco.');
      const items = await this.db.many<{ payout_id: string; amount: string; number: string; seller: string; disputed: boolean }>(
        `select i.payout_id, p.requested_amount::text as amount, 'PO-' || p.public_number as number, coalesce(ssp.display_name, s.slug) as seller, ${DISPUTED} as disputed
           from public.nx_payout_batch_items i join public.payouts p on p.id = i.payout_id
           join public.sellers s on s.id = p.seller_id left join public.seller_store_profiles ssp on ssp.seller_id = s.id
          where i.batch_id = $1 and i.status = 'INCLUDED' order by p.requested_at for update of p`,
        [id],
        c,
      );
      for (const k of failed.keys()) if (!items.some((i) => i.payout_id === k)) throw badRequest('PAYOUT_NOT_IN_BATCH', 'Uno de los retiros marcados como fallidos no está en este lote.');
      // A rejected payout can always be recorded: its money goes back and the store can't withdraw it while disputed.
      blocked = items.filter((i) => i.disputed && !failed.has(i.payout_id));
      if (items.length && blocked.length === items.length)
        throw conflict('BATCH_STORE_DISPUTE', `Hay una disputa, contracargo o reembolso abierto en la tienda de estos retiros: ${names(blocked)}. Podrás registrar su resultado cuando se resuelva.`);
      const corr = randomUUID();
      for (const i of items) {
        if (i.disputed && !failed.has(i.payout_id)) continue;
        const attempt = await this.db.one<{ id: string }>(`select id from public.payout_attempts where payout_id = $1 order by created_at desc limit 1`, [i.payout_id], c);
        if (!attempt) throw conflict('NO_ATTEMPT', 'El retiro no está en procesamiento.');
        const reason = failed.get(i.payout_id);
        if (reason) {
          await this.db.exec(`select public.fail_payout_processing($1,$2,'BATCH_REJECTED',$3,now())`, [i.payout_id, attempt.id, reason], c);
          // A failed payout keeps its money set aside: cancelling it is what returns the money to the store.
          await this.db.exec(`select public.cancel_payout($1,$2,$3,$4,now())`, [i.payout_id, admin.id, reason, corr], c);
          await this.db.exec(`update public.nx_payout_batch_items set status = 'FAILED', active = false, failure_reason = $3, updated_at = now() where batch_id = $1 and payout_id = $2`, [id, i.payout_id, reason], c);
          done.push({ payoutId: i.payout_id, paid: false, reason });
        } else {
          await this.db.exec(`select public.confirm_payout_paid($1,$2,null,$3,0,$3,$4,$5,now())`, [i.payout_id, attempt.id, i.amount, admin.id, corr], c);
          await this.db.exec(`update public.nx_payout_batch_items set status = 'PAID', active = false, updated_at = now() where batch_id = $1 and payout_id = $2`, [id, i.payout_id], c);
          done.push({ payoutId: i.payout_id, paid: true });
        }
      }
      await this.db.exec(
        blocked.length
          ? `update public.nx_payout_batches set bank_reference = coalesce($2, bank_reference) where id = $1`
          : `update public.nx_payout_batches set status = 'COMPLETED', completed_at = now(), bank_reference = coalesce($2, bank_reference), completed_by = $3 where id = $1`,
        blocked.length ? [id, input.bankReference?.trim() || null] : [id, input.bankReference?.trim() || null, admin.id],
        c,
      );
    });
    for (const d of done)
      this.mail.fire(() => this.mail.payoutUpdated(d.payoutId, d.paid ? 'MARK_PAID' : 'FAIL', d.paid ? `${number}${input.bankReference?.trim() ? ` · ${input.bankReference.trim()}` : ''}` : d.reason));
    await this.audit(admin.id, blocked.length ? 'PAYOUT.BATCH.PARTIALLY_SETTLED' : 'PAYOUT.BATCH.COMPLETED', id, { paid: done.filter((d) => d.paid).length, failed: done.filter((d) => !d.paid).length, ...(blocked.length ? { blocked: blocked.map((b) => b.number) } : {}) });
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

import { Injectable, Logger } from '@nestjs/common';
import { randomInt } from 'node:crypto';
import { PoolClient } from 'pg';
import { recordAudit } from '../common/audit';
import { AppError, badRequest, conflict, notFound } from '../common/errors';
import { toMinor } from '../common/money';
import { readPage } from '../common/paging';
import { orderRef } from '../common/refs';
import { config } from '../config';
import { DbService } from '../db/db.service';
import { FxRatesService } from '../fx/fx-rates.service';
import { NotificationsService } from '../notifications/notifications.service';
import { SettingsService } from '../settings/settings.service';
import { decimal, gourdesFor, haitianPhoneText, MONCASH_CURRENCY, openHaitiWallets } from './moncash-settings';
import { MoncashService, MoncashTransaction } from './moncash.service';

/** Rate and limit frozen for one purchase. */
export interface MoncashTerms { rate: string; rateAt: Date | null; maxAmountHtg: number }
export interface MoncashCharge { amountHtg: number; rate: string; rateAt: Date | null }

export interface MoncashRow {
  payment_id: string;
  environment: 'TEST' | 'LIVE';
  reference: string;
  base_amount: string;
  base_currency: string;
  amount_htg: string;
  status: 'PENDING' | 'PAID' | 'TO_RETURN' | 'RETURNED' | 'CLOSED';
  transaction_id: string | null;
  pay_token: string | null;
  pay_until: Date | null;
  customer_id: string;
  checkout_session_id: string;
  order_id: string | null;
  payment_status: string;
  created_at: Date;
}

const MINUTE = 60_000;
/** MonCash is asked every minute while the purchase can still be paid, then every hour. */
const CLOSE_CHECKS_MINUTES = 40;
/** Without a payment after this long, nobody asks again. */
const LAST_CHECK_HOURS = 24;
/** Same, when MonCash has not been answering. */
const GIVE_UP_HOURS = 7 * 24;

const UNAVAILABLE = 'MonCash no está disponible en este momento. Elige otro método de pago.';
const ROW = `select m.*, p.customer_id, p.checkout_session_id, p.order_id, p.status as payment_status from public.nx_moncash_payments m join public.payments p on p.id = m.payment_id`;

/**
 * What the marketplace keeps of each MonCash payment. The purchase, the ledger and every balance stay in the
 * marketplace currency; here is what was asked for in gourdes, at which rate, and what MonCash answered.
 * PaymentsService turns a confirmed payment into an order (checkMoncash).
 */
@Injectable()
export class MoncashPaymentsService {
  private readonly logger = new Logger(MoncashPaymentsService.name);
  private isReady = false;
  private readyAt = 0;

  constructor(
    private readonly db: DbService,
    private readonly settings: SettingsService,
    private readonly fx: FxRatesService,
    private readonly moncash: MoncashService,
    private readonly notifications: NotificationsService,
  ) {}

  get provider() {
    return this.moncash.enabled ? { code: 'MONCASH' as const, environment: this.moncash.environment } : null;
  }

  /** Buyers can be offered MonCash now: switched on in Admin, with keys and with its table. Null otherwise. */
  async active() {
    const s = await this.settings.get('payments.moncash');
    return s?.enabled && this.provider && (await this.ready()) ? { ...this.provider, countries: s.countries, payouts: openHaitiWallets(s) } : null;
  }

  ping() {
    return this.moncash.ping();
  }

  /** The migration ran. */
  async ready() {
    if (this.isReady || Date.now() - this.readyAt < MINUTE) return this.isReady;
    this.readyAt = Date.now();
    this.isReady = !!(await this.db.one<{ ok: boolean }>(`select to_regclass('public.nx_moncash_payments') is not null as ok`).catch(() => null))?.ok;
    return this.isReady;
  }

  async requireReady() {
    if (!(await this.ready())) throw conflict('MIGRATION_REQUIRED', 'Falta aplicar la migración de MonCash (20261225070000).');
  }

  /** Current rate of the gourde: `market` is the published one, `rate` the one buyers pay with (margin included). */
  async gourde() {
    const fx = await this.fx.current().catch(() => null);
    if (fx?.base === MONCASH_CURRENCY) return { rate: '1', market: '1', rateAt: null as Date | null, provider: null as string | null };
    const r = fx?.rates.find((x) => x.code === MONCASH_CURRENCY);
    return r?.effectiveRate && r.rate ? { rate: decimal(r.effectiveRate), market: decimal(r.rate), rateAt: r.rateAt ? new Date(r.rateAt) : null, provider: r.provider as string | null } : null;
  }

  // ------------------------------------------------------------------ checkout
  /** MonCash as a payment method of a purchase; null when it is not offered at all for that delivery country. */
  async offer(country: string | null | undefined, total: string) {
    const s = await this.settings.get('payments.moncash');
    if (!s?.enabled || !country || !s.countries.includes(country) || !this.provider || !(await this.ready())) return null;
    const base = { code: 'MONCASH' as const, name: 'MonCash', provider: 'MONCASH' as const, testMode: this.provider.environment === 'TEST' };
    const g = await this.gourde();
    if (!g) return { ...base, available: false, reason: UNAVAILABLE };
    const amount = Number(gourdesFor(toMinor(total), g.rate));
    if (amount > s.maxAmountHtg) return { ...base, available: false, reason: 'Con MonCash puedes pagar hasta {n} HTG por compra. Elige otro método o divide la compra.', reasonVars: { n: s.maxAmountHtg } };
    return { ...base, available: amount > 0, charge: { currency: MONCASH_CURRENCY, amount, rate: g.rate, rateAt: g.rateAt, attribution: g.provider === 'EXCHANGERATE_API' ? { text: 'Rates By Exchange Rate API', url: 'https://www.exchangerate-api.com' } : null } };
  }

  /** The same rules when the order is placed, read before the transaction. */
  async terms(country: string): Promise<MoncashTerms> {
    const s = await this.settings.get('payments.moncash');
    if (!s?.enabled || !s.countries.includes(country) || !this.provider || !(await this.ready())) throw badRequest('PAYMENT_METHOD_UNAVAILABLE', 'Método de pago no disponible.');
    const g = await this.gourde();
    if (!g) throw badRequest('PAYMENT_METHOD_UNAVAILABLE', UNAVAILABLE);
    return { rate: g.rate, rateAt: g.rateAt, maxAmountHtg: s.maxAmountHtg };
  }

  /** Gourdes for the final total. `quoted` is what the buyer saw: another amount needs their agreement again. */
  charge(t: MoncashTerms, amount: string, quoted?: number): MoncashCharge {
    const amountHtg = Number(gourdesFor(toMinor(amount), t.rate));
    if (quoted != null && quoted !== amountHtg)
      throw conflict('CHECKOUT_TOTAL_CHANGED', 'El total de tu pedido cambió mientras lo confirmabas. Revisa el resumen e inténtalo de nuevo.');
    if (amountHtg > t.maxAmountHtg) throw badRequest('MONCASH_AMOUNT_TOO_HIGH', tooMuch(t.maxAmountHtg));
    return { amountHtg, rate: t.rate, rateAt: t.rateAt };
  }

  /** Creates the payment at MonCash and keeps what was asked. The reference is also the id of the provider intent. */
  async start(c: PoolClient, input: { paymentId: string; amount: string; currency: string; charge: MoncashCharge; reference: string }) {
    // Never starts with zero: MonCash could read it as a number.
    const reference = `${input.reference.replace(/\D/g, '').replace(/^0+/, '') || Date.now()}${String(randomInt(1_000_000)).padStart(6, '0')}`;
    const pay = await this.moncash.createPayment(input.charge.amountHtg, reference);
    await this.db.exec(
      `insert into public.nx_moncash_payments (payment_id, environment, reference, base_amount, base_currency, amount_htg, rate, rate_at, pay_token, pay_until, next_check_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now() + interval '1 minute')`,
      [input.paymentId, this.moncash.environment, reference, input.amount, input.currency, input.charge.amountHtg, input.charge.rate, input.charge.rateAt, pay.token, pay.until],
      c,
    );
    return reference;
  }

  /** What the browser needs to send the buyer to MonCash; no address once the ten minutes are over. */
  async action(paymentId: string) {
    const r = await this.row(paymentId);
    if (!r) return null;
    const open = r.status === 'PENDING' && !!r.pay_token && !!r.pay_until && r.pay_until.getTime() > Date.now() + 5_000 && this.moncash.environment === r.environment;
    return { provider: 'MONCASH' as const, payUrl: open ? this.moncash.payUrl(r.pay_token!) : null, payUntil: r.pay_until, charge: { currency: MONCASH_CURRENCY, amount: Number(r.amount_htg) } };
  }

  row(paymentId: string) {
    return this.db.one<MoncashRow>(`${ROW} where m.payment_id = $1`, [paymentId]);
  }

  /** Payment the buyer comes back from: the one of the transaction, or their latest one. */
  async returning(userId: string, transactionId?: string) {
    if (transactionId) {
      const known = await this.db.one<MoncashRow>(`${ROW} where m.transaction_id = $1 and p.customer_id = $2`, [transactionId, userId]);
      if (known) return known;
      const t = await this.moncash.transaction(transactionId).catch(() => null);
      const own = t && (await this.db.one<MoncashRow>(`${ROW} where m.reference = $1 and p.customer_id = $2`, [t.reference, userId]));
      if (own) return own;
    }
    return this.db.one<MoncashRow>(`${ROW} where p.customer_id = $1 and m.created_at > now() - interval '24 hours' order by m.created_at desc limit 1`, [userId]);
  }

  // ------------------------------------------------------------------ answers of MonCash
  /** Asks MonCash about a payment. Null = nobody has paid it. Every answer decides when to ask again. */
  async lookup(r: MoncashRow): Promise<MoncashTransaction | null> {
    let found: MoncashTransaction | null;
    try {
      if (this.moncash.environment !== r.environment) throw new AppError('PAYMENT_PROVIDER_UNAVAILABLE', 'El procesador de pagos no está disponible.');
      found = await this.moncash.paymentOf(r.reference);
    } catch (e: any) {
      await this.reschedule(r, String(e?.message ?? e).slice(0, 300));
      throw e;
    }
    // Anything else MonCash may say about it is not a payment yet.
    if (found && (found.reference !== r.reference || !/^success/i.test(found.message))) {
      await this.reschedule(r, `MonCash: ${found.message || found.reference}`.slice(0, 300));
      return null;
    }
    if (!found) await this.reschedule(r, null);
    return found;
  }

  private async reschedule(r: MoncashRow, error: string | null) {
    const age = Date.now() - r.created_at.getTime();
    const over = age > (error ? GIVE_UP_HOURS : LAST_CHECK_HOURS) * 60 * MINUTE;
    const next = over ? null : new Date(Date.now() + (age < CLOSE_CHECKS_MINUTES * MINUTE ? MINUTE : 60 * MINUTE));
    await this.db.exec(
      `update public.nx_moncash_payments set last_check_at = now(), last_error = $2, next_check_at = $3, status = case when $4 then 'CLOSED' else status end, updated_at = now()
        where payment_id = $1 and status in ('PENDING','CLOSED')`,
      [r.payment_id, error, next, over && !error],
    );
  }

  /** The money of the payment is with NexovaX and its order exists. */
  async markPaid(r: MoncashRow, t: MoncashTransaction) {
    await this.db.exec(
      `update public.nx_moncash_payments set status = 'PAID', transaction_id = $2, paid_htg = $3, payer_phone = $4, paid_at = now(), pay_token = null, next_check_at = null, last_check_at = now(), last_error = null, updated_at = now()
        where payment_id = $1 and status in ('PENDING','CLOSED')`,
      [r.payment_id, t.transactionId, t.amount, t.payer],
    );
  }

  /** The buyer paid but there is no order for it: the money has to go back by hand. Tells the team and the buyer once. */
  async markToReturn(r: MoncashRow, t: MoncashTransaction, reason: 'CLOSED' | 'AMOUNT') {
    const first = await this.db.one(
      `update public.nx_moncash_payments set status = 'TO_RETURN', return_reason = $5, transaction_id = $2, paid_htg = $3, payer_phone = $4, paid_at = now(), pay_token = null, next_check_at = null, last_check_at = now(), last_error = null, updated_at = now()
        where payment_id = $1 and status in ('PENDING','CLOSED') returning payment_id`,
      [r.payment_id, t.transactionId, t.amount, t.payer, reason],
    );
    if (!first) return;
    this.logger.warn(`MonCash payment ${r.payment_id} has no order (${reason}): ${t.amount} HTG to return`);
    const amount = `${t.amount} HTG`;
    const admins = await this.db.many<{ user_id: string }>(
      `select distinct ur.user_id from public.user_roles ur join public.roles ro on ro.id = ur.role_id where ur.revoked_at is null and ro.code in ('ADMIN','SUPER_ADMIN')`,
    );
    for (const a of admins)
      await this.notifications.notify(a.user_id, {
        category: 'ACCOUNT', eventType: 'MONCASH_TO_RETURN', title: 'Hay que devolver un pago de MonCash',
        body: `${amount} llegaron cuando la compra ya estaba cerrada. Devuélvelos y registra la referencia.`,
        localized: {
          en: { title: 'A MonCash payment has to be returned', body: `${amount} arrived when the purchase was already closed. Return it and record the reference.` },
          fr: { title: 'Un paiement MonCash doit être remboursé', body: `${amount} sont arrivés alors que l’achat était déjà fermé. Remboursez-les et enregistrez la référence.` },
          ht: { title: 'Gen yon peman MonCash pou remèt', body: `${amount} rive lè acha a te deja fèmen. Remèt yo epi anrejistre referans lan.` },
          pt: { title: 'É preciso devolver um pagamento do MonCash', body: `${amount} chegaram quando a compra já estava encerrada. Devolva e registre a referência.` },
        },
        url: `${config.webUrl}/admin/pagos-moncash`, entityType: 'PAYMENT', entityId: r.payment_id, dedupeKey: `moncash-return:${r.payment_id}`,
      });
    await this.notifications.notify(r.customer_id, {
      category: 'PAYMENTS', eventType: 'MONCASH_RETURNING', title: 'Te devolveremos tu pago de MonCash',
      body: `Recibimos ${amount}, pero la compra ya estaba cerrada y no se creó el pedido. Te los devolveremos a tu cuenta de MonCash.`,
      localized: {
        en: { title: 'We will return your MonCash payment', body: `We received ${amount}, but the purchase was already closed and no order was created. We will send it back to your MonCash account.` },
        fr: { title: 'Nous vous rembourserons votre paiement MonCash', body: `Nous avons reçu ${amount}, mais l’achat était déjà fermé et aucune commande n’a été créée. Nous les renverrons sur votre compte MonCash.` },
        ht: { title: 'N ap remèt ou peman MonCash ou a', body: `Nou resevwa ${amount}, men acha a te deja fèmen e pa gen kòmand ki kreye. N ap voye yo tounen sou kont MonCash ou.` },
        pt: { title: 'Vamos devolver seu pagamento do MonCash', body: `Recebemos ${amount}, mas a compra já estava encerrada e o pedido não foi criado. Vamos devolver o valor para a sua conta MonCash.` },
      },
      url: '/cuenta/pedidos', entityType: 'PAYMENT', entityId: r.payment_id, dedupeKey: `moncash-returning:${r.payment_id}`,
    });
  }

  /** Payments MonCash has to be asked about now. */
  async due(limit = 40, all = false) {
    if (!this.provider || !(await this.ready())) return [];
    const rows = await this.db.many<{ payment_id: string }>(
      `select payment_id from public.nx_moncash_payments
        where next_check_at is not null and environment = $3 and (next_check_at <= now() or ($2 and status = 'PENDING' and created_at > now() - interval '${CLOSE_CHECKS_MINUTES} minutes'))
        order by next_check_at limit $1`,
      [limit, all, this.moncash.environment],
    );
    return rows.map((r) => r.payment_id);
  }

  // ------------------------------------------------------------------ admin
  async status() {
    const s = await this.settings.get('payments.moncash');
    const [ready, rate] = await Promise.all([this.ready(), this.gourde()]);
    const n = ready
      ? await this.db.one<{ n: number }>(`select count(*)::int as n from public.nx_moncash_payments where status = 'TO_RETURN'`)
      : null;
    return {
      ready, configured: this.moncash.configured, usable: this.moncash.enabled, environment: this.moncash.environment, enabled: s.enabled,
      rate: rate ? { rate: rate.rate, market: rate.market, at: rate.rateAt, provider: rate.provider } : null,
      toReturn: n?.n ?? 0,
      returnUrl: `${config.webUrl}/checkout/moncash`,
      alertPath: '/api/moncash/notify',
    };
  }

  /** Real round trip with the keys; no money moves. */
  async test() {
    if (!this.moncash.enabled) return { ok: false };
    return this.moncash.ping().then(() => ({ ok: true }), () => ({ ok: false }));
  }

  async list(q: { status?: string; search?: string; page?: number }) {
    await this.requireReady();
    const status = ['PENDING', 'PAID', 'TO_RETURN', 'RETURNED', 'CLOSED'].includes(q.status ?? '') ? q.status! : null;
    const digits = String(q.search ?? '').replace(/\D/g, '').slice(0, 30) || null;
    const size = (await this.settings.get('catalog.listing')).sellerStats.adminListRows;
    const { rows, ...paging } = await readPage(q.page, size, (offset) => this.db.many(
      `select m.payment_id, m.environment, m.reference, m.base_amount::text as base, m.base_currency, m.amount_htg::text as htg, m.paid_htg::text as paid, m.rate::text as rate, m.status, m.transaction_id,
              m.payer_phone, m.paid_at, m.last_check_at, m.last_error, m.return_reason, m.returned_reference, m.returned_at, m.created_at, p.order_id, o.public_number as order_number,
              coalesce(nullif(up.display_name,''), u.email::text) as customer, count(*) over()::int as total
         from public.nx_moncash_payments m join public.payments p on p.id = m.payment_id join public.users u on u.id = p.customer_id
         left join public.user_profiles up on up.user_id = u.id left join public.orders o on o.id = p.order_id
        where ($1::text is null or m.status = $1)
          and ($2::text is null or m.reference like '%' || $2 || '%' or m.transaction_id like '%' || $2 || '%' or m.payer_phone like '%' || $2 || '%' or o.public_number::text = ltrim($2, '0'))
        order by (m.status = 'TO_RETURN') desc, m.created_at desc, m.payment_id limit $3 offset $4`,
      [status, digits, size, offset],
    ));
    return {
      ...paging,
      items: rows.map((r: any) => ({
        id: r.payment_id, environment: r.environment, reference: r.reference, amount: r.base, currency: r.base_currency, amountHtg: r.htg, paidHtg: r.paid, rate: decimal(r.rate), status: r.status,
        transactionId: r.transaction_id, phone: r.payer_phone ? haitianPhoneText(r.payer_phone) : null, paidAt: r.paid_at, lastCheckAt: r.last_check_at, lastError: r.last_error, returnReason: r.return_reason,
        returnedReference: r.returned_reference, returnedAt: r.returned_at, createdAt: r.created_at, orderId: r.order_id, orderNumber: r.order_number ? orderRef(r.order_number) : null, customer: r.customer,
      })),
    };
  }

  /** The team sent the money back from the MonCash account: keeps the reference. */
  async markReturned(adminId: string, paymentId: string, reference: string) {
    await this.requireReady();
    const ref = reference.trim();
    if (ref.length < 3 || ref.length > 80) throw badRequest('REFUND_REFERENCE_REQUIRED', 'Indica la referencia de la devolución.');
    const r = await this.db.one<{ customer_id: string; paid: string }>(
      `update public.nx_moncash_payments m set status = 'RETURNED', returned_reference = $2, returned_by = $3, returned_at = now(), updated_at = now()
         from public.payments p where p.id = m.payment_id and m.payment_id = $1 and m.status = 'TO_RETURN' returning p.customer_id, m.paid_htg::text as paid`,
      [paymentId, ref, adminId],
    );
    if (!r) {
      if (!(await this.row(paymentId))) throw notFound('Pago');
      throw conflict('INVALID_TRANSITION', 'Este pago ya no está por devolver.');
    }
    await recordAudit(this.db, { actorId: adminId, action: 'PAYMENTS.MONCASH.RETURNED', entityType: 'payment', entityId: paymentId, meta: { reference: ref, amountHtg: r.paid } });
    const amount = `${r.paid} HTG`;
    await this.notifications.notify(r.customer_id, {
      category: 'PAYMENTS', eventType: 'MONCASH_RETURNED', title: 'Devolvimos tu pago de MonCash',
      body: `Enviamos ${amount} a tu cuenta de MonCash (referencia ${ref}).`,
      localized: {
        en: { title: 'We returned your MonCash payment', body: `We sent ${amount} to your MonCash account (reference ${ref}).` },
        fr: { title: 'Nous avons remboursé votre paiement MonCash', body: `Nous avons envoyé ${amount} sur votre compte MonCash (référence ${ref}).` },
        ht: { title: 'Nou remèt ou peman MonCash ou a', body: `Nou voye ${amount} sou kont MonCash ou (referans ${ref}).` },
        pt: { title: 'Devolvemos seu pagamento do MonCash', body: `Enviamos ${amount} para a sua conta MonCash (referência ${ref}).` },
      },
      url: '/cuenta/pedidos', entityType: 'PAYMENT', entityId: paymentId, dedupeKey: `moncash-returned:${paymentId}`,
    });
    return { ok: true };
  }
}

function tooMuch(max: number) {
  return `Con MonCash puedes pagar hasta ${max} HTG por compra. Elige otro método o divide la compra.`;
}

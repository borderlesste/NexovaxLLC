import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import { RequestUser } from '../auth/auth';
import { recordAudit } from '../common/audit';
import { AppError, badRequest, conflict, forbidden, notFound } from '../common/errors';
import { realOrder } from '../common/live-orders';
import { fromMinor, Minor, toMinor } from '../common/money';
import { cancellationRef, orderRef } from '../common/refs';
import { DbService, Queryable } from '../db/db.service';
import { MailService } from '../mail/mail.service';
import { CancellationsService } from '../orders/cancellations.service';
import { AffiliatesService } from '../promotions/affiliates.service';
import { SellerBalanceService } from '../seller/seller-balance.service';
import { SettingsService } from '../settings/settings.service';
import { ShippingSettlementService } from '../shipping/shipping-settlement.service';
import { boxCodeText, HUB_CARRIER } from './hub-delivery';
import { HUB_UNREFUNDED, HubDeliveryService } from './hub-delivery.service';
import {
  hubBalance, HubFeeAgreement, HubFigures, hubLedgerOwner, HubLiable, HubMoneySettings, HubMovement, hubRefundDefaults, mustRefundFee, splitHubFee,
} from './hub-money';
import { hubRef } from './hub-program';
import { HubsService, isDuplicate } from './hubs.service';
import { manualRefundReference, moncashRefund, moncashRefundMode, returnedByProvider } from '../payments/manual-refund';

export type HubMoneyAction = 'PAY' | 'DEBT_PAYMENT' | 'DEBT_WAIVER' | 'CHARGE';
export interface HubMoneyInput { action: HubMoneyAction; amount: number; reference?: string; note?: string; packageId?: string }
export interface HubRefundInput { liable: HubLiable; refundFee: boolean; restock: boolean; note?: string; manualReference?: string }

type Figures = HubFigures & { hubId: string; held: Minor; blocked: Minor; paid: Minor };
export const movementRef = (n: unknown) => `HM-${n}`;

/** Both sides of every movement of a Hub; `hub` = the account belongs to that Hub. */
const BOOK: Record<HubMovement, { batch: string; debit: { code: string; hub?: true }; credit: { code: string; hub?: true }; text: string }> = {
  PAYOUT: { batch: 'HUB_PAYOUT', debit: { code: 'SHIPPING_PAYABLE', hub: true }, credit: { code: 'BANK_CASH' }, text: 'Pago al Hub' },
  LOSS: { batch: 'HUB_DEBT', debit: { code: 'HUB_RECEIVABLE', hub: true }, credit: { code: 'HUB_LOSS_RECOVERY' }, text: 'Paquete perdido: el Hub responde por su valor' },
  CHARGE: { batch: 'HUB_DEBT', debit: { code: 'HUB_RECEIVABLE', hub: true }, credit: { code: 'HUB_LOSS_RECOVERY' }, text: 'Cargo al Hub por un paquete' },
  OFFSET: { batch: 'HUB_DEBT_OFFSET', debit: { code: 'SHIPPING_PAYABLE', hub: true }, credit: { code: 'HUB_RECEIVABLE', hub: true }, text: 'Deuda del Hub descontada de su saldo' },
  DEBT_PAYMENT: { batch: 'HUB_DEBT_PAYMENT', debit: { code: 'BANK_CASH' }, credit: { code: 'HUB_RECEIVABLE', hub: true }, text: 'Pago de deuda recibido del Hub' },
  DEBT_WAIVER: { batch: 'HUB_DEBT_WAIVER', debit: { code: 'HUB_LOSS_EXPENSE' }, credit: { code: 'HUB_RECEIVABLE', hub: true }, text: 'Deuda del Hub perdonada' },
};

/**
 * Money of the pickup points («Hubs»).
 *
 * - When a package is delivered (or nobody collected it and the buyer had accepted that the fee is kept), its fee is
 *   split between the Hub and the marketplace and kept in nx_hub_earnings.
 * - The Hub's part waits `holdDays`; a claim opened in that time holds it until it is solved. Then it adds to the
 *   Hub's balance, which the team pays outside the platform from a minimum on, recording the reference.
 * - A package that was lost or went back to the store is refunded to the buyer. If the Hub had it, the store is paid
 *   by the marketplace and the Hub owes the value: that debt is taken from its balance first.
 * - Part of what the Hub earns stays as a guarantee until it reaches an amount; it is released when the Hub closes.
 *
 * Every amount leaves a posted, immutable ledger batch: SHIPPING_PAYABLE and HUB_RECEIVABLE of the Hub must always
 * match these tables (`check`, daily). Nothing here runs until migration 20261224070000 has.
 */
@Injectable()
export class HubMoneyService {
  private readonly logger = new Logger(HubMoneyService.name);

  constructor(
    private readonly db: DbService,
    private readonly settings: SettingsService,
    private readonly hubs: HubsService,
    private readonly delivery: HubDeliveryService,
    private readonly shipping: ShippingSettlementService,
    private readonly cancellations: CancellationsService,
    private readonly stores: SellerBalanceService,
    private readonly profiles: AffiliatesService,
    private readonly mail: MailService,
  ) {}

  private config(): Promise<HubMoneySettings> {
    return this.settings.get('hubs.money');
  }

  private async requireReady() {
    if (!(await this.delivery.moneyReady())) throw new AppError('HUBS_UNAVAILABLE', 'Los Hubs aún no están disponibles. Inténtalo más tarde.', HttpStatus.SERVICE_UNAVAILABLE);
  }

  // ------------------------------------------------------------------ fee of a finished package
  /** Splits the fee of a package that ended. Never breaks the delivery: what fails is retried by the job. */
  async settle(packageId: string, actorId: string | null = null) {
    try {
      if (!(await this.delivery.moneyReady())) return false;
      const s = await this.config();
      return await this.db.tx(async (c) => {
        const k = await this.db.one(`select * from public.nx_hub_packages where id = $1 for update`, [packageId], c);
        const fee = toMinor(k?.fee);
        if (!k || fee <= 0n || !(await this.feeEarned(k, c)) || (await this.db.one(`select 1 from public.nx_hub_earnings where package_id = $1`, [packageId], c))) return false;
        const sh = await this.db.one<{ id: string }>(
          `select id from public.shipments where seller_order_id = $1 and actual_carrier_code = $2 and status <> 'CANCELLED' order by created_at desc, id limit 1`,
          [k.seller_order_id, HUB_CARRIER],
          c,
        );
        if (!sh) return false;
        const share = (k.fee_terms as HubFeeAgreement).hubShare ?? s.hubSharePercent;
        const part = splitHubFee(fee, share);
        if (!(await this.shipping.settleHub(c, sh.id, { hubId: k.hub_id, packageId, fee, amount: part.hub }, actorId))) return false;
        await this.db.exec(
          `insert into public.nx_hub_earnings (package_id, hub_id, order_id, seller_order_id, currency_code, fee, share_percent, hub_amount, platform_amount, available_at)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9, coalesce($10::timestamptz, now()) + make_interval(days => $11::int))`,
          [packageId, k.hub_id, k.order_id, k.seller_order_id, k.currency_code, k.fee, share, fromMinor(part.hub), fromMinor(part.platform), k.closed_at, s.holdDays],
          c,
        );
        return true;
      });
    } catch (e: any) {
      this.logger.warn(`fee of Hub package ${packageId}: ${e?.message}`);
      return false;
    }
  }

  private async feeEarned(k: any, c?: Queryable) {
    if (k.status === 'DELIVERED') return true;
    return k.status === 'RETURNED' && !!(await this.db.one(`select 1 from public.nx_hub_refunds where package_id = $1 and finished_at is not null and not refund_fee`, [k.id], c));
  }

  // ------------------------------------------------------------------ balance
  /** Paid with test cards: it never becomes money. */
  private state(e: string) {
    return `case when not ${realOrder(`${e}.order_id`)} then 'TEST' when public.nx_hub_open_claim(${e}.seller_order_id, ${e}.available_at) is not null then 'BLOCKED' when ${e}.available_at > now() then 'HELD' else 'READY' end`;
  }

  /** Per Hub with any money. */
  private async figures(hubId: string | null, c?: Queryable): Promise<Map<string, Figures>> {
    const rows = await this.db.many(
      `with e as (select x.hub_id, x.hub_amount, ${this.state('x')} as state from public.nx_hub_earnings x where $1::uuid is null or x.hub_id = $1::uuid),
            es as (select hub_id, sum(hub_amount) filter (where state = 'READY') as ready, sum(hub_amount) filter (where state = 'HELD') as held, sum(hub_amount) filter (where state = 'BLOCKED') as blocked from e group by hub_id),
            ms as (select m.hub_id, sum(amount) filter (where kind = 'PAYOUT') as paid, sum(amount) filter (where kind = 'OFFSET') as netted,
                          sum(amount) filter (where kind in ('LOSS','CHARGE')) as owed, sum(amount) filter (where kind in ('OFFSET','DEBT_PAYMENT','DEBT_WAIVER')) as cleared
                     from public.nx_hub_movements m where $1::uuid is null or m.hub_id = $1::uuid group by m.hub_id)
       select coalesce(es.hub_id, ms.hub_id) as hub_id, coalesce(ready,0)::text as ready, coalesce(held,0)::text as held, coalesce(blocked,0)::text as blocked,
              coalesce(paid,0)::text as paid, coalesce(netted,0)::text as netted, coalesce(owed,0)::text as owed, coalesce(cleared,0)::text as cleared
         from es full join ms on ms.hub_id = es.hub_id`,
      [hubId],
      c,
    );
    return new Map(rows.map((r: any) => [r.hub_id, {
      hubId: r.hub_id, matured: toMinor(r.ready), held: toMinor(r.held), blocked: toMinor(r.blocked), paid: toMinor(r.paid),
      used: toMinor(r.paid) + toMinor(r.netted), debt: toMinor(r.owed) - toMinor(r.cleared),
    }]));
  }

  private async figuresOf(hubId: string, c?: Queryable): Promise<Figures> {
    return (await this.figures(hubId, c)).get(hubId) ?? { hubId, matured: 0n, held: 0n, blocked: 0n, paid: 0n, used: 0n, debt: 0n };
  }

  private view(f: Figures, s: HubMoneySettings, h: { status: string; currency_code: string }) {
    const b = hubBalance(f, s, h.status === 'CLOSED');
    return {
      currency: h.currency_code, payable: fromMinor(b.payable), canPay: b.canPay, minimum: fromMinor(b.minimum), guarantee: fromMinor(b.guarantee),
      held: fromMinor(f.held), blocked: fromMinor(f.blocked), debt: fromMinor(f.debt), paid: fromMinor(f.paid),
    };
  }

  /** One change at a time in the money of a Hub. */
  private async lockHub(c: PoolClient, hubId: string) {
    await this.db.exec(`select pg_advisory_xact_lock(hashtext('nexovax:hub-money:' || $1::text))`, [hubId], c);
    const h = await this.db.one(`select * from public.nx_hubs where id = $1`, [hubId], c);
    if (!h) throw notFound('Hub');
    return h;
  }

  private async move(c: PoolClient, m: { kind: HubMovement; hubId: string; currency: string; amount: Minor; actorId: string | null; packageId?: string | null; method?: string | null; destination?: string | null; reference?: string | null; note?: string | null }) {
    const id = randomUUID();
    const b = BOOK[m.kind];
    const amount = fromMinor(m.amount);
    const batch = (await this.db.one<{ id: string }>(
      `insert into public.ledger_batches (batch_type, status, currency_code, source_type, source_id, idempotency_key, actor_user_id, correlation_id, description, metadata)
       values ($1,'DRAFT',$2,'HUB_MOVEMENT',$3,$4,$5,$6,$7,$8::jsonb) returning id`,
      [b.batch, m.currency, m.hubId, `hub-movement:${id}`, m.actorId, randomUUID(), b.text,
       JSON.stringify({ hub_id: m.hubId, kind: m.kind, package_id: m.packageId ?? null, reference: m.reference ?? null, note: m.note ?? null })],
      c,
    ))!.id;
    for (const [side, a] of [['DEBIT', b.debit], ['CREDIT', b.credit]] as const) {
      const acc = await this.account(a.code, m.currency, a.hub ? m.hubId : null, c);
      await this.db.exec(`select public.add_ledger_entry($1,$2,$3,$4,$5,null,null,$6,'{}'::jsonb)`, [batch, acc, side, amount, side.toLowerCase(), b.text], c);
    }
    await this.db.exec(`select public.post_ledger_batch($1)`, [batch], c);
    return (await this.db.one<{ id: string; public_number: string }>(
      `insert into public.nx_hub_movements (id, hub_id, kind, currency_code, amount, package_id, method, destination, reference, note, ledger_batch_id, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id, public_number`,
      [id, m.hubId, m.kind, m.currency, amount, m.packageId ?? null, m.method ?? null, m.destination ?? null, m.reference ?? null, m.note ?? null, batch, m.actorId],
      c,
    ))!;
  }

  private async account(code: string, currency: string, hubId: string | null, c?: Queryable) {
    return (await this.db.one<{ id: string }>(`select public.get_or_create_ledger_account($1,$2,null,null,$3) as id`, [code, currency, hubId && hubLedgerOwner(hubId)], c))!.id;
  }

  /** What the Hub owes is taken from its balance first, guarantee included. */
  private async offset(c: PoolClient, h: any, actorId: string | null) {
    const f = await this.figuresOf(h.id, c);
    const balance = f.matured - f.used;
    const amount = balance < f.debt ? balance : f.debt;
    if (amount <= 0n) return f;
    await this.move(c, { kind: 'OFFSET', hubId: h.id, currency: h.currency_code, amount, actorId });
    return { ...f, used: f.used + amount, debt: f.debt - amount };
  }

  // ------------------------------------------------------------------ Hub
  /** Mi cuenta → Punto Hub → Cobros. */
  async panel(user: RequestUser) {
    if (!(await this.delivery.moneyReady())) return { ready: false as const };
    const h = await this.db.one(`select * from public.nx_hubs where user_id = $1 order by (status <> 'CLOSED') desc, approved_at desc limit 1`, [user.id]);
    if (!h) throw notFound('Hub');
    const [s, f, history, payoutProfile] = await Promise.all([this.config(), this.figuresOf(h.id), this.history(h.id), this.profiles.payoutProfile(user.id)]);
    return {
      ready: true as const, hub: { name: h.name as string, number: hubRef(h.public_number), status: h.status as string }, terms: this.terms(s), balance: this.view(f, s, h), payoutProfile, ...history,
      // Who paid and the notes between administrators stay in Admin; the reason of a charge is for the Hub.
      movements: history.movements.map(({ by: _by, ...m }) => ({ ...m, note: m.kind === 'CHARGE' ? m.note : null })),
    };
  }

  private terms(s: HubMoneySettings) {
    const { checks: _checks, ...terms } = s;
    return terms;
  }

  private async history(hubId: string) {
    const [earnings, movements] = await Promise.all([
      this.db.many(
        `select e.package_id, k.box_code, k.status, e.hub_amount::text as amount, e.fee::text as fee, e.available_at, e.created_at, ${this.state('e')} as state,
                public.nx_hub_open_claim(e.seller_order_id, e.available_at) as claim
           from public.nx_hub_earnings e join public.nx_hub_packages k on k.id = e.package_id where e.hub_id = $1 order by e.created_at desc, e.package_id limit 1000`,
        [hubId],
      ),
      this.db.many(
        `select m.*, k.box_code, coalesce(nullif(p.display_name, ''), u.email::text) as by from public.nx_hub_movements m left join public.nx_hub_packages k on k.id = m.package_id
           left join public.users u on u.id = m.created_by left join public.user_profiles p on p.user_id = u.id where m.hub_id = $1 order by m.created_at desc, m.public_number desc limit 1000`,
        [hubId],
      ),
    ]);
    return {
      earnings: earnings.map((e: any) => ({
        packageId: e.package_id as string, boxCode: boxCodeText(e.box_code), delivered: e.status === 'DELIVERED', amount: e.amount as string, fee: e.fee as string,
        state: e.state as 'READY' | 'HELD' | 'BLOCKED' | 'TEST', claim: e.claim as string | null, availableAt: e.available_at, at: e.created_at,
      })),
      movements: movements.map((m: any) => ({
        id: m.id as string, number: movementRef(m.public_number), kind: m.kind as HubMovement, amount: String(m.amount), boxCode: m.box_code ? boxCodeText(m.box_code) : null,
        method: m.method as string | null, destination: m.destination as string | null, reference: m.reference as string | null, note: m.note as string | null, at: m.created_at, by: m.by as string | null,
      })),
    };
  }

  /** Money still to be paid either way: the account can't be deleted yet. */
  async pending(userId: string) {
    if (!(await this.delivery.moneyReady())) return false;
    for (const { id } of await this.db.many<{ id: string }>(`select id from public.nx_hubs where user_id = $1`, [userId])) {
      const f = await this.figuresOf(id);
      if (f.debt > 0n || f.held + f.blocked + f.matured > f.used) return true;
    }
    return false;
  }

  // ------------------------------------------------------------------ administrators
  /** Admin → Hubs → Pagos: every Hub with money, the ones that can be paid first. */
  async payables() {
    await this.requireReady();
    const s = await this.config();
    const all = await this.figures(null);
    const hubs = await this.db.many(
      `select h.*, u.email::text as email from public.nx_hubs h left join public.users u on u.id = h.user_id where h.id = any($1::uuid[]) order by h.name`,
      [[...all.keys()]],
    );
    const rows = await Promise.all(hubs.map(async (h: any) => ({
      hubId: h.id as string, applicationId: h.application_id as string, number: hubRef(h.public_number), name: h.name as string, countryCode: h.country_code as string, status: h.status as string,
      email: h.email as string | null, payoutProfile: await this.profiles.payoutProfile(h.user_id), ...this.view(all.get(h.id)!, s, h),
    })));
    return { terms: this.terms(s), hubs: rows.sort((a, b) => Number(b.canPay) - Number(a.canPay) || Number(b.payable) - Number(a.payable)) };
  }

  /** The money of one Hub, for its page. */
  async detail(hubId: string) {
    await this.requireReady();
    const h = await this.db.one(`select * from public.nx_hubs where id = $1`, [hubId]);
    if (!h) throw notFound('Hub');
    const [s, f, history, payoutProfile] = await Promise.all([this.config(), this.figuresOf(hubId), this.history(hubId), this.profiles.payoutProfile(h.user_id)]);
    return { terms: this.terms(s), balance: this.view(f, s, h), payoutProfile, ...history };
  }

  private notOwn(admin: RequestUser, h: any) {
    if (h.user_id === admin.id) throw forbidden('No puedes administrar tu propio Hub.');
  }

  /** Full destination of the payment. Every look is recorded. */
  async payoutAccount(admin: RequestUser, hubId: string) {
    await this.requireReady();
    const h = await this.db.one(`select * from public.nx_hubs where id = $1`, [hubId]);
    if (!h) throw notFound('Hub');
    this.notOwn(admin, h);
    const p = await this.profiles.payoutProfile(h.user_id, true);
    if (p) await this.hubs.event({ applicationId: h.application_id, hubId, actorId: admin.id, action: 'MONEY', details: { kind: 'VIEW_ACCOUNT' } });
    return p;
  }

  async act(admin: RequestUser, hubId: string, i: HubMoneyInput) {
    await this.requireReady();
    const amount = toMinor(i.amount);
    if (amount <= 0n) throw badRequest('AMOUNT_INVALID', 'El monto debe ser mayor que cero.');
    const reference = i.reference?.trim().replace(/\s+/g, ' ') || null;
    const note = i.note?.trim() || null;
    const withReference = i.action === 'PAY' || i.action === 'DEBT_PAYMENT';
    if (withReference && (!reference || reference.length < 3 || reference.length > 80)) throw badRequest('PAYOUT_REFERENCE_REQUIRED', 'Indica la referencia del pago realizado.');
    if (!withReference && !note) throw badRequest('REASON_REQUIRED', 'Indica el motivo.');
    const s = await this.config();
    const kind: HubMovement = i.action === 'PAY' ? 'PAYOUT' : i.action;
    const r = await this.db.tx(async (c) => {
      const h = await this.lockHub(c, hubId);
      this.notOwn(admin, h);
      const base = { kind, hubId, currency: h.currency_code as string, amount, actorId: admin.id, reference: withReference ? reference : null, note };
      if (kind === 'PAYOUT') {
        const b = hubBalance(await this.offset(c, h, admin.id), s, h.status === 'CLOSED');
        if (b.payable <= 0n) throw conflict('NOTHING_TO_PAY', 'Este Hub no tiene dinero disponible para pagar.');
        if (!b.canPay) throw conflict('HUB_BELOW_MINIMUM', `El Hub tiene ${plain(b.payable)} disponibles y el pago mínimo es ${plain(b.minimum)}. Podrás pagarle cuando lo alcance.`);
        // The money was already sent outside: it must be exactly what the team saw.
        if (amount !== b.payable) throw conflict('HUB_AMOUNT_CHANGED', `Lo disponible para este Hub cambió: ahora son ${plain(b.payable)}. Revisa el importe antes de registrarlo.`);
        const p = await this.profiles.payoutProfile(h.user_id);
        if (!p) throw conflict('HUB_NO_PAYOUT_METHOD', 'Este Hub todavía no indicó cómo quiere cobrar.');
        const m = await this.move(c, { ...base, method: p.method, destination: destination(p) });
        await this.hubs.event({ applicationId: h.application_id, hubId, actorId: admin.id, action: 'MONEY', details: { kind, amount: fromMinor(amount), reference } }, c);
        return { h, m };
      }
      const f = await this.figuresOf(hubId, c);
      let packageId: string | null = null;
      if (kind === 'CHARGE') {
        const k = i.packageId && (await this.db.one(`select id, declared_value::text as value from public.nx_hub_packages where id = $1 and hub_id = $2 and received_at is not null for update`, [i.packageId, hubId], c));
        if (!k) throw notFound('Paquete');
        const charged = await this.db.one<{ a: string }>(`select coalesce(sum(amount),0)::text as a from public.nx_hub_movements where package_id = $1 and kind in ('LOSS','CHARGE')`, [k.id], c);
        if (amount + toMinor(charged!.a) > toMinor(k.value)) throw conflict('HUB_CHARGE_TOO_HIGH', 'No puedes cobrarle al Hub más que el valor del paquete.');
        packageId = k.id;
      } else if (amount > f.debt) throw conflict('DEBT_PAYMENT_EXCEEDS_DEBT', 'El monto supera lo que el Hub debe.');
      const m = await this.move(c, { ...base, packageId });
      if (kind === 'CHARGE') await this.offset(c, h, admin.id);
      await this.hubs.event({ applicationId: h.application_id, hubId, actorId: admin.id, action: 'MONEY', details: { kind, amount: fromMinor(amount), reference: base.reference, note } }, c);
      return { h, m };
    }).catch((e: any) => {
      if (isDuplicate(e)) throw conflict('HUB_REFERENCE_DUPLICATE', 'Ya registraste un movimiento de este Hub con esa referencia.');
      throw e;
    });
    await recordAudit(this.db, { actorId: admin.id, action: `HUBS.MONEY.${kind}`, entityType: 'hub', entityId: hubId, meta: { amount: fromMinor(amount), reference, note, packageId: i.packageId ?? null } });
    this.mail.fire(() => this.tellMovement(r.h.user_id, r.m.id, kind, fromMinor(amount), r.h.currency_code, reference));
    return this.detail(hubId);
  }

  // ------------------------------------------------------------------ package that did not reach the buyer
  /** Money side of a package, for its page in Admin. */
  async ofPackage(packageId: string) {
    if (!(await this.delivery.moneyReady())) return null;
    const k = await this.db.one(`select * from public.nx_hub_packages where id = $1`, [packageId]);
    if (!k) throw notFound('Paquete');
    const [e, r, charges] = await Promise.all([
      this.db.one(
        `select e.hub_amount::text as hub, e.platform_amount::text as platform, e.available_at, ${this.state('e')} as state, public.nx_hub_open_claim(e.seller_order_id, e.available_at) as claim
           from public.nx_hub_earnings e where e.package_id = $1`,
        [packageId],
      ),
      this.db.one(
        `select r.*, x.status as cancellation_status, x.public_number as cancellation_number, x.last_error, f.refund_amount::text as refunded
           from public.nx_hub_refunds r join public.nx_order_cancellations x on x.id = r.cancellation_id left join public.refunds f on f.id = x.refund_id and f.status = 'COMPLETED' where r.package_id = $1`,
        [packageId],
      ),
      this.db.one<{ a: string }>(`select coalesce(sum(amount),0)::text as a from public.nx_hub_movements where package_id = $1 and kind in ('LOSS','CHARGE')`, [packageId]),
    ]);
    const pending = !!(await this.db.one(`select 1 from public.nx_hub_packages k where k.id = $1 and ${HUB_UNREFUNDED('k')}`, [packageId]));
    const facts = await this.facts(k);
    const pay = pending ? await this.cancellations.payment(k.order_id) : null;
    const paid = pay?.provider_code === 'MONCASH' ? await this.db.one<{ total: string }>(`select customer_total::text as total from public.seller_order_financial_snapshots where seller_order_id = $1`, [k.seller_order_id]) : null;
    const back = paid ? await moncashRefund(this.db, k.order_id, [paid.total, fromMinor(toMinor(paid.total) - toMinor(k.fee))]) : null;
    return {
      share: e ? { hub: e.hub as string, platform: e.platform as string, state: e.state as string, claim: e.claim as string | null, availableAt: e.available_at } : null,
      charged: charges!.a,
      refund: r ? {
        number: cancellationRef(r.cancellation_number), done: !!r.finished_at, refunded: r.refunded as string | null, refundFee: r.refund_fee as boolean, liable: r.liable as HubLiable, restock: r.restock as boolean,
        storeCredit: r.store_credit as string | null, hubCharge: r.hub_charge as string | null, error: r.cancellation_status === 'REFUNDED' ? null : (r.last_error as string | null), at: r.finished_at ?? r.created_at,
      } : null,
      /** What the refund form starts with; null = there is nothing to refund. */
      form: pending ? {
        ...hubRefundDefaults(facts), received: facts.received, canKeepFee: k.status === 'RETURNED' && facts.keepAgreed, canRestock: k.status === 'RETURNED',
        needsReference: !!pay && !returnedByProvider(pay.provider_code) && (pay.provider_code !== 'MONCASH' || moncashRefundMode(pay.environment) === 'PROVIDER'),
        // Paid with MonCash: gourdes to send back with and without the fee of the Hub, and to which account.
        moncash: back ? { phone: back.phone, transactionId: back.transactionId, amountHtg: back.amountsHtg[0], amountHtgWithoutFee: back.amountsHtg[1] } : null,
      } : null,
    };
  }

  private async facts(k: any, c?: Queryable) {
    const auto = await this.db.one(`select 1 from public.nx_hub_package_events where package_id = $1 and action = 'EXPIRE' and actor_role = 'SYSTEM' limit 1`, [k.id], c);
    return {
      status: k.status as string, received: !!k.received_at, damaged: k.condition === 'DAMAGED', expired: !!auto && Number(k.fee) > 0,
      keepAgreed: (k.fee_terms as HubFeeAgreement).keepIfNotCollected === true,
    };
  }

  /**
   * Gives the buyer the money back for a package that was lost or went back to the store, and settles who answers for
   * it. The whole booking is tried and undone first, so nothing is asked from the payment provider if the database
   * would refuse it. Calling it again continues where it stopped.
   */
  async refund(admin: RequestUser, packageId: string, i: HubRefundInput) {
    await this.requireReady();
    const note = i.note?.trim() || null;
    const cancellationId = await this.db.tx(async (c) => {
      const row = await this.db.one(`select id from public.nx_hub_packages where id = $1 for update`, [packageId], c);
      const k = row && (await this.db.one(
        `select k.*, o.customer_id, h.user_id as hub_user_id from public.nx_hub_packages k join public.orders o on o.id = k.order_id join public.nx_hubs h on h.id = k.hub_id where k.id = $1`,
        [packageId],
        c,
      ));
      if (!k) throw notFound('Paquete');
      if (k.hub_user_id === admin.id || k.customer_id === admin.id) throw conflict('HUB_OWN_PACKAGE', 'Este paquete es tuyo o de tu Hub: debe resolverlo otro administrador.');
      if (!['LOST', 'RETURNED'].includes(k.status)) throw conflict('INVALID_TRANSITION', 'Acción no válida para el estado actual del paquete.');
      const pay = await this.cancellations.payment(k.order_id, c);
      if (pay && !returnedByProvider(pay.provider_code) && (pay.provider_code !== 'MONCASH' || moncashRefundMode(pay.environment) === 'PROVIDER')) manualRefundReference(pay.provider_code, i.manualReference);
      const started = await this.db.one<{ cancellation_id: string }>(`select cancellation_id from public.nx_hub_refunds where package_id = $1`, [packageId], c);
      if (started) return started.cancellation_id; // what was decided then stands
      if (await this.db.one(`select 1 from public.return_requests where seller_order_id = $1 limit 1`, [k.seller_order_id], c))
        throw conflict('HUB_REFUND_HAS_RETURN', 'Este pedido ya tiene una devolución: resuélvela desde Devoluciones.');
      const facts = await this.facts(k, c);
      const refundFee = mustRefundFee({ ...facts, liable: i.liable }) || i.refundFee;
      // The note stays in the history of the package: buyer and store read the one of the cancellation.
      const x = (await this.db.one<{ id: string }>(
        `insert into public.nx_order_cancellations (order_id, seller_order_id, seller_id, customer_id, requested_by, requested_by_role, reason_code, note, status, decided_by, decided_at)
         values ($1,$2,$3,$4,$5,'STAFF',$6,null,'APPROVED',$5,now()) returning id`,
        [k.order_id, k.seller_order_id, k.seller_id, k.customer_id, admin.id, `HUB_PACKAGE_${k.status}`],
        c,
      ))!.id;
      await this.db.exec(
        `insert into public.nx_hub_refunds (package_id, cancellation_id, refund_fee, liable, restock, created_by) values ($1,$2,$3,$4,$5,$6)`,
        [packageId, x, refundFee, i.liable, i.restock && k.status === 'RETURNED', admin.id],
        c,
      );
      await this.cancellations.rehearse(c, admin, x);
      await this.delivery.event({ packageId, actorId: admin.id, role: 'ADMIN', action: 'REFUND', details: { liable: i.liable, refundFee, note } }, c);
      return x;
    }).catch((e: any) => {
      if (isDuplicate(e)) throw conflict('CANCELLATION_ALREADY_OPEN', 'Este pedido ya tiene una cancelación en curso: resuélvela desde Solicitudes.');
      throw e;
    });
    await recordAudit(this.db, { actorId: admin.id, action: 'HUBS.PACKAGE.REFUND', entityType: 'hub_package', entityId: packageId, meta: { liable: i.liable, refundFee: i.refundFee, restock: i.restock, note, cancellationId } });
    await this.cancellations.refund(admin, cancellationId, { manualReference: i.manualReference });
    await this.finishRefund(packageId);
  }

  /** After the buyer got the money: stock, what the store and the Hub win or lose, and the fee when it is kept. Once. */
  async finishRefund(packageId: string) {
    const r = await this.db.tx(async (c) => {
      const x = await this.db.one(
        `select r.*, x.status as cancellation_status, x.refund_id, x.restocked_at, k.hub_id, k.seller_id, k.seller_order_id, k.declared_value::text as value, k.currency_code, k.box_code, o.public_number, ${realOrder('k.order_id')} as real
           from public.nx_hub_refunds r join public.nx_order_cancellations x on x.id = r.cancellation_id join public.nx_hub_packages k on k.id = r.package_id join public.orders o on o.id = k.order_id
          where r.package_id = $1 for update of r`,
        [packageId],
        c,
      );
      if (!x || x.finished_at || x.cancellation_status !== 'REFUNDED') return null;
      if (x.restock && !x.restocked_at) await this.cancellations.restock(c, x.seller_order_id, x.created_by, x.cancellation_id);
      const ref = orderRef(x.public_number);
      let credit = 0n;
      let batchId: string | null = null;
      let charge = 0n;
      let hubUserId: string | null = null;
      if (x.liable !== 'STORE' && x.real) {
        // What the refund took from the store, less the affiliate commission it gave back to it.
        const lost = await this.db.one<{ a: string }>(
          `select (f.seller_clawback_amount - coalesce((select sum((v->>'sellerDelta')::numeric) from public.refund_items ri, jsonb_array_elements(coalesce(ri.calculation_snapshot->'referralComponents', '[]'::jsonb)) v
                     where ri.refund_id = f.id), 0))::text as a from public.refunds f where f.id = $1`,
          [x.refund_id],
          c,
        );
        credit = toMinor(lost!.a);
        batchId = await this.stores.compensate(c, {
          sellerId: x.seller_id, currency: x.currency_code, amount: credit, key: `hub-refund:${packageId}`, actorId: x.created_by,
          reason: 'Paquete perdido o dañado en un Hub', note: `Pedido ${ref}: el paquete no llegó al comprador. Te pagamos lo que te correspondía por esta venta.`,
        });
      }
      if (x.liable === 'HUB' && x.real) {
        const h = await this.lockHub(c, x.hub_id);
        const already = await this.db.one<{ a: string }>(`select coalesce(sum(amount),0)::text as a from public.nx_hub_movements where package_id = $1 and kind = 'CHARGE'`, [packageId], c);
        charge = toMinor(x.value) - toMinor(already!.a);
        if (charge > 0n) {
          await this.move(c, { kind: 'LOSS', hubId: x.hub_id, currency: x.currency_code, amount: charge, actorId: x.created_by, packageId });
          await this.offset(c, h, x.created_by);
          hubUserId = h.user_id;
        }
      }
      await this.db.exec(`update public.nx_hub_refunds set store_credit = $2, hub_charge = $3, finished_at = now() where package_id = $1`, [packageId, fromMinor(credit), fromMinor(charge)], c);
      await this.delivery.event({ packageId, role: 'SYSTEM', action: 'REFUNDED', details: { liable: x.liable, storeCredit: fromMinor(credit), hubCharge: fromMinor(charge) } }, c);
      return { batchId, hubUserId, charge: fromMinor(charge), currency: x.currency_code as string, keepFee: !x.refund_fee };
    });
    if (!r) return false;
    if (r.batchId) this.mail.fire(() => this.mail.sellerBalanceAdjusted(r.batchId!));
    if (r.hubUserId) this.mail.fire(() => this.tellMovement(r.hubUserId!, packageId, 'LOSS', r.charge, r.currency, null));
    if (r.keepFee) await this.settle(packageId);
    return true;
  }

  // ------------------------------------------------------------------ jobs
  /** Every few minutes: refunds completed from Solicitudes, fees not split yet and debts that can be netted. */
  async tick() {
    if (!(await this.delivery.moneyReady())) return 0;
    let n = 0;
    const refunded = await this.db.many<{ id: string }>(
      `select r.package_id as id from public.nx_hub_refunds r join public.nx_order_cancellations x on x.id = r.cancellation_id where r.finished_at is null and x.status = 'REFUNDED' order by r.created_at limit 50`,
    );
    for (const { id } of refunded) if (await this.finishRefund(id).catch((e) => (this.logger.warn(`refund of Hub package ${id}: ${e?.message}`), false))) n++;
    const due = await this.db.many<{ id: string }>(
      `select k.id from public.nx_hub_packages k where k.fee > 0 and not exists (select 1 from public.nx_hub_earnings e where e.package_id = k.id)
          and (k.status = 'DELIVERED' or k.status = 'RETURNED' and exists (select 1 from public.nx_hub_refunds r where r.package_id = k.id and r.finished_at is not null and not r.refund_fee))
        order by k.closed_at desc limit 100`,
    );
    for (const { id } of due) if (await this.settle(id)) n++;
    for (const f of (await this.figures(null)).values()) {
      if (f.debt <= 0n || f.matured <= f.used) continue;
      await this.db.tx(async (c) => this.offset(c, await this.lockHub(c, f.hubId), null)).then(() => n++, (e) => this.logger.warn(`debt of Hub ${f.hubId}: ${e?.message}`));
    }
    return n;
  }

  /** Daily: the ledger accounts of each Hub against these tables. Any difference is told to the administrators. */
  async check() {
    if (!(await this.delivery.moneyReady())) return [];
    const rows = await this.db.many(
      `select h.id, h.name, h.currency_code,
              (coalesce((select sum(hub_amount) from public.nx_hub_earnings where hub_id = h.id), 0) - coalesce((select sum(amount) from public.nx_hub_movements where hub_id = h.id and kind in ('PAYOUT','OFFSET')), 0))::text as payable,
              coalesce((select sum(case when kind in ('LOSS','CHARGE') then amount when kind in ('OFFSET','DEBT_PAYMENT','DEBT_WAIVER') then -amount else 0 end) from public.nx_hub_movements where hub_id = h.id), 0)::text as debt
         from public.nx_hubs h where exists (select 1 from public.nx_hub_earnings where hub_id = h.id) or exists (select 1 from public.nx_hub_movements where hub_id = h.id)`,
    );
    const wrong: string[] = [];
    for (const h of rows) {
      const balance = async (code: string) => toMinor((await this.db.one<{ b: string }>(`select public.ledger_account_posted_balance($1)::text as b`, [await this.account(code, h.currency_code, h.id)]))!.b);
      if ((await balance('SHIPPING_PAYABLE')) !== toMinor(h.payable) || (await balance('HUB_RECEIVABLE')) !== toMinor(h.debt)) wrong.push(h.name);
    }
    if (wrong.length) {
      this.logger.error(`Hub balances do not match the ledger: ${wrong.join(', ')}`);
      const body = wrong.join(', ');
      await this.hubs.tellAdmins({
        eventType: 'HUB_MONEY_MISMATCH', title: 'El saldo de un Hub no cuadra con la contabilidad', body,
        localized: {
          en: { title: 'A Hub balance does not match the ledger', body }, fr: { title: 'Le solde d’un Hub ne correspond pas à la comptabilité', body },
          ht: { title: 'Balans yon Hub pa koresponn ak kontablite a', body }, pt: { title: 'O saldo de um Hub não confere com a contabilidade', body },
        },
        url: '/admin/hubs/pagos', entityType: 'HUB', dedupeKey: `hub-money-check:${new Date().toISOString().slice(0, 10)}`,
      });
    }
    return wrong;
  }

  // ------------------------------------------------------------------ notices
  private tellMovement(userId: string, id: string, kind: HubMovement, amount: string, currency: string, reference: string | null) {
    const a = `${amount} ${currency}`;
    const n = {
      PAYOUT: {
        es: ['Te pagamos lo de tu Hub', `Enviamos ${a} a tu método de cobro (referencia ${reference}).`], en: ['We paid your Hub earnings', `We sent ${a} to your payout method (reference ${reference}).`],
        fr: ['Nous avons versé les gains de votre Hub', `Nous avons envoyé ${a} sur votre moyen de versement (référence ${reference}).`], ht: ['Nou peye lajan Hub ou a', `Nou voye ${a} sou metòd peman ou (referans ${reference}).`],
        pt: ['Pagamos os ganhos do seu Hub', `Enviamos ${a} para o seu método de recebimento (referência ${reference}).`],
      },
      LOSS: {
        es: ['Tu Hub debe el valor de un paquete', `Son ${a}. Se descontarán primero de tu saldo.`], en: ['Your Hub owes the value of a package', `It is ${a}. It will be taken from your balance first.`],
        fr: ['Votre Hub doit la valeur d’un colis', `Il s’agit de ${a}. Ce montant sera d’abord déduit de votre solde.`], ht: ['Hub ou a dwe valè yon pakè', `Se ${a}. N ap retire l sou balans ou anvan.`],
        pt: ['Seu Hub deve o valor de um pacote', `São ${a}. Serão descontados primeiro do seu saldo.`],
      },
      DEBT_PAYMENT: {
        es: ['Recibimos tu pago', `Registramos ${a} para tu deuda.`], en: ['We received your payment', `We recorded ${a} towards your debt.`], fr: ['Nous avons reçu votre paiement', `Nous avons enregistré ${a} pour votre dette.`],
        ht: ['Nou resevwa peman ou', `Nou anrejistre ${a} pou dèt ou.`], pt: ['Recebemos seu pagamento', `Registramos ${a} para a sua dívida.`],
      },
      DEBT_WAIVER: {
        es: ['Bajamos tu deuda', `Descontamos ${a} de lo que debía tu Hub.`], en: ['We lowered your debt', `We took ${a} off what your Hub owed.`], fr: ['Nous avons réduit votre dette', `Nous avons retiré ${a} de ce que votre Hub devait.`],
        ht: ['Nou bese dèt ou', `Nou retire ${a} sou sa Hub ou a te dwe.`], pt: ['Reduzimos sua dívida', `Descontamos ${a} do que seu Hub devia.`],
      },
    };
    const x = n[kind === 'CHARGE' ? 'LOSS' : kind as keyof typeof n];
    const at = ([title, body]: string[]) => ({ title, body });
    return this.hubs.tell(userId, {
      category: 'PAYMENTS', eventType: `HUB_${kind}`, ...at(x.es), localized: { en: at(x.en), fr: at(x.fr), ht: at(x.ht), pt: at(x.pt) },
      url: '/cuenta/hub/cobros', entityType: 'HUB', dedupeKey: `hub-money:${kind}:${id}`,
    });
  }
}

/** 30.50, for messages. */
const plain = (v: Minor) => Number(fromMinor(v)).toFixed(2);

/** Where a payment went, without the full number. */
function destination(p: { method: string; paypalEmail: string | null; bank: any }) {
  const b = p.bank ?? {};
  return (p.method === 'PAYPAL' ? p.paypalEmail ?? '' : p.method === 'BANK' ? [b.bankName, b.holderName, b.accountNumber].filter(Boolean).join(' · ') : [b.account, b.holderName].filter(Boolean).join(' · ')).slice(0, 160) || null;
}

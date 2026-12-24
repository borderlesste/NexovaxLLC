import { Injectable, Logger } from '@nestjs/common';
import { PoolClient } from 'pg';
import { RequestUser } from '../auth/auth';
import { recordAudit } from '../common/audit';
import { AppError, badRequest, conflict, notFound } from '../common/errors';
import { orderRef, parseOrderRef } from '../common/refs';
import { config } from '../config';
import { DbService, Queryable } from '../db/db.service';
import { MailService } from '../mail/mail.service';
import type { HoursRange } from '../messaging/seller-replies.service';
import { OrdersService } from '../orders/orders.service';
import { SupabaseAdminService } from '../storage/supabase-admin.service';
import { boxCodeText, cleanBoxCode, HUB_PACKAGE_OPEN, HUB_TIMEZONE, HubDeliverySettings, HubPackageStatus, HubSize, HubSnapshot, newDeliveryCode, validBoxCode } from './hub-delivery';
import { HUB_ATTENTION, HUB_SELF_SQL, HUB_UNREFUNDED, HubDeliveryService, LIVE_FILE } from './hub-delivery.service';
import { HubMoneyService } from './hub-money.service';
import { hubRef } from './hub-program';
import { HubsService, hubView } from './hubs.service';

type UploadFile = { originalname?: string; mimetype: string; size: number; buffer: Buffer };
export type HubPackageAction = 'UNLOCK' | 'DELIVER' | 'EXTEND' | 'SEND_BACK' | 'CONFIRM_RETURN' | 'LOST';
export const HUB_PACKAGE_FILTERS = ['ATTENTION', 'COMING', 'STORED', 'DONE'] as const;
export type HubPackageFilter = (typeof HUB_PACKAGE_FILTERS)[number];

/** End of the day, at the Hub, N days from now. */
const DEADLINE = (days: string, tz: string) => `((date_trunc('day', now() at time zone ${tz}) + make_interval(days => ${days}::int + 1)) at time zone ${tz}) - interval '1 second'`;
/** Enough to recognise who comes, not to look them up: «Ana P.» */
const shortName = (v: string | null) => {
  const [first = '', ...rest] = (v ?? '').trim().split(/\s+/);
  return rest.length ? `${first} ${rest[rest.length - 1].charAt(0).toUpperCase()}.` : first;
};
const PACKAGE = `
  select k.*, o.public_number, o.customer_id, h.user_id as hub_user_id, h.name as hub_name, h.status as hub_status, h.public_number as hub_number,
         coalesce(ssp.display_name, s.slug) as store,
         (select a.recipient_name from public.order_address_snapshots a where a.order_id = k.order_id and a.address_type = 'SHIPPING' limit 1) as recipient
    from public.nx_hub_packages k join public.orders o on o.id = k.order_id join public.nx_hubs h on h.id = k.hub_id
    join public.sellers s on s.id = k.seller_id left join public.seller_store_profiles ssp on ssp.seller_id = s.id`;

/**
 * Pickup points («Hubs»), the package itself: the store photographs the box, the Hub receives it with a photo and
 * hands it over with the buyer's code, and the team solves what goes wrong. Delivering counts as the delivery of the
 * order. Wrong codes are counted per package and lock it. Every step stays in nx_hub_package_events.
 */
@Injectable()
export class HubPackagesService {
  private readonly logger = new Logger(HubPackagesService.name);

  constructor(
    private readonly db: DbService,
    private readonly hubs: HubsService,
    private readonly delivery: HubDeliveryService,
    private readonly orders: OrdersService,
    private readonly storage: SupabaseAdminService,
    private readonly mail: MailService,
    private readonly money: HubMoneyService,
  ) {}

  // ------------------------------------------------------------------ photos
  private async storePhoto(packageId: string, kind: 'DROPOFF' | 'CHECKIN', file: UploadFile | undefined, save: (f: { key: string; mime: string; size: number; sha256: string }) => Promise<void>) {
    if (!file?.buffer?.length) throw badRequest('HUB_BOX_PHOTO_REQUIRED', 'Sube una foto de la caja donde se lea el código.');
    const f = await this.storage.uploadPrivateDocument(config.hubBucket, `packages/${packageId}`, file, true);
    try {
      await save(f);
    } catch (e) {
      await this.storage.removeObjects(config.hubBucket, [f.key]);
      throw e;
    }
  }

  private addFile(c: Queryable, packageId: string, kind: 'DROPOFF' | 'CHECKIN', f: { key: string; mime: string; size: number; sha256: string }, userId: string) {
    return this.db.exec(
      `insert into public.nx_hub_package_files (package_id, kind, storage_key, mime_type, size_bytes, sha256, uploaded_by) values ($1,$2,$3,$4,$5,$6,$7)`,
      [packageId, kind, f.key, f.mime, f.size, f.sha256, userId],
      c,
    );
  }

  /** The store photographs the box, with its code written on it, before sending it. A new photo replaces the last one. */
  async sellerPhoto(sellerId: string, sellerOrderId: string, userId: string, file?: UploadFile) {
    await this.delivery.requireReady();
    const so = await this.db.one<{ order_id: string }>(`select order_id from public.seller_orders where id = $1 and seller_id = $2`, [sellerOrderId, sellerId]);
    if (!so) throw notFound('Pedido');
    await this.delivery.sync(so.order_id);
    const k = await this.db.one<{ id: string; status: string }>(`select id, status from public.nx_hub_packages where seller_order_id = $1`, [sellerOrderId]);
    if (!k) throw notFound('Paquete');
    if (k.status !== 'CREATED') throw conflict('HUB_PACKAGE_ALREADY_SENT', 'Este paquete ya fue enviado: la foto no se puede cambiar.');
    await this.storePhoto(k.id, 'DROPOFF', file, (f) =>
      this.db.tx(async (c) => {
        const now = await this.db.one<{ status: string }>(`select status from public.nx_hub_packages where id = $1 for update`, [k.id], c);
        if (now?.status !== 'CREATED') throw conflict('HUB_PACKAGE_ALREADY_SENT', 'Este paquete ya fue enviado: la foto no se puede cambiar.');
        await this.db.exec(`update public.nx_hub_package_files set purge_after = now() where package_id = $1 and kind = 'DROPOFF' and deleted_at is null and purge_after is null`, [k.id], c);
        await this.addFile(c, k.id, 'DROPOFF', f, userId);
        await this.delivery.event({ packageId: k.id, actorId: userId, role: 'SELLER', action: 'PHOTO' }, c);
      }));
    return this.orders.detail({ kind: 'seller', sellerId }, so.order_id);
  }

  /** A photo of the box, for the buyer of the order, its store, the Hub that has it or an administrator (logged). */
  async file(reader: { kind: 'customer' | 'hub' | 'admin'; userId: string } | { kind: 'seller'; sellerId: string; userId: string }, packageId: string, fileId: string) {
    await this.delivery.requireReady();
    const f = await this.db.one(
      `select f.storage_key, f.mime_type, f.kind, k.box_code, k.seller_id, o.customer_id, h.user_id as hub_user_id
         from public.nx_hub_package_files f join public.nx_hub_packages k on k.id = f.package_id join public.orders o on o.id = k.order_id join public.nx_hubs h on h.id = k.hub_id
        where f.id = $1 and k.id = $2 and ${LIVE_FILE('f')}`,
      [fileId, packageId],
    );
    const allowed = f && (reader.kind === 'admin' || (reader.kind === 'seller' ? f.seller_id === reader.sellerId : reader.kind === 'hub' ? f.hub_user_id === reader.userId : f.customer_id === reader.userId));
    if (!allowed) throw notFound('Archivo');
    if (reader.kind === 'admin') await this.delivery.event({ packageId, actorId: reader.userId, role: 'ADMIN', action: 'VIEW_FILE', details: { fileId, kind: f.kind } });
    return { buffer: await this.storage.download(config.hubBucket, f.storage_key), mime: f.mime_type as string, name: `${f.box_code}-${String(f.kind).toLowerCase()}.webp` };
  }

  // ------------------------------------------------------------------ Hub
  /** The Hub of this account. A suspended one still finishes what it has in its hands. */
  private async ownHub(user: RequestUser) {
    await this.delivery.requireReady();
    const h = await this.db.one(`select * from public.nx_hubs where user_id = $1 and status in ('ACTIVE','SUSPENDED')`, [user.id]);
    if (!h) throw notFound('Hub');
    return h;
  }

  private hubItem(k: any) {
    return {
      id: k.id as string, boxCode: boxCodeText(k.box_code), orderNumber: orderRef(k.public_number), status: k.status as HubPackageStatus, size: (k.received_size ?? k.size) as HubSize,
      recipient: shortName(k.recipient), store: k.store as string, sentAt: k.sent_at, receivedAt: k.received_at, deadline: k.pickup_deadline, closedAt: k.closed_at,
      locked: !!k.locked_at, damaged: k.condition === 'DAMAGED',
    };
  }

  /** Mi cuenta → Hub → Paquetes: what is coming, what is stored and what goes back. Never the contents nor their price. */
  async panel(user: RequestUser) {
    const h = await this.ownHub(user);
    const [rows, load, s] = await Promise.all([
      this.db.many(
        `${PACKAGE} where k.hub_id = $1 and (k.status in ('SENT','AT_HUB','TO_RETURN') or k.status in ('DELIVERED','RETURNED') and k.closed_at > now() - interval '30 days')
          order by coalesce(k.closed_at, k.pickup_deadline, k.sent_at) limit 500`,
        [h.id],
      ),
      this.delivery.load(h.id),
      this.delivery.config(),
    ]);
    const of = (...st: HubPackageStatus[]) => rows.filter((k: any) => st.includes(k.status)).map((k: any) => this.hubItem(k));
    return {
      hub: hubView(h),
      /** Buyers of its country can already choose a Hub. */
      receiving: (s.countries as string[]).includes(h.country_code),
      load: { packages: load.packages, value: load.value },
      coming: of('SENT'), stored: of('AT_HUB'), returning: of('TO_RETURN'),
      done: of('DELIVERED', 'RETURNED').reverse().slice(0, 50),
    };
  }

  /** By the code on the box or by the order number. */
  async find(user: RequestUser, q: string) {
    const h = await this.ownHub(user);
    const text = (q ?? '').trim();
    const box = cleanBoxCode(text);
    const isBox = validBoxCode(box);
    const order = parseOrderRef(text);
    if (!isBox && !/^\d{1,18}$/.test(order)) throw badRequest('HUB_BOX_CODE_INVALID', 'Ese código no es de una caja. Revisa letra por letra lo que está escrito en ella.');
    const rows = await this.db.many(
      `${PACKAGE} where ${isBox ? 'k.box_code = $1' : 'o.public_number::text = $1 and k.hub_id = $2::uuid'} and ($2::uuid is not null) and k.status <> 'CANCELLED' order by array_position(array['AT_HUB','SENT','TO_RETURN'], k.status) nulls last limit 20`,
      [isBox ? box : order, h.id],
    );
    const own = rows.filter((k: any) => k.hub_id === h.id);
    if (!own.length && rows.length) throw conflict('HUB_PACKAGE_ELSEWHERE', 'Ese paquete es de otro Hub: no lo recibas.');
    if (!own.length) throw notFound('Paquete');
    if (own.every((k: any) => k.status === 'CREATED')) throw conflict('HUB_PACKAGE_NOT_SENT', 'La tienda todavía no marcó este paquete como enviado. Pídele que lo haga antes de recibirlo.');
    return own.filter((k: any) => k.status !== 'CREATED').map((k: any) => this.hubItem(k));
  }

  private async lock(c: Queryable, packageId: string) {
    const row = await this.db.one(`select id from public.nx_hub_packages where id = $1 for update`, [packageId], c);
    const k = row && (await this.db.one(`${PACKAGE} where k.id = $1`, [packageId], c));
    if (!k) throw notFound('Paquete');
    return k;
  }

  private async lockOwn(c: Queryable, user: RequestUser, packageId: string) {
    const k = await this.lock(c, packageId);
    if (k.hub_user_id !== user.id || !['ACTIVE', 'SUSPENDED'].includes(k.hub_status)) throw notFound('Paquete');
    // The code proves nothing when the Hub is also the buyer or the store: only the team can move that package.
    const self = await this.db.one(`select 1 from public.nx_hubs h where h.id = $1 and ${HUB_SELF_SQL('h', '$2::uuid', '$3::uuid')}`, [k.hub_id, k.customer_id, k.seller_id], c);
    if (self) throw conflict('HUB_SELF_ORDER', 'Este pedido es tuyo o de tu tienda: solo nuestro equipo puede registrarlo.');
    return k;
  }

  /** The box is in the Hub: photo, size and state. Creates the buyer's code and starts the time to collect it. */
  async checkIn(user: RequestUser, packageId: string, input: { size: HubSize; damaged?: boolean; note?: string }, file?: UploadFile) {
    await this.ownHub(user);
    const note = input.note?.trim() || null;
    if (input.damaged && !note) throw badRequest('HUB_DAMAGE_NOTE_REQUIRED', 'Describe el daño de la caja.');
    const s = await this.delivery.config();
    const check = (k: any) => {
      if (k.status === 'CREATED') throw conflict('HUB_PACKAGE_NOT_SENT', 'La tienda todavía no marcó este paquete como enviado. Pídele que lo haga antes de recibirlo.');
      if (k.status !== 'SENT') throw conflict('HUB_PACKAGE_ALREADY_RECEIVED', 'Este paquete ya no está pendiente de recibir.');
    };
    await this.db.tx(async (c) => check(await this.lockOwn(c, user, packageId)));
    await this.storePhoto(packageId, 'CHECKIN', file, (f) =>
      this.db.tx(async (c) => {
        const k = await this.lockOwn(c, user, packageId);
        check(k);
        await this.db.exec(
          `update public.nx_hub_packages set status = 'AT_HUB', received_at = now(), received_size = $2, condition = $3, condition_note = $4, pickup_code = $5, pickup_attempts = 0,
                  pickup_deadline = ${DEADLINE('$6', '$7::text')}, updated_at = now() where id = $1`,
          [packageId, input.size, input.damaged ? 'DAMAGED' : 'OK', input.damaged ? note : null, newDeliveryCode(), s.storageDays, this.timezone(k)],
          c,
        );
        await this.addFile(c, packageId, 'CHECKIN', f, user.id);
        await this.delivery.event({ packageId, actorId: user.id, role: 'HUB', action: 'CHECKIN', details: { size: input.size, declaredSize: k.size, damaged: !!input.damaged, note } }, c);
        await this.orders.hubProgress(c, k.seller_order_id, 'OUT_FOR_DELIVERY', 'El paquete llegó al Hub y está listo para retirar.', (k.hub_snapshot as HubSnapshot).city, { hubUserId: user.id });
      }));
    this.mail.fire(() => this.mail.hubPackageBuyer(packageId, 'READY'));
    this.mail.fire(() => this.tellArrived(packageId));
    return this.panel(user);
  }

  private timezone(k: any) {
    return HUB_TIMEZONE[(k.hub_snapshot as HubSnapshot).countryCode] ?? 'UTC';
  }

  /**
   * The buyer's code. First the agent checks it (`confirm` false) and sees who collects; then marks it as delivered.
   * A wrong one counts even if the request fails afterwards, and the last allowed one locks the package.
   */
  async pickup(user: RequestUser, packageId: string, code: string, confirm: boolean) {
    await this.ownHub(user);
    const s = await this.delivery.config();
    const r = await this.db.tx(async (c) => {
      const k = await this.lockOwn(c, user, packageId);
      if (k.status !== 'AT_HUB') throw conflict('HUB_PACKAGE_NOT_WAITING', 'Este paquete no está esperando en tu Hub.');
      if (k.locked_at) throw conflict('HUB_PACKAGE_LOCKED', 'Este paquete está bloqueado por varios códigos incorrectos. Nuestro equipo lo revisará; no lo entregues.');
      const left = await this.wrongCode(c, k, 'pickup', code, s, user.id);
      if (left != null) return { left };
      if (confirm) await this.finishDelivery(c, k, { hubUserId: user.id });
      return { recipient: k.recipient as string, orderNumber: orderRef(k.public_number), boxCode: boxCodeText(k.box_code), store: k.store as string };
    });
    if ('left' in r) throw this.codeError(packageId, 'pickup', r.left as number);
    if (confirm) await this.afterDelivery(packageId);
    return { ok: true, delivered: confirm, ...r };
  }

  /** The store takes back a package nobody collected, with its own code. */
  async returnToStore(user: RequestUser, packageId: string, code: string) {
    await this.ownHub(user);
    const s = await this.delivery.config();
    const r = await this.db.tx(async (c) => {
      const k = await this.lockOwn(c, user, packageId);
      if (k.status !== 'TO_RETURN') throw conflict('HUB_PACKAGE_NOT_RETURNING', 'Este paquete no está pendiente de devolver a la tienda.');
      if (k.locked_at) throw conflict('HUB_PACKAGE_LOCKED', 'Este paquete está bloqueado por varios códigos incorrectos. Nuestro equipo lo revisará; no lo entregues.');
      const left = await this.wrongCode(c, k, 'return', code, s, user.id);
      if (left != null) return { left };
      await this.finishReturn(c, k, { hubUserId: user.id });
      return {};
    });
    if ('left' in r) throw this.codeError(packageId, 'return', r.left as number);
    return this.panel(user);
  }

  /** null = the code is right; otherwise how many tries are left (0 = just locked). */
  private async wrongCode(c: Queryable, k: any, which: 'pickup' | 'return', entered: string, s: HubDeliverySettings, actorId: string): Promise<number | null> {
    if (/^\d{6}$/.test(entered) && entered === (which === 'pickup' ? k.pickup_code : k.return_code)) return null;
    const used = Number(which === 'pickup' ? k.pickup_attempts : k.return_attempts) + 1;
    const left = Math.max(0, s.codeAttempts - used);
    await this.db.exec(
      `update public.nx_hub_packages set ${which}_attempts = $2, locked_at = case when $3 then now() end, updated_at = now() where id = $1`,
      [k.id, used, left === 0],
      c,
    );
    await this.delivery.event({ packageId: k.id, actorId, role: 'HUB', action: which === 'pickup' ? 'CODE_WRONG' : 'RETURN_CODE_WRONG', details: { attempt: used } }, c);
    if (left === 0) await this.delivery.event({ packageId: k.id, actorId, role: 'HUB', action: 'LOCK' }, c);
    return left;
  }

  /** The wrong try is already saved; the last one also warns the buyer and the team. */
  private codeError(packageId: string, which: 'pickup' | 'return', left: number) {
    if (left === 0) this.mail.fire(() => this.tellLocked(packageId, which));
    return left > 0
      ? badRequest('HUB_CODE_INVALID', left === 1 ? 'El código no es correcto. Queda 1 intento.' : `El código no es correcto. Quedan ${left} intentos.`)
      : new AppError('HUB_PACKAGE_LOCKED', 'Este paquete está bloqueado por varios códigos incorrectos. Nuestro equipo lo revisará; no lo entregues.');
  }

  // ------------------------------------------------------------------ steps shared by the Hub, the team and the job
  private async finishDelivery(c: PoolClient, k: any, actor: { hubUserId?: string; staffUserId?: string }, note: string | null = null) {
    await this.db.exec(
      `update public.nx_hub_packages set status = 'DELIVERED', delivered_at = now(), closed_at = now(), pickup_code = null, locked_at = null, resolution_note = coalesce($2, resolution_note), updated_at = now() where id = $1`,
      [k.id, note],
      c,
    );
    await this.delivery.event({ packageId: k.id, actorId: actor.hubUserId ?? actor.staffUserId, role: actor.staffUserId ? 'ADMIN' : 'HUB', action: 'DELIVER', details: note ? { note } : null }, c);
    await this.orders.hubProgress(c, k.seller_order_id, 'DELIVERED', actor.staffUserId ? 'Nuestro equipo confirmó que el paquete se entregó en el Hub.' : 'El comprador retiró el paquete en el Hub con su código.', (k.hub_snapshot as HubSnapshot).city, actor);
  }

  private async afterDelivery(packageId: string) {
    await this.money.settle(packageId);
    const sh = await this.db.one<{ id: string }>(
      `select sh.id from public.shipments sh join public.nx_hub_packages k on k.seller_order_id = sh.seller_order_id where k.id = $1 and sh.status = 'DELIVERED' order by sh.created_at limit 1`,
      [packageId],
    );
    if (sh) this.mail.fire(() => this.mail.shipmentDelivered(sh.id));
  }

  private async sendBack(c: PoolClient, k: any, actor: { role: 'SYSTEM' | 'ADMIN'; userId?: string }, note: string | null = null) {
    await this.db.exec(
      `update public.nx_hub_packages set status = 'TO_RETURN', pickup_code = null, locked_at = null, return_code = $2, return_attempts = 0, resolution_note = coalesce($3, resolution_note), updated_at = now() where id = $1`,
      [k.id, newDeliveryCode(), note],
      c,
    );
    await this.delivery.event({ packageId: k.id, actorId: actor.userId, role: actor.role, action: 'EXPIRE', details: note ? { note } : null }, c);
    await this.orders.hubProgress(c, k.seller_order_id, 'EXCEPTION', actor.role === 'SYSTEM' ? 'El paquete no se retiró a tiempo y vuelve a la tienda.' : 'El paquete vuelve a la tienda.', (k.hub_snapshot as HubSnapshot).city, { staffUserId: actor.userId });
  }

  private async finishReturn(c: PoolClient, k: any, actor: { hubUserId?: string; staffUserId?: string }, note: string | null = null) {
    await this.db.exec(
      `update public.nx_hub_packages set status = 'RETURNED', return_code = null, locked_at = null, closed_at = now(), resolution_note = coalesce($2, resolution_note), updated_at = now() where id = $1`,
      [k.id, note],
      c,
    );
    await this.delivery.event({ packageId: k.id, actorId: actor.hubUserId ?? actor.staffUserId, role: actor.staffUserId ? 'ADMIN' : 'HUB', action: 'RETURN', details: note ? { note } : null }, c);
    await this.orders.hubProgress(c, k.seller_order_id, 'RETURNED', 'La tienda recogió el paquete en el Hub.', (k.hub_snapshot as HubSnapshot).city, actor);
  }

  // ------------------------------------------------------------------ Hub data
  /** The person in charge keeps the phone, hours, directions and capacity up to date. The address changes only with the team. */
  async updateOwnHub(user: RequestUser, input: { phone: string; reference?: string; hours: HoursRange[]; capacityPackages: number }) {
    const h = await this.ownHub(user);
    const { hours, phone } = await this.hubs.placeData({ ...input, countryCode: h.country_code, city: h.city, region: h.region });
    const next = { phone, reference: input.reference?.trim() || null, capacityPackages: input.capacityPackages, hours };
    await this.db.tx(async (c) => {
      const n = await this.db.exec(
        `update public.nx_hubs set phone = $2, reference = $3, hours = $4::jsonb, capacity_packages = $5, updated_at = now() where id = $1 and status in ('ACTIVE','SUSPENDED')`,
        [h.id, next.phone, next.reference, JSON.stringify(hours), next.capacityPackages],
        c,
      );
      if (!n) throw notFound('Hub');
      await this.hubs.event({
        applicationId: h.application_id, hubId: h.id, actorId: user.id, action: 'EDIT',
        details: { by: 'HUB', from: { phone: h.phone, reference: h.reference, capacityPackages: h.capacity_packages, hours: h.hours }, to: next },
      }, c);
    });
    return this.panel(user);
  }

  // ------------------------------------------------------------------ administrators
  async list(filter: string) {
    await this.delivery.requireReady();
    const s = await this.delivery.config();
    const money = await this.delivery.moneyReady();
    const f = (HUB_PACKAGE_FILTERS as readonly string[]).includes(filter) ? (filter as HubPackageFilter) : 'ATTENTION';
    const where = {
      ATTENTION: HUB_ATTENTION('k', '$1', money),
      COMING: `k.status in ('CREATED','SENT') and $1::int is not null`,
      STORED: `k.status in ('AT_HUB','TO_RETURN') and $1::int is not null`,
      DONE: `k.status in ('DELIVERED','RETURNED','CANCELLED','LOST') and $1::int is not null`,
    }[f];
    const [rows, counts] = await Promise.all([
      this.db.many(`${this.packageSql(money)} where ${where} order by ${f === 'DONE' ? 'k.closed_at desc nulls last' : 'coalesce(k.pickup_deadline, k.sent_at, k.created_at)'} limit 300`, [s.transitDays]),
      this.db.one(
        `select count(*) filter (where ${HUB_ATTENTION('k', '$1', money)})::int as "ATTENTION", count(*) filter (where k.status in ('CREATED','SENT'))::int as "COMING",
                count(*) filter (where k.status in ('AT_HUB','TO_RETURN'))::int as "STORED" from public.nx_hub_packages k`,
        [s.transitDays],
      ),
    ]);
    return { filter: f, counts, packages: rows.map((k: any) => this.adminItem(k, s)) };
  }

  /** With whether a package that ended without delivery still has to be refunded. */
  private packageSql(money: boolean) {
    return money ? PACKAGE.replace('select k.*,', `select k.*, ${HUB_UNREFUNDED('k')} as to_refund,`) : PACKAGE;
  }

  private adminItem(k: any, s: HubDeliverySettings) {
    const slow = k.status === 'SENT' && Date.now() - new Date(k.sent_at).getTime() > s.transitDays * 86_400_000;
    return {
      ...this.hubItem(k), recipient: k.recipient as string, orderId: k.order_id as string, declaredSize: k.size as HubSize, hub: { id: k.hub_id as string, number: hubRef(k.hub_number), name: k.hub_name as string, countryCode: (k.hub_snapshot as HubSnapshot).countryCode },
      value: k.declared_value as string, fee: k.fee as string, currency: k.currency_code as string, createdAt: k.created_at, note: (k.resolution_note ?? null) as string | null,
      reasons: [k.locked_at && 'LOCKED', k.status === 'AT_HUB' && k.condition === 'DAMAGED' && 'DAMAGED', k.status === 'TO_RETURN' && 'NOT_COLLECTED', slow && 'LATE', k.to_refund && 'TO_REFUND'].filter(Boolean) as string[],
    };
  }

  async detail(id: string) {
    await this.delivery.requireReady();
    const s = await this.delivery.config();
    const k = await this.db.one(`${this.packageSql(await this.delivery.moneyReady())} where k.id = $1`, [id]);
    if (!k) throw notFound('Paquete');
    const [files, events, money] = await Promise.all([
      this.db.many(`select f.id, f.kind, f.created_at as at from public.nx_hub_package_files f where f.package_id = $1 and ${LIVE_FILE('f')} order by f.created_at`, [id]),
      this.db.many(
        `select e.action, e.actor_role as role, e.created_at as at, e.details, case when e.actor_id is null then null else coalesce(nullif(p.display_name, ''), u.email::text) end as actor
           from public.nx_hub_package_events e left join public.users u on u.id = e.actor_id left join public.user_profiles p on p.user_id = u.id where e.package_id = $1 order by e.id desc limit 200`,
        [id],
      ),
      this.money.ofPackage(id),
    ]);
    return { ...this.adminItem(k, s), money, place: k.hub_snapshot as HubSnapshot, conditionNote: k.condition_note as string | null, attempts: k.pickup_attempts as number, storageDays: s.storageDays, files, events };
  }

  /** What only the team can do. Each step keeps who, when and why. */
  async act(admin: RequestUser, id: string, action: HubPackageAction, input: { note?: string; days?: number }) {
    await this.delivery.requireReady();
    const note = input.note?.trim() || null;
    if (action !== 'UNLOCK' && !note) throw badRequest('REASON_REQUIRED', 'Indica el motivo.');
    const s = await this.delivery.config();
    const days = input.days ?? s.storageDays;
    const from: Record<HubPackageAction, HubPackageStatus[]> = {
      UNLOCK: ['AT_HUB', 'TO_RETURN'], DELIVER: ['AT_HUB'], EXTEND: ['AT_HUB', 'TO_RETURN'], SEND_BACK: ['AT_HUB'], CONFIRM_RETURN: ['TO_RETURN'], LOST: ['SENT', 'AT_HUB', 'TO_RETURN'],
    };
    const before = await this.db.tx(async (c) => {
      const k = await this.lock(c, id);
      if (k.hub_user_id === admin.id || k.customer_id === admin.id) throw conflict('HUB_OWN_PACKAGE', 'Este paquete es tuyo o de tu Hub: debe resolverlo otro administrador.');
      if (!from[action].includes(k.status) || (action === 'UNLOCK' && !k.locked_at)) throw conflict('INVALID_TRANSITION', 'Acción no válida para el estado actual del paquete.');
      const staff = { staffUserId: admin.id };
      if (action === 'DELIVER') await this.finishDelivery(c, k, staff, note);
      else if (action === 'SEND_BACK') await this.sendBack(c, k, { role: 'ADMIN', userId: admin.id }, note);
      else if (action === 'CONFIRM_RETURN') await this.finishReturn(c, k, staff, note);
      else if (action === 'UNLOCK') {
        const which = k.status === 'AT_HUB' ? 'pickup' : 'return';
        await this.db.exec(`update public.nx_hub_packages set ${which}_code = $2, ${which}_attempts = 0, locked_at = null, updated_at = now() where id = $1`, [id, newDeliveryCode()], c);
        await this.delivery.event({ packageId: id, actorId: admin.id, role: 'ADMIN', action: 'UNLOCK', details: note ? { note } : null }, c);
      } else if (action === 'EXTEND') {
        // Back from «going to the store»: the buyer gets a new code.
        const again = k.status === 'TO_RETURN';
        await this.db.exec(
          `update public.nx_hub_packages set status = 'AT_HUB', return_code = null, pickup_code = case when $2 then $3 else pickup_code end, pickup_attempts = case when $2 then 0 else pickup_attempts end,
                  locked_at = case when $2 then null else locked_at end, pickup_deadline = ${DEADLINE('$4', '$5::text')}, reminded_at = null, resolution_note = $6, updated_at = now() where id = $1`,
          [id, again, newDeliveryCode(), days, this.timezone(k), note],
          c,
        );
        await this.delivery.event({ packageId: id, actorId: admin.id, role: 'ADMIN', action: 'EXTEND', details: { days, note } }, c);
        if (again) await this.orders.hubProgress(c, k.seller_order_id, 'OUT_FOR_DELIVERY', 'El paquete sigue en el Hub, listo para retirar.', (k.hub_snapshot as HubSnapshot).city, staff);
      } else {
        await this.db.exec(
          `update public.nx_hub_packages set status = 'LOST', pickup_code = null, return_code = null, locked_at = null, closed_at = now(), resolution_note = $2, updated_at = now() where id = $1`,
          [id, note],
          c,
        );
        await this.delivery.event({ packageId: id, actorId: admin.id, role: 'ADMIN', action: 'LOST', details: { note } }, c);
        await this.orders.hubProgress(c, k.seller_order_id, 'EXCEPTION', 'No encontramos el paquete. Nuestro equipo lo está resolviendo.', (k.hub_snapshot as HubSnapshot).city, staff);
      }
      return k;
    });
    await recordAudit(this.db, { actorId: admin.id, action: `HUBS.PACKAGE.${action}`, entityType: 'hub_package', entityId: id, meta: { note, days: action === 'EXTEND' ? days : undefined, from: before.status } });
    const once = String(Date.now());
    if (action === 'DELIVER') await this.afterDelivery(id);
    if (action === 'SEND_BACK') this.tellNotCollected(id, once);
    if (action === 'UNLOCK') this.mail.fire(() => (before.status === 'AT_HUB' ? this.mail.hubPackageBuyer(id, 'NEW_CODE', once) : this.mail.hubPackageSeller(id, 'EXPIRED', once)));
    if (action === 'EXTEND') this.mail.fire(() => this.mail.hubPackageBuyer(id, before.status === 'TO_RETURN' ? 'NEW_CODE' : 'REMINDER', once));
    if (action === 'LOST') {
      this.mail.fire(() => this.mail.hubPackageBuyer(id, 'LOST'));
      this.mail.fire(() => this.mail.hubPackageSeller(id, 'LOST'));
    }
    return this.detail(id);
  }

  // ------------------------------------------------------------------ job
  /** Every few minutes: packages of new orders, reminders and the ones whose time to be collected is over. */
  async tick() {
    if (!(await this.delivery.ready())) return 0;
    let n = await this.delivery.sync();
    const s = await this.delivery.config();
    if (s.reminderDays > 0) {
      // Not on the same day the box arrived: that e-mail already says until when.
      const due = await this.db.many<{ id: string }>(
        `update public.nx_hub_packages set reminded_at = now() where status = 'AT_HUB' and reminded_at is null and locked_at is null and pickup_deadline > now()
            and pickup_deadline < now() + make_interval(days => $1::int) and received_at < now() - interval '1 day' returning id`,
        [s.reminderDays],
      );
      for (const k of due) {
        await this.delivery.event({ packageId: k.id, role: 'SYSTEM', action: 'REMIND' });
        this.mail.fire(() => this.mail.hubPackageBuyer(k.id, 'REMINDER', new Date().toISOString().slice(0, 10)));
      }
      n += due.length;
    }
    // A locked one waits for the team: the buyer could not collect it.
    const late = await this.db.many<{ id: string }>(`select id from public.nx_hub_packages where status = 'AT_HUB' and locked_at is null and pickup_deadline < now() order by pickup_deadline limit 100`);
    for (const { id } of late) {
      try {
        const done = await this.db.tx(async (c) => {
          const k = await this.lock(c, id);
          if (k.status !== 'AT_HUB' || k.locked_at || new Date(k.pickup_deadline) > new Date()) return null;
          await this.sendBack(c, k, { role: 'SYSTEM' });
          return k;
        });
        if (!done) continue;
        n++;
        this.tellNotCollected(id, new Date().toISOString().slice(0, 10), Number(done.fee) > 0 && done.condition !== 'DAMAGED' && done.fee_terms?.keepIfNotCollected === true);
      } catch (e: any) {
        this.logger.warn(`send back ${id}: ${e?.message}`);
      }
    }
    return n;
  }

  /** Daily: photos of packages that ended some days ago. What Storage does not confirm is retried the next day. */
  async purgePhotos() {
    if (!(await this.delivery.ready())) return 0;
    const s = await this.delivery.config();
    await this.db.exec(
      `update public.nx_hub_package_files f set purge_after = k.closed_at + make_interval(days => $1::int) from public.nx_hub_packages k
        where k.id = f.package_id and f.deleted_at is null and f.purge_after is null and k.closed_at is not null and k.status <> all($2::text[])`,
      [s.photoDays, HUB_PACKAGE_OPEN],
    );
    const due = await this.db.many<{ id: string; package_id: string; storage_key: string }>(
      `select id, package_id, storage_key from public.nx_hub_package_files where deleted_at is null and purge_after <= now() order by purge_after limit 500`,
    );
    let n = 0;
    for (const f of due) {
      if (!(await this.storage.purgePrivateObject(config.hubBucket, f.storage_key).catch(() => false))) {
        this.logger.warn(`package photo ${f.id}: deletion not confirmed`);
        continue;
      }
      if (await this.db.exec(`update public.nx_hub_package_files set deleted_at = now() where id = $1 and deleted_at is null`, [f.id])) {
        n++;
        await this.delivery.event({ packageId: f.package_id, role: 'SYSTEM', action: 'PURGE_FILE', details: { fileId: f.id } });
      }
    }
    return n;
  }

  // ------------------------------------------------------------------ notices
  private tellNotCollected(id: string, occurrence: string, feeKept = false) {
    this.mail.fire(() => this.mail.hubPackageBuyer(id, 'EXPIRED', occurrence, feeKept));
    this.mail.fire(() => this.mail.hubPackageSeller(id, 'EXPIRED', occurrence));
  }

  /** The store sees that its box arrived. */
  private async tellArrived(id: string) {
    const k = await this.db.one(`${PACKAGE} where k.id = $1`, [id]);
    const owner = k && (await this.db.one<{ owner_user_id: string }>(`select owner_user_id from public.sellers where id = $1`, [k.seller_id]));
    if (!owner) return;
    const ref = orderRef(k.public_number);
    await this.hubs.tell(owner.owner_user_id, {
      category: 'ORDERS', eventType: 'HUB_PACKAGE_ARRIVED', title: 'El Hub recibió tu paquete', body: `${ref} · ${k.hub_name}`,
      localized: {
        en: { title: 'The Hub received your package', body: `${ref} · ${k.hub_name}` },
        fr: { title: 'Le Hub a reçu votre colis', body: `${ref} · ${k.hub_name}` },
        ht: { title: 'Hub la resevwa pakè ou a', body: `${ref} · ${k.hub_name}` },
        pt: { title: 'O Hub recebeu seu pacote', body: `${ref} · ${k.hub_name}` },
      },
      url: `/vendedor/pedidos/${k.order_id}`, entityType: 'ORDER', entityId: k.order_id, dedupeKey: `hub-package:${id}:arrived`,
    });
    if (k.condition === 'DAMAGED') await this.tellTeam(k, 'DAMAGED');
  }

  private async tellLocked(id: string, which: 'pickup' | 'return') {
    const k = await this.db.one(`${PACKAGE} where k.id = $1`, [id]);
    if (!k) return;
    await this.tellTeam(k, 'LOCKED');
    if (which === 'pickup') await this.mail.hubPackageBuyer(id, 'LOCKED', String(new Date(k.locked_at ?? Date.now()).getTime()));
  }

  private tellTeam(k: any, what: 'LOCKED' | 'DAMAGED') {
    const body = `${boxCodeText(k.box_code)} · ${k.hub_name} · ${orderRef(k.public_number)}`;
    const title = what === 'LOCKED'
      ? { es: 'Paquete bloqueado en un Hub', en: 'Package locked at a Hub', fr: 'Colis bloqué dans un Hub', ht: 'Pakè bloke nan yon Hub', pt: 'Pacote bloqueado em um Hub' }
      : { es: 'Un paquete llegó dañado a un Hub', en: 'A package arrived damaged at a Hub', fr: 'Un colis est arrivé endommagé dans un Hub', ht: 'Yon pakè rive domaje nan yon Hub', pt: 'Um pacote chegou danificado a um Hub' };
    return this.hubs.tellAdmins({
      eventType: `HUB_PACKAGE_${what}`, title: title.es, body,
      localized: { en: { title: title.en, body }, fr: { title: title.fr, body }, ht: { title: title.ht, body }, pt: { title: title.pt, body } },
      url: `${config.webUrl}/admin/hubs/paquetes/${k.id}`, entityType: 'HUB_PACKAGE', entityId: k.id, dedupeKey: `hub-package:${k.id}:${what}:${new Date(k.locked_at ?? k.received_at).getTime()}`,
    });
  }
}

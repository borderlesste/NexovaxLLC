import { Injectable } from '@nestjs/common';
import { RequestUser } from '../auth/auth';
import { recordAudit } from '../common/audit';
import { badRequest, conflict, forbidden, notFound } from '../common/errors';
import { config } from '../config';
import { DbService, Queryable } from '../db/db.service';
import { MailService } from '../mail/mail.service';
import { SettingsService } from '../settings/settings.service';
import { SupabaseAdminService } from '../storage/supabase-admin.service';
import {
  HUB_CHANGE_REASONS, HUB_CHECKS, HUB_COUNTRIES, HUB_PROGRAM_LIMITS, HUB_REJECT_REASONS, HubCheck, HubReason, IDENTITY_KINDS,
} from './hub-program';
import { DEFAULT_HUB_DELIVERY, HUB_DELIVERY_LIMITS } from './hub-delivery';
import { DEFAULT_HUB_MONEY, HUB_MONEY_LIMITS, hubLaunchReady } from './hub-money';
import type { HoursRange } from '../messaging/seller-replies.service';
import { HubDeliveryService } from './hub-delivery.service';
import { applicationView, HubsService, hubView, isDuplicate } from './hubs.service';

export type HubDecision = 'APPROVE' | 'CHANGES' | 'REJECT';
export type HubStatusAction = 'SUSPEND' | 'REACTIVATE' | 'CLOSE';
export interface HubDecisionInput {
  decision: HubDecision;
  /** The submission the administrator was looking at: a newer one must be read first. */
  submission: number;
  reason?: HubReason;
  note?: string;
  maxPackageValue?: number;
  maxHeldValue?: number;
}

export interface HubDataInput {
  name: string;
  contactName: string;
  phone: string;
  region?: string;
  city: string;
  sector: string;
  addressLine: string;
  reference?: string;
  hours: HoursRange[];
  capacityPackages: number;
}

const APPLICATION_STATUSES = ['PENDING', 'CHANGES_REQUESTED', 'APPROVED', 'REJECTED', 'CANCELLED'];
const HUB_STATUSES = ['ACTIVE', 'SUSPENDED', 'CLOSED'];
const PERSON = (alias: string, on: string) => `left join public.users ${alias} on ${alias}.id = ${on} left join public.user_profiles ${alias}p on ${alias}p.user_id = ${alias}.id`;
const NAME = (alias: string) => `coalesce(nullif(${alias}p.display_name, ''), nullif(trim(concat_ws(' ', ${alias}p.first_name, ${alias}p.last_name)), ''), ${alias}.email::text)`;

/**
 * Admin → Hubs (administrators only): review of the applications, approval with limits and the state of each Hub.
 * Every file opened, decision, limit and status change stays in nx_hub_events; decisions also go to the audit trail.
 */
@Injectable()
export class HubsAdminService {
  constructor(
    private readonly db: DbService,
    private readonly hubs: HubsService,
    private readonly storage: SupabaseAdminService,
    private readonly settings: SettingsService,
    private readonly mail: MailService,
    private readonly delivery?: HubDeliveryService,
  ) {}

  /** Program rules and queue sizes. `ready: false` = the migration has not run yet. */
  async overview() {
    const [program, currency, ready] = await Promise.all([this.settings.get('hubs.program'), this.settings.currency(), this.hubs.ready()]);
    const deliveryReady = (await this.delivery?.ready()) ?? false;
    const moneyReady = (await this.delivery?.moneyReady()) ?? false;
    const money = (await this.settings.get('hubs.money')) ?? DEFAULT_HUB_MONEY;
    const delivery = {
      ready: deliveryReady, payoutsReady: moneyReady && hubLaunchReady(money), limits: HUB_DELIVERY_LIMITS, attention: deliveryReady ? await this.delivery!.attentionCount() : 0,
      settings: (await this.settings.get('hubs.delivery')) ?? DEFAULT_HUB_DELIVERY,
      money: { ready: moneyReady, limits: HUB_MONEY_LIMITS, settings: money },
    };
    const base = { ready, currency, delivery, program, countries: HUB_COUNTRIES, limits: HUB_PROGRAM_LIMITS, identityRetentionDays: await this.hubs.retentionDays() };
    if (!ready) return { ...base, counts: { pending: 0, changes: 0, active: 0, suspended: 0 } };
    const [a, h] = await Promise.all([
      this.db.one(`select count(*) filter (where status = 'PENDING')::int as pending, count(*) filter (where status = 'CHANGES_REQUESTED')::int as changes from public.nx_hub_applications`),
      this.db.one(`select count(*) filter (where status = 'ACTIVE')::int as active, count(*) filter (where status = 'SUSPENDED')::int as suspended from public.nx_hubs`),
    ]);
    return { ...base, counts: { ...a, ...h } };
  }

  async applications(status = 'PENDING') {
    await this.hubs.requireReady();
    const st = APPLICATION_STATUSES.includes(status) ? status : 'PENDING';
    const rows = await this.db.many(
      `select a.*, ${NAME('u')} as applicant, u.email::text as email, ${NAME('r')} as reviewer,
              (select count(*)::int from public.nx_hub_files f where f.application_id = a.id and f.deleted_at is null) as files
         from public.nx_hub_applications a ${PERSON('u', 'a.user_id')} ${PERSON('r', 'a.reviewed_by')}
        where a.status = $1 order by case when a.status = 'PENDING' then a.submitted_at end asc, coalesce(a.reviewed_at, a.updated_at) desc limit 200`,
      [st],
    );
    return rows.map((r: any) => ({ ...applicationView(r), applicant: r.applicant, email: r.email, reviewer: r.reviewed_by ? r.reviewer : null, files: r.files }));
  }

  async list(status = 'ACTIVE') {
    await this.hubs.requireReady();
    const st = HUB_STATUSES.includes(status) ? status : 'ACTIVE';
    const rows = await this.db.many(
      `select h.*, ${NAME('u')} as owner, u.email::text as email from public.nx_hubs h ${PERSON('u', 'h.user_id')} where h.status = $1 order by h.country_code, h.city, h.public_number limit 500`,
      [st],
    );
    return rows.map((h: any) => ({ ...hubView(h), applicationId: h.application_id, owner: h.owner, email: h.email }));
  }

  async application(id: string) {
    await this.hubs.requireReady();
    const a = await this.db.one(
      `select a.*, ${NAME('u')} as applicant, u.email::text as email, u.status as user_status, u.created_at as user_since, u.email_verified_at, ${NAME('r')} as reviewer
         from public.nx_hub_applications a ${PERSON('u', 'a.user_id')} ${PERSON('r', 'a.reviewed_by')} where a.id = $1`,
      [id],
    );
    if (!a) throw notFound('Solicitud');
    const [files, declarations, events, hub, signals, program] = await Promise.all([
      this.db.many(
        `select id, kind, original_filename as name, mime_type as mime, size_bytes as size, purge_after as "purgeAfter", deleted_at as "deletedAt"
           from public.nx_hub_files where application_id = $1 order by array_position(array['EXTERIOR','INTERIOR','ID_DOCUMENT','CONTACT_PHOTO'], kind), sort_order`,
        [id],
      ),
      this.db.many(
        `select submission, locale, declaration_text as text, text_sha256 as hash, accepted_at as "acceptedAt", ip, user_agent as "userAgent"
           from public.nx_hub_declarations where application_id = $1 order by submission desc`,
        [id],
      ),
      this.db.many(
        `select e.action, e.created_at as at, e.details, case when e.actor_id is null then null else ${NAME('u')} end as actor
           from public.nx_hub_events e ${PERSON('u', 'e.actor_id')} where e.application_id = $1 order by e.created_at desc, e.id desc limit 200`,
        [id],
      ),
      this.db.one(`select * from public.nx_hubs where application_id = $1`, [id]),
      this.signals(a),
      this.settings.get('hubs.program'),
    ]);
    const identityAsked = files.some((f: any) => IDENTITY_KINDS.includes(f.kind));
    return {
      ...applicationView(a),
      checks: Object.fromEntries(HUB_CHECKS.map((k) => [k, a.checks?.[k] === true])),
      requiredChecks: HUB_CHECKS.filter((k) => k !== 'IDENTITY' || identityAsked),
      internalNote: a.internal_note, reviewer: a.reviewed_by ? a.reviewer : null,
      applicant: { id: a.user_id, name: a.applicant, email: a.email, status: a.user_status, since: a.user_since, emailVerified: !!a.email_verified_at },
      files: files.filter((f: any) => !f.deletedAt),
      filesDeleted: files.filter((f: any) => f.deletedAt).length,
      declarations, events, signals,
      hub: hub ? { ...hubView(hub), load: (await this.delivery?.load(hub.id)) ?? { packages: 0, value: 0 } } : null,
      proposedLimits: { maxPackageValue: program.maxPackageValue, maxHeldValue: program.maxHeldValue },
      currency: await this.settings.currency(),
    };
  }

  /** Facts that help the investigation: the person's other applications and store, and data repeated in other accounts. */
  private async signals(a: any) {
    const others = `select x.id, x.point_name, x.status, x.city, x.country_code from public.nx_hub_applications x where x.id <> $1 and x.user_id <> $2`;
    const pick = (rows: any[]) => rows.map((x) => ({ id: x.id, pointName: x.point_name, status: x.status, city: x.city, countryCode: x.country_code }));
    const [previous, samePhone, sameIp, samePhoto, stores] = await Promise.all([
      this.db.many(
        `select id, point_name, status, city, country_code from public.nx_hub_applications where user_id = $2 and id <> $1 and status in ('APPROVED','REJECTED') order by created_at desc limit 10`,
        [a.id, a.user_id],
      ),
      this.db.many(`${others} and x.phone = $3 order by x.created_at desc limit 10`, [a.id, a.user_id, a.phone]),
      this.db.many(
        `${others} and exists (select 1 from public.nx_hub_declarations d1 join public.nx_hub_declarations d2 on d2.ip = d1.ip where d1.application_id = $1 and d2.application_id = x.id)
          order by x.created_at desc limit 10`,
        [a.id, a.user_id],
      ),
      this.db.many(
        `${others} and exists (select 1 from public.nx_hub_files f1 join public.nx_hub_files f2 on f2.sha256 = f1.sha256 where f1.application_id = $1 and f2.application_id = x.id)
          order by x.created_at desc limit 10`,
        [a.id, a.user_id],
      ),
      this.db.many(
        `select s.id, s.slug, s.status, s.identity_verified_at is not null as "identityVerified", coalesce(sp.display_name, s.slug) as store
           from public.sellers s left join public.seller_store_profiles sp on sp.seller_id = s.id where s.owner_user_id = $1`,
        [a.user_id],
      ),
    ]);
    return { previous: pick(previous), samePhone: pick(samePhone), sameIp: pick(sameIp), samePhoto: pick(samePhoto), stores };
  }

  async file(admin: RequestUser, applicationId: string, fileId: string) {
    await this.hubs.requireReady();
    const f = await this.db.one(
      `select storage_key, mime_type, original_filename from public.nx_hub_files where id = $1 and application_id = $2 and deleted_at is null`,
      [fileId, applicationId],
    );
    if (!f) throw notFound('Archivo');
    await this.hubs.event({ applicationId, fileId, actorId: admin.id, action: 'VIEW_FILE' });
    return { buffer: await this.storage.download(config.hubBucket, f.storage_key), mime: f.mime_type as string, name: f.original_filename as string };
  }

  private async lockPending(admin: RequestUser, id: string, submission: number, c: Queryable) {
    const a = await this.db.one(`select * from public.nx_hub_applications where id = $1 for update`, [id], c);
    if (!a) throw notFound('Solicitud');
    if (a.user_id === admin.id) throw forbidden('No puedes revisar tu propia solicitud.');
    if (a.status !== 'PENDING') throw conflict('HUB_APPLICATION_DECIDED', 'Esta solicitud ya no está en revisión.');
    if (a.submissions !== submission) throw conflict('HUB_APPLICATION_CHANGED', 'La solicitud cambió mientras la revisabas. Recarga la página.');
    return a;
  }

  /** The investigation can take days: what was already confirmed is saved without deciding. */
  async saveReview(admin: RequestUser, id: string, input: { submission: number; checks: HubCheck[]; internalNote?: string }) {
    await this.hubs.requireReady();
    await this.db.tx(async (c) => {
      const a = await this.lockPending(admin, id, input.submission, c);
      const checks = Object.fromEntries(HUB_CHECKS.filter((k) => input.checks.includes(k)).map((k) => [k, true]));
      const before = HUB_CHECKS.filter((k) => a.checks?.[k] === true).join();
      await this.db.exec(`update public.nx_hub_applications set checks = $2::jsonb, internal_note = $3, updated_at = now() where id = $1`, [id, JSON.stringify(checks), input.internalNote?.trim() || null], c);
      if (before !== Object.keys(checks).join()) await this.hubs.event({ applicationId: id, actorId: admin.id, action: 'CHECKS', details: { checks: Object.keys(checks) } }, c);
    });
    return this.application(id);
  }

  private limits(input: { maxPackageValue?: number; maxHeldValue?: number }) {
    const pkg = Math.round(Number(input.maxPackageValue) * 100) / 100;
    const held = Math.round(Number(input.maxHeldValue) * 100) / 100;
    const [pMin, pMax] = HUB_PROGRAM_LIMITS.maxPackageValue;
    const hMax = HUB_PROGRAM_LIMITS.maxHeldValue[1];
    if (!Number.isFinite(pkg) || pkg < pMin || pkg > pMax) throw badRequest('HUB_LIMITS_INVALID', `El valor máximo por paquete debe estar entre ${pMin} y ${pMax}.`);
    if (!Number.isFinite(held) || held < pkg || held > hMax) throw badRequest('HUB_LIMITS_INVALID', `El valor máximo guardado a la vez debe estar entre el máximo por paquete y ${hMax}.`);
    return { pkg, held };
  }

  async decide(admin: RequestUser, id: string, input: HubDecisionInput) {
    await this.hubs.requireReady();
    const { decision } = input;
    const note = input.note?.trim() || null;
    const reasons: readonly string[] = decision === 'CHANGES' ? HUB_CHANGE_REASONS : HUB_REJECT_REASONS;
    if (decision !== 'APPROVE' && (!input.reason || !reasons.includes(input.reason))) throw badRequest('REASON_REQUIRED', 'Indica el motivo.');
    // A correction always says what to correct.
    if (!note && (decision === 'CHANGES' || (decision === 'REJECT' && input.reason === 'OTHER'))) throw badRequest('REASON_REQUIRED', 'Explica el motivo a la persona.');
    const limits = decision === 'APPROVE' ? this.limits(input) : null;
    const [days, currency] = await Promise.all([this.hubs.retentionDays(), this.settings.currency()]);
    const hubId = await this.db.tx(async (c) => {
      const a = await this.lockPending(admin, id, input.submission, c);
      const status = decision === 'APPROVE' ? 'APPROVED' : decision === 'CHANGES' ? 'CHANGES_REQUESTED' : 'REJECTED';
      let hub: { id: string } | null | undefined = null;
      if (limits) {
        const identity = await this.db.one(`select 1 from public.nx_hub_files where application_id = $1 and kind = any($2::text[]) limit 1`, [id, IDENTITY_KINDS], c);
        if (HUB_CHECKS.some((k) => (k !== 'IDENTITY' || identity) && a.checks?.[k] !== true)) throw conflict('HUB_CHECKS_MISSING', 'Completa y guarda las comprobaciones antes de aprobar.');
        const u = await this.db.one(`select status from public.users where id = $1`, [a.user_id], c);
        if (u?.status !== 'ACTIVE') throw conflict('HUB_ACCOUNT_NOT_ACTIVE', 'La cuenta de esta persona no está activa.');
        hub = await this.db.one<{ id: string }>(
          `insert into public.nx_hubs (application_id, user_id, country_code, name, contact_name, phone, region, city, sector, address_line, reference, hours, capacity_packages,
                                       currency_code, max_package_value, max_held_value, approved_by)
           select id, user_id, country_code, point_name, contact_name, phone, region, city, sector, address_line, reference, hours, capacity_packages, $2, $3, $4, $5
             from public.nx_hub_applications where id = $1 returning id`,
          [id, currency, limits.pkg.toFixed(2), limits.held.toFixed(2), admin.id],
          c,
        );
      }
      await this.db.exec(
        `update public.nx_hub_applications set status = $2, decision_reason = $3, decision_note = $4, reviewed_by = $5, reviewed_at = now(), updated_at = now() where id = $1`,
        [id, status, decision === 'APPROVE' ? null : input.reason, note, admin.id],
        c,
      );
      // ID and photo of the person: gone N days after the decision. A rejected application keeps no photo at all.
      await this.db.exec(
        `update public.nx_hub_files set purge_after = now() + make_interval(days => $2::int) where application_id = $1 and deleted_at is null and ($3 or kind = any($4::text[]))`,
        [id, days, decision === 'REJECT', IDENTITY_KINDS],
        c,
      );
      await this.hubs.event({
        applicationId: id, hubId: hub?.id, actorId: admin.id, action: decision === 'APPROVE' ? 'APPROVE' : decision === 'CHANGES' ? 'REQUEST_CHANGES' : 'REJECT',
        details: limits ? { maxPackageValue: limits.pkg, maxHeldValue: limits.held } : { reason: input.reason, note },
      }, c);
      return hub?.id ?? null;
    }).catch((e: any) => {
      if (isDuplicate(e)) throw conflict('HUB_ALREADY_APPROVED_ADMIN', 'Esta persona ya tiene un Hub sin cerrar.');
      throw e;
    });
    await recordAudit(this.db, { actorId: admin.id, action: `HUBS.APPLICATION.${decision}`, entityType: 'hub_application', entityId: id, meta: { hubId, reason: input.reason ?? null, limits } });
    this.mail.fire(() => this.mail.hubApplicationEvent(id, decision === 'APPROVE' ? 'APPROVED' : decision === 'CHANGES' ? 'CHANGES' : 'REJECTED'));
    return this.application(id);
  }

  private async lockHub(admin: RequestUser, hubId: string, c: Queryable) {
    const h = await this.db.one(`select * from public.nx_hubs where id = $1 for update`, [hubId], c);
    if (!h) throw notFound('Hub');
    if (h.user_id === admin.id) throw forbidden('No puedes administrar tu propio Hub.');
    return h;
  }

  async updateLimits(admin: RequestUser, hubId: string, input: { maxPackageValue: number; maxHeldValue: number }) {
    await this.hubs.requireReady();
    const l = this.limits(input);
    const applicationId = await this.db.tx(async (c) => {
      const h = await this.lockHub(admin, hubId, c);
      if (h.status === 'CLOSED') throw conflict('HUB_CLOSED', 'Este Hub está cerrado.');
      await this.db.exec(`update public.nx_hubs set max_package_value = $2, max_held_value = $3, updated_at = now() where id = $1`, [hubId, l.pkg.toFixed(2), l.held.toFixed(2)], c);
      await this.hubs.event({
        applicationId: h.application_id, hubId, actorId: admin.id, action: 'LIMITS',
        details: { from: { maxPackageValue: Number(h.max_package_value), maxHeldValue: Number(h.max_held_value) }, maxPackageValue: l.pkg, maxHeldValue: l.held },
      }, c);
      return h.application_id as string;
    });
    await recordAudit(this.db, { actorId: admin.id, action: 'HUBS.HUB.LIMITS', entityType: 'hub', entityId: hubId, meta: l });
    return this.application(applicationId);
  }

  /**
   * Data of an approved Hub. Its address can't change while it has packages: the orders already say where to collect.
   * Every change keeps the previous value in the history.
   */
  async updateData(admin: RequestUser, hubId: string, input: HubDataInput) {
    await this.hubs.requireReady();
    const now = await this.db.one(`select country_code from public.nx_hubs where id = $1`, [hubId]);
    if (!now) throw notFound('Hub');
    const place = await this.hubs.placeData({ ...input, countryCode: now.country_code });
    const text = (v?: string | null) => v?.trim() || null;
    const next = {
      name: input.name.trim(), contactName: input.contactName.trim(), phone: place.phone, region: place.region ?? null, city: place.city, sector: input.sector.trim(),
      addressLine: input.addressLine.trim(), reference: text(input.reference), hours: place.hours, capacityPackages: input.capacityPackages,
    };
    const r = await this.db.tx(async (c) => {
      const h = await this.lockHub(admin, hubId, c);
      if (h.status === 'CLOSED') throw conflict('HUB_CLOSED', 'Este Hub está cerrado.');
      const before: Record<string, unknown> = {
        name: h.name, contactName: h.contact_name, phone: h.phone, region: h.region, city: h.city, sector: h.sector, addressLine: h.address_line, reference: h.reference, hours: h.hours,
        capacityPackages: h.capacity_packages,
      };
      const changed = (Object.keys(next) as (keyof typeof next)[]).filter((k) => JSON.stringify(next[k] ?? null) !== JSON.stringify(before[k] ?? null));
      if (!changed.length) return { applicationId: h.application_id as string, changed };
      if (changed.some((k) => ['region', 'city', 'sector', 'addressLine'].includes(k)) && (await this.delivery?.load(hubId, c))?.packages)
        throw conflict('HUB_HAS_PACKAGES', 'Este Hub tiene paquetes pendientes: no se puede cerrar ni cambiar su dirección hasta terminarlos.');
      await this.db.exec(
        `update public.nx_hubs set name = $2, contact_name = $3, phone = $4, region = $5, city = $6, sector = $7, address_line = $8, reference = $9, hours = $10::jsonb, capacity_packages = $11, updated_at = now() where id = $1`,
        [hubId, next.name, next.contactName, next.phone, next.region, next.city, next.sector, next.addressLine, next.reference, JSON.stringify(next.hours), next.capacityPackages],
        c,
      );
      const pick = (o: Record<string, unknown>) => Object.fromEntries(changed.map((k) => [k, o[k] ?? null]));
      await this.hubs.event({ applicationId: h.application_id, hubId, actorId: admin.id, action: 'EDIT', details: { by: 'ADMIN', from: pick(before), to: pick(next) } }, c);
      return { applicationId: h.application_id as string, changed };
    });
    if (r.changed.length) await recordAudit(this.db, { actorId: admin.id, action: 'HUBS.HUB.EDIT', entityType: 'hub', entityId: hubId, meta: { fields: r.changed } });
    return this.application(r.applicationId);
  }

  async setStatus(admin: RequestUser, hubId: string, action: HubStatusAction, reason?: string) {
    await this.hubs.requireReady();
    const why = reason?.trim() || null;
    if (action !== 'REACTIVATE' && !why) throw badRequest('REASON_REQUIRED', 'Indica el motivo.');
    const from = { SUSPEND: ['ACTIVE'], REACTIVATE: ['SUSPENDED'], CLOSE: ['ACTIVE', 'SUSPENDED'] }[action];
    const to = { SUSPEND: 'SUSPENDED', REACTIVATE: 'ACTIVE', CLOSE: 'CLOSED' }[action];
    const days = await this.hubs.retentionDays();
    const applicationId = await this.db.tx(async (c) => {
      const h = await this.lockHub(admin, hubId, c);
      if (!from.includes(h.status)) throw conflict('INVALID_TRANSITION', 'Acción no válida para el estado actual del Hub.');
      if (action === 'CLOSE' && (await this.delivery?.load(hubId, c))?.packages)
        throw conflict('HUB_HAS_PACKAGES', 'Este Hub tiene paquetes pendientes: no se puede cerrar ni cambiar su dirección hasta terminarlos.');
      await this.db.exec(`update public.nx_hubs set status = $2, status_reason = $3, status_changed_at = now(), updated_at = now() where id = $1`, [hubId, to, why], c);
      if (action === 'CLOSE')
        await this.db.exec(`update public.nx_hub_files set purge_after = now() + make_interval(days => $2::int) where application_id = $1 and deleted_at is null and purge_after is null`, [h.application_id, days], c);
      await this.hubs.event({ applicationId: h.application_id, hubId, actorId: admin.id, action, details: why ? { note: why } : null }, c);
      return h.application_id as string;
    });
    await recordAudit(this.db, { actorId: admin.id, action: `HUBS.HUB.${action}`, entityType: 'hub', entityId: hubId, meta: { reason: why } });
    this.mail.fire(() => this.mail.hubStatusChanged(hubId, to as 'ACTIVE' | 'SUSPENDED' | 'CLOSED'));
    return this.application(applicationId);
  }
}

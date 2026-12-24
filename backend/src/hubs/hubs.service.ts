import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { RequestUser } from '../auth/auth';
import { AppError, badRequest, conflict, notFound } from '../common/errors';
import { clean, countryGeo, normalizeAddress } from '../common/geo';
import { DEFAULT_SECURITY_CONTROLS } from '../common/security-controls';
import { config } from '../config';
import { DbService, Queryable } from '../db/db.service';
import { MailService } from '../mail/mail.service';
import { HoursRange, normalizeHours } from '../messaging/seller-replies.service';
import { NoticeInput, NotificationsService } from '../notifications/notifications.service';
import { SettingsService } from '../settings/settings.service';
import { SupabaseAdminService } from '../storage/supabase-admin.service';
import {
  declarationByHash, declarationFor, HUB_FILE_COUNTS, HUB_FILE_KINDS, HUB_TABLES, HubCountry, HubFileKind, hubRef, IDENTITY_KINDS,
} from './hub-program';

type UploadFile = { originalname?: string; mimetype: string; size: number; buffer: Buffer };

export interface HubApplicationInput {
  countryCode: string;
  pointName: string;
  contactName: string;
  phone: string;
  region?: string;
  city: string;
  sector: string;
  addressLine: string;
  reference?: string;
  hours: HoursRange[];
  capacityPackages: number;
  files: string[];
  acceptDeclaration: boolean;
  declarationHash: string;
}

/** Photos uploaded for a form that was never sent are kept this long. */
const DRAFT_FILE_HOURS = 24;
/** Uploaded and not sent yet, per person: covers a full form plus several retakes. */
const MAX_DRAFT_FILES = 20;

/** Unique violation, raw or already translated by DbService. */
export const isDuplicate = (e: any) => e?.code === '23505' || e?.code === 'DUPLICATE';

/** What was declared, as both the applicant and the administrators see it. */
export const applicationView = (r: any) => ({
  id: r.id, status: r.status, countryCode: r.country_code, pointName: r.point_name, contactName: r.contact_name, phone: r.phone, region: r.region, city: r.city,
  sector: r.sector, addressLine: r.address_line, reference: r.reference, hours: r.hours as HoursRange[], capacityPackages: r.capacity_packages,
  submissions: r.submissions, submittedAt: r.submitted_at, createdAt: r.created_at, reviewedAt: r.reviewed_at,
  reason: (r.decision_reason ?? null) as string | null, note: (r.decision_note ?? null) as string | null,
});

export const hubView = (h: any) => ({
  id: h.id, number: hubRef(h.public_number), status: h.status, countryCode: h.country_code, name: h.name, contactName: h.contact_name, phone: h.phone, region: h.region,
  city: h.city, sector: h.sector, addressLine: h.address_line, reference: h.reference, hours: h.hours as HoursRange[], capacityPackages: h.capacity_packages,
  currency: h.currency_code, maxPackageValue: Number(h.max_package_value), maxHeldValue: Number(h.max_held_value), statusReason: h.status_reason,
  statusChangedAt: h.status_changed_at, approvedAt: h.approved_at,
});

/**
 * Pickup points («Hubs»), applicant side: anyone with an account applies from Mi cuenta → Hub with the point's
 * data, photos and a sworn declaration, answers the corrections the team asks for and sees how it ended.
 * Off until an administrator opens a country (Admin → Hubs → Ajustes); until migration 20261224030000 runs the
 * module answers «not available» and nothing else in the marketplace changes.
 */
@Injectable()
export class HubsService {
  private readonly logger = new Logger(HubsService.name);
  private readyAt = 0;
  private isReady = false;

  constructor(
    private readonly db: DbService,
    private readonly storage: SupabaseAdminService,
    private readonly settings: SettingsService,
    private readonly mail: MailService,
    private readonly notifications: NotificationsService,
  ) {}

  /** The migration has run (asked again every minute until it has). */
  async ready() {
    if (this.isReady || Date.now() - this.readyAt < 60_000) return this.isReady;
    this.readyAt = Date.now();
    try {
      const r = await this.db.one<{ n: number }>(`select count(*)::int as n from unnest($1::text[]) t where to_regclass('public.' || t) is not null`, [HUB_TABLES]);
      this.isReady = r?.n === HUB_TABLES.length;
    } catch (e: any) {
      this.logger.warn(`ready: ${e?.message}`);
    }
    return this.isReady;
  }

  async requireReady() {
    if (!(await this.ready())) throw new AppError('HUBS_UNAVAILABLE', 'Los Hubs aún no están disponibles. Inténtalo más tarde.', HttpStatus.SERVICE_UNAVAILABLE);
  }

  /** Applications waiting for the team (badge of the admin menu); 0 while the module is not installed. */
  async pendingCount() {
    if (!(await this.ready())) return 0;
    return (await this.db.one<{ n: number }>(`select count(*)::int as n from public.nx_hub_applications where status = 'PENDING'`))?.n ?? 0;
  }

  async retentionDays() {
    return (await this.settings.get('security.controls'))?.identityDocRetentionDays ?? DEFAULT_SECURITY_CONTROLS.identityDocRetentionDays;
  }

  event(e: { applicationId: string; hubId?: string | null; fileId?: string | null; actorId: string | null; action: string; details?: unknown }, c?: Queryable) {
    return this.db.exec(
      `insert into public.nx_hub_events (application_id, hub_id, file_id, actor_id, action, details) values ($1,$2,$3,$4,$5,$6::jsonb)`,
      [e.applicationId, e.hubId ?? null, e.fileId ?? null, e.actorId, e.action, e.details == null ? null : JSON.stringify(e.details)],
      c,
    );
  }

  // ------------------------------------------------------------------ applicant
  /** Everything Mi cuenta → Hub shows: whether applications are open, the declaration to accept, the last application and the Hub. */
  async mine(user: RequestUser, locale: string) {
    if (!(await this.ready())) return { available: false, open: false, countries: [] as HubCountry[], application: null, hub: null };
    const [program, days, app, hub] = await Promise.all([
      this.settings.get('hubs.program'),
      this.retentionDays(),
      this.db.one(`select * from public.nx_hub_applications where user_id = $1 order by (status in ('PENDING','CHANGES_REQUESTED')) desc, created_at desc limit 1`, [user.id]),
      this.db.one(`select * from public.nx_hubs where user_id = $1 order by (status <> 'CLOSED') desc, approved_at desc limit 1`, [user.id]),
    ]);
    const files = app
      ? await this.db.many(
          `select id, kind, original_filename as name, mime_type as mime, size_bytes as size from public.nx_hub_files
            where application_id = $1 and deleted_at is null and (purge_after is null or purge_after > now() + interval '5 minutes') order by kind, sort_order, created_at`,
          [app.id],
        )
      : [];
    return {
      available: true,
      open: program.applicationCountries.length > 0,
      countries: program.applicationCountries,
      requireIdentity: program.requireIdentity,
      identityRetentionDays: days,
      fileCounts: HUB_FILE_COUNTS,
      declaration: declarationFor(program, locale),
      application: app ? { ...applicationView(app), files } : null,
      hub: hub ? hubView(hub) : null,
    };
  }

  /** The person has something to fill in: a correction, or a new application in an open country. */
  private async requireOpenForm(userId: string, c?: Queryable) {
    const program = await this.settings.get('hubs.program');
    const current = await this.db.one<{ id: string; status: string; country_code: string; submissions: number }>(
      `select id, status, country_code, submissions from public.nx_hub_applications where user_id = $1 and status in ('PENDING','CHANGES_REQUESTED')${c ? ' for update' : ''}`,
      [userId],
      c,
    );
    if (current?.status === 'PENDING') throw conflict('HUB_APPLICATION_PENDING', 'Ya tienes una solicitud en revisión.');
    if (!current) {
      if (await this.db.one(`select 1 from public.nx_hubs where user_id = $1 and status <> 'CLOSED'`, [userId], c)) throw conflict('HUB_ALREADY_APPROVED', 'Tu cuenta ya tiene un Hub.');
      if (!program.applicationCountries.length) throw conflict('HUB_APPLICATIONS_CLOSED', 'Ahora mismo no se aceptan solicitudes de Hub.');
    }
    return { program, current };
  }

  /** Hours, phone and place of a Hub, in the form they are stored. */
  async placeData(input: { countryCode: string; city: string; region?: string | null; phone: string; hours: HoursRange[] }) {
    const hours = normalizeHours(input.hours);
    if (!hours.length) throw badRequest('HUB_HOURS_REQUIRED', 'Indica al menos un día de atención.');
    const geo = await normalizeAddress(this.db, { countryCode: input.countryCode, city: input.city, region: input.region, phone: input.phone });
    if (!geo.region && (await countryGeo(this.db, geo.countryCode)).regions.length) throw badRequest('REGION_REQUIRED', 'Indica el estado o provincia.');
    if (!geo.phone) throw badRequest('PHONE_INVALID', 'Indica un teléfono de contacto.');
    return { ...geo, city: geo.city!, phone: geo.phone, hours };
  }

  /** One photo or document at a time, so a slow connection only repeats the file that failed. */
  async uploadFile(user: RequestUser, kind: HubFileKind, file?: UploadFile) {
    await this.requireReady();
    if (!HUB_FILE_KINDS.includes(kind)) throw badRequest('HUB_FILE_KIND_INVALID', 'Elige qué foto estás subiendo.');
    if (!file?.buffer?.length) throw badRequest('NO_FILES', 'Adjunta al menos un archivo.');
    const { program } = await this.requireOpenForm(user.id);
    if (IDENTITY_KINDS.includes(kind) && !program.requireIdentity) throw badRequest('HUB_FILE_NOT_NEEDED', 'Ese documento no se pide en este momento.');
    const drafts = await this.db.one<{ n: number }>(`select count(*)::int as n from public.nx_hub_files where user_id = $1 and application_id is null and deleted_at is null`, [user.id]);
    if ((drafts?.n ?? 0) >= MAX_DRAFT_FILES) throw conflict('HUB_TOO_MANY_DRAFTS', 'Subiste demasiadas fotos sin enviar la solicitud. Inténtalo de nuevo mañana.');
    const f = await this.storage.uploadPrivateDocument(config.hubBucket, user.id, file, kind !== 'ID_DOCUMENT');
    try {
      const r = await this.db.one<{ id: string }>(
        `insert into public.nx_hub_files (user_id, kind, storage_key, original_filename, mime_type, size_bytes, sha256, purge_after)
         values ($1,$2,$3,$4,$5,$6,$7, now() + make_interval(hours => $8::int)) returning id`,
        [user.id, kind, f.key, f.name, f.mime, f.size, f.sha256, DRAFT_FILE_HOURS],
      );
      return { id: r!.id, kind, name: f.name, mime: f.mime, size: f.size };
    } catch (e) {
      await this.storage.removeObjects(config.hubBucket, [f.key]);
      throw e;
    }
  }

  /** The applicant can look again at the photos of the premises only; the ID and their photo are never sent back. */
  async ownFile(user: RequestUser, fileId: string) {
    await this.requireReady();
    const f = await this.db.one(
      `select storage_key, mime_type, original_filename from public.nx_hub_files where id = $1 and user_id = $2 and deleted_at is null and kind in ('EXTERIOR','INTERIOR')`,
      [fileId, user.id],
    );
    if (!f) throw notFound('Archivo');
    return { buffer: await this.storage.download(config.hubBucket, f.storage_key), mime: f.mime_type as string, name: f.original_filename as string };
  }

  /** Sends a new application or the corrected one, with the declaration accepted for exactly this data. */
  async submit(user: RequestUser, input: HubApplicationInput, meta: { locale: string; ip?: string | null; userAgent?: string | null }) {
    await this.requireReady();
    if (input.acceptDeclaration !== true) throw badRequest('HUB_DECLARATION_REQUIRED', 'Debes aceptar la declaración para enviar la solicitud.');
    const { hours, ...geo } = await this.placeData(input);
    const ids = [...new Set(input.files ?? [])];

    const { id, resubmitted } = await this.db.tx(async (c) => {
      await this.db.exec(`select pg_advisory_xact_lock(hashtext('nexovax:hub-application:' || $1::text))`, [user.id], c);
      const { program, current } = await this.requireOpenForm(user.id, c);
      const country = geo.countryCode as HubCountry;
      // A correction stays in the country it was sent for, even if that country closed meanwhile.
      if (current ? country !== current.country_code : !program.applicationCountries.includes(country))
        throw badRequest('HUB_COUNTRY_CLOSED', 'No se aceptan solicitudes de Hub en ese país.');
      const accepted = declarationByHash(program, input.declarationHash, meta.locale);
      if (!accepted) throw conflict('HUB_DECLARATION_CHANGED', 'El texto de la declaración cambió. Vuelve a leerlo y acéptalo de nuevo.');

      const files = await this.db.many<{ id: string; kind: HubFileKind; sha256: string }>(
        `select id, kind, sha256 from public.nx_hub_files
          where id = any($1::uuid[]) and user_id = $2 and deleted_at is null and (purge_after is null or purge_after > now() + interval '5 minutes')
            and (application_id is null or application_id = $3::uuid)
          order by array_position($1::uuid[], id) for update`,
        [ids, user.id, current?.id ?? null],
        c,
      );
      if (files.length !== ids.length) throw badRequest('HUB_FILES_EXPIRED', 'Alguna de las fotos ya no está disponible. Vuelve a subirla.');
      const needed = HUB_FILE_KINDS.filter((k) => program.requireIdentity || !IDENTITY_KINDS.includes(k));
      for (const k of needed) {
        const n = files.filter((f) => f.kind === k).length;
        if (n < HUB_FILE_COUNTS[k][0]) throw badRequest('HUB_FILES_MISSING', MISSING_FILE[k]);
        if (n > HUB_FILE_COUNTS[k][1]) throw badRequest('TOO_MANY_FILES', `Puedes adjuntar hasta ${HUB_FILE_COUNTS[k][1]} fotos.`);
      }
      const kept = files.filter((f) => needed.includes(f.kind));

      const data = {
        countryCode: country, pointName: input.pointName, contactName: input.contactName, phone: geo.phone!, region: geo.region, city: geo.city, sector: input.sector,
        addressLine: input.addressLine, reference: clean(input.reference), hours, capacityPackages: input.capacityPackages,
      };
      const values = [country, data.pointName, data.contactName, data.phone, data.region, data.city, data.sector, data.addressLine, data.reference, JSON.stringify(hours), data.capacityPackages];
      const app = current
        ? await this.db.one<{ id: string; submissions: number }>(
            `update public.nx_hub_applications
                set country_code = $2, point_name = $3, contact_name = $4, phone = $5, region = $6, city = $7, sector = $8, address_line = $9, reference = $10, hours = $11::jsonb,
                    capacity_packages = $12, status = 'PENDING', submissions = submissions + 1, submitted_at = now(), checks = '{}'::jsonb, updated_at = now()
              where id = $1 returning id, submissions`,
            [current.id, ...values],
            c,
          )
        : await this.db.one<{ id: string; submissions: number }>(
            `insert into public.nx_hub_applications (user_id, country_code, point_name, contact_name, phone, region, city, sector, address_line, reference, hours, capacity_packages)
             values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12) returning id, submissions`,
            [user.id, ...values],
            c,
          );
      await this.db.exec(
        `update public.nx_hub_files f set application_id = $1, sort_order = x.ord, purge_after = null
           from unnest($2::uuid[]) with ordinality as x(id, ord) where f.id = x.id`,
        [app!.id, kept.map((f) => f.id)],
        c,
      );
      // Photos replaced or taken out of this submission, and loose ones of the form, leave Storage now.
      await this.db.exec(
        `update public.nx_hub_files set purge_after = now()
          where user_id = $1 and deleted_at is null and (application_id = $2 or application_id is null) and not (id = any($3::uuid[]))`,
        [user.id, app!.id, kept.map((f) => f.id)],
        c,
      );
      await this.db.exec(
        `insert into public.nx_hub_declarations (application_id, submission, locale, declaration_text, text_sha256, declared, ip, user_agent)
         values ($1,$2,$3,$4,$5,$6::jsonb,$7,$8)`,
        [app!.id, app!.submissions, accepted.locale, accepted.text, accepted.hash, JSON.stringify({ ...data, files: kept.map((f) => ({ kind: f.kind, sha256: f.sha256 })) }),
         meta.ip ? String(meta.ip).slice(0, 64) : null, meta.userAgent ? String(meta.userAgent).slice(0, 300) : null],
        c,
      );
      await this.event({ applicationId: app!.id, actorId: user.id, action: current ? 'RESUBMIT' : 'SUBMIT' }, c);
      return { id: app!.id, resubmitted: !!current };
    }).catch((e: any) => {
      if (isDuplicate(e)) throw conflict('HUB_APPLICATION_PENDING', 'Ya tienes una solicitud en revisión.');
      throw e;
    });
    await this.purgeDue(user.id).catch((e) => this.logger.warn(`purge ${id}: ${e?.message}`));
    this.mail.fire(() => this.mail.hubApplicationEvent(id, 'RECEIVED'));
    await this.notifyAdmins(id, input.pointName, geo.city, resubmitted);
    return this.mine(user, meta.locale);
  }

  /** The applicant withdraws it: every file is deleted, the record of what was declared stays. */
  async cancel(user: RequestUser, locale: string) {
    await this.requireReady();
    await this.db.tx(async (c) => {
      const r = await this.db.one<{ id: string }>(
        `update public.nx_hub_applications set status = 'CANCELLED', updated_at = now() where user_id = $1 and status in ('PENDING','CHANGES_REQUESTED') returning id`,
        [user.id],
        c,
      );
      if (!r) throw notFound('Solicitud');
      await this.db.exec(`update public.nx_hub_files set purge_after = now() where application_id = $1 and deleted_at is null`, [r.id], c);
      await this.event({ applicationId: r.id, actorId: user.id, action: 'CANCEL' }, c);
    });
    await this.purgeDue(user.id).catch((e) => this.logger.warn(`purge after cancel: ${e?.message}`));
    return this.mine(user, locale);
  }

  private async notifyAdmins(applicationId: string, point: string, city: string, resubmitted: boolean) {
    const n = await this.db.one<{ submissions: number }>(`select submissions from public.nx_hub_applications where id = $1`, [applicationId]);
    const where = `${point} · ${city}`;
    await this.tellAdmins({
      eventType: 'HUB_APPLICATION_SUBMITTED',
      title: resubmitted ? 'Solicitud de Hub corregida' : 'Nueva solicitud de Hub', body: where,
      localized: {
        en: { title: resubmitted ? 'Hub application corrected' : 'New Hub application', body: where },
        fr: { title: resubmitted ? 'Demande de Hub corrigée' : 'Nouvelle demande de Hub', body: where },
        ht: { title: resubmitted ? 'Demann Hub korije' : 'Nouvo demann Hub', body: where },
        pt: { title: resubmitted ? 'Solicitação de Hub corrigida' : 'Nova solicitação de Hub', body: where },
      },
      url: `${config.webUrl}/admin/hubs/${applicationId}`, entityType: 'HUB_APPLICATION', entityId: applicationId,
      dedupeKey: `hub-application:${applicationId}:${n?.submissions ?? 1}`,
    });
  }

  /** Bell notice to every administrator. */
  async tellAdmins(n: Omit<NoticeInput, 'category'>) {
    const admins = await this.db.many<{ user_id: string }>(
      `select distinct ur.user_id from public.user_roles ur join public.roles ro on ro.id = ur.role_id where ur.revoked_at is null and ro.code in ('ADMIN','SUPER_ADMIN')`,
    );
    for (const a of admins) await this.notifications.notify(a.user_id, { category: 'ACCOUNT', ...n });
  }

  /** Bell notice to one person. */
  tell(userId: string, n: NoticeInput) {
    return this.notifications.notify(userId, n);
  }

  // ------------------------------------------------------------------ retention and account deletion
  /** Deletes the files whose time is up; what Storage does not confirm is retried by the daily job. */
  async purgeDue(userId?: string) {
    const due = await this.db.many<{ id: string; storage_key: string; application_id: string | null }>(
      `select id, storage_key, application_id from public.nx_hub_files
        where deleted_at is null and purge_after <= now() and ($1::uuid is null or user_id = $1) order by purge_after limit 200`,
      [userId ?? null],
    );
    let n = 0;
    for (const f of due) {
      if (!(await this.storage.purgePrivateObject(config.hubBucket, f.storage_key).catch(() => false))) {
        this.logger.warn(`hub file ${f.id}: deletion not confirmed`);
        continue;
      }
      if (await this.db.exec(`update public.nx_hub_files set deleted_at = now() where id = $1 and deleted_at is null`, [f.id])) {
        n++;
        if (f.application_id) await this.event({ applicationId: f.application_id, fileId: f.id, actorId: null, action: 'PURGE_FILE' });
      }
    }
    return n;
  }

  /** Daily job. */
  async purgeExpired() {
    return (await this.ready()) ? this.purgeDue() : 0;
  }

  /** A working Hub has to be closed before its account can go. */
  async blocksAccountDeletion(userId: string) {
    return (await this.ready()) && !!(await this.db.one(`select 1 from public.nx_hubs where user_id = $1 and status <> 'CLOSED'`, [userId]));
  }

  /** Before an account is deleted: every stored file, then the personal data of its applications. */
  async forgetUser(userId: string) {
    if (!(await this.ready())) return;
    if (await this.blocksAccountDeletion(userId)) throw conflict('HUB_NOT_CLOSED', 'Tiene un Hub sin cerrar.');
    await this.db.exec(`update public.nx_hub_files set purge_after = now() where user_id = $1 and deleted_at is null`, [userId]);
    while (await this.purgeDue(userId)) { /* in batches, until nothing else goes */ }
    await this.db.exec(`select public.nx_hub_forget_user($1)`, [userId]);
  }
}

const MISSING_FILE: Record<HubFileKind, string> = {
  EXTERIOR: 'Falta una foto del exterior del local.',
  INTERIOR: 'Falta una foto del interior del local.',
  ID_DOCUMENT: 'Falta el documento de identidad del responsable.',
  CONTACT_PHOTO: 'Falta la foto del responsable.',
};

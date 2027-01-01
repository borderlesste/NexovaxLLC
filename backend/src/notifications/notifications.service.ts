import { mailRuntime } from '../mail/mail.templates';
import { Injectable, Logger } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { badRequest } from '../common/errors';
import { SettingsService } from '../settings/settings.service';
import { clampPageSize, MAX_PAGE, readPage } from '../common/paging';

export type NotificationCategory = 'ORDERS' | 'MESSAGES' | 'RETURNS' | 'PAYMENTS' | 'SUPPORT' | 'STORE' | 'PRODUCT_ALERTS' | 'ACCOUNT';
export type Channel = 'IN_APP' | 'EMAIL';

export interface NoticeInput {
  category: NotificationCategory;
  eventType: string;
  title: string;
  body?: string | null;
  /** Absolute or site-relative link opened from the bell. */
  url?: string | null;
  entityType?: string | null;
  entityId?: string | null;
  dedupeKey?: string | null;
  /** Same notice in each language; the recipient's language is used (title/body above = fallback). */
  /** Every UI language except Spanish (title/body) is required, so none falls back to Spanish by omission. */
  localized?: Record<'en' | 'fr' | 'ht' | 'pt', { title: string; body?: string | null }> & { es?: { title: string; body?: string | null } };
}

/** E-mail template → notification category (anything not listed is ACCOUNT, always delivered). */
const TEMPLATE_CATEGORY: [RegExp, NotificationCategory][] = [
  [/^PRODUCT_ALERT_/, 'PRODUCT_ALERTS'],
  [/^(ORDER_|SELLER_NEW_ORDER|SELLER_ORDER_DELIVERED|SELLER_PREORDER_)/, 'ORDERS'],
  [/^(BANK_TRANSFER_|PAYOUT_|PAYMENT_INCIDENT_)/, 'PAYMENTS'],
  [/^(RETURN_|REFUND_)/, 'RETURNS'],
  [/^SUPPORT_/, 'SUPPORT'],
  [/^(SELLER_APPROVE|SELLER_REJECT|SELLER_SUSPEND|SELLER_REACTIVATE|SELLER_APPLICATION_RECEIVED|PRODUCT_)/, 'STORE'],
  [/^MESSAGE_/, 'MESSAGES'],
];
/** Mail that never becomes a bell notice: security links stay in the inbox, and the rest write their own notice. */
const NO_IN_APP = new Set(['EMAIL_VERIFICATION', 'PASSWORD_RECOVERY', 'PAYMENT_INCIDENT_ADMIN', 'PLATFORM_CAPACITY_ADMIN', 'PLATFORM_CAPACITY_WEEKLY', 'PAYOUT_METHOD_VERIFIED', 'PAYOUT_METHOD_REJECTED']);

const LOCALES = ['es', 'en', 'fr', 'ht', 'pt'] as const;
type Lang = (typeof LOCALES)[number];
type Localized = Record<Lang, { title: string; body: string | null }>;
const asLocale = (v: unknown): Lang => (LOCALES.includes(v as Lang) ? (v as Lang) : (mailRuntime.locale as Lang));
const clip = (t: { title: string; body?: string | null }) => ({ title: t.title.slice(0, 200), body: t.body?.trim() ? t.body.trim().slice(0, 600) : null });

/** The notice in every language (missing ones fall back ht→fr→en→es, pt→es); undefined when it has no translations. */
function fullLocalized(n: NoticeInput): Localized | undefined {
  const m = n.localized;
  if (!m || !Object.keys(m).length) return undefined;
  const es = m.es ?? { title: n.title, body: n.body ?? null };
  const en = m.en ?? es;
  const fr = m.fr ?? en;
  const ht = m.ht ?? fr;
  const pt = m.pt ?? es;
  return { es: clip(es), en: clip(en), fr: clip(fr), ht: clip(ht), pt: clip(pt) };
}

export const categoryForTemplate = (template: string): NotificationCategory =>
  TEMPLATE_CATEGORY.find(([re]) => re.test(template))?.[1] ?? 'ACCOUNT';

/**
 * In-app notification center (bell) and per-category channel preferences.
 * Preferences default to "on"; ACCOUNT notices cannot be turned off.
 */
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);
  constructor(
    private readonly db: DbService,
    private readonly settings: SettingsService,
  ) {}

  async enabled(userId: string, category: NotificationCategory, channel: Channel) {
    if (category === 'ACCOUNT') return true;
    const r = await this.db.one<{ enabled: boolean }>(
      `select enabled from public.notification_preferences where user_id = $1 and category_code = $2 and channel_code = $3`,
      [userId, category, channel],
    );
    return r?.enabled ?? true;
  }

  /** Creates a bell notice; never throws (notifications must not break the business operation). */
  async notify(userId: string | null | undefined, n: NoticeInput) {
    if (!userId) return;
    try {
      if (!(await this.enabled(userId, n.category, 'IN_APP'))) return;
      const i18n = fullLocalized(n);
      if (i18n) {
        const u = await this.db.one<{ locale: string | null }>(`select locale from public.users where id = $1`, [userId]);
        const pick = i18n[asLocale(u?.locale)];
        n = { ...n, title: pick.title, body: pick.body ?? n.body };
      }
      const url = n.url ? n.url.replace(/^https?:\/\/[^/]+/, '') || '/' : null;
      const payload: Record<string, unknown> = {};
      if (url) payload.url = url;
      if (i18n) payload.i18n = i18n;
      await this.db.exec(
        `insert into public.notifications (user_id, category_code, event_type, entity_type, entity_id, deduplication_key, title, body, payload, status, visible_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,'VISIBLE',now())
         on conflict (user_id, deduplication_key) where deduplication_key is not null do nothing`,
        [userId, n.category, n.eventType, n.entityType ?? null, n.entityId ?? null, n.dedupeKey ?? null, n.title.slice(0, 200), n.body?.trim() ? n.body.trim().slice(0, 600) : null, JSON.stringify(payload)],
      );
    } catch (e: any) {
      this.logger.warn(`notify ${n.eventType}: ${e?.message}`);
    }
  }

  /** Bell notice that mirrors a transactional e-mail (same language, title and link). */
  fromEmail(userId: string | null | undefined, template: string, dedupeKey: string, m: { title?: string; preheader?: string; url?: string; localized?: NoticeInput['localized'] }, entity?: { type?: string | null; id?: string | null }) {
    if (!userId || NO_IN_APP.has(template) || !m.title) return Promise.resolve();
    return this.notify(userId, {
      category: categoryForTemplate(template),
      eventType: template,
      title: m.title,
      body: m.preheader,
      url: m.url,
      localized: m.localized,
      entityType: entity?.type,
      entityId: entity?.id,
      dedupeKey: `mail:${dedupeKey}`.slice(0, 300),
    });
  }

  /** One unread notice per conversation: new messages refresh it instead of stacking up. `title` may carry each language. */
  async message(userId: string, conversationId: string, title: string | Partial<Record<Lang, string>>, body: string, url: string) {
    try {
      if (!(await this.enabled(userId, 'MESSAGES', 'IN_APP'))) return;
      const titles = typeof title === 'string' ? undefined : title;
      const localized = titles ? (Object.fromEntries(Object.entries(titles).map(([l, t]) => [l, { title: t as string, body }])) as NoticeInput['localized']) : undefined;
      const fallback = typeof title === 'string' ? title : (title.es ?? Object.values(title)[0] ?? '');
      const i18n = localized ? fullLocalized({ category: 'MESSAGES', eventType: 'MESSAGE_RECEIVED', title: fallback, body, localized }) : undefined;
      let shown = fallback;
      if (i18n) {
        const u = await this.db.one<{ locale: string | null }>(`select locale from public.users where id = $1`, [userId]);
        shown = i18n[asLocale(u?.locale)].title;
      }
      const upd = await this.db.one(
        `update public.notifications set title = $3, body = $4, payload = case when $5::jsonb is null then coalesce(payload, '{}'::jsonb) - 'i18n' else coalesce(payload, '{}'::jsonb) || jsonb_build_object('i18n', $5::jsonb) end,
                visible_at = now(), updated_at = now()
          where user_id = $1 and entity_type = 'CONVERSATION' and entity_id = $2 and status = 'VISIBLE' returning id`,
        [userId, conversationId, shown.slice(0, 200), body.slice(0, 600), i18n ? JSON.stringify(i18n) : null],
      );
      if (!upd)
        await this.notify(userId, { category: 'MESSAGES', eventType: 'MESSAGE_RECEIVED', title: fallback, body, localized, url, entityType: 'CONVERSATION', entityId: conversationId });
    } catch (e: any) {
      this.logger.warn(`notify message: ${e?.message}`);
    }
  }

  /**
   * `view` (bell only): NEW = unread notices; EARLIER = read ones the person did not remove from the bell
   * and that were read less than `security.controls.notificationBellArchiveDays` ago (older ones are archived:
   * they stay in the full history, not in the bell). Without `view` it is the full history.
   * With `page` the answer is one page of it and the total (Mi cuenta → Notificaciones).
   */
  async list(userId: string, q: { unread?: boolean; category?: string; before?: string; limit?: number; locale?: string; view?: 'NEW' | 'EARLIER'; page?: number }) {
    const limit = Math.min(Math.max(q.limit ?? 20, 1), 50);
    const params: unknown[] = [userId];
    let where = `user_id = $1 and status in ('VISIBLE','READ')`;
    if (q.unread || q.view === 'NEW') where += ` and status = 'VISIBLE'`;
    if (q.view === 'EARLIER') {
      const days = (await this.settings.get('security.controls')).notificationBellArchiveDays;
      params.push(days);
      where += ` and status = 'READ' and coalesce((payload->>'hiddenFromBell')::boolean, false) = false
                 and coalesce(read_at, visible_at) > now() - make_interval(days => $${params.length}::int)`;
    }
    if (q.category) {
      params.push(q.category);
      where += ` and category_code = $${params.length}`;
    }
    if (q.before) {
      params.push(q.before);
      where += ` and visible_at < $${params.length}::timestamptz`;
    }
    const read = (rowsToRead: number, offset = 0) => this.db.many(
      `select id, category_code as category, event_type as "eventType", title, body, payload->>'url' as url, payload->'i18n' as i18n, status, visible_at as "createdAt", read_at as "readAt"${q.page ? ', count(*) over() as total' : ''}
         from public.notifications where ${where} order by visible_at desc, id desc limit ${rowsToRead} offset ${offset}`,
      params,
    );
    // Shown in the language the person is using now (notices saved before translations were kept stay as written).
    const lang = q.locale && LOCALES.includes(q.locale as Lang) ? (q.locale as Lang) : null;
    const shown = (r: any) => {
      const { i18n, total: _total, ...rest } = r;
      const v = lang && i18n?.[lang];
      return v?.title ? { ...rest, title: v.title, body: v.body ?? rest.body } : rest;
    };
    const items = (rows: any[]) => rows.map((r) => ({ ...shown(r), read: r.status === 'READ' }));
    if (q.page) {
      const pageSize = clampPageSize(q.limit, (await this.settings.get('catalog.listing'))?.sellerStats?.accountListRows ?? 20, 50);
      const { rows, ...paging } = await readPage(q.page, pageSize, (offset) => read(pageSize, offset), { max: MAX_PAGE });
      return { items: items(rows), ...paging, hasMore: paging.page * pageSize < paging.total, unread: await this.unreadCount(userId) };
    }
    const rows = await read(limit + 1);
    return { items: items(rows.slice(0, limit)), hasMore: rows.length > limit, unread: await this.unreadCount(userId) };
  }

  async unreadCount(userId: string) {
    const r = await this.db.one<{ n: number }>(`select count(*)::int as n from public.notifications where user_id = $1 and status = 'VISIBLE'`, [userId]);
    return r?.n ?? 0;
  }

  async markRead(userId: string, ids: string[] | 'ALL') {
    if (ids === 'ALL')
      await this.db.exec(`update public.notifications set status = 'READ', read_at = now() where user_id = $1 and status = 'VISIBLE'`, [userId]);
    else if (ids.length)
      await this.db.exec(`update public.notifications set status = 'READ', read_at = now() where user_id = $1 and status = 'VISIBLE' and id = any($2::uuid[])`, [userId, ids]);
    return { unread: await this.unreadCount(userId) };
  }

  /** ✕ in the bell: the notice leaves the bell (and counts as read) but stays in the full history. */
  async hideFromBell(userId: string, id: string) {
    await this.db.exec(
      `update public.notifications
          set status = 'READ', read_at = coalesce(read_at, now()),
              payload = coalesce(payload, '{}'::jsonb) || '{"hiddenFromBell":true}'::jsonb
        where user_id = $1 and id = $2 and status in ('VISIBLE','READ')`,
      [userId, id],
    );
    return { unread: await this.unreadCount(userId) };
  }

  async dismiss(userId: string, id: string) {
    await this.db.exec(`update public.notifications set status = 'DISMISSED', dismissed_at = now() where user_id = $1 and id = $2 and status in ('VISIBLE','READ')`, [userId, id]);
    return { unread: await this.unreadCount(userId) };
  }

  async preferences(userId: string) {
    const rows = await this.db.many(
      `select c.code, c.name, c.description, c.user_configurable as configurable,
              coalesce((select p.enabled from public.notification_preferences p where p.user_id = $1 and p.category_code = c.code and p.channel_code = 'IN_APP'), true) as in_app,
              coalesce((select p.enabled from public.notification_preferences p where p.user_id = $1 and p.category_code = c.code and p.channel_code = 'EMAIL'), true) as email
         from public.notification_categories c where c.is_active
        order by array_position(array['ORDERS','MESSAGES','RETURNS','PAYMENTS','SUPPORT','PRODUCT_ALERTS','STORE','ACCOUNT'], c.code::text)`,
      [userId],
    );
    return rows.map((r: any) => ({ code: r.code, name: r.name, description: r.description, configurable: r.configurable, inApp: r.configurable ? r.in_app : true, email: r.configurable ? r.email : true }));
  }

  async setPreferences(userId: string, prefs: { code: string; inApp?: boolean; email?: boolean }[]) {
    const cats = new Map((await this.db.many(`select code, user_configurable from public.notification_categories where is_active`)).map((c: any) => [c.code, c.user_configurable]));
    // One row per (category, channel); a repeated category keeps the last value sent (one upsert can't touch a row twice).
    const rows = new Map<string, { c: string; ch: string; v: boolean }>();
    for (const p of prefs) {
      if (!cats.has(p.code)) throw badRequest('CATEGORY_INVALID', 'Categoría de notificación no válida.');
      if (!cats.get(p.code)) continue;
      for (const [channel, value] of [['IN_APP', p.inApp], ['EMAIL', p.email]] as const)
        if (typeof value === 'boolean') rows.set(`${p.code}:${channel}`, { c: p.code, ch: channel, v: value });
    }
    const cats_ = [...rows.values()].map((r) => r.c), chans = [...rows.values()].map((r) => r.ch), vals = [...rows.values()].map((r) => r.v);
    if (cats_.length)
      await this.db.exec(
        `insert into public.notification_preferences (user_id, category_code, channel_code, enabled)
         select $1, x.c, x.ch, x.v from unnest($2::text[], $3::text[], $4::boolean[]) as x(c, ch, v)
         on conflict (user_id, category_code, channel_code) do update set enabled = excluded.enabled`,
        [userId, cats_, chans, vals],
      );
    return this.preferences(userId);
  }
}

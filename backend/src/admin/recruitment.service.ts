import { Injectable } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { SettingsService } from '../settings/settings.service';
import type { RequestUser } from '../auth/auth';
import { soldSellerOrder } from '../common/sales-sql';
import { channelLink, normalizeRecruitmentKit, RecruitmentKit } from './recruitment-kit';
import { addDays, normalizeProspect, ProspectInput, STAGE_SQL, STAGES } from './recruitment-prospects';
import { badRequest, notFound } from '../common/errors';
import { pageWithin } from '../common/paging';

/**
 * Admin → Captación: the recruitment kit (channels, links, templates) with the live values its
 * placeholders need, and the report of stores recruited by each channel (first-visit campaign data
 * saved when the store registered, table nx_seller_acquisitions).
 */
@Injectable()
export class RecruitmentService {
  constructor(
    private readonly db: DbService,
    private readonly settings: SettingsService,
  ) {}

  /** Same sources as /help and /vende-en-nexovax, so a copied message never contradicts the site. */
  private async liveValues() {
    const s = await this.settings.all();
    const currency = s['marketplace.currency'] || 'USD';
    const [rate, payout] = await Promise.all([
      this.db.one<{ rate: string }>(
        `select d.percentage_rate::text as rate from public.get_business_rule_candidates('PLATFORM_COMMISSION', null, null, null, null, now()) cand
           join public.commission_rule_definitions d on d.rule_version_id = cand.rule_version_id
          where cand.scope_type_code = 'GLOBAL' order by cand.priority desc limit 1`,
      ),
      this.db.one<{ minimum: string; hold: number }>(
        `select ppd.minimum_payout_amount::text as minimum, ppd.hold_period_seconds::int as hold from public.business_rule_groups g
           join public.business_rule_versions v on v.rule_group_id = g.id and v.status = 'ACTIVE'
           join public.payout_policy_definitions ppd on ppd.rule_version_id = v.id
          where g.rule_type_code = 'PAYOUT_POLICY' and ppd.currency_code = $1 limit 1`,
        [currency],
      ),
    ]);
    return {
      baseUrl: (s['marketplace.base_url'] || '').replace(/\/+$/, ''),
      currency,
      commissionRate: rate ? Number(rate.rate) : null,
      payoutMinimum: payout ? payout.minimum : null,
      holdDays: Math.max(payout ? Math.round(Number(payout.hold) / 86400) : 0, Number(s['security.controls']?.payoutHoldDays ?? 0)),
    };
  }

  async kit() {
    const [kit, live] = await Promise.all([this.settings.get('recruitment.kit'), this.liveValues()]);
    return {
      kit,
      live,
      links: Object.fromEntries(kit.channels.map((c) => [c.id, live.baseUrl ? channelLink(live.baseUrl, kit, c) : null])),
    };
  }

  async saveKit(admin: RequestUser, raw: unknown) {
    const kit = normalizeRecruitmentKit(raw, true);
    await this.settings.update(admin.id, { 'recruitment.kit': kit });
    return this.kit();
  }

  /**
   * Stores opened in the period by origin (utm source / medium / campaign), and how many of them went on to
   * publish enough products, add a payout method and make a first sale. Stores without campaign data are one
   * row («Sin origen»), so the totals match Admin → Vendedores.
   */
  async report(q: { from?: string; to?: string }) {
    const kit: RecruitmentKit = await this.settings.get('recruitment.kit');
    const to = q.to && !Number.isNaN(Date.parse(q.to)) ? new Date(q.to) : new Date();
    const from = q.from && !Number.isNaN(Date.parse(q.from)) ? new Date(q.from) : new Date(to.getTime() - 30 * 86_400_000);
    const rows = await this.db.many<any>(
      `with recruited as (
         select s.id, a.utm_source, a.utm_medium, a.utm_campaign,
                (select count(*) from public.products p where p.seller_id = s.id and p.status = 'ACTIVE') as products,
                exists (select 1 from public.seller_payout_accounts pa where pa.seller_id = s.id and pa.status <> 'DISABLED') as payout,
                exists (select 1 from public.seller_orders so join public.orders o on o.id = so.order_id
                         where so.seller_id = s.id and ${soldSellerOrder('so', 'o')}) as sold
           from public.sellers s left join public.nx_seller_acquisitions a on a.seller_id = s.id
          where s.created_at >= $1 and s.created_at < $2 and s.status in ('ACTIVE','SUSPENDED')
       )
       select utm_source as source, utm_medium as medium, utm_campaign as campaign, count(*)::int as opened,
              count(*) filter (where products >= $3)::int as active, count(*) filter (where payout)::int as payout,
              count(*) filter (where sold)::int as sold
         from recruited group by 1, 2, 3 order by opened desc, source nulls last`,
      [from.toISOString(), to.toISOString(), kit.activeMinProducts],
    );
    const name = (source: string | null, medium: string | null) =>
      source ? (kit.channels.find((c) => c.source === source && c.medium === medium) ?? kit.channels.find((c) => c.source === source))?.name ?? null : null;
    return {
      period: { from: from.toISOString(), to: to.toISOString() },
      activeMinProducts: kit.activeMinProducts,
      rows: rows.map((r) => ({ ...r, channel: name(r.source, r.medium) })),
    };
  }

  // ------------------------------------------------------------------ prospects
  /**
   * Links prospects to the store their owner opened: same e-mail (account or store contact) or same phone
   * (profile, store contact or ship-from address). Runs before every listing, so a prospect's stage follows
   * the store from the moment it exists.
   */
  async linkProspects() {
    return this.db.exec(
      `update public.nx_recruitment_prospects p set seller_id = m.seller_id, updated_at = now()
         from (select distinct on (p2.id) p2.id, s.id as seller_id
                 from public.nx_recruitment_prospects p2
                 join public.sellers s on s.status in ('ACTIVE','SUSPENDED')
                 join public.users u on u.id = s.owner_user_id
                 left join public.user_profiles up on up.user_id = u.id
                 left join public.seller_store_profiles ssp on ssp.seller_id = s.id
                where p2.seller_id is null
                  and ((p2.email is not null and (p2.email = lower(u.email::text) or p2.email = lower(ssp.support_email::text)))
                    or (p2.phone is not null and (p2.phone = up.phone or p2.phone = ssp.support_phone
                         or exists (select 1 from public.seller_ship_from_addresses a where a.seller_id = s.id and a.phone = p2.phone))))
                order by p2.id, s.created_at) m
        where p.id = m.id`,
    );
  }

  private prospectsSql(where: string, minParam: string) {
    return `with base as (
        select p.*, coalesce(ssp.display_name, s.slug) as store_name, s.slug as store_slug, (p.seller_id is not null) as linked,
               coalesce((select count(*) from public.products pr where pr.seller_id = p.seller_id and pr.status = 'ACTIVE'), 0)::int as products,
               exists (select 1 from public.seller_payout_accounts pa where pa.seller_id = p.seller_id and pa.status <> 'DISABLED') as payout,
               exists (select 1 from public.seller_orders so join public.orders o on o.id = so.order_id where so.seller_id = p.seller_id and ${soldSellerOrder('so', 'o')}) as sold
          from public.nx_recruitment_prospects p
          left join public.sellers s on s.id = p.seller_id left join public.seller_store_profiles ssp on ssp.seller_id = s.id
      ), staged as (select base.*, ${STAGE_SQL(minParam)} as stage from base)
      select * from staged ${where}`;
  }

  async prospects(q: { stage?: string; channel?: string; search?: string; due?: string; page?: number }) {
    await this.linkProspects();
    const kit: RecruitmentKit = await this.settings.get('recruitment.kit');
    const params: unknown[] = [kit.activeMinProducts];
    const where: string[] = [];
    if (q.stage && (STAGES as readonly string[]).includes(q.stage)) { params.push(q.stage); where.push(`stage = $${params.length}`); }
    if (q.channel) { params.push(q.channel); where.push(`channel_id = $${params.length}`); }
    if (q.search?.trim()) {
      params.push(`%${q.search.trim().replace(/[%_\\]/g, (m) => '\\' + m)}%`);
      where.push(`(name ilike $${params.length} or email ilike $${params.length} or phone ilike $${params.length} or handle ilike $${params.length} or sells ilike $${params.length} or store_name ilike $${params.length})`);
    }
    // «Pendientes»: follow-up due today or earlier and not finished (no first sale, not discarded).
    if (q.due === '1') where.push(`next_step_at <= current_date and stage not in ('FIRST_SALE','NOT_INTERESTED')`);
    const filter = where.length ? 'where ' + where.join(' and ') : '';
    const pageSize = (await this.settings.get('catalog.listing')).sellerStats.adminListRows;
    const total = (await this.db.one<{ n: number }>(`${this.prospectsSql(filter, '$1').replace('select * from staged ', 'select count(*)::int as n from staged ')}`, params))?.n ?? 0;
    const page = pageWithin(q.page, total, pageSize);
    const rows = await this.db.many<any>(
      `${this.prospectsSql(filter, '$1')}
       order by (next_step_at is null), next_step_at, updated_at desc, id limit ${pageSize} offset ${(page - 1) * pageSize}`,
      params,
    );
    const counts = await this.db.many<{ stage: string; n: number }>(`${this.prospectsSql('', '$1').replace('select * from staged ', 'select stage, count(*)::int as n from staged ')} group by stage`, [kit.activeMinProducts]);
    const due = await this.db.one<{ n: number }>(
      `${this.prospectsSql(`where next_step_at <= current_date and stage not in ('FIRST_SALE','NOT_INTERESTED')`, '$1').replace('select * from staged ', 'select count(*)::int as n from staged ')}`,
      [kit.activeMinProducts],
    );
    return {
      items: rows.map((r) => ({
        id: r.id, name: r.name, email: r.email, phone: r.phone, handle: r.handle, locale: r.locale, channelId: r.channel_id, sells: r.sells, notes: r.notes,
        status: r.status, stage: r.stage, nextStep: r.next_step, nextStepAt: r.next_step_at ? new Date(r.next_step_at).toISOString().slice(0, 10) : null,
        store: r.seller_id ? { id: r.seller_id, name: r.store_name, slug: r.store_slug, products: r.products } : null,
        createdAt: r.created_at, updatedAt: r.updated_at,
      })),
      counts: Object.fromEntries(counts.map((c) => [c.stage, c.n])),
      due: due?.n ?? 0,
      total,
      page,
      pageSize,
    };
  }

  async createProspect(admin: RequestUser, input: ProspectInput) {
    const p = normalizeProspect(input);
    const kit: RecruitmentKit = await this.settings.get('recruitment.kit');
    const row = await this.db.one<{ id: string }>(
      `insert into public.nx_recruitment_prospects (name, email, phone, handle, locale, channel_id, sells, notes, status, next_step, next_step_at, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id`,
      [p.name, p.email ?? null, p.phone ?? null, p.handle ?? null, p.locale ?? null, p.channelId ?? null, p.sells ?? null, p.notes ?? null,
        p.status ?? 'CONTACTED', p.nextStep ?? null, p.nextStepAt === undefined ? addDays(new Date(), kit.followUpDays) : p.nextStepAt, admin.id],
    );
    return { id: row!.id };
  }

  async updateProspect(id: string, input: ProspectInput) {
    const p = normalizeProspect(input, true);
    const cols: [string, unknown][] = [
      ['name', p.name], ['email', p.email], ['phone', p.phone], ['handle', p.handle], ['locale', p.locale], ['channel_id', p.channelId],
      ['sells', p.sells], ['notes', p.notes], ['status', p.status], ['next_step', p.nextStep], ['next_step_at', p.nextStepAt],
    ];
    const set = cols.filter(([, v]) => v !== undefined);
    if (!set.length) return { id };
    const params: unknown[] = [id];
    const sql = set.map(([c, v]) => { params.push(v); return `${c} = $${params.length}`; });
    const r = await this.db.one(
      `update public.nx_recruitment_prospects set ${sql.join(', ')}, updated_at = now()${p.status !== undefined ? ', status_changed_at = case when status is distinct from $' + (set.findIndex(([c]) => c === 'status') + 2) + ' then now() else status_changed_at end' : ''}
        where id = $1 returning id`,
      params,
    );
    if (!r) throw notFound('Prospecto');
    return { id };
  }

  async deleteProspect(id: string) {
    const r = await this.db.one(`delete from public.nx_recruitment_prospects where id = $1 returning id`, [id]);
    if (!r) throw notFound('Prospecto');
    return { ok: true };
  }

  /** Daily: discarded prospects (personal data) older than kit.discardedRetentionDays without changes. */
  async purgeDiscarded() {
    const kit: RecruitmentKit = await this.settings.get('recruitment.kit');
    const rows = await this.db.many(
      `delete from public.nx_recruitment_prospects where status = 'NOT_INTERESTED' and seller_id is null and updated_at < now() - make_interval(days => $1) returning id`,
      [kit.discardedRetentionDays],
    );
    return rows.length;
  }

  // ------------------------------------------------------------------ tasks
  async tasks(q: { done?: string }) {
    const rows = await this.db.many<any>(
      `select t.*, coalesce(up.display_name, u.email::text) as done_by_name from public.nx_recruitment_tasks t
         left join public.users u on u.id = t.done_by left join public.user_profiles up on up.user_id = u.id
        ${q.done === '1' ? '' : 'where t.done_at is null'} order by t.due_date, t.created_at limit 500`,
    );
    const counts = await this.db.one<{ open: number; overdue: number; done: number }>(
      `select count(*) filter (where done_at is null)::int as open, count(*) filter (where done_at is null and due_date < current_date)::int as overdue,
              count(*) filter (where done_at is not null)::int as done from public.nx_recruitment_tasks`,
    );
    return {
      items: rows.map((r) => ({
        id: r.id, title: r.title, description: r.description, dueDate: new Date(r.due_date).toISOString().slice(0, 10), channelId: r.channel_id, templateId: r.template_id,
        doneAt: r.done_at, doneBy: r.done_by_name ?? null,
      })),
      counts,
    };
  }

  private taskInput(i: { title?: string; description?: string | null; dueDate?: string; channelId?: string | null; templateId?: string | null }, partial: boolean) {
    const title = i.title === undefined ? undefined : String(i.title).trim().slice(0, 200);
    if ((!partial || title !== undefined) && !title) throw badRequest('TASK_TITLE_REQUIRED', 'Escribe el título de la tarea.');
    const due = i.dueDate === undefined ? undefined : String(i.dueDate).slice(0, 10);
    if ((!partial || due !== undefined) && (!due || !/^\d{4}-\d{2}-\d{2}$/.test(due) || Number.isNaN(Date.parse(due)))) throw badRequest('PROSPECT_DATE_INVALID', 'Fecha no válida.');
    const id = (v: unknown) => (v === undefined ? undefined : String(v ?? '').toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 40) || null);
    return {
      title, due,
      description: i.description === undefined ? undefined : String(i.description ?? '').trim().slice(0, 1000) || null,
      channelId: id(i.channelId), templateId: id(i.templateId),
    };
  }

  async createTask(admin: RequestUser, i: Parameters<RecruitmentService['taskInput']>[0]) {
    const t = this.taskInput(i, false);
    const r = await this.db.one<{ id: string }>(
      `insert into public.nx_recruitment_tasks (title, description, due_date, channel_id, template_id, created_by) values ($1,$2,$3,$4,$5,$6) returning id`,
      [t.title, t.description ?? null, t.due, t.channelId ?? null, t.templateId ?? null, admin.id],
    );
    return { id: r!.id };
  }

  async updateTask(admin: RequestUser, id: string, i: Parameters<RecruitmentService['taskInput']>[0] & { done?: boolean }) {
    const t = this.taskInput(i, true);
    const cols: [string, unknown][] = [['title', t.title], ['description', t.description], ['due_date', t.due], ['channel_id', t.channelId], ['template_id', t.templateId]];
    const params: unknown[] = [id];
    const sql = cols.filter(([, v]) => v !== undefined).map(([c, v]) => { params.push(v); return `${c} = $${params.length}`; });
    if (i.done !== undefined) {
      params.push(admin.id);
      sql.push(i.done ? `done_at = coalesce(done_at, now()), done_by = coalesce(done_by, $${params.length})` : `done_at = null, done_by = null`);
      if (!i.done) params.pop();
    }
    if (!sql.length) return { id };
    const r = await this.db.one(`update public.nx_recruitment_tasks set ${sql.join(', ')} where id = $1 returning id`, params);
    if (!r) throw notFound('Tarea');
    return { id };
  }

  async deleteTask(id: string) {
    const r = await this.db.one(`delete from public.nx_recruitment_tasks where id = $1 returning id`, [id]);
    if (!r) throw notFound('Tarea');
    return { ok: true };
  }

  /** Creates one task per step of kit.plan; day 1 is `start`. */
  async loadPlan(admin: RequestUser, start: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || Number.isNaN(Date.parse(start))) throw badRequest('PROSPECT_DATE_INVALID', 'Fecha no válida.');
    const kit: RecruitmentKit = await this.settings.get('recruitment.kit');
    if (!kit.plan.length) throw badRequest('RECRUITMENT_PLAN_EMPTY', 'El plan no tiene pasos. Agrégalos en Ajustes.');
    await this.db.tx(async (c) => {
      for (const p of kit.plan)
        await this.db.exec(
          `insert into public.nx_recruitment_tasks (title, description, due_date, channel_id, template_id, created_by) values ($1,$2,$3,$4,$5,$6)`,
          [p.title, p.description || null, addDays(start, p.day - 1), p.channelId, p.templateId, admin.id],
          c,
        );
    });
    return { created: kit.plan.length };
  }
}

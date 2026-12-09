import { Injectable } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { SettingsService } from '../settings/settings.service';
import type { RequestUser } from '../auth/auth';
import { soldSellerOrder } from '../common/sales-sql';
import { channelLink, normalizeRecruitmentKit, RecruitmentKit } from './recruitment-kit';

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
}

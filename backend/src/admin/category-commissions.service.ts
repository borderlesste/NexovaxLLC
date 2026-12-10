import { Injectable, Logger } from '@nestjs/common';
import { PoolClient } from 'pg';
import { DbService } from '../db/db.service';
import { RequestUser } from '../auth/auth';
import { conflict, notFound } from '../common/errors';
import { parseSellerCommission, SellerCommissionInput, SellerCommissionVersion, versionState } from './seller-commission';

/**
 * Platform commission by category (Admin → Comisiones y payouts → Comisiones por categoría).
 *
 * Each category with its own rate is one PLATFORM_COMMISSION rule group scoped to the category (checkout already
 * resolves it through get_business_rule_candidates). Precedence, most specific first, as checkout orders them:
 *   product/variant > store's own rate (SELLER) > category (CATEGORY) > global commission.
 * With «incluir subcategorías» the rate also covers every category below it; when a subcategory has its own rate,
 * the closest one wins: the group priority is the category depth, and checkout orders equal scopes by priority.
 * Versions are never edited: a new rate is a new version (who and when, kept in the rule history), and an end
 * date makes the category fall back to the parent's rate or to the global commission by itself.
 */
export const categoryCommissionGroupCode = (categoryId: string) => `NX-CATEGORY-COMMISSION-${categoryId.replace(/-/g, '').toUpperCase()}`;

export type CategoryCommissionInput = SellerCommissionInput & { includeDescendants?: boolean };

const CATEGORY_TREE = `with recursive tree as (
    select c.id, c.parent_id, c.name, c.status, 1 as depth, c.name::text as path, array[c.sort_order, 0] as ord
      from public.categories c where c.parent_id is null and c.archived_at is null
    union all
    select c.id, c.parent_id, c.name, c.status, t.depth + 1, t.path || ' › ' || c.name, t.ord || array[c.sort_order, 0]
      from public.categories c join tree t on t.id = c.parent_id where c.archived_at is null and t.depth < 10)`;

@Injectable()
export class CategoryCommissionsService {
  private readonly logger = new Logger(CategoryCommissionsService.name);

  constructor(private readonly db: DbService) {}

  private globalRate() {
    return this.db
      .one<{ rate: string }>(
        `select d.percentage_rate::text as rate from public.get_business_rule_candidates('PLATFORM_COMMISSION', null, null, null, null, now()) cand
           join public.commission_rule_definitions d on d.rule_version_id = cand.rule_version_id
          where cand.scope_type_code = 'GLOBAL' order by cand.priority desc limit 1`,
      )
      .then((r) => (r ? Number(r.rate) : null));
  }

  /** Every category (as a tree, for the picker), the ones with their own rate, and the rate each one really pays today. */
  async list() {
    const [globalRate, cats, rules] = await Promise.all([
      this.globalRate(),
      this.db.many(`${CATEGORY_TREE} select id, parent_id, name, status, depth, path from tree order by ord, name limit 2000`),
      this.db.many<SellerCommissionVersion & { category_id: string; include_desc: boolean }>(
        `select g.scope_category_id as category_id, g.include_category_descendants as include_desc, v.id, d.percentage_rate::text as rate, v.status,
                v.effective_from, v.effective_to, v.notes, coalesce(up.display_name, u.email::text) as by
           from public.business_rule_groups g
           join public.business_rule_versions v on v.rule_group_id = g.id and v.status in ('ACTIVE','SCHEDULED','SUPERSEDED','EXPIRED')
           join public.commission_rule_definitions d on d.rule_version_id = v.id
           left join public.users u on u.id = v.created_by left join public.user_profiles up on up.user_id = u.id
          where g.rule_type_code = 'PLATFORM_COMMISSION' and g.scope_type_code = 'CATEGORY' and g.status = 'ACTIVE'
          order by v.effective_from desc, v.version_number desc`,
      ),
    ]);
    const byCat = new Map<string, { includeDescendants: boolean; history: any[] }>();
    for (const r of rules) {
      const e = byCat.get(r.category_id) ?? { includeDescendants: r.include_desc, history: [] };
      if (e.history.length < 10)
        e.history.push({ id: r.id, rate: Number(r.rate), from: r.effective_from, until: r.effective_to, note: r.notes, by: r.by ?? null, state: versionState(r) });
      byCat.set(r.category_id, e);
    }
    const node = new Map(cats.map((c) => [c.id, c]));
    const own = (id: string) => byCat.get(id)?.history.find((h) => h.state === 'CURRENT') ?? null;
    /** Same resolution as checkout for a product of this category (store/product rates aside). */
    const effective = (id: string): { rate: number | null; from: 'CATEGORY' | 'PARENT' | 'GLOBAL'; sourceId: string | null } => {
      const mine = own(id);
      if (mine) return { rate: mine.rate, from: 'CATEGORY', sourceId: id };
      for (let p = node.get(id)?.parent_id; p; p = node.get(p)?.parent_id) {
        const up = own(p);
        if (up && byCat.get(p)!.includeDescendants) return { rate: up.rate, from: 'PARENT', sourceId: p };
      }
      return { rate: globalRate, from: 'GLOBAL', sourceId: null };
    };
    const categories = cats.map((c) => {
      const e = effective(c.id);
      return { id: c.id, parentId: c.parent_id, name: c.name, path: c.path, depth: c.depth, status: c.status, effectiveRate: e.rate, rateFrom: e.from, rateSourceId: e.sourceId };
    });
    const withRules = [...byCat.entries()]
      .filter(([id]) => node.has(id))
      .map(([id, e]) => {
        const current = own(id);
        const scheduled = e.history.find((h) => h.state === 'SCHEDULED') ?? null;
        return { categoryId: id, path: node.get(id)!.path, includeDescendants: e.includeDescendants, current, scheduled, history: e.history };
      })
      .filter((r) => r.current || r.scheduled || r.history.length)
      .sort((a, b) => a.path.localeCompare(b.path));
    return { globalRate, categories, rules: withRules, precedence: ['PRODUCT', 'SELLER', 'CATEGORY', 'GLOBAL'] };
  }

  /** Gives the category its own commission from now on (a new version), optionally until a date. */
  async set(admin: RequestUser, categoryId: string, input: CategoryCommissionInput) {
    const { rate, until, note } = parseSellerCommission(input);
    const includeDescendants = input.includeDescendants !== false;
    await this.db.tx(async (c) => {
      const cat = await this.db.one(`select id, name from public.categories where id = $1 and archived_at is null for share`, [categoryId], c);
      if (!cat) throw notFound('Categoría');
      let g = await this.group(categoryId, c);
      if (!g)
        g = await this.db.one<{ id: string }>(
          `insert into public.business_rule_groups (rule_type_code, code, name, description, scope_type_code, scope_category_id, include_category_descendants, priority, application_mode, created_by)
           values ('PLATFORM_COMMISSION',$1,'Comisión de la categoría','Sustituye a la comisión global para los productos de esta categoría mientras está vigente.','CATEGORY',$2,$3,0,'EXCLUSIVE',$4) returning id`,
          [categoryCommissionGroupCode(categoryId), categoryId, includeDescendants, admin.id],
          c,
        );
      else await this.db.exec(`update public.business_rule_groups set include_category_descendants = $2, updated_at = now() where id = $1`, [g.id, includeDescendants], c);
      const v = await this.db.one<{ id: string }>(
        `select (public.create_business_rule_version($1,$2,'{}'::jsonb,$3,'APPLICATION','Comisión de la categoría desde administración',null)).id as id`,
        [g!.id, admin.id, note],
        c,
      );
      await this.db.exec(
        `insert into public.commission_rule_definitions (rule_version_id, calculation_type, calculation_base_code, percentage_rate, rounding_mode)
         values ($1,'PERCENTAGE','PRODUCT_AFTER_DISCOUNT',$2,'ROUND_HALF_UP')`,
        [v!.id, rate.toFixed(4)],
        c,
      );
      await this.db.exec(`select public.publish_business_rule_version($1,$2,now(),'APPLICATION','Comisión de la categoría desde administración',null)`, [v!.id, admin.id], c);
      if (until) await this.db.exec(`update public.business_rule_versions set effective_to = $2, updated_by = $3 where id = $1`, [v!.id, until.toISOString(), admin.id], c);
      await this.syncPriorities(c);
    });
    this.logger.log(`category ${categoryId}: commission ${(rate * 100).toFixed(2)} %${until ? ` until ${until.toISOString()}` : ''}${includeDescendants ? ' (with subcategories)' : ''} by ${admin.id}`);
    return this.list();
  }

  /** Ends the category's own commission now: its products pay the parent's rate or the global one again. */
  async end(admin: RequestUser, categoryId: string) {
    await this.db.tx(async (c) => {
      const ended = await this.db.many(
        `update public.business_rule_versions v set effective_to = now(), updated_by = $2
           from public.business_rule_groups g
          where g.id = v.rule_group_id and g.rule_type_code = 'PLATFORM_COMMISSION' and g.scope_type_code = 'CATEGORY' and g.scope_category_id = $1
            and v.status = 'ACTIVE' and v.effective_from < now() and (v.effective_to is null or v.effective_to > now())
          returning v.id`,
        [categoryId, admin.id],
        c,
      );
      if (!ended.length) throw conflict('CATEGORY_COMMISSION_NONE', 'Esta categoría no tiene una comisión propia vigente.');
    });
    this.logger.log(`category ${categoryId}: own commission ended by ${admin.id}`);
    return this.list();
  }

  private group(categoryId: string, c: PoolClient) {
    return this.db.one<{ id: string }>(
      `select id from public.business_rule_groups where rule_type_code = 'PLATFORM_COMMISSION' and scope_type_code = 'CATEGORY' and scope_category_id = $1 for update`,
      [categoryId],
      c,
    );
  }

  /** Deeper category = higher priority, so a subcategory's own rate beats its parent's (categories can be moved). */
  private async syncPriorities(c: PoolClient) {
    await this.db.exec(
      `with recursive depth as (
          select id, 1 as d from public.categories where parent_id is null
          union all select c.id, depth.d + 1 from public.categories c join depth on depth.id = c.parent_id where depth.d < 20)
       update public.business_rule_groups g set priority = depth.d, updated_at = now()
         from depth where g.scope_category_id = depth.id and g.rule_type_code = 'PLATFORM_COMMISSION' and g.scope_type_code = 'CATEGORY' and g.priority <> depth.d`,
      [],
      c,
    );
  }

  /** Category rates in force, for the stores (Vendedor → Finanzas). */
  async activeRates() {
    const rows = await this.db.many(
      `${CATEGORY_TREE}
       select t.path, g.include_category_descendants as include_desc, d.percentage_rate::text as rate, v.effective_to
         from public.business_rule_groups g
         join public.business_rule_versions v on v.rule_group_id = g.id and v.status = 'ACTIVE' and v.effective_from <= now() and (v.effective_to is null or v.effective_to > now())
         join public.commission_rule_definitions d on d.rule_version_id = v.id
         join tree t on t.id = g.scope_category_id
        where g.rule_type_code = 'PLATFORM_COMMISSION' and g.scope_type_code = 'CATEGORY' and g.status = 'ACTIVE'
        order by t.ord, t.path limit 200`,
    );
    return rows.map((r) => ({ category: r.path, rate: Number(r.rate), includesSubcategories: r.include_desc, until: r.effective_to }));
  }
}

-- «También te puede interesar» kept showing the same products (2026-12-20): with little traffic, a few
-- visitors who open dozens of products produced every «viewed together» pair, and one shared visit was
-- enough to relate two products. Co-views are now cleaner:
--   * staff (admin, moderators, support) browsing the shop are not shoppers: their views don't count;
--   * a visitor who opened many products says little about each pair, so each visitor weighs
--     1 / ln(1 + products they viewed) (2 products ≈ 0.91, 40 products ≈ 0.27);
--   * two products are only related when at least p_min_viewers different people viewed both
--     (Admin → Configuración → General → Catálogo → «Personas mínimas para relacionar dos productos»).
-- Views of a seller's own store were already never recorded (analytics.service.ts).
-- Run it before the Render deploy: the API's 6-hourly rebuild now calls the two-argument version.

drop function if exists public.nx_rebuild_recommendations(integer);

create or replace function public.nx_rebuild_recommendations(p_days integer default 90, p_min_viewers integer default 2)
returns jsonb language plpgsql set search_path = pg_catalog, public as $function$
declare n_pop integer; n_view integer; n_buy integer;
        d integer := greatest(least(p_days, 365), 7);
        m integer := greatest(least(coalesce(p_min_viewers, 2), 10), 1);
begin
  -- Popularity: last 14 days of engagement plus 30 days of sales.
  delete from public.nx_product_popularity;
  insert into public.nx_product_popularity (product_id, score)
  select p.id,
         coalesce((select sum(s.views + 3 * s.add_to_cart + 2 * greatest(s.favorites - s.unfavorites, 0)) from public.nx_product_daily_stats s
                    where s.product_id = p.id and s.day > current_date - 14), 0)
       + 10 * coalesce((select sum(oi.quantity) from public.order_items oi join public.orders o on o.id = oi.order_id
                         where oi.product_id = p.id and o.paid_at > now() - interval '30 days' and o.lifecycle_status <> 'CANCELLED'), 0)
       + 2 * (select count(*) from public.customer_favorites cf where cf.product_id = p.id)
    from public.products p where p.status = 'ACTIVE';
  get diagnostics n_pop = row_count;

  -- Co-views: products seen by the same consented shopper (last 50 products each), weighted down for
  -- visitors who open many products, and kept only when enough different people viewed both.
  delete from public.nx_product_affinities where kind = 'CO_VIEW';
  with staff as (
    select distinct ur.user_id from public.user_roles ur join public.roles r on r.id = ur.role_id
     where r.code in ('ADMIN', 'SUPER_ADMIN', 'MODERATOR', 'SUPPORT') and r.is_active
       and ur.revoked_at is null and (ur.expires_at is null or ur.expires_at > now())),
  v as (
    select coalesce(e.user_id, e.visitor_id) as who, e.product_id, max(e.occurred_at) as at
      from public.nx_product_events e
     where e.consented and e.event_type = 'VIEW' and e.occurred_at > now() - make_interval(days => d)
       and not (e.user_id is not null and e.user_id in (select user_id from staff))
     group by 1, 2),
  recent as (select who, product_id from (select v.*, row_number() over (partition by who order by at desc) rn from v) x where rn <= 50),
  breadth as (select who, 1.0 / ln((1 + count(*))::numeric) as w from recent group by who having count(*) > 1),
  pairs as (
    select a.product_id, b.product_id as related, count(*) as viewers, sum(bw.w) as score
      from recent a join recent b on a.who = b.who and a.product_id <> b.product_id
      join breadth bw on bw.who = a.who
     group by 1, 2
    having count(*) >= m),
  ranked as (select *, row_number() over (partition by product_id order by score desc, related) rn from pairs)
  insert into public.nx_product_affinities (product_id, related_product_id, kind, score)
  select r.product_id, r.related, 'CO_VIEW', round(r.score, 4) from ranked r
    join public.products p1 on p1.id = r.product_id join public.products p2 on p2.id = r.related
   where r.rn <= 30 and round(r.score, 4) > 0;
  get diagnostics n_view = row_count;

  -- Co-purchases: products bought by the same customer (paid, not cancelled).
  delete from public.nx_product_affinities where kind = 'CO_BUY';
  with b as (
    select distinct o.customer_id as who, oi.product_id
      from public.order_items oi join public.orders o on o.id = oi.order_id
     where o.paid_at > now() - make_interval(days => d * 2) and o.lifecycle_status <> 'CANCELLED'),
  pairs as (
    select a.product_id, c.product_id as related, count(distinct a.who) as n
      from b a join b c on a.who = c.who and a.product_id <> c.product_id
     group by 1, 2),
  ranked as (select *, row_number() over (partition by product_id order by n desc, related) rn from pairs)
  insert into public.nx_product_affinities (product_id, related_product_id, kind, score)
  select product_id, related, 'CO_BUY', n from ranked where rn <= 30;
  get diagnostics n_buy = row_count;

  return jsonb_build_object('popularity', n_pop, 'coViews', n_view, 'coBuys', n_buy, 'minViewers', m);
end;
$function$;

revoke all on function public.nx_rebuild_recommendations(integer, integer) from public;
grant execute on function public.nx_rebuild_recommendations(integer, integer) to nexovax_api_runtime;

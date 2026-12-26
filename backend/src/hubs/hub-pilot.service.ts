import { Injectable } from '@nestjs/common';
import { badRequest } from '../common/errors';
import { realOrder } from '../common/live-orders';
import { DbService } from '../db/db.service';
import { MoncashPaymentsService } from '../payments/moncash-payments.service';
import { StripeService } from '../payments/stripe.service';
import { SettingsService } from '../settings/settings.service';
import { TaxService } from '../tax/tax.service';
import { HUB_PACKAGE_OPEN, HUB_TAKES_PART } from './hub-delivery';
import { HubDeliveryService } from './hub-delivery.service';
import { HUB_COUNTRIES, HubCountry, hubRef } from './hub-program';

export type HubPilotState = 'CLOSED' | 'PREPARING' | 'OPEN';
/** What must be right before buyers of a country can choose a Hub. */
export const HUB_PILOT_CHECKS = ['DATABASE', 'REFUNDS', 'PROCESSOR', 'LEGAL', 'REHEARSAL', 'CARD', 'MONCASH', 'DESTINATION', 'HUBS', 'STORES'] as const;
export type HubPilotCheck = (typeof HUB_PILOT_CHECKS)[number];
/** MonCash is needed only in Haiti. */
export const hubPilotChecks = (country: string) => HUB_PILOT_CHECKS.filter((c) => c !== 'MONCASH' || country === 'HT');

/** Admin → Hubs → Piloto: what is missing to open a country, which of its Hubs take part and how it is going. Read only. */
@Injectable()
export class HubPilotService {
  constructor(
    private readonly db: DbService,
    private readonly settings: SettingsService,
    private readonly delivery: HubDeliveryService,
    private readonly stripe: StripeService,
    private readonly taxes: TaxService,
    private readonly moncash: MoncashPaymentsService,
  ) {}

  async overview(wanted?: string) {
    const country = (wanted ?? HUB_COUNTRIES[0]).toUpperCase() as HubCountry;
    if (!HUB_COUNTRIES.includes(country)) throw badRequest('COUNTRY_INVALID', 'Selecciona un país válido.');
    const database = await this.delivery.moneyReady();
    const [s, money, program, geo, currency, tax] = await Promise.all([
      this.delivery.config(), this.settings.get('hubs.money'), this.settings.get('hubs.program'), this.settings.get('geo.delivery'), this.settings.currency(), this.taxes.forCountry(country),
    ]);
    const moncash = await this.moncash.active();
    const taxed = tax.calculationProvider === 'STRIPE_TAX' || Number(tax.rate) > 0;
    const taxOnFee = taxed && (tax.calculationProvider === 'STRIPE_TAX' || tax.appliesToShipping);
    const [hubs, refunds] = await Promise.all([database ? this.hubs(country, s.pilotHubs) : [], this.refundsShippingTax()]);
    const taking = hubs.filter((h) => h.takesPart);
    const biggest = taking.length ? Math.max(...taking.map((h) => h.maxPackageValue)) : program.maxPackageValue;
    const stores = database ? await this.stores(country, currency, biggest) : { ready: 0, products: 0, missing: 0 };
    const offered = (geo?.countries ?? []).map((c: string) => c.toUpperCase());
    const ok: Record<HubPilotCheck, boolean> = {
      DATABASE: database,
      REFUNDS: refunds || !taxOnFee,
      PROCESSOR: money.checks.processor,
      LEGAL: money.checks.legal,
      REHEARSAL: money.checks.rehearsal,
      CARD: this.stripe.enabled && this.stripe.environment === 'LIVE',
      MONCASH: moncash?.environment === 'LIVE' && moncash.countries.includes(country),
      DESTINATION: !offered.length || offered.includes(country),
      HUBS: taking.some((h) => h.payout),
      STORES: stores.ready > 0,
    };
    return {
      country,
      state: (s.countries.includes(country) ? 'OPEN' : s.prepareCountries.includes(country) ? 'PREPARING' : 'CLOSED') as HubPilotState,
      checks: hubPilotChecks(country).map((code) => ({ code, ok: ok[code] })),
      canOpen: hubPilotChecks(country).every((c) => ok[c]),
      cardOnly: s.cardOnly,
      currency,
      /** Limits a new Hub starts with: a pilot should not go above them. */
      limits: { maxPackageValue: program.maxPackageValue, maxHeldValue: program.maxHeldValue },
      tax: taxed ? { name: tax.taxName, percent: Number((Number(tax.rate) * 100).toFixed(4)), onFee: taxOnFee, provider: tax.calculationProvider } : null,
      hubs,
      ...(database && s.pilotHubs.length ? await this.rest(country, s.pilotHubs) : { pilotElsewhere: [], pilotPaused: [] }),
      stores,
      results: database ? await this.results(country) : null,
    };
  }

  /** Active Hubs of the country. With none in the pilot list, all of them take part. */
  private async hubs(country: HubCountry, pilot: string[]) {
    const rows = await this.db.many(
      `select h.id, h.application_id, h.public_number, h.name, h.city, h.currency_code, h.max_package_value, h.max_held_value, h.capacity_packages,
              ${HUB_TAKES_PART('h', '$2')} as takes_part,
              exists (select 1 from public.nx_affiliate_payout_profiles p where p.user_id = h.user_id) as payout,
              (select count(*)::int from public.nx_hub_packages k where k.hub_id = h.id and k.status = any($3::text[])) as open
         from public.nx_hubs h where h.country_code = $1 and h.status = 'ACTIVE' order by h.city, h.name limit 200`,
      [country, pilot, HUB_PACKAGE_OPEN],
    );
    return rows.map((h: any) => ({
      id: h.id as string, applicationId: h.application_id as string, number: hubRef(h.public_number), name: h.name as string, city: h.city as string, currency: h.currency_code as string,
      maxPackageValue: Number(h.max_package_value), maxHeldValue: Number(h.max_held_value), capacity: h.capacity_packages as number, open: h.open as number,
      takesPart: h.takes_part as boolean, payout: h.payout as boolean,
    }));
  }

  /** Hubs of the pilot list that this page does not show (other countries, suspended ones): they stay when it changes. */
  private async rest(country: HubCountry, pilot: string[]) {
    const rows = await this.db.many<{ id: string; here: boolean }>(`select id, country_code = $1 as here from public.nx_hubs where id = any($2::uuid[]) and (country_code <> $1 or status = 'SUSPENDED')`, [country, pilot]);
    const ids = (here: boolean) => rows.filter((h) => h.here === here).map((h) => h.id);
    return { pilotElsewhere: ids(false), pilotPaused: ids(true) };
  }

  /** Stores that ship from the country: the ones with something a Hub can take today, and the ones that did not say any size yet. */
  private async stores(country: HubCountry, currency: string, maxValue: number) {
    const r = await this.db.one<{ ready: number; products: number; missing: number }>(
      `with s as (
         select s.id from public.sellers s where s.status = 'ACTIVE'
            and exists (select 1 from public.seller_ship_from_addresses a where a.seller_id = s.id and a.status = 'ACTIVE' and a.country_code = $1)
            and exists (select 1 from public.products p where p.seller_id = s.id and p.status = 'ACTIVE' and p.requires_shipping)
       ), fits as (
         select p.id, p.seller_id from s join public.products p on p.seller_id = s.id and p.status = 'ACTIVE' and p.requires_shipping join public.nx_product_hub_size z on z.product_id = p.id
          where exists (
            select 1 from public.product_variants v join public.variant_price_versions c on c.variant_id = v.id and c.status = 'ACTIVE' and c.currency_code = $2 and c.amount <= $3
              join public.inventory_items i on i.variant_id = v.id and i.status = 'ACTIVE' and i.available_to_sell > 0
              join public.inventory_locations il on il.id = i.location_id and il.status = 'ACTIVE' and il.fulfillment_enabled
              join public.seller_ship_from_addresses sf on sf.id = il.ship_from_address_id and sf.country_code = $1
             where v.product_id = p.id and v.status = 'ACTIVE')
       )
       select (select count(distinct seller_id)::int from fits) as ready, (select count(*)::int from fits) as products,
              (select count(*)::int from s where not exists (select 1 from public.nx_product_hub_size z where z.seller_id = s.id)) as missing`,
      [country, currency, maxValue],
    );
    return r!;
  }

  /** Since the first package of the country. Purchases made with test cards do not count. */
  private async results(country: HubCountry) {
    const r = await this.db.one(
      `with k as (select k.* from public.nx_hub_packages k join public.nx_hubs h on h.id = k.hub_id where h.country_code = $1 and k.status <> 'CANCELLED' and ${realOrder('k.order_id')})
       select count(*)::int as total,
              count(*) filter (where status in ('CREATED','SENT'))::int as coming,
              count(*) filter (where status in ('AT_HUB','TO_RETURN'))::int as stored,
              count(*) filter (where status = 'DELIVERED')::int as delivered,
              count(*) filter (where status = 'RETURNED')::int as returned,
              count(*) filter (where status = 'LOST')::int as lost,
              count(*) filter (where condition = 'DAMAGED')::int as damaged,
              count(*) filter (where exists (select 1 from public.nx_hub_package_events e where e.package_id = k.id and e.action = 'LOCK'))::int as locked,
              round((avg(extract(epoch from received_at - sent_at)) filter (where received_at is not null) / 3600)::numeric, 1)::float as "hoursToHub",
              round((avg(extract(epoch from delivered_at - received_at)) filter (where delivered_at is not null) / 3600)::numeric, 1)::float as "hoursToBuyer",
              coalesce((select sum(e.fee) from public.nx_hub_earnings e where e.package_id in (select id from k)), 0)::text as fees,
              coalesce((select sum(e.hub_amount) from public.nx_hub_earnings e where e.package_id in (select id from k)), 0)::text as "hubPart",
              coalesce((select sum(e.platform_amount) from public.nx_hub_earnings e where e.package_id in (select id from k)), 0)::text as "platformPart"
         from k`,
      [country],
    );
    return r?.total ? r : null;
  }

  /** Migration 20261224210000 ran: a purchase whose shipping carried tax can be refunded. */
  private async refundsShippingTax() {
    const r = await this.db.one<{ ok: boolean }>(
      `select coalesce((select position('versioned OR NOT EXISTS' in p.prosrc) > 0 from pg_proc p where p.oid = to_regprocedure('public.guard_tax_refund_lifecycle()')), true) as ok`,
    );
    return r!.ok;
  }
}

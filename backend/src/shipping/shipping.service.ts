import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { PoolClient } from 'pg';
import { DbService } from '../db/db.service';
import { rateCoversRoute, SettingsService } from '../settings/settings.service';
import { AppError, conflict, notFound } from '../common/errors';
import { fromMinor, toMinor } from '../common/money';
import type { HubOffer } from '../hubs/hub-delivery';
import { SELLER_FREE_SHIPPING } from './free-shipping';
import { ADDRESS_PICKUP_SQL, STORE_PICKUP } from './store-pickup';
import { normalizeTrack, NormalizedTrackEvent, ShippoAddress, ShippoParcel, ShippoRate, ShippoService } from './shippo.service';
import { isDataNotice } from '../common/carrier-events';

export const SHIPPO = 'SHIPPO';
export const MARKETPLACE = 'MARKETPLACE';

export const sellerFreeShippingLabelError = () =>
  conflict('SELLER_FREE_SHIPPING_MANUAL_ONLY', 'Este envío gratuito corre por cuenta de tu tienda. Registra el envío con tu propia guía.');

/** One option the buyer can choose for a seller group. */
export interface ShippingOption {
  code: string; // SHIPPO:<servicelevel token> | FLAT:<code> | PICKUP | PICKUP:<location id> | HUB:<hub id>
  provider: 'SHIPPO' | 'MARKETPLACE';
  carrierCode: string;
  carrierName: string;
  serviceToken: string;
  serviceName: string;
  description: string;
  amount: string; // in checkout currency
  currency: string;
  estimatedDays: number | null;
  providerRateId: string | null;
  providerShipmentId: string | null;
  providerAmount: string | null;
  providerCurrency: string | null;
  attributes: string[];
  carrierLogo: string | null;
  /** Shippo carrier account behind the rate (used to skip carriers that can't issue labels). */
  carrierAccountId?: string | null;
  /** Delivery to a pickup point («Hub»): the place, so the buyer can choose it. */
  hub?: HubOffer | null;
  /** One address of the store the buyer can collect at. Never its street: that is shown after paying. */
  point?: PickupPoint | null;
}

export interface PickupPoint {
  locationId: string;
  city: string;
  region: string | null;
  countryCode: string;
  hours: string | null;
  /** 1, 2… when the store has several in the same city; otherwise null. */
  number: number | null;
}

/** Shippo rejects labels from carrier accounts whose registration isn't finished. */
const REGISTRATION_ERROR = /(not yet registered|registration is not complete|registration_error|activate account|accept the terms|terms and conditions|account (is )?(not active|inactive|disabled|suspended))/i;

export interface OriginAddress {
  id: string;
  contact_name: string;
  company_name: string | null;
  line1: string;
  line2: string | null;
  city: string;
  region: string | null;
  postal_code: string | null;
  country_code: string;
  phone: string | null;
  /** The store hands orders over here; undefined = yes. */
  pickup_enabled?: boolean;
}

/** Columns of an OriginAddress, from seller_ship_from_addresses `a`. */
export const ORIGIN_COLUMNS = `a.id, a.contact_name, a.company_name, a.line1, a.line2, a.city, a.region, a.postal_code, a.country_code, a.phone, ${ADDRESS_PICKUP_SQL('a')} as pickup_enabled`;

export interface DestinationAddress {
  recipient_name: string;
  company_name?: string | null;
  line1: string;
  line2?: string | null;
  city: string;
  region?: string | null;
  postal_code?: string | null;
  country_code: string;
  phone?: string | null;
}

export interface Parcel {
  weightKg: string;
  length: string;
  width: string;
  height: string;
}

/** Manual carriers a seller can pick when not buying a Shippo label; `shippo` = Shippo carrier token for automatic tracking. */
export const CARRIERS: { code: string; name: string; shippo?: string }[] = [
  { code: 'USPS', name: 'USPS', shippo: 'usps' },
  { code: 'UPS', name: 'UPS', shippo: 'ups' },
  { code: 'FEDEX', name: 'FedEx', shippo: 'fedex' },
  { code: 'DHL_EXPRESS', name: 'DHL Express', shippo: 'dhl_express' },
  { code: 'CANADA_POST', name: 'Canada Post', shippo: 'canada_post' },
  { code: 'ROYAL_MAIL', name: 'Royal Mail', shippo: 'royal_mail' },
  { code: 'CORREOS', name: 'Correos (España)', shippo: 'correos' },
  { code: 'DEUTSCHE_POST', name: 'Deutsche Post', shippo: 'deutsche_post' },
  { code: 'ESTAFETA', name: 'Estafeta' },
  { code: 'SERVIENTREGA', name: 'Servientrega' },
  { code: 'VIMENCA', name: 'Vimenca Courier' },
  { code: 'OWN_DELIVERY', name: 'Entrega propia del vendedor' },
  { code: 'PICKUP', name: 'Retiro en tienda' },
  { code: 'OTHER', name: 'Otra transportadora' },
];

const RATE_TTL_MS = 20 * 60_000;
const MAX_SHIPPO_OPTIONS = 6;

/**
 * Shipping options, labels and tracking.
 * - Live carrier rates from Shippo when enabled and the route is served.
 * - Marketplace flat rates (settings `shipping.rates`) as fallback.
 * - Store pickup when origin and destination are in the same country.
 */
@Injectable()
export class ShippingService {
  private readonly logger = new Logger(ShippingService.name);
  private readonly cache = new Map<string, { at: number; options: ShippingOption[]; messages: string[] }>();

  constructor(
    private readonly db: DbService,
    private readonly settings: SettingsService,
    private readonly shippo: ShippoService,
  ) {}

  // ------------------------------------------------------------------ carrier label capability
  private statusCache: { at: number; map: Map<string, { status: string; reason: string | null }> } | null = null;

  private async carrierStatuses() {
    if (this.statusCache && Date.now() - this.statusCache.at < 30_000) return this.statusCache.map;
    const rows = await this.db.many<{ carrier_account_id: string; status: string; reason: string | null }>(
      `select carrier_account_id, status, reason from public.shipping_carrier_status where environment = $1`, [this.shippo.testMode ? 'TEST' : 'LIVE']);
    this.statusCache = { at: Date.now(), map: new Map(rows.map((r) => [r.carrier_account_id, { status: r.status, reason: r.reason }])) };
    return this.statusCache.map;
  }

  async setCarrierStatus(accountId: string, carrier: string, name: string | null, status: 'UNKNOWN' | 'OK' | 'BLOCKED', reason: string | null) {
    await this.db.exec(
      `insert into public.shipping_carrier_status (carrier_account_id, carrier, carrier_name, environment, status, reason, checked_at)
       values ($1,$2,$3,$4,$5,$6,now())
       on conflict (carrier_account_id) do update set status = excluded.status, reason = excluded.reason, carrier_name = coalesce(excluded.carrier_name, shipping_carrier_status.carrier_name), checked_at = now()`,
      [accountId, carrier, name, this.shippo.testMode ? 'TEST' : 'LIVE', status, reason?.slice(0, 500) ?? null],
    );
    this.statusCache = null;
  }

  /** Records what a label attempt tells about the carrier account (registration errors block it). */
  private async learnFromLabel(rate: ShippoRate, ok: boolean, messages: string[]) {
    if (!rate.carrier_account) return;
    const carrier = rate.provider.toLowerCase().replace(/[^a-z0-9]+/g, '_');
    if (ok) return this.setCarrierStatus(rate.carrier_account, carrier, rate.provider, 'OK', null);
    const reg = messages.find((m) => REGISTRATION_ERROR.test(m));
    if (reg) {
      this.logger.warn(`Carrier ${rate.provider} (${rate.carrier_account}) blocked: ${reg.slice(0, 160)}`);
      await this.setCarrierStatus(rate.carrier_account, carrier, rate.provider, 'BLOCKED', reg);
    }
  }

  /**
   * Test mode only (test labels are free): buys one test label per carrier account
   * not checked yet, on the same route, to learn whether it can really issue labels.
   */
  private async probeCarriers(origin: OriginAddress, dest: DestinationAddress, parcel: Parcel, rates: ShippoRate[]) {
    if (!this.shippo.testMode) return;
    const statuses = await this.carrierStatuses();
    const pending = [...new Map(rates.filter((r) => r.carrier_account && !statuses.has(r.carrier_account)).map((r) => [r.carrier_account, r])).values()];
    if (!pending.length) return;
    const work = (async () => {
      let customsDeclarationId: string | undefined;
      const US_AREA = new Set(['US', 'PR', 'VI', 'GU', 'AS', 'MP']);
      if (origin.country_code !== dest.country_code && !(US_AREA.has(origin.country_code) && US_AREA.has(dest.country_code)))
        customsDeclarationId = await this.shippo.customsDeclaration({
          signer: origin.contact_name || 'Seller',
          reference: 'NX-PROBE',
          eelPfc: origin.country_code === 'US' ? 'NOEEI_30_37_a' : null,
          items: [{ description: 'Cotton t-shirt', quantity: 1, net_weight: Number(parcel.weightKg).toFixed(3), mass_unit: 'kg', value_amount: '10.00', value_currency: 'USD',
                    origin_country: origin.country_code, sku_code: 'NXPROBE', manufacturer_code: 'NEXOVAX' }],
        });
      // Same sender data as a real label (USPS requires the sender's e-mail).
      const senderEmail = (await this.db.one<{ email: string }>(
        `select coalesce(ssp.support_email, u.email::text) as email from public.seller_ship_from_addresses sfa
           join public.sellers s on s.id = sfa.seller_id join public.users u on u.id = s.owner_user_id
           left join public.seller_store_profiles ssp on ssp.seller_id = s.id where sfa.id = $1`, [origin.id]))?.email;
      const probe = await this.shippo.shipment(ShippingService.toShippoAddress(origin, senderEmail), ShippingService.toShippoAddress(dest), ShippingService.shippoParcel(parcel), { customsDeclarationId, reference: 'NX-PROBE' });
      await Promise.all(
        pending.map(async (p) => {
          const rate = probe.rates.find((r) => r.carrier_account === p.carrier_account);
          if (!rate) return;
          const tx = await this.shippo.buyLabel(rate.object_id, 'NX-PROBE').catch((e) => ({ status: 'ERROR', trackingNumber: null, messages: [String(e?.details?.provider ?? e?.message ?? '')] }) as any);
          const ok = tx.status === 'SUCCESS' && !!tx.trackingNumber;
          await this.learnFromLabel(rate, ok, tx.messages ?? []);
          // inconclusive (route/customs specific): remember it was checked so it isn't probed on every quote
          if (!ok && !(tx.messages ?? []).some((m: string) => REGISTRATION_ERROR.test(m)))
            await this.setCarrierStatus(rate.carrier_account, rate.provider.toLowerCase(), rate.provider, 'UNKNOWN', (tx.messages ?? [])[0] ?? tx.status);
        }),
      );
    })();
    await Promise.race([work.catch((e) => this.logger.warn(`Carrier probe failed: ${e?.message}`)), new Promise((res) => setTimeout(res, 25_000))]);
  }

  /** Carrier accounts of the Shippo account with what we know about their label capability (admin). */
  async carrierAccounts() {
    const accounts = await this.shippo.carrierAccounts();
    const st = await this.carrierStatuses();
    return accounts.map((a) => ({ id: a.object_id, carrier: a.carrier, name: a.carrier_name ?? a.carrier, active: a.active, status: st.get(a.object_id)?.status ?? 'UNKNOWN', reason: st.get(a.object_id)?.reason ?? null }));
  }

  async recheckCarrier(accountId: string) {
    await this.db.exec(`delete from public.shipping_carrier_status where carrier_account_id = $1 and environment = $2`, [accountId, this.shippo.testMode ? 'TEST' : 'LIVE']);
    this.statusCache = null;
    this.cache.clear();
    return { ok: true };
  }

  get shippoEnabled() {
    return this.shippo.enabled;
  }

  /** Converts a stored weight to kg. Legacy rows may be in g, oz or lb (any case); a missing unit is kg. */
  static toKg(value: unknown, unit?: string | null) {
    const KG_PER: Record<string, number> = { kg: 1, g: 0.001, oz: 0.028349523125, lb: 0.45359237 };
    const u = String(unit ?? 'kg').trim().toLowerCase().replace(/^lbs$/, 'lb').replace(/^(gr|grams?)$/, 'g').replace(/^(ounces?)$/, 'oz');
    return Number(value) * (KG_PER[u] ?? 1);
  }

  /**
   * Shippo customs lines for the units inside ONE parcel. Shippo reads net_weight and value_amount as the
   * line TOTAL (quantity x unit), so both are multiplied by the units of that line in this parcel.
   * Money is summed in cents to avoid float drift.
   */
  static customsLines(fromCountry: string, items: any[]) {
    const alnum = (v: unknown, max: number) => String(v ?? '').normalize('NFD').replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, max);
    let declaredCents = 0;
    const lines = items
      .filter((i) => Number(i.qty) > 0)
      .map((i) => {
        const qty = Math.trunc(Number(i.qty));
        const unitKg = i.weight_value ? ShippingService.toKg(i.weight_value, i.weight_unit) : 0.5;
        const lineCents = Math.round(Number(i.unit_price ?? 0) * 100) * qty;
        declaredCents += lineCents;
        const hs = String(i.hs_code ?? '').replace(/\D/g, '');
        return {
          description: String(i.title).slice(0, 100),
          quantity: qty,
          net_weight: Math.max(unitKg * qty, 0.001).toFixed(3),
          mass_unit: 'kg' as const,
          value_amount: (lineCents / 100).toFixed(2),
          value_currency: i.currency_code,
          origin_country: /^[A-Z]{2}$/.test(i.country_of_origin_code ?? '') ? i.country_of_origin_code : fromCountry,
          sku_code: alnum(i.sku, 30) || undefined,
          manufacturer_code: alnum(i.brand, 20) || alnum(i.seller_slug, 20) || undefined,
          ...(hs.length >= 6 ? { tariff_number: hs.slice(0, 10) } : {}),
        };
      });
    return { lines, declared: declaredCents / 100 };
  }

  static parcelFor(items: { weight_value?: any; weight_unit?: string; length_value?: any; width_value?: any; height_value?: any; dimension_unit?: string; qty: number }[]): Parcel {
    let weight = 0;
    let length = 0, width = 0, height = 0;
    for (const a of items) {
      const w = a.weight_value ? ShippingService.toKg(a.weight_value, a.weight_unit) : 0.5;
      weight += w * a.qty;
      const f = a.dimension_unit === 'mm' ? 0.1 : a.dimension_unit === 'm' ? 100 : a.dimension_unit === 'in' ? 2.54 : 1;
      length = Math.max(length, a.length_value ? Number(a.length_value) * f : 30);
      width = Math.max(width, a.width_value ? Number(a.width_value) * f : 20);
      height += (a.height_value ? Number(a.height_value) * f : 10) * a.qty;
    }
    return { weightKg: Math.max(weight, 0.1).toFixed(3), length: length.toFixed(1), width: width.toFixed(1), height: Math.min(Math.max(height, 1), 200).toFixed(1) };
  }

  static toShippoAddress(a: OriginAddress | DestinationAddress, email?: string | null): ShippoAddress {
    const o = a as any;
    return {
      name: (o.contact_name ?? o.recipient_name ?? '').slice(0, 64),
      company: o.company_name ?? undefined,
      street1: o.line1,
      street2: o.line2 ?? undefined,
      city: o.city,
      state: o.region ?? undefined,
      zip: o.postal_code ?? undefined,
      country: o.country_code,
      phone: o.phone ?? undefined,
      email: email ?? undefined,
    };
  }

  static shippoParcel(p: Parcel): ShippoParcel {
    return { length: p.length, width: p.width, height: p.height, distance_unit: 'cm', weight: p.weightKg, mass_unit: 'kg' };
  }

  /** US and its territories ship as domestic mail: no customs declaration. */
  static needsCustoms(fromCountry: string, toCountry: string) {
    const US_AREA = new Set(['US', 'PR', 'VI', 'GU', 'AS', 'MP']);
    return fromCountry !== toCountry && !(US_AREA.has(fromCountry) && US_AREA.has(toCountry));
  }

  /** Shippo customs declaration for the items of a parcel (SKU, brand/manufacturer, HS code, origin, EEI exemption). */
  private async customsFor(fromCountry: string, signer: string, reference: string, items: any[]) {
    const { lines, declared } = ShippingService.customsLines(fromCountry, items);
    if (!lines.length) throw conflict('CUSTOMS_NO_ITEMS', 'El paquete no tiene artículos para la declaración de aduana.');
    // US exports: exemption code below the USD 2,500 filing threshold (above it an AES ITN is required).
    let eelPfc: string | null = null;
    if (fromCountry === 'US') {
      if (declared > 2500)
        throw new AppError('CUSTOMS_ITN_REQUIRED', 'Los envíos internacionales de más de US$ 2.500 desde EE. UU. requieren un número ITN de exportación (AES). Registra este envío con guía manual.', HttpStatus.CONFLICT);
      eelPfc = 'NOEEI_30_37_a';
    }
    return this.shippo.customsDeclaration({ signer, reference, eelPfc, items: lines });
  }

  /**
   * Prepaid return label: from the customer (original destination) back to the store (original origin),
   * cheapest carrier that can issue labels. Returns the purchased transaction.
   */
  async buyReturnLabel(input: { reference: string; from: any; to: any; parcel: Parcel; items: any[]; customerEmail?: string | null; storeEmail?: string | null }) {
    if (!this.shippo.enabled) throw new AppError('SHIPPING_PROVIDER_UNAVAILABLE', 'Las etiquetas de devolución no están disponibles (Shippo no está configurado).', HttpStatus.SERVICE_UNAVAILABLE);
    const fromAddr = ShippingService.toShippoAddress(input.from, input.customerEmail);
    const toAddr = ShippingService.toShippoAddress({ ...input.to, contact_name: input.to.recipient_name ?? input.to.contact_name } as any, input.storeEmail);
    const customsId = ShippingService.needsCustoms(input.from.country_code, input.to.country_code)
      ? await this.customsFor(input.from.country_code, input.from.recipient_name || 'Customer', input.reference, input.items)
      : undefined;
    const quote = await this.shippo.shipment(fromAddr, toAddr, ShippingService.shippoParcel(input.parcel), { customsDeclarationId: customsId, reference: input.reference });
    const statuses = await this.carrierStatuses();
    const rates = quote.rates.filter((r: any) => !r.carrier_account || statuses.get(r.carrier_account)?.status !== 'BLOCKED').sort((a: any, b: any) => Number(a.amount) - Number(b.amount));
    if (!rates.length) throw new AppError('SHIPPING_NO_RATES', 'Ninguna transportadora ofrece etiqueta de devolución para esta ruta.', HttpStatus.CONFLICT, { messages: quote.messages.slice(0, 3) });
    let lastError = '';
    for (const rate of rates.slice(0, 3)) {
      const tx = await this.shippo.buyLabel(rate.object_id, input.reference).catch((e: any) => ({ status: 'ERROR', messages: [e?.message ?? 'error'] }) as any);
      await this.learnFromLabel(rate, tx.status === 'SUCCESS' && !!tx.trackingNumber, tx.messages ?? []).catch(() => undefined);
      if (tx.status === 'SUCCESS' && tx.trackingNumber && tx.labelUrl)
        return { transactionId: tx.transactionId as string, trackingNumber: tx.trackingNumber as string, trackingUrl: tx.trackingUrl as string | null, labelUrl: tx.labelUrl as string,
                 carrier: rate.provider as string, service: `${rate.provider} ${rate.servicelevel.name}`, amount: String(rate.amount), currency: String(rate.currency).toUpperCase(), test: this.shippo.testMode };
      lastError = (tx.messages ?? []).join(' | ') || tx.status;
    }
    throw new AppError('SHIPPING_LABEL_FAILED', `Shippo no pudo generar la etiqueta de devolución: ${lastError}`, HttpStatus.BAD_GATEWAY);
  }

  async originFor(sellerId: string, c?: PoolClient): Promise<OriginAddress | null> {
    return this.db.one<OriginAddress>(
      `select ${ORIGIN_COLUMNS} from public.seller_ship_from_addresses a where a.seller_id = $1 and a.status = 'ACTIVE' order by a.is_default desc, a.created_at limit 1`,
      [sellerId],
      c,
    );
  }

  private cacheKey(origin: OriginAddress, dest: DestinationAddress, parcel: Parcel, currency: string, destinationVersion: string) {
    return createHash('sha256')
      .update(JSON.stringify([origin.id, origin.line1, origin.postal_code, origin.country_code, dest.line1, dest.line2, dest.city, dest.region, dest.postal_code, dest.country_code, destinationVersion, parcel, currency]))
      .digest('hex');
  }

  /** Collecting the order at the store, or null while the marketplace has no PICKUP rate. */
  async pickupOption(city: string, currency: string): Promise<ShippingOption | null> {
    const pickup = ((await this.settings.get('shipping.rates')) ?? []).find((r) => r.code === STORE_PICKUP);
    if (!pickup) return null;
    return {
      code: STORE_PICKUP,
      provider: 'MARKETPLACE',
      carrierCode: STORE_PICKUP,
      carrierName: 'Retiro en tienda',
      serviceToken: STORE_PICKUP,
      serviceName: pickup.name,
      description: `${pickup.description} (${city})`,
      amount: fromMinor(toMinor(pickup.amount)),
      currency,
      estimatedDays: pickup.estimated_days ?? 1,
      providerRateId: null,
      providerShipmentId: null,
      providerAmount: null,
      providerCurrency: null,
      attributes: [],
      carrierLogo: null,
    };
  }

  /** All options for one seller group, cheapest first (pickup last). */
  async options(origin: OriginAddress | null, dest: DestinationAddress | null, parcel: Parcel, currency: string, destinationVersion: string): Promise<{ options: ShippingOption[]; messages: string[]; liveRates: boolean }> {
    const messages: string[] = [];
    let live: ShippingOption[] = [];
    const shippoOn = this.shippo.enabled && (await this.settings.get('shipping.shippo_enabled'));
    if (shippoOn && origin && dest) {
      const key = this.cacheKey(origin, dest, parcel, currency, destinationVersion);
      const hit = this.cache.get(key);
      if (hit && Date.now() - hit.at < RATE_TTL_MS) {
        live = hit.options;
        messages.push(...hit.messages);
      } else {
        try {
          const s = await this.shippo.shipment(ShippingService.toShippoAddress(origin), ShippingService.toShippoAddress(dest), ShippingService.shippoParcel(parcel));
          await this.probeCarriers(origin, dest, parcel, s.rates);
          live = s.rates
            .map((r): ShippingOption | null => {
              const amount = r.currency === currency ? r.amount : r.currency_local === currency ? r.amount_local : null;
              if (amount == null) return null;
              return {
                code: `SHIPPO:${r.servicelevel.token}`,
                provider: 'SHIPPO',
                carrierCode: r.provider.toUpperCase().replace(/[^A-Z0-9]+/g, '_'),
                carrierName: r.provider,
                serviceToken: r.servicelevel.token,
                serviceName: `${r.provider} ${r.servicelevel.name}`.trim(),
                description: r.duration_terms || (r.estimated_days ? `${r.estimated_days} días` : ''),
                amount: fromMinor(toMinor(amount)),
                currency,
                estimatedDays: r.estimated_days ?? null,
                providerRateId: r.object_id,
                providerShipmentId: s.shipmentId,
                providerAmount: r.amount,
                providerCurrency: r.currency,
                attributes: r.attributes ?? [],
                carrierLogo: r.provider_image_75 ?? null,
                carrierAccountId: r.carrier_account ?? null,
              };
            })
            .filter((x): x is ShippingOption => !!x)
            .sort((a, b) => Number(a.amount) - Number(b.amount));
          // keep the cheapest per service and cap the list
          const seen = new Set<string>();
          live = live.filter((o) => (seen.has(o.code) ? false : (seen.add(o.code), true))).slice(0, MAX_SHIPPO_OPTIONS);
          if (!live.length && s.messages.length) messages.push(...s.messages.slice(0, 3));
          this.cache.set(key, { at: Date.now(), options: live, messages: [...messages] });
          if (this.cache.size > 500) this.cache.delete(this.cache.keys().next().value!);
        } catch (e: any) {
          this.logger.warn(`Shippo rates unavailable: ${e?.message}`);
          messages.push('Tarifas en vivo no disponibles en este momento.');
        }
      }
    }
    // Never offer a carrier that can't issue the label the customer would pay for.
    const statuses = live.length ? await this.carrierStatuses() : new Map();
    live = live.filter((o) => !o.carrierAccountId || statuses.get(o.carrierAccountId)?.status !== 'BLOCKED');
    const out: ShippingOption[] = [...live];
    const flat = (await this.settings.get('shipping.rates')) ?? [];
    for (const r of flat) {
      if (r.code === 'PICKUP') continue;
      if (live.length) break; // carrier rates available: flat rates are only a fallback
      if (!rateCoversRoute(r, origin?.country_code, dest)) continue;
      out.push({
        code: `FLAT:${r.code}`,
        provider: 'MARKETPLACE',
        carrierCode: 'SELLER_ARRANGED',
        carrierName: 'NEXOVAX',
        serviceToken: r.code,
        serviceName: r.name,
        description: r.description,
        amount: fromMinor(toMinor(r.amount)),
        currency,
        estimatedDays: r.estimated_days ?? null,
        providerRateId: null,
        providerShipmentId: null,
        providerAmount: null,
        providerCurrency: null,
        attributes: [],
        carrierLogo: null,
      });
    }
    const pickup = origin && origin.pickup_enabled !== false && (!dest || dest.country_code === origin.country_code) ? await this.pickupOption(origin.city, currency) : null;
    if (pickup) out.push(pickup);
    if (live.length) {
      live[0].attributes = Array.from(new Set([...live[0].attributes, 'CHEAPEST']));
      const fastest = [...live].sort((a, b) => (a.estimatedDays ?? 99) - (b.estimatedDays ?? 99))[0];
      fastest.attributes = Array.from(new Set([...fastest.attributes, 'FASTEST']));
    }
    return { options: out, messages, liveRates: live.length > 0 };
  }

  // ------------------------------------------------------------------ labels

  /**
   * Buys a Shippo label for a shipment that is READY_TO_SHIP. Re-quotes the
   * shipment (with a customs declaration for international routes) so the
   * rate is fresh, preferring the service the buyer paid for.
   */
  async buyLabel(shipmentId: string) {
    const s = await this.db.one(
      `select sh.id, sh.order_id, sh.seller_id, sh.status, sh.requested_service_token, o.public_number, osg.service_token, osg.carrier_rate_amount::text as paid_amount,
              osg.currency_code, osg.shipping_provider_code
         from public.shipments sh join public.orders o on o.id = sh.order_id
         join public.order_shipping_groups osg on osg.id = sh.order_shipping_group_id
        where sh.id = $1`,
      [shipmentId],
    );
    if (!s) throw notFound('Envío');
    if (!['READY_TO_SHIP', 'LABEL_CREATED'].includes(s.status)) throw conflict('SHIPMENT_NOT_READY_FOR_LABEL', 'El envío no está listo para generar etiqueta.');
    const existing = await this.db.one(`select id from public.shipping_labels where shipment_id = $1 and status = 'PURCHASED'`, [shipmentId]);
    if (existing) return { labelId: existing.id, alreadyPurchased: true };
    if (s.service_token === SELLER_FREE_SHIPPING || s.requested_service_token === SELLER_FREE_SHIPPING) throw sellerFreeShippingLabelError();
    // A platform-paid label only for what the buyer chose and paid at checkout: a Shippo service.
    if (s.shipping_provider_code !== 'SHIPPO' || !s.service_token)
      throw conflict('LABEL_NOT_AVAILABLE', 'Este envío no se pagó con una etiqueta de la plataforma. Despáchalo por tu cuenta y registra la guía.');

    const from = await this.db.one(`select * from public.shipment_address_snapshots where shipment_id = $1 and address_type = 'FROM'`, [shipmentId]);
    const to = await this.db.one(`select * from public.shipment_address_snapshots where shipment_id = $1 and address_type = 'TO'`, [shipmentId]);
    const pkg = await this.db.one(`select * from public.shipment_packages where shipment_id = $1 order by package_sequence limit 1`, [shipmentId]);
    if (!from || !to || !pkg) throw conflict('SHIPMENT_INCOMPLETE', 'Faltan datos del envío (direcciones o paquete).');
    const parcel: Parcel = {
      weightKg: ShippingService.toKg(pkg.weight_value, pkg.weight_unit).toFixed(3),
      length: Number(pkg.length_value).toFixed(1),
      width: Number(pkg.width_value).toFixed(1),
      height: Number(pkg.height_value).toFixed(1),
    };
    const sellerEmail = from.email ?? (await this.db.one(
      `select coalesce(ssp.support_email, u.email::text) as email from public.sellers s join public.users u on u.id = s.owner_user_id
         left join public.seller_store_profiles ssp on ssp.seller_id = s.id where s.id = $1`,
      [s.seller_id],
    ))?.email;
    const fromAddr = ShippingService.toShippoAddress({ ...from, contact_name: from.recipient_name } as any, sellerEmail);
    const toAddr = ShippingService.toShippoAddress(to as any, to.email);
    let customsId: string | undefined;
    if (ShippingService.needsCustoms(from.country_code, to.country_code)) {
      const items = await this.db.many(
        `select coalesce(ois.product_title, 'Merchandise') as title, spi.quantity::int as qty, oifs.unit_price::text as unit_price,
                oi.currency_code, v.weight_value, v.weight_unit, coalesce(ois.sku, v.sku) as sku, v.hs_code, v.country_of_origin_code,
                b.name as brand, s.slug as seller_slug
           from public.shipment_package_items spi join public.order_items oi on oi.id = spi.order_item_id
           left join public.order_item_snapshots ois on ois.order_item_id = oi.id
           left join public.order_item_financial_snapshots oifs on oifs.order_item_id = oi.id
           left join public.product_variants v on v.id = oi.variant_id
           left join public.products p on p.id = oi.product_id
           left join public.brands b on b.id = p.brand_id
           left join public.sellers s on s.id = oi.seller_id
          where spi.shipment_id = $1 and spi.shipment_package_id = $2 and spi.quantity > 0`,
        [shipmentId, pkg.id],
      );
      customsId = await this.customsFor(from.country_code, from.recipient_name || 'Seller', `NX-${s.public_number}`, items);
    }
    const quote = await this.shippo.shipment(fromAddr, toAddr, ShippingService.shippoParcel(parcel), { customsDeclarationId: customsId, reference: `NX-${s.public_number}` });
    if (!quote.rates.length)
      throw new AppError('SHIPPING_NO_RATES', 'La transportadora no ofrece servicio para esta ruta en este momento.', HttpStatus.CONFLICT, { messages: quote.messages.slice(0, 3) });
    // Only the exact service the buyer paid for; never a silent substitute.
    const rate = quote.rates.find((r) => r.servicelevel.token === s.service_token);
    if (!rate) throw conflict('SHIPPING_RATE_UNAVAILABLE', 'El servicio de envío que pagó el comprador ya no está disponible. Despáchalo por tu cuenta y registra la guía.');

    // One purchase per shipment: the label row is claimed under a lock on the shipment before Shippo is
    // called, so concurrent or retried requests can't buy a second label.
    const corr = randomUUID();
    const labelId: string = await this.db.tx(async (c) => {
      await this.db.one(`select id from public.shipments where id = $1 for update`, [shipmentId], c);
      const prior = await this.db.one(
        `select id, status, (updated_at < now() - interval '15 minutes') as stale from public.shipping_labels
          where shipment_id = $1 and status in ('PURCHASED','REQUESTED','QUEUED') order by (status = 'PURCHASED') desc, updated_at desc limit 1`,
        [shipmentId],
        c,
      );
      if (prior?.status === 'PURCHASED') throw conflict('LABEL_ALREADY_PURCHASED', 'La etiqueta de este envío ya fue comprada.');
      if (prior && !prior.stale) throw conflict('LABEL_IN_PROGRESS', 'La etiqueta de este envío se está generando. Espera unos segundos.');
      if (prior)
        await this.db.exec(
          `update public.shipping_labels set status = 'FAILED', failed_at = now(), failure_code = 'STALE_REQUEST', updated_at = now() where id = $1`,
          [prior.id],
          c,
        );
      return (await this.db.one(`select public.request_shipping_label($1,'SHIPPO',$2,$3,null,$4) as id`, [shipmentId, rate.object_id, `label:${shipmentId}:${rate.object_id}`, corr], c))!.id;
    });
    const tx = await this.shippo.buyLabel(rate.object_id, `NX-${s.public_number}`).catch(async (e) => {
      await this.failLabel(labelId, 'PROVIDER_ERROR', e?.details?.provider ?? e?.message);
      throw e;
    });
    await this.learnFromLabel(rate, tx.status === 'SUCCESS' && !!tx.trackingNumber, tx.messages).catch(() => undefined);
    if (tx.status !== 'SUCCESS' || !tx.trackingNumber) {
      await this.failLabel(labelId, 'LABEL_REJECTED', tx.messages.join(' | ') || tx.status);
      throw new AppError('SHIPPING_LABEL_FAILED', `Shippo no pudo generar la etiqueta: ${tx.messages[0] ?? tx.status}`, HttpStatus.BAD_GATEWAY);
    }
    const carrierCode = rate.provider.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
    await this.db.tx(async (c) => {
      const trackingId: string = (await this.db.one(
        `select public.mark_shipping_label_purchased($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,null,$13,$14) as id`,
        [labelId, tx.transactionId, tx.status, rate.amount, rate.currency, carrierCode, rate.provider, rate.servicelevel.token,
         `${rate.provider} ${rate.servicelevel.name}`, tx.trackingNumber, tx.trackingUrl, 'PDF', tx.labelUrl, null],
        c,
      ))!.id;
      await this.db.exec(
        `update public.shipping_labels set provider_messages = $2::jsonb, commercial_invoice_asset_id = null where id = $1`,
        [labelId, JSON.stringify({ commercial_invoice_url: tx.commercialInvoiceUrl, shippo_shipment_id: quote.shipmentId, test: this.shippo.testMode })],
        c,
      );
      await this.db.exec(
        `update public.shipments set provider_shipment_id = $2, metadata = coalesce(metadata,'{}'::jsonb) || $3::jsonb where id = $1`,
        [shipmentId, quote.shipmentId, JSON.stringify({ shippo_carrier: rate.provider.toLowerCase().replace(/\s+/g, '_'), label_url: tx.labelUrl })],
        c,
      );
      await this.db.exec(
        `update public.shipment_trackings set provider_tracking_id = $2 where id = $1`,
        [trackingId, this.shippoCarrierToken(rate.provider)],
        c,
      );
    });
    if (!this.shippo.testMode)
      this.shippo.registerTrack(this.shippoCarrierToken(rate.provider), tx.trackingNumber, shipmentId).catch(() => undefined);
    return { labelId, trackingNumber: tx.trackingNumber, labelUrl: tx.labelUrl, carrier: rate.provider, service: rate.servicelevel.name, cost: rate.amount, currency: rate.currency };
  }

  private shippoCarrierToken(provider: string) {
    const p = provider.toLowerCase();
    if (p.includes('dhl')) return 'dhl_express';
    if (p.includes('canada')) return 'canada_post';
    if (p.includes('fedex')) return 'fedex';
    if (p.includes('ups')) return 'ups';
    if (p.includes('usps')) return 'usps';
    return p.replace(/[^a-z0-9]+/g, '_');
  }

  private async failLabel(labelId: string, code: string, detail: string) {
    await this.db
      .exec(`update public.shipping_labels set status = 'FAILED', failed_at = now(), failure_code = $2, failure_detail = $3, updated_at = now() where id = $1 and status in ('REQUESTED','QUEUED')`,
        [labelId, code, String(detail ?? '').slice(0, 500)])
      .catch(() => undefined);
  }

  /** Bind a supported manual guide to its live carrier before dispatch commits. */
  manualTrackingProvider(carrierCode: string) {
    if (!this.shippo.enabled || this.shippo.testMode) return null;
    return CARRIERS.find((carrier) => carrier.code === carrierCode)?.shippo ?? null;
  }

  watchManualTracking(provider: string, trackingNumber: string, shipmentId: string) {
    return this.shippo.registerTrack(provider, trackingNumber, shipmentId);
  }

  // ------------------------------------------------------------------ tracking

  /**
   * Pulls the latest tracking from Shippo for one shipment tracking row.
   * Test mode: Shippo cannot track real carriers, so the shipment advances
   * through Shippo's own test tracking numbers (PRE_TRANSIT → TRANSIT → DELIVERED).
   */
  async refreshTracking(trackingId: string, allowTestProgress = false): Promise<{ applied: number; delivered: boolean; status: string } | null> {
    const t = await this.db.one(
      `select st.id, st.shipment_id, st.carrier_code, st.tracking_number, st.current_status, st.provider_tracking_id, st.source_code, sh.order_id
         from public.shipment_trackings st join public.shipments sh on sh.id = st.shipment_id where st.id = $1`,
      [trackingId],
    );
    if (!t || !t.provider_tracking_id || ['DELIVERED', 'RETURNED'].includes(t.current_status)) return null;
    let track;
    if (this.shippo.testMode) {
      if (!allowTestProgress) return { applied: 0, delivered: false, status: t.current_status };
      const next = t.current_status === 'PRE_TRANSIT' || t.current_status === 'UNKNOWN' ? 'SHIPPO_TRANSIT' : 'SHIPPO_DELIVERED';
      track = await this.shippo.track('shippo', next);
      // Shippo test events carry fixed past dates; stamp them now so the timeline stays ordered.
      const now = Date.now();
      const evs = [...track.history, ...(track.current ? [track.current] : [])];
      evs.forEach((e, i) => (e.at = new Date(now - (evs.length - i) * 1000).toISOString()));
      for (const e of evs) e.objectId = `test:${t.id}:${next}:${e.providerStatus}:${e.detail}`.slice(0, 200);
      track.history = evs;
      track.current = evs[evs.length - 1] ?? null;
    } else {
      track = await this.shippo.track(t.provider_tracking_id, t.tracking_number);
    }
    return this.applyTrack(t, track.history.length ? track.history : track.current ? [track.current] : []);
  }

  /**
   * Events to apply for a Shippo webhook delivery. With live keys the payload is
   * only a hint: the status is re-read from Shippo's API so a leaked webhook token
   * can't forge deliveries. Test keys use the payload (test numbers aren't real).
   */
  async webhookEvents(carrier: string, trackingNumber: string, payload: any): Promise<NormalizedTrackEvent[]> {
    const track = this.shippo.testMode ? normalizeTrack(payload) : await this.shippo.track(carrier, trackingNumber);
    return track.history.length ? track.history : track.current ? [track.current] : [];
  }

  /** Applies normalized provider events to a tracking row (idempotent per provider event). */
  async applyTrack(t: { id: string; shipment_id: string; order_id: string }, events: NormalizedTrackEvent[]) {
    let applied = 0;
    let delivered = false;
    let last = 'UNKNOWN';
    const sorted = [...events].sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
    await this.db.tx(async (c) => {
      // Polls and webhooks can report the same event at the same time.
      const shipment = await this.db.one(
        `select sh.status, sh.shipped_at, sh.created_at as shipment_created_at, st.current_status, st.source_code,
                (select max(l.id::text) from public.shipping_labels l where l.shipment_id = sh.id and l.status = 'PURCHASED') as platform_label,
                ta.country_code as to_country, ta.postal_code as to_postal
           from public.shipment_trackings st join public.shipments sh on sh.id = st.shipment_id
           left join public.shipment_address_snapshots ta on ta.shipment_id = sh.id and ta.address_type = 'TO'
          where st.id = $1 for update of st, sh`,
        [t.id], c,
      );
      if (!shipment || ['CANCELLED', 'RETURNED'].includes(shipment.status) || shipment.current_status === 'RETURNED') return;
      // A guide the seller typed in is not bound to this order: its delivery only counts when it happened
      // after the shipment existed and, when the carrier reports it, at the buyer's country / postal code.
      const sellerTyped = !shipment.platform_label;
      const norm = (v: unknown) => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      const unboundDelivery = (e: NormalizedTrackEvent) => {
        if (!sellerTyped) return false;
        const at = new Date(e.at).getTime();
        if (!Number.isFinite(at) || at < new Date(shipment.shipment_created_at).getTime()) return true;
        if (e.country && e.country.length === 2 && shipment.to_country && e.country.toUpperCase() !== String(shipment.to_country).toUpperCase()) return true;
        const pc = norm(e.postalCode);
        const want = norm(shipment.to_postal);
        if (pc && want && !(pc.startsWith(want.slice(0, 5)) || want.startsWith(pc.slice(0, 5)))) return true;
        return false;
      };
      for (const e of sorted) {
        // USPS repeats its «info sent» notice as TRANSIT: the package did not move.
        const status = e.status === 'LABEL_CREATED' || (e.status === 'IN_TRANSIT' && isDataNotice(e.substatus)) ? 'PRE_TRANSIT' : e.substatus === 'out_for_delivery' && e.status === 'IN_TRANSIT' ? 'OUT_FOR_DELIVERY' : e.status;
        if (status === 'DELIVERED' && (!shipment.shipped_at || shipment.status === 'DELIVERED' || shipment.current_status === 'DELIVERED' || delivered)) continue;
        if (status === 'DELIVERED' && unboundDelivery(e)) {
          this.logger.warn(`Ignored carrier delivery for tracking ${t.id}: it does not match this order (time or destination).`);
          continue;
        }
        const key = `shippo:${e.objectId ?? `${e.providerStatus}:${e.at}`}`;
        const dup = await this.db.one(`select 1 from public.tracking_events where tracking_id = $1 and deduplication_key = $2`, [t.id, key], c);
        if (dup) continue;
        await this.db.exec(
          `select public.apply_tracking_event($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,null,$13::jsonb)`,
          [t.id, key, status, e.at, e.providerStatus, e.substatus, e.detail?.trim() || null, e.city, e.region, e.postalCode,
           e.country && e.country.length === 2 ? e.country : null, e.objectId, JSON.stringify({ source: 'shippo' })],
          c,
        );
        applied++;
        last = status;
        if (status === 'DELIVERED') delivered = true;
      }
    });
    return { applied, delivered, status: last };
  }

  /** Trackings that still need provider updates (for the polling job). */
  pendingTrackings(limit = 50) {
    return this.db.many<{ id: string }>(
      `select st.id from public.shipment_trackings st join public.shipments sh on sh.id = st.shipment_id
        where st.provider_tracking_id is not null and st.current_status not in ('DELIVERED','RETURNED')
          and sh.status not in ('CANCELLED','DELIVERED')
        order by st.last_event_at nulls first limit $1`,
      [limit],
    );
  }
}

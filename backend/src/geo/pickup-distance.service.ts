import { Injectable, Logger } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { SettingsService } from '../settings/settings.service';
import { countryGeo, matchRegion } from '../common/geo';
import { LOCATION_PICKUP_SQL } from '../shipping/store-pickup';

/**
 * Approximate straight-line distance between the buyer and the addresses of a store where they can collect.
 * It is measured between places (postal code, or city when there is no postal code), never between streets: the answer
 * can't be used to find out the address of a store before paying.
 *
 * Coordinates come from countries.dev (GeoNames data, CC BY 4.0) and are kept in nx_geo_coordinates. Only a country and
 * a postal code or a city id are sent: nothing about the person, the store or the order.
 */
const SOURCE = 'https://countries.dev';
const TIMEOUT_MS = 4_000;
/** A place the source does not know is asked for again after this many days. */
const RETRY_UNKNOWN_DAYS = 30;
/** Places looked up outside in one request; the rest are looked up the next time. */
const MAX_LOOKUPS = 12;
/** Ids from here on are cities typed by users, without coordinates (see resolveCityId). */
const TYPED_CITY_ID = 1_000_000_000_000;
/** Countries that measure roads in miles. */
const MILES = new Set(['US', 'GB', 'PR', 'LR', 'VI', 'GU', 'AS', 'MP']);

export interface Coordinates { lat: number; lng: number }
interface PlaceRow { city: string; region: string | null; postal_code: string | null; country_code: string; city_id: string | null }
interface Place extends Coordinates { level: 'POSTAL' | 'CITY' | 'GPS'; at: PlaceRow | null }
interface Key { kind: 'POSTAL' | 'CITY'; country: string; code: string }

export interface DistanceInput {
  /** The buyer's position, already rounded by the browser. Used here and forgotten. */
  lat?: number; lng?: number;
  /** A city of `country` typed by the buyer. */
  city?: string; region?: string; country?: string;
  /** One of the buyer's addresses. */
  addressId?: string;
  locations: string[];
}

const plain = (v: string | null | undefined) => (v ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
const sameCity = (a: PlaceRow, b: PlaceRow) =>
  a.country_code === b.country_code && ((!!a.city_id && a.city_id === b.city_id) || (plain(a.city) === plain(b.city) && plain(a.region) === plain(b.region)));
const keyOf = (k: Key) => `${k.kind}:${k.country}:${k.code}`;

/** Kilometres between two points over the surface of the Earth (haversine). */
export function kilometres(a: Coordinates, b: Coordinates) {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export const distanceUnit = (country: string | null | undefined): 'mi' | 'km' => (country && MILES.has(country) ? 'mi' : 'km');

/** Postal code as the source has it: ZIP without the +4, and the first half in Canada. */
export function postalKey(country: string, postal: string | null | undefined): string | null {
  const v = (postal ?? '').trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9 -]{1,10}$/.test(v)) return null;
  if (country === 'US' || country === 'PR') return /^\d{5}/.test(v) ? v.slice(0, 5) : null;
  return country === 'CA' ? v.slice(0, 3) : v;
}

const valid = (lat: unknown, lng: unknown): lat is number =>
  typeof lat === 'number' && typeof lng === 'number' && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);

@Injectable()
export class PickupDistanceService {
  private readonly logger = new Logger(PickupDistanceService.name);

  constructor(
    private readonly db: DbService,
    private readonly settings: SettingsService,
  ) {}

  async distances(userId: string, input: DistanceInput) {
    const none = { from: null, unit: 'km' as const, distances: {} };
    if (!(await this.settings.get('shipping.pickup')).chooseLocation) return none;
    const rows = await this.db.many<PlaceRow & { id: string }>(
      `select il.id, a.city, a.region, a.postal_code, a.country_code, a.city_id::text as city_id
         from public.inventory_locations il join public.seller_ship_from_addresses a on a.id = il.ship_from_address_id and a.status = 'ACTIVE'
        where il.id = any($1::uuid[]) and il.status = 'ACTIVE' and il.fulfillment_enabled and ${LOCATION_PICKUP_SQL('il')}`,
      [input.locations],
    );
    if (!rows.length) return none;
    const unit = distanceUnit(rows[0].country_code);

    const gps = valid(input.lat, input.lng) ? { lat: input.lat!, lng: input.lng!, level: 'GPS' as const, at: null } : null;
    const near = gps ? null : input.city ? await this.typedCity(input.country ?? rows[0].country_code, input.city, input.region) : input.addressId
      ? await this.db.one<PlaceRow>(`select city, region, postal_code, country_code, city_id::text as city_id from public.addresses where id = $1 and user_id = $2 and deleted_at is null`, [input.addressId, userId])
      : null;
    if (!gps && !near) return { ...none, unit };

    const known = await this.coordinates([...(near ? [near] : []), ...rows].flatMap((r) => this.keys(r)));
    const locate = (r: PlaceRow): Place | null => {
      for (const k of this.keys(r)) {
        const c = known.get(keyOf(k));
        if (c) return { ...c, level: k.kind, at: r };
      }
      return null;
    };
    const from = gps ?? locate(near!);
    const distances: Record<string, { value: number } | { sameCity: true }> = {};
    if (from)
      for (const r of rows) {
        const to = locate(r);
        if (!to) continue;
        // Measured from the centre of the same city, the distance would always be zero.
        if (from.at && sameCity(from.at, r) && (from.level === 'CITY' || to.level === 'CITY')) distances[r.id] = { sameCity: true };
        else distances[r.id] = { value: Math.round(kilometres(from, to) * (unit === 'mi' ? 0.621371 : 1)) };
      }
    return { from: from ? (gps ? 'GPS' : input.city ? 'CITY' : 'ADDRESS') : null, unit, distances };
  }

  /** Where to look for a place, the most exact first. */
  private keys(r: PlaceRow): Key[] {
    const postal = postalKey(r.country_code, r.postal_code);
    const city = r.city_id && Number(r.city_id) < TYPED_CITY_ID ? r.city_id : null;
    return [
      ...(postal ? [{ kind: 'POSTAL' as const, country: r.country_code, code: postal }] : []),
      ...(city ? [{ kind: 'CITY' as const, country: r.country_code, code: city }] : []),
    ];
  }

  /** A city of the reference catalog; anything else has no place to measure from. */
  private async typedCity(country: string, city: string, region?: string): Promise<PlaceRow | null> {
    const geo = await countryGeo(this.db, country);
    const reg = region ? matchRegion(geo, region) : undefined;
    const row = await this.db.one<{ id: string; name: string; admin1_code: string | null }>(
      `select id::text, name, admin1_code from public.city_references
        where country_code = $1 and lower(ascii_name) = $2 and ($3::text is null or admin1_code = $3) and id < $4 order by population desc limit 1`,
      [country, plain(city), reg?.code ?? null, TYPED_CITY_ID],
    );
    const state = row && geo.regions.find((r) => r.code === row.admin1_code);
    return row ? { city: row.name, region: state ? state.shortCode ?? state.name : null, postal_code: null, country_code: country, city_id: row.id } : null;
  }

  /** Coordinates of the places, from the table and, the first time, from the source. What fails is simply missing. */
  private async coordinates(wanted: Key[]) {
    const keys = [...new Map(wanted.map((k) => [keyOf(k), k])).values()];
    const out = new Map<string, Coordinates>();
    if (!keys.length) return out;
    let cached: any[];
    try {
      cached = await this.db.many(
        `select kind, country_code, code, latitude::float8 as lat, longitude::float8 as lng, (latitude is null and fetched_at < now() - make_interval(days => $4::int)) as stale
           from public.nx_geo_coordinates join unnest($1::text[], $2::text[], $3::text[]) as k(k, cc, c) on kind = k.k and country_code = k.cc and code = k.c`,
        [keys.map((k) => k.kind), keys.map((k) => k.country), keys.map((k) => k.code), RETRY_UNKNOWN_DAYS],
      );
    } catch (e: any) {
      this.logger.warn(`Coordinates unavailable: ${e?.message}`); // migration 20261227010000 not applied yet
      return out;
    }
    const done = new Set<string>();
    for (const r of cached) {
      if (r.stale) continue;
      const k = keyOf({ kind: r.kind, country: r.country_code, code: r.code });
      done.add(k);
      if (r.lat != null) out.set(k, { lat: r.lat, lng: r.lng });
    }
    await Promise.all(keys.filter((k) => !done.has(keyOf(k))).slice(0, MAX_LOOKUPS).map(async (k) => {
      try {
        const c = await this.lookup(k);
        if (c) out.set(keyOf(k), c);
        await this.db.exec(
          `insert into public.nx_geo_coordinates (kind, country_code, code, latitude, longitude) values ($1, $2, $3, $4, $5)
           on conflict (kind, country_code, code) do update set latitude = excluded.latitude, longitude = excluded.longitude, fetched_at = now()`,
          [k.kind, k.country, k.code, c?.lat ?? null, c?.lng ?? null],
        );
      } catch (e: any) {
        this.logger.warn(`Coordinates of a place not available: ${e?.message}`);
      }
    }));
    return out;
  }

  /** null = the source does not know the place. Any other problem throws, so it is not remembered as unknown. */
  private async lookup(k: Key): Promise<Coordinates | null> {
    const path = k.kind === 'CITY' ? `/places/${encodeURIComponent(k.code)}` : `/postal/${k.country}/${encodeURIComponent(k.code)}`;
    const res = await fetch(`${SOURCE}${path}`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`countries.dev ${res.status}`);
    const json: any = await res.json();
    const hit = Array.isArray(json) ? json[0] : json;
    if (!hit) return null;
    if (!valid(hit.latitude, hit.longitude) || hit.countryCode !== k.country) throw new Error('countries.dev: unexpected answer');
    return { lat: hit.latitude, lng: hit.longitude };
  }
}

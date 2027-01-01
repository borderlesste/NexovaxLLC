import { normalizeAcquisition } from '../admin/recruitment-kit';
import { toProductVideo } from './product-video';
import { PAYOUT_PROVIDER_CODE } from './payout-provider';
import { ProductTranslationsService } from '../catalog/product-translations.service';
import { config } from '../config';
import { PoliciesService } from '../account/policies.service';
import { HttpStatus, Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import { DbService } from '../db/db.service';
import { MailService } from '../mail/mail.service';
import { REAL_COUNTRY, countryGeo, normalizeAddress, normalizeCountry, normalizePhone, resolveCityId } from '../common/geo';
import { attributeInput, attributeOptions, AttributeValueError, normalizeAttributeValue } from '../common/attributes';
import { SettingsService } from '../settings/settings.service';
import { SupabaseAdminService } from '../storage/supabase-admin.service';
import { AppError, badRequest, conflict, notFound } from '../common/errors';
import { clampPageSize, likeText, readPage } from '../common/paging';
import { ORDER_STATUS_SQL } from '../common/order-status';
import { encrypt, KEY_VERSION, last4 } from '../common/crypto';
import { slugify } from '../common/slug';
import { ownStem, skuCode, skuPrefix, skuSuffix } from './auto-sku';
import { fromMinor, toMinor } from '../common/money';
import { invalidateUserCache, RequestUser } from '../auth/auth';
import { mediaUrl } from '../catalog/catalog.sql';
import { isColorOption } from '../common/variant-options-i18n';
import { normalizeStoreHero, StoreHero } from '../catalog/hero';
import { realOrder, TEST_PENDING } from '../common/live-orders';
import { DEFAULT_SECURITY_CONTROLS } from '../common/security-controls';
import { ORDER_PREFIX, orderRef } from '../common/refs';
import { inPreviousWindow, inWindow, sellerNetExpr, sellerOrderRefunds, soldSellerOrder } from '../common/sales-sql';
import { SELLER_TRUST_SQL, sellerTrust } from '../common/seller-trust';
import { TaxFormsService } from './tax-forms.service';
import { ADJUSTMENT_BATCH, SellerBalanceService } from './seller-balance.service';
import { HAITI_WALLETS, HaitiWallet, haitianPhone, isHaitiWallet, openHaitiWallets } from '../payments/moncash-settings';
import type { TaxClass } from '../tax/tax-calc';
import { ADDRESS_PICKUP_SQL, STORE_PICKUP, WAITING_PICKUP_SQL } from '../shipping/store-pickup';

/** For searching what a person typed: no accents, no capitals. */
const plain = (v: string) => v.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();

type EntityType = 'INDIVIDUAL' | 'SOLE_PROPRIETOR' | 'COMPANY' | 'PARTNERSHIP' | 'NONPROFIT' | 'OTHER';

export interface LegalInput {
  legalName?: string;
  entityType?: EntityType;
  countryCode?: string;
  taxId?: string;
}

export interface OnboardingInput {
  storeName: string;
  /** Campaign of the visitor's first visit (utm_*), kept to report which channel recruited the store. */
  acquisition?: Record<string, unknown>;
  shortDescription?: string;
  supportEmail?: string;
  supportPhone?: string;
  // Fiscal data is optional at sign-up: the store can complete it later from its settings.
  legalName?: string;
  entityType?: EntityType;
  countryCode?: string; // registration country (ISO 3166-1 alpha-2)
  taxId?: string; // national tax identifier (EIN, RFC, NIF, RNC, CUIT…)
  timezone?: string;
  address: ShipFromInput;
}

export interface ShipFromInput {
  contactName: string;
  line1: string;
  line2?: string;
  countryCode: string;
  city: string;
  region?: string;
  postalCode?: string;
  phone: string;
}

export interface VariantInput {
  id?: string;
  /** Empty: generated on save (or kept, for a variant that already has one). */
  sku?: string;
  optionValues?: Record<string, string>;
  price: number | string;
  compareAtPrice?: number | string | null;
  /** Units in all the addresses of the store. With several and no `stocks`, a difference is applied to the main one. */
  stock: number;
  /** Units at each address; the ones left out are not touched. */
  stocks?: { locationId: string; stock: number }[];
  weightKg?: number | null;
  lengthCm?: number | null;
  widthCm?: number | null;
  heightCm?: number | null;
}

export interface ProductInput {
  title: string;
  categoryId: string;
  taxClass?: TaxClass | null;
  condition?: 'NEW' | 'USED' | null;
  sizeGuide?: string | null;
  brandName?: string | null;
  shortDescription?: string | null;
  description: string;
  options?: { name: string; values: { label: string; swatch?: string | null }[] }[];
  variants: VariantInput[];
  attributes?: { definitionId: string; value: string }[];
  seo?: { slug?: string; metaTitle?: string; metaDescription?: string };
  action?: 'SAVE_DRAFT' | 'SUBMIT';
}

const ENTITY_TYPES = ['INDIVIDUAL', 'SOLE_PROPRIETOR', 'COMPANY', 'PARTNERSHIP', 'NONPROFIT', 'OTHER'];
const validTimezone = (tz?: string) => {
  if (!tz) return 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch {
    return 'UTC';
  }
};

/** Payouts the store itself can still cancel: finance has not approved them yet. */
export const SELLER_CANCELLABLE_PAYOUTS = ['REQUESTED', 'APPROVAL_REQUIRED'];

/** Where a store can be paid. Payouts are sent manually by finance to these destinations. */
export const SELLER_PAYOUT_METHODS = ['BANK_ACCOUNT', 'PAYPAL', 'WISE', 'PAYONEER', 'ZELLE', 'SKRILL', 'DIGITAL_WALLET', ...HAITI_WALLETS] as const;
export type SellerPayoutMethod = (typeof SELLER_PAYOUT_METHODS)[number];
const PAYOUT_METHOD_LABELS: Record<SellerPayoutMethod, string> = {
  BANK_ACCOUNT: 'Cuenta bancaria', PAYPAL: 'PayPal', WISE: 'Wise', PAYONEER: 'Payoneer', ZELLE: 'Zelle', SKRILL: 'Skrill', DIGITAL_WALLET: 'Billetera digital', MONCASH: 'MonCash', NATCASH: 'NatCash',
};

@Injectable()
export class SellerService {
  constructor(
    private readonly db: DbService,
    private readonly settings: SettingsService,
    private readonly supa: SupabaseAdminService,
    private readonly mail: MailService,
    private readonly policies: PoliciesService,
    private readonly translations: ProductTranslationsService,
    private readonly balances: SellerBalanceService,
    private readonly taxForms: TaxFormsService,
  ) {}

  // ------------------------------------------------------------------ onboarding
  /** Whether the latest «Vendedor» grant of this account was revoked by staff (not merely never given). */
  private async sellerRoleWithdrawn(userId: string) {
    const r = await this.db.one<{ revoked: boolean }>(
      `select (ur.revoked_at is not null and ur.revoked_by is not null) as revoked
         from public.user_roles ur join public.roles r on r.id = ur.role_id
        where ur.user_id = $1 and r.code = 'SELLER' order by ur.assigned_at desc limit 1`,
      [userId],
    );
    return !!r?.revoked;
  }

  async onboard(user: RequestUser, input: OnboardingInput & { acceptTerms?: boolean }, client: { ip?: string | null; userAgent?: string | null; locale?: string } = {}) {
    if (user.sellers.some((s) => s.isOwner)) throw conflict('SELLER_EXISTS', 'Ya tienes una tienda registrada.');
    // The «Vendedor» role taken away in Admin → Usuarios: neither the old store nor a new one comes back on its own.
    if (user.sellerRoleRevoked || (!user.roles.includes('SELLER') && (await this.sellerRoleWithdrawn(user.id))))
      throw new AppError('SELLER_ROLE_REVOKED', 'Tu permiso de vendedor está desactivado. Contacta a soporte.', HttpStatus.FORBIDDEN);
    if (input.acceptTerms !== true) throw badRequest('SELLER_TERMS_REQUIRED', 'Debes aceptar los términos para vendedores.');
    if (!(await this.settings.get('features.seller_registration')))
      throw new AppError('SELLER_REGISTRATION_CLOSED', 'El registro de vendedores está cerrado temporalmente.', HttpStatus.FORBIDDEN);
    const legal = await this.normalizeLegal(input);
    const geo = await normalizeAddress(this.db, input.address);
    const me = await this.db.one(`select locale from public.users where id = $1`, [user.id]);
    const currency = await this.settings.currency();
    const sellerId = await this.db.tx(async (c) => {
      let slug = slugify(input.storeName, 60);
      for (let i = 2; await this.db.one(`select 1 from public.sellers where slug = $1`, [slug], c); i++) slug = `${slugify(input.storeName, 55)}-${i}`;
      const s = await this.db.one(
        `insert into public.sellers (owner_user_id, slug, status, verification_status, default_currency_code)
         values ($1,$2,'DRAFT','NOT_STARTED',$3) returning id`,
        [user.id, slug, currency],
        c,
      );
      const id = s!.id;
      const acq = normalizeAcquisition(input.acquisition, (await this.settings.get('recruitment.kit')).attributionDays);
      if (acq)
        await this.db.exec(
          `insert into public.nx_seller_acquisitions (seller_id, utm_source, utm_medium, utm_campaign, utm_content, landing_path, first_seen_at)
           values ($1,$2,$3,$4,$5,$6,$7) on conflict (seller_id) do nothing`,
          [id, acq.source, acq.medium, acq.campaign, acq.content, acq.landingPath, acq.firstSeenAt.toISOString()],
          c,
        );
      await this.db.exec(
        `insert into public.seller_store_profiles (seller_id, display_name, short_description, support_email, support_phone, locale, timezone)
         values ($1,$2,$3,$4,$5,$6,$7)`,
        [id, input.storeName.trim(), input.shortDescription?.trim() || null, input.supportEmail?.trim() || null, normalizePhone(await countryGeo(this.db, legal.countryCode ?? geo.countryCode), input.supportPhone),
         me?.locale === 'en' ? 'en' : 'es', validTimezone(input.timezone)],
        c,
      );
      if (legal.legalName) await this.writeLegal(id, legal, c);
      const cityId = await resolveCityId(this.db, geo.countryCode, geo.city, geo.region, c);
      const addr = await this.db.one(
        `insert into public.seller_ship_from_addresses (seller_id, label, warehouse_code, contact_name, company_name, line1, line2, city, city_id,
                 region, postal_code, country_code, phone, is_default)
         values ($1,'Almacén principal','MAIN',$2,$3,$4,$5,$6,$11,$7,$8,$9,$10,true) returning id`,
        [id, input.address.contactName.trim(), input.storeName.trim(), input.address.line1.trim(), input.address.line2?.trim() || null,
         geo.city, geo.region, geo.postalCode, geo.countryCode, geo.phone, cityId],
        c,
      );
      await this.db.exec(
        `insert into public.inventory_locations (seller_id, ship_from_address_id, code, name, location_type, fulfillment_priority)
         values ($1,$2,'MAIN','Almacén principal','WAREHOUSE',10)`,
        [id, addr!.id],
        c,
      );
      if (!(await this.settings.get('shipping.pickup')).newStoresEnabled)
        await this.db.exec(`update public.inventory_locations set pickup_enabled = false where seller_id = $1`, [id], c);
      await this.db.exec(
        `insert into public.user_roles (user_id, role_id, assigned_by, reason)
         select $1, r.id, $1, 'Seller onboarding' from public.roles r
          where r.code = 'SELLER' and not exists (select 1 from public.user_roles ur where ur.user_id = $1 and ur.role_id = r.id and ur.revoked_at is null)`,
        [user.id],
        c,
      );
      // Stores go live on sign-up; the admin can still suspend them later. Payout accounts keep their own verification.
      // The store sells as unverified until staff review its fiscal data (Admin → Vendedores → Verificar).
      await this.db.exec(`update public.sellers set status = 'ACTIVE', activated_at = coalesce(activated_at, now()) where id = $1`, [id], c);
      await this.autoVerify(id, legal, c);
      await this.db.exec(
        `insert into public.seller_status_history (seller_id, from_status, to_status, changed_by, reason) values ($1,'DRAFT','ACTIVE',$2,'Alta automática')`,
        [id, user.id],
        c,
      );
      // Seller terms, accepted for this store, with the commission in force as evidence.
      const rate = await this.db.one(
        `select d.percentage_rate::text as rate from public.business_rule_groups g join public.business_rule_versions v on v.rule_group_id = g.id and v.status = 'ACTIVE'
           join public.commission_rule_definitions d on d.rule_version_id = v.id where g.rule_type_code = 'PLATFORM_COMMISSION' and g.scope_type_code = 'GLOBAL' limit 1`,
        [],
        c,
      ).catch(() => null);
      await this.policies.acceptSellerTerms(user.id, id, { method: 'SELLER_ONBOARDING', locale: client.locale ?? me?.locale ?? 'es', ip: client.ip, userAgent: client.userAgent, evidence: { commissionRate: rate?.rate ?? null } }, c);
      return id;
    });
    invalidateUserCache(user.id);
    this.mail.fire(() => this.mail.sellerApplicationReceived(sellerId));
    return { sellerId, status: 'ACTIVE' };
  }

  async store(sellerId: string) {
    const s = await this.db.one(
      `select s.id, s.slug, s.status, s.verification_status, s.created_at, s.activated_at, s.identity_verified_at, s.identity_verification_method,
              ${SELLER_TRUST_SQL('s')}, ssp.*, slp.legal_name, slp.entity_type_code,
              slp.registration_country_code, slp.tax_identifier_last4, (slp.tax_identifier_ciphertext is not null) as has_tax_id,
              a.id as address_id, a.contact_name, a.line1, a.line2, a.city, a.region, a.postal_code, a.country_code, a.phone as address_phone
         from public.sellers s left join public.seller_store_profiles ssp on ssp.seller_id = s.id
         left join public.seller_legal_profiles slp on slp.seller_id = s.id
         left join lateral (select * from public.seller_ship_from_addresses x where x.seller_id = s.id and x.status = 'ACTIVE' order by x.is_default desc limit 1) a on true
        where s.id = $1`,
      [sellerId],
    );
    if (!s) throw notFound('Tienda');
    return {
      id: s.id,
      slug: s.slug,
      status: s.status,
      verificationStatus: s.verification_status,
      trust: sellerTrust(s),
      identityVerifiedAt: s.identity_verified_at ?? null,
      identityVerificationMethod: s.identity_verification_method ?? null,
      createdAt: s.created_at,
      activatedAt: s.activated_at,
      displayName: s.display_name,
      shortDescription: s.short_description,
      description: s.description,
      supportEmail: s.support_email,
      supportPhone: s.support_phone,
      logoUrl: s.logo_asset_id ? mediaUrl(s.logo_asset_id) : null,
      bannerUrl: s.banner_asset_id ? mediaUrl(s.banner_asset_id) : null,
      hero: normalizeStoreHero(s.hero),
      legalName: s.legal_name,
      entityType: s.entity_type_code,
      countryCode: s.registration_country_code,
      taxIdLast4: s.tax_identifier_last4 ?? null,
      hasTaxId: !!s.has_tax_id,
      fiscalComplete: !!(s.legal_name && s.has_tax_id && s.registration_country_code),
      locale: s.locale,
      timezone: s.timezone,
      shipFrom: s.address_id
        ? { id: s.address_id, contactName: s.contact_name, line1: s.line1, line2: s.line2, city: s.city, region: s.region, postalCode: s.postal_code,
            countryCode: s.country_code, phone: s.address_phone }
        : null,
    };
  }

  /** Free delivery funded by the seller for one of its products. */
  async freeShipping(sellerId: string, productId: string) {
    const [currency, product, row] = await Promise.all([
      this.settings.currency(),
      this.db.one(`select 1 from public.products where id = $1 and seller_id = $2`, [productId, sellerId]),
      this.db.one(`select enabled, country_codes, minimum_subtotal::text, currency_code
                     from public.nx_product_free_shipping where product_id = $1 and seller_id = $2`, [productId, sellerId]),
    ]);
    if (!product) throw notFound('Producto');
    const changed = row && row.currency_code !== currency;
    return {
      currency, enabled: !changed && !!row?.enabled, countries: (row?.country_codes ?? []) as string[],
      minimumSubtotal: changed ? null : row?.minimum_subtotal ?? null,
      ...(changed ? { previousCurrency: row.currency_code, previousMinimumSubtotal: row.minimum_subtotal } : {}),
    };
  }

  async setFreeShipping(sellerId: string, productId: string, actor: string, input: {
    enabled: boolean; countries: string[]; minimumSubtotal?: string | null; expectedCurrency?: string;
  }) {
    const currency = await this.settings.currency();
    if (input.expectedCurrency && currency !== input.expectedCurrency)
      throw conflict('FREE_SHIPPING_CURRENCY_CHANGED', 'La moneda de la tienda cambió. Revisa el mínimo antes de guardar.');
    if (!(await this.db.one(`select 1 from public.products where id = $1 and seller_id = $2`, [productId, sellerId]))) throw notFound('Producto');
    let countries = [...new Set(input.countries.map((c) => c.trim().toUpperCase()))].sort();
    if (input.enabled && !countries.length) throw badRequest('COUNTRIES_REQUIRED', 'Elige al menos un país.');
    if (countries.length) {
      const valid = await this.db.many(
        `select alpha2 from public.countries where alpha2 = any($1::text[]) and is_active and ${REAL_COUNTRY}`, [countries],
      );
      if (valid.length !== countries.length) {
        if (input.enabled) throw badRequest('COUNTRY_INVALID', 'Selecciona un país válido.');
        countries = valid.map((country) => country.alpha2 as string).sort();
      }
    }
    const saved = await this.db.one(
      `insert into public.nx_product_free_shipping (product_id, seller_id, enabled, country_codes, minimum_subtotal, currency_code, updated_by)
       values ($1,$2,$3,$4,$5,$6,$7)
       on conflict (product_id) do update set enabled = excluded.enabled, country_codes = excluded.country_codes,
         minimum_subtotal = excluded.minimum_subtotal, currency_code = excluded.currency_code, updated_by = excluded.updated_by, updated_at = now()
       returning enabled, country_codes, minimum_subtotal::text, currency_code`,
      [productId, sellerId, input.enabled, countries, input.minimumSubtotal ?? null, currency, actor],
    );
    return { enabled: saved!.enabled, countries: saved!.country_codes, minimumSubtotal: saved!.minimum_subtotal, currency: saved!.currency_code };
  }

  /** Updates the default ship-from address (used for carrier rates and labels). */
  async updateShipFrom(sellerId: string, input: ShipFromInput) {
    const geo = await normalizeAddress(this.db, input);
    const cityId = await resolveCityId(this.db, geo.countryCode, geo.city, geo.region);
    const n = await this.db.exec(
      `update public.seller_ship_from_addresses set contact_name = $2, line1 = $3, line2 = $4, city = $5, city_id = $10, region = $6,
              postal_code = $7, country_code = $8, phone = $9, validation_status = 'NOT_VALIDATED', validated_at = null, updated_at = now()
        where id = (select id from public.seller_ship_from_addresses where seller_id = $1 and status = 'ACTIVE' order by is_default desc limit 1)`,
      [sellerId, input.contactName.trim(), input.line1.trim(), input.line2?.trim() || null, geo.city, geo.region, geo.postalCode, geo.countryCode, geo.phone, cityId],
    );
    if (!n) throw notFound('Dirección de despacho');
    return this.store(sellerId);
  }

  /** The addresses of the store, the main one first. `id` is the stock location; stock, orders and transfers refer to it. */
  async locations(sellerId: string): Promise<{ id: string; label: string; main: boolean; line1: string; line2: string | null; city: string; region: string | null; postalCode: string | null; countryCode: string }[]> {
    return this.db.many(
      `select il.id, coalesce(a.label, il.name) as label, a.is_default as main, a.line1, a.line2, a.city, a.region, a.postal_code as "postalCode", a.country_code as "countryCode"
         from public.inventory_locations il join public.seller_ship_from_addresses a on a.id = il.ship_from_address_id and a.status = 'ACTIVE'
        where il.seller_id = $1 and il.status = 'ACTIVE' order by a.is_default desc, il.fulfillment_priority, a.created_at, il.id`,
      [sellerId],
    );
  }

  /** What the stock screens show of each address: no street. */
  private async stockLocations(sellerId: string) {
    return (await this.locations(sellerId)).map(({ id, label, main, city, region, countryCode }) => ({ id, label, main, city, region, countryCode }));
  }

  /**
   * Location whose stock is about to change: the one given or the main one. The shared lock keeps it open until the
   * transaction ends (closing an address moves its stock first).
   */
  async stockLocation(c: PoolClient, sellerId: string, locationId?: string | null): Promise<string> {
    const loc = await this.db.one<{ id: string }>(
      `select id from public.inventory_locations where seller_id = $1 and status = 'ACTIVE' and ($2::uuid is null or id = $2) order by fulfillment_priority limit 1 for share`,
      [sellerId, locationId ?? null], c);
    if (loc) return loc.id;
    if (locationId) throw notFound('Dirección');
    throw conflict('INVENTORY_LOCATION_MISSING', 'Tu tienda no tiene un almacén activo.');
  }

  /** Store pickup: whether this store hands orders over at its address, with its hours and instructions. */
  async storePickup(sellerId: string) {
    const [all, a] = await Promise.all([
      this.settings.all(),
      this.db.one(
        `select a.line1, a.line2, a.city, a.region, a.postal_code, a.country_code, ${ADDRESS_PICKUP_SQL('a')} as enabled, l.hours, l.instructions,
                (select count(*)::int from public.shipments sh where sh.seller_id = $1 and ${WAITING_PICKUP_SQL('sh')}) as waiting
           from public.seller_ship_from_addresses a
           left join lateral (select to_jsonb(il)->>'pickup_hours' as hours, to_jsonb(il)->>'pickup_instructions' as instructions
                                from public.inventory_locations il where il.ship_from_address_id = a.id and il.status = 'ACTIVE' order by il.fulfillment_priority limit 1) l on true
          where a.seller_id = $1 and a.status = 'ACTIVE' order by a.is_default desc, a.created_at limit 1`,
        [sellerId],
      ),
    ]);
    const rate = (all['shipping.rates'] ?? []).find((r) => r.code === STORE_PICKUP);
    const { collectDays, reminderDays, extendDays, maxExtensions } = all['shipping.pickup'];
    return {
      /** The marketplace offers store pickup (it has a rate). */
      offered: !!rate,
      enabled: !!a && a.enabled !== false,
      hours: a?.hours ?? '',
      instructions: a?.instructions ?? '',
      address: a ? { line1: a.line1, line2: a.line2, city: a.city, region: a.region, postalCode: a.postal_code, countryCode: a.country_code } : null,
      waiting: a?.waiting ?? 0,
      terms: { collectDays, reminderDays, extendDays, maxExtensions },
    };
  }

  /** Orders already bought for pickup are not touched: the store still has to hand them over. */
  async updateStorePickup(sellerId: string, input: { enabled: boolean; hours?: string; instructions?: string }) {
    const n = await this.db.exec(
      `update public.inventory_locations set pickup_enabled = $2, pickup_hours = $3, pickup_instructions = $4, updated_at = now()
        where status = 'ACTIVE' and ship_from_address_id = (select id from public.seller_ship_from_addresses where seller_id = $1 and status = 'ACTIVE' order by is_default desc, created_at limit 1)`,
      [sellerId, input.enabled, input.hours?.trim() || null, input.instructions?.trim() || null],
    );
    if (!n) throw notFound('Dirección de despacho');
    return this.storePickup(sellerId);
  }

  /**
   * Fiscal data (optional at sign-up). Every field is validated only when given; a tax ID needs a legal name,
   * because receipts print them together.
   */
  private async normalizeLegal(input: LegalInput) {
    const legalName = input.legalName?.trim() || undefined;
    const rawTax = input.taxId?.trim();
    const taxDigits = rawTax ? rawTax.toUpperCase().replace(/[^A-Z0-9]/g, '') : undefined;
    if (rawTax && (taxDigits!.length < 4 || taxDigits!.length > 20))
      throw badRequest('TAX_ID_INVALID', 'Ingresa un número de identificación fiscal válido.');
    if (input.entityType && !ENTITY_TYPES.includes(input.entityType)) throw badRequest('ENTITY_TYPE_INVALID', 'Tipo de entidad inválido.');
    if (taxDigits && !legalName) throw badRequest('LEGAL_NAME_REQUIRED', 'Indica el nombre o razón social junto con la identificación fiscal.');
    const countryCode = input.countryCode?.trim() ? await normalizeCountry(this.db, input.countryCode) : undefined;
    return { legalName, entityType: input.entityType || undefined, countryCode, taxDigits };
  }

  /** Upserts the legal profile; a tax ID left blank keeps the one already stored. */
  private async writeLegal(sellerId: string, legal: Awaited<ReturnType<SellerService['normalizeLegal']>>, c?: any) {
    await this.db.exec(
      `insert into public.seller_legal_profiles (seller_id, legal_name, entity_type_code, registration_country_code, tax_identifier_ciphertext, tax_identifier_last4, encryption_key_version)
       values ($1,$2,$3,$4,$5,$6,case when $5::bytea is null then null else $7::int end)
       on conflict (seller_id) do update set legal_name = excluded.legal_name, entity_type_code = excluded.entity_type_code,
              registration_country_code = excluded.registration_country_code,
              tax_identifier_ciphertext = coalesce(excluded.tax_identifier_ciphertext, seller_legal_profiles.tax_identifier_ciphertext),
              tax_identifier_last4 = coalesce(excluded.tax_identifier_last4, seller_legal_profiles.tax_identifier_last4),
              encryption_key_version = coalesce(excluded.encryption_key_version, seller_legal_profiles.encryption_key_version)`,
      [sellerId, legal.legalName, legal.entityType ?? null, legal.countryCode ?? null, legal.taxDigits ? encrypt(legal.taxDigits) : null,
       legal.taxDigits ? last4(legal.taxDigits) : null, KEY_VERSION],
      c,
    );
  }

  /**
   * KYB: a store with complete fiscal data (legal name, tax ID and registration country) is queued for staff
   * review (Admin → Vendedores). The public "verified" badge is only granted by an administrator; a store never
   * verifies itself. A verification the admin rejected (FAILED) is re-queued only when the data changes.
   */
  private async autoVerify(sellerId: string, legal: { legalName?: string; entityType?: string; countryCode?: string; taxDigits?: string }, c?: any) {
    const p = await this.db.one<{ legal_name: string | null; has_tax: boolean; country: string | null; last4: string | null; entity: string | null; vstatus: string }>(
      `select slp.legal_name, (slp.tax_identifier_ciphertext is not null) as has_tax, slp.registration_country_code as country, slp.tax_identifier_last4 as last4,
              slp.entity_type_code as entity, s.verification_status as vstatus
         from public.sellers s left join public.seller_legal_profiles slp on slp.seller_id = s.id where s.id = $1`,
      [sellerId],
      c,
    );
    if (!p || p.vstatus === 'VERIFIED') return;
    if (!(p.legal_name && p.has_tax && p.country)) return;
    const open = await this.db.one(
      `select 1 from public.seller_verifications where seller_id = $1 and verification_type = 'KYB' and status in ('PENDING','SUBMITTED','IN_REVIEW') limit 1`,
      [sellerId],
      c,
    );
    if (open) return;
    const insert = () =>
      this.db.exec(
        `insert into public.seller_verifications (seller_id, verification_type, provider_code, status, requested_at, submitted_at, metadata)
         values ($1,'KYB','AUTO','SUBMITTED',now(),now(), jsonb_build_object('tax_id_last4', $2::text, 'entity_type', $3::text, 'country', $4::text))`,
        [sellerId, legal.taxDigits ? last4(legal.taxDigits) : p.last4, p.entity, p.country],
        c,
      );
    if (c) await this.db.optional(c, insert);
    else await insert().catch(() => undefined);
  }

  /** The store completes or corrects its fiscal data from its settings. */
  async updateLegal(sellerId: string, input: LegalInput) {
    const legal = await this.normalizeLegal(input);
    if (!legal.legalName) throw badRequest('LEGAL_NAME_REQUIRED', 'Indica el nombre o razón social.');
    await this.db.tx(async (c) => {
      const before = await this.db.one(
        `select slp.legal_name, slp.entity_type_code, slp.registration_country_code, slp.tax_identifier_ciphertext
           from public.seller_legal_profiles slp where slp.seller_id = $1 for update`,
        [sellerId],
        c,
      );
      await this.writeLegal(sellerId, legal, c);
      // A changed legal identity is a new identity: the store loses its verified badge and goes back to review.
      const after = await this.db.one(
        `select slp.legal_name, slp.entity_type_code, slp.registration_country_code, slp.tax_identifier_ciphertext
           from public.seller_legal_profiles slp where slp.seller_id = $1`,
        [sellerId],
        c,
      );
      const changed = !before || ['legal_name', 'entity_type_code', 'registration_country_code'].some((k) => (before[k] ?? null) !== (after?.[k] ?? null))
        || !Buffer.from(before.tax_identifier_ciphertext ?? '').equals(Buffer.from(after?.tax_identifier_ciphertext ?? ''));
      if (changed) {
        await this.db.exec(
          `update public.sellers set verification_status = case when verification_status in ('VERIFIED','FAILED') then 'NOT_STARTED' else verification_status end,
                  identity_verified_at = null, identity_verified_by = null, identity_verification_method = null, version = version + 1
            where id = $1 and (verification_status in ('VERIFIED','FAILED') or identity_verified_at is not null)`,
          [sellerId],
          c,
        );
        await this.db.optional(c, () =>
          this.db.exec(
            `update public.seller_verifications set status = 'REJECTED', rejected_at = now(), failure_reason = 'Datos fiscales modificados por la tienda'
              where seller_id = $1 and verification_type = 'KYB' and status in ('PENDING','SUBMITTED','IN_REVIEW')`,
            [sellerId],
            c,
          ),
        );
      }
      await this.autoVerify(sellerId, legal, c);
    });
    return this.store(sellerId);
  }

  async updateStore(sellerId: string, input: { displayName?: string; shortDescription?: string; description?: string; supportEmail?: string; supportPhone?: string }) {
    // The support phone takes the calling code of the store's country when typed without "+".
    if (input.supportPhone?.trim()) {
      const origin = await this.db.one<{ country_code: string }>(
        `select country_code from public.seller_ship_from_addresses where seller_id = $1 and status = 'ACTIVE' order by is_default desc limit 1`, [sellerId]);
      if (origin) input = { ...input, supportPhone: normalizePhone(await countryGeo(this.db, origin.country_code), input.supportPhone) ?? '' };
    }
    await this.db.exec(
      `update public.seller_store_profiles set display_name = coalesce(nullif(btrim($2),''), display_name), short_description = $3,
              description = $4, support_email = nullif(btrim($5),''), support_phone = nullif(btrim($6),'')
        where seller_id = $1`,
      [sellerId, input.displayName ?? '', input.shortDescription?.trim() || null, input.description?.trim() || null, input.supportEmail ?? '', input.supportPhone ?? ''],
    );
    return this.store(sellerId);
  }

  /**
   * The store's hero. Only the store's own products count (any not archived: a draft shows once published),
   * in the order the seller chose.
   */
  async updateStoreHero(sellerId: string, input: Partial<StoreHero>) {
    const hero = normalizeStoreHero(input);
    if (hero.productIds.length) {
      const own = new Set((await this.db.many<{ id: string }>(
        `select id from public.products where seller_id = $1 and id = any($2::uuid[]) and status <> 'ARCHIVED'`,
        [sellerId, hero.productIds],
      )).map((r) => r.id.toLowerCase()));
      hero.productIds = hero.productIds.filter((id) => own.has(id));
    }
    await this.db.exec(`update public.seller_store_profiles set hero = $2::jsonb where seller_id = $1`, [sellerId, JSON.stringify(hero)]);
    return this.store(sellerId);
  }

  async uploadStoreImage(user: RequestUser, sellerId: string, kind: 'logo' | 'banner', file: Express.Multer.File) {
    const assetId = await this.supa.uploadSellerImage(sellerId, user.id, file, 'store', 'PUBLIC');
    const col = kind === 'logo' ? 'logo_asset_id' : 'banner_asset_id';
    await this.db.tx(async (c) => {
      const old = await this.db.one(`select ${col} as id from public.seller_store_profiles where seller_id = $1 for update`, [sellerId], c);
      await this.db.exec(`update public.seller_store_profiles set ${col} = $2 where seller_id = $1`, [sellerId, assetId], c);
      if (old?.id && old.id !== assetId) await this.retireAsset(c, sellerId, old.id);
    });
    return { url: mediaUrl(assetId) };
  }

  async removeStoreImage(sellerId: string, kind: 'logo' | 'banner') {
    const col = kind === 'logo' ? 'logo_asset_id' : 'banner_asset_id';
    await this.db.tx(async (c) => {
      const old = await this.db.one(`select ${col} as id from public.seller_store_profiles where seller_id = $1 for update`, [sellerId], c);
      await this.db.exec(`update public.seller_store_profiles set ${col} = null where seller_id = $1`, [sellerId], c);
      if (old?.id) await this.retireAsset(c, sellerId, old.id);
    });
    return { ok: true };
  }

  /** A removed or replaced store/product image stops being served once nothing uses it any more. */
  private async retireAsset(c: PoolClient, sellerId: string, assetId: string) {
    await this.db.optional(c, () =>
      this.db.exec(
        `update public.assets set status = 'DELETED', deleted_at = now()
          where id = $1 and owner_seller_id = $2 and status = 'READY'
            and not exists (select 1 from public.product_media pm where pm.asset_id = $1)
            and not exists (select 1 from public.seller_store_profiles sp where sp.logo_asset_id = $1 or sp.banner_asset_id = $1)`,
        [assetId, sellerId],
        c,
      ),
    );
  }

  // ------------------------------------------------------------------ products
  async listProducts(sellerId: string, q: { status?: string; search?: string; page?: number; pageSize?: number }) {
    const currency = await this.settings.currency();
    const params: unknown[] = [sellerId, currency];
    const where = ['p.seller_id = $1', `p.status <> 'ARCHIVED'`];
    if (q.status) {
      params.push(q.status);
      where.push(`p.status = $${params.length}`);
    }
    if (q.search?.trim()) {
      params.push(likeText(q.search));
      where.push(`(p.title ilike $${params.length} or exists (select 1 from public.product_variants v where v.product_id = p.id and v.sku ilike $${params.length}))`);
    }
    const pageSize = clampPageSize(q.pageSize, (await this.settings.get('catalog.listing')).sellerStats.sellerListRows, 100);
    const { rows, ...paging } = await readPage(q.page, pageSize, (offset) => this.db.many(
      `select p.id, p.slug, p.title, p.status, p.updated_at, p.published_at, c.name as category,
              (select min(vpv.amount)::text from public.product_variants v join public.variant_price_versions vpv on vpv.variant_id = v.id
                 where v.product_id = p.id and v.status = 'ACTIVE' and vpv.status = 'ACTIVE' and vpv.currency_code = $2) as price,
              (select v.sku from public.product_variants v where v.product_id = p.id order by v.is_default desc, v.created_at limit 1) as sku,
              (select count(*) from public.product_variants v where v.product_id = p.id and v.status = 'ACTIVE')::int as variants,
              coalesce((select sum(ii.on_hand) from public.inventory_items ii join public.product_variants v on v.id = ii.variant_id
                         where v.product_id = p.id and v.status = 'ACTIVE' and ii.status = 'ACTIVE'),0)::int as stock,
              (select pm.asset_id from public.product_media pm where pm.product_id = p.id order by pm.is_primary desc, pm.sort_order limit 1) as image_id,
              (select r.decision_reason from public.product_moderation_reviews r where r.product_id = p.id order by r.created_at desc limit 1) as last_review_note,
              count(*) over() as total
         from public.products p join public.categories c on c.id = p.category_id
        where ${where.join(' and ')}
        order by p.updated_at desc, p.id limit ${pageSize} offset ${offset}`,
      params,
    ));
    const counts = await this.db.one(
      `select count(*) filter (where status <> 'ARCHIVED')::int as total, count(*) filter (where status = 'ACTIVE')::int as active,
              count(*) filter (where status = 'PENDING_REVIEW')::int as pending, count(*) filter (where status = 'DRAFT')::int as draft,
              count(*) filter (where status = 'REJECTED')::int as rejected, count(*) filter (where status = 'PAUSED')::int as paused
         from public.products where seller_id = $1`,
      [sellerId],
    );
    return {
      items: rows.map((r: any) => ({
        id: r.id,
        slug: r.slug,
        title: r.title,
        status: r.status,
        category: r.category,
        price: r.price,
        sku: r.sku,
        variants: r.variants,
        stock: r.stock,
        imageUrl: r.image_id ? mediaUrl(r.image_id) : null,
        updatedAt: r.updated_at,
        publishedAt: r.published_at,
        reviewNote: r.last_review_note,
      })),
      counts,
      ...paging,
    };
  }

  async getProduct(sellerId: string, productId: string) {
    const currency = await this.settings.currency();
    const p = await this.db.one(
      `select p.*, b.name as brand_name, seo.meta_title, seo.meta_description
         from public.products p left join public.brands b on b.id = p.brand_id
         left join public.product_seo seo on seo.product_id = p.id
        where p.id = $1 and p.seller_id = $2`,
      [productId, sellerId],
    );
    if (!p) throw notFound('Producto');
    const [options, variants, media, attributes, review, video, locations] = await Promise.all([
      this.db.many(
        `select o.id, o.name, coalesce(json_agg(json_build_object('id', v.id, 'label', v.label, 'swatch', v.swatch_value) order by v.sort_order)
                  filter (where v.id is not null), '[]') as values
           from public.product_options o join public.product_option_values v on v.option_id = o.id
          -- only values still used by a live variant (removed options/values stay in the table for history)
          where o.product_id = $1 and exists (select 1 from public.variant_option_assignments a join public.product_variants pv on pv.id = a.variant_id
                                                where a.option_value_id = v.id and pv.status <> 'ARCHIVED')
          group by o.id order by o.sort_order`,
        [productId],
      ),
      this.db.many(
        `select v.id, v.sku, v.status, v.weight_value::text as weight, v.length_value::text as length, v.width_value::text as width,
                v.height_value::text as height,
                (select vpv.amount::text from public.variant_price_versions vpv where vpv.variant_id = v.id and vpv.currency_code = $2
                   and vpv.status = 'ACTIVE' order by vpv.effective_from desc limit 1) as price,
                (select vpv.compare_at_amount::text from public.variant_price_versions vpv where vpv.variant_id = v.id and vpv.currency_code = $2
                   and vpv.status = 'ACTIVE' order by vpv.effective_from desc limit 1) as compare_at,
                coalesce((select sum(on_hand) from public.inventory_items ii where ii.variant_id = v.id and ii.status = 'ACTIVE'),0)::int as stock,
                coalesce((select sum(reserved) from public.inventory_items ii where ii.variant_id = v.id and ii.status = 'ACTIVE'),0)::int as reserved,
                (select json_agg(json_build_object('locationId', ii.location_id, 'stock', ii.on_hand, 'reserved', ii.reserved))
                   from public.inventory_items ii where ii.variant_id = v.id and ii.status = 'ACTIVE') as stocks,
                coalesce((select json_object_agg(o.name, ov.label) from public.variant_option_assignments a
                           join public.product_options o on o.id = a.option_id join public.product_option_values ov on ov.id = a.option_value_id
                          where a.variant_id = v.id), '{}') as option_values
           from public.product_variants v where v.product_id = $1 and v.status <> 'ARCHIVED' order by v.is_default desc, v.created_at`,
        [productId, currency],
      ),
      this.db.many(`select id, asset_id, is_primary, sort_order, variant_id from public.product_media where product_id = $1 order by is_primary desc, sort_order`, [productId]),
      this.db.many(
        `select pav.attribute_definition_id as definition_id, coalesce(pav.value_text, pav.value_number::text, pav.value_boolean::text) as value
           from public.product_attribute_values pav where pav.product_id = $1 order by pav.attribute_definition_id, pav.position`,
        [productId],
      ),
      this.db.one(`select status, decision_reason, reviewed_at from public.product_moderation_reviews where product_id = $1 order by created_at desc limit 1`, [productId]),
      this.db.one(`select * from public.nx_product_videos where product_id = $1`, [productId]),
      this.stockLocations(sellerId),
    ]);
    return {
      id: p.id,
      slug: p.slug,
      title: p.title,
      status: p.status,
      categoryId: p.category_id,
      taxClass: p.tax_class ?? null,
      taxClassPending: p.tax_class_pending === true,
      condition: p.item_condition ?? null,
      sizeGuide: p.size_guide ?? null,
      brandName: p.brand_name,
      shortDescription: p.short_description,
      description: p.description,
      seo: { slug: p.slug, metaTitle: p.meta_title, metaDescription: p.meta_description },
      options: options.map((o: any) => ({ id: o.id, name: o.name, values: o.values })),
      variants: variants.map((v: any) => ({
        id: v.id, sku: v.sku, status: v.status, price: v.price, compareAtPrice: v.compare_at, stock: v.stock, reserved: v.reserved, stocks: v.stocks ?? [],
        weightKg: v.weight, lengthCm: v.length, widthCm: v.width, heightCm: v.height, optionValues: v.option_values,
      })),
      media: media.map((m: any) => ({ id: m.id, url: mediaUrl(m.asset_id), isPrimary: m.is_primary, sortOrder: m.sort_order, variantId: m.variant_id ?? null })),
      attributes,
      locations,
      video: toProductVideo(video),
      lastReview: review,
    };
  }

  /** `stockLocationId`: address the stock of the variants belongs to, for callers that give one figure per variant (Excel). */
  async saveProduct(user: RequestUser, sellerId: string, input: ProductInput, productId?: string, opts: { stockLocationId?: string } = {}) {
    this.validateProduct(input, { autoSku: true });
    const currency = await this.settings.currency();
    const moderation = await this.settings.get('features.mandatory_moderation');
    const id = await this.db.tx(async (c) => {
      const seller = await this.db.one(`select status from public.sellers where id = $1`, [sellerId], c);
      if (!seller || ['SUSPENDED', 'CLOSED', 'REJECTED'].includes(seller.status))
        throw new AppError('SELLER_NOT_ALLOWED', 'Tu tienda no puede publicar productos en este momento.', HttpStatus.FORBIDDEN);
      const cat = await this.db.one(`select id from public.categories where id = $1 and status = 'ACTIVE'`, [input.categoryId], c);
      if (!cat) throw badRequest('CATEGORY_INVALID', 'Selecciona una categoría válida.');
      const brandId = input.brandName?.trim() ? await this.ensureBrand(c, input.brandName.trim()) : null;

      let product: any;
      let contentChanged = true;
      let contentBefore: string | null = null;
      // The tax class decides how much of the price is tax: staff approve every class the seller picks. The mark stays
      // on the product until then, so saving it in a draft or a paused product and publishing later is reviewed too.
      let taxClassPending = !!input.taxClass;
      if (productId) {
        product = await this.db.one(`select * from public.products where id = $1 and seller_id = $2 for update`, [productId, sellerId], c);
        if (!product) throw notFound('Producto');
        if (product.status === 'ARCHIVED') throw conflict('PRODUCT_ARCHIVED', 'El producto está archivado.');
        contentBefore = await this.contentFingerprint(c, product.id);
        contentChanged =
          product.title !== input.title.trim() || (product.description ?? '') !== input.description.trim() || product.category_id !== input.categoryId;
        taxClassPending = product.tax_class_pending === true;
        // Going back to the category's class needs no approval on a product that was never published.
        if (input.taxClass !== undefined && (input.taxClass ?? null) !== (product.tax_class ?? null)) taxClassPending = !!input.taxClass || !!product.published_at;
        const slug = await this.uniqueSlug(c, input.seo?.slug || input.title, product.id);
        await this.db.exec(
          `update public.products set title = $2, slug = $3, category_id = $4, brand_id = $5, short_description = $6, description = $7, tax_class = $8,
                  item_condition = $9, size_guide = $10, tax_class_pending = $11, version = version + 1
            where id = $1`,
          [product.id, input.title.trim(), slug, input.categoryId, brandId, input.shortDescription?.trim() || null, input.description.trim(),
            input.taxClass === undefined ? product.tax_class : input.taxClass,
            input.condition === undefined ? product.item_condition : input.condition,
            input.sizeGuide === undefined ? product.size_guide : input.sizeGuide?.trim() || null,
            taxClassPending],
          c,
        );
      } else {
        const slug = await this.uniqueSlug(c, input.seo?.slug || input.title);
        product = await this.db.one(
          `insert into public.products (seller_id, category_id, brand_id, product_type_code, title, slug, short_description, description, status, requires_shipping, tax_class, item_condition, size_guide, tax_class_pending)
           values ($1,$2,$3,'PHYSICAL',$4,$5,$6,$7,'DRAFT',true,$8,$9,$10,$11) returning *`,
          [sellerId, input.categoryId, brandId, input.title.trim(), slug, input.shortDescription?.trim() || null, input.description.trim(), input.taxClass || null, input.condition ?? null, input.sizeGuide?.trim() || null, taxClassPending],
          c,
        );
        await this.db.exec(`insert into public.product_status_history (product_id, from_status, to_status, changed_by, reason) values ($1,null,'DRAFT',$2,'Producto creado')`, [product.id, user.id], c);
      }
      await this.db.exec(
        `insert into public.product_seo (product_id, meta_title, meta_description) values ($1,$2,$3)
         on conflict (product_id) do update set meta_title = excluded.meta_title, meta_description = excluded.meta_description`,
        [product.id, input.seo?.metaTitle?.trim() || null, input.seo?.metaDescription?.trim() || null],
        c,
      );

      // ---- options
      const optionMap = new Map<string, { id: string; values: Map<string, string> }>();
      for (const [i, o] of (input.options ?? []).entries()) {
        const code = slugify(o.name, 40);
        const opt = await this.db.one(
          `insert into public.product_options (product_id, code, name, display_type, sort_order) values ($1,$2,$3,$4,$5)
           on conflict (product_id, code) do update set name = excluded.name, display_type = excluded.display_type, sort_order = excluded.sort_order returning id`,
          [product.id, code, o.name.trim(), o.values.some((v) => v.swatch) ? 'SWATCH' : 'BUTTON', i],
          c,
        );
        const values = new Map<string, string>();
        for (const [j, v] of o.values.entries()) {
          const vr = await this.db.one(
            `insert into public.product_option_values (option_id, code, label, swatch_value, sort_order) values ($1,$2,$3,$4,$5)
             on conflict (option_id, code) do update set label = excluded.label, swatch_value = excluded.swatch_value, sort_order = excluded.sort_order returning id`,
            [opt!.id, slugify(v.label, 40), v.label.trim(), v.swatch?.trim() || null, j],
            c,
          );
          values.set(v.label.trim().toLowerCase(), vr!.id);
        }
        optionMap.set(o.name.trim().toLowerCase(), { id: opt!.id, values });
      }

      // ---- variants
      // The first one is the main address. Shared lock: none can be closed while this save writes its stock.
      const locations = (await this.db.many<{ id: string; priority: number }>(
        `select id, fulfillment_priority as priority from public.inventory_locations where seller_id = $1 and status = 'ACTIVE' order by id for share`,
        [sellerId],
        c,
      )).sort((a, b) => a.priority - b.priority).map((l) => l.id);
      if (!locations.length) throw conflict('NO_INVENTORY_LOCATION', 'Configura tu almacén antes de crear productos.');
      if (opts.stockLocationId && !locations.includes(opts.stockLocationId)) throw notFound('Dirección');
      const keptVariantIds: string[] = [];
      // Only one live default per product (uq_product_variants_default): clear it first so the
      // first variant of this save can take it, even when variants were added, removed or reordered.
      if (productId)
        await this.db.exec(`update public.product_variants set is_default = false where product_id = $1 and is_default`, [product.id], c);
      // Automatic SKUs: one stem per product, unique in the store; every SKU of this save is distinct.
      const usedSkus = new Set(input.variants.map((v) => v.sku?.trim().toLowerCase()).filter((x): x is string => !!x));
      let stem: string | null = null;
      const productStem = async () => {
        if (stem) return stem;
        const own = await this.db.many<{ sku: string }>(`select sku from public.product_variants where product_id = $1 order by created_at`, [product.id], c);
        stem = own.map((r) => ownStem(r.sku)).find((x) => x) ?? null;
        for (let i = 0; !stem && i < 25; i++) {
          const candidate = `${skuPrefix(input.title)}-${skuCode()}`;
          const taken = await this.db.one(
            `select 1 from public.product_variants where seller_id = $1 and (lower(sku) = lower($2) or lower(sku) like lower($2) || '-%') limit 1`,
            [sellerId, candidate],
            c,
          );
          if (!taken) stem = candidate;
        }
        if (!stem) throw conflict('SKU_GENERATION_FAILED', 'No se pudo generar el SKU. Escribe uno manualmente.');
        return stem;
      };
      const autoSku = async (values: string[], variantId: string | null) => {
        const base = [await productStem(), skuSuffix(values)].filter(Boolean).join('-').slice(0, 58);
        for (let n = 1; n < 100; n++) {
          const sku = n === 1 ? base : `${base}-${n}`;
          if (usedSkus.has(sku.toLowerCase())) continue;
          const taken = await this.db.one(
            `select 1 from public.product_variants where seller_id = $1 and lower(sku) = lower($2) and ($3::uuid is null or id <> $3)`,
            [sellerId, sku, variantId],
            c,
          );
          if (taken) continue;
          usedSkus.add(sku.toLowerCase());
          return sku;
        }
        throw conflict('SKU_GENERATION_FAILED', 'No se pudo generar el SKU. Escribe uno manualmente.');
      };
      for (const [idx, v] of input.variants.entries()) {
        const entries = Object.entries(v.optionValues ?? {}).filter(([, val]) => val);
        const combinationKey = entries.length
          ? entries.map(([k, val]) => `${slugify(k, 40)}=${slugify(val, 40)}`).sort().join('|')
          : 'default';
        const title = entries.length ? entries.map(([, val]) => val).join(' / ') : null;
        let variant = v.id
          ? await this.db.one(`select * from public.product_variants where id = $1 and product_id = $2`, [v.id, product.id], c)
          : await this.db.one(`select * from public.product_variants where product_id = $1 and combination_key = $2`, [product.id, combinationKey], c);
        const dims = v.lengthCm && v.widthCm && v.heightCm ? [v.lengthCm, v.widthCm, v.heightCm, 'cm'] : [null, null, null, null];
        const weight = v.weightKg ? [v.weightKg, 'kg'] : [null, null];
        // Left empty: a saved variant keeps its SKU (stock and orders refer to it); a new one gets an automatic one.
        const sku = v.sku?.trim() || variant?.sku || (await autoSku(entries.map(([, val]) => val), variant?.id ?? null));
        const skuTaken = await this.db.one(
          `select 1 from public.product_variants where seller_id = $1 and lower(sku) = lower($2) and ($3::uuid is null or id <> $3)`,
          [sellerId, sku, variant?.id ?? null],
          c,
        );
        if (skuTaken) throw conflict('SKU_TAKEN', `El SKU ${sku} ya existe en tu tienda.`);
        if (variant) {
          await this.db.exec(
            `update public.product_variants set sku = $2, title = $3, combination_key = $4, status = 'ACTIVE', archived_at = null, is_default = $5,
                    weight_value = $6, weight_unit = $7, length_value = $8, width_value = $9, height_value = $10, dimension_unit = $11, version = version + 1
              where id = $1`,
            [variant.id, sku, title, combinationKey, idx === 0, ...weight, ...dims],
            c,
          );
        } else {
          variant = await this.db.one(
            `insert into public.product_variants (product_id, seller_id, sku, title, status, is_default, combination_key,
                     weight_value, weight_unit, length_value, width_value, height_value, dimension_unit)
             values ($1,$2,$3,$4,'ACTIVE',$5,$6,$7,$8,$9,$10,$11,$12) returning *`,
            [product.id, sellerId, sku, title, idx === 0, combinationKey, ...weight, ...dims],
            c,
          );
        }
        keptVariantIds.push(variant.id);
        await this.db.exec(`delete from public.variant_option_assignments where variant_id = $1`, [variant.id], c).catch(() => undefined);
        for (const [k, val] of entries) {
          const opt = optionMap.get(k.trim().toLowerCase());
          const valId = opt?.values.get(val.trim().toLowerCase());
          if (!opt || !valId) throw badRequest('VARIANT_OPTION_INVALID', `La opción "${k}: ${val}" no está definida.`);
          await this.db.exec(
            `insert into public.variant_option_assignments (variant_id, product_id, option_id, option_value_id) values ($1,$2,$3,$4)`,
            [variant.id, product.id, opt.id, valId],
            c,
          );
        }
        await this.setPrice(c, user.id, sellerId, variant.id, currency, v.price, v.compareAtPrice ?? null);
        await this.saveStock(c, user.id, sellerId, variant.id, locations, v, opts.stockLocationId);
      }
      // archive removed variants
      const removed = await this.db.many(
        `select id from public.product_variants where product_id = $1 and status <> 'ARCHIVED' and not (id = any($2::uuid[]))`,
        [product.id, keptVariantIds],
        c,
      );
      if (removed.length) {
        // A photo saved on a removed variant stays with its color: it moves to a kept variant of the
        // same color (the store shows a color's photo for all its sizes). With no such variant it is unlinked.
        const colorOptionIds = (input.options ?? [])
          .filter((o) => isColorOption(o.name) || o.values.some((v) => v.swatch))
          .map((o) => optionMap.get(o.name.trim().toLowerCase())?.id)
          .filter((id): id is string => !!id);
        await this.db.exec(
          `update public.product_media pm set variant_id = (
              select kept.variant_id from public.variant_option_assignments gone
                join public.variant_option_assignments kept on kept.option_value_id = gone.option_value_id
                join public.product_variants pv on pv.id = kept.variant_id
               where gone.variant_id = pm.variant_id and gone.option_id = any($3::uuid[]) and kept.variant_id = any($4::uuid[])
               order by pv.is_default desc, pv.created_at limit 1)
            where pm.product_id = $1 and pm.variant_id = any($2::uuid[])`,
          [product.id, removed.map((v) => v.id), colorOptionIds, keptVariantIds], c,
        );
      }
      for (const r of removed)
        await this.db.exec(`update public.product_variants set status = 'ARCHIVED', archived_at = now(), is_default = false where id = $1`, [r.id], c);

      // ---- attributes
      if (input.attributes) {
        await this.db.exec(`delete from public.product_attribute_values where product_id = $1`, [product.id], c);
        // Only attributes of the product's category (or its ancestors), each validated by its type/options.
        const defs = new Map(
          (await this.attributeDefinitionRows(input.categoryId, c)).map((d: any) => [d.id, d]),
        );
        const problems: string[] = [];
        const rows: Array<{ id: string; position: number; columns: (string | number | boolean | null)[] }> = [];
        const seen = new Map<string, Set<string>>();
        for (const a of input.attributes.filter((x) => x.value?.toString().trim())) {
          const def = defs.get(a.definitionId);
          if (!def) {
            problems.push('Un atributo no corresponde a la categoría seleccionada.');
            continue;
          }
          try {
            const columns = normalizeAttributeValue(def, a.value);
            const values = seen.get(def.id) ?? new Set<string>();
            if (values.size && def.code !== 'style') throw new AttributeValueError(`${def.name}: elige un solo valor.`);
            const key = String(columns.find((value) => value !== null)).toLowerCase();
            if (values.has(key)) continue;
            rows.push({ id: def.id, position: values.size, columns });
            values.add(key);
            seen.set(def.id, values);
          } catch (e) {
            if (e instanceof AttributeValueError) problems.push(e.message);
            else throw e;
          }
        }
        if (input.action === 'SUBMIT') {
          const filled = new Set(rows.map((row) => row.id));
          for (const d of defs.values()) if (d.required && !filled.has(d.id)) problems.push(`${d.name}: es obligatorio.`);
        }
        if (problems.length)
          throw badRequest('ATTRIBUTES_INVALID', 'Revisa los atributos del producto.', [{ field: 'attributes', errors: [...new Set(problems)] }]);
        for (const row of rows) {
          await this.db.exec(
            `insert into public.product_attribute_values (product_id, attribute_definition_id, position, value_text, value_number, value_boolean)
             values ($1,$2,$3,$4,$5,$6)`,
            [product.id, row.id, row.position, ...row.columns],
            c,
          );
        }
      }

      // Texts changed → translate them in the background. Same transaction as the edit, so the job's
      // source_hash always matches the saved texts (catalog search uses it to skip outdated translations).
      // Before the status transitions: they return early when a live product needs no review.
      await this.translations.enqueue(product.id, c);

      // ---- status transitions
      // Any customer-visible content (brand, texts, attributes, options, variants) counts; price/stock don't.
      if (contentBefore !== null && !contentChanged) contentChanged = contentBefore !== (await this.contentFingerprint(c, product.id));
      const current = (await this.db.one(`select status from public.products where id = $1`, [product.id], c))!.status;
      const needsReview = ['ACTIVE', 'OUT_OF_STOCK'].includes(current) && ((contentChanged && moderation) || taxClassPending);
      if (input.action === 'SUBMIT') {
        if (!['DRAFT', 'REJECTED', 'PAUSED'].includes(current) && !needsReview)
          return product.id;
        const hasMedia = await this.db.one(`select 1 from public.product_media where product_id = $1 limit 1`, [product.id], c);
        if (!hasMedia) throw badRequest('PRODUCT_IMAGE_REQUIRED', 'Agrega al menos una imagen antes de publicar.');
        const sellerActive = seller.status === 'ACTIVE';
        if (moderation || taxClassPending) {
          await this.transition(c, product.id, current, 'PENDING_REVIEW', user.id, 'Enviado a revisión');
          await this.db.exec(`update public.product_moderation_reviews set status = 'CANCELLED', updated_at = now() where product_id = $1 and status = 'PENDING'`, [product.id], c);
          await this.db.exec(
            `insert into public.product_moderation_reviews (product_id, submitted_product_version, status, submitted_by, submitted_at)
             select id, version, 'PENDING', $2, now() from public.products where id = $1`,
            [product.id, user.id],
            c,
          );
        } else if (sellerActive) {
          await this.transition(c, product.id, current, 'ACTIVE', user.id, 'Publicado sin moderación');
        } else {
          await this.transition(c, product.id, current, 'PENDING_REVIEW', user.id, 'Pendiente de aprobación de la tienda');
        }
      } else if (needsReview) {
        await this.transition(c, product.id, current, 'PENDING_REVIEW', user.id, 'Cambios de contenido requieren revisión');
        await this.db.exec(
          `insert into public.product_moderation_reviews (product_id, submitted_product_version, status, submitted_by, submitted_at)
           select id, version, 'PENDING', $2, now() from public.products where id = $1`,
          [product.id, user.id],
          c,
        );
      }
      return product.id;
    });
    return this.getProduct(sellerId, id);
  }

  /** Hash of the moderated, customer-visible content of a product (excludes price and stock). */
  private async contentFingerprint(c: PoolClient, productId: string): Promise<string> {
    const r = await this.db.one<{ h: string }>(
      `select md5(concat_ws('|', p.title, p.description, p.category_id, p.brand_id, p.short_description, p.item_condition, p.size_guide, p.tax_class,
                (select string_agg(concat_ws(':', a.attribute_definition_id, a.position, a.value_text, a.value_number, a.value_boolean, a.value_json), ',' order by a.attribute_definition_id, a.position)
                   from public.product_attribute_values a where a.product_id = p.id),
                (select string_agg(concat_ws(':', o.code, o.name, ov.code, ov.label, ov.swatch_value), ',' order by o.sort_order, o.code, ov.sort_order, ov.code)
                   from public.product_options o left join public.product_option_values ov on ov.option_id = o.id where o.product_id = p.id),
                (select string_agg(concat_ws(':', v.sku, v.title, v.combination_key, v.status), ',' order by v.combination_key, v.sku)
                   from public.product_variants v where v.product_id = p.id and v.archived_at is null))) as h
         from public.products p where p.id = $1`,
      [productId],
      c,
    );
    return r?.h ?? '';
  }

  /**
   * Media changes on a live product: with mandatory moderation the product goes
   * back to review (images are content customers see).
   */
  /** Photos or the video changed: with mandatory moderation, a live product goes back to review. */
  async mediaChanged(c: PoolClient, productId: string, actor: string | null) {
    const moderation = await this.settings.get('features.mandatory_moderation');
    if (!moderation) return;
    const p = await this.db.one(`select status from public.products where id = $1 for update`, [productId], c);
    if (!p || !['ACTIVE', 'OUT_OF_STOCK'].includes(p.status)) return;
    await this.requestReview(c, productId, p.status, actor, 'Cambios de imágenes requieren revisión');
  }

  /** Moves a product to «Pendiente de revisión» and leaves one open request in the moderation queue. */
  private async requestReview(c: PoolClient, productId: string, from: string, actor: string | null, reason: string) {
    await this.transition(c, productId, from, 'PENDING_REVIEW', actor, reason);
    await this.db.exec(`update public.product_moderation_reviews set status = 'CANCELLED', updated_at = now() where product_id = $1 and status = 'PENDING'`, [productId], c);
    await this.db.exec(
      `insert into public.product_moderation_reviews (product_id, submitted_product_version, status, submitted_by, submitted_at)
       select id, version, 'PENDING', $2, now() from public.products where id = $1`,
      [productId, actor],
      c,
    );
  }

  async transition(c: PoolClient, productId: string, from: string, to: string, actor: string | null, reason: string) {
    if (from === to) return;
    await this.db.exec(
      `update public.products set status = $2,
              published_at = case when $2 = 'ACTIVE' then coalesce(published_at, now()) else published_at end,
              paused_at = case when $2 = 'PAUSED' then now() else null end,
              suspended_at = case when $2 = 'SUSPENDED' then now() else null end,
              archived_at = case when $2 = 'ARCHIVED' then now() else null end
        where id = $1`,
      [productId, to],
      c,
    );
    await this.db.exec(
      `insert into public.product_status_history (product_id, from_status, to_status, changed_by, reason) values ($1,$2,$3,$4,$5)`,
      [productId, from, to, actor, reason],
      c,
    );
  }

  async setProductStatus(user: RequestUser, sellerId: string, productId: string, action: 'PAUSE' | 'RESUME' | 'ARCHIVE') {
    await this.db.tx(async (c) => {
      const p = await this.db.one(`select status, tax_class_pending from public.products where id = $1 and seller_id = $2 for update`, [productId, sellerId], c);
      if (!p) throw notFound('Producto');
      // A suspended/closed store keeps its listings paused: resuming one would publish it again and
      // let the store send offers for it, and reactivation would no longer know which ones it paused.
      if (action === 'RESUME') {
        const seller = await this.db.one(`select status from public.sellers where id = $1`, [sellerId], c);
        if (!seller || ['SUSPENDED', 'CLOSED', 'REJECTED'].includes(seller.status))
          throw new AppError('SELLER_NOT_ALLOWED', 'Tu tienda no puede publicar productos en este momento.', HttpStatus.FORBIDDEN);
      }
      if (action === 'PAUSE' && p.status === 'ACTIVE') await this.transition(c, productId, p.status, 'PAUSED', user.id, 'Pausado por el vendedor');
      else if (action === 'RESUME' && p.status === 'PAUSED' && p.tax_class_pending) await this.requestReview(c, productId, p.status, user.id, 'Cambio de categoría fiscal requiere revisión');
      else if (action === 'RESUME' && p.status === 'PAUSED') await this.transition(c, productId, p.status, 'ACTIVE', user.id, 'Reanudado por el vendedor');
      else if (action === 'ARCHIVE' && p.status !== 'ARCHIVED') await this.transition(c, productId, p.status, 'ARCHIVED', user.id, 'Archivado por el vendedor');
      else throw conflict('INVALID_TRANSITION', 'No se puede aplicar esta acción al producto en su estado actual.');
    });
    return { ok: true };
  }

  async addMedia(user: RequestUser, sellerId: string, productId: string, files: Express.Multer.File[]) {
    const p = await this.db.one(`select id from public.products where id = $1 and seller_id = $2`, [productId, sellerId]);
    if (!p) throw notFound('Producto');
    const count = await this.db.one(`select count(*)::int as n from public.product_media where product_id = $1`, [productId]);
    if (count!.n + files.length > 8) throw badRequest('TOO_MANY_IMAGES', 'Máximo 8 imágenes por producto.');
    const assetIds: string[] = [];
    for (const f of files) assetIds.push(await this.supa.uploadSellerImage(sellerId, user.id, f, `products/${productId}`, 'PUBLIC'));
    await this.db.tx(async (c) => {
      // Decided inside the locked transaction, so two first uploads at once can't both become the cover.
      await this.db.exec(`select 1 from public.products where id = $1 for update`, [productId], c);
      const cur = await this.db.one(
        `select count(*)::int as n, bool_or(is_primary) as has_primary from public.product_media where product_id = $1`,
        [productId],
        c,
      );
      for (const [i, assetId] of assetIds.entries())
        await this.db.exec(
          `insert into public.product_media (product_id, seller_id, asset_id, media_role, sort_order, is_primary, alt_text)
           values ($1,$2,$3,'GALLERY',$4,$5,null)`,
          [productId, sellerId, assetId, cur!.n + i, !cur!.has_primary && i === 0],
          c,
        );
      await this.mediaChanged(c, productId, user.id);
    });
    return this.getProduct(sellerId, productId);
  }

  async removeMedia(sellerId: string, productId: string, mediaId: string, actor: string | null = null) {
    await this.db.tx(async (c) => {
      const m = await this.db.one(`select is_primary, asset_id from public.product_media where id = $1 and product_id = $2 and seller_id = $3`, [mediaId, productId, sellerId], c);
      if (!m) throw notFound('Imagen');
      await this.db.exec(`delete from public.product_media where id = $1`, [mediaId], c);
      await this.retireAsset(c, sellerId, m.asset_id);
      if (m.is_primary)
        await this.db.exec(
          `update public.product_media set is_primary = true where id = (select id from public.product_media where product_id = $1 order by sort_order limit 1)`,
          [productId],
          c,
        );
      await this.mediaChanged(c, productId, actor);
    });
    return this.getProduct(sellerId, productId);
  }

  async setMediaVariant(sellerId: string, productId: string, mediaId: string, variantId: string | null, actor: string) {
    await this.db.tx(async (c) => {
      const product = await this.db.one(`select status from public.products where id = $1 and seller_id = $2 for update`, [productId, sellerId], c);
      if (!product) throw notFound('Producto');
      if (product.status === 'ARCHIVED') throw conflict('PRODUCT_ARCHIVED', 'El producto está archivado.');
      const media = await this.db.one(
        `select variant_id from public.product_media where id = $1 and product_id = $2 and seller_id = $3 and media_role in ('COVER','GALLERY') for update`,
        [mediaId, productId, sellerId], c,
      );
      if (!media) throw notFound('Imagen');
      if (variantId !== null) {
        const variant = await this.db.one(`select id from public.product_variants where id = $1 and product_id = $2 and status = 'ACTIVE'`, [variantId, productId], c);
        if (!variant) throw notFound('Variante');
      }
      if (media.variant_id === variantId) return;
      await this.db.exec(`update public.product_media set variant_id = $2 where id = $1`, [mediaId, variantId], c);
      await this.mediaChanged(c, productId, actor);
    });
    return this.getProduct(sellerId, productId);
  }

  async setPrimaryMedia(sellerId: string, productId: string, mediaId: string, actor: string | null = null) {
    await this.db.tx(async (c) => {
      const m = await this.db.one(`select id from public.product_media where id = $1 and product_id = $2 and seller_id = $3`, [mediaId, productId, sellerId], c);
      if (!m) throw notFound('Imagen');
      // One statement flipping both rows can hit uq_product_media_primary_product mid-update (the new
      // cover becomes primary before the old one is cleared). Lock the product so concurrent clicks run
      // one after another, clear the old cover first, then set the new one.
      await this.db.exec(`select 1 from public.products where id = $1 for update`, [productId], c);
      await this.db.exec(`update public.product_media set is_primary = false where product_id = $1 and is_primary and id <> $2`, [productId, mediaId], c);
      await this.db.exec(`update public.product_media set is_primary = true where id = $1 and not is_primary`, [mediaId], c);
      await this.mediaChanged(c, productId, actor);
    });
    return this.getProduct(sellerId, productId);
  }

  // ------------------------------------------------------------------ pricing & stock
  async setPrice(c: PoolClient, actor: string, sellerId: string, variantId: string, currency: string, price: number | string, compareAt: number | string | null) {
    const amount = fromMinor(toMinor(price));
    const compare = compareAt != null && compareAt !== '' && toMinor(compareAt) > toMinor(price) ? fromMinor(toMinor(compareAt)) : null;
    const active = await this.db.one(
      `select amount::text as amount, compare_at_amount::text as compare_at from public.variant_price_versions
        where variant_id = $1 and currency_code = $2 and status = 'ACTIVE' order by effective_from desc limit 1`,
      [variantId, currency],
      c,
    );
    if (active && toMinor(active.amount) === toMinor(amount) && (active.compare_at ? toMinor(active.compare_at) : null) === (compare ? toMinor(compare) : null)) return;
    // A running or scheduled flash deal owns the price until it ends (its end restores the regular price).
    const flash = await this.db.one(
      `select 1 from public.nx_flash_deals fd join public.nx_flash_deal_variants fv on fv.deal_id = fd.id
        where fv.variant_id = $1 and fd.status = 'ACTIVE' and fd.ends_at > now() limit 1`,
      [variantId],
      c,
    );
    if (flash)
      throw conflict('FLASH_DEAL_PRICE_LOCKED', 'Este producto tiene una oferta relámpago activa o programada. Cancélala en Ofertas relámpago para cambiar el precio.');
    await this.publishPrice(c, actor, sellerId, variantId, currency, amount, compare);
  }

  /**
   * Publishes a new price version from `effectiveFrom` (now by default; a future time schedules it). Earlier
   * versions end where it starts, and scheduled ones from that time on are cancelled (publish_variant_price_version).
   */
  async publishPrice(c: PoolClient, actor: string, sellerId: string, variantId: string, currency: string, amount: string, compare: string | null, effectiveFrom?: Date) {
    const at = effectiveFrom ?? new Date();
    const pv = await this.db.one(
      `insert into public.variant_price_versions (variant_id, seller_id, currency_code, version_number, amount, compare_at_amount, status, created_by, updated_by)
       values ($1,$2,$3::varchar,(select coalesce(max(version_number),0)+1 from public.variant_price_versions where variant_id = $1 and currency_code = $3::varchar),$4,$5,'DRAFT',$6,$6)
       returning id`,
      [variantId, sellerId, currency, amount, compare, actor],
      c,
    );
    const hash = await this.db.one(`select public.compute_variant_minimum_price_rule_set_hash($1, greatest($2::timestamptz, now())) as h`, [pv!.id, at], c);
    await this.db.exec(
      `insert into public.variant_price_validations (variant_price_version_id, status, proposed_amount, currency_code, calculator_version,
               rule_set_hash, context_snapshot, result_snapshot, calculated_by)
       values ($1,'VALID',$2,$3,'rd-pricing-1.0',$4,$5::jsonb,$6::jsonb,$7)`,
      [pv!.id, amount, currency, hash!.h, JSON.stringify({ source: effectiveFrom ? 'flash_deal' : 'seller_product_editor' }), JSON.stringify({ minimum_price_rules: 0, result: 'VALID' }), actor],
      c,
    );
    await this.db.exec(`select public.publish_variant_price_version($1, $2, greatest($3::timestamptz, now()))`, [pv!.id, actor, at], c);
    return pv!.id as string;
  }

  /**
   * Serialises stock changes of one variant at one location until the transaction ends (re-entrant
   * within it). Needed because the stock row may not exist yet, so FOR UPDATE alone can't cover it.
   */
  async lockStock(c: PoolClient, variantId: string, locationId: string) {
    await this.db.one(`select pg_advisory_xact_lock(hashtext('nexovax:stock:' || $1::text || ':' || $2::text)) as locked`, [variantId, locationId], c);
  }

  /** Stock of one variant as the product editor (or the Excel import) sends it. `locations`: the open ones, the main first. */
  private async saveStock(c: PoolClient, actor: string, sellerId: string, variantId: string, locations: string[], v: VariantInput, at?: string) {
    const set = (locationId: string, target: number) => this.setStock(c, actor, sellerId, variantId, locationId, target, 'STOCK_CORRECTION', 'PRODUCT_EDITOR');
    if (at || (locations.length === 1 && !v.stocks?.length)) return set(at ?? locations[0], v.stock);
    // Same order as `locations` in every save, so two of them can't wait for each other.
    const held = new Map<string, number>();
    for (const id of [...locations].sort()) await this.lockStock(c, variantId, id);
    for (const r of await this.db.many<{ location_id: string; on_hand: number }>(
      `select location_id, on_hand::int as on_hand from public.inventory_items where variant_id = $1 and status = 'ACTIVE' order by id for update`, [variantId], c)) held.set(r.location_id, r.on_hand);
    if (v.stocks?.length) {
      for (const s of v.stocks) {
        if (!locations.includes(s.locationId)) throw notFound('Dirección');
        // No empty row at an address that never had this variant, except the main one.
        if (s.stock > 0 || held.has(s.locationId) || s.locationId === locations[0]) await set(s.locationId, s.stock);
      }
      return;
    }
    // Only the total was sent (an older screen): the difference goes to the main address, never the whole total again.
    const diff = v.stock - [...held.values()].reduce((a, n) => a + n, 0);
    const main = (held.get(locations[0]) ?? 0) + diff;
    if (main < 0) throw conflict('STOCK_BY_LOCATION_REQUIRED', 'Tu tienda tiene varias direcciones: indica el stock de cada una.');
    await set(locations[0], main);
  }

  /** Sets on-hand stock to `target` through an audited, applied inventory adjustment. */
  async setStock(c: PoolClient, actor: string, sellerId: string, variantId: string, locationId: string, target: number, type: string, reason: string, note?: string, correlationId?: string) {
    if (!Number.isInteger(target) || target < 0) throw badRequest('STOCK_INVALID', 'El stock debe ser un número entero positivo.');
    await this.lockStock(c, variantId, locationId);
    let item = await this.db.one(
      `select id, on_hand::int as on_hand, reserved::int as reserved from public.inventory_items where variant_id = $1 and location_id = $2 for update`,
      [variantId, locationId],
      c,
    );
    if (!item)
      item = await this.db.one(
        `insert into public.inventory_items (seller_id, variant_id, location_id, on_hand, reserved, low_stock_threshold)
         values ($1,$2,$3,0,0,5) returning id, on_hand::int as on_hand, reserved::int as reserved`,
        [sellerId, variantId, locationId],
        c,
      );
    const delta = target - item!.on_hand;
    if (delta === 0) return;
    if (target < item!.reserved) throw conflict('STOCK_BELOW_RESERVED', `Hay ${item!.reserved} unidades reservadas en pedidos en curso.`);
    const adjType = type === 'STOCK_CORRECTION' ? (delta > 0 ? 'STOCK_IN' : 'STOCK_CORRECTION') : type;
    const adj = await this.db.one(
      `insert into public.inventory_adjustments (seller_id, adjustment_type, status, reason_code, reason_text, requested_by_user_id,
               approved_by_user_id, requested_at, approved_at, correlation_id)
       values ($1,$2,'APPROVED',$3,$4,$5,$5,now(),now(),$6) returning id`,
      [sellerId, adjType, reason, note ?? null, actor, correlationId ?? randomUUID()],
      c,
    );
    await this.db.exec(
      `insert into public.inventory_adjustment_items (adjustment_id, inventory_item_id, seller_id, quantity_delta, expected_on_hand)
       values ($1,$2,$3,$4,$5)`,
      [adj!.id, item!.id, sellerId, delta, item!.on_hand],
      c,
    );
    await this.db.exec(`select public.apply_inventory_adjustment($1,$2,$3)`, [adj!.id, actor, correlationId ?? randomUUID()], c);
  }

  // ------------------------------------------------------------------ inventory
  /** One row per variant with the units of all its addresses (`places`), or only those of `locationId`. */
  async inventory(sellerId: string, q: { search?: string; stock?: string; categoryId?: string; locationId?: string }) {
    const locations = await this.stockLocations(sellerId);
    const only = locations.find((l) => l.id === q.locationId)?.id ?? null;
    const params: unknown[] = [sellerId, only];
    const where = [`v.seller_id = $1`, `v.status = 'ACTIVE'`, `p.status <> 'ARCHIVED'`, `($2::uuid is null or st.places is not null)`];
    if (q.categoryId) {
      params.push(q.categoryId);
      where.push(`p.category_id = $${params.length}`);
    }
    const rows = await this.db.many(
      `select v.id as variant_id, v.sku, v.title as variant_title, p.id as product_id, p.title, p.status as product_status,
              coalesce(st.on_hand,0)::int as on_hand, coalesce(st.reserved,0)::int as reserved,
              coalesce(st.available,0)::int as available, coalesce(st.min_stock,5)::int as min_stock, st.places,
              (select vpv.amount::text from public.variant_price_versions vpv where vpv.variant_id = v.id and vpv.status = 'ACTIVE' order by vpv.effective_from desc limit 1) as price,
              (select pm.asset_id from public.product_media pm where pm.product_id = p.id order by pm.is_primary desc, pm.sort_order limit 1) as image_id
         from public.product_variants v join public.products p on p.id = v.product_id
         left join lateral (select sum(ii.on_hand) as on_hand, sum(ii.reserved) as reserved, sum(ii.available_to_sell) as available, max(ii.low_stock_threshold) as min_stock,
                                   json_agg(json_build_object('locationId', ii.location_id, 'onHand', ii.on_hand, 'reserved', ii.reserved, 'available', ii.available_to_sell)) as places
                              from public.inventory_items ii where ii.variant_id = v.id and ii.status = 'ACTIVE' and ($2::uuid is null or ii.location_id = $2)) st on true
        where ${where.join(' and ')}
        order by p.title, v.sku`,
      params,
    );
    const main = locations[0];
    let items = rows.map((r: any) => ({
      variantId: r.variant_id,
      sku: r.sku,
      title: r.title,
      variantTitle: r.variant_title,
      productId: r.product_id,
      productStatus: r.product_status,
      onHand: r.on_hand,
      reserved: r.reserved,
      available: r.available,
      minStock: r.min_stock,
      // Same order as `locations`; an address without this variant is left out.
      places: locations.flatMap((l) => (r.places ?? []).filter((x: any) => x.locationId === l.id)) as { locationId: string; onHand: number; reserved: number; available: number }[],
      location: (only ? locations.find((l) => l.id === only) : main)?.label ?? 'Almacén principal',
      locationId: only ?? main?.id ?? null,
      price: r.price,
      value: r.price ? fromMinor(toMinor(r.price) * BigInt(r.on_hand)) : '0.00',
      state: r.available <= 0 ? 'OUT' : r.available <= r.min_stock ? 'LOW' : 'OK',
      imageUrl: r.image_id ? mediaUrl(r.image_id) : null,
    }));
    // The summary cards describe the whole inventory, not only the rows the search and the stock filter show.
    const summary = {
      activeSkus: items.length,
      low: items.filter((i) => i.state === 'LOW').length,
      out: items.filter((i) => i.state === 'OUT').length,
      value: fromMinor(items.reduce((a, i) => a + toMinor(i.value), 0n)),
    };
    const term = plain(q.search ?? '');
    if (term) items = items.filter((i) => [i.title, i.sku, i.variantTitle].some((x) => plain(x ?? '').includes(term)));
    if (q.stock === 'LOW') items = items.filter((i) => i.state === 'LOW');
    if (q.stock === 'OUT') items = items.filter((i) => i.state === 'OUT');
    if (q.stock === 'OK') items = items.filter((i) => i.state === 'OK');
    const movements = (await this.inventoryMovements(sellerId, 1).catch(() => null))?.items ?? [];
    // Same SKUs as the table and the summary cards, so the last day of the chart equals the stock on
    // screen (units of archived products or removed variants used to stay in the line forever).
    const trend = await this.db.many(
      `select d::date as day, coalesce((select sum(m.quantity_delta_on_hand)
                from public.inventory_movements m join public.inventory_items ii on ii.id = m.inventory_item_id and ii.status = 'ACTIVE'
                join public.product_variants v on v.id = ii.variant_id and v.status = 'ACTIVE'
                join public.products p on p.id = v.product_id and p.status <> 'ARCHIVED'
                where m.seller_id = $1 and m.occurred_at::date <= d::date), 0)::int as stock
         from generate_series(current_date - 29, current_date, interval '1 day') d order by d`,
      [sellerId],
    ).catch(() => []);
    return { summary, items, movements, trend, locations, locationId: only };
  }

  /** Stock movements of the store, newest first. The page is clamped to the last one; rows per page come from the admin setting. */
  async inventoryMovements(sellerId: string, page: unknown) {
    const pageSize = (await this.settings.get('catalog.listing')).sellerStats.movementRows;
    const total = (await this.db.one<{ n: number }>(
      `select count(*)::int as n from public.inventory_movements m where m.seller_id = $1 and m.quantity_delta_on_hand <> 0`, [sellerId]))?.n ?? 0;
    const current = Math.min(Math.max(Math.trunc(Number(page)) || 1, 1), Math.max(1, Math.ceil(total / pageSize)));
    const items = await this.db.many(
      `select m.id, case when m.reason_code = 'TRANSFER' then 'TRANSFER' else m.movement_type end as movement_type, m.quantity_delta_on_hand::int as delta, m.occurred_at as created_at, v.sku, p.title, v.title as variant_title,
              il.name as location
         from public.inventory_movements m join public.inventory_items ii on ii.id = m.inventory_item_id left join public.inventory_locations il on il.id = ii.location_id
         join public.product_variants v on v.id = ii.variant_id join public.products p on p.id = v.product_id
        where m.seller_id = $1 and m.quantity_delta_on_hand <> 0
        order by m.occurred_at desc, m.id desc limit $2 offset $3`,
      [sellerId, pageSize, (current - 1) * pageSize],
    );
    return { items, total, page: current, pageSize };
  }

  /** At one address (the main one when none is given). `minStock` is the low-stock mark of the variant, whatever the address. */
  async adjustStock(user: RequestUser, sellerId: string, input: { variantId: string; locationId?: string; mode: 'SET' | 'ADD' | 'REMOVE'; quantity: number; reason?: string; minStock?: number; requestId?: string }) {
    let replayed = false;
    await this.db.tx(async (c) => {
      const v = await this.db.one(`select id from public.product_variants where id = $1 and seller_id = $2`, [input.variantId, sellerId], c);
      if (!v) throw notFound('Variante');
      const loc = { id: await this.stockLocation(c, sellerId, input.locationId) };
      // ADD/REMOVE are relative: read the stock only once nobody else can change it, or two
      // simultaneous "+1" both read 10 and both write 11. The advisory lock also covers the first
      // adjustment of a variant (no stock row yet to lock); setStock takes the same lock again.
      await this.lockStock(c, v.id, loc.id);
      // A retried request (same requestId, e.g. the response was lost) was already applied: do nothing.
      if (input.requestId && (await this.db.one(
        `select 1 as ok from public.inventory_adjustments where seller_id = $1 and correlation_id = $2::uuid limit 1`, [sellerId, input.requestId], c)))
      { replayed = true; return; }
      const cur = await this.db.one(`select on_hand::int as on_hand from public.inventory_items where variant_id = $1 and location_id = $2 for update`, [v.id, loc.id], c);
      const onHand = cur?.on_hand ?? 0;
      const target = input.mode === 'SET' ? input.quantity : input.mode === 'ADD' ? onHand + input.quantity : onHand - input.quantity;
      if (input.mode === 'REMOVE' && input.quantity > onHand)
        throw badRequest('STOCK_REMOVE_TOO_MUCH', 'No puedes retirar más unidades de las que hay en stock.');
      const type = input.mode === 'ADD' ? 'STOCK_IN' : input.mode === 'REMOVE' ? (input.reason === 'DAMAGE' ? 'DAMAGE' : input.reason === 'LOSS' ? 'LOSS' : 'STOCK_CORRECTION') : 'STOCK_CORRECTION';
      await this.setStock(c, user.id, sellerId, v.id, loc.id, target, type, input.reason && /^[A-Z_]+$/.test(input.reason) ? input.reason : 'MANUAL_ADJUSTMENT', undefined, input.requestId);
      if (input.minStock != null)
        await this.db.exec(`update public.inventory_items set low_stock_threshold = $2 where variant_id = $1`, [v.id, input.minStock], c);
    });
    return replayed ? { ok: true, replayed: true } : { ok: true };
  }

  // ------------------------------------------------------------------ dashboard
  /** First steps for a new store: what is done and what is missing (logo, description, ship-from, payout account, products). */
  async setupSteps(sellerId: string) {
    const r = await this.db.one(
      `select (ssp.logo_asset_id is not null) as logo,
              (coalesce(btrim(ssp.short_description), '') <> '' or coalesce(btrim(ssp.description), '') <> '') as about,
              exists (select 1 from public.seller_ship_from_addresses a where a.seller_id = s.id and a.status = 'ACTIVE') as ship_from,
              exists (select 1 from public.seller_payout_accounts pa where pa.seller_id = s.id and pa.status <> 'DISABLED') as payout,
              exists (select 1 from public.products p where p.seller_id = s.id and p.status <> 'ARCHIVED') as product,
              exists (select 1 from public.products p where p.seller_id = s.id and p.status = 'ACTIVE') as published
         from public.sellers s left join public.seller_store_profiles ssp on ssp.seller_id = s.id
        where s.id = $1`,
      [sellerId],
    );
    if (!r) throw notFound('Tienda');
    const steps = [
      { code: 'LOGO', done: !!r.logo },
      { code: 'ABOUT', done: !!r.about },
      { code: 'SHIP_FROM', done: !!r.ship_from },
      { code: 'PRODUCT', done: !!r.product },
      { code: 'PUBLISHED', done: !!r.published },
      { code: 'PAYOUT', done: !!r.payout },
    ];
    return { steps, done: steps.filter((x) => x.done).length, total: steps.length };
  }

  async dashboard(sellerId: string, days = 30) {
    // Same rule as Finanzas: paid seller orders in the store currency, net of completed refunds,
    // over the same calendar window as the daily chart (so the chart adds up to the card).
    const currency = await this.settings.currency();
    const SALES = `select coalesce(sum(sofs.customer_total - rf.total),0)::text as sales, count(*)::int as orders
           from public.seller_orders so join public.orders o on o.id = so.order_id
           join public.seller_order_financial_snapshots sofs on sofs.seller_order_id = so.id ${sellerOrderRefunds('so')}
          where so.seller_id = $1 and so.currency_code = $3 and ${soldSellerOrder('so', 'o')}`;
    const [kpi, prev, series, statusMix, inventory, activity] = await Promise.all([
      this.db.one(`${SALES} and ${inWindow('o.placed_at', '$2')}`, [sellerId, days, currency]),
      this.db.one(`${SALES} and ${inPreviousWindow('o.placed_at', '$2')}`, [sellerId, days, currency]),
      this.db.many(
        `select d::date as day, coalesce(sum(x.sales),0)::text as sales, count(x.id)::int as orders
           from generate_series(current_date - ($2::int - 1), current_date, interval '1 day') d
           left join (select so.id, o.placed_at::date as day, sofs.customer_total - rf.total as sales
                        from public.seller_orders so join public.orders o on o.id = so.order_id
                        join public.seller_order_financial_snapshots sofs on sofs.seller_order_id = so.id ${sellerOrderRefunds('so')}
                       where so.seller_id = $1 and so.currency_code = $3 and ${soldSellerOrder('so', 'o')} and ${inWindow('o.placed_at', '$2')}) x on x.day = d::date
          group by d order by d`,
        [sellerId, days, currency],
      ),
      this.db.many(
        // The status each order shows in Pedidos: an unpaid or cancelled order is not «Por preparar».
        `select ${ORDER_STATUS_SQL} as status, count(*)::int as count from public.seller_orders so join public.orders o on o.id = so.order_id
          where so.seller_id = $1 and ${realOrder('so.order_id')} group by 1`,
        [sellerId],
      ),
      this.inventory(sellerId, {}),
      this.dashboardActivity(sellerId, 1),
    ]);
    const products = await this.db.one(`select count(*) filter (where status='ACTIVE')::int as active from public.products where seller_id = $1`, [sellerId]);
    const pending = await this.db.one(
      `select count(*)::int as n from public.seller_orders so join public.orders o on o.id = so.order_id
        where so.seller_id = $1 and ${ORDER_STATUS_SQL} in ('PAID','PREPARING') and so.lifecycle_status <> 'CLOSED' and ${realOrder('so.order_id')}`,
      [sellerId],
    );
    const pct = (a: string | number, b: string | number) => (Number(b) > 0 ? Math.round(((Number(a) - Number(b)) / Number(b)) * 1000) / 10 : null);
    return {
      currency,
      kpis: {
        sales: kpi!.sales,
        salesChange: pct(kpi!.sales, prev!.sales),
        orders: kpi!.orders,
        ordersChange: pct(kpi!.orders, prev!.orders),
        activeProducts: products!.active,
        pendingOrders: pending!.n,
      },
      series,
      statusMix,
      // Everything out of stock or below its minimum, the most urgent first; the page splits it.
      lowStock: inventory.items.filter((i) => i.state !== 'OK').sort((a, b) => a.available - b.available)
        .map(({ variantId, productId, title, variantTitle, available, state, imageUrl }) => ({ variantId, productId, title, variantTitle, available, state, imageUrl })),
      skus: inventory.items.length,
      activity: activity.items,
    };
  }

  /** «Actividad reciente»: orders and product reviews of the store, newest first. The page is clamped to the last one; rows per page come from the admin setting. */
  async dashboardActivity(sellerId: string, page: unknown) {
    const pageSize = (await this.settings.get('catalog.listing')).sellerStats.dashboardActivityRows;
    const ORDERS = `from public.seller_orders so join public.orders o on o.id = so.order_id
            left join public.seller_order_financial_snapshots sofs on sofs.seller_order_id = so.id
           where so.seller_id = $1 and ${realOrder('o.id')}`;
    const REVIEWS = `from public.product_status_history h join public.products p on p.id = h.product_id
           where p.seller_id = $1 and h.to_status in ('ACTIVE','REJECTED','PENDING_REVIEW')`;
    const total = (await this.db.one<{ n: number }>(`select ((select count(*) ${ORDERS}) + (select count(*) ${REVIEWS}))::int as n`, [sellerId]))?.n ?? 0;
    const current = Math.min(Math.max(Math.trunc(Number(page)) || 1, 1), Math.max(1, Math.ceil(total / pageSize)));
    const items = await this.db.many(
      `select * from (
         select so.id, 'ORDER' as kind, null::text as status, o.public_number::text as number, coalesce(sofs.customer_total,0)::numeric(20,2)::text as amount, so.currency_code as currency,
                'Nuevo pedido #${ORDER_PREFIX}-' || o.public_number as title, 'Compra por ' || coalesce(sofs.customer_total,0)::numeric(20,2)::text as detail, o.placed_at as at
           ${ORDERS}
         union all
         select h.id, 'PRODUCT', h.to_status, null, null, null,
                case h.to_status when 'ACTIVE' then 'Producto aprobado' when 'REJECTED' then 'Producto rechazado' else 'Producto en revisión' end, p.title, h.created_at
           ${REVIEWS}) a
        order by at desc nulls last, id desc limit $2 offset $3`,
      [sellerId, pageSize, (current - 1) * pageSize],
    );
    return { items, total, page: current, pageSize };
  }

  // ------------------------------------------------------------------ finance
  async finance(sellerId: string, days = 30) {
    const currency = await this.settings.currency();
    // Admin → Configuración → Comisiones → «Mostrar el desglose de comisión al vendedor». Off: the commission amount
    // and rate are not sent, and each sale is listed already net of commission. The figures themselves don't change.
    const breakdown = (await this.settings.get('features.seller_commission_breakdown')) === true;
    const bal = await this.db.one(
      `select (coalesce(pending_amount,0) - ${TEST_PENDING('$1::uuid')})::text as pending, coalesce(available_amount,0)::text as available, coalesce(reserve_amount,0)::text as reserve,
              coalesce(receivable_amount,0)::text as receivable
         from public.seller_balance_projections where seller_id = $1 and currency_code = $2`,
      [sellerId, currency],
    );
    // Only seller orders whose payment was captured count; cancelled, unpaid and fully refunded
    // orders are left out and completed partial refunds are subtracted (same rule as admin finance).
    // Net = products − platform commission − affiliate commission (funded by the store).
    const SOLD = `${soldSellerOrder('so', 'o')} and so.currency_code = $3`;
    const REFUNDS = sellerOrderRefunds('so');
    const NET = sellerNetExpr('sofs', 'rf');
    const agg = await this.db.one(
      `select coalesce(sum(sofs.customer_total - rf.total),0)::text as gross, coalesce(sum(sofs.platform_commission_total - rf.commission),0)::text as commission,
              coalesce(sum(sofs.referral_commission_total - rf.referral),0)::text as affiliate,
              coalesce(sum(${NET}),0)::text as net, coalesce(sum(sofs.product_net_amount - rf.products),0)::text as products,
              coalesce(sum(sofs.shipping_amount - rf.shipping),0)::text as shipping, coalesce(sum(sofs.tax_amount - rf.tax),0)::text as tax,
              coalesce(sum(rf.total),0)::text as refunded, count(*)::int as orders
         from public.seller_orders so join public.orders o on o.id = so.order_id
         join public.seller_order_financial_snapshots sofs on sofs.seller_order_id = so.id ${REFUNDS}
        where so.seller_id = $1 and ${inWindow('o.placed_at', '$2')} and ${SOLD}`,
      [sellerId, days, currency],
    );
    const series = await this.db.many(
      `select d::date as day, coalesce(sum(x.sales),0)::text as sales, coalesce(sum(x.profit),0)::text as profit
         from generate_series(current_date - ($2::int - 1), current_date, interval '1 day') d
         left join (select o.placed_at::date as day, sofs.customer_total - rf.total as sales, ${NET} as profit
                      from public.seller_orders so join public.orders o on o.id = so.order_id
                      join public.seller_order_financial_snapshots sofs on sofs.seller_order_id = so.id ${REFUNDS}
                     where so.seller_id = $1 and ${inWindow('o.placed_at', '$2')} and ${SOLD}) x on x.day = d::date
        group by d order by d`,
      [sellerId, days, currency],
    );
    // Each sale shows what the products earned before commission; the commission and the
    // affiliate commission follow as their own lines, so the lines add up to the net earnings
    // (before, the sale already had the commission taken off and it was subtracted twice).
    const movements = await this.db.many(
      `select * from (
         select o.placed_at as at, 'SALE' as kind, 'Venta #V-' || so.public_number as concept, (sofs.seller_entitlement_estimate + case when $2::boolean then sofs.platform_commission_total else 0 end)::text as amount, so.currency_code as currency, '#V-' || so.public_number as ref, null::text as status
           from public.seller_orders so join public.orders o on o.id = so.order_id
           join public.seller_order_financial_snapshots sofs on sofs.seller_order_id = so.id where so.seller_id = $1 and ${soldSellerOrder('so', 'o')}
         union all
         select o.placed_at, 'COMMISSION', 'Comisión de plataforma #V-' || so.public_number, (-sofs.platform_commission_total)::text, so.currency_code, '#V-' || so.public_number, null
           from public.seller_orders so join public.orders o on o.id = so.order_id
           join public.seller_order_financial_snapshots sofs on sofs.seller_order_id = so.id where so.seller_id = $1 and ${soldSellerOrder('so', 'o')} and sofs.platform_commission_total > 0 and $2::boolean
         union all
         select o.placed_at, 'AFFILIATE', 'Comisión de afiliado #V-' || so.public_number, (-sofs.referral_commission_total)::text, so.currency_code, '#V-' || so.public_number, null
           from public.seller_orders so join public.orders o on o.id = so.order_id
           join public.seller_order_financial_snapshots sofs on sofs.seller_order_id = so.id where so.seller_id = $1 and ${soldSellerOrder('so', 'o')} and sofs.referral_commission_total > 0
         union all
         select f.completed_at, 'REFUND', 'Reembolso parcial #V-' || so.public_number, (-(f.seller_clawback_amount - f.referral_clawback_amount))::text, f.currency_code, '#V-' || so.public_number, null
           from public.refunds f join public.seller_orders so on so.id = f.seller_order_id join public.orders o on o.id = so.order_id
          where so.seller_id = $1 and f.status = 'COMPLETED' and ${soldSellerOrder('so', 'o')} and f.seller_clawback_amount - f.referral_clawback_amount <> 0
         union all
         select lb.posted_at, 'ADJUSTMENT', coalesce(lb.metadata->>'reason', lb.description),
                (case when lb.metadata->>'kind' = 'DEBIT' then -lb.debit_total else lb.debit_total end)::numeric(18,2)::text, lb.currency_code, null, lb.metadata->>'kind'
           from public.ledger_batches lb where lb.batch_type = '${ADJUSTMENT_BATCH}' and lb.source_id = $1 and lb.status = 'POSTED'
         union all
         select coalesce(p.paid_at, p.requested_at), 'PAYOUT', 'Retiro #PO-' || p.public_number || ' (' || lower(p.status) || ')', (-p.requested_amount)::text, p.currency_code, '#PO-' || p.public_number, p.status
           from public.payouts p where p.seller_id = $1 and p.status not in ('CANCELLED','FAILED','REVERSED')
       ) m order by at desc, ref desc nulls last, array_position(array['SALE','COMMISSION','AFFILIATE','REFUND'], kind) limit 200`,
      [sellerId, breakdown],
    );
    const policy = await this.db.one(
      `select ppd.minimum_payout_amount::text as minimum, ppd.approval_mode, ppd.hold_period_seconds
         from public.payout_policy_definitions ppd where ppd.rule_version_id = public.resolve_payout_policy($1, $2, now())`,
      [sellerId, currency],
    ).catch(() => null);
    // Same order as checkout: the store's own rate (SELLER scope) wins over the global one while it is in force.
    const commissionRate = await this.db.one(
      `select d.percentage_rate::text as rate, cand.scope_type_code as scope, cand.effective_to as until
         from public.get_business_rule_candidates('PLATFORM_COMMISSION', $1, null, null, null, now()) cand
         join public.commission_rule_definitions d on d.rule_version_id = cand.rule_version_id
        order by cand.specificity_rank desc, cand.priority desc limit 1`,
      [sellerId],
    );
    const globalRate = commissionRate?.scope === 'SELLER'
      ? await this.db.one(
          `select d.percentage_rate::text as rate from public.get_business_rule_candidates('PLATFORM_COMMISSION', null, null, null, null, now()) cand
             join public.commission_rule_definitions d on d.rule_version_id = cand.rule_version_id
            where cand.scope_type_code = 'GLOBAL' order by cand.priority desc limit 1`,
        )
      : null;
    const otherBalances = await this.db.many(
      `select currency_code as currency, pending_amount::text as pending, available_amount::text as available
         from public.seller_balance_projections where seller_id = $1 and currency_code <> $2 and (pending_amount <> 0 or available_amount <> 0)
        order by currency_code`,
      [sellerId, currency],
    );
    // Withdrawals on their way: their money already left the available balance, so the page says where it is.
    const openPayouts = await this.db.many(
      `select id, 'PO-' || public_number as number, requested_amount::text as amount, status, requested_at as "requestedAt", approved_at as "approvedAt"
         from public.payouts where seller_id = $1 and currency_code = $2 and status in ('REQUESTED','APPROVAL_REQUIRED','APPROVED','PROCESSING') order by requested_at`,
      [sellerId, currency],
    );
    // When each pending sale becomes available: delivery + the longer of the dispute window (Admin →
    // Configuración → Seguridad) and the payout policy hold; the release job moves it within 30 minutes.
    // Not delivered yet → releaseAt null. Blocked (open return, dispute or payment incident) → blocked.
    const disputeDays = (await this.settings.get('security.controls'))?.payoutHoldDays ?? DEFAULT_SECURITY_CONTROLS.payoutHoldDays;
    const pendingReleases = await this.db.many(
      `select o.public_number as "orderNumber", so.order_id as "orderId", x.amount::text as amount, d.at as "deliveredAt",
              d.at + greatest(make_interval(days => $3::int), make_interval(secs => $4::double precision)) as "releaseAt",
              coalesce(per.status = 'BLOCKED', false) as blocked
         from public.seller_orders so join public.orders o on o.id = so.order_id
         cross join lateral (select public.seller_order_pending_ledger_balance(so.id) as amount) x
         left join lateral (select max(sh.delivered_at) as at from public.shipments sh where sh.seller_order_id = so.id and sh.status = 'DELIVERED') d on true
         left join public.payout_eligibility_records per on per.seller_order_id = so.id
        where so.seller_id = $1 and so.currency_code = $2 and so.created_at > now() - interval '365 days' and x.amount > 0 and ${realOrder('so.order_id')}
        order by "releaseAt" asc nulls last, so.created_at limit 200`,
      [sellerId, currency, disputeDays, Number(policy?.hold_period_seconds ?? 0)],
    ).then((rows) => rows.map((x) => ({ ...x, orderNumber: orderRef(x.orderNumber) }))).catch(() => []);
    return {
      currency,
      otherBalances,
      pendingReleases,
      openPayouts,
      balances: { pending: bal?.pending ?? '0.00', available: bal?.available ?? '0.00', reserve: bal?.reserve ?? '0.00', receivable: bal?.receivable ?? '0.00' },
      /** Owed money is taken from the next released sales when Admin → Configuración has it on. */
      debtAutoRecovery: (await this.settings.get('finance.seller_balance')).autoRecoverDebt,
      commissionBreakdown: breakdown,
      period: { gross: agg!.gross, commission: breakdown ? agg!.commission : null, affiliate: agg!.affiliate, net: agg!.net, products: agg!.products, shipping: agg!.shipping, tax: agg!.tax, refunded: agg!.refunded, orders: agg!.orders },
      commissionRate: breakdown && commissionRate ? Number(commissionRate.rate) : null,
      /** Set when the store has its own commission in force: until when, and the global rate that comes back after. */
      ownCommission: breakdown && commissionRate?.scope === 'SELLER' ? { rate: Number(commissionRate.rate), until: commissionRate.until, globalRate: globalRate ? Number(globalRate.rate) : null } : null,
      series,
      movements,
      payoutPolicy: policy ? { minimum: policy.minimum, approvalMode: policy.approval_mode, holdDays: Math.round(Number(policy.hold_period_seconds ?? 0) / 86400) } : null,
    };
  }

  async payoutAccounts(sellerId: string) {
    const rows = await this.db.many(
      `select id, method_code as "methodCode", display_label as "label", display_last4 as "last4", country_code as "countryCode",
              status, verification_status as "verificationStatus", metadata, created_at as "createdAt"
         from public.seller_payout_accounts where seller_id = $1 and status <> 'DISABLED' order by (metadata->>'is_primary')::boolean desc nulls last, created_at`,
      [sellerId],
    );
    // What the store has to correct comes from the audit trail; the list works without it.
    const rejected = rows.filter((r: any) => r.verificationStatus === 'FAILED').map((r: any) => r.id);
    if (!rejected.length) return rows;
    const why = await this.db
      .many(
        `select distinct on (entity_id) entity_id, metadata->>'reason' as reason, metadata->'reasons' as reasons from public.audit_events
          where entity_type = 'seller_payout_account' and entity_id = any($1::uuid[]) and action_code = 'PAYOUT.ACCOUNT.REJECTED'
          order by entity_id, occurred_at desc`,
        [rejected],
      )
      .catch((): any[] => []);
    return rows.map((r: any) => {
      const w = why.find((x: any) => x.entity_id === r.id);
      return w ? { ...r, reason: w.reason, reasons: w.reasons } : r;
    });
  }

  async addPayoutAccount(user: RequestUser, sellerId: string, input: { methodCode: SellerPayoutMethod; holderName: string; bankName?: string; accountNumber?: string; accountType?: string; routingOrSwift?: string; countryCode?: string; email?: string; currency?: string; alias?: string; isPrimary?: boolean; documentId?: string }) {
    const wallet = isHaitiWallet(input.methodCode);
    if (wallet && !openHaitiWallets(await this.settings.get('payments.moncash')).includes(input.methodCode as HaitiWallet)) throw badRequest('PAYOUT_METHOD_INVALID', 'Elige cómo quieres cobrar.');
    // MonCash and NatCash: the balance stays in the marketplace currency and the team sends its value in gourdes.
    const currency = ((wallet ? null : input.currency) ?? (await this.settings.currency())).toUpperCase();
    const cur = await this.db.one(`select 1 from public.currencies where code = $1 and is_active`, [currency]);
    if (!cur) throw badRequest('CURRENCY_INVALID', 'Moneda no soportada.');
    const store = await this.db.one(
      `select (select registration_country_code from public.seller_legal_profiles where seller_id = $1) as registration_country_code,
              (select country_code from public.seller_ship_from_addresses where seller_id = $1 and status = 'ACTIVE' order by is_default desc limit 1) as ship_country`,
      [sellerId],
    );
    const country = (wallet ? 'HT' : input.countryCode ?? store?.registration_country_code ?? store?.ship_country ?? 'US').toUpperCase();
    if (!(await this.db.one(`select 1 from public.countries where alpha2 = $1`, [country]))) throw badRequest('COUNTRY_INVALID', 'Selecciona un país válido.');
    const details: Record<string, string | undefined> = { holder_name: input.holderName.trim() };
    let label: string;
    let tail: string | null = null;
    if (input.methodCode === 'BANK_ACCOUNT') {
      const acct = (input.accountNumber ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (!input.bankName || !/^[A-Z0-9]{4,34}$/.test(acct))
        throw badRequest('BANK_ACCOUNT_INVALID', 'Indica el banco y un número de cuenta o IBAN válido.');
      input.accountNumber = acct;
      Object.assign(details, { bank_name: input.bankName, account_number: acct, account_type: input.accountType ?? 'CHECKING',
        routing_or_swift: input.routingOrSwift?.trim().toUpperCase() || undefined, document_id: input.documentId });
      label = input.alias?.trim() || input.bankName;
      tail = last4(input.accountNumber);
    } else if (wallet) {
      const phone = haitianPhone(input.email);
      if (!phone) throw badRequest('PAYOUT_PHONE_INVALID', 'Indica el teléfono de Haití de esa cuenta (8 dígitos).');
      details.phone = `+${phone}`;
      tail = phone.slice(-4);
      label = input.alias?.trim() || PAYOUT_METHOD_LABELS[input.methodCode];
    } else {
      // PayPal and wallets are paid to the account's email; Zelle also accepts a US phone number.
      const raw = (input.email ?? '').trim().toLowerCase();
      const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(raw) && raw.length <= 254;
      const phone = raw.replace(/[\s().-]/g, '');
      if (input.methodCode === 'ZELLE' && !isEmail && /^(\+?1)?[2-9]\d{9}$/.test(phone)) {
        input.email = `+1${phone.slice(-10)}`;
        details.phone = input.email;
        tail = phone.slice(-4);
      } else if (!isEmail) {
        throw badRequest('EMAIL_INVALID', input.methodCode === 'ZELLE' ? 'Indica el correo o el teléfono de EE. UU. registrado en Zelle.' : 'Correo de la cuenta inválido.');
      } else {
        input.email = raw;
        details.email = raw;
        tail = last4(raw.split('@')[0]).padStart(2, 'x');
      }
      label = input.alias?.trim() || PAYOUT_METHOD_LABELS[input.methodCode];
    }
    const id = await this.db.tx(async (c) => {
      if (input.isPrimary)
        await this.db.exec(`update public.seller_payout_accounts set metadata = metadata || '{"is_primary": false}' where seller_id = $1`, [sellerId], c);
      const hasAny = await this.db.one(`select 1 from public.seller_payout_accounts where seller_id = $1 and status <> 'DISABLED' limit 1`, [sellerId], c);
      const primary = !!input.isPrimary || !hasAny;
      const r = await this.db.one(
        `insert into public.seller_payout_accounts (seller_id, provider_code, environment, method_code, destination_details_ciphertext,
                 encryption_key_version, display_label, display_last4, country_code, status, verification_status, metadata, created_by)
         values ($1,'${PAYOUT_PROVIDER_CODE}',$10,$2,$3,$4,$5,$6,$9,'PENDING','PENDING',$7::jsonb,$8) returning id`,
        [sellerId, input.methodCode, encrypt(JSON.stringify(details)), String(KEY_VERSION), label, tail, JSON.stringify({
          is_primary: primary,
          currency,
          country,
          holder_name: input.holderName.trim(),
          bank_name: input.bankName ?? null,
          account_type: input.accountType ?? null,
          email_hint: details.phone ? `***-***-${details.phone.slice(-4)}` : input.email ? input.email.replace(/^(.{3}).*(@.*)$/, '$1***$2') : null,
        }), user.id, country, config.paymentEnvironment],
        c,
      );
      // Only one default destination per store and currency (uq_seller_payout_account_currency_default):
      // the primary method takes it; any other is default only if the currency has none yet.
      if (primary) await this.clearCurrencyDefault(sellerId, currency, c);
      await this.db.exec(
        `insert into public.seller_payout_account_currencies (payout_account_id, seller_id, currency_code, is_enabled, is_default)
         values ($1,$2::uuid,$3::text,true, not exists (select 1 from public.seller_payout_account_currencies
                                                         where seller_id = $2::uuid and currency_code = $3::text and is_enabled and is_default))`,
        [r!.id, sellerId, currency],
        c,
      );
      return r!.id;
    });
    // No withdrawal can be made until an administrator verifies it, so they hear about it at once.
    this.mail.fire(() => this.mail.payoutAccountSubmitted(id));
    return { id };
  }

  async updatePayoutAccount(sellerId: string, accountId: string, action: 'PRIMARY' | 'DISABLE') {
    await this.db.tx(async (c) => {
      const a = await this.db.one(`select id from public.seller_payout_accounts where id = $1 and seller_id = $2`, [accountId, sellerId], c);
      if (!a) throw notFound('Método de cobro');
      if (action === 'PRIMARY') {
        await this.db.exec(`update public.seller_payout_accounts set metadata = metadata || jsonb_build_object('is_primary', id = $2) where seller_id = $1`, [sellerId, accountId], c);
        const cur = await this.db.many<{ currency_code: string }>(`select currency_code from public.seller_payout_account_currencies where payout_account_id = $1 and is_enabled`, [accountId], c);
        for (const { currency_code } of cur) {
          await this.clearCurrencyDefault(sellerId, currency_code, c);
          await this.db.exec(`update public.seller_payout_account_currencies set is_default = true where payout_account_id = $1 and currency_code = $2`, [accountId, currency_code], c);
        }
      } else {
        const open = await this.db.one(`select 1 from public.payouts where seller_payout_account_id = $1 and status in ('REQUESTED','APPROVAL_REQUIRED','APPROVED','PROCESSING')`, [accountId], c);
        if (open) throw conflict('PAYOUT_ACCOUNT_IN_USE', 'Este método tiene retiros en curso.');
        await this.db.exec(`update public.seller_payout_accounts set status = 'DISABLED', disabled_at = now() where id = $1`, [accountId], c);
        // A removed method no longer holds the store's default for its currency.
        await this.db.exec(`update public.seller_payout_account_currencies set is_default = false where payout_account_id = $1`, [accountId], c);
      }
    });
    return this.payoutAccounts(sellerId);
  }

  private clearCurrencyDefault(sellerId: string, currency: string, c: PoolClient) {
    return this.db.exec(
      `update public.seller_payout_account_currencies set is_default = false where seller_id = $1 and currency_code = $2 and is_default`,
      [sellerId, currency],
      c,
    );
  }

  async payouts(sellerId: string) {
    return this.db.many(
      `select p.id, 'PO-' || p.public_number as number, p.requested_amount::text as amount, p.currency_code as currency, p.status,
              p.requested_at as "requestedAt", p.approved_at as "approvedAt", p.paid_at as "paidAt", p.failure_detail as "failureDetail",
              a.display_label as "accountLabel", a.display_last4 as "accountLast4"
         from public.payouts p left join public.seller_payout_accounts a on a.id = p.seller_payout_account_id
        where p.seller_id = $1 order by p.requested_at desc, p.id limit 500`,
      [sellerId],
    );
  }

  async requestPayout(user: RequestUser, sellerId: string, input: { accountId: string; amount: number | string; idempotencyKey: string; currency?: string }) {
    const currency = (input.currency ?? (await this.settings.currency())).toUpperCase();
    // A suspended, rejected or closed store keeps its balance frozen (scheduled payouts skip it too).
    const store = await this.db.one<{ status: string }>(`select status from public.sellers where id = $1`, [sellerId]);
    if (store?.status !== 'ACTIVE') throw conflict('SELLER_NOT_ACTIVE', 'Tu tienda no está activa: los retiros están en pausa. Contacta a soporte.');
    const acc = await this.db.one(`select status, verification_status from public.seller_payout_accounts where id = $1 and seller_id = $2`, [input.accountId, sellerId]);
    if (!acc) throw notFound('Método de cobro');
    if (acc.status !== 'ACTIVE' || acc.verification_status !== 'VERIFIED')
      throw conflict('PAYOUT_ACCOUNT_NOT_VERIFIED', 'El método de cobro debe estar verificado por el equipo del marketplace antes de retirar.');
    const amount = toMinor(input.amount);
    if (amount <= 0n) throw badRequest('PAYOUT_AMOUNT_INVALID', 'Indica un monto mayor que 0.');
    // US tax documentation (W-9 / W-8BEN) first, when the marketplace asks for it (Admin → Configuración → Comisiones).
    await this.taxForms.assertCanWithdraw(sellerId);
    const r = await this.db.tx(async (c) => {
      // Two withdrawals sent at once must not both spend the same balance: serialize them on the store
      // (and on its balance row) so request_seller_payout checks the balance the previous one left.
      await this.db.exec(`select pg_advisory_xact_lock(hashtext('nexovax:payout:' || $1::text))`, [sellerId], c);
      // Money the store owes the marketplace comes out of the available balance before any withdrawal.
      await this.balances.recoverDebt(sellerId, currency, c);
      await this.db.exec(`select 1 from public.seller_balance_projections where seller_id = $1 and currency_code = $2 for update`, [sellerId, currency], c);
      // The part held by the rolling reserve (new stores) can't be withdrawn until its date.
      await this.balances.assertWithdrawable(sellerId, currency, amount, c);
      return this.db.one(
        `select public.request_seller_payout($1,$2,$3,$4,$5,$6,$7,$8,now()) as id`,
        [sellerId, currency, input.accountId, fromMinor(amount), input.idempotencyKey, user.id, 'Solicitud desde el panel del vendedor', randomUUID()],
        c,
      );
    });
    return { id: r!.id };
  }

  async cancelPayout(user: RequestUser, sellerId: string, payoutId: string) {
    await this.db.tx(async (c) => {
      // Locked: an approval at the same moment is either seen here or waits for the cancellation.
      const p = await this.db.one<{ status: string }>(`select status from public.payouts where id = $1 and seller_id = $2 for update`, [payoutId, sellerId], c);
      if (!p) throw notFound('Retiro');
      if (p.status === 'CANCELLED') return;
      // Once approved the transfer may already be on its way (paid by hand or in a batch file): giving the money
      // back to the balance could pay it twice. Only finance can stop it then (Admin → Solicitudes).
      if (!SELLER_CANCELLABLE_PAYOUTS.includes(p.status))
        throw conflict('PAYOUT_ALREADY_APPROVED', 'Este retiro ya está aprobado y su pago puede estar en camino, por eso no se puede cancelar desde aquí. Si necesitas detenerlo, escribe a soporte.');
      await this.db.exec(`select public.cancel_payout($1,$2,'Cancelado por el vendedor',$3,now())`, [payoutId, user.id, randomUUID()], c);
    });
    return { ok: true };
  }

  // ------------------------------------------------------------------ helpers
  /** Throws the first problem found in a product (used by the editor and by the spreadsheet import). */
  validateProduct(input: ProductInput, opts: { autoSku?: boolean } = {}) {
    if (!input.title?.trim() || input.title.trim().length < 3) throw badRequest('TITLE_REQUIRED', 'El nombre del producto es obligatorio.');
    if (!input.description?.trim() || input.description.trim().length < 10) throw badRequest('DESCRIPTION_REQUIRED', 'La descripción debe tener al menos 10 caracteres.');
    if (input.description.length > 5000) throw badRequest('DESCRIPTION_TOO_LONG', 'La descripción admite máximo 5,000 caracteres.');
    if (!input.variants?.length) throw badRequest('VARIANTS_REQUIRED', 'Agrega al menos una variante con precio y stock.');
    if (input.variants.length > 100) throw badRequest('TOO_MANY_VARIANTS', 'Máximo 100 variantes por producto.');
    const skus = new Set<string>();
    const combos = new Set<string>();
    for (const v of input.variants) {
      const sku = v.sku?.trim() ?? '';
      // The editor may leave it empty (generated on save); the spreadsheet import needs it to match rows.
      if (!sku && !opts.autoSku) throw badRequest('SKU_REQUIRED', 'Cada variante necesita un SKU.');
      if (sku && skus.has(sku.toLowerCase())) throw badRequest('SKU_DUPLICATE', `SKU duplicado: ${sku}`);
      if (sku) skus.add(sku.toLowerCase());
      const name = sku || Object.values(v.optionValues ?? {}).filter(Boolean).join(' / ') || 'la variante';
      const combo = JSON.stringify(Object.entries(v.optionValues ?? {}).sort());
      if (combos.has(combo)) throw badRequest('VARIANT_DUPLICATE', 'Hay variantes con la misma combinación de opciones.');
      combos.add(combo);
      if (!(toMinor(v.price) > 0n)) throw badRequest('PRICE_INVALID', `El precio de ${name} debe ser mayor que cero.`);
      if (!Number.isInteger(Number(v.stock)) || Number(v.stock) < 0) throw badRequest('STOCK_INVALID', `Stock inválido para ${name}.`);
      if (!(Number(v.weightKg) > 0) || !(Number(v.lengthCm) > 0) || !(Number(v.widthCm) > 0) || !(Number(v.heightCm) > 0))
        throw badRequest('SHIPPING_DIMENSIONS_REQUIRED', 'Indica peso (kg) y dimensiones (largo, ancho y alto en cm) del paquete para calcular el envío.');
    }
  }

  private async uniqueSlug(c: PoolClient, source: string, excludeId?: string) {
    const base = slugify(source, 70);
    let slug = base;
    for (let i = 2; await this.db.one(`select 1 from public.products where slug = $1 and ($2::uuid is null or id <> $2)`, [slug, excludeId ?? null], c); i++)
      slug = `${base}-${i}`;
    return slug;
  }

  private async ensureBrand(c: PoolClient, name: string) {
    const slug = slugify(name, 60);
    const b = await this.db.one(`select id from public.brands where slug = $1`, [slug], c);
    if (b) return b.id;
    return (await this.db.one(`insert into public.brands (name, slug) values ($1,$2) returning id`, [name, slug], c))!.id;
  }

  /** Active attribute definitions of a category and its ancestors (closest link wins), in display order. */
  private attributeDefinitionRows(categoryId: string, c?: PoolClient) {
    return this.db.many(
      `with recursive up as (select id, parent_id, 0 as depth from public.categories where id = $1
                              union all select c.id, c.parent_id, up.depth + 1 from public.categories c join up on c.id = up.parent_id where up.depth < 20)
       select * from (
         select distinct on (ad.id) ad.id, ad.code, ad.name, ad.data_type, ad.unit_code, ad.validation_rules, cad.is_required as required, cad.sort_order, up.depth
           from public.category_attribute_definitions cad join up on up.id = cad.category_id
           join public.attribute_definitions ad on ad.id = cad.attribute_definition_id
          where ad.status = 'ACTIVE'
          order by ad.id, up.depth) x
        order by x.required desc, x.sort_order, x.name`,
      [categoryId],
      c,
    );
  }

  /**
   * Attributes for the product editor: input mode, options (code + label in
   * both languages) and, for open lists, values other sellers already used.
   */
  async attributeDefinitions(categoryId: string) {
    const defs = await this.attributeDefinitionRows(categoryId);
    const open = defs.filter((d: any) => d.data_type === 'TEXT' && d.validation_rules?.input === 'combobox').map((d: any) => d.id);
    const used = open.length
      ? await this.db.many<{ id: string; value: string }>(
          `select attribute_definition_id as id, value_text as value from (
             select pav.attribute_definition_id, pav.value_text, count(*) n,
                    row_number() over (partition by pav.attribute_definition_id order by count(*) desc, pav.value_text) rn
               from public.product_attribute_values pav join public.products p on p.id = pav.product_id
              where pav.attribute_definition_id = any($1::uuid[]) and pav.value_text is not null and p.status = 'ACTIVE'
              group by pav.attribute_definition_id, pav.value_text) t
            where rn <= 25`,
          [open],
        )
      : [];
    return defs.map((d: any) => {
      const options = attributeOptions(d);
      return {
        id: d.id,
        code: d.code,
        name: d.name,
        dataType: d.data_type,
        unit: d.unit_code,
        required: d.required,
        input: attributeInput(d),
        options,
        suggestions: used.filter((u) => u.id === d.id && !options.some((o) => o.value === u.value)).map((u) => u.value),
      };
    });
  }

  async variantTemplates(categoryId: string) {
    return this.db.many(
      `with recursive up as (select id, parent_id from public.categories where id = $1
                              union all select c.id, c.parent_id from public.categories c join up on c.id = up.parent_id)
       select t.code, t.name, t.option_values as "values" from public.category_variant_option_templates t
        where t.category_id in (select id from up) and t.status = 'ACTIVE' order by t.sort_order`,
      [categoryId],
    );
  }
}

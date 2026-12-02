import 'reflect-metadata';
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));

import { publicSellerIdentity } from '../src/common/seller-trust';
import { cartIssueCode } from '../src/cart/cart.service';
import { currencyDigits, MARKETPLACE_CURRENCIES, paypalSupports } from '../src/common/currencies';
import { toStripeAmount } from '../src/payments/stripe.service';
import { PaypalService } from '../src/payments/paypal.service';
import { PgThrottlerStorage } from '../src/common/pg-throttler-storage';
import { DataRetentionService } from '../src/account/data-retention.service';
import { PoliciesService } from '../src/account/policies.service';
import { CouponsService } from '../src/promotions/coupons.service';
import { AccountExportService } from '../src/account/account-export.service';
import { normalizeSecurityControls } from '../src/common/security-controls';

// Follow-ups to the 2026-12-02 audit suggestions (docs/auditoria-2026-12-02.md).
describe('who sells: trader or private seller (EU DSA, consumer law)', () => {
  it('a business shows its legal name and registration country', () => {
    expect(publicSellerIdentity({ legal_name: ' Acme LLC ', entity_type_code: 'COMPANY', registration_country_code: 'US' })).toEqual({
      trader: true, legalName: 'Acme LLC', entityType: 'COMPANY', countryCode: 'US',
    });
    expect(publicSellerIdentity({ legal_name: 'Ana Pérez', entity_type_code: 'SOLE_PROPRIETOR', registration_country_code: 'ES' })?.legalName).toBe('Ana Pérez');
  });

  it('a private individual never shows a name, also with the legacy DR code', () => {
    for (const type of ['INDIVIDUAL', 'PERSONA_FISICA']) {
      expect(publicSellerIdentity({ legal_name: 'Juan Real', entity_type_code: type, registration_country_code: 'DO' })).toEqual({
        trader: false, legalName: null, entityType: type, countryCode: 'DO',
      });
    }
  });

  it('nothing is shown before the seller declares an entity type', () => {
    expect(publicSellerIdentity({ legal_name: 'X', entity_type_code: null })).toBeNull();
  });
});

describe('cart warnings as codes', () => {
  it('gone product, too few units left, or fine', () => {
    expect(cartIssueCode(false, 1, 10)).toBe('UNAVAILABLE');
    expect(cartIssueCode(true, 3, 2)).toBe('LOW_STOCK');
    expect(cartIssueCode(true, 2, 2)).toBeNull();
  });
});

describe('currencies', () => {
  it('the marketplace only runs in two-decimal currencies', () => {
    expect(MARKETPLACE_CURRENCIES).not.toContain('CLP');
    expect(MARKETPLACE_CURRENCIES.every((c) => currencyDigits(c) === 2)).toBe(true);
    expect(currencyDigits('CLP')).toBe(0);
    expect(currencyDigits('cop')).toBe(2);
  });

  it('PayPal is only offered in currencies it takes', () => {
    expect(paypalSupports('USD')).toBe(true);
    expect(paypalSupports('eur')).toBe(true);
    for (const c of ['DOP', 'COP', 'CLP', 'PEN', 'ARS']) expect(paypalSupports(c)).toBe(false);
  });

  it('PayPal refuses an unsupported currency before calling PayPal', () => {
    const paypal = new PaypalService();
    const call = jest.spyOn(paypal as any, 'call');
    expect(() => paypal.createOrder({ amount: '10.00', currency: 'DOP', paymentId: 'p', reference: 'r', description: 'd' })).toThrow(
      expect.objectContaining({ code: 'PAYPAL_CURRENCY_UNSUPPORTED' }),
    );
    expect(call).not.toHaveBeenCalled();
  });

  it('a card charge always equals the order total: fractions in a zero-decimal currency are refused, not truncated', () => {
    expect(toStripeAmount('10.50', 'USD')).toBe(1050);
    expect(toStripeAmount('9990.00', 'CLP')).toBe(9990);
    expect(() => toStripeAmount('9990.50', 'CLP')).toThrow(expect.objectContaining({ code: 'AMOUNT_PRECISION_INVALID' }));
  });
});

describe('shared rate limits (RATE_LIMIT_STORE=postgres)', () => {
  it('counts in Postgres and blocks past the limit until the window ends', async () => {
    const db = { one: jest.fn(), exec: jest.fn(async () => 0) };
    const s = new PgThrottlerStorage(db as any);
    db.one.mockResolvedValueOnce({ hits: 3, ttl_ms: '41000' });
    expect(await s.increment('k', 60_000, 3, 60_000, 'default')).toEqual({ totalHits: 3, timeToExpire: 41, isBlocked: false, timeToBlockExpire: 0 });
    db.one.mockResolvedValueOnce({ hits: '4', ttl_ms: '40100' });
    expect(await s.increment('k', 60_000, 3, 60_000, 'default')).toEqual({ totalHits: 4, timeToExpire: 41, isBlocked: true, timeToBlockExpire: 41 });
    expect(db.one.mock.calls[0][1]).toEqual(['k', 'default', 60000]);
  });

  it('falls back to this instance’s memory when Postgres fails, instead of refusing requests', async () => {
    const db = { one: jest.fn(async () => { throw new Error('relation "nx_rate_limits" does not exist'); }), exec: jest.fn() };
    const s = new PgThrottlerStorage(db as any);
    (s as any).logger = { warn: jest.fn() };
    const first = await s.increment('k', 60_000, 1, 60_000, 'default');
    const second = await s.increment('k', 60_000, 1, 60_000, 'default');
    expect(first.isBlocked).toBe(false);
    expect(second.isBlocked).toBe(true);
    expect((s as any).logger.warn).toHaveBeenCalledTimes(1);
  });
});

describe('data retention', () => {
  it('applies the periods from Admin → Configuración → Seguridad', async () => {
    const db = { one: jest.fn(async () => ({ result: { emailDeliveries: 2, webhookPayloads: 0, notifications: 5 } })) };
    const settings = { get: jest.fn(async () => normalizeSecurityControls({ emailLogRetentionDays: 400 })) };
    const r = await new DataRetentionService(db as any, settings as any).apply();
    expect(r).toEqual({ emailDeliveries: 2, webhookPayloads: 0, notifications: 5 });
    expect(db.one).toHaveBeenCalledWith(expect.stringContaining('nx_apply_data_retention'), [400, 90, 365]);
  });

  it('periods are clamped to a safe minimum', () => {
    const sc = normalizeSecurityControls({ emailLogRetentionDays: 1, webhookPayloadRetentionDays: 1, readNotificationRetentionDays: 1 });
    expect([sc.emailLogRetentionDays, sc.webhookPayloadRetentionDays, sc.readNotificationRetentionDays]).toEqual([90, 30, 30]);
  });
});

describe('fewer queries', () => {
  it('the legal policies panel reads every policy with three queries, however many there are', async () => {
    const pols = [1, 2, 3].map((n) => ({ id: `p${n}`, code: `C${n}`, current_id: `v${n}` }));
    const db = {
      many: jest.fn(async (sql: string) => {
        if (sql.includes('from public.policies p')) return pols;
        if (sql.includes('policy_version_localizations')) return [{ policy_version_id: 'v2', locale: 'es', title: 'T2', text: 'x' }];
        return [{ policy_id: 'p2', id: 'v2', version_number: 1, acceptances: 4 }];
      }),
    };
    const out = await new PoliciesService(db as any).adminList();
    expect(db.many).toHaveBeenCalledTimes(3);
    expect(out[1].localizations).toEqual({ es: { title: 'T2', text: 'x' } });
    expect(out[1].versions[0]).toMatchObject({ id: 'v2', acceptances: 4, current: true });
    expect(out[0].versions).toEqual([]);
  });

  it('coupons: every typed code in one query', async () => {
    const db = { one: jest.fn(async () => null), exec: jest.fn(), many: jest.fn(async (_sql: string, _params: unknown[]) => [] as unknown[]) };
    const settings = { currency: jest.fn(async () => 'USD') };
    const r = await new CouponsService(db as any, settings as any).evaluate(['uno1', 'DOS2', 'uno1', ' '], [], 'buyer');
    expect(db.many).toHaveBeenCalledTimes(1);
    expect(db.many.mock.calls[0][1]).toEqual([['UNO1', 'DOS2'], 'buyer']);
    expect(r.errors.map((e) => e.code)).toEqual(['UNO1', 'DOS2']);
  });
});

describe('data export is audited', () => {
  it('records who downloaded a copy and how many rows, never the data', async () => {
    const db = {
      many: jest.fn(async (sql: string) => (sql.includes('public.addresses') ? [{ row: { city: 'Miami' } }] : [])),
      exec: jest.fn(async () => 1),
    };
    await new AccountExportService(db as any).export('user-1');
    const [sql, params] = db.exec.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toContain('PRIVACY.DATA_EXPORT.GENERATED');
    expect(params[0]).toBe('user-1');
    expect(JSON.parse(params[1] as string).counts).toMatchObject({ addresses: 1, orders: 0 });
    expect(params[1]).not.toContain('Miami');
  });

  it('a failing audit write does not stop the download', async () => {
    const db = { many: jest.fn(async () => []), exec: jest.fn(async () => { throw new Error('audit down'); }) };
    const svc = new AccountExportService(db as any);
    (svc as any).logger = { warn: jest.fn() };
    await expect(svc.export('user-1')).resolves.toMatchObject({ format: 'nexovax-data-export' });
  });
});

describe('rate-limit storage wiring', () => {
  it('the app-level storage provider replaces the throttler module’s in-memory one', async () => {
    const { Test } = require('@nestjs/testing');
    const { ThrottlerModule, ThrottlerStorage } = require('@nestjs/throttler');
    const { ClientIpThrottlerGuard } = require('../src/common/client-ip');
    const { DbService } = require('../src/db/db.service');
    const shared = new PgThrottlerStorage({ one: jest.fn(), exec: jest.fn() } as any);
    const mod = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 300 }])],
      providers: [
        { provide: DbService, useValue: {} },
        { provide: ThrottlerStorage, inject: [DbService], useFactory: () => shared },
        ClientIpThrottlerGuard,
      ],
    }).compile();
    expect((mod.get(ClientIpThrottlerGuard) as any).storageService).toBe(shared);
    await mod.close();
  });
});

import 'reflect-metadata';
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));
jest.mock('@sentry/nestjs', () => ({ captureMessage: jest.fn() }));

import * as Sentry from '@sentry/nestjs';
import { config } from '../src/config';
import { LiveReadinessService } from '../src/admin/live-readiness.service';

const KEYS = ['paymentEnvironment', 'stripeSecretKey', 'stripeWebhookSecrets', 'dataEncryptionKey', 'resendApiKey', 'shippoWebhookToken'];
const saved = Object.fromEntries(KEYS.map((k) => [k, (config as any)[k]]));
const ENV = ['SENTRY_DSN', 'TURNSTILE_SITE_KEY', 'TURNSTILE_SECRET_KEY', 'PAYPAL_CLIENT_ID', 'PAYPAL_CLIENT_SECRET', 'PAYPAL_WEBHOOK_ID', 'DISABLE_JOBS'];
const savedEnv: Record<string, string | undefined> = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));

function liveConfig() {
  Object.assign(config as any, {
    paymentEnvironment: 'LIVE', stripeSecretKey: 'sk_live_x', stripeWebhookSecrets: ['whsec_x'], dataEncryptionKey: 'k', resendApiKey: 're_x', shippoWebhookToken: 't',
  });
  process.env.SENTRY_DSN = 'https://x@sentry.io/1';
  process.env.TURNSTILE_SITE_KEY = 'a';
  process.env.TURNSTILE_SECRET_KEY = 'b';
  delete process.env.PAYPAL_CLIENT_ID;
  delete process.env.DISABLE_JOBS;
}

function setup(o: { missingPayout?: boolean; missingPolicy?: boolean; shippoTest?: boolean; stripeEnv?: 'TEST' | 'LIVE'; moncash?: 'TEST' | 'LIVE'; noRate?: boolean } = {}) {
  const notified: any[] = [];
  const db: any = {
    one: jest.fn(async (sql: string, params: any[] = []) => {
      if (sql.includes('payment_provider_configurations')) return { cfg: true, acct: true };
      if (sql.includes('payout_provider_configurations')) return { ok: !o.missingPayout };
      if (sql.includes('payout_policy_definitions')) return { ok: !(o.missingPolicy && params[0] === 'USD') };
      if (sql.includes('commission_rule_definitions')) return { ok: true };
      return null;
    }),
    many: jest.fn(async (sql: string) => {
      if (sql.includes('select distinct provider_code')) return [{ provider_code: 'RD_MANUAL' }];
      if (sql.includes('seller_payout_account_currencies')) return [{ currency_code: 'USD' }];
      if (sql.includes('public.roles')) return [{ id: 'admin-1' }, { id: 'admin-2' }];
      return [];
    }),
  };
  const settings: any = { all: jest.fn(async () => ({ 'payments.bank_transfer': { enabled: true }, 'marketplace.currency': 'USD' })) };
  const stripe: any = { enabled: true, environment: o.stripeEnv ?? 'LIVE' };
  const paypal: any = { enabled: false, environment: 'TEST' };
  const shippo: any = { enabled: true, testMode: !!o.shippoTest };
  const notifications: any = { notify: jest.fn(async (id: string, n: any) => notified.push({ id, ...n })) };
  const moncash: any = { active: async () => (o.moncash ? { code: 'MONCASH', environment: o.moncash, countries: ['HT'], payouts: [] } : null), gourde: async () => (o.noRate ? null : { rate: '131' }) };
  return { svc: new LiveReadinessService(db, settings, stripe, paypal, shippo, notifications, moncash), notified };
}

describe('LiveReadinessService', () => {
  beforeEach(() => { liveConfig(); (Sentry.captureMessage as jest.Mock).mockClear(); });
  afterAll(() => {
    Object.assign(config as any, saved);
    for (const [k, v] of Object.entries(savedEnv)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  });

  it('is green when everything real money needs exists', async () => {
    const r = await setup().svc.check();
    expect(r.environment).toBe('LIVE');
    expect(r.checks.filter((c) => c.status !== 'OK')).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.checks.map((c) => c.code)).toEqual(expect.arrayContaining(['PAYMENT_METHODS', 'PAYOUT_PROVIDER_CONFIG', 'PAYOUT_POLICY', 'COMMISSION_RULE', 'SHIPPO_MODE', 'EMAIL_PROVIDER']));
  });

  it('catches the missing LIVE payout provider (the bug of 2026-12-12)', async () => {
    const r = await setup({ missingPayout: true }).svc.check();
    expect(r.ok).toBe(false);
    expect(r.checks.find((c) => c.code === 'PAYOUT_PROVIDER_CONFIG')).toMatchObject({ status: 'ERROR', area: 'PAYOUTS', params: { provider: 'RD_MANUAL', environment: 'LIVE' } });
  });

  it('flags test keys while taking real money', async () => {
    const r = await setup({ shippoTest: true, stripeEnv: 'TEST' }).svc.check();
    expect(r.checks.find((c) => c.code === 'SHIPPO_MODE')!.status).toBe('ERROR');
    expect(r.checks.find((c) => c.code === 'STRIPE_MODE')!.status).toBe('ERROR');
  });

  it('checks MonCash only when buyers can use it', async () => {
    const code = (r: any, c: string) => r.checks.find((x: any) => x.code === c)?.status;
    expect(code(await setup().svc.check(), 'MONCASH_MODE')).toBeUndefined();
    const good = await setup({ moncash: 'LIVE' }).svc.check();
    expect([good.ok, code(good, 'MONCASH_MODE'), code(good, 'MONCASH_RATE')]).toEqual([true, 'OK', 'OK']);
    expect(code(await setup({ moncash: 'TEST' }).svc.check(), 'MONCASH_MODE')).toBe('ERROR');
    expect(code(await setup({ moncash: 'LIVE', noRate: true }).svc.check(), 'MONCASH_RATE')).toBe('ERROR');
  });

  it('flags a currency without payout policy and missing secrets', async () => {
    (config as any).resendApiKey = undefined;
    (config as any).dataEncryptionKey = undefined;
    delete process.env.SENTRY_DSN;
    const r = await setup({ missingPolicy: true }).svc.check();
    const bad = Object.fromEntries(r.checks.filter((c) => c.status !== 'OK').map((c) => [c.code, c.status]));
    expect(bad).toEqual({ PAYOUT_POLICY: 'ERROR', EMAIL_PROVIDER: 'ERROR', ENCRYPTION_KEY: 'ERROR', SENTRY: 'WARNING' });
    expect(r.errors).toBe(3);
    expect(r.warnings).toBe(1);
  });

  it('alerts Sentry and every admin once a day per set of problems', async () => {
    const { svc, notified } = setup({ missingPayout: true });
    await svc.runAndAlert('schedule');
    expect(Sentry.captureMessage).toHaveBeenCalledWith('Production readiness: PAYOUT_PROVIDER_CONFIG:RD_MANUAL:LIVE', expect.objectContaining({ level: 'error' }));
    expect(notified.map((n) => n.id)).toEqual(['admin-1', 'admin-2']);
    expect(notified[0]).toMatchObject({ category: 'ACCOUNT', url: '/admin/configuracion/verificacion' });
    expect(notified[0].dedupeKey).toMatch(/^readiness:\d{4}-\d{2}-\d{2}:PAYOUT_PROVIDER_CONFIG:RD_MANUAL:LIVE$/);
  });

  it('stays quiet when all is well', async () => {
    const { svc, notified } = setup();
    await svc.runAndAlert('schedule');
    expect(Sentry.captureMessage).not.toHaveBeenCalled();
    expect(notified).toEqual([]);
  });
});

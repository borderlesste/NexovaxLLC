import { Injectable } from '@nestjs/common';
import { DbService } from './db/db.service';
import { SupabaseAdminService } from './storage/supabase-admin.service';
import { StripeService } from './payments/stripe.service';
import { PaypalService } from './payments/paypal.service';
import { MoncashPaymentsService } from './payments/moncash-payments.service';
import { config } from './config';

export type ServiceState = 'OPERATIONAL' | 'DEGRADED' | 'DOWN';
export type HealthReport = {
  status: ServiceState;
  checkedAt: string;
  services: { code: 'WEB' | 'PAYMENTS' | 'MESSAGING' | 'CATALOG'; status: ServiceState }[];
  /** For the administrators only (Admin → Capacidad): never sent by the public endpoint. */
  detail: { database: { ok: boolean; ms: number }; processors: { name: string; ok: boolean }[]; failedWebhooks: number };
};

export const SLOW_MS = 1500;

/** How long `fn` took, and whether it answered in time. */
export async function timed(fn: () => Promise<unknown>, ms = 6000): Promise<{ ok: boolean; ms: number }> {
  const t0 = Date.now();
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([fn(), new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('timeout')), ms); })]);
    return { ok: true, ms: Date.now() - t0 };
  } catch {
    return { ok: false, ms: Date.now() - t0 };
  } finally {
    clearTimeout(timer);
  }
}

/** Checks of the main services, shared by the public status page and Admin → Capacidad. */
@Injectable()
export class HealthService {
  constructor(
    private readonly db: DbService,
    private readonly supa: SupabaseAdminService,
    private readonly stripe: StripeService,
    private readonly paypal: PaypalService,
    private readonly moncash: MoncashPaymentsService,
  ) {}

  async check(): Promise<HealthReport> {
    const db = await timed(() => this.db.one('select 1 as ok'));

    // Web: API + database answering, and not slow.
    const web: ServiceState = !db.ok ? 'DOWN' : db.ms > SLOW_MS ? 'DEGRADED' : 'OPERATIONAL';

    // Payments: every configured processor answers, and webhooks aren't failing.
    const processors = await Promise.all([
      ...(this.stripe.enabled ? [{ name: 'Stripe', ping: () => this.stripe.ping() }] : []),
      ...(this.paypal.enabled ? [{ name: 'PayPal', ping: () => this.paypal.ping() }] : []),
      ...((await this.moncash.active().catch(() => null)) ? [{ name: 'MonCash', ping: () => this.moncash.ping() }] : []),
    ].map(async (p) => ({ name: p.name, ok: (await timed(p.ping)).ok })));
    const failedWebhooks = db.ok
      ? Number((await this.db.one<{ n: number }>(
          `select count(*)::int as n from public.integration_webhook_receipts where status = 'FAILED' and provider_code in ('STRIPE','PAYPAL') and received_at > now() - interval '1 hour'`,
        ).catch(() => ({ n: 0 })))!.n)
      : 0;
    const working = processors.filter((p) => p.ok).length;
    const payments: ServiceState = !db.ok || !processors.length || working === 0 ? 'DOWN' : working < processors.length || failedWebhooks > 0 ? 'DEGRADED' : 'OPERATIONAL';

    // Messaging: conversations readable and e-mail delivery configured.
    const msg = db.ok ? await timed(() => this.db.one('select 1 from public.conversations limit 1')) : { ok: false, ms: 0 };
    const messaging: ServiceState = !msg.ok ? 'DOWN' : !config.resendApiKey ? 'DEGRADED' : 'OPERATIONAL';

    // Catalog: products readable and image storage configured.
    const cat = db.ok ? await timed(() => this.db.one(`select count(*) from public.products where status = 'ACTIVE'`)) : { ok: false, ms: 0 };
    const catalog: ServiceState = !cat.ok ? 'DOWN' : !this.supa.enabled || cat.ms > SLOW_MS ? 'DEGRADED' : 'OPERATIONAL';

    const all: ServiceState[] = [web, payments, messaging, catalog];
    return {
      status: all.includes('DOWN') ? 'DOWN' : all.includes('DEGRADED') ? 'DEGRADED' : 'OPERATIONAL',
      checkedAt: new Date().toISOString(),
      services: [
        { code: 'WEB', status: web },
        { code: 'PAYMENTS', status: payments },
        { code: 'MESSAGING', status: messaging },
        { code: 'CATALOG', status: catalog },
      ],
      detail: { database: db, processors, failedWebhooks },
    };
  }
}

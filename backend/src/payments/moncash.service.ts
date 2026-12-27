import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { config } from '../config';
import { AppError } from '../common/errors';

/** What MonCash says about a payment that was really made. */
export interface MoncashTransaction {
  /** Our order number («orderId»). */
  reference: string;
  transactionId: string;
  /** Gourdes, decimal text. */
  amount: string;
  payer: string | null;
  message: string;
}

const HOSTS = {
  TEST: 'https://sandbox.moncashbutton.digicelgroup.com',
  LIVE: 'https://moncashbutton.digicelgroup.com',
} as const;

/**
 * MonCash REST (Digicel): create a payment and look it up.
 * https://sandbox.moncashbutton.digicelgroup.com/Moncash-business/resources/doc/RestAPI_MonCash_doc.pdf
 * Amounts are always gourdes. There is no signed notification and no refund operation: every payment is looked up here.
 */
@Injectable()
export class MoncashService {
  private readonly logger = new Logger(MoncashService.name);
  private token?: { value: string; exp: number };

  get configured() {
    return !!config.moncashClientId && !!config.moncashClientSecret;
  }

  get enabled() {
    return this.configured && (this.environment === 'LIVE' || config.testPaymentsAllowed);
  }

  get environment(): 'TEST' | 'LIVE' {
    return config.moncashEnv === 'live' ? 'LIVE' : 'TEST';
  }

  private unavailable(detail?: string) {
    return new AppError('PAYMENT_PROVIDER_ERROR', 'MonCash no respondió. Inténtalo de nuevo.', HttpStatus.BAD_GATEWAY, detail ? { provider: detail } : undefined);
  }

  /** Tokens live 59 seconds. */
  private async accessToken() {
    if (this.token && this.token.exp > Date.now() + 10_000) return this.token.value;
    if (!this.enabled) throw new AppError('PAYMENT_PROVIDER_UNAVAILABLE', 'El procesador de pagos no está disponible.', HttpStatus.SERVICE_UNAVAILABLE);
    const res = await fetch(`${HOSTS[this.environment]}/Api/oauth/token`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${config.moncashClientId}:${config.moncashClientSecret}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json',
      },
      body: 'scope=read,write&grant_type=client_credentials',
      signal: AbortSignal.timeout(15_000),
    }).catch(() => null);
    const body: any = await res?.json().catch(() => null);
    if (!res?.ok || typeof body?.access_token !== 'string') {
      this.logger.warn(`MonCash token: ${res?.status ?? 'no answer'} ${body?.error ?? ''}`);
      throw this.unavailable(body?.error);
    }
    this.token = { value: body.access_token, exp: Date.now() + Number(body.expires_in ?? 59) * 1000 };
    return this.token.value;
  }

  /** Null when MonCash answers that it has no such payment (404). */
  private async call<T>(path: string, body: unknown, retry = true): Promise<T | null> {
    const res = await fetch(`${HOSTS[this.environment]}/Api${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${await this.accessToken()}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    }).catch(() => null);
    if (res?.status === 401 && retry) {
      this.token = undefined;
      return this.call<T>(path, body, false);
    }
    const data: any = await res?.json().catch(() => null);
    // A 404 counts as «no such payment» only when MonCash itself says so (a proxy or a wrong path answer something else).
    if (data?.status === 404) return null;
    if (!res?.ok || !data) {
      this.logger.warn(`MonCash ${path}: ${res?.status ?? 'no answer'} ${data?.error ?? ''} ${String(data?.message ?? '').slice(0, 200)}`);
      throw this.unavailable(String(data?.message ?? data?.error ?? '').slice(0, 200) || undefined);
    }
    return data as T;
  }

  /** Creates the payment and returns the address where the buyer pays (valid for ten minutes). */
  async createPayment(amountHtg: number, reference: string): Promise<{ token: string; until: Date }> {
    const data = await this.call<any>('/v1/CreatePayment', { amount: amountHtg, orderId: reference });
    const token = data?.payment_token?.token;
    if (typeof token !== 'string' || !token) throw this.unavailable('CreatePayment');
    // `expired` comes without a time zone: only the length of the period is used.
    const ms = moncashDate(data.payment_token.expired) - moncashDate(data.payment_token.created);
    return { token, until: new Date(Date.now() + (ms > 60_000 && ms <= 60 * 60_000 ? ms : 10 * 60_000)) };
  }

  payUrl(token: string) {
    return `${HOSTS[this.environment]}/Moncash-middleware/Payment/Redirect?token=${encodeURIComponent(token)}`;
  }

  async paymentOf(reference: string) {
    return this.read(await this.call<any>('/v1/RetrieveOrderPayment', { orderId: reference }));
  }

  async transaction(transactionId: string) {
    return this.read(await this.call<any>('/v1/RetrieveTransactionPayment', { transactionId }));
  }

  private read(data: any): MoncashTransaction | null {
    const p = data?.payment;
    if (!p) return null;
    const cost = Number(p.cost);
    if (!p.reference || !p.transaction_id || !Number.isFinite(cost)) throw this.unavailable('payment');
    return { reference: String(p.reference), transactionId: String(p.transaction_id), amount: cost.toFixed(2), payer: p.payer ? String(p.payer).replace(/\D/g, '').slice(0, 20) || null : null, message: String(p.message ?? '') };
  }

  /** Asks for a new token: proves that the keys work (no money moves). */
  async ping() {
    this.token = undefined;
    await this.accessToken();
  }
}

/** «2018-06-01 05:43:37:461» in milliseconds (NaN when it is something else). */
function moncashDate(v: unknown) {
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})/.exec(String(v ?? ''));
  return m ? Date.parse(`${m[1]}T${m[2]}Z`) : NaN;
}

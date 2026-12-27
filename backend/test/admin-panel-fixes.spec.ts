// Regressions of the admin panel review of 2026-12-22 (A1, A2 and the medium findings that needed no business decision).
import 'reflect-metadata';
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));

import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { PublishPolicyDto } from '../src/account/policies.controller';
import { PoliciesService } from '../src/account/policies.service';
import { ProductSuspensionDto, UserStatusDto, VerifyPayoutAccountDto } from '../src/admin/admin.controller';
import { AdminService } from '../src/admin/admin.service';

const ADMIN: any = { id: 'admin-1', roles: ['ADMIN'] };
const MODERATOR: any = { id: 'mod-1', roles: ['MODERATOR'] };

/** The service with just what each case touches: every SQL statement is kept in `calls`. */
function service(o: { one?: (sql: string) => any; many?: (sql: string) => any[]; audit?: 'fails' } = {}) {
  const calls: { sql: string; params: any[] }[] = [];
  const db: any = {
    one: jest.fn(async (sql: string, params: any[] = []) => (calls.push({ sql, params }), o.one?.(sql) ?? null)),
    many: jest.fn(async (sql: string, params: any[] = []) => (calls.push({ sql, params }), o.many?.(sql) ?? [])),
    exec: jest.fn(async (sql: string, params: any[] = []) => {
      calls.push({ sql, params });
      if (o.audit === 'fails' && sql.includes('record_audit_event')) throw new Error('audit down');
      return 1;
    }),
    tx: jest.fn(async (fn: (c: unknown) => Promise<unknown>) => fn({})),
  };
  const transition = jest.fn(async (..._args: any[]) => undefined);
  const notify = jest.fn(async (..._args: any[]) => undefined);
  const setSignInBlocked = jest.fn(async (..._args: any[]) => undefined);
  const payoutAccountReviewed = jest.fn(async (..._args: any[]) => undefined);
  const svc: AdminService = Object.assign(Object.create(AdminService.prototype), {
    db, sellers: { transition }, notifications: { notify }, supa: { setSignInBlocked }, mail: { fire: (job: any) => job(), payoutAccountReviewed }, payoutLog: { log() {}, warn() {} },
  });
  const audits = () => calls.filter((c) => c.sql.includes('record_audit_event')).map((c) => ({ actor: c.params[0], action: c.params[1], id: c.params[3], meta: JSON.parse(c.params[4]) }));
  return { svc, calls, audits, transition, notify, setSignInBlocked, payoutAccountReviewed };
}

describe('A1: suspending and reactivating a product', () => {
  const errors = (body: unknown) => validateSync(plainToInstance(ProductSuspensionDto, body) as object, { whitelist: true });

  it('the API needs the action: an empty reason alone (what Cancel used to send) is refused', () => {
    expect(errors({ reason: '' }).map((e) => e.property)).toEqual(['action']);
    expect(errors({ action: 'TOGGLE' }).map((e) => e.property)).toEqual(['action']);
    expect(errors({ action: 'SUSPEND', reason: 'Imagen falsa' })).toHaveLength(0);
    expect(errors({ action: 'REACTIVATE' })).toHaveLength(0);
  });

  it('does not suspend without a reason', async () => {
    const { svc, transition } = service({ one: () => ({ status: 'ACTIVE' }) });
    for (const reason of [undefined, '', '   ']) await expect(svc.setProductSuspension(MODERATOR, 'p1', 'SUSPEND', reason)).rejects.toMatchObject({ code: 'REASON_REQUIRED' });
    expect(transition).not.toHaveBeenCalled();
  });

  it('suspends with the reason typed and reactivates with or without one', async () => {
    const a = service({ one: () => ({ status: 'ACTIVE' }) });
    await a.svc.setProductSuspension(MODERATOR, 'p1', 'SUSPEND', ' Imagen falsa ');
    expect(a.transition.mock.calls[0].slice(1)).toEqual(['p1', 'ACTIVE', 'SUSPENDED', 'mod-1', 'Imagen falsa']);
    const b = service({ one: (sql) => (sql.includes('product_status_history') ? { from_status: 'ACTIVE' } : { status: 'SUSPENDED' }) });
    expect(await b.svc.setProductSuspension(MODERATOR, 'p1', 'REACTIVATE')).toEqual({ ok: true, status: 'ACTIVE' });
    expect(b.transition.mock.calls[0].slice(1, 5)).toEqual(['p1', 'SUSPENDED', 'ACTIVE', 'mod-1']);
  });

  it('a repeated or stale request never does the opposite', async () => {
    const suspended = service({ one: () => ({ status: 'SUSPENDED' }) });
    await expect(suspended.svc.setProductSuspension(MODERATOR, 'p1', 'SUSPEND', 'Otra vez')).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    const active = service({ one: () => ({ status: 'ACTIVE' }) });
    await expect(active.svc.setProductSuspension(MODERATOR, 'p1', 'REACTIVATE')).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    expect(suspended.transition).not.toHaveBeenCalled();
    expect(active.transition).not.toHaveBeenCalled();
  });

  /** The status and the history move together, so a sequence of requests behaves as with the real tables. */
  const product = (status: string, history: [string | null, string][] = []) => {
    const s = service({ one: (sql) => {
      if (!sql.includes('product_status_history')) return { status };
      const last = [...history].reverse().find(([, to]) => to === 'SUSPENDED');
      return last ? { from_status: last[0] } : null;
    } });
    s.transition.mockImplementation(async (_c: any, _id: any, from: string, to: string) => { history.push([from, to]); status = to; return undefined; });
    return { ...s, status: () => status, history };
  };

  it('only a published product can be suspended', async () => {
    for (const from of ['DRAFT', 'PENDING_REVIEW', 'REJECTED', 'PAUSED', 'ARCHIVED']) {
      const p = product(from);
      await expect(p.svc.setProductSuspension(MODERATOR, 'p1', 'SUSPEND', 'Imagen falsa')).rejects.toMatchObject({ code: 'PRODUCT_NOT_PUBLISHED' });
      expect([p.status(), p.history]).toEqual([from, []]);
    }
    for (const from of ['ACTIVE', 'OUT_OF_STOCK']) {
      const p = product(from);
      await p.svc.setProductSuspension(MODERATOR, 'p1', 'SUSPEND', 'Imagen falsa');
      await p.svc.setProductSuspension(MODERATOR, 'p1', 'REACTIVATE');
      expect(p.history).toEqual([[from, 'SUSPENDED'], ['SUSPENDED', 'ACTIVE']]);
    }
  });

  it('a product suspended before it was published goes back to that state, never to the catalog', async () => {
    for (const from of ['DRAFT', 'PENDING_REVIEW', 'REJECTED', 'PAUSED', 'ARCHIVED']) {
      const p = product('SUSPENDED', [['ACTIVE', 'SUSPENDED'], ['SUSPENDED', 'ACTIVE'], [from, 'SUSPENDED']]);
      expect(await p.svc.setProductSuspension(MODERATOR, 'p1', 'REACTIVATE')).toEqual({ ok: true, status: from });
    }
    expect(await product('SUSPENDED').svc.setProductSuspension(MODERATOR, 'p1', 'REACTIVATE')).toEqual({ ok: true, status: 'DRAFT' });
  });

  it('retries after a reactivation change nothing, whatever the state it went back to', async () => {
    for (const from of ['ACTIVE', 'DRAFT']) {
      const p = product('SUSPENDED', [[from, 'SUSPENDED']]);
      await p.svc.setProductSuspension(MODERATOR, 'p1', 'REACTIVATE');
      await expect(p.svc.setProductSuspension(MODERATOR, 'p1', 'REACTIVATE')).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
      expect([p.status(), p.history.length]).toEqual([from, 2]);
    }
  });
});

describe('A2: publishing a legal policy', () => {
  it('keeps the five languages after the API removes unknown fields', () => {
    const localizations = Object.fromEntries(['es', 'en', 'fr', 'ht', 'pt'].map((l) => [l, { title: `Título ${l}`, text: `Texto ${l}` }]));
    const dto = plainToInstance(PublishPolicyDto, { localizations: { ...localizations, de: { title: 'x', text: 'x' } }, requiresReacceptance: false });
    // Same options as the global pipe in main.ts.
    expect(validateSync(dto, { whitelist: true, forbidUnknownValues: false })).toHaveLength(0);
    expect(JSON.parse(JSON.stringify(dto.localizations))).toEqual(localizations);
  });

  it('a language with only its title or only its text is refused with a message, not with an internal error', async () => {
    const db: any = { one: async () => ({ id: 'p1', default_locale: 'es' }), many: async () => [], tx: jest.fn() };
    const policies: PoliciesService = Object.assign(Object.create(PoliciesService.prototype), { db });
    const es = { title: 'Términos', text: 'x'.repeat(40) };
    for (const pt of [{ title: 'Termos' }, { text: 'y'.repeat(40) }])
      await expect(policies.publishVersion('admin-1', 'TERMS_OF_SERVICE', { localizations: { es, pt }, requiresReacceptance: false })).rejects.toMatchObject({ code: 'POLICY_TEXT_INVALID' });
    expect(db.tx).not.toHaveBeenCalled();
  });
});

describe('payout method review', () => {
  const account = { seller_id: 's1', display_label: 'Banco ****1234', owner_user_id: 'u1' };

  it('rejecting needs a reason, which reaches the store in its language and the audit trail', async () => {
    const bad = service({ one: () => account });
    await expect(bad.svc.verifyPayoutAccount(ADMIN, 'a1', false, ' ')).rejects.toMatchObject({ code: 'REASON_REQUIRED' });
    expect(bad.calls).toHaveLength(0);
    expect(bad.payoutAccountReviewed).not.toHaveBeenCalled();
    const { svc, notify, audits } = service({ one: () => account });
    await svc.verifyPayoutAccount(ADMIN, 'a1', false, 'El titular no coincide.');
    const msg = notify.mock.calls[0][1];
    expect(msg.body).toBe('Motivo: El titular no coincide. Revisa los datos y agrega el método de nuevo.');
    expect(Object.keys(msg.localized).sort()).toEqual(['en', 'fr', 'ht', 'pt']);
    for (const l of Object.values<any>(msg.localized)) expect(l.body).toContain('El titular no coincide');
    expect(audits()).toEqual([{ actor: 'admin-1', action: 'PAYOUT.ACCOUNT.REJECTED', id: 'a1', meta: { sellerId: 's1', reason: 'El titular no coincide.' } }]);
  });

  it('a retry tells the store nothing new, but a rejection with another reason does reach it', async () => {
    const { svc, notify, payoutAccountReviewed } = service({ one: () => account });
    for (const reason of ['El titular no coincide.', 'El titular no coincide', 'Falta el número de ruta']) await svc.verifyPayoutAccount(ADMIN, 'a1', false, reason);
    const keys = notify.mock.calls.map((c) => c[1].dedupeKey);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[0]);
    // The e-mail goes with the bell notice, under the same key.
    expect(payoutAccountReviewed.mock.calls).toEqual(['El titular no coincide', 'El titular no coincide', 'Falta el número de ruta'].map((r, i) => ['a1', false, r, keys[i]]));
  });

  it('verifying needs no reason and is audited too', async () => {
    const { svc, audits, payoutAccountReviewed } = service({ one: () => account });
    await svc.verifyPayoutAccount(ADMIN, 'a1', true);
    expect(payoutAccountReviewed).toHaveBeenCalledWith('a1', true, '', 'payout-account-a1-ok');
    expect(audits()[0]).toMatchObject({ action: 'PAYOUT.ACCOUNT.VERIFIED', actor: 'admin-1' });
    expect(validateSync(plainToInstance(VerifyPayoutAccountDto, { approve: true }))).toHaveLength(0);
  });
});

describe('suspending an account', () => {
  const user = (status: string, o = {}) => {
    const s = service(o);
    (s.svc as any).guardStaffChange = async () => ({ status });
    return s;
  };

  it('needs a reason and changes nothing without it', async () => {
    const s = user('ACTIVE');
    await expect(s.svc.setUserStatus(ADMIN, 'u1', 'SUSPENDED')).rejects.toMatchObject({ code: 'REASON_REQUIRED' });
    expect(s.calls).toHaveLength(0);
    expect(s.setSignInBlocked).not.toHaveBeenCalled();
    expect(validateSync(plainToInstance(UserStatusDto, { status: 'SUSPENDED', reason: 'Fraude' }))).toHaveLength(0);
  });

  it('keeps who did it and why', async () => {
    const s = user('ACTIVE');
    await s.svc.setUserStatus(ADMIN, 'u1', 'SUSPENDED', 'Fraude');
    expect(s.setSignInBlocked).toHaveBeenCalledWith('u1', true);
    expect(s.audits()).toEqual([{ actor: 'admin-1', action: 'USER.ACCOUNT.SUSPENDED', id: 'u1', meta: { from: 'ACTIVE', to: 'SUSPENDED', reason: 'Fraude' } }]);
  });

  it('an account already in that state is left alone, without a false audit entry', async () => {
    const s = user('ACTIVE');
    await s.svc.setUserStatus(ADMIN, 'u1', 'ACTIVE');
    expect(s.calls).toHaveLength(0);
  });

  it('a failure of the audit trail does not undo or hide the change', async () => {
    const s = user('SUSPENDED', { audit: 'fails' });
    await expect(s.svc.setUserStatus(ADMIN, 'u1', 'ACTIVE')).resolves.toEqual({ ok: true, status: 'ACTIVE' });
  });
});

describe('list of stores', () => {
  const store = { id: 's1', slug: 'tienda', name: 'Tienda', status: 'ACTIVE', sales: '120.00', own_commission: '0.08', total: 1, products: 2 };
  const list = async (user: any) => {
    const { svc } = service({ many: (sql) => (sql.includes('from public.sellers s') && sql.includes('own_commission') ? [store] : []), one: () => ({}) });
    return (await svc.sellersList(user, {})).items[0];
  };

  it('money is only for administrators', async () => {
    expect(await list(ADMIN)).toMatchObject({ sales: '120.00', ownCommission: 0.08 });
    expect(await list(MODERATOR)).toMatchObject({ name: 'Tienda', products: 2, sales: null, ownCommission: null });
  });
});

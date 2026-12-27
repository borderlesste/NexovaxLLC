// Admin → Métodos de cobro (2026-12-27): administrators hear about every new payout method and review them in one queue.
import type { RejectionText } from '../src/admin/payout-rejection-reasons';
import 'reflect-metadata';
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: jest.fn() }));

jest.mock('../src/common/crypto', () => ({ ...jest.requireActual('../src/common/crypto'), encrypt: () => Buffer.from('x') }));

import { AdminController } from '../src/admin/admin.controller';
import { AdminService } from '../src/admin/admin.service';
import { MailService } from '../src/mail/mail.service';
import { NotificationsService } from '../src/notifications/notifications.service';
import { ReturnsService } from '../src/returns/returns.service';
import { SellerService } from '../src/seller/seller.service';

describe('notice to the administrators', () => {
  const setup = (account: any, o: { failFor?: string } = {}) => {
    const bell: any[] = [];
    const mails: any[] = [];
    const people: Record<string, any> = { a1: { email: 'a1@x.test', locale: 'es', name: 'Ana' }, a2: { email: 'a2@x.test', locale: 'fr', name: 'Luc' } };
    const db = {
      one: jest.fn(async (sql: string, p: any[]) => {
        if (sql.includes('seller_payout_accounts')) return account;
        if (sql.includes('email_deliveries')) { mails.push({ template: p[0], key: p[1], to: p[2], subject: p[6] }); return null; }
        return people[p[0]] ?? null;
      }),
      many: jest.fn(async () => [{ id: 'a1' }, { id: 'a2' }]),
      exec: async () => 1,
    };
    const notifications = {
      fromEmail: async (...a: any[]) => { if (a[0] === o.failFor) throw new Error('down'); bell.push(a); },
      enabled: async () => true,
    };
    return { mail: new MailService(db as any, notifications as any), bell, mails };
  };

  it('reaches every administrator by bell and e-mail, in their language, with a link to the queue', async () => {
    const { mail, bell, mails } = setup({ seller_id: 's1', method_code: 'BANK_ACCOUNT', store: 'Clif & Co' });
    await mail.payoutAccountSubmitted('acc');
    expect(bell.map((b) => b[0])).toEqual(['a1', 'a2']);
    expect(bell[0][3]).toMatchObject({ title: 'Método de cobro por verificar', preheader: 'Clif & Co agregó un método de cobro (cuenta bancaria). No podrá retirar dinero a él hasta que lo verifiques.' });
    expect(bell[0][3].url).toMatch(/\/admin\/metodos-cobro$/);
    expect(bell[1][3].preheader).toContain('compte bancaire');
    for (const l of ['es', 'en', 'fr', 'ht', 'pt']) expect(bell[1][3].localized[l].body).toContain('Clif & Co');
    expect(mails).toEqual([
      { template: 'PAYOUT_METHOD_PENDING_ADMIN', key: 'payout-method:acc:a1', to: 'a1@x.test', subject: 'Método de cobro por verificar: Clif & Co' },
      { template: 'PAYOUT_METHOD_PENDING_ADMIN', key: 'payout-method:acc:a2', to: 'a2@x.test', subject: 'Moyen de versement à vérifier: Clif & Co' },
    ]);
  });

  it('says nothing about a method already reviewed or removed', async () => {
    const { mail, bell, mails } = setup(null);
    await mail.payoutAccountSubmitted('acc');
    expect([bell, mails]).toEqual([[], []]);
  });

  it('a failure with one administrator does not leave the others without notice', async () => {
    const { mail, bell } = setup({ seller_id: 's1', method_code: 'ZELLE', store: 'Clif' }, { failFor: 'a1' });
    await mail.payoutAccountSubmitted('acc');
    expect(bell.map((b) => b[0])).toEqual(['a2']);
  });

  it('is sent once the method is saved', async () => {
    const payoutAccountSubmitted = jest.fn(async () => undefined);
    const db = { one: jest.fn(async (sql: string) => (sql.includes('insert into public.seller_payout_accounts') ? { id: 'new' } : { ok: 1 })), exec: async () => 1, tx: (fn: any) => fn({}) };
    const svc: SellerService = Object.assign(Object.create(SellerService.prototype), {
      db, settings: { currency: async () => 'USD', get: async () => ({}) }, clearCurrencyDefault: async () => undefined, mail: { fire: (job: any) => job(), payoutAccountSubmitted },
    });
    await expect(svc.addPayoutAccount({ id: 'u1' } as any, 's1', { methodCode: 'ZELLE', holderName: 'Ana', email: 'ana@x.test', countryCode: 'US' })).resolves.toEqual({ id: 'new' });
    expect(payoutAccountSubmitted).toHaveBeenCalledWith('new');
  });
});

describe('e-mail to the store when its method is reviewed', () => {
  const review = async (locale: string, approved: boolean, reasons: RejectionText[] = [], account: any = { seller_id: 's1', method_code: 'BANK_ACCOUNT', last4: '6789' }) => {
    const send = jest.fn(async (_i: any) => 'SENT');
    const db = { one: async (sql: string) => (sql.includes('seller_payout_accounts') ? account : { email: 'ana@x.test', locale, name: 'Ana', store: 'Clif & Co', owner_user_id: 'u1' }) };
    const mail = Object.assign(new MailService(db as any, {} as any), { send });
    await mail.payoutAccountReviewed('acc', approved, reasons, 'k');
    return send.mock.calls[0]?.[0];
  };

  it('verified: tells the store it can withdraw, with a link to its methods', async () => {
    const m = await review('es', true);
    expect(m).toMatchObject({ template: 'PAYOUT_METHOD_VERIFIED', dedupeKey: 'k', to: 'ana@x.test', userId: 'u1', entityId: 'acc' });
    expect(m.message.subject).toBe('Método de cobro verificado');
    expect(m.message.text).toContain('Método: cuenta bancaria ****6789\nYa puedes solicitar retiros a este método.');
    expect(m.message.html).toContain('/vendedor/metodos-cobro');
  });

  const cause = (x: string): RejectionText => ({ es: `${x} es`, en: `${x} en`, fr: `${x} fr`, ht: `${x} ht`, pt: `${x} pt` });

  it('rejected: lists what to correct, escaped, in the language of the store', async () => {
    const titles = { es: 'Método de cobro rechazado', en: 'Payout method rejected', fr: 'Moyen de versement refusé', ht: 'Metòd peman refize', pt: 'Método de recebimento recusado' };
    for (const [l, title] of Object.entries(titles)) {
      const { template, message } = await review(l, false, [cause('Titular <no>'), cause('Banco')]);
      expect([template, message.subject]).toEqual(['PAYOUT_METHOD_REJECTED', title]);
      expect(message.html).toContain(`<li>Titular &lt;no&gt; ${l}</li><li>Banco ${l}</li>`);
      expect(message.text).toContain(`- Titular <no> ${l}\n- Banco ${l}`);
    }
  });

  it('the account and the reason stay out of the subject and the preview', async () => {
    const { message } = await review('es', false, [cause('El titular')]);
    expect(message.subject + message.notice.preheader).not.toMatch(/6789|titular/);
  });

  it('adds no second bell notice to the one of the review', async () => {
    const notify = jest.fn();
    const svc: NotificationsService = Object.assign(Object.create(NotificationsService.prototype), { notify });
    for (const x of ['PAYOUT_METHOD_VERIFIED', 'PAYOUT_METHOD_REJECTED']) await svc.fromEmail('u1', x, 'k', { title: 'x' });
    expect(notify).not.toHaveBeenCalled();
  });

  it('says nothing about a method that no longer exists', async () => {
    expect(await review('es', true, [], null)).toBeUndefined();
  });
});

describe('queue of payout methods', () => {
  const setup = (rows: any[], audit: () => any[] = () => [], total = rows.length) => {
    const calls: { sql: string; params: any[] }[] = [];
    const db = {
      many: jest.fn(async (sql: string, params: any[] = []) => {
        calls.push({ sql, params });
        if (sql.includes('audit_events')) return audit();
        if (sql.includes('as total')) return [{ total }];
        return sql.includes('group by 1') ? [{ status: 'PENDING', n: 2 }, { status: 'FAILED', n: 1 }] : rows;
      }),
    };
    const svc: AdminService = Object.assign(Object.create(AdminService.prototype), { db, settings: { get: async () => ({ sellerStats: { adminListRows: 10 } }) }, payoutLog: { log() {}, warn() {} } });
    return { svc, calls, list: () => calls.find((c) => c.sql.includes('limit $3'))!.params };
  };

  it('opens with the pending ones and counts each status', async () => {
    const { svc, calls, list } = setup([{ id: 'p1', verificationStatus: 'PENDING', verifiedAt: null }]);
    const r = await svc.payoutAccountsQueue({});
    expect(r).toMatchObject({ status: 'pending', counts: { pending: 2, verified: 0, rejected: 1 }, items: [{ id: 'p1', reviewedAt: null, reason: null }] });
    expect(list()).toEqual(['PENDING', null, 10, 0]);
    expect(calls.some((c) => c.sql.includes('audit_events'))).toBe(false);
  });

  it('never selects the encrypted account', async () => {
    const { svc, calls } = setup([]);
    await svc.payoutAccountsQueue({ status: 'all' });
    for (const c of calls) expect(c.sql).not.toMatch(/ciphertext|external_destination_id/);
  });

  it('shows who rejected it and why, and still lists it when the audit trail cannot be read', async () => {
    const rows = [{ id: 'r1', verificationStatus: 'FAILED', verifiedAt: null }];
    const ok = await setup(rows, () => [{ entity_id: 'r1', occurred_at: 'D', reason: 'El titular no coincide', reasons: [{ es: 'x' }], reviewer: 'Ana' }]).svc.payoutAccountsQueue({ status: 'rejected' });
    expect(ok.items[0]).toMatchObject({ reviewedAt: 'D', reviewer: 'Ana', reason: 'El titular no coincide', reasons: [{ es: 'x' }] });
    const down = await setup(rows, () => { throw new Error('denied'); }).svc.payoutAccountsQueue({ status: 'rejected' });
    expect(down.items[0]).toMatchObject({ id: 'r1', reviewer: null, reason: null });
  });

  it('takes the search literally and ignores an unknown tab', async () => {
    const { svc, list } = setup([]);
    expect((await svc.payoutAccountsQueue({ status: 'constructor', q: ' 50%_a ' })).status).toBe('pending');
    expect(list()).toEqual(['PENDING', '%50\\%\\_a%', 10, 0]);
  });

  it('serves one page, and the last one when the page asked for no longer exists', async () => {
    const page = async (asked: string | undefined, total: number) => {
      const { svc, list } = setup([], undefined, total);
      const { page, pageSize, total: n } = await svc.payoutAccountsQueue({ page: asked });
      return [page, pageSize, n, ...list().slice(2)];
    };
    expect(await page('2', 23)).toEqual([2, 10, 23, 10, 10]);
    expect(await page('3', 20)).toEqual([2, 10, 20, 10, 10]);
    expect(await page('x', 23)).toEqual([1, 10, 23, 10, 0]);
    expect(await page('4', 0)).toEqual([1, 10, 0, 10, 0]);
  });

  it('is for administrators only', () => {
    const roles = Reflect.getMetadataKeys(AdminController.prototype.payoutAccountsQueue).map((k) => Reflect.getMetadata(k, AdminController.prototype.payoutAccountsQueue));
    expect(roles).toContainEqual(['ADMIN']);
  });
});

describe('returns list for staff', () => {
  it('takes the rows per page of the admin lists; stores and buyers keep 20', async () => {
    const ask = async (scope: any) => {
      const sqls: string[] = [];
      const svc: ReturnsService = Object.assign(Object.create(ReturnsService.prototype), {
        db: { many: async (sql: string) => (sqls.push(sql), []), one: async () => ({}) }, settings: { get: async () => ({ sellerStats: { adminListRows: 15 } }) },
      });
      const r = await svc.list({ id: 'u' } as any, scope, { page: 3 });
      return [r.pageSize, sqls[0].match(/limit \d+ offset \d+/)![0]];
    };
    expect(await ask({ as: 'staff' })).toEqual([15, 'limit 15 offset 30']);
    expect(await ask({ as: 'customer' })).toEqual([20, 'limit 20 offset 40']);
    expect(await ask({ as: 'seller', sellerId: 's' })).toEqual([20, 'limit 20 offset 40']);
  });
});

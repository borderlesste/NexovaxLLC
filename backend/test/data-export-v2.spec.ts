import { AccountExportService, hideOtherEmails, scrubRow } from '../src/account/account-export.service';
import { normalizePhone } from '../src/common/geo';

describe('data export v2 (review of 2026-12-06)', () => {
  it('drops bookkeeping columns that say nothing about the person', () => {
    expect(scrubRow({ public_number: 1, version: 3, correlation_id: 'c', creation_idempotency_key: 'k', source_calculation_run_id: 'r', checkout_session_id: 's', items: [{ quantity: 1, source_checkout_item_id: 'x' }] }))
      .toEqual({ public_number: 1, items: [{ quantity: 1 }] });
  });

  it('hides other people’s e-mails in free text, keeps the account’s own', () => {
    expect(hideOtherEmails('qa-1@resend.dev pidió eliminar su cuenta; escribe a Me@Mail.com', 'me@mail.com'))
      .toBe('[correo oculto] pidió eliminar su cuenta; escribe a Me@Mail.com');
  });

  it('staff notices stay out, store notices go to their own section, chats include both sides', async () => {
    const sqls: string[] = [];
    const db = {
      many: jest.fn(async (sql: string) => {
        sqls.push(sql);
        if (sql.includes('public.users u')) return [{ row: { id: 'u1', email: 'me@mail.com' } }];
        if (sql.includes('public.notifications n')) return [{ row: { title: 'Aviso', body: 'otro@x.com compró' } }];
        return [];
      }),
      exec: jest.fn(async () => 1),
    };
    const out: any = await new AccountExportService(db as any).export('u1');
    const personal = sqls.find((s) => s.includes('public.notifications n') && s.includes('!~'))!;
    expect(personal).toContain("!~ '^/admin(/|\\?|$)'");
    expect(personal).toContain("!~ '^/vendedor(/|\\?|$)'");
    expect(sqls.find((s) => s.includes('public.notifications n') && !s.includes('!~'))).toContain("~ '^/vendedor(/|\\?|$)'");
    expect(sqls.find((s) => s.includes('public.conversations c'))).toContain("then 'YOU'");
    expect(out.notifications).toEqual([{ title: 'Aviso', body: '[correo oculto] compró' }]);
    expect(out.storeNotifications[0].body).toBe('[correo oculto] compró');
    expect(out.version).toBe(2);
    expect(out).toHaveProperty('stores');
    expect(out).toHaveProperty('paymentMethods');
    expect(out).not.toHaveProperty('messages');
    // Ratings live in nx_support_ticket_ratings (the API role can't read the older support_ticket_ratings).
    expect(sqls.find((s) => s.includes('public.support_tickets t'))).toContain('public.nx_support_ticket_ratings');
    // Policies: what was accepted and when, no internal ids.
    const policies = sqls.find((s) => s.includes('public.policy_acceptances'))!;
    expect(policies).not.toContain('to_jsonb(a)');
    // Preferences: one row per category with the effective choice, also when never changed.
    expect(sqls.find((s) => s.includes('public.notification_preferences'))).toContain('from public.notification_categories c');
    // Phones saved before E.164 come out in E.164.
    expect(sqls.find((s) => s.includes('public.order_address_snapshots'))).toContain("regexp_replace(a.phone, '\\D', '', 'g')");
  });
});

describe('phones in E.164', () => {
  const geo = (phonePrefix: string | null) => ({ phonePrefix } as any);
  it('adds the country code and keeps only digits', () => {
    expect(normalizePhone(geo('1'), '809-121-3344')).toBe('+18091213344');
    expect(normalizePhone(geo('1'), '1 (809) 121 3344')).toBe('+18091213344');
    expect(normalizePhone(geo('1'), '+1 8091213344')).toBe('+18091213344');
    expect(normalizePhone(geo('55'), '0055 11 94056 0627')).toBe('+5511940560627');
    expect(normalizePhone(geo('55'), '11 94056-0627')).toBe('+5511940560627');
    expect(normalizePhone(geo(null), '123 456')).toBe('123 456');
    expect(normalizePhone(geo('1'), '  ')).toBeNull();
  });
});

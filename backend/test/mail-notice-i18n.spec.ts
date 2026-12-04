import { MailService } from '../src/mail/mail.service';

describe('bell notice mirrored from a seller e-mail', () => {
  it('keeps the four languages of the e-mail title and preheader', async () => {
    const calls: any[] = [];
    const db = {
      one: async (sql: string) =>
        /from public.sellers s join public.users/.test(sql)
          ? { email: 's@x.test', locale: 'fr', name: 'Ana', store: 'Tienda', owner_user_id: 'u1' }
          : null,
      many: async () => [],
      exec: async () => undefined,
    };
    const notifications = { fromEmail: async (...a: any[]) => calls.push(a), enabled: async () => false };
    const mail = new MailService(db as any, notifications as any);
    await mail.sellerApplicationReceived('s1');
    const notice = calls[0][3];
    expect(notice.title).toBe('Votre boutique est en ligne !');
    expect(notice.localized.es.title).toBe('¡Tu tienda está activa!');
    expect(notice.localized.en.title).toBe('Your store is live!');
    expect(notice.localized.ht.title).toBe('Boutik ou an liy!');
    expect(notice.localized.en.body).toBe('You can start publishing your products.');
  });
});

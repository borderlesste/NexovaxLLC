import { NotificationsService } from '../src/notifications/notifications.service';

/** In-memory stand-in for the two queries notify()/list() run. */
function fakeDb(userLocale: string) {
  const rows: any[] = [];
  return {
    rows,
    one: async (sql: string, p: any[]) => {
      if (/select locale from public.users/.test(sql)) return { locale: userLocale };
      if (/select enabled from public.notification_preferences/.test(sql)) return null;
      if (/count\(\*\)/.test(sql)) return { n: rows.length };
      if (/update public.notifications/.test(sql)) return null;
      return null;
    },
    exec: async (sql: string, p: any[]) => {
      if (/insert into public.notifications/.test(sql)) {
        const payload = JSON.parse(p[8]);
        rows.push({ id: String(rows.length + 1), category: p[1], eventType: p[2], title: p[6], body: p[7], url: payload.url ?? null, i18n: payload.i18n ?? null, status: 'VISIBLE' });
      }
    },
    many: async () => rows.slice(),
  };
}

describe('seller notifications follow the selected language', () => {
  const localized = {
    es: { title: 'Pedido entregado', body: 'Los fondos pasan a tu balance.' },
    en: { title: 'Order delivered', body: 'Funds move to your balance.' },
    fr: { title: 'Commande livrée', body: 'Les fonds passent sur votre solde.' },
    ht: { title: 'Kòmand livre', body: 'Lajan an pase sou balans ou.' },
    pt: { title: 'Pedido entregue', body: 'Os valores passam para o seu saldo.' },
  };

  it('is written in the account language and re-read in the language used now', async () => {
    const db = fakeDb('en');
    const svc = new NotificationsService(db as any, {} as any);
    await svc.notify('u1', { category: 'ORDERS', eventType: 'SELLER_ORDER_DELIVERED', title: localized.es.title, body: localized.es.body, localized });
    expect(db.rows[0].title).toBe('Order delivered');
    for (const l of ['es', 'en', 'fr', 'ht', 'pt'] as const) {
      const r = await svc.list('u1', { locale: l });
      expect(r.items[0]).toMatchObject({ title: localized[l].title, body: localized[l].body });
      expect((r.items[0] as any).i18n).toBeUndefined();
    }
  });

  it('fills missing languages (ht → fr → en → es)', async () => {
    const db = fakeDb('ht');
    const svc = new NotificationsService(db as any, {} as any);
    await svc.notify('u1', { category: 'STORE', eventType: 'X', title: 'Hola', localized: { fr: { title: 'Bonjour' } } as any });
    expect(db.rows[0].title).toBe('Bonjour');
    expect((await svc.list('u1', { locale: 'en' })).items[0].title).toBe('Hola');
  });

  it('chat notices carry every language', async () => {
    const db = fakeDb('es');
    const svc = new NotificationsService(db as any, {} as any);
    await svc.message('u1', 'c1', { es: 'Nuevo mensaje de Ana', en: 'New message from Ana', fr: 'Nouveau message de Ana', ht: 'Nouvo mesaj nan men Ana' }, 'hola', '/vendedor/mensajes');
    expect(db.rows[0].title).toBe('Nuevo mensaje de Ana');
    expect((await svc.list('u1', { locale: 'fr' })).items[0].title).toBe('Nouveau message de Ana');
  });

  it('older notices without translations stay as written', async () => {
    const db = fakeDb('es');
    const svc = new NotificationsService(db as any, {} as any);
    await svc.notify('u1', { category: 'ORDERS', eventType: 'X', title: 'Solo español' });
    expect((await svc.list('u1', { locale: 'en' })).items[0].title).toBe('Solo español');
  });
});

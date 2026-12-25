import { MailService } from '../src/mail/mail.service';

const bt = {
  reference: 'PAY-1', bank: 'Banco', accountName: 'Tienda', accountNumber: '1234', instructions: 'Transfiere el monto exacto.',
  instructionsEn: 'Transfer the exact amount.', instructionsFr: 'Virez le montant exact.', instructionsHt: null, instructionsPt: 'Transfira o valor exato.',
};

async function mailIn(locale: string, what: 'pending' | 'expired' = 'pending', payment: object | null = { customer_id: 'u1', amount: '10.00', currency_code: 'USD', hours: 24, public_number: 7 }) {
  const sent: any[] = [];
  const db = {
    one: async (sql: string) =>
      /from public.payments /.test(sql) ? payment
        : /from public.users/.test(sql) ? { email: 'c@x.test', locale, name: 'Ana' } : null,
    many: async () => [],
    exec: async () => undefined,
  };
  const mail = new MailService(db as any, { fromEmail: async () => undefined, enabled: async () => true } as any);
  mail.send = (async (i: any) => { sent.push(i); return 'SENT'; }) as any;
  await (what === 'pending' ? mail.transferInstructions('p1', bt) : mail.transferExpired('p1'));
  return sent[0]?.message as { html: string; text: string; subject: string };
}

describe('bank transfer instructions in the language of the buyer', () => {
  it.each([
    ['es', bt.instructions], ['en', bt.instructionsEn], ['fr', bt.instructionsFr], ['pt', bt.instructionsPt],
    ['ht', bt.instructions], // left empty in the panel: Spanish
  ])('%s', async (locale, expected) => {
    const m = await mailIn(locale);
    expect(m.html).toContain(expected);
    expect(m.text).toContain(expected);
  });

  it.each([['es', '24 h'], ['en', '24 h'], ['fr', '24 h'], ['pt', '24 h'], ['ht', '24 è']])('says how long the products are kept (%s)', async (locale, hours) => {
    const m = await mailIn(locale);
    expect(m.html).toContain(hours);
    expect(m.text).toContain(hours);
  });
});

describe('the time for the transfer is over', () => {
  it('says it with the reference, each language its own text', async () => {
    const all = await Promise.all(['es', 'en', 'fr', 'ht', 'pt'].map((l) => mailIn(l, 'expired')));
    for (const m of all) expect(m.text).toMatch(/PAY-7/);
    expect(new Set(all.map((m) => m.text)).size).toBe(5);
  });
  it('is not sent when the payment was confirmed at the last moment', async () => {
    await expect(mailIn('es', 'expired', null)).resolves.toBeUndefined();
  });
});

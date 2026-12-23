import { MailService } from '../src/mail/mail.service';

const bt = {
  reference: 'PAY-1', bank: 'Banco', accountName: 'Tienda', accountNumber: '1234', instructions: 'Transfiere el monto exacto.',
  instructionsEn: 'Transfer the exact amount.', instructionsFr: 'Virez le montant exact.', instructionsHt: null, instructionsPt: 'Transfira o valor exato.',
};

async function mailIn(locale: string) {
  const sent: any[] = [];
  const db = {
    one: async (sql: string) =>
      /from public.payments p/.test(sql) ? { customer_id: 'u1', amount: '10.00', currency_code: 'USD' }
        : /from public.users/.test(sql) ? { email: 'c@x.test', locale, name: 'Ana' } : null,
    many: async () => [],
    exec: async () => undefined,
  };
  const mail = new MailService(db as any, { fromEmail: async () => undefined, enabled: async () => true } as any);
  mail.send = (async (i: any) => { sent.push(i); return 'SENT'; }) as any;
  await mail.transferInstructions('p1', bt);
  return sent[0].message as { html: string; text: string };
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
});

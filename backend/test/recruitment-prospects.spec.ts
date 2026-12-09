import { addDays, normalizeProspect, normalizeProspectPhone, prospectStage } from '../src/admin/recruitment-prospects';
import { normalizeRecruitmentKit } from '../src/admin/recruitment-kit';

describe('recruitment prospects', () => {
  it('moves forward with the linked store and keeps the manual stage before', () => {
    const base = { status: 'INTERESTED' as const, linked: false, products: 0, payout: false, sold: false };
    expect(prospectStage(base, 3)).toBe('INTERESTED');
    expect(prospectStage({ ...base, linked: true }, 3)).toBe('STORE_OPENED');
    expect(prospectStage({ ...base, linked: true, products: 3 }, 3)).toBe('PRODUCTS');
    expect(prospectStage({ ...base, linked: true, products: 1, payout: true }, 3)).toBe('PAYOUT');
    expect(prospectStage({ ...base, status: 'NOT_INTERESTED', linked: true, sold: true }, 3)).toBe('FIRST_SALE');
  });

  it('cleans the input and refuses bad phones, e-mails and stages', () => {
    expect(normalizeProspectPhone('+1 (809) 555-1234')).toBe('+18095551234');
    expect(normalizeProspectPhone('0050938123456')).toBe('+50938123456');
    expect(normalizeProspectPhone('')).toBeNull();
    expect(() => normalizeProspectPhone('809 555 1234')).toThrow('Escribe el teléfono con el código del país, por ejemplo +1 809 555 1234.');
    const p = normalizeProspect({ name: '  Ana ', email: 'Ana@Mail.com ', locale: 'ht', channelId: 'WhatsApp', status: 'REPLIED', nextStepAt: '2026-12-12' });
    expect(p).toMatchObject({ name: 'Ana', email: 'ana@mail.com', locale: 'ht', channelId: 'whatsapp', status: 'REPLIED', nextStepAt: '2026-12-12' });
    expect(() => normalizeProspect({ name: '' })).toThrow('Escribe el nombre del prospecto.');
    expect(() => normalizeProspect({ name: 'A', email: 'nope' })).toThrow('El correo del prospecto no es válido.');
    expect(() => normalizeProspect({ name: 'A', status: 'FIRST_SALE' })).toThrow('Estado no válido.');
    expect(normalizeProspect({ notes: 'x' }, true).name).toBeUndefined();
  });

  it('dates plan steps from the start day', () => {
    expect(addDays('2026-12-10', 0)).toBe('2026-12-10');
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
  });

  it('ships a 30-day plan whose steps point to existing channels and templates', () => {
    const k = normalizeRecruitmentKit(undefined);
    expect(k.plan.length).toBeGreaterThan(20);
    expect(k.plan[k.plan.length - 1].day).toBe(30);
    expect(k.plan.filter((p) => p.templateId).length).toBeGreaterThan(10);
    expect(k.followUpTemplateId).toBe('seguimiento');
    expect(() => normalizeRecruitmentKit({ channels: [], templates: [], plan: [{ day: 1, title: '' }] }, true)).toThrow('Cada paso del plan necesita un título.');
  });
});

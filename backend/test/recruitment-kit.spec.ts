import { channelLink, DEFAULT_RECRUITMENT_KIT, normalizeAcquisition, normalizeRecruitmentKit, RECRUITMENT_LANGS } from '../src/admin/recruitment-kit';

const NOW = new Date('2026-12-09T12:00:00Z');

describe('recruitment kit', () => {
  it('ships a usable default kit with every template in the five languages and no fixed figures', () => {
    const k = normalizeRecruitmentKit(undefined);
    expect(k.channels.length).toBeGreaterThan(5);
    expect(k.templates.length).toBe(DEFAULT_RECRUITMENT_KIT.templates.length);
    for (const t of k.templates) {
      for (const l of RECRUITMENT_LANGS) expect(t.texts[l].length).toBeGreaterThan(20);
      // Commission, payout minimum and hold days always come from placeholders, never typed numbers.
      for (const l of RECRUITMENT_LANGS) expect(t.texts[l]).not.toMatch(/\d+\s?%|\b25\b|USD/);
    }
  });

  it('cleans slugs, drops unknown channel ids and clamps numbers', () => {
    const k = normalizeRecruitmentKit({
      landingPath: 'https://evil.example/x', campaign: 'Navidad 2026!', attributionDays: 999, activeMinProducts: 0,
      channels: [{ id: 'WA', name: ' WhatsApp ', source: 'WhatsApp', medium: '' }],
      templates: [{ title: 'Hola', channelIds: ['wa', 'nope'], texts: { es: 'Hola {enlace}' } }],
    });
    expect(k.landingPath).toBe('/vende-en-nexovax');
    expect(k.campaign).toBe('navidad-2026');
    expect(k.attributionDays).toBe(180);
    expect(k.activeMinProducts).toBe(1);
    expect(k.channels).toEqual([{ id: 'wa', name: 'WhatsApp', source: 'whatsapp', medium: 'social', active: true }]);
    expect(k.templates[0].channelIds).toEqual(['wa']);
    expect(k.templates[0].texts.en).toBe('');
  });

  it('refuses, when saving, channels without source, duplicates and templates without Spanish text', () => {
    expect(() => normalizeRecruitmentKit({ channels: [{ name: 'X', source: '' }], templates: [] }, true)).toThrow('Cada canal necesita un nombre y una fuente (utm_source).');
    expect(() => normalizeRecruitmentKit({ channels: [{ name: 'A', source: 'fb', medium: 'social' }, { name: 'B', source: 'fb', medium: 'social' }], templates: [] }, true))
      .toThrow('Hay dos canales con la misma fuente y el mismo medio.');
    expect(() => normalizeRecruitmentKit({ channels: [], templates: [{ title: 'T', texts: { en: 'Hi' } }] }, true)).toThrow('Cada plantilla necesita un título y el texto en español.');
  });

  it('builds channel links with the campaign', () => {
    expect(channelLink('https://nexovax.com/', { landingPath: '/vende-en-nexovax', campaign: 'vendedores30' }, { source: 'whatsapp', medium: 'social' }))
      .toBe('https://nexovax.com/vende-en-nexovax?utm_source=whatsapp&utm_medium=social&utm_campaign=vendedores30');
  });
});

describe('store acquisition', () => {
  it('keeps clean campaign labels within the attribution window', () => {
    const a = normalizeAcquisition({ source: 'WhatsApp', medium: 'social', campaign: 'vendedores30', landingPath: '/vende-en-nexovax', firstSeenAt: '2026-12-01T00:00:00Z' }, 60, NOW);
    expect(a).toMatchObject({ source: 'whatsapp', medium: 'social', campaign: 'vendedores30', landingPath: '/vende-en-nexovax' });
  });

  it('drops missing, stale, future or malformed data', () => {
    expect(normalizeAcquisition(null, 60, NOW)).toBeNull();
    expect(normalizeAcquisition({ medium: 'social' }, 60, NOW)).toBeNull();
    expect(normalizeAcquisition({ source: 'fb', firstSeenAt: '2026-01-01T00:00:00Z' }, 60, NOW)).toBeNull();
    expect(normalizeAcquisition({ source: 'fb', firstSeenAt: '2027-01-01T00:00:00Z' }, 60, NOW)).toBeNull();
    expect(normalizeAcquisition({ source: 'fb', landingPath: '//evil.example' }, 60, NOW)?.landingPath).toBeNull();
  });
});

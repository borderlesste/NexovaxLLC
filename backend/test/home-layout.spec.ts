import { defaultHomeLayout, HOME_SECTION_KEYS, normalizeHomeLayout } from '../src/catalog/home-layout';

describe('home layout', () => {
  it('starts with every section but the category tiles enabled, in the default order', () => {
    const l = defaultHomeLayout();
    expect(l.sections.map((s) => s.key)).toEqual([...HOME_SECTION_KEYS]);
    expect(l.sections.filter((s) => !s.enabled).map((s) => s.key)).toEqual(['categories']);
    expect(l.sections[0].key).toBe('search');
    expect(l.avoidRepeats).toBe(true);
    expect(l.sections.find((s) => s.key === 'best_sellers')?.days).toBe(30);
  });

  it('keeps the saved order and appends sections added later', () => {
    const l = normalizeHomeLayout({ avoidRepeats: false, sections: [{ key: 'deals', enabled: false, limit: 8 }, { key: 'categories', enabled: true }] });
    // Saved before 'search' existed: the search box takes the categories' place and the tiles turn off.
    expect(l.sections.slice(0, 3).map((s) => s.key)).toEqual(['deals', 'search', 'categories']);
    expect(l.sections[0]).toMatchObject({ enabled: false, limit: 8 });
    expect(l.sections[1].enabled).toBe(true);
    expect(l.sections[2].enabled).toBe(false);
    expect(l.sections).toHaveLength(HOME_SECTION_KEYS.length);
    expect(l.avoidRepeats).toBe(false);
  });

  it('drops unknown and duplicate sections and clamps values', () => {
    const l = normalizeHomeLayout({
      sections: [
        { key: 'nope', enabled: true },
        { key: 'best_sellers', limit: 999, days: -5, title: 'x'.repeat(200) },
        { key: 'best_sellers', limit: 4 },
        { key: 'price_ranges', thresholds: [50, 'a', 10, 10, -1] },
        { key: 'flash_deals', maxHours: 9999, minDiscount: 200 },
        { key: 'top_stores', minRating: 9 },
      ],
    });
    const by = Object.fromEntries(l.sections.map((s) => [s.key, s]));
    expect(by.nope).toBeUndefined();
    expect(l.sections.filter((s) => s.key === 'best_sellers')).toHaveLength(1);
    expect(by.best_sellers).toMatchObject({ limit: 24, days: 0 });
    expect(by.best_sellers.title).toHaveLength(80);
    expect(by.price_ranges.thresholds).toEqual([10, 50]);
    expect(by.flash_deals).toMatchObject({ maxHours: 336, minDiscount: 95, maxPerSeller: 10 });
    expect(by.top_stores.minRating).toBe(5);
  });

  it('keeps the admin choice once the layout was saved with the search section', () => {
    const l = normalizeHomeLayout({ sections: [{ key: 'categories', enabled: true }, { key: 'search', enabled: false }] });
    expect(l.sections.slice(0, 2)).toMatchObject([{ key: 'categories', enabled: true }, { key: 'search', enabled: false }]);
  });

  it('falls back to defaults for garbage', () => {
    expect(normalizeHomeLayout(null)).toEqual(defaultHomeLayout());
    expect(normalizeHomeLayout('x')).toEqual(defaultHomeLayout());
  });
});

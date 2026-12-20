import { pickWeighted } from '../src/analytics/reco-pick';
import { invalidRecommendations, normalizeRecommendations, RECO_DEFAULTS } from '../src/settings/settings.service';

/** Deterministic random numbers for repeatable draws. */
function seeded(seed: number) {
  let x = seed;
  return () => ((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648);
}

describe('recommendation strip rotation', () => {
  const pool = Array.from({ length: 16 }, (_, i) => ({ id: `p${i}`, score: 16 - i }));

  it('returns the pool unchanged when it is not larger than the strip', () => {
    expect(pickWeighted(pool.slice(0, 3), 4, (p) => p.score)).toEqual(pool.slice(0, 3));
  });

  it('picks the requested number of distinct products, best first', () => {
    const r = pickWeighted(pool, 4, (p) => p.score, seeded(7));
    expect(r).toHaveLength(4);
    expect(new Set(r.map((p) => p.id)).size).toBe(4);
    const idx = r.map((p) => pool.indexOf(p));
    expect([...idx].sort((a, b) => a - b)).toEqual(idx);
  });

  it('changes between visits instead of always showing the same top four', () => {
    const rnd = seeded(42);
    const seen = new Set<string>();
    const strips = new Set<string>();
    for (let i = 0; i < 50; i++) {
      const r = pickWeighted(pool, 4, (p) => p.score, rnd);
      r.forEach((p) => seen.add(p.id));
      strips.add(r.map((p) => p.id).join(','));
    }
    expect(strips.size).toBeGreaterThan(10);
    expect(seen.size).toBeGreaterThan(8);
  });

  it('favors higher scores', () => {
    const rnd = seeded(3);
    const count = new Map<string, number>();
    for (let i = 0; i < 2000; i++) for (const p of pickWeighted(pool, 4, (q) => q.score, rnd)) count.set(p.id, (count.get(p.id) ?? 0) + 1);
    expect(count.get('p0')!).toBeGreaterThan(count.get('p15') ?? 0);
  });

  it('only uses products with no weight when nothing else is left', () => {
    const mixed = [{ id: 'a', score: 0 }, { id: 'b', score: 1 }, { id: 'c', score: 0 }, { id: 'd', score: 2 }];
    for (let i = 0; i < 20; i++) expect(pickWeighted(mixed, 2, (p) => p.score).map((p) => p.id).sort()).toEqual(['b', 'd']);
  });
});

describe('recommendation settings', () => {
  it('falls back to the defaults and clamps saved values', () => {
    expect(normalizeRecommendations(undefined)).toEqual(RECO_DEFAULTS);
    expect(normalizeRecommendations({ poolSize: 500, categoryWeight: 2.345, minCoViewers: 0, seenDays: 'x', seenPenalty: 40 }))
      .toEqual({ poolSize: 48, categoryWeight: 2.3, minCoViewers: 1, seenDays: RECO_DEFAULTS.seenDays, seenPenalty: 40 });
  });

  it('explains values out of range to the admin', () => {
    expect(invalidRecommendations({ poolSize: 16, categoryWeight: 1.5 })).toBeNull();
    expect(invalidRecommendations({ poolSize: 2 })).toContain('entre 4 y 48');
    expect(invalidRecommendations({ minCoViewers: 1.5 })).toContain('entero');
    expect(invalidRecommendations({ seenPenalty: '' })).toContain('Rebaja de lo ya visto');
  });
});

// Vendedor → Estadísticas → Sugerencias: every button must lead to a page that exists.
import { existsSync, readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { statsActionHref, type StatsAction } from '../../frontend/src/lib/stats-actions';

const PANEL = join(__dirname, '../../frontend/src/app/vendedor/(panel)');
const ID = '3f0c1d2e-0000-4000-8000-000000000001';

/** Whether the app router has a page for that path, trying a [param] folder where no fixed one matches. */
function hasPage(href: string): boolean {
  let dir = PANEL;
  for (const part of href.split('?')[0].replace(/^\/vendedor\//, '').split('/')) {
    const next = existsSync(join(dir, part)) ? part : readdirSync(dir).find((d) => /^\[[^.]+\]$/.test(d));
    if (!next) return false;
    dir = join(dir, next);
  }
  return existsSync(join(dir, 'page.tsx'));
}

describe('buttons of the seller suggestions', () => {
  // The API decides which buttons a suggestion shows: take them from its code, so a new one is covered too.
  const source = readFileSync(join(__dirname, '../src/analytics/analytics.service.ts'), 'utf8');
  const suggest = source.slice(source.indexOf('function suggest('));
  const used = [...new Set([...suggest.matchAll(/actions: ([^}]+)\}/g)].flatMap((m) => m[1].match(/[A-Z]+/g) ?? []))];
  const links = used.filter((a) => a !== 'OFFER') as StatsAction[]; // OFFER opens a window on the same page

  it('recognises a page that is missing', () => {
    expect(hasPage(`/vendedor/productos/${ID}`)).toBe(false);
  });

  it('every action the API sends opens an existing page', () => {
    expect(links.sort()).toEqual(['COUPON', 'EDIT', 'PRICE', 'STOCK']);
    for (const a of links) expect([a, hasPage(statsActionHref(a, ID))]).toEqual([a, true]);
  });

  it('price and listing open the editor of that product with their own goal', () => {
    expect(statsActionHref('PRICE', ID)).toBe(`/vendedor/productos/${ID}/editar?ir=precio`);
    expect(statsActionHref('EDIT', ID)).toBe(`/vendedor/productos/${ID}/editar?ir=publicacion`);
  });

  it('coupon and stock keep the product the seller was looking at', () => {
    for (const a of ['COUPON', 'STOCK'] as const) expect(new URL(statsActionHref(a, ID), 'http://x').searchParams.get('producto')).toBe(ID);
  });
});

// Static render with forced query data; this is not a browser or HTTP test.
const React = require('../../frontend/node_modules/react');
const { renderToStaticMarkup } = require('../../frontend/node_modules/react-dom/server');
const doubles = require('./accounting-close-ui.fixture.cjs');
const Page = require('../../frontend/src/app/admin/(panel)/finanzas/cierre/page').default;
const unavailable = 'Comparación con el cierre no disponible';
const changed = 'Las cifras actuales difieren';
const base = { month: '2026-01', status: 'CLOSED', closedAt: '2026-02-01', checks: { ended: true, earlierOpen: [], draftBatches: 0, canClose: false }, currencies: [], rows: [], differences: [] };
function render(patch = {}) { doubles.reset({ ...base, ...patch }); return renderToStaticMarkup(React.createElement(Page)); }
test('legacy payload warns rather than trusting unversioned differences', () => { const html = render({ differences: [{ code: 'BANK' }] }); expect(html).toContain(unavailable); expect(html).not.toContain(changed); });
test('unavailable comparison warns', () => { const html = render({ comparisonAvailable: false }); expect(html).toContain(unavailable); expect(html).not.toContain(changed); });
test('available comparison shows actual differences', () => { const html = render({ comparisonAvailable: true, differences: [{ code: 'BANK' }] }); expect(html).not.toContain(unavailable); expect(html).toContain(changed); });
test('available comparison without differences shows neither warning', () => { const html = render({ comparisonAvailable: true }); expect(html).not.toContain(unavailable); expect(html).not.toContain(changed); });
test('open period does not claim unavailable close comparison', () => { const html = render({ status: 'OPEN', comparisonAvailable: false }); expect(html).not.toContain(unavailable); });
test('query function opts into comparison contract without making a request on render', async () => { render(); const q = doubles.getQueries().find((x) => x.queryKey[0] === 'admin-trial-balance'); expect(q.enabled).toBe(false); expect(doubles.getRequests()).toEqual([]); await q.queryFn(); expect(doubles.getRequests()).toEqual(['/admin/accounting/periods/null?comparisonContract=1']); });

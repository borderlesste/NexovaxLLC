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
const order = (number, patch) => ({ id: number, number, placedAt: '2026-11-20', currency: 'USD', test: false, collected: '8.72', cancelled: '0.00', kept: '8.72', ...patch });
const month = { currencies: [{ currency: 'USD', balanced: true, debits: '1265.30', credits: '1265.30', closingDebit: '1.00', closingCredit: '1.00', result: '26.11' }], sales: { currencies: [{ currency: 'USD', kept: '8.72', keptOrders: 1, cancelled: '421.01', cancelledOrders: 3, cancelledTest: '414.52', testKept: '0.00' }], orderCount: 2, orders: [order('NX-1'), order('NX-2', { test: true, collected: '414.52', cancelled: '414.52', kept: '0.00' })] } };
test('separates cancelled money from sales and lists the orders', () => { const html = render(month); for (const x of ['Ventas no canceladas', 'Cancelado y reembolsado', '421.01', 'NX-1', 'NX-2', 'Prueba']) expect(html).toContain(x); expect(html).not.toContain('Pedidos de prueba sin cancelar'); });
test('ledger totals stay out of the summary when there are no ledger rows', () => { expect(render(month)).not.toContain('1265.30'); });
test('an API without sales still renders', () => { expect(render({ sales: undefined })).not.toContain('Ventas no canceladas'); });

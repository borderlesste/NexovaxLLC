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
const reserve = { code: 'SELLER_RESERVE', class: 'LIABILITY', currency: 'USD', opening: '0.00', debits: '236.16', credits: '354.24', closing: '-118.08', batches: 5 };
const total = { currency: 'USD', balanced: true, debits: '1265.30', credits: '1265.30', closingDebit: '1.00', closingCredit: '1.00', result: '26.11' };
const withdrawal = { id: 'p1', number: 'PO-1', seller: 'Tienda', currency: 'USD', amount: '118.08', reservedAt: 'A', cancelledAt: 'B', sameMonth: true };
const netted = { source: 'SNAPSHOT', rows: [{ ...reserve, netDebits: '0.00', netCredits: '118.08', netBatches: 1 }], currencies: [{ ...total, netDebits: '792.98', netCredits: '792.98' }], cancelledPayouts: { count: 1, items: [withdrawal] } };
test('withdrawals cancelled in the month are left out of the table and listed apart', () => { const html = render(netted); for (const x of ['792.98', 'En la tabla', 'PO-1', 'No suma', 'El libro mayor conserva todos los asientos']) expect(html).toContain(x); for (const x of ['1265.30', '354.24', '236.16', 'Suma la devolución']) expect(html).not.toContain(x); });
test('a withdrawal requested in an earlier month says that its return counts', () => { const html = render({ source: 'SNAPSHOT', rows: [{ ...reserve, netDebits: '236.16', netCredits: '354.24' }], currencies: [{ ...total, netDebits: '1265.30', netCredits: '1265.30' }], cancelledPayouts: { count: 1, items: [{ ...withdrawal, sameMonth: false }] } }); for (const x of ['1265.30', '354.24', 'Suma la devolución', 'Si se pidió en un mes anterior']) expect(html).toContain(x); expect(html).not.toContain('El libro mayor conserva'); });
test('an API without cancelled withdrawals keeps the full totals', () => { const html = render({ status: 'OPEN', rows: [reserve], currencies: [total] }); for (const x of ['1265.30', '354.24']) expect(html).toContain(x); expect(html).not.toContain('En la tabla'); });
test('a closed month without a valid copy shows no figures, only the warning', () => { const html = render({ source: 'MISSING' }); expect(html).toContain('No hay una copia válida del balance de este cierre'); expect(html).not.toContain('Cuadra'); });

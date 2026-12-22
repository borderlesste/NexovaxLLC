// Isolated render of a mounted Git baseline; no HTTP, browser, or real identity.
const React = require('../../frontend/node_modules/react');
const { renderToStaticMarkup } = require('../../frontend/node_modules/react-dom/server');
const doubles = require('./accounting-close-ui.fixture.cjs');
const useQueryOriginal = doubles.useQuery;
let forcedError = null;
doubles.useQuery = (options) => {
  const result = useQueryOriginal(options);
  return options.queryKey[0] === 'admin-trial-balance' && forcedError ? { ...result, data: undefined, error: forcedError } : result;
};
doubles.ErrorBox = ({ message }) => React.createElement('div', { 'data-test-error': true }, message);
const Page = require('../../frontend/src/app/admin/(panel)/finanzas/cierre/page').default;
const base = { month: '2026-01', status: 'CLOSED', closedAt: '2026-02-01', checks: { ended: true, earlierOpen: [], draftBatches: 0, canClose: false }, currencies: [], rows: [], differences: [] };
function render(patch = {}, error = null) { forcedError = error; doubles.reset({ ...base, ...patch }); return renderToStaticMarkup(React.createElement(Page)); }
test('baseline query has no contract opt-in', async () => {
  render();
  const q = doubles.getQueries().find((x) => x.queryKey[0] === 'admin-trial-balance');
  expect(q.enabled).toBe(false);
  expect(doubles.getRequests()).toEqual([]);
  await q.queryFn();
  expect(doubles.getRequests()).toEqual(['/admin/accounting/periods/null']);
});
test('forced query error selects the error branch', () => {
  const html = render({}, 'synthetic 409');
  expect(html).toContain('synthetic 409');
  expect(html).not.toContain('data-print-area');
});
test('baseline warns on supplied differences', () => {
  expect(render({ differences: [{ code: 'BANK' }] })).toContain('Las cifras actuales difieren');
});
test('counterfactual 200 with unavailable comparison has no new notice', () => {
  const html = render({ comparisonAvailable: false, differences: [] });
  expect(html).not.toContain('Comparación con el cierre no disponible');
  expect(html).not.toContain('Las cifras actuales difieren');
});

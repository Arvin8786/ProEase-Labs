// Browser connector interface (assets/js/connectors.js): which panels and operations a product gets, from its registry row.
// Run: node tools/test_connectors.js
const assert = require('assert'), C = require('../assets/js/connectors.js');
let pass = 0; const queue = []; const t = (n, f) => queue.push([n, f]);
const route = (scope, path, method) => ({ scope, path, method: method || 'POST' });
const plusRoutes = { createAccount: route('labs:company', '/api/labs/company'), templates: route('labs:templates', '/api/labs/templates', 'GET'), importPreview: route('labs:import:preview', '/api/labs/import/preview'), importApply: route('labs:import:apply', '/api/labs/import/apply'), setStatus: route('labs:status', '/api/labs/company/status'), setEntitlements: route('labs:entitlements', '/api/labs/company/entitlements'), summary: route('labs:summary', '/api/labs/company/summary', 'GET') };
const reg = {
  products: [{ slug: 'plus', name: 'ProEase+', connector: 'proease-plus' }, { slug: 'gen', name: 'Gen', connector: 'generic-signed' }, { slug: 'build', name: 'Build', connector: 'none' }, { slug: 'bijak', name: 'Bijak', connector: 'bijaklearn' }],
  capabilities: { '': ['create_account', 'import_data', 'set_entitlements', 'set_status', 'summary'], plus: ['create_account', 'import_data', 'set_entitlements', 'set_status', 'summary'], gen: ['create_account', 'set_entitlements', 'summary'], build: [], bijak: [] },
  connectors: { 'proease-plus': { mode: 'signed-direct', routes: plusRoutes, ownTab: '' }, 'generic-signed': { mode: 'signed-direct', routes: plusRoutes, ownTab: '' }, none: { mode: 'none', routes: {}, ownTab: '' }, bijaklearn: { mode: 'server-bridge', routes: {}, ownTab: 'bijak' } },
  stages: { build: [{ name: 'Approved' }, { name: 'Build' }] },
  overview: [{ slug: 'plus', name: 'ProEase+', openRequests: 2, paid: 1, quotesOut: 0, accepted: 0, invoiced: 0, activeCustomers: 1, setupInProgress: 0, overdue: 0 }, { slug: 'build', name: 'Build', openRequests: 1, paid: 0, quotesOut: 3, accepted: 0, invoiced: 0, activeCustomers: 0, setupInProgress: 1, overdue: 2 }]
};
t('a project with no product is ProEase+ with the original panels, even with no registry data at all', () => {
  const p = C.panels(null, {}); assert.ok(p.company && p.files && p.history && p.ready && !p.entitlements && p.address);
  assert.strictEqual(C.productOf(null, {}).name, 'ProEase+'); assert.strictEqual(C.stagesOf(null, {}), null);
  const q = C.panels(reg, {}); assert.ok(q.company && q.ready);
});
t('a product with no connector keeps only plan, stages and timeline', () => {
  const p = C.panels(reg, { Product_Slug: 'build' });
  assert.deepStrictEqual([p.plan, p.stages, p.timeline], [true, true, true]); assert.deepStrictEqual([p.company, p.files, p.history, p.ready, p.entitlements, p.address], [false, false, false, false, false, false]);
});
t('a generic product shows exactly the panels its capabilities allow', () => {
  const p = C.panels(reg, { Product_Slug: 'gen' }); assert.deepStrictEqual([p.company, p.files, p.ready, p.entitlements, p.counts, p.address], [true, false, false, true, true, true]);
});
t('the BijakLearn connector has no generic panels and points to its own tab', () => {
  const p = C.panels(reg, { Product_Slug: 'bijak' }); assert.ok(!p.company && !p.files && !p.ready && !p.entitlements); assert.strictEqual(p.ownTab, 'bijak');
});
t('stage rows come from the registry for a product, and null (the original list) for ProEase+', () => {
  assert.deepStrictEqual(C.stagesOf(reg, { Product_Slug: 'build' }).map(s => s.name), ['Approved', 'Build']); assert.strictEqual(C.stagesOf(reg, {}), null);
});
t('operations: supported ones call through with the right scope, route and method; unsupported ones refuse without calling', async () => {
  const calls = []; const call = async (scope, mint, spec) => { calls.push([scope, spec.method, spec.path]); return { ok: 1 }; };
  const gen = C.connectorFor(reg, { Product_Slug: 'gen' }, call);
  await gen.setEntitlements({ json: { plan: 'x' } }); await gen.summary(); await gen.createAccount({ json: {} });
  assert.deepStrictEqual(calls, [['labs:entitlements', 'POST', '/api/labs/company/entitlements'], ['labs:summary', 'GET', '/api/labs/company/summary'], ['labs:company', 'POST', '/api/labs/company']]);
  for (const op of ['templates', 'importPreview', 'importApply', 'setStatus']) { await assert.rejects(() => gen[op](), /does not support/); assert.strictEqual(gen[op].supported, false); }
  const none = C.connectorFor(reg, { Product_Slug: 'build' }, call); for (const op of Object.keys(C.OPS)) await assert.rejects(() => none[op](), /does not support/);
  const plus = C.connectorFor(reg, {}, call); await plus.setEntitlements({ json: { seatLimit: 3 } }); assert.deepStrictEqual(calls[3], ['labs:entitlements', 'POST', '/api/labs/company/entitlements'], 'ProEase+ has the entitlements operation'); assert.strictEqual(calls.length, 4);
});
t('overview rows filter by product and total up', () => {
  assert.strictEqual(C.overviewRows(reg, 'build').length, 1); assert.strictEqual(C.overviewRows(reg, '').length, 2);
  assert.deepStrictEqual(C.overviewTotals(C.overviewRows(reg, '')), { openRequests: 3, quotesOut: 3, accepted: 0, invoiced: 0, paid: 1, activeCustomers: 1, setupInProgress: 1, overdue: 2 });
});
(async () => { for (const [n, f] of queue) { try { await f(); pass++; console.log('ok  ' + n); } catch (e) { console.log('FAIL ' + n + '\n   ' + (e && e.stack || e)); process.exitCode = 1; } } console.log(pass + ' passed'); })();

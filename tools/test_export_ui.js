// Browser test of the Setup panel: "Download current data", the seat flag, the new template wording, and a second product
// without export_data. Runs admin.html in headless Chromium (Playwright) with fetch routed to tools/mock_proease_plus.js and
// the sheet script's token call answered by apps-script/Setup.gs. Skips (and says so) when Playwright is not installed.
// Run: node tools/test_export_ui.js
const fs = require('fs'), vm = require('vm'), assert = require('assert'), crypto = require('crypto');
let chromium; try { ({ chromium } = require('playwright')); } catch (e) { console.log('skipped: Playwright is not installed'); process.exit(0); }
const Core = require('../assets/js/setup-core.js'), Mock = require('./mock_proease_plus.js');
const SECRET = crypto.randomBytes(32).toString('hex');
const sctx = { console, Date, JSON, Math, Number, String, Array, Object, isFinite, isNaN, Error, RegExp, parseInt, PropertiesService: { getScriptProperties: () => ({ getProperty: () => SECRET }) },
  Utilities: { getUuid: () => crypto.randomUUID(), base64EncodeWebSafe: b => Buffer.from(typeof b === 'string' ? Buffer.from(b, 'utf8') : Buffer.from(b.map(x => (x + 256) % 256))).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
    computeHmacSha256Signature: (v, k) => [...crypto.createHmac('sha256', k).update(v).digest()].map(b => (b > 127 ? b - 256 : b)) } };
vm.createContext(sctx); vm.runInContext(fs.readFileSync(__dirname + '/../apps-script/Setup.gs', 'utf8'), sctx, { filename: 'Setup.gs' });
const mint = claims => vm.runInContext('setupMint_', sctx)(claims).token;
const mock = Mock.create({ secret: SECRET }), mf = Mock.fetchFor(mock);
const SENTINEL = 'SENTINEL-Siti-Zainal';
let pass = 0; const results = [];
const t = (name, fn) => results.push({ name, fn });

(async () => {
  const browser = await chromium.launch(), page = await browser.newPage(), errors = [];
  page.on('pageerror', e => errors.push(e.message));
  // Company in the mock, with one staff row holding the sentinel, over its seat limit.
  const tok = (scope, claims) => mint(Object.assign({ scope }, claims));
  const call = (scope, claims, spec) => Core.request(Object.assign({ base: 'https://p.example.com', token: tok(scope, claims), fetch: (u, i) => mf(u, i), now: () => 1, setTimeout: () => 0, clearTimeout: () => {}, sleep: () => Promise.resolve() }, spec));
  const made = Core.companyResult(await call('labs:company', { labsProjectCode: 'PRJ-2026-001' }, { path: Core.API.company, method: 'POST', json: Core.buildCompanyPayload({ businessName: 'Kedai', loginCode: 'KEDAI01', registrationNumber: '202301012345', country: 'MY', industryPreset: 'cafe', industryAddOns: [], sizeTier: 'small', plan: 'both', plannedBranches: '0', ownerName: 'Aisyah', ownerEmail: '', seatLimit: '2', extraSeats: '0' }, 'PRJ-2026-001') }));
  const cid = { companyId: made.companyId };
  const form = new FormData(); form.append('files', new File(['TEMPLATE:staff\n' + Core.exportBody ? 'TEMPLATE:staff\nStaff ID,Name,Email,Phone,Reports to,Job level,Deputy\nEMP002,' + SENTINEL + ',s@x.test,0123456789,,,\n' : ''], 'staff.xlsx'), 'staff.xlsx');
  const pv = Core.summarisePreview((await call('labs:import:preview', cid, { path: Core.API.preview, method: 'POST', form })).data);
  await call('labs:import:apply', cid, { path: Core.API.apply, method: 'POST', json: Core.applyBody(pv, {}) });
  mock.state.companies[made.companyId].seatsUsed = 5;

  await page.exposeFunction('nodeFetch', async (url, init) => { const r = await mf(url, init); return { status: r.status, type: r.headers.get('content-type') || 'application/json', text: await r.text() }; });
  await page.exposeFunction('nodeMint', async (scope, companyId) => ({ ok: true, token: tok(scope, { companyId }), baseUrl: 'https://p.example.com', scope, companyId }));
  await page.goto('file://' + __dirname + '/../admin.html'); await page.waitForTimeout(400);
  await page.evaluate(() => {
    window.__dl = [];
    window.fetch = async (u, i) => { const r = await window.nodeFetch(String(u), { method: (i && i.method) || 'GET', headers: Object.assign({}, i && i.headers), body: i && typeof i.body === 'string' ? i.body : undefined }); return new Response(r.text, { status: r.status, headers: { 'content-type': r.type } }); };
    const real = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { if (this.download) { window.__dl.push(this.download); return; } return real.call(this); };
    URL.createObjectURL = b => { window.__blobSize = b.size; return 'blob:fake'; };
  });
  const load = (products, projects) => page.evaluate(([products, projects]) => {
    const A = window.ProEaseAdmin, caps = {}; products.forEach(p => { caps[p.slug] = p.caps; });
    A.state.role = 'owner'; A.state.projects = projects; A.state.quotations = []; A.state.setupImports = [];
    A.state.registry = { products: products.map(p => ({ slug: p.slug, name: p.name, connector: 'proease-plus', type: 'software_product', status: 'live' })), capabilities: caps, connectors: { 'proease-plus': { mode: 'signed-direct', ownTab: '' } }, stages: {}, stageTemplates: [] };
    A.post = (action, data) => action === 'adminSetupToken' ? window.nodeMint(data.scope, data.companyId || document.__co) : Promise.reject(new Error('unexpected ' + action));
    document.__co = projects[0].ProEasePlus_Company_ID;
    document.dispatchEvent(new Event('proease:data'));
  }, [products, projects]);
  const proj = (over) => Object.assign({ Project_ID: 'P1', Project_Code: 'PRJ-2026-001', Project_Name: 'Kedai', Product_Slug: 'plus', ProEasePlus_Company_ID: made.companyId, Setup_Status: 'Setup', Setup_Stage: 'Kickoff', Setup_Checklist_JSON: '[]', Setup_Timeline_JSON: '[]' }, over || {});
  const FULL = ['create_account', 'import_data', 'export_data', 'set_entitlements', 'set_status', 'summary'];
  const press = (sel, label) => page.evaluate(([s, l]) => { const b = [...document.querySelectorAll(s + ' button')].find(x => x.textContent.trim() === l); if (!b) throw new Error('no button ' + l); b.click(); }, [sel, label]);
  const text = sel => page.evaluate(s => (document.querySelector(s) || {}).innerText || '', sel);

  t('a product with export_data shows "Download current data" with the plain note; one without it shows nothing', async () => {
    await load([{ slug: 'plus', name: 'ProEase+', caps: FULL }], [proj()]); await page.evaluate(() => window.ProEaseSetup.open('P1')); await page.waitForTimeout(300);
    let d = await text('#setup-detail'); assert.ok(/Download current data/.test(d)); assert.ok(/no blank rows/i.test(d)); assert.ok(/not saved in the sheet, the log or this browser|Labs does not keep it/.test(d));
    await load([{ slug: 'plus', name: 'ProEase+', caps: FULL.filter(c => c !== 'export_data') }], [proj()]); await page.waitForTimeout(300);
    d = await text('#setup-detail'); assert.ok(!/Download current data/.test(d), 'no export section without the capability'); assert.ok(/Master files/.test(d), 'the rest of the panel is unchanged');
    await load([{ slug: 'plus', name: 'ProEase+', caps: [] }], [proj({ Product_Slug: 'plus' })]); await page.waitForTimeout(200);
  });
  t('downloading everything saves a file on the device only; the row text is in no storage and not on the page', async () => {
    await load([{ slug: 'plus', name: 'ProEase+', caps: FULL }], [proj()]); await page.evaluate(() => window.ProEaseSetup.open('P1')); await page.waitForTimeout(300);
    await press('#setup-detail', 'Download'); await page.waitForTimeout(1200);
    const dl = await page.evaluate(() => ({ files: window.__dl, size: window.__blobSize })); assert.deepStrictEqual(dl.files, ['company-data.zip']); assert.ok(dl.size > 0);
    const stored = await page.evaluate(() => JSON.stringify([Object.assign({}, localStorage), Object.assign({}, sessionStorage), document.body.innerText]));
    assert.ok(!stored.includes(SENTINEL) && !stored.includes('EMP002'), 'no customer row in storage or on the page');
  });
  t('over the seat limit: a red card on the project and in the overview, with the numbers; it clears when the summary stops saying it', async () => {
    await load([{ slug: 'plus', name: 'ProEase+', caps: FULL }], [proj()]); await page.evaluate(() => window.ProEaseSetup.open('P1')); await page.waitForTimeout(1200);
    let d = await text('#setup-detail'); assert.ok(/Over seat limit: 3 over/.test(d), d.slice(0, 300)); assert.ok(/add seats|Billing/i.test(d) && /switch/i.test(d));
    assert.ok(/Over seat limit: 3 over/.test(await text('#seat-alerts')), 'overview strip');
    await page.evaluate(() => { window.ProEaseAdmin.state.billing = { readOnly: false, subscriptions: [{ Subscription_ID: 'SUB-1', Project_ID: 'P1', Status: 'Active', Next_Invoice_Date: '2027-01-01' }], schedules: [], timeline: [], report: null }; window.ProEaseSetup.open('P1'); }); await page.waitForTimeout(300);
    assert.ok(/Over seat limit: 3 over/.test(await text('#billing-health')), 'billing health view shows the flag');
    mock.state.companies[made.companyId].seatsUsed = 1;
    await press('#setup-detail .seat-alert', 'Refresh now'); await page.waitForTimeout(1200);
    d = await text('#setup-detail'); assert.ok(!/Over seat limit/.test(d), 'project card cleared (and the billing health view with it)'); assert.ok(!/Over seat limit/.test(await text('#seat-alerts')), 'overview cleared');
  });
  t('a project of another product that is not over its seats shows no flag, and no console errors happened', async () => {
    await load([{ slug: 'plus', name: 'ProEase+', caps: FULL }, { slug: 'other', name: 'Other', caps: ['summary'] }], [proj({ Product_Slug: 'other' })]); await page.evaluate(() => window.ProEaseSetup.open('P1')); await page.waitForTimeout(800);
    const d = await text('#setup-detail'); assert.ok(!/Over seat limit/.test(d) && !/Download current data/.test(d)); assert.deepStrictEqual(errors, []);
  });

  for (const { name, fn } of results) { try { await fn(); pass++; console.log('ok  ' + name); } catch (e) { console.log('FAIL ' + name + '\n   ' + (e && e.stack || e)); process.exitCode = 1; } }
  await browser.close(); console.log(pass + ' passed');
})().catch(e => { console.log('FAIL harness ' + (e && e.stack || e)); process.exit(1); });

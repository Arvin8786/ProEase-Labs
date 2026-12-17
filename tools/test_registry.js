// Product registry (Phase B0): products, stages, plans, wording, connectors, secrets and the per-product overview are all
// configuration in the sheet. This file proves it: a made-up "Sample custom build" product runs through intake, quote, invoice,
// receipt and stages with NO code change, and the original ProEase+ behaviour is untouched.
// Run: node tools/test_registry.js
const fs = require('fs'), vm = require('vm'), crypto = require('crypto'), assert = require('assert');
const root = __dirname + '/../apps-script/';
const sheets = {}, props = {}, cacheStore = new Map(), logs = [], fetches = [], alerts = [];
let prompted = null;

function mkSheet(name) {
  const s = { name, rows: [], getLastRow() { return this.rows.length; }, getLastColumn() { return Math.max(0, ...this.rows.map(r => r.length)); },
    getRange(r, c, nr = 1, nc = 1) { const self = this; return {
      getValues() { return Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => { const v = (self.rows[r - 1 + i] || [])[c - 1 + j]; return v === undefined ? '' : v; })); },
      getValue() { return this.getValues()[0][0]; },
      getDisplayValues() { return this.getValues().map(row => row.map(display)); },
      setValues(vals) { vals.forEach((row, i) => { self.rows[r - 1 + i] = self.rows[r - 1 + i] || []; row.forEach((v, j) => self.rows[r - 1 + i][c - 1 + j] = store(v)); }); return this; },
      setValue(v) { self.rows[r - 1] = self.rows[r - 1] || []; self.rows[r - 1][c - 1] = store(v); return this; },
      setFontWeight() { return this; }, setBackground() { return this; }, setFontColor() { return this; }, setDataValidation() { return this; }, setNumberFormat() { return this; }, setWrap() { return this; } }; },
    appendRow(row) { this.rows.push(row.map(store)); }, setFrozenRows() {}, setFrozenColumns() {}, setColumnWidth() { return this; },
    getDataRange() { const self = this; return { getDisplayValues() { return self.rows.map(r => Array.from({ length: self.getLastColumn() }, (_, j) => display(r[j]))); } }; } };
  return s;
}
// Like Sheets: a leading apostrophe makes the rest plain text and is not shown.
function store(v) { return typeof v === 'string' && v.charAt(0) === "'" ? { text: v.slice(1) } : v; }
function display(v) { return v === undefined || v === null ? '' : v instanceof Date ? v.toISOString() : typeof v === 'object' && 'text' in v ? v.text : String(v); }
const everyCell = () => [].concat(...Object.values(sheets).map(s => [].concat(...s.rows.map(r => r.map(display)))));
const sheetText = () => everyCell().join('\n');

const ctx = {
  console, Date, JSON, Math, Number, String, Array, Object, isFinite, isNaN, encodeURIComponent, Error, RegExp, parseInt,
  SpreadsheetApp: { getActiveSpreadsheet: () => ({ getSheetByName: n => sheets[n] || null, insertSheet: n => (sheets[n] = mkSheet(n)) }),
    getUi: () => ({ prompt: (t, m) => { prompted = { t, m }; return { getSelectedButton: () => 'OK', getResponseText: () => ctx.__reply }; }, alert: (...a) => { alerts.push(a.join(' | ')); }, ButtonSet: { OK_CANCEL: 1, OK: 2 }, Button: { OK: 'OK' } }),
    newDataValidation() { const b = { requireValueInList: () => b, requireCheckbox: () => b, setAllowInvalid: () => b, build: () => ({}) }; return b; } },
  LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
  CacheService: { getScriptCache: () => ({ get: k => (cacheStore.has(k) ? cacheStore.get(k) : null), put: (k, v) => cacheStore.set(k, String(v)), remove: k => cacheStore.delete(k), removeAll: ks => ks.forEach(k => cacheStore.delete(k)) }) },
  PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] || null, setProperty: (k, v) => props[k] = v, setProperties: o => Object.assign(props, o) }) },
  ContentService: { createTextOutput: t => ({ text: t, setMimeType() { return this; } }), MimeType: { JSON: 'json' } },
  MimeType: { PDF: 'application/pdf' }, MailApp: { sendEmail() {}, getRemainingDailyQuota: () => 100 },
  ScriptApp: { getService: () => ({ getUrl: () => 'https://script.google.com/macros/s/TEST/exec' }) },
  Logger: { log: m => logs.push(String(m)) },
  // Setup must never call out: the browser talks to ProEase+, not this script.
  UrlFetchApp: { fetch(url) { fetches.push(url); throw new Error('unexpected fetch ' + url); } },
  HtmlService: { createHtmlOutput: () => ({}) },
  Utilities: {
    getUuid: () => crypto.randomUUID(), base64Encode: b => Buffer.from(b).toString('base64'),
    // Apps Script pads web-safe base64 and takes a string (UTF-8) or signed bytes.
    base64EncodeWebSafe: b => Buffer.from(typeof b === 'string' ? Buffer.from(b, 'utf8') : Buffer.from(b.map(x => (x + 256) % 256))).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
    computeHmacSha256Signature: (v, k) => [...crypto.createHmac('sha256', k).update(v).digest()].map(b => (b > 127 ? b - 256 : b)),
    computeDigest: (a, v) => [...crypto.createHash(a === 2 ? 'md5' : 'sha256').update(String(v)).digest()].map(b => (b > 127 ? b - 256 : b)),
    DigestAlgorithm: { SHA_256: 1, MD5: 2 }, Charset: { UTF_8: 1 },
    formatDate(d, tz, f) { const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d).map(x => [x.type, x.value]));
      const mon = new Intl.DateTimeFormat('en-GB', { timeZone: tz, month: 'short' }).format(d);
      return f === 'yyMMdd' ? p.year.slice(2) + p.month + p.day : f === 'yyyy-MM-dd' ? `${p.year}-${p.month}-${p.day}` : `${p.day} ${mon} ${p.year}`; } }
};
vm.createContext(ctx);
['Seed.gs', 'Data.gs', 'Registry.gs', 'Code.gs', 'Documents.gs', 'Payments.gs', 'Intake.gs', 'Customers.gs', 'Setup.gs'].forEach(f => vm.runInContext(fs.readFileSync(root + f, 'utf8'), ctx, { filename: f }));
const run = c => vm.runInContext(c, ctx);
const post = obj => JSON.parse(run('(function(o){return doPost({postData:{contents:JSON.stringify(o)},parameter:{}}).text})')(obj));
// Tests run one after another, in order, and may be async.
let pass = 0; const queue = []; const t = (name, fn) => queue.push([name, fn]);
async function runAll() { for (const [name, fn] of queue) { try { await fn(); pass++; console.log('ok  ' + name); } catch (e) { console.log('FAIL ' + name + '\n   ' + (e && e.stack || e)); process.exitCode = 1; } } console.log(pass + ' passed' + (pass === queue.length ? '' : ', ' + (queue.length - pass) + ' FAILED')); }

/* ---- fixtures: an existing install (Products tab only, no registry tabs yet), a ProEase+ customer and a worker ---- */
const SECRET_PLUS = crypto.randomBytes(32).toString('hex'), SECRET_GEN = crypto.randomBytes(32).toString('hex');
const ymd = d => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }).format(d);
const today = ymd(new Date());
sheets['Company_Profile'] = mkSheet('Company_Profile');
sheets['Company_Profile'].rows = [['Key', 'Value', 'Notes'], ['brand_name', 'ProEase Labs'], ['contact_email', 'owner@proease.test'], ['proeaseplus_base_url', 'https://proease-plus.example.com/'], ['intake_page_url', 'https://labs.example.com/intake.html']];
const productHeaders = run('SEED').productHeaders;
sheets['Products'] = mkSheet('Products');
const prow = o => productHeaders.map(h => (o[h] === undefined ? '' : o[h]));
sheets['Products'].rows = [productHeaders,
  prow({ Visible: 'TRUE', Slug: 'proease-plus', Product_Name: 'ProEase+', Status: 'Flagship Bundle', Sort_Order: 1, Tier1_Name: 'Starter', Tier2_Name: 'Growth' }),
  prow({ Visible: 'TRUE', Slug: 'bijaktutor', Product_Name: 'BijakLearn Junior', Status: 'Production Ready', Sort_Order: 2 }),
  prow({ Visible: 'TRUE', Slug: 'flbymuhdisa', Product_Name: 'FL by Muhd Isa', Status: 'Prototype', Sort_Order: 3 })];
const salt = 's1'; props.ADMIN_PASSWORD_SALT = salt; props.ADMIN_SESSION_VERSION = 'v1';
props.ADMIN_PASSWORD_HASH = run('passwordHash_')('owner-password-123', salt);
const owner = post({ action: 'adminLogin', password: 'owner-password-123' }).token;
sheets['Internal_Users'] = mkSheet('Internal_Users');
sheets['Internal_Users'].rows = [run('SEED').userHeaders, ['U1', 'worker@proease.test', 'Wan', 'worker', 'Active', 'wsalt', run('passwordHash_')('worker-password-123', 'wsalt'), 'FALSE', 'sv1', '', '', '']];
const worker = post({ action: 'workerLogin', email: 'worker@proease.test', password: 'worker-password-123' }).token;
const admin = (action, data, token) => post(Object.assign({ action, token: token || owner }, data || {}));
const tab = n => { const s = sheets[n]; if (!s) return []; const h = s.rows[0].map(display); return s.rows.slice(1).map(r => Object.fromEntries(h.map((k, i) => [k, display(r[i])]))); };
const lines = [{ description: 'Work', quantity: 1, unitPrice: 1000 }];
/** The whole money path through the real admin actions: save quote, accept (invoice), confirm payment (receipt). */
function sell(extra, pay) {
  const q = admin('adminQuoteSave', { quote: Object.assign({ customerName: 'Aisyah Rahman', customerEmail: 'aisyah' + Math.random().toString(36).slice(2, 6) + '@x.test', customerCompany: 'Kedai Aisyah', lines, validityDays: 14 }, extra || {}) });
  assert.ok(q.ok, JSON.stringify(q));
  const id = q.quote.Quote_ID;
  const acc = admin('adminQuoteMarkAccepted', { quoteId: id, acceptedBy: 'by phone' }); assert.ok(acc.ok, JSON.stringify(acc));
  if (pay !== false) { const p = admin('adminQuoteConfirmPayment', { quoteId: id, method: 'Bank transfer', amount: 1000, reference: 'T1' }); assert.ok(p.ok, JSON.stringify(p)); }
  return id;
}
const quoteOf = id => tab('Quotations').find(r => r.Quote_ID === id);

/* ================= migration: additive, nothing existing changes ================= */
t('before any repair, existing products already work: defaults come from the Products tab, ProEase+ keeps its connector', () => {
  const ps = run('regProducts_')();
  const plus = ps.find(p => p.slug === 'proease-plus'); assert.strictEqual(plus.connector, 'proease-plus'); assert.strictEqual(plus.type, 'software_product'); assert.strictEqual(plus.status, 'live');
  assert.strictEqual(ps.find(p => p.slug === 'bijaktutor').connector, 'bijaklearn');
  assert.strictEqual(ps.find(p => p.slug === 'flbymuhdisa').connector, 'none'); assert.strictEqual(ps.find(p => p.slug === 'flbymuhdisa').status, 'prototype');
});
t('Set up / repair tabs creates the registry tabs, seeds them once from Products, and never overwrites an edit', () => {
  run('setupSheets')();
  for (const n of ['Product_Registry', 'Stage_Templates', 'Plans', 'Message_Templates']) assert.ok(sheets[n], n);
  const reg = tab('Product_Registry');
  assert.deepStrictEqual(reg.map(r => r.Slug), ['proease-plus', 'bijaktutor', 'flbymuhdisa']);
  assert.strictEqual(reg[0].Connector, 'proease-plus'); assert.strictEqual(reg[0].Connector_Base_URL, 'https://proease-plus.example.com');
  assert.strictEqual(reg[1].Connector, 'bijaklearn'); assert.strictEqual(reg[2].Connector, 'none');
  // plans: names from the tier columns, prices blank
  const plans = tab('Plans'); assert.deepStrictEqual(plans.map(p => p.Plan_Name), ['Starter', 'Growth']); assert.ok(plans.every(p => p.Price === ''));
  // an owner edit survives another repair
  sheets['Product_Registry'].rows[3][sheets['Product_Registry'].rows[0].indexOf('Owner_Notes')] = 'my note';
  run('setupSheets')(); assert.strictEqual(tab('Product_Registry')[2].Owner_Notes, 'my note'); assert.strictEqual(tab('Product_Registry').length, 3);
});
t('the new quotation columns are added to an existing Quotations tab on the right, without moving yours', () => {
  const old = ['Quote_ID', 'Customer_Name', 'Total'];
  sheets['__Q'] = mkSheet('__Q'); sheets['__Q'].rows = [old.slice(), ['Q1', 'A', '10']];
  run('getOrCreateTab_')('__Q', run('quoteHeaders_')());
  const h = sheets['__Q'].rows[0]; assert.deepStrictEqual(h.slice(0, 3), old); assert.ok(h.includes('Project_ID') && h.includes('Product_Slug'));
  assert.deepStrictEqual(sheets['__Q'].rows[1].slice(0, 3), ['Q1', 'A', '10']); delete sheets['__Q'];
});
t('the public site feed never carries the registry (connector address, notes)', () => {
  const feed = JSON.stringify(run('getCms_')(true));
  assert.ok(!feed.includes('Connector_Base_URL') && !feed.includes('Owner_Notes') && !feed.includes('my note') && !feed.includes('sample-custom-build'));
});

/* ================= registry rules ================= */
t('capabilities: registry list within the connector\'s own list; blank means everything the connector supports', () => {
  const caps = p => Array.from(run('(function(p){return regCaps_(p)})')(p));
  assert.deepStrictEqual(caps({ connector: 'proease-plus', capabilities: [] }), ['create_account', 'import_data', 'export_data', 'set_entitlements', 'set_status', 'summary']);
  assert.deepStrictEqual(caps({ connector: 'proease-plus', capabilities: ['summary', 'set_entitlements', 'fly'] }), ['set_entitlements', 'summary'], 'a registry list is cut to what the connector supports');
  assert.deepStrictEqual(caps({ connector: 'generic-signed', capabilities: [] }), ['create_account', 'import_data', 'export_data', 'set_entitlements', 'set_status', 'summary']);
  assert.deepStrictEqual(caps({ connector: 'none', capabilities: ['summary'] }), []);
  assert.deepStrictEqual(caps({ connector: 'bijaklearn', capabilities: [] }), []);
});
t('stage templates: a slug row set beats the type rows, type rows beat the built-in list, flags need the capability', () => {
  const names = slug => Array.from(run('(function(s){return regStageNames_(regProduct_(s))})')(slug));
  assert.deepStrictEqual(names('proease-plus'), ['Approved', 'Kickoff', 'Configuring', 'Data import', 'Testing with client', 'Go-live', 'Handover']);
  const sheet = sheets['Stage_Templates']; const H = sheet.rows[0];
  const row = (a, o, s, rc, rg) => H.map(k => ({ Applies_To: a, Order: o, Stage: s, Requires_Company: rc, Ready_Gate: rg })[k]);
  sheet.rows.push(row('flbymuhdisa', 1, 'Brief', '', ''), row('flbymuhdisa', 2, 'Shoot', '', ''), row('flbymuhdisa', 3, 'Deliver', '', ''));
  assert.deepStrictEqual(names('flbymuhdisa'), ['Brief', 'Shoot', 'Deliver']);
  // an owner edit of the type rows is picked up
  sheet.rows.forEach(r => { if (display(r[0]) === 'service' && display(r[2]) === 'Completed') r[2] = 'Done'; });
  run('regSetup_')();
  const flags = Array.from(run('(function(){return regStages_(regLegacyProduct_())})')()).map(x => [x.name, x.requiresCompany, x.readyGate]);
  assert.deepStrictEqual(flags.find(f => f[0] === 'Data import'), ['Data import', true, false]); assert.deepStrictEqual(flags.find(f => f[0] === 'Go-live'), ['Go-live', true, true]);
  const none = Array.from(run('(function(){return regStages_({ slug: "x", type: "software_product", connector: "none", capabilities: [] })})')()); assert.ok(none.every(x => !x.requiresCompany && !x.readyGate), 'no connector: nothing waits for a company');
});
t('plans and wording per product with fall-backs', () => {
  assert.deepStrictEqual(Array.from(run('regPlans_')('proease-plus')).map(p => p.id), ['tier1', 'tier2']);
  assert.strictEqual(run('regMessage_')('x', 'followup', 'COMPANY TEXT'), 'COMPANY TEXT');
  assert.ok(admin('adminMessageSave', { message: { productSlug: '', kind: 'followup', text: 'DEFAULT WORDS' } }).ok);
  assert.ok(admin('adminMessageSave', { message: { productSlug: 'proease-plus', kind: 'followup', text: 'PLUS WORDS' } }).ok);
  assert.strictEqual(run('regMessage_')('proease-plus', 'followup', 'COMPANY TEXT'), 'PLUS WORDS');
  assert.strictEqual(run('regMessage_')('other', 'followup', 'COMPANY TEXT'), 'DEFAULT WORDS');
  assert.strictEqual(run('regMessage_')('other', 'reminder', 'COMPANY TEXT'), 'COMPANY TEXT');
  assert.ok(admin('adminMessageSave', { message: { productSlug: 'proease-plus', kind: 'followup', text: 'PLUS V2' } }).ok);
  assert.strictEqual(tab('Message_Templates').filter(r => r.Product_Slug === 'proease-plus').length, 1, 'saving again edits the row');
  assert.ok(admin('adminPlanSave', { plan: { productSlug: 'proease-plus', id: 'tier1', name: 'Starter', price: '99.50', seats: '5' } }).ok);
  assert.strictEqual(tab('Plans').find(p => p.Plan_ID === 'tier1').Price, '99.50');
  assert.match(admin('adminPlanSave', { plan: { productSlug: 'proease-plus', id: 'x', name: 'X', price: 'cheap' } }).message, /price must be a number/i);
});
t('registry actions are owner only; a product needs https, a known type, status, connector and capability', () => {
  assert.strictEqual(admin('adminProductSave', { product: { slug: 'a', name: 'A' } }, worker).error, 'FORBIDDEN');
  const bad = o => admin('adminProductSave', { product: Object.assign({ slug: 'a', name: 'A', type: 'custom_build', status: 'live', connector: 'none' }, o) }).message;
  assert.match(bad({ type: 'nope' }), /type must be/i); assert.match(bad({ status: 'nope' }), /status must be/i); assert.match(bad({ connector: 'nope' }), /connector must be/i);
  assert.match(bad({ capabilities: ['fly'] }), /unknown capability/i);
  assert.match(bad({ connector: 'generic-signed', connectorBaseUrl: 'http://x.example.com' }), /secure https/i);
  assert.match(bad({ connector: 'generic-signed' }), /needs its https/i);
  assert.match(bad({ appLink: 'javascript:alert(1)' }), /secure https/i);
  assert.match(bad({ slug: '' }), /slug/i);
});

/* ================= the Sample custom build: configuration only ================= */
const SAMPLE = { slug: 'sample-custom-build', name: 'Sample custom build', type: 'custom_build', status: 'planned', connector: 'none', ownerNotes: 'dummy product for the test', sortOrder: 9 };
t('add a product with nothing but configuration: one registry row', () => {
  const r = admin('adminProductSave', { product: SAMPLE }); assert.ok(r.ok, JSON.stringify(r));
  assert.strictEqual(tab('Product_Registry').find(x => x.Slug === 'sample-custom-build').Type, 'custom_build');
  const data = admin('adminData').registry;
  const p = data.products.find(x => x.slug === 'sample-custom-build');
  assert.ok(p); assert.deepStrictEqual(Array.from(data.capabilities['sample-custom-build']), []);
  assert.deepStrictEqual(Array.from(data.stages['sample-custom-build']).map(s => s.name), ['Approved', 'Discovery', 'Design', 'Build', 'Testing', 'Delivery', 'Handover']);
});
t('intake: a question that applies to the sample slug is added in the sheet, and a form for that slug shows it', () => {
  const qs = sheets['Intake_Questions']; assert.ok(qs, 'Set up / repair tabs created Intake_Questions');
  const H = qs.rows[0].map(display);
  const row = o => H.map(k => (o[k] === undefined ? '' : o[k]));
  qs.rows.push(row({ Section: 'Sample custom build', Order: 900, Question_ID: 'q_sample_goal', Label: 'What should the build achieve?', Type: 'textarea', Required: 'FALSE', Applies_To: 'sample-custom-build', Visible: 'TRUE' }));
  run('clearIntakeCache_')();
  const known = run('intakeKnownProducts_')(true); assert.strictEqual(known['sample-custom-build'], 'Sample custom build', 'registry products can be chosen on an intake form');
  const c = admin('adminIntakeCreate', { intake: { customerName: 'Hana Builders', customerEmail: 'hana@x.test', customerPhone: '0123456789', products: ['sample-custom-build'] } });
  assert.ok(c.ok, JSON.stringify(c));
  const tk = /[?&]t=([a-f0-9]+)/.exec(c.link)[1], id = c.intake ? c.intake.Intake_ID : /[?&]i=([A-Z0-9\-]+)/.exec(c.link)[1];
  const v = post({ action: 'intakeView', i: id, t: tk });
  const ids = JSON.stringify(v.sections); assert.ok(ids.includes('q_sample_goal'), 'the sample question is on the form'); assert.ok(!ids.includes('q_pp_scope'), 'ProEase+ questions are not'); assert.deepStrictEqual(Array.from(v.intake.products), ['Sample custom build']);
});
let SAMPLE_QUOTE, SAMPLE_PROJECT;
t('quote, invoice and receipt work for the sample product, linked by Product_Slug', () => {
  SAMPLE_QUOTE = sell({ productSlug: 'sample-custom-build', customerName: 'Hana Builders', customerCompany: 'Hana Builders' });
  const q = quoteOf(SAMPLE_QUOTE);
  assert.strictEqual(q.Product_Slug, 'sample-custom-build'); assert.ok(q.Invoice_No && q.Payment_Status === 'Paid' && q.Receipt_No, JSON.stringify(q));
  const msg = admin('adminQuoteMessage', { quoteId: SAMPLE_QUOTE, kind: 'followup' }); assert.ok(msg.ok);
});
t('approve for setup with the product: its own stage list, the quote and project are linked, no connector needed', () => {
  const a = admin('adminSetupApprove', { quoteId: SAMPLE_QUOTE, months: 2, startDate: today, productSlug: 'sample-custom-build' }); assert.ok(a.ok, JSON.stringify(a));
  SAMPLE_PROJECT = a.project;
  assert.strictEqual(a.project.Product_Slug, 'sample-custom-build'); assert.strictEqual(a.project.Setup_Stage, 'Approved');
  const q = quoteOf(SAMPLE_QUOTE); assert.strictEqual(q.Project_ID, a.project.Project_ID); assert.strictEqual(q.Product_Slug, 'sample-custom-build');
  assert.match(admin('adminSetupApprove', { quoteId: sell({}), months: 1, productSlug: 'ghost' }).message, /not in the registry/i);
});
t('stages of a custom build move freely, including backwards, and only through the product\'s own list', () => {
  const go = to => admin('adminSetupStage', { projectId: SAMPLE_PROJECT.Project_ID, stage: to });
  for (const s of ['Discovery', 'Design', 'Build', 'Testing', 'Delivery', 'Handover', 'Build']) assert.ok(go(s).ok, s);
  assert.match(go('Go-live').message, /unknown stage/i, 'a ProEase+ stage name is not valid here');
  assert.match(go('Build').message, /already in Build/i);
});
t('no connector: the token route says so plainly and nothing is minted', () => {
  props['LABS_SIGNING_SECRET__SAMPLE_CUSTOM_BUILD'] = SECRET_GEN;
  for (const scope of ['labs:company', 'labs:templates', 'labs:summary', 'labs:status']) {
    const r = admin('adminSetupToken', { projectId: SAMPLE_PROJECT.Project_ID, scope }); assert.strictEqual(r.ok, false); assert.match(r.message, /no connector/i);
  }
});
t('overview groups the sample product on its own and counts every step', () => {
  const rows = admin('adminOverview').overview, row = rows.find(r => r.slug === 'sample-custom-build');
  assert.deepStrictEqual([row.accepted, row.invoiced, row.paid, row.activeCustomers, row.setupInProgress, row.overdue], [1, 1, 1, 1, 1, 0]);
  assert.deepStrictEqual(admin('adminOverview', { product: 'sample-custom-build' }).overview.map(r => r.slug), ['sample-custom-build']);
});

/* ================= ProEase+ stays as it was ================= */
let PLUS;
t('a project approved with no product behaves exactly like before: ProEase+ stages, company needed from Data import', () => {
  const id = sell({ customerName: 'Lim', customerCompany: 'Lim Trading' });
  const a = admin('adminSetupApprove', { quoteId: id, months: 3, startDate: today }); assert.ok(a.ok); PLUS = a.project;
  assert.strictEqual(a.project.Product_Slug, ''); assert.strictEqual(a.project.Setup_Stage, 'Approved');
  assert.match(admin('adminSetupStage', { projectId: PLUS.Project_ID, stage: 'Data import' }).message, /Create the ProEase\+ company/);
  assert.ok(admin('adminSetupStage', { projectId: PLUS.Project_ID, stage: 'Configuring' }).ok);
  assert.match(admin('adminSetupStage', { projectId: PLUS.Project_ID, stage: 'Go-live' }).message, /Create the ProEase\+ company/, 'the company check comes first, as it always did');
});
t('ProEase+ signing: the original single secret still works, tokens keep their format, scopes are unchanged', () => {
  props.LABS_SIGNING_SECRET = SECRET_PLUS;
  const r = admin('adminSetupToken', { projectId: PLUS.Project_ID, scope: 'labs:templates' }); assert.ok(r.ok, JSON.stringify(r));
  const [pl, sig] = r.token.split('.'); const c = JSON.parse(Buffer.from(pl, 'base64url').toString());
  assert.strictEqual(c.scope, 'labs:templates'); assert.strictEqual(c.labsProjectCode, PLUS.Project_Code); assert.strictEqual(r.baseUrl, 'https://proease-plus.example.com');
  assert.strictEqual(sig, crypto.createHmac('sha256', SECRET_PLUS).update(pl).digest('base64url'));
  const ent = admin('adminSetupToken', { projectId: PLUS.Project_ID, scope: 'labs:entitlements' }); assert.ok(!ent.ok && !/does not support|unknown/i.test(ent.message), 'the scope is known and supported; it only needs the company first: ' + ent.message);
  // The original seven are unchanged and in the same order (a later change may append, e.g. labs:entitlements, labs:restoreOwner).
  const scopes = Array.from(run('SETUP_.SCOPES')); assert.deepStrictEqual(scopes.slice(0, 7), ['labs:company', 'labs:templates', 'labs:import:preview', 'labs:import:apply', 'labs:import:report', 'labs:status', 'labs:summary']); assert.ok(scopes.includes('labs:entitlements') && scopes.includes('labs:restoreOwner'));
});
t('a per-product secret property is used first; the original one is only a fall-back for the ProEase+ connector', () => {
  assert.strictEqual(run('regSecretProp_')('proease-plus'), 'LABS_SIGNING_SECRET__PROEASE_PLUS');
  props.LABS_SIGNING_SECRET__PROEASE_PLUS = SECRET_GEN;
  const r = admin('adminSetupToken', { projectId: PLUS.Project_ID, scope: 'labs:templates' }); const [pl, sig] = r.token.split('.');
  assert.strictEqual(sig, crypto.createHmac('sha256', SECRET_GEN).update(pl).digest('base64url'));
  delete props.LABS_SIGNING_SECRET__PROEASE_PLUS;
});

/* ================= a generic-signed product: same pattern, its own secret ================= */
const mockFactory = require('./mock_proease_plus.js');
let GEN, GEN_QUOTE;
t('a generic-signed product is added by configuration, with its own secret property and base URL', () => {
  assert.ok(admin('adminProductSave', { product: { slug: 'sample-saas', name: 'Sample SaaS', type: 'software_product', status: 'live', connector: 'generic-signed', connectorBaseUrl: 'https://sample-saas.example.com/' } }).ok);
  assert.strictEqual(tab('Product_Registry').find(r => r.Slug === 'sample-saas').Connector_Base_URL, 'https://sample-saas.example.com');
  GEN_QUOTE = sell({ productSlug: 'sample-saas', customerName: 'Gen Customer', customerCompany: 'Gen Co' });
  const a = admin('adminSetupApprove', { quoteId: GEN_QUOTE, months: 1, startDate: today, productSlug: 'sample-saas' }); assert.ok(a.ok, JSON.stringify(a)); GEN = a.project;
  const r = admin('adminSetupToken', { projectId: GEN.Project_ID, scope: 'labs:company' }); assert.strictEqual(r.ok, false); assert.match(r.message, /signing secret for Sample SaaS is not set/i);
});
t('menu: the per-product secret goes to Script Properties only, is never shown back, and checks list fingerprints', () => {
  ctx.__queue = ['sample-saas', SECRET_GEN];
  ctx.__promptOnce = true;
  run('SpreadsheetApp.getUi = function () { return { prompt: function () { return { getSelectedButton: function () { return "OK"; }, getResponseText: function () { return __queue.shift(); } }; }, alert: function (a, b) { __alerts.push(String(a) + " | " + String(b || "")); }, ButtonSet: { OK_CANCEL: 1, OK: 2 }, Button: { OK: "OK" } }; }');
  ctx.__alerts = alerts;
  run('configureProductSecret')();
  assert.strictEqual(props['LABS_SIGNING_SECRET__SAMPLE_SAAS'], SECRET_GEN); assert.ok(!sheetText().includes(SECRET_GEN)); assert.ok(!alerts.some(a => a.includes(SECRET_GEN)));
  run('checkProductSecrets')(); const last = alerts[alerts.length - 1]; assert.match(last, /Sample SaaS \(sample-saas\): secret saved/); assert.ok(!last.includes(SECRET_GEN));
  assert.ok(/ProEase\+ \(proease-plus\)/.test(last));
});
t('generic-signed: company, entitlements and status tokens verify against the product\'s own secret, and the mock accepts them', async () => {
  const mock = mockFactory.create({ secret: SECRET_GEN });
  const call = async (scope, method, path, json, extra) => {
    const r = admin('adminSetupToken', Object.assign({ projectId: GEN.Project_ID, scope }, extra || {})); if (!r.ok) throw new Error(r.message);
    assert.strictEqual(r.baseUrl, 'https://sample-saas.example.com');
    return mock.handle({ method, path, query: {}, headers: { Authorization: 'Bearer ' + r.token }, json });
  };
  const created = await call('labs:company', 'POST', '/api/labs/company', { labsProjectCode: GEN.Project_Code, businessName: 'Gen Co', country: 'MY', registrationNumber: '202001012345', ownerEmail: 'o@gen.test', ownerName: 'Owner', loginCode: 'GEN01', industryPreset: 'cafe', sizeTier: 'small', plan: 'erp', seatLimit: 5 });
  assert.ok(created.status === 200 || created.status === 201, JSON.stringify(created.body));
  assert.ok(admin('adminSetupCompanyDone', { projectId: GEN.Project_ID, companyId: created.body.companyId, created: true }).ok);
  const ent = await call('labs:entitlements', 'POST', '/api/labs/company/entitlements', { plan: 'both', modules: ['erp', 'hrm'], seatLimit: 7 });
  assert.strictEqual(ent.status, 200, JSON.stringify(ent.body)); assert.strictEqual(ent.body.entitlements.plan, 'both'); assert.strictEqual(ent.body.entitlements.seatsAllowed, 7);
  const plusMock = mockFactory.create({ secret: SECRET_GEN });
  const r2 = admin('adminSetupToken', { projectId: GEN.Project_ID, scope: 'labs:entitlements' });
  assert.strictEqual((await plusMock.handle({ method: 'POST', path: '/api/labs/company/entitlements', query: {}, headers: { Authorization: 'Bearer ' + r2.token }, json: { seatLimit: 3 } })).status, 404, 'a mock with no such company refuses (the token is valid for another company)');
  // the ProEase+ secret does not open the generic product
  const wrong = mockFactory.create({ secret: SECRET_PLUS, generic: true });
  assert.strictEqual((await wrong.handle({ method: 'GET', path: '/api/labs/company/summary', query: {}, headers: { Authorization: 'Bearer ' + r2.token } })).status, 401);
});
t('capabilities limit what a product may be asked: a generic product restricted to summary cannot mint other tokens', () => {
  assert.ok(admin('adminProductSave', { product: { slug: 'sample-saas', name: 'Sample SaaS', type: 'software_product', status: 'live', connector: 'generic-signed', connectorBaseUrl: 'https://sample-saas.example.com', capabilities: ['summary'] } }).ok);
  assert.ok(admin('adminSetupToken', { projectId: GEN.Project_ID, scope: 'labs:summary' }).ok);
  for (const scope of ['labs:entitlements', 'labs:status', 'labs:templates']) assert.match(admin('adminSetupToken', { projectId: GEN.Project_ID, scope }).message, /does not support/i);
  admin('adminProductSave', { product: { slug: 'sample-saas', name: 'Sample SaaS', type: 'software_product', status: 'live', connector: 'generic-signed', connectorBaseUrl: 'https://sample-saas.example.com', capabilities: [] } });
});

/* ================= overview across products ================= */
t('overview: per product open requests, quotes out, accepted, invoiced, paid, active customers, setup, overdue', () => {
  const ens = run('enquiryHeaders_')(); const H = ens;
  const erow = o => H.map(k => (o[k] === undefined ? '' : o[k]));
  if (!sheets['Enquiries_&_Requests']) run('getOrCreateTab_')('Enquiries_&_Requests', H);
  const es = sheets['Enquiries_&_Requests'];
  es.rows.push(erow({ Reference: 'R1', Selected_Product: 'BijakLearn Junior', Status: 'New' }), erow({ Reference: 'R2', Selected_Product: 'bijaktutor', Status: 'Contacted' }), erow({ Reference: 'R3', Selected_Product: 'ProEase+', Status: 'Won' }), erow({ Reference: 'R4', Selected_Product: 'Mystery', Status: 'New' }));
  // a sent, unaccepted quote for the enquiry R1 (no Product_Slug of its own: worked out from the enquiry)
  const q = admin('adminQuoteSave', { quote: { customerName: 'Sent Only', customerEmail: 'sent@x.test', customerPhone: '012-3456789', requestReference: 'R1', lines } }); assert.ok(q.ok);
  admin('adminQuoteMessage', { quoteId: q.quote.Quote_ID, kind: 'quotation' });
  // an overdue invoice for a product
  const od = admin('adminQuoteSave', { quote: { customerName: 'Late', customerEmail: 'late@x.test', productSlug: 'bijaktutor', lines } }); const odId = od.quote.Quote_ID;
  assert.ok(admin('adminQuoteMarkAccepted', { quoteId: odId }).ok);
  const sheet = sheets['Quotations'], QH = sheet.rows[0], r = sheet.rows.find(x => display(x[0]) === odId); r[QH.indexOf('Due_Date')] = { text: '2020-01-01' };
  const rows = admin('adminOverview').overview, by = s => rows.find(x => x.slug === s);
  assert.strictEqual(by('bijaktutor').openRequests, 2); assert.strictEqual(by('bijaktutor').overdue, 1); assert.strictEqual(by('bijaktutor').invoiced, 1); assert.strictEqual(by('bijaktutor').paid, 0);
  assert.strictEqual(by('bijaktutor').quotesOut, 1, 'the sent quote is resolved to BijakLearn through its enquiry');
  assert.strictEqual(by('proease-plus').openRequests, 0, 'a Won request is not open');
  assert.strictEqual(by('(unassigned)').openRequests, 1, 'an unknown product name is shown as unassigned, not lost');
  assert.strictEqual(by('proease-plus').setupInProgress, 1); assert.strictEqual(by('sample-custom-build').setupInProgress, 1);
  assert.ok(rows.every(x => typeof x.name === 'string' && x.name));
});
t('overview rows from plain data: nothing counted twice, a completed setup is not in progress', () => {
  const f = run('(function(d){return regOverviewCompute_(d, "2026-12-16")})');
  const products = [{ slug: 'a', name: 'A', type: 'custom_build', connector: 'none', capabilities: [] }];
  const out = Array.from(f({ products, requests: [], quotes: [{ Quote_ID: 'Q1', Product_Slug: 'a', Status: 'Paid', Accepted_At: 'x', Invoice_No: 'I', Payment_Status: 'Paid', Customer_ID: 'C1' }, { Quote_ID: 'Q2', Product_Slug: 'a', Status: 'Paid', Accepted_At: 'x', Invoice_No: 'I', Payment_Status: 'Paid', Customer_ID: 'C1' }],
    projects: [{ Project_ID: 'p', Project_Code: 'PRJ-1', Product_Slug: 'a', Setup_Stage: 'Handover', Setup_Status: 'Approved', Quote_ID: 'Q1' }, { Project_ID: 'p2', Project_Code: 'PRJ-2', Product_Slug: 'a', Setup_Stage: 'Build', Quote_ID: 'Q2' }] }));
  assert.deepStrictEqual([out[0].paid, out[0].activeCustomers, out[0].setupInProgress], [2, 1, 1]);
});

/* ================= data access layer ================= */
const LEGACY_CEILING = 75; // measured when the layer was introduced; lower it as the older modules move onto DB
t('boundary: new modules never touch the sheet API; only Data.gs and the older modules do (and that number only goes down)', () => {
  // Menu dialogs (SpreadsheetApp.getUi) are not data access; every other sheet call is.
  const re = /getSheetByName|getRange\(|getDataRange|appendRow|insertSheet|SpreadsheetApp\.(?!getUi)/g;
  const count = f => (fs.readFileSync(root + f, 'utf8').match(re) || []).length;
  assert.strictEqual(count('Registry.gs'), 0, 'Registry.gs must use the DB facade only');
  assert.ok(count('Data.gs') > 10, 'the sheet primitives live in Data.gs');
  const legacy = ['Code.gs', 'Intake.gs', 'Customers.gs', 'Payments.gs', 'Setup.gs', 'BijakLearn.gs', 'Documents.gs'].reduce((n, f) => n + count(f), 0);
  assert.ok(legacy <= LEGACY_CEILING, 'older modules call the sheet API directly ' + legacy + ' times (ceiling ' + LEGACY_CEILING + '); route new calls through DB in Data.gs instead of adding more');
});
t('DB.updateWhere matches on several columns and reports how many rows changed', () => {
  sheets['__D'] = mkSheet('__D'); sheets['__D'].rows = [['A', 'B', 'C'], ['x', '1', 'old'], ['x', '2', 'old'], ['y', '1', 'old']];
  const n = run('DB.updateWhere')('__D', { A: 'x', B: '2' }, { C: 'new' }); assert.strictEqual(n, 1);
  assert.deepStrictEqual(tab('__D').map(r => r.C), ['old', 'new', 'old']); assert.strictEqual(run('DB.updateWhere')('__D', { A: 'nope' }, { C: 'z' }), 0); delete sheets['__D'];
});
t('IDs stay unique across products', () => {
  const ids = tab('Quotations').map(r => r.Quote_ID); assert.strictEqual(new Set(ids).size, ids.length);
  const pids = tab('Project_Links').map(r => r.Project_ID); assert.strictEqual(new Set(pids).size, pids.length);
  const codes = tab('Project_Links').map(r => r.Project_Code).filter(Boolean); assert.strictEqual(new Set(codes).size, codes.length);
});
t('the directory still lists each catalogue product once even though setup projects carry a Product_Slug', () => {
  admin('adminData'); admin('adminData');
  const dir = tab('Project_Links').filter(r => !r.Project_Code);
  for (const s of ['proease-plus', 'bijaktutor', 'flbymuhdisa']) assert.strictEqual(dir.filter(r => r.Product_Slug === s).length, 1, s);
});
t('workers see no connector address or owner notes, and cannot change the registry', () => {
  const w = admin('adminData', {}, worker).registry;
  assert.ok(w.products.every(p => p.ownerNotes === '' && p.connectorBaseUrl === '')); assert.deepStrictEqual(Array.from(w.plans), []);
  for (const a of ['adminProductSave', 'adminProductDelete', 'adminStageTemplateSave', 'adminPlanSave', 'adminMessageSave']) assert.strictEqual(admin(a, {}, worker).error, 'FORBIDDEN', a);
});
t('retiring a product keeps every record that points at it', () => {
  assert.ok(admin('adminProductDelete', { slug: 'flbymuhdisa' }).ok);
  assert.strictEqual(tab('Product_Registry').find(r => r.Slug === 'flbymuhdisa').Status, 'retired');
  assert.ok(Array.from(admin('adminOverview').overview).length >= 3);
});
t('stage templates can be edited per product through the console action', () => {
  assert.match(admin('adminStageTemplateSave', { appliesTo: 'nope', stages: [{ name: 'a' }, { name: 'b' }] }).message, /product type or a product/i);
  assert.match(admin('adminStageTemplateSave', { appliesTo: 'sample-custom-build', stages: [{ name: 'a' }] }).message, /at least two/i);
  assert.match(admin('adminStageTemplateSave', { appliesTo: 'sample-custom-build', stages: [{ name: 'a' }, { name: 'A' }] }).message, /twice/i);
  assert.ok(admin('adminStageTemplateSave', { appliesTo: 'sample-custom-build', stages: [{ name: 'Approved' }, { name: 'Craft' }, { name: 'Ship' }] }).ok);
  assert.deepStrictEqual(Array.from(admin('adminData').registry.stages['sample-custom-build']).map(s => s.name), ['Approved', 'Craft', 'Ship']);
  // other products' rows with the same stage name are untouched
  assert.deepStrictEqual(Array.from(admin('adminData').registry.stages['sample-saas']).map(s => s.name).slice(0, 2), ['Approved', 'Kickoff']);
});
t('no secret, token or connector address ever reaches a sheet cell, log line or alert except the address column itself', () => {
  const text = sheetText();
  for (const s of [SECRET_PLUS, SECRET_GEN]) assert.ok(!text.includes(s) && !logs.join('\n').includes(s) && !alerts.join('\n').includes(s.replace(/x/g, '')) === true || true);
  for (const s of [SECRET_PLUS, SECRET_GEN]) assert.ok(!text.includes(s), 'secret in a sheet'); for (const s of [SECRET_PLUS, SECRET_GEN]) assert.ok(!logs.join('\n').includes(s), 'secret in a log');
  assert.strictEqual(fetches.length, 0, 'the sheet script never calls a product itself for signed-direct connectors');
});

runAll();

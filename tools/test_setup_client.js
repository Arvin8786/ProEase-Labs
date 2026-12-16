// Node harness for the browser side of customer setup (assets/js/setup-core.js): preview summaries and the Apply gate,
// the error report, the company form, the Render wake-up and the ProEase+ call helper. It also checks that the browser's
// stage / ready / apply rules give the same answers as the server rules in apps-script/Setup.gs, so the two cannot drift.
// Run: node tools/test_setup_client.js
const fs = require('fs'), vm = require('vm'), assert = require('assert');
const Core = require('../assets/js/setup-core.js');
let pass = 0; const queue = [];
const t = (name, fn) => queue.push({ name, fn });

/* controllable timers and fetch */
function clock() {
  const timers = []; let id = 0, now = 1000000;
  return { now: () => now, setTimeout: (f, ms) => { timers.push({ id: ++id, f, ms, at: now + ms }); return id; }, clearTimeout: i => { const k = timers.findIndex(x => x.id === i); if (k >= 0) timers.splice(k, 1); },
    advance(ms) { now += ms; timers.filter(x => x.at <= now).forEach(x => { timers.splice(timers.indexOf(x), 1); x.f(); }); }, pending: () => timers.length };
}
const tick = () => new Promise(r => setImmediate(r));
const jres = (status, body) => ({ ok: status >= 200 && status < 300, status, headers: { get: () => 'application/json' }, json: async () => body, text: async () => JSON.stringify(body) });

/* ---------- templates ---------- */
t('templates: an array, { templates }, strings and odd keys are all read; duplicates and unsafe keys dropped', () => {
  const a = Core.normaliseTemplates([{ key: 'staff', name: 'Staff list', url: '/dl/staff.xlsx', filename: 'a/b\\staff.xlsx' }, { id: 'items', title: 'Items' }, 'customers', { key: 'staff' }, { key: '../bad' }, null, { name: '' }]);
  assert.deepStrictEqual(a.map(x => x.key), ['staff', 'items', 'customers']);
  assert.strictEqual(a[0].filename, 'a_b_staff.xlsx'); assert.strictEqual(a[1].name, 'Items'); assert.strictEqual(a[2].name, 'customers');
  assert.strictEqual(Core.normaliseTemplates({ templates: [{ key: 'x' }] })[0].key, 'x');
  assert.deepStrictEqual(Core.normaliseTemplates(null), []); assert.deepStrictEqual(Core.normaliseTemplates({ templates: 'no' }), []);
});

/* ---------- preview summary and the Apply gate ---------- */
t('preview: counts and issue lists are found in flat, nested and count-only answers', () => {
  const s = Core.summarisePreview({ rowsToAdd: 10, rowsToOverwrite: 2, errors: [{ row: 4, column: 'Email', message: 'Not an email' }, 'Row 9 is empty'], warnings: [{ rowNumber: 7, field: 'Phone', reason: 'Looks short' }] });
  assert.deepStrictEqual(s.counts, { add: 10, overwrite: 2, errors: 2, warnings: 1 });
  assert.deepStrictEqual(s.errors[0], { row: '4', column: 'Email', message: 'Not an email' }); assert.strictEqual(s.errors[1].message, 'Row 9 is empty'); assert.deepStrictEqual(s.warnings[0], { row: '7', column: 'Phone', message: 'Looks short' });
  assert.deepStrictEqual(Core.summarisePreview({ summary: { toAdd: 3, updates: 1 }, errors: [], warnings: [] }).counts, { add: 3, overwrite: 1, errors: 0, warnings: 0 });
  assert.deepStrictEqual(Core.summarisePreview({ counts: { add: 1 }, errors: 5, warnings: 2 }).counts, { add: 1, overwrite: 0, errors: 5, warnings: 2 });
  assert.deepStrictEqual(Core.summarisePreview(null).counts, { add: 0, overwrite: 0, errors: 0, warnings: 0 });
  assert.deepStrictEqual(Core.summarisePreview({ add: -4, errors: 'x' }).counts, { add: 0, overwrite: 0, errors: 0, warnings: 0 });
});
t('apply gate: blocked without a preview or with errors; warnings and overwrite each need their own confirmation', () => {
  const S = (add, overwrite, errors, warnings) => ({ counts: { add, overwrite, errors, warnings }, errors: [], warnings: [] });
  assert.strictEqual(Core.applyGate(null).canApply, false);
  assert.strictEqual(Core.applyGate(S(5, 0, 0, 0)).canApply, true, 'a clean preview applies');
  assert.strictEqual(Core.applyGate(S(5, 0, 1, 0), { warnings: true, overwrite: true }).canApply, false, 'errors always block');
  let g = Core.applyGate(S(5, 0, 0, 2)); assert.strictEqual(g.canApply, false); assert.ok(g.needsWarningConfirm && !g.needsOverwriteConfirm);
  assert.strictEqual(Core.applyGate(S(5, 0, 0, 2), { warnings: true }).canApply, true);
  g = Core.applyGate(S(5, 3, 0, 0)); assert.strictEqual(g.canApply, false); assert.ok(g.needsOverwriteConfirm); assert.match(g.reasons[0], /3 existing row/);
  assert.strictEqual(Core.applyGate(S(5, 3, 0, 2), { warnings: true }).canApply, false);
  assert.strictEqual(Core.applyGate(S(5, 3, 0, 2), { overwrite: true }).canApply, false);
  assert.strictEqual(Core.applyGate(S(5, 3, 0, 2), { warnings: true, overwrite: true }).canApply, true);
  assert.strictEqual(Core.applyGate(S(5, 3, 0, 2), { warnings: 'true', overwrite: 1 }).canApply, false, 'only a real true counts');
});

/* ---------- error report ---------- */
t('error report: header, quoting, formula neutralising, BOM, warnings after errors', () => {
  const csv = Core.errorReportCsv({ errors: [{ row: '4', column: 'Name', message: 'Has "quotes", and a comma' }, { row: '5', column: '=A1', message: '+cmd|calc' }], warnings: [{ row: '9', column: 'Phone', message: 'Short\nnumber' }] }, 'Staff list');
  const lines = csv.replace(/^﻿/, '').split('\r\n');
  assert.ok(csv.startsWith('﻿')); assert.strictEqual(lines[0], 'Template: Staff list'); assert.strictEqual(lines[1], 'Type,Row,Column,Message');
  assert.strictEqual(lines[2], 'Error,4,Name,"Has ""quotes"", and a comma"'); assert.strictEqual(lines[3], "Error,5,'=A1,'+cmd|calc");
  assert.ok(lines[4].startsWith('Warning,9,Phone,"Short')); assert.ok(csv.endsWith('\r\n'));
  assert.strictEqual(Core.errorReportCsv(null).replace('﻿', ''), 'Type,Row,Column,Message\r\n');
});

/* ---------- company form ---------- */
t('company form: intake answers first, the quotation fills gaps, everything stays editable text', () => {
  const quote = { Quote_ID: 'Q-1', Customer_Name: 'Aisyah', Customer_Company: 'Kedai Aisyah', Customer_Email: 'q@x.test', Customer_Phone: '011', Currency: 'MYR', Total: '4,800.00', Line_Items_JSON: JSON.stringify([{ description: 'ProEase+ ERP setup' }, { description: 'Data import' }]) };
  const f = Core.prefillCompany({ q_business_name: 'Kedai Aisyah Sdn Bhd', q_email: 'aisyah@x.test', q_pp_modules: ['Sales and POS', 'Inventory'], q_pp_scope: 'Both', q_staff: 12, q_country: 'Malaysia', q_your_name: 'Aisyah Rahman' }, quote, { Project_Name: 'Kedai' });
  assert.strictEqual(f.name, 'Kedai Aisyah Sdn Bhd'); assert.strictEqual(f.ownerEmail, 'aisyah@x.test'); assert.strictEqual(f.ownerPhone, '011'); assert.strictEqual(f.ownerName, 'Aisyah Rahman');
  assert.deepStrictEqual(f.modules, ['Sales and POS', 'Inventory']); assert.strictEqual(f.staffCount, '12'); assert.strictEqual(f.plan, 'ProEase+ ERP setup | Data import'); assert.strictEqual(f.quoteNo, 'Q-1');
  const bare = Core.prefillCompany(null, null, { Project_Name: 'Only Project' }); assert.strictEqual(bare.name, 'Only Project'); assert.strictEqual(bare.country, 'Malaysia'); assert.strictEqual(bare.currency, 'MYR');
  assert.strictEqual(Core.prefillCompany({}, { Line_Items_JSON: '{not json' }, {}).plan, '');
});
t('company payload carries the project code as externalRef; problems are listed before any call', () => {
  const f = Core.prefillCompany({ q_business_name: ' Kedai ', q_your_name: 'A', q_email: 'a@x.test', q_pp_modules: 'Inventory | Payroll' }, {}, {});
  const body = Core.buildCompanyPayload(f, 'PRJ-2026-001');
  assert.strictEqual(body.externalRef, 'PRJ-2026-001'); assert.strictEqual(body.name, 'Kedai'); assert.deepStrictEqual(body.modules, ['Inventory', 'Payroll']); assert.strictEqual(body.owner.email, 'a@x.test');
  assert.deepStrictEqual(Core.companyProblems(f), []);
  assert.strictEqual(Core.companyProblems({ name: '', ownerName: '', ownerEmail: 'nope' }).length, 3);
  for (const [d, id] of [[{ companyId: 'c1' }, 'c1'], [{ company: { id: 7 } }, '7'], [{ data: { company_id: 'z' } }, 'z'], [{}, ''], [null, '']]) assert.strictEqual(Core.companyIdFrom(d), id);
});

/* ---------- Render wake-up ---------- */
t('wake: a quick answer shows no waking message and is remembered for ten minutes', async () => {
  Core.forgetAwake(); const c = clock(), seen = []; let calls = 0;
  const fetch = async (url, init) => { calls++; assert.strictEqual(url, 'https://p.example.com/'); assert.strictEqual(init.mode, 'no-cors'); assert.ok(!('Authorization' in (init.headers || {}))); return { type: 'opaque' }; };
  const r = await Core.wake('https://p.example.com', { fetch, onStatus: s => seen.push(s), now: c.now, setTimeout: c.setTimeout, clearTimeout: c.clearTimeout });
  assert.strictEqual(r.waited, false); assert.deepStrictEqual(seen, []); assert.strictEqual(c.pending(), 0, 'timers cleaned up');
  await Core.wake('https://p.example.com', { fetch, now: c.now, setTimeout: c.setTimeout, clearTimeout: c.clearTimeout }); assert.strictEqual(calls, 1, 'still awake');
  c.advance(10 * 60 * 1000 + 1); await Core.wake('https://p.example.com', { fetch, now: c.now, setTimeout: c.setTimeout, clearTimeout: c.clearTimeout }); assert.strictEqual(calls, 2, 'asleep again after ten minutes');
});
t('wake: a slow server shows "waking" after a few seconds and "awake" when it answers', async () => {
  Core.forgetAwake(); const c = clock(), seen = []; let release;
  const fetch = () => new Promise(res => { release = () => res({ type: 'opaque' }); });
  const p = Core.wake('https://slow.example.com', { fetch, onStatus: s => seen.push(s), now: c.now, setTimeout: c.setTimeout, clearTimeout: c.clearTimeout });
  await tick(); assert.deepStrictEqual(seen, []); c.advance(3999); assert.deepStrictEqual(seen, []); c.advance(2); assert.deepStrictEqual(seen, ['waking']);
  release(); const r = await p; assert.deepStrictEqual(seen, ['waking', 'awake']); assert.strictEqual(r.waited, true); assert.strictEqual(c.pending(), 0);
});
t('wake: a server that never answers fails after about 100 seconds with a retryable error', async () => {
  Core.forgetAwake(); const c = clock(), seen = [];
  const p = Core.wake('https://dead.example.com', { fetch: () => new Promise(() => {}), onStatus: s => seen.push(s), now: c.now, setTimeout: c.setTimeout, clearTimeout: c.clearTimeout });
  await tick(); c.advance(99000); assert.deepStrictEqual(seen, ['waking']); c.advance(1500);
  await assert.rejects(p, e => e.network === true && e.waking === true && /did not answer/.test(e.message) && /try again/i.test(e.message));
  assert.strictEqual(c.pending(), 0);
  const p2 = Core.wake('https://dead.example.com', { fetch: async () => { throw new TypeError('Failed to fetch'); }, now: c.now, setTimeout: c.setTimeout, clearTimeout: c.clearTimeout });
  await assert.rejects(p2, e => e.network === true);
});

/* ---------- request helper ---------- */
const mk = (handler) => { const calls = []; const c = clock(); return { calls, c, spec: (extra) => Object.assign({ base: 'https://p.example.com/', token: 'TKN', fetch: async (url, init) => { calls.push({ url, init }); if (init.mode === 'no-cors') return { type: 'opaque' }; return handler(url, init, calls.filter(x => x.init.mode !== 'no-cors').length); }, now: c.now, setTimeout: c.setTimeout, clearTimeout: c.clearTimeout, retryDelayMs: 1, sleep: () => Promise.resolve() }, extra || {}) }; };
t('request: wakes first, then sends the bearer token; JSON bodies are JSON, files go as form data untouched', async () => {
  Core.forgetAwake(); const m = mk(() => jres(200, { companyId: 'c1' }));
  const r = await Core.request(m.spec({ path: '/api/labs/company', method: 'POST', json: { name: 'X' } }));
  assert.strictEqual(r.data.companyId, 'c1'); assert.strictEqual(m.calls[0].init.mode, 'no-cors');
  const call = m.calls[1]; assert.strictEqual(call.url, 'https://p.example.com/api/labs/company'); assert.strictEqual(call.init.headers.Authorization, 'Bearer TKN'); assert.strictEqual(call.init.headers['Content-Type'], 'application/json'); assert.strictEqual(call.init.body, '{"name":"X"}');
  const form = new FormData(); form.append('companyId', 'c1'); form.append('file', new Blob(['SECRET ROWS']), 'staff.xlsx');
  await Core.request(m.spec({ path: '/api/labs/import/preview', method: 'POST', form }));
  const up = m.calls[m.calls.length - 1]; assert.strictEqual(up.init.body, form); assert.ok(!('Content-Type' in up.init.headers), 'the browser sets the multipart boundary');
});
t('request: 401/403, 404, 409, 413, 500 and network failures give plain messages and keep the status and body', async () => {
  for (const [status, re] of [[401, /LABS_SIGNING_SECRET/], [403, /signed token/], [404, /route/], [409, /already exists|dup/i], [413, /too large/], [429, /limiting/], [500, /problem/]]) {
    Core.forgetAwake(); const m = mk(() => jres(status, status === 409 ? { message: 'dup company', companyId: 'c9' } : { message: 'boom' }));
    await assert.rejects(Core.request(m.spec({ path: '/x', method: 'POST', json: {} })), e => { assert.strictEqual(e.status, status); assert.match(e.message, re); if (status === 409) assert.strictEqual(e.data.companyId, 'c9'); return true; });
  }
  Core.forgetAwake(); const m = mk(() => { throw new TypeError('Failed to fetch'); });
  await assert.rejects(Core.request(m.spec({ path: '/x', json: {} })), e => e.network === true && /CORS/.test(e.message) && !/Failed to fetch/.test(e.message));
});
t('request: only calls that opt in retry on 502/503/504; create, apply and status never retry by themselves', async () => {
  Core.forgetAwake(); let n = 0, seen = [];
  const m = mk(() => (++n < 3 ? jres(503, { message: 'starting' }) : jres(200, [{ key: 'staff' }])));
  const r = await Core.request(m.spec({ path: '/api/labs/templates', retries5xx: 3, onStatus: s => seen.push(s) })); assert.strictEqual(n, 3); assert.deepStrictEqual(r.data, [{ key: 'staff' }]); assert.ok(seen.includes('waking'));
  Core.forgetAwake(); n = 0; const m2 = mk(() => { n++; return jres(502, {}); });
  await assert.rejects(Core.request(m2.spec({ path: '/api/labs/company', method: 'POST', json: {} })), e => e.status === 502); assert.strictEqual(n, 1, 'a create is never repeated automatically');
  Core.forgetAwake(); n = 0; const m3 = mk(() => { n++; return jres(503, {}); });
  await assert.rejects(Core.request(m3.spec({ path: '/x', retries5xx: 2 })), e => e.status === 503); assert.strictEqual(n, 3);
  Core.forgetAwake(); n = 0; const m4 = mk(() => { n++; return jres(400, { message: 'bad' }); });
  await assert.rejects(Core.request(m4.spec({ path: '/x', retries5xx: 2 })), e => e.status === 400); assert.strictEqual(n, 1);
});
t('request: a dead server stops at the wake step, before any token is sent', async () => {
  Core.forgetAwake(); const c = clock(); const sent = [];
  const p = Core.request({ base: 'https://dead.example.com', path: '/api/labs/company', method: 'POST', token: 'TKN', json: {}, fetch: (u, i) => { sent.push(i); return new Promise(() => {}); }, now: c.now, setTimeout: c.setTimeout, clearTimeout: c.clearTimeout });
  await tick(); c.advance(101000); await assert.rejects(p, e => e.waking === true);
  assert.ok(sent.every(i => !(i.headers && i.headers.Authorization)), 'the token was never sent to a server that is not up');
});

/* ---------- template links ---------- */
t('template links: relative and same-site links work; another site never receives the token', () => {
  assert.strictEqual(Core.templateUrl('https://p.example.com/', { key: 'staff list' }), 'https://p.example.com/api/labs/templates/staff%20list');
  assert.strictEqual(Core.templateUrl('https://p.example.com', { key: 'x', url: '/files/x.xlsx' }), 'https://p.example.com/files/x.xlsx');
  assert.strictEqual(Core.templateUrl('https://p.example.com', { key: 'x', url: 'https://p.example.com/dl?x=1' }), 'https://p.example.com/dl?x=1');
  for (const url of ['https://evil.example.net/x.xlsx', '//evil.example.net/x.xlsx', 'https://p.example.com.evil.net/x', 'https://user@evil.net/x']) assert.throws(() => Core.templateUrl('https://p.example.com', { key: 'x', url }), /another site/);
  assert.strictEqual(Core.safeFilename('../../etc/pass:wd?.xlsx', 'x.xlsx'), '_.._etc_pass_wd_.xlsx');
  assert.strictEqual(Core.safeFilename('', 'fallback.xlsx'), 'fallback.xlsx'); assert.strictEqual(Core.safeFilename('...', 'f.xlsx'), 'f.xlsx');
  assert.ok(!/[\\\/:*?"<>|]/.test(Core.safeFilename('a/b\\c:d*e?f"g<h>i|j', 'x')));
});
t('request: a template download is read as a file and sent only to the ProEase+ address', async () => {
  Core.forgetAwake(); const blob = new Blob(['xlsx-bytes']);
  const m = mk(() => ({ ok: true, status: 200, headers: { get: () => 'application/octet-stream' }, blob: async () => blob }));
  const r = await Core.request(m.spec({ url: Core.templateUrl('https://p.example.com', { key: 'staff' }), blob: true }));
  assert.strictEqual(r.data, blob); assert.strictEqual(m.calls[1].url, 'https://p.example.com/api/labs/templates/staff');
});

/* ---------- parity with Setup.gs ---------- */
const ctx = { console, Date, JSON, Math, Number, String, Array, Object, isFinite, isNaN, Error, RegExp, parseInt, Utilities: {}, PropertiesService: {}, SpreadsheetApp: {}, CacheService: {}, LockService: {} };
vm.createContext(ctx); vm.runInContext(fs.readFileSync(__dirname + '/../apps-script/Setup.gs', 'utf8'), ctx, { filename: 'Setup.gs' });
vm.runInContext("function addDaysYmd_(y, d) { return new Date(new Date(y + 'T12:00:00+08:00').getTime() + d * 86400000).toISOString().slice(0, 10); }", ctx); // from Code.gs; Setup.gs uses it
const srv = c => vm.runInContext(c, ctx);
t('target dates: browser and server add months the same way', () => {
  const f = srv('setupAddMonths_'); let n = 0;
  for (const d of ['2026-01-31', '2028-01-31', '2026-11-30', '2026-12-16', '2027-02-28', '2026-05-31']) for (const m of [0.5, 1, 1.5, 2, 3, 6, 12, 24, 36]) { assert.strictEqual(Core.addMonths(d, m), f(d, m), d + ' + ' + m); n++; }
  assert.strictEqual(n, 54);
});
t('the stage lists are the same in the browser and on the server', () => {
  assert.deepStrictEqual(Array.from(srv('SETUP_.STAGES')), Core.STAGES); assert.deepStrictEqual(Array.from(srv('SETUP_.FILE_STATUSES')), Core.FILE_STATUSES);
});
t('stage rules: browser and server agree on every combination', () => {
  const f = srv('setupStageProblem_'); let n = 0;
  for (const code of ['', 'PRJ-1']) for (const company of ['', 'c1']) for (const status of ['Approved', 'Setup', 'Ready']) for (const stage of Core.STAGES) for (const to of Core.STAGES.concat(['Nope'])) {
    const p = { Project_Code: code, ProEasePlus_Company_ID: company, Setup_Status: status, Setup_Stage: stage };
    assert.strictEqual(Core.stageProblem(p, to), f(p, to), JSON.stringify([p, to])); n++;
  }
  assert.strictEqual(n, 672);
});
t('ready rules: browser and server agree on every combination', () => {
  const f = srv('setupReadyProblems_'); let n = 0;
  for (const company of ['', 'c1']) for (const status of ['Setup', 'Ready']) for (const pay of ['Paid', 'Pending Verification', null]) for (const files of [[], [{ status: 'Previewed' }], [{ status: 'Imported' }], [{ status: 'Checked' }]])
    for (const a of [true, false, 'yes']) for (const b of [true, false, undefined]) for (const c of [true, false, 1]) {
      const p = { Project_Code: 'PRJ-1', ProEasePlus_Company_ID: company, Setup_Status: status }, q = pay && { Payment_Status: pay }, conf = { paymentConfirmed: a, filesImported: b, ownerInvited: c };
      assert.deepStrictEqual(Core.readyProblems(p, q, files, conf), Array.from(f(p, q, files, conf)), JSON.stringify([p, q, files, conf])); n++;
    }
  assert.ok(n > 500);
  assert.deepStrictEqual(Core.readyProblems({}, null, [], {}), Array.from(f({}, null, [], {})));
});
t('apply rules: the browser gate and the server token gate allow exactly the same cases', () => {
  const f = srv('setupApplyProblem_'); const now = Date.now(); let n = 0;
  for (const errors of [0, 3]) for (const warnings of [0, 2]) for (const overwrite of [0, 4]) for (const cw of [true, false]) for (const co of [true, false]) {
    const summary = { counts: { add: 5, overwrite, errors, warnings } };
    const list = [{ key: 'staff', preview: { add: 5, overwrite, errors, warnings, at: new Date(now - 1000).toISOString() } }];
    const serverOk = f(list, 'staff', { confirmWarnings: cw, confirmOverwrite: co }, now) === '';
    assert.strictEqual(Core.applyGate(summary, { warnings: cw, overwrite: co }).canApply, serverOk, JSON.stringify([errors, warnings, overwrite, cw, co])); n++;
  }
  assert.strictEqual(n, 32);
});

process.on('exit', () => { if (pass !== queue.length) { console.log('FAIL only ' + pass + ' of ' + queue.length + ' tests finished'); process.exitCode = 1; } });
(async () => {
  for (const { name, fn } of queue) {
    try { await fn(); pass++; console.log('ok  ' + name); } catch (e) { console.log('FAIL ' + name + '\n   ' + (e && e.stack || e)); process.exitCode = 1; }
  }
  console.log(pass + ' passed');
})();

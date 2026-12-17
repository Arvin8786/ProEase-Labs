// Node harness for the browser side of customer setup (assets/js/setup-core.js): preview summaries and the Apply gate,
// the error report, the company form, the Render wake-up and the ProEase+ call helper. It also checks that the browser's
// stage / ready / apply rules give the same answers as the server rules in apps-script/Setup.gs, so the two cannot drift.
// Run: node tools/test_setup_client.js
const fs = require('fs'), vm = require('vm'), assert = require('assert');
const Core = require('../assets/js/setup-core.js');
const Mock = require('./mock_proease_plus.js');
const crypto = require('crypto');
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
const realList = { country: 'MY', templates: [
  { id: 'company', label: 'Company details', description: 'Name, registration.', schemaVersion: 1, keyHeader: 'Row', columns: [{ header: 'Row', type: 'text', required: true }], fileName: 'proease-company-template.xlsx', fileBase64: Buffer.from('x').toString('base64') },
  { id: 'leaveBalances', label: 'Leave balances', description: '', schemaVersion: 1, keyHeader: 'Staff ID', columns: [], fileName: 'a/b\\leave.xlsx' },
  { id: 'company', label: 'Dup' }, { id: '../bad' }, null, { label: 'no id' }] };
t('templates: the ProEase+ list ({ country, templates }) is read; ids become checklist keys; duplicates and unsafe ids dropped', () => {
  const a = Core.normaliseTemplates(realList);
  assert.deepStrictEqual(a.map(x => x.key), ['company', 'leaveBalances']);
  assert.strictEqual(a[0].name, 'Company details'); assert.strictEqual(a[0].keyHeader, 'Row'); assert.strictEqual(a[0].fileName, 'proease-company-template.xlsx'); assert.ok(a[0].fileBase64);
  assert.strictEqual(a[1].fileName, 'a_b_leave.xlsx'); assert.strictEqual(a[1].fileBase64, '');
  assert.deepStrictEqual(Core.normaliseTemplates(null), []); assert.deepStrictEqual(Core.normaliseTemplates({ templates: 'no' }), []);
});
t('templates: the file in the list becomes a downloadable blob; the ?id= address is on the ProEase+ server', () => {
  const b = Core.base64ToBlob(Buffer.from('xlsx-bytes').toString('base64')); assert.strictEqual(b.size, 10); assert.match(b.type, /spreadsheetml/);
  assert.strictEqual(Core.templateUrl('https://p.example.com/', 'leaveBalances'), 'https://p.example.com/api/labs/templates?id=leaveBalances');
  assert.strictEqual(Core.templateUrl('https://p.example.com', 'a b'), 'https://p.example.com/api/labs/templates?id=a%20b');
});

/* ---------- preview summary and the Apply gate ---------- */
const realPreview = () => ({ previewId: 'PV123_abcdefghijkl', expiresAt: '2026-12-16T10:30:00Z', saved: false,
  totals: { add: 10, overwrite: 2, unchanged: 1, errors: 1, fileErrors: 0 }, needsConfirm: true, canApply: false,
  files: [
    { fileName: 'staff.xlsx', templateId: 'staff', label: 'Staff records', fileErrors: [], warnings: ['Row 4: the phone number looks short.'], counts: { add: 8, overwrite: 2, unchanged: 0, errors: 1 },
      rows: [{ row: 3, key: 'EMP002', action: 'error', errors: [{ column: 'Email', message: 'Not an email: nope' }], changes: [] }, { row: 4, key: 'EMP003', action: 'overwrite', errors: [], changes: [{ column: 'Name', before: 'A', after: 'B' }] }], rowsTruncated: false, reportPath: '/api/labs/import/report?id=PV123&template=staff' },
    { fileName: 'products.xlsx', templateId: 'products', label: 'Products', fileErrors: [], warnings: [], counts: { add: 2, overwrite: 0, unchanged: 1, errors: 0 }, rows: [], rowsTruncated: true }
  ], unreadableFiles: [] });
t('preview: the real shape (previewId, totals, files, rows, warnings) is read; counts add up per the server', () => {
  const s = Core.summarisePreview(realPreview());
  assert.strictEqual(s.previewId, 'PV123_abcdefghijkl'); assert.strictEqual(s.needsConfirm, true); assert.strictEqual(s.canApply, false);
  assert.deepStrictEqual(s.counts, { add: 10, overwrite: 2, unchanged: 1, errors: 1, warnings: 1, fileErrors: 0 });
  assert.strictEqual(s.files.length, 2); assert.strictEqual(s.files[0].rows[0].errors[0].column, 'Email'); assert.strictEqual(s.files[0].warnings[0], 'Row 4: the phone number looks short.'); assert.strictEqual(s.files[1].rowsTruncated, true);
  const r = Core.previewRecord(s);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(r)), { previewId: 'PV123_abcdefghijkl', canApply: false, fileErrors: 0, unreadable: 0, files: [{ template: 'staff', name: 'Staff records', add: 8, overwrite: 2, errors: 1, warnings: 1 }, { template: 'products', name: 'Products', add: 2, overwrite: 0, errors: 0, warnings: 0 }] });
  assert.ok(!JSON.stringify(r).includes('EMP002') && !JSON.stringify(r).includes('staff.xlsx') && !JSON.stringify(r).includes('Not an email'), 'only counts go to the sheet');
});
t('preview: file errors and unreadable files count as problems and block Apply', () => {
  const raw = realPreview(); raw.totals = { add: 3, overwrite: 0, unchanged: 0, errors: 0, fileErrors: 1 }; raw.files = [{ fileName: 'x.xlsx', templateId: 'staff', label: 'Staff records', fileErrors: ['The header row does not match.'], warnings: [], counts: { add: 0, overwrite: 0, unchanged: 0, errors: 0 }, rows: [] }];
  raw.unreadableFiles = [{ fileName: 'notes.xlsx', error: 'This file is not one of the ProEase+ templates.' }]; raw.canApply = false;
  const s = Core.summarisePreview(raw); assert.strictEqual(s.counts.errors, 2); assert.strictEqual(s.counts.fileErrors, 2); assert.strictEqual(Core.applyGate(s, { overwrite: true, warnings: true }).canApply, false);
  assert.deepStrictEqual(Core.summarisePreview(null).counts, { add: 0, overwrite: 0, unchanged: 0, errors: 0, warnings: 0, fileErrors: 0 });
  assert.deepStrictEqual(Core.summarisePreview({ totals: { add: -4, errors: 'x' } }).counts.add, 0);
});
t('apply gate: blocked without a preview or with errors; warnings and overwrite each need their own tick', () => {
  const S = (add, overwrite, errors, warnings, canApply) => ({ previewId: 'P', canApply: canApply === undefined ? (errors === 0 && add + overwrite > 0) : canApply, counts: { add, overwrite, errors, warnings } });
  assert.strictEqual(Core.applyGate(null).canApply, false); assert.strictEqual(Core.applyGate({ counts: { add: 1, overwrite: 0, errors: 0, warnings: 0 }, canApply: true }).canApply, false, 'no preview ID, no apply');
  assert.strictEqual(Core.applyGate(S(5, 0, 0, 0)).canApply, true, 'a clean preview applies');
  assert.strictEqual(Core.applyGate(S(5, 0, 1, 0), { warnings: true, overwrite: true }).canApply, false, 'errors always block');
  assert.strictEqual(Core.applyGate(S(0, 0, 0, 0)).canApply, false, 'nothing to save');
  assert.strictEqual(Core.applyGate(S(5, 0, 0, 0, false)).canApply, false, 'the server said no');
  let g = Core.applyGate(S(5, 0, 0, 2)); assert.strictEqual(g.canApply, false); assert.ok(g.needsWarningConfirm && !g.needsOverwriteConfirm);
  assert.strictEqual(Core.applyGate(S(5, 0, 0, 2), { warnings: true }).canApply, true);
  g = Core.applyGate(S(5, 3, 0, 0)); assert.strictEqual(g.canApply, false); assert.ok(g.needsOverwriteConfirm); assert.match(g.reasons[0], /3 existing row/);
  assert.strictEqual(Core.applyGate(S(5, 3, 0, 2), { warnings: true }).canApply, false);
  assert.strictEqual(Core.applyGate(S(5, 3, 0, 2), { overwrite: true }).canApply, false);
  assert.strictEqual(Core.applyGate(S(5, 3, 0, 2), { warnings: true, overwrite: true }).canApply, true);
  assert.strictEqual(Core.applyGate(S(5, 3, 0, 2), { warnings: 'true', overwrite: 1 }).canApply, false, 'only a real true counts');
});
t('apply body: { previewId, confirm, allOrNothing }; confirm is true only after the explicit overwrite tick', () => {
  const s = { previewId: 'PV1', counts: { overwrite: 2 } };
  assert.deepStrictEqual(Core.applyBody(s, { overwrite: false }), { previewId: 'PV1', confirm: false, allOrNothing: true });
  assert.deepStrictEqual(Core.applyBody(s, { overwrite: true }), { previewId: 'PV1', confirm: true, allOrNothing: true });
  assert.strictEqual(Core.applyBody(s, { overwrite: 'yes' }).confirm, false); assert.strictEqual(Core.applyBody(s, undefined).confirm, false);
  assert.deepStrictEqual(Object.keys(Core.applyBody(s, {})).sort(), ['allOrNothing', 'confirm', 'previewId'], 'never the files again');
});
t('apply failures: confirm_required, has_errors, stale_preview, no_preview, already_applied are told apart', () => {
  const e = (status, code, more) => ({ status, data: Object.assign({ error: 'server text', code }, more || {}), message: 'm' });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(Core.applyFailure(e(409, 'confirm_required', { overwrite: 3 })))), { kind: 'confirm', message: 'server text', overwrite: 3 });
  assert.strictEqual(Core.applyFailure(e(422, 'has_errors')).kind, 'has_errors');
  assert.strictEqual(Core.applyFailure(e(409, 'stale_preview')).kind, 'preview_again'); assert.match(Core.applyFailure(e(409, 'stale_preview')).message, /preview the files again/i);
  const np = Core.applyFailure(e(404, 'no_preview')); assert.strictEqual(np.kind, 'preview_again'); assert.match(np.message, /30 minutes/); assert.match(np.message, /restart/); assert.match(np.message, /preview the files again/i);
  assert.strictEqual(Core.applyFailure(e(409, 'already_applied')).kind, 'applied_already');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(Core.applyFailure({ status: 500, message: 'boom', data: {} }))), { kind: 'other', message: 'boom' });
  const r = Core.applyResults({ applied: true, results: [{ templateId: 'staff', label: 'Staff', status: 'applied', written: 15 }, { templateId: 'products', written: 4, failed: 1 }] });
  assert.strictEqual(r.saved, 19); assert.strictEqual(r.applied, true); assert.strictEqual(Core.applyResults({ applied: false, results: [] }).saved, 0); assert.strictEqual(Core.applyResults(null).applied, false);
});

/* ---------- problem list ---------- */
t('problem list: header, quoting, formula neutralising, BOM, file errors and unreadable files', () => {
  const s = Core.summarisePreview(realPreview()); s.files[0].rows[0].errors[0].message = 'Has "quotes", and a comma'; s.files[0].rows.push({ row: 5, key: '=A1', action: 'error', errors: [{ column: '+cmd', message: '@x' }], changes: [] });
  s.files[1].fileErrors = ['Bad header']; s.unreadable = [{ fileName: 'n.xlsx', error: 'Not a template' }];
  const csv = Core.errorReportCsv(s), lines = csv.replace(/^﻿/, '').split('\r\n');
  assert.ok(csv.startsWith('﻿')); assert.strictEqual(lines[0], 'File,Template,Type,Row,Key,Column,Message');
  assert.ok(lines.includes('staff.xlsx,Staff records,Error,3,EMP002,Email,"Has ""quotes"", and a comma"'));
  assert.ok(lines.includes("staff.xlsx,Staff records,Error,5,'=A1,'+cmd,'@x")); assert.ok(lines.includes('products.xlsx,Products,File error,,,,Bad header'));
  assert.ok(lines.some(l => l.startsWith('staff.xlsx,Staff records,Warning,,,,'))); assert.ok(lines.includes('n.xlsx,,Unreadable file,,,,Not a template')); assert.ok(csv.endsWith('\r\n'));
  assert.strictEqual(Core.errorReportCsv(null).replace('﻿', ''), 'File,Template,Type,Row,Key,Column,Message\r\n');
});

/* ---------- company form ---------- */
t('company form: dropdown ids are exactly the ProEase+ ones', () => {
  assert.deepStrictEqual(Core.PRESETS.map(x => x.id), ['cafe', 'restaurant', 'hawker', 'grocery', 'supermarket', 'generalRetail', 'generalTrading']);
  assert.deepStrictEqual(Core.SIZE_TIERS.map(x => x.id), ['starter', 'small', 'growing', 'chain']);
  assert.deepStrictEqual(Core.PLANS.map(x => x.id), ['erp', 'hrm', 'both']); assert.deepStrictEqual(Core.COUNTRIES.map(x => x.id), ['MY', 'SG']);
  assert.strictEqual(Core.PRESETS[0].label, 'Café or coffee shop'); assert.strictEqual(Core.SIZE_TIERS[3].label, 'Chain or large');
});
t('company form: intake answers prefill only where they clearly map; the rest stays blank', () => {
  const quote = { Quote_ID: 'Q-1', Customer_Name: 'Aisyah', Customer_Company: 'Kedai Aisyah', Customer_Email: 'Q@X.test' };
  const f = Core.prefillCompany({ q_business_name: 'Kedai Aisyah Sdn Bhd', q_reg_no: '202301012345', q_email: 'aisyah@x.test', q_pp_scope: 'Both ERP and HRM', q_country: 'Malaysia', q_pp_industry: 'A small café', q_outlets: '3', q_your_name: 'Aisyah Rahman' }, quote, { Project_Name: 'Kedai' });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(f)), { businessName: 'Kedai Aisyah Sdn Bhd', loginCode: '', registrationNumber: '202301012345', country: 'MY', industryPreset: 'cafe', industryAddOns: [], sizeTier: '', plan: 'both', plannedBranches: '3', ownerName: 'Aisyah Rahman', ownerEmail: 'aisyah@x.test', seatLimit: '', extraSeats: '' });
  const bare = Core.prefillCompany(null, quote, { Project_Name: 'Only Project' });
  assert.strictEqual(bare.businessName, 'Kedai Aisyah'); assert.strictEqual(bare.ownerEmail, 'Q@X.test');
  for (const k of ['registrationNumber', 'country', 'industryPreset', 'sizeTier', 'plan', 'plannedBranches']) assert.strictEqual(bare[k], '', k + ' stays blank when nothing maps');
  assert.strictEqual(Core.prefillCompany({ q_country: 'Singapore' }, {}, {}).country, 'SG');
  assert.strictEqual(Core.prefillCompany({ q_country: 'Thailand' }, {}, {}).country, ''); assert.strictEqual(Core.prefillCompany({ q_outlets: '500' }, {}, {}).plannedBranches, '');
  assert.strictEqual(Core.prefillCompany({ q_pp_scope: 'ERP only' }, {}, {}).plan, 'erp'); assert.strictEqual(Core.prefillCompany({ q_pp_scope: 'HRM payroll' }, {}, {}).plan, 'hrm');
  assert.strictEqual(Core.prefillCompany({ q_pp_industry: 'Hawker stall' }, {}, {}).industryPreset, 'hawker'); assert.strictEqual(Core.prefillCompany({ q_pp_industry: 'Spaceship repair' }, {}, {}).industryPreset, '');
});
const goodForm = () => ({ businessName: ' Kedai Aisyah ', loginCode: ' kedai01 ', registrationNumber: '202301012345', country: 'MY', industryPreset: 'cafe', industryAddOns: ['grocery'], sizeTier: 'small', plan: 'both', plannedBranches: '2', ownerName: 'Aisyah', ownerEmail: ' Aisyah@X.test ', seatLimit: '20', extraSeats: '' });
t('company payload has exactly the documented fields, with the project code; problems are listed before any call', () => {
  const body = Core.buildCompanyPayload(goodForm(), 'PRJ-2026-001');
  assert.deepStrictEqual(Object.keys(body).sort(), ['businessName', 'country', 'industryAddOns', 'industryPreset', 'labsProjectCode', 'loginCode', 'ownerEmail', 'ownerName', 'plan', 'plannedBranches', 'registrationNumber', 'seatLimit', 'sizeTier']);
  assert.strictEqual(body.loginCode, 'KEDAI01', 'capital letters, trimmed'); assert.strictEqual(body.labsProjectCode, 'PRJ-2026-001'); assert.strictEqual(body.businessName, 'Kedai Aisyah'); assert.strictEqual(body.ownerEmail, 'aisyah@x.test'); assert.strictEqual(body.seatLimit, 20); assert.strictEqual(body.plannedBranches, 2); assert.deepStrictEqual(body.industryAddOns, ['grocery']);
  assert.deepStrictEqual(Core.companyProblems(goodForm()), []);
  const bad = (o) => Core.companyProblems(Object.assign(goodForm(), o)).join(' ');
  assert.match(bad({ businessName: '' }), /business name/i); assert.match(bad({ country: '' }), /country/i); assert.match(bad({ country: 'TH' }), /country/i);
  assert.match(bad({ registrationNumber: '12' }), /SSM/); assert.match(bad({ country: 'SG', registrationNumber: '' }), /UEN/);
  assert.match(bad({ industryPreset: '' }), /industry/i); assert.match(bad({ industryPreset: 'spaceship' }), /industry/i);
  assert.match(bad({ industryAddOns: ['cafe'] }), /extra industry/i); assert.match(bad({ industryAddOns: ['x'] }), /extra industry/i); assert.match(bad({ industryAddOns: ['grocery', 'hawker', 'restaurant', 'supermarket', 'generalRetail', 'generalTrading', 'cafe'] }), /at most 6/);
  assert.match(bad({ sizeTier: '' }), /size/i); assert.match(bad({ plan: 'all' }), /plan/i);
  for (const v of ['', '-1', '201', 'many']) assert.match(bad({ plannedBranches: v }), /0 to 200/, v);
  assert.strictEqual(Core.companyProblems(Object.assign(goodForm(), { plannedBranches: '0' })).length, 0); assert.strictEqual(Core.companyProblems(Object.assign(goodForm(), { plannedBranches: '200' })).length, 0);
  assert.strictEqual(bad({ loginCode: '' }), '', 'a blank login code is fine: ProEase+ makes one'); assert.ok(!('loginCode' in Core.buildCompanyPayload(Object.assign(goodForm(), { loginCode: '' }), 'PRJ-2026-001')), 'blank code is not sent');
  for (const v of ['AB', 'ABC', 'ABCDEFGHIJK', 'KEDAI 01', 'KEDAI-01']) assert.match(bad({ loginCode: v }), /4 to 10/, v);
  for (const v of ['ABCD', 'abcdefghij', 'K1']) if (v.length >= 4) assert.strictEqual(bad({ loginCode: v }), '', v);
  assert.match(bad({ ownerName: '' }), /owner name/i); assert.match(bad({ ownerEmail: 'nope' }), /owner email/i); assert.strictEqual(bad({ ownerEmail: '' }), '', 'owner email is optional');
  assert.match(bad({ seatLimit: '0' }), /seat/i); assert.match(bad({ extraSeats: '-1' }), /seat/i);
});
t('login code: suggested from the business name, letters and numbers only, editable', () => {
  const f = Core.suggestLoginCode;
  assert.strictEqual(f('Kedai Aisyah Sdn Bhd'), 'KEDAIAISYA'); assert.strictEqual(f('Lim & Sons Trading'), 'LIMSONS'); assert.strictEqual(f('Café Bunga Raya Enterprise'), 'CAFEBUNGAR');
  assert.strictEqual(f('7-Eleven Cheras'), '7ELEVENCHE'); assert.strictEqual(f('A'), ''); assert.strictEqual(f('Ab'), ''); assert.strictEqual(f('Abc'), ''); assert.strictEqual(f(''), ''); assert.strictEqual(f(null), '');
  for (const n of ['Kedai Aisyah Sdn Bhd', 'Pasar Raya Mega Jaya Berhad', '日本語 Shop', '  <script>x</script> Mart ']) { const c = f(n); assert.ok(c === '' || /^[A-Z0-9]{4,10}$/.test(c), n + ' => ' + c); assert.strictEqual(Core.loginCodeProblem(c) === '', c !== ''); }
  assert.strictEqual(Core.loginCodeProblem('KEDAI01'), ''); assert.strictEqual(Core.loginCodeProblem('a'.repeat(11)).length > 0, true); assert.strictEqual(Core.loginCodeProblem('abc').length > 0, true); assert.strictEqual(Core.loginCodeProblem('').length, 0);
});
t('owner access: only a secure link is accepted; nothing else becomes something to click', () => {
  assert.deepStrictEqual(JSON.parse(JSON.stringify(Core.ownerAccess({ loginCode: 'KEDAI01', ownerUsername: 'aisyah', ownerActivation: { code: 'A1B2C3', expiresAt: '2027-01-01T00:00:00Z', url: 'https://app.example.com/activate?t=1' } }))), { link: 'https://app.example.com/activate?t=1', activationCode: 'A1B2C3', expiresAt: '2027-01-01T00:00:00Z', loginCode: 'KEDAI01', username: 'aisyah' });
  for (const bad of ['javascript:alert(1)', 'http://app.example.com/a', 'data:text/html,x', 'https://user:pw@app.example.com/a', '', null, 'not a url']) assert.strictEqual(Core.ownerAccess({ ownerActivation: { url: bad } }).link, '', String(bad));
  const none = JSON.parse(JSON.stringify(Core.ownerAccess(null))); assert.strictEqual(none.link, ''); assert.strictEqual(none.activationCode, ''); assert.strictEqual(none.loginCode, '');
});
t('seats: allowed, used, adds and over by are read from the preview (top level, totals or the staff file)', () => {
  const base = realPreview();
  assert.strictEqual(Core.summarisePreview(base).seats, null, 'absent when ProEase+ sends none');
  const a = JSON.parse(JSON.stringify(Core.summarisePreview(Object.assign(base, { seats: { allowed: 5, used: 3, adds: 4, over: 2 } })).seats)); assert.deepStrictEqual(a, { allowed: 5, used: 3, adds: 4, over: 2 });
  const b = realPreview(); b.files[0].seats = { allowed: 10, used: 2, adds: 3 }; assert.deepStrictEqual(JSON.parse(JSON.stringify(Core.summarisePreview(b).seats)), { allowed: 10, used: 2, adds: 3, over: 0 });
  const c = realPreview(); c.files[0].seats = { allowed: 2, used: 2, adds: 3 }; assert.strictEqual(Core.summarisePreview(c).seats.over, 3);
  assert.ok(!JSON.stringify(Core.previewRecord(Core.summarisePreview(a === null ? base : realPreview()))).includes('seats'), 'seat detail is not sent to the sheet');
});
t('company result: 201 and a 200 repeat are both success with the same company ID', () => {
  const a = Core.companyResult({ status: 201, data: { companyId: 'cmp1', created: true, status: 'setup', ownerStaffId: 'EXE0001', loginCode: 'KEDAI01', ownerUsername: 'aisyah', ownerActivation: { code: 'A1B2C3', url: 'https://app.example.com/activate?t=1' } } });
  const b = Core.companyResult({ status: 200, data: { companyId: 'cmp1', created: false, status: 'setup', ownerStaffId: 'EXE0001', note: 'The company already exists. To give the owner a new link, call labs:restoreOwner.' } });
  assert.strictEqual(a.companyId, 'cmp1'); assert.strictEqual(a.created, true); assert.strictEqual(a.repeat, false);
  assert.strictEqual(b.companyId, 'cmp1'); assert.strictEqual(b.created, false); assert.strictEqual(b.repeat, true); assert.strictEqual(b.ownerStaffId, 'EXE0001'); assert.ok(a.access.link); assert.strictEqual(b.access.link, ''); assert.match(b.note, /restoreOwner/);
  assert.strictEqual(Core.companyResult({ status: 200, data: {} }).companyId, '');
});
t('company summary: counts per master file and history are read, with no other fields', () => {
  const s = Core.summariseCompany({ status: 'setup', stage: 'Data import', expectedDate: '2027-03-16', contactLine: 'Call us', counts: { staff: 12, products: 'x', locations: -2 }, history: [{ templateId: 'staff', label: 'Staff', status: 'applied', at: '2026-12-16', written: 12, added: 10, overwritten: 2, errorRows: 0, secret: 'x' }], ownerEmail: 'a@b.c' });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(s.counts)), { staff: 12, products: 0, locations: 0 }); assert.strictEqual(s.history[0].written, 12); assert.ok(!('secret' in s.history[0])); assert.ok(!('ownerEmail' in s)); assert.strictEqual(s.expectedDate, '2027-03-16');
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
t('request: 401, 404, 413, 429, 500 and network failures give plain messages; 400/403/409/422 show the server\'s own text', async () => {
  for (const [status, re] of [[401, /LABS_SIGNING_SECRET/], [404, /route/], [413, /too large/], [429, /limiting/], [500, /problem/], [503, /LABS_SIGNING_SECRET/]]) {
    Core.forgetAwake(); const m = mk(() => jres(status, status === 503 || status === 404 || status === 413 ? {} : { error: 'boom' }));
    await assert.rejects(Core.request(m.spec({ path: '/x', method: 'POST', json: {} })), e => { assert.strictEqual(e.status, status); assert.match(e.message, re); return true; });
  }
  for (const [status, code, text] of [[400, undefined, 'The owner email is not valid.'], [403, 'wrong_company', 'The token is for a different Labs project.'], [409, undefined, 'A company with this registration number already exists.'], [422, 'has_errors', 'Some rows have errors, so nothing was saved.']]) {
    Core.forgetAwake(); const m = mk(() => jres(status, { error: text, code }));
    await assert.rejects(Core.request(m.spec({ path: '/x', method: 'POST', json: {} })), e => { assert.strictEqual(e.status, status); assert.strictEqual(e.message, text, 'the server text is shown as it is'); assert.strictEqual(e.data.code, code); return true; });
  }
  Core.forgetAwake(); const m1 = mk(() => jres(401, { error: 'x', code: 'reused' })); await assert.rejects(Core.request(m1.spec({ path: '/x' })), e => /works once/.test(e.message));
  Core.forgetAwake(); const m = mk(() => { throw new TypeError('Failed to fetch'); });
  await assert.rejects(Core.request(m.spec({ path: '/x', json: {} })), e => e.network === true && /CORS/.test(e.message) && !/Failed to fetch/.test(e.message));
});
t('request: only calls that opt in retry on 502/503/504; create, apply and status never retry by themselves', async () => {
  Core.forgetAwake(); let n = 0, seen = [];
  const m = mk(() => (++n < 3 ? jres(503, { message: 'starting' }) : jres(200, { templates: [{ id: 'staff' }] })));
  const r = await Core.request(m.spec({ path: '/api/labs/templates', retries5xx: 3, onStatus: s => seen.push(s) })); assert.strictEqual(n, 3); assert.deepStrictEqual(r.data, { templates: [{ id: 'staff' }] }); assert.ok(seen.includes('waking'));
  Core.forgetAwake(); n = 0; const m2 = mk(() => { n++; return jres(502, {}); });
  await assert.rejects(Core.request(m2.spec({ path: '/api/labs/company', method: 'POST', json: {} })), e => e.status === 502); assert.strictEqual(n, 1, 'a create is never repeated automatically');
  Core.forgetAwake(); n = 0; const m3 = mk(() => { n++; return jres(503, {}); });
  await assert.rejects(Core.request(m3.spec({ path: '/x', retries5xx: 2 })), e => e.status === 503); assert.strictEqual(n, 3);
  Core.forgetAwake(); n = 0; const m4 = mk(() => { n++; return jres(400, { error: 'bad' }); });
  await assert.rejects(Core.request(m4.spec({ path: '/x', retries5xx: 2 })), e => e.status === 400); assert.strictEqual(n, 1);
});
t('request: a dead server stops at the wake step, before any token is sent', async () => {
  Core.forgetAwake(); const c = clock(); const sent = [];
  const p = Core.request({ base: 'https://dead.example.com', path: '/api/labs/company', method: 'POST', token: 'TKN', json: {}, fetch: (u, i) => { sent.push(i); return new Promise(() => {}); }, now: c.now, setTimeout: c.setTimeout, clearTimeout: c.clearTimeout });
  await tick(); c.advance(101000); await assert.rejects(p, e => e.waking === true);
  assert.ok(sent.every(i => !(i.headers && i.headers.Authorization)), 'the token was never sent to a server that is not up');
});

t('safe file names: path characters never survive', () => {
  assert.strictEqual(Core.safeFilename('../../etc/pass:wd?.xlsx', 'x.xlsx'), '_.._etc_pass_wd_.xlsx');
  assert.strictEqual(Core.safeFilename('', 'fallback.xlsx'), 'fallback.xlsx'); assert.strictEqual(Core.safeFilename('...', 'f.xlsx'), 'f.xlsx');
  assert.ok(!/[\\\/:*?"<>|]/.test(Core.safeFilename('a/b\\c:d*e?f"g<h>i|j', 'x')));
});
t('request: a template download is read as a file and sent only to the ProEase+ address', async () => {
  Core.forgetAwake(); const blob = new Blob(['xlsx-bytes']);
  const m = mk(() => ({ ok: true, status: 200, headers: { get: () => 'application/octet-stream' }, blob: async () => blob }));
  const r = await Core.request(m.spec({ url: Core.templateUrl('https://p.example.com', 'staff'), blob: true }));
  assert.strictEqual(r.data, blob); assert.strictEqual(m.calls[1].url, 'https://p.example.com/api/labs/templates?id=staff');
});

/* ---------- parity with Setup.gs ---------- */
const ctx = { console, Date, JSON, Math, Number, String, Array, Object, isFinite, isNaN, Error, RegExp, parseInt, Utilities: {}, PropertiesService: {}, SpreadsheetApp: {}, CacheService: {}, LockService: {} };
vm.createContext(ctx); vm.runInContext(fs.readFileSync(__dirname + '/../apps-script/Setup.gs', 'utf8'), ctx, { filename: 'Setup.gs' });
vm.runInContext("function regProductOfProject_(){ return { name: 'ProEase+' }; } function regStages_(){ return " + JSON.stringify(Core.STAGES.map((n, i) => ({ name: n, requiresCompany: i >= 3, readyGate: i >= 5 }))) + "; }", ctx); // the registry lookup is Registry.gs; parity here is the rule itself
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
t('stage rules with another product\'s stage rows: browser and server agree, and no flags means free movement', () => {
  const f = srv('setupStageProblem_'); let n = 0;
  const lists = [
    [{ name: 'Approved' }, { name: 'Discovery' }, { name: 'Build' }, { name: 'Delivery' }].map(r => ({ requiresCompany: false, readyGate: false, ...r })),
    [{ name: 'A', requiresCompany: false, readyGate: false }, { name: 'B', requiresCompany: true, readyGate: false }, { name: 'C', requiresCompany: true, readyGate: true }]
  ];
  for (const rows of lists) for (const company of ['', 'c1']) for (const status of ['Approved', 'Setup', 'Ready']) for (const stage of rows.map(r => r.name)) for (const to of rows.map(r => r.name).concat(['Nope'])) {
    const p = { Project_Code: 'PRJ-1', ProEasePlus_Company_ID: company, Setup_Stage: stage, Setup_Status: status };
    assert.strictEqual(Core.stageProblem(p, to, rows), f(p, to, rows), JSON.stringify([p, to])); n++;
  }
  assert.ok(n > 60);
  assert.strictEqual(Core.stageProblem({ Project_Code: 'P', Setup_Stage: 'Approved', Setup_Status: 'Approved' }, 'Delivery', lists[0]), '', 'a custom build moves freely');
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
  for (const errors of [0, 3]) for (const warnings of [0, 2]) for (const overwrite of [0, 4]) for (const add of [0, 5]) for (const cw of [true, false]) for (const co of [true, false]) for (const canApply of [true, false]) {
    const summary = { previewId: 'PV123_abcdefghijkl', canApply, counts: { add, overwrite, errors, warnings } };
    const preview = { id: 'PV123_abcdefghijkl', at: new Date(now - 1000).toISOString(), files: [{ key: 'staff', add, overwrite, errors, warnings }], fileErrors: 0, unreadable: 0, canApply };
    const serverOk = f(preview, { previewId: 'PV123_abcdefghijkl', confirmWarnings: cw, confirmOverwrite: co }, now) === '';
    assert.strictEqual(Core.applyGate(summary, { warnings: cw, overwrite: co }).canApply, serverOk, JSON.stringify([errors, warnings, overwrite, add, cw, co, canApply])); n++;
  }
  assert.strictEqual(n, 128);
});

/* ---------- the whole flow against a mock that behaves like the real routes ---------- */
// Tokens are made by the real Setup.gs code and checked by the mock's own verifier, which follows server/labs/token.ts.
const SECRET = crypto.randomBytes(32).toString('hex');
const sctx = { console, Date, JSON, Math, Number, String, Array, Object, isFinite, isNaN, Error, RegExp, parseInt, PropertiesService: { getScriptProperties: () => ({ getProperty: () => SECRET }) },
  Utilities: { getUuid: () => crypto.randomUUID(), base64EncodeWebSafe: b => Buffer.from(typeof b === 'string' ? Buffer.from(b, 'utf8') : Buffer.from(b.map(x => (x + 256) % 256))).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
    computeHmacSha256Signature: (v, k) => [...crypto.createHmac('sha256', k).update(v).digest()].map(b => (b > 127 ? b - 256 : b)) } };
vm.createContext(sctx); vm.runInContext(fs.readFileSync(__dirname + '/../apps-script/Setup.gs', 'utf8'), sctx, { filename: 'Setup.gs' });
const mint = (claims) => vm.runInContext('setupMint_', sctx)(claims).token;
const newServer = (o) => { const mock = Mock.create(Object.assign({ secret: SECRET }, o || {})); const f = Mock.fetchFor(mock); const fetch = async (u, i) => f(u, i); return { mock, fetch }; };
const BASE = 'https://p.example.com';
/** One call the way the console makes it: a fresh token each time. */
const call = (srvr, scope, claims, spec) => Core.request(Object.assign({ base: BASE, token: mint(Object.assign({ scope }, claims)), fetch: srvr.fetch, now: () => 1, setTimeout: () => 0, clearTimeout: () => {}, sleep: () => Promise.resolve() }, spec));
const xlsx = (id, headers, rows, name) => new File(['TEMPLATE:' + id + '\n' + headers.join(',') + '\n' + rows.map(r => r.join(',')).join('\n')], name || id + '.xlsx');
const STAFF_H = ['Staff ID', 'Name', 'Email', 'Phone', 'Reports to', 'Job level', 'Deputy'];
const createCompany = async (srvr, code, over) => { const r = await call(srvr, 'labs:company', { labsProjectCode: code }, { path: Core.API.company, method: 'POST', json: Core.buildCompanyPayload(Object.assign(goodForm(), over || {}), code) }); return Core.companyResult(r); };
const previewOf = async (s, cid, files) => { const form = new FormData(); files.forEach(f => form.append('files', f, f.name)); return Core.summarisePreview((await call(s, 'labs:import:preview', cid, { path: Core.API.preview, method: 'POST', form })).data); };
const applyOf = (s, cid, pv, conf) => call(s, 'labs:import:apply', cid, { path: Core.API.apply, method: 'POST', json: Core.applyBody(pv, conf || {}) });
const oneStaff = (rows) => [xlsx('staff', STAFF_H, rows || [['EMP002', 'Aisyah', 'a@x.test', '0123456789']], 'staff.xlsx')];

t('flow: create company (201), repeat (200, same ID), and the server\'s own error text for 400, 403 and 409', async () => {
  Core.forgetAwake(); const s = newServer();
  const first = await createCompany(s, 'PRJ-2026-001'); assert.strictEqual(first.created, true); assert.ok(first.companyId); assert.strictEqual(first.status, 'setup'); assert.ok(first.access.link, 'first create returns the owner link');
  const again = await createCompany(s, 'PRJ-2026-001'); assert.strictEqual(again.repeat, true); assert.strictEqual(again.companyId, first.companyId); assert.strictEqual(again.access.link, ''); assert.match(again.note, /already exists/);
  const post2 = (code, body) => call(s, 'labs:company', { labsProjectCode: code }, { path: Core.API.company, method: 'POST', json: body });
  await assert.rejects(post2('PRJ-2026-002', Object.assign(Core.buildCompanyPayload(goodForm(), 'PRJ-2026-002'), { ownerEmail: 'nope' })), e => e.status === 400 && /owner email/i.test(e.message));
  await assert.rejects(post2('PRJ-2026-002', Core.buildCompanyPayload(goodForm(), 'PRJ-2026-999')), e => e.status === 403 && /different Labs project/.test(e.message));
  await assert.rejects(post2('PRJ-2026-002', Object.assign(Core.buildCompanyPayload(goodForm(), 'PRJ-2026-002'), { loginCode: 'OTHER02' })), e => e.status === 409 && /registration number already exists/.test(e.message));
  await assert.rejects(call(s, 'labs:company', { companyId: first.companyId }, { path: Core.API.company, method: 'POST', json: Core.buildCompanyPayload(goodForm(), 'PRJ-2026-003') }), e => e.status === 403, 'a create token must not carry a companyId');
});
t('flow: the login code and owner name go to ProEase+; the one-time link comes back only on create, never on a repeat; a taken code is a 409', async () => {
  Core.forgetAwake(); const s = newServer(); const first = await createCompany(s, 'PRJ-2026-001');
  assert.strictEqual(first.access.loginCode, 'KEDAI01'); assert.match(first.access.link, /^https:\/\/app\.example\.com\/activate\?/); assert.ok(first.access.activationCode); assert.ok(first.access.username);
  const again = await createCompany(s, 'PRJ-2026-001'); assert.strictEqual(again.access.link, '', 'a repeat cannot show the link again'); assert.strictEqual(again.companyId, first.companyId);
  const taken = Object.assign(Core.buildCompanyPayload(goodForm(), 'PRJ-2026-002'), { registrationNumber: '555566667777' });
  await assert.rejects(call(s, 'labs:company', { labsProjectCode: 'PRJ-2026-002' }, { path: Core.API.company, method: 'POST', json: taken }), e => e.status === 409 && /already in use/.test(e.message));
  await assert.rejects(call(s, 'labs:company', { labsProjectCode: 'PRJ-2026-002' }, { path: Core.API.company, method: 'POST', json: Object.assign({}, taken, { loginCode: 'KEDAI 02' }) }), e => e.status === 400 && /login code/.test(e.message));
});
t('flow: restore owner access gives a new one-time link and voids the old one; reply parsed; 404 and 409 show the server text', async () => {
  Core.forgetAwake(); const s = newServer(); const c = await createCompany(s, 'PRJ-2026-001'), cid = { companyId: c.companyId };
  const r = Core.ownerAccess((await call(s, 'labs:restoreOwner', cid, { path: Core.API.restoreOwner, method: 'POST', json: {} })).data);
  assert.ok(r.link && r.link !== c.access.link); assert.strictEqual(r.loginCode, 'KEDAI01'); assert.ok(r.username); assert.ok(r.activationCode); assert.ok(!s.mock.state.links.has(c.access.link), 'the old link is void'); assert.ok(s.mock.state.links.has(r.link));
  const raw = (await call(s, 'labs:restoreOwner', cid, { path: Core.API.restoreOwner, method: 'POST', json: { staffId: c.ownerStaffId || s.mock.state.companies[c.companyId].ownerStaffId } })).data;
  assert.deepStrictEqual(Object.keys(raw).sort(), ['companyId', 'loginCode', 'ownerActivation', 'ownerStaffId', 'ownerUsername']);
  await assert.rejects(call(s, 'labs:restoreOwner', cid, { path: Core.API.restoreOwner, method: 'POST', json: { staffId: 'NOPE' } }), e => e.status === 404 && /No owner account/.test(e.message));
  s.mock.state.companies[c.companyId].noOwner = true;
  await assert.rejects(call(s, 'labs:restoreOwner', cid, { path: Core.API.restoreOwner, method: 'POST', json: {} }), e => e.status === 404);
  s.mock.state.companies[c.companyId].noOwner = false; const co = s.mock.state.companies[c.companyId]; co.ownerStatus = 'disabled'; co.seatsUsed = co.seatLimit;
  await assert.rejects(call(s, 'labs:restoreOwner', cid, { path: Core.API.restoreOwner, method: 'POST', json: {} }), e => e.status === 409 && /seats are used/.test(e.message) && /seats are used/.test(Core.friendly ? Core.friendly(e) : e.message));
  await assert.rejects(call(s, 'labs:summary', cid, { path: Core.API.restoreOwner, method: 'POST', json: {} }), e => e.status === 403 && e.data.code === 'wrong_scope');
});
t('flow: the staff preview carries seats {allowed, used, adds, over}; over blocks Apply with a clear reason', async () => {
  Core.forgetAwake(); const s = newServer(); const c = await createCompany(s, 'PRJ-2026-001', { seatLimit: '3' }), cid = { companyId: c.companyId };
  const rows = [['EMP002', 'A', 'a@x.test', '0123456789'], ['EMP003', 'B', 'b@x.test', '0123456789']];
  let pv = await previewOf(s, cid, oneStaff(rows)); assert.deepStrictEqual(JSON.parse(JSON.stringify(pv.seats)), { allowed: 3, used: 1, adds: 2, over: 0 }); assert.strictEqual(pv.canApply, true); await applyOf(s, cid, pv);
  pv = await previewOf(s, cid, oneStaff([['EMP004', 'C', 'c@x.test', '0123456789'], ['EMP005', 'D', 'd@x.test', '0123456789']]));
  assert.deepStrictEqual(JSON.parse(JSON.stringify(pv.seats)), { allowed: 3, used: 3, adds: 2, over: 2 });
  assert.strictEqual(pv.canApply, false, 'seat excess comes back as file errors'); assert.ok(pv.files[0].fileErrors.some(e => /Seats: allowed 3/.test(e)));
  const gate = Core.applyGate(pv, { overwrite: true, warnings: true }); assert.strictEqual(gate.canApply, false); assert.match(gate.reasons.join(' '), /Not enough seats/);
  await assert.rejects(applyOf(s, cid, pv), e => e.status === 422);
  const none = await previewOf(s, cid, [xlsx('products', ['SKU', 'Name', 'Price'], [['S1', 'x', '1']], 'p.xlsx')]); assert.strictEqual(none.seats, null);
});
t('flow: Push plan to customer: entitlements body is validated here, sent to ProEase+, the reply is read; seats in use above the new allowance is refused', async () => {
  Core.forgetAwake(); const s = newServer(); const c = await createCompany(s, 'PRJ-2026-001', { seatLimit: '5' }), cid = { companyId: c.companyId };
  assert.strictEqual(Core.API.entitlements, '/api/labs/company/entitlements');
  const bad = (f) => Core.entitlementsBody(f).problems.join(' ');
  assert.match(bad({ tier: 'huge' }), /tier/i); assert.match(bad({ seatLimit: '0' }), /seat/i); assert.match(bad({ plan: 'both', modules: ['erp'] }), /module|plan/i); assert.match(bad({}), /./, 'nothing to send is a problem');
  const ok = Core.entitlementsBody({ tier: 'small', seatLimit: '8', extraSeats: '1', branchLimit: '2', plan: 'both', modules: ['erp', 'hrm'] }); assert.deepStrictEqual(ok.problems, []);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(ok.body)), { tier: 'small', seatLimit: 8, extraSeats: 1, branchLimit: 2, plan: 'both', modules: ['erp', 'hrm'] });
  const res = (await call(s, 'labs:entitlements', cid, { path: Core.API.entitlements, method: 'POST', json: ok.body })).data;
  const e = Core.entitlementsResult({ data: res }).entitlements; assert.strictEqual(e.seatsAllowed, 9); assert.strictEqual(e.plan, 'both'); assert.strictEqual(e.tier, 'small');
  assert.strictEqual(Core.seatsLine(e), '1 of 9 seats used');
  assert.strictEqual(Core.summariseCompany((await call(s, 'labs:summary', cid, { path: Core.API.summary })).data).entitlements.seatsAllowed, 9, 'summary reads the same numbers');
  await applyOf(s, cid, await previewOf(s, cid, oneStaff([['EMP002', 'A', 'a@x.test', '0123456789'], ['EMP003', 'B', 'b@x.test', '0123456789']])));
  await assert.rejects(call(s, 'labs:entitlements', cid, { path: Core.API.entitlements, method: 'POST', json: { seatLimit: 1, extraSeats: 0 } }), x => x.status >= 400 && x.status < 500 && /seat/i.test(x.message));
  await assert.rejects(call(s, 'labs:summary', cid, { path: Core.API.entitlements, method: 'POST', json: ok.body }), x => x.status === 403 && x.data.code === 'wrong_scope');
});
t('flow: summary has the login code at the top level and seats under entitlements', async () => {
  Core.forgetAwake(); const s = newServer(); const c = await createCompany(s, 'PRJ-2026-001', { seatLimit: '4' }), cid = { companyId: c.companyId };
  const raw = (await call(s, 'labs:summary', cid, { path: Core.API.summary })).data; assert.strictEqual(raw.loginCode, 'KEDAI01'); assert.ok(raw.entitlements && raw.entitlements.seatsAllowed === 4);
  const sm = Core.summariseCompany(raw); assert.strictEqual(sm.loginCode, 'KEDAI01'); assert.strictEqual(Core.seatsLine(sm.entitlements), '1 of 4 seats used');
});
t('flow: a token works once; a wrong signature, wrong scope, expired token and a weak server secret are refused with the server\'s codes', async () => {
  Core.forgetAwake(); const s = newServer(); const tok = mint({ scope: 'labs:templates', labsProjectCode: 'PRJ-2026-001' });
  const go = (token) => Core.request({ base: BASE, token, path: Core.API.templates, fetch: s.fetch });
  await go(tok); await assert.rejects(go(tok), e => e.status === 401 && e.data.code === 'reused' && /works once/.test(e.message));
  await assert.rejects(Core.request({ base: BASE, token: mint({ scope: 'labs:summary', labsProjectCode: 'PRJ-2026-001' }), path: Core.API.templates, fetch: s.fetch }), e => e.status === 403 && e.data.code === 'wrong_scope');
  await assert.rejects(go(mint({ scope: 'labs:templates', labsProjectCode: 'PRJ-2026-001' }).split('.')[0] + '.' + crypto.randomBytes(32).toString('base64url')), e => e.status === 401 && e.data.code === 'bad_signature');
  const late = Mock.create({ secret: SECRET, now: () => Date.now() + 11 * 60 * 1000 }), f2 = Mock.fetchFor(late);
  await assert.rejects(Core.request({ base: BASE, token: mint({ scope: 'labs:templates', labsProjectCode: 'PRJ-2026-001' }), path: Core.API.templates, fetch: async (u, i) => f2(u, i) }), e => e.status === 401 && e.data.code === 'expired');
  const weak = newServer({ secret: 'short' }); await assert.rejects(Core.request({ base: BASE, token: mint({ scope: 'labs:templates', labsProjectCode: 'PRJ-2026-001' }), path: Core.API.templates, fetch: weak.fetch }), e => e.status === 503);
});
t('flow: templates list (files included) before and after the company; ?id= gives the xlsx', async () => {
  Core.forgetAwake(); const s = newServer();
  const before = await call(s, 'labs:templates', { labsProjectCode: 'PRJ-2026-001' }, { path: Core.API.templates + '?include=files' });
  const list = Core.normaliseTemplates(before.data); assert.deepStrictEqual(list.map(x => x.key), ['company', 'locations', 'departments', 'products', 'contacts', 'leaveBalances', 'staff', 'taxes']);
  assert.ok(list.every(x => x.fileBase64 && /^proease-.+-template\.xlsx$/.test(x.fileName))); assert.ok(Core.base64ToBlob(list[0].fileBase64).size > 5);
  const c = await createCompany(s, 'PRJ-2026-001');
  const one = await call(s, 'labs:templates', { companyId: c.companyId }, { url: Core.templateUrl(BASE, 'staff'), blob: true }); assert.ok(one.data.size > 0);
  await assert.rejects(call(s, 'labs:templates', { companyId: c.companyId }, { path: Core.API.templates + '?id=nope' }), e => e.status === 404);
});
t('flow: preview many files in one request, then apply by previewId (JSON only), then the counts', async () => {
  Core.forgetAwake(); const s = newServer(); const c = await createCompany(s, 'PRJ-2026-001'), cid = { companyId: c.companyId };
  const pv = await previewOf(s, cid, [xlsx('staff', STAFF_H, [['EMP002', 'Aisyah', 'a@x.test', '0123456789'], ['EMP003', 'Lim', 'l@x.test', '0123456789']], 'staff.xlsx'), xlsx('products', ['SKU', 'Name', 'Price'], [['SKU1', 'Latte', '9.5'], ['SKU2', 'Mocha', '10']], 'products.xlsx')]);
  assert.ok(pv.previewId); assert.strictEqual(pv.files.length, 2); assert.strictEqual(pv.counts.add, 4); assert.strictEqual(pv.canApply, true); assert.strictEqual(pv.needsConfirm, false); assert.strictEqual(s.mock.state.data[c.companyId].staff, undefined, 'a preview saves nothing');
  assert.strictEqual(Core.applyGate(pv, {}).canApply, true);
  const res = Core.applyResults((await applyOf(s, cid, pv)).data);
  assert.strictEqual(res.applied, true); assert.strictEqual(res.saved, 4); assert.deepStrictEqual(res.results.map(r => r.template).sort(), ['products', 'staff']);
  assert.strictEqual(s.mock.state.calls.filter(x => x.endsWith('/import/apply')).length, 1);
  const sum = Core.summariseCompany((await call(s, 'labs:summary', cid, { path: Core.API.summary })).data);
  assert.strictEqual(sum.counts.staff, 2); assert.strictEqual(sum.counts.products, 2); assert.strictEqual(sum.history.length, 2); assert.strictEqual(sum.history[0].written, 2);
  await assert.rejects(applyOf(s, cid, pv), e => Core.applyFailure(e).kind === 'applied_already', 'the same preview cannot be applied twice');
});
t('flow: overwriting needs the explicit tick: confirm_required (409) with the count, then confirm:true after the tick', async () => {
  Core.forgetAwake(); const s = newServer(); const c = await createCompany(s, 'PRJ-2026-001'), cid = { companyId: c.companyId };
  await applyOf(s, cid, await previewOf(s, cid, oneStaff()));
  const pv = await previewOf(s, cid, oneStaff([['EMP002', 'Aisyah Rahman', 'a@x.test', '0123456789'], ['EMP004', 'New', 'n@x.test', '0123456789']]));
  assert.strictEqual(pv.counts.overwrite, 1); assert.strictEqual(pv.needsConfirm, true); assert.strictEqual(pv.files[0].rows.find(r => r.action === 'overwrite').changes[0].after, 'Aisyah Rahman');
  assert.strictEqual(Core.applyGate(pv, {}).canApply, false, 'the console would not even send it');
  await assert.rejects(applyOf(s, cid, pv, { overwrite: false }), e => { const f = Core.applyFailure(e); assert.strictEqual(e.status, 409); assert.strictEqual(f.kind, 'confirm'); assert.strictEqual(f.overwrite, 1); return true; });
  assert.strictEqual(Object.keys(s.mock.state.data[c.companyId].staff).length, 1, 'refused, nothing written');
  assert.strictEqual(Core.applyGate(pv, { overwrite: true }).canApply, true);
  assert.strictEqual(Core.applyResults((await applyOf(s, cid, pv, { overwrite: true })).data).saved, 2);
});
t('flow: errors block apply (422 has_errors when forced), the problem report downloads, warnings are shown', async () => {
  Core.forgetAwake(); const s = newServer(); const c = await createCompany(s, 'PRJ-2026-001'), cid = { companyId: c.companyId };
  const pv = await previewOf(s, cid, [xlsx('staff', STAFF_H, [['EMP002', 'Aisyah', 'nope', '0123456789'], ['EMP003', 'Lim', 'l@x.test', '012']], 'staff.xlsx'), new File(['hello'], 'notes.xlsx')]);
  assert.strictEqual(pv.canApply, false); assert.strictEqual(pv.counts.errors, 2, 'a row error plus the unreadable file'); assert.strictEqual(pv.counts.warnings, 1); assert.strictEqual(pv.unreadable.length, 1);
  assert.match(pv.files[0].rows[0].errors[0].message, /Not an email/); assert.match(pv.files[0].warnings[0], /phone/);
  assert.strictEqual(Core.applyGate(pv, { warnings: true, overwrite: true }).canApply, false);
  await assert.rejects(applyOf(s, cid, pv, { overwrite: true }), e => { assert.strictEqual(e.status, 422); assert.strictEqual(Core.applyFailure(e).kind, 'has_errors'); return true; });
  assert.strictEqual(s.mock.state.data[c.companyId].staff, undefined);
  const rep = await call(s, 'labs:import:report', cid, { path: Core.API.report + '?id=' + encodeURIComponent(pv.previewId) + '&template=staff', blob: true }); assert.ok(rep.data.size > 0);
});
t('flow: a lost preview (server restart or 30 minutes) is a 404 no_preview that tells the user to preview again', async () => {
  Core.forgetAwake(); const s = newServer(); const c = await createCompany(s, 'PRJ-2026-001'), cid = { companyId: c.companyId };
  let pv = await previewOf(s, cid, oneStaff()); s.mock.restart();
  await assert.rejects(applyOf(s, cid, pv), e => { const f = Core.applyFailure(e); assert.strictEqual(e.status, 404); assert.strictEqual(f.kind, 'preview_again'); assert.match(f.message, /preview the files again/i); return true; });
  pv = await previewOf(s, cid, oneStaff()); s.mock.state.previews.forEach(e => { e.expiresAt = Date.now() - 1; });
  await assert.rejects(applyOf(s, cid, pv), e => Core.applyFailure(e).kind === 'preview_again');
  assert.strictEqual((await previewOf(s, cid, oneStaff())).canApply, true, 'a new preview works');
});
t('flow: stale_preview (409) when the company changed after the preview; another company\'s preview is refused (403)', async () => {
  Core.forgetAwake(); const s = newServer(); const c = await createCompany(s, 'PRJ-2026-001'), cid = { companyId: c.companyId };
  const p1 = await previewOf(s, cid, oneStaff()), p2 = await previewOf(s, cid, oneStaff());
  await applyOf(s, cid, p1);
  await assert.rejects(applyOf(s, cid, p2), e => { assert.strictEqual(e.status, 409); assert.strictEqual(e.data.code, 'stale_preview'); assert.strictEqual(Core.applyFailure(e).kind, 'preview_again'); return true; });
  const other = await call(s, 'labs:company', { labsProjectCode: 'PRJ-2026-077' }, { path: Core.API.company, method: 'POST', json: Object.assign(Core.buildCompanyPayload(goodForm(), 'PRJ-2026-077'), { registrationNumber: '999988887777', loginCode: 'OTHER77' }) });
  const p3 = await previewOf(s, cid, oneStaff([['EMP009', 'Z', 'z@x.test', '0123456789']]));
  await assert.rejects(applyOf(s, { companyId: other.data.companyId }, p3), e => e.status === 403);
});
t('flow: the server failing mid-apply is a plain 500 and nothing is saved', async () => {
  Core.forgetAwake(); const s = newServer(); const c = await createCompany(s, 'PRJ-2026-001'), cid = { companyId: c.companyId };
  const pv = await previewOf(s, cid, oneStaff()); s.mock.state.failApply = true;
  await assert.rejects(applyOf(s, cid, pv), e => e.status === 500 && Core.applyFailure(e).kind === 'other');
  assert.strictEqual(s.mock.state.data[c.companyId].staff, undefined);
});
t('flow: status sends stage text, target date and contact line; bad input gets the server\'s text', async () => {
  Core.forgetAwake(); const s = newServer(); const c = await createCompany(s, 'PRJ-2026-001'), cid = { companyId: c.companyId };
  const body = { stage: 'Data import', expectedDate: '2027-03-16', contactLine: 'Questions? WhatsApp +60 12-345 6789' };
  assert.deepStrictEqual((await call(s, 'labs:status', cid, { path: Core.API.status, method: 'POST', json: body })).data, { companyId: c.companyId, status: 'setup' });
  assert.strictEqual((await call(s, 'labs:status', cid, { path: Core.API.status, method: 'POST', json: Object.assign({}, body, { status: 'ready', stage: 'Go-live' }) })).data.status, 'ready');
  await assert.rejects(call(s, 'labs:status', cid, { path: Core.API.status, method: 'POST', json: {} }), e => e.status === 400 && /Send a status/.test(e.message));
  await assert.rejects(call(s, 'labs:status', cid, { path: Core.API.status, method: 'POST', json: { expectedDate: 'soon' } }), e => e.status === 400 && /2027-02-01/.test(e.message));
  const sum = Core.summariseCompany((await call(s, 'labs:summary', cid, { path: Core.API.summary })).data); assert.strictEqual(sum.status, 'ready'); assert.strictEqual(sum.stage, 'Go-live'); assert.strictEqual(sum.contactLine, body.contactLine); assert.strictEqual(sum.expectedDate, '2027-03-16');
});
t('flow: routes that need a company answer 404 until it exists; the template list works with the project code alone', async () => {
  Core.forgetAwake(); const s = newServer();
  for (const [scope, spec] of [['labs:summary', { path: Core.API.summary }], ['labs:status', { path: Core.API.status, method: 'POST', json: { stage: 'x' } }]]) await assert.rejects(call(s, scope, { labsProjectCode: 'PRJ-2026-001' }, spec), e => e.status === 404, scope);
  assert.ok((await call(s, 'labs:templates', { labsProjectCode: 'PRJ-2026-001' }, { path: Core.API.templates })).data.templates.length >= 7);
});
t('flow: what the console sends to the sheet script about a preview holds counts and ids, nothing from the files', async () => {
  Core.forgetAwake(); const s = newServer(); const c = await createCompany(s, 'PRJ-2026-001'), cid = { companyId: c.companyId };
  const pv = await previewOf(s, cid, [xlsx('staff', STAFF_H, [['EMP002', 'SENTINEL-Siti', 'nope', '0123456789']], 'SENTINEL-staff.xlsx')]);
  assert.ok(pv.counts.errors > 0); assert.ok(!/SENTINEL|EMP002|nope|0123456789/.test(JSON.stringify(Core.previewRecord(pv))));
});


/* ================= export of current data, seat flag, new templates ================= */
const exportOf = (s, cid, json, spec) => call(s, 'labs:export', cid, Object.assign({ path: Core.API.exportData, method: 'POST', json }, spec || {}));
const seedStaff = async (s, cid, rows) => { const pv = await previewOf(s, cid, oneStaff(rows)); return applyOf(s, cid, pv, {}); };
t('export: one template comes back as a file with only the real rows, no blank rows, nothing else', async () => {
  Core.forgetAwake(); const s = newServer(); const c = await createCompany(s, 'PRJ-2026-001'), cid = { companyId: c.companyId };
  await seedStaff(s, cid, [['EMP002', 'Aisyah', 'a@x.test', '0123456789', '', '', ''], ['EMP003', 'Lim', 'l@x.test', '0123456780', '', '', '']]);
  const r = await exportOf(s, cid, Core.exportBody('staff'));
  const f = Core.exportFile(r.data, 'staff.csv'); assert.strictEqual(f.fileName, 'staff.csv'); assert.ok(f.blob.size > 0);
  const text = Buffer.from(r.data.base64, 'base64').toString();
  const lines = text.split('\n').filter((l, i) => i > 0); // first line is the TEMPLATE marker of the fake spreadsheet
  assert.strictEqual(lines[0], 'Staff ID,Name,Email,Phone,Reports to,Job level,Deputy'); assert.strictEqual(lines.filter(Boolean).length, 3, 'header plus 2 real rows');
  assert.ok(!text.split('\n').slice(0, -1).some(l => l.trim() === '' || /^,+$/.test(l)), 'no blank rows');
  assert.ok(/EMP002/.test(text) && /EMP003/.test(text));
});
t('export: everything comes back as a zip holding only templates that have data', async () => {
  Core.forgetAwake(); const s = newServer(); const c = await createCompany(s, 'PRJ-2026-001'), cid = { companyId: c.companyId };
  await assert.rejects(exportOf(s, cid, Core.exportBody('')), e => e.status === 404, 'a company with no data has nothing to download');
  await seedStaff(s, cid, [['EMP002', 'Aisyah', 'a@x.test', '0123456789', '', '', '']]);
  const r = await exportOf(s, cid, Core.exportBody('')); const f = Core.exportFile(r.data, 'company-data.zip');
  assert.strictEqual(f.fileName, 'company-data.zip'); const entries = Mock.readZip(Buffer.from(r.data.base64, 'base64'));
  assert.deepStrictEqual(entries.map(e => e.name), ['staff.csv']); assert.ok(!entries.some(e => e.text.split('\n').some((l, i, a) => l.trim() === '' && i < a.length - 1)));
  assert.deepStrictEqual(Core.exportBody(''), { all: true }); assert.deepStrictEqual(Core.exportBody('taxes'), { templateId: 'taxes' });
});
t('export: wrong scope, expired token, reused token, another company and bad bodies are all refused with the server text', async () => {
  Core.forgetAwake(); const s = newServer(); const a = await createCompany(s, 'PRJ-2026-001'), b = await createCompany(s, 'PRJ-2026-002', { loginCode: 'KEDAI02', registrationNumber: '202301099999' });
  await assert.rejects(call(s, 'labs:summary', { companyId: a.companyId }, { path: Core.API.exportData, method: 'POST', json: { all: true } }), e => e.status === 403, 'a summary token cannot export');
  await assert.rejects(exportOf(s, { companyId: a.companyId }, { all: true }, { token: mint({ scope: 'labs:templates', companyId: a.companyId }) }), e => e.status === 403);
  const tok = mint({ scope: 'labs:export', companyId: a.companyId });
  await seedStaff(s, { companyId: a.companyId }, [['EMP002', 'Aisyah', 'a@x.test', '0123456789', '', '', '']]);
  await exportOf(s, { companyId: a.companyId }, { all: true }, { token: tok });
  await assert.rejects(exportOf(s, { companyId: a.companyId }, { all: true }, { token: tok }), e => e.status === 401 && e.data && e.data.code === 'reused', 'single use');
  await assert.rejects(exportOf(s, { companyId: a.companyId }, { templateId: 'staff', companyId: b.companyId }), e => e.status === 403, 'body names another company');
  await assert.rejects(exportOf(s, { companyId: a.companyId }, {}), e => e.status === 400);
  await assert.rejects(exportOf(s, { companyId: a.companyId }, { templateId: 'nope' }), e => e.status === 404);
  const late = newServer({ now: () => Date.now() + 11 * 60000 }); late.mock.state.companies = s.mock.state.companies;
  await assert.rejects(exportOf(late, { companyId: a.companyId }, { all: true }), e => e.status === 401, 'expired after 10 minutes');
});
t('export: an empty or missing file in the answer is an error, nothing is downloaded', () => {
  assert.throws(() => Core.exportFile({ fileName: 'a.csv' }, 'x.csv'), /did not send a file/);
  assert.throws(() => Core.exportFile({ base64: '' }, 'x.csv'), /did not send a file/);
  assert.strictEqual(Core.exportFile({ filename: 'a/b.csv', base64: Buffer.from('x').toString('base64') }, 'x.csv').fileName, 'a_b.csv', 'unsafe path characters are removed');
});
t('seat flag: summary overSeatLimit and overBy are read, shown only when true, and clear when the product stops saying it', async () => {
  Core.forgetAwake(); const s = newServer(); const c = await createCompany(s, 'PRJ-2026-001', { seatLimit: '2' }), cid = { companyId: c.companyId };
  const read = async () => Core.summariseCompany((await call(s, 'labs:summary', cid, { path: Core.API.summary })).data);
  let sum = await read(); assert.strictEqual(sum.overSeatLimit, false); assert.strictEqual(sum.overBy, 0);
  s.mock.state.companies[c.companyId].seatsUsed = 5;
  sum = await read(); assert.strictEqual(sum.overSeatLimit, true); assert.strictEqual(sum.overBy, 3);
  await call(s, 'labs:entitlements', cid, { path: Core.API.entitlements, method: 'POST', json: { extraSeats: 3 } }).catch(e => assert.match(e.message, /seats are in use|below/, 'raising is allowed'));
  s.mock.state.companies[c.companyId].extraSeats = 3;
  sum = await read(); assert.strictEqual(sum.overSeatLimit, false, 'cleared once seats cover the accounts'); assert.strictEqual(sum.overBy, 0);
  assert.strictEqual(Core.summariseCompany({ overSeatLimit: 'true', overBy: 4 }).overSeatLimit, false, 'only a real true counts');
  assert.strictEqual(Core.summariseCompany({ entitlements: null }).overSeatLimit, false, 'an older server with no field shows nothing');
  assert.strictEqual(Core.summariseCompany({ overSeatLimit: true, overBy: -2 }).overBy, 0);
});
t('templates: taxes and the staff reporting columns appear from the templates route with no change in Labs', async () => {
  Core.forgetAwake(); const s = newServer(); const c = await createCompany(s, 'PRJ-2026-001');
  const list = Core.normaliseTemplates((await call(s, 'labs:templates', { companyId: c.companyId }, { path: Core.API.templates + '?include=files' })).data);
  assert.ok(list.some(x => x.key === 'taxes' && x.name === 'Taxes' && x.description)); const staff = list.find(x => x.key === 'staff');
  assert.ok(staff && staff.columns.some(col => /reports to/i.test(col.header)) && staff.columns.some(col => /job level/i.test(col.header)) && staff.columns.some(col => /deputy/i.test(col.header)));
});

process.on('exit', () => { if (pass !== queue.length) { console.log('FAIL only ' + pass + ' of ' + queue.length + ' tests finished'); process.exitCode = 1; } });
(async () => {
  for (const { name, fn } of queue) {
    try { await fn(); pass++; console.log('ok  ' + name); } catch (e) { console.log('FAIL ' + name + '\n   ' + (e && e.stack || e)); process.exitCode = 1; }
  }
  console.log(pass + ' passed');
})();

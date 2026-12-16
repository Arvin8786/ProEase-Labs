// Node harness for the intake form: runs apps-script/*.gs against in-memory Google service mocks.
// Run: node tools/test_intake.js
const fs = require('fs'), vm = require('vm'), crypto = require('crypto'), assert = require('assert');
const root = __dirname + '/../apps-script/';
const sheets = {}; const mails = []; const props = {}; const cacheStore = new Map();

function mkSheet(name) {
  const s = { name, rows: [], getLastRow() { return this.rows.length; }, getLastColumn() { return Math.max(0, ...this.rows.map(r => r.length)); },
    getRange(r, c, nr = 1, nc = 1) { const self = this; return {
      getValues() { return Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => { const v = (self.rows[r - 1 + i] || [])[c - 1 + j]; return v === undefined ? '' : v; })); },
      getValue() { return this.getValues()[0][0]; },
      getDisplayValues() { return this.getValues().map(row => row.map(display)); },
      setValues(vals) { vals.forEach((row, i) => { self.rows[r - 1 + i] = self.rows[r - 1 + i] || []; row.forEach((v, j) => self.rows[r - 1 + i][c - 1 + j] = store(v)); }); return this; },
      setValue(v) { self.rows[r - 1] = self.rows[r - 1] || []; self.rows[r - 1][c - 1] = store(v); return this; },
      setFontWeight() { return this; }, setBackground() { return this; }, setDataValidation() { return this; }, setHorizontalAlignment() { return this; }, setFontColor() { return this; }, setWrap() { return this; }, setNumberFormat() { return this; } }; },
    appendRow(row) { this.rows.push(row.map(store)); }, setFrozenRows() {}, setFrozenColumns() {}, setColumnWidth() { return this; },
    getDataRange() { const self = this; return { getDisplayValues() { return self.rows.map(r => Array.from({ length: self.getLastColumn() }, (_, j) => display(r[j]))); } }; } };
  return s;
}
// Like Sheets: a leading apostrophe makes the rest plain text and is not shown.
function store(v) { return typeof v === 'string' && v.charAt(0) === "'" ? { text: v.slice(1) } : v; }
function display(v) { return v === undefined || v === null ? '' : v instanceof Date ? v.toISOString() : typeof v === 'object' && 'text' in v ? v.text : String(v); }
function rawCell(v) { return typeof v === 'object' && v && 'text' in v ? "'" + v.text : v; }

const ctx = {
  console, Date, JSON, Math, Number, String, Array, Object, isFinite, isNaN, encodeURIComponent, Error, RegExp, parseInt,
  SpreadsheetApp: { getActiveSpreadsheet: () => ({ getSheetByName: n => sheets[n] || null, insertSheet: n => (sheets[n] = mkSheet(n)) }),
    newDataValidation() { const b = { requireValueInList: () => b, requireCheckbox: () => b, setAllowInvalid: () => b, build: () => ({}) }; return b; } },
  LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
  CacheService: { getScriptCache: () => ({ get: k => (cacheStore.has(k) ? cacheStore.get(k) : null), put: (k, v) => cacheStore.set(k, String(v)), remove: k => cacheStore.delete(k), removeAll: ks => ks.forEach(k => cacheStore.delete(k)) }) },
  PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] || null, setProperty: (k, v) => props[k] = v, setProperties: o => Object.assign(props, o) }) },
  ContentService: { createTextOutput: t => ({ text: t, setMimeType() { return this; } }), MimeType: { JSON: 'json' } },
  MimeType: { PDF: 'application/pdf' },
  MailApp: { sendEmail: m => mails.push(m), getRemainingDailyQuota: () => 100 },
  ScriptApp: { getService: () => ({ getUrl: () => 'https://script.google.com/macros/s/TEST/exec' }) },
  UrlFetchApp: { fetch(url) { throw new Error('unexpected fetch ' + url); } },
  HtmlService: { createHtmlOutput: () => ({}) },
  Utilities: {
    getUuid: () => crypto.randomUUID(), base64Encode: b => Buffer.from(b).toString('base64'),
    base64EncodeWebSafe: b => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
    computeHmacSha256Signature: (v, k) => [...crypto.createHmac('sha256', k).update(v).digest()],
    // Apps Script returns signed bytes (-128..127); mimic that so the hex helper is exercised.
    computeDigest: (a, v) => [...crypto.createHash(a === 2 ? 'md5' : 'sha256').update(v).digest()].map(b => (b > 127 ? b - 256 : b)),
    DigestAlgorithm: { SHA_256: 1, MD5: 2 }, Charset: { UTF_8: 1 },
    formatDate(d, tz, f) { const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d).map(x => [x.type, x.value]));
      const mon = new Intl.DateTimeFormat('en-GB', { timeZone: tz, month: 'short' }).format(d);
      return f === 'yyMMdd' ? p.year.slice(2) + p.month + p.day : f === 'yyyy-MM-dd' ? `${p.year}-${p.month}-${p.day}` : `${p.day} ${mon} ${p.year}`; } }
};
vm.createContext(ctx);
['Seed.gs', 'Data.gs', 'Registry.gs', 'Code.gs', 'Documents.gs', 'Payments.gs', 'Intake.gs', 'Customers.gs'].forEach(f => vm.runInContext(fs.readFileSync(root + f, 'utf8'), ctx, { filename: f }));
const run = c => vm.runInContext(c, ctx);
const post = (obj) => JSON.parse(run('(function(o){return doPost({postData:{contents:JSON.stringify(o)},parameter:{}}).text})')(obj));
let pass = 0; const t = (name, fn) => { try { fn(); pass++; console.log('ok  ' + name); } catch (e) { console.log('FAIL ' + name + '\n   ' + (e && e.stack || e)); process.exitCode = 1; } };
const ymd = d => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }).format(d);
const today = ymd(new Date()), yesterday = ymd(new Date(Date.now() - 86400000)), plus3 = ymd(new Date(Date.now() + 3 * 86400000));

// --- fixtures
sheets['Company_Profile'] = mkSheet('Company_Profile');
sheets['Company_Profile'].rows = [['Key', 'Value', 'Notes'], ['brand_name', 'ProEase Labs'], ['contact_email', 'owner@proease.test'], ['whatsapp_number', '60123456789'], ['payment_page_url', 'https://x.test/ProEase-Labs/payment.html']];
sheets['Products'] = mkSheet('Products');
sheets['Products'].rows = [['Product_Name', 'Slug', 'Visible', 'Sort_Order'], ['ProEase+', 'proease-plus', 'TRUE', 1], ['BijakTutor', 'bijaktutor', 'TRUE', 2], ['FL by Muhd Isa', 'flbymuhdisa', 'TRUE', 3]];
run('setupIntakeTabs_')();
// Owner and worker sign-in
const salt = 'salt-1'; props.ADMIN_PASSWORD_SALT = salt; props.ADMIN_SESSION_VERSION = 'v1';
props.ADMIN_PASSWORD_HASH = run('passwordHash_')('owner-password-123', salt);
const owner = post({ action: 'adminLogin', password: 'owner-password-123' }).token;
const wSalt = 'wsalt';
sheets['Internal_Users'] = mkSheet('Internal_Users');
sheets['Internal_Users'].rows = [run('SEED').userHeaders, ['U1', 'worker@proease.test', 'Wan', 'worker', 'Active', wSalt, run('passwordHash_')('worker-password-123', wSalt), 'FALSE', 'sv1', '', '', '']];
const worker = post({ action: 'workerLogin', email: 'worker@proease.test', password: 'worker-password-123' }).token;
const admin = (action, data, token) => post(Object.assign({ action, token: token || owner }, data || {}));
const create = (input) => admin('adminIntakeCreate', { intake: Object.assign({ customerName: 'Aisyah Rahman', customerEmail: 'aisyah@x.test', customerPhone: '0123456789', products: ['proease-plus'] }, input || {}) });
const tokenOf = link => /[?&]t=([a-f0-9]+)/.exec(link)[1];
const view = (i, tk) => post({ action: 'intakeView', i, t: tk });
const submit = (i, tk, answers, extra) => post(Object.assign({ action: 'intakeSubmit', i, t: tk, answers }, extra || {}));
const rowOf = id => { const s = sheets['Intake_Requests']; const h = s.rows[0]; const r = s.rows.find(x => x[0] === id); return Object.fromEntries(h.map((k, i) => [k, rawCell(r[i])])); };
const base = { q_business_name: 'Kedai Aisyah', q_your_name: 'Aisyah Rahman', q_email: 'aisyah@x.test', q_phone: '60123456789', q_country: 'Malaysia', q_build: 'A POS for two outlets', q_pdpa: true, q_pp_scope: 'Both' };
const clearFailures = () => { for (const k of [...cacheStore.keys()]) if (k.indexOf('intake_fail_') === 0 || k.indexOf('intake_dup_') === 0) cacheStore.delete(k); };

// --- setup and questions
t('setup seeds the questions once and makes both tabs', () => {
  assert.ok(sheets['Intake_Requests'] && sheets['Intake_Questions']);
  const n = sheets['Intake_Questions'].rows.length;
  assert.ok(n > 30);
  run('setupIntakeTabs_')();
  assert.strictEqual(sheets['Intake_Questions'].rows.length, n);
});
t('every seeded Show_If and Type is valid, Consent is required', () => {
  const qs = run('intakeQuestions_')();
  const types = run('INTAKE_').TYPES;
  qs.forEach(q => assert.ok(types.includes(q.type), q.id));
  const pdpa = qs.find(q => q.id === 'q_pdpa'); assert.ok(pdpa.required); assert.strictEqual(pdpa.type, 'checkbox');
});

// --- links and tokens
let A, aTok;
t('owner creates a link: INT-YYYY-NNN, long token, only a hash stored', () => {
  const r = create(); assert.ok(r.ok, JSON.stringify(r));
  A = r.intake.Intake_ID; aTok = tokenOf(r.link);
  assert.ok(new RegExp('^INT-' + today.slice(0, 4) + '-\\d{3}$').test(A), A);
  assert.ok(r.link.startsWith('https://x.test/ProEase-Labs/intake.html?i=' + A + '&t='));
  assert.ok(aTok.length >= 64);
  const row = rowOf(A);
  assert.ok(!JSON.stringify(sheets['Intake_Requests'].rows).includes(aTok), 'raw token must not be stored');
  assert.ok(/^[a-f0-9]{64}$/.test(row.Token_Hash));
  assert.strictEqual(row.Status, 'Link sent');
  assert.strictEqual(display(sheets['Intake_Requests'].rows.find(x => x[0] === A)[5]), ymd(new Date(Date.now() + 14 * 86400000)));
  assert.ok(!('Token_Hash' in r.intake));
});
t('IDs count up within the year', () => { const r = create({ customerName: 'Second Person' }); assert.strictEqual(Number(r.intake.Intake_ID.slice(-3)), Number(A.slice(-3)) + 1); });
t('create checks products and contact details', () => {
  assert.match(create({ products: ['not-a-product'] }).message, /Unknown product/);
  assert.match(create({ products: [] }).message, /at least one product/);
  assert.match(create({ customerEmail: '', customerPhone: '' }).message, /email address or a WhatsApp/);
  assert.ok(create({ products: ['custom', 'bijaktutor'] }).ok);
});
t('a valid link shows only what the form needs', () => {
  const v = view(A, aTok);
  assert.strictEqual(v.state, 'open');
  assert.strictEqual(v.intake.id, A);
  assert.strictEqual(v.prefill.q_email, 'aisyah@x.test');
  const titles = v.sections.map(s => s.title);
  assert.ok(titles.includes('ProEase+') && !titles.includes('BijakLearn') && !titles.includes('Custom project'), titles.join());
  const str = JSON.stringify(v);
  ['Token_Hash', 'Notes', 'Timeline', 'Created_By', 'Answers_JSON'].forEach(k => assert.ok(!str.includes(k), k));
});
t('wrong token, token of another request and bad IDs are refused', () => {
  clearFailures();
  assert.strictEqual(view(A, 'f'.repeat(64)).error, 'INVALID_LINK');
  const other = create({ customerName: 'Other' });
  assert.strictEqual(view(A, tokenOf(other.link)).error, 'INVALID_LINK');
  assert.strictEqual(view('INT-1999-001', aTok).error, 'INVALID_LINK');
  assert.strictEqual(view('nonsense', aTok).error, 'INVALID_LINK');
  assert.strictEqual(submit(A, 'f'.repeat(64), base).error, 'INVALID_LINK');
});
t('token guessing is rate-limited per request, then the real link works again later', () => {
  clearFailures();
  let last;
  for (let i = 0; i < 10; i++) last = view(A, crypto.randomBytes(32).toString('hex'));
  assert.strictEqual(last.error, 'TRY_LATER');
  assert.strictEqual(view(A, aTok).error, 'TRY_LATER');
  clearFailures();
  assert.strictEqual(view(A, aTok).state, 'open');
});

// --- validation and Show_If
t('required answers are enforced on the server', () => {
  const r = submit(A, aTok, Object.assign({}, base, { q_pdpa: false, q_build: '' }));
  assert.strictEqual(r.error, 'VALIDATION');
  const ids = r.fields.map(f => f.id);
  assert.ok(ids.includes('q_pdpa') && ids.includes('q_build'), ids.join());
  assert.strictEqual(rowOf(A).Status, 'Link sent');
});
t('types are checked on the server (email, options, link, number)', () => {
  const r = submit(A, aTok, Object.assign({}, base, { q_email: 'not-an-email', q_country: 'Mars', q_website: 'javascript:alert(1)', q_staff: 'lots' }));
  const ids = r.fields.map(f => f.id);
  ['q_email', 'q_country', 'q_website', 'q_staff'].forEach(k => assert.ok(ids.includes(k), k));
});
t('Show_If rules: server evaluator', () => {
  const ok = run('intakeRuleOk_');
  assert.ok(ok('q_staff > 30', { q_staff: '45' }));
  assert.ok(!ok('q_staff > 30', { q_staff: '30' }));
  assert.ok(!ok('q_staff > 30', {}));
  assert.ok(ok('q_country = other', { q_country: 'Other' }));
  assert.ok(ok('q_country != Malaysia', { q_country: 'Singapore' }));
  assert.ok(ok('q_pp_modules contains Payroll', { q_pp_modules: ['Inventory', 'Payroll'] }));
  assert.ok(ok('q_website is empty', {}));
  assert.ok(!ok('q_website is not empty', { q_website: '' }));
  assert.ok(ok('q_staff >= 5 and q_country = Malaysia', { q_staff: '5', q_country: 'Malaysia' }));
  assert.ok(!ok('q_staff >= 5 and q_country = Malaysia', { q_staff: '5', q_country: 'Other' }));
  assert.ok(ok('', {}));
});
t('Show_If rules: the form page and the server agree', () => {
  const Rules = require('../assets/js/intake.js');
  const server = run('intakeRuleOk_');
  const rules = ['q_staff > 30', 'q_staff <= 2', 'q_country = Other', 'q_country != Malaysia', 'q_pp_modules contains Payroll', 'q_website is empty', 'q_website is not empty', 'q_pdpa = true', 'q_staff >= 5 and q_country = Malaysia', 'garbage rule here', ''];
  const samples = [{}, { q_staff: '31' }, { q_staff: '2', q_country: 'Other' }, { q_country: 'Malaysia', q_staff: '9' }, { q_pp_modules: ['Payroll'] }, { q_pp_modules: [] }, { q_website: 'https://a.test' }, { q_pdpa: true }, { q_pdpa: false }];
  rules.forEach(r => samples.forEach(s => assert.strictEqual(Rules.ok(r, s), server(r, s), r + ' ' + JSON.stringify(s))));
});
t('hidden questions are not required and their answers are dropped', () => {
  // Add a rule-driven question: required only for big teams.
  sheets['Intake_Questions'].rows.push(['About you and your business', 191, 'q_hr_size', 'HR team size', 'number', '', 'TRUE', '', 'q_staff > 30', '', 'TRUE']);
  run('clearIntakeCache_')();
  const sections = run('intakeSectionsFor_')(['proease-plus']);
  const small = run('intakeValidate_')(sections, Object.assign({}, base, { q_staff: '10', q_hr_size: '3' }));
  assert.strictEqual(small.errors.length, 0, JSON.stringify(small.errors));
  assert.ok(!('q_hr_size' in small.answers));
  const big = run('intakeValidate_')(sections, Object.assign({}, base, { q_staff: '50' }));
  assert.strictEqual(JSON.stringify(big.errors.map(e => e.id)), '["q_hr_size"]');
  sheets['Intake_Questions'].rows.pop(); run('clearIntakeCache_')();
});
t('answers for products not on the link are dropped', () => {
  const v = run('intakeValidate_')(run('intakeSectionsFor_')(['proease-plus']), Object.assign({}, base, { q_bl_type: 'Primary school', q_unknown: 'x' }));
  assert.ok(!('q_bl_type' in v.answers) && !('q_unknown' in v.answers));
});
t('hidden questions in the sheet (Visible FALSE) are not shown', () => {
  const rows = sheets['Intake_Questions'].rows; const i = rows.findIndex(r => r[2] === 'q_reg_no'); rows[i][10] = 'FALSE';
  run('clearIntakeCache_')();
  assert.ok(!JSON.stringify(view(A, aTok).sections).includes('q_reg_no'));
  rows[i][10] = 'TRUE'; run('clearIntakeCache_')();
});

// --- submit, burn, double submit
t('honeypot: fake success, nothing saved, link still works', () => {
  const r = submit(A, aTok, base, { website: 'spam.example' });
  assert.ok(r.ok);
  assert.strictEqual(rowOf(A).Status, 'Link sent');
  assert.strictEqual(view(A, aTok).state, 'open');
});
let mailsBefore;
t('submit saves answers, burns the token and emails the owner once', () => {
  mailsBefore = mails.length;
  const r = submit(A, aTok, Object.assign({}, base, { q_anything_else: '=HYPERLINK("http://evil.test","x")', q_pain: '+cmd', q_pp_modules: ['Payroll', 'Inventory'] }));
  assert.ok(r.ok, JSON.stringify(r)); assert.strictEqual(r.reference, A);
  const row = rowOf(A);
  assert.strictEqual(row.Status, 'Submitted');
  assert.ok(/^used:/.test(row.Token_Hash));
  assert.ok(row.Submitted_At);
  const saved = JSON.parse(row.Answers_JSON);
  assert.strictEqual(saved.answers.q_business_name, 'Kedai Aisyah');
  assert.strictEqual(JSON.stringify(saved.answers.q_pp_modules), '["Payroll","Inventory"]');
  assert.ok(saved.layout.some(s => s.section === 'ProEase+'));
  assert.strictEqual(mails.length, mailsBefore + 1);
  assert.strictEqual(mails[mails.length - 1].to, 'owner@proease.test');
  assert.match(mails[mails.length - 1].subject, new RegExp(A));
});
t('formula injection is neutralised in every saved answer', () => {
  const a = JSON.parse(rowOf(A).Answers_JSON).answers;
  assert.ok(a.q_anything_else.startsWith("'="));
  assert.ok(a.q_pain.startsWith("'+"));
  sheets['Intake_Requests'].rows.slice(1).forEach(r => r.forEach(c => { const v = rawCell(c); if (typeof v === 'string') assert.ok(!/^[=+\-@]/.test(v), v); }));
});
t('after submit the link shows the closed message and nothing else', () => {
  const v = view(A, aTok);
  assert.strictEqual(v.state, 'closed');
  assert.strictEqual(v.message, 'This form has been submitted and is now closed. Thank you.');
  assert.strictEqual(Object.keys(v).sort().join(), 'message,ok,state');
  assert.ok(!JSON.stringify(v).includes('Kedai'));
});
t('a second submit is refused and changes nothing', () => {
  cacheStore.delete('intake_dup_' + A);
  const before = rowOf(A).Answers_JSON;
  const r = submit(A, aTok, Object.assign({}, base, { q_business_name: 'Changed' }));
  assert.strictEqual(r.ok, false); assert.strictEqual(r.error, 'CLOSED');
  assert.strictEqual(rowOf(A).Answers_JSON, before);
  assert.strictEqual(mails.length, mailsBefore + 1);
});
t('a quick double tap returns the same reference without a second save', () => {
  const r = create({ customerName: 'Double Tap' }); const id = r.intake.Intake_ID, tk = tokenOf(r.link);
  const n = mails.length;
  assert.ok(submit(id, tk, base).ok);
  const again = submit(id, tk, base);
  assert.ok(again.ok && again.duplicate); assert.strictEqual(again.reference, id);
  assert.strictEqual(mails.length, n + 1);
});
t('a submitted request cannot get a replacement link', () => {
  assert.match(admin('adminIntakeReplace', { intakeId: A }).message, /already been submitted/);
});

// --- expiry
t('expired links show expired and cannot submit; expiry is the end of that day', () => {
  const r = create({ customerName: 'Late Lim' }); const id = r.intake.Intake_ID, tk = tokenOf(r.link);
  const rowIdx = sheets['Intake_Requests'].rows.findIndex(x => x[0] === id) + 1;
  run('intakeSetFields_')(rowIdx, { Expires_On: today });
  assert.strictEqual(view(id, tk).state, 'open');
  run('intakeSetFields_')(rowIdx, { Expires_On: yesterday });
  assert.strictEqual(view(id, tk).state, 'expired');
  assert.strictEqual(submit(id, tk, base).error, 'EXPIRED');
  assert.strictEqual(admin('adminIntakeUpdate', { intakeId: id, intake: { expiresOn: plus3 } }).ok, true);
  assert.strictEqual(view(id, tk).state, 'open');
  assert.match(admin('adminIntakeUpdate', { intakeId: id, intake: { expiresOn: yesterday } }).message, /past/);
});
t('custom expiry in days is used and capped', () => {
  const r = create({ customerName: 'Short', expiryDays: 3 });
  assert.strictEqual(r.intake.Expires_On, plus3);
  const r2 = create({ customerName: 'Long', expiryDays: 500 });
  assert.strictEqual(r2.intake.Expires_On, ymd(new Date(Date.now() + 90 * 86400000)));
});

// --- replacement
t('replacement link works and the old one stops, logged with who and when', () => {
  const r = create({ customerName: 'Replace Rina' }); const id = r.intake.Intake_ID, oldTk = tokenOf(r.link);
  clearFailures();
  const rep = admin('adminIntakeReplace', { intakeId: id, intake: { expiryDays: 7 } });
  assert.ok(rep.ok, JSON.stringify(rep));
  const newTk = tokenOf(rep.link);
  assert.notStrictEqual(newTk, oldTk);
  assert.strictEqual(view(id, oldTk).error, 'INVALID_LINK');
  assert.strictEqual(submit(id, oldTk, base).error, 'INVALID_LINK');
  assert.strictEqual(view(id, newTk).state, 'open');
  const tl = JSON.parse(rowOf(id).Timeline_JSON);
  const ev = tl.find(e => /Replacement link/.test(e.what));
  assert.ok(ev && ev.who === 'Owner' && ev.at);
  assert.ok(submit(id, newTk, base).ok);
});

// --- email and admin access
t('email a link: only a real current link, sent to the stored address', () => {
  const r = create({ customerName: 'Mail Mei', customerEmail: 'mei@x.test' }); const id = r.intake.Intake_ID;
  const n = mails.length;
  assert.ok(admin('adminIntakeEmail', { intakeId: id, link: r.link }).ok);
  assert.strictEqual(mails.length, n + 1);
  const m = mails[mails.length - 1];
  assert.strictEqual(m.to, 'mei@x.test'); assert.ok(m.body.includes(r.link)); assert.ok(m.body.includes('Hi Mail'));
  const fake = r.link.replace(/t=[a-f0-9]+/, 't=' + 'a'.repeat(64));
  assert.match(admin('adminIntakeEmail', { intakeId: id, link: fake }).message, /no longer valid/);
  assert.ok(create({ customerName: 'Mail Now', customerEmail: 'now@x.test', sendEmail: true }).emailed);
});
t('team accounts can read requests but cannot create, replace, email or edit', () => {
  assert.ok(worker, 'worker signed in');
  const d = admin('adminData', {}, worker);
  assert.ok(d.ok && d.intakeRequests.length > 0);
  ['adminIntakeCreate', 'adminIntakeReplace', 'adminIntakeEmail', 'adminIntakeUpdate', 'adminIntakeLog'].forEach(a => assert.strictEqual(admin(a, { intakeId: A, intake: { customerName: 'X', customerEmail: 'x@x.test', products: ['custom'] } }, worker).error, 'FORBIDDEN', a));
  assert.strictEqual(post({ action: 'adminIntakeCreate', intake: {} }).error, 'UNAUTHORIZED');
});
t('admin data never includes the token hash', () => {
  const d = admin('adminData');
  assert.ok(d.intakeRequests.length > 3);
  d.intakeRequests.forEach(r => assert.ok(!('Token_Hash' in r)));
  assert.ok(!JSON.stringify(d.intakeRequests).match(/[a-f0-9]{64}/));
  const a = d.intakeRequests.find(r => r.Intake_ID === A);
  assert.strictEqual(a.Link_Status, 'Submitted');
  assert.ok(a.Product_Names.includes('ProEase+'));
});
t('notes and close are saved with a timeline entry; closing stops the link', () => {
  const r = create({ customerName: 'Close Chan' }); const id = r.intake.Intake_ID, tk = tokenOf(r.link);
  assert.ok(admin('adminIntakeUpdate', { intakeId: id, intake: { notes: '=SUM(A1)' } }).ok);
  assert.strictEqual(rowOf(id).Notes, "'=SUM(A1)");
  assert.ok(admin('adminIntakeUpdate', { intakeId: id, intake: { close: true } }).ok);
  assert.strictEqual(rowOf(id).Status, 'Closed');
  assert.strictEqual(view(id, tk).state, 'closed');
  assert.strictEqual(submit(id, tk, base).error, 'CLOSED');
  assert.ok(JSON.parse(rowOf(id).Timeline_JSON).some(e => e.what === 'Request closed'));
});
t('the public endpoint has no way to list or read requests', () => {
  ['intakeList', 'intakeAnswers', 'adminData'].forEach(a => { const r = post({ action: a, i: A, t: aTok }); assert.ok(!JSON.stringify(r).includes('Kedai'), a); });
});
t('editing Intake_Questions clears the question cache', () => {
  run('intakeQuestions_')();
  assert.ok(cacheStore.has('proease_intake_q_v1'));
  run('onEdit')({ range: { getSheet: () => ({ getName: () => 'Intake_Questions' }) } });
  assert.ok(!cacheStore.has('proease_intake_q_v1'));
});
t('the enquiry form still works next to the intake form', () => {
  sheets['Company_Profile'].rows.push(['inquiry_categories', 'General | Custom Project']);
  run('clearCache')();
  const r = post({ name: 'Walk In', email: 'w@x.test', category: 'General', message: 'Hi' });
  assert.ok(r.ok, JSON.stringify(r));
});

// --- "Send intake form" from a website enquiry
const Prefill = require('../assets/js/intake-prefill.js');
const choices = [{ slug: 'proease-plus', name: 'ProEase+' }, { slug: 'bijaktutor', name: 'BijakTutor' }, { slug: 'flbymuhdisa', name: 'FL by Muhd Isa' }, { slug: 'custom', name: 'Custom project' }];
t('prefill maps the enquiry product to a Products slug, else Custom project', () => {
  assert.strictEqual(Prefill.productSlugFor('ProEase+', choices), 'proease-plus');
  assert.strictEqual(Prefill.productSlugFor('  proease+ ', choices), 'proease-plus');
  assert.strictEqual(Prefill.productSlugFor('bijaktutor', choices), 'bijaktutor');
  assert.strictEqual(Prefill.productSlugFor('FLbyMuhdIsa', choices), 'flbymuhdisa');
  assert.strictEqual(Prefill.productSlugFor('FL by Muhd Isa', choices), 'flbymuhdisa');
  assert.strictEqual(Prefill.productSlugFor('Proease Plus', choices), 'proease-plus');
  assert.strictEqual(Prefill.productSlugFor('Custom Project', choices), 'custom');
  assert.strictEqual(Prefill.productSlugFor('', choices), 'custom');
  assert.strictEqual(Prefill.productSlugFor('ProEase Studio', choices), 'custom');
  assert.strictEqual(Prefill.productSlugFor('ProEase', choices), 'custom', 'a near name is not a match');
});
t('prefill copies name, email and WhatsApp from the enquiry and keeps its reference', () => {
  const p = Prefill.fromEnquiry({ Reference: 'pel-261207-o6rw', Name: ' Aisyah Rahman ', Email: 'Aisyah@X.test', Phone_WhatsApp: "'+60 12-345 6789", Selected_Product: 'BijakTutor' }, choices);
  assert.deepStrictEqual([p.enquiryRef, p.customerName, p.customerEmail, p.customerPhone, p.products.join()], ['PEL-261207-O6RW', 'Aisyah Rahman', 'aisyah@x.test', '+60 12-345 6789', 'bijaktutor']);
  assert.ok(p.productMatched);
  const q = Prefill.fromEnquiry({ Reference: 'PEL-1', Name: 'B', Selected_Product: 'Something New' }, choices);
  assert.deepStrictEqual([q.products.join(), q.productMatched, q.customerEmail, q.customerPhone], ['custom', false, '', '']);
  assert.ok(Prefill.fromEnquiry({ Selected_Product: 'Custom Project' }, choices).productMatched);
});
t('intakesFor finds the intake rows linked to an enquiry, newest first', () => {
  const rows = [{ Intake_ID: 'INT-2026-009', Enquiry_Ref: 'PEL-A' }, { Intake_ID: 'INT-2026-010', Enquiry_Ref: 'pel-a' }, { Intake_ID: 'INT-2026-011', Enquiry_Ref: 'PEL-B' }, { Intake_ID: 'INT-2026-012' }];
  assert.deepStrictEqual(Prefill.intakesFor('PEL-A', rows).map(r => r.Intake_ID), ['INT-2026-010', 'INT-2026-009']);
  assert.deepStrictEqual(Prefill.intakesFor('', rows), []);
});
const enquiryRef = post({ name: 'Web Lead', email: 'lead@x.test', phone: '0123456789', category: 'General', product: 'BijakTutor', message: 'Need tutoring app' }).reference;
t('an intake sent from an enquiry stores the enquiry reference and shows it to the console', () => {
  assert.match(enquiryRef, /^PEL-\d{6}-[A-Z0-9]+$/);
  const r = create({ customerName: 'Web Lead', customerEmail: 'lead@x.test', products: ['bijaktutor'], enquiryRef: enquiryRef.toLowerCase() });
  assert.ok(r.ok, JSON.stringify(r));
  assert.strictEqual(r.intake.Enquiry_Ref, enquiryRef);
  assert.strictEqual(rowOf(r.intake.Intake_ID).Enquiry_Ref, enquiryRef);
  assert.ok(JSON.parse(rowOf(r.intake.Intake_ID).Timeline_JSON)[0].what.includes('from enquiry ' + enquiryRef));
  const d = admin('adminData');
  assert.ok(d.requests.some(q => q.Reference === enquiryRef));
  assert.deepStrictEqual(Prefill.intakesFor(enquiryRef, d.intakeRequests).map(x => x.Intake_ID), [r.intake.Intake_ID]);
  // A replacement link keeps the link to the enquiry.
  const rep = admin('adminIntakeReplace', { intakeId: r.intake.Intake_ID, intake: { expiryDays: 5 } });
  assert.ok(rep.ok, JSON.stringify(rep));
  assert.strictEqual(rowOf(r.intake.Intake_ID).Enquiry_Ref, enquiryRef);
});
t('an intake without an enquiry still works and leaves the reference empty', () => {
  const r = create({ customerName: 'No Enquiry' });
  assert.ok(r.ok);
  assert.strictEqual(rowOf(r.intake.Intake_ID).Enquiry_Ref, '');
});
t('an unknown or malformed enquiry reference is refused and nothing is saved', () => {
  const before = sheets['Intake_Requests'].rows.length;
  assert.match(create({ enquiryRef: 'PEL-000000-ZZZZ' }).message, /could not be found/);
  assert.match(create({ enquiryRef: '=HYPERLINK("x")' }).message, /not valid/);
  assert.strictEqual(sheets['Intake_Requests'].rows.length, before);
});
t('team accounts cannot send an intake form from an enquiry', () => {
  assert.strictEqual(admin('adminIntakeCreate', { intake: { customerName: 'X', customerEmail: 'x@x.test', products: ['custom'], enquiryRef } }, worker).error, 'FORBIDDEN');
});
t('an older Intake_Requests tab without the new columns gets them added on the next send', () => {
  const s = sheets['Intake_Requests'];
  const col = s.rows[0].indexOf('Enquiry_Ref');
  assert.deepStrictEqual(s.rows[0].slice(col), ['Enquiry_Ref', 'Previous_ID', 'Prefill_JSON', 'Customer_ID']);
  s.rows.forEach(row => { row.length = col; });
  const r = create({ customerName: 'Legacy Tab', enquiryRef });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepStrictEqual(s.rows[0].slice(col), ['Enquiry_Ref', 'Previous_ID', 'Prefill_JSON', 'Customer_ID']);
  assert.strictEqual(rowOf(r.intake.Intake_ID).Enquiry_Ref, enquiryRef);
});

// --- adding an enquiry by hand (phone, WhatsApp, walk-in)
const manual = (e, token) => admin('adminEnquiryAdd', { enquiry: Object.assign({ name: 'Phone Caller', phone: '012-345 6789', channel: 'Phone call', category: 'General', product: 'ProEase+', message: 'Called about POS' }, e || {}) }, token);
const enqRow = ref => { const s = sheets['Enquiries_&_Requests']; const h = s.rows[0]; const r = s.rows.find(x => display(x[h.indexOf('Reference')]) === ref); return r && Object.fromEntries(h.map((k, i) => [k, rawCell(r[i])])); };
t('the owner can add an enquiry by hand; it gets a PEL reference and a Manual source', () => {
  const r = manual();
  assert.ok(r.ok, JSON.stringify(r));
  assert.match(r.reference, /^PEL-\d{6}-[A-Z0-9]+$/);
  const row = enqRow(r.reference);
  assert.strictEqual(row.Source_Page, 'Manual: Phone call');
  assert.strictEqual(row.Status, 'New');
  assert.strictEqual(row.Selected_Product, 'ProEase+');
  assert.strictEqual(row.Phone_WhatsApp, '012-345 6789');
  assert.match(row.User_Agent, /admin console by Owner/);
  const d = admin('adminData');
  assert.ok(d.requests.some(q => q.Reference === r.reference));
  assert.ok(d.enquiryChannels.includes('WhatsApp') && d.inquiryCategories.includes('General'));
});
t('a hand-added enquiry guards every field against formulas', () => {
  const r = manual({ name: '=HYPERLINK("http://x","a")', company: '+SUM(1)', email: '', phone: '+60123456789', plan: '@x', message: '-2+3', notes: '=1+1' });
  assert.ok(r.ok, JSON.stringify(r));
  const row = enqRow(r.reference);
  assert.strictEqual(row.Name, "'=HYPERLINK(\"http://x\",\"a\")");
  assert.strictEqual(row.Company, "'+SUM(1)");
  assert.strictEqual(row.Phone_WhatsApp, "'+60123456789");
  assert.strictEqual(row.Selected_Plan, "'@x");
  assert.strictEqual(row.Message_Requirements, "'-2+3");
  assert.strictEqual(row.Follow_Up_Notes, "'=1+1");
});
t('a hand-added enquiry is checked like the website form', () => {
  const before = sheets['Enquiries_&_Requests'].rows.length;
  assert.match(manual({ email: '', phone: '' }).message, /email address or a WhatsApp/);
  assert.match(manual({ channel: 'Carrier pigeon' }).message, /how the enquiry came in/);
  assert.match(manual({ category: 'Not a category' }).message, /enquiry type/);
  assert.match(manual({ name: 'A' }).message, /customer name/);
  assert.match(manual({ email: 'not-an-email' }).message, /valid email/);
  assert.strictEqual(sheets['Enquiries_&_Requests'].rows.length, before);
});
t('team accounts and signed-out callers cannot add enquiries', () => {
  const before = sheets['Enquiries_&_Requests'].rows.length;
  assert.strictEqual(manual({}, worker).error, 'FORBIDDEN');
  assert.strictEqual(post({ action: 'adminEnquiryAdd', enquiry: { name: 'X Y', phone: '0123456789', channel: 'Phone call', category: 'General' } }).error, 'UNAUTHORIZED');
  assert.strictEqual(sheets['Enquiries_&_Requests'].rows.length, before);
});
t('a hand-added enquiry can be sent an intake form like a website one', () => {
  const ref = manual({ name: 'Walk In Wong', email: 'wong@x.test', channel: 'Walk-in', product: 'FL by Muhd Isa' }).reference;
  const d = admin('adminData');
  const e = d.requests.find(q => q.Reference === ref);
  const p = Prefill.fromEnquiry(e, choices);
  assert.deepStrictEqual([p.customerName, p.customerEmail, p.products.join()], ['Walk In Wong', 'wong@x.test', 'flbymuhdisa']);
  const r = create({ customerName: p.customerName, customerEmail: p.customerEmail, customerPhone: p.customerPhone, products: p.products, enquiryRef: p.enquiryRef });
  assert.ok(r.ok, JSON.stringify(r));
  assert.strictEqual(rowOf(r.intake.Intake_ID).Enquiry_Ref, ref);
});

// --- Reply on WhatsApp
t('the WhatsApp reply link goes to the customer number with the thank-you text filled in', () => {
  const e = { Reference: 'PEL-261213-AB12', Name: 'Siti Aminah', Phone_WhatsApp: "'012-777 8888" };
  const url = Prefill.whatsappReplyUrl(e, '', 'ProEase Labs');
  assert.ok(url.startsWith('https://wa.me/60127778888?text='), url);
  assert.strictEqual(decodeURIComponent(url.split('text=')[1]), 'Hi Siti, thank you for contacting ProEase Labs (ref PEL-261213-AB12). How can I help you?');
  assert.strictEqual(Prefill.whatsappReplyText(e, 'Salam {name}! Re {reference} from {brand}.', 'PEL'), 'Salam Siti Aminah! Re PEL-261213-AB12 from PEL.');
  assert.strictEqual(Prefill.whatsappReplyText({ Name: '' }, '', ''), 'Hi there, thank you for contacting ProEase Labs. How can I help you?');
  assert.strictEqual(Prefill.whatsappReplyUrl({ Name: 'X', Email: 'x@x.test', Phone_WhatsApp: '' }, '', ''), null);
  assert.strictEqual(Prefill.whatsappReplyUrl({ Name: 'X', Phone_WhatsApp: '123' }, '', ''), null);
  assert.strictEqual(Prefill.whatsappNumber('+65 9123 4567'), '6591234567');
  assert.ok(decodeURIComponent(Prefill.whatsappReplyUrl({ Name: 'A&B ?#', Phone_WhatsApp: '0123456789' }, '', '').split('text=')[1]).startsWith('Hi A&B, thank you'));
});
t('the server default and the page fallback use the same WhatsApp text', () => {
  assert.strictEqual(run('WHATSAPP_REPLY_DEFAULT_'), Prefill.WHATSAPP_REPLY_DEFAULT);
});
t('setup adds whatsapp_reply_message to Company_Profile once, without overwriting an edit', () => {
  const rowsOf = () => sheets['Company_Profile'].rows.filter(r => r[0] === 'whatsapp_reply_message');
  run('setupSheets')();
  assert.strictEqual(rowsOf().length, 1);
  rowsOf()[0][1] = 'Edited {first_name}';
  run('setupSheets')();
  assert.strictEqual(rowsOf().length, 1);
  assert.strictEqual(rowsOf()[0][1], 'Edited {first_name}');
  run('clearCache')();
  assert.strictEqual(admin('adminData').company.whatsapp_reply_message, 'Edited {first_name}');
});

// --- delete a form so a fresh link can be sent
t('the owner can delete a submitted form: hidden as Deleted, answers kept, link dead', () => {
  const r = create({ customerName: 'Del Ong', enquiryRef }); const id = r.intake.Intake_ID, tk = tokenOf(r.link);
  assert.strictEqual(submit(id, tk, base).state, 'submitted');
  const d = admin('adminIntakeDelete', { intakeId: id });
  assert.ok(d.ok, JSON.stringify(d));
  assert.strictEqual(d.intake.Link_Status, 'Deleted');
  const row = rowOf(id);
  assert.strictEqual(row.Status, 'Deleted');
  assert.ok(JSON.parse(row.Answers_JSON).answers.q_business_name, 'answers kept');
  assert.ok(JSON.parse(row.Timeline_JSON).some(e => /Deleted in the admin console/.test(e.what)));
  clearFailures();
  assert.strictEqual(view(id, tk).state, 'closed');
  assert.strictEqual(submit(id, tk, base).error, 'CLOSED');
  assert.match(admin('adminIntakeReplace', { intakeId: id }).message, /was deleted/);
  assert.match(admin('adminIntakeUpdate', { intakeId: id, intake: { close: true } }).message, /was deleted/);
  assert.match(admin('adminIntakeDelete', { intakeId: id }).message, /was deleted/);
});
t('deleting an unsent-yet-open form stops its link too', () => {
  const r = create({ customerName: 'Open Del' }); const id = r.intake.Intake_ID, tk = tokenOf(r.link);
  assert.strictEqual(view(id, tk).state, 'open');
  assert.ok(admin('adminIntakeDelete', { intakeId: id }).ok);
  assert.strictEqual(view(id, tk).state, 'closed');
  assert.ok(/^used:/.test(rowOf(id).Token_Hash));
});
t('team accounts and signed-out callers cannot delete a form', () => {
  const r = create({ customerName: 'Keep Me' }); const id = r.intake.Intake_ID;
  assert.strictEqual(admin('adminIntakeDelete', { intakeId: id }, worker).error, 'FORBIDDEN');
  assert.strictEqual(post({ action: 'adminIntakeDelete', intakeId: id }).error, 'UNAUTHORIZED');
  assert.strictEqual(rowOf(id).Status, 'Link sent');
});
t('after a delete, a fresh form can be sent for the same request and it works', () => {
  const first = create({ customerName: 'Resend Raj', enquiryRef }); const id1 = first.intake.Intake_ID, tk1 = tokenOf(first.link);
  assert.strictEqual(submit(id1, tk1, base).state, 'submitted');
  assert.ok(admin('adminIntakeDelete', { intakeId: id1 }).ok);
  const live = Prefill.intakesFor(enquiryRef, admin('adminData').intakeRequests).filter(x => x.Link_Status !== 'Deleted' && x.Customer_Name === 'Resend Raj');
  assert.strictEqual(live.length, 0, 'the request card shows no live form for this customer');
  const second = create({ customerName: 'Resend Raj', enquiryRef }); const id2 = second.intake.Intake_ID, tk2 = tokenOf(second.link);
  assert.notStrictEqual(id2, id1);
  assert.strictEqual(rowOf(id2).Enquiry_Ref, enquiryRef);
  assert.strictEqual(view(id2, tk2).state, 'open');
  assert.strictEqual(submit(id2, tk2, Object.assign({}, base, { q_business_name: 'Raj Again' })).state, 'submitted');
  assert.strictEqual(view(id1, tk1).state, 'closed');
});

// --- send a submitted form back with its answers filled in
t('Send updated form: new link opens with the earlier answers, old link stays closed, old row kept as Superseded', () => {
  clearFailures();
  const first = create({ customerName: 'Upd Ali', enquiryRef }); const id1 = first.intake.Intake_ID, tk1 = tokenOf(first.link);
  const answers1 = Object.assign({}, base, { q_business_name: 'Ali Mart', q_build: 'POS for 3 outlets', q_pp_modules: ['Inventory', 'Payroll'] });
  assert.strictEqual(submit(id1, tk1, answers1).state, 'submitted');
  const res = admin('adminIntakeResend', { intakeId: id1, intake: { expiryDays: 7 } });
  assert.ok(res.ok, JSON.stringify(res));
  const id2 = res.intake.Intake_ID, tk2 = tokenOf(res.link);
  assert.notStrictEqual(id2, id1);
  // old row: kept, Superseded, answers intact, link closed, timeline says who replaced it
  const old = rowOf(id1);
  assert.strictEqual(old.Status, 'Superseded');
  assert.strictEqual(JSON.parse(old.Answers_JSON).answers.q_business_name, 'Ali Mart');
  assert.ok(JSON.parse(old.Timeline_JSON).some(e => e.what === 'Replaced by ' + id2 + ' (updated form sent)' && e.who === 'Owner'));
  assert.strictEqual(view(id1, tk1).state, 'closed');
  assert.ok(!('prefill' in view(id1, tk1)));
  // new row: linked to the old one and the same enquiry
  const nu = rowOf(id2);
  assert.deepStrictEqual([nu.Previous_ID, nu.Enquiry_Ref, nu.Status, nu.Customer_Name, nu.Products], [id1, enquiryRef, 'Link sent', 'Upd Ali', 'proease-plus']);
  assert.ok(JSON.parse(nu.Timeline_JSON)[0].what.includes('answers from ' + id1));
  // the new valid token gets the earlier answers, except the consent tick
  const v = view(id2, tk2);
  assert.strictEqual(v.state, 'open');
  assert.strictEqual(v.intake.updating, true);
  assert.strictEqual(v.prefill.q_business_name, 'Ali Mart');
  assert.deepStrictEqual(v.prefill.q_pp_modules, ['Inventory', 'Payroll']);
  assert.ok(!('q_pdpa' in v.prefill), 'consent is asked again');
  // a wrong token gets nothing
  const bad = view(id2, 'f'.repeat(64));
  assert.strictEqual(bad.error, 'INVALID_LINK');
  assert.ok(!JSON.stringify(bad).includes('Ali Mart'));
  // admin data hides the copy and shows both rows with their statuses
  const d = admin('adminData');
  assert.ok(!JSON.stringify(d.intakeRequests).includes('Prefill_JSON'));
  assert.strictEqual(d.intakeRequests.find(x => x.Intake_ID === id1).Link_Status, 'Superseded');
  assert.strictEqual(d.intakeRequests.find(x => x.Intake_ID === id2).Previous_ID, id1);
  // resubmitting burns the new token and clears the copy
  clearFailures();
  assert.strictEqual(submit(id2, tk2, Object.assign({}, answers1, { q_build: 'POS for 4 outlets' })).state, 'submitted');
  const done = rowOf(id2);
  assert.strictEqual(done.Status, 'Submitted');
  assert.ok(/^used:/.test(done.Token_Hash));
  assert.strictEqual(done.Prefill_JSON, '');
  assert.strictEqual(JSON.parse(done.Answers_JSON).answers.q_build, 'POS for 4 outlets');
  clearFailures();
  const after = view(id2, tk2);
  assert.strictEqual(after.state, 'closed');
  assert.ok(!JSON.stringify(after).includes('Ali Mart'));
  assert.strictEqual(submit(id2, tk2, answers1).error, 'CLOSED');
  // the superseded row can't be changed or sent again
  assert.match(admin('adminIntakeResend', { intakeId: id1 }).message, /replaced by an updated one/);
  assert.match(admin('adminIntakeDelete', { intakeId: id1 }).message, /replaced by an updated one/);
});
t('Send updated form works only on submitted forms, owner only', () => {
  const r = create({ customerName: 'Not Yet' }); const id = r.intake.Intake_ID;
  assert.match(admin('adminIntakeResend', { intakeId: id }).message, /Only a submitted form/);
  clearFailures();
  const s2 = create({ customerName: 'Sub Mitted' }); assert.strictEqual(submit(s2.intake.Intake_ID, tokenOf(s2.link), base).state, 'submitted');
  assert.strictEqual(admin('adminIntakeResend', { intakeId: s2.intake.Intake_ID }, worker).error, 'FORBIDDEN');
  assert.strictEqual(post({ action: 'adminIntakeResend', intakeId: s2.intake.Intake_ID }).error, 'UNAUTHORIZED');
  assert.strictEqual(rowOf(s2.intake.Intake_ID).Status, 'Submitted');
  admin('adminIntakeDelete', { intakeId: s2.intake.Intake_ID });
  assert.match(admin('adminIntakeResend', { intakeId: s2.intake.Intake_ID }).message, /was deleted/);
});
console.log(pass + ' passed');

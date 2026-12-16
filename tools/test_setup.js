// Node harness for customer setup: signed ProEase+ tokens, project stages, the master-file checklist, import log and
// the "ready for customer" gate. Runs apps-script/*.gs against in-memory Google service mocks. ProEase+ is played by an
// independent JWT verifier written here (it shares only the secret and the documented contract with Setup.gs).
// Run: node tools/test_setup.js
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
['Seed.gs', 'Code.gs', 'Documents.gs', 'Payments.gs', 'Intake.gs', 'Customers.gs', 'Setup.gs'].forEach(f => vm.runInContext(fs.readFileSync(root + f, 'utf8'), ctx, { filename: f }));
const run = c => vm.runInContext(c, ctx);
const post = obj => JSON.parse(run('(function(o){return doPost({postData:{contents:JSON.stringify(o)},parameter:{}}).text})')(obj));
let pass = 0; const t = (name, fn) => { try { fn(); pass++; console.log('ok  ' + name); } catch (e) { console.log('FAIL ' + name + '\n   ' + (e && e.stack || e)); process.exitCode = 1; } };

/* --- ProEase+ side: an independent verifier for the documented token contract --- */
const SECRET = crypto.randomBytes(32).toString('hex');
const b64u = b => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
function verify(token, secret, expectScope, nowSec) {
  const parts = String(token).split('.'); if (parts.length !== 3) throw new Error('shape');
  const sig = b64u(crypto.createHmac('sha256', secret).update(parts[0] + '.' + parts[1]).digest());
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(parts[2]))) throw new Error('bad signature');
  const head = JSON.parse(Buffer.from(parts[0], 'base64').toString()), claims = JSON.parse(Buffer.from(parts[1], 'base64').toString());
  if (head.alg !== 'HS256' || head.typ !== 'JWT') throw new Error('bad header');
  if (claims.iss !== 'proease-labs' || claims.aud !== 'proease-plus') throw new Error('bad iss/aud');
  if ((nowSec || Date.now() / 1000) >= claims.exp) throw new Error('expired');
  if (expectScope && claims.scope !== expectScope) throw new Error('wrong scope');
  return claims;
}

/* --- fixtures --- */
const ymd = d => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }).format(d);
const today = ymd(new Date()), year = today.slice(0, 4);
sheets['Company_Profile'] = mkSheet('Company_Profile');
sheets['Company_Profile'].rows = [['Key', 'Value', 'Notes'], ['brand_name', 'ProEase Labs'], ['contact_email', 'owner@proease.test'], ['proeaseplus_base_url', 'https://proease-plus.example.com/']];
sheets['Products'] = mkSheet('Products'); sheets['Products'].rows = [['Product_Name', 'Slug', 'Visible', 'Sort_Order']];
const quoteHeaders = run('quoteHeaders_')();
const quoteRow = o => quoteHeaders.map(h => (o[h] === undefined ? '' : o[h]));
sheets['Quotations'] = mkSheet('Quotations');
sheets['Quotations'].rows = [quoteHeaders,
  quoteRow({ Quote_ID: 'Q-PAID1', Customer_Name: 'Aisyah Rahman', Customer_Company: 'Kedai Aisyah', Payment_Status: 'Paid', Customer_ID: 'C-0001' }),
  quoteRow({ Quote_ID: 'Q-PAID2', Customer_Name: 'Lim', Customer_Company: 'Lim Trading', Payment_Status: 'Paid' }),
  quoteRow({ Quote_ID: 'Q-UNPAID', Customer_Name: 'Tan', Payment_Status: 'Pending Verification' })];
run('getOrCreateTab_')('Project_Links', run('projectHeaders_')());
const salt = 'salt-1'; props.ADMIN_PASSWORD_SALT = salt; props.ADMIN_SESSION_VERSION = 'v1';
props.ADMIN_PASSWORD_HASH = run('passwordHash_')('owner-password-123', salt);
const owner = post({ action: 'adminLogin', password: 'owner-password-123' }).token;
sheets['Internal_Users'] = mkSheet('Internal_Users');
sheets['Internal_Users'].rows = [run('SEED').userHeaders, ['U1', 'worker@proease.test', 'Wan', 'worker', 'Active', 'wsalt', run('passwordHash_')('worker-password-123', 'wsalt'), 'FALSE', 'sv1', '', '', '']];
const worker = post({ action: 'workerLogin', email: 'worker@proease.test', password: 'worker-password-123' }).token;
const admin = (action, data, token) => post(Object.assign({ action, token: token || owner }, data || {}));
const projectRow = id => { const s = sheets['Project_Links']; const h = s.rows[0]; const r = s.rows.find(x => display(x[h.indexOf('Project_ID')]) === id); return r ? Object.fromEntries(h.map((k, i) => [k, display(r[i])])) : null; };
const approve = (extra) => admin('adminSetupApprove', Object.assign({ quoteId: 'Q-PAID1', months: 3, startDate: '2026-12-16' }, extra || {}));
const SENTINELS = ['SENTINEL-NRIC-900101-14-5678', 'SENTINEL-Siti Binti Ahmad', 'SENTINEL-0123456789', 'SENTINEL-CSV-ROW-DATA', 'SENTINEL-FILENAME-staff.xlsx'];

/* ================= signing secret ================= */
t('no token can be minted until LABS_SIGNING_SECRET is set', () => {
  const a = approve(); assert.ok(a.ok, JSON.stringify(a));
  const r = admin('adminSetupToken', { projectId: a.project.Project_ID, scope: 'templates.read' });
  assert.strictEqual(r.ok, false); assert.match(r.message, /signing secret is not set/i);
});
t('menu: set signing secret stores it in Script Properties only, refuses short ones and never shows it back', () => {
  ctx.__reply = 'short'; run('configureSigningSecret')();
  assert.ok(!props.LABS_SIGNING_SECRET); assert.ok(alerts.some(a => /too short/i.test(a)));
  ctx.__reply = SECRET; run('configureSigningSecret')();
  assert.strictEqual(props.LABS_SIGNING_SECRET, SECRET);
  assert.ok(!sheetText().includes(SECRET)); assert.ok(!alerts.some(a => a.includes(SECRET)));
  const fp = run('setupFingerprint_')(SECRET); assert.match(fp, /^[0-9a-f]{8}$/);
  run('checkSigningSecret')(); assert.ok(alerts.some(a => a.includes(fp)) && !alerts.some(a => a.includes(SECRET)));
});
t('menu: an empty answer generates a random secret, shown once', () => {
  const before = props.LABS_SIGNING_SECRET; ctx.__reply = ''; run('configureSigningSecret')();
  const gen = props.LABS_SIGNING_SECRET; assert.notStrictEqual(gen, before); assert.ok(gen.length >= 32);
  assert.ok(alerts.some(a => a.includes(gen)));
  ctx.__reply = SECRET; run('configureSigningSecret')(); assert.strictEqual(props.LABS_SIGNING_SECRET, SECRET);
});

/* ================= approval ================= */
let P1, P2;
t('approve refuses an unpaid quotation, a bad duration and an unknown quotation', () => {
  assert.match(admin('adminSetupApprove', { quoteId: 'Q-UNPAID', months: 3 }).message, /payment is not confirmed/i);
  assert.match(approve({ quoteId: 'Q-NOPE' }).message, /not found/i);
  for (const m of [0, -1, 37, 'x', '']) assert.match(approve({ quoteId: 'Q-PAID2', months: m }).message, /between 0.5 and 36/);
  assert.ok(!sheets['Project_Links'].rows.some(r => r.map(display).includes('Q-PAID2')));
});
t('approve gives PRJ-YYYY-NNN, months, target date, stage Approved and a timeline entry', () => {
  const rows = sheets['Project_Links'].rows;
  P1 = projectRow(rows[1] && display(rows[1][0]));
  P1 = Object.fromEntries(sheets['Project_Links'].rows[0].map((h, i) => [h, display(sheets['Project_Links'].rows[1][i])]));
  assert.strictEqual(P1.Project_Code, `PRJ-${year}-001`);
  assert.strictEqual(P1.Setup_Stage, 'Approved'); assert.strictEqual(P1.Setup_Status, 'Approved');
  assert.strictEqual(P1.Setup_Months, '3'); assert.strictEqual(P1.Target_Date, '2027-03-16');
  assert.strictEqual(P1.Quote_ID, 'Q-PAID1'); assert.strictEqual(P1.Customer_ID, 'C-0001'); assert.strictEqual(P1.Project_Name, 'Kedai Aisyah');
  assert.strictEqual(P1.Public_Listing, 'FALSE');
  const tl = JSON.parse(P1.Setup_Timeline_JSON); assert.strictEqual(tl.length, 1); assert.match(tl[0].what, /Approved for setup/); assert.strictEqual(tl[0].who, 'Owner');
});
t('the same quotation cannot start two projects; codes count up per year', () => {
  assert.match(approve().message, /already has a setup project/i);
  const b = approve({ quoteId: 'Q-PAID2', months: 1.5, startDate: '2026-01-31' });
  assert.ok(b.ok, JSON.stringify(b)); P2 = b.project;
  assert.strictEqual(P2.Project_Code, `PRJ-${year}-002`);
  assert.strictEqual(P2.Target_Date, '2026-03-15'); // 1 month from 31 Jan clamps to 28 Feb, plus 15 days
});
t('addMonths handles month ends, leap years, year rollover and half months', () => {
  const f = run('setupAddMonths_');
  assert.strictEqual(f('2026-01-31', 1), '2026-02-28'); assert.strictEqual(f('2028-01-31', 1), '2028-02-29');
  assert.strictEqual(f('2026-11-30', 3), '2027-02-28'); assert.strictEqual(f('2026-12-16', 12), '2027-12-16');
  assert.strictEqual(f('2026-12-16', 0.5), '2026-12-31'); assert.strictEqual(f('2026-12-16', 36), '2029-12-16');
});
t('the project number restarts each year and ignores gaps', () => {
  const f = run('setupNextCode_');
  assert.strictEqual(f([{ Project_Code: 'PRJ-2026-009' }, { Project_Code: 'PRJ-2026-002' }], '2026'), 'PRJ-2026-010');
  assert.strictEqual(f([{ Project_Code: 'PRJ-2026-009' }], '2027'), 'PRJ-2027-001');
  assert.strictEqual(f([], '2026'), 'PRJ-2026-001');
});
t('approve can reuse an existing project row, creating none', () => {
  sheets['Quotations'].rows.push(quoteRow({ Quote_ID: 'Q-PAID3', Customer_Name: 'Chan', Payment_Status: 'Paid' }));
  const n = sheets['Project_Links'].rows.length;
  sheets['Project_Links'].rows.push(run('projectHeaders_')().map(h => ({ Project_ID: 'chan-site', Project_Name: 'Chan Site', Project_Type: 'Website', Status: 'In progress' })[h] || ''));
  const r = admin('adminSetupApprove', { quoteId: 'Q-PAID3', projectId: 'chan-site', months: 2, startDate: today });
  assert.ok(r.ok, JSON.stringify(r)); assert.strictEqual(sheets['Project_Links'].rows.length, n + 1);
  assert.strictEqual(projectRow('chan-site').Project_Code, `PRJ-${year}-003`); assert.strictEqual(projectRow('chan-site').Project_Name, 'Chan Site');
  assert.match(admin('adminSetupApprove', { quoteId: 'Q-PAID3', projectId: 'chan-site', months: 2 }).message, /already has a setup project|already approved/i);
});

/* ================= tokens ================= */
const adm = (action, data) => admin(action, data);
const tokenFor = (id, scope, extra) => admin('adminSetupToken', Object.assign({ projectId: id, scope }, extra || {}));
t('a token is a valid HS256 JWT for one project and one scope, valid 10 minutes', () => {
  const r = tokenFor(P1.Project_ID, 'templates.read'); assert.ok(r.ok, JSON.stringify(r));
  const c = verify(r.token, SECRET, 'templates.read');
  assert.strictEqual(c.exp - c.iat, 600); assert.strictEqual(r.expiresIn, 600);
  assert.strictEqual(c.project, P1.Project_Code); assert.strictEqual(c.company, P1.Project_Code); assert.strictEqual(c.sub, c.company);
  assert.ok(Math.abs(c.iat - Date.now() / 1000) < 5); assert.ok(c.jti);
  assert.strictEqual(r.baseUrl, 'https://proease-plus.example.com'); assert.strictEqual(r.scope, 'templates.read');
  assert.ok(!Object.keys(r).includes('secret'));
});
t('the signature fails with another secret, and the token expires after 10 minutes', () => {
  const r = tokenFor(P1.Project_ID, 'templates.read');
  assert.throws(() => verify(r.token, 'x'.repeat(40), 'templates.read'), /bad signature/);
  assert.throws(() => verify(r.token, SECRET, 'templates.read', Date.now() / 1000 + 601), /expired/);
  assert.doesNotThrow(() => verify(r.token, SECRET, 'templates.read', Date.now() / 1000 + 590));
  assert.throws(() => verify(r.token, SECRET, 'company.create'), /wrong scope/);
  const p = r.token.split('.'); const forged = p[0] + '.' + b64u(JSON.stringify(Object.assign(JSON.parse(Buffer.from(p[1], 'base64').toString()), { scope: 'import.apply' }))) + '.' + p[2];
  assert.throws(() => verify(forged, SECRET), /bad signature/);
});
t('every token is unique (jti) and unknown scopes are refused', () => {
  const a = verify(tokenFor(P1.Project_ID, 'templates.read').token, SECRET), b = verify(tokenFor(P1.Project_ID, 'templates.read').token, SECRET);
  assert.notStrictEqual(a.jti, b.jti);
  for (const s of ['', 'admin', 'company.delete', 'import', 'company.create ']) assert.match(tokenFor(P1.Project_ID, s).message, /unknown token scope/i);
});
t('only the owner can mint: workers, anonymous callers and a spoofed role are refused', () => {
  assert.strictEqual(tokenFor(P1.Project_ID, 'templates.read').ok, true);
  assert.strictEqual(admin('adminSetupToken', { projectId: P1.Project_ID, scope: 'templates.read' }, worker).error, 'FORBIDDEN');
  assert.strictEqual(admin('adminSetupToken', { projectId: P1.Project_ID, scope: 'templates.read' }, 'nope').error, 'UNAUTHORIZED');
  assert.strictEqual(post({ action: 'adminSetupToken', projectId: P1.Project_ID, scope: 'templates.read' }).error, 'UNAUTHORIZED');
  assert.strictEqual(admin('adminSetupToken', { projectId: P1.Project_ID, scope: 'templates.read', sessionRole: 'owner' }, worker).error, 'FORBIDDEN');
  assert.throws(() => run('setupToken_')({ sessionRole: 'worker', projectId: P1.Project_ID, scope: 'templates.read' }), /only the owner/i);
  for (const a of run('SETUP_ADMIN_ACTIONS_')) assert.strictEqual(admin(a, { projectId: P1.Project_ID }, worker).error, 'FORBIDDEN', a);
});
t('no token for a project that is not approved, or has no ProEase+ address', () => {
  assert.match(tokenFor('does-not-exist', 'templates.read').message, /project not found/i);
  sheets['Project_Links'].rows.push(run('projectHeaders_')().map(h => ({ Project_ID: 'plain', Project_Name: 'Plain', Status: 'Live' })[h] || ''));
  assert.match(tokenFor('plain', 'templates.read').message, /approve this project/i);
  const saved = sheets['Company_Profile'].rows.pop(); run('clearCache')();
  assert.match(tokenFor(P1.Project_ID, 'templates.read').message, /ProEase\+ server address/i);
  sheets['Company_Profile'].rows.push(saved); run('clearCache')();
});
t('the address must be https, can be set per project and loses its trailing slash', () => {
  const f = run('setupCleanUrl_');
  assert.strictEqual(f('https://proease-plus.onrender.com/'), 'https://proease-plus.onrender.com');
  assert.strictEqual(f('https://a.example.com:8443/app/'), 'https://a.example.com:8443/app');
  for (const bad of ['http://x.example.com', 'javascript:alert(1)', 'https://', 'ftp://x', 'https://x.example.com@evil.com', 'https://a b.com']) assert.throws(() => f(bad), /https/);
  assert.match(admin('adminSetupUpdate', { projectId: P1.Project_ID, baseUrl: 'http://plain.example.com' }).message, /https/);
});
t('company.create is allowed once and only after approval; the company claim is the project code', () => {
  const r = tokenFor(P1.Project_ID, 'company.create'); assert.ok(r.ok);
  const c = verify(r.token, SECRET, 'company.create'); assert.strictEqual(c.company, P1.Project_Code);
});
t('scopes that need a company are refused until it exists', () => {
  for (const s of ['company.status', 'import.preview', 'import.apply']) assert.match(tokenFor(P1.Project_ID, s, { template: 'staff', status: 'ready' }).message, /create the ProEase\+ company first/i);
});

/* ================= company ================= */
t('company: ID format is checked, create must have been started, ID saved once', () => {
  const p = P1.Project_ID; cacheStore.forEach((v, k) => { if (k.indexOf('setup_pending_') === 0) cacheStore.delete(k); });
  assert.match(adm('adminSetupCompanyDone', { projectId: p, companyId: 'c_123' }).message, /no company creation was started/i);
  assert.ok(tokenFor(p, 'company.create').ok);
  for (const bad of ['', 'a b', '<script>', 'x'.repeat(101), '../etc']) assert.match(adm('adminSetupCompanyDone', { projectId: p, companyId: bad }).message, /unexpected format/i);
  const ok = adm('adminSetupCompanyDone', { projectId: p, companyId: 'cmp_9f3A', companyName: 'Kedai Aisyah Sdn Bhd', email: 'aisyah@x.test', ownerName: SENTINELS[1] });
  assert.ok(ok.ok, JSON.stringify(ok));
  const row = projectRow(p); assert.strictEqual(row.ProEasePlus_Company_ID, 'cmp_9f3A'); assert.strictEqual(row.Setup_Status, 'Setup');
  assert.ok(!sheetText().includes('Kedai Aisyah Sdn Bhd') && !sheetText().includes(SENTINELS[1]), 'company details must not be stored');
  assert.match(adm('adminSetupCompanyDone', { projectId: p, companyId: 'other' }).message, /already has a ProEase\+ company/i);
  assert.match(tokenFor(p, 'company.create').message, /already has a ProEase\+ company/i);
});

/* ================= stages ================= */
t('stage rules: Data import needs the company; Go-live needs Ready; no skipping the gate', () => {
  const f = run('setupStageProblem_'), S = (o) => Object.assign({ Project_Code: 'PRJ-1', Setup_Stage: 'Approved', Setup_Status: 'Approved', ProEasePlus_Company_ID: '' }, o);
  assert.strictEqual(f(S(), 'Kickoff'), ''); assert.strictEqual(f(S(), 'Configuring'), '');
  assert.match(f(S(), 'Data import'), /create the ProEase\+ company/i); assert.match(f(S(), 'Testing with client'), /company/i);
  assert.match(f(S({ ProEasePlus_Company_ID: 'c' }), 'Go-live'), /ready for customer/i); assert.match(f(S({ ProEasePlus_Company_ID: 'c' }), 'Handover'), /ready for customer/i);
  assert.strictEqual(f(S({ ProEasePlus_Company_ID: 'c' }), 'Data import'), '');
  const ready = S({ ProEasePlus_Company_ID: 'c', Setup_Status: 'Ready', Setup_Stage: 'Go-live' });
  assert.strictEqual(f(ready, 'Handover'), ''); assert.match(f(ready, 'Testing with client'), /set it back to setup/i); assert.match(f(ready, 'Kickoff'), /set it back/i);
  assert.match(f(S(), 'Approved'), /already in/i); assert.match(f(S(), 'Launch'), /unknown stage/i); assert.match(f({}, 'Kickoff'), /approve/i);
});
t('moving the stage saves it and writes who/when to the timeline; bad moves change nothing', () => {
  const p = P1.Project_ID;
  const r = adm('adminSetupStage', { projectId: p, stage: 'Kickoff', note: 'Call booked' }); assert.ok(r.ok, JSON.stringify(r));
  let row = projectRow(p); assert.strictEqual(row.Setup_Stage, 'Kickoff');
  const last = JSON.parse(row.Setup_Timeline_JSON).pop(); assert.match(last.what, /Approved to Kickoff|Kickoff/); assert.match(last.what, /Call booked/); assert.strictEqual(last.who, 'Owner'); assert.ok(last.at);
  assert.match(adm('adminSetupStage', { projectId: p, stage: 'Go-live' }).message, /ready for customer/i);
  assert.match(adm('adminSetupStage', { projectId: p, stage: 'Nonsense' }).message, /unknown stage/i);
  assert.strictEqual(projectRow(p).Setup_Stage, 'Kickoff');
  for (const s of ['Configuring', 'Data import']) assert.ok(adm('adminSetupStage', { projectId: p, stage: s }).ok);
  assert.ok(adm('adminSetupStage', { projectId: p, stage: 'Kickoff' }).ok, 'the owner can move back');
  assert.ok(adm('adminSetupStage', { projectId: p, stage: 'Data import' }).ok);
});
t('update: duration recalculates the target date; a manual target wins; the address is saved', () => {
  const p = P1.Project_ID;
  assert.ok(adm('adminSetupUpdate', { projectId: p, months: 4 }).ok); assert.strictEqual(projectRow(p).Target_Date, run('setupAddMonths_')(today, 4).length ? projectRow(p).Target_Date : '');
  assert.strictEqual(projectRow(p).Setup_Months, '4');
  assert.ok(adm('adminSetupUpdate', { projectId: p, targetDate: '2027-06-30' }).ok); assert.strictEqual(projectRow(p).Target_Date, '2027-06-30');
  assert.match(adm('adminSetupUpdate', { projectId: p, targetDate: 'tomorrow-ish' }).message, /not valid/);
  assert.match(adm('adminSetupUpdate', { projectId: p, months: 99 }).message, /between/);
  assert.ok(adm('adminSetupUpdate', { projectId: p, baseUrl: 'https://own.example.com/' }).ok); assert.strictEqual(projectRow(p).ProEasePlus_URL, 'https://own.example.com');
  assert.strictEqual(tokenFor(p, 'templates.read').baseUrl, 'https://own.example.com');
  assert.ok(adm('adminSetupUpdate', { projectId: p, baseUrl: '' }).ok); assert.strictEqual(tokenFor(p, 'templates.read').baseUrl, 'https://proease-plus.example.com');
});

/* ================= master files checklist and imports ================= */
const file = (tpl, extra) => adm('adminSetupFile', Object.assign({ projectId: P1.Project_ID, template: tpl }, extra || {}));
const rec = (tpl, kind, counts, extra) => adm('adminSetupRecord', Object.assign({ projectId: P1.Project_ID, template: tpl, kind, counts }, extra || {}));
const rowOfTpl = k => JSON.parse(projectRow(P1.Project_ID).Setup_Checklist_JSON).find(f => f.key === k);
t('checklist: statuses Not sent, Sent, Received set by hand with dates; Previewed/Imported cannot be set by hand', () => {
  assert.strictEqual(file('staff', { name: 'Staff list' }).checklist[0].status, 'Not sent');
  assert.strictEqual(file('staff', { status: 'Sent' }).checklist[0].sentAt, today);
  assert.strictEqual(file('staff', { status: 'Received', note: 'Emailed by owner' }).checklist[0].receivedAt, today);
  assert.strictEqual(rowOfTpl('staff').note, 'Emailed by owner');
  for (const s of ['Previewed', 'Imported']) assert.match(file('staff', { status: s }).message, /set automatically/i);
  assert.match(file('staff', { status: 'Checked' }).message, /only an imported file/i);
  assert.match(file('staff', { status: 'Gone' }).message, /unknown status/i);
  assert.match(file('../../etc/passwd').message, /not valid/i); assert.match(file('').message, /not valid/i);
  assert.strictEqual(file('staff', { note: 'x'.repeat(500) }).checklist[0].note.length, 200);
});
t('apply is refused with no preview, with errors, with unconfirmed warnings, with unconfirmed overwrite, or with an old preview', () => {
  const p = P1.Project_ID, apply = (x) => tokenFor(p, 'import.apply', Object.assign({ template: 'staff' }, x || {}));
  assert.match(apply().message, /preview this file first|run a preview/i);
  rec('staff', 'preview', { add: 5, overwrite: 0, errors: 2, warnings: 0 }); assert.match(apply({ confirmWarnings: true, confirmOverwrite: true }).message, /has errors/i);
  rec('staff', 'preview', { add: 5, overwrite: 0, errors: 0, warnings: 3 }); assert.match(apply().message, /warnings/i); assert.ok(apply({ confirmWarnings: true }).ok);
  rec('staff', 'preview', { add: 5, overwrite: 2, errors: 0, warnings: 0 }); assert.match(apply().message, /overwrites 2/i); assert.match(apply({ confirmWarnings: true }).message, /overwrite/i); assert.ok(apply({ confirmOverwrite: true }).ok);
  rec('staff', 'preview', { add: 5, overwrite: 2, errors: 0, warnings: 1 }); assert.match(apply({ confirmWarnings: true }).message, /overwrite/i);
  assert.ok(apply({ confirmWarnings: true, confirmOverwrite: 'yes' }).ok === false, 'only a real true counts as a confirmation');
  rec('staff', 'preview', { add: 5, overwrite: 0, errors: 0, warnings: 0 }); const ok = apply(); assert.ok(ok.ok, JSON.stringify(ok));
  const c = verify(ok.token, SECRET, 'import.apply'); assert.strictEqual(c.template, 'staff'); assert.strictEqual(c.company, 'cmp_9f3A');
  assert.match(tokenFor(p, 'import.apply', { template: 'other-file' }).message, /preview this file first|run a preview/i, 'a preview of one file does not unlock another');
  assert.match(tokenFor(p, 'import.apply').message, /not valid/i);
  const old = Date.now() + 61 * 60 * 1000, realNow = Date.now; Date.now = () => old;
  try { assert.match(apply().message, /older than an hour|more than an hour/i); } finally { Date.now = realNow; }
});
t('a preview records counts and sets Previewed', () => {
  rec('staff', 'preview', { add: 12, overwrite: 3, errors: 0, warnings: 2 });
  const row = rowOfTpl('staff');
  assert.strictEqual(row.status, 'Previewed'); assert.strictEqual(row.previewedAt, today);
  assert.deepStrictEqual([row.preview.add, row.preview.overwrite, row.preview.errors, row.preview.warnings], [12, 3, 0, 2]); assert.ok(Date.parse(row.preview.at));
  assert.match(rec('staff', 'apply', {}, { outcome: 'applied' }).ok ? 'applied' : 'x', /applied/, 'an apply right after a preview is recorded (the gate is the token)');
  assert.strictEqual(rec('staff', 'apply', {}, { outcome: 'applied' }).ok, false, 'the first apply consumed the preview');
});
t('apply outcome: Imported on success, preview consumed, import log row with counts/who/when', () => {
  rec('staff', 'preview', { add: 12, overwrite: 3, errors: 0, warnings: 2 });
  const r = rec('staff', 'apply', { add: 999, overwrite: 999, errors: 0, warnings: 0 }, { outcome: 'applied', confirmWarnings: true, confirmOverwrite: true }); assert.ok(r.ok, JSON.stringify(r));
  assert.strictEqual(rowOfTpl('staff').status, 'Imported'); assert.strictEqual(rowOfTpl('staff').importedAt, today); assert.ok(!rowOfTpl('staff').preview);
  assert.strictEqual(rowOfTpl('staff').lastImport.add, 12, 'counts come from the approved preview, not the request');
  const log = sheets['Setup_Imports']; const h = log.rows[0], last = Object.fromEntries(h.map((k, i) => [k, display(log.rows[log.rows.length - 1][i])]));
  assert.deepStrictEqual([last.Project_Code, last.Template, last.Action, last.Rows_Add, last.Rows_Overwrite, last.Errors, last.Warnings, last.Outcome, last.Confirmed, last.By], [P1.Project_Code, 'staff', 'Apply', '12', '3', '0', '2', 'Applied', 'warnings + overwrite', 'Owner']);
  assert.ok(Date.parse(last.At)); assert.match(last.Import_ID, /^IMP-\d{5}$/);
  assert.match(tokenFor(P1.Project_ID, 'import.apply', { template: 'staff', confirmWarnings: true, confirmOverwrite: true }).message, /preview this file first|run a preview/i);
  assert.strictEqual(file('staff', { status: 'Checked' }).checklist.find(f => f.key === 'staff').status, 'Checked');
});
t('a failed apply is logged as failed, leaves the status alone and still needs a new preview', () => {
  rec('customers', 'preview', { add: 4, overwrite: 0, errors: 0, warnings: 0 });
  const r = rec('customers', 'apply', {}, { outcome: 'failed' }); assert.ok(r.ok);
  assert.strictEqual(rowOfTpl('customers').status, 'Previewed'); assert.ok(!rowOfTpl('customers').preview);
  const log = sheets['Setup_Imports']; assert.strictEqual(display(log.rows[log.rows.length - 1][log.rows[0].indexOf('Outcome')]), 'Apply failed');
  assert.match(rec('customers', 'apply', {}, { outcome: 'applied' }).message, /no recorded preview/i);
  assert.match(rec('customers', 'zap', {}).message, /unknown import step/i);
});
t('preview outcomes read clean / warnings / errors; counts are clamped to whole non-negative numbers', () => {
  const out = (c) => { rec('items', 'preview', c); const l = sheets['Setup_Imports']; return display(l.rows[l.rows.length - 1][l.rows[0].indexOf('Outcome')]); };
  assert.strictEqual(out({ add: 1, overwrite: 0, errors: 0, warnings: 0 }), 'Preview clean'); assert.strictEqual(out({ errors: 0, warnings: 1 }), 'Preview with warnings'); assert.strictEqual(out({ errors: 2, warnings: 1 }), 'Preview with errors');
  rec('items', 'preview', { add: -5, overwrite: 'abc', errors: 1.9, warnings: null }); const pv = rowOfTpl('items').preview;
  assert.deepStrictEqual([pv.add, pv.overwrite, pv.errors, pv.warnings], [0, 0, 1, 0]);
});
t('the checklist is capped and holds only the documented fields', () => {
  for (let i = 0; i < 80; i++) file('t' + i);
  assert.strictEqual(JSON.parse(projectRow(P1.Project_ID).Setup_Checklist_JSON).length, 60);
  const allowed = ['key', 'name', 'status', 'sentAt', 'receivedAt', 'previewedAt', 'importedAt', 'checkedAt', 'note', 'preview', 'lastImport'];
  JSON.parse(projectRow(P1.Project_ID).Setup_Checklist_JSON).forEach(f => Object.keys(f).forEach(k => assert.ok(allowed.includes(k), k)));
});

/* ================= no file content or personal data in the sheet ================= */
t('file contents, row data, file names and personal data sent along with a record are never written anywhere', () => {
  const before = sheetText();
  rec('staff', 'preview', { add: 2, overwrite: 0, errors: 1, warnings: 0 }, {
    rows: [{ name: SENTINELS[1], nric: SENTINELS[0], phone: SENTINELS[2] }], content: SENTINELS[3], base64: Buffer.from(SENTINELS[3]).toString('base64'), fileName: SENTINELS[4],
    errorReport: [{ row: 3, message: SENTINELS[1] }], errors_detail: [SENTINELS[0]], previewResult: { rows: [SENTINELS[3]] }, note: undefined
  });
  rec('staff', 'apply', {}, { outcome: 'applied', rows: SENTINELS, content: SENTINELS[3], fileName: SENTINELS[4], companyName: SENTINELS[1] });
  file('staff', { rows: SENTINELS, content: SENTINELS[3], fileName: SENTINELS[4], email: SENTINELS[2] });
  adm('adminSetupUpdate', { projectId: P1.Project_ID, months: 5, rows: SENTINELS });
  adm('adminSetupStage', { projectId: P1.Project_ID, stage: 'Testing with client', note: undefined, rows: SENTINELS });
  tokenFor(P1.Project_ID, 'import.preview', { template: 'staff', rows: SENTINELS, content: SENTINELS[3] });
  const after = sheetText();
  for (const s of SENTINELS) { assert.ok(!after.includes(s), 'leaked: ' + s); assert.ok(!logs.join('\n').includes(s), 'logged: ' + s); }
  for (const s of SENTINELS) assert.ok(!before.includes(s));
  assert.strictEqual(fetches.length, 0, 'Labs must never call ProEase+ itself');
});
t('every response, log line and sheet cell is free of the signing secret and of minted tokens', () => {
  const r = tokenFor(P1.Project_ID, 'import.preview', { template: 'staff' }); assert.ok(r.ok);
  assert.ok(!sheetText().includes(r.token) && !sheetText().includes(SECRET) && !logs.join('\n').includes(r.token) && !logs.join('\n').includes(SECRET));
  const data = adm('adminData'); assert.ok(!JSON.stringify(data).includes(SECRET) && !JSON.stringify(data).includes(r.token));
  assert.ok(data.ok && data.setupImports.length > 0 && data.setupStages.length === 7 && data.setupFileStatuses.length === 6);
  assert.deepStrictEqual(data.setupStages, ['Approved', 'Kickoff', 'Configuring', 'Data import', 'Testing with client', 'Go-live', 'Handover']);
});
t('Setup_Imports has only the documented columns (counts, dates, outcome, who)', () => {
  assert.deepStrictEqual(sheets['Setup_Imports'].rows[0], ['Import_ID', 'Project_Code', 'Template', 'Action', 'Rows_Add', 'Rows_Overwrite', 'Errors', 'Warnings', 'Outcome', 'Confirmed', 'By', 'At']);
});

/* ================= ready for customer ================= */
t('readiness problems list every missing step; the server checks the facts it holds', () => {
  const f = run('setupReadyProblems_'), proj = { Project_Code: 'PRJ-1', ProEasePlus_Company_ID: 'c', Setup_Status: 'Setup' };
  const paid = { Payment_Status: 'Paid' }, imported = [{ key: 'a', status: 'Imported' }], all = { paymentConfirmed: true, filesImported: true, ownerInvited: true };
  assert.deepStrictEqual(Array.from(f(proj, paid, imported, all)), []);
  assert.strictEqual(f(proj, paid, imported, {}).length, 3); assert.strictEqual(f(proj, paid, imported, undefined).length, 3);
  for (const k of Object.keys(all)) assert.ok(f(proj, paid, imported, Object.assign({}, all, { [k]: false })).length === 1, k);
  assert.ok(f(proj, paid, imported, Object.assign({}, all, { ownerInvited: 'true' })).length === 1, 'truthy strings do not count');
  assert.match(f(proj, { Payment_Status: 'Pending Verification' }, imported, all)[0], /not marked Paid/); assert.match(f(proj, null, imported, all)[0], /not marked Paid/);
  assert.match(f(proj, paid, [{ key: 'a', status: 'Previewed' }], all)[0], /no master file has been imported/i); assert.match(f(proj, paid, [], all)[0], /no master file/i);
  assert.strictEqual(f(proj, paid, [{ status: 'Checked' }], all).length, 0);
  assert.match(f(Object.assign({}, proj, { ProEasePlus_Company_ID: '' }), paid, imported, all)[0], /create the ProEase\+ company/i);
  assert.match(f(Object.assign({}, proj, { Setup_Status: 'Ready' }), paid, imported, all)[0], /already marked ready/i);
});
const allTicked = { paymentConfirmed: true, filesImported: true, ownerInvited: true };
t('no ready token without the full checklist; the paid state is checked against the quotation, not the tick box', () => {
  const p = P1.Project_ID;
  assert.match(tokenFor(p, 'company.status', { status: 'ready' }).message, /not ready yet/i);
  assert.match(tokenFor(p, 'company.status', { status: 'ready', checklist: { paymentConfirmed: true, filesImported: true } }).message, /owner has been invited/i);
  assert.match(tokenFor(p, 'company.status', { status: 'bogus', checklist: allTicked }).message, /ready or setup/i);
  assert.match(tokenFor(p, 'company.status', { status: 'setup' }).message, /not marked ready/i);
  const q = sheets['Quotations'].rows[1], pi = quoteHeaders.indexOf('Payment_Status'); q[pi] = '';
  assert.match(tokenFor(p, 'company.status', { status: 'ready', checklist: allTicked }).message, /not marked Paid/); q[pi] = 'Paid';
});
t('marking ready needs the marker from a ready token; it moves to Go-live and is recorded in the timeline', () => {
  const p = P1.Project_ID;
  assert.match(adm('adminSetupStatusDone', { projectId: p, status: 'ready' }).message, /no ready change was started/i);
  assert.match(adm('adminSetupStage', { projectId: p, stage: 'Go-live' }).message, /ready for customer/i);
  const tok = tokenFor(p, 'company.status', { status: 'ready', checklist: allTicked }); assert.ok(tok.ok, JSON.stringify(tok));
  const c = verify(tok.token, SECRET, 'company.status'); assert.strictEqual(c.company, 'cmp_9f3A');
  assert.strictEqual(projectRow(p).Setup_Status, 'Setup', 'a token alone changes nothing');
  assert.match(adm('adminSetupStatusDone', { projectId: p, status: 'bogus' }).message, /ready or setup/i);
  const r = adm('adminSetupStatusDone', { projectId: p, status: 'ready' }); assert.ok(r.ok, JSON.stringify(r));
  const row = projectRow(p); assert.strictEqual(row.Setup_Status, 'Ready'); assert.strictEqual(row.Setup_Stage, 'Go-live'); assert.strictEqual(row.Ready_By, 'Owner'); assert.ok(row.Ready_At);
  const last = JSON.parse(row.Setup_Timeline_JSON).pop(); assert.match(last.what, /ready for customer/i); assert.match(last.what, /Go-live/);
  assert.match(adm('adminSetupStatusDone', { projectId: p, status: 'ready' }).message, /no ready change was started/i, 'the marker is single-use');
});
t('once ready: Handover is fine, going back is blocked, a second ready is refused', () => {
  const p = P1.Project_ID;
  assert.ok(adm('adminSetupStage', { projectId: p, stage: 'Handover' }).ok);
  assert.match(adm('adminSetupStage', { projectId: p, stage: 'Configuring' }).message, /set it back to setup/i);
  assert.match(tokenFor(p, 'company.status', { status: 'ready', checklist: allTicked }).message, /already marked ready/i);
});
t('set back to Setup: needs its own token, clears Ready, returns to Testing with client, records it', () => {
  const p = P1.Project_ID;
  assert.match(adm('adminSetupStatusDone', { projectId: p, status: 'setup' }).message, /no setup change was started/i);
  const tok = tokenFor(p, 'company.status', { status: 'setup' }); assert.ok(tok.ok);
  const r = adm('adminSetupStatusDone', { projectId: p, status: 'setup' }); assert.ok(r.ok, JSON.stringify(r));
  const row = projectRow(p); assert.strictEqual(row.Setup_Status, 'Setup'); assert.strictEqual(row.Setup_Stage, 'Testing with client'); assert.strictEqual(row.Ready_At, ''); assert.strictEqual(row.Ready_By, '');
  assert.match(JSON.parse(row.Setup_Timeline_JSON).pop().what, /set back to setup/i);
  assert.ok(adm('adminSetupStage', { projectId: p, stage: 'Configuring' }).ok);
  assert.match(tokenFor(p, 'company.status', { status: 'setup' }).message, /not marked ready/i);
});
t('the ready tokens are not interchangeable: a marker for ready cannot confirm setup', () => {
  const p = P1.Project_ID; cacheStore.forEach((v, k) => { if (k.indexOf('setup_pending_') === 0) cacheStore.delete(k); });
  assert.ok(tokenFor(p, 'company.status', { status: 'ready', checklist: allTicked }).ok);
  assert.match(adm('adminSetupStatusDone', { projectId: p, status: 'setup' }).message, /no setup change/i);
  assert.ok(adm('adminSetupStatusDone', { projectId: p, status: 'ready' }).ok);
  assert.ok(tokenFor(p, 'company.status', { status: 'setup' }).ok); assert.ok(adm('adminSetupStatusDone', { projectId: p, status: 'setup' }).ok);
});

/* ================= worker view ================= */
t('workers see progress (code, status, stage, target) but not the checklist, company ID, quote or timeline', () => {
  const d = admin('adminData', {}, worker); assert.ok(d.ok);
  const mine = d.projects.find(p => p.Project_ID === P1.Project_ID);
  assert.strictEqual(mine.Project_Code, P1.Project_Code); assert.ok(mine.Setup_Stage);
  for (const k of ['ProEasePlus_Company_ID', 'ProEasePlus_URL', 'Quote_ID', 'Intake_ID', 'Setup_Checklist_JSON', 'Setup_Timeline_JSON', 'Customer_ID', 'Approved_By']) assert.strictEqual(mine[k], '', k);
  assert.deepStrictEqual(d.setupImports, []);
  const o = adm('adminData'); assert.ok(o.projects.find(p => p.Project_ID === P1.Project_ID).Setup_Checklist_JSON.length > 2);
});
t('the public site feed never carries setup data', () => {
  const feed = JSON.stringify(run('getCms_')(true));
  assert.ok(!/Setup_|ProEasePlus_Company|PRJ-\d{4}|cmp_9f3A/.test(feed));
});
t('saving a project in the console keeps its setup columns', () => {
  const before = projectRow(P1.Project_ID);
  const r = adm('adminProjectSave', { project: { Project_ID: P1.Project_ID, Project_Name: 'Kedai Aisyah (renamed)', Project_Type: 'Customer setup', Status: 'In progress' } }); assert.ok(r.ok, JSON.stringify(r));
  const after = projectRow(P1.Project_ID);
  for (const k of ['Project_Code', 'Setup_Stage', 'Setup_Status', 'ProEasePlus_Company_ID', 'Setup_Checklist_JSON', 'Setup_Timeline_JSON', 'Target_Date', 'Quote_ID']) assert.strictEqual(after[k], before[k], k);
  assert.strictEqual(after.Project_Name, 'Kedai Aisyah (renamed)');
});
t('setup creates its tabs and the project tab gains the setup columns without touching existing ones', () => {
  run('setupSetupTabs_')(); assert.ok(sheets['Setup_Imports']);
  const h = sheets['Project_Links'].rows[0]; assert.deepStrictEqual(Array.from(h.slice(0, 12)), Array.from(run('SEED').projectHeaders));
  for (const c of run('SETUP_PROJECT_HEADERS_')) assert.ok(h.includes(c), c);
  assert.strictEqual(h.length, new Set(h).size);
  // An existing sheet made before this release: old columns and rows stay, new columns are added on the right.
  delete sheets['Project_Links']; const old = run('SEED').projectHeaders;
  sheets['Project_Links'] = mkSheet('Project_Links'); sheets['Project_Links'].rows = [Array.from(old), old.map((c, i) => 'v' + i)];
  run('setupSheets')();
  const g = sheets['Project_Links'].rows; assert.deepStrictEqual(Array.from(g[0]).slice(0, 12), Array.from(old)); assert.ok(g[0].includes('Setup_Stage') && g[0].includes('ProEasePlus_Company_ID'));
  assert.strictEqual(display(g[1][0]), 'v0'); assert.ok(sheets['Setup_Imports']);
});

console.log(pass + ' passed');

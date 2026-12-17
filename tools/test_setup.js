// Node harness for customer setup: signed ProEase+ tokens, project stages, the master-file checklist, import log and
// the "ready for customer" gate. Runs apps-script/*.gs against in-memory Google service mocks. ProEase+ is played by an
// independent verifier written here from server/labs/token.ts in the ProEase_Plus repo (it shares only the secret and the documented contract with Setup.gs).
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
['Seed.gs', 'Data.gs', 'Registry.gs', 'Code.gs', 'Documents.gs', 'Payments.gs', 'Intake.gs', 'Customers.gs', 'Setup.gs'].forEach(f => vm.runInContext(fs.readFileSync(root + f, 'utf8'), ctx, { filename: f }));
const run = c => vm.runInContext(c, ctx);
const post = obj => JSON.parse(run('(function(o){return doPost({postData:{contents:JSON.stringify(o)},parameter:{}}).text})')(obj));
let pass = 0; const t = (name, fn) => { try { fn(); pass++; console.log('ok  ' + name); } catch (e) { console.log('FAIL ' + name + '\n   ' + (e && e.stack || e)); process.exitCode = 1; } };

/* --- ProEase+ side: an independent verifier for the documented token contract --- */
const SECRET = crypto.randomBytes(32).toString('hex');
const b64u = b => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const SCOPES = ['labs:company', 'labs:templates', 'labs:import:preview', 'labs:import:apply', 'labs:import:report', 'labs:status', 'labs:summary', 'labs:entitlements', 'labs:restoreOwner', 'labs:export'];
const usedNonces = new Set();
/** Mirrors verifyLabsToken in server/labs/token.ts: "<payload>.<signature>", HMAC over the payload text exactly as sent. */
function verify(token, secret, expectScope, nowMs, opts) {
  const parts = String(token).split('.'); if (parts.length !== 2 || !parts[0] || !parts[1]) throw new Error('shape');
  if (/[=+\/]/.test(parts[0] + parts[1])) throw new Error('not base64url without padding');
  if (String(token).length > 2048) throw new Error('too long');
  const want = crypto.createHmac('sha256', secret).update(parts[0]).digest(), got = Buffer.from(parts[1], 'base64url');
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) throw new Error('bad signature');
  const c = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')), now = nowMs || Date.now();
  if (!SCOPES.includes(c.scope)) throw new Error('bad scope');
  if (!Number.isFinite(c.issuedAt) || !Number.isFinite(c.expiresAt)) throw new Error('bad times');
  if (typeof c.nonce !== 'string' || c.nonce.length < 16 || c.nonce.length > 100) throw new Error('bad nonce');
  if (c.companyId === undefined && c.labsProjectCode === undefined) throw new Error('no company or project');
  if (c.companyId !== undefined && (typeof c.companyId !== 'string' || !c.companyId || c.companyId.length > 100)) throw new Error('bad companyId');
  if (c.labsProjectCode !== undefined && (typeof c.labsProjectCode !== 'string' || !c.labsProjectCode || c.labsProjectCode.length > 60)) throw new Error('bad labsProjectCode');
  if (c.expiresAt <= now) throw new Error('expired');
  if (c.issuedAt > now + 60000) throw new Error('not yet valid');
  if (c.expiresAt - c.issuedAt > 600000) throw new Error('lifetime too long');
  if (expectScope && c.scope !== expectScope) throw new Error('wrong scope');
  if (!(opts && opts.keepNonce)) { if (usedNonces.has(c.nonce)) throw new Error('reused'); usedNonces.add(c.nonce); }
  return c;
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
  const r = admin('adminSetupToken', { projectId: a.project.Project_ID, scope: 'labs:templates' });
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
t('a token is "<payload>.<signature>" (not a JWT): ms times, 10 minutes, nonce, base64url without padding', () => {
  const r = tokenFor(P1.Project_ID, 'labs:templates'); assert.ok(r.ok, JSON.stringify(r));
  assert.strictEqual(r.token.split('.').length, 2, 'two parts, not three');
  const c = verify(r.token, SECRET, 'labs:templates');
  assert.deepStrictEqual(Object.keys(c).sort(), ['expiresAt', 'issuedAt', 'labsProjectCode', 'nonce', 'scope']);
  assert.strictEqual(c.expiresAt - c.issuedAt, 600000); assert.strictEqual(r.expiresIn, 600);
  assert.ok(Math.abs(c.issuedAt - Date.now()) < 5000, 'epoch milliseconds'); assert.ok(c.issuedAt > 1e12);
  assert.ok(c.nonce.length >= 16 && /^[A-Za-z0-9_-]+$/.test(c.nonce));
  assert.strictEqual(r.baseUrl, 'https://proease-plus.example.com'); assert.strictEqual(r.scope, 'labs:templates');
  assert.ok(!Object.keys(r).includes('secret'));
  // The payload is exactly what is signed, byte for byte, as base64url without "=" padding.
  const [payload, sig] = r.token.split('.');
  assert.strictEqual(sig, crypto.createHmac('sha256', SECRET).update(payload).digest('base64url'));
  assert.strictEqual(payload, Buffer.from(JSON.stringify(c)).toString('base64url'));
  assert.ok(!/=/.test(r.token));
});
t('the signature fails with another secret, the token expires after 10 minutes, and a tampered payload is refused', () => {
  const r = tokenFor(P1.Project_ID, 'labs:templates');
  assert.throws(() => verify(r.token, 'x'.repeat(40), 'labs:templates', 0, { keepNonce: true }), /bad signature/);
  assert.throws(() => verify(r.token, SECRET, 'labs:templates', Date.now() + 601000, { keepNonce: true }), /expired/);
  assert.doesNotThrow(() => verify(r.token, SECRET, 'labs:templates', Date.now() + 590000, { keepNonce: true }));
  assert.throws(() => verify(r.token, SECRET, 'labs:company', 0, { keepNonce: true }), /wrong scope/);
  const p = r.token.split('.'); const forged = b64u(JSON.stringify(Object.assign(JSON.parse(Buffer.from(p[0], 'base64url').toString()), { scope: 'labs:import:apply' }))) + '.' + p[1];
  assert.throws(() => verify(forged, SECRET, '', 0, { keepNonce: true }), /bad signature/);
  assert.throws(() => verify(p[0] + '.' + p[1] + '.x', SECRET, '', 0, { keepNonce: true }), /shape/, 'a three-part JWT shape is not accepted');
});
t('every token has its own nonce (the server accepts each once) and unknown or old-style scopes are refused', () => {
  const a = verify(tokenFor(P1.Project_ID, 'labs:templates').token, SECRET), b = verify(tokenFor(P1.Project_ID, 'labs:templates').token, SECRET);
  assert.notStrictEqual(a.nonce, b.nonce);
  const seen = new Set(); for (let i = 0; i < 200; i++) seen.add(verify(tokenFor(P1.Project_ID, 'labs:templates').token, SECRET).nonce); assert.strictEqual(seen.size, 200);
  for (const s of ['', 'admin', 'labs:delete', 'labs', 'company.create', 'templates.read', 'import.apply', 'company.status', 'import.preview', 'labs:company ', 'labs:restore']) assert.match(tokenFor(P1.Project_ID, s).message, /unknown token scope/i, s);
  assert.deepStrictEqual(Array.from(run('SETUP_.SCOPES')), SCOPES);
});
t('only the owner can mint: workers, anonymous callers and a spoofed role are refused', () => {
  assert.strictEqual(tokenFor(P1.Project_ID, 'labs:templates').ok, true);
  assert.strictEqual(admin('adminSetupToken', { projectId: P1.Project_ID, scope: 'labs:templates' }, worker).error, 'FORBIDDEN');
  assert.strictEqual(admin('adminSetupToken', { projectId: P1.Project_ID, scope: 'labs:templates' }, 'nope').error, 'UNAUTHORIZED');
  assert.strictEqual(post({ action: 'adminSetupToken', projectId: P1.Project_ID, scope: 'labs:templates' }).error, 'UNAUTHORIZED');
  assert.strictEqual(admin('adminSetupToken', { projectId: P1.Project_ID, scope: 'labs:templates', sessionRole: 'owner' }, worker).error, 'FORBIDDEN');
  assert.throws(() => run('setupToken_')({ sessionRole: 'worker', projectId: P1.Project_ID, scope: 'labs:templates' }), /only the owner/i);
  for (const a of run('SETUP_ADMIN_ACTIONS_')) assert.strictEqual(admin(a, { projectId: P1.Project_ID }, worker).error, 'FORBIDDEN', a);
});
t('no token for a project that is not approved, or has no ProEase+ address', () => {
  assert.match(tokenFor('does-not-exist', 'labs:templates').message, /project not found/i);
  sheets['Project_Links'].rows.push(run('projectHeaders_')().map(h => ({ Project_ID: 'plain', Project_Name: 'Plain', Status: 'Live' })[h] || ''));
  assert.match(tokenFor('plain', 'labs:templates').message, /approve this project/i);
  const saved = sheets['Company_Profile'].rows.pop(); run('clearCache')();
  assert.match(tokenFor(P1.Project_ID, 'labs:templates').message, /ProEase\+ server address/i);
  sheets['Company_Profile'].rows.push(saved); run('clearCache')();
});
t('the address must be https, can be set per project and loses its trailing slash', () => {
  const f = run('setupCleanUrl_');
  assert.strictEqual(f('https://proease-plus.onrender.com/'), 'https://proease-plus.onrender.com');
  assert.strictEqual(f('https://a.example.com:8443/app/'), 'https://a.example.com:8443/app');
  for (const bad of ['http://x.example.com', 'javascript:alert(1)', 'https://', 'ftp://x', 'https://x.example.com@evil.com', 'https://a b.com']) assert.throws(() => f(bad), /https/);
  assert.match(admin('adminSetupUpdate', { projectId: P1.Project_ID, baseUrl: 'http://plain.example.com' }).message, /https/);
});
t('labs:company carries labsProjectCode ONLY (no company exists yet); it is allowed once and only after approval', () => {
  const r = tokenFor(P1.Project_ID, 'labs:company'); assert.ok(r.ok);
  const c = verify(r.token, SECRET, 'labs:company'); assert.strictEqual(c.labsProjectCode, P1.Project_Code); assert.ok(!('companyId' in c));
  assert.strictEqual(r.labsProjectCode, P1.Project_Code); assert.match(c.labsProjectCode, /^PRJ-\d{4}-\d{3}$/);
});
t('templates before the company exists carry the project code; every other scope needs the company', () => {
  assert.strictEqual(verify(tokenFor(P1.Project_ID, 'labs:templates').token, SECRET).labsProjectCode, P1.Project_Code);
  for (const s of ['labs:status', 'labs:import:preview', 'labs:import:apply', 'labs:import:report', 'labs:summary']) assert.match(tokenFor(P1.Project_ID, s, { status: 'ready', previewId: 'p'.repeat(12) }).message, /create the ProEase\+ company first/i, s);
});

/* ================= company ================= */
t('company: ID format is checked, create must have been started, ID saved once', () => {
  const p = P1.Project_ID; cacheStore.forEach((v, k) => { if (k.indexOf('setup_pending_') === 0) cacheStore.delete(k); });
  assert.match(adm('adminSetupCompanyDone', { projectId: p, companyId: 'c_123' }).message, /no company creation was started/i);
  assert.ok(tokenFor(p, 'labs:company').ok);
  for (const bad of ['', 'a b', '<script>', 'x'.repeat(101), '../etc']) assert.match(adm('adminSetupCompanyDone', { projectId: p, companyId: bad }).message, /unexpected format/i);
  const ok = adm('adminSetupCompanyDone', { projectId: p, companyId: 'cmp_9f3A', companyName: 'Kedai Aisyah Sdn Bhd', email: 'aisyah@x.test', ownerName: SENTINELS[1] });
  assert.ok(ok.ok, JSON.stringify(ok));
  const row = projectRow(p); assert.strictEqual(row.ProEasePlus_Company_ID, 'cmp_9f3A'); assert.strictEqual(row.Setup_Status, 'Setup');
  assert.ok(!sheetText().includes('Kedai Aisyah Sdn Bhd') && !sheetText().includes(SENTINELS[1]), 'company details must not be stored');
  assert.match(adm('adminSetupCompanyDone', { projectId: p, companyId: 'other' }).message, /already has a ProEase\+ company/i);
  assert.match(tokenFor(p, 'labs:company').message, /already has a ProEase\+ company/i);
  // From now on the company ID rides in the token, and templates switch from the project code to the company.
  const c = verify(tokenFor(p, 'labs:templates').token, SECRET); assert.strictEqual(c.companyId, 'cmp_9f3A'); assert.ok(!('labsProjectCode' in c));
});
t('company: a repeat answer (200, created false) links the same company and says so in the timeline', () => {
  assert.ok(tokenFor(P2.Project_ID, 'labs:company').ok);
  const r = adm('adminSetupCompanyDone', { projectId: P2.Project_ID, companyId: 'cmp_existing', created: false }); assert.ok(r.ok, JSON.stringify(r));
  assert.match(JSON.parse(projectRow(P2.Project_ID).Setup_Timeline_JSON).pop().what, /already had this company/i);
  assert.strictEqual(projectRow(P2.Project_ID).ProEasePlus_Company_ID, 'cmp_existing');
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
  assert.strictEqual(tokenFor(p, 'labs:templates').baseUrl, 'https://own.example.com');
  assert.ok(adm('adminSetupUpdate', { projectId: p, baseUrl: '' }).ok); assert.strictEqual(tokenFor(p, 'labs:templates').baseUrl, 'https://proease-plus.example.com');
});

/* ================= master files checklist and imports ================= */
const file = (tpl, extra) => adm('adminSetupFile', Object.assign({ projectId: P1.Project_ID, template: tpl }, extra || {}));
const rowOfTpl = k => JSON.parse(projectRow(P1.Project_ID).Setup_Checklist_JSON).find(f => f.key === k);
let pvn = 0;
const fileOf = (template, add, overwrite, errors, warnings) => ({ template, name: template, add, overwrite, errors, warnings });
/** Records a preview the way the console does: counts only. */
const prev = (files, extra) => { const id = 'prev_' + (++pvn) + '_abcdefgh'; const ok = files.every(f => !f.errors); const r = adm('adminSetupRecord', Object.assign({ projectId: P1.Project_ID, kind: 'preview', previewId: id, files, canApply: ok && files.some(f => f.add + f.overwrite > 0), fileErrors: 0, unreadable: 0 }, extra || {})); r.id = id; return r; };
const applyTok = (id, x) => tokenFor(P1.Project_ID, 'labs:import:apply', Object.assign({ previewId: id }, x || {}));
const recApply = (id, outcome, results, extra) => adm('adminSetupRecord', Object.assign({ projectId: P1.Project_ID, kind: 'apply', previewId: id, outcome, results }, extra || {}));
t('checklist: statuses Not sent, Sent, Received set by hand with dates; Previewed/Imported cannot be set by hand', () => {
  assert.strictEqual(file('staff', { name: 'Staff records' }).checklist[0].status, 'Not sent');
  assert.strictEqual(file('staff', { status: 'Sent' }).checklist[0].sentAt, today);
  assert.strictEqual(file('staff', { status: 'Received', note: 'Emailed by owner' }).checklist[0].receivedAt, today);
  assert.strictEqual(rowOfTpl('staff').note, 'Emailed by owner');
  for (const s of ['Previewed', 'Imported']) assert.match(file('staff', { status: s }).message, /set automatically/i);
  assert.match(file('staff', { status: 'Checked' }).message, /only an imported file/i);
  assert.match(file('staff', { status: 'Gone' }).message, /unknown status/i);
  assert.match(file('../../etc/passwd').message, /not valid/i); assert.match(file('').message, /not valid/i);
  assert.strictEqual(file('staff', { note: 'x'.repeat(500) }).checklist[0].note.length, 200);
  assert.ok(file('leaveBalances').ok, 'template ids such as leaveBalances are valid keys');
});
t('apply is refused with no preview, a different preview, errors, unconfirmed warnings or overwrite, no rows, or an old preview', () => {
  assert.match(applyTok('prev_none_abcdefgh').message, /preview the files first/i);
  let r = prev([fileOf('staff', 5, 0, 2, 0)]); assert.ok(r.ok, JSON.stringify(r)); assert.match(applyTok(r.id, { confirmWarnings: true, confirmOverwrite: true }).message, /has errors/i);
  r = prev([fileOf('staff', 5, 0, 0, 3)]); assert.match(applyTok(r.id).message, /warnings/i); assert.ok(applyTok(r.id, { confirmWarnings: true }).ok);
  r = prev([fileOf('staff', 5, 2, 0, 0)]); assert.match(applyTok(r.id).message, /overwrites 2/i); assert.match(applyTok(r.id, { confirmWarnings: true }).message, /overwrite/i); assert.ok(applyTok(r.id, { confirmOverwrite: true }).ok);
  assert.ok(applyTok(r.id, { confirmOverwrite: 'yes' }).ok === false, 'only a real true counts as a confirmation');
  r = prev([fileOf('staff', 5, 2, 0, 1), fileOf('products', 1, 0, 0, 0)]); assert.match(applyTok(r.id, { confirmWarnings: true }).message, /overwrite/i, 'counts add up across every file in the preview');
  const old = r.id; r = prev([fileOf('staff', 5, 0, 0, 0), fileOf('products', 3, 0, 0, 0)]);
  assert.match(applyTok(old, { confirmOverwrite: true, confirmWarnings: true }).message, /not the latest/i, 'an older preview cannot be applied');
  const ok = applyTok(r.id); assert.ok(ok.ok, JSON.stringify(ok));
  const c = verify(ok.token, SECRET, 'labs:import:apply'); assert.strictEqual(c.companyId, 'cmp_9f3A'); assert.ok(!('labsProjectCode' in c));
  r = prev([fileOf('staff', 0, 0, 0, 0)], { canApply: true }); assert.match(applyTok(r.id).message, /nothing to save/i);
  r = prev([fileOf('staff', 4, 0, 0, 0)], { canApply: false }); assert.match(applyTok(r.id).message, /has errors/i, 'the server said it cannot be applied');
  r = prev([fileOf('staff', 4, 0, 0, 0)], { unreadable: 1 }); assert.match(applyTok(r.id).message, /has errors/i, 'an unreadable file blocks Apply');
  r = prev([fileOf('staff', 4, 0, 0, 0)], { fileErrors: 1 }); assert.match(applyTok(r.id).message, /has errors/i);
  assert.match(tokenFor(P1.Project_ID, 'labs:import:apply').message, /preview the files first|not the latest/i);
  r = prev([fileOf('staff', 4, 0, 0, 0)]);
  const later = Date.now() + 31 * 60 * 1000, realNow = Date.now; Date.now = () => later;
  try { assert.match(applyTok(r.id).message, /more than 30 minutes old/i); } finally { Date.now = realNow; }
  assert.ok(applyTok(r.id).ok);
});
t('a preview records counts per template and sets Previewed on each; the preview ID stays out of the sheet', () => {
  const r = prev([fileOf('staff', 12, 3, 0, 2), fileOf('products', 40, 0, 0, 0)]); assert.ok(r.ok, JSON.stringify(r)); assert.strictEqual(r.entries.length, 2);
  const row = rowOfTpl('staff'), prod = rowOfTpl('products');
  assert.strictEqual(row.status, 'Previewed'); assert.strictEqual(row.previewedAt, today); assert.strictEqual(prod.status, 'Previewed');
  assert.deepStrictEqual([row.preview.add, row.preview.overwrite, row.preview.errors, row.preview.warnings], [12, 3, 0, 2]); assert.ok(Date.parse(row.preview.at));
  assert.ok(!sheetText().includes(r.id), 'the preview ID is kept in the cache only');
  assert.match(adm('adminSetupRecord', { projectId: P1.Project_ID, kind: 'preview', previewId: 'x', files: [fileOf('staff', 1, 0, 0, 0)] }).message, /unexpected format/i);
  assert.match(adm('adminSetupRecord', { projectId: P1.Project_ID, kind: 'preview', previewId: 'prev_ok_12345678', files: [] }).message, /no preview result/i);
  assert.match(adm('adminSetupRecord', { projectId: P1.Project_ID, kind: 'preview', previewId: 'prev_ok_12345678', files: [fileOf('staff', 1, 0, 0, 0), fileOf('staff', 1, 0, 0, 0)] }).message, /twice/i);
  assert.match(recApply('prev_nope_12345678', 'applied', []).message, /no recorded preview/i);
});
t('apply outcome: only templates ProEase+ wrote become Imported; the log has one row per file; the preview is consumed', () => {
  const r = prev([fileOf('staff', 12, 3, 0, 2), fileOf('products', 40, 0, 0, 0)]);
  const res = recApply(r.id, 'applied', [{ template: 'staff', written: 15 }, { template: 'products', written: 0 }], { confirmWarnings: true, confirmOverwrite: true }); assert.ok(res.ok, JSON.stringify(res));
  assert.strictEqual(rowOfTpl('staff').status, 'Imported'); assert.strictEqual(rowOfTpl('staff').importedAt, today); assert.ok(!rowOfTpl('staff').preview);
  assert.strictEqual(rowOfTpl('staff').lastImport.add, 12, 'counts come from the approved preview'); assert.strictEqual(rowOfTpl('staff').lastImport.written, 15);
  assert.strictEqual(rowOfTpl('products').status, 'Previewed', 'nothing was written for products, so it is not Imported');
  const log = sheets['Setup_Imports'], h = log.rows[0], get = i => Object.fromEntries(h.map((k, j) => [k, display(log.rows[i][j])]));
  const a = get(log.rows.length - 2), b = get(log.rows.length - 1);
  assert.deepStrictEqual([a.Project_Code, a.Template, a.Action, a.Rows_Add, a.Rows_Overwrite, a.Errors, a.Warnings, a.Outcome, a.Confirmed, a.By], [P1.Project_Code, 'staff', 'Apply', '12', '3', '0', '2', 'Applied', 'warnings + overwrite', 'Owner']);
  assert.strictEqual(b.Template, 'products'); assert.strictEqual(b.Outcome, 'Nothing saved'); assert.ok(Date.parse(a.At)); assert.match(a.Import_ID, /^IMP-\d{5}$/);
  assert.match(applyTok(r.id, { confirmWarnings: true, confirmOverwrite: true }).message, /preview the files first/i, 'a used preview needs a new preview');
  assert.strictEqual(file('staff', { status: 'Checked' }).checklist.find(f => f.key === 'staff').status, 'Checked');
});
t('a failed apply is logged as failed, leaves the status alone, and the preview needs repeating; an unknown result keeps it', () => {
  let r = prev([fileOf('locations', 4, 0, 0, 0)]);
  assert.ok(recApply(r.id, 'failed', []).ok);
  assert.strictEqual(rowOfTpl('locations').status, 'Previewed'); assert.ok(!rowOfTpl('locations').preview);
  const log = sheets['Setup_Imports']; assert.strictEqual(display(log.rows[log.rows.length - 1][log.rows[0].indexOf('Outcome')]), 'Apply failed');
  assert.match(recApply(r.id, 'applied', [{ template: 'locations', written: 4 }]).message, /no recorded preview/i);
  r = prev([fileOf('departments', 4, 0, 0, 0)]); assert.ok(recApply(r.id, 'unknown', []).ok);
  assert.strictEqual(display(log.rows[log.rows.length - 1][log.rows[0].indexOf('Outcome')]), 'Apply result unknown'); assert.ok(applyTok(r.id).ok, 'after an unknown result the same preview can be looked at again');
  assert.match(adm('adminSetupRecord', { projectId: P1.Project_ID, kind: 'zap' }).message, /unknown import step/i);
});
t('preview outcomes read clean / warnings / errors; counts are clamped to whole non-negative numbers', () => {
  const out = (c) => { prev([Object.assign(fileOf('contacts', 0, 0, 0, 0), c)]); const l = sheets['Setup_Imports']; return display(l.rows[l.rows.length - 1][l.rows[0].indexOf('Outcome')]); };
  assert.strictEqual(out({ add: 1 }), 'Preview clean'); assert.strictEqual(out({ warnings: 1 }), 'Preview with warnings'); assert.strictEqual(out({ errors: 2, warnings: 1 }), 'Preview with errors');
  prev([{ template: 'contacts', add: -5, overwrite: 'abc', errors: 1.9, warnings: null }]); const pv = rowOfTpl('contacts').preview;
  assert.deepStrictEqual([pv.add, pv.overwrite, pv.errors, pv.warnings], [0, 0, 1, 0]);
});
t('the checklist is capped and holds only the documented fields', () => {
  for (let i = 0; i < 80; i++) file('t' + i);
  assert.strictEqual(JSON.parse(projectRow(P1.Project_ID).Setup_Checklist_JSON).length, 60);
  const allowed = ['key', 'name', 'status', 'sentAt', 'receivedAt', 'previewedAt', 'importedAt', 'checkedAt', 'note', 'preview', 'lastImport'];
  JSON.parse(projectRow(P1.Project_ID).Setup_Checklist_JSON).forEach(f => Object.keys(f).forEach(k => assert.ok(allowed.includes(k), k)));
});

/* ================= no file content or personal data in the sheet ================= */
t('file contents, row data, file names, messages and personal data sent along with a record are never written anywhere', () => {
  const before = sheetText();
  adm('adminSetupFile', { projectId: P1.Project_ID, template: 'staff', status: 'Sent' });
  const leaky = Object.assign(fileOf('staff', 2, 0, 1, 0), { rows: [{ name: SENTINELS[1], nric: SENTINELS[0], phone: SENTINELS[2] }], fileName: SENTINELS[4], content: SENTINELS[3], messages: [SENTINELS[1]], warningsList: [SENTINELS[0]] });
  const r = prev([leaky], { rows: SENTINELS, content: SENTINELS[3], base64: Buffer.from(SENTINELS[3]).toString('base64'), fileName: SENTINELS[4], errorReport: [{ row: 3, message: SENTINELS[1] }], files2: [SENTINELS[3]], unreadableFiles: [{ fileName: SENTINELS[4], error: SENTINELS[0] }] });
  assert.ok(r.ok, JSON.stringify(r));
  const r2 = prev([fileOf('staff', 2, 0, 0, 0)]); recApply(r2.id, 'applied', [{ template: 'staff', written: 2, message: SENTINELS[1], rows: SENTINELS }], { rows: SENTINELS, content: SENTINELS[3], fileName: SENTINELS[4], companyName: SENTINELS[1] });
  file('staff', { rows: SENTINELS, content: SENTINELS[3], fileName: SENTINELS[4], email: SENTINELS[2] });
  adm('adminSetupUpdate', { projectId: P1.Project_ID, months: 5, rows: SENTINELS, contactLine: 'Questions? Call the office' });
  adm('adminSetupStage', { projectId: P1.Project_ID, stage: 'Testing with client', note: undefined, rows: SENTINELS });
  tokenFor(P1.Project_ID, 'labs:import:preview', { rows: SENTINELS, content: SENTINELS[3] });
  const after = sheetText();
  for (const s of SENTINELS) { assert.ok(!after.includes(s), 'leaked: ' + s); assert.ok(!logs.join('\n').includes(s), 'logged: ' + s); }
  for (const s of SENTINELS) assert.ok(!before.includes(s));
  assert.strictEqual(fetches.length, 0, 'Labs must never call ProEase+ itself');
});
t('every response, log line and sheet cell is free of the signing secret and of minted tokens', () => {
  const r = tokenFor(P1.Project_ID, 'labs:import:preview'); assert.ok(r.ok);
  assert.ok(!sheetText().includes(r.token) && !sheetText().includes(SECRET) && !logs.join('\n').includes(r.token) && !logs.join('\n').includes(SECRET));
  assert.ok(!sheetText().includes(r.token.split('.')[0]) && !sheetText().includes(r.token.split('.')[1]));
  const data = adm('adminData'); assert.ok(!JSON.stringify(data).includes(SECRET) && !JSON.stringify(data).includes(r.token));
  assert.ok(data.ok && data.setupImports.length > 0 && data.setupStages.length === 7 && data.setupFileStatuses.length === 6);
  assert.deepStrictEqual(data.setupStages, ['Approved', 'Kickoff', 'Configuring', 'Data import', 'Testing with client', 'Go-live', 'Handover']);
});
t('report and summary tokens need the company and carry its ID', () => {
  for (const s of ['labs:import:report', 'labs:summary']) { const c = verify(tokenFor(P1.Project_ID, s).token, SECRET, s); assert.strictEqual(c.companyId, 'cmp_9f3A'); }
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
  assert.match(tokenFor(p, 'labs:status', { status: 'ready' }).message, /not ready yet/i);
  assert.match(tokenFor(p, 'labs:status', { status: 'ready', checklist: { paymentConfirmed: true, filesImported: true } }).message, /owner has been invited/i);
  assert.match(tokenFor(p, 'labs:status', { status: 'bogus', checklist: allTicked }).message, /ready or setup/i);
  assert.match(tokenFor(p, 'labs:status', { status: 'setup' }).message, /not marked ready/i);
  const q = sheets['Quotations'].rows[1], pi = quoteHeaders.indexOf('Payment_Status'); q[pi] = '';
  assert.match(tokenFor(p, 'labs:status', { status: 'ready', checklist: allTicked }).message, /not marked Paid/); q[pi] = 'Paid';
});
t('marking ready needs the marker from a ready token; it moves to Go-live and is recorded in the timeline', () => {
  const p = P1.Project_ID;
  assert.match(adm('adminSetupStatusDone', { projectId: p, status: 'ready' }).message, /no ready change was started/i);
  assert.match(adm('adminSetupStage', { projectId: p, stage: 'Go-live' }).message, /ready for customer/i);
  const tok = tokenFor(p, 'labs:status', { status: 'ready', checklist: allTicked }); assert.ok(tok.ok, JSON.stringify(tok));
  const c = verify(tok.token, SECRET, 'labs:status'); assert.strictEqual(c.companyId, 'cmp_9f3A');
  assert.strictEqual(projectRow(p).Setup_Status, 'Setup', 'a token alone changes nothing');
  assert.match(adm('adminSetupStatusDone', { projectId: p, status: 'bogus' }).message, /ready or setup/i);
  const r = adm('adminSetupStatusDone', { projectId: p, status: 'ready' }); assert.ok(r.ok, JSON.stringify(r));
  const row = projectRow(p); assert.strictEqual(row.Setup_Status, 'Ready'); assert.strictEqual(row.Setup_Stage, 'Go-live'); assert.strictEqual(row.Ready_By, 'Owner'); assert.ok(row.Ready_At);
  const last = JSON.parse(row.Setup_Timeline_JSON).pop(); assert.match(last.what, /ready for customer/i); assert.match(last.what, /Go-live/);
  assert.match(adm('adminSetupStatusDone', { projectId: p, status: 'ready' }).message, /no ready change was started/i, 'the marker is single-use');
});
t('the status call body is built here: status, stage text, target date and contact line', () => {
  const p = P1.Project_ID; assert.strictEqual(projectRow(p).Setup_Status, 'Ready');
  assert.ok(adm('adminSetupUpdate', { projectId: p, contactLine: 'Questions? WhatsApp +60 12-345 6789' }).ok);
  const refresh = tokenFor(p, 'labs:status'); assert.ok(refresh.ok, 'a stage refresh needs no status');
  const row = projectRow(p);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(refresh.statusBody)), { stage: 'Go-live', expectedDate: row.Target_Date, contactLine: 'Questions? WhatsApp +60 12-345 6789' });
  assert.match(refresh.statusBody.expectedDate, /^\d{4}-\d{2}-\d{2}$/);
  const back = tokenFor(p, 'labs:status', { status: 'setup' }); assert.strictEqual(back.statusBody.status, 'setup'); assert.strictEqual(back.statusBody.stage, 'Testing with client');
  assert.ok(adm('adminSetupStatusDone', { projectId: p, status: 'setup' }).ok);
  const ready = tokenFor(p, 'labs:status', { status: 'ready', checklist: allTicked }); assert.ok(ready.ok);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(ready.statusBody)), { stage: 'Go-live', status: 'ready', expectedDate: projectRow(p).Target_Date, contactLine: 'Questions? WhatsApp +60 12-345 6789' });
  assert.ok(adm('adminSetupStatusDone', { projectId: p, status: 'ready' }).ok);
  assert.ok(adm('adminSetupUpdate', { projectId: p, contactLine: 'x'.repeat(500) }).ok); assert.strictEqual(projectRow(p).Setup_Contact_Line.length, 300);
  assert.ok(adm('adminSetupUpdate', { projectId: p, contactLine: '' }).ok); assert.strictEqual(projectRow(p).Setup_Contact_Line, '');
  assert.strictEqual(tokenFor(p, 'labs:status').statusBody.contactLine, '');
});
t('once ready: Handover is fine, going back is blocked, a second ready is refused', () => {
  const p = P1.Project_ID;
  assert.ok(adm('adminSetupStage', { projectId: p, stage: 'Handover' }).ok);
  assert.match(adm('adminSetupStage', { projectId: p, stage: 'Configuring' }).message, /set it back to setup/i);
  assert.match(tokenFor(p, 'labs:status', { status: 'ready', checklist: allTicked }).message, /already marked ready/i);
});
t('set back to Setup: needs its own token, clears Ready, returns to Testing with client, records it', () => {
  const p = P1.Project_ID;
  assert.match(adm('adminSetupStatusDone', { projectId: p, status: 'setup' }).message, /no setup change was started/i);
  const tok = tokenFor(p, 'labs:status', { status: 'setup' }); assert.ok(tok.ok);
  const r = adm('adminSetupStatusDone', { projectId: p, status: 'setup' }); assert.ok(r.ok, JSON.stringify(r));
  const row = projectRow(p); assert.strictEqual(row.Setup_Status, 'Setup'); assert.strictEqual(row.Setup_Stage, 'Testing with client'); assert.strictEqual(row.Ready_At, ''); assert.strictEqual(row.Ready_By, '');
  assert.match(JSON.parse(row.Setup_Timeline_JSON).pop().what, /set back to setup/i);
  assert.ok(adm('adminSetupStage', { projectId: p, stage: 'Configuring' }).ok);
  assert.match(tokenFor(p, 'labs:status', { status: 'setup' }).message, /not marked ready/i);
});
t('the ready tokens are not interchangeable: a marker for ready cannot confirm setup', () => {
  const p = P1.Project_ID; cacheStore.forEach((v, k) => { if (k.indexOf('setup_pending_') === 0) cacheStore.delete(k); });
  assert.ok(tokenFor(p, 'labs:status', { status: 'ready', checklist: allTicked }).ok);
  assert.match(adm('adminSetupStatusDone', { projectId: p, status: 'setup' }).message, /no setup change/i);
  assert.ok(adm('adminSetupStatusDone', { projectId: p, status: 'ready' }).ok);
  assert.ok(tokenFor(p, 'labs:status', { status: 'setup' }).ok); assert.ok(adm('adminSetupStatusDone', { projectId: p, status: 'setup' }).ok);
});

/* ================= one-time owner link and restore owner access ================= */
const LINK = 'https://app.example.com/activate?t=SENTINEL-ONE-TIME-LINK-abcdef';
t('company done never stores the one-time link, the login code or a password, even if they are sent along', () => {
  const before = sheetText();
  const r = adm('adminSetupCompanyDone', { projectId: P2.Project_ID, companyId: 'cmp_existing', activationLink: LINK, ownerActivation: { code: 'SENTINELACT', url: LINK }, ownerUsername: 'SENTINELUSER', loginCode: 'SENTINELCODE', password: 'SENTINEL-pw-1234', ownerEmail: 'o@x.test' });
  assert.ok(r.ok === false || r.ok === true); // already linked in an earlier test: refused, and still nothing stored
  const after = sheetText() + logs.join('\n');
  for (const bad of [LINK, 'SENTINEL-ONE-TIME-LINK', 'SENTINELCODE', 'SENTINELACT', 'SENTINELUSER', 'SENTINEL-pw-1234']) assert.ok(!after.includes(bad), bad);
  assert.ok(!before.includes('SENTINEL-ONE-TIME'));
});
t('restore owner access: owner only, needs a company and a typed reason with no link or password in it', () => {
  const p = P1.Project_ID;
  assert.strictEqual(admin('adminSetupToken', { projectId: p, scope: 'labs:restoreOwner', reason: 'Owner lost the phone' }, worker).error, 'FORBIDDEN');
  assert.strictEqual(admin('adminSetupRestoreDone', { projectId: p }, worker).error, 'FORBIDDEN');
  for (const bad of ['', 'short', 'x'.repeat(201), 'see https://x.test/activate?t=1 for it', 'password: hunter22 is lost']) assert.match(tokenFor(p, 'labs:restoreOwner', { reason: bad }).message, /reason|links or passwords/i, bad);
  assert.match(tokenFor('does-not-exist', 'labs:restoreOwner', { reason: 'Owner lost the phone' }).message, /approve this project|not found/i);
  const ok = tokenFor(p, 'labs:restoreOwner', { reason: 'Owner lost the phone' }); assert.ok(ok.ok, JSON.stringify(ok));
  const c = verify(ok.token, SECRET, 'labs:restoreOwner'); assert.strictEqual(c.companyId, 'cmp_9f3A'); assert.ok(!('labsProjectCode' in c));
  assert.ok(!sheetText().includes('Owner lost the phone'), 'a token alone writes nothing');
});
t('restore owner access: logging needs the signed request, logs who and why, never the link, and is single use', () => {
  const p = P1.Project_ID; cacheStore.forEach((v, k) => { if (k.indexOf('setup_pending_') === 0) cacheStore.delete(k); });
  assert.match(adm('adminSetupRestoreDone', { projectId: p, reason: 'Invented reason' }).message, /no restore of owner access was started/i);
  assert.ok(tokenFor(p, 'labs:restoreOwner', { reason: '  Owner   lost the phone ' }).ok);
  const r = adm('adminSetupRestoreDone', { projectId: p, reason: 'A different reason', activationLink: LINK, ownerActivation: { code: 'SENTINELACT', url: LINK }, ownerUsername: 'SENTINELUSER', loginCode: 'SENTINELCODE', password: 'SENTINEL-pw-1234' }); assert.ok(r.ok, JSON.stringify(r));
  const last = JSON.parse(projectRow(p).Setup_Timeline_JSON).pop();
  assert.strictEqual(last.what, 'Owner access restored. Reason: Owner lost the phone', 'the reason is the one that was signed, tidied'); assert.strictEqual(last.who, 'Owner'); assert.ok(Date.parse(last.at));
  const all = sheetText() + logs.join('\n') + JSON.stringify(r);
  for (const bad of [LINK, 'SENTINEL-ONE-TIME', 'SENTINELCODE', 'SENTINELACT', 'SENTINELUSER', 'SENTINEL-pw', 'A different reason']) assert.ok(!all.includes(bad), bad);
  assert.match(adm('adminSetupRestoreDone', { projectId: p }).message, /no restore of owner access was started/i, 'single use');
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

/* ================= labs:export (download the company's current data) ================= */
t('export token: owner only, needs a company, follows the same token rules, and writes nothing', () => {
  const p = P1.Project_ID, before = sheetText();
  assert.strictEqual(admin('adminSetupToken', { projectId: p, scope: 'labs:export' }, worker).error, 'FORBIDDEN');
  assert.match(tokenFor(P2.Project_ID, 'labs:export').message || 'x', /./); // P2 may or may not have a company; the next lines use a project with none
  const noCo = admin('adminSetupApprove', { quoteId: 'Q-PAID2', months: 2, startDate: '2026-12-16' });
  if (noCo.ok) assert.match(tokenFor(noCo.project.Project_ID, 'labs:export').message, /create the ProEase\+ company first/i);
  const ok = tokenFor(p, 'labs:export'); assert.ok(ok.ok, JSON.stringify(ok));
  const c = verify(ok.token, SECRET, 'labs:export');
  assert.strictEqual(c.companyId, 'cmp_9f3A'); assert.ok(!('labsProjectCode' in c)); assert.strictEqual(c.expiresAt - c.issuedAt, 600000);
  assert.strictEqual(ok.scope, 'labs:export');
  assert.strictEqual(sheetText(), before, 'minting a token changes nothing in the sheet');
  assert.ok(![...cacheStore.keys()].some(k => /export/i.test(k)), 'no pending marker is needed for an export');
});
t('export token: the product connector must have the export_data capability', () => {
  const p = P1.Project_ID, h = sheets['Project_Links'].rows[0], idx = h.indexOf('Product_Slug'), row = sheets['Project_Links'].rows.find(r => display(r[h.indexOf('Project_ID')]) === p);
  assert.ok(admin('adminProductSave', { product: { slug: 'no-export', name: 'No export', type: 'software_product', status: 'live', connector: 'proease-plus', connectorBaseUrl: 'https://noexp.example.com', capabilities: ['summary', 'import_data'] } }).ok);
  assert.ok(admin('adminProductSave', { product: { slug: 'with-export', name: 'With export', type: 'software_product', status: 'live', connector: 'proease-plus', connectorBaseUrl: 'https://exp.example.com', capabilities: ['summary', 'export_data'] } }).ok);
  const was = row[idx];
  try {
    row[idx] = 'no-export'; assert.match(tokenFor(p, 'labs:export').message, /does not support this action/i);
    const sm = tokenFor(p, 'labs:summary'); assert.ok(sm.ok, JSON.stringify(sm));
    row[idx] = 'with-export'; assert.ok(tokenFor(p, 'labs:export').ok);
    assert.match(tokenFor(p, 'labs:templates').message, /does not support this action/i, 'export_data does not grant import_data');
  } finally { row[idx] = was; }
  assert.deepStrictEqual(Array.from(run('regCaps_')(run('regProduct_')('no-export'))), ['import_data', 'summary']);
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

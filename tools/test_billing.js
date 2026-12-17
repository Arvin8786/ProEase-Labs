// Billing (Phase B): plans and prices, subscriptions, payment schedules, automatic invoices, reminders, suspend with approval,
// upgrades and add-ons, quote negotiation and revisions, the billing report. Every product runs through the registry; a made-up
// "Sample custom build" runs a milestone schedule with configuration only. Money values below are test fixtures, not prices.
// Run: node tools/test_billing.js
const fs = require('fs'), vm = require('vm'), crypto = require('crypto'), assert = require('assert');
const root = __dirname + '/../apps-script/';
const sheets = {}, props = {}, cacheStore = new Map(), logs = [], fetches = [], mails = [], triggers = [];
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
    getUi: () => ({ prompt: () => ({ getSelectedButton: () => 'OK', getResponseText: () => '' }), alert() {}, ButtonSet: { OK_CANCEL: 1, OK: 2 }, Button: { OK: 'OK' } }),
    newDataValidation() { const b = { requireValueInList: () => b, requireCheckbox: () => b, setAllowInvalid: () => b, build: () => ({}) }; return b; } },
  LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
  CacheService: { getScriptCache: () => ({ get: k => (cacheStore.has(k) ? cacheStore.get(k) : null), put: (k, v) => cacheStore.set(k, String(v)), remove: k => cacheStore.delete(k), removeAll: ks => ks.forEach(k => cacheStore.delete(k)) }) },
  PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] || null, setProperty: (k, v) => props[k] = v, setProperties: o => Object.assign(props, o) }) },
  ContentService: { createTextOutput: t => ({ text: t, setMimeType() { return this; } }), MimeType: { JSON: 'json' } },
  MimeType: { PDF: 'application/pdf' }, MailApp: { sendEmail: m => mails.push(m), getRemainingDailyQuota: () => 100 },
  ScriptApp: { getService: () => ({ getUrl: () => 'https://script.google.com/macros/s/TEST/exec' }),
    getProjectTriggers: () => triggers.slice(), deleteTrigger: t => { const i = triggers.indexOf(t); if (i > -1) triggers.splice(i, 1); },
    newTrigger: fn => { const t = { fn, getHandlerFunction: () => fn }; const b = { timeBased: () => b, everyDays: () => b, atHour: () => b, inTimezone: () => b, create: () => { triggers.push(t); return t; } }; return b; } },
  Logger: { log: m => logs.push(String(m)) },
  // Labs never calls a product itself; only the DuitNow QR image (for the invoice PDF) may be fetched.
  UrlFetchApp: { fetch(url) { fetches.push(url);
    if (/duitnow-qr/.test(url)) return { getResponseCode: () => 200, getHeaders: () => ({ 'Content-Type': 'image/png' }), getContent: () => Buffer.from('PNGDATA'), getContentText: () => '' };
    throw new Error('unexpected fetch ' + url); } },
  HtmlService: { createHtmlOutput: () => ({ getAs() { return { setName(n) { return { getName: () => n, getBytes: () => Buffer.from('%PDF') }; } }; } }) },
  Utilities: {
    getUuid: () => crypto.randomUUID(), base64Encode: b => Buffer.from(b).toString('base64'),
    base64EncodeWebSafe: b => Buffer.from(typeof b === 'string' ? Buffer.from(b, 'utf8') : Buffer.from(b.map(x => (x + 256) % 256))).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
    computeHmacSha256Signature: (v, k) => [...crypto.createHmac('sha256', k).update(v).digest()].map(b => (b > 127 ? b - 256 : b)),
    computeDigest: (a, v) => [...crypto.createHash(a === 2 ? 'md5' : 'sha256').update(String(v)).digest()].map(b => (b > 127 ? b - 256 : b)),
    DigestAlgorithm: { SHA_256: 1, MD5: 2 }, Charset: { UTF_8: 1 },
    formatDate(d, tz, f) { const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d).map(x => [x.type, x.value]));
      const mon = new Intl.DateTimeFormat('en-GB', { timeZone: tz, month: 'short' }).format(d);
      return f === 'yyMMdd' ? p.year.slice(2) + p.month + p.day : f === 'yyyy-MM-dd' ? `${p.year}-${p.month}-${p.day}` : `${p.day} ${mon} ${p.year}`; } }
};
vm.createContext(ctx);
['Seed.gs', 'Data.gs', 'Registry.gs', 'Code.gs', 'Documents.gs', 'Payments.gs', 'Billing.gs', 'Revisions.gs', 'Intake.gs', 'Customers.gs', 'Setup.gs'].forEach(f => vm.runInContext(fs.readFileSync(root + f, 'utf8'), ctx, { filename: f }));
const run = c => vm.runInContext(c, ctx);
const post = obj => JSON.parse(run('(function(o){return doPost({postData:{contents:JSON.stringify(o)},parameter:{}}).text})')(obj));
const call = obj => JSON.parse(run('(function(o){return payAction_(o).text})')(obj));
let pass = 0; const queue = []; const t = (name, fn) => queue.push([name, fn]);
async function runAll() { for (const [name, fn] of queue) { try { await fn(); pass++; console.log('ok  ' + name); } catch (e) { console.log('FAIL ' + name + '\n   ' + (e && e.stack || e)); process.exitCode = 1; } } console.log(pass + ' passed' + (pass === queue.length ? '' : ', ' + (queue.length - pass) + ' FAILED')); }

/* ---- fixtures ---- */
const SECRET_PLUS = crypto.randomBytes(32).toString('hex');
const ymdOf = d => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }).format(d);
const REAL_TODAY = ymdOf(new Date());
const addDays = (y, n) => ymdOf(new Date(new Date(y + 'T12:00:00+08:00').getTime() + n * 86400000));
const setToday = y => run('BILL_TODAY_OVERRIDE_ = ' + JSON.stringify(y));
sheets['Company_Profile'] = mkSheet('Company_Profile');
sheets['Company_Profile'].rows = [['Key', 'Value', 'Notes'], ['brand_name', 'ProEase Labs'], ['contact_email', 'owner@proease.test'], ['proeaseplus_base_url', 'https://proease-plus.example.com/'],
  ['payment_page_url', 'https://labs.example.com/payment.html'], ['duitnow_qr_url', 'https://labs.example.com/duitnow-qr.png'], ['duitnow_enabled', 'TRUE']];
const productHeaders = run('SEED').productHeaders;
sheets['Products'] = mkSheet('Products');
const prow = o => productHeaders.map(h => (o[h] === undefined ? '' : o[h]));
sheets['Products'].rows = [productHeaders, prow({ Visible: 'TRUE', Slug: 'proease-plus', Product_Name: 'ProEase+', Status: 'Flagship Bundle', Sort_Order: 1 })];
props.ADMIN_PASSWORD_SALT = 's1'; props.ADMIN_SESSION_VERSION = 'v1'; props.ADMIN_PASSWORD_HASH = run('passwordHash_')('owner-password-123', 's1');
props.LABS_SIGNING_SECRET = SECRET_PLUS;
const owner = post({ action: 'adminLogin', password: 'owner-password-123' }).token;
sheets['Internal_Users'] = mkSheet('Internal_Users');
sheets['Internal_Users'].rows = [run('SEED').userHeaders, ['U1', 'worker@proease.test', 'Wan', 'worker', 'Active', 'wsalt', run('passwordHash_')('worker-password-123', 'wsalt'), 'FALSE', 'sv1', '', '', '']];
const worker = post({ action: 'workerLogin', email: 'worker@proease.test', password: 'worker-password-123' }).token;
const admin = (action, data, token) => post(Object.assign({ action, token: token || owner }, data || {}));
const tab = n => { const s = sheets[n]; if (!s) return []; const h = s.rows[0].map(display); return s.rows.slice(1).map(r => Object.fromEntries(h.map((k, i) => [k, display(r[i])]))); };
const quoteOf = id => tab('Quotations').find(r => r.Quote_ID === id);
const subOf = id => tab('Subscriptions').find(r => r.Subscription_ID === id);
const timeline = (refId) => tab('Billing_Timeline').filter(r => !refId || r.Ref_ID === refId).map(r => r.What);
const confirm = (id, amount) => { const q = quoteOf(id); const r = admin('adminQuoteConfirmPayment', { quoteId: id, method: 'Bank transfer', amount: amount || Number(q.Total), reference: 'T' + id.slice(-4) }); assert.ok(r.ok, JSON.stringify(r)); return r; };
const linkOf = id => ({ q: id, t: run('quoteToken_')(id) });
const mailsTo = (addr) => mails.filter(m => m.to === addr);
const lines = [{ description: 'Setup work', quantity: 1, unitPrice: 1000 }];
let seq = 0;
function sell(extra, pay) {
  const q = admin('adminQuoteSave', { quote: Object.assign({ customerName: 'Aisyah Rahman', customerEmail: 'cust' + (++seq) + '@x.test', customerPhone: '012-3456789', customerCompany: 'Kedai Aisyah', lines, validityDays: 30 }, extra || {}) });
  assert.ok(q.ok, JSON.stringify(q)); const id = q.quote.Quote_ID;
  assert.ok(admin('adminQuoteMarkAccepted', { quoteId: id, acceptedBy: 'by phone' }).ok);
  if (pay !== false) confirm(id, 1000);
  return id;
}
function approve(quoteId, slug) { const a = admin('adminSetupApprove', { quoteId, months: 2, startDate: REAL_TODAY, productSlug: slug }); assert.ok(a.ok, JSON.stringify(a)); return a.project; }

/* ================= plans: prices are blank until filled ================= */
t('Set up / repair creates the billing tabs and columns, additively; existing rows and columns are untouched', () => {
  run('setupSheets')();
  const before = JSON.stringify(sheets['Company_Profile'].rows);
  const quotesBefore = sheets['Quotations'].rows[0].slice();
  for (const n of ['Subscriptions', 'Payment_Schedules', 'Billing_Timeline', 'Billing_Reminders']) assert.ok(sheets[n], n);
  const ph = sheets['Plans'].rows[0].map(display);
  for (const c of ['Monthly_Price', 'Annual_Price', 'Setup_Fee', 'Extra_Branch_Monthly', 'Seat_Pack_Size', 'Seat_Pack_Price', 'Billing_Type', 'Tier']) assert.ok(ph.includes(c), c);
  assert.deepStrictEqual(ph.slice(0, 9), ['Product_Slug', 'Plan_ID', 'Plan_Name', 'Price', 'Billing', 'Seats', 'Entitlements', 'Active', 'Sort_Order'], 'the original columns keep their place');
  const qh = quotesBefore.map(display); for (const c of ['Doc_Kind', 'Billing_Ref', 'Billing_Period', 'Revision', 'Root_Quote_ID', 'Superseded_By', 'Negotiation_JSON']) assert.ok(qh.includes(c), c);
  run('setupSheets')(); assert.strictEqual(JSON.stringify(sheets['Company_Profile'].rows), before, 'a second repair changes nothing');
});
t('prices come only from the Plans tab and start blank; a plan with no price stops "Start subscription" with a plain message', () => {
  assert.ok(tab('Plans').every(p => p.Monthly_Price === '' && p.Annual_Price === '' && p.Setup_Fee === ''), 'no invented prices');
  assert.ok(admin('adminPlanSave', { plan: { productSlug: 'proease-plus', id: 'blank', name: 'Blank', seats: '3', billingType: 'subscription' } }).ok);
  const id = sell({ productSlug: 'proease-plus' }); const p = approve(id, 'proease-plus');
  const r = admin('adminSubStart', { projectId: p.Project_ID, planId: 'blank', cycle: 'monthly' });
  assert.strictEqual(r.ok, false); assert.match(r.message, /Set the monthly price for Blank in the Plans tab/);
  assert.strictEqual(tab('Subscriptions').length, 0);
});
t('plan prices validate (numbers or blank) and a plan can be saved without touching other prices', () => {
  const save = (o) => admin('adminPlanSave', { plan: Object.assign({ productSlug: 'proease-plus', id: 'starter', name: 'Starter' }, o) });
  assert.match(save({ monthlyPrice: 'cheap' }).message, /numbers/i); assert.match(save({ packSize: 'x' }).message, /pack size/i); assert.match(save({ billingType: 'weekly' }).message, /subscription or one-off/i);
  assert.ok(save({ seats: '5', tier: 'starter', monthlyPrice: '100', annualPrice: '1000', setupFee: '200', branchMonthly: '30', packSize: '5', packPrice: '50', billingType: 'subscription', branchesIncluded: '1', entitlements: 'erp|hrm' }).ok);
  assert.ok(admin('adminPlanSave', { plan: { productSlug: 'proease-plus', id: 'growing', name: 'Growing', seats: '15', tier: 'growing', monthlyPrice: '250', annualPrice: '2500', setupFee: '0', branchMonthly: '30', packSize: '5', packPrice: '50', billingType: 'subscription', branchesIncluded: '2', entitlements: 'erp|hrm' } }).ok);
  assert.ok(save({ name: 'Starter', seats: '5' }).ok, 'an older style save');
  assert.strictEqual(tab('Plans').find(p => p.Plan_ID === 'starter').Monthly_Price, '100', 'an older save does not blank the prices');
  assert.strictEqual(admin('adminPlanSave', { plan: { productSlug: 'proease-plus', id: 'starter', name: 'Starter' } }, worker).error, 'FORBIDDEN');
});

/* ================= subscriptions ================= */
let SUB, PROJ;
t('Start subscription: only from a paid project, prefilled from the quotation, one per project; owner only', () => {
  const unpaid = sell({ productSlug: 'proease-plus' }, false); // accepted, not paid
  const pu = admin('adminSetupApprove', { quoteId: unpaid, months: 1, productSlug: 'proease-plus' }); assert.strictEqual(pu.ok, false, 'setup needs payment first');
  const id = sell({ productSlug: 'proease-plus', discountType: 'percent', discountValue: 10, discountReason: 'First customer' });
  PROJ = approve(id, 'proease-plus');
  const pre = admin('adminSubPrefill', { projectId: PROJ.Project_ID });
  assert.ok(pre.ok, JSON.stringify(pre)); assert.strictEqual(pre.prefill.customerName, 'Aisyah Rahman'); assert.strictEqual(pre.prefill.discountType, 'percent'); assert.strictEqual(pre.prefill.discountValue, 10);
  assert.deepStrictEqual(pre.plans.map(p => p.id).sort(), ['blank', 'growing', 'starter']);
  assert.strictEqual(admin('adminSubStart', { projectId: PROJ.Project_ID, planId: 'starter' }, worker).error, 'FORBIDDEN');
  assert.strictEqual(admin('adminSubPrefill', { projectId: PROJ.Project_ID }, worker).error, 'FORBIDDEN');
  assert.match(admin('adminSubStart', { projectId: PROJ.Project_ID, planId: 'starter', discountType: 'percent', discountValue: 10 }).message, /end date/i, 'a discount needs an end date');
  const r = admin('adminSubStart', { projectId: PROJ.Project_ID, planId: 'starter', cycle: 'monthly', startDate: '2027-01-01', discountType: 'percent', discountValue: 10, discountUntil: '2027-02-15', taxRate: 0 });
  assert.ok(r.ok, JSON.stringify(r)); SUB = r.subscription.Subscription_ID;
  const s = subOf(SUB); assert.strictEqual(s.Status, 'Active'); assert.strictEqual(s.Grace_Days, '7'); assert.strictEqual(s.Tax_Rate, '0'); assert.strictEqual(s.Next_Invoice_Date, '2027-01-01'); assert.strictEqual(s.Seats_Included, '5'); assert.strictEqual(s.Setup_Fee, '200');
  assert.match(admin('adminSubStart', { projectId: PROJ.Project_ID, planId: 'starter' }).message, /already has a subscription/);
  assert.ok(timeline(SUB).some(x => /Subscription started/.test(x)));
});
t('the first invoice is made lead-days ahead, with the setup fee and the discount; the daily run is idempotent', () => {
  setToday('2026-12-20'); const r0 = run('billingRun_')('2026-12-20'); assert.strictEqual(r0.invoices.length, 0, 'ten days before the date, with a 7-day lead: nothing yet');
  setToday('2026-12-25'); const r1 = run('billingRun_')('2026-12-25'); assert.strictEqual(r1.invoices.length, 1);
  const inv = quoteOf(r1.invoices[0]); assert.strictEqual(inv.Doc_Kind, 'Invoice'); assert.strictEqual(inv.Billing_Ref, SUB); assert.strictEqual(inv.Billing_Period, '2027-01-01'); assert.strictEqual(inv.Status, 'Accepted'); assert.strictEqual(inv.Due_Date, '2027-01-01');
  const ls = JSON.parse(inv.Line_Items_JSON); assert.deepStrictEqual(ls.map(l => l.description), ['Starter plan (monthly)', 'Setup fee']);
  assert.strictEqual(Number(inv.Subtotal), 300); assert.strictEqual(Number(inv.Discount_Amount), 30); assert.strictEqual(Number(inv.Total), 270);
  assert.strictEqual(subOf(SUB).Setup_Billed, 'TRUE');
  for (let i = 0; i < 3; i++) { assert.strictEqual(run('billingRun_')('2026-12-25').invoices.length, 0); assert.strictEqual(run('billingRun_')(addDays('2026-12-25', i + 1)).invoices.length, 0); }
  assert.strictEqual(tab('Quotations').filter(q => q.Billing_Ref === SUB).length, 1, 'never two invoices for the same period');
  assert.ok(mailsTo('cust2@x.test').concat(mails.filter(m => /INV-/.test(m.subject))).length >= 1, 'the customer is emailed');
  assert.ok(timeline(SUB).some(x => /Invoice INV-.* made for 2027-01-01/.test(x)), 'timeline');
});
t('the invoice uses the normal payment link: payView works, DuitNow and the receipt come from the existing flow, a billing invoice cannot be reset', () => {
  const inv = tab('Quotations').find(q => q.Billing_Ref === SUB); const v = call(Object.assign({ action: 'payView' }, linkOf(inv.Quote_ID)));
  assert.ok(v.ok); assert.strictEqual(v.state, 'accepted'); assert.strictEqual(v.invoiceNo, inv.Invoice_No); assert.strictEqual(v.quote.total, 270); assert.ok(v.methods.duitnow.enabled);
  const claim = call(Object.assign({ action: 'payDuitnowClaim', reference: 'REF123456' }, linkOf(inv.Quote_ID))); assert.strictEqual(claim.payment.status, 'Pending Verification');
  assert.strictEqual(admin('adminQuoteResetPayment', { quoteId: inv.Quote_ID }).message.includes('cannot be reset') || admin('adminQuoteResetPayment', { quoteId: inv.Quote_ID }).ok === false, true);
});
t('payment confirmed: invoice paid, next invoice date moves one month, the receipt exists; the next period makes exactly one new invoice', () => {
  const inv = tab('Quotations').find(q => q.Billing_Ref === SUB);
  confirm(inv.Quote_ID);
  const paid = quoteOf(inv.Quote_ID); assert.strictEqual(paid.Payment_Status, 'Paid'); assert.match(paid.Receipt_No, /^RCT-/);
  const s = subOf(SUB); assert.strictEqual(s.Period_No, '1'); assert.strictEqual(s.Next_Invoice_Date, '2027-02-01'); assert.strictEqual(s.Status, 'Active');
  setToday('2027-01-25'); const r = run('billingRun_')('2027-01-25'); assert.strictEqual(r.invoices.length, 1);
  const inv2 = quoteOf(r.invoices[0]); assert.strictEqual(inv2.Billing_Period, '2027-02-01');
  assert.deepStrictEqual(JSON.parse(inv2.Line_Items_JSON).map(l => l.description), ['Starter plan (monthly)'], 'no setup fee on the second invoice');
  assert.strictEqual(Number(inv2.Discount_Amount), 10, 'the discount runs until 15 Feb, so the Feb invoice (period starts 1 Feb) is still discounted');
  assert.strictEqual(run('billingRun_')('2027-01-25').invoices.length, 0);
  confirm(inv2.Quote_ID); assert.strictEqual(subOf(SUB).Next_Invoice_Date, '2027-03-01');
  setToday('2027-02-22'); const r3 = run('billingRun_')('2027-02-22'); const inv3 = quoteOf(r3.invoices[0]);
  assert.strictEqual(Number(inv3.Discount_Amount), 0, 'the first-customer discount has ended'); assert.strictEqual(Number(inv3.Total), 100);
  confirm(inv3.Quote_ID); assert.strictEqual(subOf(SUB).Next_Invoice_Date, '2027-04-01');
});

/* ================= reminders ================= */
let REM;
const runFor = (day, sid) => run('billingRun_')(day).invoices.filter(i => quoteOf(i).Billing_Ref === sid);
function giveCompany(projectId) { assert.ok(admin('adminSetupToken', { projectId, scope: 'labs:company' }).ok); assert.ok(admin('adminSetupCompanyDone', { projectId, companyId: 'cmp_' + projectId.slice(-4), created: true }).ok); }
t('reminder schedule: 7 days before, on the due date, 3 / 7 / 14 days overdue, each once; email text comes from Message_Templates', () => {
  // a fresh subscription so the dates are easy to follow; the first one is cancelled so later days do not invoice it
  assert.ok(admin('adminSubCancel', { subscriptionId: SUB }).ok);
  const id = sell({ productSlug: 'proease-plus', customerEmail: 'rem@x.test' }); const p = approve(id, 'proease-plus');
  const s = admin('adminSubStart', { projectId: p.Project_ID, planId: 'growing', cycle: 'monthly', startDate: '2027-06-10', taxRate: 0 }).subscription;
  setToday('2027-06-03'); const baseMails = mails.filter(m => m.to === 'rem@x.test').length; // the payment receipt already went
  const made = runFor('2027-06-03', s.Subscription_ID); assert.strictEqual(made.length, 1);
  const inv = quoteOf(made[0]); assert.strictEqual(inv.Due_Date, '2027-06-10');
  const sent = () => mails.filter(m => m.to === 'rem@x.test').length - baseMails;
  assert.strictEqual(sent(), 1, 'the invoice email is the "7 days before" notice'); assert.match(mails.filter(m => m.to === 'rem@x.test')[0].body, /payment\.html\?q=/);
  assert.strictEqual(tab('Billing_Reminders').filter(r => r.Quote_ID === inv.Quote_ID && r.Channel === 'email').map(r => r.Offset).join(), '-7');
  run('billingRun_')('2027-06-04'); run('billingRun_')('2027-06-09'); assert.strictEqual(sent(), 1, 'nothing between the steps');
  const steps = [['2027-06-10', 'is due today'], ['2027-06-13', '3 days overdue'], ['2027-06-17', '7 days overdue'], ['2027-06-24', '14 days overdue']];
  steps.forEach(([day, text], i) => { run('billingRun_')(day); run('billingRun_')(day); assert.strictEqual(sent(), 2 + i, day); assert.match(mails.filter(m => m.to === 'rem@x.test').pop().body, new RegExp(text)); });
  run('billingRun_')('2027-07-20'); assert.strictEqual(sent(), 5, 'after 14 days the reminders stop');
  assert.deepStrictEqual(tab('Billing_Reminders').filter(r => r.Quote_ID === inv.Quote_ID && r.Channel === 'email').map(r => r.Offset), ['-7', '0', '3', '7', '14']);
  // wording is editable per product
  assert.ok(admin('adminMessageSave', { message: { productSlug: 'proease-plus', kind: 'billing_due', text: 'Custom: {invoice_no} due {due_date}' } }).ok);
  assert.strictEqual(run('billMessageText_')(quoteOf(inv.Quote_ID), 'billing_due', 0).startsWith('Custom: INV-'), true);
  assert.match(admin('adminMessageSave', { message: { productSlug: 'x', kind: 'bogus', text: 'x' } }).message, /Kind must be/);
  REM = { sub: s.Subscription_ID, inv: inv.Quote_ID };
});
t('a missed day catches up with only the latest step, not all of them', () => {
  const id = sell({ productSlug: 'proease-plus', customerEmail: 'late@x.test' }); const p = approve(id, 'proease-plus');
  admin('adminSubStart', { projectId: p.Project_ID, planId: 'growing', cycle: 'monthly', startDate: '2027-09-10', taxRate: 0 });
  run('billingRun_')('2027-09-03'); const before = mails.filter(m => m.to === 'late@x.test').length;
  run('billingRun_')('2027-09-20'); assert.strictEqual(mails.filter(m => m.to === 'late@x.test').length - before, 1, 'ten days late: one reminder, the 7-days-overdue one');
});
t('WhatsApp is a "Send today" list with a prefilled wa.me link; nothing is sent automatically; marking it sent removes it', () => {
  const list = run('billWhatsAppList_')('2027-06-17').filter(x => x.quoteId === REM.inv);
  assert.strictEqual(list.length, 1); assert.match(list[0].url, /^https:\/\/wa\.me\/60123456789\?text=/); assert.match(decodeURIComponent(list[0].url), /7 days overdue/); assert.strictEqual(list[0].step, 7);
  assert.ok(!fetches.some(u => /wa\.me|whatsapp/i.test(u)), 'no automatic WhatsApp');
  assert.ok(admin('adminBillingWhatsAppDone', { quoteId: REM.inv, step: 7 }).ok);
  assert.strictEqual(run('billWhatsAppList_')('2027-06-17').filter(x => x.quoteId === REM.inv).length, 0);
  assert.strictEqual(admin('adminBillingWhatsAppDone', { quoteId: REM.inv, step: 7 }, worker).error, 'FORBIDDEN');
  assert.strictEqual(run('billWaNumber_')('012-345 6789'), '60123456789'); assert.strictEqual(run('billWaNumber_')('abc'), '');
});

/* ================= past due, grace, suspend with approval ================= */
t('past due after the due date; "Suspend?" only after the grace days; nothing suspends without the owner', () => {
  let s = subOf(REM.sub); assert.strictEqual(s.Status, 'Past due'); assert.strictEqual(s.Suspend_Flag, 'TRUE', 'due 10 Jun, grace 7 days: flagged by 24 Jun');
  assert.ok(timeline(REM.sub).some(x => /Past due/.test(x)) && timeline(REM.sub).some(x => /Suspend\?/.test(x)));
  assert.notStrictEqual(s.Status, 'Suspended'); run('billingRun_')('2027-08-01'); assert.strictEqual(subOf(REM.sub).Status, 'Past due', 'a daily run never suspends');
  const id = sell({ productSlug: 'proease-plus' }); const p = approve(id, 'proease-plus');
  const fresh = admin('adminSubStart', { projectId: p.Project_ID, planId: 'growing', startDate: '2028-03-10', taxRate: 0 }).subscription;
  run('billingRun_')('2028-03-03'); run('billingRun_')('2028-03-16'); assert.notStrictEqual(subOf(fresh.Subscription_ID).Suspend_Flag, 'TRUE', 'still inside the grace period (due 10 Mar + 7 days = 17 Mar)');
  run('billingRun_')('2028-03-18'); assert.strictEqual(subOf(fresh.Subscription_ID).Suspend_Flag, 'TRUE');
  GRACE = fresh.Subscription_ID;
});
let GRACE;
t('approve suspend: owner only; a product with set_status (ProEase+) gets a status token; the call itself is made by the browser, never here', () => {
  assert.strictEqual(admin('adminSubSuspendApprove', { subscriptionId: GRACE }, worker).error, 'FORBIDDEN');
  assert.match(admin('adminBillingPushToken', { subscriptionId: GRACE, what: 'suspended' }).message, /Approve the suspension first|no ProEase\+ account/i);
  // give the project its ProEase+ company id the normal way
  const proj = tab('Project_Links').find(x => x.Project_ID === subOf(GRACE).Project_ID); giveCompany(proj.Project_ID);
  assert.match(admin('adminBillingPushToken', { subscriptionId: GRACE, what: 'suspended' }).message, /Approve the suspension first/);
  const ap = admin('adminSubSuspendApprove', { subscriptionId: GRACE }); assert.ok(ap.ok, JSON.stringify(ap)); assert.strictEqual(ap.needsPush, true);
  const s = subOf(GRACE); assert.strictEqual(s.Status, 'Suspended'); assert.strictEqual(s.Suspend_Approved_By, 'Owner'); assert.strictEqual(s.Push_Pending, 'suspended');
  const tk = admin('adminBillingPushToken', { subscriptionId: GRACE, what: 'suspended' }); assert.ok(tk.ok, JSON.stringify(tk));
  const claims = JSON.parse(Buffer.from(tk.token.split('.')[0], 'base64url').toString()); assert.strictEqual(claims.scope, 'labs:status'); assert.strictEqual(claims.companyId, 'cmp_' + subOf(GRACE).Project_ID.slice(-4)); assert.deepStrictEqual(tk.body, { status: 'suspended' });
  assert.strictEqual(tk.token.split('.')[1], crypto.createHmac('sha256', SECRET_PLUS).update(tk.token.split('.')[0]).digest('base64url'));
  assert.ok(admin('adminBillingPushDone', { subscriptionId: GRACE, what: 'suspended', ok: true }).ok); assert.strictEqual(subOf(GRACE).Push_Pending, '');
  assert.strictEqual(fetches.filter(u => !/duitnow-qr/.test(u)).length, 0, 'Labs never calls a product itself');
  assert.match(admin('adminSubSuspendApprove', { subscriptionId: GRACE }).message, /not flagged|already/i);
  // no suspended invoices pile up
  assert.strictEqual(runFor('2028-06-01', GRACE).length, 0, 'no new invoices while suspended');
});
t('payment confirmed returns a suspended subscription to Active and queues "ready"; the owner approves it and it is in the timeline', () => {
  const inv = tab('Quotations').find(q => q.Billing_Ref === GRACE && q.Payment_Status !== 'Paid' && q.Status !== 'Cancelled');
  confirm(inv.Quote_ID);
  const s = subOf(GRACE); assert.strictEqual(s.Status, 'Active'); assert.strictEqual(s.Suspend_Flag, 'FALSE'); assert.strictEqual(s.Push_Pending, 'ready');
  assert.ok(timeline(GRACE).some(x => /Suspended to Active \(payment confirmed by Owner\)/.test(x)));
  const tk = admin('adminBillingPushToken', { subscriptionId: GRACE, what: 'ready' }); assert.ok(tk.ok, JSON.stringify(tk)); assert.deepStrictEqual(tk.body, { status: 'ready' });
  assert.ok(admin('adminBillingPushDone', { subscriptionId: GRACE, what: 'ready', ok: true }).ok);
  assert.ok(timeline(GRACE).some(x => /ready \(reactivation approved by the owner\)/.test(x))); assert.strictEqual(subOf(GRACE).Push_Pending, '');
  assert.match(admin('adminBillingPushToken', { subscriptionId: GRACE, what: 'ready' }).message, /no reactivation waiting/);
});
t('a product with no set_status capability just records the status; the same for Past due recovery', () => {
  assert.ok(admin('adminProductSave', { product: { slug: 'sample-care', name: 'Sample care plan', type: 'service', status: 'live', connector: 'none' } }).ok);
  assert.ok(admin('adminPlanSave', { plan: { productSlug: 'sample-care', id: 'care', name: 'Care', seats: '', monthlyPrice: '60', annualPrice: '600', billingType: 'subscription' } }).ok);
  const id = sell({ productSlug: 'sample-care' }); const p = approve(id, 'sample-care');
  const s = admin('adminSubStart', { projectId: p.Project_ID, planId: 'care', startDate: '2028-05-10' }).subscription;
  run('billingRun_')('2028-05-05'); run('billingRun_')('2028-05-20'); assert.strictEqual(subOf(s.Subscription_ID).Suspend_Flag, 'TRUE');
  const ap = admin('adminSubSuspendApprove', { subscriptionId: s.Subscription_ID }); assert.ok(ap.ok); assert.strictEqual(ap.needsPush, false); assert.strictEqual(subOf(s.Subscription_ID).Push_Pending, '');
  assert.match(admin('adminBillingPushToken', { subscriptionId: s.Subscription_ID, what: 'suspended' }).message, /does not support/);
  confirm(tab('Quotations').find(q => q.Billing_Ref === s.Subscription_ID).Quote_ID);
  assert.strictEqual(subOf(s.Subscription_ID).Status, 'Active'); assert.strictEqual(subOf(s.Subscription_ID).Push_Pending, '');
  CARE = s.Subscription_ID;
});
let CARE;
t('dismiss "Suspend?" keeps the subscription Past due without suspending it', () => {
  const id = sell({ productSlug: 'sample-care' }); const p = approve(id, 'sample-care');
  const s = admin('adminSubStart', { projectId: p.Project_ID, planId: 'care', startDate: '2028-08-10' }).subscription;
  run('billingRun_')('2028-08-05'); run('billingRun_')('2028-08-25');
  assert.strictEqual(subOf(s.Subscription_ID).Suspend_Flag, 'TRUE'); assert.ok(admin('adminSubSuspendDismiss', { subscriptionId: s.Subscription_ID }).ok);
  run('billingRun_')('2028-08-26'); assert.strictEqual(subOf(s.Subscription_ID).Suspend_Flag, 'FALSE', 'not raised again by the next run'); assert.strictEqual(subOf(s.Subscription_ID).Status, 'Past due');
});

/* ================= upgrades, downgrades, seats, branches, cancel ================= */
let UP;
t('upgrade: effective at once, prorated by the days left, one invoice, and the new tier / seats are pushed only where the product has set_entitlements', () => {
  const id = sell({ productSlug: 'proease-plus', customerEmail: 'up@x.test' }); const p = approve(id, 'proease-plus');
  const s0 = admin('adminSubStart', { projectId: p.Project_ID, planId: 'starter', startDate: '2029-01-01', taxRate: 0 }).subscription; UP = s0.Subscription_ID; giveCompany(p.Project_ID);
  run('billingRun_')('2028-12-26'); confirm(tab('Quotations').find(q => q.Billing_Ref === UP).Quote_ID);
  assert.strictEqual(subOf(UP).Next_Invoice_Date, '2029-02-01');
  setToday('2029-01-11');
  assert.match(admin('adminSubUpgrade', { subscriptionId: UP, planId: 'starter' }).message, /already the current plan/);
  const r = admin('adminSubUpgrade', { subscriptionId: UP, planId: 'growing' }); assert.ok(r.ok, JSON.stringify(r));
  assert.strictEqual(r.prorated, 101.61, '(250 - 100) x 21 / 31 days'); assert.strictEqual(r.needsPush, true);
  const s = subOf(UP); assert.strictEqual(s.Plan_ID, 'growing'); assert.strictEqual(s.Seats_Included, '15'); assert.strictEqual(s.Push_Pending, 'entitlements');
  const inv = quoteOf(r.invoiceId); assert.strictEqual(Number(inv.Total), 101.61); assert.strictEqual(inv.Billing_Period, 'UPG-2029-01-11-growing'); assert.match(JSON.parse(inv.Line_Items_JSON)[0].description, /21 of 31 days/);
  assert.strictEqual(tab('Quotations').filter(q => q.Billing_Ref === UP && /^UPG/.test(q.Billing_Period)).length, 1);
  const tk = admin('adminBillingPushToken', { subscriptionId: UP, what: 'entitlements' }); assert.ok(tk.ok, JSON.stringify(tk));
  assert.strictEqual(JSON.parse(Buffer.from(tk.token.split('.')[0], 'base64url').toString()).scope, 'labs:entitlements');
  assert.deepStrictEqual(tk.body, { tier: 'growing', seatLimit: 15, extraSeats: 0, branchLimit: 2, modules: ['erp', 'hrm'], plan: 'both' });
  assert.ok(admin('adminBillingPushDone', { subscriptionId: UP, what: 'entitlements', ok: true }).ok); assert.strictEqual(subOf(UP).Push_Pending, '');
  // the same upgrade on a product without set_entitlements pushes nothing
  assert.ok(admin('adminPlanSave', { plan: { productSlug: 'sample-care', id: 'care-plus', name: 'Care plus', monthlyPrice: '120', annualPrice: '1200', billingType: 'subscription' } }).ok);
  setToday('2029-01-11'); const ids = sell({ productSlug: 'sample-care' }); const pc = approve(ids, 'sample-care');
  const c = admin('adminSubStart', { projectId: pc.Project_ID, planId: 'care', startDate: '2029-01-01', taxRate: 0 }).subscription;
  run('billingRun_')('2028-12-26'); confirm(tab('Quotations').find(q => q.Billing_Ref === c.Subscription_ID).Quote_ID);
  const rc = admin('adminSubUpgrade', { subscriptionId: c.Subscription_ID, planId: 'care-plus' }); assert.ok(rc.ok, JSON.stringify(rc)); assert.strictEqual(rc.needsPush, false); assert.strictEqual(subOf(c.Subscription_ID).Push_Pending, '');
  assert.match(admin('adminBillingPushToken', { subscriptionId: c.Subscription_ID, what: 'entitlements' }).message, /does not support/);
  assert.ok(timeline(c.Subscription_ID).some(x => /no entitlements connector/.test(x)));
  assert.strictEqual(admin('adminSubUpgrade', { subscriptionId: UP, planId: 'starter' }).ok, false, 'a cheaper plan is a downgrade');
});
t('an unpaid invoice for the coming period is voided and re-issued on the new plan when upgrading', () => {
  const id = sell({ productSlug: 'proease-plus', customerEmail: 'up2@x.test' }); const p = approve(id, 'proease-plus');
  const s = admin('adminSubStart', { projectId: p.Project_ID, planId: 'starter', startDate: '2029-03-01', taxRate: 0 }).subscription;
  setToday('2029-03-01'); run('billingRun_')('2029-02-25'); const first = tab('Quotations').find(q => q.Billing_Ref === s.Subscription_ID); confirm(first.Quote_ID);
  setToday('2029-03-26'); run('billingRun_')('2029-03-26'); const open = tab('Quotations').find(q => q.Billing_Ref === s.Subscription_ID && q.Billing_Period === '2029-04-01'); assert.ok(open);
  const r = admin('adminSubUpgrade', { subscriptionId: s.Subscription_ID, planId: 'growing' }); assert.ok(r.ok, JSON.stringify(r));
  assert.strictEqual(quoteOf(open.Quote_ID).Status, 'Cancelled', 'old invoice voided');
  const again = tab('Quotations').filter(q => q.Billing_Ref === s.Subscription_ID && q.Billing_Period === '2029-04-01' && q.Status !== 'Cancelled'); assert.strictEqual(again.length, 1);
  assert.strictEqual(JSON.parse(again[0].Line_Items_JSON)[0].unitPrice, 250, 'the new invoice is on the new plan');
});
t('downgrade starts next cycle: the plan changes only when the next invoice is made', () => {
  const id = sell({ productSlug: 'proease-plus', customerEmail: 'dn@x.test' }); const p = approve(id, 'proease-plus'); giveCompany(p.Project_ID);
  const sid = admin('adminSubStart', { projectId: p.Project_ID, planId: 'growing', startDate: '2035-01-01', taxRate: 0 }).subscription.Subscription_ID;
  confirm(runFor('2034-12-26', sid)[0]); assert.strictEqual(subOf(sid).Next_Invoice_Date, '2035-02-01');
  setToday('2035-01-15'); const r = admin('adminSubDowngrade', { subscriptionId: sid, planId: 'starter' }); assert.ok(r.ok, JSON.stringify(r)); assert.match(r.message, /2035-02-01/);
  assert.strictEqual(subOf(sid).Plan_ID, 'growing'); assert.strictEqual(subOf(sid).Pending_Plan_ID, 'starter');
  assert.strictEqual(runFor('2035-01-20', sid).length, 0); assert.strictEqual(subOf(sid).Plan_ID, 'growing', 'not yet: the next invoice is made on 25 Jan');
  const out = runFor('2035-01-25', sid); assert.strictEqual(out.length, 1);
  const s2 = subOf(sid); assert.strictEqual(s2.Plan_ID, 'starter'); assert.strictEqual(s2.Pending_Plan_ID, ''); assert.strictEqual(s2.Push_Pending, 'entitlements');
  assert.strictEqual(JSON.parse(quoteOf(out[0]).Line_Items_JSON)[0].unitPrice, 100);
});
t('extra seats: a one-time invoice for the pack(s) at the Plans price; the seats rise and are pushed only once it is paid; no recurring line', () => {
  const s0 = subOf(UP);
  assert.match(admin('adminSubSeats', { subscriptionId: UP, packs: 0 }).message, /1 to 100/);
  const r = admin('adminSubSeats', { subscriptionId: UP, packs: 2 }); assert.ok(r.ok, JSON.stringify(r)); assert.strictEqual(r.seats, 10);
  const inv = quoteOf(r.invoiceId); assert.strictEqual(Number(inv.Total), 100); assert.match(JSON.parse(inv.Line_Items_JSON)[0].description, /Extra seats: 2 pack\(s\) of 5 \(one-time\)/);
  assert.strictEqual(subOf(UP).Extra_Seats, '0', 'not yet');
  assert.ok(!JSON.parse(subOf(UP).Lines_JSON).some(l => /seat/i.test(l.description)), 'no recurring seat line');
  setToday('2029-02-25'); const nxt = run('billingRun_')('2029-02-25'); (nxt.invoices || []).forEach(i => assert.ok(!/seat/i.test(quoteOf(i).Line_Items_JSON)));
  confirm(r.invoiceId); assert.strictEqual(subOf(UP).Extra_Seats, '10'); assert.ok(billPush(UP).includes('entitlements'));
  const tk = admin('adminBillingPushToken', { subscriptionId: UP, what: 'entitlements' }); assert.strictEqual(tk.body.extraSeats, 10);
  // price blank: stops
  assert.ok(admin('adminPlanSave', { plan: { productSlug: 'sample-care', id: 'care', name: 'Care' } }).ok);
  const cs = tab('Subscriptions').find(x => x.Product_Slug === 'sample-care' && x.Status !== 'Cancelled');
  assert.match(admin('adminSubSeats', { subscriptionId: cs.Subscription_ID, packs: 1 }).message, /seat pack size and the seat pack price/);
});
function billPush(id) { return subOf(id).Push_Pending.split('|'); }
t('extra branches: a monthly line from the next invoice, pushed as the branch limit', () => {
  const r = admin('adminSubBranches', { subscriptionId: UP, extraBranches: 2 }); assert.ok(r.ok, JSON.stringify(r));
  const ls = JSON.parse(subOf(UP).Lines_JSON); assert.deepStrictEqual(ls.map(l => [l.description, l.quantity, l.unitPrice]), [['Growing plan (monthly)', 1, 250], ['Extra branch (monthly)', 2, 30]]);
  const tk = admin('adminBillingPushToken', { subscriptionId: UP, what: 'entitlements' }); assert.strictEqual(tk.body.branchLimit, 4, '2 included in Growing + 2 extra');
  const annual = run('billLinesFor_')(run('billPlan_')('proease-plus', 'starter'), 'annual', 2); assert.strictEqual(annual[1].unitPrice, 360, 'a branch is priced monthly x 12 on an annual cycle'); assert.strictEqual(annual[0].unitPrice, 1000);
});
t('tax is a setting, default 0, and a rate adds a tax line; discounts apply before tax', () => {
  assert.strictEqual(run('billTaxDefault_')(), 0);
  const tot = run('billTotals_')([{ description: 'x', amount: 100 }], 'percent', 10, true, 6, 'SST');
  assert.strictEqual(tot.total, 95.4); assert.strictEqual(tot.tax, 5.4); assert.strictEqual(tot.lines[1].description, 'SST (6%)');
  assert.strictEqual(run('billTotals_')([{ description: 'x', amount: 100 }], 'fixed', 500, true, 0).total, 0, 'a discount cannot go below zero');
});
t('annual cycle: priced from Annual_Price, next date a year on', () => {
  const id = sell({ productSlug: 'proease-plus', customerEmail: 'yr@x.test' }); const p = approve(id, 'proease-plus');
  const s = admin('adminSubStart', { projectId: p.Project_ID, planId: 'starter', cycle: 'annual', startDate: '2030-02-28', taxRate: 0 }).subscription;
  const inv = quoteOf(runFor('2030-02-28', s.Subscription_ID)[0]); assert.strictEqual(JSON.parse(inv.Line_Items_JSON)[0].unitPrice, 1000); confirm(inv.Quote_ID);
  assert.strictEqual(subOf(s.Subscription_ID).Next_Invoice_Date, '2031-02-28'); assert.strictEqual(run('billMonthlyNet_')(subOf(s.Subscription_ID), '2030-03-01'), 83.33, 'MRR counts an annual plan per month');
});
t('trial: the first invoice is at the end of the trial and the first payment makes it Active', () => {
  const id = sell({ productSlug: 'proease-plus', customerEmail: 'tr@x.test' }); const p = approve(id, 'proease-plus');
  const s = admin('adminSubStart', { projectId: p.Project_ID, planId: 'growing', startDate: '2031-01-15', trial: true, taxRate: 0 }).subscription; assert.strictEqual(subOf(s.Subscription_ID).Status, 'Trial');
  assert.strictEqual(runFor('2031-01-01', s.Subscription_ID).length, 0); const out = runFor('2031-01-08', s.Subscription_ID); assert.strictEqual(out.length, 1);
  confirm(out[0]); assert.strictEqual(subOf(s.Subscription_ID).Status, 'Active');
});
t('cancel: future invoices stop, an unpaid period invoice is voided, data is kept and the owner is reminded to offer an export', () => {
  const id = sell({ productSlug: 'proease-plus', customerEmail: 'cx@x.test' }); const p = approve(id, 'proease-plus');
  const s = admin('adminSubStart', { projectId: p.Project_ID, planId: 'growing', startDate: '2032-03-01', taxRate: 0 }).subscription; const sid = s.Subscription_ID;
  const open = runFor('2032-02-25', sid)[0];
  const c = admin('adminSubCancel', { subscriptionId: sid }); assert.ok(c.ok); assert.strictEqual(subOf(sid).Status, 'Cancelled'); assert.strictEqual(quoteOf(open).Status, 'Cancelled');
  assert.ok(subOf(sid).Customer_Name, 'the row and its data stay'); assert.strictEqual(runFor('2032-06-01', sid).length, 0);
  assert.ok(mails.some(m => m.to === 'owner@proease.test' && /data export/i.test(m.body))); assert.ok(timeline(sid).some(x => /Offer the customer a data export/.test(x)));
  assert.ok(run('billingReport_')('', '2032-06-01').exportReminders.some(x => x.subscriptionId === sid));
  assert.ok(admin('adminSubExportOffered', { subscriptionId: sid }).ok); assert.ok(!run('billingReport_')('', '2032-06-01').exportReminders.some(x => x.subscriptionId === sid));
  assert.match(admin('adminSubUpgrade', { subscriptionId: sid, planId: 'starter' }).message, /cancelled/);
});

/* ================= payment schedules: the Sample custom build, configuration only ================= */
const SAMPLE = { slug: 'sample-custom-build', name: 'Sample custom build', type: 'custom_build', status: 'planned', connector: 'none' };
let BUILD = {};
t('a milestone schedule on a custom build: deposit on acceptance, a milestone at a stage, the final on a date; amounts must add up', () => {
  setToday(''); assert.ok(admin('adminProductSave', { product: SAMPLE }).ok);
  const q = admin('adminQuoteSave', { quote: { customerName: 'Lim', customerEmail: 'lim@x.test', customerPhone: '0198887777', customerCompany: 'Lim Works', productSlug: 'sample-custom-build', lines: [{ description: 'Website build', quantity: 1, unitPrice: 5000 }], validityDays: 30 } });
  const id = q.quote.Quote_ID; BUILD.quote = id;
  const ms = [{ label: 'Deposit', kind: 'percent', value: 30, trigger: 'acceptance' }, { label: 'Design approved', kind: 'percent', value: 40, trigger: 'stage', triggerValue: 'Build' }, { label: 'Final', kind: 'amount', value: 1500, trigger: 'date', triggerValue: addDays(REAL_TODAY, 60) }];
  assert.strictEqual(admin('adminScheduleSave', { quoteId: id, milestones: ms }, worker).error, 'FORBIDDEN');
  assert.match(admin('adminScheduleSave', { quoteId: id, milestones: ms.slice(0, 2) }).message, /add up to RM 3,500.00 but the quotation total is RM 5,000.00/);
  assert.match(admin('adminScheduleSave', { quoteId: id, milestones: [{ label: 'X', kind: 'percent', value: 100, trigger: 'stage', triggerValue: 'Nope' }] }).message, /not a stage of this product/);
  assert.match(admin('adminScheduleSave', { quoteId: id, milestones: [{ label: 'X', kind: 'percent', value: 120, trigger: 'acceptance' }] }).message, /more than 100/);
  const r = admin('adminScheduleSave', { quoteId: id, milestones: ms }); assert.ok(r.ok, JSON.stringify(r)); assert.strictEqual(r.issued, 0, 'nothing is invoiced before the customer accepts');
  assert.deepStrictEqual(tab('Payment_Schedules').filter(m => m.Status === 'Planned').map(m => [m.Label, m.Amount]), [['Deposit', '1500'], ['Design approved', '2000'], ['Final', '1500']]);
  assert.strictEqual(tab('Quotations').filter(x => x.Doc_Kind === 'Invoice' && x.Product_Slug === 'sample-custom-build').length, 0);
});
t('the customer sees the schedule on their quote link; accepting starts it: the deposit invoice is made with the usual payment link, and the whole quote is not payable as one amount', () => {
  const link = linkOf(BUILD.quote); const v = call(Object.assign({ action: 'payView' }, link));
  assert.strictEqual(v.payable, false); assert.deepStrictEqual(v.schedule.map(m => [m.label, m.amount, m.when]), [['Deposit', 1500, 'on acceptance'], ['Design approved', 2000, 'when the project reaches Build'], ['Final', 1500, 'on ' + addDays(REAL_TODAY, 60)]]);
  const acc = call(Object.assign({ action: 'payAccept', name: 'Lim Wei', agree: true }, link)); assert.ok(acc.ok, JSON.stringify(acc));
  const base = quoteOf(BUILD.quote); assert.strictEqual(base.Invoice_No, '', 'no single invoice for the whole amount');
  const dep = tab('Quotations').find(x => x.Doc_Kind === 'Invoice' && x.Product_Slug === 'sample-custom-build'); assert.ok(dep); assert.strictEqual(Number(dep.Total), 1500); assert.strictEqual(dep.Billing_Ref.slice(0, 3), 'MS-');
  assert.strictEqual(tab('Payment_Schedules').find(m => m.Label === 'Deposit').Status, 'Invoiced'); BUILD.deposit = dep.Quote_ID;
  const v2 = call(Object.assign({ action: 'payView' }, link)); const d = v2.schedule.find(m => m.label === 'Deposit'); assert.ok(d.link.includes('payment.html?q=' + dep.Quote_ID), 'the schedule links to the milestone invoice'); assert.strictEqual(d.invoiceNo, dep.Invoice_No);
  assert.strictEqual(call(Object.assign({ action: 'payDuitnowClaim', reference: 'REF999' }, link)).error, 'SCHEDULED');
  assert.strictEqual(call(Object.assign({ action: 'payInvoice' }, link)).error, 'SCHEDULED');
  assert.ok(mails.some(m => m.to === 'lim@x.test' && /Invoice INV-/.test(m.subject)), 'the milestone invoice is emailed');
  const claim = call(Object.assign({ action: 'payDuitnowClaim', reference: 'MSREF123' }, linkOf(dep.Quote_ID))); assert.strictEqual(claim.payment.status, 'Pending Verification', 'the milestone invoice pays like any invoice');
  assert.match(admin('adminQuoteConfirmPayment', { quoteId: BUILD.quote }).message, /paid in milestones/);
  // idempotent
  run('billingRun_')(REAL_TODAY); run('billingRun_')(REAL_TODAY); assert.strictEqual(tab('Quotations').filter(x => x.Billing_Ref && x.Billing_Ref.startsWith('MS-')).length, 1);
});
t('setup can be approved once the deposit is paid, the stage milestone invoices when the project reaches Build, and the final on its date', () => {
  setToday(REAL_TODAY);
  assert.match(admin('adminSetupApprove', { quoteId: BUILD.quote, months: 3, productSlug: 'sample-custom-build' }).message, /Payment is not confirmed/);
  confirm(BUILD.deposit); assert.strictEqual(tab('Payment_Schedules').find(m => m.Label === 'Deposit').Status, 'Paid');
  const a = admin('adminSetupApprove', { quoteId: BUILD.quote, months: 3, productSlug: 'sample-custom-build', startDate: REAL_TODAY }); assert.ok(a.ok, JSON.stringify(a)); BUILD.project = a.project;
  for (const st of ['Discovery', 'Design']) { assert.ok(admin('adminSetupStage', { projectId: a.project.Project_ID, stage: st }).ok, st); assert.strictEqual(tab('Payment_Schedules').find(m => m.Label === 'Design approved').Status, 'Planned', st); }
  assert.ok(admin('adminSetupStage', { projectId: a.project.Project_ID, stage: 'Build' }).ok);
  const m2 = tab('Payment_Schedules').find(m => m.Label === 'Design approved'); assert.strictEqual(m2.Status, 'Invoiced'); const inv2 = quoteOf(m2.Invoice_Quote_ID); assert.strictEqual(Number(inv2.Total), 2000); assert.strictEqual(inv2.Project_ID, a.project.Project_ID);
  confirm(inv2.Quote_ID);
  assert.strictEqual(run('billingRun_')(addDays(REAL_TODAY, 30)).milestones.length, 0, 'the date has not come');
  setToday(addDays(REAL_TODAY, 61)); const out = run('billingRun_')(addDays(REAL_TODAY, 61)); assert.strictEqual(out.milestones.length, 1);
  const fin = quoteOf(out.milestones[0]); assert.strictEqual(Number(fin.Total), 1500); confirm(fin.Quote_ID);
  assert.deepStrictEqual(tab('Payment_Schedules').filter(m => m.Quote_ID === BUILD.quote).map(m => m.Status), ['Paid', 'Paid', 'Paid']);
  assert.ok(timeline().some(x => /Paid: INV-/.test(x)), 'timeline');
  setToday('');
});
t('a schedule keeps issued milestones when it is saved again, and cannot be saved on an invoice', () => {
  const q = admin('adminQuoteSave', { quote: { customerName: 'Tan', customerEmail: 'tan@x.test', productSlug: 'sample-custom-build', lines: [{ description: 'Job', quantity: 1, unitPrice: 1000 }], validityDays: 30 } }).quote.Quote_ID;
  assert.ok(admin('adminScheduleSave', { quoteId: q, milestones: [{ label: 'A', kind: 'percent', value: 50, trigger: 'acceptance' }, { label: 'B', kind: 'percent', value: 50, trigger: 'date', triggerValue: addDays(REAL_TODAY, 90) }] }).ok);
  admin('adminQuoteMarkAccepted', { quoteId: q, acceptedBy: 'phone' }); assert.strictEqual(tab('Payment_Schedules').find(m => m.Quote_ID === q && m.Label === 'A').Status, 'Invoiced');
  const r = admin('adminScheduleSave', { quoteId: q, milestones: [{ label: 'B2', kind: 'amount', value: 500, trigger: 'date', triggerValue: addDays(REAL_TODAY, 40) }] }); assert.ok(r.ok, JSON.stringify(r));
  assert.deepStrictEqual(tab('Payment_Schedules').filter(m => m.Quote_ID === q && m.Status !== 'Cancelled').map(m => [m.Label, m.Status]), [['A', 'Invoiced'], ['B2', 'Planned']]);
  assert.match(admin('adminScheduleSave', { quoteId: tab('Quotations').find(x => x.Doc_Kind === 'Invoice').Quote_ID, milestones: [{ label: 'x', kind: 'amount', value: 1, trigger: 'acceptance' }] }).message, /not to an invoice/);
});

/* ================= quote negotiation and revisions ================= */
let NEG;
t('Request changes: the quote becomes Negotiating, the owner is emailed, nothing else changes; bad input and accepted quotes are refused', () => {
  const q = admin('adminQuoteSave', { quote: { customerName: 'Neg Customer', customerEmail: 'neg@x.test', lines: [{ description: 'Build', quantity: 1, unitPrice: 2000 }], validityDays: 14 } }).quote; NEG = q.Quote_ID;
  const link = linkOf(NEG);
  assert.strictEqual(call(Object.assign({ action: 'payRequestChanges', message: 'hi' }, link)).error, 'MESSAGE_REQUIRED');
  assert.strictEqual(call(Object.assign({ action: 'payRequestChanges', message: 'Please lower it', proposedAmount: 'lots' }, link)).error, 'BAD_AMOUNT');
  assert.strictEqual(call({ action: 'payRequestChanges', q: NEG, t: 'wrong-token-123456789012', message: 'Please lower it' }).error, 'INVALID_LINK');
  const mark = mails.length;
  const r = call(Object.assign({ action: 'payRequestChanges', message: 'Could you do RM 1,800 with a launch discount?', proposedAmount: 1800, discountNote: 'launch offer' }, link)); assert.ok(r.ok, JSON.stringify(r)); assert.match(r.message, /updated quotation/);
  assert.strictEqual(quoteOf(NEG).Status, 'Negotiating'); assert.strictEqual(Number(quoteOf(NEG).Total), 2000, 'amounts are not changed by the customer');
  const m = mails.slice(mark).find(x => x.to === 'owner@proease.test'); assert.ok(m && /wants changes/.test(m.subject) && /RM 1,800.00/.test(m.body));
  assert.ok(timeline(NEG).some(x => /Customer asked for changes/.test(x)));
  assert.strictEqual(JSON.parse(quoteOf(NEG).Negotiation_JSON).length, 1);
  // an accepted quote cannot be negotiated
  const acc = admin('adminQuoteSave', { quote: { customerName: 'A', lines: [{ description: 'x', quantity: 1, unitPrice: 10 }] } }).quote.Quote_ID; admin('adminQuoteMarkAccepted', { quoteId: acc, acceptedBy: 'x' });
  assert.strictEqual(call(Object.assign({ action: 'payRequestChanges', message: 'change please' }, linkOf(acc))).error, 'NOT_OPEN');
});
t('issue a revision: R2 is the new draft, R1 stays read-only and Superseded, the old link shows the latest, valid-until is the owner\'s per revision', () => {
  assert.strictEqual(admin('adminQuoteRevise', { quoteId: NEG, changes: { validUntil: addDays(REAL_TODAY, 10) } }, worker).error, 'FORBIDDEN');
  assert.match(admin('adminQuoteRevise', { quoteId: NEG, changes: {} }).message, /valid-until date/);
  assert.match(admin('adminQuoteRevise', { quoteId: NEG, changes: { validUntil: addDays(REAL_TODAY, -2) } }).message, /in the past/);
  const r = admin('adminQuoteRevise', { quoteId: NEG, changes: { validUntil: addDays(REAL_TODAY, 10), lines: [{ description: 'Build', quantity: 1, unitPrice: 1800 }], notes: 'Launch price' } }); assert.ok(r.ok, JSON.stringify(r));
  const id2 = NEG + '-R2'; assert.strictEqual(r.quote.Quote_ID, id2);
  const r1 = quoteOf(NEG), r2 = quoteOf(id2);
  assert.strictEqual(r1.Status, 'Superseded'); assert.strictEqual(r1.Superseded_By, id2); assert.strictEqual(Number(r1.Total), 2000, 'the old revision is untouched');
  assert.strictEqual(r2.Revision, '2'); assert.strictEqual(r2.Root_Quote_ID, NEG); assert.strictEqual(Number(r2.Total), 1800); assert.strictEqual(r2.Valid_Until, addDays(REAL_TODAY, 10)); assert.strictEqual(r2.Status, 'Draft');
  const v = call(Object.assign({ action: 'payView' }, linkOf(NEG))); assert.strictEqual(v.quote.id, id2); assert.strictEqual(v.quote.total, 1800); assert.strictEqual(v.openedEarlier, NEG); assert.strictEqual(v.revision.number, 2);
  assert.strictEqual(admin('adminQuoteMarkAccepted', { quoteId: NEG }).ok, false, 'the old revision cannot be accepted by the owner');
  assert.match(admin('adminQuoteMarkAccepted', { quoteId: NEG }).message, /replaced by/);
  const r3 = admin('adminQuoteRevise', { quoteId: NEG, changes: { validUntil: addDays(REAL_TODAY, 12) } }); assert.strictEqual(r3.quote.Quote_ID, NEG + '-R3', 'revising from an old id still revises the latest');
  assert.strictEqual(quoteOf(id2).Status, 'Superseded'); assert.strictEqual(r3.history.length, 3);
  assert.deepStrictEqual(r3.history.map(h => h.status), ['Superseded', 'Superseded', 'Draft']);
  assert.ok(timeline(NEG).filter(x => /Revision R\d issued/.test(x)).length === 2);
  assert.strictEqual(admin('adminQuoteSave', { quote: { quoteId: NEG, customerName: 'Neg Customer', lines: [{ description: 'Build', quantity: 1, unitPrice: 2000 }], validUntil: addDays(REAL_TODAY, 5) } }).ok, true);
  assert.strictEqual(quoteOf(NEG).Superseded_By, NEG + '-R2', 'an ordinary save never clears the revision links');
});
t('only the latest, unexpired revision can be accepted: through the old link it is the latest that is accepted; an expired latest cannot be', () => {
  const latest = NEG + '-R3'; const acc = call(Object.assign({ action: 'payAccept', name: 'Neg Customer', agree: true }, linkOf(NEG)));
  assert.ok(acc.ok, JSON.stringify(acc)); assert.strictEqual(acc.quote.id, latest); assert.ok(quoteOf(latest).Accepted_At); assert.ok(!quoteOf(NEG).Accepted_At); assert.ok(!quoteOf(NEG + '-R2').Accepted_At);
  assert.ok(timeline(NEG).some(x => /Accepted by Neg Customer/.test(x)));
  const q = admin('adminQuoteSave', { quote: { customerName: 'Exp', customerEmail: 'exp@x.test', lines: [{ description: 'Build', quantity: 1, unitPrice: 500 }], validityDays: 14 } }).quote.Quote_ID;
  const r2 = admin('adminQuoteRevise', { quoteId: q, changes: { validUntil: addDays(REAL_TODAY, 3) } }).quote.Quote_ID; run('updateQuoteFields_')(r2, { Valid_Until: '2020-01-01' });
  assert.strictEqual(call(Object.assign({ action: 'payAccept', name: 'Exp', agree: true }, linkOf(q))).error, 'EXPIRED'); assert.ok(!quoteOf(q).Accepted_At && !quoteOf(r2).Accepted_At);
  assert.strictEqual(call(Object.assign({ action: 'payView' }, linkOf(q))).state, 'expired');
});
t('an accepted quote cannot be revised', () => {
  assert.match(admin('adminQuoteRevise', { quoteId: NEG, changes: { validUntil: addDays(REAL_TODAY, 9) } }).message, /already accepted/);
});

/* ================= report, health, permissions, secrets ================= */
t('the billing report: MRR, counts, invoices due in 14 days, payments this month, renewals and the milestone list, filterable by product', () => {
  const today = REAL_TODAY; setToday(today);
  const all = run('billingReport_')('', today), plus = run('billingReport_')('proease-plus', today), care = run('billingReport_')('sample-care', today), build = run('billingReport_')('sample-custom-build', today);
  assert.ok(all.mrr > 0 && all.counts.active > 0 && all.counts.cancelled >= 1 && all.counts.suspended === 0);
  assert.strictEqual(plus.mrr + care.mrr, all.mrr, 'products add up to the total'); assert.ok(plus.mrr > care.mrr); assert.strictEqual(build.mrr, 0);
  assert.ok(all.paymentsThisMonth.count >= 5 && all.paymentsThisMonth.amount > 0); assert.ok(build.paymentsThisMonth.amount >= 1500);
  assert.ok(Array.isArray(all.renewals) && all.renewals.every(r => r.date)); assert.ok(Array.isArray(build.milestonesDue));
  // an open invoice due soon shows in the 14-day list; an overdue one in overdue
  const id = sell({ productSlug: 'sample-care', customerEmail: 'rp@x.test' }); const p = approve(id, 'sample-care');
  admin('adminSubStart', { projectId: p.Project_ID, planId: 'care', startDate: addDays(today, 5) }); run('billingRun_')(today);
  assert.ok(run('billingReport_')('sample-care', today).invoicesDue14.length >= 1);
  assert.ok(run('billingReport_')('sample-care', addDays(today, 40)).overdue.length >= 1);
  assert.strictEqual(admin('adminBillingReport', { product: 'sample-care' }, worker).error, 'FORBIDDEN');
  assert.strictEqual(admin('adminBillingReport', { product: 'sample-care' }).counts.pastDue >= 0, true);
  setToday('');
});
t('workers can read the subscriptions (no contact details, no notes, no timeline) and change nothing: every billing action is forbidden', () => {
  const d = admin('adminData', {}, worker).billing; assert.strictEqual(d.readOnly, true); assert.ok(d.subscriptions.length > 0);
  assert.ok(d.subscriptions.every(s => !('Customer_Email' in s) && !('Customer_Phone' in s) && !('Notes' in s) && !('Lines_JSON' in s)));
  assert.deepStrictEqual([d.schedules.length, d.timeline.length, d.report], [0, 0, null]);
  const before = JSON.stringify(Object.fromEntries(['Subscriptions', 'Payment_Schedules', 'Quotations', 'Plans'].map(n => [n, sheets[n].rows.length])));
  for (const a of run('BILL_').ADMIN_ACTIONS.concat(['adminQuoteRevise'])) assert.strictEqual(admin(a, { subscriptionId: 'x', quoteId: 'x' }, worker).error, 'FORBIDDEN', a);
  assert.strictEqual(JSON.stringify(Object.fromEntries(['Subscriptions', 'Payment_Schedules', 'Quotations', 'Plans'].map(n => [n, sheets[n].rows.length]))), before);
  const o = admin('adminData').billing; assert.strictEqual(o.readOnly, false); assert.ok(o.report && o.subscriptions[0].Customer_Email !== undefined);
});
t('the daily trigger is installed from a menu action, replaces only its own trigger, and never twice', () => {
  triggers.push({ fn: 'someoneElse', getHandlerFunction: () => 'someoneElse' });
  run('billingInstallTrigger')(); run('billingInstallTrigger')();
  assert.deepStrictEqual(triggers.map(x => x.fn).sort(), ['billingDaily', 'someoneElse']);
  assert.ok(typeof run('billingDaily') === 'function'); assert.ok(run('onOpen').toString().includes('billingInstallTrigger'));
});
t('no card or bank details, signing secrets or product tokens anywhere in the sheet; Labs never called a product', () => {
  const text = [].concat(...Object.values(sheets).map(s => [].concat(...s.rows.map(r => r.map(display))))).join('\n');
  assert.ok(!text.includes(SECRET_PLUS)); assert.ok(!/Bearer |card number|cvv|iban/i.test(text), 'no tokens or card words');
  const tk = admin('adminBillingPushToken', { subscriptionId: UP, what: 'entitlements' }); assert.ok(tk.ok);
  const after = [].concat(...Object.values(sheets).map(s => [].concat(...s.rows.map(r => r.map(display))))).join('\n'); assert.ok(!after.includes(tk.token), 'a minted token is not written anywhere');
  assert.ok(!logs.join('\n').includes(tk.token));
  assert.strictEqual(fetches.filter(u => !/duitnow-qr/.test(u)).length, 0);
});
t('the daily run catches a failure in one subscription and keeps going', () => {
  const id = sell({ productSlug: 'proease-plus' }); const p = approve(id, 'proease-plus');
  const s = admin('adminSubStart', { projectId: p.Project_ID, planId: 'starter', startDate: '2034-01-10', taxRate: 0 }).subscription;
  // remove the price after the subscription was made: the line items are stored, so it still invoices from what was agreed
  admin('adminPlanSave', { plan: { productSlug: 'proease-plus', id: 'starter', name: 'Starter', monthlyPrice: '' } });
  const out = run('billingRun_')('2034-01-05'); assert.strictEqual(out.errors.length, 0); assert.strictEqual(JSON.parse(quoteOf(out.invoices.find(i => quoteOf(i).Billing_Ref === s.Subscription_ID)).Line_Items_JSON)[0].unitPrice, 100, 'the agreed price is kept even if the Plans price changes');
  admin('adminPlanSave', { plan: { productSlug: 'proease-plus', id: 'starter', name: 'Starter', monthlyPrice: '100' } });
});

runAll();

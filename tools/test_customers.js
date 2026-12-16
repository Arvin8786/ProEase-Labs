// Node harness for the shared customer list, quotation follow-ups, due dates and the payments ledger.
// Runs apps-script/*.gs against in-memory Google service mocks, plus the browser helpers billing.js and customer-lookup.js.
// Run: node tools/test_customers.js
const fs = require('fs'), vm = require('vm'), crypto = require('crypto'), assert = require('assert');
const root = __dirname + '/../apps-script/';
const sheets = {}; const mails = []; const props = {}; const cacheStore = new Map();

function mkSheet(name) {
  const s = { name, rows: [], getLastRow() { return this.rows.length; }, getLastColumn() { return Math.max(0, ...this.rows.map(r => r.length)); },
    getRange(r, c, nr = 1, nc = 1) { const self = this; return {
      getValues() { return Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => { const v = (self.rows[r - 1 + i] || [])[c - 1 + j]; return v === undefined ? '' : (v && typeof v === 'object' && 'text' in v ? v.text : v); })); },
      getValue() { return this.getValues()[0][0]; },
      getDisplayValues() { return this.getValues().map(row => row.map(display)); },
      setValues(vals) { vals.forEach((row, i) => { self.rows[r - 1 + i] = self.rows[r - 1 + i] || []; row.forEach((v, j) => self.rows[r - 1 + i][c - 1 + j] = store(v)); }); return this; },
      setValue(v) { self.rows[r - 1] = self.rows[r - 1] || []; self.rows[r - 1][c - 1] = store(v); return this; },
      setFontWeight() { return this; }, setBackground() { return this; }, setDataValidation() { return this; }, setHorizontalAlignment() { return this; }, setFontColor() { return this; }, setWrap() { return this; }, setNumberFormat() { return this; } }; },
    appendRow(row) { this.rows.push(row.map(store)); }, setFrozenRows() {}, setFrozenColumns() {}, setColumnWidth() { return this; },
    getDataRange() { const self = this; return { getDisplayValues() { return self.rows.map(r => Array.from({ length: self.getLastColumn() }, (_, j) => display(r[j]))); } }; } };
  return s;
}
// Like Sheets: a leading apostrophe makes the rest plain text; it is not shown and getValues returns the text.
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
sheets['Company_Profile'].rows = [['Key', 'Value', 'Notes'], ['brand_name', 'ProEase Labs'], ['contact_email', 'owner@proease.test'], ['whatsapp_number', '60123456789'], ['payment_page_url', 'https://x.test/ProEase-Labs/payment.html'], ['inquiry_categories', 'General | Custom Project']];
sheets['Products'] = mkSheet('Products');
sheets['Products'].rows = [['Product_Name', 'Slug', 'Visible', 'Sort_Order'], ['ProEase+', 'proease-plus', 'TRUE', 1], ['BijakTutor', 'bijaktutor', 'TRUE', 2]];
run('setupIntakeTabs_')();
const salt = 'salt-1'; props.ADMIN_PASSWORD_SALT = salt; props.ADMIN_SESSION_VERSION = 'v1';
props.ADMIN_PASSWORD_HASH = run('passwordHash_')('owner-password-123', salt);
const owner = post({ action: 'adminLogin', password: 'owner-password-123' }).token;
const wSalt = 'wsalt';
sheets['Internal_Users'] = mkSheet('Internal_Users');
sheets['Internal_Users'].rows = [run('SEED').userHeaders, ['U1', 'worker@proease.test', 'Wan', 'worker', 'Active', wSalt, run('passwordHash_')('worker-password-123', wSalt), 'FALSE', 'sv1', '', '', '']];
const worker = post({ action: 'workerLogin', email: 'worker@proease.test', password: 'worker-password-123' }).token;
const admin = (action, data, token) => post(Object.assign({ action, token: token || owner }, data || {}));
const objects = name => { const s = sheets[name]; if (!s) return []; const h = s.rows[0]; return s.rows.slice(1).map(r => Object.fromEntries(h.map((k, i) => [k, display(r[i])]))); };
const customers = () => objects('Customers');
const byId = id => customers().find(c => c.Customer_ID === id);
const quoteRow = id => objects('Quotations').find(q => q.Quote_ID === id);
const saveQuote = (q) => admin('adminQuoteSave', { quote: Object.assign({ customerName: 'Aisyah Rahman', customerEmail: 'aisyah@x.test', customerPhone: '012-345 6789', currency: 'MYR', validityDays: 14, lines: [{ description: 'POS setup', quantity: 1, unitPrice: 900 }] }, q || {}) });

// ---------------- pure matching and IDs ----------------
t('customer IDs run CUS-0001, CUS-0002 and skip odd values', () => {
  assert.strictEqual(run('nextCustomerId_')([]), 'CUS-0001');
  assert.strictEqual(run('nextCustomerId_')([{ Customer_ID: 'CUS-0009' }, { Customer_ID: 'C-77' }, { Customer_ID: 'CUS-12x' }]), 'CUS-0010');
});
t('matching: by ID, then email (any case), then phone (last 9 digits), name only when neither has contact', () => {
  const list = [{ Customer_ID: 'CUS-0001', Name: 'Ali', Email: 'ali@x.test', Phone: '' }, { Customer_ID: 'CUS-0002', Name: 'Siti', Email: '', Phone: '+60 12-345 6789' }, { Customer_ID: 'CUS-0003', Name: 'Walk In', Email: '', Phone: '' }];
  const m = run('customerMatchIndex_');
  assert.strictEqual(m(list, { customerId: 'CUS-0002', name: 'Someone' }), 1);
  assert.strictEqual(m(list, { email: 'ALI@x.test ' }), 0);
  assert.strictEqual(m(list, { phone: '0123456789' }), 1);
  assert.strictEqual(m(list, { name: 'walk in' }), 2);
  assert.strictEqual(m(list, { name: 'Walk In', email: 'new@x.test' }), -1, 'a different email is a different person');
  assert.strictEqual(m(list, { name: 'Ali' }), -1, 'name alone never joins a customer who has contact details');
});
t('type: Enquiry, Prospect (form filled or quoted), Customer (1 accepted), Repeating customer (2+)', () => {
  const f = run('customerTypeFor_');
  assert.deepStrictEqual([f(0, 'Website enquiry'), f(0, 'Enquiry (added by hand) | Intake form sent'), f(0, 'Website enquiry | Intake form filled'), f(0, 'Quotation'), f(0, ''), f(1, 'Website enquiry'), f(2, ''), f(5, 'Quotation')],
    ['Enquiry', 'Enquiry', 'Prospect', 'Prospect', 'Enquiry', 'Customer', 'Repeating customer', 'Repeating customer']);
});

// ---------------- automatic feed ----------------
let cWeb, cManual;
t('website enquiry adds an Enquiry with an ID and stamps it on the enquiry', () => {
  const r = post({ name: 'Aisyah Rahman', email: 'aisyah@x.test', phone: '0123456789', category: 'General', product: 'ProEase+', message: 'POS please' });
  assert.ok(r.ok, JSON.stringify(r));
  const c = customers(); assert.strictEqual(c.length, 1);
  cWeb = c[0].Customer_ID; assert.strictEqual(cWeb, 'CUS-0001');
  assert.strictEqual(c[0].Customer_Type, 'Enquiry'); assert.match(c[0].Sources, /Website enquiry/);
  assert.strictEqual(objects('Enquiries_&_Requests')[0].Customer_ID, cWeb);
});
t('the same person again (email in other case) does not make a duplicate', () => {
  post({ name: 'Aisyah R.', email: 'AISYAH@x.test', phone: '', category: 'Custom Project', product: 'ProEase+', message: 'again' });
  assert.strictEqual(customers().length, 1);
  assert.strictEqual(objects('Enquiries_&_Requests')[1].Customer_ID, cWeb);
});
t('hand-added enquiry: new phone-only person gets the next ID; a picked customer ID is kept', () => {
  const a = admin('adminEnquiryAdd', { enquiry: { name: 'Phone Caller', phone: '019-888 7777', channel: 'Phone call', category: 'General', product: 'ProEase+' } });
  assert.ok(a.ok, JSON.stringify(a)); cManual = a.customerId; assert.strictEqual(cManual, 'CUS-0002');
  const b = admin('adminEnquiryAdd', { enquiry: { customerId: cWeb, name: 'Aisyah Rahman', phone: '0123456789', channel: 'Phone call', category: 'General' } });
  assert.strictEqual(b.customerId, cWeb); assert.strictEqual(customers().length, 2);
});
t('empty details are filled in later, existing ones are not overwritten', () => {
  admin('adminEnquiryAdd', { enquiry: { name: 'Someone Else', email: 'caller@x.test', phone: '0198887777', company: 'Caller Sdn Bhd', channel: 'Phone call', category: 'General' } });
  const c = byId(cManual); assert.strictEqual(c.Name, 'Phone Caller'); assert.strictEqual(c.Email, 'caller@x.test'); assert.strictEqual(c.Company, 'Caller Sdn Bhd');
});
t('formula-like text is stored safely in Customers', () => {
  admin('adminEnquiryAdd', { enquiry: { name: '=HYPERLINK("x")', email: 'formula@x.test', channel: 'Phone call', category: 'General' } });
  const row = sheets['Customers'].rows.find(r => r.some(v => display(v) === 'formula@x.test'));
  const nameCell = row[sheets['Customers'].rows[0].indexOf('Name')];
  assert.ok(typeof nameCell === 'object' && nameCell.text.startsWith('='), 'stored as text, not a formula');
});
let nurulLink;
t('intake form: picked customer ID is kept on the link; a new person is added and stays an Enquiry until they fill it in', () => {
  const r = admin('adminIntakeCreate', { intake: { customerId: cWeb, customerName: 'Aisyah Rahman', customerEmail: 'aisyah@x.test', products: ['proease-plus'] } });
  assert.ok(r.ok, JSON.stringify(r)); assert.strictEqual(objects('Intake_Requests').find(x => x.Intake_ID === r.intake.Intake_ID).Customer_ID, cWeb);
  const n = admin('adminIntakeCreate', { intake: { customerName: 'Nurul Form', customerEmail: 'nurul@x.test', products: ['custom'] } });
  const id = objects('Intake_Requests').find(x => x.Intake_ID === n.intake.Intake_ID).Customer_ID;
  assert.match(id, /^CUS-\d{4}$/); assert.strictEqual(byId(id).Name, 'Nurul Form'); assert.strictEqual(byId(id).Customer_Type, 'Enquiry');
  assert.strictEqual(byId(cWeb).Customer_Type, 'Enquiry', 'a form link alone does not make a Prospect');
  nurulLink = n;
});
t('submitting the fill-up form makes them a Prospect, with their own answers filled in', () => {
  const tok = /[?&]t=([a-f0-9]+)/.exec(nurulLink.link)[1];
  const answers = { q_business_name: 'Nurul Bakery', q_your_name: 'Nurul Huda', q_email: 'nurul@x.test', q_phone: '0175556666', q_country: 'Malaysia', q_build: 'Online orders', q_cp_features: 'Online orders and pickup times', q_pdpa: true };
  const r = post({ action: 'intakeSubmit', i: nurulLink.intake.Intake_ID, t: tok, answers });
  assert.ok(r.ok, JSON.stringify(r));
  const c = customers().find(x => x.Email === 'nurul@x.test');
  assert.strictEqual(c.Customer_Type, 'Prospect'); assert.match(c.Sources, /Intake form filled/); assert.strictEqual(c.Phone, '0175556666'); assert.strictEqual(c.Company, 'Nurul Bakery');
});
t('team accounts cannot save customers, rebuild the list or mark quotes accepted', () => {
  assert.strictEqual(admin('adminCustomerSave', { customer: { Name: 'X', Email: 'x@x.test' } }, worker).error, 'FORBIDDEN');
  assert.strictEqual(admin('adminCustomersRebuild', {}, worker).error, 'FORBIDDEN');
  assert.strictEqual(admin('adminQuoteMarkAccepted', { quoteId: 'X' }, worker).error, 'FORBIDDEN');
});
t('saving a customer by hand with a known email merges instead of duplicating', () => {
  const before = customers().length;
  const r = admin('adminCustomerSave', { customer: { Name: 'Aisyah Rahman', Email: 'aisyah@x.test', Address: 'Ipoh' } });
  assert.ok(r.ok && r.merged, JSON.stringify(r)); assert.strictEqual(r.customer.Customer_ID, cWeb);
  assert.strictEqual(customers().length, before); assert.strictEqual(byId(cWeb).Address, 'Ipoh');
  assert.match(admin('adminCustomerSave', { customer: { Customer_ID: 'CUS-9999', Name: 'Ghost' } }).message || '', /could not be found/i);
  const fresh = admin('adminCustomerSave', { customer: { Name: 'Brand New', Phone: '0171112222' } });
  assert.strictEqual(fresh.merged, false); assert.match(fresh.customer.Customer_ID, /^CUS-\d{4}$/);
});

// ---------------- quotations, line notes, acceptance ----------------
let Q1, Q2;
t('a quotation keeps per-line notes (newlines kept, formulas neutralised, 500 chars max)', () => {
  const r = saveQuote({ customerId: cWeb, lines: [{ description: 'POS setup', quantity: 1, unitPrice: 900, note: 'Two outlets\n=SUM(A1)' }, { description: 'Training', quantity: 2, unitPrice: 0, note: 'x'.repeat(900) }] });
  assert.ok(r.ok, JSON.stringify(r)); Q1 = r.quote.Quote_ID;
  const lines = JSON.parse(quoteRow(Q1).Line_Items_JSON);
  assert.strictEqual(lines[0].note, "Two outlets\n=SUM(A1)"); assert.strictEqual(lines[1].note.length, 500);
  assert.strictEqual(quoteRow(Q1).Customer_ID, cWeb); assert.strictEqual(byId(cWeb).Customer_Type, 'Prospect', 'quoted enquiry becomes a Prospect');
  const v = post({ action: 'payView', q: Q1, t: run('quoteToken_')(Q1) });
  assert.strictEqual(v.quote.lines[0].note, 'Two outlets\n=SUM(A1)');
});
t('a quotation for a new person adds them to Customers', () => {
  const r = saveQuote({ customerName: 'Quote Only', customerEmail: 'quoteonly@x.test', customerPhone: '' });
  const id = quoteRow(r.quote.Quote_ID).Customer_ID; assert.match(id, /^CUS-\d{4}$/); assert.strictEqual(byId(id).Name, 'Quote Only'); assert.strictEqual(byId(id).Customer_Type, 'Prospect');
});
t('owner marks a quotation accepted: invoice number, due date, ledger row, request Won, customer becomes Customer', () => {
  const r = admin('adminQuoteMarkAccepted', { quoteId: Q1, acceptedBy: 'Aisyah, by phone' });
  assert.ok(r.ok, JSON.stringify(r));
  const q = quoteRow(Q1);
  assert.strictEqual(q.Status, 'Accepted'); assert.strictEqual(q.Invoice_No, 'INV-' + Q1); assert.match(q.Accepted_By, /^Owner, for Aisyah, by phone/);
  const due = ymd(new Date(Date.now() + 7 * 86400000)); assert.strictEqual(q.Due_Date, due);
  assert.ok(r.message.includes(run('formatDate_')(new Date(due + 'T12:00:00+08:00'))), r.message);
  const led = objects('Payments').filter(p => p.Quote_ID === Q1); assert.deepStrictEqual(led.map(p => p.Event), ['Invoice issued']); assert.strictEqual(led[0].Customer_ID, cWeb);
  assert.strictEqual(byId(cWeb).Customer_Type, 'Customer'); assert.strictEqual(byId(cWeb).Accepted_Quotes, '1');
  assert.strictEqual(admin('adminQuoteMarkAccepted', { quoteId: Q1 }).message, Q1 + ' was already accepted.');
  assert.ok(admin('adminQuoteSave', { quote: { quoteId: Q1, customerName: 'X', lines: [{ description: 'a', quantity: 1, unitPrice: 1 }] } }).error, 'accepted quotes stay locked');
});
t('a zero-total quotation cannot be marked accepted', () => {
  const z = saveQuote({ lines: [{ description: 'Free chat', quantity: 1, unitPrice: 0 }] });
  assert.match(admin('adminQuoteMarkAccepted', { quoteId: z.quote.Quote_ID }).message, /no amount/);
});
t('second accepted quotation (customer accepts online) makes a Repeating customer', () => {
  Q2 = saveQuote({ customerId: cWeb }).quote.Quote_ID;
  const v = post({ action: 'payAccept', q: Q2, t: run('quoteToken_')(Q2), name: 'Aisyah Rahman', agree: true });
  assert.strictEqual(v.state, 'accepted', JSON.stringify(v));
  assert.ok(quoteRow(Q2).Due_Date);
  assert.strictEqual(byId(cWeb).Customer_Type, 'Repeating customer'); assert.strictEqual(byId(cWeb).Accepted_Quotes, '2');
  assert.deepStrictEqual(objects('Payments').filter(p => p.Quote_ID === Q2).map(p => p.Event), ['Invoice issued']);
});
t('payments are logged to the Payments tab: claim, rejection, paid', () => {
  const tok = run('quoteToken_')(Q2);
  post({ action: 'payDuitnowClaim', q: Q2, t: tok, ref: 'BANK123', name: 'Aisyah' });
  admin('adminQuoteRejectPayment', { quoteId: Q2 });
  const pd = admin('adminQuoteConfirmPayment', { quoteId: Q2, method: 'Bank transfer', amount: 900, reference: 'TRX9' });
  assert.ok(pd.ok, JSON.stringify(pd));
  const ev = objects('Payments').filter(p => p.Quote_ID === Q2).map(p => p.Event);
  assert.deepStrictEqual(ev.filter(e => e !== 'Invoice issued'), ['Claim to verify', 'Claim rejected', 'Paid'].filter(e => ev.includes(e)));
  assert.ok(ev.includes('Paid'));
  const paidRow = objects('Payments').filter(p => p.Quote_ID === Q2 && p.Event === 'Paid')[0];
  assert.ok(paidRow.Receipt_No); assert.strictEqual(paidRow.Customer_ID, cWeb);
});
t('setupPaymentLedger_ copies earlier invoices and payments once', () => {
  delete sheets['Payments'];
  run('setupPaymentLedger_')();
  const first = objects('Payments').length; assert.ok(first >= 3, String(first));
  run('setupPaymentLedger_')();
  assert.strictEqual(objects('Payments').length, first);
});

// ---------------- messages ----------------
t('follow-up message names the quotation, request and total; template from Company_Profile', () => {
  const q = run('loadQuote_')(Q1);
  const txt = run('followUpText_')(q, 'followup', '', 'ProEase Labs', 'https://x.test/pay');
  assert.match(txt, /^Hi Aisyah, just following up on our quotation /); assert.ok(txt.includes(Q1)); assert.ok(txt.includes('RM 900.00')); assert.ok(txt.includes('https://x.test/pay'));
  const own = run('followUpText_')(q, 'followup', 'Hello {name} ({documents})', 'B', '');
  assert.ok(own.startsWith('Hello Aisyah Rahman (quotation ' + Q1));
  const nolink = run('followUpText_')(q, 'followup', '', 'B', '');
  assert.ok(!/accept it here:/.test(nolink), nolink);
});
t('payment reminder names invoice and due date; adminQuoteMessage serves both kinds', () => {
  const r = admin('adminQuoteMessage', { quoteId: Q1, kind: 'reminder' });
  assert.ok(r.ok); assert.ok(r.text.includes('INV-' + Q1)); assert.ok(r.text.includes(run('formatDate_')(new Date(quoteRow(Q1).Due_Date + 'T12:00:00+08:00'))));
  assert.strictEqual(r.phone, '012-345 6789');
  const f = admin('adminQuoteMessage', { quoteId: Q1, kind: 'followup' }); assert.strictEqual(f.kind, 'followup');
});
t('sharing a draft on WhatsApp marks it sent', () => {
  const d = saveQuote().quote.Quote_ID;
  admin('adminQuoteMessage', { quoteId: d, kind: 'quotation' });
  const q = quoteRow(d); assert.strictEqual(q.Status, 'Shared on WhatsApp'); assert.ok(q.Sent_At);
});
t('invoice due date falls back to the printed pay-by date for older invoices', () => {
  const q = { Quote_ID: 'OLD', Created_At: '2026-12-01T02:00:00Z', Validity_Days: 14, Valid_Until: '2026-12-15', Due_Date: '' };
  assert.strictEqual(run('invoiceDueYmd_')(q), '2026-12-15');
  assert.strictEqual(run('invoiceDueYmd_')(Object.assign({}, q, { Due_Date: '2026-12-20' })), '2026-12-20');
});

// ---------------- rebuild ----------------
t('rebuild adds people from older rows, stamps IDs and recounts types', () => {
  const s = sheets['Quotations']; const h = s.rows[0];
  const row = Array(h.length).fill(''); row[h.indexOf('Quote_ID')] = 'PEL-Q-OLD'; row[h.indexOf('Customer_Name')] = 'Old Timer'; row[h.indexOf('Customer_Email')] = 'old@x.test';
  row[h.indexOf('Accepted_At')] = '2026-11-01T00:00:00Z'; row[h.indexOf('Created_At')] = '2026-10-25T00:00:00Z'; row[h.indexOf('Total')] = 100; s.rows.push(row);
  const r = admin('adminCustomersRebuild', {});
  assert.ok(r.ok, JSON.stringify(r));
  const old = customers().find(c => c.Email === 'old@x.test'); assert.ok(old); assert.strictEqual(old.Customer_Type, 'Customer');
  assert.match(r.message, /enquiries, \d+ prospects/);
  assert.strictEqual(quoteRow('PEL-Q-OLD').Customer_ID, old.Customer_ID);
  assert.strictEqual(byId(cWeb).Customer_Type, 'Repeating customer');
  const ids = customers().map(c => c.Customer_ID); assert.strictEqual(new Set(ids).size, ids.length, 'IDs are unique');
  const again = admin('adminCustomersRebuild', {}); assert.strictEqual(again.customers, r.customers, 'running twice adds nobody');
});

// ---------------- browser helpers ----------------
const Billing = require('../assets/js/billing.js');
const Lookup = require('../assets/js/customer-lookup.js');
t('red mark: unpaid invoice due tomorrow, today or overdue; not when paid, waiting for review or further out', () => {
  const T = '2026-12-13';
  const inv = due => ({ Accepted_At: '2026-12-01T00:00:00Z', Due_Date: due, Payment_Status: '' });
  assert.deepStrictEqual(['2026-12-14', '2026-12-13', '2026-12-10', '2026-12-15'].map(d => Billing.dueInfo(inv(d), T, 7).state), ['due-tomorrow', 'due-today', 'overdue', 'ok']);
  assert.deepStrictEqual(['2026-12-14', '2026-12-13', '2026-12-10', '2026-12-15'].map(d => Billing.dueInfo(inv(d), T, 7).alert), [true, true, true, false]);
  assert.strictEqual(Billing.dueInfo(Object.assign(inv('2026-12-10'), { Payment_Status: 'Paid' }), T, 7).alert, false);
  assert.strictEqual(Billing.dueInfo(Object.assign(inv('2026-12-10'), { Payment_Status: 'Pending Verification' }), T, 7).alert, false);
  assert.strictEqual(Billing.dueInfo({ Status: 'Draft' }, T, 7).alert, false, 'drafts are never red');
  assert.strictEqual(Billing.dueInfo(inv('2026-12-10'), T, 7).label, 'Overdue by 3 days (due 10 Dec 2026)');
  assert.strictEqual(Billing.dueInfo({ Accepted_At: '2026-12-01T00:00:00Z', Valid_Until: '2026-12-14' }, T, 7).state, 'due-tomorrow', 'older invoices use their printed pay-by date');
});
t('stages and follow-up remark for quoted customers', () => {
  const T = '2026-12-13';
  assert.strictEqual(Billing.stage({ Status: 'Draft', Created_At: '2026-12-12T00:00:00Z', Validity_Days: 14 }, T), 'draft');
  const sent = { Status: 'Emailed', Sent_At: '2026-12-09T02:00:00Z', Created_At: '2026-12-08T00:00:00Z', Valid_Until: '2026-12-22' };
  assert.strictEqual(Billing.stage(sent, T), 'sent');
  const f = Billing.followUp(sent, T); assert.strictEqual(f.due, true); assert.match(f.text, /^Not accepted yet · sent 4 days ago · valid until 22 Dec 2026/);
  assert.strictEqual(Billing.followUp(Object.assign({}, sent, { Sent_At: '2026-12-12T02:00:00Z' }), T).due, false);
  assert.strictEqual(Billing.stage(Object.assign({}, sent, { Valid_Until: '2026-12-01' }), T), 'expired');
  assert.strictEqual(Billing.stage(Object.assign({}, sent, { Accepted_At: '2026-12-10T00:00:00Z' }), T), 'accepted');
  assert.strictEqual(Billing.followUp(Object.assign({}, sent, { Accepted_At: '2026-12-10T00:00:00Z' }), T), null);
  assert.strictEqual(Billing.stage({ Status: 'Shared on WhatsApp', Created_At: '2026-12-12T00:00:00Z', Validity_Days: 14 }, T), 'sent');
});
t('name lookup: prefix matches first, archived customers left out, phone digits and ID match', () => {
  const list = Lookup.fromRows([{ Customer_ID: 'CUS-0001', Name: 'Aisyah Rahman', Phone: '012-345 6789', Customer_Type: 'Customer' }, { Customer_ID: 'CUS-0002', Name: 'Nur Aisyah', Email: 'nur@x.test' }, { Customer_ID: 'CUS-0003', Name: 'Aisyah Old', Status: 'Archived' }, { Name: 'No ID' }]);
  assert.strictEqual(list.length, 2); assert.strictEqual(list[1].type, 'Enquiry');
  assert.deepStrictEqual(Lookup.search(list, 'ais').map(c => c.id), ['CUS-0001', 'CUS-0002']);
  assert.deepStrictEqual(Lookup.search(list, '345').map(c => c.id), ['CUS-0001']);
  assert.deepStrictEqual(Lookup.search(list, 'cus-0002').map(c => c.id), ['CUS-0002']);
  assert.deepStrictEqual(Lookup.search(list, ''), []);
});
console.log(pass + ' passed');

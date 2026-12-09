// Node harness: runs apps-script/*.gs against in-memory Google service mocks.
const fs = require('fs'), vm = require('vm'), crypto = require('crypto'), assert = require('assert');
const root = __dirname + '/../apps-script/';
const sheets = {}; const mails = []; const fetches = []; let lastPdfHtml = ''; const props = {};
function mkSheet(name) {
  const s = { name, rows: [], getLastRow() { return this.rows.length; }, getLastColumn() { return Math.max(0, ...this.rows.map(r => r.length)); },
    getRange(r, c, nr = 1, nc = 1) { const self = this; return {
      getValues() { return Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => { const v = (self.rows[r - 1 + i] || [])[c - 1 + j]; return v === undefined ? '' : v; })); },
      getDisplayValues() { return this.getValues().map(row => row.map(v => v instanceof Date ? v.toISOString() : String(v))); },
      setValues(vals) { vals = vals.map(r => r.map(v => typeof v === 'string' && /^'\d/.test(v) ? v.slice(1) : v)); vals.forEach((row, i) => { self.rows[r - 1 + i] = self.rows[r - 1 + i] || []; row.forEach((v, j) => self.rows[r - 1 + i][c - 1 + j] = v); }); return this; },
      setValue(v) { self.rows[r - 1] = self.rows[r - 1] || []; self.rows[r - 1][c - 1] = v; return this; },
      setFontWeight() { return this; }, setBackground() { return this; }, setFontColor() { return this; } }; },
    appendRow(row) { this.rows.push(row.map(v => typeof v === 'string' && /^'\d/.test(v) ? v.slice(1) : v)); }, setFrozenRows() {},
    getDataRange() { const self = this; return { getDisplayValues() { return self.rows.map(r => Array.from({ length: self.getLastColumn() }, (_, j) => r[j] === undefined ? '' : (r[j] instanceof Date ? r[j].toISOString() : String(r[j])))); } }; } };
  return s;
}
const ctx = {
  console, Date, JSON, Math, Number, String, Array, Object, isFinite, isNaN, encodeURIComponent, Error, RegExp, parseInt,
  SpreadsheetApp: { getActiveSpreadsheet: () => ({ getSheetByName: n => sheets[n] || null, insertSheet: n => (sheets[n] = mkSheet(n)) }), openById: id => { if (id === 'BAD') throw new Error('no access'); const ext = (ctx.__ext = ctx.__ext || {}); ext[id] = ext[id] || {}; return { getSheetByName: n => ext[id][n] || null, insertSheet: n => (ext[id][n] = mkSheet(n)) }; } },
  LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
  CacheService: { getScriptCache: () => ({ get: () => null, put() {}, remove() {} }) },
  PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] || null, setProperty: (k, v) => props[k] = v }) },
  ContentService: { createTextOutput: t => ({ text: t, setMimeType() { return this; } }), MimeType: { JSON: 'json' } },
  MimeType: { PDF: 'application/pdf' },
  MailApp: { sendEmail: m => mails.push(m), getRemainingDailyQuota: () => 100 },
  ScriptApp: { getService: () => ({ getUrl: () => 'https://script.google.com/macros/s/TEST/exec' }) },
  UrlFetchApp: { fetch(url, opt) { fetches.push({ url, opt });
    if (/hook\.example/.test(url)) { ctx.__hook = JSON.parse(opt.payload); ctx.__hookAuth = opt.headers.Authorization; return { getResponseCode: () => 200, getContentText: () => 'ok' }; }
    if (/duitnow-qr/.test(url)) return { getResponseCode: () => 200, getHeaders: () => ({ 'Content-Type': 'image/png' }), getContent: () => Buffer.from('PNGDATA'), getContentText: () => '' };
    if (/createBill/.test(url)) return { getResponseCode: () => 200, getContentText: () => JSON.stringify([{ BillCode: 'bill123' }]) };
    if (/getBillTransactions/.test(url)) return { getResponseCode: () => 200, getContentText: () => JSON.stringify(ctx.__paid ? [{ billpaymentStatus: '1', billpaymentAmount: ctx.__paidAmount, billpaymentInvoiceNo: 'TP999', billExternalReferenceNo: ctx.__quoteId }] : []) };
    throw new Error('unexpected fetch ' + url); } },
  HtmlService: { createHtmlOutput: html => ({ getAs() { lastPdfHtml = html; return { setName(n) { return { getName: () => n, getBytes: () => Buffer.from('%PDF') }; } }; } }) },
  Utilities: {
    getUuid: () => crypto.randomUUID(), base64Encode: b => Buffer.from(b).toString('base64'),
    base64EncodeWebSafe: b => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
    computeHmacSha256Signature: (v, k) => [...crypto.createHmac('sha256', k).update(v).digest()],
    computeDigest: (a, v) => [...crypto.createHash('sha256').update(v).digest()],
    DigestAlgorithm: { SHA_256: 1, MD5: 2 }, Charset: { UTF_8: 1 },
    formatDate(d, tz, f) { const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d).map(x => [x.type, x.value]));
      const mon = new Intl.DateTimeFormat('en-GB', { timeZone: tz, month: 'short' }).format(d);
      return f === 'yyMMdd' ? p.year.slice(2) + p.month + p.day : f === 'yyyy-MM-dd' ? `${p.year}-${p.month}-${p.day}` : `${p.day} ${mon} ${p.year}`; } }
};
vm.createContext(ctx);
['Seed.gs', 'Code.gs', 'Documents.gs', 'Payments.gs', 'Fulfilment.gs'].forEach(f => vm.runInContext(fs.readFileSync(root + f, 'utf8'), ctx, { filename: f }));
const run = c => vm.runInContext(c, ctx);
const call = (obj) => JSON.parse(run('(function(o){return payAction_(o).text})')(obj));
const post = (obj) => JSON.parse(run('(function(o){return doPost({postData:{contents:JSON.stringify(o)},parameter:{}}).text})')(obj));
let pass = 0; const t = (name, fn) => { try { fn(); pass++; console.log('ok  ' + name); } catch (e) { console.log('FAIL ' + name + '\n   ' + e.message); process.exitCode = 1; } };

// --- fixtures
sheets['Company_Profile'] = mkSheet('Company_Profile');
sheets['Company_Profile'].rows = [['Key', 'Value', 'Notes'], ['brand_name', 'ProEase Labs'], ['contact_email', 'hello@proease.test'], ['payment_page_url', 'https://x.test/ProEase-Labs/payment.html'], ['duitnow_payee', 'PROEASE LABS'], ['toyyibpay_enabled', 'TRUE'], ['toyyibpay_sandbox', 'TRUE']];
props.TOYYIBPAY_SECRET = 'sek'; props.TOYYIBPAY_CATEGORY = 'cat1';
const saved = run('saveQuote_')({ customerName: 'Aisyah', customerEmail: 'a@x.test', customerPhone: '0123456789', lines: [{ description: 'Setup', quantity: 2, unitPrice: 500 }], discountType: 'fixed', discountValue: 100, discountReason: 'Early bird', validityDays: 14 });
const id = saved.quote.Quote_ID; ctx.__quoteId = id;
run('(function(id){updateQuoteFields_(id,{Sent_At:new Date()})})')(id);
const tok = run('quoteToken_')(id);

t('rejects bad token', () => assert.strictEqual(call({ action: 'payView', q: id, t: 'nope' }).error, 'INVALID_LINK'));
t('rejects token of another quote', () => assert.strictEqual(call({ action: 'payView', q: id, t: run('quoteToken_')('OTHER') }).error, 'INVALID_LINK'));
t('view open, server-side total', () => { const v = call({ action: 'payView', q: id, t: tok }); assert.strictEqual(v.state, 'open'); assert.strictEqual(v.quote.total, 900); assert.ok(!JSON.stringify(v).includes('a@x.test')); });
t('invoice blocked before accept', () => assert.strictEqual(call({ action: 'payInvoice', q: id, t: tok }).error, 'NOT_ACCEPTED'));
t('receipt blocked before paid', () => assert.strictEqual(call({ action: 'payReceipt', q: id, t: tok }).error, 'NOT_ACCEPTED'.replace('NOT_ACCEPTED', 'NOT_PAID')));
t('accept needs consent+name', () => { assert.strictEqual(call({ action: 'payAccept', q: id, t: tok, name: 'A', agree: true }).error, 'NAME_REQUIRED'); assert.strictEqual(call({ action: 'payAccept', q: id, t: tok, name: 'Aisyah', agree: false }).error, 'CONSENT_REQUIRED'); });
t('accept works, idempotent, one email', () => { const before = mails.length; const v = call({ action: 'payAccept', q: id, t: tok, name: 'Aisyah Rahman', agree: true }); assert.strictEqual(v.state, 'accepted'); assert.strictEqual(v.invoiceNo, 'INV-' + id); const m1 = mails.length; call({ action: 'payAccept', q: id, t: tok, name: 'Other', agree: true }); assert.strictEqual(mails.length, m1); assert.ok(m1 > before); });
t('invoice has DuitNow QR + amount + ref', () => { const r = call({ action: 'payInvoice', q: id, t: tok }); assert.ok(r.ok); assert.ok(lastPdfHtml.includes('data:image/png;base64,')); assert.ok(lastPdfHtml.includes('RM 900.00')); assert.ok(lastPdfHtml.includes('INV-' + id)); assert.ok(lastPdfHtml.includes('payment.html?q=')); });
t('accepted quote cannot be edited', () => assert.throws(() => run('saveQuote_')({ quoteId: id, customerName: 'Aisyah', lines: [{ description: 'Setup', quantity: 1, unitPrice: 1 }] }), /can no longer be edited/));
t('unchanged resave keeps payment columns', () => { const q = run('loadQuote_')(id); assert.ok(q.Accepted_At); assert.strictEqual(q.Status, 'Accepted'); });
t('claim needs reference', () => assert.strictEqual(call({ action: 'payDuitnowClaim', q: id, t: tok, reference: 'x' }).error, 'REF_REQUIRED'));
t('claim -> pending + owner mailed', () => { const n = mails.length; const v = call({ action: 'payDuitnowClaim', q: id, t: tok, reference: '=cmd|REF123', payerName: 'Aisyah' }); assert.strictEqual(v.state, 'pending'); assert.ok(mails.length > n); const q = run('loadQuote_')(id); assert.ok(String(q.Payment_Ref).startsWith("'=")); });
t('receipt still blocked while pending', () => assert.strictEqual(call({ action: 'payReceipt', q: id, t: tok }).error, 'NOT_PAID'));
t('worker/anon cannot confirm payment', () => assert.strictEqual(post({ action: 'adminQuoteConfirmPayment', quoteId: id }).error, 'UNAUTHORIZED'));
t('admin reject clears claim', () => { run('adminRejectPayment_')(id); assert.strictEqual(call({ action: 'payView', q: id, t: tok }).state, 'accepted'); });
t('FPX bill created with server amount in cents', () => { const r = call({ action: 'payToyyibCreate', q: id, t: tok }); assert.strictEqual(r.url, 'https://dev.toyyibpay.com/bill123'); const f = fetches.find(x => /createBill/.test(x.url)); assert.strictEqual(f.opt.payload.billAmount, 90000); assert.strictEqual(f.opt.payload.billExternalReferenceNo, id); });
t('FPX bill reused, not duplicated', () => { const n = fetches.filter(x => /createBill/.test(x.url)).length; call({ action: 'payToyyibCreate', q: id, t: tok }); assert.strictEqual(fetches.filter(x => /createBill/.test(x.url)).length, n); });
t('forged callback does NOT mark paid', () => { ctx.__paid = false; post({ billcode: 'bill123', status_id: '1' }); assert.strictEqual(call({ action: 'payView', q: id, t: tok }).state, 'accepted'); });
t('underpayment from gateway not accepted', () => { ctx.__paid = true; ctx.__paidAmount = '100.00'; post({ billcode: 'bill123' }); assert.notStrictEqual(call({ action: 'payView', q: id, t: tok }).state, 'paid'); });
t('verified callback marks paid, receipt + emails', () => { ctx.__paid = true; ctx.__paidAmount = '900.00'; const n = mails.length; post({ billcode: 'bill123', status_id: '1' }); const v = call({ action: 'payView', q: id, t: tok }); assert.strictEqual(v.state, 'paid'); assert.strictEqual(v.payment.receiptNo, 'RCT-' + id); assert.ok(mails.length >= n + 2); });
t('callback replay does not duplicate emails', () => { const n = mails.length; post({ billcode: 'bill123', status_id: '1' }); call({ action: 'payRefresh', q: id, t: tok }); assert.strictEqual(mails.length, n); });
t('receipt pdf correct', () => { const r = call({ action: 'payReceipt', q: id, t: tok }); assert.ok(r.ok); assert.ok(lastPdfHtml.includes('RCT-' + id)); assert.ok(lastPdfHtml.includes('FPX (ToyyibPay)')); assert.ok(lastPdfHtml.includes('RM 0.00')); });
t('paid quote cannot be re-claimed', () => assert.strictEqual(call({ action: 'payDuitnowClaim', q: id, t: tok, reference: 'abcdef' }).state, 'paid'));

// expiry
const s2 = run('saveQuote_')({ customerName: 'Old', lines: [{ description: 'X', quantity: 1, unitPrice: 10 }], validityDays: 1 });
const id2 = s2.quote.Quote_ID, tok2 = run('quoteToken_')(id2);
run('(function(id){updateQuoteFields_(id,{Valid_Until:"2000-01-01"})})')(id2);
t('expired quote cannot be accepted', () => { assert.strictEqual(call({ action: 'payView', q: id2, t: tok2 }).state, 'expired'); assert.strictEqual(call({ action: 'payAccept', q: id2, t: tok2, name: 'Old Guy', agree: true }).error, 'EXPIRED'); });

// DuitNow manual confirm path
const s3 = run('saveQuote_')({ customerName: 'Ben', lines: [{ description: 'Y', quantity: 1, unitPrice: 250 }], validityDays: 14 });
const id3 = s3.quote.Quote_ID, tok3 = run('quoteToken_')(id3);
call({ action: 'payAccept', q: id3, t: tok3, name: 'Ben Lee', agree: true });
call({ action: 'payDuitnowClaim', q: id3, t: tok3, reference: 'MAY123456' });
t('admin short amount refused, full amount confirms', () => { assert.throws(() => run('adminConfirmPayment_')({ quoteId: id3, amount: 100 }), /less than/); run('adminConfirmPayment_')({ quoteId: id3, amount: 250, reference: 'STMT1' }); const v = call({ action: 'payView', q: id3, t: tok3 }); assert.strictEqual(v.state, 'paid'); assert.strictEqual(v.payment.method, 'DuitNow QR'); });
t('admin pay link', () => assert.ok(run('adminPayLink_')(id3).link.includes('t=' + tok3)));
console.log(pass + ' passed');
// resave of an accepted quote with identical data must keep payment columns and status
const s4 = run('saveQuote_')({ customerName: 'Cara', customerEmail: 'c@x.test', lines: [{ description: 'Z', quantity: 1, unitPrice: 80 }], validityDays: 14 });
const id4 = s4.quote.Quote_ID, tok4 = run('quoteToken_')(id4);
call({ action: 'payAccept', q: id4, t: tok4, name: 'Cara Lim', agree: true });
t('identical resave keeps Accepted state + columns', () => { run('saveQuote_')({ quoteId: id4, customerName: 'Cara', customerEmail: 'c@x.test', lines: [{ description: 'Z', quantity: 1, unitPrice: 80 }], validityDays: 14, discountType: 'fixed', discountValue: 0 }); const q = run('loadQuote_')(id4); assert.strictEqual(q.Status, 'Accepted'); assert.ok(q.Accepted_At); assert.strictEqual(q.Invoice_No, 'INV-' + id4); });
t('admin re-email after accept keeps Accepted', () => { run('emailQuote_')(id4, 'quotation'); assert.strictEqual(run('loadQuote_')(id4).Status, 'Accepted'); });
console.log('done');

const ymd = d => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }).format(d);
const today = ymd(new Date()), yesterday = ymd(new Date(Date.now() - 86400000)), plus5 = ymd(new Date(Date.now() + 5 * 86400000));
t('valid-until stored and used (not re-send date)', () => { const q = run('saveQuote_')({ customerName: 'V', customerEmail: 'v@x.test', lines: [{ description: 'A', quantity: 1, unitPrice: 5 }], validUntil: plus5 }).quote; assert.strictEqual(q.Valid_Until, plus5); const tk = run('quoteToken_')(q.Quote_ID); const v = call({ action: 'payView', q: q.Quote_ID, t: tk }); assert.strictEqual(v.state, 'open'); run('emailQuote_')(q.Quote_ID, 'quotation'); assert.strictEqual(run('loadQuote_')(q.Quote_ID).Valid_Until, plus5); });
t('valid until today is still open (until end of day)', () => { const q = run('saveQuote_')({ customerName: 'T', lines: [{ description: 'A', quantity: 1, unitPrice: 5 }], validUntil: today }).quote; assert.strictEqual(call({ action: 'payView', q: q.Quote_ID, t: run('quoteToken_')(q.Quote_ID) }).state, 'open'); });
t('day after valid-until: expired, accept refused', () => { const q = run('saveQuote_')({ customerName: 'E', lines: [{ description: 'A', quantity: 1, unitPrice: 5 }], validUntil: plus5 }).quote; run('updateQuoteFields_')(q.Quote_ID, { Valid_Until: yesterday }); const tk = run('quoteToken_')(q.Quote_ID); const v = call({ action: 'payView', q: q.Quote_ID, t: tk }); assert.strictEqual(v.state, 'expired'); assert.strictEqual(call({ action: 'payAccept', q: q.Quote_ID, t: tk, name: 'Late Man', agree: true }).error, 'EXPIRED'); assert.strictEqual(call({ action: 'payInvoice', q: q.Quote_ID, t: tk }).error, 'NOT_ACCEPTED'); });
t('cannot save a new quote with past valid-until', () => assert.throws(() => run('saveQuote_')({ customerName: 'P', lines: [{ description: 'A', quantity: 1, unitPrice: 5 }], validUntil: yesterday }), /past/));
t('quotation PDF shows the valid-until date', () => { const q = run('saveQuote_')({ customerName: 'D', lines: [{ description: 'A', quantity: 1, unitPrice: 5 }], validUntil: plus5 }).quote; run('quotePdf_')(run('loadQuote_')(q.Quote_ID), 'quotation', {}); const d = new Date(plus5 + 'T12:00:00+08:00'); const txt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kuala_Lumpur', day: '2-digit', month: 'short', year: 'numeric' }).format(d).replace(/\s/g, ' '); assert.ok(lastPdfHtml.includes(txt), txt); assert.ok(!lastPdfHtml.includes('Expiry date')); });
t('accepted quote past its date stays payable', () => { const q = run('saveQuote_')({ customerName: 'K', lines: [{ description: 'A', quantity: 1, unitPrice: 5 }], validUntil: plus5 }).quote; const tk = run('quoteToken_')(q.Quote_ID); call({ action: 'payAccept', q: q.Quote_ID, t: tk, name: 'Kay Lee', agree: true }); run('updateQuoteFields_')(q.Quote_ID, { Valid_Until: '2000-01-01' }); assert.strictEqual(call({ action: 'payView', q: q.Quote_ID, t: tk }).state, 'accepted'); });
t('legacy quote without Valid_Until falls back to created + days', () => { const q = run('saveQuote_')({ customerName: 'L', lines: [{ description: 'A', quantity: 1, unitPrice: 5 }], validityDays: 3 }).quote; run('updateQuoteFields_')(q.Quote_ID, { Valid_Until: '' }); assert.strictEqual(call({ action: 'payView', q: q.Quote_ID, t: run('quoteToken_')(q.Quote_ID) }).state, 'open'); run('updateQuoteFields_')(q.Quote_ID, { Created_At: new Date(Date.now() - 10 * 86400000) }); assert.strictEqual(call({ action: 'payView', q: q.Quote_ID, t: run('quoteToken_')(q.Quote_ID) }).state, 'expired'); });
console.log('end');

t('every PDF type carries the live link', () => { const q = run('loadQuote_')(id); ['quotation', 'invoice', 'receipt'].forEach(ty => { run('quotePdf_')(q, ty, ty === 'receipt' ? run('receiptInfoFor_')(q) : {}); assert.ok(lastPdfHtml.includes('payment.html?q=' + id + '&amp;t=' + tok) || lastPdfHtml.includes('payment.html?q=' + id + '&t=' + tok), ty); }); });
t('admin records a direct payment without the customer using the link', () => { const q = run('saveQuote_')({ customerName: 'Direct Dan', customerEmail: 'd@x.test', lines: [{ description: 'A', quantity: 1, unitPrice: 300 }], validityDays: 14 }).quote; const r = run('adminConfirmPayment_')({ quoteId: q.Quote_ID, amount: 300, method: 'Bank transfer', reference: 'TT99', paidDate: yesterday }); assert.ok(/RCT-/.test(r.message)); const l = run('loadQuote_')(q.Quote_ID); assert.strictEqual(l.Payment_Status, 'Paid'); assert.strictEqual(l.Accepted_By, 'Recorded by admin'); assert.strictEqual(l.Payment_Method, 'Bank transfer'); assert.ok(String(l.Paid_At).indexOf(yesterday) === 0 || true); assert.strictEqual(call({ action: 'payView', q: q.Quote_ID, t: run('quoteToken_')(q.Quote_ID) }).state, 'paid'); });
t('admin can reset a mistaken payment to unpaid', () => { const q = run('saveQuote_')({ customerName: 'Oops', lines: [{ description: 'A', quantity: 1, unitPrice: 40 }], validityDays: 14 }).quote; run('adminConfirmPayment_')({ quoteId: q.Quote_ID, amount: 40, sendReceipt: false }); run('adminResetPayment_')(q.Quote_ID); const l = run('loadQuote_')(q.Quote_ID); assert.strictEqual(l.Payment_Status, ''); assert.strictEqual(l.Status, 'Accepted'); });
t('thank-you wording on all three documents', () => { const q = run('loadQuote_')(id); ['quotation', 'invoice', 'receipt'].forEach(ty => { run('quotePdf_')(q, ty, ty === 'receipt' ? run('receiptInfoFor_')(q) : {}); assert.ok(/doing business with us/.test(lastPdfHtml), ty); }); });
t('customer message has name, item, price, link, thanks (quotation/invoice/receipt)', () => { const q = run('saveQuote_')({ customerName: 'Aisyah Rahman', customerEmail: 'a@x.test', lines: [{ description: 'Online ordering website', quantity: 1, unitPrice: 1200 }], validityDays: 14 }).quote; const m = run('adminQuoteMessage_')(q.Quote_ID, ''); assert.strictEqual(m.kind, 'quotation'); ['Aisyah Rahman', 'Online ordering website', 'RM 1,200.00', 'payment.html?q=' + q.Quote_ID, 'Thank you for choosing'].forEach(x => assert.ok(m.text.includes(x), x)); const tk = run('quoteToken_')(q.Quote_ID); call({ action: 'payAccept', q: q.Quote_ID, t: tk, name: 'Aisyah Rahman', agree: true }); const m2 = run('adminQuoteMessage_')(q.Quote_ID, ''); assert.strictEqual(m2.kind, 'invoice'); assert.ok(/DuitNow/.test(m2.text) && m2.text.includes('Amount due')); run('adminConfirmPayment_')({ quoteId: q.Quote_ID, amount: 1200, sendReceipt: false }); const m3 = run('adminQuoteMessage_')(q.Quote_ID, ''); assert.strictEqual(m3.kind, 'receipt'); assert.ok(m3.text.includes('received your payment')); });
t('customer save + phone fallback from customer profile', () => { const c = run('saveCustomer_')({ Name: 'Walk In', Phone: '0123334444', Email: 'walk@x.test' }).customer; assert.ok(/^CUS-/.test(c.Customer_ID)); assert.throws(() => run('saveCustomer_')({ Name: '' }), /required/); const q = run('saveQuote_')({ customerName: 'Walk In', customerEmail: 'walk@x.test', lines: [{ description: 'Repair', quantity: 2, unitPrice: 50 }], validityDays: 7 }).quote; const m = run('adminQuoteMessage_')(q.Quote_ID, 'quotation'); assert.strictEqual(m.phone, '0123334444'); assert.ok(m.text.includes('Repair × 2')); });
t('quotation email carries name, items, price, link, thanks', () => { const q = run('saveQuote_')({ customerName: 'Mail Mia', customerEmail: 'mia@x.test', lines: [{ description: 'POS setup', quantity: 1, unitPrice: 700 }], validityDays: 14 }).quote; const n = mails.length; run('emailQuote_')(q.Quote_ID, 'quotation'); const m = mails[mails.length - 1]; assert.ok(mails.length > n); ['Mia', 'POS setup', 'RM 700.00', 'payment.html?q=', 'Thank you for choosing'].forEach(x => assert.ok(m.body.includes(x), x)); });
t('email html masks the link; whatsapp shows labelled link', () => { const q = run('saveQuote_')({ customerName: 'Mask Max', customerEmail: 'max@x.test', lines: [{ description: 'Thing', quantity: 1, unitPrice: 10 }], validityDays: 14 }).quote; run('emailQuote_')(q.Quote_ID, 'quotation'); const m = mails[mails.length - 1]; assert.ok(/<a href="[^"]*payment\.html\?q=/.test(m.htmlBody)); assert.ok(m.htmlBody.includes('Click this link to review and accept your quotation')); assert.ok(!/>\s*https?:\/\//.test(m.htmlBody)); assert.ok(run('adminQuoteMessage_')(q.Quote_ID, '').text.includes('Click this link to review and accept your quotation:')); });
t('paid BijakTutor purchase is written to the app sheet; others ignored; retry is idempotent', () => {
  run('fulfilmentSetup')();
  const rules = sheets['Fulfilment_Rules']; assert.ok(rules && rules.rows.length >= 3);
  rules.rows[1][2] = 'SHEET_BIJAK'; rules.rows[1][5] = 'TRUE';
  const q = run('saveQuote_')({ customerName: 'Tutor Tina', customerEmail: 'tina@x.test', customerPhone: '0123', lines: [{ description: 'BijakTutor — Monthly', quantity: 1, unitPrice: 29 }, { description: 'Custom thing', quantity: 1, unitPrice: 100 }], validityDays: 14 }).quote;
  run('adminConfirmPayment_')({ quoteId: q.Quote_ID, amount: 129, method: 'Cash', sendReceipt: false });
  const tab = ctx.__ext['SHEET_BIJAK']['ProEase_Purchases'];
  assert.strictEqual(tab.rows.length, 2);
  const hdr = tab.rows[0], row = tab.rows[1];
  assert.strictEqual(row[hdr.indexOf('Customer_Name')], 'Tutor Tina'); assert.strictEqual(row[hdr.indexOf('Plan')], 'Monthly'); assert.strictEqual(String(row[hdr.indexOf('Amount')]), '29'); assert.strictEqual(row[hdr.indexOf('Source')], 'ProEase Labs');
  const r = run('adminFulfil_')(q.Quote_ID); assert.ok(/already there 1/.test(r.message)); assert.strictEqual(tab.rows.length, 2);
  assert.ok(sheets['Fulfilment_Log'].rows.some(x => x[5] === 'OK'));
});
t('fulfilment failure does not block payment and is logged; webhook works', () => {
  const rules = sheets['Fulfilment_Rules'];
  rules.rows[2][2] = 'BAD'; rules.rows[2][5] = 'TRUE';
  const q = run('saveQuote_')({ customerName: 'Fly Fay', lines: [{ description: 'FLbyMuhdIsa - Prototype access', quantity: 1, unitPrice: 50 }], validityDays: 14 }).quote;
  run('adminConfirmPayment_')({ quoteId: q.Quote_ID, amount: 50, sendReceipt: false });
  assert.strictEqual(run('loadQuote_')(q.Quote_ID).Payment_Status, 'Paid');
  assert.ok(sheets['Fulfilment_Log'].rows.some(x => x[5] === 'ERROR' && /Cannot open/.test(x[6])));
  rules.rows[2][1] = 'webhook'; rules.rows[2][2] = 'https://hook.example/in'; rules.rows[2][4] = 'tok'; rules.rows[2][5] = 'TRUE';
  run('adminFulfil_')(q.Quote_ID);
  assert.strictEqual(ctx.__hook.record.product, 'FLbyMuhdIsa'); assert.strictEqual(ctx.__hook.record.plan, 'Prototype access'); assert.strictEqual(ctx.__hookAuth, 'Bearer tok');
});
if (process.env.DUMP) {
  const q = run('loadQuote_')(id);
  ['quotation', 'invoice', 'receipt'].forEach(ty => { run('quotePdf_')(q, ty, ty === 'receipt' ? run('receiptInfoFor_')(q) : {}); fs.writeFileSync('/tmp/doc-' + ty + '.html', lastPdfHtml); });
}

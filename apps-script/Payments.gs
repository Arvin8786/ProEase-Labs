/**
 * ProEase Labs - Quote acceptance, invoice, payment and receipt flow
 * -------------------------------------------------------------------
 * Paste next to Code.gs / Seed.gs. Public actions (no admin login) are protected
 * by a per-quote signed token, so a link only works for the quote it was made for:
 *
 *   payment.html?q=<Quote_ID>&t=<token>
 *
 * Flow:  Quotation link -> customer accepts -> invoice PDF (with DuitNow QR)
 *        -> pays by DuitNow QR (owner verifies) or ToyyibPay FPX (verified by API)
 *        -> receipt PDF.
 *
 * Secrets (ToyyibPay secret key, category code, signing secret) live only in
 * Script Properties. Run  ProEase CMS > Payments setup  once.
 */

var PAY_OPEN_STATUSES_ = ['', 'Draft', 'Emailed', 'Sent', 'Shared on WhatsApp', 'Invoiced', 'Quoted'];
var TOYYIB_LIVE_ = 'https://toyyibpay.com';
var TOYYIB_SANDBOX_ = 'https://dev.toyyibpay.com';

/* ---------------------------- public router ---------------------------- */

var PAY_ACTIONS_ = ['payView', 'payAccept', 'payInvoice', 'payDuitnowClaim', 'payToyyibCreate', 'payRefresh', 'payReceipt', 'payRequestChanges'];

function isPayAction_(action) { return PAY_ACTIONS_.indexOf(action) !== -1; }

function payAction_(body) {
  try {
    var quoteId = cleanText_(body.q, 60);
    var quote = authorisedQuote_(quoteId, body.t);
    if (!quote) return json_({ ok: false, error: 'INVALID_LINK' });
    // An old revision's link always opens the latest revision (Revisions.gs).
    var opened = quote.Quote_ID;
    if (typeof revLatest_ === 'function') quote = revLatest_(quote);
    var out;
    switch (body.action) {
      case 'payView': out = payView_(quote); break;
      case 'payAccept': out = payAccept_(quote, body); break;
      case 'payInvoice': out = payDocument_(quote, 'invoice'); break;
      case 'payDuitnowClaim': out = payDuitnowClaim_(quote, body); break;
      case 'payToyyibCreate': out = payToyyibCreate_(quote); break;
      case 'payRefresh': out = payRefresh_(quote); break;
      case 'payReceipt': out = payDocument_(quote, 'receipt'); break;
      case 'payRequestChanges': out = revRequestChanges_(quote, body); break;
    }
    if (out && out.ok && out.quote && opened !== quote.Quote_ID) out.openedEarlier = opened;
    return json_(out);
  } catch (err) {
    var code = err && err.payCode;
    return json_({ ok: false, error: code || 'PAY_FAILED', message: code ? String(err.message) : 'Something went wrong. Please try again or contact us.' });
  }
}

function payError_(code, message) { var e = new Error(message); e.payCode = code; return e; }

/* ------------------------------ tokens --------------------------------- */

function paySecret_() {
  var props = PropertiesService.getScriptProperties();
  var secret = props.getProperty('PAY_SIGNING_SECRET');
  if (!secret) {
    secret = Utilities.getUuid() + Utilities.getUuid();
    props.setProperty('PAY_SIGNING_SECRET', secret);
  }
  return secret;
}

function quoteToken_(quoteId) {
  var sig = Utilities.computeHmacSha256Signature('pay|' + quoteId, paySecret_());
  return Utilities.base64EncodeWebSafe(sig).replace(/=+$/, '').slice(0, 24);
}

function tokenOk_(quoteId, token) {
  var expected = quoteToken_(quoteId), given = String(token || '');
  if (given.length !== expected.length) return false;
  var diff = 0;
  for (var i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}

function authorisedQuote_(quoteId, token) {
  if (!quoteId || !tokenOk_(quoteId, token)) return null;
  return loadQuote_(quoteId);
}

/* ------------------------------ settings ------------------------------- */

function payCompany_() { return getCms_(true).company || {}; }

function paySettings_() {
  var company = payCompany_();
  var props = PropertiesService.getScriptProperties();
  var pageUrl = String(company.payment_page_url || '').trim();
  var qrUrl = String(company.duitnow_qr_url || '').trim();
  if (!qrUrl && pageUrl) qrUrl = pageUrl.replace(/[^\/]*(\?.*)?$/, '') + 'assets/img/duitnow-qr.png';
  var secret = props.getProperty('TOYYIBPAY_SECRET') || '', category = props.getProperty('TOYYIBPAY_CATEGORY') || '';
  return {
    pageUrl: pageUrl,
    brand: company.brand_name || 'ProEase Labs',
    email: company.contact_email || '',
    phone: company.contact_phone || '',
    duitnowEnabled: String(company.duitnow_enabled || 'TRUE').toUpperCase() !== 'FALSE' && !!qrUrl,
    qrUrl: qrUrl,
    payee: company.duitnow_payee || company.brand_name || '',
    duitnowId: company.duitnow_id || '',
    toyyibEnabled: String(company.toyyibpay_enabled || 'FALSE').toUpperCase() === 'TRUE' && !!secret && !!category,
    toyyibSandbox: String(company.toyyibpay_sandbox || 'FALSE').toUpperCase() === 'TRUE',
    toyyibSecret: secret,
    toyyibCategory: category
  };
}

/** Menu: stores ToyyibPay secrets in Script Properties and seeds the public settings rows. */
function paymentsSetup() {
  var ui = SpreadsheetApp.getUi(), props = PropertiesService.getScriptProperties();
  paySecret_();
  var company = getOrCreateTab_(CONFIG.TAB_COMPANY, SEED.companyHeaders);
  var existing = company.getLastRow() > 1 ? company.getRange(2, 1, company.getLastRow() - 1, 1).getDisplayValues().map(function (r) { return String(r[0]).trim(); }) : [];
  [
    ['payment_page_url', 'https://arvin8786.github.io/ProEase-Labs/payment.html', 'Public URL of payment.html. Quotation links are built from this.'],
    ['duitnow_qr_url', '', 'Optional full URL of your DuitNow QR image. Blank = assets/img/duitnow-qr.png next to payment.html.'],
    ['duitnow_payee', '', 'Name shown beside the DuitNow QR (must match what the payer sees in their banking app).'],
    ['duitnow_id', '', 'Optional DuitNow ID / account number shown as text beside the QR.'],
    ['duitnow_enabled', 'TRUE', 'TRUE or FALSE.'],
    ['toyyibpay_enabled', 'FALSE', 'TRUE after you have saved your ToyyibPay keys (menu: Payments setup).'],
    ['toyyibpay_sandbox', 'TRUE', 'TRUE = test with dev.toyyibpay.com. Change to FALSE only after a successful sandbox test.']
  ].forEach(function (row) { if (existing.indexOf(row[0]) === -1) company.appendRow(row); });

  var secret = ui.prompt('ToyyibPay secret key', 'Paste your ToyyibPay User Secret Key (leave empty to keep the current one).', ui.ButtonSet.OK_CANCEL);
  if (secret.getSelectedButton() !== ui.Button.OK) return;
  if (secret.getResponseText().trim()) props.setProperty('TOYYIBPAY_SECRET', secret.getResponseText().trim());
  var cat = ui.prompt('ToyyibPay category code', 'Paste your ToyyibPay Category Code (leave empty to keep the current one).', ui.ButtonSet.OK_CANCEL);
  if (cat.getSelectedButton() !== ui.Button.OK) return;
  if (cat.getResponseText().trim()) props.setProperty('TOYYIBPAY_CATEGORY', cat.getResponseText().trim());
  clearCache();
  ui.alert('Payments setup saved. Fill the new rows in Company_Profile, then set toyyibpay_enabled to TRUE when ready. Redeploy the web app (New version) so the callback URL is live.');
}

/** Menu: shows exactly which QR address is used and whether Google can fetch it. */
function testDuitnowQr() {
  var s = paySettings_(), msg;
  if (!s.qrUrl) msg = 'No QR address. In Company_Profile set payment_page_url (for example https://arvin8786.github.io/ProEase-Labs/payment.html) or duitnow_qr_url.';
  else if (!s.duitnowEnabled) msg = 'duitnow_enabled is FALSE in Company_Profile.\nAddress: ' + s.qrUrl;
  else {
    try {
      var res = UrlFetchApp.fetch(s.qrUrl, { muteHttpExceptions: true, followRedirects: true });
      msg = 'Address: ' + s.qrUrl + '\nHTTP status: ' + res.getResponseCode() + '\nType: ' + (res.getHeaders()['Content-Type'] || '?') + '\nSize: ' + res.getContent().length + ' bytes\n\n' +
        (res.getResponseCode() === 200 ? 'OK: the invoice will include this QR.' : 'NOT FOUND: check the file name and that the site has finished publishing.');
    } catch (err) { msg = 'Address: ' + s.qrUrl + '\nCould not fetch it: ' + err; }
  }
  try { SpreadsheetApp.getUi().alert('DuitNow QR check', msg, SpreadsheetApp.getUi().ButtonSet.OK); } catch (ignore) { Logger.log(msg); }
  return msg;
}

/* ------------------------------ quote model ---------------------------- */

var PAY_COLUMNS_ = ['Accepted_At', 'Accepted_By', 'Invoice_No', 'Payment_Method', 'Payment_Status', 'Payment_Ref', 'Amount_Paid', 'Paid_At', 'Receipt_No', 'Toyyib_BillCode', 'Due_Date'];

function loadQuote_(quoteId) {
  var sheet = getOrCreateTab_(CONFIG.TAB_QUOTES, typeof quoteHeaders_ === 'function' ? quoteHeaders_() : SEED.quoteHeaders);
  var row = findRowByValue_(sheet, 'Quote_ID', quoteId);
  if (!row) return null;
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  var values = sheet.getRange(row, 1, 1, headers.length).getValues()[0];
  var q = {};
  headers.forEach(function (h, i) { if (h) q[h] = values[i]; });
  PAY_COLUMNS_.forEach(function (c) { if (q[c] === undefined) q[c] = ''; });
  if (typeof BILL_ !== 'undefined') BILL_.QUOTE_COLUMNS.forEach(function (c) { if (q[c] === undefined) q[c] = ''; });
  return q;
}

function lineItems_(quote) {
  try { return JSON.parse(quote.Line_Items_JSON || '[]'); } catch (e) { return []; }
}

function asDate_(v) {
  if (v instanceof Date) return v;
  var d = new Date(String(v || ''));
  return isNaN(d.getTime()) ? null : d;
}

/** End of the "valid until" day (Malaysia time). Legacy quotes without a date fall back to created + validity days. */
function quoteExpiry_(quote) {
  var until = normYmd_(quote.Valid_Until instanceof Date ? ymdKL_(quote.Valid_Until) : quote.Valid_Until);
  if (until) return new Date(until + 'T23:59:59+08:00');
  var base = asDate_(quote.Created_At) || new Date();
  return new Date(ymdKL_(new Date(base.getTime() + Math.max(1, Number(quote.Validity_Days) || 14) * 86400000)) + 'T23:59:59+08:00');
}

function quoteState_(quote) {
  if (String(quote.Payment_Status) === 'Paid') return 'paid';
  if (quote.Superseded_By && !quote.Accepted_At) return 'superseded';
  if (String(quote.Payment_Status) === 'Pending Verification') return 'pending';
  if (quote.Accepted_At) return 'accepted';
  if (new Date().getTime() > quoteExpiry_(quote).getTime()) return 'expired';
  if (String(quote.Status) === 'Cancelled' || String(quote.Status) === 'Declined') return 'closed';
  return 'open';
}

/** True when this quotation is paid through a milestone schedule (Billing.gs). */
function billScheduled_(quote) { return typeof billHasSchedule_ === 'function' && !!quote && quote.Doc_Kind !== 'Invoice' && billHasSchedule_(quote.Quote_ID); }

function amountDue_(quote) { return cents_(amountNumber_(quote.Total)); }

function payView_(quote) {
  var s = paySettings_(), state = quoteState_(quote);
  var view = {
    ok: true,
    state: state,
    brand: { name: s.brand, email: s.email, phone: s.phone },
    quote: {
      id: quote.Quote_ID,
      customerName: quote.Customer_Name,
      company: quote.Customer_Company,
      currency: String(quote.Currency || 'MYR'),
      lines: lineItems_(quote).map(function (l) { return { description: l.description, note: l.note || '', quantity: Number(l.quantity), unitPrice: Number(l.unitPrice), amount: Number(l.amount) }; }),
      subtotal: amountNumber_(quote.Subtotal),
      discountAmount: amountNumber_(quote.Discount_Amount),
      discountReason: quote.Discount_Reason || '',
      total: amountDue_(quote),
      notes: quote.Notes || '',
      validityDays: Number(quote.Validity_Days) || 14,
      expiresOn: Utilities.formatDate(quoteExpiry_(quote), 'Asia/Kuala_Lumpur', 'dd MMM yyyy'),
      expired: state === 'expired'
    },
    invoiceNo: quote.Invoice_No || '',
    dueOn: quote.Accepted_At ? formatDate_(new Date(invoiceDueYmd_(quote) + 'T12:00:00+08:00')) : '',
    acceptedAt: quote.Accepted_At ? formatDate_(asDate_(quote.Accepted_At)) : '',
    payment: { method: quote.Payment_Method || '', status: quote.Payment_Status || '', reference: quote.Payment_Ref || '', paidAt: quote.Paid_At ? formatDate_(asDate_(quote.Paid_At)) : '', receiptNo: quote.Receipt_No || '' },
    methods: {
      duitnow: { enabled: s.duitnowEnabled, qrUrl: s.qrUrl, payee: s.payee, id: s.duitnowId },
      toyyibpay: { enabled: s.toyyibEnabled, sandbox: s.toyyibSandbox }
    }
  };
  if (typeof billScheduleView_ === 'function') {
    var sched = billScheduleView_(quote);
    // A quotation with a payment schedule is paid through its milestone invoices, never as one amount.
    if (sched.length) { view.schedule = sched; view.payable = false; }
  }
  if (typeof revView_ === 'function') view.revision = revView_(quote);
  return view;
}

/* ------------------------------ accept --------------------------------- */

function payAccept_(quote, body) {
  var name = cleanText_(body.name, 120);
  if (name.length < 2) throw payError_('NAME_REQUIRED', 'Please type your full name to confirm acceptance.');
  if (body.agree !== true) throw payError_('CONSENT_REQUIRED', 'Please tick the box to accept the quotation.');
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  var fresh = false;
  try {
    quote = loadQuote_(quote.Quote_ID);
    var state = quoteState_(quote);
    if (state === 'expired') throw payError_('EXPIRED', 'This quotation has expired. Please contact us for an updated quotation.');
    if (state === 'closed') throw payError_('CLOSED', 'This quotation is no longer available. Please contact us.');
    if (state === 'open') {
      if (amountDue_(quote) <= 0) throw payError_('NO_AMOUNT', 'This quotation has no payable amount. Please contact us.');
      updateQuoteFields_(quote.Quote_ID, {
        Accepted_At: new Date().toISOString(),
        Accepted_By: safeCell_(name),
        Invoice_No: billScheduled_(quote) ? '' : 'INV-' + quote.Quote_ID,
        Due_Date: billScheduled_(quote) ? '' : "'" + invoiceDueOnAccept_(),
        Status: 'Accepted'
      });
      fresh = true;
    }
  } finally { lock.releaseLock(); }
  quote = loadQuote_(quote.Quote_ID);
  if (fresh) {
    afterAccepted_(quote);
    payNotifyOwner_('Quotation accepted: ' + quote.Quote_ID, name + ' accepted ' + quote.Quote_ID + ' (' + payMoney_(quote, amountDue_(quote)) + '). ' + (billScheduled_(quote) ? 'Its payment schedule has started; milestone invoices are made as each one falls due.' : 'An invoice is now available on their payment page.'));
    if (!billScheduled_(quote)) payEmailCustomer_(quote, 'invoice');
  }
  return payView_(quote);
}

/* ------------------------------ documents ------------------------------ */

function payDocument_(quote, type) {
  var state = quoteState_(quote);
  if (type === 'invoice' && ['accepted', 'pending', 'paid'].indexOf(state) === -1) throw payError_('NOT_ACCEPTED', 'Accept the quotation first to get your invoice.');
  if (billScheduled_(quote)) throw payError_('SCHEDULED', 'This project is paid in milestones. Each milestone has its own invoice on your page.');
  if (type === 'receipt' && state !== 'paid') throw payError_('NOT_PAID', 'A receipt is available once payment has been verified.');
  var pdf = quotePdf_(quote, type, type === 'receipt' ? receiptInfoFor_(quote) : { payment: true });
  return { ok: true, filename: pdf.getName(), mimeType: 'application/pdf', base64: Utilities.base64Encode(pdf.getBytes()) };
}

function receiptInfoFor_(quote) {
  return {
    amount: amountNumber_(quote.Amount_Paid) || amountDue_(quote),
    method: quote.Payment_Method || 'Other',
    paymentDate: quote.Paid_At ? asDate_(quote.Paid_At) : new Date(),
    reference: quote.Payment_Ref || '',
    receiptNo: quote.Receipt_No || ('RCT-' + quote.Quote_ID)
  };
}

/** HTML block for the invoice PDF: DuitNow QR image + payment steps. */
function invoicePaymentBlock_(quote) {
  var s = paySettings_(), cells = '';
  var amount = amountDue_(quote);
  var cur = String(quote.Currency || 'MYR').toUpperCase() === 'MYR' ? 'RM ' : String(quote.Currency) + ' ';
  var amountText = cur + amount.toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (s.duitnowEnabled) {
    var img = '';
    try {
      var res = UrlFetchApp.fetch(s.qrUrl, { muteHttpExceptions: true, followRedirects: true });
      var type = String(res.getHeaders()['Content-Type'] || '').split(';')[0];
      if (res.getResponseCode() === 200 && /^image\/(png|jpe?g)$/.test(type)) img = 'data:' + type + ';base64,' + Utilities.base64Encode(res.getContent());
    } catch (ignore) {}
    cells = '<td width="150" style="vertical-align:top;text-align:center;padding:14px 0 14px 16px">' +
      (img ? '<img src="' + img + '" width="128" height="128" style="border:1px solid #e3e9f1;border-radius:8px;background:#ffffff" alt="DuitNow QR">' : '<div style="width:128px;height:128px;line-height:128px;border:1px dashed #98a6b8;font-size:8px;color:#718198">QR on payment page</div>') +
      '<div style="font-size:8px;font-weight:bold;color:#0b1f3f;margin-top:5px;letter-spacing:.6px">SCAN WITH DUITNOW</div></td>' +
      '<td style="vertical-align:top;padding:14px 16px;font-size:9px;line-height:1.7;color:#33465c"><div style="font-size:11px;font-weight:bold;color:#0b1f3f;margin-bottom:5px">Pay by DuitNow QR</div>' +
      '1. Open your banking or e-wallet app and scan the QR.<br>2. Enter exactly <strong>' + escHtml_(amountText) + '</strong>.<br>3. Use <strong>' + escHtml_(quote.Invoice_No || ('INV-' + quote.Quote_ID)) + '</strong> as the payment reference.<br>' +
      (s.payee ? 'Payee: <strong>' + escHtml_(s.payee) + '</strong><br>' : '') + (s.duitnowId ? 'DuitNow ID: <strong>' + escHtml_(s.duitnowId) + '</strong><br>' : '') +
      '4. Press <strong>I have paid</strong> on your payment page so we can confirm and send your receipt.</td>';
  }
  var online = s.toyyibEnabled ? '<tr><td colspan="2" style="padding:0 16px 13px;font-size:9px;color:#33465c"><strong style="color:#0b1f3f">Prefer online banking (FPX)?</strong> Pay securely through ToyyibPay from your payment page; your receipt is issued automatically.</td></tr>' : '';
  if (!cells && !online) return '';
  return '<table width="100%" cellspacing="0" cellpadding="0" style="margin-top:18px;border:1px solid #cfe4ea;border-left:3px solid #0fb5cf;border-radius:10px;background:#f5fafc">' + (cells ? '<tr>' + cells + '</tr>' : '') + online + '</table>';
}

/** Private page link for a quote, or '' until payment_page_url is set. */
function quoteLiveLink_(quote) {
  var pageUrl = String(payCompany_().payment_page_url || '').trim();
  return pageUrl ? pageUrl + '?q=' + encodeURIComponent(quote.Quote_ID) + '&t=' + quoteToken_(quote.Quote_ID) : '';
}

/* ------------------------------ DuitNow -------------------------------- */

function payDuitnowClaim_(quote, body) {
  var ref = cleanText_(body.reference, 80);
  var payer = cleanText_(body.payerName, 120);
  if (ref.length < 3) throw payError_('REF_REQUIRED', 'Enter the transaction reference from your banking app so we can find your payment.');
  if (billScheduled_(quote)) throw payError_('SCHEDULED', 'Please pay the milestone invoices listed on this page.');
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    quote = loadQuote_(quote.Quote_ID);
    var state = quoteState_(quote);
    if (state === 'paid') return payView_(quote);
    if (state !== 'accepted' && state !== 'pending') throw payError_('NOT_ACCEPTED', 'Accept the quotation first.');
    updateQuoteFields_(quote.Quote_ID, { Payment_Method: 'DuitNow QR', Payment_Status: 'Pending Verification', Payment_Ref: safeCell_(ref + (payer ? ' (' + payer + ')' : '')), Status: 'Payment Submitted' });
  } finally { lock.releaseLock(); }
  quote = loadQuote_(quote.Quote_ID);
  logPayment_(quote, 'Claim to verify', { by: 'Customer' });
  payNotifyOwner_('Verify DuitNow payment: ' + quote.Quote_ID, quote.Customer_Name + ' says they paid ' + payMoney_(quote, amountDue_(quote)) + ' by DuitNow QR.\nReference they entered: ' + ref + (payer ? '\nPayer name: ' + payer : '') + '\n\nCheck your bank statement, then in the admin console open the quotation and choose "Confirm payment" (or "Reject" if you cannot find it).');
  return payView_(quote);
}

/* ------------------------------ ToyyibPay ------------------------------ */

function toyyibBase_(s) { return s.toyyibSandbox ? TOYYIB_SANDBOX_ : TOYYIB_LIVE_; }

function payToyyibCreate_(quote) {
  var s = paySettings_();
  if (!s.toyyibEnabled) throw payError_('FPX_OFF', 'Online banking is not available right now. Please pay by DuitNow QR.');
  if (!s.pageUrl) throw payError_('FPX_OFF', 'Online banking is not configured yet.');
  if (billScheduled_(quote)) throw payError_('SCHEDULED', 'Please pay the milestone invoices listed on this page.');
  var state = quoteState_(quote);
  if (state === 'paid') return payView_(quote);
  if (state !== 'accepted' && state !== 'pending') throw payError_('NOT_ACCEPTED', 'Accept the quotation first.');
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  var billCode;
  try {
    quote = loadQuote_(quote.Quote_ID);
    billCode = String(quote.Toyyib_BillCode || '');
    if (!billCode) {
      var phone = String(quote.Customer_Phone || '').replace(/\D/g, '');
      if (phone.indexOf('0') === 0) phone = '6' + phone;
      var email = String(quote.Customer_Email || '');
      var hasPayor = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) && /^\d{9,15}$/.test(phone);
      var returnUrl = s.pageUrl + '?q=' + encodeURIComponent(quote.Quote_ID) + '&t=' + quoteToken_(quote.Quote_ID);
      var payload = {
        userSecretKey: s.toyyibSecret,
        categoryCode: s.toyyibCategory,
        billName: ('Invoice ' + quote.Quote_ID).replace(/[^A-Za-z0-9 _]/g, ' ').slice(0, 30),
        billDescription: ('Payment for ' + quote.Quote_ID).slice(0, 100),
        billPriceSetting: 1,
        billPayorInfo: hasPayor ? 1 : 0,
        billAmount: Math.round(amountDue_(quote) * 100),
        billReturnUrl: returnUrl,
        billCallbackUrl: ScriptApp.getService().getUrl(),
        billExternalReferenceNo: quote.Quote_ID,
        billTo: String(quote.Customer_Name || '').slice(0, 100),
        billEmail: email,
        billPhone: phone,
        billSplitPayment: 0,
        billPaymentChannel: 0,
        billChargeToCustomer: ''
      };
      var res = UrlFetchApp.fetch(toyyibBase_(s) + '/index.php/api/createBill', { method: 'post', payload: payload, muteHttpExceptions: true });
      var data;
      try { data = JSON.parse(res.getContentText()); } catch (e) { data = null; }
      billCode = data && data[0] && data[0].BillCode;
      if (!billCode) {
        console.error('ToyyibPay createBill failed: ' + res.getResponseCode() + ' ' + res.getContentText().slice(0, 300));
        throw payError_('FPX_FAILED', 'Online banking could not be started. Please try again or pay by DuitNow QR.');
      }
      updateQuoteFields_(quote.Quote_ID, { Toyyib_BillCode: billCode, Payment_Method: 'FPX (ToyyibPay)' });
    }
  } finally { lock.releaseLock(); }
  return { ok: true, url: toyyibBase_(s) + '/' + billCode };
}

/** Authoritative check: asks ToyyibPay itself whether the bill was paid. Never trusts browser or callback data. */
function toyyibVerify_(quote) {
  var s = paySettings_();
  if (!quote.Toyyib_BillCode || !s.toyyibSecret) return null;
  var res = UrlFetchApp.fetch(toyyibBase_(s) + '/index.php/api/getBillTransactions', { method: 'post', payload: { billCode: quote.Toyyib_BillCode, billpaymentStatus: 1 }, muteHttpExceptions: true });
  var rows;
  try { rows = JSON.parse(res.getContentText()); } catch (e) { return null; }
  if (!Array.isArray(rows)) return null;
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    if (String(r.billpaymentStatus) !== '1') continue;
    if (r.billExternalReferenceNo && String(r.billExternalReferenceNo) !== String(quote.Quote_ID)) continue;
    var paid = amountNumber_(r.billpaymentAmount);
    if (paid + 0.005 < amountDue_(quote)) continue;
    return { amount: paid, reference: String(r.billpaymentInvoiceNo || quote.Toyyib_BillCode), date: r.billPaymentDate || r.billpaymentDate || '' };
  }
  return null;
}

function payRefresh_(quote) {
  if (quoteState_(quote) !== 'paid' && quote.Toyyib_BillCode) {
    var hit = toyyibVerify_(quote);
    if (hit) markPaid_(quote.Quote_ID, { method: 'FPX (ToyyibPay)', amount: hit.amount, reference: hit.reference });
    quote = loadQuote_(quote.Quote_ID);
  }
  return payView_(quote);
}

/** ToyyibPay server callback (form POST). Only used as a trigger; payment is re-verified with the API. */
function toyyibCallback_(params) {
  var billCode = cleanText_(params.billcode, 40);
  if (!billCode) return json_({ ok: false });
  var sheet = ss_().getSheetByName(CONFIG.TAB_QUOTES);
  var row = sheet ? findRowByValue_(sheet, 'Toyyib_BillCode', billCode) : 0;
  if (!row) return json_({ ok: false, error: 'UNKNOWN_BILL' });
  var quote = loadQuote_(rowObject_(sheet, row).Quote_ID);
  if (quote && quoteState_(quote) !== 'paid') {
    var hit = toyyibVerify_(quote);
    if (hit) markPaid_(quote.Quote_ID, { method: 'FPX (ToyyibPay)', amount: hit.amount, reference: hit.reference });
  }
  return json_({ ok: true });
}

/* ------------------------------ paid / receipt ------------------------- */

/** Single place that turns a quote into "Paid". Idempotent and locked. */
function markPaid_(quoteId, info) {
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  var quote, changed = false;
  try {
    quote = loadQuote_(quoteId);
    if (!quote) throw new Error('Quotation not found.');
    if (String(quote.Payment_Status) !== 'Paid') {
      updateQuoteFields_(quoteId, {
        Payment_Status: 'Paid',
        Payment_Method: info.method || quote.Payment_Method || 'Other',
        Payment_Ref: safeCell_(cleanText_(info.reference, 120) || String(quote.Payment_Ref || '')),
        Amount_Paid: cents_(info.amount),
        Paid_At: (info.paidAt || new Date()).toISOString ? (info.paidAt || new Date()).toISOString() : new Date().toISOString(),
        Receipt_No: 'RCT-' + quoteId,
        Invoice_No: quote.Invoice_No || ('INV-' + quoteId),
        Status: 'Paid'
      });
      changed = true;
    }
  } finally { lock.releaseLock(); }
  quote = loadQuote_(quoteId);
  if (changed) {
    if (quote.Request_Reference) setRequestStatus_(quote.Request_Reference, 'Won');
    logPayment_(quote, 'Paid', { by: info.by || (/toyyib|fpx/i.test(String(quote.Payment_Method)) ? 'ToyyibPay' : 'Owner') });
    if (typeof syncCustomerForQuote_ === 'function') syncCustomerForQuote_(quoteId, 'Paid invoice');
    if (typeof billingOnPaid_ === 'function') { try { billingOnPaid_(quote, info.by || (/toyyib|fpx/i.test(String(quote.Payment_Method)) ? 'ToyyibPay' : 'Owner')); } catch (billErr) { try { billLog_('Billing', quote.Quote_ID, 'Could not apply the payment to billing: ' + billErr.message, 'System', {}); } catch (ignore) {} } }
    payNotifyOwner_('Payment received: ' + quote.Quote_ID, payMoney_(quote, amountNumber_(quote.Amount_Paid)) + ' via ' + quote.Payment_Method + ' from ' + quote.Customer_Name + '.\nReceipt ' + quote.Receipt_No + ' has been issued.');
    if (!info.quiet) payEmailCustomer_(quote, 'receipt');
  }
  return quote;
}

/* ------------------------------ admin ---------------------------------- */

function adminPayLink_(quoteId) {
  var s = paySettings_();
  if (!s.pageUrl) throw new Error('Run ProEase CMS > Payments setup first (payment_page_url is missing).');
  var quote = loadQuote_(quoteId);
  if (!quote) throw new Error('Quotation not found. Save it first.');
  var link = s.pageUrl + '?q=' + encodeURIComponent(quoteId) + '&t=' + quoteToken_(quoteId);
  return { ok: true, link: link, state: quoteState_(quote) };
}

/**
 * Admin records a payment as received. Works for pending claims AND for direct payments
 * where the customer never opened the link (bank transfer, cash, cheque, card machine...).
 */
function adminConfirmPayment_(body) {
  var quote = loadQuote_(String(body.quoteId || ''));
  if (!quote) throw new Error('Quotation not found.');
  if (String(quote.Payment_Status) === 'Paid') return { ok: true, message: 'Already marked as paid.' };
  if (billScheduled_(quote)) throw new Error('This quotation is paid in milestones. Confirm the payment on a milestone invoice (Billing tab).');
  var amount = body.amount === '' || body.amount == null ? amountDue_(quote) : Number(body.amount);
  if (!isFinite(amount) || amount <= 0) throw new Error('Enter the amount you received.');
  if (amount + 0.005 < amountDue_(quote)) throw new Error('Amount received is less than the invoice total. Record the full payment, or issue a partial receipt from the document tools.');
  var paidAt = null;
  var ymd = body.paidDate ? normYmd_(body.paidDate) : '';
  if (body.paidDate && !ymd) throw new Error('Payment date is not valid.');
  if (ymd) {
    paidAt = new Date(ymd + 'T12:00:00+08:00');
    if (paidAt.getTime() > Date.now() + 86400000) throw new Error('Payment date cannot be in the future.');
  }
  var fields = {};
  if (!quote.Accepted_At) { fields.Accepted_At = new Date().toISOString(); fields.Accepted_By = 'Recorded by admin'; fields.Due_Date = "'" + invoiceDueOnAccept_(); }
  if (!quote.Invoice_No) fields.Invoice_No = 'INV-' + quote.Quote_ID;
  if (Object.keys(fields).length) updateQuoteFields_(quote.Quote_ID, fields);
  var method = cleanText_(body.method, 40) || quote.Payment_Method || 'Bank transfer';
  var done = markPaid_(quote.Quote_ID, { method: method, amount: amount, reference: cleanText_(body.reference, 120), paidAt: paidAt, quiet: body.sendReceipt === false });
  return { ok: true, message: 'Payment recorded and receipt ' + done.Receipt_No + ' issued' + (body.sendReceipt === false ? '.' : ' (emailed if the customer has an email address).') };
}

/** Admin undoes a paid/pending status (e.g. recorded by mistake). Keeps the quotation itself. */
function adminResetPayment_(quoteId) {
  var quote = loadQuote_(String(quoteId || ''));
  if (!quote) throw new Error('Quotation not found.');
  if (String(quote.Payment_Status || '') === '') return { ok: true, message: 'Already unpaid.' };
  if (quote.Doc_Kind === 'Invoice') throw new Error('A billing invoice that was marked paid cannot be reset here, because the subscription or milestone has already moved on. Contact support or fix it in the sheet.');
  updateQuoteFields_(quote.Quote_ID, {
    Payment_Status: '', Payment_Method: '', Payment_Ref: '', Amount_Paid: '', Paid_At: '', Receipt_No: '',
    Status: quote.Accepted_At ? 'Accepted' : 'Emailed'
  });
  logPayment_(quote, 'Reset to unpaid', { by: 'Owner', amount: '' });
  return { ok: true, message: 'Payment status reset to unpaid.' };
}

function adminRejectPayment_(quoteId) {
  var quote = loadQuote_(String(quoteId || ''));
  if (!quote) throw new Error('Quotation not found.');
  if (String(quote.Payment_Status) === 'Paid') throw new Error('This quotation is already paid.');
  updateQuoteFields_(quote.Quote_ID, { Payment_Status: '', Payment_Ref: '', Status: 'Accepted' });
  logPayment_(quote, 'Claim rejected', { by: 'Owner' });
  return { ok: true, message: 'Payment claim cleared. The customer can submit it again.' };
}

/* ------------------------------ acceptance by the owner ---------------- */

/**
 * The customer said yes outside the payment page (WhatsApp, email, a call): the owner records it.
 * Same result as accepting online (invoice number, due date, request marked Won), but no email is sent.
 */
function adminMarkAccepted_(body) {
  var quoteId = String(body.quoteId || '');
  var who = cleanText_(body.acceptedBy, 120);
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  var quote;
  try {
    quote = loadQuote_(quoteId);
    if (!quote) throw new Error('Quotation not found.');
    if (quote.Accepted_At) return { ok: true, message: quoteId + ' was already accepted.', quote: null };
    if (String(quote.Status) === 'Cancelled' || String(quote.Status) === 'Declined') throw new Error('This quotation is closed. Create a new one instead.');
    if (quote.Superseded_By) throw new Error(quote.Quote_ID + ' was replaced by ' + quote.Superseded_By + '. Only the latest revision can be accepted.');
    if (amountDue_(quote) <= 0) throw new Error('This quotation has no amount to invoice.');
    updateQuoteFields_(quoteId, {
      Accepted_At: new Date().toISOString(),
      Accepted_By: safeCell_('Owner, for ' + (who || String(quote.Customer_Name || 'the customer'))),
      Invoice_No: billScheduled_(quote) ? '' : 'INV-' + quoteId,
      Due_Date: billScheduled_(quote) ? '' : "'" + invoiceDueOnAccept_(),
      Status: 'Accepted'
    });
  } finally { lock.releaseLock(); }
  quote = loadQuote_(quoteId);
  afterAccepted_(quote, 'Owner');
  return { ok: true, message: quoteId + ' marked as accepted. Invoice ' + quote.Invoice_No + ' is due ' + formatDate_(new Date(invoiceDueYmd_(quote) + 'T12:00:00+08:00')) + '. It is now under New project requests.' };
}

/** Shared by online and owner acceptance: the request is Won and the customer type is refreshed. */
function afterAccepted_(quote, by) {
  if (typeof revLog_ === 'function') revLog_(quote, 'Accepted by ' + (quote.Accepted_By || by || 'the customer'), by || 'Customer');
  if (billScheduled_(quote)) { if (typeof billingOnAccepted_ === 'function') { try { billingOnAccepted_(quote); } catch (billErr) { /* the daily job retries */ } } }
  else logPayment_(quote, 'Invoice issued', { by: by || 'Customer' });
  try { if (quote.Request_Reference) setRequestStatus_(String(quote.Request_Reference), 'Won'); } catch (ignore) {}
  if (typeof syncCustomerForQuote_ === 'function') syncCustomerForQuote_(quote.Quote_ID, 'Accepted quotation');
}

/* ------------------------------ due dates ------------------------------ */

function invoiceDueDays_() {
  var n = Math.floor(Number((payCompany_() || {}).invoice_due_days));
  return isFinite(n) && n >= 0 && n <= 365 ? n : 7;
}
function invoiceDueOnAccept_() { return addDaysYmd_(ymdKL_(new Date()), invoiceDueDays_()); }

/**
 * Due date (yyyy-MM-dd) of a quote's invoice. Due_Date is set when it is accepted. Invoices accepted
 * before due dates existed keep the "pay by" date already printed on them (the quotation's valid-until date).
 */
function invoiceDueYmd_(quote) {
  var due = normYmd_(quote.Due_Date instanceof Date ? ymdKL_(quote.Due_Date) : quote.Due_Date);
  if (due) return due;
  return ymdKL_(new Date(quoteExpiry_(quote).getTime() - 3600000));
}

/* ------------------------------ payment ledger ------------------------- */

var PAYMENT_TAB_ = 'Payments';
var PAYMENT_LEDGER_HEADERS_ = ['Payment_ID', 'Recorded_At', 'Event', 'Quote_ID', 'Invoice_No', 'Receipt_No', 'Customer_ID', 'Customer_Name', 'Method', 'Amount', 'Reference', 'Paid_At', 'Recorded_By'];

/** One row per payment event, kept apart from Quotations. Never throws. */
function logPayment_(quote, event, extra) {
  try {
    var x = extra || {};
    var sheet = getOrCreateTab_(PAYMENT_TAB_, PAYMENT_LEDGER_HEADERS_);
    appendObject_(sheet, {
      Payment_ID: 'PAY-' + Utilities.formatDate(new Date(), 'Asia/Kuala_Lumpur', 'yyMMdd') + '-' + Math.random().toString(36).slice(2, 7).toUpperCase(),
      Recorded_At: new Date(), Event: event, Quote_ID: quote.Quote_ID, Invoice_No: quote.Invoice_No || '', Receipt_No: event === 'Paid' ? (quote.Receipt_No || '') : '',
      Customer_ID: quote.Customer_ID || '', Customer_Name: quote.Customer_Name || '', Method: quote.Payment_Method || '',
      Amount: x.amount != null ? x.amount : (event === 'Paid' ? amountNumber_(quote.Amount_Paid || quote.Total) : amountNumber_(quote.Total)),
      Reference: quote.Payment_Ref || '', Paid_At: event === 'Paid' ? (asDate_(quote.Paid_At) || '') : '', Recorded_By: x.by || ''
    });
  } catch (ignore) {}
}

/** Creates the Payments tab and copies in payments recorded before it existed. Returns a short summary. */
function setupPaymentLedger_() {
  var sheet = getOrCreateTab_(PAYMENT_TAB_, PAYMENT_LEDGER_HEADERS_);
  var logged = {};
  sheetObjects_(PAYMENT_TAB_, 20000).forEach(function (r) { logged[r.Quote_ID + '|' + r.Event] = true; });
  var added = 0;
  sheetObjects_(CONFIG.TAB_QUOTES, 5000).reverse().forEach(function (q) {
    if (String(q.Accepted_At || '').trim() && !logged[q.Quote_ID + '|Invoice issued']) { logPayment_(q, 'Invoice issued', { by: 'Copied from Quotations' }); added++; }
    var event = q.Payment_Status === 'Paid' ? 'Paid' : (q.Payment_Status === 'Pending Verification' ? 'Claim to verify' : '');
    if (!event || logged[q.Quote_ID + '|' + event]) return;
    logPayment_(q, event, { by: 'Copied from Quotations' });
    added++;
  });
  sheet.setFrozenRows(1);
  return added ? added + ' earlier invoices and payments copied to the Payments tab.' : 'Payments tab ready.';
}


/* ------------------------------ customer messages ---------------------- */

function msgItems_(quote) {
  var lines = [];
  try { lines = JSON.parse(quote.Line_Items_JSON || '[]'); } catch (ignore) {}
  return lines.map(function (l) { var q = Number(l.quantity) || 1; return '• ' + String(l.description || 'Item') + (q > 1 ? ' × ' + q : ''); }).join('\n');
}

function msgMethods_() {
  var s = paySettings_(), m = [];
  if (s.duitnowEnabled) m.push('DuitNow QR');
  if (s.toyyibEnabled) m.push('online banking (FPX)');
  return m.length ? m.join(' or ') : 'the payment options on your page';
}

/** One wording for email and WhatsApp. kind: quotation | invoice | receipt. channel: email | whatsapp. */
function customerMessage_(quote, kind, channel) {
  var s = paySettings_(), brand = s.brand || 'ProEase Labs';
  var first = String(quote.Customer_Name || '').trim();
  var link = quoteLiveLink_(quote);
  var items = msgItems_(quote);
  var total = payMoney_(quote, amountNumber_(quote.Total));
  var until = formatDate_(new Date(quoteExpiry_(quote).getTime() - 3600000));
  var out = [(channel === 'email' ? 'Dear ' : 'Hi ') + (first || 'there') + ',', ''];
  if (kind === 'receipt') {
    out.push('Thank you! We have received your payment of ' + payMoney_(quote, amountNumber_(quote.Amount_Paid || quote.Total)) + ' for:', items, '');
    out.push(channel === 'email' ? 'Your receipt ' + (quote.Receipt_No || '') + ' is attached.' : 'Your receipt ' + (quote.Receipt_No || '') + ' is ready.');
    if (link) out.push('View or download it any time here:', link);
  } else if (kind === 'invoice') {
    out.push('Thank you for accepting our quotation. Here is your invoice ' + (quote.Invoice_No || 'INV-' + quote.Quote_ID) + ' for:', items, '', 'Amount due: ' + total, '');
    out.push('To pay, open your private link and choose ' + msgMethods_() + '. Your receipt is issued as soon as payment is confirmed.');
    if (link) out.push(link);
  } else {
    out.push('Thank you for choosing ' + brand + '! Here is your quotation ' + quote.Quote_ID + ' for:', items, '', 'Total: ' + total, '');
    out.push('To proceed, tap your private link to accept the quotation. Your invoice is issued straight away and you can pay by ' + msgMethods_() + '.');
    if (link) out.push(link);
    out.push('', 'This quotation is valid until ' + until + '.');
  }
  out.push('', 'Thank you for choosing ' + brand + '. We truly appreciate your business and are happy to help with any questions.');
  out.push('', channel === 'email' ? 'Warm regards,\n' + brand : '— ' + brand);
  return out.join('\n');
}

var FOLLOWUP_MESSAGE_DEFAULT_ = 'Hi {first_name}, just following up on our quotation {quote_no} for {total} from {brand}. Do you have any questions, or would you like any changes? When you are ready, you can accept it here: {link}\n\nRelated documents: {documents}. Valid until {valid_until}.';
var PAYMENT_REMINDER_DEFAULT_ = 'Hi {first_name}, a friendly reminder from {brand} that invoice {invoice_no} for {total} is due on {due_date}. You can pay here: {link}\n\nRelated documents: {documents}. Thank you!';

/** Quotation, invoice and request numbers that belong to this quote, for follow-up messages. */
function relatedDocuments_(quote) {
  var docs = ['quotation ' + quote.Quote_ID];
  if (quote.Accepted_At || quote.Invoice_No) docs.push('invoice ' + (quote.Invoice_No || 'INV-' + quote.Quote_ID));
  if (quote.Request_Reference) docs.push('request ' + String(quote.Request_Reference).replace(/^'/, ''));
  return docs.join(', ');
}

/** Fills a follow-up template. kind: 'followup' (quote not accepted) or 'reminder' (invoice not paid). */
function followUpText_(quote, kind, template, brand, link) {
  var first = String(quote.Customer_Name || '').replace(/^'/, '').trim();
  var values = {
    first_name: first.split(/\s+/)[0] || 'there', name: first || 'there', brand: brand || 'ProEase Labs',
    quote_no: quote.Quote_ID, invoice_no: quote.Invoice_No || 'INV-' + quote.Quote_ID, documents: relatedDocuments_(quote),
    total: payMoney_(quote, amountNumber_(quote.Total)), link: link || '',
    valid_until: formatDate_(new Date(quoteExpiry_(quote).getTime() - 3600000)),
    due_date: formatDate_(new Date(invoiceDueYmd_(quote) + 'T12:00:00+08:00'))
  };
  var text = String(template || '').trim() || (kind === 'reminder' ? PAYMENT_REMINDER_DEFAULT_ : FOLLOWUP_MESSAGE_DEFAULT_);
  text = text.replace(/\{(first_name|name|brand|quote_no|invoice_no|documents|total|link|valid_until|due_date)\}/g, function (_, k) { return values[k]; });
  if (!link) text = text.replace(/[^.!?\n]*:\s*(?=\n|$)/g, '').replace(/\n{3,}/g, '\n\n');
  return text.trim();
}

function adminQuoteMessage_(quoteId, kind) {
  var quote = loadQuote_(quoteId);
  if (!quote) throw new Error('Quotation not found. Save it first.');
  if (kind === 'followup' || kind === 'reminder') {
    var co = payCompany_() || {}, fu = customerForQuote_(quote);
    var tpl = kind === 'reminder' ? co.whatsapp_payment_reminder_message : co.whatsapp_followup_message;
    // Wording for this quotation's product, when one is set in Message_Templates; else the company default above.
    if (typeof regMessage_ === 'function') tpl = regMessage_(quote.Product_Slug, kind, tpl);
    return { ok: true, kind: kind, text: followUpText_(quote, kind, tpl, paySettings_().brand, quoteLiveLink_(quote)),
      phone: String(quote.Customer_Phone || '') || (fu && fu.Phone) || '', email: String(quote.Customer_Email || '') || (fu && fu.Email) || '', link: quoteLiveLink_(quote) };
  }
  var st = String(quote.Payment_Status || '');
  var k = ['quotation', 'invoice', 'receipt'].indexOf(kind) > -1 ? kind : (st === 'Paid' ? 'receipt' : (quote.Accepted_At ? 'invoice' : 'quotation'));
  var customer = customerForQuote_(quote);
  var phone = String(quote.Customer_Phone || '') || (customer && customer.Phone) || '';
  var email = String(quote.Customer_Email || '') || (customer && customer.Email) || '';
  // A draft opened in WhatsApp to send counts as sent, so it moves from Drafts to Sent in the console.
  if (k === 'quotation' && phone && !quote.Accepted_At && String(quote.Status || 'Draft') === 'Draft') {
    updateQuoteFields_(quote.Quote_ID, { Status: 'Shared on WhatsApp', Sent_At: new Date() });
  }
  return { ok: true, kind: k, text: customerMessage_(quote, k, 'whatsapp'), phone: phone, email: email, link: quoteLiveLink_(quote) };
}

/* ------------------------------ email helpers -------------------------- */

function payMoney_(quote, n) {
  var cur = String(quote.Currency || 'MYR').toUpperCase();
  return (cur === 'MYR' ? 'RM ' : cur + ' ') + Number(n || 0).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function payOwnerEmail_() {
  var company = payCompany_();
  return CONFIG.NOTIFY_EMAIL || company.contact_email || '';
}

function payNotifyOwner_(subject, text) {
  var to = payOwnerEmail_();
  if (!to) return;
  try { MailApp.sendEmail({ to: to, subject: '[ProEase Labs] ' + subject, body: text }); } catch (ignore) {}
}

function payEmailCustomer_(quote, type) {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(quote.Customer_Email || ''))) return;
  try {
    var s = paySettings_();
    var pdf = quotePdf_(quote, type, type === 'receipt' ? receiptInfoFor_(quote) : { payment: true });
    var link = s.pageUrl ? '\n\nPayment page: ' + s.pageUrl + '?q=' + encodeURIComponent(quote.Quote_ID) + '&t=' + quoteToken_(quote.Quote_ID) : '';
    MailApp.sendEmail({
      to: quote.Customer_Email,
      subject: (type === 'receipt' ? 'Your receipt ' : 'Your invoice ') + quote.Quote_ID + ' from ' + s.brand + (type === 'receipt' ? ' — thank you' : ''),
      body: customerMessage_(quote, type === 'receipt' ? 'receipt' : 'invoice', 'email'),
      attachments: [pdf]
    });
  } catch (ignore) {}
}

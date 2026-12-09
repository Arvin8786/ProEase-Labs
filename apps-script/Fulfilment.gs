/**
 * ProEase Labs - Fulfilment
 * -------------------------------------------------------------------------
 * When a quotation is paid on the ProEase Labs page, record the purchase in the
 * app that was bought (BijakTutor, FLbyMuhdIsa, ...).
 *
 * Rules live in the "Fulfilment_Rules" tab of the ProEase sheet, one row per product:
 *   Product_Name | Target_Type | Target | Tab | Secret | Enabled | Notes
 *   - Target_Type "sheet":   Target = the other spreadsheet's ID, Tab = tab to write to
 *   - Target_Type "webhook": Target = https URL of the app's endpoint, Secret = bearer token
 * A quotation line is matched to a rule when its description starts with / contains Product_Name
 * (e.g. "BijakTutor — Monthly" matches the BijakTutor rule; the rest becomes the Plan).
 *
 * Results are written to "Fulfilment_Log". A failure never blocks payment; use
 * ProEase CMS > Fulfilment: resend, or the admin "Send to app" button, to retry.
 * Sheet writes are de-duplicated by the ProEase_Ref column, so retries are safe.
 */

var FUL_RULES_TAB = 'Fulfilment_Rules', FUL_LOG_TAB = 'Fulfilment_Log';
var FUL_RULE_HEADERS = ['Product_Name', 'Target_Type', 'Target', 'Tab', 'Secret', 'Enabled', 'Notes'];
var FUL_LOG_HEADERS = ['Time', 'Quote_ID', 'Receipt_No', 'Product', 'Target_Type', 'Result', 'Detail'];
var FUL_STANDARD_COLUMNS = ['Purchased_At', 'Customer_Name', 'Email', 'Phone', 'Company', 'Product', 'Plan', 'Quantity', 'Amount', 'Currency', 'Payment_Method', 'Payment_Ref', 'Quote_ID', 'Invoice_No', 'Receipt_No', 'Status', 'Source', 'ProEase_Ref'];

/** Header aliases (matched after lower-casing and removing spaces/punctuation). */
var FUL_ALIASES = {
  purchasedAt: ['purchasedat', 'paidat', 'paiddate', 'purchasedate', 'date', 'timestamp', 'createdat'],
  name: ['customername', 'name', 'fullname', 'customer', 'clientname'],
  email: ['email', 'emailaddress', 'customeremail'],
  phone: ['phone', 'phonenumber', 'whatsapp', 'mobile', 'contact', 'customerphone'],
  company: ['company', 'companyname', 'business'],
  product: ['product', 'productname', 'item', 'app'],
  plan: ['plan', 'tier', 'package', 'subscription', 'planname'],
  quantity: ['quantity', 'qty'],
  amount: ['amount', 'amountpaid', 'price', 'total'],
  currency: ['currency'],
  method: ['paymentmethod', 'method'],
  paymentRef: ['paymentref', 'paymentreference', 'reference', 'transactionref'],
  quoteId: ['quoteid', 'quotation', 'quotationid'],
  invoiceNo: ['invoiceno', 'invoice', 'invoicenumber'],
  receiptNo: ['receiptno', 'receipt', 'receiptnumber'],
  status: ['status'],
  source: ['source'],
  ref: ['proeaseref', 'proeaserefid', 'externalref']
};

function fulfilmentSetup() {
  getOrCreateTab_(FUL_LOG_TAB, FUL_LOG_HEADERS);
  var rules = getOrCreateTab_(FUL_RULES_TAB, FUL_RULE_HEADERS);
  if (rules.getLastRow() < 2) {
    [['BijakTutor', 'sheet', '', 'ProEase_Purchases', '', 'FALSE', 'Paste the BijakTutor spreadsheet ID in Target, then set Enabled to TRUE.'],
     ['FLbyMuhdIsa', 'sheet', '', 'ProEase_Purchases', '', 'FALSE', 'Paste the FLbyMuhdIsa spreadsheet ID in Target, then set Enabled to TRUE.']
    ].forEach(function (r) { rules.appendRow(r); });
  }
  try { SpreadsheetApp.getUi().alert('Fulfilment tabs are ready.\n\n1. Open Fulfilment_Rules.\n2. For each app, paste its spreadsheet ID (the long text between /d/ and /edit in its URL) in Target and set Enabled to TRUE.\n3. Share that spreadsheet with the Google account that owns this script (Editor).\n\nPaid purchases are then written to the ProEase_Purchases tab of that sheet.'); } catch (ignore) {}
}

function fulNorm_(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, ''); }

function fulLog_(quote, product, type, result, detail) {
  try {
    var sheet = getOrCreateTab_(FUL_LOG_TAB, FUL_LOG_HEADERS);
    sheet.appendRow([new Date(), quote.Quote_ID, quote.Receipt_No || '', product, type, result, safeCell_(String(detail || '').slice(0, 300))]);
  } catch (ignore) {}
}

function fulRules_() {
  return sheetObjects_(FUL_RULES_TAB, 200).filter(function (r) {
    return String(r.Enabled).toUpperCase() === 'TRUE' && String(r.Product_Name || '').trim() && String(r.Target || '').trim();
  });
}

/** Splits "BijakTutor — Monthly" into the plan text after the product name. */
function fulPlan_(description, productName) {
  var d = String(description || '').trim();
  var i = d.toLowerCase().indexOf(String(productName).toLowerCase());
  var rest = i === -1 ? d : d.slice(i + String(productName).length);
  return rest.replace(/^[\s\-–—:·|]+/, '').trim();
}

/** Writes this paid quotation to every matching app. Never throws. Returns a short summary. */
function fulfilQuote_(quoteId) {
  var summary = { sent: 0, skipped: 0, failed: 0 };
  var quote;
  try { quote = loadQuote_(quoteId); } catch (e) { return summary; }
  if (!quote || String(quote.Payment_Status) !== 'Paid') return summary;
  var rules = fulRules_();
  if (!rules.length) return summary;
  var lines = [];
  try { lines = JSON.parse(quote.Line_Items_JSON || '[]'); } catch (ignore) {}
  lines.forEach(function (line, idx) {
    var desc = String(line.description || '');
    var rule = null;
    rules.forEach(function (r) { if (!rule && desc.toLowerCase().indexOf(String(r.Product_Name).trim().toLowerCase()) !== -1) rule = r; });
    if (!rule) return;
    var qty = Number(line.quantity) || 1;
    var rec = {
      purchasedAt: quote.Paid_At || new Date().toISOString(),
      name: quote.Customer_Name || '', email: quote.Customer_Email || '', phone: quote.Customer_Phone || '', company: quote.Customer_Company || '',
      product: String(rule.Product_Name).trim(), plan: fulPlan_(desc, rule.Product_Name), description: desc, quantity: qty,
      amount: cents_(qty * Number(line.unitPrice || 0)), currency: String(quote.Currency || 'MYR'),
      method: quote.Payment_Method || '', paymentRef: String(quote.Payment_Ref || '').replace(/^'/, ''),
      quoteId: quote.Quote_ID, invoiceNo: quote.Invoice_No || '', receiptNo: quote.Receipt_No || '', status: 'Active', source: 'ProEase Labs',
      ref: (quote.Receipt_No || quote.Quote_ID) + '|' + (idx + 1)
    };
    var type = /^webhook$/i.test(String(rule.Target_Type)) ? 'webhook' : 'sheet';
    try {
      var result = type === 'webhook' ? fulWebhook_(rule, rec) : fulSheet_(rule, rec);
      if (result === 'duplicate') { summary.skipped++; fulLog_(quote, rec.product, type, 'SKIPPED', 'Already recorded (' + rec.ref + ')'); }
      else { summary.sent++; fulLog_(quote, rec.product, type, 'OK', rec.plan || rec.description); }
    } catch (err) {
      summary.failed++;
      fulLog_(quote, rec.product, type, 'ERROR', String(err && err.message || err));
    }
  });
  return summary;
}

function fulSheet_(rule, rec) {
  var id = String(rule.Target).trim();
  var ss;
  try { ss = SpreadsheetApp.openById(id); } catch (e) { throw new Error('Cannot open the target spreadsheet. Check the ID and share it with the account that owns this script (Editor).'); }
  var tabName = String(rule.Tab || '').trim() || 'ProEase_Purchases';
  var sheet = ss.getSheetByName(tabName) || ss.insertSheet(tabName);
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, FUL_STANDARD_COLUMNS.length).setValues([FUL_STANDARD_COLUMNS]).setFontWeight('bold');
    if (sheet.setFrozenRows) sheet.setFrozenRows(1);
  }
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0].map(function (h) { return String(h).trim(); });
  var keyFor = function (h) {
    var n = fulNorm_(h), found = '';
    Object.keys(FUL_ALIASES).forEach(function (k) { if (!found && FUL_ALIASES[k].indexOf(n) !== -1) found = k; });
    return found;
  };
  var refCol = -1;
  headers.forEach(function (h, i) { if (keyFor(h) === 'ref') refCol = i; });
  if (refCol === -1) {
    sheet.getRange(1, headers.length + 1).setValue('ProEase_Ref');
    headers.push('ProEase_Ref'); refCol = headers.length - 1;
  }
  if (sheet.getLastRow() > 1) {
    var refs = sheet.getRange(2, refCol + 1, sheet.getLastRow() - 1, 1).getDisplayValues();
    for (var i = 0; i < refs.length; i++) if (String(refs[i][0]) === rec.ref) return 'duplicate';
  }
  var matched = 0;
  var row = headers.map(function (h) {
    var k = keyFor(h);
    if (!k) return '';
    matched++;
    var v = rec[k];
    if (k === 'purchasedAt' && v) { var d = new Date(v); return isNaN(d.getTime()) ? v : d; }
    return v == null ? '' : v;
  });
  if (matched < 2) throw new Error('The target tab has no recognisable columns (e.g. Customer_Name, Email, Product). Use a tab named ProEase_Purchases or add those headers.');
  sheet.appendRow(row.map(function (v) { return v instanceof Date ? v : safeCell_(v); }));
  return 'ok';
}

function fulWebhook_(rule, rec) {
  var url = String(rule.Target).trim();
  if (!/^https:\/\//i.test(url)) throw new Error('Webhook Target must be an https:// URL.');
  var secret = String(rule.Secret || '').trim();
  var res = UrlFetchApp.fetch(url, {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true, followRedirects: true,
    headers: secret ? { Authorization: 'Bearer ' + secret } : {},
    payload: JSON.stringify({ event: 'purchase.paid', secret: secret, record: rec })
  });
  var code = res.getResponseCode();
  if (code < 200 || code >= 300) throw new Error('Webhook answered HTTP ' + code + '.');
  return 'ok';
}

/** Admin button / menu: resend one paid quotation to its apps. */
function adminFulfil_(quoteId) {
  var quote = loadQuote_(String(quoteId || ''));
  if (!quote) throw new Error('Quotation not found.');
  if (String(quote.Payment_Status) !== 'Paid') throw new Error('Only paid quotations can be sent to an app.');
  var s = fulfilQuote_(quote.Quote_ID);
  if (!fulRules_().length) return { ok: true, message: 'No enabled fulfilment rules. Fill Fulfilment_Rules first (menu: ProEase CMS > Fulfilment setup).' };
  return { ok: true, message: 'Sent ' + s.sent + ', already there ' + s.skipped + ', failed ' + s.failed + (s.failed ? '. See the Fulfilment_Log tab.' : '.') };
}

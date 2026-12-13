/**
 * ProEase Labs - shared customer list
 * -----------------------------------
 * Every record that names a customer (website enquiry, enquiry added by hand, intake form,
 * quotation, accepted quotation) is matched to one row in the Customers tab:
 *   1. the Customer_ID picked in the admin console, if it exists
 *   2. the same email address (ignoring case)
 *   3. the same phone number (last 9 digits, so 012-345 6789 = +60 12-345 6789)
 *   4. the same name, only when neither side has an email or phone
 * No match makes a new customer with the next ID (CUS-0001, CUS-0002...). The ID is written
 * on the enquiry, intake form or quotation as Customer_ID.
 *
 * Customer_Type is kept up to date:
 *   Enquiry             only enquired so far (website or added by hand), or was only sent a form link
 *   Prospect            filled in and sent back an intake form, or was given a quotation; nothing accepted yet
 *   Customer            one accepted quotation
 *   Repeating customer  two or more accepted quotations
 *
 * Existing Customers columns are kept; the extra ones are appended on the right.
 */

var CUSTOMER_EXTRA_HEADERS_ = ['Customer_Type', 'Accepted_Quotes', 'Sources', 'Last_Activity'];
var CUSTOMER_TYPES_ = ['Enquiry', 'Prospect', 'Customer', 'Repeating customer'];
/** Sources that make someone more than an enquiry. 'Intake form sent' (link only) does not count. */
var PROSPECT_SOURCES_ = ['Intake form filled', 'Quotation', 'Accepted quotation'];

function customerHeaders_() { return SEED.customerHeaders.concat(CUSTOMER_EXTRA_HEADERS_); }
function customerSheet_() { return getOrCreateTab_(CONFIG.TAB_CUSTOMERS, customerHeaders_()); }
/** Tab headers plus Customer_ID (added on the right if missing). */
function withCustomerId_(headers) { return headers.indexOf('Customer_ID') === -1 ? headers.concat(['Customer_ID']) : headers; }

function customerTypeFor_(acceptedCount, sources) {
  var n = Number(acceptedCount) || 0;
  if (n >= 2) return 'Repeating customer';
  if (n === 1) return 'Customer';
  var list = String(sources || '').split('|').map(function (s) { return s.trim(); });
  return list.some(function (s) { return PROSPECT_SOURCES_.indexOf(s) > -1; }) ? 'Prospect' : 'Enquiry';
}

function custEmail_(v) { return String(v == null ? '' : v).replace(/^'/, '').trim().toLowerCase(); }
function custText_(v) { return String(v == null ? '' : v).replace(/^'(?=[=+\-@])/, '').trim(); }

/** Index of the matching customer in list, or -1. info: { customerId, name, email, phone }. */
function customerMatchIndex_(list, info) {
  var id = custText_(info.customerId).toUpperCase(), email = custEmail_(info.email), phone = phoneKey_(info.phone), name = custText_(info.name).toLowerCase();
  var i;
  if (id) for (i = 0; i < list.length; i++) if (String(list[i].Customer_ID || '').toUpperCase() === id) return i;
  if (email) for (i = 0; i < list.length; i++) if (custEmail_(list[i].Email) === email) return i;
  if (phone) for (i = 0; i < list.length; i++) if (phoneKey_(list[i].Phone) === phone) return i;
  if (name && !email && !phone) {
    for (i = 0; i < list.length; i++) {
      if (!custEmail_(list[i].Email) && !phoneKey_(list[i].Phone) && custText_(list[i].Name).toLowerCase() === name) return i;
    }
  }
  return -1;
}

/** Next CUS-0001 style number. Older random IDs (CUS-1A2B3C4D) are left as they are and ignored here. */
function nextCustomerId_(list) {
  var max = 0;
  list.forEach(function (c) { var m = /^CUS-(\d{1,6})$/.exec(String(c.Customer_ID || '')); if (m) max = Math.max(max, Number(m[1])); });
  var n = String(max + 1);
  while (n.length < 4) n = '0' + n;
  return 'CUS-' + n;
}

/**
 * Pure merge used by syncCustomer_ and the backfill. Fills empty details, never blanks a field,
 * notes the source. Returns { customer, created, changed }.
 */
function customerUpsert_(list, info, now) {
  var idx = customerMatchIndex_(list, info), created = false, c;
  var name = cleanText_(custText_(info.name), 140), company = cleanText_(custText_(info.company), 160);
  var email = cleanText_(custEmail_(info.email), 160), phone = cleanText_(custText_(info.phone), 50), address = cleanText_(custText_(info.address), 400);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) email = '';
  if (idx === -1) {
    if (!name && !email && !phone) return { customer: null, created: false, changed: false };
    c = { Customer_ID: nextCustomerId_(list), Name: name || email || phone, Company: company, Email: email, Phone: phone, Address: address, Notes: '',
      Status: 'Active', Created_At: now, Updated_At: now, Customer_Type: '', Accepted_Quotes: 0, Sources: '', Last_Activity: now };
    list.push(c);
    created = true;
  } else c = list[idx];
  var changed = created;
  function fill(key, value) { if (value && !custText_(c[key])) { c[key] = value; changed = true; } }
  fill('Name', name); fill('Company', company); fill('Email', email); fill('Phone', phone); fill('Address', address);
  var source = cleanText_(info.source, 60);
  if (source) {
    var sources = String(c.Sources || '').split('|').map(function (s) { return s.trim(); }).filter(Boolean);
    if (sources.indexOf(source) === -1) { sources.push(source); c.Sources = sources.join(' | '); changed = true; }
  }
  if (info.when) c.Last_Activity = info.when; else if (!created) c.Last_Activity = now;
  var type = customerTypeFor_(c.Accepted_Quotes, c.Sources);
  if (c.Customer_Type !== type) { c.Customer_Type = type; changed = true; }
  if (!created) { c.Updated_At = now; changed = true; }
  return { customer: c, created: created, changed: changed };
}

/** Accepted quotations for one customer (by Customer_ID, or by contact details for older rows). */
function acceptedCountFor_(customer, quotes) {
  var email = custEmail_(customer.Email), phone = phoneKey_(customer.Phone), id = String(customer.Customer_ID || '');
  return quotes.filter(function (q) {
    if (!q.Accepted_At && String(q.Payment_Status) !== 'Paid') return false;
    if (q.Customer_ID) return String(q.Customer_ID) === id;
    return (email && custEmail_(q.Customer_Email) === email) || (phone && phoneKey_(q.Customer_Phone) === phone);
  }).length;
}

function loadCustomers_() {
  var sheet = customerSheet_();
  var list = [];
  if (sheet.getLastRow() >= 2) {
    var values = sheet.getRange(1, 1, sheet.getLastRow(), sheet.getLastColumn()).getDisplayValues();
    var headers = values.shift();
    values.forEach(function (row, i) {
      var c = { _row: i + 2 };
      headers.forEach(function (h, j) { if (h) c[h] = row[j]; });
      list.push(c);
    });
  }
  return { sheet: sheet, list: list };
}

function saveCustomerRow_(sheet, c) {
  var out = {};
  Object.keys(c).forEach(function (k) { if (k !== '_row') out[k] = c[k]; });
  if (c._row) writeObjectRow_(sheet, c._row, out);
  else { appendObject_(sheet, out); c._row = sheet.getLastRow(); }
}

/**
 * Adds or updates the customer behind a record and returns its Customer_ID ('' if there is
 * nothing to go on). Never throws: a customer-list problem must not stop an enquiry or quote.
 * info: { customerId, name, company, email, phone, address, source }.
 */
function syncCustomer_(info) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    var data = loadCustomers_();
    var res = customerUpsert_(data.list, info || {}, new Date());
    if (!res.customer) return '';
    var quotes = sheetObjects_(CONFIG.TAB_QUOTES, 5000);
    var count = acceptedCountFor_(res.customer, quotes);
    res.customer.Accepted_Quotes = count;
    res.customer.Customer_Type = customerTypeFor_(count, res.customer.Sources);
    saveCustomerRow_(data.sheet, res.customer);
    return res.customer.Customer_ID;
  } catch (err) {
    try { Logger.log('syncCustomer_: ' + (err && err.message || err)); } catch (ignore) {}
    return '';
  } finally {
    try { lock.releaseLock(); } catch (ignore) {}
  }
}

/** Writes Customer_ID on one row of a tab, found by its key column. */
function stampCustomerId_(tabName, keyColumn, key, customerId) {
  if (!customerId || !key) return;
  var sheet = ss_().getSheetByName(tabName);
  if (!sheet) return;
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0];
  var col = headers.indexOf('Customer_ID') + 1;
  if (!col) { col = headers.length + 1; sheet.getRange(1, col, 1, 1).setValues([['Customer_ID']]).setFontWeight('bold').setBackground('#1e1b4b').setFontColor('#ffffff'); }
  var row = findRowByValue_(sheet, keyColumn, key);
  if (row) sheet.getRange(row, col).setValue(customerId);
}

/** After a quote is accepted or paid: refresh that customer's type. */
function syncCustomerForQuote_(quoteId, source) {
  try {
    var q = findQuote_(quoteId);
    if (!q) return '';
    var id = syncCustomer_({ customerId: q.Customer_ID, name: q.Customer_Name, company: q.Customer_Company, email: q.Customer_Email, phone: q.Customer_Phone, source: source || 'Accepted quotation' });
    if (id && id !== q.Customer_ID) stampCustomerId_(CONFIG.TAB_QUOTES, 'Quote_ID', quoteId, id);
    return id;
  } catch (ignore) { return ''; }
}

/** Customer details from submitted intake answers (falls back to what the owner typed when sending). */
function intakeCustomerInfo_(rec) {
  var filled = !!String(rec.Submitted_At || '').trim() || String(rec.Status || '') === 'Submitted';
  var a = {};
  try { a = (JSON.parse(String(rec.Answers_JSON || '{}')) || {}).answers || {}; } catch (ignore) {}
  return {
    customerId: rec.Customer_ID, name: a.q_your_name || rec.Customer_Name, company: a.q_business_name || '',
    email: a.q_email || rec.Customer_Email, phone: a.q_phone || rec.Customer_Phone, source: filled ? 'Intake form filled' : 'Intake form sent'
  };
}

/**
 * Builds or refreshes the whole Customers list from enquiries, intake forms and quotations, oldest
 * first, and writes Customer_ID on every record that lacks one. Safe to run again. Run from
 * setupSheets() or the admin console (Customers > Rebuild from records).
 */
function rebuildCustomers_() {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var data = loadCustomers_(), now = new Date(), touched = {};
    function rows(tabName, headers) {
      var sheet = ss_().getSheetByName(tabName);
      if (!sheet || sheet.getLastRow() < 2) return { sheet: sheet, list: [] };
      if (headers) sheet = getOrCreateTab_(tabName, headers);
      var values = sheet.getRange(1, 1, sheet.getLastRow(), sheet.getLastColumn()).getDisplayValues();
      var head = values.shift();
      return { sheet: sheet, head: head, list: values.map(function (r, i) { var o = { _row: i + 2 }; head.forEach(function (h, j) { if (h) o[h] = r[j]; }); return o; }) };
    }
    var events = [];
    var enq = rows(CONFIG.TAB_ENQUIRIES, withCustomerId_(SEED.enquiryHeaders));
    enq.list.forEach(function (r) {
      events.push({ t: Date.parse(r.Timestamp) || 0, tab: enq, rec: r, info: { customerId: r.Customer_ID, name: r.Name, company: r.Company, email: r.Email, phone: r.Phone_WhatsApp,
        source: /^Manual: /.test(r.Source_Page || '') ? 'Enquiry (added by hand)' : 'Website enquiry', when: r.Timestamp } });
    });
    if (typeof INTAKE_ !== 'undefined') {
      var intake = rows(INTAKE_.TAB_REQUESTS, typeof INTAKE_REQUEST_HEADERS_ !== 'undefined' ? INTAKE_REQUEST_HEADERS_ : null);
      intake.list.forEach(function (r) {
        if (r.Status === 'Deleted') return;
        var info = intakeCustomerInfo_(r); info.when = r.Submitted_At || r.Created_At;
        events.push({ t: Date.parse(r.Created_At) || 0, tab: intake, rec: r, info: info });
      });
    }
    var quotes = rows(CONFIG.TAB_QUOTES, withCustomerId_(SEED.quoteHeaders));
    quotes.list.forEach(function (q) {
      events.push({ t: Date.parse(q.Created_At) || 0, tab: quotes, rec: q, info: { customerId: q.Customer_ID, name: q.Customer_Name, company: q.Customer_Company, email: q.Customer_Email, phone: q.Customer_Phone,
        source: q.Accepted_At ? 'Accepted quotation' : 'Quotation', when: q.Accepted_At || q.Created_At } });
    });
    events.sort(function (a, b) { return a.t - b.t; });
    var stamped = 0;
    events.forEach(function (ev) {
      var res = customerUpsert_(data.list, ev.info, now);
      if (!res.customer) return;
      touched[res.customer.Customer_ID] = res.customer;
      if (String(ev.rec.Customer_ID || '') !== res.customer.Customer_ID) {
        var col = ev.tab.sheet.getRange(1, 1, 1, ev.tab.sheet.getLastColumn()).getDisplayValues()[0].indexOf('Customer_ID') + 1;
        if (col) { ev.tab.sheet.getRange(ev.rec._row, col).setValue(res.customer.Customer_ID); ev.rec.Customer_ID = res.customer.Customer_ID; stamped++; }
      }
    });
    var counts = { Enquiry: 0, Prospect: 0, Customer: 0, 'Repeating customer': 0 };
    data.list.forEach(function (c) {
      var n = acceptedCountFor_(c, quotes.list), type = customerTypeFor_(n, c.Sources);
      if (String(c.Accepted_Quotes) !== String(n) || c.Customer_Type !== type) touched[c.Customer_ID] = c;
      c.Accepted_Quotes = n; c.Customer_Type = type;
      counts[c.Customer_Type]++;
    });
    Object.keys(touched).forEach(function (id) { saveCustomerRow_(data.sheet, touched[id]); });
    return { ok: true, customers: data.list.length, stamped: stamped, counts: counts,
      message: data.list.length + ' customers (' + counts.Enquiry + ' enquiries, ' + counts.Prospect + ' prospects, ' + counts.Customer + ' customers, ' + counts['Repeating customer'] + ' repeating). ' + stamped + ' records tagged with a customer ID.' };
  } finally {
    try { lock.releaseLock(); } catch (ignore) {}
  }
}

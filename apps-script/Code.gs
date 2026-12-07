/**
 * ProEase Labs - Google Sheets Headless CMS + Lead Capture
 * ---------------------------------------------------------
 * Paste this file (Code.gs) and Seed.gs into Extensions > Apps Script of the
 * Google Sheet that powers the portal, then:
 *   1. Run setupSheets() once (creates missing tabs and preserves sheet content).
 *   2. Deploy > New deployment > Web app
 *        Execute as: Me      Who has access: Anyone
 *   3. Copy the /exec URL into assets/js/config.js (API_URL).
 *
 *   GET  {url}               -> { ok, company, products, inquiryCategories, updatedAt }
 *   GET  {url}?fresh=1       -> same, bypassing the server cache
 *   GET  {url}?action=ping   -> { ok:true }
 *   POST {url}  body = JSON (Content-Type: text/plain) -> saves a row to Enquiries_&_Requests
 *
 * Only public commercial content lives in this sheet. No product source code,
 * credentials or private repository details should ever be placed here.
 */

var CONFIG = {
  // Leave blank when the script is bound to the sheet (recommended).
  SPREADSHEET_ID: '',
  TAB_COMPANY: 'Company_Profile',
  TAB_PRODUCTS: 'Products',
  TAB_ENQUIRIES: 'Enquiries_&_Requests',
  TAB_QUOTES: 'Quotations',
  TAB_PROJECTS: 'Project_Links',
  TAB_FEATURES: 'Website_Features',
  TAB_USERS: 'Internal_Users',
  CACHE_KEY: 'proease_cms_v1',
  CACHE_SECONDS: 300,            // 5 min server cache; cleared automatically on edit
  NOTIFY_EMAIL: '',              // optional: email address to alert on every new enquiry
  MAX_FIELD_LENGTH: 4000,
  DUPLICATE_WINDOW_SECONDS: 30   // same email + same category within this window is ignored
};

/* ============================== HTTP ============================== */

function doGet(e) {
  var p = (e && e.parameter) || {};
  try {
    if (p.action === 'ping') return json_({ ok: true, time: new Date().toISOString() });
    var data = getCms_(p.fresh === '1');
    return json_(data);
  } catch (err) {
    return json_({ ok: false, error: 'CMS_READ_FAILED', message: String(err && err.message || err) });
  }
}

function doPost(e) {
  var incoming = parseBody_(e);
  if (incoming.action === 'adminLogin') return adminLogin_(incoming);
  if (incoming.action === 'workerLogin') return workerLogin_(incoming);
  if (incoming.action && incoming.action.indexOf('admin') === 0) {
    var session = requireSession_(incoming.token);
    if (!session) return json_({ ok: false, error: 'UNAUTHORIZED' });
    if (incoming.action === 'adminWorkerChangePassword') return changeWorkerPassword_(session, incoming.token, incoming.newPassword);
    if (session.mustChangePassword) return json_({ ok: false, error: 'PASSWORD_CHANGE_REQUIRED' });
    if (session.role === 'worker' && incoming.action !== 'adminData') return json_({ ok: false, error: 'FORBIDDEN' });
    if (ownerOnlyAction_(incoming.action) && session.role !== 'owner') return json_({ ok: false, error: 'FORBIDDEN' });
    incoming.sessionRole = session.role;
    incoming.sessionEmail = session.email;
    try { return json_(adminAction_(incoming)); }
    catch (adminErr) { return json_({ ok: false, error: 'ADMIN_ACTION_FAILED', message: String(adminErr && adminErr.message || adminErr) }); }
  }
  var lock = LockService.getScriptLock();
  try {
    var body = incoming;

    // Honeypot: real visitors never fill the hidden "website" field.
    if (body.website) return json_({ ok: true, reference: 'PEL-OK' });

    var lead = cleanLead_(body);
    var problems = validateLead_(lead);
    if (problems.length) return json_({ ok: false, error: 'VALIDATION', fields: problems });

    var cache = CacheService.getScriptCache();
    var dupKey = 'dup_' + Utilities.base64EncodeWebSafe(
      Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, (lead.email || lead.phone) + '|' + lead.category + '|' + lead.product)
    );
    var dupRef = cache.get(dupKey);
    if (dupRef) return json_({ ok: true, reference: dupRef, duplicate: true });

    lock.waitLock(10000);
    var sheet = getOrCreateTab_(CONFIG.TAB_ENQUIRIES, SEED.enquiryHeaders);
    var reference = makeReference_();
    var now = new Date();

    var record = {
      Timestamp: now,
      Reference: reference,
      Name: lead.name,
      Company: lead.company,
      Email: lead.email,
      Phone_WhatsApp: lead.phone,
      Inquiry_Category: lead.category,
      Selected_Product: lead.product,
      Selected_Plan: lead.plan,
      Budget: lead.budget,
      Timeline: lead.timeline,
      Requested_Features: lead.requestedFeatures,
      Message_Requirements: lead.message,
      Source_Page: lead.page,
      Referrer: lead.referrer,
      UTM: lead.utm,
      User_Agent: lead.userAgent,
      Status: 'New',
      Follow_Up_Notes: ''
    };

    // Write by header name so columns can be re-ordered or added in the sheet.
    var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    var row = headers.map(function (h) {
      var v = record.hasOwnProperty(h) ? record[h] : '';
      return (v instanceof Date) ? v : safeCell_(v);
    });
    sheet.appendRow(row);
    lock.releaseLock();

    cache.put(dupKey, reference, CONFIG.DUPLICATE_WINDOW_SECONDS);
    notify_(record);

    return json_({ ok: true, reference: reference });
  } catch (err) {
    try { lock.releaseLock(); } catch (ignore) {}
    return json_({ ok: false, error: 'SAVE_FAILED', message: String(err && err.message || err) });
  }
}

/* ============================== ADMIN & QUOTATIONS ============================== */

/** Called manually by the sheet owner. The password is hashed; it is never kept in source. */
function configureAdminPassword() {
  var ui = SpreadsheetApp.getUi();
  var first = ui.prompt('Set admin password', 'Choose a password with at least 12 characters.', ui.ButtonSet.OK_CANCEL);
  if (first.getSelectedButton() !== ui.Button.OK) return;
  var password = first.getResponseText();
  if (password.length < 12) {
    ui.alert('Use at least 12 characters, then run this again.');
    return;
  }
  var second = ui.prompt('Confirm admin password', 'Enter the same password again.', ui.ButtonSet.OK_CANCEL);
  if (second.getSelectedButton() !== ui.Button.OK || second.getResponseText() !== password) {
    ui.alert('Passwords did not match. Nothing was changed.');
    return;
  }
  var salt = Utilities.getUuid() + Utilities.getUuid();
  PropertiesService.getScriptProperties().setProperties({
    ADMIN_PASSWORD_SALT: salt,
    ADMIN_PASSWORD_HASH: passwordHash_(password, salt),
    ADMIN_SESSION_VERSION: Utilities.getUuid()
  });
  CacheService.getScriptCache().removeAll(['admin_login_failures']);
  ui.alert('Admin password saved. Open /admin.html to sign in.');
}

function adminLogin_(body) {
  var cache = CacheService.getScriptCache();
  if (cache.get('admin_login_locked')) return json_({ ok: false, error: 'TRY_LATER' });
  var props = PropertiesService.getScriptProperties();
  var salt = props.getProperty('ADMIN_PASSWORD_SALT');
  var saved = props.getProperty('ADMIN_PASSWORD_HASH');
  if (!salt || !saved) return json_({ ok: false, error: 'ADMIN_NOT_CONFIGURED' });

  if (passwordHash_(String(body.password || ''), salt) !== saved) {
    var failures = Number(cache.get('admin_login_failures') || 0) + 1;
    cache.put('admin_login_failures', String(failures), 900);
    if (failures >= 8) cache.put('admin_login_locked', '1', 900);
    return json_({ ok: false, error: failures >= 8 ? 'TRY_LATER' : 'INVALID_LOGIN' });
  }

  cache.removeAll(['admin_login_failures', 'admin_login_locked']);
  var token = Utilities.getUuid() + Utilities.getUuid() + Utilities.getUuid();
  var version = props.getProperty('ADMIN_SESSION_VERSION') || '';
  cache.put(sessionCacheKey_(token, salt, version), JSON.stringify({ role: 'owner', email: 'owner', mustChangePassword: false }), 21600);
  return json_({ ok: true, token: token, expiresIn: 21600 });
}

function requireSession_(token) {
  if (!token) return null;
  var props = PropertiesService.getScriptProperties();
  var salt = props.getProperty('ADMIN_PASSWORD_SALT'), version = props.getProperty('ADMIN_SESSION_VERSION') || '';
  if (!salt) return null;
  var cached = CacheService.getScriptCache().get(sessionCacheKey_(String(token), salt, version));
  if (!cached) return null;
  var session;
  try { session = JSON.parse(cached); } catch (ignore) { session = { role: 'owner', email: 'owner', mustChangePassword: false }; }
  if (session.role === 'worker') {
    var user = findWorkerByEmail_(session.email);
    if (!user || String(user.Status).toLowerCase() !== 'active' || user.Session_Version !== session.sessionVersion) return null;
    session.mustChangePassword = String(user.Must_Change_Password).toUpperCase() === 'TRUE';
  }
  return session;
}

function ownerOnlyAction_(action) {
  return ['adminProjectSave', 'adminUserSave', 'adminFeatureSave', 'adminRequestUpdate', 'adminQuoteSave', 'adminQuotePdf', 'adminQuoteDocument', 'adminQuoteEmail'].indexOf(action) !== -1;
}

function workerLogin_(body) {
  var email = cleanText_(body.email, 160).toLowerCase();
  var failKey = 'worker_fail_' + Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, email));
  var cache = CacheService.getScriptCache();
  if (cache.get(failKey + '_locked')) return json_({ ok: false, error: 'TRY_LATER' });
  var user = findWorkerByEmail_(email);
  var code = String(body.password || '');
  if (!user || String(user.Status).toLowerCase() !== 'active' || passwordHash_(code, user.Password_Salt || '') !== user.Password_Hash) {
    var failures = Number(cache.get(failKey) || 0) + 1;
    cache.put(failKey, String(failures), 900);
    if (failures >= 8) cache.put(failKey + '_locked', '1', 900);
    return json_({ ok: false, error: failures >= 8 ? 'TRY_LATER' : 'INVALID_LOGIN' });
  }
  cache.removeAll([failKey, failKey + '_locked']);
  var usersSheet = ss_().getSheetByName(CONFIG.TAB_USERS);
  setUserField_(usersSheet, findRowByValue_(usersSheet, 'Email', email), 'Last_Login_At', new Date());
  var props = PropertiesService.getScriptProperties();
  var token = Utilities.getUuid() + Utilities.getUuid() + Utilities.getUuid();
  var ownerSalt = props.getProperty('ADMIN_PASSWORD_SALT') || '';
  var ownerVersion = props.getProperty('ADMIN_SESSION_VERSION') || '';
  var mustChange = String(user.Must_Change_Password).toUpperCase() === 'TRUE';
  cache.put(sessionCacheKey_(token, ownerSalt, ownerVersion), JSON.stringify({
    role: 'worker', email: email, mustChangePassword: mustChange, sessionVersion: user.Session_Version
  }), 21600);
  return json_({ ok: true, token: token, role: 'worker', email: email, displayName: user.Display_Name || '', mustChangePassword: mustChange, expiresIn: 21600 });
}

function changeWorkerPassword_(session, token, newPassword) {
  if (session.role !== 'worker') return json_({ ok: false, error: 'FORBIDDEN' });
  var password = String(newPassword || '');
  if (password.length < 12) return json_({ ok: false, error: 'WEAK_PASSWORD' });
  var sheet = ss_().getSheetByName(CONFIG.TAB_USERS);
  var row = findRowByValue_(sheet, 'Email', session.email);
  if (!row) return json_({ ok: false, error: 'UNAUTHORIZED' });
  var salt = Utilities.getUuid() + Utilities.getUuid();
  var version = Utilities.getUuid();
  setUserField_(sheet, row, 'Password_Salt', salt);
  setUserField_(sheet, row, 'Password_Hash', passwordHash_(password, salt));
  setUserField_(sheet, row, 'Must_Change_Password', 'FALSE');
  setUserField_(sheet, row, 'Session_Version', version);
  setUserField_(sheet, row, 'Updated_At', new Date());
  session.mustChangePassword = false; session.sessionVersion = version;
  var props = PropertiesService.getScriptProperties();
  CacheService.getScriptCache().put(sessionCacheKey_(token, props.getProperty('ADMIN_PASSWORD_SALT') || '', props.getProperty('ADMIN_SESSION_VERSION') || ''), JSON.stringify(session), 21600);
  return json_({ ok: true });
}

function adminAction_(body) {
  if (body.action === 'adminData') {
    var cms = getCms_(true);
    syncProjectDirectory_();
    var projects = sheetObjects_(CONFIG.TAB_PROJECTS, 500);
    if (body.sessionRole === 'worker') projects.forEach(function (p) { p.Admin_URL = ''; });
    return {
      ok: true,
      adminVersion: 2,
      role: body.sessionRole || 'owner',
      requests: sheetObjects_(CONFIG.TAB_ENQUIRIES, 500),
      products: cms.products,
      websiteFeatures: body.sessionRole === 'owner' ? websiteFeatureRows_(true) : [],
      projects: projects,
      company: cms.company,
      quotations: body.sessionRole === 'owner' ? sheetObjects_(CONFIG.TAB_QUOTES, 250) : [],
      users: body.sessionRole === 'owner' ? sheetObjects_(CONFIG.TAB_USERS, 500).map(publicUser_) : []
    };
  }
  if (body.action === 'adminProjectSave') return saveProject_(body.project || {});
  if (body.action === 'adminUserSave') return saveWorker_(body.user || {});
  if (body.action === 'adminFeatureSave') return saveWebsiteFeature_(body.feature || {});
  if (body.action === 'adminRequestUpdate') return updateRequest_(body.request || {});
  if (body.action === 'adminQuoteSave') return saveQuote_(body.quote || {});
  if (body.action === 'adminQuotePdf') {
    var pdfQuote = findQuote_(String(body.quoteId || ''));
    if (!pdfQuote) throw new Error('Quotation not found.');
    var pdf = quotePdf_(pdfQuote);
    return { ok: true, filename: pdf.getName(), mimeType: MimeType.PDF, base64: Utilities.base64Encode(pdf.getBytes()) };
  }
  if (body.action === 'adminQuoteDocument') return quoteDocument_(String(body.quoteId || ''), String(body.documentType || 'quotation'), body.receipt || {});
  if (body.action === 'adminQuoteEmail') return emailQuote_(String(body.quoteId || ''), String(body.documentType || 'quotation'));
  throw new Error('Unknown admin action.');
}

function findWorkerByEmail_(email) {
  var sheet = ss_().getSheetByName(CONFIG.TAB_USERS);
  if (!sheet) return null;
  var row = findRowByValue_(sheet, 'Email', String(email || '').toLowerCase());
  return row ? rowObject_(sheet, row) : null;
}

function setUserField_(sheet, row, field, value) {
  if (!sheet || !row) return;
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0];
  var col = headers.indexOf(field) + 1;
  if (col) sheet.getRange(row, col).setValue(value);
}

function publicUser_(user) {
  return {
    User_ID: user.User_ID || '', Email: user.Email || '', Display_Name: user.Display_Name || '',
    Role: 'worker', Status: user.Status || 'Active', Must_Change_Password: user.Must_Change_Password || 'FALSE',
    Created_At: user.Created_At || '', Updated_At: user.Updated_At || '', Last_Login_At: user.Last_Login_At || ''
  };
}

function saveWorker_(input) {
  var email = cleanText_(input.Email, 160).toLowerCase();
  var name = cleanText_(input.Display_Name, 120);
  var temporaryCode = String(input.Temporary_Code || '');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) throw new Error('Enter a valid worker email address.');
  if (name.length < 2) throw new Error('Enter the worker name.');
  var status = String(input.Status).toLowerCase() === 'disabled' ? 'Disabled' : 'Active';
  var sheet = getOrCreateTab_(CONFIG.TAB_USERS, SEED.userHeaders);
  var row = findRowByValue_(sheet, 'Email', email);
  var current = row ? rowObject_(sheet, row) : null;
  if (!current && temporaryCode.length < 8) throw new Error('Set a temporary login code with at least 8 characters.');
  if (temporaryCode && temporaryCode.length < 8) throw new Error('A reset code must have at least 8 characters.');
  var now = new Date();
  var record = {
    User_ID: current && current.User_ID || 'PEL-W-' + Utilities.getUuid().slice(0, 8).toUpperCase(),
    Email: email, Display_Name: name, Role: 'worker', Status: status,
    Password_Salt: current && current.Password_Salt || '',
    Password_Hash: current && current.Password_Hash || '',
    Must_Change_Password: current && current.Must_Change_Password || 'TRUE',
    Session_Version: current && current.Session_Version || Utilities.getUuid(),
    Created_At: current && current.Created_At || now,
    Updated_At: now,
    Last_Login_At: current && current.Last_Login_At || ''
  };
  if (current && String(current.Status).toLowerCase() !== status.toLowerCase()) record.Session_Version = Utilities.getUuid();
  if (temporaryCode) {
    record.Password_Salt = Utilities.getUuid() + Utilities.getUuid();
    record.Password_Hash = passwordHash_(temporaryCode, record.Password_Salt);
    record.Must_Change_Password = 'TRUE';
    record.Session_Version = Utilities.getUuid(); // revoke sessions after a reset
  }
  if (row) writeObjectRow_(sheet, row, record);
  else appendObject_(sheet, record);
  return { ok: true, user: publicUser_(record), temporaryCodeSet: !!temporaryCode };
}

function saveWebsiteFeature_(input) {
  var name = cleanText_(input.Feature_Name, 120);
  var description = cleanText_(input.Description, 300);
  var rawPrice = input.Default_Price === '' || input.Default_Price == null ? 0 : Number(input.Default_Price);
  if (name.length < 2) throw new Error('Enter a feature name.');
  if (!isFinite(rawPrice) || rawPrice < 0 || rawPrice > 1000000000) throw new Error('Enter a valid default charge.');
  var sheet = getOrCreateTab_(CONFIG.TAB_FEATURES, SEED.featureHeaders);
  var id = cleanText_(input.Feature_ID, 120) || slugify_(name) + '-' + Utilities.getUuid().slice(0, 6).toLowerCase();
  var row = findRowByValue_(sheet, 'Feature_ID', id);
  var record = {
    Feature_ID: id,
    Feature_Name: name,
    Description: description,
    Default_Price: cents_(rawPrice),
    Active: String(input.Active).toUpperCase() === 'FALSE' ? 'FALSE' : 'TRUE',
    Sort_Order: Math.max(0, Math.floor(Number(input.Sort_Order) || 0)),
    Updated_At: new Date()
  };
  if (row) writeObjectRow_(sheet, row, record);
  else appendObject_(sheet, record);
  clearCache();
  return { ok: true, feature: record };
}

function updateRequest_(input) {
  var reference = cleanText_(input.Reference, 100);
  var status = cleanText_(input.Status, 40);
  var allowed = ['New', 'Contacted', 'Demo Scheduled', 'Quoted', 'Won', 'Lost'];
  if (!reference) throw new Error('Request reference is missing.');
  if (allowed.indexOf(status) === -1) throw new Error('Choose a valid request status.');
  var sheet = ss_().getSheetByName(CONFIG.TAB_ENQUIRIES);
  var row = findRowByValue_(sheet, 'Reference', reference);
  if (!row) throw new Error('This request could not be found. Refresh the inbox and try again.');
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0];
  var statusCol = headers.indexOf('Status') + 1;
  var notesCol = headers.indexOf('Follow_Up_Notes') + 1;
  if (statusCol) sheet.getRange(row, statusCol).setValue(status);
  if (notesCol) sheet.getRange(row, notesCol).setValue(safeCell_(cleanText_(input.Follow_Up_Notes, 2000)));
  return { ok: true, Reference: reference, Status: status };
}

function saveQuote_(input) {
  var lines = Array.isArray(input.lines) ? input.lines : [];
  var cleanLines = lines.map(function (line) {
    var description = cleanText_(line.description, 200);
    var quantity = Number(line.quantity);
    var unitPrice = Number(line.unitPrice);
    if (!description || !isFinite(quantity) || quantity <= 0 || quantity > 100000 || !isFinite(unitPrice) || unitPrice < 0 || unitPrice > 1000000000) {
      throw new Error('Each quotation line needs a description, a positive quantity and a valid unit price.');
    }
    return { description: description, quantity: quantity, unitPrice: cents_(unitPrice), amount: cents_(quantity * unitPrice) };
  }).filter(function (line) { return line.description; });
  if (!cleanLines.length) throw new Error('Add at least one charge line.');

  var subtotal = cents_(cleanLines.reduce(function (sum, line) { return sum + line.amount; }, 0));
  var discountType = input.discountType === 'percent' ? 'percent' : 'fixed';
  var discountValue = Math.max(0, Number(input.discountValue) || 0);
  if (discountType === 'percent' && discountValue > 100) throw new Error('Discount percentage cannot exceed 100%.');
  var discountAmount = cents_(discountType === 'percent' ? subtotal * discountValue / 100 : discountValue);
  if (discountAmount > subtotal) throw new Error('Discount cannot exceed the subtotal.');
  if (discountAmount > 0 && !cleanText_(input.discountReason, 300)) throw new Error('Add a reason for the discount.');

  var id = cleanText_(input.quoteId, 50) || makeQuoteId_();
  var quote = {
    Quote_ID: id,
    Request_Reference: cleanText_(input.requestReference, 100),
    Created_At: new Date(),
    Customer_Name: cleanText_(input.customerName, 120),
    Customer_Company: cleanText_(input.customerCompany, 160),
    Customer_Email: cleanText_(input.customerEmail, 160).toLowerCase(),
    Customer_Phone: cleanText_(input.customerPhone, 50),
    Currency: cleanText_(input.currency, 8) || 'MYR',
    Line_Items_JSON: JSON.stringify(cleanLines),
    Subtotal: subtotal,
    Discount_Type: discountType,
    Discount_Value: discountValue,
    Discount_Amount: discountAmount,
    Total: cents_(subtotal - discountAmount),
    Validity_Days: Math.floor(Math.max(1, Math.min(365, Number(input.validityDays) || 14))),
    Discount_Reason: cleanText_(input.discountReason, 300),
    Notes: cleanText_(input.notes, 3000),
    Status: 'Draft',
    Sent_At: ''
  };
  if (!quote.Customer_Name) throw new Error('Customer name is required.');

  var sheet = getOrCreateTab_(CONFIG.TAB_QUOTES, SEED.quoteHeaders);
  var rowNumber = findRowByValue_(sheet, 'Quote_ID', id);
  if (rowNumber) {
    var existingQuote = rowObject_(sheet, rowNumber);
    var changedFields = ['Request_Reference', 'Customer_Name', 'Customer_Company', 'Customer_Email', 'Customer_Phone', 'Currency', 'Line_Items_JSON', 'Subtotal', 'Discount_Type', 'Discount_Value', 'Discount_Amount', 'Total', 'Validity_Days', 'Discount_Reason', 'Notes'];
    var changed = changedFields.some(function (key) {
      var before = key === 'Subtotal' || key === 'Discount_Value' || key === 'Discount_Amount' || key === 'Total' || key === 'Validity_Days'
        ? amountNumber_(existingQuote[key]) !== amountNumber_(quote[key])
        : String(existingQuote[key] || '') !== String(quote[key] || '');
      return before;
    });
    quote.Created_At = existingQuote.Created_At || quote.Created_At;
    quote.Status = changed ? 'Draft' : (existingQuote.Status || 'Draft');
    quote.Sent_At = changed ? '' : (existingQuote.Sent_At || '');
  }
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0];
  var row = headers.map(function (header) {
    var value = quote.hasOwnProperty(header) ? quote[header] : '';
    return value instanceof Date ? value : (typeof value === 'string' ? safeCell_(value) : value);
  });
  if (rowNumber) sheet.getRange(rowNumber, 1, 1, row.length).setValues([row]);
  else sheet.appendRow(row);
  if (quote.Request_Reference) setRequestStatus_(quote.Request_Reference, 'Quoted');
  return { ok: true, quote: quote };
}

function emailQuote_(quoteId, documentType) {
  var quote = findQuote_(quoteId);
  if (!quote) throw new Error('Quotation not found.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(quote.Customer_Email || '')) throw new Error('Add a valid customer email address before sending.');
  var type = documentType === 'invoice' ? 'invoice' : 'quotation';
  var pdf = quotePdf_(quote, type, {});
  var brand = getCms_(true).company.brand_name || 'ProEase Labs';
  try {
    MailApp.sendEmail({
      to: quote.Customer_Email,
      subject: (type === 'invoice' ? 'Invoice ' : 'Quotation ') + quote.Quote_ID + ' from ' + brand,
      body: 'Hello ' + quote.Customer_Name + ',\n\nPlease find your ' + type + ' attached.\n\nRegards,\n' + brand,
      attachments: [pdf]
    });
  } catch (err) {
    var reason = String(err && err.message || err);
    if (/authori[sz]|permission|scope/i.test(reason)) throw new Error('Email sending needs authorisation. In the Google Sheet, run ProEase CMS → Authorize quotation email, then try again.');
    throw new Error('Email could not be sent: ' + reason);
  }
  updateQuoteFields_(quoteId, { Status: type === 'invoice' ? 'Invoiced' : 'Emailed', Sent_At: new Date() });
  return { ok: true, message: (type === 'invoice' ? 'Invoice' : 'Quotation') + ' emailed to ' + quote.Customer_Email + '.' };
}

function quoteDocument_(quoteId, documentType, receiptInfo) {
  var quote = findQuote_(quoteId);
  if (!quote) throw new Error('Quotation not found.');
  var type = ['quotation', 'invoice', 'receipt'].indexOf(documentType) > -1 ? documentType : 'quotation';
  var info = receiptInfo || {};
  if (type === 'receipt') {
    info.amount = Number(info.amount);
    if (!isFinite(info.amount) || info.amount <= 0 || info.amount > amountNumber_(quote.Total)) throw new Error('Enter a payment amount greater than zero and no more than the quotation total.');
    info.method = cleanText_(info.method, 50) || 'Other';
    info.paymentDate = cleanText_(info.paymentDate, 20) || Utilities.formatDate(new Date(), 'Asia/Kuala_Lumpur', 'yyyy-MM-dd');
    info.reference = cleanText_(info.reference, 120);
  }
  var pdf = quotePdf_(quote, type, info);
  return { ok: true, filename: pdf.getName(), mimeType: MimeType.PDF, base64: Utilities.base64Encode(pdf.getBytes()) };
}

function documentLogoDataUri_(company) {
  var url = String(company.logo_url || 'https://arvin8786.github.io/ProEase-Labs/assets/img/logo-mark.png').trim();
  if (!/^https:\/\//i.test(url)) return '';
  try {
    var response = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true });
    if (response.getResponseCode() < 200 || response.getResponseCode() >= 300) return '';
    var blob = response.getBlob();
    var contentType = String(blob.getContentType() || '').toLowerCase().split(';')[0];
    if (!/^image\/(png|jpeg|webp)$/.test(contentType)) return '';
    return 'data:' + contentType + ';base64,' + Utilities.base64Encode(blob.getBytes());
  } catch (ignore) {
    return '';
  }
}

function quotePdf_(quote, documentType, receiptInfo) {
  var company = getCms_(true).company || {};
  var logo = documentLogoDataUri_(company);
  var brandName = company.brand_name || 'ProEase Labs';
  var lines = [];
  try { lines = JSON.parse(quote.Line_Items_JSON || '[]'); } catch (ignore) {}
  var type = ['quotation', 'invoice', 'receipt'].indexOf(documentType) > -1 ? documentType : 'quotation';
  var title = type === 'invoice' ? 'INVOICE' : (type === 'receipt' ? 'PAYMENT RECEIPT' : 'QUOTATION');
  var issued = new Date();
  var id = type === 'invoice' ? 'INV-' + quote.Quote_ID : (type === 'receipt' ? 'RCT-' + quote.Quote_ID + '-' + Utilities.getUuid().slice(0, 6).toUpperCase() : quote.Quote_ID);
  var currency = String(quote.Currency || 'MYR').toUpperCase();
  var money = function (n) {
    var value = Number(n || 0);
    return escHtml_(currency === 'MYR' || currency === 'RM' ? 'RM ' : currency + ' ') + value.toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  };
  var tableRows = lines.map(function (line) {
    var amount = amountNumber_(line.amount == null ? Number(line.quantity || 0) * Number(line.unitPrice || 0) : line.amount);
    return '<tr><td>' + escHtml_(line.description) + '</td><td class="num">' + Number(line.quantity) + '</td><td class="num">' + money(line.unitPrice) + '</td><td class="num">' + money(amount) + '</td></tr>';
  }).join('');
  var receipt = receiptInfo || {};
  var receiptAmount = Number(receipt.amount || 0);
  var contact = [company.contact_email, company.contact_phone, company.location].filter(Boolean).map(escHtml_).join(' &nbsp;·&nbsp; ');
  var details = type === 'quotation'
    ? '<div class="meta-row"><span>Valid for</span><strong>' + Number(quote.Validity_Days || 14) + ' days</strong></div><div class="meta-row"><span>Expiry date</span><strong>' + escHtml_(formatDate_(new Date(issued.getTime() + Number(quote.Validity_Days || 14) * 86400000))) + '</strong></div>'
    : (type === 'invoice'
      ? '<div class="meta-row"><span>Status</span><strong>Payment due</strong></div><div class="meta-row"><span>Due date</span><strong>' + escHtml_(formatDate_(new Date(issued.getTime() + Number(quote.Validity_Days || 14) * 86400000))) + '</strong></div>'
      : '<div class="meta-row"><span>Payment date</span><strong>' + escHtml_(formatDate_(receipt.paymentDate || issued)) + '</strong></div><div class="meta-row"><span>Payment method</span><strong>' + escHtml_(receipt.method || 'Other') + '</strong></div>' + (receipt.reference ? '<div class="meta-row"><span>Payment reference</span><strong>' + escHtml_(receipt.reference) + '</strong></div>' : ''));
  var paymentTotals = type === 'receipt'
    ? '<div class="total-row"><span>Original invoice total</span><strong>' + money(amountNumber_(quote.Total)) + '</strong></div><div class="total-row received"><span>Payment received</span><strong>' + money(receiptAmount) + '</strong></div><div class="total-row grand"><span>Balance remaining</span><strong>' + money(Math.max(0, amountNumber_(quote.Total) - receiptAmount)) + '</strong></div>'
    : '<div class="total-row"><span>Subtotal</span><strong>' + money(amountNumber_(quote.Subtotal)) + '</strong></div><div class="total-row"><span>Discount</span><strong>− ' + money(amountNumber_(quote.Discount_Amount)) + '</strong></div><div class="total-row grand"><span>' + (type === 'invoice' ? 'Amount due' : 'Total') + '</span><strong>' + money(amountNumber_(quote.Total)) + '</strong></div>';
  var notes = quote.Notes ? '<div class="notes"><div class="block-label">NOTES</div><p>' + escHtml_(quote.Notes).replace(/\n/g, '<br>') + '</p></div>' : '';
  var logoHtml = logo
    ? '<img class="logo" src="' + logo + '" alt="">'
    : '<div class="logo-fallback">PE</div>';
  var documentLabel = type === 'receipt' ? 'PAYMENT CONFIRMATION' : (type === 'invoice' ? 'PAYMENT REQUEST' : 'PROJECT PROPOSAL');
  var html = '<!doctype html><html><head><meta charset="utf-8"><style>' +
    '@page{size:A4;margin:14mm 16mm 16mm}*{box-sizing:border-box}body{font:10px Arial,sans-serif;color:#1b2b42;margin:0;-webkit-print-color-adjust:exact;print-color-adjust:exact}.header{display:flex;align-items:center;justify-content:space-between;gap:18px;background:#102747;color:#fff;border-radius:12px;padding:18px 20px;margin-bottom:23px}.brand-lockup{display:flex;align-items:center;gap:13px;min-width:0}.logo,.logo-fallback{width:54px;height:54px;flex:0 0 54px;object-fit:contain;border-radius:9px;border:1px solid #294664;background:#071a30;padding:2px}.logo-fallback{display:flex;align-items:center;justify-content:center;color:#22d3ee;font-size:20px;font-weight:bold}.brand{font-size:20px;font-weight:bold;letter-spacing:-.3px;color:#fff}.tagline{font-size:8px;letter-spacing:1.1px;color:#8bdcea;text-transform:uppercase;margin-top:4px}.contact{margin-top:8px;color:#d1dae6;font-size:8px;line-height:1.55}.doc{text-align:right;min-width:185px}.doc-kicker{font-size:8px;letter-spacing:1.25px;color:#8bdcea;font-weight:bold}.doc h1{font-size:21px;letter-spacing:1px;color:#fff;margin:5px 0 6px}.doc-id{font-size:10px;font-weight:bold;color:#fff}.doc-date{font-size:8px;color:#c2cede;margin-top:5px}.parties{display:flex;justify-content:space-between;gap:24px;margin:0 0 20px}.party{width:55%;line-height:1.7;padding:12px 14px;border:1px solid #e1e7ef;border-radius:8px}.block-label,.party-label{display:block;margin-bottom:7px;text-transform:uppercase;letter-spacing:1px;font-size:8px;font-weight:bold;color:#637891}.party strong{font-size:12px;color:#17283e}.party-detail{color:#586b81}.meta{width:41%;padding:10px 13px;background:#f3f7fa;border:1px solid #e6edf3;border-radius:8px}.meta-row{display:flex;justify-content:space-between;gap:10px;padding:5px 0;font-size:8px;border-bottom:1px solid #e0e7ee}.meta-row:last-child{border:0}.meta-row span{color:#718198}.meta-row strong{text-align:right;color:#203852}.reference{display:flex;justify-content:space-between;gap:12px;padding:9px 11px;background:#f3f7fa;border-left:3px solid #0d91a2;color:#52667e;font-size:8px;margin:0 0 12px}.reference strong{color:#17283e}table{width:100%;border-collapse:collapse;page-break-inside:auto}thead{display:table-header-group}thead th{padding:10px 9px;background:#102747;color:#fff;text-align:left;font-size:8px;text-transform:uppercase;letter-spacing:.55px}tbody tr{page-break-inside:avoid}tbody td{padding:10px 9px;border-bottom:1px solid #e6ebf1;font-size:9px;line-height:1.45}tbody tr:nth-child(even){background:#f8fafc}.num{text-align:right;white-space:nowrap}.totals{width:270px;margin:17px 0 0 auto;padding:8px 10px 5px;border:1px solid #e3eaf1;border-radius:8px}.total-row{display:flex;justify-content:space-between;gap:12px;padding:6px 2px;font-size:9px;color:#58697e}.total-row strong{color:#1b2b42}.received{color:#087b79;font-weight:bold}.received strong{color:#087b79}.grand{margin-top:5px;padding:10px 2px 5px;border-top:2px solid #102747;color:#102747;font-size:12px;font-weight:bold}.grand strong{font-size:13px;color:#102747}.notes{margin-top:18px;padding:12px 14px;background:#f5f8fb;border:1px solid #e3eaf1;border-left:3px solid #0d91a2;border-radius:4px;line-height:1.6}.notes p{margin:5px 0 0;color:#52647a}.footer{margin-top:28px;padding-top:10px;border-top:1px solid #dce4ec;color:#8491a1;font-size:8px;line-height:1.55}.footer strong{color:#334b65}.footer-row{display:flex;justify-content:space-between;gap:12px}.footer-note{margin-top:4px}.receipt-stamp{display:inline-block;color:#087b79;font-size:8px;font-weight:bold;letter-spacing:1px;border:1px solid #98d9d3;border-radius:20px;padding:5px 9px;margin-top:12px}' +
    '</style></head><body><header class="header"><div class="brand-lockup">' + logoHtml + '<div><div class="brand">' + escHtml_(brandName) + '</div><div class="tagline">Practical business software</div>' + (contact ? '<div class="contact">' + contact + '</div>' : '') + '</div></div><div class="doc"><div class="doc-kicker">' + documentLabel + '</div><h1>' + title + '</h1><div class="doc-id">' + escHtml_(id) + '</div><div class="doc-date">Issued ' + escHtml_(formatDate_(issued)) + '</div></div></header>' +
    '<section class="parties"><div class="party"><span class="party-label">' + (type === 'receipt' ? 'Received from' : 'Prepared for') + '</span><strong>' + escHtml_(quote.Customer_Name || '') + '</strong>' + (quote.Customer_Company ? '<br><span class="party-detail">' + escHtml_(quote.Customer_Company) + '</span>' : '') + (quote.Customer_Email ? '<br><span class="party-detail">' + escHtml_(quote.Customer_Email) + '</span>' : '') + (quote.Customer_Phone ? '<br><span class="party-detail">' + escHtml_(quote.Customer_Phone) + '</span>' : '') + '</div><div class="meta">' + details + '</div></section>' +
    '<div class="reference"><span>' + (type === 'quotation' ? 'Quotation reference' : 'Original quotation') + '</span><strong>' + escHtml_(quote.Quote_ID) + '</strong></div><table><thead><tr><th>Description</th><th class="num">Qty</th><th class="num">Unit charge</th><th class="num">Amount</th></tr></thead><tbody>' + tableRows + '</tbody></table>' +
    '<div class="totals">' + paymentTotals + '</div>' + (type === 'receipt' ? '<div class="receipt-stamp">PAYMENT RECORDED</div>' : '') + notes +
    '<footer class="footer"><div class="footer-row"><strong>' + escHtml_(brandName) + '</strong><span>' + escHtml_(company.location || '') + '</span></div><div class="footer-note">' + (type === 'quotation' ? 'This proposal is valid until the expiry date above and subject to written acceptance.' : (type === 'invoice' ? 'Please arrange payment by the due date shown above. Contact us if you have any questions.' : 'This document confirms the payment recorded above. Please retain it for your records.')) + '</div></footer></body></html>';
  var filePrefix = type === 'invoice' ? 'Invoice-' : (type === 'receipt' ? 'Receipt-' : 'Quotation-');
  return HtmlService.createHtmlOutput(html).getAs(MimeType.PDF).setName('ProEase-' + filePrefix + id + '.pdf');
}

function sheetObjects_(tabName, limit) {
  var sheet = ss_().getSheetByName(tabName);
  if (!sheet || sheet.getLastRow() < 2) return [];
  var values = sheet.getDataRange().getDisplayValues();
  var headers = values.shift().map(function (h) { return String(h).trim(); });
  return values.slice(-limit).reverse().map(function (row) {
    var item = {};
    headers.forEach(function (h, i) { if (h) item[h] = row[i] == null ? '' : row[i]; });
    return item;
  });
}

/** Keep a central project directory seeded from the product catalogue, without replacing edits. */
function syncProjectDirectory_() {
  var projects = getOrCreateTab_(CONFIG.TAB_PROJECTS, SEED.projectHeaders);
  var productSheet = ss_().getSheetByName(CONFIG.TAB_PRODUCTS);
  if (!productSheet || productSheet.getLastRow() < 2) return;
  var values = productSheet.getDataRange().getDisplayValues();
  var headers = values.shift().map(function (h) { return String(h).trim(); });
  var known = {};
  sheetObjects_(CONFIG.TAB_PROJECTS, 10000).forEach(function (p) { if (p.Product_Slug) known[String(p.Product_Slug)] = true; });
  values.forEach(function (row) {
    var p = {};
    headers.forEach(function (h, i) { if (h) p[h] = String(row[i] || '').trim(); });
    if (!p.Slug || !p.Product_Name || known[p.Slug]) return;
    var project = {
      Project_ID: p.Slug,
      Project_Name: p.Product_Name,
      Project_Type: p.Category || 'Product',
      Status: p.Status || 'In progress',
      Product_Slug: p.Slug,
      Public_URL: '',
      Preview_URL: p.Preview_URL || '',
      Admin_URL: '',
      Public_Listing: String(p.Visible).toUpperCase() !== 'FALSE' ? 'TRUE' : 'FALSE',
      Sort_Order: p.Sort_Order || '',
      Notes: '',
      Updated_At: new Date()
    };
    appendObject_(projects, project);
    known[p.Slug] = true;
  });
}

function saveProject_(input) {
  var name = cleanText_(input.Project_Name, 140);
  if (!name) throw new Error('Project name is required.');
  function safeUrl(value, label) {
    var url = cleanText_(value, 500);
    if (url && !/^https:\/\//i.test(url)) throw new Error(label + ' must be a secure https:// link.');
    return url;
  }
  var id = cleanText_(input.Project_ID, 100) || slugify_(name) + '-' + Utilities.getUuid().slice(0, 6);
  var project = {
    Project_ID: id,
    Project_Name: name,
    Project_Type: cleanText_(input.Project_Type, 80) || 'Other',
    Status: cleanText_(input.Status, 50) || 'In progress',
    Product_Slug: slugify_(cleanText_(input.Product_Slug, 100)),
    Public_URL: safeUrl(input.Public_URL, 'Public website link'),
    Preview_URL: safeUrl(input.Preview_URL, 'Preview link'),
    Admin_URL: safeUrl(input.Admin_URL, 'Administrator login link'),
    Public_Listing: String(input.Public_Listing).toUpperCase() === 'TRUE' ? 'TRUE' : 'FALSE',
    Sort_Order: String(Math.max(0, Math.floor(Number(input.Sort_Order) || 0))),
    Notes: cleanText_(input.Notes, 1000),
    Updated_At: new Date()
  };
  var sheet = getOrCreateTab_(CONFIG.TAB_PROJECTS, SEED.projectHeaders);
  var rowNumber = findRowByValue_(sheet, 'Project_ID', id);
  if (rowNumber) writeObjectRow_(sheet, rowNumber, project);
  else appendObject_(sheet, project);
  syncProjectProduct_(project);
  clearCache();
  return { ok: true, project: project };
}

function syncProjectProduct_(project) {
  if (!project.Product_Slug) return;
  var sheet = ss_().getSheetByName(CONFIG.TAB_PRODUCTS);
  if (!sheet) return;
  var row = findRowByValue_(sheet, 'Slug', project.Product_Slug);
  if (!row) return;
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0];
  var previewCol = headers.indexOf('Preview_URL') + 1;
  var visibleCol = headers.indexOf('Visible') + 1;
  if (previewCol) sheet.getRange(row, previewCol).setValue(project.Preview_URL);
  if (visibleCol) sheet.getRange(row, visibleCol).setValue(project.Public_Listing);
}

function appendObject_(sheet, obj) {
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0];
  sheet.appendRow(headers.map(function (h) { var v = obj[h]; return v instanceof Date ? v : safeCell_(v); }));
}

function writeObjectRow_(sheet, rowNumber, obj) {
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0];
  var existing = sheet.getRange(rowNumber, 1, 1, headers.length).getValues()[0];
  sheet.getRange(rowNumber, 1, 1, headers.length).setValues([headers.map(function (h, i) {
    if (!Object.prototype.hasOwnProperty.call(obj, h)) return existing[i];
    var v = obj[h]; return v instanceof Date ? v : safeCell_(v);
  })]);
}

function findQuote_(id) {
  var sheet = ss_().getSheetByName(CONFIG.TAB_QUOTES);
  if (!sheet) return null;
  var row = findRowByValue_(sheet, 'Quote_ID', id);
  if (!row) return null;
  return rowObject_(sheet, row);
}

function findRowByValue_(sheet, columnName, value) {
  if (sheet.getLastRow() < 2) return 0;
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0];
  var column = headers.indexOf(columnName) + 1;
  if (!column) return 0;
  var cells = sheet.getRange(2, column, sheet.getLastRow() - 1, 1).getDisplayValues();
  for (var i = 0; i < cells.length; i++) if (String(cells[i][0]) === String(value)) return i + 2;
  return 0;
}

function rowObject_(sheet, rowNumber) {
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0];
  var values = sheet.getRange(rowNumber, 1, 1, sheet.getLastColumn()).getDisplayValues()[0];
  var result = {};
  headers.forEach(function (h, i) { if (h) result[h] = values[i]; });
  return result;
}

function updateQuoteFields_(id, fields) {
  var sheet = ss_().getSheetByName(CONFIG.TAB_QUOTES), row = findRowByValue_(sheet, 'Quote_ID', id);
  if (!row) return;
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0];
  Object.keys(fields).forEach(function (key) {
    var col = headers.indexOf(key) + 1;
    if (col) sheet.getRange(row, col).setValue(fields[key]);
  });
}

function setRequestStatus_(reference, status) {
  var sheet = ss_().getSheetByName(CONFIG.TAB_ENQUIRIES);
  if (!sheet) return;
  var row = findRowByValue_(sheet, 'Reference', reference);
  if (!row) return;
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0];
  var col = headers.indexOf('Status') + 1;
  if (col) sheet.getRange(row, col).setValue(status);
}

function passwordHash_(value, salt) {
  return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + '|' + value, Utilities.Charset.UTF_8));
}
function sessionCacheKey_(token, salt, version) {
  return 'admin_session_' + Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + '|' + version + '|' + token, Utilities.Charset.UTF_8));
}

function makeQuoteId_() {
  return 'PEL-Q-' + Utilities.formatDate(new Date(), 'Asia/Kuala_Lumpur', 'yyMMdd') + '-' + Math.random().toString(36).slice(2, 7).toUpperCase();
}

function cents_(value) { return Math.round((Number(value) + Number.EPSILON) * 100) / 100; }
function amountNumber_(value) { var normalized = String(value == null ? '' : value).replace(/,/g, '').replace(/[^0-9.\-]/g, ''); var amount = Number(normalized); return isFinite(amount) ? amount : 0; }
function cleanText_(value, max) { return String(value == null ? '' : value).replace(/[\u0000-\u001F]/g, ' ').trim().slice(0, max || CONFIG.MAX_FIELD_LENGTH); }
function escHtml_(value) { return String(value == null ? '' : value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }
function formatDate_(value) { var d = value instanceof Date ? value : new Date(value); return isNaN(d.getTime()) ? String(value || '') : Utilities.formatDate(d, 'Asia/Kuala_Lumpur', 'dd MMM yyyy'); }

function websiteFeatureRows_(includeInactive) {
  return sheetObjects_(CONFIG.TAB_FEATURES, 500)
    .filter(function (feature) {
      return feature.Feature_ID && feature.Feature_Name && (includeInactive || String(feature.Active).toUpperCase() !== 'FALSE');
    })
    .sort(function (a, b) {
      return (Number(a.Sort_Order) || 9999) - (Number(b.Sort_Order) || 9999) || String(a.Feature_Name).localeCompare(String(b.Feature_Name));
    });
}

function publicWebsiteFeatures_() {
  return websiteFeatureRows_(false).map(function (feature) {
    return {
      Feature_ID: feature.Feature_ID,
      Feature_Name: feature.Feature_Name,
      Description: feature.Description || '',
      Sort_Order: feature.Sort_Order || ''
    };
  });
}

/* ============================== CMS READ ============================== */

function getCms_(fresh) {
  var cache = CacheService.getScriptCache();
  if (!fresh) {
    var hit = cache.get(CONFIG.CACHE_KEY);
    if (hit) { try { return JSON.parse(hit); } catch (ignore) {} }
  }

  var ss = ss_();
  var company = {};
  var cSheet = ss.getSheetByName(CONFIG.TAB_COMPANY);
  if (cSheet && cSheet.getLastRow() > 1) {
    cSheet.getRange(2, 1, cSheet.getLastRow() - 1, 2).getDisplayValues().forEach(function (r) {
      var key = String(r[0] || '').trim();
      if (key) company[key] = String(r[1] == null ? '' : r[1]).trim();
    });
  }

  var products = [];
  var pSheet = ss.getSheetByName(CONFIG.TAB_PRODUCTS);
  if (pSheet && pSheet.getLastRow() > 1) {
    var values = pSheet.getDataRange().getDisplayValues();
    var headers = values.shift().map(function (h) { return String(h).trim(); });
    values.forEach(function (r) {
      var obj = {};
      headers.forEach(function (h, i) { if (h) obj[h] = String(r[i] == null ? '' : r[i]).trim(); });
      if (!obj.Slug || !obj.Product_Name) return;
      if (String(obj.Visible).toUpperCase() === 'FALSE') return;
      obj.Slug = slugify_(obj.Slug);
      products.push(obj);
    });
    products.sort(function (a, b) { return (Number(a.Sort_Order) || 999) - (Number(b.Sort_Order) || 999); });
  }

  var data = {
    ok: true,
    source: 'sheet',
    updatedAt: new Date().toISOString(),
    company: company,
    products: products,
    websiteFeatures: publicWebsiteFeatures_(),
    inquiryCategories: String(company.inquiry_categories || '').split('|').map(function (x) { return x.trim(); }).filter(Boolean)
  };

  var str = JSON.stringify(data);
  if (str.length < 95000) cache.put(CONFIG.CACHE_KEY, str, CONFIG.CACHE_SECONDS); // CacheService limit is 100KB per key
  return data;
}

/** Simple trigger: any edit to the CMS tabs clears the server cache so changes go live quickly. */
function onEdit(e) {
  try {
    var name = e && e.range && e.range.getSheet().getName();
    if (name === CONFIG.TAB_COMPANY || name === CONFIG.TAB_PRODUCTS || name === CONFIG.TAB_PROJECTS || name === CONFIG.TAB_FEATURES) clearCache();
  } catch (ignore) {}
}

/* ============================== SETUP & MENU ============================== */

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('ProEase CMS')
    .addItem('1. Set up / repair tabs', 'setupSheets')
    .addItem('Check my content for mistakes', 'checkContent')
    .addItem('Publish changes now (clear cache)', 'clearCache')
    .addItem('Preview JSON (logs)', 'previewJson')
    .addSeparator()
    .addItem('Set / rotate admin password', 'configureAdminPassword')
    .addItem('Authorize quotation email', 'authorizeQuotationEmail')
    .addToUi();
}

/** Run once as the sheet owner to grant the script permission to email PDFs. */
function authorizeQuotationEmail() {
  var remaining = MailApp.getRemainingDailyQuota();
  try { SpreadsheetApp.getUi().alert('Quotation email is authorised. Remaining daily recipients: ' + remaining + '.'); } catch (ignore) { Logger.log('Quotation email is authorised.'); }
}

/**
 * Creates missing CMS and quotation tabs. Catalog values always live in the sheet;
 * running setup never inserts sample product names or prices.
 */
function setupSheets() {
  var company = getOrCreateTab_(CONFIG.TAB_COMPANY, SEED.companyHeaders);
  var companyKeys = company.getLastRow() > 1 ? company.getRange(2, 1, company.getLastRow() - 1, 1).getDisplayValues().map(function (r) { return String(r[0] || '').trim(); }) : [];
  if (companyKeys.indexOf('inquiry_categories') === -1) {
    company.appendRow(['inquiry_categories', SEED.inquiryCategories.join(' | '), 'Edit the pipe-separated options to manage the enquiry form.']);
  } else {
    var categoryRow = companyKeys.indexOf('inquiry_categories') + 2;
    var currentCategories = String(company.getRange(categoryRow, 2).getValue() || '').split('|').map(function (x) { return x.trim(); }).filter(Boolean);
    if (currentCategories.indexOf(SEED.websiteInquiryCategory) === -1) {
      currentCategories.unshift(SEED.websiteInquiryCategory);
      company.getRange(categoryRow, 2).setValue(currentCategories.join(' | '));
    }
  }
  if (companyKeys.indexOf('website_inquiry_category') === -1) {
    company.appendRow(['website_inquiry_category', SEED.websiteInquiryCategory, 'Inquiry category used for website and e-commerce project requests.']);
  }
  if (companyKeys.indexOf('website_feature_options') === -1) {
    company.appendRow(['website_feature_options', SEED.websiteFeatureOptions, 'Pipe-separated selectable website features on the custom build request form.']);
  }
  if (company.getLastRow() < 2 && SEED.company.length) {
    company.getRange(2, 1, SEED.company.length, 3).setValues(SEED.company);
  }
  company.setColumnWidth(1, 220).setColumnWidth(2, 640).setColumnWidth(3, 340);
  // Format only used cells; formatting an entire million-row column can time out.
  company.getRange(1, 2, Math.max(1, company.getLastRow()), 1).setWrap(true);

  var products = getOrCreateTab_(CONFIG.TAB_PRODUCTS, SEED.productHeaders);
  if (products.getLastRow() < 2 && SEED.products.length) {
    products.getRange(2, 1, SEED.products.length, SEED.productHeaders.length).setValues(SEED.products);
  }
  products.setFrozenColumns(4);

  getOrCreateTab_(CONFIG.TAB_PROJECTS, SEED.projectHeaders);
  syncProjectDirectory_();
  var featureSheet = getOrCreateTab_(CONFIG.TAB_FEATURES, SEED.featureHeaders);
  if (featureSheet.getLastRow() < 2 && SEED.websiteFeatures.length) {
    featureSheet.getRange(2, 1, SEED.websiteFeatures.length, SEED.featureHeaders.length).setValues(SEED.websiteFeatures);
  }
  featureSheet.setFrozenRows(1);
  var users = getOrCreateTab_(CONFIG.TAB_USERS, SEED.userHeaders);
  var userStatusCol = SEED.userHeaders.indexOf('Status') + 1;
  users.getRange(2, userStatusCol, 1000, 1).setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(['Active', 'Disabled'], true).setAllowInvalid(false).build());

  var enquiries = getOrCreateTab_(CONFIG.TAB_ENQUIRIES, SEED.enquiryHeaders);
  var quotations = getOrCreateTab_(CONFIG.TAB_QUOTES, SEED.quoteHeaders);
  quotations.setFrozenRows(1);
  var statusCol = SEED.enquiryHeaders.indexOf('Status') + 1;
  if (statusCol > 0) {
    var rule = SpreadsheetApp.newDataValidation()
      .requireValueInList(['New', 'Contacted', 'Demo Scheduled', 'Quoted', 'Won', 'Lost'], true)
      .setAllowInvalid(true).build();
    enquiries.getRange(2, statusCol, 1000, 1).setDataValidation(rule);
  }
  enquiries.getRange(2, 1, 1000, 1).setNumberFormat('yyyy-mm-dd hh:mm:ss');

  clearCache();
  try { SpreadsheetApp.getUi().alert('ProEase CMS is ready. Product names and prices are read from Products. Set an admin password, then deploy the web app.'); } catch (ignore) {}
}

/**
 * Looks for the usual content mistakes and reports them in a dialog.
 * Run from the menu: ProEase CMS > Check my content for mistakes.
 */
function checkContent() {
  var cms = getCms_(true), co = cms.company, issues = [], seen = {};
  function need(k) { if (!co[k]) issues.push('Company_Profile: "' + k + '" is empty.'); }
  ['hero_headline', 'hero_subheadline', 'contact_email', 'whatsapp_number'].forEach(need);
  if (co.whatsapp_number && !/^\d{8,15}$/.test(co.whatsapp_number)) issues.push('whatsapp_number must be digits only with the country code, no + or spaces (example 60123456789).');
  if (co.contact_email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(co.contact_email)) issues.push('contact_email does not look like an email address.');
  ['linkedin_url', 'instagram_url', 'tiktok_url', 'youtube_url'].forEach(function (k) {
    if (co[k] && !/^https?:\/\//i.test(co[k])) issues.push(k + ' must start with https://');
  });
  if (co.featured_product_slug && !cms.products.some(function (p) { return p.Slug === slugify_(co.featured_product_slug); })) {
    issues.push('featured_product_slug "' + co.featured_product_slug + '" does not match any visible product Slug.');
  }
  cms.products.forEach(function (p) {
    var n = p.Product_Name;
    if (seen[p.Slug]) issues.push('Products: duplicate Slug "' + p.Slug + '".'); seen[p.Slug] = 1;
    ['Tagline', 'Short_Description', 'Status', 'Category'].forEach(function (k) { if (!p[k]) issues.push(n + ': "' + k + '" is empty.'); });
    for (var i = 1; i <= 6; i++) {
      var url = p['Tier' + i + '_Checkout_URL'];
      if (url && !/^https?:\/\//i.test(url) && url.charAt(0) !== '#') issues.push(n + ': Tier' + i + '_Checkout_URL must start with https://');
      if (p['Tier' + i + '_Name'] && !p['Tier' + i + '_Price']) issues.push(n + ': Tier' + i + ' has a name but no price.');
    }
    if (p.Preview_URL && !/^https:\/\//i.test(p.Preview_URL)) issues.push(n + ': Preview_URL must start with https://');
  });
  var msg = issues.length ? issues.length + ' thing(s) to fix:\n\n- ' + issues.join('\n- ') : 'No problems found. ' + cms.products.length + ' visible products, ready to go.';
  try { SpreadsheetApp.getUi().alert('Content check', msg, SpreadsheetApp.getUi().ButtonSet.OK); } catch (ignore) { Logger.log(msg); }
  return issues;
}

function clearCache() {
  CacheService.getScriptCache().remove(CONFIG.CACHE_KEY);
}

function previewJson() {
  Logger.log(JSON.stringify(getCms_(true), null, 2));
}

/* ============================== HELPERS ============================== */

function ss_() {
  return CONFIG.SPREADSHEET_ID ? SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID) : SpreadsheetApp.getActiveSpreadsheet();
}

function getOrCreateTab_(name, headers) {
  var ss = ss_();
  var sheet = ss.getSheetByName(name) || ss.insertSheet(name);
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers])
      .setFontWeight('bold').setBackground('#1e1b4b').setFontColor('#ffffff');
    sheet.setFrozenRows(1);
  } else {
    // Append any missing headers (never removes or reorders yours).
    var existing = sheet.getRange(1, 1, 1, Math.max(1, sheet.getLastColumn())).getValues()[0];
    var missing = headers.filter(function (h) { return existing.indexOf(h) === -1; });
    if (missing.length) {
      sheet.getRange(1, existing.length + 1, 1, missing.length).setValues([missing])
        .setFontWeight('bold').setBackground('#1e1b4b').setFontColor('#ffffff');
    }
  }
  return sheet;
}

function parseBody_(e) {
  if (e && e.postData && e.postData.contents) {
    try { return JSON.parse(e.postData.contents); } catch (ignore) {}
  }
  return (e && e.parameter) || {};
}

function cleanLead_(b) {
  function s(v, max) {
    v = (v == null ? '' : String(v)).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim();
    return v.slice(0, max || CONFIG.MAX_FIELD_LENGTH);
  }
  return {
    name: s(b.name, 120),
    company: s(b.company, 160),
    email: s(b.email, 160).toLowerCase(),
    phone: s(b.phone, 40),
    category: s(b.category, 80),
    product: s(b.product, 120) || 'Custom Project',
    plan: s(b.plan, 120),
    budget: s(b.budget, 80),
    timeline: s(b.timeline, 80),
    requestedFeatures: s(b.requestedFeatures, 2000),
    message: s(b.message),
    page: s(b.page, 300),
    referrer: s(b.referrer, 300),
    utm: s(b.utm, 300),
    userAgent: s(b.userAgent, 300)
  };
}

function validateLead_(l) {
  var errs = [];
  if (l.name.length < 2) errs.push('name');
  if (!l.email && !l.phone) errs.push('email');
  if (l.email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(l.email)) errs.push('email');
  if (l.phone && !/^[+\d][\d\s\-()]{6,}$/.test(l.phone)) errs.push('phone');
  if (getCms_(false).inquiryCategories.indexOf(l.category) === -1) errs.push('category');
  return errs;
}

/** Prevents spreadsheet formula injection from form input. */
function safeCell_(v) {
  v = v == null ? '' : String(v);
  return /^[=+\-@\t\r]/.test(v) ? "'" + v : v;
}

function makeReference_() {
  var d = Utilities.formatDate(new Date(), 'Asia/Kuala_Lumpur', 'yyMMdd');
  var rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return 'PEL-' + d + '-' + rand;
}

function slugify_(s) {
  return String(s).toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function notify_(r) {
  if (!CONFIG.NOTIFY_EMAIL) return;
  try {
    var lines = Object.keys(r).filter(function (k) { return r[k] && k !== 'User_Agent'; })
      .map(function (k) { return k.replace(/_/g, ' ') + ': ' + r[k]; });
    MailApp.sendEmail({
      to: CONFIG.NOTIFY_EMAIL,
      subject: '[ProEase Labs] ' + r.Inquiry_Category + ' — ' + r.Name + (r.Company ? ' (' + r.Company + ')' : ''),
      body: lines.join('\n'),
      replyTo: r.Email || undefined
    });
  } catch (ignore) {}
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

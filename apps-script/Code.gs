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
  TAB_CUSTOMERS: 'Customers',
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
  if (isPayAction_(incoming.action)) return payAction_(incoming);
  if (typeof isIntakeAction_ === 'function' && isIntakeAction_(incoming.action)) return intakeAction_(incoming);
  if (!incoming.action && incoming.billcode) return toyyibCallback_(incoming);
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

    // Customer list first (its own lock); a problem there never stops the enquiry.
    var customerId = typeof syncCustomer_ === 'function' ? syncCustomer_({ name: lead.name, company: lead.company, email: lead.email, phone: lead.phone, source: 'Website enquiry' }) : '';
    lock.waitLock(10000);
    var sheet = getOrCreateTab_(CONFIG.TAB_ENQUIRIES, enquiryHeaders_());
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
      Follow_Up_Notes: '',
      Customer_ID: customerId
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
  return ['adminQuoteMarkAccepted', 'adminCustomersRebuild', 'adminProjectSave', 'adminUserSave', 'adminFeatureSave', 'adminRequestUpdate', 'adminQuoteSave', 'adminQuotePdf', 'adminQuoteDocument', 'adminQuoteEmail', 'adminQuotePayLink', 'adminQuoteConfirmPayment', 'adminQuoteRejectPayment', 'adminQuoteResetPayment', 'adminCustomerSave', 'adminQuoteMessage', 'adminEnquiryAdd'].indexOf(action) !== -1 ||
    (typeof INTAKE_ADMIN_ACTIONS_ !== 'undefined' && INTAKE_ADMIN_ACTIONS_.indexOf(action) !== -1) ||
    (typeof BIJAK_ADMIN_ACTIONS_ !== 'undefined' && BIJAK_ADMIN_ACTIONS_.indexOf(action) !== -1) ||
    (typeof SETUP_ADMIN_ACTIONS_ !== 'undefined' && SETUP_ADMIN_ACTIONS_.indexOf(action) !== -1);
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
    if (body.sessionRole === 'worker') projects.forEach(function (p) { p.Admin_URL = ''; if (typeof setupStripForWorker_ === 'function') setupStripForWorker_(p); });
    return {
      ok: true,
      adminVersion: 2,
      role: body.sessionRole || 'owner',
      requests: sheetObjects_(CONFIG.TAB_ENQUIRIES, 500),
      products: cms.products,
      websiteFeatures: body.sessionRole === 'owner' ? websiteFeatureRows_(true) : [],
      projects: projects,
      company: cms.company,
      inquiryCategories: cms.inquiryCategories || [],
      enquiryChannels: MANUAL_ENQUIRY_CHANNELS_,
      quotations: body.sessionRole === 'owner' ? sheetObjects_(CONFIG.TAB_QUOTES, 250) : [],
      customers: body.sessionRole === 'owner' ? sheetObjects_(CONFIG.TAB_CUSTOMERS, 1000) : [],
      users: body.sessionRole === 'owner' ? sheetObjects_(CONFIG.TAB_USERS, 500).map(publicUser_) : [],
      // Owner and team (read-only) both see intake requests. The token hash is never sent.
      intakeRequests: typeof intakeAdminRows_ === 'function' ? intakeAdminRows_() : [],
      intakeQuestions: typeof intakeQuestions_ === 'function' ? intakeQuestions_() : [],
      // Customer setup: import log (counts, dates and outcomes only) and the fixed lists the console shows.
      setupImports: body.sessionRole === 'owner' && typeof setupImportRows_ === 'function' ? setupImportRows_() : [],
      setupStages: typeof SETUP_ !== 'undefined' ? SETUP_.STAGES : [],
      setupFileStatuses: typeof SETUP_ !== 'undefined' ? SETUP_.FILE_STATUSES : []
    };
  }
  if (typeof INTAKE_ADMIN_ACTIONS_ !== 'undefined' && INTAKE_ADMIN_ACTIONS_.indexOf(body.action) !== -1) return intakeAdminAction_(body);
  if (typeof BIJAK_ADMIN_ACTIONS_ !== 'undefined' && BIJAK_ADMIN_ACTIONS_.indexOf(body.action) !== -1) return bijakAdminAction_(body);
  if (typeof SETUP_ADMIN_ACTIONS_ !== 'undefined' && SETUP_ADMIN_ACTIONS_.indexOf(body.action) !== -1) return setupAdminAction_(body);
  if (body.action === 'adminProjectSave') return saveProject_(body.project || {});
  if (body.action === 'adminUserSave') return saveWorker_(body.user || {});
  if (body.action === 'adminFeatureSave') return saveWebsiteFeature_(body.feature || {});
  if (body.action === 'adminRequestUpdate') return updateRequest_(body.request || {});
  if (body.action === 'adminEnquiryAdd') return addManualEnquiry_(body.enquiry || {}, body);
  if (body.action === 'adminQuoteSave') return saveQuote_(body.quote || {});
  if (body.action === 'adminQuotePdf') {
    var pdfQuote = findQuote_(String(body.quoteId || ''));
    if (!pdfQuote) throw new Error('Quotation not found.');
    var pdf = quotePdf_(pdfQuote);
    return { ok: true, filename: pdf.getName(), mimeType: MimeType.PDF, base64: Utilities.base64Encode(pdf.getBytes()) };
  }
  if (body.action === 'adminQuoteDocument') return quoteDocument_(String(body.quoteId || ''), String(body.documentType || 'quotation'), body.receipt || {});
  if (body.action === 'adminQuoteEmail') return emailQuote_(String(body.quoteId || ''), String(body.documentType || 'quotation'));
  if (body.action === 'adminQuotePayLink') return adminPayLink_(String(body.quoteId || ''));
  if (body.action === 'adminQuoteConfirmPayment') return adminConfirmPayment_(body);
  if (body.action === 'adminQuoteRejectPayment') return adminRejectPayment_(body.quoteId);
  if (body.action === 'adminQuoteResetPayment') return adminResetPayment_(body.quoteId);
  if (body.action === 'adminCustomerSave') return saveCustomer_(body.customer || {});
  if (body.action === 'adminCustomersRebuild') return rebuildCustomers_();
  if (body.action === 'adminQuoteMarkAccepted') return adminMarkAccepted_(body);
  if (body.action === 'adminQuoteMessage') return adminQuoteMessage_(String(body.quoteId || ''), String(body.kind || ''));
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

/** Default for Company_Profile whatsapp_reply_message (also the fallback in assets/js/intake-prefill.js). */
var WHATSAPP_REPLY_DEFAULT_ = 'Hi {first_name}, thank you for contacting {brand} (ref {reference}). How can I help you?';

/** How a hand-logged enquiry reached you. Saved as Source_Page "Manual: <channel>". */
var MANUAL_ENQUIRY_CHANNELS_ = ['Phone call', 'WhatsApp', 'Walk-in', 'Email', 'Social media', 'Referral', 'Event', 'Other'];

/** Owner logs an enquiry by hand (phone, WhatsApp, walk-in...). Same tab, columns and PEL- reference as website ones. */
function addManualEnquiry_(input, body) {
  var lead = cleanLead_(input);
  var channel = cleanText_(input.channel, 40);
  if (MANUAL_ENQUIRY_CHANNELS_.indexOf(channel) === -1) throw new Error('Choose how the enquiry came in.');
  if (lead.name.length < 2) throw new Error('Enter the customer name.');
  if (!lead.email && !lead.phone) throw new Error('Enter an email address or a WhatsApp / phone number.');
  if (lead.email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(lead.email)) throw new Error('Enter a valid email address or leave it empty.');
  if (lead.phone && !/^[+\d][\d\s\-()]{6,}$/.test(lead.phone)) throw new Error('Enter a valid phone number or leave it empty.');
  var categories = getCms_(false).inquiryCategories || [];
  if (categories.length && categories.indexOf(lead.category) === -1) throw new Error('Choose an enquiry type.');
  if (!lead.category) throw new Error('Choose an enquiry type.');
  var who = body.sessionRole === 'owner' ? 'Owner' : String(body.sessionEmail || 'Team');
  var record = {
    Timestamp: new Date(), Reference: '', Name: lead.name, Company: lead.company, Email: lead.email, Phone_WhatsApp: lead.phone,
    Inquiry_Category: lead.category, Selected_Product: lead.product, Selected_Plan: lead.plan, Budget: lead.budget, Timeline: lead.timeline,
    Requested_Features: '', Message_Requirements: lead.message, Source_Page: 'Manual: ' + channel, Referrer: '', UTM: '',
    User_Agent: 'Added in admin console by ' + who, Status: 'New', Follow_Up_Notes: cleanText_(input.notes, 2000)
  };
  record.Customer_ID = typeof syncCustomer_ === 'function' ? syncCustomer_({ customerId: input.customerId, name: lead.name, company: lead.company, email: lead.email, phone: lead.phone, source: 'Enquiry (added by hand)' }) : '';
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var sheet = getOrCreateTab_(CONFIG.TAB_ENQUIRIES, enquiryHeaders_());
    record.Reference = makeReference_();
    while (findRowByValue_(sheet, 'Reference', record.Reference)) record.Reference = makeReference_();
    var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    sheet.appendRow(headers.map(function (h) { var v = record.hasOwnProperty(h) ? record[h] : ''; return (v instanceof Date) ? v : safeCell_(v); }));
  } finally {
    try { lock.releaseLock(); } catch (ignore) {}
  }
  return { ok: true, reference: record.Reference, customerId: record.Customer_ID };
}

/** Enquiries_&_Requests and Quotations columns, plus the ones added for the customer list and due dates. */
function projectHeaders_() { return typeof SETUP_PROJECT_HEADERS_ !== 'undefined' ? SEED.projectHeaders.concat(SETUP_PROJECT_HEADERS_) : SEED.projectHeaders; }
function enquiryHeaders_() { return SEED.enquiryHeaders.indexOf('Customer_ID') === -1 ? SEED.enquiryHeaders.concat(['Customer_ID']) : SEED.enquiryHeaders; }
function quoteHeaders_() {
  return SEED.quoteHeaders.concat(['Customer_ID', 'Due_Date'].filter(function (h) { return SEED.quoteHeaders.indexOf(h) === -1; }));
}

function saveQuote_(input) {
  var lines = Array.isArray(input.lines) ? input.lines : [];
  var cleanLines = lines.map(function (line) {
    var description = cleanText_(line.description, 200);
    var note = String(line.note == null ? '' : line.note).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000B-\u001F]/g, ' ').trim().slice(0, 500);
    var quantity = Number(line.quantity);
    var unitPrice = Number(line.unitPrice);
    if (!description || !isFinite(quantity) || quantity <= 0 || quantity > 100000 || !isFinite(unitPrice) || unitPrice < 0 || unitPrice > 1000000000) {
      throw new Error('Each quotation line needs a description, a positive quantity and a valid unit price.');
    }
    var clean = { description: description, quantity: quantity, unitPrice: cents_(unitPrice), amount: cents_(quantity * unitPrice) };
    if (note) clean.note = note;
    return clean;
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
    Valid_Until: '',
    Discount_Reason: cleanText_(input.discountReason, 300),
    Notes: cleanText_(input.notes, 3000),
    Status: 'Draft',
    Sent_At: ''
  };
  if (!quote.Customer_Name) throw new Error('Customer name is required.');
  var today = ymdKL_(new Date());
  var untilInput = /^\d{4}-\d{2}-\d{2}$/.test(String(input.validUntil || '')) ? String(input.validUntil) : addDaysYmd_(today, quote.Validity_Days);
  if (isNaN(new Date(untilInput + 'T00:00:00+08:00').getTime())) throw new Error('Choose a valid "valid until" date.');
  quote.Valid_Until = untilInput;
  quote.Validity_Days = Math.max(1, Math.round((new Date(untilInput + 'T12:00:00+08:00') - new Date(today + 'T12:00:00+08:00')) / 86400000));

  if (quote.Valid_Until < today && !findQuote_(id)) throw new Error('The "valid until" date cannot be in the past.');
  var sheet = getOrCreateTab_(CONFIG.TAB_QUOTES, quoteHeaders_());
  var rowNumber = findRowByValue_(sheet, 'Quote_ID', id);
  if (rowNumber) {
    var existingQuote = rowObject_(sheet, rowNumber);
    var changedFields = ['Request_Reference', 'Customer_Name', 'Customer_Company', 'Customer_Email', 'Customer_Phone', 'Currency', 'Line_Items_JSON', 'Subtotal', 'Discount_Type', 'Discount_Value', 'Discount_Amount', 'Total', 'Valid_Until', 'Discount_Reason', 'Notes'];
    var changed = changedFields.some(function (key) {
      if (key === 'Valid_Until') return normYmd_(existingQuote.Valid_Until) !== quote.Valid_Until;
      var before = key === 'Subtotal' || key === 'Discount_Value' || key === 'Discount_Amount' || key === 'Total' || key === 'Validity_Days'
        ? amountNumber_(existingQuote[key]) !== amountNumber_(quote[key])
        : String(existingQuote[key] || '') !== String(quote[key] || '');
      return before;
    });
    if (changed && ['Accepted', 'Payment Submitted', 'Paid'].indexOf(String(existingQuote.Status)) !== -1) throw new Error('This quotation was accepted by the customer and can no longer be edited. Create a new quotation instead.');
    PAY_COLUMNS_.forEach(function (c) { quote[c] = existingQuote[c] || ''; });
    if (normYmd_(existingQuote.Valid_Until) === quote.Valid_Until) quote.Validity_Days = amountNumber_(existingQuote.Validity_Days) || quote.Validity_Days;
    if (!existingQuote.Accepted_At && quote.Valid_Until < today) throw new Error('The "valid until" date has passed. Choose today or a later date so the customer can still accept it.');
    quote.Created_At = existingQuote.Created_At || quote.Created_At;
    quote.Status = changed ? 'Draft' : (existingQuote.Status || 'Draft');
    quote.Sent_At = changed ? '' : (existingQuote.Sent_At || '');
    quote.Customer_ID = existingQuote.Customer_ID || '';
  }
  if (typeof syncCustomer_ === 'function') {
    var customerId = syncCustomer_({ customerId: cleanText_(input.customerId, 40) || quote.Customer_ID, name: quote.Customer_Name, company: quote.Customer_Company,
      email: quote.Customer_Email, phone: quote.Customer_Phone, source: 'Quotation' });
    if (customerId) quote.Customer_ID = customerId;
  }
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0];
  var row = headers.map(function (header) {
    var value = quote.hasOwnProperty(header) ? quote[header] : '';
    if (header === 'Valid_Until') return "'" + value;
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
  if (documentType === 'receipt') {
    if (String(quote.Payment_Status) !== 'Paid') throw new Error('This quotation has not been paid yet.');
    payEmailCustomer_(quote, 'receipt');
    return { ok: true, message: 'Receipt emailed to ' + quote.Customer_Email + '.' };
  }
  var type = documentType === 'invoice' ? 'invoice' : 'quotation';
  var pdf = quotePdf_(quote, type, {});
  var brand = getCms_(true).company.brand_name || 'ProEase Labs';
  try {
    MailApp.sendEmail({
      to: quote.Customer_Email,
      subject: (type === 'invoice' ? 'Your invoice ' : 'Your quotation ') + quote.Quote_ID + ' from ' + brand + ' — thank you for choosing us',
      body: customerMessage_(quote, type, 'email'),
      attachments: [pdf]
    });
  } catch (err) {
    var reason = String(err && err.message || err);
    if (/authori[sz]|permission|scope/i.test(reason)) throw new Error('Email sending needs authorisation. In the Google Sheet, run ProEase CMS → Authorize quotation email, then try again.');
    throw new Error('Email could not be sent: ' + reason);
  }
  if (quote.Accepted_At) updateQuoteFields_(quoteId, { Sent_At: new Date() });
  else updateQuoteFields_(quoteId, { Status: type === 'invoice' ? 'Invoiced' : 'Emailed', Sent_At: new Date() });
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

var PROEASE_LOGO_DATA_URI = 'data:image/png;base64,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';

function documentLogoDataUri_() { return PROEASE_LOGO_DATA_URI; }

/** Text appended to quotation emails so the customer can accept online. */
function payLinkNote_(quote, type) {
  if (type !== 'quotation') return '';
  try { return '\n\nReview and accept this quotation online (then get your invoice and pay):\n' + adminPayLink_(quote.Quote_ID).link; } catch (ignore) { return ''; }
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
  var projects = getOrCreateTab_(CONFIG.TAB_PROJECTS, projectHeaders_());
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
  var sheet = getOrCreateTab_(CONFIG.TAB_PROJECTS, projectHeaders_());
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

function normYmd_(v) {
  var t = String(v || '').replace(/^'/, '');
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
  var d = new Date(t);
  return isNaN(d.getTime()) ? '' : ymdKL_(d);
}
function ymdKL_(d) { return Utilities.formatDate(d, 'Asia/Kuala_Lumpur', 'yyyy-MM-dd'); }
function addDaysYmd_(ymd, days) { return ymdKL_(new Date(new Date(ymd + 'T12:00:00+08:00').getTime() + Number(days) * 86400000)); }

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
    if (name === CONFIG.TAB_COMPANY || name === CONFIG.TAB_PRODUCTS || name === CONFIG.TAB_PROJECTS || name === CONFIG.TAB_FEATURES || name === 'Intake_Questions') clearCache();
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
    .addItem('Payments setup (DuitNow / ToyyibPay)', 'paymentsSetup')
    .addItem('Check DuitNow QR', 'testDuitnowQr')
    .addSeparator()
    .addItem('BijakLearn Junior: connect', 'configureBijakBridge')
    .addItem('BijakLearn Junior: check connection', 'checkBijakBridge')
    .addSeparator()
    .addItem('ProEase+ setup: set signing secret', 'configureSigningSecret')
    .addItem('ProEase+ setup: check signing secret', 'checkSigningSecret')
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
  if (companyKeys.indexOf('whatsapp_reply_message') === -1) {
    company.appendRow(['whatsapp_reply_message', WHATSAPP_REPLY_DEFAULT_, 'Text for Reply on WhatsApp in the admin Requests tab. {first_name}, {name}, {reference} and {brand} are filled in.']);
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

  getOrCreateTab_(CONFIG.TAB_PROJECTS, projectHeaders_());
  syncProjectDirectory_();
  var featureSheet = getOrCreateTab_(CONFIG.TAB_FEATURES, SEED.featureHeaders);
  if (featureSheet.getLastRow() < 2 && SEED.websiteFeatures.length) {
    featureSheet.getRange(2, 1, SEED.websiteFeatures.length, SEED.featureHeaders.length).setValues(SEED.websiteFeatures);
  }
  featureSheet.setFrozenRows(1);
  var users = getOrCreateTab_(CONFIG.TAB_USERS, SEED.userHeaders);
  var userStatusCol = SEED.userHeaders.indexOf('Status') + 1;
  users.getRange(2, userStatusCol, 1000, 1).setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(['Active', 'Disabled'], true).setAllowInvalid(false).build());

  getOrCreateTab_(CONFIG.TAB_CUSTOMERS, typeof customerHeaders_ === 'function' ? customerHeaders_() : SEED.customerHeaders);
  var enquiries = getOrCreateTab_(CONFIG.TAB_ENQUIRIES, enquiryHeaders_());
  var quotations = getOrCreateTab_(CONFIG.TAB_QUOTES, quoteHeaders_());
  quotations.setFrozenRows(1);
  var statusCol = SEED.enquiryHeaders.indexOf('Status') + 1;
  if (statusCol > 0) {
    var rule = SpreadsheetApp.newDataValidation()
      .requireValueInList(['New', 'Contacted', 'Demo Scheduled', 'Quoted', 'Won', 'Lost'], true)
      .setAllowInvalid(true).build();
    enquiries.getRange(2, statusCol, 1000, 1).setDataValidation(rule);
  }
  enquiries.getRange(2, 1, 1000, 1).setNumberFormat('yyyy-mm-dd hh:mm:ss');
  if (typeof setupIntakeTabs_ === 'function') setupIntakeTabs_();
  if (typeof setupSetupTabs_ === 'function') setupSetupTabs_();

  // Billing settings and the payment ledger, then the customer list from existing records.
  if (companyKeys.indexOf('invoice_due_days') === -1) {
    company.appendRow(['invoice_due_days', '7', 'Days a customer has to pay after accepting a quotation. Sets the due date on new invoices; the admin console marks unpaid invoices red 1 day before.']);
  }
  if (companyKeys.indexOf('whatsapp_followup_message') === -1) {
    company.appendRow(['whatsapp_followup_message', FOLLOWUP_MESSAGE_DEFAULT_, 'Follow up on WhatsApp for quotations not accepted yet. {first_name}, {name}, {quote_no}, {documents}, {total}, {valid_until}, {link} and {brand} are filled in.']);
  }
  if (companyKeys.indexOf('whatsapp_payment_reminder_message') === -1) {
    company.appendRow(['whatsapp_payment_reminder_message', PAYMENT_REMINDER_DEFAULT_, 'Payment reminder on WhatsApp for unpaid invoices. {first_name}, {name}, {invoice_no}, {quote_no}, {documents}, {total}, {due_date}, {link} and {brand} are filled in.']);
  }
  var summary = '';
  try { if (typeof setupPaymentLedger_ === 'function') summary += setupPaymentLedger_() + ' '; } catch (err) { summary += 'Payment ledger: ' + err.message + ' '; }
  try { if (typeof rebuildCustomers_ === 'function') summary += rebuildCustomers_().message; } catch (err) { summary += 'Customer list: ' + err.message; }

  clearCache();
  try { SpreadsheetApp.getUi().alert('ProEase CMS is ready. Product names and prices are read from Products. Set an admin password, then deploy the web app.' + (summary ? '\n\n' + summary : '')); } catch (ignore) {}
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
  if (typeof clearIntakeCache_ === 'function') clearIntakeCache_();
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


/* ------------------------------ customers ------------------------------ */

function saveCustomer_(input) {
  var name = cleanText_(input.Name, 140);
  if (!name) throw new Error('Customer name is required.');
  var email = cleanText_(input.Email, 160).toLowerCase();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) throw new Error('Enter a valid email address or leave it empty.');
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var data = loadCustomers_(), now = new Date();
    var givenId = cleanText_(input.Customer_ID, 60);
    var current = null;
    if (givenId) {
      current = data.list.filter(function (c) { return String(c.Customer_ID) === givenId; })[0] || null;
      if (!current) throw new Error('This customer could not be found. Refresh and try again.');
    } else {
      // Same email or phone as a saved customer: update that one instead of making a duplicate.
      var idx = customerMatchIndex_(data.list, { name: name, email: email, phone: input.Phone });
      current = idx === -1 ? null : data.list[idx];
    }
    var record = current || { Customer_ID: nextCustomerId_(data.list), Created_At: now, Customer_Type: 'Enquiry', Accepted_Quotes: 0, Sources: '', Last_Activity: now };
    record.Name = name; record.Company = cleanText_(input.Company, 160); record.Email = email;
    record.Phone = cleanText_(input.Phone, 50); record.Address = cleanText_(input.Address, 400); record.Notes = cleanText_(input.Notes, 2000);
    record.Status = /^archived$/i.test(String(input.Status || '')) ? 'Archived' : 'Active';
    record.Updated_At = now;
    var sources = String(record.Sources || '').split('|').map(function (x) { return x.trim(); }).filter(Boolean);
    if (sources.indexOf('Added in Customers') === -1 && !current) { sources.push('Added in Customers'); record.Sources = sources.join(' | '); }
    var n = acceptedCountFor_(record, sheetObjects_(CONFIG.TAB_QUOTES, 5000));
    record.Accepted_Quotes = n; record.Customer_Type = customerTypeFor_(n, record.Sources);
    saveCustomerRow_(data.sheet, record);
    var out = {}; Object.keys(record).forEach(function (k) { if (k !== '_row') out[k] = record[k]; });
    return { ok: true, customer: out, merged: !!(current && !givenId) };
  } finally {
    try { lock.releaseLock(); } catch (ignore) {}
  }
}

function phoneKey_(v) { var d = String(v || '').replace(/\D/g, ''); return d.length >= 8 ? d.slice(-9) : ''; }

/** Finds the saved customer profile that matches a quote (by email, then phone, then exact name). */
function customerForQuote_(quote) {
  var list = sheetObjects_(CONFIG.TAB_CUSTOMERS, 2000);
  var email = String(quote.Customer_Email || '').trim().toLowerCase(), phone = phoneKey_(quote.Customer_Phone), name = String(quote.Customer_Name || '').trim().toLowerCase();
  var hit = null;
  list.forEach(function (c) {
    if (hit) return;
    if (email && String(c.Email || '').trim().toLowerCase() === email) hit = c;
    else if (phone && phoneKey_(c.Phone) === phone) hit = c;
  });
  if (!hit && name) list.forEach(function (c) { if (!hit && String(c.Name || '').trim().toLowerCase() === name && !c.Email && !c.Phone) hit = c; });
  return hit;
}

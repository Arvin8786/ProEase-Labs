/**
 * ProEase Labs - customer intake form (one-time links, sheet-driven questions)
 * ----------------------------------------------------------------------------
 * Paste next to Code.gs, Seed.gs, Payments.gs and Documents.gs, then run
 * ProEase CMS > Set up / repair tabs. That creates two tabs:
 *
 *   Intake_Questions  the questions the form shows. Edit, hide or reorder them in
 *                     the sheet; no code changes. Cache clears on edit.
 *   Intake_Requests   one row per link: hashed token, status, expiry, products,
 *                     answers (JSON), dates, notes and a timeline.
 *
 * Customer link:   intake.html?i=<Intake_ID>&t=<token>
 * The token is long and random. Only a salted SHA-256 hash is stored, so the
 * sheet never holds a working link. The server checks the token on every call;
 * on submit it saves the answers, marks the row Submitted and burns the token
 * in one locked step. A burned token can still be recognised, so its link shows
 * "submitted and closed" instead of the form, and it can never submit again.
 */

var INTAKE_ = {
  TAB_REQUESTS: 'Intake_Requests',
  TAB_QUESTIONS: 'Intake_Questions',
  CACHE_KEY: 'proease_intake_q_v1',
  CACHE_SECONDS: 300,
  DEFAULT_EXPIRY_DAYS: 14,
  MAX_EXPIRY_DAYS: 90,
  MAX_FAILURES: 10,            // wrong tokens for one Intake_ID before it is locked
  LOCK_SECONDS: 900,           // 15 minutes
  DUPLICATE_SECONDS: 30,
  MAX_ANSWERS_CHARS: 40000,    // a sheet cell holds 50,000 characters
  CLOSED_MESSAGE: 'This form has been submitted and is now closed. Thank you.',
  TYPES: ['text', 'textarea', 'select', 'multiselect', 'radio', 'checkbox', 'number', 'date', 'email', 'phone', 'link'],
  STATUS_SENT: 'Link sent',
  STATUS_SUBMITTED: 'Submitted',
  STATUS_CLOSED: 'Closed',
  STATUS_DELETED: 'Deleted',   // kept in the sheet, hidden in the console; the link no longer works
  STATUS_SUPERSEDED: 'Superseded' // a newer form with these answers filled in was sent; kept, hidden in the console
};

var INTAKE_REQUEST_HEADERS_ = ['Intake_ID', 'Token_Hash', 'Status', 'Created_At', 'Created_By', 'Expires_On', 'Customer_Name', 'Customer_Email', 'Customer_Phone', 'Products', 'Answers_JSON', 'Submitted_At', 'Opened_At', 'Notes', 'Timeline_JSON', 'Enquiry_Ref', 'Previous_ID', 'Prefill_JSON', 'Customer_ID'];
var INTAKE_QUESTION_HEADERS_ = ['Section', 'Order', 'Question_ID', 'Label', 'Type', 'Options', 'Required', 'Applies_To', 'Show_If', 'Help_Text', 'Visible'];

/* Seed rows. Applies_To blank = everyone. The product sections are examples to review and edit in the sheet. */
var INTAKE_SEED_QUESTIONS_ = [
  ['About you and your business', 110, 'q_business_name', 'Business name', 'text', '', 'TRUE', '', '', '', 'TRUE'],
  ['About you and your business', 120, 'q_your_name', 'Your name', 'text', '', 'TRUE', '', '', '', 'TRUE'],
  ['About you and your business', 130, 'q_email', 'Email', 'email', '', 'TRUE', '', '', '', 'TRUE'],
  ['About you and your business', 140, 'q_phone', 'Phone or WhatsApp', 'phone', '', 'TRUE', '', '', 'Include the country code, for example 60123456789.', 'TRUE'],
  ['About you and your business', 150, 'q_country', 'Country', 'radio', 'Malaysia | Singapore | Other', 'TRUE', '', '', '', 'TRUE'],
  ['About you and your business', 160, 'q_reg_no', 'Registration number (SSM or UEN)', 'text', '', 'FALSE', '', '', 'Leave blank if you are not registered yet.', 'TRUE'],
  ['About you and your business', 170, 'q_address', 'Business address', 'textarea', '', 'FALSE', '', '', '', 'TRUE'],
  ['About you and your business', 180, 'q_website', 'Website', 'link', '', 'FALSE', '', '', 'Starts with https://', 'TRUE'],
  ['About you and your business', 190, 'q_staff', 'How many staff?', 'number', '', 'FALSE', '', '', '', 'TRUE'],
  ['About you and your business', 195, 'q_outlets', 'How many outlets or branches?', 'number', '', 'FALSE', '', '', '', 'TRUE'],
  ['What you need', 210, 'q_build', 'What do you want us to build or set up?', 'textarea', '', 'TRUE', '', '', 'A few sentences is enough.', 'TRUE'],
  ['What you need', 220, 'q_products_interest', 'Which of our products interest you?', 'multiselect', 'ProEase+ | BijakLearn | FL by Muhd Isa | Custom project | Not sure yet', 'FALSE', '', '', '', 'TRUE'],
  ['What you need', 230, 'q_current_tools', 'What do you use today?', 'textarea', '', 'FALSE', '', '', 'For example Excel, paper or another system.', 'TRUE'],
  ['What you need', 240, 'q_pain', 'What is not working today?', 'textarea', '', 'FALSE', '', '', '', 'TRUE'],
  ['What you need', 250, 'q_deadline', 'Any deadline?', 'date', '', 'FALSE', '', '', '', 'TRUE'],
  ['Budget and timing', 310, 'q_budget', 'Budget', 'select', 'Below RM 5,000 | RM 5,000 to RM 15,000 | RM 15,000 to RM 50,000 | Above RM 50,000 | Not sure yet', 'FALSE', '', '', '', 'TRUE'],
  ['Budget and timing', 320, 'q_target_start', 'Target start', 'date', '', 'FALSE', '', '', '', 'TRUE'],
  ['Budget and timing', 330, 'q_go_live', 'Target go-live', 'date', '', 'FALSE', '', '', '', 'TRUE'],
  ['People and access', 410, 'q_users_who', 'Who will use it?', 'textarea', '', 'FALSE', '', '', 'For example owners, managers, cashiers, teachers or parents.', 'TRUE'],
  ['People and access', 420, 'q_user_count', 'Roughly how many users?', 'number', '', 'FALSE', '', '', '', 'TRUE'],
  ['People and access', 430, 'q_approver', 'Who approves decisions on your side?', 'text', '', 'FALSE', '', '', 'Name and role.', 'TRUE'],
  ['ProEase+', 510, 'q_pp_scope', 'Do you need ERP, HRM or both?', 'radio', 'ERP | HRM | Both', 'TRUE', 'proease-plus | proease-erp | proease-hrm', '', '', 'TRUE'],
  ['ProEase+', 520, 'q_pp_industry', 'Your industry', 'text', '', 'FALSE', 'proease-plus | proease-erp | proease-hrm', '', 'For example retail, food and beverage or services.', 'TRUE'],
  ['ProEase+', 530, 'q_pp_setup', 'How is your business set up?', 'radio', 'One place | Several outlets with a head office', 'FALSE', 'proease-plus | proease-erp | proease-hrm', '', '', 'TRUE'],
  ['ProEase+', 540, 'q_pp_current_system', 'Current system', 'text', '', 'FALSE', 'proease-plus | proease-erp | proease-hrm', '', '', 'TRUE'],
  ['ProEase+', 550, 'q_pp_modules', 'Modules you want', 'multiselect', 'Sales and POS | Inventory | Purchasing | Accounting | Payroll | Leave and attendance | Staff records', 'FALSE', 'proease-plus | proease-erp | proease-hrm', '', '', 'TRUE'],
  ['ProEase+', 560, 'q_pp_staff_id', 'How do you number staff IDs?', 'text', '', 'FALSE', 'proease-plus | proease-erp | proease-hrm', '', 'For example EMP001, or by outlet.', 'TRUE'],
  ['BijakLearn', 610, 'q_bl_type', 'School or centre type', 'radio', 'Primary school | Secondary school | Tuition centre | Homeschool | Other', 'TRUE', 'bijaklearn | bijaktutor', '', '', 'TRUE'],
  ['BijakLearn', 620, 'q_bl_students', 'Number of students', 'number', '', 'FALSE', 'bijaklearn | bijaktutor', '', '', 'TRUE'],
  ['BijakLearn', 630, 'q_bl_years', 'Year levels', 'multiselect', 'Year 1 | Year 2 | Year 3 | Year 4 | Year 5 | Year 6 | Form 1 to 3 | Form 4 to 5', 'FALSE', 'bijaklearn | bijaktutor', '', '', 'TRUE'],
  ['BijakLearn', 640, 'q_bl_subjects', 'Subjects', 'text', '', 'FALSE', 'bijaklearn | bijaktutor', '', '', 'TRUE'],
  ['BijakLearn', 650, 'q_bl_users', 'Who are the users?', 'multiselect', 'Students | Teachers | Parents | Admin staff', 'FALSE', 'bijaklearn | bijaktutor', '', '', 'TRUE'],
  ['FL by Muhd Isa', 710, 'q_fl_purpose', 'What is the page or service for?', 'textarea', '', 'TRUE', 'flbymuhdisa', '', '', 'TRUE'],
  ['FL by Muhd Isa', 720, 'q_fl_products', 'Products or content', 'textarea', '', 'FALSE', 'flbymuhdisa', '', '', 'TRUE'],
  ['FL by Muhd Isa', 730, 'q_fl_channels', 'Sales channels', 'multiselect', 'WhatsApp | Instagram | TikTok | Facebook | Website | In person', 'FALSE', 'flbymuhdisa', '', '', 'TRUE'],
  ['Custom project', 810, 'q_cp_platforms', 'Platforms', 'multiselect', 'Website | Android app | iPhone app | Desktop | Not sure', 'FALSE', 'custom', '', '', 'TRUE'],
  ['Custom project', 820, 'q_cp_features', 'Features you want', 'textarea', '', 'TRUE', 'custom', '', '', 'TRUE'],
  ['Custom project', 830, 'q_cp_examples', 'Similar examples', 'textarea', '', 'FALSE', 'custom', '', 'Links to apps or sites you like.', 'TRUE'],
  ['Extras', 910, 'q_links', 'Reference links', 'textarea', '', 'FALSE', '', '', 'Paste links, one per line. Please do not send files here.', 'TRUE'],
  ['Extras', 920, 'q_anything_else', 'Anything else?', 'textarea', '', 'FALSE', '', '', '', 'TRUE'],
  ['Consent', 990, 'q_pdpa', 'I agree that ProEase Labs may use these details to contact me about this request and prepare a proposal.', 'checkbox', '', 'TRUE', '', '', 'We keep your details private under the PDPA and use them only for this request. You can ask us to update or delete them at any time.', 'TRUE']
];

/* ------------------------------- setup ---------------------------------- */

/** Called from setupSheets(). Creates the two tabs and seeds questions only when the tab is empty. */
function setupIntakeTabs_() {
  var requests = getOrCreateTab_(INTAKE_.TAB_REQUESTS, INTAKE_REQUEST_HEADERS_);
  var questions = getOrCreateTab_(INTAKE_.TAB_QUESTIONS, INTAKE_QUESTION_HEADERS_);
  if (questions.getLastRow() < 2) {
    questions.getRange(2, 1, INTAKE_SEED_QUESTIONS_.length, INTAKE_QUESTION_HEADERS_.length).setValues(INTAKE_SEED_QUESTIONS_);
  }
  try {
    var rows = Math.max(200, questions.getLastRow() + 100);
    var tf = SpreadsheetApp.newDataValidation().requireValueInList(['TRUE', 'FALSE'], true).setAllowInvalid(true).build();
    questions.getRange(2, INTAKE_QUESTION_HEADERS_.indexOf('Type') + 1, rows, 1).setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(INTAKE_.TYPES, true).setAllowInvalid(true).build());
    questions.getRange(2, INTAKE_QUESTION_HEADERS_.indexOf('Required') + 1, rows, 1).setDataValidation(tf);
    questions.getRange(2, INTAKE_QUESTION_HEADERS_.indexOf('Visible') + 1, rows, 1).setDataValidation(tf);
    requests.getRange(2, INTAKE_REQUEST_HEADERS_.indexOf('Status') + 1, 1000, 1).setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList([INTAKE_.STATUS_SENT, INTAKE_.STATUS_SUBMITTED, INTAKE_.STATUS_CLOSED, INTAKE_.STATUS_DELETED, INTAKE_.STATUS_SUPERSEDED], true).setAllowInvalid(true).build());
    questions.setFrozenRows(1);
    requests.setFrozenRows(1);
  } catch (ignore) {}
  clearIntakeCache_();
}

function clearIntakeCache_() { CacheService.getScriptCache().remove(INTAKE_.CACHE_KEY); }

/* ------------------------------ questions ------------------------------- */

function intakeList_(value) {
  return String(value == null ? '' : value).split('|').map(function (x) { return x.trim(); }).filter(Boolean);
}

/** All visible questions, sorted by Order. Cached; cleared when Intake_Questions is edited. */
function intakeQuestions_() {
  var cache = CacheService.getScriptCache();
  var hit = cache.get(INTAKE_.CACHE_KEY);
  if (hit) { try { return JSON.parse(hit); } catch (ignore) {} }
  var seen = {};
  var list = sheetObjects_(INTAKE_.TAB_QUESTIONS, 2000).reverse().map(function (r, index) {
    var type = String(r.Type || 'text').trim().toLowerCase();
    return {
      id: String(r.Question_ID || '').trim().toLowerCase(),
      section: String(r.Section || 'Questions').trim() || 'Questions',
      order: Number(r.Order) || 100000 + index,
      label: String(r.Label || '').trim(),
      type: INTAKE_.TYPES.indexOf(type) === -1 ? 'text' : type,
      options: intakeList_(r.Options),
      required: String(r.Required).trim().toUpperCase() === 'TRUE',
      appliesTo: intakeList_(String(r.Applies_To || '').replace(/,/g, '|')).map(slugify_),
      showIf: String(r.Show_If || '').trim(),
      help: String(r.Help_Text || '').trim(),
      visible: String(r.Visible).trim().toUpperCase() !== 'FALSE'
    };
  }).filter(function (q) {
    if (!q.id || !q.label || !q.visible || seen[q.id] || !/^[a-z][a-z0-9_]*$/.test(q.id)) return false;
    seen[q.id] = true;
    return true;
  }).sort(function (a, b) { return a.order - b.order; });
  try { var str = JSON.stringify(list); if (str.length < 95000) cache.put(INTAKE_.CACHE_KEY, str, INTAKE_.CACHE_SECONDS); } catch (ignore) {}
  return list;
}

/** Sections for the chosen products, in order. A section appears where its first question sits. */
function intakeSectionsFor_(slugs) {
  var chosen = (slugs || []).map(slugify_);
  var sections = [], byTitle = {};
  intakeQuestions_().forEach(function (q) {
    if (q.appliesTo.length && !q.appliesTo.some(function (s) { return chosen.indexOf(s) !== -1; })) return;
    if (!byTitle[q.section]) { byTitle[q.section] = { title: q.section, questions: [] }; sections.push(byTitle[q.section]); }
    byTitle[q.section].questions.push({ id: q.id, label: q.label, type: q.type, options: q.options, required: q.required, showIf: q.showIf, help: q.help });
  });
  return sections;
}

/* ------------------------------ Show_If --------------------------------- */
/* Same rules as assets/js/intake.js (tests check both agree).
   Examples: q_staff > 30 | q_country = Other | q_country != Malaysia |
   q_pp_modules contains Payroll | q_website is empty | q_website is not empty.
   Join several with "and". A rule can only look at questions that come before it. */

function intakeRuleOk_(rule, answers) {
  rule = String(rule || '').trim();
  if (!rule) return true;
  return rule.split(/\s+and\s+/i).every(function (part) { return intakeCondition_(part, answers || {}); });
}

function intakeCondition_(part, answers) {
  var m = /^\s*([A-Za-z][A-Za-z0-9_]*)\s*(>=|<=|!=|=|>|<|contains\b|is not empty\b|is empty\b)\s*(.*?)\s*$/i.exec(part);
  if (!m) return true; // a rule we cannot read never hides a question
  var value = answers[m[1].toLowerCase()];
  var op = m[2].toLowerCase(), target = m[3].replace(/^["']|["']$/g, '').trim();
  var empty = value == null || value === '' || value === false || (Array.isArray(value) && !value.length);
  if (op === 'is empty') return empty;
  if (op === 'is not empty') return !empty;
  if (empty) return false;
  var lower = function (v) { return String(v).trim().toLowerCase(); };
  if (op === 'contains') return Array.isArray(value) ? value.some(function (v) { return lower(v) === lower(target); }) : lower(value).indexOf(lower(target)) !== -1;
  if (op === '=' || op === '!=') {
    var same = Array.isArray(value) ? value.some(function (v) { return lower(v) === lower(target); }) : (value === true ? /^(true|yes)$/i.test(target) : lower(value) === lower(target));
    return op === '=' ? same : !same;
  }
  var a = Number(value), b = Number(target);
  if (!isFinite(a) || !isFinite(b) || String(value).trim() === '' || target === '') return false;
  return op === '>' ? a > b : op === '>=' ? a >= b : op === '<' ? a < b : a <= b;
}

/* ------------------------------ validation ------------------------------ */

/** Checks answers against the questions this link shows. Hidden questions are dropped and never required. */
function intakeValidate_(sections, raw) {
  raw = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  var input = {};
  Object.keys(raw).forEach(function (k) { input[String(k).toLowerCase()] = raw[k]; });
  var clean = {}, errors = [], layout = [];
  sections.forEach(function (section) {
    var items = [];
    section.questions.forEach(function (q) {
      if (!intakeRuleOk_(q.showIf, clean)) return;
      var result = intakeCleanValue_(q, input[q.id]);
      if (result.error) { errors.push({ id: q.id, label: q.label, message: result.error }); return; }
      var empty = result.value === '' || result.value === false || (Array.isArray(result.value) && !result.value.length);
      if (q.required && empty) { errors.push({ id: q.id, label: q.label, message: q.type === 'checkbox' ? 'Please tick this box to continue.' : 'This question is required.' }); return; }
      if (empty) return;
      clean[q.id] = result.value;
      items.push({ id: q.id, label: q.label, type: q.type });
    });
    if (items.length) layout.push({ section: section.title, items: items });
  });
  return { answers: clean, layout: layout, errors: errors };
}

function intakeText_(v, max) {
  return String(v == null ? '' : v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, max);
}

/** Every stored answer string is neutralised against spreadsheet formula injection. */
function intakeCleanValue_(q, v) {
  var t = q.type;
  if (t === 'checkbox') return { value: v === true || String(v).toLowerCase() === 'true' };
  if (t === 'multiselect') {
    var list = Array.isArray(v) ? v : (v == null || v === '' ? [] : [v]);
    var picked = [];
    for (var i = 0; i < list.length; i++) {
      var item = intakeText_(list[i], 200);
      if (!item) continue;
      if (q.options.length && q.options.indexOf(item) === -1) return { error: 'Choose from the options shown.' };
      if (picked.indexOf(item) === -1) picked.push(safeCell_(item));
    }
    return { value: picked };
  }
  if (Array.isArray(v) || (v !== null && typeof v === 'object')) return { error: 'This answer is not valid.' };
  var s = intakeText_(v, t === 'textarea' ? 4000 : 500);
  if (!s) return { value: '' };
  if ((t === 'select' || t === 'radio') && q.options.length && q.options.indexOf(s) === -1) return { error: 'Choose from the options shown.' };
  if (t === 'number') { var n = Number(s.replace(/,/g, '')); if (!isFinite(n)) return { error: 'Enter a number.' }; return { value: String(n) }; }
  if (t === 'date') { if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || isNaN(new Date(s + 'T00:00:00Z').getTime())) return { error: 'Enter a valid date.' }; return { value: s }; }
  if (t === 'email') { if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s)) return { error: 'Enter a valid email address.' }; return { value: s.toLowerCase() }; }
  if (t === 'phone') { if (!/^[+\d][\d\s\-()]{6,24}$/.test(s)) return { error: 'Enter a valid phone number.' }; return { value: safeCell_(s) }; }
  if (t === 'link') { if (!/^https?:\/\/[^\s]+$/i.test(s)) return { error: 'Enter a link that starts with https://' }; return { value: safeCell_(s) }; }
  return { value: safeCell_(s) };
}

/* ------------------------------- tokens --------------------------------- */

function intakePepper_() {
  var props = PropertiesService.getScriptProperties();
  var pepper = props.getProperty('INTAKE_TOKEN_PEPPER');
  if (!pepper) { pepper = Utilities.getUuid() + Utilities.getUuid(); props.setProperty('INTAKE_TOKEN_PEPPER', pepper); }
  return pepper;
}

/** 64 hex characters from two random UUIDs (about 244 random bits). */
function intakeNewToken_() { return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '').toLowerCase(); }

/** Hex SHA-256 (hex, so a stored hash can never look like a formula). */
function intakeHex_(text) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8).map(function (b) {
    var h = ((b < 0 ? b + 256 : b) & 0xff).toString(16);
    return h.length === 1 ? '0' + h : h;
  }).join('');
}

function intakeHash_(id, token) { return intakeHex_(intakePepper_() + '|' + id + '|' + token); }

function intakeSameText_(a, b) {
  a = String(a || ''); b = String(b || '');
  if (!a || a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** True when the token matches the row's current hash, whether or not it has been used. */
function intakeTokenMatches_(rec, token) {
  token = String(token || '');
  if (!rec || !/^[a-f0-9]{32,128}$/i.test(token)) return false;
  return intakeSameText_(String(rec.Token_Hash || '').replace(/^used:/, ''), intakeHash_(rec.Intake_ID, token.toLowerCase()));
}

/* ------------------------------- records -------------------------------- */

function intakeSheet_() { return getOrCreateTab_(INTAKE_.TAB_REQUESTS, INTAKE_REQUEST_HEADERS_); }

function intakeFind_(id) {
  var sheet = ss_().getSheetByName(INTAKE_.TAB_REQUESTS);
  if (!sheet || !id) return null;
  var row = findRowByValue_(sheet, 'Intake_ID', id);
  if (!row) return null;
  var rec = rowObject_(sheet, row);
  rec._row = row;
  return rec;
}

/** Writes named fields. Dates stay dates, Expires_On stays text, other strings are formula-safe. */
function intakeSetFields_(rowNumber, fields) {
  var sheet = intakeSheet_();
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0];
  Object.keys(fields).forEach(function (key) {
    var col = headers.indexOf(key) + 1;
    if (!col) return;
    var v = fields[key];
    if (key === 'Expires_On') v = "'" + v;
    else if (!(v instanceof Date) && typeof v === 'string' && key !== 'Answers_JSON' && key !== 'Timeline_JSON' && key !== 'Prefill_JSON') v = safeCell_(v);
    sheet.getRange(rowNumber, col).setValue(v);
  });
}

function intakeTimeline_(rec) {
  try { var t = JSON.parse(String(rec && rec.Timeline_JSON || '[]')); return Array.isArray(t) ? t : []; } catch (e) { return []; }
}

function intakeEvent_(rec, what, who) {
  var list = intakeTimeline_(rec);
  list.push({ at: new Date().toISOString(), who: who || 'System', what: String(what).slice(0, 300) });
  return JSON.stringify(list.slice(-100));
}

function intakeExpires_(rec) { return normYmd_(rec.Expires_On instanceof Date ? ymdKL_(rec.Expires_On) : rec.Expires_On); }

/** open | submitted | closed | expired. A deleted form counts as closed for the customer. */
function intakeState_(rec) {
  var status = String(rec.Status || '');
  if (status === INTAKE_.STATUS_CLOSED || status === INTAKE_.STATUS_DELETED || status === INTAKE_.STATUS_SUPERSEDED) return 'closed';
  if (status === INTAKE_.STATUS_SUBMITTED || /^used:/.test(String(rec.Token_Hash || ''))) return 'submitted';
  var until = intakeExpires_(rec);
  if (until && ymdKL_(new Date()) > until) return 'expired';
  return 'open';
}

function intakeLinkStatus_(rec) {
  var status = String(rec.Status || '');
  if (status === INTAKE_.STATUS_DELETED || status === INTAKE_.STATUS_SUPERSEDED) return status;
  return { open: INTAKE_.STATUS_SENT, submitted: INTAKE_.STATUS_SUBMITTED, closed: INTAKE_.STATUS_CLOSED, expired: 'Expired' }[intakeState_(rec)];
}

function intakeProductsOf_(rec) { return intakeList_(rec.Products).map(slugify_); }

/** Products and projects an intake link can be for, plus "custom". slug -> name */
function intakeKnownProducts_(fresh) {
  var known = {};
  (getCms_(!!fresh).products || []).forEach(function (p) { if (p.Slug) known[slugify_(p.Slug)] = p.Product_Name || p.Slug; });
  // Products added in Product_Registry (even ones not on the public catalogue) can be chosen on an intake form too.
  if (typeof regProducts_ === 'function') regProducts_().forEach(function (p) { if (p.slug && !known[p.slug]) known[p.slug] = p.name || p.slug; });
  sheetObjects_(CONFIG.TAB_PROJECTS, 2000).forEach(function (p) {
    var slug = slugify_(p.Product_Slug || p.Project_ID || '');
    if (slug && !known[slug]) known[slug] = p.Project_Name || slug;
  });
  known.custom = 'Custom project';
  return known;
}

function intakeNextId_(sheet) {
  var year = ymdKL_(new Date()).slice(0, 4), prefix = 'INT-' + year + '-', max = 0;
  if (sheet.getLastRow() >= 2) {
    var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0];
    var col = headers.indexOf('Intake_ID') + 1;
    sheet.getRange(2, col, sheet.getLastRow() - 1, 1).getDisplayValues().forEach(function (r) {
      var v = String(r[0] || '');
      if (v.indexOf(prefix) === 0) max = Math.max(max, Number(v.slice(prefix.length)) || 0);
    });
  }
  var n = String(max + 1);
  while (n.length < 3) n = '0' + n;
  return prefix + n;
}

function intakePageUrl_(fallback) {
  var company = getCms_(false).company || {};
  var url = String(company.intake_page_url || '').trim();
  if (!url && company.payment_page_url) url = String(company.payment_page_url).trim().replace(/payment\.html(\?.*)?$/, 'intake.html');
  if (!/^https:\/\/[^\s?#]+\/intake\.html$/i.test(url)) url = '';
  var given = String(fallback || '').trim();
  if (!url && /^https:\/\/[^\s?#]+\/intake\.html$/i.test(given)) url = given;
  return url;
}

function intakeLink_(id, token, pageUrl) {
  var base = intakePageUrl_(pageUrl);
  if (!base) throw new Error('Set intake_page_url (or payment_page_url) in Company_Profile so links can be made.');
  return base + '?i=' + encodeURIComponent(id) + '&t=' + token;
}

/* --------------------------- public endpoint ---------------------------- */

var INTAKE_ACTIONS_ = ['intakeView', 'intakeSubmit'];
function isIntakeAction_(action) { return INTAKE_ACTIONS_.indexOf(action) !== -1; }

function intakeAction_(body) {
  try {
    var id = intakeText_(body.i, 40).toUpperCase();
    var cache = CacheService.getScriptCache();
    var failKey = 'intake_fail_' + intakeHex_(id || '-').slice(0, 40);
    if (cache.get(failKey + '_locked')) return json_({ ok: false, error: 'TRY_LATER', message: 'Too many attempts. Please try again in 15 minutes.' });
    var rec = /^INT-\d{4}-\d{3,6}$/.test(id) ? intakeFind_(id) : null;
    if (!rec || !intakeTokenMatches_(rec, body.t)) {
      var failures = Number(cache.get(failKey) || 0) + 1;
      cache.put(failKey, String(failures), INTAKE_.LOCK_SECONDS);
      if (failures >= INTAKE_.MAX_FAILURES) cache.put(failKey + '_locked', '1', INTAKE_.LOCK_SECONDS);
      return json_({ ok: false, error: failures >= INTAKE_.MAX_FAILURES ? 'TRY_LATER' : 'INVALID_LINK', message: 'This link is not valid. Please use the latest link we sent you.' });
    }
    if (body.action === 'intakeView') return json_(intakeView_(rec));
    return json_(intakeSubmit_(rec, body));
  } catch (err) {
    return json_({ ok: false, error: 'INTAKE_FAILED', message: 'Something went wrong. Please try again or contact us.' });
  }
}

function intakeBrand_() {
  var c = getCms_(false).company || {};
  return { name: c.brand_name || 'ProEase Labs', email: c.contact_email || '', whatsapp: String(c.whatsapp_number || '').replace(/\D/g, '') };
}

/** Returns only what an open, unused link needs. Nothing about the request after it is submitted. */
function intakeView_(rec) {
  var state = intakeState_(rec);
  if (state === 'submitted' || state === 'closed') return { ok: true, state: 'closed', message: INTAKE_.CLOSED_MESSAGE };
  if (state === 'expired') return { ok: true, state: 'expired', brand: intakeBrand_() };
  if (!rec.Opened_At) {
    try { intakeSetFields_(rec._row, { Opened_At: new Date(), Timeline_JSON: intakeEvent_(rec, 'Customer opened the form', 'Customer') }); } catch (ignore) {}
  }
  var known = intakeKnownProducts_();
  var slugs = intakeProductsOf_(rec);
  var first = String(rec.Customer_Name || '').trim().split(/\s+/)[0] || '';
  return {
    ok: true,
    state: 'open',
    intake: { id: rec.Intake_ID, firstName: first, expiresOn: intakeExpires_(rec), products: slugs.map(function (s) { return known[s] || s; }), updating: !!intakeEarlierAnswers_(rec) },
    prefill: intakePrefillFor_(rec),
    sections: intakeSectionsFor_(slugs),
    brand: intakeBrand_()
  };
}

/** Answers copied from an earlier submission (only on a form sent with "Send updated form"), or null. */
function intakeEarlierAnswers_(rec) {
  if (!rec || !rec.Prefill_JSON) return null;
  try { var a = JSON.parse(String(rec.Prefill_JSON)); return a && typeof a === 'object' && !Array.isArray(a) ? a : null; } catch (e) { return null; }
}

/** What the form opens with: contact details from the row, then earlier answers on an updated form. */
function intakePrefillFor_(rec) {
  var out = { q_your_name: String(rec.Customer_Name || ''), q_email: String(rec.Customer_Email || ''), q_phone: String(rec.Customer_Phone || '').replace(/^'/, '') };
  var earlier = intakeEarlierAnswers_(rec) || {};
  Object.keys(earlier).forEach(function (k) { out[k] = earlier[k]; });
  return out;
}

function intakeSubmit_(rec, body) {
  var cache = CacheService.getScriptCache();
  var dupKey = 'intake_dup_' + rec.Intake_ID;
  if (body.website) {
    // Honeypot: people never fill the hidden field. Nothing is saved and the link stays usable.
    try { intakeSetFields_(rec._row, { Timeline_JSON: intakeEvent_(rec, 'Spam check stopped a submission (nothing saved)', 'System') }); } catch (ignore) {}
    return { ok: true, state: 'submitted', reference: rec.Intake_ID };
  }
  if (cache.get(dupKey)) return { ok: true, state: 'submitted', reference: rec.Intake_ID, duplicate: true };
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var fresh = intakeFind_(rec.Intake_ID);
    if (!fresh || !intakeTokenMatches_(fresh, body.t)) return { ok: false, error: 'INVALID_LINK', message: 'This link is not valid. Please use the latest link we sent you.' };
    var state = intakeState_(fresh);
    if (state === 'submitted' || state === 'closed') return { ok: false, error: 'CLOSED', state: 'closed', message: INTAKE_.CLOSED_MESSAGE };
    if (state === 'expired') return { ok: false, error: 'EXPIRED', state: 'expired', message: 'This link has expired. Please ask us for a new one.' };
    var result = intakeValidate_(intakeSectionsFor_(intakeProductsOf_(fresh)), body.answers);
    if (result.errors.length) return { ok: false, error: 'VALIDATION', fields: result.errors, message: 'Please check the highlighted answers.' };
    var stored = JSON.stringify({ version: 1, answers: result.answers, layout: result.layout });
    if (stored.length > INTAKE_.MAX_ANSWERS_CHARS) return { ok: false, error: 'TOO_LONG', message: 'Your answers are too long. Please shorten the longest ones.' };
    var hash = String(fresh.Token_Hash || '').replace(/^used:/, '');
    intakeSetFields_(fresh._row, {
      Answers_JSON: stored,
      Status: INTAKE_.STATUS_SUBMITTED,
      Submitted_At: new Date(),
      Token_Hash: 'used:' + hash,
      Prefill_JSON: '',   // the earlier answers are no longer needed once the new ones are in
      Timeline_JSON: intakeEvent_(fresh, 'Customer submitted the form', 'Customer')
    });
    cache.put(dupKey, '1', INTAKE_.DUPLICATE_SECONDS);
    fresh.Customer_Name = fresh.Customer_Name || '';
    intakeNotifyOwner_(fresh, result);
  } finally {
    try { lock.releaseLock(); } catch (ignore) {}
  }
  // The customer's own answers update the shared customer list (after the lock is released).
  if (typeof syncCustomer_ === 'function') {
    fresh.Answers_JSON = stored; fresh.Status = 'Submitted';
    var customerId = syncCustomer_(intakeCustomerInfo_(fresh));
    if (customerId && customerId !== fresh.Customer_ID) { try { intakeSetFields_(fresh._row, { Customer_ID: customerId }); } catch (ignore) {} }
  }
  return { ok: true, state: 'submitted', reference: fresh.Intake_ID };
}

function intakeOwnerEmail_() {
  var company = getCms_(false).company || {};
  return CONFIG.NOTIFY_EMAIL || company.contact_email || '';
}

function intakeNotifyOwner_(rec, result) {
  var to = intakeOwnerEmail_();
  if (!to) return;
  var a = result.answers, lines = ['New project request ' + rec.Intake_ID, ''];
  result.layout.forEach(function (s) {
    lines.push(s.section.toUpperCase());
    s.items.forEach(function (it) {
      var v = a[it.id];
      v = Array.isArray(v) ? v.join(', ') : (v === true ? 'Yes' : v);
      lines.push(it.label + ': ' + String(v).replace(/^'(?=[=+\-@])/, ''));
    });
    lines.push('');
  });
  lines.push('Open the admin console > New project requests to review it.');
  var who = a.q_business_name || rec.Customer_Name || '';
  try {
    MailApp.sendEmail({ to: to, subject: '[ProEase Labs] New project request ' + rec.Intake_ID + (who ? ' from ' + String(who).replace(/^'/, '') : ''), body: lines.join('\n'), replyTo: a.q_email || undefined });
  } catch (ignore) {}
}

/* ----------------------------- admin actions ---------------------------- */

var INTAKE_ADMIN_ACTIONS_ = ['adminIntakeCreate', 'adminIntakeReplace', 'adminIntakeEmail', 'adminIntakeLog', 'adminIntakeUpdate', 'adminIntakeDelete', 'adminIntakeResend'];

function intakeWho_(body) { return body.sessionRole === 'owner' ? 'Owner' : String(body.sessionEmail || 'Team'); }

/** Rows for the admin console. The token hash never leaves the server. */
function intakeAdminRows_() {
  var known = intakeKnownProducts_();
  return sheetObjects_(INTAKE_.TAB_REQUESTS, 1000).map(function (r) {
    var out = {};
    Object.keys(r).forEach(function (k) { if (k !== 'Token_Hash' && k !== 'Prefill_JSON') out[k] = r[k]; });
    out.Expires_On = intakeExpires_(r);
    out.Link_Status = intakeLinkStatus_(r);
    out.Product_Names = intakeList_(r.Products).map(function (s) { return known[slugify_(s)] || s; }).join(' | ');
    return out;
  });
}

function intakeAdminRow_(id) {
  var rows = intakeAdminRows_().filter(function (r) { return r.Intake_ID === id; });
  return rows[0] || null;
}

function intakeAdminAction_(body) {
  var a = body.action;
  if (a === 'adminIntakeCreate') return intakeCreate_(body);
  var id = intakeText_(body.intakeId, 40).toUpperCase();
  var rec = intakeFind_(id);
  if (!rec) throw new Error('This request could not be found. Sync and try again.');
  if (rec.Status === INTAKE_.STATUS_DELETED) throw new Error('This form was deleted. Send a new one from the request instead.');
  if (rec.Status === INTAKE_.STATUS_SUPERSEDED) throw new Error('This form was replaced by an updated one. Open the newer form instead.');
  if (a === 'adminIntakeReplace') return intakeReplace_(rec, body);
  if (a === 'adminIntakeEmail') return intakeEmailLink_(rec, body);
  if (a === 'adminIntakeLog') {
    var what = { whatsapp: 'Link opened in WhatsApp to send', copied: 'Link copied' }[String(body.kind)] || '';
    if (what) intakeSetFields_(rec._row, { Timeline_JSON: intakeEvent_(rec, what, intakeWho_(body)) });
    return { ok: true, intake: intakeAdminRow_(id) };
  }
  if (a === 'adminIntakeUpdate') return intakeUpdate_(rec, body);
  if (a === 'adminIntakeDelete') return intakeDelete_(rec, body);
  if (a === 'adminIntakeResend') return intakeResend_(rec, body);
  throw new Error('Unknown admin action.');
}

function intakeExpiryFromDays_(days) {
  var n = Math.floor(Number(days));
  if (!isFinite(n) || n < 1) n = INTAKE_.DEFAULT_EXPIRY_DAYS;
  return addDaysYmd_(ymdKL_(new Date()), Math.min(n, INTAKE_.MAX_EXPIRY_DAYS));
}

function intakeCreate_(body) {
  var input = body.intake || {};
  var name = cleanText_(input.customerName, 120);
  var email = cleanText_(input.customerEmail, 160).toLowerCase();
  var phone = cleanText_(input.customerPhone, 40);
  if (name.length < 2) throw new Error('Enter the customer name.');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) throw new Error('Enter a valid email address or leave it empty.');
  if (phone && !/^[+\d][\d\s\-()]{6,24}$/.test(phone)) throw new Error('Enter a valid WhatsApp number or leave it empty.');
  if (!email && !phone) throw new Error('Enter an email address or a WhatsApp number.');
  var known = intakeKnownProducts_(true), products = [];
  (Array.isArray(input.products) ? input.products : intakeList_(input.products)).forEach(function (p) {
    var slug = slugify_(p);
    if (!known[slug]) throw new Error('Unknown product: ' + String(p).slice(0, 60));
    if (products.indexOf(slug) === -1) products.push(slug);
  });
  if (!products.length) throw new Error('Choose at least one product or Custom project.');
  var expires = input.expiresOn ? normYmd_(input.expiresOn) : intakeExpiryFromDays_(input.expiryDays);
  if (!expires || expires < ymdKL_(new Date())) throw new Error('The expiry date cannot be in the past.');
  var pageUrl = intakePageUrl_(input.pageUrl);
  if (!pageUrl) throw new Error('Set intake_page_url (or payment_page_url) in Company_Profile so links can be made.');
  var enquiryRef = intakeEnquiryRef_(input.enquiryRef);
  var who = intakeWho_(body);
  var customerId = typeof syncCustomer_ === 'function' ? syncCustomer_({ customerId: cleanText_(input.customerId, 40), name: name, email: email, phone: phone, source: 'Intake form sent' }) : '';
  var made = intakeInsert_({
    Expires_On: "'" + expires, Customer_Name: safeCell_(name), Customer_Email: safeCell_(email), Customer_Phone: safeCell_(phone),
    Products: products.join(' | '), Notes: safeCell_(cleanText_(input.notes, 2000)), Enquiry_Ref: enquiryRef, Customer_ID: customerId
  }, who, (enquiryRef ? 'Link created from enquiry ' + enquiryRef : 'Link created') + ', valid until ' + expires);
  var link = pageUrl + '?i=' + encodeURIComponent(made.id) + '&t=' + made.token;
  var emailed = false;
  if (input.sendEmail && email) emailed = intakeSendEmail_(intakeFind_(made.id), link, who);
  return { ok: true, intake: intakeAdminRow_(made.id), link: link, emailed: emailed };
}

/** Appends a new "Link sent" row with a fresh one-time token. fields fills the rest. Returns { id, token }. */
function intakeInsert_(fields, who, firstEvent) {
  var token = intakeNewToken_();
  var sheet = intakeSheet_();
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  var id;
  try {
    id = intakeNextId_(sheet);
    var record = { Intake_ID: id, Token_Hash: intakeHash_(id, token), Status: INTAKE_.STATUS_SENT, Created_At: new Date(), Created_By: who,
      Answers_JSON: '', Submitted_At: '', Opened_At: '', Timeline_JSON: JSON.stringify([{ at: new Date().toISOString(), who: who, what: firstEvent }]) };
    Object.keys(fields).forEach(function (k) { record[k] = fields[k]; });
    var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0];
    sheet.appendRow(headers.map(function (h) { return record.hasOwnProperty(h) ? record[h] : ''; }));
  } finally {
    try { lock.releaseLock(); } catch (ignore) {}
  }
  return { id: id, token: token };
}

/**
 * Owner sends a submitted form back for changes. A new one-time link opens with the earlier answers filled in
 * (consent ticks are left for the customer to give again). The old row becomes Superseded: kept, link closed.
 */
function intakeResend_(rec, body) {
  if (String(rec.Status || '') !== INTAKE_.STATUS_SUBMITTED) throw new Error('Only a submitted form can be sent back with its answers filled in. For an unanswered form, make a replacement link.');
  var input = body.intake || {};
  var pageUrl = intakePageUrl_(input.pageUrl);
  if (!pageUrl) throw new Error('Set intake_page_url (or payment_page_url) in Company_Profile so links can be made.');
  var saved = {};
  try { saved = (JSON.parse(String(rec.Answers_JSON || '{}')) || {}).answers || {}; } catch (e) { saved = {}; }
  var checkboxes = {};
  intakeQuestions_().forEach(function (q) { if (q.type === 'checkbox') checkboxes[q.id] = true; });
  var earlier = {};
  Object.keys(saved).forEach(function (k) { if (!checkboxes[k]) earlier[k] = saved[k]; });
  var expires = intakeExpiryFromDays_(input.expiryDays);
  var who = intakeWho_(body);
  var made = intakeInsert_({
    Expires_On: "'" + expires, Customer_Name: safeCell_(String(rec.Customer_Name || '').replace(/^'/, '')), Customer_Email: safeCell_(String(rec.Customer_Email || '').replace(/^'/, '')),
    Customer_Phone: safeCell_(String(rec.Customer_Phone || '').replace(/^'/, '')), Products: String(rec.Products || ''), Notes: safeCell_(String(rec.Notes || '').replace(/^'/, '')),
    Enquiry_Ref: String(rec.Enquiry_Ref || ''), Previous_ID: rec.Intake_ID, Prefill_JSON: JSON.stringify(earlier), Customer_ID: String(rec.Customer_ID || '')
  }, who, 'Updated form sent with the answers from ' + rec.Intake_ID + ' filled in, valid until ' + expires);
  intakeSetFields_(rec._row, { Status: INTAKE_.STATUS_SUPERSEDED, Timeline_JSON: intakeEvent_(rec, 'Replaced by ' + made.id + ' (updated form sent)', who) });
  var link = pageUrl + '?i=' + encodeURIComponent(made.id) + '&t=' + made.token;
  var email = String(rec.Customer_Email || '').replace(/^'/, '');
  var emailed = input.sendEmail && email ? intakeSendEmail_(intakeFind_(made.id), link, who) : false;
  return { ok: true, intake: intakeAdminRow_(made.id), link: link, emailed: emailed };
}

/** Optional link back to the website enquiry (Enquiries_&_Requests Reference) this form was sent for. */
function intakeEnquiryRef_(value) {
  var ref = cleanText_(value, 40).toUpperCase();
  if (!ref) return '';
  if (!/^[A-Z0-9][A-Z0-9-]{2,39}$/.test(ref)) throw new Error('That enquiry reference is not valid.');
  var sheet = ss_().getSheetByName(CONFIG.TAB_ENQUIRIES);
  if (!sheet || !findRowByValue_(sheet, 'Reference', ref)) throw new Error('Enquiry ' + ref + ' could not be found. Sync and try again.');
  return ref;
}

function intakeReplace_(rec, body) {
  var state = intakeState_(rec);
  if (state === 'submitted' || state === 'closed') throw new Error('This form has already been submitted or closed, so it cannot get a new link.');
  var input = body.intake || {};
  var pageUrl = intakePageUrl_(input.pageUrl);
  if (!pageUrl) throw new Error('Set intake_page_url (or payment_page_url) in Company_Profile so links can be made.');
  var current = intakeExpires_(rec), today = ymdKL_(new Date());
  var expires = input.expiryDays ? intakeExpiryFromDays_(input.expiryDays) : (current && current >= today ? current : intakeExpiryFromDays_(INTAKE_.DEFAULT_EXPIRY_DAYS));
  var token = intakeNewToken_(), who = intakeWho_(body);
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var fresh = intakeFind_(rec.Intake_ID);
    if (intakeState_(fresh) === 'submitted' || intakeState_(fresh) === 'closed') throw new Error('This form was just submitted, so it cannot get a new link.');
    intakeSetFields_(fresh._row, {
      Token_Hash: intakeHash_(fresh.Intake_ID, token), Status: INTAKE_.STATUS_SENT, Expires_On: expires,
      Timeline_JSON: intakeEvent_(fresh, 'Replacement link issued, valid until ' + expires + '. The old link no longer works.', who)
    });
  } finally {
    try { lock.releaseLock(); } catch (ignore) {}
  }
  var link = pageUrl + '?i=' + encodeURIComponent(rec.Intake_ID) + '&t=' + token;
  var emailed = false;
  if (input.sendEmail) emailed = intakeSendEmail_(intakeFind_(rec.Intake_ID), link, who);
  return { ok: true, intake: intakeAdminRow_(rec.Intake_ID), link: link, emailed: emailed };
}

/** Emails a link the admin already holds. The token must match the stored hash, so only real links go out. */
function intakeEmailLink_(rec, body) {
  var link = String(body.link || '');
  var m = /[?&]t=([a-f0-9]{32,128})(?:&|$)/i.exec(link);
  if (!m || !intakeTokenMatches_(rec, m[1]) || intakeState_(rec) !== 'open') throw new Error('This link is no longer valid. Make a replacement link first.');
  var page = intakePageUrl_(link.split('?')[0]);
  if (!page) throw new Error('Set intake_page_url (or payment_page_url) in Company_Profile first.');
  if (!intakeSendEmail_(rec, page + '?i=' + encodeURIComponent(rec.Intake_ID) + '&t=' + m[1].toLowerCase(), intakeWho_(body))) throw new Error('No valid customer email on this request, or email could not be sent.');
  return { ok: true, intake: intakeAdminRow_(rec.Intake_ID), emailed: true };
}

function intakeSendEmail_(rec, link, who) {
  var email = String(rec.Customer_Email || '').replace(/^'/, '');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return false;
  var brand = intakeBrand_();
  var first = String(rec.Customer_Name || '').trim().split(/\s+/)[0] || 'there';
  var body = [
    'Hi ' + first + ',',
    '',
    'Thank you for your interest in working with ' + brand.name + '. Please tell us about your project using this private form. It takes about 10 minutes:',
    '',
    link,
    '',
    'The link is for you only, works once, and is valid until ' + formatDate_(intakeExpires_(rec) + 'T12:00:00+08:00') + '.',
    '',
    'Thank you,',
    brand.name
  ].join('\n');
  try {
    MailApp.sendEmail({ to: email, subject: 'Tell us about your project (' + rec.Intake_ID + ')', body: body, replyTo: brand.email || undefined, name: brand.name });
  } catch (e) { return false; }
  intakeSetFields_(rec._row, { Timeline_JSON: intakeEvent_(rec, 'Link emailed to ' + email, who) });
  return true;
}

/** Owner deletes a form so a fresh link can be sent. The row and any answers stay in the sheet, marked Deleted. */
function intakeDelete_(rec, body) {
  var fields = { Status: INTAKE_.STATUS_DELETED, Timeline_JSON: intakeEvent_(rec, 'Deleted in the admin console' + (rec.Status === INTAKE_.STATUS_SUBMITTED ? ' (answers kept in the sheet)' : ''), intakeWho_(body)) };
  if (!/^used:/.test(String(rec.Token_Hash || ''))) fields.Token_Hash = 'used:' + String(rec.Token_Hash || '');
  intakeSetFields_(rec._row, fields);
  return { ok: true, intake: intakeAdminRow_(rec.Intake_ID) };
}

function intakeUpdate_(rec, body) {
  var input = body.intake || {}, who = intakeWho_(body), fields = {}, events = [];
  if (Object.prototype.hasOwnProperty.call(input, 'notes')) {
    var notes = cleanText_(input.notes, 2000);
    if (notes !== String(rec.Notes || '').replace(/^'/, '')) { fields.Notes = notes; events.push('Internal notes updated'); }
  }
  if (input.expiresOn) {
    var state = intakeState_(rec);
    if (state === 'submitted' || state === 'closed') throw new Error('The expiry date cannot change after the form is submitted or closed.');
    var ymd = normYmd_(input.expiresOn);
    if (!ymd || ymd < ymdKL_(new Date())) throw new Error('The expiry date cannot be in the past.');
    if (ymd !== intakeExpires_(rec)) { fields.Expires_On = ymd; events.push('Expiry changed to ' + ymd); }
  }
  if (input.close) {
    if (rec.Status !== INTAKE_.STATUS_CLOSED) {
      fields.Status = INTAKE_.STATUS_CLOSED;
      if (!/^used:/.test(String(rec.Token_Hash || ''))) fields.Token_Hash = 'used:' + String(rec.Token_Hash || '');
      events.push('Request closed');
    }
  }
  if (!events.length) return { ok: true, intake: intakeAdminRow_(rec.Intake_ID) };
  var timelineRec = { Timeline_JSON: rec.Timeline_JSON };
  events.forEach(function (e) { timelineRec.Timeline_JSON = intakeEvent_(timelineRec, e, who); });
  fields.Timeline_JSON = timelineRec.Timeline_JSON;
  intakeSetFields_(rec._row, fields);
  return { ok: true, intake: intakeAdminRow_(rec.Intake_ID) };
}

/**
 * ProEase Labs - customer setup: project stages, signed ProEase+ tokens and the master-file checklist.
 * --------------------------------------------------------------------------------------------------
 * Labs is the only place customer setup is run. After payment is confirmed the owner approves a project for
 * setup, creates the customer's company in ProEase+, imports their master files and then marks them ready.
 *
 * What this script does and does NOT do:
 *  - It keeps the project code, stage, target date, company ID, checklist and timeline (Project_Links) and an
 *    append-only import log (Setup_Imports). Only counts, dates and outcomes are kept.
 *  - It mints short-lived signed tokens. The browser then talks to ProEase+ directly (company, templates,
 *    preview, apply). Master files, rows, error text and company details NEVER pass through this script and
 *    are never written to the sheet, Drive or logs.
 *
 * Token (JWT, HS256, 10 minutes) - the contract the ProEase+ /api/labs/... routes verify:
 *   header   { "alg": "HS256", "typ": "JWT" }
 *   payload  { iss: "proease-labs", aud: "proease-plus", sub: <company>, company: <company>, project: <PRJ code>,
 *              scope: <one scope>, [template: <template key>], iat, exp (= iat + 600), jti }
 *   company  = the ProEase+ company ID once it exists; for scope company.create (no ID yet) and templates.read
 *              before creation it is the project code.
 *   scopes   company.create | company.status | templates.read | import.preview | import.apply
 *   signed   HMAC-SHA256 over "<header>.<payload>" (base64url) with LABS_SIGNING_SECRET, sent as
 *            Authorization: Bearer <token>
 *
 * Secret: Script Property LABS_SIGNING_SECRET (menu: ProEase CMS > ProEase+ setup: set signing secret). It is the
 * same value as the LABS_SIGNING_SECRET environment variable on the ProEase+ server. It is never stored in the
 * sheet, this repo, the browser or a response.
 */

var SETUP_ = {
  TAB_IMPORTS: 'Setup_Imports',
  AUDIENCE: 'proease-plus',
  ISSUER: 'proease-labs',
  TOKEN_SECONDS: 600,
  MIN_SECRET_LENGTH: 32,
  PENDING_SECONDS: 21600,        // how long a "ProEase+ call is allowed" marker lives (Cache max is 6 h)
  PREVIEW_VALID_SECONDS: 3600,   // a clean preview unlocks Apply for one hour
  MAX_MONTHS: 36,
  MAX_TEMPLATES: 60,
  STAGES: ['Approved', 'Kickoff', 'Configuring', 'Data import', 'Testing with client', 'Go-live', 'Handover'],
  FILE_STATUSES: ['Not sent', 'Sent', 'Received', 'Previewed', 'Imported', 'Checked'],
  MANUAL_FILE_STATUSES: ['Not sent', 'Sent', 'Received', 'Checked'],
  SCOPES: ['company.create', 'company.status', 'templates.read', 'import.preview', 'import.apply'],
  STATUS_APPROVED: 'Approved',
  STATUS_SETUP: 'Setup',
  STATUS_READY: 'Ready'
};
var SETUP_PROJECT_HEADERS_ = ['Project_Code', 'Customer_ID', 'Quote_ID', 'Intake_ID', 'Setup_Status', 'Setup_Stage', 'Setup_Months', 'Target_Date', 'Approved_At', 'Approved_By', 'ProEasePlus_URL', 'ProEasePlus_Company_ID', 'Ready_At', 'Ready_By', 'Setup_Checklist_JSON', 'Setup_Timeline_JSON'];
var SETUP_IMPORT_HEADERS_ = ['Import_ID', 'Project_Code', 'Template', 'Action', 'Rows_Add', 'Rows_Overwrite', 'Errors', 'Warnings', 'Outcome', 'Confirmed', 'By', 'At'];
var SETUP_ADMIN_ACTIONS_ = ['adminSetupApprove', 'adminSetupUpdate', 'adminSetupStage', 'adminSetupToken', 'adminSetupCompanyDone', 'adminSetupFile', 'adminSetupRecord', 'adminSetupStatusDone'];
// Project_Links columns a worker may still see (progress only). Everything else about setup is owner-only.
var SETUP_WORKER_VISIBLE_ = ['Project_Code', 'Setup_Status', 'Setup_Stage', 'Target_Date'];

/* ============================== menu: signing secret ============================== */

/** Menu: ProEase CMS > ProEase+ setup: set signing secret. The value goes to Script Properties only. */
function configureSigningSecret() {
  var ui = SpreadsheetApp.getUi();
  var res = ui.prompt('ProEase+ signing secret',
    'Paste the shared secret (at least ' + SETUP_.MIN_SECRET_LENGTH + ' characters). It must be the same value as LABS_SIGNING_SECRET on the ProEase+ server (Render > Environment).\n\n' +
    'Leave this empty and press OK to generate a new random secret. It is shown once so you can paste it into Render.', ui.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() !== ui.Button.OK) return;
  var value = String(res.getResponseText() || '').trim();
  var generated = false;
  if (!value) { value = setupRandomSecret_(); generated = true; }
  if (value.length < SETUP_.MIN_SECRET_LENGTH) { ui.alert('That secret is too short. Use at least ' + SETUP_.MIN_SECRET_LENGTH + ' characters.'); return; }
  PropertiesService.getScriptProperties().setProperty('LABS_SIGNING_SECRET', value);
  if (generated) ui.alert('New signing secret saved', 'Copy it into Render now (ProEase+ service > Environment > LABS_SIGNING_SECRET). It will not be shown again:\n\n' + value, ui.ButtonSet.OK);
  else ui.alert('Signing secret saved. Check that the ProEase+ server has the same value.');
}

/** Menu: shows whether a secret exists and a short fingerprint to compare with the server. Never the secret. */
function checkSigningSecret() {
  var s = setupSecret_(), msg;
  if (!s) msg = 'No signing secret yet. Use ProEase CMS > ProEase+ setup: set signing secret.';
  else msg = 'A signing secret is saved (' + s.length + ' characters). Fingerprint ' + setupFingerprint_(s) + '. The ProEase+ server should show the same fingerprint for its LABS_SIGNING_SECRET.';
  try { SpreadsheetApp.getUi().alert(msg); } catch (ignore) { Logger.log(msg); }
}

function setupRandomSecret_() {
  var out = '';
  for (var i = 0; i < 3; i++) out += Utilities.getUuid().replace(/-/g, '');
  return out.slice(0, 64);
}
function setupSecret_() { return String(PropertiesService.getScriptProperties().getProperty('LABS_SIGNING_SECRET') || '').trim(); }
function setupFingerprint_(secret) {
  return setupHex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, 'fp:' + secret)).slice(0, 8);
}
function setupHex_(bytes) {
  return bytes.map(function (b) { var h = ((b + 256) % 256).toString(16); return h.length === 1 ? '0' + h : h; }).join('');
}

/* ============================== signed tokens ============================== */

function setupB64Url_(valueOrBytes) {
  return String(Utilities.base64EncodeWebSafe(valueOrBytes)).replace(/=+$/, '');
}

/** Builds and signs a token. claims must already be validated. Throws if no secret is configured. */
function setupMint_(claims) {
  var secret = setupSecret_();
  if (secret.length < SETUP_.MIN_SECRET_LENGTH) throw new Error('The ProEase+ signing secret is not set. Use ProEase CMS > ProEase+ setup: set signing secret.');
  var now = Math.floor(Date.now() / 1000);
  var payload = {
    iss: SETUP_.ISSUER, aud: SETUP_.AUDIENCE, sub: claims.company, company: claims.company, project: claims.project,
    scope: claims.scope, iat: now, exp: now + SETUP_.TOKEN_SECONDS, jti: Utilities.getUuid()
  };
  if (claims.template) payload.template = claims.template;
  var head = setupB64Url_(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  var body = setupB64Url_(JSON.stringify(payload));
  var sig = setupB64Url_(Utilities.computeHmacSha256Signature(head + '.' + body, secret));
  return { token: head + '.' + body + '.' + sig, expiresAt: new Date(payload.exp * 1000).toISOString(), expiresIn: SETUP_.TOKEN_SECONDS };
}

/** ProEase+ address: the project's own field, else Company_Profile proeaseplus_base_url. https only. */
function setupBaseUrl_(project) {
  var raw = String(project && project.ProEasePlus_URL || '').trim();
  if (!raw) { try { raw = String(getCms_(false).company.proeaseplus_base_url || '').trim(); } catch (ignore) { raw = ''; } }
  if (!raw) throw new Error('Set the ProEase+ server address first (the project\'s ProEase+ address, or proeaseplus_base_url in Company_Profile).');
  return setupCleanUrl_(raw);
}
function setupCleanUrl_(raw) {
  var m = /^(https:\/\/[A-Za-z0-9.\-]+(?::\d{1,5})?)(\/[A-Za-z0-9._~\-\/]*)?\/?(?:[?#].*)?$/.exec(String(raw || '').trim());
  if (!m) throw new Error('The ProEase+ address must be a secure https:// link, for example https://proease-plus.onrender.com');
  return m[1] + (m[2] ? m[2].replace(/\/+$/, '') : '');
}

function setupRequireOwner_(body) {
  if (body.sessionRole !== 'owner') throw new Error('Only the owner can do this.');
}
function setupWho_(body) { return body.sessionRole === 'owner' ? 'Owner' : String(body.sessionEmail || 'Team'); }

function setupTemplateKey_(value) {
  var key = String(value == null ? '' : value).replace(/[\u0000-\u001F]/g, ' ').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9 _.:\-]{0,79}$/.test(key)) throw new Error('That template name is not valid.');
  return key;
}

/**
 * Mints a token for one project and one scope after checking that the action is allowed right now:
 *   company.create  - project approved, no company yet
 *   company.status  - status "ready" only after the checklist and payment are confirmed; "setup" only from Ready
 *   import.preview  - company exists
 *   import.apply    - company exists and a clean (or confirmed) preview of THAT template was recorded in the last hour
 *   templates.read  - project approved
 */
function setupToken_(body) {
  setupRequireOwner_(body);
  var scope = String(body.scope || '');
  if (SETUP_.SCOPES.indexOf(scope) === -1) throw new Error('Unknown token scope.');
  var project = setupProject_(body.projectId);
  var baseUrl = setupBaseUrl_(project);
  var code = project.Project_Code, companyId = String(project.ProEasePlus_Company_ID || '');
  var claims = { scope: scope, project: code, company: companyId || code };
  var pending = null;

  if (scope === 'company.create') {
    if (companyId) throw new Error('This project already has a ProEase+ company (' + companyId + ').');
    pending = 'company';
  } else if (scope === 'templates.read') {
    // allowed any time after approval
  } else {
    if (!companyId) throw new Error('Create the ProEase+ company first.');
    if (scope === 'company.status') {
      var status = String(body.status || '').toLowerCase();
      if (status === 'ready') {
        var problems = setupReadyProblems_(project, setupQuoteFor_(project), setupChecklist_(project), body.checklist);
        if (problems.length) throw new Error('Not ready yet: ' + problems.join(' '));
      } else if (status === 'setup') {
        if (project.Setup_Status !== SETUP_.STATUS_READY) throw new Error('This company is not marked ready, so there is nothing to set back.');
      } else throw new Error('Status must be ready or setup.');
      pending = status;
    } else {
      claims.template = setupTemplateKey_(body.template);
      if (scope === 'import.apply') {
        var problem = setupApplyProblem_(setupChecklist_(project), claims.template, body, Date.now());
        if (problem) throw new Error(problem);
      }
    }
  }
  var minted = setupMint_(claims);
  if (pending) CacheService.getScriptCache().put(setupPendingKey_(code, pending), String(Date.now()), SETUP_.PENDING_SECONDS);
  return { ok: true, token: minted.token, expiresAt: minted.expiresAt, expiresIn: minted.expiresIn, scope: scope, company: claims.company, baseUrl: baseUrl };
}

function setupPendingKey_(code, what) { return 'setup_pending_' + code + '_' + what; }
function setupTakePending_(code, what) {
  var cache = CacheService.getScriptCache(), key = setupPendingKey_(code, what);
  if (!cache.get(key)) return false;
  cache.remove(key);
  return true;
}

/* ============================== readiness and import gates (pure) ============================== */

/**
 * Everything that must be true before a company can be marked ready. Returns a list of plain-English problems.
 * confirm = { paymentConfirmed, filesImported, ownerInvited } as ticked by the owner; each must be exactly true.
 * The server also checks the facts it holds itself: paid quotation, company exists, a template really imported.
 */
function setupReadyProblems_(project, quote, checklist, confirm) {
  var p = [];
  confirm = confirm || {};
  if (!project || !project.Project_Code) return ['The project is not approved for setup.'];
  if (!project.ProEasePlus_Company_ID) p.push('Create the ProEase+ company first.');
  if (project.Setup_Status === SETUP_.STATUS_READY) p.push('This company is already marked ready.');
  if (confirm.paymentConfirmed !== true) p.push('Confirm that payment is confirmed.');
  else if (!quote || String(quote.Payment_Status) !== 'Paid') p.push('The quotation is not marked Paid in Labs.');
  if (confirm.filesImported !== true) p.push('Confirm that the master files are imported.');
  else if (!(checklist || []).some(function (f) { return f.status === 'Imported' || f.status === 'Checked'; })) p.push('No master file has been imported yet.');
  if (confirm.ownerInvited !== true) p.push('Confirm that the customer\'s owner has been invited.');
  return p;
}

/** Returns an error message, or '' when Apply may go ahead for this template. */
function setupApplyProblem_(checklist, template, body, nowMs) {
  var row = (checklist || []).filter(function (f) { return f.key === template; })[0];
  var pv = row && row.preview;
  if (!pv) return 'Run a preview of this file first.';
  if (nowMs - new Date(pv.at).getTime() > SETUP_.PREVIEW_VALID_SECONDS * 1000) return 'The preview is more than an hour old. Run it again.';
  if (pv.errors > 0) return 'The preview has errors. Fix the file and preview it again.';
  if (pv.warnings > 0 && body.confirmWarnings !== true) return 'The preview has warnings. Confirm them to continue.';
  if (pv.overwrite > 0 && body.confirmOverwrite !== true) return 'This import overwrites ' + pv.overwrite + ' existing row(s). Confirm the overwrite to continue.';
  return '';
}

/**
 * Stage rules. Returns an error message or ''.
 *  - Data import and later need the ProEase+ company.
 *  - Go-live and Handover only after "Ready for customer"; and a ready company cannot be moved back before Go-live
 *    until it is set back to Setup. So Ready <=> Go-live or Handover.
 */
function setupStageProblem_(project, toStage) {
  var stages = SETUP_.STAGES, to = stages.indexOf(toStage);
  if (to === -1) return 'Unknown stage.';
  if (!project || !project.Project_Code) return 'Approve the project for setup first.';
  if (project.Setup_Stage === toStage) return 'The project is already in ' + toStage + '.';
  var ready = project.Setup_Status === SETUP_.STATUS_READY;
  if (to >= stages.indexOf('Data import') && !project.ProEasePlus_Company_ID) return 'Create the ProEase+ company before moving to ' + toStage + '.';
  if (to >= stages.indexOf('Go-live') && !ready) return 'Use "Ready for customer" to reach ' + toStage + '. It checks payment, imports and the owner invite.';
  if (to < stages.indexOf('Go-live') && ready) return 'This company is marked ready. Set it back to Setup before moving to ' + toStage + '.';
  return '';
}

/* ============================== sheet access ============================== */

function setupProject_(projectId) {
  var sheet = getOrCreateTab_(CONFIG.TAB_PROJECTS, projectHeaders_());
  var row = findRowByValue_(sheet, 'Project_ID', cleanText_(projectId, 100));
  if (!row) throw new Error('Project not found. Sync and try again.');
  var rec = rowObject_(sheet, row);
  rec._row = row;
  if (!rec.Project_Code) throw new Error('Approve this project for setup first.');
  return rec;
}

function setupSave_(project, fields) {
  var sheet = getOrCreateTab_(CONFIG.TAB_PROJECTS, projectHeaders_());
  var f = {};
  Object.keys(fields).forEach(function (k) { f[k] = fields[k]; });
  f.Updated_At = new Date();
  writeObjectRow_(sheet, project._row, f);
}

function setupJson_(text, fallback) {
  try { var v = JSON.parse(String(text || '')); return v && typeof v === 'object' ? v : fallback; } catch (e) { return fallback; }
}
function setupChecklist_(project) { var l = setupJson_(project.Setup_Checklist_JSON, []); return Array.isArray(l) ? l : []; }
function setupTimeline_(project) { var l = setupJson_(project.Setup_Timeline_JSON, []); return Array.isArray(l) ? l : []; }
function setupEvent_(project, what, who) {
  var list = setupTimeline_(project);
  list.push({ at: new Date().toISOString(), who: who || 'System', what: String(what).slice(0, 300) });
  return JSON.stringify(list.slice(-150));
}
function setupQuoteFor_(project) { return project.Quote_ID ? findQuote_(project.Quote_ID) : null; }
function setupToday_() { return ymdKL_(new Date()); }

/** Whole months, then the fraction as days (0.5 = 15 days). The day is kept, or clamped to the month's last day. */
function setupAddMonths_(ymd, months) {
  var p = ymd.split('-').map(Number), whole = Math.floor(months), extra = Math.round((months - whole) * 30);
  var total = p[1] - 1 + whole, year = p[0] + Math.floor(total / 12), month = ((total % 12) + 12) % 12;
  var last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  var day = Math.min(p[2], last);
  var out = year + '-' + ('0' + (month + 1)).slice(-2) + '-' + ('0' + day).slice(-2);
  return extra ? addDaysYmd_(out, extra) : out;
}
function setupMonths_(value) {
  var m = Math.round(Number(value) * 10) / 10;
  if (!isFinite(m) || m < 0.5 || m > SETUP_.MAX_MONTHS) throw new Error('Estimated duration must be between 0.5 and ' + SETUP_.MAX_MONTHS + ' months.');
  return m;
}
function setupNextCode_(projects, year) {
  var max = 0, re = new RegExp('^PRJ-' + year + '-(\\d+)$');
  projects.forEach(function (p) { var m = re.exec(String(p.Project_Code || '')); if (m) max = Math.max(max, Number(m[1])); });
  return 'PRJ-' + year + '-' + ('00' + (max + 1)).slice(-3);
}

/* ============================== actions ============================== */

function setupAdminAction_(body) {
  setupRequireOwner_(body);
  var a = body.action;
  if (a === 'adminSetupApprove') return setupApprove_(body);
  if (a === 'adminSetupUpdate') return setupUpdate_(body);
  if (a === 'adminSetupStage') return setupStage_(body);
  if (a === 'adminSetupToken') return setupToken_(body);
  if (a === 'adminSetupCompanyDone') return setupCompanyDone_(body);
  if (a === 'adminSetupFile') return setupFile_(body);
  if (a === 'adminSetupRecord') return setupRecord_(body);
  if (a === 'adminSetupStatusDone') return setupStatusDone_(body);
  throw new Error('Unknown admin action.');
}

/** Approve a project for setup once payment is confirmed. Creates the project row when none is chosen. */
function setupApprove_(body) {
  var quote = findQuote_(cleanText_(body.quoteId, 60));
  if (!quote) throw new Error('Quotation not found.');
  if (String(quote.Payment_Status) !== 'Paid') throw new Error('Payment is not confirmed for ' + quote.Quote_ID + '. Confirm the payment before approving setup.');
  var months = setupMonths_(body.months);
  var start = normYmd_(body.startDate) || setupToday_();
  var target = normYmd_(body.targetDate) || setupAddMonths_(start, months);
  if (target < start) throw new Error('The target date is before the start date.');
  var intakeId = cleanText_(body.intakeId, 40).toUpperCase();
  var intake = null;
  if (intakeId) { intake = typeof intakeFind_ === 'function' ? intakeFind_(intakeId) : null; if (!intake) throw new Error('That fill-up form could not be found.'); }

  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var sheet = getOrCreateTab_(CONFIG.TAB_PROJECTS, projectHeaders_());
    var all = sheetObjects_(CONFIG.TAB_PROJECTS, 20000);
    if (all.some(function (p) { return p.Quote_ID === quote.Quote_ID && p.Project_Code; })) throw new Error('Quotation ' + quote.Quote_ID + ' already has a setup project.');
    var row = findRowByValue_(sheet, 'Project_ID', cleanText_(body.projectId, 100));
    var existing = row ? rowObject_(sheet, row) : null;
    if (existing && existing.Project_Code) throw new Error('This project is already approved (' + existing.Project_Code + ').');
    var name = cleanText_(body.projectName, 140) || (existing && existing.Project_Name) || quote.Customer_Company || quote.Customer_Name;
    if (!name) throw new Error('Project name is required.');
    var year = setupToday_().slice(0, 4), code = setupNextCode_(all, year), who = setupWho_(body), now = new Date();
    var fields = {
      Project_Code: code, Customer_ID: quote.Customer_ID || (intake && intake.Customer_ID) || '', Quote_ID: quote.Quote_ID, Intake_ID: intakeId,
      Setup_Status: SETUP_.STATUS_APPROVED, Setup_Stage: SETUP_.STAGES[0], Setup_Months: String(months), Target_Date: "'" + target,
      Approved_At: now, Approved_By: who,
      Setup_Checklist_JSON: '[]',
      Setup_Timeline_JSON: JSON.stringify([{ at: now.toISOString(), who: who, what: 'Approved for setup (' + quote.Quote_ID + ', ' + months + ' months, target ' + target + ')' }]),
      Updated_At: now
    };
    if (row) writeObjectRow_(sheet, row, fields);
    else {
      fields.Project_ID = slugify_(name) + '-' + Utilities.getUuid().slice(0, 6);
      fields.Project_Name = name; fields.Project_Type = 'Customer setup'; fields.Status = 'In progress'; fields.Public_Listing = 'FALSE'; fields.Sort_Order = '500'; fields.Notes = '';
      appendObject_(sheet, fields);
      row = findRowByValue_(sheet, 'Project_ID', fields.Project_ID);
    }
  } finally { lock.releaseLock(); }
  var saved = rowObject_(getOrCreateTab_(CONFIG.TAB_PROJECTS, projectHeaders_()), row);
  return { ok: true, project: saved, message: 'Approved for setup as ' + saved.Project_Code + '.' };
}

/** Edit duration, target date and the ProEase+ address. */
function setupUpdate_(body) {
  var project = setupProject_(body.projectId), fields = {}, notes = [];
  if (body.months != null && body.months !== '') {
    var months = setupMonths_(body.months);
    if (String(months) !== String(project.Setup_Months)) { fields.Setup_Months = String(months); notes.push('duration ' + months + ' months'); }
    if (!body.targetDate) {
      var from = normYmd_((setupTimeline_(project)[0] || {}).at) || setupToday_();
      fields.Target_Date = "'" + setupAddMonths_(from, months); notes.push('target ' + setupAddMonths_(from, months));
    }
  }
  if (body.targetDate) {
    var target = normYmd_(body.targetDate);
    if (!target) throw new Error('That target date is not valid.');
    fields.Target_Date = "'" + target; notes.push('target ' + target);
  }
  if (body.baseUrl != null) {
    var url = String(body.baseUrl).trim() ? setupCleanUrl_(body.baseUrl) : '';
    if (url !== String(project.ProEasePlus_URL || '')) { fields.ProEasePlus_URL = url; notes.push(url ? 'ProEase+ address set' : 'ProEase+ address cleared'); }
  }
  if (!notes.length) return { ok: true, message: 'Nothing changed.' };
  fields.Setup_Timeline_JSON = setupEvent_(project, 'Updated: ' + notes.join(', '), setupWho_(body));
  setupSave_(project, fields);
  return { ok: true, message: 'Saved.' };
}

function setupStage_(body) {
  var project = setupProject_(body.projectId), to = String(body.stage || '');
  var problem = setupStageProblem_(project, to);
  if (problem) throw new Error(problem);
  var note = cleanText_(body.note, 200);
  setupSave_(project, {
    Setup_Stage: to,
    Setup_Timeline_JSON: setupEvent_(project, 'Stage: ' + project.Setup_Stage + ' to ' + to + (note ? ' - ' + note : ''), setupWho_(body))
  });
  return { ok: true, stage: to, message: 'Moved to ' + to + '.' };
}

/** Called after ProEase+ created the company. Stores only the returned ID. A token for company.create must have been issued. */
function setupCompanyDone_(body) {
  var project = setupProject_(body.projectId);
  if (project.ProEasePlus_Company_ID) throw new Error('This project already has a ProEase+ company (' + project.ProEasePlus_Company_ID + ').');
  var id = String(body.companyId == null ? '' : body.companyId).trim();
  if (!/^[A-Za-z0-9_.:\-]{1,100}$/.test(id)) throw new Error('ProEase+ returned a company ID in an unexpected format. Nothing was saved.');
  if (!setupTakePending_(project.Project_Code, 'company')) throw new Error('No company creation was started for this project. Press Create ProEase+ company again.');
  setupSave_(project, {
    ProEasePlus_Company_ID: id, Setup_Status: SETUP_.STATUS_SETUP,
    Setup_Timeline_JSON: setupEvent_(project, 'ProEase+ company created (ID ' + id + '). Status: Setup', setupWho_(body))
  });
  return { ok: true, companyId: id, message: 'Company ID saved. Status is now Setup.' };
}

/** After ProEase+ accepted "ready" or "setup". Needs the marker left by the token request. */
function setupStatusDone_(body) {
  var project = setupProject_(body.projectId), status = String(body.status || '').toLowerCase();
  if (status !== 'ready' && status !== 'setup') throw new Error('Status must be ready or setup.');
  if (!setupTakePending_(project.Project_Code, status)) throw new Error('No ' + status + ' change was started for this project.');
  var who = setupWho_(body);
  if (status === 'ready') {
    setupSave_(project, {
      Setup_Status: SETUP_.STATUS_READY, Setup_Stage: 'Go-live', Ready_At: new Date(), Ready_By: who,
      Setup_Timeline_JSON: setupEvent_(project, 'Marked ready for customer. Stage: Go-live', who)
    });
    return { ok: true, status: 'Ready', stage: 'Go-live', message: 'The customer can now use ProEase+.' };
  }
  var back = project.Setup_Stage === 'Go-live' || project.Setup_Stage === 'Handover' ? 'Testing with client' : project.Setup_Stage;
  setupSave_(project, {
    Setup_Status: SETUP_.STATUS_SETUP, Setup_Stage: back, Ready_At: '', Ready_By: '',
    Setup_Timeline_JSON: setupEvent_(project, 'Set back to Setup. Stage: ' + back, who)
  });
  return { ok: true, status: 'Setup', stage: back, message: 'Set back to Setup. The customer sees the setup-in-progress screen.' };
}

/** Checklist row: manual statuses, dates and a short note. Previewed/Imported come only from setupRecord_. */
function setupFile_(body) {
  var project = setupProject_(body.projectId), list = setupChecklist_(project);
  var key = setupTemplateKey_(body.template);
  var row = list.filter(function (f) { return f.key === key; })[0];
  if (!row) {
    if (list.length >= SETUP_.MAX_TEMPLATES) throw new Error('Too many templates on this checklist.');
    row = { key: key, name: cleanText_(body.name, 120) || key, status: 'Not sent' };
    list.push(row);
  } else if (body.name) row.name = cleanText_(body.name, 120) || row.name;
  var today = normYmd_(body.date) || setupToday_();
  if (body.note != null) row.note = cleanText_(body.note, 200);
  var what = '';
  if (body.status != null && body.status !== '') {
    var status = String(body.status);
    if (SETUP_.FILE_STATUSES.indexOf(status) === -1) throw new Error('Unknown status.');
    if (SETUP_.MANUAL_FILE_STATUSES.indexOf(status) === -1) throw new Error('"' + status + '" is set automatically when you preview or import a file.');
    if (status === 'Checked' && row.status !== 'Imported' && row.status !== 'Checked') throw new Error('Only an imported file can be marked Checked.');
    if (status !== row.status) {
      row.status = status;
      if (status === 'Not sent') { delete row.sentAt; delete row.receivedAt; }
      if (status === 'Sent') row.sentAt = today;
      if (status === 'Received') row.receivedAt = today;
      if (status === 'Checked') row.checkedAt = today;
      if (status !== 'Checked' && status !== 'Not sent') delete row.preview;
      what = key + ': ' + status;
    }
  }
  var fields = { Setup_Checklist_JSON: JSON.stringify(list) };
  if (what) fields.Setup_Timeline_JSON = setupEvent_(project, what, setupWho_(body));
  setupSave_(project, fields);
  return { ok: true, checklist: list };
}

function setupCount_(v) {
  var n = Math.floor(Number(v));
  return isFinite(n) && n >= 0 ? Math.min(n, 10000000) : 0;
}

/**
 * Records the outcome of one preview or one apply done in the browser. ONLY counts, dates and the outcome are kept:
 * every other field in the request (file names, rows, error text, anything) is ignored and never written.
 */
function setupRecord_(body) {
  var project = setupProject_(body.projectId), list = setupChecklist_(project);
  var key = setupTemplateKey_(body.template);
  var kind = String(body.kind || '');
  if (kind !== 'preview' && kind !== 'apply') throw new Error('Unknown import step.');
  var c = body.counts || {}, counts = { add: setupCount_(c.add), overwrite: setupCount_(c.overwrite), errors: setupCount_(c.errors), warnings: setupCount_(c.warnings) };
  var row = list.filter(function (f) { return f.key === key; })[0];
  if (!row) {
    if (list.length >= SETUP_.MAX_TEMPLATES) throw new Error('Too many templates on this checklist.');
    row = { key: key, name: cleanText_(body.name, 120) || key, status: 'Not sent' }; list.push(row);
  }
  var who = setupWho_(body), now = new Date(), today = setupToday_(), outcome, confirmed = [];
  if (kind === 'preview') {
    outcome = counts.errors ? 'Preview with errors' : (counts.warnings ? 'Preview with warnings' : 'Preview clean');
    row.preview = { add: counts.add, overwrite: counts.overwrite, errors: counts.errors, warnings: counts.warnings, at: now.toISOString() };
    if (row.status !== 'Imported' && row.status !== 'Checked') { row.status = 'Previewed'; row.previewedAt = today; }
    else row.previewedAt = today;
  } else {
    var pv = row.preview;
    if (!pv) throw new Error('There is no recorded preview for this file.');
    var applied = String(body.outcome || '') === 'applied';
    // Counts come from the preview that was approved, not from the request, so the log cannot drift from what was gated.
    counts = { add: pv.add, overwrite: pv.overwrite, errors: pv.errors, warnings: pv.warnings };
    if (pv.warnings > 0 && body.confirmWarnings === true) confirmed.push('warnings');
    if (pv.overwrite > 0 && body.confirmOverwrite === true) confirmed.push('overwrite');
    outcome = applied ? 'Applied' : (String(body.outcome || '') === 'unknown' ? 'Apply result unknown' : 'Apply failed');
    if (applied) { row.status = 'Imported'; row.importedAt = today; row.lastImport = { add: pv.add, overwrite: pv.overwrite, at: now.toISOString() }; }
    delete row.preview;   // a new preview is needed before the next apply
  }
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  var logged;
  try {
    var sheet = getOrCreateTab_(SETUP_.TAB_IMPORTS, SETUP_IMPORT_HEADERS_);
    var id = 'IMP-' + ('0000' + sheet.getLastRow()).slice(-5);
    logged = { Import_ID: id, Project_Code: project.Project_Code, Template: key, Action: kind === 'preview' ? 'Preview' : 'Apply', Rows_Add: counts.add, Rows_Overwrite: counts.overwrite, Errors: counts.errors, Warnings: counts.warnings, Outcome: outcome, Confirmed: confirmed.join(' + '), By: who, At: now };
    appendObject_(sheet, logged);
  } finally { lock.releaseLock(); }
  setupSave_(project, {
    Setup_Checklist_JSON: JSON.stringify(list),
    Setup_Timeline_JSON: setupEvent_(project, key + ': ' + outcome + ' (' + counts.add + ' to add, ' + counts.overwrite + ' to overwrite, ' + counts.errors + ' errors, ' + counts.warnings + ' warnings)', who)
  });
  return { ok: true, checklist: list, entry: logged };
}

/* ============================== data for the console ============================== */

function setupImportRows_() { return sheetObjects_(SETUP_.TAB_IMPORTS, 1000); }

/** Worker view of a project row: progress only, none of the checklist, company or link details. */
function setupStripForWorker_(p) {
  SETUP_PROJECT_HEADERS_.forEach(function (h) { if (SETUP_WORKER_VISIBLE_.indexOf(h) === -1) p[h] = ''; });
}

function setupSetupTabs_() {
  getOrCreateTab_(SETUP_.TAB_IMPORTS, SETUP_IMPORT_HEADERS_);
}

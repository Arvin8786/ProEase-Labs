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
 * Token - the contract the ProEase+ /api/labs/... routes verify (server/labs/token.ts). It is NOT a JWT:
 *   Authorization: Bearer <payload>.<signature>
 *   payload    base64url(JSON { scope, companyId | labsProjectCode, issuedAt, expiresAt, nonce })
 *              times are epoch MILLISECONDS, expiresAt - issuedAt <= 10 minutes, nonce is random and 16+ characters
 *   signature  base64url(HMAC-SHA256(payload text exactly as sent, LABS_SIGNING_SECRET)); no "=" padding on either part
 *   scopes     labs:company | labs:templates | labs:import:preview | labs:import:apply | labs:import:report | labs:status | labs:summary | labs:entitlements | labs:restoreOwner
 *   claims     the create-company token carries labsProjectCode ONLY (no company exists yet); every other token carries the
 *              real companyId (templates may carry labsProjectCode before the company exists). One fresh token per call.
 *
 * Secret: Script Property LABS_SIGNING_SECRET (menu: ProEase CMS > ProEase+ setup: set signing secret). It is the
 * same value as the LABS_SIGNING_SECRET environment variable on the ProEase+ server. It is never stored in the
 * sheet, this repo, the browser or a response.
 */

var SETUP_ = {
  TAB_IMPORTS: 'Setup_Imports',
  TOKEN_MS: 600000,
  NONCE_LENGTH: 24,
  MIN_SECRET_LENGTH: 32,
  PENDING_SECONDS: 21600,        // how long a "ProEase+ call is allowed" marker lives (Cache max is 6 h)
  PREVIEW_VALID_SECONDS: 1800,   // ProEase+ keeps a preview for 30 minutes (in memory), so Apply is only unlocked for as long
  MAX_MONTHS: 36,
  MAX_TEMPLATES: 60,
  MAX_FILES_PER_PREVIEW: 10,
  STAGES: ['Approved', 'Kickoff', 'Configuring', 'Data import', 'Testing with client', 'Go-live', 'Handover'],
  FILE_STATUSES: ['Not sent', 'Sent', 'Received', 'Previewed', 'Imported', 'Checked'],
  MANUAL_FILE_STATUSES: ['Not sent', 'Sent', 'Received', 'Checked'],
  SCOPES: ['labs:company', 'labs:templates', 'labs:import:preview', 'labs:import:apply', 'labs:import:report', 'labs:status', 'labs:summary', 'labs:entitlements', 'labs:restoreOwner', 'labs:export'],
  STATUS_APPROVED: 'Approved',
  STATUS_SETUP: 'Setup',
  STATUS_READY: 'Ready'
};
var SETUP_PROJECT_HEADERS_ = ['Project_Code', 'Customer_ID', 'Quote_ID', 'Intake_ID', 'Setup_Status', 'Setup_Stage', 'Setup_Months', 'Target_Date', 'Approved_At', 'Approved_By', 'ProEasePlus_URL', 'ProEasePlus_Company_ID', 'Ready_At', 'Ready_By', 'Setup_Checklist_JSON', 'Setup_Timeline_JSON', 'Setup_Contact_Line'];
var SETUP_IMPORT_HEADERS_ = ['Import_ID', 'Project_Code', 'Template', 'Action', 'Rows_Add', 'Rows_Overwrite', 'Errors', 'Warnings', 'Outcome', 'Confirmed', 'By', 'At'];
var SETUP_ADMIN_ACTIONS_ = ['adminSetupApprove', 'adminSetupUpdate', 'adminSetupStage', 'adminSetupToken', 'adminSetupCompanyDone', 'adminSetupFile', 'adminSetupRecord', 'adminSetupStatusDone', 'adminSetupRestoreDone'];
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
/** The secret for one product (see regSecret_ in Registry.gs). With no product it is the original single secret. */
function setupSecret_(product) { return product ? regSecret_(product) : String(PropertiesService.getScriptProperties().getProperty('LABS_SIGNING_SECRET') || '').trim(); }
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

/** Random nonce, 24 URL-safe characters (the server needs 16 or more and accepts each one once). */
function setupNonce_() {
  return Utilities.getUuid().replace(/-/g, '').slice(0, SETUP_.NONCE_LENGTH);
}

/**
 * Builds and signs one token. claims = { scope, companyId } or { scope, labsProjectCode }; already validated.
 * The signature covers the base64url payload text exactly as it is sent.
 */
function setupMint_(claims, product) {
  var secret = setupSecret_(product);
  if (secret.length < SETUP_.MIN_SECRET_LENGTH) throw new Error(product && product.connector !== 'proease-plus' ? 'The signing secret for ' + product.name + ' is not set. Use ProEase CMS > Product connector: set signing secret.' : 'The ProEase+ signing secret is not set. Use ProEase CMS > ProEase+ setup: set signing secret.');
  if (!setupScopeKnown_(claims.scope)) throw new Error('Unknown token scope.');
  var now = Date.now();
  var payload = { scope: claims.scope };
  if (claims.companyId) payload.companyId = claims.companyId; else payload.labsProjectCode = claims.labsProjectCode;
  payload.issuedAt = now; payload.expiresAt = now + SETUP_.TOKEN_MS; payload.nonce = setupNonce_();
  var body = setupB64Url_(JSON.stringify(payload));
  var sig = setupB64Url_(Utilities.computeHmacSha256Signature(body, secret));
  return { token: body + '.' + sig, expiresAt: new Date(payload.expiresAt).toISOString(), expiresIn: SETUP_.TOKEN_MS / 1000 };
}

/** ProEase+ address: the project's own field, else Company_Profile proeaseplus_base_url. https only. */
function setupBaseUrl_(project, product) {
  var raw = String(project && project.ProEasePlus_URL || '').trim();
  if (!raw && product && product.connectorBaseUrl) raw = product.connectorBaseUrl;
  if (!raw) { try { raw = String(getCms_(false).company.proeaseplus_base_url || '').trim(); } catch (ignore) { raw = ''; } }
  if (!raw) throw new Error(product && product.connector !== 'proease-plus' ? 'Set the connector address for ' + product.name + ' in the product registry first.' : 'Set the ProEase+ server address first (the project\'s ProEase+ address, the product\'s connector address, or proeaseplus_base_url in Company_Profile).');
  return setupCleanUrl_(raw);
}
function setupCleanUrl_(raw) {
  var m = /^(https:\/\/[A-Za-z0-9.\-]+(?::\d{1,5})?)(\/[A-Za-z0-9._~\-\/]*)?\/?(?:[?#].*)?$/.exec(String(raw || '').trim());
  if (!m) throw new Error('The ProEase+ address must be a secure https:// link, for example https://proease-plus.onrender.com');
  return m[1] + (m[2] ? m[2].replace(/\/+$/, '') : '');
}

/** Every scope ProEase+ knows (GO_LIVE.md). Which of them a product may use is decided by its connector's capabilities. */
function setupScopeKnown_(scope) { return SETUP_.SCOPES.indexOf(scope) !== -1; }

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
 *   labs:company         project approved, no company yet; carries labsProjectCode only
 *   labs:templates       project approved; carries the company once there is one, else the project code
 *   labs:import:preview  company exists
 *   labs:import:apply    company exists and the preview with this previewId was recorded here, is under 30 minutes old,
 *                        has no errors, and any overwrite / warning was explicitly confirmed
 *   labs:import:report   company exists
 *   labs:status          company exists; "ready" only after the checklist and payment are confirmed, "setup" only from Ready.
 *                        The status body (stage text, target date, contact line) is built here from the project, not by the browser.
 *   labs:summary         company exists
 *   labs:export          company exists and the product has the export_data capability (owner only, like every scope)
 *   labs:restoreOwner    company exists and a typed reason (8 to 200 characters); the reason is held in the pending marker so the log entry
 *                        can only be written for the request that was signed
 */
function setupToken_(body) {
  setupRequireOwner_(body);
  var scope = String(body.scope || '');
  if (!setupScopeKnown_(scope)) throw new Error('Unknown token scope.');
  var project = setupProject_(body.projectId);
  var product = regProductOfProject_(project), conn = regConnector_(product.connector);
  if (conn.mode !== 'signed-direct') throw new Error(product.name + ' has no connector that supports this action.');
  if (!regCan_(product, REG_SCOPE_CAP_[scope])) throw new Error(product.name + ' does not support this action.');
  var baseUrl = setupBaseUrl_(project, product);
  var code = project.Project_Code, companyId = String(project.ProEasePlus_Company_ID || '');
  var claims = { scope: scope };
  var pending = null, pendingValue = '', extra = {};

  if (scope === 'labs:company') {
    if (companyId) throw new Error('This project already has a ProEase+ company (' + companyId + ').');
    claims.labsProjectCode = code;
    pending = 'company';
  } else if (scope === 'labs:templates') {
    if (companyId) claims.companyId = companyId; else claims.labsProjectCode = code;
  } else {
    if (!companyId) throw new Error('Create the ProEase+ company first.');
    claims.companyId = companyId;
    if (scope === 'labs:status') {
      var status = String(body.status || '').toLowerCase(), send = { stage: project.Setup_Stage };
      if (status === 'ready') {
        var problems = setupReadyProblems_(project, setupQuoteFor_(project), setupChecklist_(project), body.checklist);
        if (problems.length) throw new Error('Not ready yet: ' + problems.join(' '));
        send.status = 'ready'; send.stage = setupReadyStage_(project); pending = 'ready';
      } else if (status === 'setup') {
        if (project.Setup_Status !== SETUP_.STATUS_READY) throw new Error('This company is not marked ready, so there is nothing to set back.');
        send.status = 'setup'; send.stage = setupStageAfterBack_(project); pending = 'setup';
      } else if (status) throw new Error('Status must be ready or setup.');
      // A status call with no status only refreshes the stage text, date and contact line on the customer's screen.
      send.expectedDate = String(project.Target_Date || '').replace(/^'/, '');
      send.contactLine = String(project.Setup_Contact_Line || '');
      extra.statusBody = send;
    } else if (scope === 'labs:restoreOwner') {
      var reason = setupReason_(body.reason);
      pending = 'restore'; pendingValue = reason;
    } else if (scope === 'labs:import:apply') {
      var problem = setupApplyProblem_(setupPreviewGet_(code), body, Date.now());
      if (problem) throw new Error(problem);
    }
  }
  var minted = setupMint_(claims, product);
  if (pending) CacheService.getScriptCache().put(setupPendingKey_(code, pending), pendingValue || String(Date.now()), SETUP_.PENDING_SECONDS);
  var out = { ok: true, token: minted.token, expiresAt: minted.expiresAt, expiresIn: minted.expiresIn, scope: scope, companyId: claims.companyId || '', labsProjectCode: code, baseUrl: baseUrl };
  Object.keys(extra).forEach(function (k) { out[k] = extra[k]; });
  return out;
}

/** Stage a company returns to when set back to Setup: the stage just before the first "Ready" stage. */
function setupStageAfterBack_(project) {
  var rows = regStages_(regProductOfProject_(project)), first = firstFlag_(rows, 'readyGate');
  if (first < 1) return project.Setup_Stage;
  var names = rows.map(function (r) { return r.name; });
  return names.indexOf(project.Setup_Stage) >= first ? names[first - 1] : project.Setup_Stage;
}
/** First stage that "Ready for customer" moves a project to (Go-live for ProEase+). */
function setupReadyStage_(project) {
  var rows = regStages_(regProductOfProject_(project)), first = firstFlag_(rows, 'readyGate');
  return first === -1 ? project.Setup_Stage : rows[first].name;
}

/** The typed reason for restoring owner access. Plain text; it is logged, so it must not hold a link or a password. */
function setupReason_(value) {
  var r = String(value == null ? '' : value).replace(/[\u0000-\u001F]/g, ' ').replace(/\s+/g, ' ').trim();
  if (r.length < 8) throw new Error('Type the reason for restoring owner access (at least 8 characters).');
  if (r.length > 200) throw new Error('The reason is too long (200 characters at most).');
  if (/https?:\/\/|activate|password\s*[:=]/i.test(r)) throw new Error('Do not put links or passwords in the reason. Say why access is being restored.');
  return r;
}

function setupPendingKey_(code, what) { return 'setup_pending_' + code + '_' + what; }
function setupTakePending_(code, what) {
  var cache = CacheService.getScriptCache(), key = setupPendingKey_(code, what), v = cache.get(key);
  if (!v) return false;
  cache.remove(key);
  return v;
}

/** The latest recorded preview per project. Counts only; kept in the script cache (6 h) and never written to the sheet. */
function setupPreviewKey_(code) { return 'setup_preview_' + code; }
function setupPreviewGet_(code) {
  var raw = CacheService.getScriptCache().get(setupPreviewKey_(code));
  return raw ? setupJson_(raw, null) : null;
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
  else if (!quote || (String(quote.Payment_Status) !== 'Paid' && !(typeof billScheduleComplete_ === 'function' && billScheduleComplete_(quote)))) p.push('The quotation is not marked Paid in Labs.');
  if (confirm.filesImported !== true) p.push('Confirm that the master files are imported.');
  else if (!(checklist || []).some(function (f) { return f.status === 'Imported' || f.status === 'Checked'; })) p.push('No master file has been imported yet.');
  if (confirm.ownerInvited !== true) p.push('Confirm that the customer\'s owner has been invited.');
  return p;
}

/**
 * Returns an error message, or '' when Apply may go ahead.
 * preview = the record left by the last real preview of this project (setupRecord_, kept in the script cache):
 *   { id, at, files:[{key, add, overwrite, errors, warnings}], fileErrors, unreadable, canApply }
 * body.previewId must be that preview; body.confirmOverwrite / body.confirmWarnings must be exactly true when needed.
 * ProEase+ re-checks everything; this keeps a mistaken click or a stale screen from getting a token at all.
 */
function setupApplyProblem_(preview, body, nowMs) {
  if (!preview || !preview.id) return 'Preview the files first. Apply only works on a preview made here.';
  if (String(body.previewId || '') !== preview.id) return 'That preview is not the latest one. Preview the files again.';
  if (nowMs - new Date(preview.at).getTime() > SETUP_.PREVIEW_VALID_SECONDS * 1000) return 'The preview is more than 30 minutes old and ProEase+ has dropped it. Preview the files again.';
  var errors = 0, warnings = 0, overwrite = 0, add = 0;
  (preview.files || []).forEach(function (f) { errors += f.errors; warnings += f.warnings; overwrite += f.overwrite; add += f.add; });
  if (preview.canApply !== true || errors > 0 || preview.fileErrors > 0 || preview.unreadable > 0) return 'The preview has errors. Fix the files and preview them again.';
  if (add + overwrite < 1) return 'The preview has nothing to save.';
  if (warnings > 0 && body.confirmWarnings !== true) return 'The preview has warnings. Confirm them to continue.';
  if (overwrite > 0 && body.confirmOverwrite !== true) return 'This import overwrites ' + overwrite + ' existing row(s). Confirm the overwrite to continue.';
  return '';
}

/**
 * Stage rules. Returns an error message or ''.
 *  - Data import and later need the ProEase+ company.
 *  - Go-live and Handover only after "Ready for customer"; and a ready company cannot be moved back before Go-live
 *    until it is set back to Setup. So Ready <=> Go-live or Handover.
 */
function setupStageProblem_(project, toStage, stageRows) {
  var rows = stageRows || regStages_(regProductOfProject_(project)), stages = rows.map(function (r) { return r.name; }), to = stages.indexOf(toStage);
  if (to === -1) return 'Unknown stage.';
  if (!project || !project.Project_Code) return 'Approve the project for setup first.';
  if (project.Setup_Stage === toStage) return 'The project is already in ' + toStage + '.';
  var ready = project.Setup_Status === SETUP_.STATUS_READY;
  // Stages flagged Requires_Company need the account to exist; stages flagged Ready_Gate are reached only through "Ready for customer".
  var firstCompany = firstFlag_(rows, 'requiresCompany'), firstReady = firstFlag_(rows, 'readyGate');
  if (firstCompany !== -1 && to >= firstCompany && !project.ProEasePlus_Company_ID) return 'Create the ' + regProductOfProject_(project).name + ' company before moving to ' + toStage + '.';
  if (firstReady !== -1 && to >= firstReady && !ready) return 'Use "Ready for customer" to reach ' + toStage + '. It checks payment, imports and the owner invite.';
  if (firstReady !== -1 && to < firstReady && ready) return 'This company is marked ready. Set it back to Setup before moving to ' + toStage + '.';
  return '';
}

function firstFlag_(rows, key) { for (var i = 0; i < rows.length; i++) if (rows[i][key]) return i; return -1; }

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
  if (a === 'adminSetupRestoreDone') return setupRestoreDone_(body);
  throw new Error('Unknown admin action.');
}

/** Approve a project for setup once payment is confirmed. Creates the project row when none is chosen. */
function setupApprove_(body) {
  var quote = findQuote_(cleanText_(body.quoteId, 60));
  if (!quote) throw new Error('Quotation not found.');
  var paidEnough = String(quote.Payment_Status) === 'Paid' || (typeof billScheduleStarted_ === 'function' && billScheduleStarted_(quote));
  if (!paidEnough) throw new Error('Payment is not confirmed for ' + quote.Quote_ID + '. Confirm the payment before approving setup.');
  var months = setupMonths_(body.months);
  var start = normYmd_(body.startDate) || setupToday_();
  var target = normYmd_(body.targetDate) || setupAddMonths_(start, months);
  if (target < start) throw new Error('The target date is before the start date.');
  // The product this setup is for. Blank keeps the original behaviour (ProEase+); otherwise it must be a known product.
  var productSlug = slugify_(cleanText_(body.productSlug, 60)) || slugify_(quote.Product_Slug || '');
  var product = productSlug ? regProducts_().filter(function (p) { return p.slug === productSlug; })[0] : null;
  if (productSlug && !product) throw new Error('That product is not in the registry. Add it to Product_Registry first.');
  var stageNames = regStageNames_(product || regProduct_(''));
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
      Setup_Status: SETUP_.STATUS_APPROVED, Setup_Stage: stageNames[0], Product_Slug: productSlug, Setup_Months: String(months), Target_Date: "'" + target,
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
  // Link the quotation to the project and product (additive columns), so reports group it correctly.
  updateQuoteFields_(quote.Quote_ID, { Project_ID: saved.Project_ID, Product_Slug: productSlug || quote.Product_Slug || '' });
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
  if (body.contactLine != null) {
    var line = cleanText_(body.contactLine, 300);
    if (line !== String(project.Setup_Contact_Line || '')) { fields.Setup_Contact_Line = line; notes.push(line ? 'contact line set' : 'contact line cleared'); }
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
  // A payment schedule may have a milestone that falls due at this stage; the daily job would also catch it.
  if (typeof billIssueMilestones_ === 'function') { try { billIssueMilestones_(billToday_(), '', null); } catch (ignore) {} }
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
    Setup_Timeline_JSON: setupEvent_(project, (body.created === false ? 'ProEase+ already had this company (ID ' + id + '), linked it. ' : 'ProEase+ company created (ID ' + id + '). ') + 'Status: Setup', setupWho_(body))
  });
  return { ok: true, companyId: id, message: 'Company ID saved. Status is now Setup.' };
}

/**
 * After ProEase+ restored owner access. Logs that it happened, who did it and the typed reason. The reason comes from the
 * signed request's marker, not from this call, so nothing else can be written. The one-time link and login code are never
 * seen here: the browser shows them once and does not send them.
 */
function setupRestoreDone_(body) {
  var project = setupProject_(body.projectId), reason = setupTakePending_(project.Project_Code, 'restore');
  if (!reason) throw new Error('No restore of owner access was started for this project.');
  var who = setupWho_(body);
  setupSave_(project, { Setup_Timeline_JSON: setupEvent_(project, 'Owner access restored. Reason: ' + reason, who) });
  return { ok: true, message: 'Logged: owner access restored.' };
}

/** After ProEase+ accepted "ready" or "setup". Needs the marker left by the token request. */
function setupStatusDone_(body) {
  var project = setupProject_(body.projectId), status = String(body.status || '').toLowerCase();
  if (status !== 'ready' && status !== 'setup') throw new Error('Status must be ready or setup.');
  if (!setupTakePending_(project.Project_Code, status)) throw new Error('No ' + status + ' change was started for this project.');
  var who = setupWho_(body);
  if (status === 'ready') {
    setupSave_(project, {
      Setup_Status: SETUP_.STATUS_READY, Setup_Stage: setupReadyStage_(project), Ready_At: new Date(), Ready_By: who,
      Setup_Timeline_JSON: setupEvent_(project, 'Marked ready for customer. Stage: ' + setupReadyStage_(project), who)
    });
    return { ok: true, status: 'Ready', stage: setupReadyStage_(project), message: 'The customer can now use ' + regProductOfProject_(project).name + '.' };
  }
  var back = setupStageAfterBack_(project);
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

function setupChecklistRow_(list, key, name) {
  var row = list.filter(function (f) { return f.key === key; })[0];
  if (!row) {
    if (list.length >= SETUP_.MAX_TEMPLATES) throw new Error('Too many templates on this checklist.');
    row = { key: key, name: cleanText_(name, 120) || key, status: 'Not sent' };
    list.push(row);
  }
  return row;
}

/**
 * Records the outcome of one preview or one apply done in the browser. ONLY counts, dates and the outcome are kept:
 * every other field in the request (file names, rows, error text, anything) is ignored and never written.
 *
 *  kind "preview"  previewId, files:[{template, add, overwrite, errors, warnings}], fileErrors, unreadable, canApply.
 *                  One ProEase+ preview can hold several templates; each becomes "Previewed" on the checklist and one row in
 *                  Setup_Imports. The previewId is kept in the script cache (never the sheet) so Apply can be tied to it.
 *  kind "apply"    previewId, outcome (applied | failed | unknown), results:[{template, written}]. Counts come from the preview
 *                  that was gated. Only templates ProEase+ reports as written (written > 0) become "Imported".
 */
function setupRecord_(body) {
  var project = setupProject_(body.projectId), list = setupChecklist_(project), code = project.Project_Code;
  var kind = String(body.kind || '');
  if (kind !== 'preview' && kind !== 'apply') throw new Error('Unknown import step.');
  var who = setupWho_(body), now = new Date(), today = setupToday_();
  var entries = [], timeline = [];

  if (kind === 'preview') {
    var previewId = String(body.previewId || '');
    if (!/^[A-Za-z0-9_\-]{8,200}$/.test(previewId)) throw new Error('ProEase+ returned a preview ID in an unexpected format. Nothing was recorded.');
    var files = (Array.isArray(body.files) ? body.files : []).slice(0, SETUP_.MAX_FILES_PER_PREVIEW);
    if (!files.length) throw new Error('There is no preview result to record.');
    var kept = [], seen = {};
    files.forEach(function (f) {
      var key = setupTemplateKey_(f.template);
      if (seen[key]) throw new Error('The same template appears twice in one preview.');
      seen[key] = true;
      var c = { key: key, add: setupCount_(f.add), overwrite: setupCount_(f.overwrite), errors: setupCount_(f.errors), warnings: setupCount_(f.warnings) };
      kept.push(c);
      var row = setupChecklistRow_(list, key, f.name);
      var outcome = c.errors ? 'Preview with errors' : (c.warnings ? 'Preview with warnings' : 'Preview clean');
      row.preview = { add: c.add, overwrite: c.overwrite, errors: c.errors, warnings: c.warnings, at: now.toISOString() };
      if (row.status !== 'Imported' && row.status !== 'Checked') row.status = 'Previewed';
      row.previewedAt = today;
      entries.push({ key: key, action: 'Preview', counts: c, outcome: outcome, confirmed: '' });
      timeline.push(key + ': ' + outcome + ' (' + c.add + ' to add, ' + c.overwrite + ' to overwrite, ' + c.errors + ' errors, ' + c.warnings + ' warnings)');
    });
    var record = { id: previewId, at: now.toISOString(), files: kept, fileErrors: setupCount_(body.fileErrors), unreadable: setupCount_(body.unreadable), canApply: body.canApply === true };
    CacheService.getScriptCache().put(setupPreviewKey_(code), JSON.stringify(record), SETUP_.PENDING_SECONDS);
  } else {
    var pv = setupPreviewGet_(code);
    if (!pv || pv.id !== String(body.previewId || '')) throw new Error('There is no recorded preview for these files.');
    var result = String(body.outcome || ''), applied = result === 'applied';
    var written = {};
    (Array.isArray(body.results) ? body.results : []).forEach(function (r) { written[setupTemplateKey_(r.template)] = setupCount_(r.written); });
    var confirmed = [];
    pv.files.forEach(function (c) { if (c.warnings > 0 && body.confirmWarnings === true && confirmed.indexOf('warnings') === -1) confirmed.push('warnings'); if (c.overwrite > 0 && body.confirmOverwrite === true && confirmed.indexOf('overwrite') === -1) confirmed.push('overwrite'); });
    pv.files.forEach(function (c) {
      var row = setupChecklistRow_(list, c.key, '');
      var outcome = applied ? 'Applied' : (result === 'unknown' ? 'Apply result unknown' : 'Apply failed');
      if (applied && !(written[c.key] > 0)) outcome = 'Nothing saved';
      if (applied && written[c.key] > 0) { row.status = 'Imported'; row.importedAt = today; row.lastImport = { add: c.add, overwrite: c.overwrite, written: written[c.key], at: now.toISOString() }; delete row.preview; }
      else if (result !== 'unknown') delete row.preview;
      entries.push({ key: c.key, action: 'Apply', counts: c, outcome: outcome, confirmed: confirmed.join(' + ') });
      timeline.push(c.key + ': ' + outcome + ' (' + c.add + ' added, ' + c.overwrite + ' overwritten' + (applied ? ', ' + (written[c.key] || 0) + ' saved' : '') + ')');
    });
    // A used preview is gone on the ProEase+ side as well; a new one is needed before the next apply (unless the result is unknown).
    if (result !== 'unknown') CacheService.getScriptCache().remove(setupPreviewKey_(code));
  }

  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  var logged = [];
  try {
    var sheet = getOrCreateTab_(SETUP_.TAB_IMPORTS, SETUP_IMPORT_HEADERS_);
    entries.forEach(function (e, i) {
      var id = 'IMP-' + ('0000' + (sheet.getLastRow() + i)).slice(-5);
      var row = { Import_ID: id, Project_Code: code, Template: e.key, Action: e.action, Rows_Add: e.counts.add, Rows_Overwrite: e.counts.overwrite, Errors: e.counts.errors, Warnings: e.counts.warnings, Outcome: e.outcome, Confirmed: e.confirmed, By: who, At: now };
      appendObject_(sheet, row);
      logged.push(row);
    });
  } finally { lock.releaseLock(); }
  timeline.forEach(function (t) { project.Setup_Timeline_JSON = setupEvent_(project, t, who); });
  setupSave_(project, { Setup_Checklist_JSON: JSON.stringify(list), Setup_Timeline_JSON: project.Setup_Timeline_JSON });
  return { ok: true, checklist: list, entries: logged };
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

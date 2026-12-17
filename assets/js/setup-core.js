/* ProEase Labs - customer setup, the browser logic that does not touch the page.
   Pure functions plus one small HTTP helper that takes fetch as a parameter, so tools/test_setup_client.js can run it in Node.
   admin.html loads this before setup.js.

   WHAT TALKS TO WHAT
   The admin console asks the sheet script (Apps Script) for a short-lived signed token, then calls ProEase+ DIRECTLY
   from the browser with  Authorization: Bearer <token>.  Master files, previews and company details go browser -> ProEase+
   only. Nothing in this file sends them to the sheet script, and nothing stores them anywhere.

   PROEASE+ ROUTES (server/labs/routes.ts in the ProEase_Plus repo; relative to the server address). Every call carries a fresh
   token:  Authorization: Bearer <payload>.<signature>  (see apps-script/Setup.gs for the format).
     POST /api/labs/company                 labs:company          body: see buildCompanyPayload   -> 201 { companyId, created, status, ownerStaffId, loginCode, ownerUsername, ownerActivation:{code,expiresAt?,url} }
                                                                 repeat create -> 200 { companyId, created:false, status, ownerStaffId, note } and NO link
     GET  /api/labs/templates?include=files labs:templates        -> { country, templates:[{ id, label, description, schemaVersion, keyHeader, columns, fileName, fileBase64 }] }
     GET  /api/labs/templates?id=<id>       labs:templates        -> the .xlsx
     POST /api/labs/import/preview          labs:import:preview   multipart, one or more .xlsx -> { previewId, totals, files:[...], needsConfirm, canApply, unreadableFiles }
     POST /api/labs/import/apply            labs:import:apply     JSON { previewId, confirm, allOrNothing }  (never the files again)
     GET  /api/labs/import/report?id=&template=  labs:import:report -> the row-level problem list (.xlsx)
     POST /api/labs/company/status          labs:status           JSON { status?, stage?, expectedDate?, contactLine? }
     POST /api/labs/company/restore-owner   labs:restoreOwner     JSON { staffId? } (the typed reason stays in Labs only) -> { companyId, ownerStaffId, loginCode, ownerUsername, ownerActivation:{code,url} }; 404 no owner; 409 no free seat
     POST /api/labs/company/entitlements    labs:entitlements     JSON any of { tier, seatLimit, extraSeats, branchLimit, plan, modules } -> { companyId, entitlements:{ tier, plan, modules, branchLimit, seatLimit, extraSeats, seatsUsed, seatsAllowed } }
     GET  /api/labs/company/summary         labs:summary          -> { counts:{<templateId>:n}, history:[...], status, stage, ... }
   Errors are { error: "plain text", code? }. That text is shown as it is for 400, 403, 409 and 422. */
(function (root) {
  'use strict';

  var API = {
    company: '/api/labs/company',
    status: '/api/labs/company/status',
    summary: '/api/labs/company/summary',
    templates: '/api/labs/templates',
    preview: '/api/labs/import/preview',
    apply: '/api/labs/import/apply',
    report: '/api/labs/import/report',
    entitlements: '/api/labs/company/entitlements',
    exportData: '/api/labs/company/export',
    restoreOwner: '/api/labs/company/restore-owner'
  };
  // Ids and labels exactly as ProEase+ knows them (src/core/presets and sizeTiers).
  var PRESETS = [
    { id: 'cafe', label: 'Café or coffee shop' }, { id: 'restaurant', label: 'Restaurant' }, { id: 'hawker', label: 'Hawker stall or kiosk' },
    { id: 'grocery', label: 'Grocery, provision shop or mini-mart' }, { id: 'supermarket', label: 'Supermarket or hypermarket' },
    { id: 'generalRetail', label: 'General retail shop' }, { id: 'generalTrading', label: 'General trading' }
  ];
  var SIZE_TIERS = [{ id: 'starter', label: 'Starter' }, { id: 'small', label: 'Small' }, { id: 'growing', label: 'Growing' }, { id: 'chain', label: 'Chain or large' }];
  var PLANS = [{ id: 'erp', label: 'ProEase+ ERP (sales, stock, accounts)' }, { id: 'hrm', label: 'ProEase+ HRM (staff and payroll)' }, { id: 'both', label: 'ERP and HRM together' }];
  var COUNTRIES = [{ id: 'MY', label: 'Malaysia (registration: SSM number)' }, { id: 'SG', label: 'Singapore (registration: UEN)' }];
  var MAX_ADDONS = 6;
  var STAGES = ['Approved', 'Kickoff', 'Configuring', 'Data import', 'Testing with client', 'Go-live', 'Handover'];
  var FILE_STATUSES = ['Not sent', 'Sent', 'Received', 'Previewed', 'Imported', 'Checked'];
  var AWAKE_MS = 10 * 60 * 1000;    // Render's free plan sleeps after 15 minutes without traffic
  var WAKE_GIVE_UP_MS = 100 * 1000; // a cold start takes up to about a minute
  var WAKE_NOTICE_MS = 4000;        // say "waking the server" if the first answer takes longer than this
  var awakeAt = {};

  function num(v) { var n = Math.floor(Number(v)); return isFinite(n) && n >= 0 ? n : 0; }
  function text(v) { return String(v == null ? '' : v).trim(); }
  /** Same rule as setupAddMonths_ in Setup.gs: whole months keep the day (or the month's last day), a half month is 15 days. */
  function addMonths(ymd, months) {
    var p = String(ymd).split('-').map(Number), whole = Math.floor(months), extra = Math.round((months - whole) * 30);
    var total = p[1] - 1 + whole, year = p[0] + Math.floor(total / 12), month = ((total % 12) + 12) % 12;
    var day = Math.min(p[2], new Date(Date.UTC(year, month + 1, 0)).getUTCDate());
    var out = year + '-' + ('0' + (month + 1)).slice(-2) + '-' + ('0' + day).slice(-2);
    return extra ? new Date(new Date(out + 'T12:00:00Z').getTime() + extra * 86400000).toISOString().slice(0, 10) : out;
  }
  function ymdKL(d) { return new Date(d.getTime() + 8 * 3600000).toISOString().slice(0, 10); }

  /* ------------------------------ stage, ready and apply rules ------------------------------
     These mirror apps-script/Setup.gs (the server enforces them; the console uses them to explain and to grey buttons out).
     tools/test_setup_client.js runs both over the same cases so they cannot drift apart. */

  /** The original ProEase+ rules as stage rows. Other products bring their own rows from the registry (Stage_Templates). */
  var LEGACY_STAGE_ROWS = STAGES.map(function (n) { return { name: n, requiresCompany: STAGES.indexOf(n) >= STAGES.indexOf('Data import'), readyGate: STAGES.indexOf(n) >= STAGES.indexOf('Go-live') }; });
  function firstFlag(rows, key) { for (var i = 0; i < rows.length; i++) if (rows[i][key]) return i; return -1; }

  /** rows: [{name, requiresCompany, readyGate}] for this project's product; productName only words the message. */
  function stageProblem(project, to, rows, productName) {
    rows = rows || LEGACY_STAGE_ROWS; productName = productName || 'ProEase+';
    var names = rows.map(function (r) { return r.name; }), to_ = names.indexOf(to);
    if (to_ === -1) return 'Unknown stage.';
    if (!project || !project.Project_Code) return 'Approve the project for setup first.';
    if (project.Setup_Stage === to) return 'The project is already in ' + to + '.';
    var ready = project.Setup_Status === 'Ready', fc = firstFlag(rows, 'requiresCompany'), fr = firstFlag(rows, 'readyGate');
    if (fc !== -1 && to_ >= fc && !project.ProEasePlus_Company_ID) return 'Create the ' + productName + ' company before moving to ' + to + '.';
    if (fr !== -1 && to_ >= fr && !ready) return 'Use "Ready for customer" to reach ' + to + '. It checks payment, imports and the owner invite.';
    if (fr !== -1 && to_ < fr && ready) return 'This company is marked ready. Set it back to Setup before moving to ' + to + '.';
    return '';
  }

  function readyProblems(project, quote, checklist, confirm) {
    var p = []; confirm = confirm || {};
    if (!project || !project.Project_Code) return ['The project is not approved for setup.'];
    if (!project.ProEasePlus_Company_ID) p.push('Create the ProEase+ company first.');
    if (project.Setup_Status === 'Ready') p.push('This company is already marked ready.');
    if (confirm.paymentConfirmed !== true) p.push('Confirm that payment is confirmed.');
    else if (!quote || String(quote.Payment_Status) !== 'Paid') p.push('The quotation is not marked Paid in Labs.');
    if (confirm.filesImported !== true) p.push('Confirm that the master files are imported.');
    else if (!(checklist || []).some(function (f) { return f.status === 'Imported' || f.status === 'Checked'; })) p.push('No master file has been imported yet.');
    if (confirm.ownerInvited !== true) p.push('Confirm that the customer\'s owner has been invited.');
    return p;
  }

  /* ------------------------------ templates and preview results ------------------------------ */

  /** { country, templates:[...] } -> [{ key (= template id), name, description, schemaVersion, keyHeader, columns, fileName, fileBase64 }]. */
  function normaliseTemplates(raw) {
    var list_ = Array.isArray(raw) ? raw : (raw && raw.templates) || [];
    if (!Array.isArray(list_)) return [];
    var seen = {}, out = [];
    list_.forEach(function (it) {
      if (!it || typeof it !== 'object') return;
      var key = text(it.id);
      if (!key || seen[key] || !/^[A-Za-z0-9][A-Za-z0-9 _.:\-]{0,79}$/.test(key)) return;
      seen[key] = true;
      out.push({
        key: key,
        name: text(it.label || key).slice(0, 120),
        description: text(it.description).slice(0, 400),
        schemaVersion: num(it.schemaVersion),
        keyHeader: text(it.keyHeader),
        columns: Array.isArray(it.columns) ? it.columns.map(function (c) { return { header: text(c && c.header), type: text(c && c.type), required: !!(c && c.required) }; }) : [],
        fileName: safeFilename(it.fileName, 'proease-' + key + '-template.xlsx'),
        fileBase64: typeof it.fileBase64 === 'string' ? it.fileBase64 : ''
      });
    });
    return out;
  }

  /** Raw base64 -> Blob for the download button. Throws on bad data. */
  function base64ToBlob(b64, type) {
    var bin = root.atob(String(b64).replace(/\s+/g, '')), bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new root.Blob([bytes], { type: type || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  }

  function issueList(v) {
    return Array.isArray(v) ? v.map(function (e) { return typeof e === 'string' ? e : text(e && e.message); }).filter(Boolean) : [];
  }

  /**
   * The answer of POST /api/labs/import/preview, tidied. Counts come from the server's own totals; nothing is guessed.
   *  - problems: every row error, file-level error and unreadable file (what blocks Apply)
   *  - warnings: strings the server flagged per file (do not block Apply)
   *  - counts.errors = rows with errors + file errors + unreadable files
   */
  function summarisePreview(raw) {
    raw = raw && typeof raw === 'object' ? raw : {};
    var t = raw.totals && typeof raw.totals === 'object' ? raw.totals : {};
    var files = (Array.isArray(raw.files) ? raw.files : []).map(function (f) {
      f = f || {};
      var c = f.counts || {};
      var rows = Array.isArray(f.rows) ? f.rows : [];
      return {
        fileName: text(f.fileName).slice(0, 200), templateId: text(f.templateId), label: text(f.label || f.templateId),
        fileErrors: issueList(f.fileErrors), warnings: issueList(f.warnings),
        counts: { add: num(c.add), overwrite: num(c.overwrite), unchanged: num(c.unchanged), errors: num(c.errors) },
        rows: rows.map(function (r) { return { row: num(r.row), key: text(r.key), action: text(r.action), errors: (Array.isArray(r.errors) ? r.errors : []).map(function (e) { return { column: text(e && e.column), message: text(e && e.message) }; }), changes: Array.isArray(r.changes) ? r.changes : [] }; }),
        rowsTruncated: f.rowsTruncated === true
      };
    });
    var unreadable = (Array.isArray(raw.unreadableFiles) ? raw.unreadableFiles : []).map(function (u) { return { fileName: text(u && u.fileName).slice(0, 200), error: text(u && u.error) }; });
    var counts = { add: num(t.add), overwrite: num(t.overwrite), unchanged: num(t.unchanged), rowErrors: num(t.errors), fileErrors: num(t.fileErrors) };
    var warnings = 0;
    files.forEach(function (f) { warnings += f.warnings.length; });
    var seats = readSeats(raw.seats || (raw.totals && raw.totals.seats) || firstSeats(raw.files));
    return {
      previewId: text(raw.previewId), expiresAt: text(raw.expiresAt),
      counts: { add: counts.add, overwrite: counts.overwrite, unchanged: counts.unchanged, errors: counts.rowErrors + counts.fileErrors + unreadable.length, warnings: warnings, fileErrors: counts.fileErrors + unreadable.length },
      needsConfirm: raw.needsConfirm === true, canApply: raw.canApply === true,
      files: files, unreadable: unreadable, seats: seats
    };
  }

  function firstSeats(files) { var f = (Array.isArray(files) ? files : []).filter(function (x) { return x && x.seats; })[0]; return f && f.seats; }
  /** Staff seat details from a preview: { allowed, used, adds, over } (ProEase+ field names). allowed is null when the plan has no limit. */
  function readSeats(v) {
    if (!v || typeof v !== 'object') return null;
    var allowed = v.allowed == null ? null : num(v.allowed), used = num(v.used), adds = num(v.adds);
    var over = v.over != null ? num(v.over) : (allowed === null ? 0 : Math.max(0, used + adds - allowed));
    return { allowed: allowed, used: used, adds: adds, over: over };
  }

  /** What Labs records about a preview: counts only, per template. Never file names, rows or messages. */
  function previewRecord(summary) {
    return {
      previewId: summary.previewId, canApply: summary.canApply, fileErrors: summary.counts.fileErrors, unreadable: summary.unreadable.length,
      files: summary.files.map(function (f) { return { template: f.templateId, name: f.label, add: f.counts.add, overwrite: f.counts.overwrite, errors: f.counts.errors + f.fileErrors.length, warnings: f.warnings.length }; })
    };
  }

  /**
   * Can Apply be pressed? conf = { overwrite: bool, warnings: bool } (the owner's explicit ticks).
   * Same rules as Setup.gs: a real preview, no errors, anything that overwrites needs the tick, warnings need the tick.
   */
  function applyGate(summary, conf) {
    conf = conf || {};
    var out = { canApply: false, reasons: [], needsWarningConfirm: false, needsOverwriteConfirm: false };
    if (!summary || !summary.previewId) { out.reasons.push('Preview the files first.'); return out; }
    // Seat excess also arrives as a file error (so counts.errors is above 0); this makes the reason explicit and cannot be skipped.
    if (summary.seats && summary.seats.over > 0) out.reasons.push('Not enough seats: this import adds ' + summary.seats.adds + ' people and is ' + summary.seats.over + ' over the ' + summary.seats.allowed + ' allowed. Raise the seats (Push plan to customer) or send fewer people.');
    if (summary.counts.errors > 0) out.reasons.push('Fix the ' + summary.counts.errors + ' problem(s) in the files and preview them again.');
    else if (!summary.canApply || summary.counts.add + summary.counts.overwrite < 1) out.reasons.push('There is nothing to save in these files.');
    if (summary.counts.warnings > 0) { out.needsWarningConfirm = true; if (conf.warnings !== true) out.reasons.push('Confirm that you have read the ' + summary.counts.warnings + ' warning(s).'); }
    if (summary.counts.overwrite > 0) { out.needsOverwriteConfirm = true; if (conf.overwrite !== true) out.reasons.push('Confirm that ' + summary.counts.overwrite + ' existing row(s) will be overwritten.'); }
    out.canApply = out.reasons.length === 0;
    return out;
  }

  /** Body of POST /api/labs/import/apply. confirm is true only when the owner ticked the overwrite box. */
  function applyBody(summary, conf) {
    return { previewId: summary.previewId, confirm: !!(conf && conf.overwrite === true), allOrNothing: true };
  }

  /** Turns an apply failure into what the screen should do. */
  function applyFailure(err) {
    var code = err && err.data && err.data.code, d = (err && err.data) || {};
    if (err && err.status === 404 && code === 'no_preview') return { kind: 'preview_again', message: 'ProEase+ no longer has this preview (previews last 30 minutes and are lost when the server restarts). Preview the files again.' };
    if (err && err.status === 409 && code === 'stale_preview') return { kind: 'preview_again', message: (d.error || 'The company changed since the preview.') + ' Preview the files again.' };
    if (err && err.status === 409 && code === 'confirm_required') return { kind: 'confirm', message: d.error || 'Overwriting needs your confirmation.', overwrite: num(d.overwrite) };
    if (err && err.status === 409 && code === 'already_applied') return { kind: 'applied_already', message: d.error || 'This preview was already applied.' };
    if (err && err.status === 422 && code === 'has_errors') return { kind: 'has_errors', message: d.error || 'The files have errors, so nothing was saved.' };
    return { kind: 'other', message: (err && err.message) || 'The import failed.' };
  }

  /** The 200 apply answer -> [{ template, label, status, written }] and whether anything was saved. */
  function applyResults(data) {
    var d = data && typeof data === 'object' ? data : {};
    var results = (Array.isArray(d.results) ? d.results : []).map(function (r) { return { template: text(r && r.templateId), label: text(r && r.label), status: text(r && r.status), written: num(r && r.written), failed: num(r && r.failed), batchId: text(r && r.batchId), message: text(r && r.message) }; });
    return { applied: d.applied === true, results: results, saved: results.reduce(function (n, r) { return n + r.written; }, 0) };
  }

  function csvCell(v) {
    var s = String(v == null ? '' : v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ' ');
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;   // a spreadsheet must never run a cell as a formula
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  /** Quick CSV of the problems shown on screen (the server's .xlsx report has more). Built in the browser; never uploaded or stored. */
  function errorReportCsv(summary) {
    var rows = [['File', 'Template', 'Type', 'Row', 'Key', 'Column', 'Message']];
    ((summary && summary.files) || []).forEach(function (f) {
      f.fileErrors.forEach(function (m) { rows.push([f.fileName, f.label, 'File error', '', '', '', m]); });
      f.rows.forEach(function (r) { r.errors.forEach(function (e) { rows.push([f.fileName, f.label, 'Error', r.row, r.key, e.column, e.message]); }); });
      f.warnings.forEach(function (m) { rows.push([f.fileName, f.label, 'Warning', '', '', '', m]); });
    });
    ((summary && summary.unreadable) || []).forEach(function (u) { rows.push([u.fileName, '', 'Unreadable file', '', '', '', u.error]); });
    return '﻿' + rows.map(function (r) { return r.map(csvCell).join(','); }).join('\r\n') + '\r\n';
  }

  /** GET /api/labs/company/summary -> counts per master file and the history (no personal data). */
  function summariseCompany(raw) {
    raw = raw && typeof raw === 'object' ? raw : {};
    var counts = {};
    Object.keys(raw.counts && typeof raw.counts === 'object' ? raw.counts : {}).forEach(function (k) { counts[k] = num(raw.counts[k]); });
    return {
      status: text(raw.status), stage: text(raw.stage), expectedDate: text(raw.expectedDate), contactLine: text(raw.contactLine),
      loginCode: text(raw.loginCode), entitlements: readEntitlements(raw.entitlements),
      // The server's own flag. Only a literal true counts; a missing field is treated as not over.
      overSeatLimit: raw.overSeatLimit === true, overBy: raw.overSeatLimit === true ? Math.max(0, num(raw.overBy)) : 0,
      counts: counts,
      history: (Array.isArray(raw.history) ? raw.history : []).slice(0, 50).map(function (h) { return { templateId: text(h && h.templateId), label: text(h && h.label), status: text(h && h.status), at: text(h && h.at), written: num(h && h.written), added: num(h && h.added), overwritten: num(h && h.overwritten), errorRows: num(h && h.errorRows) }; })
    };
  }

  /** { tier, plan, modules[], branchLimit, seatLimit, extraSeats, seatsUsed, seatsAllowed } or null. seatsAllowed null = no limit. */
  function readEntitlements(e) {
    if (!e || typeof e !== 'object') return null;
    var n = function (v) { return v == null || v === '' ? null : num(v); };
    return { tier: text(e.tier), plan: text(e.plan), modules: Array.isArray(e.modules) ? e.modules.map(text).filter(Boolean) : [], branchLimit: n(e.branchLimit), seatLimit: n(e.seatLimit), extraSeats: n(e.extraSeats), seatsUsed: num(e.seatsUsed), seatsAllowed: n(e.seatsAllowed) };
  }
  /** "3 of 5 seats used" for the setup panel; '' when nothing is known. */
  function seatsLine(e) {
    if (!e) return '';
    return e.seatsUsed + ' of ' + (e.seatsAllowed === null ? 'unlimited' : e.seatsAllowed) + ' seats used';
  }
  var MODULES = ['erp', 'hrm'];
  /**
   * Body of POST /api/labs/company/entitlements from a form-like object. Only fields that were filled are sent.
   * Returns { body, problems[] }. The server checks again and its own words are shown.
   */
  function entitlementsBody(f) {
    f = f || {}; var b = {}, p = [];
    function whole(key, label, min, max) {
      var raw = f[key]; if (raw == null || String(raw).trim() === '') return;
      var n = toInt(raw);
      if (n === null || n < min || n > max || String(n) !== String(raw).trim().replace(/\.0+$/, '')) p.push(label + ' is a whole number from ' + min + ' to ' + max + '.'); else b[key] = n;
    }
    if (text(f.tier)) { if (ids(SIZE_TIERS).indexOf(text(f.tier)) === -1) p.push('The tier is starter, small, growing or chain.'); else b.tier = text(f.tier); }
    whole('seatLimit', 'Seat limit', 1, 100000); whole('extraSeats', 'Extra seats', 0, 100000); whole('branchLimit', 'Branch limit', 0, 200);
    if (text(f.plan)) { if (ids(PLANS).indexOf(text(f.plan)) === -1) p.push('The plan is erp, hrm or both.'); else b.plan = text(f.plan); }
    if (f.modules != null && !(Array.isArray(f.modules) && !f.modules.length)) {
      var m = Array.isArray(f.modules) ? f.modules.map(text) : [];
      if (!m.length || m.some(function (x) { return MODULES.indexOf(x) === -1; })) p.push('Modules is a list of erp and/or hrm.'); else b.modules = m;
    }
    if (!p.length && !Object.keys(b).length) p.push('Fill in at least one of tier, seat limit, extra seats, branch limit, plan or modules.');
    if (!p.length && b.plan && b.modules) {
      var want = b.plan === 'both' ? ['erp', 'hrm'] : [b.plan], got = b.modules.slice().sort();
      if (want.join() !== got.join()) p.push('The plan and the modules do not match.');
    }
    return { body: b, problems: p };
  }
  /** The answer of the entitlements call, tidied (or null when it has no entitlements). */
  function entitlementsResult(res) {
    var d = res && res.data && typeof res.data === 'object' ? res.data : {};
    return { companyId: text(d.companyId), entitlements: readEntitlements(d.entitlements) };
  }

  /* ------------------------------ company form ------------------------------ */

  /** A whole number from text like "3" or " 12 "; anything else (blank, "many", "3 outlets") is null. */
  function toInt(v) { var t = String(v == null ? '' : v).trim(); return /^-?\d+(\.\d+)?$/.test(t) ? Math.round(Number(t)) : null; }
  function has(hay, words) { hay = String(hay || '').toLowerCase(); return words.some(function (w) { return hay.indexOf(w) !== -1; }); }

  /**
   * Starting values for the "Create ProEase+ company" form. Filled only where the intake answer clearly maps; otherwise left
   * blank for the owner to choose. Everything stays editable.
   */
  function prefillCompany(answers, quote, project) {
    answers = answers || {}; quote = quote || {}; project = project || {};
    var country = '', c = String(answers.q_country || '').toLowerCase();
    if (/malaysia|^my$/.test(c)) country = 'MY'; else if (/singapore|^sg$/.test(c)) country = 'SG';
    var ind = String(answers.q_pp_industry || '') + ' ' + String(answers.q_pp_setup || ''), preset = '';
    var rules = [['supermarket', ['supermarket', 'hypermarket']], ['hawker', ['hawker', 'kiosk', 'stall']], ['cafe', ['cafe', 'café', 'coffee']], ['restaurant', ['restaurant', 'f&b', 'dining']], ['grocery', ['grocery', 'provision', 'mini-mart', 'minimart', 'mini mart']], ['generalRetail', ['retail']], ['generalTrading', ['trading', 'wholesale']]];
    rules.some(function (r) { if (has(ind, r[1])) { preset = r[0]; return true; } return false; });
    var scope = String(answers.q_pp_scope || ''), plan = '';
    var erp = has(scope, ['erp', 'sales', 'stock', 'inventory', 'accounts', 'pos']), hrm = has(scope, ['hrm', 'payroll', 'staff', 'hr ']);
    if (erp && hrm) plan = 'both'; else if (erp) plan = 'erp'; else if (hrm) plan = 'hrm';
    var outlets = toInt(answers.q_outlets);
    return {
      businessName: text(answers.q_business_name || quote.Customer_Company || project.Project_Name),
      loginCode: '',
      seatLimit: '', extraSeats: '',
      registrationNumber: text(answers.q_reg_no),
      country: country,
      industryPreset: preset,
      industryAddOns: [],
      sizeTier: '',
      plan: plan,
      plannedBranches: outlets !== null && outlets >= 0 && outlets <= 200 ? String(outlets) : '',
      ownerName: text(answers.q_your_name || quote.Customer_Name),
      ownerEmail: text(answers.q_email || quote.Customer_Email)
    };
  }

  /** The body of POST /api/labs/company: exactly these fields. labsProjectCode must equal the PRJ code in the token. */
  function buildCompanyPayload(f, projectCode) {
    var addOns = (Array.isArray(f.industryAddOns) ? f.industryAddOns : []).map(text).filter(Boolean);
    var out = {
      businessName: text(f.businessName), registrationNumber: text(f.registrationNumber), country: text(f.country),
      industryPreset: text(f.industryPreset), industryAddOns: addOns, sizeTier: text(f.sizeTier), plan: text(f.plan),
      plannedBranches: toInt(f.plannedBranches),
      ownerName: text(f.ownerName), ownerEmail: text(f.ownerEmail).toLowerCase(), labsProjectCode: text(projectCode)
    };
    // Optional: left out when blank. ProEase+ makes a login code when none is sent, and gives one seat when no seat limit is sent.
    var code = text(f.loginCode).toUpperCase(); if (code) out.loginCode = code;
    var seats = toInt(f.seatLimit), extra = toInt(f.extraSeats);
    if (text(f.seatLimit) !== '') out.seatLimit = seats === null ? text(f.seatLimit) : seats;
    if (text(f.extraSeats) !== '') out.extraSeats = extra === null ? text(f.extraSeats) : extra;
    return out;
  }
  function ids(list_) { return list_.map(function (x) { return x.id; }); }
  /** Checks before sending, the same rules the server applies (it still has the last word and its text is shown). */
  function companyProblems(f) {
    var p = [], d = buildCompanyPayload(f, 'x');
    if (!d.businessName) p.push('Business name is required.');
    if (ids(COUNTRIES).indexOf(d.country) === -1) p.push('Choose the country (Malaysia or Singapore).');
    var reg = d.registrationNumber.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (reg.length < 4 || reg.length > 20) p.push(d.country === 'SG' ? 'Enter the UEN (4 to 20 letters and numbers).' : 'Enter the SSM registration number (4 to 20 letters and numbers).');
    if (ids(PRESETS).indexOf(d.industryPreset) === -1) p.push('Choose the industry.');
    if (d.industryAddOns.length > MAX_ADDONS) p.push('Choose at most ' + MAX_ADDONS + ' extra industries.');
    else if (d.industryAddOns.some(function (a) { return ids(PRESETS).indexOf(a) === -1 || a === d.industryPreset; })) p.push('An extra industry is not valid (it cannot repeat the main one).');
    if (ids(SIZE_TIERS).indexOf(d.sizeTier) === -1) p.push('Choose the business size.');
    if (ids(PLANS).indexOf(d.plan) === -1) p.push('Choose the plan.');
    if (d.plannedBranches === null || d.plannedBranches < 0 || d.plannedBranches > 200) p.push('Planned branches is a whole number from 0 to 200.');
    if (loginCodeProblem(d.loginCode)) p.push(loginCodeProblem(d.loginCode));
    if (!d.ownerName) p.push('Owner name is required.');
    if (d.ownerEmail && !/^[^\s@\/]+@[^\s@\/]+\.[^\s@\/]+$/.test(d.ownerEmail)) p.push('The owner email is not valid (it is optional and only a contact detail).');
    if (d.seatLimit !== undefined && (typeof d.seatLimit !== 'number' || d.seatLimit < 1 || d.seatLimit > 100000)) p.push('Seats included is a whole number of at least 1 (the owner uses one).');
    if (d.extraSeats !== undefined && (typeof d.extraSeats !== 'number' || d.extraSeats < 0 || d.extraSeats > 100000)) p.push('Extra seats is a whole number from 0.');
    return p;
  }
  var LEGAL = /\b(sdn\.?|bhd\.?|berhad|pte\.?|ltd\.?|limited|enterprise|enterprises|trading|plt|llp|co\.?|company|and|dan)\b/gi;
  /**
   * A login code to start from, taken from the business name: capital letters and numbers only, 4 to 10 characters.
   * "Kedai Aisyah Sdn Bhd" gives KEDAIAISYA. It is only a suggestion; the owner edits or clears it (ProEase+ makes one when it is blank), and ProEase+ decides whether it is free.
   */
  function suggestLoginCode(name) {
    var base = String(name || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(LEGAL, ' ').replace(/[^A-Za-z0-9 ]+/g, ' ').trim().toUpperCase();
    var words = base.split(/\s+/).filter(Boolean), code = words.join('');
    code = code.slice(0, 10);
    return code.length >= 4 ? code : '';
  }
  /** '' when fine. Optional (blank: ProEase+ makes one). Otherwise 4 to 10 letters and numbers. Whether it is taken is for ProEase+ to say (409). */
  function loginCodeProblem(code) {
    var c = String(code == null ? '' : code).trim();
    if (!c) return '';
    if (!/^[A-Za-z0-9]{4,10}$/.test(c)) return 'The company login code is 4 to 10 letters and numbers, with no spaces or symbols (or leave it empty and ProEase+ makes one).';
    return '';
  }
  /** Accepts only a secure link. Anything else is dropped rather than shown as something to click. */
  function safeLink(v) {
    var s = text(v);
    try { var u = new URL(s); return u.protocol === 'https:' && !u.username && !u.password ? u.href : ''; } catch (e) { return ''; }
  }
  /** The one-time owner details from a create or restore answer. Held in memory by the page; never stored. */
  function ownerAccess(data) {
    var d = data && typeof data === 'object' ? data : {}, a = d.ownerActivation && typeof d.ownerActivation === 'object' ? d.ownerActivation : {};
    return { link: safeLink(a.url), activationCode: text(a.code), expiresAt: text(a.expiresAt), loginCode: text(d.loginCode), username: text(d.ownerUsername) };
  }

  /** 201 (created, with the one-time owner details) or 200 (already existed: a note and NO owner details) are both success; the company ID is the same. */
  function companyResult(res) {
    var d = res && res.data && typeof res.data === 'object' ? res.data : {};
    var id = text(d.companyId);
    return { access: ownerAccess(d), companyId: id, created: d.created === true || res.status === 201, repeat: res.status === 200 && d.created !== true, status: text(d.status), ownerStaffId: text(d.ownerStaffId), note: text(d.note).slice(0, 300) };
  }

  /* ------------------------------ talking to ProEase+ ------------------------------ */

  function ApiError(message, info) { var e = new Error(message); e.name = 'ApiError'; Object.keys(info || {}).forEach(function (k) { e[k] = info[k]; }); return e; }
  /** Address of one template file (?id=), for when the list did not carry the file itself. */
  function templateUrl(base, id) { return joinUrl(base, API.templates) + '?id=' + encodeURIComponent(id); }
  function safeFilename(name, fallback) {
    var n = String(name || '').replace(/[\\\/:*?"<>|\u0000-\u001F]/g, '_').replace(/^\.+/, '').trim().slice(0, 100);
    return n || fallback;
  }
  function joinUrl(base, path) { return String(base || '').replace(/\/+$/, '') + (String(path).charAt(0) === '/' ? '' : '/') + path; }
  function setT(f, ms) { return root.setTimeout(f, ms); }
  function clearT(id) { return root.clearTimeout(id); }
  function sleep(ms, o) { return new Promise(function (resolve) { (o.setTimeout || setT)(resolve, ms); }); }

  /**
   * Wakes a sleeping free-plan server. A no-cors GET to the address needs no token and no CORS permission; the server holds
   * the request until it is up. Calls onStatus('waking') if that takes more than a few seconds and onStatus('awake') after.
   * Fails with ApiError(network) if nothing answers within about 100 seconds, so the console can offer Retry.
   */
  function wake(base, o) {
    o = o || {};
    var now = o.now || Date.now, f = o.fetch || function (u, i) { return root.fetch(u, i); }, st = o.setTimeout || setT, ct = o.clearTimeout || clearT;
    if (awakeAt[base] && now() - awakeAt[base] < AWAKE_MS) return Promise.resolve({ waited: false });
    var started = now(), noticed = false, ctl = typeof AbortController === 'function' ? new AbortController() : null, giveUp;
    var notice = st(function () { noticed = true; if (o.onStatus) o.onStatus('waking'); }, o.noticeMs == null ? WAKE_NOTICE_MS : o.noticeMs);
    var timedOut = new Promise(function (_, reject) {
      giveUp = st(function () { if (ctl) ctl.abort(); reject(new Error('timeout')); }, o.giveUpMs == null ? WAKE_GIVE_UP_MS : o.giveUpMs);
    });
    return Promise.race([f(joinUrl(base, '/'), { method: 'GET', mode: 'no-cors', cache: 'no-store', signal: ctl && ctl.signal }), timedOut]).then(function () {
      ct(notice); ct(giveUp); awakeAt[base] = now();
      if (noticed && o.onStatus) o.onStatus('awake');
      return { waited: noticed, ms: now() - started };
    }, function () {
      ct(notice); ct(giveUp);
      throw ApiError('The ProEase+ server did not answer. It may still be starting; try again in a minute.', { network: true, waking: true });
    });
  }
  function forgetAwake(base) { if (base) delete awakeAt[base]; else awakeAt = {}; }

  /** The server's own words are shown for 400, 403 (not a token problem), 409 and 422. Token and network problems get help text. */
  function friendly(status, data) {
    var m = data && (data.error || data.message);
    m = typeof m === 'string' ? m : '';
    var code = data && typeof data.code === 'string' ? data.code : '';
    if (status === 401) return 'ProEase+ did not accept the signed token' + (code ? ' (' + code + ')' : '') + '. ' + (code === 'reused' ? 'A token works once; press Retry to get a new one.' : code === 'expired' || code === 'not_yet_valid' ? 'Check the clocks: the token lasts 10 minutes.' : 'Check that LABS_SIGNING_SECRET is the same in the sheet and on the ProEase+ server (menu: ProEase+ setup: check signing secret).');
    if (status === 503) return m || 'ProEase+ has no Labs signing secret set yet (LABS_SIGNING_SECRET on the server).';
    if (status === 404) return m || 'ProEase+ does not have this route yet. Check the server address and that the Labs API is deployed.';
    if (status === 413) return m || 'ProEase+ refused the files because they are too large (5 MB each, 10 files).';
    if (status === 429) return 'ProEase+ is limiting requests. Wait a minute and try again.';
    if (status >= 500) return 'ProEase+ had a problem' + (m ? ' (' + m + ')' : ' (HTTP ' + status + ')') + '. Try again shortly.';
    return m || 'ProEase+ refused the request (HTTP ' + status + ').';
  }

  /**
   * One authenticated call. spec = { base, path, method, token, json | form, onStatus, fetch, retries5xx, timeoutMs }.
   * Wakes the server first. Only calls that are safe to repeat (GET and preview) set retries5xx; create/apply/status never
   * retry by themselves, the owner presses Retry (the token is minted again each time).
   * Resolves { status, data }; rejects with an ApiError that has .status, .data, .network.
   */
  function request(spec) {
    var f = spec.fetch || function (u, i) { return root.fetch(u, i); }, retries = spec.retries5xx || 0;
    function once() {
      var headers = { Authorization: 'Bearer ' + spec.token, Accept: 'application/json' };
      var init = { method: spec.method || 'GET', headers: headers, cache: 'no-store' };
      if (spec.json !== undefined) { headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(spec.json); }
      else if (spec.form) init.body = spec.form;
      var ctl = typeof AbortController === 'function' ? new AbortController() : null;
      var timer = null;
      if (ctl) { init.signal = ctl.signal; timer = (spec.setTimeout || setT)(function () { ctl.abort(); }, spec.timeoutMs || 120000); }
      return f(spec.url || joinUrl(spec.base, spec.path), init).then(function (res) {
        if (timer) (spec.clearTimeout || clearT)(timer);
        var type = res.headers && res.headers.get ? String(res.headers.get('content-type') || '') : '';
        var read = spec.blob && res.ok ? res.blob() : /json/i.test(type) ? res.json() : res.text().then(function (t) { try { return JSON.parse(t); } catch (e) { return { message: '' }; } });
        return read.catch(function () { return {}; }).then(function (data) {
          if (res.ok) return { status: res.status, data: data };
          throw ApiError(friendly(res.status, data), { status: res.status, data: data });
        });
      }, function (err) {
        if (timer) (spec.clearTimeout || clearT)(timer);
        throw ApiError('Could not reach ProEase+. Check your connection, the server address, and that the server allows requests from this site (CORS).', { network: true, cause: err });
      });
    }
    function attempt(n) {
      return once().catch(function (err) {
        if (n < retries && (err.status === 502 || err.status === 503 || err.status === 504)) {
          if (spec.onStatus) spec.onStatus('waking');
          return (spec.sleep ? spec.sleep(spec.retryDelayMs == null ? 5000 : spec.retryDelayMs) : sleep(spec.retryDelayMs == null ? 5000 : spec.retryDelayMs, spec)).then(function () { return attempt(n + 1); });
        }
        throw err;
      });
    }
    return wake(spec.base, { fetch: f, onStatus: spec.onStatus, now: spec.now, setTimeout: spec.setTimeout, clearTimeout: spec.clearTimeout, noticeMs: spec.noticeMs, giveUpMs: spec.giveUpMs }).then(function () { return attempt(0); });
  }

  /** Body of POST /api/labs/company/export: one template, or everything. */
  function exportBody(templateId) { return templateId ? { templateId: String(templateId) } : { all: true }; }
  /** The export answer -> { fileName, blob } or throws. Accepts { fileName|filename, base64|fileBase64, contentType }. The file is returned, never kept. */
  function exportFile(raw, fallbackName) {
    raw = raw && typeof raw === 'object' ? raw : {};
    var b64 = text(raw.base64 || raw.fileBase64 || raw.data);
    if (!b64) throw ApiError('ProEase+ did not send a file. Nothing was downloaded.', {});
    var blob = base64ToBlob(b64, text(raw.contentType) || undefined);
    if (!blob.size) throw ApiError('ProEase+ sent an empty file. Nothing was downloaded.', {});
    return { fileName: safeFilename(text(raw.fileName || raw.filename), fallbackName), blob: blob };
  }
  var Core = {
    exportBody: exportBody, exportFile: exportFile,
    API: API, STAGES: STAGES, FILE_STATUSES: FILE_STATUSES, PRESETS: PRESETS, SIZE_TIERS: SIZE_TIERS, PLANS: PLANS, COUNTRIES: COUNTRIES, MAX_ADDONS: MAX_ADDONS,
    stageProblem: stageProblem, readyProblems: readyProblems, applyGate: applyGate, applyBody: applyBody, applyFailure: applyFailure, applyResults: applyResults,
    normaliseTemplates: normaliseTemplates, base64ToBlob: base64ToBlob, summarisePreview: summarisePreview, previewRecord: previewRecord, errorReportCsv: errorReportCsv, summariseCompany: summariseCompany,
    prefillCompany: prefillCompany, buildCompanyPayload: buildCompanyPayload, suggestLoginCode: suggestLoginCode, loginCodeProblem: loginCodeProblem, ownerAccess: ownerAccess, entitlementsBody: entitlementsBody, entitlementsResult: entitlementsResult, readEntitlements: readEntitlements, seatsLine: seatsLine, safeLink: safeLink, companyProblems: companyProblems, companyResult: companyResult,
    wake: wake, forgetAwake: forgetAwake, request: request, joinUrl: joinUrl, ymdKL: ymdKL, templateUrl: templateUrl, safeFilename: safeFilename, addMonths: addMonths
  };
  if (typeof module === 'object' && module.exports) module.exports = Core; else root.SetupCore = Core;
})(typeof window !== 'undefined' ? window : globalThis);

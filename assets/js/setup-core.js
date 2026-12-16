/* ProEase Labs - customer setup, the browser logic that does not touch the page.
   Pure functions plus one small HTTP helper that takes fetch as a parameter, so tools/test_setup_client.js can run it in Node.
   admin.html loads this before setup.js.

   WHAT TALKS TO WHAT
   The admin console asks the sheet script (Apps Script) for a short-lived signed token, then calls ProEase+ DIRECTLY
   from the browser with  Authorization: Bearer <token>.  Master files, previews and company details go browser -> ProEase+
   only. Nothing in this file sends them to the sheet script, and nothing stores them anywhere.

   PROEASE+ ROUTES (relative to the server address; the shapes below are what the console expects):
     GET  /api/labs/templates               scope templates.read   -> [{ key, name, filename?, url?, description? }]  (or { templates: [...] })
     POST /api/labs/company                 scope company.create   -> { companyId }   body: see buildCompanyPayload
     POST /api/labs/company/status          scope company.status   body { companyId, status: "ready" | "setup" }
     POST /api/labs/import/preview          scope import.preview   multipart: companyId, template, file  -> counts + errors + warnings
     POST /api/labs/import/apply            scope import.apply     multipart: companyId, template, file, confirmWarnings, confirmOverwrite
   Everything is read defensively (see summarisePreview), so small naming differences do not break the console. */
(function (root) {
  'use strict';

  var API = {
    company: '/api/labs/company',
    status: '/api/labs/company/status',
    templates: '/api/labs/templates',
    preview: '/api/labs/import/preview',
    apply: '/api/labs/import/apply'
  };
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

  function stageProblem(project, to) {
    var to_ = STAGES.indexOf(to);
    if (to_ === -1) return 'Unknown stage.';
    if (!project || !project.Project_Code) return 'Approve the project for setup first.';
    if (project.Setup_Stage === to) return 'The project is already in ' + to + '.';
    var ready = project.Setup_Status === 'Ready';
    if (to_ >= STAGES.indexOf('Data import') && !project.ProEasePlus_Company_ID) return 'Create the ProEase+ company before moving to ' + to + '.';
    if (to_ >= STAGES.indexOf('Go-live') && !ready) return 'Use "Ready for customer" to reach ' + to + '. It checks payment, imports and the owner invite.';
    if (to_ < STAGES.indexOf('Go-live') && ready) return 'This company is marked ready. Set it back to Setup before moving to ' + to + '.';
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

  /** summary comes from summarisePreview. conf = { warnings: bool, overwrite: bool }. */
  function applyGate(summary, conf) {
    conf = conf || {};
    var out = { canApply: false, reasons: [], needsWarningConfirm: false, needsOverwriteConfirm: false };
    if (!summary) { out.reasons.push('Preview the file first.'); return out; }
    if (summary.counts.errors > 0) out.reasons.push('Fix the ' + summary.counts.errors + ' error(s) in the file and preview it again.');
    if (summary.counts.warnings > 0) { out.needsWarningConfirm = true; if (conf.warnings !== true) out.reasons.push('Confirm that you have read the ' + summary.counts.warnings + ' warning(s).'); }
    if (summary.counts.overwrite > 0) { out.needsOverwriteConfirm = true; if (conf.overwrite !== true) out.reasons.push('Confirm that ' + summary.counts.overwrite + ' existing row(s) will be overwritten.'); }
    out.canApply = out.reasons.length === 0;
    return out;
  }

  /* ------------------------------ templates and preview results ------------------------------ */

  function normaliseTemplates(raw) {
    var list = Array.isArray(raw) ? raw : (raw && (raw.templates || raw.data || raw.items || raw.files)) || [];
    if (!Array.isArray(list)) return [];
    var seen = {}, out = [];
    list.forEach(function (it) {
      if (typeof it === 'string') it = { key: it };
      if (!it || typeof it !== 'object') return;
      var key = text(it.key || it.id || it.slug || it.code || it.name || it.filename);
      if (!key || seen[key] || !/^[A-Za-z0-9][A-Za-z0-9 _.:\-]{0,79}$/.test(key)) return;
      seen[key] = true;
      out.push({
        key: key,
        name: text(it.name || it.title || it.label || key).slice(0, 120),
        description: text(it.description || it.help || '').slice(0, 300),
        filename: text(it.filename || it.fileName || '').replace(/[\\\/]/g, '_').slice(0, 120),
        url: text(it.url || it.downloadUrl || it.href || '')
      });
    });
    return out;
  }

  function pick(sources, names) {
    for (var i = 0; i < sources.length; i++) {
      if (!sources[i] || typeof sources[i] !== 'object') continue;
      for (var j = 0; j < names.length; j++) if (sources[i][names[j]] != null) return sources[i][names[j]];
    }
    return undefined;
  }
  function issueList(v) {
    if (Array.isArray(v)) return v.map(function (e) {
      if (typeof e === 'string') return { row: '', column: '', message: e };
      e = e || {};
      return { row: text(pick([e], ['row', 'rowNumber', 'line', 'index'])), column: text(pick([e], ['column', 'field', 'col', 'header'])), message: text(pick([e], ['message', 'error', 'reason', 'detail', 'msg', 'code'])) };
    });
    return [];
  }

  /** Turns whatever the preview route answered into { counts, errors[], warnings[], raw: counts only }. */
  function summarisePreview(raw) {
    raw = raw && typeof raw === 'object' ? raw : {};
    var src = [raw, raw.summary, raw.counts, raw.totals, raw.result, raw.data];
    var errs = pick(src, ['errors', 'errorList', 'rowErrors']), warns = pick(src, ['warnings', 'warningList', 'rowWarnings']);
    var errors = issueList(errs), warnings = issueList(warns);
    var counts = {
      add: num(pick(src, ['rowsToAdd', 'toAdd', 'add', 'added', 'adds', 'create', 'creates', 'toCreate', 'inserts', 'new', 'newRows'])),
      overwrite: num(pick(src, ['rowsToOverwrite', 'toOverwrite', 'overwrite', 'overwrites', 'update', 'updates', 'toUpdate', 'updated'])),
      errors: Array.isArray(errs) ? errs.length : num(errs !== undefined ? errs : pick(src, ['errorCount', 'errorsCount'])),
      warnings: Array.isArray(warns) ? warns.length : num(warns !== undefined ? warns : pick(src, ['warningCount', 'warningsCount']))
    };
    return { counts: counts, errors: errors, warnings: warnings };
  }

  function csvCell(v) {
    var s = String(v == null ? '' : v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ' ');
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;   // a spreadsheet must never run a cell as a formula
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  /** Error report for the customer to fix their file. Built in the browser from the preview; never uploaded or stored. */
  function errorReportCsv(summary, templateName) {
    var rows = [['Type', 'Row', 'Column', 'Message']];
    ((summary && summary.errors) || []).forEach(function (e) { rows.push(['Error', e.row, e.column, e.message]); });
    ((summary && summary.warnings) || []).forEach(function (w) { rows.push(['Warning', w.row, w.column, w.message]); });
    return '﻿' + (templateName ? csvCell('Template: ' + templateName) + '\r\n' : '') + rows.map(function (r) { return r.map(csvCell).join(','); }).join('\r\n') + '\r\n';
  }

  /* ------------------------------ company form ------------------------------ */

  function list(v) { return Array.isArray(v) ? v.map(text).filter(Boolean) : text(v).split(/\s*[|,]\s*/).filter(Boolean); }
  /** Starting values for the "Create ProEase+ company" form: intake answers first, the quotation for gaps. All editable. */
  function prefillCompany(answers, quote, project) {
    answers = answers || {}; quote = quote || {}; project = project || {};
    var items = [];
    try { items = JSON.parse(quote.Line_Items_JSON || '[]'); } catch (e) { items = []; }
    return {
      name: text(answers.q_business_name || quote.Customer_Company || project.Project_Name),
      registrationNo: text(answers.q_reg_no),
      country: text(answers.q_country) || 'Malaysia',
      address: text(answers.q_address),
      industry: text(answers.q_pp_industry),
      scope: text(answers.q_pp_scope),
      businessSetup: text(answers.q_pp_setup),
      modules: list(answers.q_pp_modules),
      staffCount: text(answers.q_staff),
      outlets: text(answers.q_outlets),
      staffIdFormat: text(answers.q_pp_staff_id),
      currency: text(quote.Currency) || 'MYR',
      ownerName: text(answers.q_your_name || quote.Customer_Name),
      ownerEmail: text(answers.q_email || quote.Customer_Email),
      ownerPhone: text(answers.q_phone || quote.Customer_Phone),
      plan: (Array.isArray(items) ? items : []).map(function (l) { return text(l && (l.description || l.name || l.item)); }).filter(Boolean).slice(0, 12).join(' | '),
      quoteNo: text(quote.Quote_ID),
      quoteTotal: text(quote.Total)
    };
  }
  /** The body sent to POST /api/labs/company. externalRef (the project code) lets the server treat a retry as the same company. */
  function buildCompanyPayload(f, projectCode) {
    return {
      externalRef: text(projectCode),
      name: text(f.name), registrationNo: text(f.registrationNo), country: text(f.country), address: text(f.address),
      industry: text(f.industry), scope: text(f.scope), businessSetup: text(f.businessSetup), modules: list(f.modules),
      staffCount: text(f.staffCount), outlets: text(f.outlets), staffIdFormat: text(f.staffIdFormat), currency: text(f.currency) || 'MYR',
      plan: text(f.plan), quotation: { id: text(f.quoteNo), total: text(f.quoteTotal) },
      owner: { name: text(f.ownerName), email: text(f.ownerEmail), phone: text(f.ownerPhone) }
    };
  }
  function companyProblems(f) {
    var p = [];
    if (!text(f.name)) p.push('Business name is required.');
    if (!text(f.ownerName)) p.push('Owner name is required.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text(f.ownerEmail))) p.push('A valid owner email is required (the invitation goes there).');
    return p;
  }
  /** Finds the returned company id whatever the wrapper is. */
  function companyIdFrom(data) {
    var d = data && typeof data === 'object' ? data : {};
    var v = pick([d, d.company, d.data, d.result], ['companyId', 'company_id', 'id', '_id']);
    return v == null ? '' : String(v).trim();
  }

  /* ------------------------------ talking to ProEase+ ------------------------------ */

  function ApiError(message, info) { var e = new Error(message); e.name = 'ApiError'; Object.keys(info || {}).forEach(function (k) { e[k] = info[k]; }); return e; }
  /** Where to download one template. The token is only ever sent to the ProEase+ address itself, never to another site. */
  function templateUrl(base, tpl) {
    var root_ = new URL(String(base).replace(/\/+$/, '') + '/'), u;
    try { u = new URL(tpl.url || joinUrl(base, API.templates + '/' + encodeURIComponent(tpl.key)), root_); } catch (e) { throw new Error('That template link is not valid.'); }
    if (u.origin !== root_.origin) throw new Error('That template is hosted on another site, so the signed token will not be sent there. Ask for a link on the ProEase+ server.');
    return u.href;
  }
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

  function friendly(status, data) {
    var m = data && (data.message || data.error);
    m = typeof m === 'string' ? m : '';
    if (status === 401 || status === 403) return 'ProEase+ did not accept the signed token' + (m ? ' (' + m + ')' : '') + '. Check that LABS_SIGNING_SECRET is the same in the sheet and on the ProEase+ server (menu: ProEase+ setup: check signing secret).';
    if (status === 404) return 'ProEase+ does not have this route yet' + (m ? ' (' + m + ')' : '') + '. Check the server address and that the Labs API is deployed.';
    if (status === 409) return m || 'ProEase+ says this already exists.';
    if (status === 413) return 'ProEase+ refused the file because it is too large.';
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

  var Core = {
    API: API, STAGES: STAGES, FILE_STATUSES: FILE_STATUSES,
    stageProblem: stageProblem, readyProblems: readyProblems, applyGate: applyGate,
    normaliseTemplates: normaliseTemplates, summarisePreview: summarisePreview, errorReportCsv: errorReportCsv,
    prefillCompany: prefillCompany, buildCompanyPayload: buildCompanyPayload, companyProblems: companyProblems, companyIdFrom: companyIdFrom,
    wake: wake, forgetAwake: forgetAwake, request: request, joinUrl: joinUrl, ymdKL: ymdKL, templateUrl: templateUrl, safeFilename: safeFilename, addMonths: addMonths
  };
  if (typeof module === 'object' && module.exports) module.exports = Core; else root.SetupCore = Core;
})(typeof window !== 'undefined' ? window : globalThis);

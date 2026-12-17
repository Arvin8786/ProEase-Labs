/* ProEase Labs admin - "Customer setup" tab (owner only).
   The sheet script keeps the project code, stage, checklist, timeline and import log (counts, dates, outcomes).
   It also hands out a short-lived signed token for one project and one scope. This page then calls ProEase+ directly:
   create company, list templates, preview and apply a master file, mark ready. Files, rows, error text and company
   details stay in this page's memory and go to ProEase+ only. They are never sent to the sheet script. */
(function () {
  'use strict';
  var Core = window.SetupCore, Conn = window.LabsConnectors, A = null;
  // The product name shown in wording. 'ProEase+' unless the selected project belongs to another product (see T below).
  var NAME = 'ProEase+';
  var selected = '', busy = false, templates = {}, templateErrors = {}, previews = {}, picked = {}, summaries = {}, summaryAsked = {}, oneTime = {};   // oneTime: link + code shown once, in memory only
  var MAX_FILE = 5 * 1024 * 1024, MAX_FILES = 10;   // the limits ProEase+ applies

  /* ------------------------------ small helpers ------------------------------ */
  function el(id) { return document.getElementById(id); }
  /** Wording written for ProEase+ names the selected project's product instead. Text only: never ids, routes or property names. */
  function T(v) { return NAME === 'ProEase+' ? v : String(v).replace(/PROEASE\+/g, NAME.toUpperCase()).replace(/ProEase\+/g, NAME); }
  function reg() { return S().registry || null; }
  function panelsOf(p) { return Conn.panels(reg(), p); }
  function stageRows(p) { return Conn.stagesOf(reg(), p); }
  function stageNames(p) { var r = stageRows(p); return r ? r.map(function (x) { return x.name; }) : Core.STAGES; }
  function pname(p) { return Conn.productOf(reg(), p).name; }
  /** h('div', { class: 'x', onclick: fn, disabled: true }, ['text', node]) - text is always set as text, never as HTML. */
  function h(tag, attrs, kids) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v === false || v == null) return;
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = T(v);
      else if (k.indexOf('on') === 0) n.addEventListener(k.slice(2), v);
      else if (k === 'value') n.value = v;
      else if (k === 'checked' || k === 'disabled' || k === 'hidden' || k === 'selected') { if (v) n[k] = true; }
      else n.setAttribute(k, v === true ? '' : v);
    });
    [].concat(kids == null ? [] : kids).forEach(function (c) { if (c == null || c === false) return; n.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(T(String(c))) : c); });
    return n;
  }
  function S() { return A.state; }
  function projects() { return (S().projects || []).filter(function (p) { return p.Project_Code; }).sort(function (a, b) { return String(b.Project_Code).localeCompare(String(a.Project_Code)); }); }
  function project() { return (S().projects || []).filter(function (p) { return p.Project_ID === selected && p.Project_Code; })[0] || null; }
  function quoteOf(p) { return (S().quotations || []).filter(function (q) { return q.Quote_ID === p.Quote_ID; })[0] || null; }
  function intakeOf(p) { return (S().intakeRequests || []).filter(function (r) { return r.Intake_ID === p.Intake_ID; })[0] || null; }
  function json(text, fallback) { try { var v = JSON.parse(text || ''); return v && typeof v === 'object' ? v : fallback; } catch (e) { return fallback; } }
  function checklist(p) { var l = json(p.Setup_Checklist_JSON, []); return Array.isArray(l) ? l : []; }
  function timeline(p) { var l = json(p.Setup_Timeline_JSON, []); return Array.isArray(l) ? l : []; }
  function day(ymd) { var s = String(ymd || '').replace(/^'/, ''); if (!/^\d{4}-\d{2}-\d{2}/.test(s)) return s; return new Date(s.slice(0, 10) + 'T12:00:00+08:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kuala_Lumpur' }); }
  function when(v) { var d = new Date(v); return isNaN(d.getTime()) ? String(v || '') : d.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kuala_Lumpur' }); }
  function size(n) { return n < 1024 * 1024 ? Math.max(1, Math.round(n / 1024)) + ' KB' : (n / 1048576).toFixed(1) + ' MB'; }
  function key(p, tpl) { return p.Project_ID + '|' + tpl; }
  function saveBlob(blob, name) {
    var url = URL.createObjectURL(blob), a = h('a', { href: url, download: name });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }

  /* ------------------------------ status line, busy state, Retry ------------------------------ */
  function status(text, kind, retry) {
    var box = el('setup-status');
    box.textContent = '';
    if (!text) { box.hidden = true; return; }
    box.hidden = false; box.className = 'setup-status ' + (kind || '');
    box.appendChild(h('span', { text: text }));
    if (retry) box.appendChild(h('button', { type: 'button', class: 'button small ghost', text: 'Retry', onclick: retry }));
    if (kind === 'error') box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  function setBusy(on) {
    busy = on;
    el('setup-panel').classList.toggle('setup-busy', on);
    el('setup-panel').querySelectorAll('button, input, select, textarea').forEach(function (n) {
      if (on) { n.dataset.wasDisabled = n.disabled ? '1' : ''; n.disabled = true; }
      else if (n.dataset.wasDisabled !== undefined) { n.disabled = n.dataset.wasDisabled === '1'; delete n.dataset.wasDisabled; }
    });
  }
  var WAKING = 'Waking the ProEase+ server. On the free plan this can take about a minute. Please keep this page open.';
  /**
   * Runs one action. fn(onStatus) returns a promise. While it runs, buttons are locked and a wake-up message shows if the
   * server is asleep. On failure the message stays with a Retry button that runs the action again (a fresh token each time),
   * unless the error says repeating it is not safe (err.noRetry).
   */
  function run(label, fn, done) {
    if (busy) return Promise.resolve();
    setBusy(true); status(label + '…', 'busy');
    return Promise.resolve().then(function () { return fn(function (s) { status(s === 'waking' ? WAKING : label + '…', 'busy'); }); }).then(function (result) {
      setBusy(false); status('', '');
      if (done) done(result);
      return result;
    }, function (err) {
      setBusy(false);
      status(String(err && err.message || err), 'error', err && err.noRetry ? null : function () { run(label, fn, done); });
    });
  }
  function sheet(action, data) { return A.post(action, Object.assign({}, data || {})); }
  /** Asks the sheet script for a token, then calls ProEase+ with it. spec may be a function of the token reply. */
  function plus(p, scope, mint, spec, onStatus) {
    return sheet('adminSetupToken', Object.assign({ projectId: p.Project_ID, scope: scope }, mint || {})).then(function (t) {
      var s = typeof spec === 'function' ? spec(t) : spec;
      return Core.request(Object.assign({ base: t.baseUrl, token: t.token, onStatus: onStatus }, s));
    });
  }
  function reload() { A.reload(); }

  /* ------------------------------ project list ------------------------------ */
  function renderList() {
    var box = el('setup-list'); box.textContent = '';
    var list = projects();
    if (!list.length) { box.appendChild(h('div', { class: 'empty', text: 'No setup projects yet. Approve a paid quotation to start one.' })); return; }
    list.forEach(function (p) {
      box.appendChild(h('button', { type: 'button', class: 'customer-item' + (p.Project_ID === selected ? ' selected' : ''), onclick: function () { open(p.Project_ID); } }, [
        h('strong', { text: p.Project_Name || p.Project_Code }),
        h('span', { text: p.Project_Code + ' · ' + (p.Setup_Stage || 'Approved') }),
        h('span', { text: (p.Setup_Status || 'Approved') + (p.Target_Date ? ' · target ' + day(p.Target_Date) : '') })
      ]));
    });
  }

  /* ------------------------------ approve for setup ------------------------------ */
  function opt(value, label, extra) { return h('option', Object.assign({ value: value, text: label }, extra || {})); }
  function openApprove(preProjectId) {
    var form = el('setup-approve-form'), taken = {};
    projects().forEach(function (p) { taken[p.Quote_ID] = true; });
    var paid = (S().quotations || []).filter(function (q) { return q.Payment_Status === 'Paid' && !taken[q.Quote_ID]; });
    var qs = el('setup-quote'); qs.textContent = '';
    if (!paid.length) qs.appendChild(opt('', 'No paid quotation is waiting for setup'));
    paid.forEach(function (q) { qs.appendChild(opt(q.Quote_ID, q.Quote_ID + ' · ' + (q.Customer_Company || q.Customer_Name || '') + (q.Total ? ' · ' + q.Total : ''))); });
    var ps = el('setup-project'); ps.textContent = ''; ps.appendChild(opt('', 'Create a new project from the quotation'));
    (S().projects || []).filter(function (p) { return !p.Project_Code && !p.Product_Slug; }).forEach(function (p) { ps.appendChild(opt(p.Project_ID, p.Project_Name)); });
    var pr = el('setup-product'); pr.textContent = ''; delete pr.dataset.touched; pr.appendChild(opt('', 'ProEase+ (original behaviour)'));
    ((reg() && reg().products) || []).filter(function (x) { return x.status !== 'retired'; }).forEach(function (x) { pr.appendChild(opt(x.slug, x.name + ' · ' + String(x.type).replace('_', ' '))); });
    if (preProjectId) ps.value = preProjectId;
    el('setup-start').value = Core.ymdKL(new Date()); el('setup-months').value = 3;
    syncApprove(); form.hidden = false; form.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  function syncApprove() {
    var q = (S().quotations || []).filter(function (x) { return x.Quote_ID === el('setup-quote').value; })[0];
    var intake = el('setup-intake'); intake.textContent = ''; intake.appendChild(opt('', 'None'));
    var match = '';
    (S().intakeRequests || []).filter(function (r) { return r.Link_Status === 'Submitted'; }).forEach(function (r) {
      intake.appendChild(opt(r.Intake_ID, r.Intake_ID + ' · ' + (r.Customer_Name || '')));
      if (q && !match && ((q.Request_Reference && r.Enquiry_Ref === q.Request_Reference) || (q.Customer_ID && r.Customer_ID === q.Customer_ID))) match = r.Intake_ID;
    });
    intake.value = match;
    var existing = (S().projects || []).filter(function (p) { return p.Project_ID === el('setup-project').value; })[0];
    el('setup-name').value = existing ? existing.Project_Name : (q ? (q.Customer_Company || q.Customer_Name || '') : '');
    // Pre-select the product the quotation already names (or its enquiry chose), so approving needs no extra step.
    var guess = q && q.Product_Slug ? q.Product_Slug : '';
    if (!guess && q && q.Request_Reference) { var en = (S().requests || []).filter(function (r) { return r.Reference === q.Request_Reference; })[0]; var sl = en && String(en.Selected_Product || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''); if (sl && ((reg() && reg().products) || []).some(function (x) { return x.slug === sl; })) guess = sl; }
    if (!el('setup-product').dataset.touched) el('setup-product').value = guess;
    syncTarget();
  }
  function syncTarget() {
    var m = Number(el('setup-months').value), start = el('setup-start').value;
    if (m >= 0.5 && m <= 36 && /^\d{4}-\d{2}-\d{2}$/.test(start)) el('setup-target').value = Core.addMonths(start, m);
  }
  function submitApprove(ev) {
    ev.preventDefault();
    if (!el('setup-quote').value) { status('Choose a paid quotation first.', 'error'); return; }
    run('Approving for setup', function () {
      return sheet('adminSetupApprove', { quoteId: el('setup-quote').value, projectId: el('setup-project').value, projectName: el('setup-name').value, intakeId: el('setup-intake').value, months: el('setup-months').value, startDate: el('setup-start').value, targetDate: el('setup-target').value, productSlug: el('setup-product').value });
    }, function (r) { el('setup-approve-form').hidden = true; selected = r.project.Project_ID; A.message(r.message, 'success'); reload(); });
  }

  /* ------------------------------ detail ------------------------------ */
  function open(id) {
    selected = id; A.showView('setup'); render();
  }
  function card(title, sub, kids, cls) {
    return h('section', { class: 'setup-card ' + (cls || '') }, [h('div', { class: 'setup-card-head' }, [h('h4', { text: title }), sub ? h('p', { class: 'muted', text: sub }) : null])].concat(kids));
  }
  function fact(label, value) { return value ? h('div', null, [h('span', { text: label }), h('strong', { text: value })]) : null; }

  function render() {
    renderList();
    renderSeatAlerts();
    var box = el('setup-detail'); box.textContent = '';
    var p = project();
    if (!p) { box.appendChild(h('div', { class: 'empty', text: 'Select a project, or approve a paid quotation to start one.' })); return; }
    var q = quoteOf(p), pn = panelsOf(p);
    NAME = pname(p);
    box.appendChild(h('div', { class: 'project-card-top' }, [h('h3', { text: (p.Project_Name || '') + ' · ' + p.Project_Code }), h('span', { class: 'badge ' + (p.Setup_Status === 'Ready' ? 'live' : p.Setup_Status === 'Setup' ? 'quoted' : 'new'), text: p.Setup_Status || 'Approved' })]));
    box.appendChild(h('div', { class: 'intake-facts' }, [
      fact('Stage', p.Setup_Stage), fact('Target date', day(p.Target_Date) + (p.Setup_Months ? ' (' + p.Setup_Months + ' months)' : '')), fact('Quotation', p.Quote_ID + (q ? ' · ' + (q.Payment_Status || 'unpaid') : '')),
      fact('Fill-up form', p.Intake_ID), fact('Product', pname(p)), pn.company ? fact('ProEase+ company', p.ProEasePlus_Company_ID || 'Not created yet') : null,
      summaries[p.Project_ID] && summaries[p.Project_ID].entitlements ? fact('Seats', Core.seatsLine(summaries[p.Project_ID].entitlements)) : null,
      summaries[p.Project_ID] && summaries[p.Project_ID].loginCode ? fact('Login code', summaries[p.Project_ID].loginCode) : null, fact('Approved', (p.Approved_By ? p.Approved_By + ', ' : '') + (timeline(p)[0] ? when(timeline(p)[0].at) : ''))
    ]));
    var sc = seatCard(p); if (sc) box.appendChild(sc);
    box.appendChild(detailsCard(p));
    box.appendChild(stagesCard(p));
    if (oneTime[p.Project_ID]) box.appendChild(oneTimeCard(p));
    if (pn.counts && p.ProEasePlus_Company_ID && !summaries[p.Project_ID] && !summaryAsked[p.Project_ID]) { summaryAsked[p.Project_ID] = true; autoSummary(p); }
    if (pn.company) box.appendChild(companyCard(p));
    if (pn.files) box.appendChild(filesCard(p));
    if (pn.history) box.appendChild(historyCard(p));
    if (pn.exportData) box.appendChild(exportCard(p));
    if (pn.entitlements) box.appendChild(entitlementsCard(p));
    if (pn.ready) box.appendChild(readyCard(p, q));
    box.appendChild(timelineCard(p));
  }


  /* --- seat flag (the product's own overSeatLimit / overBy from its summary) --- */
  function seatCard(p) {
    var sum = summaries[p.Project_ID];
    if (!sum || !sum.overSeatLimit) return null;
    var e = sum.entitlements, line = e ? Core.seatsLine(e) + '.' : '';
    return h('section', { class: 'setup-card seat-alert', role: 'alert', style: 'border:2px solid #b42318;background:#fef3f2' }, [
      h('strong', { style: 'color:#b42318', text: 'Over seat limit: ' + sum.overBy + ' over' }),
      line ? h('p', { text: line }) : null,
      h('p', { class: 'muted', text: 'The company has more active accounts than it pays for. Either add seats (Billing, then Send to product), or ask the company to switch some accounts off. Labs does not switch anything off. This card clears by itself once the product no longer reports it.' }),
      h('div', { class: 'setup-inline' }, [h('button', { type: 'button', class: 'button small ghost', text: 'Open Billing', onclick: function () { A.showView('billing'); } }), h('button', { type: 'button', class: 'button small ghost', text: 'Refresh now', onclick: function () { loadSummary(p); } })])
    ]);
  }
  /** Overview strip: one line per project whose last summary says it is over its seats. Cleared when the summary stops saying it. */
  function renderSeatAlerts() {
    var box = el('seat-alerts'); if (!box) return;
    box.textContent = '';
    var hits = projects().filter(function (p) { return summaries[p.Project_ID] && summaries[p.Project_ID].overSeatLimit; });
    box.hidden = !hits.length;
    hits.forEach(function (p) {
      box.appendChild(h('div', { class: 'seat-alert', role: 'alert', style: 'border:2px solid #b42318;background:#fef3f2;padding:10px 14px;border-radius:8px;margin:8px 0' }, [
        h('strong', { style: 'color:#b42318', text: 'Over seat limit: ' + summaries[p.Project_ID].overBy + ' over' }), h('span', { text: ' · ' + (p.Project_Name || p.Project_Code) + ' · ' + pname(p) + ' ' }),
        h('button', { type: 'button', class: 'button small ghost', text: 'Open', onclick: function () { open(p.Project_ID); A.showView('setup'); } })]));
    });
  }
  /** Reads every project's summary once per session so the overview flag works without opening each project. */
  function summariesForOverview() {
    projects().filter(function (p) { return p.ProEasePlus_Company_ID && panelsOf(p).counts && !summaryAsked[p.Project_ID]; }).slice(0, 25).forEach(function (p, i) {
      summaryAsked[p.Project_ID] = true; setTimeout(function () { autoSummary(p); }, i * 600);
    });
  }

  /* --- download the company's current data (owner only; the file goes to the device and is kept nowhere) --- */
  function exportCard(p) {
    var loaded = templates[p.Project_ID] || [], pick = h('select', { id: 'export-pick', 'aria-label': 'What to download' }, [opt('', 'Everything (zip)')].concat(loaded.map(function (t) { return opt(t.key, t.name); })));
    return card('Download current data', 'The company\u2019s real rows, as ProEase+ holds them right now', [
      h('p', { class: 'muted', text: 'You get only the rows the company really has, with no blank rows. The file goes straight to this device. Labs does not keep it, and it is not saved in the sheet, the log or this browser. Treat it as private customer data.' }),
      !loaded.length ? h('p', { class: 'muted', text: 'Load the template list above to choose a single template; "Everything" works without it.' }) : null,
      h('div', { class: 'setup-inline' }, [pick, h('button', { type: 'button', class: 'button small primary', text: 'Download', disabled: !p.ProEasePlus_Company_ID, onclick: function () { exportData(p, pick.value); } })]),
      !p.ProEasePlus_Company_ID ? h('p', { class: 'muted', text: 'Create the ProEase+ company first.' }) : null
    ]);
  }
  function exportData(p, templateId) {
    run('Downloading current data', function (onStatus) {
      return plus(p, 'labs:export', {}, { path: Core.API.exportData, method: 'POST', json: Core.exportBody(templateId), retries5xx: 1 }, onStatus).then(function (r) {
        var f = Core.exportFile(r.data, templateId ? Core.safeFilename(templateId, 'data') + '.csv' : 'company-data.zip');
        saveBlob(f.blob, f.fileName);
      });
    }, function () { A.message('Download started. It is saved only on this device.', 'success'); });
  }

  /* --- address, duration, target date --- */
  function detailsCard(p) {
    var months = h('input', { type: 'number', min: '0.5', max: '36', step: '0.5', value: p.Setup_Months || '', id: 'sd-months' });
    var target = h('input', { type: 'date', value: String(p.Target_Date || '').replace(/^'/, '').slice(0, 10), id: 'sd-target' });
    var contact = h('input', { type: 'text', maxlength: '300', placeholder: 'e.g. Questions? WhatsApp us on +60 12-345 6789', value: p.Setup_Contact_Line || '', id: 'sd-contact' });
    var url = h('input', { type: 'url', inputmode: 'url', placeholder: 'https://proease-plus.onrender.com', value: p.ProEasePlus_URL || '', maxlength: '300', id: 'sd-url' });
    var form = h('form', { class: 'setup-inline', onsubmit: function (ev) {
      ev.preventDefault();
      var data = { projectId: p.Project_ID, baseUrl: url.value, contactLine: contact.value };
      if (months.value !== String(p.Setup_Months || '')) data.months = months.value;
      if (target.value && target.value !== String(p.Target_Date || '').replace(/^'/, '').slice(0, 10)) data.targetDate = target.value;
      run('Saving', function () { return sheet('adminSetupUpdate', data); }, function (r) { A.message(r.message, 'success'); reload(); if (r.message !== 'Nothing changed.') pushStage(p); });
    } }, [
      h('label', null, ['Estimated duration (months)', months]), h('label', null, ['Target date', target]),
      h('label', { class: 'wide' }, ['Contact line shown to the customer while setup is in progress', contact]),
      panelsOf(p).address ? h('label', { class: 'wide' }, ['ProEase+ server address (blank uses the product\'s connector address, then proeaseplus_base_url from Company_Profile)', url]) : null,
      h('button', { class: 'button small ghost', type: 'submit', text: 'Save' })
    ]);
    return card('Plan', 'Changing the duration moves the target date unless you set the date yourself. The stage, target date and contact line are shown on the customer\'s setup-in-progress screen' + (panelsOf(p).ready ? ' in ProEase+' : '') + '.', [form]);
  }

  /* --- stages --- */
  function stagesCard(p) {
    var names = stageNames(p), rows = stageRows(p), idx = names.indexOf(p.Setup_Stage), pn = panelsOf(p);
    var bar = h('ol', { class: 'setup-stages' }, names.map(function (s, i) { return h('li', { class: i < idx ? 'done' : i === idx ? 'current' : '', text: s }); }));
    var select = h('select', { 'aria-label': 'Move to stage' }, names.map(function (s) {
      var why = Core.stageProblem(p, s, rows, NAME);
      return h('option', { value: s, text: s + (why && s !== p.Setup_Stage ? ' (not yet)' : ''), disabled: !!why && s !== p.Setup_Stage, title: why || '' });
    }));
    select.value = p.Setup_Stage;
    var note = h('input', { maxlength: '200', placeholder: 'Note (optional)', 'aria-label': 'Note for the timeline' });
    var hint = h('p', { class: 'muted', text: p.Setup_Status === 'Ready' ? 'This company is ready for the customer. To move back before Go-live, set it back to Setup first.' : (!rows ? 'Data import and later stages need the ProEase+ company. Go-live and Handover are reached with "Ready for customer".' : (pn.company ? 'Stages marked as needing the ProEase+ company wait until it exists. ' : '') + (pn.ready ? 'Stages after the company is ready are reached with "Ready for customer".' : 'Move to any stage you need.')) });
    var go = h('button', { type: 'button', class: 'button small primary', text: 'Move stage', onclick: function () {
      var why = Core.stageProblem(p, select.value, rows, NAME);
      if (why) { status(why, 'error'); return; }
      run('Moving to ' + select.value, function () { return sheet('adminSetupStage', { projectId: p.Project_ID, stage: select.value, note: note.value }); }, function (r) { A.message(r.message, 'success'); reload(); pushStage(p); });
    } });
    return card('Stage', null, [bar, h('div', { class: 'setup-inline' }, [select, note, go]), hint]);
  }

  /* --- company --- */
  /**
   * The owner's one-time activation link and login code. Held in this page's memory only: not in the sheet, the timeline,
   * a log, localStorage or sessionStorage. Dismiss it, reload the page or sign out and it is gone for good.
   */
  function oneTimeCard(p) {
    var o = oneTime[p.Project_ID], kids = [];
    kids.push(h('p', { class: 'setup-problems', role: 'alert', text: 'Shown once. Send it to the customer owner securely (not in a public chat or a shared document). It cannot be shown again; if it is lost, use "Restore owner access".' }));
    function row(label, value, what) {
      var input = h('input', { type: 'text', readonly: true, value: value, 'aria-label': label, onfocus: function (e) { e.target.select(); } });
      var btn = h('button', { type: 'button', class: 'button small ghost', text: 'Copy', onclick: function () {
        var done = function () { btn.textContent = 'Copied'; setTimeout(function () { btn.textContent = 'Copy'; }, 2000); };
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(value).then(done, function () { input.select(); status('Press Ctrl+C (or hold and Copy) to copy the ' + what + '.', 'busy'); });
        else { input.select(); status('Press Ctrl+C (or hold and Copy) to copy the ' + what + '.', 'busy'); }
      } });
      return h('label', { class: 'wide' }, [label, h('div', { class: 'setup-inline' }, [input, btn])]);
    }
    if (o.loginCode) kids.push(row('Company login code', o.loginCode, 'login code'));
    if (o.username) kids.push(row('Owner username', o.username, 'username'));
    if (o.activationCode) kids.push(row('Activation code (one time)', o.activationCode, 'activation code'));
    if (o.expiresAt) kids.push(h('p', { class: 'muted', text: 'Valid until ' + when(o.expiresAt) + '.' }));
    if (o.link) kids.push(row('Owner activation link (one time)', o.link, 'link'));
    else kids.push(h('p', { class: 'setup-problems', text: 'ProEase+ did not return a usable secure activation link. Use "Restore owner access" to get one.' }));
    kids.push(h('button', { type: 'button', class: 'button small primary', text: 'I have sent it, hide this', onclick: function () { delete oneTime[p.Project_ID]; render(); } }));
    return card(o.kind === 'restore' ? 'New owner access link' : 'Owner sign-in details', o.kind === 'restore' ? 'Restored. The old link no longer works.' : 'The company is created. The owner uses these to sign in for the first time.', kids, 'setup-onetime');
  }
  function companyCard(p) {
    if (p.ProEasePlus_Company_ID) return card('ProEase+ company', 'Created. Master files below go into this company.', [
      h('p', null, ['Company ID ', h('code', { text: p.ProEasePlus_Company_ID })]),
      h('button', { type: 'button', class: 'button small ghost', text: 'Restore owner access', onclick: function () { openRestore(p); } })
    ]);
    return card('ProEase+ company', 'Fills from the fill-up form and the quotation where an answer clearly fits; the rest you choose. You can edit everything before it is sent.', [
      h('button', { type: 'button', class: 'button primary', text: 'Create ProEase+ company', onclick: function () { openCompany(p); } }),
      h('p', { class: 'muted', text: 'The details go straight from this page to ProEase+. Labs keeps only the company ID.' })
    ]);
  }
  /** Owner only: ProEase+ issues a fresh one-time link. Labs logs that it happened, who did it and the typed reason. */
  function openRestore(p) {
    var dlg = el('setup-company-dialog'); dlg.textContent = '';
    var reason = h('textarea', { rows: '3', maxlength: '200', 'aria-label': 'Reason', placeholder: 'Why is owner access being restored? (for example: owner lost the phone with the link)' });
    var problem = h('p', { class: 'setup-problems', hidden: true });
    var go = h('button', { type: 'submit', class: 'button primary', text: 'Restore owner access' });
    var form = h('form', { onsubmit: function (ev) {
      ev.preventDefault();
      var r = reason.value.replace(/\s+/g, ' ').trim();
      problem.hidden = r.length >= 8; problem.textContent = 'Type the reason (at least 8 characters).';
      if (r.length < 8) return;
      if (!window.confirm('Restore owner access for ' + p.Project_Code + '? The current owner link stops working and a new one is made.')) return;
      run('Restoring owner access', function (onStatus) {
        return plus(p, 'labs:restoreOwner', { reason: r }, { path: Core.API.restoreOwner, method: 'POST', json: {} }, onStatus).then(function (res) {
          var acc = Core.ownerAccess(res.data);
          oneTime[p.Project_ID] = { link: acc.link, loginCode: acc.loginCode, username: acc.username, activationCode: acc.activationCode, expiresAt: acc.expiresAt, kind: 'restore' };
          render();
          return sheet('adminSetupRestoreDone', { projectId: p.Project_ID }).catch(function (e) { e.noRetry = true; e.message = 'Owner access was restored in ProEase+ and the new link is shown below, but Labs could not log it (' + e.message + '). Do not restore again; copy the link now.'; throw e; });
        });
      }, function (r2) { dlg.close(); A.message(r2.message, 'success'); reload(); render(); });
    } }, [
      h('p', { class: 'muted', text: 'ProEase+ gives a new one-time link and the old one stops working. ProEase+ does not read your reason. Labs saves only that this happened, who did it, when, and your reason, as its own note. If no seat is free ProEase+ says so; raise the seats first (Push plan to customer). Do not put links or passwords in the reason.' }),
      h('label', null, ['Reason *', reason]), problem,
      h('div', { class: 'project-actions' }, [go, h('button', { type: 'button', class: 'button ghost', text: 'Close', onclick: function () { dlg.close(); render(); } })])
    ]);
    dlg.appendChild(h('div', { class: 'document-dialog-head' }, [h('div', null, [h('span', { class: 'section-kicker', text: 'PROEASE+' }), h('h2', { text: 'Restore owner access' })]), h('button', { type: 'button', class: 'button ghost small', text: 'Close', onclick: function () { dlg.close(); render(); } })]));
    dlg.appendChild(h('div', { class: 'setup-dialog-body' }, [form]));
    dlg.showModal();
  }
  function selectOf(list, value, blank) {
    var s = h('select', null, [opt('', blank || 'Choose…')].concat(list.map(function (x) { return opt(x.id, x.label); })));
    s.value = value || ''; return s;
  }
  function openCompany(p) {
    var q = quoteOf(p), intake = intakeOf(p), answers = intake ? (json(intake.Answers_JSON, {}).answers || {}) : {};
    var v = Core.prefillCompany(answers, q || {}, p);
    var dlg = el('setup-company-dialog'); dlg.textContent = '';
    var result = h('div', { class: 'setup-result', hidden: true, 'aria-live': 'polite' }), problems = h('p', { class: 'setup-problems', hidden: true });
    var f = {
      businessName: h('input', { type: 'text', maxlength: '120', value: v.businessName }),
      loginCode: h('input', { type: 'text', maxlength: '10', value: Core.suggestLoginCode(v.businessName), autocapitalize: 'characters', autocomplete: 'off', spellcheck: 'false' }),
      country: selectOf(Core.COUNTRIES, v.country, 'Choose the country'),
      registrationNumber: h('input', { type: 'text', maxlength: '40', value: v.registrationNumber }),
      industryPreset: selectOf(Core.PRESETS, v.industryPreset, 'Choose the industry'),
      sizeTier: selectOf(Core.SIZE_TIERS, v.sizeTier, 'Choose the size'),
      plan: selectOf(Core.PLANS, v.plan, 'Choose the plan'),
      plannedBranches: h('input', { type: 'number', min: '0', max: '200', step: '1', value: v.plannedBranches }),
      ownerName: h('input', { type: 'text', maxlength: '120', value: v.ownerName }),
      ownerEmail: h('input', { type: 'email', maxlength: '200', value: v.ownerEmail }),
      seatLimit: h('input', { type: 'number', min: '1', max: '100000', step: '1', value: v.seatLimit, placeholder: '1 if left empty' }),
      extraSeats: h('input', { type: 'number', min: '0', max: '100000', step: '1', value: v.extraSeats, placeholder: '0' })
    };
    var codeEdited = false;
    f.loginCode.addEventListener('input', function () { codeEdited = true; });
    f.businessName.addEventListener('input', function () { if (!codeEdited) f.loginCode.value = Core.suggestLoginCode(f.businessName.value); });
    var regLabel = h('span', { text: 'Registration number (SSM or UEN) *' });
    function syncReg() { regLabel.textContent = (f.country.value === 'SG' ? 'UEN' : f.country.value === 'MY' ? 'SSM registration number' : 'Registration number (SSM or UEN)') + ' *'; }
    f.country.addEventListener('change', syncReg); syncReg();
    var addOns = Core.PRESETS.map(function (x) { return { id: x.id, box: h('input', { type: 'checkbox', value: x.id }), label: x.label }; });
    var addBox = h('fieldset', { class: 'setup-addons' }, [h('legend', { text: 'Extra industries (optional, up to ' + Core.MAX_ADDONS + ')' })].concat(addOns.map(function (a) { return h('label', { class: 'pay-check' }, [a.box, a.label]); })));
    function syncAddOns() { addOns.forEach(function (a) { var main = a.id === f.industryPreset.value; a.box.disabled = main; if (main) a.box.checked = false; }); }
    f.industryPreset.addEventListener('change', syncAddOns); syncAddOns();
    function lab(text, input, wide) { return h('label', { class: wide ? 'project-notes' : '' }, [typeof text === 'string' ? h('span', { text: text }) : text, input]); }
    var fields = h('div', { class: 'project-fields' }, [
      lab('Business name *', f.businessName), lab('Company login code (4 to 10 letters and numbers; staff type this to sign in; leave empty and ProEase+ makes one)', f.loginCode), lab('Country *', f.country), lab(regLabel, f.registrationNumber), lab('Industry *', f.industryPreset),
      lab('Business size *', f.sizeTier), lab('Plan *', f.plan), lab('Planned branches (0 to 200) *', f.plannedBranches),
      lab('Owner name *', f.ownerName), lab('Owner email (contact detail only, optional)', f.ownerEmail), lab('Seats included in the plan (the owner uses one)', f.seatLimit), lab('Extra seats', f.extraSeats), addBox
    ]);
    var created = null, create = h('button', { type: 'submit', class: 'button primary', text: 'Create company' });
    function read() { var o = {}; Object.keys(f).forEach(function (k) { o[k] = f[k].value; }); o.industryAddOns = addOns.filter(function (a) { return a.box.checked; }).map(function (a) { return a.id; }); return o; }
    function record(id, wasCreated) { return sheet('adminSetupCompanyDone', { projectId: p.Project_ID, companyId: id, created: wasCreated }); }
    function showResult(res, saved) {
      result.hidden = false; result.textContent = '';
      result.appendChild(h('h4', { text: saved ? (res.repeat ? 'Company already existed, linked' : 'Company created') : 'Company is in ProEase+, but not saved here yet' }));
      result.appendChild(h('p', null, ['Company ID ', h('code', { text: res.companyId }), saved ? '. Saved on the project; status is now Setup. The owner sign-in details are shown once in the setup panel behind this window.' : '.']));
      result.appendChild(h('p', { class: 'muted', text: [res.status ? 'Status: ' + res.status : '', res.ownerStaffId ? 'Owner staff ID: ' + res.ownerStaffId : ''].filter(Boolean).join(' · ') }));
      if (res.repeat) result.appendChild(h('p', { class: 'muted', text: (res.note || 'ProEase+ already had a company for this project code, so nothing new was made.') + ' No new owner link was issued; use "Restore owner access" if the owner needs one.' }));
      if (!saved) result.appendChild(h('button', { type: 'button', class: 'button small primary', text: 'Save the company ID', onclick: function () { run('Saving the company ID', function () { return record(res.companyId, res.created); }, function () { showResult(res, true); reload(); }); } }));
    }
    var form = h('form', { class: 'setup-company-form', onsubmit: function (ev) {
      ev.preventDefault();
      var vals = read(), why = Core.companyProblems(vals);
      problems.hidden = !why.length; problems.textContent = why.join(' ');
      if (why.length || created) return;
      var payload = Core.buildCompanyPayload(vals, p.Project_Code);
      run('Creating the ProEase+ company', function (onStatus) {
        return plus(p, 'labs:company', {}, { path: Core.API.company, method: 'POST', json: payload }, onStatus).then(function (r) {
          var res = Core.companyResult(r);
          if (!res.companyId) { var e = new Error('ProEase+ answered but did not return a company ID. Check ProEase+ before trying again.'); e.noRetry = true; throw e; }
          created = res;
          // A repeat create returns no owner details at all: nothing is shown then.
          if (!res.repeat) oneTime[p.Project_ID] = { link: res.access.link, loginCode: res.access.loginCode || payload.loginCode || '', username: res.access.username, activationCode: res.access.activationCode, expiresAt: res.access.expiresAt, kind: 'create' };
          return record(res.companyId, res.created).then(function () { showResult(res, true); create.hidden = true; }, function (err) { showResult(res, false); err.noRetry = true; err.message = 'The company is in ProEase+, but Labs could not save its ID (' + err.message + '). Use "Save the company ID" below. Do not create it again.'; throw err; });
        });
      }, function () { reload(); });
    } }, [
      h('p', { class: 'muted', text: 'From ' + (intake ? 'fill-up form ' + intake.Intake_ID : 'no fill-up form') + (q ? ' and quotation ' + q.Quote_ID : '') + '. Where an answer did not clearly fit a choice, the choice is left blank for you.' }),
      fields, problems, result,
      h('div', { class: 'project-actions' }, [create, h('button', { type: 'button', class: 'button ghost', text: 'Close', onclick: function () { dlg.close(); render(); } })])
    ]);
    dlg.appendChild(h('div', { class: 'document-dialog-head' }, [h('div', null, [h('span', { class: 'section-kicker', text: 'PROEASE+' }), h('h2', { id: 'setup-company-title', text: 'Create ProEase+ company' })]), h('button', { type: 'button', class: 'button ghost small', text: 'Close', onclick: function () { dlg.close(); render(); } })]));
    dlg.appendChild(h('div', { class: 'setup-dialog-body' }, [form]));
    dlg.showModal();
  }

  /* --- master files --- */
  function filesCard(p) {
    var rows = checklist(p), byKey = {}; rows.forEach(function (r) { byKey[r.key] = r; });
    var loaded = templates[p.Project_ID], list = [], sum = summaries[p.Project_ID];
    (loaded || []).forEach(function (t) { list.push({ key: t.key, name: t.name, tpl: t, row: byKey[t.key] || { key: t.key, name: t.name, status: 'Not sent' } }); });
    rows.forEach(function (r) { if (!(loaded || []).some(function (t) { return t.key === r.key; })) list.push({ key: r.key, name: r.name || r.key, tpl: { key: r.key, name: r.name || r.key }, row: r }); });
    var bar = h('div', { class: 'setup-inline' }, [
      h('button', { type: 'button', class: 'button small ' + (loaded ? 'ghost' : 'primary'), text: loaded ? 'Refresh template list' : 'Load blank templates', onclick: function () { loadTemplates(p); } }),
      loaded && loaded.length ? h('button', { type: 'button', class: 'button small ghost', text: 'Download all', onclick: function () { downloadAll(p, loaded); } }) : null,
      p.ProEasePlus_Company_ID ? h('button', { type: 'button', class: 'button small ghost', text: 'Refresh counts from ProEase+', onclick: function () { loadSummary(p); } }) : null
    ]);
    var kids = [bar];
    if (templateErrors[p.Project_ID]) kids.push(h('p', { class: 'setup-problems', text: templateErrors[p.Project_ID] }));
    kids.push(h('p', { class: 'muted', text: 'The list comes from the current ProEase+ version. Download the blanks, send them to the customer by email or WhatsApp, then mark each one Sent. When the filled files come back, choose them all at once below; ProEase+ recognises each file by its template.' }));
    if (!list.length) kids.push(h('div', { class: 'empty', text: 'Load the blank templates to start the checklist.' }));
    list.forEach(function (x) { kids.push(fileRow(p, x, sum)); });
    kids.push(uploadBox(p));
    return card('Master files', 'Data import checklist', kids);
  }
  function templatesPath(p) {
    var path = Core.API.templates + '?include=files';
    if (!p.ProEasePlus_Company_ID) {
      var intake = intakeOf(p), answers = intake ? (json(intake.Answers_JSON, {}).answers || {}) : {}, c = Core.prefillCompany(answers, quoteOf(p) || {}, p).country;
      if (c) path += '&country=' + c;
    }
    return path;
  }
  function loadTemplates(p) {
    templateErrors[p.Project_ID] = '';
    run('Loading the template list', function (onStatus) {
      return plus(p, 'labs:templates', {}, { path: templatesPath(p), retries5xx: 2 }, onStatus).then(function (r) {
        var list = Core.normaliseTemplates(r.data);
        if (!list.length) throw new Error('ProEase+ returned no templates.');
        templates[p.Project_ID] = list;
      });
    }, render);
  }
  /** Reads seats and plan quietly once per project, so the panel can show them. A failure is silent; the button still works. */
  function autoSummary(p) {
    plus(p, 'labs:summary', {}, { path: Core.API.summary, retries5xx: 1 }).then(function (r) { summaries[p.Project_ID] = Core.summariseCompany(r.data); render(); }, function () {});
  }
  function loadSummary(p) {
    run('Reading the counts from ProEase+', function (onStatus) {
      return plus(p, 'labs:summary', {}, { path: Core.API.summary, retries5xx: 2 }, onStatus).then(function (r) { summaries[p.Project_ID] = Core.summariseCompany(r.data); });
    }, render);
  }
  function download(p, tpl, onStatus) {
    if (tpl.fileBase64) { saveBlob(Core.base64ToBlob(tpl.fileBase64), tpl.fileName); return Promise.resolve(); }
    return plus(p, 'labs:templates', {}, function (t) { return { url: Core.templateUrl(t.baseUrl, tpl.key), blob: true, retries5xx: 2 }; }, onStatus).then(function (r) {
      saveBlob(r.data, Core.safeFilename(tpl.fileName, Core.safeFilename(tpl.key, 'template') + '.xlsx'));
    });
  }
  function downloadAll(p, list) {
    run('Downloading templates', function (onStatus) {
      var chain = Promise.resolve();
      list.forEach(function (t) { chain = chain.then(function () { return download(p, t, onStatus); }).then(function () { return new Promise(function (r) { setTimeout(r, 400); }); }); });
      return chain;
    });
  }
  function setFile(p, tpl, fields, msg) {
    return run(msg || 'Saving', function () { return sheet('adminSetupFile', Object.assign({ projectId: p.Project_ID, template: tpl.key, name: tpl.name }, fields)); }, function () { reload(); });
  }
  // Plain wording shown only when ProEase+ sends no description of its own for a template. Newer templates appear from the list automatically.
  var PLAIN = { taxes: 'Tax codes and rates (for example SST or GST) used on sales and purchases.', staff: 'Your people with their reporting line: who each person reports to, their job level and who deputises.' };
  function fileRow(p, x, sum) {
    var row = x.row, tpl = x.tpl, auto = row.status === 'Previewed' || row.status === 'Imported';
    var select = h('select', { 'aria-label': 'Status of ' + x.name }, [].concat(auto ? [opt(row.status, row.status + ' (automatic)', { disabled: true })] : [], ['Not sent', 'Sent', 'Received'].concat(row.status === 'Imported' || row.status === 'Checked' ? ['Checked'] : []).map(function (s) { return opt(s, s); })));
    select.value = row.status || 'Not sent';
    select.addEventListener('change', function () { if (select.value !== row.status) setFile(p, tpl, { status: select.value }); });
    var note = h('input', { maxlength: '200', value: row.note || '', placeholder: 'Note (no customer data)', 'aria-label': 'Note for ' + x.name });
    note.addEventListener('change', function () { if (note.value !== (row.note || '')) setFile(p, tpl, { note: note.value }); });
    var dates = [['Sent', row.sentAt], ['Received', row.receivedAt], ['Previewed', row.previewedAt], ['Imported', row.importedAt], ['Checked', row.checkedAt]].filter(function (d) { return d[1]; })
      .map(function (d) { return d[0] + ' ' + day(d[1]); }).join(' · ');
    var inPlus = sum && sum.counts && sum.counts[x.key] != null ? sum.counts[x.key] + ' in ProEase+' : '';
    var head = h('div', { class: 'setup-file-head' }, [
      h('div', null, [h('strong', { text: x.name }), h('small', { text: x.key !== x.name ? x.key : '' }), inPlus ? h('small', { class: 'setup-count', text: inPlus }) : null]),
      h('span', { class: 'badge ' + (row.status === 'Imported' || row.status === 'Checked' ? 'live' : row.status === 'Previewed' ? 'quoted' : 'new'), text: row.status || 'Not sent' })
    ]);
    var controls = h('div', { class: 'setup-inline' }, [select, note]);
    if (tpl.fileName) controls.appendChild(h('button', { type: 'button', class: 'button small ghost', text: 'Download blank', onclick: function () { run('Downloading ' + x.name, function (s) { return download(p, tpl, s); }); } }));
    return h('article', { class: 'setup-file' }, [head, (tpl.description || PLAIN[x.key]) ? h('p', { class: 'muted', text: tpl.description || PLAIN[x.key] }) : null, dates ? h('p', { class: 'muted', text: dates }) : null, controls]);
  }

  /* --- choose files, preview, apply (one ProEase+ preview covers every file chosen) --- */
  function uploadBox(p) {
    var chosen = picked[p.Project_ID] || [], pv = previews[p.Project_ID];
    var input = h('input', { type: 'file', multiple: true, accept: '.xlsx', 'aria-label': 'Filled master files', disabled: !p.ProEasePlus_Company_ID });
    input.addEventListener('change', function () {
      var files = [].slice.call(input.files || []); delete previews[p.Project_ID];
      var big = files.filter(function (f) { return f.size > MAX_FILE; });
      if (big.length) { status(big[0].name + ' is ' + size(big[0].size) + '. ProEase+ accepts files up to 5 MB.', 'error'); input.value = ''; delete picked[p.Project_ID]; render(); return; }
      if (files.length > MAX_FILES) { status('ProEase+ takes at most ' + MAX_FILES + ' files at once.', 'error'); input.value = ''; delete picked[p.Project_ID]; render(); return; }
      if (files.length) picked[p.Project_ID] = files; else delete picked[p.Project_ID];
      render();
    });
    var btn = h('button', { type: 'button', class: 'button small primary', text: 'Preview ' + (chosen.length > 1 ? chosen.length + ' files' : 'file'), disabled: !chosen.length || !p.ProEasePlus_Company_ID, onclick: function () { preview(p, chosen); } });
    var box = h('div', { class: 'setup-upload' }, [
      h('h5', { text: 'Filled files' }),
      h('div', { class: 'setup-inline' }, [input, btn]),
      chosen.length ? h('small', { class: 'muted', text: chosen.map(function (f) { return f.name + ' (' + size(f.size) + ')'; }).join(' · ') }) : null,
      p.ProEasePlus_Company_ID ? null : h('small', { class: 'muted', text: 'Create the ProEase+ company first.' }),
      h('small', { class: 'muted', text: 'Nothing is saved until you press Apply. The preview lasts 30 minutes, and is lost if the ProEase+ server restarts; if that happens, preview again.' })
    ]);
    if (pv) box.appendChild(previewPanel(p, pv));
    return box;
  }

  function preview(p, files) {
    run('Previewing ' + files.length + ' file' + (files.length > 1 ? 's' : ''), function (onStatus) {
      return plus(p, 'labs:import:preview', {}, function () {
        var form = new FormData(); files.forEach(function (f) { form.append('files', f, f.name); });
        return { path: Core.API.preview, method: 'POST', form: form, retries5xx: 2 };
      }, onStatus).then(function (r) {
        var summary = Core.summarisePreview(r.data);
        if (!summary.previewId) throw new Error('ProEase+ did not return a preview ID.');
        previews[p.Project_ID] = { summary: summary, conf: { warnings: false, overwrite: false } };
        // Only counts leave this page for the sheet. Rows, messages and file names stay here.
        return sheet('adminSetupRecord', Object.assign({ projectId: p.Project_ID, kind: 'preview' }, Core.previewRecord(summary)));
      });
    }, function () { reload(); });
  }
  function tile(label, n, cls) { return h('div', { class: 'setup-tile ' + (cls || '') }, [h('span', { text: label }), h('strong', { text: String(n) })]); }
  function issues(title, list, cls) {
    if (!list.length) return null;
    var shown = list.slice(0, 50);
    return h('details', { class: 'setup-issues ' + cls, open: cls === 'error' ? 'open' : null }, [h('summary', { text: title + ' (' + list.length + ')' }),
      h('ul', null, shown.map(function (t) { return h('li', { text: t }); }).concat(list.length > 50 ? [h('li', { text: '… and ' + (list.length - 50) + ' more. The problem report has them all.' })] : []))]);
  }
  function rowIssues(f) {
    var out = [];
    f.rows.forEach(function (r) { r.errors.forEach(function (e) { out.push(['Row ' + r.row, r.key, e.column, e.message].filter(Boolean).join(' · ')); }); });
    return f.fileErrors.concat(out);
  }
  function previewPanel(p, pv) {
    var c = pv.summary.counts, panel = h('div', { class: 'setup-preview' });
    function draw() {
      panel.textContent = '';
      var gate = Core.applyGate(pv.summary, pv.conf);
      panel.appendChild(h('div', { class: 'setup-tiles' }, [tile('Rows to add', c.add), tile('Rows to overwrite', c.overwrite, c.overwrite ? 'warn' : ''), tile('Unchanged', c.unchanged), tile('Problems', c.errors, c.errors ? 'bad' : ''), tile('Warnings', c.warnings, c.warnings ? 'warn' : '')]));
      if (pv.summary.seats) { var st = pv.summary.seats; panel.appendChild(h('p', { class: st.over ? 'setup-problems' : 'muted', text: 'Staff seats: ' + (st.allowed === null ? 'no limit' : st.allowed + ' allowed') + ' · ' + st.used + ' used · ' + st.adds + ' added by this import' + (st.over ? ' · over by ' + st.over + '. Raise the seats (Push plan to customer) or send fewer people before applying.' : ' · within the plan.') })); }
      pv.summary.unreadable.forEach(function (u) { panel.appendChild(h('p', { class: 'setup-problems', text: (u.fileName ? u.fileName + ': ' : '') + u.error })); });
      pv.summary.files.forEach(function (f) {
        var fc = f.counts;
        panel.appendChild(h('div', { class: 'setup-preview-file' }, [
          h('strong', { text: f.label + (f.fileName ? ' · ' + f.fileName : '') }),
          h('small', { class: 'muted', text: fc.add + ' to add · ' + fc.overwrite + ' to overwrite · ' + fc.unchanged + ' unchanged · ' + (fc.errors + f.fileErrors.length) + ' with problems' }),
          issues('Problems', rowIssues(f), 'error'), issues('Warnings', f.warnings, 'warning'),
          f.rowsTruncated ? h('small', { class: 'muted', text: 'Only the first 1000 rows are listed here.' }) : null,
          fc.errors ? h('button', { type: 'button', class: 'button small ghost', text: 'Download problem report (.xlsx)', onclick: function () { downloadReport(p, pv, f); } }) : null
        ]));
      });
      if (c.errors || c.warnings) panel.appendChild(h('button', { type: 'button', class: 'button small ghost', text: 'Download quick list (.csv)', onclick: function () { saveBlob(new Blob([Core.errorReportCsv(pv.summary)], { type: 'text/csv;charset=utf-8' }), 'import-problems.csv'); } }));
      if (gate.needsWarningConfirm) panel.appendChild(h('label', { class: 'pay-check' }, [h('input', { type: 'checkbox', checked: pv.conf.warnings, onchange: function (e) { pv.conf.warnings = e.target.checked; draw(); } }), 'I have read the ' + c.warnings + ' warning(s) and want to go on']));
      if (gate.needsOverwriteConfirm) panel.appendChild(h('label', { class: 'pay-check' }, [h('input', { type: 'checkbox', checked: pv.conf.overwrite, onchange: function (e) { pv.conf.overwrite = e.target.checked; draw(); } }), 'I understand ' + c.overwrite + ' existing row(s) in ProEase+ will be overwritten']));
      panel.appendChild(h('div', { class: 'setup-inline' }, [
        h('button', { type: 'button', class: 'button small primary', text: 'Apply import', disabled: !gate.canApply, onclick: function () { apply(p, pv); } }),
        gate.canApply ? null : h('small', { class: 'muted', text: gate.reasons.join(' ') })
      ]));
    }
    draw(); return panel;
  }
  function downloadReport(p, pv, f) {
    run('Fetching the problem report', function (onStatus) {
      return plus(p, 'labs:import:report', {}, function () { return { path: Core.API.report + '?id=' + encodeURIComponent(pv.summary.previewId) + '&template=' + encodeURIComponent(f.templateId), blob: true, retries5xx: 2 }; }, onStatus).then(function (r) {
        saveBlob(r.data, Core.safeFilename('proease-' + f.templateId + '-problems.xlsx', 'problems.xlsx'));
      });
    });
  }
  function apply(p, pv) {
    var gate = Core.applyGate(pv.summary, pv.conf), pid = p.Project_ID;
    if (!gate.canApply) return;
    if (pv.summary.counts.overwrite > 0 && !window.confirm('Overwrite ' + pv.summary.counts.overwrite + ' existing row(s) in ProEase+?\n\nLabs cannot undo this.')) return;
    var sent = false, answer = null;
    function record(outcome, results) { return sheet('adminSetupRecord', { projectId: pid, kind: 'apply', previewId: pv.summary.previewId, outcome: outcome, results: results || [], confirmWarnings: pv.conf.warnings, confirmOverwrite: pv.conf.overwrite }); }
    run('Importing', function (onStatus) {
      return plus(p, 'labs:import:apply', { previewId: pv.summary.previewId, confirmWarnings: pv.conf.warnings, confirmOverwrite: pv.conf.overwrite }, function () {
        sent = true;
        return { path: Core.API.apply, method: 'POST', json: Core.applyBody(pv.summary, pv.conf) };
      }, onStatus).then(function (r) {
        answer = Core.applyResults(r.data);
        return record('applied', answer.results.map(function (x) { return { template: x.template, written: x.written }; })).catch(function (e) { e.noRetry = true; e.message = 'The import went through in ProEase+, but Labs could not save the result (' + e.message + '). Do not apply it again. Sync, then use "Refresh counts from ProEase+".'; throw e; });
      }, function (err) {
        if (!sent || err.waking) throw err;   // nothing reached ProEase+: the preview is still valid, Retry is safe
        var fail = Core.applyFailure(err);
        err.noRetry = true; err.message = fail.message;
        if (fail.kind === 'confirm') {
          // ProEase+ would overwrite rows and wants an explicit confirm. Nothing was saved, so nothing is recorded.
          err.message = fail.message + ' Tick the overwrite box and press Apply again.';
          render(); throw err;
        }
        var outcome = err.status ? 'failed' : 'unknown';
        if (!err.status) err.message += ' The result is not known: preview the files again. Rows that were already imported will show as rows to overwrite.';
        else if (fail.kind === 'other' || fail.kind === 'has_errors') err.message += ' Nothing was recorded as imported. Preview the files again before trying once more.';
        if (outcome === 'unknown' || fail.kind === 'preview_again' || fail.kind === 'applied_already' || fail.kind === 'has_errors' || fail.kind === 'other') delete previews[pid];
        function failed() { render(); reload(); throw err; }
        return record(outcome).then(failed, failed);
      });
    }, function () {
      var n = answer ? answer.saved : 0;
      delete previews[pid]; delete picked[pid];
      A.message(answer && answer.applied ? 'Imported: ' + n + ' row(s) saved in ProEase+.' : 'ProEase+ saved nothing.', answer && answer.applied ? 'success' : 'error');
      reload();
      loadSummaryQuiet(p);
    });
  }
  function loadSummaryQuiet(p) {
    plus(p, 'labs:summary', {}, { path: Core.API.summary }).then(function (r) { summaries[p.Project_ID] = Core.summariseCompany(r.data); render(); }, function () {});
  }

  /* --- history --- */
  function historyCard(p) {
    var rows = (S().setupImports || []).filter(function (r) { return r.Project_Code === p.Project_Code; });
    var body = rows.length ? h('div', { class: 'setup-table-wrap' }, [h('table', { class: 'setup-table' }, [
      h('thead', null, [h('tr', null, ['When', 'File', 'Step', 'Add', 'Overwrite', 'Errors', 'Warnings', 'Outcome', 'By'].map(function (t) { return h('th', { text: t }); }))]),
      h('tbody', null, rows.map(function (r) { return h('tr', null, [when(r.At), r.Template, r.Action, r.Rows_Add, r.Rows_Overwrite, r.Errors, r.Warnings, r.Outcome + (r.Confirmed ? ' (confirmed ' + r.Confirmed + ')' : ''), r.By].map(function (t) { return h('td', { text: t }); })); }))
    ])]) : h('div', { class: 'empty', text: 'No previews or imports yet.' });
    return card('Import history', 'Counts, dates and outcomes only. File contents are never saved.', [body]);
  }

  /* --- ready for customer --- */
  var ticks = {};
  function readyCard(p, q) {
    var isReady = p.Setup_Status === 'Ready', box = [];
    if (isReady) {
      box.push(h('p', null, ['The customer can sign in to ProEase+. ', p.Ready_By ? 'Marked ready by ' + p.Ready_By + '.' : '']));
      box.push(h('button', { type: 'button', class: 'button ghost danger', text: 'Set back to Setup', onclick: function () {
        if (!window.confirm('Set ' + p.Project_Code + ' back to Setup? The customer will see the setup-in-progress screen again.')) return;
        statusChange(p, 'setup');
      } }));
      return card('Ready for customer', null, box);
    }
    var t = ticks[p.Project_ID] || (ticks[p.Project_ID] = { paymentConfirmed: false, filesImported: false, ownerInvited: false });
    var rows = checklist(p), imported = rows.filter(function (f) { return f.status === 'Imported' || f.status === 'Checked'; }).length;
    var btn = h('button', { type: 'button', class: 'button primary', text: 'Ready for customer' });
    function problems() { return Core.readyProblems(p, q, rows, t); }
    function refresh() { var why = problems(); btn.disabled = why.length > 0; note.textContent = why.length ? why.join(' ') : 'Everything is in place.'; }
    var note = h('p', { class: 'muted' });
    function check(prop, label, fact) {
      return h('label', { class: 'pay-check' }, [h('input', { type: 'checkbox', checked: t[prop], onchange: function (e) { t[prop] = e.target.checked; refresh(); } }), h('span', null, [label, fact ? h('small', { class: 'muted', text: ' ' + fact }) : null])]);
    }
    btn.addEventListener('click', function () { if (problems().length) return; statusChange(p, 'ready', { paymentConfirmed: t.paymentConfirmed, filesImported: t.filesImported, ownerInvited: t.ownerInvited }); });
    box.push(h('p', { class: 'muted', text: 'Until you do this, the customer sees the setup-in-progress screen in ProEase+.' }));
    box.push(check('paymentConfirmed', 'Payment is confirmed', q ? '(quotation ' + q.Quote_ID + ': ' + (q.Payment_Status || 'not paid') + ')' : '(quotation not found)'));
    box.push(check('filesImported', 'Master files are imported', '(' + imported + ' of ' + rows.length + ' on the checklist imported)'));
    box.push(check('ownerInvited', 'The customer\'s owner has been invited', p.ProEasePlus_Company_ID ? '' : '(create the company first)'));
    box.push(note, btn); refresh();
    return card('Ready for customer', 'Owner only. Checks payment, imports and the owner invite, tells ProEase+, then moves the project to Go-live.', box);
  }
  /** Status call. Labs builds the body (status, stage text, target date, contact line) and signs the token; this page only sends it. */
  function statusChange(p, to, checklistTicks) {
    function record() { return sheet('adminSetupStatusDone', { projectId: p.Project_ID, status: to }); }
    run(to === 'ready' ? 'Marking ready in ProEase+' : 'Setting back to Setup in ProEase+', function (onStatus) {
      return plus(p, 'labs:status', { status: to, checklist: checklistTicks }, function (t) { return { path: Core.API.status, method: 'POST', json: t.statusBody }; }, onStatus).then(function () {
        return record();
      });
    }, function (r) { A.message(r.message, 'success'); delete ticks[p.Project_ID]; reload(); });
  }
  /** Sends the current stage text, target date and contact line to the customer's setup-in-progress screen. */
  function pushStage(p, then) {
    if (!p.ProEasePlus_Company_ID) { if (then) then(); return; }
    run('Updating the customer\'s setup screen in ProEase+', function (onStatus) {
      return plus(p, 'labs:status', {}, function (t) { return { path: Core.API.status, method: 'POST', json: t.statusBody }; }, onStatus);
    }, function () { if (then) then(); });
  }

  /* --- plan and seats: "Push plan to customer" (only where the connector has set_entitlements) --- */
  function entitlementsCard(p) {
    var cur = summaries[p.Project_ID] && summaries[p.Project_ID].entitlements;
    var plans = ((reg() && reg().plans) || []).filter(function (x) { return x.Product_Slug === p.Product_Slug && String(x.Active).toUpperCase() !== 'FALSE'; });
    function num(key, label, max) { return [label, h('input', { type: 'number', min: '0', max: String(max), step: '1', value: cur && cur[key] != null ? cur[key] : '', 'data-key': key })]; }
    var tier = selectOf(Core.SIZE_TIERS, cur && cur.tier, 'Keep the tier'), plan = selectOf(Core.PLANS, cur && cur.plan, 'Keep the plan');
    var seat = num('seatLimit', 'Seats included', 100000), extra = num('extraSeats', 'Extra seats', 100000), branch = num('branchLimit', 'Branch limit', 200);
    var mods = Core.PLANS.slice(0, 2).map(function (m) { return { id: m.id, box: h('input', { type: 'checkbox', value: m.id, checked: !!(cur && cur.modules && cur.modules.indexOf(m.id) !== -1) }) }; });
    var out = h('p', { class: 'muted', role: 'status', text: cur ? Core.seatsLine(cur) + ' now.' : 'Press "Read from ProEase+" to see the current plan.' });
    var pick = h('select', { 'aria-label': 'Fill from a plan' }, [opt('', 'Fill from the Plans tab…')].concat(plans.map(function (x) { return opt(x.Plan_ID, x.Plan_Name + (x.Seats ? ' · ' + x.Seats + ' seats' : '')); })));
    pick.addEventListener('change', function () {
      var x = plans.filter(function (y) { return y.Plan_ID === pick.value; })[0]; if (!x) return;
      if (x.Seats) seat[1].value = x.Seats;
      if (['erp', 'hrm', 'both'].indexOf(x.Plan_ID) !== -1) plan.value = x.Plan_ID;
    });
    function form() {
      return { tier: tier.value, plan: plan.value, seatLimit: seat[1].value, extraSeats: extra[1].value, branchLimit: branch[1].value, modules: mods.filter(function (m) { return m.box.checked; }).map(function (m) { return m.id; }) };
    }
    var read = h('button', { type: 'button', class: 'button small ghost', text: 'Read from ProEase+', onclick: function () { loadSummary(p); } });
    var go = h('button', { type: 'button', class: 'button small primary', text: 'Push plan to customer', onclick: function () {
      var f = form(); if (!f.modules.length) delete f.modules;
      var r = Core.entitlementsBody(f);
      if (r.problems.length) { status(r.problems.join(' '), 'error'); return; }
      run('Pushing the plan to ProEase+', function (onStatus) {
        return Conn.connectorFor(reg(), p, function (scope, mint, spec) { return plus(p, scope, mint, spec, onStatus); }).setEntitlements({ json: r.body }).then(function (res) {
          var e = Core.entitlementsResult(res).entitlements; var sum = summaries[p.Project_ID] || (summaries[p.Project_ID] = { counts: {}, history: [] }); sum.entitlements = e; return e;
        });
      }, function (e) { A.message(e ? 'Plan pushed. ' + Core.seatsLine(e) + '.' : 'Plan pushed.', 'success'); render(); });
    } });
    return card('Plan and seats', 'Sets what the customer may use in ' + NAME + ': tier, seats, branches, plan and modules. Only the fields you fill in are sent. ProEase+ refuses seats below the number already in use and says so here.', [
      h('div', { class: 'project-fields' }, [h('label', null, ['Tier', tier]), h('label', null, ['Plan', plan]), h('label', null, seat), h('label', null, extra), h('label', null, branch),
        h('fieldset', { class: 'setup-addons' }, [h('legend', { text: 'Modules (optional)' })].concat(mods.map(function (m) { return h('label', { class: 'pay-check' }, [m.box, m.id.toUpperCase()]); })))]),
      plans.length ? h('label', null, ['Plans tab', pick]) : null,
      h('div', { class: 'setup-inline' }, [read, go]), out]);
  }

  /* --- timeline --- */
  function timelineCard(p) {
    var items = timeline(p).slice().reverse();
    return card('Timeline', null, [items.length ? h('ul', { class: 'setup-timeline' }, items.map(function (e) { return h('li', null, [h('span', { text: when(e.at) }), h('strong', { text: e.who || '' }), ' ' + (e.what || '')]); })) : h('div', { class: 'empty', text: 'Nothing yet.' })]);
  }

  /* ------------------------------ wiring ------------------------------ */
  document.addEventListener('DOMContentLoaded', function () {
    A = window.ProEaseAdmin;
    if (!A || !Core) return;
    el('setup-new').addEventListener('click', function () { openApprove(''); });
    el('setup-approve-cancel').addEventListener('click', function () { el('setup-approve-form').hidden = true; });
    el('setup-approve-form').addEventListener('submit', submitApprove);
    el('setup-quote').addEventListener('change', syncApprove);
    el('setup-product').addEventListener('change', function () { el('setup-product').dataset.touched = '1'; });
    el('setup-project').addEventListener('change', function () { var ex = (S().projects || []).filter(function (p) { return p.Project_ID === el('setup-project').value; })[0]; if (ex) el('setup-name').value = ex.Project_Name; });
    el('setup-months').addEventListener('input', syncTarget); el('setup-start').addEventListener('input', syncTarget);
  });
  document.addEventListener('proease:data', function () { if (A && A.isOwner()) { if (selected && !project()) selected = ''; render(); summariesForOverview(); } });
  window.ProEaseSetupSelected = function () { return selected; };
  window.ProEaseSetupSeats = function (id) { return summaries[id] && summaries[id].entitlements || null; };
  window.ProEaseSetupSeatFlag = function (id) { return summaries[id] ? { over: !!summaries[id].overSeatLimit, by: summaries[id].overBy || 0 } : null; };
  document.addEventListener('proease:signout', function () { selected = ''; templates = {}; templateErrors = {}; previews = {}; picked = {}; summaries = {}; summaryAsked = {}; oneTime = {}; ticks = {}; if (el('setup-detail')) { el('setup-detail').textContent = ''; el('setup-list').textContent = ''; } });
  window.ProEaseSetup = {
    open: function (projectId) {
      var proj = (S().projects || []).filter(function (p) { return p.Project_ID === projectId; })[0];
      A.showView('setup');
      if (proj && proj.Project_Code) open(projectId); else if (proj) openApprove(projectId);
    }
  };
})();

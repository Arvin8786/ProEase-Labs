/* ProEase Labs admin - "Customer setup" tab (owner only).
   The sheet script keeps the project code, stage, checklist, timeline and import log (counts, dates, outcomes).
   It also hands out a short-lived signed token for one project and one scope. This page then calls ProEase+ directly:
   create company, list templates, preview and apply a master file, mark ready. Files, rows, error text and company
   details stay in this page's memory and go to ProEase+ only. They are never sent to the sheet script. */
(function () {
  'use strict';
  var Core = window.SetupCore, A = null;
  var selected = '', busy = false, templates = {}, templateErrors = {}, previews = {}, picked = {};
  var MAX_FILE = 10 * 1024 * 1024;

  /* ------------------------------ small helpers ------------------------------ */
  function el(id) { return document.getElementById(id); }
  /** h('div', { class: 'x', onclick: fn, disabled: true }, ['text', node]) - text is always set as text, never as HTML. */
  function h(tag, attrs, kids) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v === false || v == null) return;
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.indexOf('on') === 0) n.addEventListener(k.slice(2), v);
      else if (k === 'value') n.value = v;
      else if (k === 'checked' || k === 'disabled' || k === 'hidden' || k === 'selected') { if (v) n[k] = true; }
      else n.setAttribute(k, v === true ? '' : v);
    });
    [].concat(kids == null ? [] : kids).forEach(function (c) { if (c == null || c === false) return; n.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c); });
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
      return sheet('adminSetupApprove', { quoteId: el('setup-quote').value, projectId: el('setup-project').value, projectName: el('setup-name').value, intakeId: el('setup-intake').value, months: el('setup-months').value, startDate: el('setup-start').value, targetDate: el('setup-target').value });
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
    var box = el('setup-detail'); box.textContent = '';
    var p = project();
    if (!p) { box.appendChild(h('div', { class: 'empty', text: 'Select a project, or approve a paid quotation to start one.' })); return; }
    var q = quoteOf(p);
    box.appendChild(h('div', { class: 'project-card-top' }, [h('h3', { text: (p.Project_Name || '') + ' · ' + p.Project_Code }), h('span', { class: 'badge ' + (p.Setup_Status === 'Ready' ? 'live' : p.Setup_Status === 'Setup' ? 'quoted' : 'new'), text: p.Setup_Status || 'Approved' })]));
    box.appendChild(h('div', { class: 'intake-facts' }, [
      fact('Stage', p.Setup_Stage), fact('Target date', day(p.Target_Date) + (p.Setup_Months ? ' (' + p.Setup_Months + ' months)' : '')), fact('Quotation', p.Quote_ID + (q ? ' · ' + (q.Payment_Status || 'unpaid') : '')),
      fact('Fill-up form', p.Intake_ID), fact('ProEase+ company', p.ProEasePlus_Company_ID || 'Not created yet'), fact('Approved', (p.Approved_By ? p.Approved_By + ', ' : '') + (timeline(p)[0] ? when(timeline(p)[0].at) : ''))
    ]));
    box.appendChild(detailsCard(p));
    box.appendChild(stagesCard(p));
    box.appendChild(companyCard(p));
    box.appendChild(filesCard(p));
    box.appendChild(historyCard(p));
    box.appendChild(readyCard(p, q));
    box.appendChild(timelineCard(p));
  }

  /* --- address, duration, target date --- */
  function detailsCard(p) {
    var months = h('input', { type: 'number', min: '0.5', max: '36', step: '0.5', value: p.Setup_Months || '', id: 'sd-months' });
    var target = h('input', { type: 'date', value: String(p.Target_Date || '').replace(/^'/, '').slice(0, 10), id: 'sd-target' });
    var url = h('input', { type: 'url', inputmode: 'url', placeholder: 'https://proease-plus.onrender.com', value: p.ProEasePlus_URL || '', maxlength: '300', id: 'sd-url' });
    var form = h('form', { class: 'setup-inline', onsubmit: function (ev) {
      ev.preventDefault();
      var data = { projectId: p.Project_ID, baseUrl: url.value };
      if (months.value !== String(p.Setup_Months || '')) data.months = months.value;
      if (target.value && target.value !== String(p.Target_Date || '').replace(/^'/, '').slice(0, 10)) data.targetDate = target.value;
      run('Saving', function () { return sheet('adminSetupUpdate', data); }, function (r) { A.message(r.message, 'success'); reload(); });
    } }, [
      h('label', null, ['Estimated duration (months)', months]), h('label', null, ['Target date', target]),
      h('label', { class: 'wide' }, ['ProEase+ server address (blank uses proeaseplus_base_url from Company_Profile)', url]),
      h('button', { class: 'button small ghost', type: 'submit', text: 'Save' })
    ]);
    return card('Plan', 'Changing the duration moves the target date unless you set the date yourself.', [form]);
  }

  /* --- stages --- */
  function stagesCard(p) {
    var idx = Core.STAGES.indexOf(p.Setup_Stage);
    var bar = h('ol', { class: 'setup-stages' }, Core.STAGES.map(function (s, i) { return h('li', { class: i < idx ? 'done' : i === idx ? 'current' : '', text: s }); }));
    var select = h('select', { 'aria-label': 'Move to stage' }, Core.STAGES.map(function (s) {
      var why = Core.stageProblem(p, s);
      return h('option', { value: s, text: s + (why && s !== p.Setup_Stage ? ' (not yet)' : ''), disabled: !!why && s !== p.Setup_Stage, title: why || '' });
    }));
    select.value = p.Setup_Stage;
    var note = h('input', { maxlength: '200', placeholder: 'Note (optional)', 'aria-label': 'Note for the timeline' });
    var hint = h('p', { class: 'muted', text: p.Setup_Status === 'Ready' ? 'This company is ready for the customer. To move back before Go-live, set it back to Setup first.' : 'Data import and later stages need the ProEase+ company. Go-live and Handover are reached with "Ready for customer".' });
    var go = h('button', { type: 'button', class: 'button small primary', text: 'Move stage', onclick: function () {
      var why = Core.stageProblem(p, select.value);
      if (why) { status(why, 'error'); return; }
      run('Moving to ' + select.value, function () { return sheet('adminSetupStage', { projectId: p.Project_ID, stage: select.value, note: note.value }); }, function (r) { A.message(r.message, 'success'); reload(); });
    } });
    return card('Stage', null, [bar, h('div', { class: 'setup-inline' }, [select, note, go]), hint]);
  }

  /* --- company --- */
  function companyCard(p) {
    if (p.ProEasePlus_Company_ID) return card('ProEase+ company', 'Created. Master files below go into this company.', [h('p', null, ['Company ID ', h('code', { text: p.ProEasePlus_Company_ID })])]);
    return card('ProEase+ company', 'Fills from the fill-up form and the quotation. You can edit everything before it is sent.', [
      h('button', { type: 'button', class: 'button primary', text: 'Create ProEase+ company', onclick: function () { openCompany(p); } }),
      h('p', { class: 'muted', text: 'The details go straight from this page to ProEase+. Labs keeps only the company ID.' })
    ]);
  }
  var COMPANY_FIELDS = [
    ['name', 'Business name', 'text', 1], ['registrationNo', 'Registration number', 'text'], ['country', 'Country', 'text'], ['industry', 'Industry', 'text'],
    ['scope', 'ProEase+ scope (ERP, HRM or Both)', 'text'], ['businessSetup', 'Business set-up', 'text'], ['staffCount', 'Staff', 'text'], ['outlets', 'Outlets', 'text'],
    ['staffIdFormat', 'Staff ID format', 'text'], ['currency', 'Currency', 'text'],
    ['ownerName', 'Owner name', 'text', 1], ['ownerEmail', 'Owner email (the invitation goes here)', 'email', 1], ['ownerPhone', 'Owner phone / WhatsApp', 'text'],
    ['address', 'Business address', 'textarea'], ['modules', 'Modules (separate with | )', 'textarea'], ['plan', 'What was quoted', 'textarea']
  ];
  function openCompany(p) {
    var q = quoteOf(p), intake = intakeOf(p), answers = intake ? (json(intake.Answers_JSON, {}).answers || {}) : {};
    var values = Core.prefillCompany(answers, q || {}, p); values.modules = values.modules.join(' | ');
    var dlg = el('setup-company-dialog'); dlg.textContent = '';
    var inputs = {}, result = h('div', { class: 'setup-result', hidden: true, 'aria-live': 'polite' }), problems = h('p', { class: 'setup-problems', hidden: true });
    var fields = h('div', { class: 'project-fields' }, COMPANY_FIELDS.map(function (f) {
      var input = f[2] === 'textarea' ? h('textarea', { rows: '2', maxlength: '1000' }) : h('input', { type: f[2], maxlength: '300' });
      input.value = values[f[0]] == null ? '' : values[f[0]]; inputs[f[0]] = input;
      return h('label', { class: f[2] === 'textarea' ? 'project-notes' : '' }, [f[1] + (f[3] ? ' *' : ''), input]);
    }));
    var created = null;
    var create = h('button', { type: 'submit', class: 'button primary', text: 'Create company' });
    function read() { var o = {}; Object.keys(inputs).forEach(function (k) { o[k] = inputs[k].value; }); o.quoteNo = values.quoteNo; o.quoteTotal = values.quoteTotal; return o; }
    function record(id) { return sheet('adminSetupCompanyDone', { projectId: p.Project_ID, companyId: id }); }
    function showResult(data, id, saved) {
      result.hidden = false; result.textContent = '';
      result.appendChild(h('h4', { text: saved ? 'Company created' : 'Company created in ProEase+, but not saved here yet' }));
      result.appendChild(h('p', null, ['Company ID ', h('code', { text: id }), saved ? '. Saved on the project; status is now Setup.' : '.']));
      var text = ''; try { text = JSON.stringify(data, null, 2); } catch (e) { text = ''; }
      if (text && text !== '{}') { result.appendChild(h('p', { class: 'muted', text: 'ProEase+ answered (shown here only, not stored):' })); result.appendChild(h('pre', { text: text.slice(0, 3000) + (text.length > 3000 ? '\n…' : '') })); }
      if (!saved) result.appendChild(h('button', { type: 'button', class: 'button small primary', text: 'Save the company ID', onclick: function () { run('Saving the company ID', function () { return record(id); }, function () { showResult(data, id, true); reload(); }); } }));
    }
    var form = h('form', { class: 'setup-company-form', onsubmit: function (ev) {
      ev.preventDefault();
      var f = read(), why = Core.companyProblems(f);
      problems.hidden = !why.length; problems.textContent = why.join(' ');
      if (why.length || created) return;
      var payload = Core.buildCompanyPayload(f, p.Project_Code);
      run('Creating the ProEase+ company', function (onStatus) {
        return plus(p, 'company.create', {}, { path: Core.API.company, method: 'POST', json: payload }, onStatus).then(function (r) {
          var id = Core.companyIdFrom(r.data);
          if (!id) { var e = new Error('ProEase+ created the company but did not return a company ID. Check ProEase+ before trying again.'); e.noRetry = true; throw e; }
          created = { id: id, data: r.data };
          return record(id).then(function () { showResult(r.data, id, true); create.hidden = true; }, function (err) { showResult(r.data, id, false); err.noRetry = true; err.message = 'The company exists in ProEase+, but Labs could not save its ID (' + err.message + '). Use "Save the company ID" below. Do not create it again.'; throw err; });
        }, function (err) {
          // 409 with an ID: ProEase+ already has this project's company (a retry after a lost answer). Offer to link it.
          var id = err && err.status === 409 ? Core.companyIdFrom(err.data) : '';
          if (!id) throw err;
          if (!window.confirm('ProEase+ already has a company for ' + p.Project_Code + ' (ID ' + id + '). Link it to this project?')) throw err;
          return record(id).then(function () { created = { id: id }; showResult(err.data, id, true); create.hidden = true; });
        });
      }, function () { reload(); });
    } }, [
      h('p', { class: 'muted', text: 'From ' + (intake ? 'fill-up form ' + intake.Intake_ID : 'no fill-up form') + (q ? ' and quotation ' + q.Quote_ID : '') + '. Check each line; this is what ProEase+ will be given.' }),
      fields, problems, result,
      h('div', { class: 'project-actions' }, [create, h('button', { type: 'button', class: 'button ghost', text: 'Close', onclick: function () { dlg.close(); } })])
    ]);
    dlg.appendChild(h('div', { class: 'document-dialog-head' }, [h('div', null, [h('span', { class: 'section-kicker', text: 'PROEASE+' }), h('h2', { id: 'setup-company-title', text: 'Create ProEase+ company' })]), h('button', { type: 'button', class: 'button ghost small', text: 'Close', onclick: function () { dlg.close(); } })]));
    dlg.appendChild(h('div', { class: 'setup-dialog-body' }, [form]));
    dlg.showModal();
  }

  /* --- master files --- */
  function filesCard(p) {
    var rows = checklist(p), byKey = {}; rows.forEach(function (r) { byKey[r.key] = r; });
    var loaded = templates[p.Project_ID], list = [];
    (loaded || []).forEach(function (t) { list.push({ key: t.key, name: t.name, tpl: t, row: byKey[t.key] || { key: t.key, name: t.name, status: 'Not sent' } }); });
    rows.forEach(function (r) { if (!(loaded || []).some(function (t) { return t.key === r.key; })) list.push({ key: r.key, name: r.name || r.key, tpl: { key: r.key, name: r.name || r.key }, row: r }); });
    var bar = h('div', { class: 'setup-inline' }, [
      h('button', { type: 'button', class: 'button small ' + (loaded ? 'ghost' : 'primary'), text: loaded ? 'Refresh template list' : 'Load blank templates', onclick: function () { loadTemplates(p); } }),
      loaded && loaded.length ? h('button', { type: 'button', class: 'button small ghost', text: 'Download all', onclick: function () { downloadAll(p, loaded); } }) : null
    ]);
    var kids = [bar];
    if (templateErrors[p.Project_ID]) kids.push(h('p', { class: 'setup-problems', text: templateErrors[p.Project_ID] }));
    kids.push(h('p', { class: 'muted', text: 'The template list always comes from the current ProEase+ version. Download the blanks, send them to the customer by email or WhatsApp, then mark each one Sent. Choose the filled files when they come back.' }));
    if (!list.length) kids.push(h('div', { class: 'empty', text: 'Load the blank templates to start the checklist.' }));
    list.forEach(function (x) { kids.push(fileRow(p, x)); });
    return card('Master files', 'Data import checklist', kids);
  }
  function loadTemplates(p) {
    templateErrors[p.Project_ID] = '';
    run('Loading the template list', function (onStatus) {
      return plus(p, 'templates.read', {}, { path: Core.API.templates, retries5xx: 2 }, onStatus).then(function (r) {
        var list = Core.normaliseTemplates(r.data);
        if (!list.length) throw new Error('ProEase+ returned no templates.');
        templates[p.Project_ID] = list;
      });
    }, render);
  }
  function download(p, tpl, onStatus) {
    return plus(p, 'templates.read', {}, function (t) { return { url: Core.templateUrl(t.baseUrl, tpl), blob: true, retries5xx: 2 }; }, onStatus).then(function (r) {
      saveBlob(r.data, Core.safeFilename(tpl.filename, Core.safeFilename(tpl.key, 'template') + '.xlsx'));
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
  function fileRow(p, x) {
    var row = x.row, tpl = x.tpl, k = key(p, tpl.key), auto = row.status === 'Previewed' || row.status === 'Imported';
    var select = h('select', { 'aria-label': 'Status of ' + x.name }, [].concat(auto ? [opt(row.status, row.status + ' (automatic)', { disabled: true })] : [], ['Not sent', 'Sent', 'Received'].concat(row.status === 'Imported' || row.status === 'Checked' ? ['Checked'] : []).map(function (s) { return opt(s, s); })));
    select.value = row.status || 'Not sent';
    select.addEventListener('change', function () { if (select.value !== row.status) setFile(p, tpl, { status: select.value }); });
    var note = h('input', { maxlength: '200', value: row.note || '', placeholder: 'Note (no customer data)', 'aria-label': 'Note for ' + x.name });
    note.addEventListener('change', function () { if (note.value !== (row.note || '')) setFile(p, tpl, { note: note.value }); });
    var dates = [['Sent', row.sentAt], ['Received', row.receivedAt], ['Previewed', row.previewedAt], ['Imported', row.importedAt], ['Checked', row.checkedAt]].filter(function (d) { return d[1]; })
      .map(function (d) { return d[0] + ' ' + day(d[1]); }).join(' · ');
    var head = h('div', { class: 'setup-file-head' }, [
      h('div', null, [h('strong', { text: x.name }), h('small', { text: x.key !== x.name ? x.key : '' })]),
      h('span', { class: 'badge ' + (row.status === 'Imported' || row.status === 'Checked' ? 'live' : row.status === 'Previewed' ? 'quoted' : 'new'), text: row.status || 'Not sent' })
    ]);
    var controls = h('div', { class: 'setup-inline' }, [select, note]);
    if (templates[p.Project_ID]) controls.appendChild(h('button', { type: 'button', class: 'button small ghost', text: 'Download blank', onclick: function () { run('Downloading ' + x.name, function (s) { return download(p, tpl, s); }); } }));
    var box = h('article', { class: 'setup-file' }, [head, dates ? h('p', { class: 'muted', text: dates }) : null, controls]);
    // upload, preview, apply
    var chosen = picked[k], pv = previews[k];
    var input = h('input', { type: 'file', accept: '.xlsx,.xls,.csv', 'aria-label': 'Filled file for ' + x.name, disabled: !p.ProEasePlus_Company_ID });
    input.addEventListener('change', function () {
      var f = input.files && input.files[0]; delete previews[k];
      if (f && f.size > MAX_FILE) { status('That file is ' + size(f.size) + '. Files over 10 MB are not accepted here.', 'error'); input.value = ''; delete picked[k]; render(); return; }
      if (f) picked[k] = f; else delete picked[k];
      render();
    });
    var previewBtn = h('button', { type: 'button', class: 'button small primary', text: 'Preview', disabled: !chosen || !p.ProEasePlus_Company_ID, onclick: function () { preview(p, tpl, chosen); } });
    var up = h('div', { class: 'setup-inline' }, [input, previewBtn, chosen ? h('small', { class: 'muted', text: chosen.name + ' · ' + size(chosen.size) }) : null]);
    if (!p.ProEasePlus_Company_ID) up.appendChild(h('small', { class: 'muted', text: 'Create the ProEase+ company first.' }));
    box.appendChild(up);
    if (pv) box.appendChild(previewPanel(p, tpl, pv));
    return box;
  }

  function preview(p, tpl, file) {
    var k = key(p, tpl.key);
    run('Previewing ' + tpl.name, function (onStatus) {
      return plus(p, 'import.preview', { template: tpl.key }, function () {
        var form = new FormData(); form.append('companyId', p.ProEasePlus_Company_ID); form.append('template', tpl.key); form.append('file', file, file.name);
        return { path: Core.API.preview, method: 'POST', form: form, retries5xx: 2 };
      }, onStatus).then(function (r) {
        var summary = Core.summarisePreview(r.data);
        previews[k] = { summary: summary, conf: { warnings: false, overwrite: false }, file: file };
        // Only the four counts leave this page for the sheet. Rows, messages and file names stay here.
        return sheet('adminSetupRecord', { projectId: p.Project_ID, template: tpl.key, name: tpl.name, kind: 'preview', counts: summary.counts });
      });
    }, function () { reload(); });
  }
  function tile(label, n, cls) { return h('div', { class: 'setup-tile ' + (cls || '') }, [h('span', { text: label }), h('strong', { text: String(n) })]); }
  function issues(title, list, cls) {
    if (!list.length) return null;
    var shown = list.slice(0, 50);
    return h('details', { class: 'setup-issues ' + cls, open: cls === 'error' ? 'open' : null }, [h('summary', { text: title + ' (' + list.length + ')' }),
      h('ul', null, shown.map(function (i) { return h('li', { text: [i.row ? 'Row ' + i.row : '', i.column, i.message].filter(Boolean).join(' · ') }); }).concat(list.length > 50 ? [h('li', { text: '… and ' + (list.length - 50) + ' more. The error report has them all.' })] : []))]);
  }
  function previewPanel(p, tpl, pv) {
    var c = pv.summary.counts, panel = h('div', { class: 'setup-preview' });
    function draw() {
      panel.textContent = '';
      var gate = Core.applyGate(pv.summary, pv.conf);
      panel.appendChild(h('div', { class: 'setup-tiles' }, [tile('Rows to add', c.add), tile('Rows to overwrite', c.overwrite, c.overwrite ? 'warn' : ''), tile('Errors', c.errors, c.errors ? 'bad' : ''), tile('Warnings', c.warnings, c.warnings ? 'warn' : '')]));
      [issues('Errors', pv.summary.errors, 'error'), issues('Warnings', pv.summary.warnings, 'warning')].forEach(function (n) { if (n) panel.appendChild(n); });
      if (c.errors || c.warnings) panel.appendChild(h('button', { type: 'button', class: 'button small ghost', text: 'Download error report', onclick: function () { saveBlob(new Blob([Core.errorReportCsv(pv.summary, tpl.name)], { type: 'text/csv;charset=utf-8' }), Core.safeFilename(tpl.key, 'template') + '-error-report.csv'); } }));
      if (gate.needsWarningConfirm) panel.appendChild(h('label', { class: 'pay-check' }, [h('input', { type: 'checkbox', checked: pv.conf.warnings, onchange: function (e) { pv.conf.warnings = e.target.checked; draw(); } }), 'I have read the ' + c.warnings + ' warning(s) and want to go on']));
      if (gate.needsOverwriteConfirm) panel.appendChild(h('label', { class: 'pay-check' }, [h('input', { type: 'checkbox', checked: pv.conf.overwrite, onchange: function (e) { pv.conf.overwrite = e.target.checked; draw(); } }), 'I understand ' + c.overwrite + ' existing row(s) in ProEase+ will be overwritten']));
      panel.appendChild(h('div', { class: 'setup-inline' }, [
        h('button', { type: 'button', class: 'button small primary', text: 'Apply import', disabled: !gate.canApply, onclick: function () { apply(p, tpl, pv); } }),
        gate.canApply ? null : h('small', { class: 'muted', text: gate.reasons.join(' ') })
      ]));
    }
    draw(); return panel;
  }
  function apply(p, tpl, pv) {
    var gate = Core.applyGate(pv.summary, pv.conf), k = key(p, tpl.key);
    if (!gate.canApply) return;
    if (pv.summary.counts.overwrite > 0 && !window.confirm('Overwrite ' + pv.summary.counts.overwrite + ' existing row(s) in ProEase+ for "' + tpl.name + '"?\n\nLabs cannot undo this.')) return;
    var sent = false, answer = null;
    function record(outcome) { return sheet('adminSetupRecord', { projectId: p.Project_ID, template: tpl.key, name: tpl.name, kind: 'apply', outcome: outcome, confirmWarnings: pv.conf.warnings, confirmOverwrite: pv.conf.overwrite }); }
    run('Importing ' + tpl.name, function (onStatus) {
      return plus(p, 'import.apply', { template: tpl.key, confirmWarnings: pv.conf.warnings, confirmOverwrite: pv.conf.overwrite }, function () {
        sent = true;
        var form = new FormData(); form.append('companyId', p.ProEasePlus_Company_ID); form.append('template', tpl.key); form.append('file', pv.file, pv.file.name);
        form.append('confirmWarnings', String(pv.conf.warnings)); form.append('confirmOverwrite', String(pv.conf.overwrite));
        return { path: Core.API.apply, method: 'POST', form: form };
      }, onStatus).then(function (r) {
        answer = r.data;
        return record('applied').catch(function (e) { e.noRetry = true; e.message = 'The import went through in ProEase+, but Labs could not save the result (' + e.message + '). Do not apply it again. Sync, then preview the file to check.'; throw e; });
      }, function (err) {
        if (!sent || err.waking) throw err;   // nothing reached ProEase+: the preview is still valid, Retry is safe
        // It reached ProEase+. The answer decides what we log; either way a new preview is needed before another apply.
        var outcome = err.status ? 'failed' : 'unknown';
        err.noRetry = true;
        err.message += outcome === 'unknown' ? ' The result is not known: preview the file again. Rows that were already imported will show as rows to overwrite.' : ' Nothing was recorded as imported. Preview the file again before trying once more.';
        delete previews[k];
        function failed() { render(); reload(); throw err; }
        return record(outcome).then(failed, failed);
      });
    }, function () {
      var done = answer ? Core.summarisePreview(answer).counts : null;
      delete previews[k]; delete picked[k];
      A.message('Imported "' + tpl.name + '"' + (done && (done.add || done.overwrite) ? ': ' + done.add + ' added, ' + done.overwrite + ' overwritten.' : '.'), 'success');
      reload();
    });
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
  function statusChange(p, to, checklistTicks) {
    function record() { return sheet('adminSetupStatusDone', { projectId: p.Project_ID, status: to }); }
    run(to === 'ready' ? 'Marking ready in ProEase+' : 'Setting back to Setup in ProEase+', function (onStatus) {
      return plus(p, 'company.status', { status: to, checklist: checklistTicks }, { path: Core.API.status, method: 'POST', json: { companyId: p.ProEasePlus_Company_ID, status: to } }, onStatus).then(function () {
        return record();
      });
    }, function (r) { A.message(r.message, 'success'); delete ticks[p.Project_ID]; reload(); });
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
    el('setup-project').addEventListener('change', function () { var ex = (S().projects || []).filter(function (p) { return p.Project_ID === el('setup-project').value; })[0]; if (ex) el('setup-name').value = ex.Project_Name; });
    el('setup-months').addEventListener('input', syncTarget); el('setup-start').addEventListener('input', syncTarget);
  });
  document.addEventListener('proease:data', function () { if (A && A.isOwner()) { if (selected && !project()) selected = ''; render(); } });
  document.addEventListener('proease:signout', function () { selected = ''; templates = {}; templateErrors = {}; previews = {}; picked = {}; ticks = {}; if (el('setup-detail')) { el('setup-detail').textContent = ''; el('setup-list').textContent = ''; } });
  window.ProEaseSetup = {
    open: function (projectId) {
      var proj = (S().projects || []).filter(function (p) { return p.Project_ID === projectId; })[0];
      A.showView('setup');
      if (proj && proj.Project_Code) open(projectId); else if (proj) openApprove(projectId);
    }
  };
})();

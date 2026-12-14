/* ProEase Labs admin – "ProEase+" tab.
 * Creates client companies in ProEase+ from their Labs project, adds the superadmins who may sign in, and uploads the
 * master file that sets up the client's business. Every request goes through this site's Apps Script (adminPlusCall),
 * which signs it for ProEase+ (apps-script/ProEasePlus.gs). The browser holds only the ProEase Labs owner session. */
(function () {
  'use strict';
  var MAX_FILE = 6 * 1024 * 1024;
  var SHEET_ORDER = ['Company', 'Branches', 'Users', 'Staff', 'Products', 'Customers', 'Suppliers', 'Leave balances', 'Opening stock', 'Document expiry dates'];
  var els = {}, companies = [], loaded = false, busy = false, polls = {};

  function admin() { return window.ProEaseAdmin; }
  function $(id) { return document.getElementById(id); }
  function make(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function clean(m) { return String(m || 'ProEase+ did not answer.').replace(/^\[[A-Z_]+\]\s*/, ''); }

  function call(method, args) {
    return admin().post('adminPlusCall', { method: method, args: args || {} })
      .then(function (r) { return r.value; }, function (err) { throw new Error(clean(err && err.message)); });
  }
  function setStatus(text, tone) { els.status.textContent = text; els.status.className = 'bijak-status' + (tone ? ' ' + tone : ''); }
  function say(text, tone) {
    els.message.hidden = !text;
    els.message.textContent = text || '';
    els.message.className = 'plus-message' + (tone ? ' ' + tone : '');
    if (text) els.message.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  function showEmpty(title, body, steps) {
    els.empty.hidden = false; els.empty.innerHTML = '';
    els.empty.appendChild(make('h3', '', title));
    els.empty.appendChild(make('p', '', body));
    if (steps && steps.length) { var ol = make('ol'); steps.forEach(function (s) { ol.appendChild(make('li', '', s)); }); els.empty.appendChild(ol); }
  }

  /* ---------------- connect and list ---------------- */
  function open(force) {
    if (!admin() || !admin().isOwner() || busy) return;
    if (loaded && !force) return;
    busy = true;
    els.empty.hidden = true;
    setStatus('Connecting…', 'busy');
    admin().post('adminPlusStatus', {})
      .then(function () { return call('listCompanies'); })
      .then(function (list) {
        companies = Array.isArray(list) ? list : [];
        loaded = true;
        els.host.hidden = false; els.newBtn.hidden = false;
        setStatus('Connected', 'ok');
        renderList();
      })
      .catch(function (err) {
        var raw = String(err && err.message);
        setStatus('Not connected', 'error');
        els.host.hidden = true; els.newBtn.hidden = true;
        if (/Unknown admin action|FORBIDDEN|not connected yet|not connected to ProEase Labs|signature does not match|does not have the ProEase Labs connection/i.test(raw)) {
          var steps = [
            'In this Google Sheet: ProEase CMS > ProEase+: connect. Copy the key it shows.',
            'In Render: proease-plus > Environment > add LABS_BRIDGE_SECRET with that key and save. Render restarts ProEase+.',
            'Come back here and press Reload.'
          ];
          if (/Unknown admin action|FORBIDDEN/i.test(raw)) steps.unshift('In this sheet\'s Apps Script: add ProEasePlus.gs and the updated Code.gs, then deploy a new version.');
          if (/does not have the ProEase Labs connection/i.test(raw)) steps.unshift('Deploy the latest ProEase+ on Render (Manual Deploy > Deploy latest commit).');
          showEmpty('Connect ProEase+', 'The ProEase+ tab works once this sheet and ProEase+ share a connection key. ' + clean(raw), steps);
        } else {
          showEmpty('ProEase+ is not reachable', clean(raw) + ' Nothing was changed.', null);
        }
      })
      .then(function () { busy = false; });
  }

  function renderList() {
    var list = els.list; list.innerHTML = '';
    if (!companies.length) {
      list.appendChild(make('div', 'empty', 'No ProEase+ companies yet. Press + New company to set up the first client.'));
      return;
    }
    companies.slice().sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); }).forEach(function (c) { list.appendChild(card(c)); });
  }

  function fact(dl, label, value) { dl.appendChild(make('dt', '', label)); dl.appendChild(make('dd', '', value || '—')); }

  function card(c) {
    var box = make('article', 'plus-card'); box.setAttribute('data-company', c.companyId);
    var top = make('div', 'plus-card-top');
    var title = make('div'); title.appendChild(make('h3', '', c.name || 'Unnamed company'));
    title.appendChild(make('p', 'plus-code', 'Labs project ' + (c.labsProjectCode || '—')));
    top.appendChild(title);
    top.appendChild(make('span', 'badge', ({ both: 'ERP and HR', erp: 'ERP', hrm: 'HR', trial: 'Trial' })[c.plan] || c.plan || 'Plan not set'));
    box.appendChild(top);
    var dl = make('dl', 'plus-facts');
    fact(dl, 'Country', c.country === 'MY' ? 'Malaysia' : c.country === 'SG' ? 'Singapore' : c.country);
    fact(dl, 'Branches allowed', String(c.branchLimit || 0));
    box.appendChild(dl);

    var admins = make('div', 'plus-admins-list');
    admins.appendChild(make('h4', '', 'Superadmins'));
    (c.superadmins || []).forEach(function (s) {
      var row = make('div', 'plus-admin');
      var who = make('div');
      who.appendChild(make('strong', '', s.name || s.staffId));
      who.appendChild(make('span', '', (s.email || 'no email') + ' · ' + (s.role === 'owner' ? 'Owner' : 'Admin') + ' · ' + s.staffId));
      row.appendChild(who);
      row.appendChild(make('span', 'badge' + (s.signedIn ? ' live' : ''), s.signedIn ? 'Signed in' : 'Not signed in yet'));
      admins.appendChild(row);
    });
    box.appendChild(admins);

    var actions = make('div', 'plus-actions');
    var addBtn = make('button', 'button ghost small', '+ Add superadmin'); addBtn.type = 'button';
    var fileBtn = make('button', 'button primary small', 'Master file'); fileBtn.type = 'button';
    actions.appendChild(addBtn); actions.appendChild(fileBtn);
    box.appendChild(actions);

    var addForm = superadminForm(c); addForm.hidden = true; box.appendChild(addForm);
    var master = masterPanel(c); master.hidden = true; box.appendChild(master);
    addBtn.addEventListener('click', function () { addForm.hidden = !addForm.hidden; master.hidden = true; if (!addForm.hidden) addForm.querySelector('input').focus(); });
    fileBtn.addEventListener('click', function () { master.hidden = !master.hidden; addForm.hidden = true; });
    return box;
  }

  /* ---------------- new company ---------------- */
  function adminRow(first) {
    var row = make('div', 'plus-admin-row');
    var name = make('label', '', first ? 'Owner name' : 'Name'); var ni = make('input'); ni.maxLength = 120; ni.required = true; ni.autocomplete = 'off'; ni.className = 'plus-admin-name'; name.appendChild(ni);
    var mail = make('label', '', 'Google email'); var mi = make('input'); mi.type = 'email'; mi.maxLength = 200; mi.required = true; mi.autocomplete = 'off'; mi.spellcheck = false; mi.className = 'plus-admin-email'; mail.appendChild(mi);
    row.appendChild(name); row.appendChild(mail);
    if (!first) {
      var rm = make('button', 'button ghost small plus-remove', 'Remove'); rm.type = 'button';
      rm.addEventListener('click', function () { row.remove(); els.adminAdd.hidden = false; });
      row.appendChild(rm);
    }
    return row;
  }

  function fillProjects() {
    var sel = els.project; while (sel.options.length > 1) sel.remove(1);
    var used = {}; companies.forEach(function (c) { used[String(c.labsProjectCode || '').toUpperCase()] = true; });
    (admin().projects ? admin().projects() : []).forEach(function (p) {
      var code = String(p.Project_ID || '').toUpperCase();
      if (!code || !/^[A-Z0-9][A-Z0-9-]{1,39}$/.test(code) || used[code]) return;
      var o = make('option', '', (p.Project_Name || code) + ' (' + code + ')'); o.value = code; o.setAttribute('data-name', p.Project_Name || '');
      sel.appendChild(o);
    });
  }

  function openCreate() {
    els.form.reset();
    els.adminRows.innerHTML = ''; els.adminRows.appendChild(adminRow(true)); els.adminAdd.hidden = false;
    fillProjects();
    els.form.hidden = false; say('');
    els.project.focus();
  }

  function readAdmins(container) {
    var out = [];
    container.querySelectorAll('.plus-admin-row').forEach(function (r) {
      out.push({ name: r.querySelector('.plus-admin-name').value.trim(), email: r.querySelector('.plus-admin-email').value.trim().toLowerCase() });
    });
    return out;
  }
  var EMAIL = /^[^\s@/]{1,64}@[^\s@/]{1,190}\.[^\s@/]{2,}$/;

  function submitCreate(ev) {
    ev.preventDefault();
    var input = {
      labsProjectCode: els.code.value.trim().toUpperCase(), companyName: els.name.value.trim(), country: els.country.value,
      plan: els.plan.value, businessType: els.type.value, superadmins: readAdmins(els.adminRows)
    };
    if (!/^[A-Z0-9][A-Z0-9-]{1,39}$/.test(input.labsProjectCode)) return say('Give the Labs project code: 2 to 40 letters, numbers or dashes.', 'error');
    if (!input.companyName) return say('Give the company name.', 'error');
    for (var i = 0; i < input.superadmins.length; i++) {
      var s = input.superadmins[i];
      if (!s.name) return say('Give a name for every superadmin.', 'error');
      if (!EMAIL.test(s.email)) return say((s.email || 'An email') + ' is not a valid email address.', 'error');
    }
    var list = input.superadmins.map(function (s, n) { return (n === 0 ? 'Owner: ' : 'Admin: ') + s.name + ' <' + s.email + '>'; }).join('\n');
    if (!window.confirm('Create ' + input.companyName + ' in ProEase+ for Labs project ' + input.labsProjectCode + '?\n\nThese people will be able to sign in:\n' + list)) return;
    els.save.disabled = true; say('Creating the company…', 'busy');
    call('createCompany', input).then(function (r) {
      els.form.hidden = true;
      say(input.companyName + ' is set up in ProEase+ (company ' + r.companyId + '). Ask ' + input.superadmins[0].name + ' to open ProEase+ and continue with Google using ' + input.superadmins[0].email + '. Next, upload the master file from the company card.', 'ok');
      return refresh();
    }).catch(function (err) { say(clean(err && err.message) + ' Nothing was created.', 'error'); })
      .then(function () { els.save.disabled = false; });
  }

  function refresh() {
    return call('listCompanies').then(function (list) { companies = Array.isArray(list) ? list : []; renderList(); });
  }

  /* ---------------- add superadmin ---------------- */
  function superadminForm(c) {
    var f = make('form', 'plus-inline'); f.noValidate = true;
    f.appendChild(make('h4', '', 'Add a superadmin to ' + (c.name || 'this company')));
    var row = adminRow(false); row.querySelector('.plus-remove').remove(); f.appendChild(row);
    var go = make('button', 'button primary small', 'Add superadmin'); go.type = 'submit'; f.appendChild(go);
    f.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var a = readAdmins(f)[0];
      if (!a.name) return say('Give the superadmin\'s name.', 'error');
      if (!EMAIL.test(a.email)) return say((a.email || 'The email') + ' is not a valid email address.', 'error');
      if (!window.confirm('Let ' + a.name + ' <' + a.email + '> sign in to ' + c.name + ' as an admin with full access?')) return;
      go.disabled = true;
      call('addSuperadmin', { companyId: c.companyId, email: a.email, name: a.name }).then(function (r) {
        say(a.name + ' can now sign in to ' + c.name + ' with ' + a.email + ' (staff ID ' + r.staffId + ').', 'ok');
        return refresh();
      }).catch(function (err) { say(clean(err && err.message), 'error'); }).then(function () { go.disabled = false; });
    });
    return f;
  }

  /* ---------------- master file ---------------- */
  function download(name, base64) {
    var bin = atob(base64), bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    var url = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    var a = make('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }
  function readFile(file) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve(String(r.result).replace(/^data:[^,]*,/, '')); };
      r.onerror = function () { reject(new Error('The file could not be read.')); };
      r.readAsDataURL(file);
    });
  }

  function masterPanel(c) {
    var p = make('div', 'plus-master');
    p.appendChild(make('h4', '', 'Master file for ' + (c.name || 'this company')));
    p.appendChild(make('p', 'plus-help', 'Download the blank file, fill in the sheets you need and upload it. ProEase+ checks it first and saves nothing until you confirm. You can upload again later: new rows are added and known rows are updated.'));
    var steps = make('div', 'plus-master-steps');
    var dl = make('button', 'button ghost small', 'Download blank master file'); dl.type = 'button';
    var label = make('label', 'plus-file'); label.appendChild(make('span', '', 'Upload the filled file (.xlsx)'));
    var input = make('input'); input.type = 'file'; input.accept = '.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'; label.appendChild(input);
    steps.appendChild(dl); steps.appendChild(label);
    p.appendChild(steps);
    var out = make('div', 'plus-result'); p.appendChild(out);
    var file = null, base64 = '';

    dl.addEventListener('click', function () {
      dl.disabled = true;
      call('masterTemplate', { companyId: c.companyId }).then(function (r) { download(r.fileName, r.fileBase64); })
        .catch(function (err) { say(clean(err && err.message), 'error'); }).then(function () { dl.disabled = false; });
    });

    input.addEventListener('change', function () {
      file = input.files && input.files[0]; out.innerHTML = ''; base64 = '';
      if (!file) return;
      if (!/\.xlsx$/i.test(file.name)) { out.appendChild(make('p', 'plus-bad', 'Choose an Excel file that ends in .xlsx.')); return; }
      if (file.size > MAX_FILE) { out.appendChild(make('p', 'plus-bad', 'The file is larger than 6 MB. Split it into two uploads.')); return; }
      out.appendChild(make('p', 'plus-help', 'Checking ' + file.name + '…'));
      readFile(file).then(function (b64) {
        base64 = b64;
        return call('masterPreview', { companyId: c.companyId, fileBase64: b64, fileName: file.name });
      }).then(function (r) { showPreview(c, out, r, function () { apply(c, out, base64, file.name); }); })
        .catch(function (err) { out.innerHTML = ''; out.appendChild(make('p', 'plus-bad', clean(err && err.message))); });
    });
    return p;
  }

  function showPreview(c, out, r, onApply) {
    out.innerHTML = '';
    var counts = (r.counts || []).slice().sort(function (a, b) { return SHEET_ORDER.indexOf(a.sheet) - SHEET_ORDER.indexOf(b.sheet); })
      .filter(function (x) { return x.new || x.updated || x.unchanged || x.errors; });
    out.appendChild(make('p', r.ok ? 'plus-good' : 'plus-bad', r.ok
      ? 'The file is ready. Nothing has been saved yet.'
      : 'The file has ' + r.problemCount + ' problem' + (r.problemCount === 1 ? '' : 's') + '. Fix ' + (r.problemCount === 1 ? 'it' : 'them') + ' in Excel and upload again. Nothing was saved.'));
    if (counts.length) {
      var wrap = make('div', 'line-table-wrap'); var t = make('table', 'line-table plus-table');
      var head = make('tr'); ['Sheet', 'New', 'Updated', 'Same', 'Problems'].forEach(function (h) { head.appendChild(make('th', '', h)); });
      var thead = make('thead'); thead.appendChild(head); t.appendChild(thead);
      var tb = make('tbody');
      counts.forEach(function (x) {
        var tr = make('tr');
        [x.sheet, x.new, x.updated, x.unchanged, x.errors].forEach(function (v) { tr.appendChild(make('td', '', String(v))); });
        tb.appendChild(tr);
      });
      t.appendChild(tb); wrap.appendChild(t); out.appendChild(wrap);
    } else {
      out.appendChild(make('p', 'plus-help', 'The file has no rows filled in.'));
    }
    if (r.problems && r.problems.length) {
      var ul = make('ul', 'plus-problems');
      r.problems.forEach(function (pr) { ul.appendChild(make('li', '', pr.sheet + (pr.row ? ', row ' + pr.row : '') + (pr.column ? ', ' + pr.column : '') + ': ' + pr.message)); });
      out.appendChild(ul);
      if (r.problemCount > r.problems.length) out.appendChild(make('p', 'plus-help', 'The first ' + r.problems.length + ' problems are shown.'));
    }
    if (r.ok && counts.length) {
      if (r.signIns && r.signIns.length) out.appendChild(make('p', 'plus-help', r.signIns.length + ' new ' + (r.signIns.length === 1 ? 'person' : 'people') + ' will be able to sign in: ' + r.signIns.slice(0, 12).join(', ') + (r.signIns.length > 12 ? ' and ' + (r.signIns.length - 12) + ' more.' : '.')));
      var go = make('button', 'button primary', 'Set up ' + (c.name || 'this company') + ' from this file'); go.type = 'button';
      go.addEventListener('click', function () {
        if (!window.confirm('Save everything in this file to ' + c.name + ' in ProEase+? The people on the Users sheet will be able to sign in.')) return;
        go.disabled = true; onApply();
      });
      out.appendChild(go);
    }
  }

  function apply(c, out, base64, fileName) {
    var line = make('p', 'plus-help', 'Setting up… This can take a few minutes for a large file. You can stay on this page.');
    out.appendChild(line);
    call('masterApply', { companyId: c.companyId, fileBase64: base64, fileName: fileName }).then(function (r) {
      poll(c, out, line, r.importId, 0);
    }).catch(function (err) { line.className = 'plus-bad'; line.textContent = clean(err && err.message); });
  }

  function poll(c, out, line, importId, tries) {
    clearTimeout(polls[c.companyId]);
    polls[c.companyId] = setTimeout(function () {
      call('masterStatus', { companyId: c.companyId, importId: importId }).then(function (s) {
        if (s.status === 'applying') {
          line.textContent = 'Setting up… ' + (s.step ? 'Now on: ' + s.step + '.' : '');
          if (tries < 400) poll(c, out, line, importId, tries + 1);
          return;
        }
        var done = s.done || {};
        var parts = Object.keys(done).filter(function (k) { return done[k]; }).map(function (k) { return k === 'Company' ? 'company details' : k.toLowerCase() + ' ' + done[k]; });
        if (s.status === 'done') { line.className = 'plus-good'; line.textContent = c.name + ' is set up' + (parts.length ? ': ' + parts.join(', ') + '.' : '.'); }
        else if (s.status === 'done_with_problems') { line.className = 'plus-bad'; line.textContent = 'Set up, except ' + (s.failures || []).length + ' row(s) that could not be saved' + (parts.length ? ' (saved: ' + parts.join(', ') + ')' : '') + '.'; }
        else { line.className = 'plus-bad'; line.textContent = 'The set-up stopped: ' + (s.message || 'no reason given') + '. Upload the file again to finish; rows already saved are kept.'; }
        if (s.failures && s.failures.length) {
          var ul = make('ul', 'plus-problems');
          s.failures.forEach(function (f) { ul.appendChild(make('li', '', f.sheet + (f.row ? ', row ' + f.row : '') + ': ' + f.message)); });
          out.appendChild(ul);
        }
        if (done['Opening stock']) out.appendChild(make('p', 'plus-help', 'Opening stock is waiting in ProEase+ for a head-office storekeeper or superadmin to check and post it (Settings > Bulk upload).'));
        refresh();
      }).catch(function (err) {
        // A slow answer is not a failure: keep asking for a while.
        if (tries < 400) { line.textContent = 'Still setting up… (' + clean(err && err.message) + ')'; poll(c, out, line, importId, tries + 1); }
        else { line.className = 'plus-bad'; line.textContent = clean(err && err.message); }
      });
    }, tries ? 4000 : 2500);
  }

  /* ---------------- wiring ---------------- */
  function close() {
    Object.keys(polls).forEach(function (k) { clearTimeout(polls[k]); }); polls = {};
    loaded = false; companies = [];
    if (els.host) { els.host.hidden = true; els.list.innerHTML = ''; els.form.hidden = true; els.newBtn.hidden = true; }
    if (els.status) setStatus('Not loaded', '');
  }

  document.addEventListener('DOMContentLoaded', function () {
    els = {
      status: $('plus-status'), empty: $('plus-empty'), host: $('plus-host'), list: $('plus-list'), message: $('plus-message'),
      reload: $('plus-reload'), newBtn: $('plus-new'), form: $('plus-create-form'), cancel: $('plus-create-cancel'), save: $('plus-create-save'),
      project: $('plus-project'), code: $('plus-code'), name: $('plus-name'), country: $('plus-country'), plan: $('plus-plan'), type: $('plus-type'),
      adminRows: $('plus-admin-rows'), adminAdd: $('plus-admin-add')
    };
    if (!els.host) return;
    els.reload.addEventListener('click', function () { say(''); open(true); });
    els.newBtn.addEventListener('click', openCreate);
    els.cancel.addEventListener('click', function () { els.form.hidden = true; });
    els.form.addEventListener('submit', submitCreate);
    els.adminAdd.addEventListener('click', function () {
      els.adminRows.appendChild(adminRow(false));
      if (els.adminRows.children.length >= 5) els.adminAdd.hidden = true;
    });
    els.project.addEventListener('change', function () {
      var o = els.project.options[els.project.selectedIndex];
      if (!o || !o.value) return;
      els.code.value = o.value;
      if (!els.name.value.trim()) els.name.value = o.getAttribute('data-name') || '';
    });
  });
  document.addEventListener('proease:view', function (ev) { if (ev.detail && ev.detail.view === 'proeaseplus') open(false); });
  document.addEventListener('proease:signout', close);
})();

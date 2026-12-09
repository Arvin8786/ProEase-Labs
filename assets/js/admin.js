/* Private request inbox and quotation console. All privileged reads/writes are server-authenticated. */
(function () {
  'use strict';
  var config = window.PROEASE_CONFIG || {};
  var state = { token: '', role: '', adminVersion: 0, requests: [], products: [], projects: [], features: [], users: [], quotations: [], lines: [], quoteId: '', currency: 'MYR', previewUrl: '' };
  var loginWrap = document.getElementById('login-wrap');
  var workspace = document.getElementById('admin-workspace');
  var loginForm = document.getElementById('login-form');
  var loginNote = document.getElementById('login-note');
  var message = document.getElementById('app-message');
  var requestList = document.getElementById('request-list');
  var lineBody = document.getElementById('quote-lines');

  function numericAmount(value) {
    var normalized = String(value == null ? '' : value).replace(/,/g, '').replace(/[^0-9.\-]/g, '');
    var amount = Number(normalized);
    return isFinite(amount) ? amount : 0;
  }
  function fmt(amount) {
    return ((state.currency === 'MYR' || state.currency === 'RM') ? 'RM ' : state.currency + ' ') + numericAmount(amount).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function showMessage(text, kind) {
    message.textContent = text;
    message.className = 'banner' + (kind ? ' ' + kind : '');
    message.hidden = false;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  function setSyncStatus(text, kind) {
    var status = document.getElementById('sync-status');
    if (!status) return;
    status.textContent = text;
    status.className = 'sync-status' + (kind ? ' ' + kind : '');
  }
  function apiUrl() {
    if (!config.API_URL) throw new Error('The sheet web app URL is not connected yet. Deploy the Apps Script and set API_URL in assets/js/config.js.');
    return config.API_URL;
  }
  function post(action, data) {
    var payload = Object.assign({}, data || {}, { action: action });
    if (state.token && action !== 'adminLogin') payload.token = state.token;
    return fetch(apiUrl(), { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(payload) })
      .then(function (res) { if (!res.ok) throw new Error('Network error (' + res.status + ').'); return res.json(); })
      .then(function (result) {
        if (!result || !result.ok) {
          if (result && result.error === 'UNAUTHORIZED') { signOut(false); throw new Error('Your session expired. Please sign in again.'); }
          var errors = { ADMIN_NOT_CONFIGURED: 'Set the owner password from the ProEase CMS menu in the Google Sheet first.', TRY_LATER: 'Too many sign-in attempts. Try again in 15 minutes.', INVALID_LOGIN: 'The email or password was not accepted.', FORBIDDEN: 'This team account is read-only.', PASSWORD_CHANGE_REQUIRED: 'Change your temporary code to a private password to continue.', WEAK_PASSWORD: 'Choose a password with at least 12 characters.' };
          throw new Error(errors[result && result.error] || (result && result.message) || 'The request could not be completed.');
        }
        return result;
      });
  }
  function signOut(show) {
    state.token = '';
    state.role = '';
    sessionStorage.removeItem('proease_admin_session');
    sessionStorage.removeItem('proease_admin_role');
    sessionStorage.removeItem('proease_force_password_change');
    workspace.hidden = true;
    loginWrap.hidden = false;
    document.getElementById('owner-login-panel').hidden = false;
    document.getElementById('worker-login-panel').hidden = true;
    document.getElementById('worker-login-form').reset();
    document.getElementById('admin-password').value = '';
    if (show) loginNote.textContent = 'You have signed out.';
  }
  function applyRoleUi() {
    var owner = state.role === 'owner';
    document.querySelectorAll('[data-owner-only]').forEach(function (el) { el.hidden = !owner; });
    document.getElementById('new-project').hidden = !owner;
    document.getElementById('new-feature').hidden = !owner;
    document.getElementById('new-feature').disabled = !owner || state.adminVersion < 2;
    document.getElementById('quick-add-project').hidden = !owner;
    document.getElementById('change-password-button').hidden = owner;
    document.getElementById('signed-in-label').textContent = owner ? 'Owner workspace' : 'Worker · read only';
  }
  function showPasswordChange() {
    workspace.hidden = false;
    document.getElementById('workspace-content').hidden = true;
    document.getElementById('change-password-panel').hidden = false;
    document.getElementById('signed-in-label').textContent = 'Set your password';
  }
  function signIn(token, role, mustChange) {
    state.token = token;
    state.role = role || 'owner';
    sessionStorage.setItem('proease_admin_session', token);
    sessionStorage.setItem('proease_admin_role', state.role);
    sessionStorage.setItem('proease_force_password_change', mustChange ? '1' : '0');
    loginWrap.hidden = true;
    workspace.hidden = false;
    document.getElementById('change-password-button').hidden = state.role !== 'worker';
    if (mustChange) showPasswordChange();
    else { document.getElementById('workspace-content').hidden = false; document.getElementById('change-password-panel').hidden = true; applyRoleUi(); loadData(); }
  }
  function loadData() {
    setSyncStatus('Syncing database…');
    post('adminData').then(function (data) {
      state.role = data.role || state.role || 'owner';
      state.adminVersion = Number(data.adminVersion) || 0;
      sessionStorage.setItem('proease_admin_role', state.role);
      applyRoleUi();
      state.requests = data.requests || [];
      state.products = data.products || [];
      state.features = data.websiteFeatures || [];
      state.projects = data.projects || [];
      state.users = data.users || [];
      state.quotations = data.quotations || [];
      state.customers = data.customers || [];
      state.currency = (data.company && data.company.currency) || 'MYR';
      document.getElementById('feature-price-label').childNodes[0].textContent = 'Default charge (' + (state.currency === 'MYR' ? 'RM' : state.currency) + ')';
      document.getElementById('metric-projects').textContent = state.projects.length;
      document.getElementById('metric-open').textContent = state.requests.filter(function (r) { return !/^(won|lost|closed)$/i.test(r.Status || ''); }).length;
      document.getElementById('metric-quotes').textContent = state.role === 'owner' ? state.quotations.length : '—';
      document.getElementById('metric-products').textContent = state.products.length;
      document.getElementById('metric-pay-review').textContent = state.role === 'owner' ? state.quotations.filter(function (q) { return q.Payment_Status === 'Pending Verification'; }).length : '—';
      document.getElementById('metric-customers').textContent = state.role === 'owner' ? buildCustomers().length : '—';
      renderRequests();
      renderProjects();
      renderFeatures();
      renderUsers();
      renderCatalog();
      renderQuotes();
      renderPayments();
      renderCustomers();
      showView(state.view || sessionStorage.getItem('proease_admin_view') || 'overview');
      setSyncStatus('Database synced successfully.');
      if (state.role === 'owner' && state.adminVersion < 2) showMessage('Database synced. Update the sheet script to enable website feature pricing, request status updates, invoices and receipts.', 'error');
      else if (message.hidden) showMessage('Database synced successfully.', 'success');
    }).catch(function (err) {
      setSyncStatus('Database sync failed.', 'error');
      if (/PASSWORD_CHANGE_REQUIRED/.test(err.message)) { sessionStorage.setItem('proease_force_password_change', '1'); showPasswordChange(); }
      else showMessage(err.message, 'error');
    });
  }
  function addProjectLink(parent, label, url) {
    if (!url || !/^https:\/\//i.test(String(url))) return;
    var link = document.createElement('a');
    link.className = 'project-link'; link.href = url; link.target = '_blank'; link.rel = 'noopener noreferrer';
    link.textContent = label + ' ↗'; parent.appendChild(link);
  }
  function renderProjects() {
    var owner = state.role === 'owner';
    var wrap = document.getElementById('project-list');
    wrap.textContent = '';
    var query = (document.getElementById('project-search').value || '').trim().toLowerCase();
    var statusFilter = document.getElementById('project-status-filter').value;
    var projects = state.projects.filter(function (p) {
      return (!statusFilter || p.Status === statusFilter) &&
        [p.Project_Name, p.Project_Type, p.Product_Slug, p.Status, p.Notes].join(' ').toLowerCase().indexOf(query) !== -1;
    }).sort(function (a, b) {
      return (Number(a.Sort_Order) || 9999) - (Number(b.Sort_Order) || 9999) || String(a.Project_Name || '').localeCompare(String(b.Project_Name || ''));
    });
    if (!projects.length) { wrap.innerHTML = '<div class="empty">No projects yet. Add a business, website, product or prototype.</div>'; return; }
    projects.forEach(function (project) {
      var card = document.createElement('article'); card.className = 'project-card';
      var top = document.createElement('div'); top.className = 'project-card-top';
      var identity = document.createElement('div');
      var title = document.createElement('h3'); title.textContent = project.Project_Name || 'Unnamed project';
      var kind = document.createElement('p'); kind.className = 'project-kind'; kind.textContent = [project.Project_Type, project.Product_Slug ? 'Product: ' + project.Product_Slug : ''].filter(Boolean).join(' · ');
      identity.appendChild(title); identity.appendChild(kind);
      var badge = document.createElement('span'); badge.className = 'badge'; badge.textContent = project.Status || 'In progress';
      top.appendChild(identity); top.appendChild(badge); card.appendChild(top);
      var links = document.createElement('div'); links.className = 'project-links';
      addProjectLink(links, 'Website', project.Public_URL);
      addProjectLink(links, 'Preview', project.Preview_URL);
      addProjectLink(links, 'Admin sign-in', project.Admin_URL);
      if (!links.childNodes.length) { var empty = document.createElement('span'); empty.className = 'project-kind'; empty.textContent = 'Add site links to make this project easy to open.'; links.appendChild(empty); }
      card.appendChild(links);
      if (project.Notes) { var note = document.createElement('p'); note.className = 'project-note'; note.textContent = project.Notes; card.appendChild(note); }
      var actions = document.createElement('div'); actions.className = 'project-card-actions';
      var edit = document.createElement('button'); edit.type = 'button'; edit.className = 'button ghost small'; edit.textContent = 'Edit';
      if (owner) { edit.addEventListener('click', function () { editProject(project); }); actions.appendChild(edit); card.appendChild(actions); }
      wrap.appendChild(card);
    });
  }
  function editProject(project) {
    document.getElementById('project-form-title').textContent = 'Edit ' + (project.Project_Name || 'project');
    document.getElementById('project-id').value = project.Project_ID || '';
    document.getElementById('project-name').value = project.Project_Name || '';
    setSelectValue('project-type', project.Project_Type || 'Other');
    setSelectValue('project-status', project.Status || 'In progress');
    document.getElementById('project-product-slug').value = project.Product_Slug || '';
    document.getElementById('project-public-url').value = project.Public_URL || '';
    document.getElementById('project-preview-url').value = project.Preview_URL || '';
    document.getElementById('project-admin-url').value = project.Admin_URL || '';
    document.getElementById('project-sort').value = project.Sort_Order || 100;
    document.getElementById('project-public-listing').checked = String(project.Public_Listing).toUpperCase() === 'TRUE';
    document.getElementById('project-notes').value = project.Notes || '';
    openProjectForm();
  }
  function setSelectValue(id, value) {
    var select = document.getElementById(id);
    if (!Array.prototype.some.call(select.options, function (option) { return option.value === value; })) {
      var option = document.createElement('option'); option.value = value; option.textContent = value; select.appendChild(option);
    }
    select.value = value;
  }
  function openProjectForm() {
    var form = document.getElementById('project-form'); form.hidden = false;
    form.scrollIntoView({ behavior: 'smooth', block: 'center' });
    document.getElementById('project-name').focus({ preventScroll: true });
  }
  function resetProjectForm() {
    var form = document.getElementById('project-form'); form.reset(); form.hidden = true;
    document.getElementById('project-id').value = '';
    document.getElementById('project-sort').value = 100;
    document.getElementById('project-form-title').textContent = 'Add a business or project';
  }
  function renderFeatures() {
    var wrap = document.getElementById('feature-list');
    if (!wrap) return;
    wrap.textContent = '';
    if (!state.features.length) { wrap.innerHTML = '<div class="empty">' + (state.adminVersion < 2 ? 'Update the sheet script and run its setup once to add default website request options and manage their prices here.' : 'No features are active. Add or reactivate a feature to show it on the customer request form.') + '</div>'; return; }
    state.features.slice().sort(function (a, b) {
      return (Number(a.Sort_Order) || 9999) - (Number(b.Sort_Order) || 9999) || String(a.Feature_Name || '').localeCompare(String(b.Feature_Name || ''));
    }).forEach(function (feature) {
      var row = document.createElement('article'); row.className = 'feature-admin-row';
      var identity = document.createElement('div');
      var title = document.createElement('strong'); title.textContent = feature.Feature_Name || 'Untitled feature'; identity.appendChild(title);
      if (feature.Description) { var desc = document.createElement('small'); desc.className = 'feature-description'; desc.textContent = feature.Description; identity.appendChild(desc); }
      var price = document.createElement('span'); price.className = 'feature-price'; price.textContent = String(feature.Default_Price || '').trim() ? fmt(parsePrice(feature.Default_Price)) : 'Not set';
      var status = document.createElement('span'); status.className = 'badge ' + (String(feature.Active).toUpperCase() === 'FALSE' ? '' : 'live'); status.textContent = String(feature.Active).toUpperCase() === 'FALSE' ? 'Hidden' : 'Active';
      var edit = document.createElement('button'); edit.type = 'button'; edit.className = 'button ghost small'; edit.textContent = 'Edit'; edit.addEventListener('click', function () { editFeature(feature); });
      row.appendChild(identity); row.appendChild(price); row.appendChild(status); row.appendChild(edit); wrap.appendChild(row);
    });
  }
  function editFeature(feature) {
    document.getElementById('feature-form-title').textContent = 'Edit ' + (feature.Feature_Name || 'feature');
    document.getElementById('feature-id').value = feature.Feature_ID || '';
    document.getElementById('feature-name').value = feature.Feature_Name || '';
    document.getElementById('feature-description').value = feature.Description || '';
    document.getElementById('feature-price').value = feature.Default_Price || '';
    document.getElementById('feature-sort').value = feature.Sort_Order || 100;
    document.getElementById('feature-active').checked = String(feature.Active).toUpperCase() !== 'FALSE';
    openFeatureForm();
  }
  function openFeatureForm() {
    var form = document.getElementById('feature-form'); form.hidden = false;
    form.scrollIntoView({ behavior: 'smooth', block: 'center' });
    document.getElementById('feature-name').focus({ preventScroll: true });
  }
  function resetFeatureForm() {
    var form = document.getElementById('feature-form'); form.reset(); form.hidden = true;
    document.getElementById('feature-id').value = '';
    document.getElementById('feature-sort').value = 100;
    document.getElementById('feature-active').checked = true;
    document.getElementById('feature-form-title').textContent = 'Add a website feature';
  }
  function renderUsers() {
    var wrap = document.getElementById('user-list');
    if (!wrap) return;
    wrap.textContent = '';
    if (!state.users.length) { wrap.innerHTML = '<div class="empty">No team members yet.</div>'; return; }
    state.users.forEach(function (user) {
      var card = document.createElement('article'); card.className = 'user-card';
      var details = document.createElement('div');
      var name = document.createElement('strong'); name.textContent = user.Display_Name || user.Email;
      var email = document.createElement('span'); email.textContent = user.Email || '';
      var meta = document.createElement('small'); meta.textContent = (user.Status || 'Active') + (user.Last_Login_At ? ' · Last login ' + user.Last_Login_At : ' · Never signed in');
      details.appendChild(name); details.appendChild(email); details.appendChild(meta);
      var button = document.createElement('button'); button.type = 'button'; button.className = 'button ghost small'; button.textContent = 'Manage';
      button.addEventListener('click', function () { editUser(user); });
      card.appendChild(details); card.appendChild(button); wrap.appendChild(card);
    });
  }
  function editUser(user) {
    document.getElementById('user-form-title').textContent = 'Manage ' + (user.Display_Name || user.Email);
    document.getElementById('user-id').value = user.User_ID || '';
    document.getElementById('user-name').value = user.Display_Name || '';
    document.getElementById('user-email').value = user.Email || '';
    document.getElementById('user-email').readOnly = true;
    document.getElementById('user-code').value = '';
    document.getElementById('user-code').required = false;
    document.getElementById('user-code').placeholder = 'Leave blank to keep current password';
    document.getElementById('user-status').value = user.Status || 'Active';
    var form = document.getElementById('user-form'); form.hidden = false; form.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  function resetUserForm() {
    var form = document.getElementById('user-form'); form.reset(); form.hidden = true;
    document.getElementById('user-id').value = '';
    document.getElementById('user-email').readOnly = false;
    document.getElementById('user-code').required = true;
    document.getElementById('user-code').placeholder = '8 or more characters';
    document.getElementById('user-form-title').textContent = 'Add a worker';
  }
  function filteredRequests() {
    var query = document.getElementById('request-search').value.trim().toLowerCase();
    var status = document.getElementById('request-status-filter').value;
    return state.requests.filter(function (r) {
      return (!status || String(r.Status || 'New') === status) &&
        [r.Reference, r.Name, r.Company, r.Email, r.Phone_WhatsApp, r.Selected_Product, r.Inquiry_Category, r.Requested_Features, r.Status, r.Message_Requirements]
          .join(' ').toLowerCase().indexOf(query) !== -1;
    });
  }
  function saveRequestUpdate(request, status, notes, button) {
    if (button) { button.disabled = true; button.textContent = 'Saving…'; }
    post('adminRequestUpdate', { request: { Reference: request.Reference, Status: status, Follow_Up_Notes: notes } })
      .then(function () {
        request.Status = status;
        request.Follow_Up_Notes = notes;
        renderRequests();
        document.getElementById('metric-open').textContent = state.requests.filter(function (r) { return !/^(won|lost|closed)$/i.test(r.Status || ''); }).length;
        showMessage('Request updated in the database.', 'success');
      }).catch(function (err) { showMessage(err.message, 'error'); })
      .then(function () { if (button) { button.disabled = false; button.textContent = 'Save update'; } });
  }
  function renderRequests() {
    var owner = state.role === 'owner';
    var rows = filteredRequests();
    requestList.textContent = '';
    if (!rows.length) { requestList.innerHTML = '<div class="empty">No requests match these filters.</div>'; return; }
    rows.forEach(function (r) {
      var card = document.createElement('article');
      card.className = 'request-card' + (r.Reference === document.getElementById('request-reference').value ? ' selected' : '');
      var top = document.createElement('div'); top.className = 'request-top';
      var identity = document.createElement('div');
      var title = document.createElement('h3'); title.textContent = r.Name || 'Unnamed request';
      var sub = document.createElement('div'); sub.className = 'request-meta'; sub.textContent = [r.Company, r.Reference].filter(Boolean).join(' · ');
      identity.appendChild(title); identity.appendChild(sub);
      var statusBadge = document.createElement('span');
      statusBadge.className = 'badge ' + (/quoted/i.test(r.Status || '') ? 'quoted' : (/^(won)$/i.test(r.Status || '') ? 'live' : 'new'));
      statusBadge.textContent = r.Status || 'New';
      top.appendChild(identity); top.appendChild(statusBadge); card.appendChild(top);
      var detail = document.createElement('div'); detail.className = 'request-meta';
      detail.textContent = [r.Inquiry_Category, r.Selected_Product, r.Selected_Plan, r.Email || r.Phone_WhatsApp, r.Timestamp].filter(Boolean).join(' · '); card.appendChild(detail);
      if (r.Requested_Features) { var features = document.createElement('p'); features.className = 'request-features'; features.textContent = 'Requested features: ' + r.Requested_Features.split('|').map(function (v) { return v.trim(); }).filter(Boolean).join(' · '); card.appendChild(features); }
      if (r.Message_Requirements) { var note = document.createElement('p'); note.className = 'request-message'; note.textContent = r.Message_Requirements; card.appendChild(note); }
      if (owner) {
        if (state.adminVersion >= 2) {
        var controls = document.createElement('div'); controls.className = 'request-controls';
        var statusSelect = document.createElement('select'); statusSelect.setAttribute('aria-label', 'Request status');
        ['New', 'Contacted', 'Demo Scheduled', 'Quoted', 'Won', 'Lost'].forEach(function (value) { var option = document.createElement('option'); option.value = value; option.textContent = value; statusSelect.appendChild(option); });
        statusSelect.value = ['New', 'Contacted', 'Demo Scheduled', 'Quoted', 'Won', 'Lost'].indexOf(r.Status) > -1 ? r.Status : 'New';
        controls.appendChild(statusSelect);
        var saveStatus = document.createElement('button'); saveStatus.type = 'button'; saveStatus.className = 'button ghost small'; saveStatus.textContent = 'Save update';
        controls.appendChild(saveStatus); card.appendChild(controls);
        var follow = document.createElement('details'); follow.className = 'request-note-wrap';
        var summary = document.createElement('summary'); summary.textContent = r.Follow_Up_Notes ? 'Follow-up note · saved' : 'Add follow-up note'; follow.appendChild(summary);
        var noteInput = document.createElement('textarea'); noteInput.maxLength = 2000; noteInput.placeholder = 'Record next steps or internal follow-up'; noteInput.value = r.Follow_Up_Notes || ''; follow.appendChild(noteInput);
        var saveNote = document.createElement('button'); saveNote.type = 'button'; saveNote.className = 'button ghost small'; saveNote.textContent = 'Save note'; saveNote.style.marginTop = '7px'; follow.appendChild(saveNote); card.appendChild(follow);
        saveStatus.addEventListener('click', function () { saveRequestUpdate(r, statusSelect.value, noteInput.value.trim(), saveStatus); });
        saveNote.addEventListener('click', function () { saveRequestUpdate(r, statusSelect.value, noteInput.value.trim(), saveNote); });
        }
        var quoteAction = document.createElement('div'); quoteAction.className = 'request-actions';
        var quoteHint = document.createElement('span'); quoteHint.className = 'request-meta'; quoteHint.textContent = 'Create a priced response'; quoteAction.appendChild(quoteHint);
        var quoteButton = document.createElement('button'); quoteButton.type = 'button'; quoteButton.className = 'button primary small'; quoteButton.textContent = 'Build quotation'; quoteButton.addEventListener('click', function () { startQuote(r); });
        quoteAction.appendChild(quoteButton); card.appendChild(quoteAction);
      } else if (r.Follow_Up_Notes) {
        var workerNote = document.createElement('p'); workerNote.className = 'request-meta'; workerNote.textContent = 'Follow-up: ' + r.Follow_Up_Notes; card.appendChild(workerNote);
      }
      requestList.appendChild(card);
    });
  }
  function exportRequests() {
    var columns = ['Reference', 'Timestamp', 'Name', 'Company', 'Email', 'Phone_WhatsApp', 'Inquiry_Category', 'Selected_Product', 'Selected_Plan', 'Requested_Features', 'Message_Requirements', 'Status', 'Follow_Up_Notes'];
    function cell(value) {
      var text = String(value == null ? '' : value).replace(/[\r\n]+/g, ' ');
      if (/^[=+@\-]/.test(text)) text = "'" + text;
      return '"' + text.replace(/"/g, '""') + '"';
    }
    var csv = [columns.map(cell).join(',')].concat(filteredRequests().map(function (row) { return columns.map(function (key) { return cell(row[key]); }).join(','); })).join('\r\n');
    var blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' });
    var link = document.createElement('a'); link.href = URL.createObjectURL(blob); link.download = 'proease-requests-' + new Date().toISOString().slice(0, 10) + '.csv';
    document.body.appendChild(link); link.click(); link.remove(); setTimeout(function () { URL.revokeObjectURL(link.href); }, 3000);
  }
  function parsePrice(value) {
    return Math.max(0, numericAmount(value));
  }
  function tierList(product) {
    var result = [];
    for (var i = 1; i <= 6; i++) if (product['Tier' + i + '_Name']) result.push({ index: i, name: product['Tier' + i + '_Name'], price: product['Tier' + i + '_Price'] || '' });
    return result;
  }
  function featureDefaultPrice(name) {
    var key = String(name || '').trim().toLowerCase();
    var feature = state.features.filter(function (item) { return String(item.Feature_Name || '').trim().toLowerCase() === key; })[0];
    return feature ? parsePrice(feature.Default_Price) : 0;
  }
  function renderCatalog() {
    var select = document.getElementById('catalog-select');
    select.innerHTML = '<option value="">Choose an item</option>';
    var productGroup = document.createElement('optgroup'); productGroup.label = 'Products and plans';
    state.products.forEach(function (p, index) {
      var tiers = tierList(p);
      if (!tiers.length) {
        var opt = document.createElement('option'); opt.value = 'product:' + index + ':0'; opt.textContent = p.Product_Name + ' · no listed plan'; productGroup.appendChild(opt);
      } else tiers.forEach(function (tier) {
        var opt = document.createElement('option'); opt.value = 'product:' + index + ':' + tier.index;
        opt.textContent = p.Product_Name + ' · ' + tier.name + (tier.price ? ' · ' + tier.price : ''); productGroup.appendChild(opt);
      });
    });
    if (productGroup.children.length) select.appendChild(productGroup);
    var featureGroup = document.createElement('optgroup'); featureGroup.label = 'Active website features';
    state.features.forEach(function (feature, index) {
      if (String(feature.Active).toUpperCase() === 'FALSE') return;
      var opt = document.createElement('option'); opt.value = 'feature:' + index;
      opt.textContent = (feature.Feature_Name || 'Unnamed feature') + ' · ' + (String(feature.Default_Price || '').trim() ? fmt(parsePrice(feature.Default_Price)) : 'Price not set');
      featureGroup.appendChild(opt);
    });
    if (featureGroup.children.length) select.appendChild(featureGroup);
    document.getElementById('catalog-row').hidden = !productGroup.children.length && !featureGroup.children.length;
  }
  function addLine(description, quantity, unitPrice) {
    state.lines.push({ description: description || '', quantity: quantity || 1, unitPrice: unitPrice == null ? 0 : unitPrice });
    renderLines();
  }
  function renderLines() {
    lineBody.textContent = '';
    state.lines.forEach(function (line, index) {
      var tr = document.createElement('tr');
      var descCell = document.createElement('td'), qtyCell = document.createElement('td'), priceCell = document.createElement('td'), amountCell = document.createElement('td'), actionCell = document.createElement('td');
      var desc = document.createElement('input'); desc.setAttribute('aria-label', 'Charge description'); desc.maxLength = 200; desc.value = line.description; desc.dataset.index = index; desc.dataset.field = 'description';
      var qty = document.createElement('input'); qty.type = 'number'; qty.min = '0.01'; qty.step = '0.01'; qty.value = line.quantity; qty.setAttribute('aria-label', 'Quantity'); qty.dataset.index = index; qty.dataset.field = 'quantity';
      var price = document.createElement('input'); price.type = 'number'; price.min = '0'; price.step = '0.01'; price.value = line.unitPrice; price.setAttribute('aria-label', 'Unit charge'); price.dataset.index = index; price.dataset.field = 'unitPrice';
      var total = document.createElement('span'); total.textContent = fmt((Number(line.quantity) || 0) * (Number(line.unitPrice) || 0));
      var remove = document.createElement('button'); remove.type = 'button'; remove.className = 'remove-line'; remove.textContent = '×'; remove.title = 'Remove line'; remove.setAttribute('aria-label', 'Remove charge line'); remove.dataset.remove = index;
      descCell.appendChild(desc); qtyCell.appendChild(qty); priceCell.appendChild(price); amountCell.appendChild(total); actionCell.appendChild(remove);
      tr.appendChild(descCell); tr.appendChild(qtyCell); tr.appendChild(priceCell); tr.appendChild(amountCell); tr.appendChild(actionCell); lineBody.appendChild(tr);
    });
    calculate();
  }
  function calculate() {
    var subtotal = state.lines.reduce(function (sum, line) { return sum + (Number(line.quantity) || 0) * (Number(line.unitPrice) || 0); }, 0);
    var value = Math.max(0, Number(document.getElementById('discount-value').value) || 0);
    var discount = document.getElementById('discount-type').value === 'percent' ? subtotal * Math.min(value, 100) / 100 : Math.min(value, subtotal);
    document.getElementById('subtotal').textContent = fmt(subtotal);
    document.getElementById('discount-total').textContent = '− ' + fmt(discount);
    document.getElementById('grand-total').textContent = fmt(Math.max(0, subtotal - discount));
  }
  function todayStr() { return new Date(new Date().getTime() + 8 * 3600000).toISOString().slice(0, 10); }
  function localDate(value) { var d = new Date(value); return isNaN(d.getTime()) ? '' : new Date(d.getTime() + 8 * 3600000).toISOString().slice(0, 10); }
  function addDays(ymd, days) { return new Date(new Date(ymd + 'T12:00:00Z').getTime() + days * 86400000).toISOString().slice(0, 10); }
  function syncValidUntilFromDays() { var n = Math.max(1, Math.min(365, Number(document.getElementById('validity-days').value) || 14)); document.getElementById('valid-until').value = addDays(todayStr(), n); }
  function syncDaysFromValidUntil() { var v = document.getElementById('valid-until').value; if (!v) return; var n = Math.round((new Date(v + 'T12:00:00Z') - new Date(todayStr() + 'T12:00:00Z')) / 86400000); document.getElementById('validity-days').value = Math.max(1, Math.min(365, n)); }
  function startQuote(request) {
    showView('quotations');
    document.getElementById('request-reference').value = request.Reference || '';
    document.getElementById('customer-name').value = request.Name || '';
    document.getElementById('customer-company').value = request.Company || '';
    document.getElementById('customer-email').value = request.Email || '';
    document.getElementById('customer-phone').value = request.Phone_WhatsApp || '';
    document.getElementById('quote-context').textContent = 'From request ' + (request.Reference || '—') + (request.Selected_Product ? ' · ' + request.Selected_Product : '');
    state.quoteId = '';
    document.getElementById('validity-days').value = 14; syncValidUntilFromDays();
    document.getElementById('quote-id').textContent = 'NEW DRAFT';
    setQuoteButtons(false);
    state.lines = [];
    var product = state.products.filter(function (p) { return p.Product_Name === request.Selected_Product; })[0];
    if (product) {
      var tiers = tierList(product);
      var tier = tiers.filter(function (t) { return t.name === request.Selected_Plan; })[0] || tiers[0];
      addLine(product.Product_Name + (tier ? ' — ' + tier.name : ''), 1, tier ? parsePrice(tier.price) : 0);
    } else addLine(request.Selected_Product || request.Inquiry_Category || 'Service', 1, 0);
    if (request.Requested_Features) {
      request.Requested_Features.split('|').map(function (v) { return v.trim(); }).filter(Boolean).forEach(function (feature) {
        addLine(feature, 1, featureDefaultPrice(feature));
      });
    }
    renderRequests();
    document.getElementById('quote-title').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function quotePayload() {
    return {
      quoteId: state.quoteId,
      requestReference: document.getElementById('request-reference').value,
      customerName: document.getElementById('customer-name').value.trim(),
      customerCompany: document.getElementById('customer-company').value.trim(),
      customerEmail: document.getElementById('customer-email').value.trim(),
      customerPhone: document.getElementById('customer-phone').value.trim(),
      currency: state.currency,
      lines: state.lines,
      discountType: document.getElementById('discount-type').value,
      discountValue: document.getElementById('discount-value').value,
      discountReason: document.getElementById('discount-reason').value.trim(),
      validityDays: document.getElementById('validity-days').value,
      validUntil: document.getElementById('valid-until').value,
      notes: document.getElementById('quote-notes').value.trim()
    };
  }
  function saveDraft() {
    return post('adminQuoteSave', { quote: quotePayload() }).then(function (result) {
      state.quoteId = result.quote.Quote_ID;
      document.getElementById('quote-id').textContent = state.quoteId;
      setQuoteButtons(true);
      showMessage('Draft ' + state.quoteId + ' saved.', 'success');
      return result.quote;
    });
  }
  function setQuoteButtons(enabled) {
    ['view-quote', 'download-pdf', 'download-invoice', 'create-receipt', 'send-email', 'share-whatsapp', 'copy-pay-link'].forEach(function (id) {
      document.getElementById(id).disabled = !enabled || (state.adminVersion < 2 && (id === 'download-invoice' || id === 'create-receipt'));
    });
  }
  function renderQuotes() {
    var wrap = document.getElementById('quote-list'); wrap.textContent = '';
    var query = (document.getElementById('quote-search').value || '').trim().toLowerCase();
    var quotes = state.quotations.filter(function (q) { return [q.Quote_ID, q.Customer_Name, q.Customer_Company, q.Customer_Email, q.Status, q.Request_Reference].join(' ').toLowerCase().indexOf(query) !== -1; });
    if (!quotes.length) { wrap.innerHTML = '<div class="empty">No quotations match this search.</div>'; return; }
    quotes.slice(0, 50).forEach(function (q) {
      var row = document.createElement('div'); row.className = 'quote-row';
      var label = document.createElement('span'); label.textContent = [q.Quote_ID, q.Customer_Name, q.Status].filter(Boolean).join(' · ');
      var actions = document.createElement('div'); actions.className = 'quote-row-actions';
      var amount = document.createElement('strong'); amount.textContent = fmt(q.Total);
      var view = document.createElement('button'); view.type = 'button'; view.textContent = 'View'; view.addEventListener('click', function () { viewSavedQuote(q); });
      var open = document.createElement('button'); open.type = 'button'; open.textContent = 'Open / edit'; open.addEventListener('click', function () { openQuote(q); });
      actions.appendChild(amount); actions.appendChild(view); actions.appendChild(open);
      var link = document.createElement('button'); link.type = 'button'; link.textContent = 'Pay link'; link.addEventListener('click', function () { copyPayLink(q.Quote_ID); }); actions.appendChild(link);
      var wa = document.createElement('button'); wa.type = 'button'; wa.textContent = 'WhatsApp'; wa.addEventListener('click', function () { whatsappSaved(q); }); actions.appendChild(wa);
      var em = document.createElement('button'); em.type = 'button'; em.textContent = 'Email'; em.addEventListener('click', function () { emailSaved(q); }); actions.appendChild(em);
      if (q.Payment_Status === 'Pending Verification') {
        var confirmBtn = document.createElement('button'); confirmBtn.type = 'button'; confirmBtn.textContent = 'Confirm payment';
        confirmBtn.addEventListener('click', function () { confirmPayment(q); });
        var rejectBtn = document.createElement('button'); rejectBtn.type = 'button'; rejectBtn.textContent = 'Reject';
        rejectBtn.addEventListener('click', function () { rejectPayment(q); });
        actions.appendChild(confirmBtn); actions.appendChild(rejectBtn);
      }
      row.appendChild(label); row.appendChild(actions); wrap.appendChild(row);
    });
  }
  function openQuote(quote) {
    showView('quotations');
    var lines = [];
    try { lines = JSON.parse(quote.Line_Items_JSON || '[]'); } catch (ignore) {}
    state.quoteId = quote.Quote_ID;
    state.lines = lines.map(function (line) { return { description: line.description || '', quantity: Number(line.quantity) || 1, unitPrice: Number(line.unitPrice) || 0 }; });
    document.getElementById('request-reference').value = quote.Request_Reference || '';
    document.getElementById('customer-name').value = quote.Customer_Name || '';
    document.getElementById('customer-company').value = quote.Customer_Company || '';
    document.getElementById('customer-email').value = quote.Customer_Email || '';
    document.getElementById('customer-phone').value = quote.Customer_Phone || '';
    document.getElementById('quote-context').textContent = 'Saved quotation' + (quote.Request_Reference ? ' · Request ' + quote.Request_Reference : '');
    document.getElementById('quote-id').textContent = state.quoteId;
    document.getElementById('discount-type').value = quote.Discount_Type || 'percent';
    document.getElementById('discount-value').value = quote.Discount_Value || 0;
    document.getElementById('discount-reason').value = quote.Discount_Reason || '';
    document.getElementById('validity-days').value = quote.Validity_Days || 14;
    document.getElementById('valid-until').value = /^\d{4}-\d{2}-\d{2}$/.test(String(quote.Valid_Until || '').replace(/^'/, '')) ? String(quote.Valid_Until).replace(/^'/, '') : addDays(localDate(quote.Created_At) || todayStr(), Number(quote.Validity_Days) || 14);
    document.getElementById('quote-notes').value = quote.Notes || '';
    setQuoteButtons(true); renderLines();
    document.getElementById('quote-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function fileFromPdf(result) {
    var binary = atob(result.base64), bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new File([bytes], result.filename, { type: result.mimeType || 'application/pdf' });
  }
  function getPdf() { return post('adminQuotePdf', { quoteId: state.quoteId }); }
  function getDocument(type, receipt) { return post('adminQuoteDocument', { quoteId: state.quoteId, documentType: type || 'quotation', receipt: receipt || {} }); }
  function downloadFile(file) {
    var url = URL.createObjectURL(file), a = document.createElement('a');
    a.href = url; a.download = file.name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 5000);
  }
  function openDocumentPreview(result, title) {
    var file = fileFromPdf(result), dialog = document.getElementById('pdf-dialog');
    if (state.previewUrl) URL.revokeObjectURL(state.previewUrl);
    state.previewUrl = URL.createObjectURL(file);
    document.getElementById('pdf-dialog-title').textContent = title;
    document.getElementById('pdf-frame').src = state.previewUrl;
    dialog.showModal();
  }
  function viewSavedQuote(quote) {
    post('adminQuotePdf', { quoteId: quote.Quote_ID })
      .then(function (result) { openDocumentPreview(result, 'Quotation ' + quote.Quote_ID); })
      .catch(function (err) { showMessage(err.message, 'error'); });
  }
  function downloadDocument(type) {
    saveDraft().then(function () { return getDocument(type); })
      .then(function (result) { downloadFile(fileFromPdf(result)); showMessage((type === 'invoice' ? 'Invoice' : 'Quotation') + ' PDF downloaded.', 'success'); })
      .catch(function (err) { showMessage(err.message, 'error'); });
  }
  function sendEmail() {
    var emailInput = document.getElementById('customer-email'), email = emailInput.value.trim();
    if (!email || !emailInput.checkValidity()) { showMessage('Enter a valid customer email address before sending.', 'error'); emailInput.focus(); return; }
    if (!window.confirm('Email the quotation PDF to ' + email + '?')) return;
    saveDraft().then(function () { return post('adminQuoteEmail', { quoteId: state.quoteId, documentType: 'quotation' }); })
      .then(function (result) { showMessage(result.message, 'success'); loadData(); })
      .catch(function (err) { showMessage(err.message, 'error'); });
  }
  function copyPayLink(quoteId) {
    return post('adminQuotePayLink', { quoteId: quoteId }).then(function (r) {
      var done = function () { showMessage('Payment link copied. Send it to the customer with the quotation.', 'success'); };
      if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(r.link).then(done, function () { window.prompt('Copy this payment link:', r.link); });
      window.prompt('Copy this payment link:', r.link);
      return r;
    }).catch(function (err) { showMessage(err.message, 'error'); });
  }
  function confirmPayment(q) {
    var ref = window.prompt('Confirm you have seen ' + fmt(q.Total) + ' from ' + (q.Customer_Name || 'the customer') + ' in your bank statement.\nCustomer reference: ' + (q.Payment_Ref || '-') + '\n\nEnter your bank statement reference (optional) and press OK to confirm and issue the receipt:', '');
    if (ref === null) return;
    post('adminQuoteConfirmPayment', { quoteId: q.Quote_ID, method: 'DuitNow QR', reference: ref.trim() })
      .then(function (r) { showMessage(r.message, 'success'); loadData(); })
      .catch(function (err) { showMessage(err.message, 'error'); });
  }
  var payTarget = null;
  function payBucket(q) {
    if (q.Payment_Status === 'Paid') return /toyyib|fpx/i.test(q.Payment_Method || '') ? 'toyyib' : 'manual';
    if (q.Payment_Status === 'Pending Verification') return 'review';
    return 'unpaid';
  }
  function renderPayments() {
    var wrap = document.getElementById('pay-list'); if (!wrap) return; wrap.textContent = '';
    var filter = document.getElementById('pay-filter').value;
    var query = (document.getElementById('pay-search').value || '').trim().toLowerCase();
    var all = state.quotations || [];
    var counts = { review: 0, unpaid: 0, manual: 0, toyyib: 0 };
    all.forEach(function (q) { counts[payBucket(q)]++; });
    document.getElementById('pay-summary').textContent = counts.review + ' to review · ' + counts.unpaid + ' awaiting payment · ' + counts.manual + ' paid outside ToyyibPay · ' + counts.toyyib + ' paid via ToyyibPay';
    var rows = all.filter(function (q) {
      if (filter !== 'all' && payBucket(q) !== filter) return false;
      return [q.Quote_ID, q.Customer_Name, q.Customer_Company, q.Payment_Ref, q.Payment_Method].join(' ').toLowerCase().indexOf(query) !== -1;
    });
    if (!rows.length) { wrap.innerHTML = '<div class="empty">Nothing to show for this filter.</div>'; return; }
    rows.slice(0, 80).forEach(function (q) {
      var bucket = payBucket(q);
      var row = document.createElement('div'); row.className = 'quote-row';
      var label = document.createElement('span');
      var detail = bucket === 'unpaid' ? (q.Status || 'Draft') : [q.Payment_Method, q.Payment_Ref, bucket === 'review' ? 'awaiting your check' : (q.Receipt_No || '')].filter(Boolean).join(' · ');
      label.textContent = [q.Quote_ID, q.Customer_Name, detail].filter(Boolean).join(' · ');
      var actions = document.createElement('div'); actions.className = 'quote-row-actions';
      var amount = document.createElement('strong'); amount.textContent = fmt(bucket === 'manual' || bucket === 'toyyib' ? (q.Amount_Paid || q.Total) : q.Total); actions.appendChild(amount);
      function btn(text, fn) { var b = document.createElement('button'); b.type = 'button'; b.textContent = text; b.addEventListener('click', fn); actions.appendChild(b); }
      if (bucket === 'review') { btn('Confirm payment', function () { openPayRecord(q); }); btn('Reject', function () { rejectPayment(q); }); }
      if (bucket === 'unpaid') { btn('Record payment', function () { openPayRecord(q); }); btn('Pay link', function () { copyPayLink(q.Quote_ID); }); }
      if (bucket === 'unpaid' || bucket === 'review') btn('WhatsApp', function () { whatsappSaved(q); });
      if (bucket === 'manual' || bucket === 'toyyib') { btn('Receipt', function () { viewSavedQuote(q); }); btn('WhatsApp receipt', function () { whatsappSaved(q); }); btn('Send to app', function () { sendToApp(q); }); }
      if (bucket === 'manual') btn('Reset to unpaid', function () { resetPayment(q); });
      row.appendChild(label); row.appendChild(actions); wrap.appendChild(row);
    });
  }
  function openPayRecord(q) {
    payTarget = q;
    var form = document.getElementById('pay-record'); form.hidden = false;
    document.getElementById('pay-record-title').textContent = (q.Payment_Status === 'Pending Verification' ? 'Confirm payment · ' : 'Record payment · ') + q.Quote_ID + ' · ' + (q.Customer_Name || '');
    document.getElementById('pay-method').value = /cash|cheque|card/i.test(q.Payment_Method || '') ? q.Payment_Method.replace(/^./, function (c) { return c.toUpperCase(); }) : (q.Payment_Status === 'Pending Verification' ? 'DuitNow QR' : 'Bank transfer');
    document.getElementById('pay-amount').value = Number(String(q.Total).replace(/[^0-9.]/g, '')) || '';
    document.getElementById('pay-ref').value = q.Payment_Ref || '';
    document.getElementById('pay-date').value = todayStr();
    form.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  function submitPayRecord(event) {
    event.preventDefault(); if (!payTarget) return;
    var q = payTarget;
    if (!window.confirm('Mark ' + q.Quote_ID + ' as PAID (' + document.getElementById('pay-method').value + ', ' + fmt(document.getElementById('pay-amount').value) + ') and issue the receipt?')) return;
    post('adminQuoteConfirmPayment', { quoteId: q.Quote_ID, method: document.getElementById('pay-method').value, amount: document.getElementById('pay-amount').value, reference: document.getElementById('pay-ref').value.trim(), paidDate: document.getElementById('pay-date').value, sendReceipt: document.getElementById('pay-send').checked })
      .then(function (r) { showMessage(r.message, 'success'); document.getElementById('pay-record').hidden = true; payTarget = null; loadData(); })
      .catch(function (err) { showMessage(err.message, 'error'); });
  }
  function sendToApp(q) {
    post('adminQuoteFulfil', { quoteId: q.Quote_ID }).then(function (r) { showMessage(r.message, 'success'); }).catch(function (err) { showMessage(err.message, 'error'); });
  }
  function resetPayment(q) {
    if (!window.confirm('Reset ' + q.Quote_ID + ' to unpaid? The receipt will no longer be valid.')) return;
    post('adminQuoteResetPayment', { quoteId: q.Quote_ID })
      .then(function (r) { showMessage(r.message, 'success'); loadData(); })
      .catch(function (err) { showMessage(err.message, 'error'); });
  }
  function rejectPayment(q) {
    if (!window.confirm('Reject this payment claim for ' + q.Quote_ID + '? The customer will be able to submit it again.')) return;
    post('adminQuoteRejectPayment', { quoteId: q.Quote_ID })
      .then(function (r) { showMessage(r.message, 'success'); loadData(); })
      .catch(function (err) { showMessage(err.message, 'error'); });
  }
  function normalizeWhatsAppNumber(value) {
    var digits = String(value || '').replace(/\D/g, '');
    if (digits.indexOf('00') === 0) digits = digits.slice(2);
    else if (digits.indexOf('0') === 0) digits = '60' + digits.slice(1);
    else if (/^1\d{8,9}$/.test(digits)) digits = '60' + digits;
    return /^\d{8,15}$/.test(digits) ? digits : '';
  }
  function shareWhatsApp() {
    var waTab = window.open('about:blank', '_blank');
    if (!waTab) { showMessage('Allow pop-ups for this admin site, then try sharing again.', 'error'); return; }
    saveDraft().then(function () { return Promise.all([getPdf(), post('adminQuoteMessage', { quoteId: state.quoteId, kind: 'quotation' })]); }).then(function (results) {
      var msg = results[1];
      var phone = normalizeWhatsAppNumber(document.getElementById('customer-phone').value) || normalizeWhatsAppNumber(msg.phone);
      if (!phone) throw new Error('No WhatsApp number found. Add one on the quotation or in the customer profile (include the country code; Malaysian numbers starting with 0 are converted automatically).');
      downloadFile(fileFromPdf(results[0]));
      waTab.location = 'https://wa.me/' + phone + '?text=' + encodeURIComponent(msg.text);
      showMessage('WhatsApp opened to +' + phone + ' with the message ready. Attach the downloaded PDF in that chat if you want to include it, then send.', 'success');
    }).catch(function (err) { if (waTab && !waTab.closed) waTab.close(); showMessage(err.message, 'error'); });
  }
  /** WhatsApp for any saved quotation (quotation / invoice / receipt wording is chosen from its state). */
  function whatsappSaved(q) {
    var waTab = window.open('about:blank', '_blank');
    if (!waTab) { showMessage('Allow pop-ups for this admin site, then try again.', 'error'); return; }
    post('adminQuoteMessage', { quoteId: q.Quote_ID, kind: '' }).then(function (msg) {
      var phone = normalizeWhatsAppNumber(msg.phone);
      if (!phone) throw new Error('No WhatsApp number for ' + (q.Customer_Name || 'this customer') + '. Add one to the quotation or the customer profile.');
      waTab.location = 'https://wa.me/' + phone + '?text=' + encodeURIComponent(msg.text);
      showMessage('WhatsApp opened to +' + phone + ' with the ' + msg.kind + ' message ready to send.', 'success');
    }).catch(function (err) { if (waTab && !waTab.closed) waTab.close(); showMessage(err.message, 'error'); });
  }
  function emailSaved(q) {
    var type = q.Payment_Status === 'Paid' ? 'receipt' : (q.Accepted_At ? 'invoice' : 'quotation');
    if (!window.confirm('Email the ' + type + ' for ' + q.Quote_ID + ' to ' + (q.Customer_Email || 'the customer') + '?')) return;
    post('adminQuoteEmail', { quoteId: q.Quote_ID, documentType: type }).then(function (r) { showMessage(r.message, 'success'); loadData(); }).catch(function (err) { showMessage(err.message, 'error'); });
  }

  /* ---------------- views ---------------- */
  function showView(view) {
    var link = document.querySelector('[data-view-link="' + view + '"]');
    if (!link || (link.hasAttribute('data-owner-only') && state.role !== 'owner')) view = 'overview';
    state.view = view; try { sessionStorage.setItem('proease_admin_view', view); } catch (ignore) {}
    document.querySelectorAll('[data-view]').forEach(function (el) { el.classList.toggle('view-hidden', el.getAttribute('data-view') !== view); });
    document.querySelectorAll('.admin-nav-link').forEach(function (item) { item.classList.toggle('active', item.getAttribute('data-view-link') === view); });
    var f = document.querySelector('.console-foot'); if (f) f.classList.toggle('view-hidden', view !== 'quotations');
    var T = { overview: ['Overview', 'A clear view of your businesses, customers, quotations and payments.'], requests: ['Requests', 'Review and follow up on new enquiries.'], customers: ['Customers', 'Your client book with full history.'], quotations: ['Quotations', 'Build, send and track quotations and invoices.'], payments: ['Payments', 'Review and record payments.'], projects: ['Businesses & projects', 'Websites, prototypes and administrator links.'], features: ['Website features', 'Standard options and rates.'], users: ['Team access', 'Workers and access.'] }[view];
    if (T) { document.getElementById('page-title').textContent = T[0]; document.getElementById('page-sub').textContent = T[1]; }
    window.scrollTo(0, 0);
  }

  /* ---------------- customers ---------------- */
  function pkey(v) { var d = String(v || '').replace(/\D/g, ''); return d.length >= 8 ? d.slice(-9) : ''; }
  function lc(v) { return String(v || '').trim().toLowerCase(); }
  function num(v) { return Number(String(v == null ? '' : v).replace(/[^0-9.\-]/g, '')) || 0; }
  function custMatches(c, email, phone, name) {
    if (c.email && email && lc(c.email) === lc(email)) return true;
    if (c.phone && phone && pkey(c.phone) && pkey(c.phone) === pkey(phone)) return true;
    return !c.email && !c.phone && !!name && lc(c.name) === lc(name);
  }
  function buildCustomers() {
    var list = (state.customers || []).map(function (r) { return { id: r.Customer_ID, saved: true, rec: r, name: r.Name || '', company: r.Company || '', email: r.Email || '', phone: r.Phone || '', address: r.Address || '', notes: r.Notes || '', archived: r.Status === 'Archived' }; });
    var n = 0;
    function absorb(name, company, email, phone) {
      if (!name && !email && !phone) return;
      for (var i = 0; i < list.length; i++) if (custMatches(list[i], email, phone, name)) return;
      list.push({ id: 'v' + (n++), saved: false, name: name || email || phone, company: company || '', email: email || '', phone: phone || '', address: '', notes: '' });
    }
    (state.quotations || []).forEach(function (q) { absorb(q.Customer_Name, q.Customer_Company, q.Customer_Email, q.Customer_Phone); });
    (state.requests || []).forEach(function (r) { absorb(r.Name, r.Company, r.Email, r.Phone_WhatsApp); });
    list.sort(function (a, b) { return lc(a.name) < lc(b.name) ? -1 : 1; });
    return list;
  }
  function historyFor(c) {
    var quotes = (state.quotations || []).filter(function (q) { return custMatches(c, q.Customer_Email, q.Customer_Phone, q.Customer_Name); });
    var reqs = (state.requests || []).filter(function (r) { return custMatches(c, r.Email, r.Phone_WhatsApp, r.Name); });
    return { quotes: quotes, requests: reqs };
  }
  function renderCustomers() {
    var wrap = document.getElementById('customer-list'); if (!wrap) return; wrap.textContent = '';
    var q = lc(document.getElementById('customer-search').value);
    var all = buildCustomers();
    var pick = document.getElementById('quote-customer-pick');
    if (pick) { pick.textContent = ''; var o0 = document.createElement('option'); o0.value = ''; o0.textContent = 'Start from a customer…'; pick.appendChild(o0); all.forEach(function (c) { var o = document.createElement('option'); o.value = c.id; o.textContent = c.name + (c.company ? ' · ' + c.company : ''); pick.appendChild(o); }); }
    var rows = all.filter(function (c) { return [c.name, c.company, c.email, c.phone].join(' ').toLowerCase().indexOf(q) !== -1; });
    if (!rows.length) { wrap.innerHTML = '<div class="empty">No customers yet. Add one, or they appear automatically from requests and quotations.</div>'; }
    rows.forEach(function (c) {
      var b = document.createElement('button'); b.type = 'button'; b.className = 'customer-item' + (state.selectedCustomer === c.id ? ' selected' : '');
      var s1 = document.createElement('strong'); s1.textContent = c.name + (c.saved ? '' : '  · not saved yet');
      var s2 = document.createElement('span'); s2.textContent = [c.company, c.phone, c.email].filter(Boolean).join(' · ') || 'No contact details';
      b.appendChild(s1); b.appendChild(s2);
      b.addEventListener('click', function () { state.selectedCustomer = c.id; renderCustomers(); });
      wrap.appendChild(b);
    });
    var sel = all.filter(function (c) { return c.id === state.selectedCustomer; })[0];
    renderCustomerDetail(sel || null);
  }
  function renderCustomerDetail(c) {
    var box = document.getElementById('customer-detail'); box.textContent = '';
    if (!c) { box.innerHTML = '<div class="empty">Select a customer to see their full history.</div>'; return; }
    var h = historyFor(c);
    var paid = 0, open = 0;
    h.quotes.forEach(function (q) { if (q.Payment_Status === 'Paid') paid += num(q.Amount_Paid || q.Total); else if (q.Accepted_At) open += num(q.Total); });
    var title = document.createElement('h3'); title.textContent = c.name; box.appendChild(title);
    var meta = document.createElement('div'); meta.className = 'request-meta'; meta.textContent = [c.company, c.phone, c.email, c.address].filter(Boolean).join(' · '); box.appendChild(meta);
    if (c.notes) { var nt = document.createElement('p'); nt.className = 'request-message'; nt.textContent = 'Notes: ' + c.notes; box.appendChild(nt); }
    var stats = document.createElement('div'); stats.className = 'cust-stats';
    [['Requests', h.requests.length], ['Quotations', h.quotes.length], ['Total paid', fmt(paid)]].forEach(function (s) { var d = document.createElement('div'); var a = document.createElement('span'); a.textContent = s[0]; var b = document.createElement('strong'); b.textContent = s[1]; d.appendChild(a); d.appendChild(b); stats.appendChild(d); });
    box.appendChild(stats);
    if (open > 0) { var ow = document.createElement('p'); ow.className = 'request-meta'; ow.textContent = 'Invoiced and unpaid: ' + fmt(open); box.appendChild(ow); }
    var acts = document.createElement('div'); acts.className = 'cust-actions';
    function btn(text, cls, fn) { var b = document.createElement('button'); b.type = 'button'; b.className = 'button small ' + cls; b.textContent = text; b.addEventListener('click', fn); acts.appendChild(b); }
    btn('New quotation', 'primary', function () { startBlankQuote(c); });
    btn(c.saved ? 'Edit details' : 'Save to customers', 'ghost', function () { openCustomerForm(c); });
    btn('WhatsApp', 'ghost', function () {
      var ph = normalizeWhatsAppNumber(c.phone); if (!ph) { showMessage('No valid WhatsApp number saved for this customer.', 'error'); return; }
      window.open('https://wa.me/' + ph + '?text=' + encodeURIComponent('Hi ' + c.name + ', thank you for choosing ProEase Labs. '), '_blank');
    });
    if (c.email) btn('Email', 'ghost', function () { window.location.href = 'mailto:' + encodeURIComponent(c.email); });
    box.appendChild(acts);
    var items = [];
    h.requests.forEach(function (r) { items.push({ t: new Date(r.Timestamp).getTime() || 0, kind: 'request', r: r }); });
    h.quotes.forEach(function (q) { items.push({ t: new Date(q.Created_At).getTime() || 0, kind: 'quote', q: q }); });
    items.sort(function (a, b) { return b.t - a.t; });
    var hd = document.createElement('h3'); hd.textContent = 'History'; hd.style.fontSize = '13px'; box.appendChild(hd);
    if (!items.length) { var em = document.createElement('div'); em.className = 'empty'; em.textContent = 'No history yet. Create a quotation to start one.'; box.appendChild(em); }
    items.forEach(function (it) {
      var row = document.createElement('div'); row.className = 'history-item';
      var left = document.createElement('div'); var s = document.createElement('strong'); var sm = document.createElement('small');
      var act = document.createElement('div'); act.className = 'actions';
      function ab(text, fn) { var b = document.createElement('button'); b.type = 'button'; b.textContent = text; b.addEventListener('click', fn); act.appendChild(b); }
      if (it.kind === 'request') {
        s.textContent = 'Request ' + (it.r.Reference || '') + ' · ' + (it.r.Status || 'New');
        sm.textContent = [it.r.Timestamp, it.r.Inquiry_Category, it.r.Selected_Product].filter(Boolean).join(' · ');
        ab('Quote this', function () { startQuote(it.r); });
      } else {
        var q = it.q, items2 = []; try { items2 = JSON.parse(q.Line_Items_JSON || '[]'); } catch (ignore) {}
        s.textContent = q.Quote_ID + ' · ' + fmt(q.Total) + ' · ' + (q.Payment_Status || q.Status || 'Draft');
        sm.textContent = [String(q.Created_At || '').slice(0, 10), items2.map(function (l) { return l.description; }).filter(Boolean).join(', ')].filter(Boolean).join(' · ');
        ab('Open', function () { openQuote(q); });
        ab('WhatsApp', function () { whatsappSaved(q); });
        if (q.Payment_Status !== 'Paid') ab('Record payment', function () { showView('payments'); openPayRecord(q); });
      }
      left.appendChild(s); left.appendChild(sm); row.appendChild(left); row.appendChild(act); box.appendChild(row);
    });
  }
  function openCustomerForm(c) {
    var f = document.getElementById('customer-form'); f.hidden = false;
    document.getElementById('customer-form-title').textContent = c && c.saved ? 'Edit customer' : (c ? 'Save customer' : 'Add a customer');
    document.getElementById('cust-id').value = c && c.saved ? c.id : '';
    document.getElementById('cust-name').value = c ? c.name : '';
    document.getElementById('cust-company').value = c ? c.company : '';
    document.getElementById('cust-email').value = c ? c.email : '';
    document.getElementById('cust-phone').value = c ? c.phone : '';
    document.getElementById('cust-address').value = c ? c.address : '';
    document.getElementById('cust-notes').value = c ? c.notes : '';
    f.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  function submitCustomer(ev) {
    ev.preventDefault();
    var btn = this.querySelector('[type="submit"]'); btn.disabled = true;
    post('adminCustomerSave', { customer: { Customer_ID: document.getElementById('cust-id').value, Name: document.getElementById('cust-name').value.trim(), Company: document.getElementById('cust-company').value.trim(), Email: document.getElementById('cust-email').value.trim(), Phone: document.getElementById('cust-phone').value.trim(), Address: document.getElementById('cust-address').value.trim(), Notes: document.getElementById('cust-notes').value.trim() } })
      .then(function (r) { showMessage('Customer saved.', 'success'); document.getElementById('customer-form').hidden = true; state.selectedCustomer = r.customer && r.customer.Customer_ID; loadData(); })
      .catch(function (err) { showMessage(err.message, 'error'); })
      .then(function () { btn.disabled = false; });
  }
  function startBlankQuote(c) {
    startQuote({ Name: c ? c.name : '', Company: c ? c.company : '', Email: c ? c.email : '', Phone_WhatsApp: c ? c.phone : '' });
    document.getElementById('request-reference').value = '';
    document.getElementById('quote-context').textContent = c ? 'Direct quotation for ' + c.name + ' (outside the website)' : 'New direct quotation (outside the website)';
    state.lines = [{ description: '', quantity: 1, unitPrice: 0 }]; renderLines();
    document.getElementById('customer-name').focus();
  }

  loginForm.addEventListener('submit', function (ev) {
    ev.preventDefault();
    var button = loginForm.querySelector('button'); button.disabled = true; loginNote.textContent = 'Checking access…';
    post('adminLogin', { password: document.getElementById('admin-password').value })
      .then(function (result) { document.getElementById('admin-password').value = ''; signIn(result.token, 'owner', false); })
      .catch(function (err) { loginNote.textContent = err.message; })
      .then(function () { button.disabled = false; });
  });
  document.getElementById('show-worker-login').addEventListener('click', function () {
    document.getElementById('owner-login-panel').hidden = true; document.getElementById('worker-login-panel').hidden = false;
    document.getElementById('worker-email').focus();
  });
  document.getElementById('show-owner-login').addEventListener('click', function () {
    document.getElementById('worker-login-panel').hidden = true; document.getElementById('owner-login-panel').hidden = false;
    document.getElementById('admin-password').focus();
  });
  document.getElementById('worker-login-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var button = this.querySelector('[type="submit"]'), note = document.getElementById('worker-login-note');
    button.disabled = true; note.textContent = 'Checking assigned access…';
    post('workerLogin', { email: document.getElementById('worker-email').value.trim(), password: document.getElementById('worker-code').value })
      .then(function (result) {
        document.getElementById('worker-code').value = '';
        signIn(result.token, 'worker', result.mustChangePassword);
      }).catch(function (err) { note.textContent = err.message; })
      .then(function () { button.disabled = false; });
  });
  document.getElementById('change-password-button').addEventListener('click', function () {
    document.getElementById('workspace-content').hidden = true;
    document.getElementById('change-password-panel').hidden = false;
    document.getElementById('signed-in-label').textContent = 'Change your password';
  });
  document.getElementById('change-password-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var first = document.getElementById('new-worker-password').value, second = document.getElementById('confirm-worker-password').value;
    if (first !== second) { showMessage('The passwords do not match.', 'error'); return; }
    var button = this.querySelector('[type="submit"]'); button.disabled = true;
    post('adminWorkerChangePassword', { newPassword: first }).then(function () {
      document.getElementById('new-worker-password').value = ''; document.getElementById('confirm-worker-password').value = '';
      sessionStorage.setItem('proease_force_password_change', '0');
      document.getElementById('change-password-panel').hidden = true; document.getElementById('workspace-content').hidden = false;
      applyRoleUi(); loadData(); showMessage('Your password has been changed.', 'success');
    }).catch(function (err) { showMessage(err.message, 'error'); })
      .then(function () { button.disabled = false; });
  });
  document.getElementById('logout').addEventListener('click', function () { signOut(true); });
  document.getElementById('refresh').addEventListener('click', loadData);
  document.getElementById('quick-add-project').addEventListener('click', function () { resetProjectForm(); openProjectForm(); });
  document.getElementById('project-search').addEventListener('input', renderProjects);
  document.getElementById('project-status-filter').addEventListener('change', renderProjects);
  document.getElementById('request-status-filter').addEventListener('change', renderRequests);
  document.getElementById('export-requests').addEventListener('click', exportRequests);
  document.getElementById('quote-search').addEventListener('input', renderQuotes);
  document.getElementById('pay-filter').addEventListener('change', renderPayments);
  document.getElementById('pay-search').addEventListener('input', renderPayments);
  document.getElementById('pay-record').addEventListener('submit', submitPayRecord);
  document.getElementById('pay-cancel').addEventListener('click', function () { document.getElementById('pay-record').hidden = true; payTarget = null; });
  document.querySelectorAll('.admin-nav-link').forEach(function (link) {
    link.addEventListener('click', function (ev) { ev.preventDefault(); showView(link.getAttribute('data-view-link') || 'overview'); });
  });
  document.getElementById('new-quote').addEventListener('click', function () { startBlankQuote(null); });
  document.getElementById('quote-customer-pick').addEventListener('change', function () {
    var c = buildCustomers().filter(function (x) { return x.id === document.getElementById('quote-customer-pick').value; })[0];
    if (c) startBlankQuote(c);
    document.getElementById('quote-customer-pick').value = '';
  });
  document.getElementById('customer-search').addEventListener('input', renderCustomers);
  document.getElementById('new-customer').addEventListener('click', function () { openCustomerForm(null); });
  document.getElementById('cancel-customer').addEventListener('click', function () { document.getElementById('customer-form').hidden = true; });
  document.getElementById('customer-form').addEventListener('submit', submitCustomer);
  document.getElementById('new-project').addEventListener('click', function () { resetProjectForm(); openProjectForm(); });
  document.getElementById('cancel-project').addEventListener('click', resetProjectForm);
  document.getElementById('project-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var button = this.querySelector('[type="submit"]'); button.disabled = true; button.textContent = 'Saving…';
    var project = {
      Project_ID: document.getElementById('project-id').value,
      Project_Name: document.getElementById('project-name').value.trim(),
      Project_Type: document.getElementById('project-type').value,
      Status: document.getElementById('project-status').value,
      Product_Slug: document.getElementById('project-product-slug').value.trim(),
      Public_URL: document.getElementById('project-public-url').value.trim(),
      Preview_URL: document.getElementById('project-preview-url').value.trim(),
      Admin_URL: document.getElementById('project-admin-url').value.trim(),
      Public_Listing: document.getElementById('project-public-listing').checked ? 'TRUE' : 'FALSE',
      Sort_Order: document.getElementById('project-sort').value,
      Notes: document.getElementById('project-notes').value.trim()
    };
    post('adminProjectSave', { project: project }).then(function (result) {
      resetProjectForm();
      loadData();
      showMessage((result.project.Project_Name || 'Project') + ' saved to the shared project directory.', 'success');
    }).catch(function (err) { showMessage(err.message, 'error'); })
      .then(function () { button.disabled = false; button.textContent = 'Save project'; });
  });
  document.getElementById('new-user').addEventListener('click', function () { resetUserForm(); document.getElementById('user-form').hidden = false; document.getElementById('user-name').focus(); });
  document.getElementById('cancel-user').addEventListener('click', resetUserForm);
  document.getElementById('user-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var button = this.querySelector('[type="submit"]'); button.disabled = true;
    var user = {
      User_ID: document.getElementById('user-id').value,
      Display_Name: document.getElementById('user-name').value.trim(),
      Email: document.getElementById('user-email').value.trim(),
      Temporary_Code: document.getElementById('user-code').value,
      Status: document.getElementById('user-status').value
    };
    post('adminUserSave', { user: user }).then(function (result) {
      document.getElementById('user-code').value = '';
      resetUserForm(); loadData();
      showMessage((result.user.Display_Name || result.user.Email) + ' access saved. ' + (result.temporaryCodeSet ? 'The worker must change the temporary code at next sign-in.' : ''), 'success');
    }).catch(function (err) { showMessage(err.message, 'error'); })
      .then(function () { button.disabled = false; });
  });
  document.getElementById('new-feature').addEventListener('click', function () { resetFeatureForm(); openFeatureForm(); });
  document.getElementById('cancel-feature').addEventListener('click', resetFeatureForm);
  document.getElementById('feature-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var button = this.querySelector('[type="submit"]'); button.disabled = true; button.textContent = 'Saving…';
    var feature = {
      Feature_ID: document.getElementById('feature-id').value,
      Feature_Name: document.getElementById('feature-name').value.trim(),
      Description: document.getElementById('feature-description').value.trim(),
      Default_Price: document.getElementById('feature-price').value,
      Sort_Order: document.getElementById('feature-sort').value,
      Active: document.getElementById('feature-active').checked ? 'TRUE' : 'FALSE'
    };
    post('adminFeatureSave', { feature: feature }).then(function (result) {
      resetFeatureForm(); loadData();
      showMessage((result.feature.Feature_Name || 'Feature') + ' saved. Active features are now available on the website request form.', 'success');
    }).catch(function (err) { showMessage(err.message, 'error'); })
      .then(function () { button.disabled = false; button.textContent = 'Save feature'; });
  });
  document.getElementById('request-search').addEventListener('input', renderRequests);
  document.getElementById('add-line').addEventListener('click', function () { addLine('', 1, 0); });
  document.getElementById('add-catalog').addEventListener('click', function () {
    var parts = document.getElementById('catalog-select').value.split(':');
    if (parts[0] === 'feature') {
      var feature = state.features[Number(parts[1])];
      if (feature) addLine(feature.Feature_Name || 'Website feature', 1, parsePrice(feature.Default_Price));
      return;
    }
    var p = parts[0] === 'product' ? state.products[Number(parts[1])] : null, tierIndex = Number(parts[2]);
    if (!p) return;
    var tier = tierIndex ? { name: p['Tier' + tierIndex + '_Name'], price: p['Tier' + tierIndex + '_Price'] } : null;
    addLine(p.Product_Name + (tier && tier.name ? ' — ' + tier.name : ''), 1, tier ? parsePrice(tier.price) : 0);
  });
  lineBody.addEventListener('input', function (ev) {
    var index = Number(ev.target.dataset.index), field = ev.target.dataset.field;
    if (!field || !state.lines[index]) return;
    state.lines[index][field] = field === 'description' ? ev.target.value : Number(ev.target.value);
    var tr = ev.target.closest('tr');
    if (tr) tr.children[3].firstChild.textContent = fmt((Number(state.lines[index].quantity) || 0) * (Number(state.lines[index].unitPrice) || 0));
    calculate();
  });
  lineBody.addEventListener('click', function (ev) {
    if (ev.target.dataset.remove == null) return;
    state.lines.splice(Number(ev.target.dataset.remove), 1); renderLines();
  });
  document.getElementById('discount-value').addEventListener('input', calculate);
  document.getElementById('discount-type').addEventListener('change', calculate);
  document.getElementById('save-quote').addEventListener('click', function () { saveDraft().then(loadData).catch(function (err) { showMessage(err.message, 'error'); }); });
  document.getElementById('download-pdf').addEventListener('click', function () {
    saveDraft().then(getPdf).then(function (result) { downloadFile(fileFromPdf(result)); showMessage('PDF downloaded.', 'success'); })
      .catch(function (err) { showMessage(err.message, 'error'); });
  });
  document.getElementById('view-quote').addEventListener('click', function () {
    saveDraft().then(getPdf).then(function (result) { openDocumentPreview(result, 'Quotation ' + state.quoteId); })
      .catch(function (err) { showMessage(err.message, 'error'); });
  });
  document.getElementById('download-invoice').addEventListener('click', function () { downloadDocument('invoice'); });
  document.getElementById('create-receipt').addEventListener('click', function () {
    saveDraft().then(function () {
      var total = Math.max(0, Number(document.getElementById('grand-total').textContent.replace(/[^0-9.]/g, '')) || 0);
      document.getElementById('receipt-amount').value = total.toFixed(2);
      document.getElementById('receipt-date').value = new Date().toISOString().slice(0, 10);
      document.getElementById('receipt-reference').value = '';
      document.getElementById('receipt-dialog').showModal();
    }).catch(function (err) { showMessage(err.message, 'error'); });
  });
  document.getElementById('receipt-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var receipt = {
      amount: document.getElementById('receipt-amount').value,
      method: document.getElementById('receipt-method').value,
      paymentDate: document.getElementById('receipt-date').value,
      reference: document.getElementById('receipt-reference').value.trim()
    };
    getDocument('receipt', receipt).then(function (result) {
      document.getElementById('receipt-dialog').close();
      downloadFile(fileFromPdf(result));
      showMessage('Receipt PDF generated.', 'success');
    }).catch(function (err) { showMessage(err.message, 'error'); });
  });
  document.getElementById('validity-days').addEventListener('change', syncValidUntilFromDays);
  document.getElementById('valid-until').addEventListener('change', syncDaysFromValidUntil);
  document.getElementById('valid-until').min = todayStr(); syncValidUntilFromDays();
  document.getElementById('send-email').addEventListener('click', sendEmail);
  document.getElementById('copy-pay-link').addEventListener('click', function () { copyPayLink(state.quoteId); });
  document.getElementById('share-whatsapp').addEventListener('click', shareWhatsApp);
  document.getElementById('close-pdf-dialog').addEventListener('click', function () { document.getElementById('pdf-dialog').close(); });
  document.getElementById('pdf-dialog').addEventListener('close', function () {
    document.getElementById('pdf-frame').src = 'about:blank';
    if (state.previewUrl) { URL.revokeObjectURL(state.previewUrl); state.previewUrl = ''; }
  });
  document.getElementById('close-receipt-dialog').addEventListener('click', function () { document.getElementById('receipt-dialog').close(); });

  var savedToken = sessionStorage.getItem('proease_admin_session');
  if (savedToken) {
    state.token = savedToken; state.role = sessionStorage.getItem('proease_admin_role') || 'owner';
    loginWrap.hidden = true; workspace.hidden = false;
    document.getElementById('change-password-button').hidden = state.role !== 'worker';
    if (sessionStorage.getItem('proease_force_password_change') === '1') showPasswordChange();
    else { applyRoleUi(); loadData(); }
  }
  else if (!config.API_URL) loginNote.textContent = 'The sheet connection is not deployed yet. The console will work after the Apps Script web app URL is added to the site config.';
})();

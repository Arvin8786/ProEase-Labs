/* Private request inbox and quotation console. All privileged reads/writes are server-authenticated. */
(function () {
  'use strict';
  var config = window.PROEASE_CONFIG || {};
  var state = { token: '', role: '', adminVersion: 0, requests: [], products: [], projects: [], features: [], users: [], quotations: [], lines: [], quoteId: '', currency: 'MYR', previewUrl: '', inquiryCategories: [], enquiryChannels: [] };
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
  var Billing = window.Billing, Lookup = window.CustomerLookup;
  function todayKL() { return new Date(new Date().getTime() + 8 * 3600000).toISOString().slice(0, 10); }
  function dueDays() { var n = Math.floor(Number((state.company || {}).invoice_due_days)); return isFinite(n) && n >= 0 && n <= 365 ? n : 7; }
  function dueOf(q) { return Billing ? Billing.dueInfo(q, todayKL(), dueDays()) : { state: 'none', alert: false, label: '' }; }
  function stageOf(q) { return Billing ? Billing.stage(q, todayKL()) : (q.Accepted_At ? 'accepted' : 'draft'); }
  function savedCustomers() { return Lookup ? Lookup.fromRows(state.customers) : []; }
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
    document.dispatchEvent(new CustomEvent('proease:signout'));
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
      state.intakeRequests = data.intakeRequests || [];
      state.intakeQuestions = data.intakeQuestions || [];
      state.setupImports = data.setupImports || [];
      state.inquiryCategories = data.inquiryCategories || [];
      state.enquiryChannels = data.enquiryChannels || [];
      state.company = data.company || {};
      state.registry = data.registry || null;
      state.billing = data.billing || null;
      state.currency = (data.company && data.company.currency) || 'MYR';
      document.getElementById('feature-price-label').childNodes[0].textContent = 'Default charge (' + (state.currency === 'MYR' ? 'RM' : state.currency) + ')';
      document.getElementById('metric-projects').textContent = state.projects.length;
      document.getElementById('metric-open').textContent = state.requests.filter(function (r) { return !/^(won|lost|closed)$/i.test(r.Status || ''); }).length;
      document.getElementById('metric-quotes').textContent = state.role === 'owner' ? state.quotations.length : '—';
      document.getElementById('metric-products').textContent = state.products.length;
      document.getElementById('metric-pay-review').textContent = state.role === 'owner' ? state.quotations.filter(function (q) { return q.Payment_Status === 'Pending Verification' || dueOf(q).alert; }).length : '—';
      document.getElementById('metric-customers').textContent = state.role === 'owner' ? buildCustomers().length : '—';
      renderRequests();
      renderProjects();
      renderFeatures();
      renderUsers();
      renderCatalog();
      renderQuotes();
      renderPayments();
      renderCustomers();
      renderIntakeFilters();
      renderIntake();
      attachLookups();
      showView(state.view || sessionStorage.getItem('proease_admin_view') || 'overview');
      setSyncStatus('Database synced successfully.');
      document.dispatchEvent(new CustomEvent('proease:data'));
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
      if (owner) {
        edit.addEventListener('click', function () { editProject(project); }); actions.appendChild(edit);
        // Customer setup lives in its own tab. Directory entries seeded from the product catalogue are not customer projects.
        if (project.Project_Code || !project.Product_Slug) {
          var setup = document.createElement('button'); setup.type = 'button'; setup.className = 'button ghost small';
          setup.textContent = project.Project_Code ? 'Setup · ' + project.Project_Code : 'Approve for setup';
          setup.addEventListener('click', function () { if (window.ProEaseSetup) window.ProEaseSetup.open(project.Project_ID); });
          actions.appendChild(setup);
        }
        card.appendChild(actions);
      }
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
  /* Intake forms sent for this enquiry (linked by Enquiry_Ref on Intake_Requests). Visible to workers too. */
  function appendEnquiryIntakes(card, r) {
    if (!window.IntakePrefill) return;
    var linked = window.IntakePrefill.intakesFor(r.Reference, state.intakeRequests).filter(function (it) { return it.Link_Status !== 'Deleted' && it.Link_Status !== 'Superseded'; });
    if (!linked.length) return;
    var box = document.createElement('div'); box.className = 'request-intakes';
    var label = document.createElement('span'); label.textContent = 'Intake form:'; box.appendChild(label);
    linked.forEach(function (it) {
      var b = document.createElement('button'); b.type = 'button'; b.className = 'text-button';
      b.textContent = it.Intake_ID + ' · ' + (it.Link_Status || it.Status || '');
      b.addEventListener('click', function () { openIntakeRecord(it.Intake_ID); });
      box.appendChild(b);
    });
    card.appendChild(box);
  }
  function openIntakeRecord(id) {
    state.selectedIntake = id;
    document.getElementById('intake-status-filter').value = '';
    document.getElementById('intake-product-filter').value = '';
    document.getElementById('intake-search').value = '';
    renderIntake(); showView('intake');
  }
  function openEnquiry(reference) {
    document.getElementById('request-status-filter').value = '';
    document.getElementById('request-search').value = reference;
    renderRequests(); showView('requests');
  }
  /* ---- add an enquiry by hand (owner only; the server enforces it) ---- */
  function fillSelect(id, values, placeholder) {
    var sel = document.getElementById(id); sel.textContent = '';
    if (placeholder) { var o0 = document.createElement('option'); o0.value = ''; o0.textContent = placeholder; sel.appendChild(o0); }
    values.forEach(function (v) { var o = document.createElement('option'); o.value = v; o.textContent = v; sel.appendChild(o); });
  }
  function openEnquiryForm() {
    var form = document.getElementById('enquiry-form');
    if (!state.enquiryChannels.length) { showMessage('Update Code.gs in Apps Script to add enquiries by hand.', 'error'); return; }
    form.reset(); state.enquiryCustomerId = '';
    fillSelect('enquiry-channel', state.enquiryChannels, 'Choose…');
    fillSelect('enquiry-category', state.inquiryCategories, 'Choose…');
    fillSelect('enquiry-product', (state.products || []).map(function (p) { return p.Product_Name; }).filter(Boolean).concat(['Custom Project']));
    document.getElementById('enquiry-product').value = 'Custom Project';
    form.hidden = false;
    document.getElementById('enquiry-name').focus();
  }
  function saveEnquiry(ev) {
    ev.preventDefault();
    var button = document.getElementById('enquiry-save');
    var v = function (id) { return document.getElementById(id).value.trim(); };
    var enquiry = { customerId: state.enquiryCustomerId || '', name: v('enquiry-name'), company: v('enquiry-company'), email: v('enquiry-email'), phone: v('enquiry-phone'), channel: v('enquiry-channel'), category: v('enquiry-category'), product: v('enquiry-product'), plan: v('enquiry-plan'), message: v('enquiry-message'), notes: v('enquiry-notes') };
    if (!enquiry.email && !enquiry.phone) { showMessage('Enter an email address or a WhatsApp / phone number.', 'error'); return; }
    button.disabled = true; button.textContent = 'Saving…';
    post('adminEnquiryAdd', { enquiry: enquiry }).then(function (res) {
      document.getElementById('enquiry-form').hidden = true; state.enquiryCustomerId = '';
      document.getElementById('request-status-filter').value = '';
      document.getElementById('request-search').value = '';
      showMessage('Enquiry ' + res.reference + ' added. Use Send intake form on it when you are ready.', 'success');
      loadData();
    }).catch(function (err) { showMessage(err.message, 'error'); })
      .then(function () { button.disabled = false; button.textContent = 'Save enquiry'; });
  }
  document.getElementById('new-enquiry').addEventListener('click', openEnquiryForm);
  document.getElementById('cancel-enquiry').addEventListener('click', function () { document.getElementById('enquiry-form').hidden = true; });
  document.getElementById('enquiry-form').addEventListener('submit', saveEnquiry);

  function renderRequests() {
    var owner = state.role === 'owner';
    var rows = filteredRequests();
    requestList.textContent = '';
    if (!rows.length) { requestList.innerHTML = '<div class="empty">No requests match these filters.</div>'; return; }
    rows.forEach(function (r) {
      try { requestList.appendChild(requestCard(r, owner)); }
      catch (err) {
        var broken = document.createElement('article'); broken.className = 'request-card';
        broken.textContent = (r.Reference || 'A request') + ' could not be shown (' + err.message + '). Refresh the page; if it stays, check this row in the sheet.';
        requestList.appendChild(broken);
      }
    });
  }
  function quotesForRequest(ref) {
    return (state.quotations || []).filter(function (q) { return ref && String(q.Request_Reference || '').replace(/^'/, '') === ref; });
  }
  /** Follow-up line and buttons for a request whose quotation is sent but not accepted, or a note when it was accepted. */
  function appendQuoteStatus(card, r) {
    var quotes = quotesForRequest(r.Reference);
    if (!quotes.length) return;
    var accepted = quotes.filter(function (q) { return Billing && Billing.isAccepted(q); })[0];
    var box = document.createElement('div'); box.className = 'quote-remark';
    if (accepted) {
      var due = dueOf(accepted);
      box.className += due.alert ? ' due-alert' : ' remark-done';
      box.textContent = 'Quotation ' + accepted.Quote_ID + ' accepted · invoice ' + (accepted.Invoice_No || 'INV-' + accepted.Quote_ID) + ' · ' + due.label + '. It is under New project requests.';
      card.appendChild(box); return;
    }
    var open = quotes.filter(function (q) { var f = Billing && Billing.followUp(q, todayKL()); return f; })[0];
    if (!open) return;
    var f = Billing.followUp(open, todayKL());
    var span = document.createElement('span'); span.textContent = 'Quotation ' + open.Quote_ID + ' · ' + fmt(open.Total) + ' · ' + f.text; box.appendChild(span);
    var acts = document.createElement('span'); acts.className = 'remark-actions';
    var fu = document.createElement('button'); fu.type = 'button'; fu.className = 'button whatsapp small'; fu.textContent = f.stage === 'sent' ? 'Follow up on WhatsApp' : 'Send on WhatsApp';
    fu.addEventListener('click', function () { if (f.stage === 'sent') followUpWhatsApp(open, 'followup'); else whatsappSaved(open); });
    var ac = document.createElement('button'); ac.type = 'button'; ac.className = 'button ghost small'; ac.textContent = 'Mark as accepted';
    ac.addEventListener('click', function () { markAccepted(open); });
    acts.appendChild(fu); acts.appendChild(ac); box.appendChild(acts);
    if (f.due) box.className += ' remark-due';
    card.appendChild(box);
  }
  function requestCard(r, owner) {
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
      detail.textContent = [/^Manual: /.test(r.Source_Page || '') ? r.Source_Page.replace(/^Manual: /, 'By hand · ') : '', r.Inquiry_Category, r.Selected_Product, r.Selected_Plan, r.Email || r.Phone_WhatsApp, r.Timestamp ? intakeWhen(r.Timestamp) : ''].filter(Boolean).join(' · '); card.appendChild(detail);
      if (r.Requested_Features) { var features = document.createElement('p'); features.className = 'request-features'; features.textContent = 'Requested features: ' + r.Requested_Features.split('|').map(function (v) { return v.trim(); }).filter(Boolean).join(' · '); card.appendChild(features); }
      if (r.Message_Requirements) { var note = document.createElement('p'); note.className = 'request-message'; note.textContent = r.Message_Requirements; card.appendChild(note); }
      appendEnquiryIntakes(card, r);
      if (owner) appendQuoteStatus(card, r);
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
        var quoteHint = document.createElement('span'); quoteHint.className = 'request-meta'; quoteHint.textContent = 'Reply, send the fill-up form, or quote'; quoteAction.appendChild(quoteHint);
        var quoteButtons = document.createElement('div'); quoteButtons.className = 'request-buttons';
        var company = (state.company || {});
        var waUrl = window.IntakePrefill ? window.IntakePrefill.whatsappReplyUrl(r, company.whatsapp_reply_message, company.brand_name) : null;
        var waButton = document.createElement('button'); waButton.type = 'button'; waButton.className = 'button whatsapp small';
        if (waUrl) { waButton.textContent = 'Reply on WhatsApp'; waButton.title = 'Opens WhatsApp with a thank-you message you can edit before sending'; waButton.addEventListener('click', function () { window.open(waUrl, '_blank', 'noopener'); }); }
        else { waButton.textContent = 'No WhatsApp number'; waButton.disabled = true; }
        var intakeButton = document.createElement('button'); intakeButton.type = 'button'; intakeButton.className = 'button ghost small'; intakeButton.textContent = 'Send fill-up form'; intakeButton.addEventListener('click', function () { sendIntakeForEnquiry(r); });
        var quoteButton = document.createElement('button'); quoteButton.type = 'button'; quoteButton.className = 'button primary small'; quoteButton.textContent = 'Build quotation'; quoteButton.addEventListener('click', function () { startQuote(r); });
        quoteButtons.appendChild(waButton); quoteButtons.appendChild(intakeButton); quoteButtons.appendChild(quoteButton);
        quoteAction.appendChild(quoteButtons); card.appendChild(quoteAction);
      } else if (r.Follow_Up_Notes) {
        var workerNote = document.createElement('p'); workerNote.className = 'request-meta'; workerNote.textContent = 'Follow-up: ' + r.Follow_Up_Notes; card.appendChild(workerNote);
      }
      return card;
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
  function addLine(description, quantity, unitPrice, note) {
    state.lines.push({ description: description || '', quantity: quantity || 1, unitPrice: unitPrice == null ? 0 : unitPrice, note: note || '' });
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
      var noteInput = document.createElement('textarea'); noteInput.className = 'line-note'; noteInput.rows = 1; noteInput.maxLength = 500; noteInput.placeholder = 'Note for this line (optional, shown on the quotation)';
      noteInput.setAttribute('aria-label', 'Note for this line'); noteInput.value = line.note || ''; noteInput.dataset.index = index; noteInput.dataset.field = 'note';
      descCell.appendChild(desc); descCell.appendChild(noteInput); qtyCell.appendChild(qty); priceCell.appendChild(price); amountCell.appendChild(total); actionCell.appendChild(remove);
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
    document.getElementById('quote-context').textContent = request.Reference ? 'From request ' + request.Reference + (request.Selected_Product ? ' · ' + request.Selected_Product : '') : 'New quotation';
    state.quoteId = '';
    state.quoteCustomerId = request.Customer_ID || '';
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
    var formTop = document.getElementById('quote-panel');
    if (formTop && formTop.scrollIntoView) setTimeout(function () { formTop.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 30);
    showMessage('Quotation started for ' + (request.Name || 'the customer') + '. Check the lines, then Save changes.', 'success');
  }
  function quotePayload() {
    return {
      quoteId: state.quoteId,
      requestReference: document.getElementById('request-reference').value,
      customerName: document.getElementById('customer-name').value.trim(),
      customerCompany: document.getElementById('customer-company').value.trim(),
      customerEmail: document.getElementById('customer-email').value.trim(),
      customerPhone: document.getElementById('customer-phone').value.trim(),
      customerId: state.quoteCustomerId || '',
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
      if (result.quote.Customer_ID) state.quoteCustomerId = result.quote.Customer_ID;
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
  function quoteMatchesStage(q, filter) {
    var st = stageOf(q), f = Billing ? Billing.followUp(q, todayKL()) : null;
    if (filter === 'all') return true;
    if (filter === 'open') return st === 'draft' || st === 'sent';
    if (filter === 'followup') return !!(f && f.due);
    return st === filter;
  }
  function renderQuotes() {
    var wrap = document.getElementById('quote-list'); wrap.textContent = '';
    var query = (document.getElementById('quote-search').value || '').trim().toLowerCase();
    var filterEl = document.getElementById('quote-stage-filter'), filter = filterEl ? filterEl.value : 'open';
    var quotes = state.quotations.filter(function (q) {
      if (!quoteMatchesStage(q, filter)) return false;
      return [q.Quote_ID, q.Customer_Name, q.Customer_Company, q.Customer_Email, q.Customer_ID, q.Status, q.Request_Reference].join(' ').toLowerCase().indexOf(query) !== -1;
    });
    var accepted = state.quotations.filter(function (q) { return Billing && Billing.isAccepted(q); }).length;
    var note = document.getElementById('quote-list-note');
    if (note) note.textContent = 'Accepted quotations (' + accepted + ') move to New project requests, and their invoices and payments to Payments.';
    if (!quotes.length) { wrap.innerHTML = '<div class="empty">No quotations for this filter.</div>'; return; }
    quotes.slice(0, 60).forEach(function (q) {
      try { wrap.appendChild(quoteRow(q)); } catch (err) { var e = document.createElement('div'); e.className = 'quote-row'; e.textContent = (q.Quote_ID || 'A quotation') + ' could not be shown (' + err.message + ').'; wrap.appendChild(e); }
    });
  }
  function quoteRow(q) {
    var st = stageOf(q), f = Billing ? Billing.followUp(q, todayKL()) : null;
    var row = document.createElement('div'); row.className = 'quote-row';
    var left = document.createElement('div'); left.className = 'quote-row-main';
    var label = document.createElement('span');
    var stageText = { draft: 'Draft', sent: 'Sent', expired: 'Expired', accepted: 'Accepted', paid: 'Paid', closed: q.Status || 'Closed' }[st] || q.Status || 'Draft';
    label.textContent = [q.Quote_ID, q.Customer_Name, q.Customer_ID, stageText, q.Status === 'Negotiating' ? 'Changes requested' : '', q.Status === 'Superseded' ? 'Superseded by ' + q.Superseded_By : ''].filter(Boolean).join(' · ');
    left.appendChild(label);
    if (f && (st === 'sent' || st === 'draft')) {
      var rm = document.createElement('small'); rm.className = 'quote-remark' + (f.due ? ' remark-due' : ''); rm.textContent = f.text; left.appendChild(rm);
    }
    var actions = document.createElement('div'); actions.className = 'quote-row-actions';
    var amount = document.createElement('strong'); amount.textContent = fmt(q.Total); actions.appendChild(amount);
    function btn(text, fn, cls) { var b = document.createElement('button'); b.type = 'button'; b.textContent = text; if (cls) b.className = cls; b.addEventListener('click', fn); actions.appendChild(b); }
    btn('View', function () { viewSavedQuote(q); });
    if (st === 'draft' || st === 'sent' || st === 'expired') btn('Open / edit', function () { openQuote(q); });
    if (st === 'sent') btn('Follow up on WhatsApp', function () { followUpWhatsApp(q, 'followup'); }, 'wa-btn');
    else if (st === 'draft') btn('WhatsApp', function () { whatsappSaved(q); });
    if (st === 'draft' || st === 'sent') { btn('Email', function () { emailSaved(q); }); btn('Pay link', function () { copyPayLink(q.Quote_ID); }); btn('Mark as accepted', function () { markAccepted(q); }); }
    if (st === 'accepted' || st === 'paid') btn('Open in Payments', function () { showView('payments'); document.getElementById('pay-filter').value = 'all'; document.getElementById('pay-search').value = q.Quote_ID; renderPayments(); });
    if ((q.Status === 'Negotiating' || st === 'sent' || st === 'expired') && q.Status !== 'Superseded' && !q.Accepted_At) {
      btn('Issue new revision', function () {
        var until = window.prompt('New revision of ' + q.Quote_ID + '. Valid until (YYYY-MM-DD)?', '');
        if (!until) return;
        post('adminQuoteRevise', { quoteId: q.Quote_ID, changes: { validUntil: until.trim() } }).then(function (r) { showMessage(r.message || 'New revision created. Open it to change the lines.', 'success'); loadData(); }).catch(function (err) { showMessage(err.message, 'error'); });
      });
    }
    row.appendChild(left); row.appendChild(actions);
    return row;
  }
  /** Owner records that the customer accepted (for example on the phone). The server issues the invoice number and due date. */
  function markAccepted(q) {
    if (!window.confirm('Mark ' + q.Quote_ID + ' (' + fmt(q.Total) + ', ' + (q.Customer_Name || 'customer') + ') as accepted?\n\nThis issues invoice INV-' + q.Quote_ID + ' with a due date, moves it to New project requests and Payments, and locks the quotation from editing. Nothing is sent to the customer.')) return;
    var who = window.prompt('Who accepted it, and how? (for the record, e.g. "Ali, by phone")', q.Customer_Name ? q.Customer_Name + ', by WhatsApp' : '');
    if (who === null) return;
    post('adminQuoteMarkAccepted', { quoteId: q.Quote_ID, acceptedBy: who.trim() })
      .then(function (r) { showMessage(r.message, 'success'); state.selectedIntake = 'Q:' + q.Quote_ID; loadData(); })
      .catch(function (err) { showMessage(err.message, 'error'); });
  }
  /** WhatsApp with the follow-up (quoted, not accepted) or payment reminder (invoice unpaid) message from Company_Profile. */
  function followUpWhatsApp(q, kind) {
    var waTab = window.open('about:blank', '_blank');
    if (!waTab) { showMessage('Allow pop-ups for this admin site, then try again.', 'error'); return; }
    post('adminQuoteMessage', { quoteId: q.Quote_ID, kind: kind }).then(function (msg) {
      var phone = normalizeWhatsAppNumber(msg.phone);
      if (!phone) throw new Error('No WhatsApp number for ' + (q.Customer_Name || 'this customer') + '. Add one to the quotation or the customer profile.');
      waTab.location = 'https://wa.me/' + phone + '?text=' + encodeURIComponent(msg.text);
      showMessage('WhatsApp opened to +' + phone + ' with the ' + (kind === 'reminder' ? 'payment reminder' : 'follow-up') + ' ready. Edit it there if you like, then send.', 'success');
    }).catch(function (err) { if (waTab && !waTab.closed) waTab.close(); showMessage(err.message, 'error'); });
  }
  function openQuote(quote) {
    showView('quotations');
    var lines = [];
    try { lines = JSON.parse(quote.Line_Items_JSON || '[]'); } catch (ignore) {}
    state.quoteId = quote.Quote_ID;
    state.lines = lines.map(function (line) { return { description: line.description || '', quantity: Number(line.quantity) || 1, unitPrice: Number(line.unitPrice) || 0, note: line.note || '' }; });
    state.quoteCustomerId = quote.Customer_ID || '';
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
    if (Billing ? Billing.isAccepted(q) : q.Accepted_At) return 'unpaid';
    return '';
  }
  function renderPayments() {
    var wrap = document.getElementById('pay-list'); if (!wrap) return; wrap.textContent = '';
    var filter = document.getElementById('pay-filter').value;
    var query = (document.getElementById('pay-search').value || '').trim().toLowerCase();
    var all = (state.quotations || []).filter(function (q) { return payBucket(q) !== ''; });
    var counts = { review: 0, unpaid: 0, manual: 0, toyyib: 0 }, alerts = 0;
    all.forEach(function (q) { counts[payBucket(q)]++; if (dueOf(q).alert) alerts++; });
    document.getElementById('pay-summary').textContent = (alerts ? alerts + ' due within a day or overdue · ' : '') + counts.review + ' to review · ' + counts.unpaid + ' invoices unpaid · ' + counts.manual + ' paid outside ToyyibPay · ' + counts.toyyib + ' paid via ToyyibPay';
    var rows = all.filter(function (q) {
      if (filter === 'due') { var d = dueOf(q); if (!(d.alert || payBucket(q) === 'review')) return false; }
      else if (filter !== 'all' && payBucket(q) !== filter) return false;
      return [q.Quote_ID, q.Invoice_No, q.Receipt_No, q.Customer_Name, q.Customer_Company, q.Customer_ID, q.Payment_Ref, q.Payment_Method].join(' ').toLowerCase().indexOf(query) !== -1;
    });
    rows.sort(function (a, b) {
      var da = dueOf(a), db = dueOf(b);
      if (da.alert !== db.alert) return da.alert ? -1 : 1;
      return String(da.due || '9999') < String(db.due || '9999') ? -1 : String(da.due || '9999') > String(db.due || '9999') ? 1 : 0;
    });
    if (!rows.length) { wrap.innerHTML = '<div class="empty">' + (filter === 'due' ? 'Nothing due within a day, nothing overdue and no payment claims to check.' : 'Nothing to show for this filter.') + '</div>'; return; }
    rows.slice(0, 100).forEach(function (q) {
      try { wrap.appendChild(paymentRow(q)); } catch (err) { var e = document.createElement('div'); e.className = 'quote-row'; e.textContent = (q.Quote_ID || 'A payment') + ' could not be shown (' + err.message + ').'; wrap.appendChild(e); }
    });
  }
  function paymentRow(q) {
    var bucket = payBucket(q), due = dueOf(q);
    var row = document.createElement('div'); row.className = 'quote-row' + (due.alert ? ' due-alert' : '');
    var left = document.createElement('div'); left.className = 'quote-row-main';
    var label = document.createElement('span');
    var doc = bucket === 'manual' || bucket === 'toyyib' ? (q.Receipt_No || q.Invoice_No) : (q.Invoice_No || 'INV-' + q.Quote_ID);
    var detail = bucket === 'unpaid' ? 'Unpaid' : [q.Payment_Method, q.Payment_Ref, bucket === 'review' ? 'awaiting your check' : ''].filter(Boolean).join(' · ');
    label.textContent = [doc, q.Customer_Name, q.Customer_ID, detail].filter(Boolean).join(' · ');
    left.appendChild(label);
    if (due.label && bucket !== 'manual' && bucket !== 'toyyib') { var dl = document.createElement('small'); dl.className = 'due-label' + (due.alert ? ' due-alert-text' : ''); dl.textContent = due.label; left.appendChild(dl); }
    var actions = document.createElement('div'); actions.className = 'quote-row-actions';
    var amount = document.createElement('strong'); amount.textContent = fmt(bucket === 'manual' || bucket === 'toyyib' ? (q.Amount_Paid || q.Total) : q.Total); actions.appendChild(amount);
    function btn(text, fn) { var b = document.createElement('button'); b.type = 'button'; b.textContent = text; b.addEventListener('click', fn); actions.appendChild(b); }
    if (bucket === 'review') { btn('Confirm payment', function () { openPayRecord(q); }); btn('Reject', function () { rejectPayment(q); }); }
    if (bucket === 'unpaid') { btn('Record payment', function () { openPayRecord(q); }); btn('Pay link', function () { copyPayLink(q.Quote_ID); }); btn('Payment reminder', function () { followUpWhatsApp(q, 'reminder'); }); }
    if (bucket === 'review') btn('WhatsApp', function () { whatsappSaved(q); });
    if (bucket !== 'manual' && bucket !== 'toyyib') btn('Invoice', function () { viewSavedQuote(q); });
    if (bucket === 'manual' || bucket === 'toyyib') { btn('Receipt', function () { viewSavedQuote(q); }); btn('WhatsApp receipt', function () { whatsappSaved(q); }); }
    if (bucket === 'manual') btn('Reset to unpaid', function () { resetPayment(q); });
    row.appendChild(left); row.appendChild(actions);
    return row;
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
  function normalizeWhatsAppNumber(value) { return window.IntakePrefill.whatsappNumber(value); } // shared with intake-prefill.js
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
    var T = { overview: ['Overview', 'A clear view of your businesses, customers, quotations and payments.'], requests: ['Requests', 'Review and follow up on new enquiries.'], customers: ['Customers', 'Your client book with full history.'], quotations: ['Quotations', 'Build, send and track quotations and invoices.'], payments: ['Payments', 'Review and record payments.'], projects: ['Businesses & projects', 'Websites, prototypes and administrator links.'], features: ['Website features', 'Standard options and rates.'], users: ['Team access', 'Workers and access.'], intake: ['New project requests', 'Send intake forms and read the answers.'], setup: ['Customer setup', 'Approve, set up and hand over a paying customer.'], billing: ['Billing', 'Subscriptions, payment schedules, invoices and reminders.'], bijak: ['BijakLearn Junior', 'The BijakLearn Junior admin console.'] }[view];
    if (T) { document.getElementById('page-title').textContent = T[0]; document.getElementById('page-sub').textContent = T[1]; }
    window.scrollTo(0, 0);
    document.dispatchEvent(new CustomEvent('proease:view', { detail: { view: view } }));
  }
  // Used by assets/js/bijak-admin-tab.js and assets/js/setup.js. Owner-only actions are also checked on the server.
  window.ProEaseAdmin = { post: post, isOwner: function () { return state.role === 'owner'; }, state: state, reload: loadData, message: showMessage, showView: showView };

  /* ---------------- customer name lookup in forms ---------------- */
  function setVal(id, v) { var el = document.getElementById(id); if (el && v != null && v !== '') el.value = v; }
  function attachLookups() {
    if (!Lookup || state.role !== 'owner' || state.lookupsAttached) return;
    state.lookupsAttached = true;
    var getList = savedCustomers;
    Lookup.attach(document.getElementById('customer-name'), { getList: getList, onType: function () { state.quoteCustomerId = ''; }, onPick: function (c) {
      document.getElementById('customer-name').value = c.name; setVal('customer-company', c.company); setVal('customer-email', c.email); setVal('customer-phone', c.phone);
      state.quoteCustomerId = c.id; showMessage('Filled from ' + c.id + ' (' + c.type + ').', 'success');
    } });
    Lookup.attach(document.getElementById('enquiry-name'), { getList: getList, onType: function () { state.enquiryCustomerId = ''; }, onPick: function (c) {
      document.getElementById('enquiry-name').value = c.name; setVal('enquiry-company', c.company); setVal('enquiry-email', c.email); setVal('enquiry-phone', c.phone);
      state.enquiryCustomerId = c.id; showMessage('Filled from ' + c.id + ' (' + c.type + ').', 'success');
    } });
    Lookup.attach(document.getElementById('intake-name'), { getList: getList, onType: function () { state.intakeCustomerId = ''; }, onPick: function (c) {
      document.getElementById('intake-name').value = c.name; setVal('intake-email', c.email); setVal('intake-phone', c.phone);
      state.intakeCustomerId = c.id; showMessage('Filled from ' + c.id + ' (' + c.type + ').', 'success');
    } });
    Lookup.attach(document.getElementById('cust-name'), { getList: getList, onPick: function (c) {
      var full = buildCustomers().filter(function (x) { return x.saved && x.id === c.id; })[0];
      if (full) { openCustomerForm(full); showMessage(c.name + ' is already saved as ' + c.id + '. You are now editing that customer.', 'success'); }
    } });
  }

  /* ---------------- customers ---------------- */
  function pkey(v) { var d = String(v || '').replace(/\D/g, ''); return d.length >= 8 ? d.slice(-9) : ''; }
  function lc(v) { return String(v || '').trim().toLowerCase(); }
  function num(v) { return Number(String(v == null ? '' : v).replace(/[^0-9.\-]/g, '')) || 0; }
  function custMatches(c, email, phone, name, id) {
    if (c.saved && id && String(id).replace(/^'/, '') === c.id) return true;
    if (c.email && email && lc(c.email) === lc(email)) return true;
    if (c.phone && phone && pkey(c.phone) && pkey(c.phone) === pkey(phone)) return true;
    return !c.email && !c.phone && !!name && lc(c.name) === lc(name);
  }
  function buildCustomers() {
    var list = (state.customers || []).filter(function (r) { return r.Customer_ID; }).map(function (r) { return { id: String(r.Customer_ID).replace(/^'/, ''), saved: true, rec: r, name: r.Name || '', company: r.Company || '', email: r.Email || '', phone: r.Phone || '', address: r.Address || '', notes: r.Notes || '', type: r.Customer_Type || 'Enquiry', sources: r.Sources || '', archived: r.Status === 'Archived' }; });
    var n = 0;
    function absorb(name, company, email, phone) {
      if (!name && !email && !phone) return;
      for (var i = 0; i < list.length; i++) if (custMatches(list[i], email, phone, name)) return;
      list.push({ id: 'v' + (n++), saved: false, name: name || email || phone, company: company || '', email: email || '', phone: phone || '', address: '', notes: '', type: '' });
    }
    (state.quotations || []).forEach(function (q) { absorb(q.Customer_Name, q.Customer_Company, q.Customer_Email, q.Customer_Phone); });
    (state.requests || []).forEach(function (r) { absorb(r.Name, r.Company, r.Email, r.Phone_WhatsApp); });
    (state.intakeRequests || []).forEach(function (r) { if (r.Link_Status !== 'Deleted') absorb(intakeText(r.Customer_Name), '', intakeText(r.Customer_Email), intakeText(r.Customer_Phone)); });
    list.sort(function (a, b) { return lc(a.name) < lc(b.name) ? -1 : 1; });
    return list;
  }
  function historyFor(c) {
    var quotes = (state.quotations || []).filter(function (q) { return custMatches(c, q.Customer_Email, q.Customer_Phone, q.Customer_Name, q.Customer_ID); });
    var reqs = (state.requests || []).filter(function (r) { return custMatches(c, r.Email, r.Phone_WhatsApp, r.Name, r.Customer_ID); });
    var intakes = (state.intakeRequests || []).filter(function (r) { return r.Link_Status !== 'Deleted' && custMatches(c, intakeText(r.Customer_Email), intakeText(r.Customer_Phone), intakeText(r.Customer_Name), r.Customer_ID); });
    return { quotes: quotes, requests: reqs, intakes: intakes };
  }
  function renderCustomers() {
    var wrap = document.getElementById('customer-list'); if (!wrap) return; wrap.textContent = '';
    var q = lc(document.getElementById('customer-search').value);
    var typeSel = document.getElementById('customer-type-filter'), type = typeSel ? typeSel.value : '';
    var all = buildCustomers();
    var pick = document.getElementById('quote-customer-pick');
    if (pick) { pick.textContent = ''; var o0 = document.createElement('option'); o0.value = ''; o0.textContent = 'Start from a customer…'; pick.appendChild(o0); all.forEach(function (c) { var o = document.createElement('option'); o.value = c.id; o.textContent = c.name + (c.company ? ' · ' + c.company : ''); pick.appendChild(o); }); }
    var rows = all.filter(function (c) {
      if (type && c.type !== type) return false;
      return [c.name, c.company, c.email, c.phone, c.saved ? c.id : ''].join(' ').toLowerCase().indexOf(q) !== -1;
    });
    var unsaved = all.filter(function (c) { return !c.saved; }).length;
    if (!rows.length) { wrap.innerHTML = '<div class="empty">' + (all.length ? 'No customers match.' : 'No customers yet. Add one, or they appear automatically from enquiries, forms and quotations.') + '</div>'; }
    if (unsaved && !type) { var hint = document.createElement('p'); hint.className = 'fine-print'; hint.textContent = unsaved + ' from older records have no customer ID yet. Press Update from records to add them.'; wrap.appendChild(hint); }
    rows.forEach(function (c) {
      var b = document.createElement('button'); b.type = 'button'; b.className = 'customer-item' + (state.selectedCustomer === c.id ? ' selected' : '');
      var s1 = document.createElement('strong'); s1.textContent = c.name + (c.saved ? '' : '  · not saved yet');
      if (c.saved) { var badge = document.createElement('span'); badge.className = 'type-badge type-' + lc(c.type).replace(/\s+/g, '-'); badge.textContent = c.type; s1.appendChild(badge); }
      var s2 = document.createElement('span'); s2.textContent = [c.saved ? c.id : '', c.company, c.phone, c.email].filter(Boolean).join(' · ') || 'No contact details';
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
    if (c.saved) { var idl = document.createElement('div'); idl.className = 'request-meta'; idl.textContent = c.id + ' · ' + c.type + (c.sources ? ' · came from ' + c.sources : ''); box.appendChild(idl); }
    var meta = document.createElement('div'); meta.className = 'request-meta'; meta.textContent = [c.company, c.phone, c.email, c.address].filter(Boolean).join(' · '); box.appendChild(meta);
    if (c.notes) { var nt = document.createElement('p'); nt.className = 'request-message'; nt.textContent = 'Notes: ' + c.notes; box.appendChild(nt); }
    var stats = document.createElement('div'); stats.className = 'cust-stats';
    [['Requests', h.requests.length + h.intakes.length], ['Quotations', h.quotes.length], ['Total paid', fmt(paid)]].forEach(function (s) { var d = document.createElement('div'); var a = document.createElement('span'); a.textContent = s[0]; var b = document.createElement('strong'); b.textContent = s[1]; d.appendChild(a); d.appendChild(b); stats.appendChild(d); });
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
    h.intakes.forEach(function (r) { items.push({ t: new Date(r.Created_At).getTime() || 0, kind: 'intake', r: r }); });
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
        sm.textContent = [it.r.Timestamp ? intakeWhen(it.r.Timestamp) : '', it.r.Inquiry_Category, it.r.Selected_Product].filter(Boolean).join(' · ');
        ab('Quote this', function () { startQuote(it.r); });
      } else if (it.kind === 'intake') {
        s.textContent = 'Fill-up form ' + it.r.Intake_ID + ' · ' + it.r.Link_Status;
        sm.textContent = [intakeWhen(it.r.Created_At), it.r.Product_Names].filter(Boolean).join(' · ');
        ab('Open', function () { openIntakeRecord(it.r.Intake_ID); });
      } else {
        var q = it.q, items2 = []; try { items2 = JSON.parse(q.Line_Items_JSON || '[]'); } catch (ignore) {}
        s.textContent = q.Quote_ID + ' · ' + fmt(q.Total) + ' · ' + (q.Payment_Status || q.Status || 'Draft');
        sm.textContent = [q.Created_At ? intakeDay(localDate(q.Created_At)) : '', items2.map(function (l) { return l.description; }).filter(Boolean).join(', ')].filter(Boolean).join(' · ');
        ab('Open', function () { openQuote(q); });
        ab('WhatsApp', function () { whatsappSaved(q); });
        if (q.Payment_Status !== 'Paid' && Billing && Billing.isAccepted(q)) ab('Record payment', function () { showView('payments'); openPayRecord(q); });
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
      .then(function (r) { var id = r.customer && r.customer.Customer_ID; showMessage(r.merged ? 'Matched an existing customer (' + id + ') by email or phone, and updated their details.' : 'Customer saved as ' + (id || 'new') + '.', 'success'); document.getElementById('customer-form').hidden = true; state.selectedCustomer = id; loadData(); })
      .catch(function (err) { showMessage(err.message, 'error'); })
      .then(function () { btn.disabled = false; });
  }
  function startBlankQuote(c) {
    startQuote({ Name: c ? c.name : '', Company: c ? c.company : '', Email: c ? c.email : '', Phone_WhatsApp: c ? c.phone : '', Customer_ID: c && c.saved ? c.id : '' });
    document.getElementById('request-reference').value = '';
    document.getElementById('quote-context').textContent = c ? 'Direct quotation for ' + c.name + ' (outside the website)' : 'New direct quotation (outside the website)';
    state.lines = [{ description: '', quantity: 1, unitPrice: 0, note: '' }]; renderLines();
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
  document.getElementById('customer-type-filter').addEventListener('change', renderCustomers);
  document.getElementById('quote-stage-filter').addEventListener('change', renderQuotes);
  document.getElementById('rebuild-customers').addEventListener('click', function () {
    if (!window.confirm('Go through every enquiry, fill-up form and quotation, give anyone missing a customer ID, and update Enquiry / Prospect / Customer / Repeating customer?\n\nExisting customers keep their IDs and details.')) return;
    var b = this; b.disabled = true; b.textContent = 'Updating…';
    post('adminCustomersRebuild', {}).then(function (r) { showMessage(r.message, 'success'); loadData(); })
      .catch(function (err) { showMessage(err.message, 'error'); })
      .then(function () { b.disabled = false; b.textContent = 'Update from records'; });
  });
  /* ---------------- new project requests (intake) ---------------- */
  var intakeLinks = {}; // links made in this browser session only (the sheet stores a scrambled copy)
  function intakeText(v) { return String(v == null ? '' : v).replace(/^'(?=[=+\-@])/, ''); }
  function intakeProductChoices() {
    var seen = {}, list = [];
    function add(slug, name) { slug = String(slug || '').trim().toLowerCase(); if (!slug || seen[slug]) return; seen[slug] = true; list.push({ slug: slug, name: name || slug }); }
    (state.products || []).forEach(function (p) { add(p.Slug, p.Product_Name); });
    (state.projects || []).forEach(function (p) { add(p.Product_Slug || p.Project_ID, p.Project_Name); });
    add('custom', 'Custom project');
    return list;
  }
  function intakeAnswers(r) { try { var a = JSON.parse(r.Answers_JSON || '{}'); return a && typeof a === 'object' ? a : {}; } catch (e) { return {}; } }
  function intakeTimeline(r) { try { var t = JSON.parse(r.Timeline_JSON || '[]'); return Array.isArray(t) ? t : []; } catch (e) { return []; } }
  function intakeBusiness(r) { var a = intakeAnswers(r).answers || {}; return intakeText(a.q_business_name || ''); }
  function intakeBadgeClass(s) { return { 'Submitted': 'submitted', 'Expired': 'expired', 'Closed': 'closed', 'Deleted': 'closed', 'Superseded': 'closed' }[s] || 'sent'; }
  function intakeWhen(v) { var d = new Date(v); return isNaN(d.getTime()) ? intakeText(v) : d.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kuala_Lumpur' }); }
  function intakeDay(ymd) { if (!ymd) return ''; var d = new Date(ymd + 'T12:00:00+08:00'); return isNaN(d.getTime()) ? ymd : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kuala_Lumpur' }); }
  function intakePageUrl() { try { var u = new URL('intake.html', location.href); return u.origin + u.pathname; } catch (e) { return ''; } }

  function renderIntakeFilters() {
    var sel = document.getElementById('intake-product-filter'), keep = sel.value;
    sel.textContent = '';
    var o0 = document.createElement('option'); o0.value = ''; o0.textContent = 'All products'; sel.appendChild(o0);
    var names = {};
    (state.intakeRequests || []).forEach(function (r) {
      var slugs = String(r.Products || '').split('|'), labels = String(r.Product_Names || '').split('|');
      slugs.forEach(function (s, i) { s = s.trim(); if (s) names[s] = (labels[i] || s).trim(); });
    });
    Object.keys(names).sort().forEach(function (s) { var o = document.createElement('option'); o.value = s; o.textContent = names[s]; sel.appendChild(o); });
    sel.value = names[keep] ? keep : '';
    if (!document.getElementById('intake-form').hidden) return; // keep ticks while the form is open
    buildIntakeProductOptions([]);
  }
  function buildIntakeProductOptions(ticked) {
    var box = document.getElementById('intake-product-options'); box.textContent = '';
    intakeProductChoices().forEach(function (p) {
      var lab = document.createElement('label'); var cb = document.createElement('input'); cb.type = 'checkbox'; cb.value = p.slug;
      cb.checked = (ticked || []).indexOf(p.slug) !== -1;
      lab.appendChild(cb); lab.appendChild(document.createTextNode(p.name)); box.appendChild(lab);
    });
  }
  /* Open "Send intake form" empty (prefill = null) or filled from an enquiry. The admin can edit before sending. */
  function openIntakeForm(prefill) {
    var form = document.getElementById('intake-form');
    form.reset();
    document.getElementById('intake-days').value = 14;
    state.intakeEnquiryRef = prefill ? prefill.enquiryRef : '';
    state.intakeCustomerId = prefill && prefill.customerId ? prefill.customerId : '';
    var from = document.getElementById('intake-from-enquiry');
    if (prefill) {
      document.getElementById('intake-name').value = prefill.customerName;
      document.getElementById('intake-email').value = prefill.customerEmail;
      document.getElementById('intake-phone').value = prefill.customerPhone;
      from.textContent = 'From enquiry ' + prefill.enquiryRef + (prefill.selectedProduct && !prefill.productMatched ? '. "' + prefill.selectedProduct + '" is not in your product list, so Custom project is ticked.' : '.') + ' Check the details before you create the link.';
      from.hidden = false;
    } else { from.textContent = ''; from.hidden = true; }
    buildIntakeProductOptions(prefill ? prefill.products : []);
    document.getElementById('intake-link-box').hidden = true;
    form.hidden = false;
    showView('intake');
    document.getElementById('intake-name').focus();
  }
  function sendIntakeForEnquiry(r) {
    if (!window.IntakePrefill) { showMessage('Reload the page to use this button.', 'error'); return; }
    var open = window.IntakePrefill.intakesFor(r.Reference, state.intakeRequests).filter(function (it) { return it.Link_Status === 'Link sent' || it.Link_Status === 'Submitted'; });
    if (open.length && !window.confirm(open[0].Intake_ID + ' (' + open[0].Link_Status + ') was already sent for ' + r.Reference + '. Send another fill-up form?\n\nTo replace it, delete it in New project requests first.')) return;
    var pre = window.IntakePrefill.fromEnquiry(r, intakeProductChoices());
    if (pre) pre.customerId = String(r.Customer_ID || '').replace(/^'/, '');
    openIntakeForm(pre);
  }

  function renderIntake() {
    var wrap = document.getElementById('intake-list'); if (!wrap) return;
    wrap.textContent = '';
    var status = document.getElementById('intake-status-filter').value;
    var product = document.getElementById('intake-product-filter').value;
    var q = lc(document.getElementById('intake-search').value);
    var acceptedRows = acceptedQuoteEntries().filter(function (e) {
      if (status && status !== 'Quote accepted') return false;
      if (product) return false;
      return !q || e.hay.indexOf(q) !== -1;
    });
    acceptedRows.forEach(function (e) {
      var b = document.createElement('button'); b.type = 'button'; b.className = 'customer-item accepted-item' + (e.due.alert ? ' due-alert' : '') + (state.selectedIntake === e.key ? ' selected' : '');
      var s1 = document.createElement('strong'); s1.textContent = (e.q.Customer_Company || e.q.Customer_Name || 'Customer') + ' · ' + e.q.Quote_ID;
      var s2 = document.createElement('span'); s2.textContent = ['Quote accepted', fmt(e.q.Total), e.due.label].filter(Boolean).join(' · ');
      b.appendChild(s1); b.appendChild(s2);
      b.addEventListener('click', function () { state.selectedIntake = e.key; renderIntake(); });
      wrap.appendChild(b);
    });
    var rows = (state.intakeRequests || []).filter(function (r) {
      if (status === 'Quote accepted') return false;
      if (status && r.Link_Status !== status) return false;
      if (!status && (r.Link_Status === 'Deleted' || r.Link_Status === 'Superseded')) return false; // shown only under their own filter
      if (product && String(r.Products || '').split('|').map(function (x) { return x.trim(); }).indexOf(product) === -1) return false;
      var hay = [r.Intake_ID, r.Customer_Name, r.Customer_Email, r.Customer_Phone, intakeBusiness(r), r.Product_Names, r.Enquiry_Ref].join(' ').toLowerCase();
      return !q || hay.indexOf(q) !== -1;
    });
    if (!rows.length && !acceptedRows.length) { var e = document.createElement('div'); e.className = 'empty'; e.textContent = (state.intakeRequests || []).length || acceptedQuoteEntries().length ? 'No requests match these filters.' : 'No project requests yet. Send an intake form to get started.'; wrap.appendChild(e); }
    rows.forEach(function (r) {
      var b = document.createElement('button'); b.type = 'button'; b.className = 'customer-item' + (state.selectedIntake === r.Intake_ID ? ' selected' : '');
      var s1 = document.createElement('strong'); s1.textContent = intakeText(intakeBusiness(r) || r.Customer_Name) + ' · ' + r.Intake_ID;
      var s2 = document.createElement('span'); s2.textContent = [r.Link_Status, r.Product_Names, r.Link_Status === 'Submitted' ? 'Sent ' + intakeWhen(r.Submitted_At) : 'Until ' + intakeDay(r.Expires_On)].filter(Boolean).join(' · ');
      b.appendChild(s1); b.appendChild(s2);
      b.addEventListener('click', function () { state.selectedIntake = r.Intake_ID; renderIntake(); });
      wrap.appendChild(b);
    });
    var acc = acceptedQuoteEntries().filter(function (e) { return e.key === state.selectedIntake; })[0];
    if (acc) { renderAcceptedDetail(acc.q); return; }
    var sel = (state.intakeRequests || []).filter(function (r) { return r.Intake_ID === state.selectedIntake; })[0];
    renderIntakeDetail(sel || null);
  }
  /** Accepted quotations (owner only), newest first, shown at the top of New project requests. */
  function acceptedQuoteEntries() {
    if (state.role !== 'owner' || !Billing) return [];
    return (state.quotations || []).filter(function (q) { return Billing.isAccepted(q) && !/^(cancelled|declined)$/i.test(q.Status || ''); })
      .sort(function (a, b) { return String(b.Accepted_At || b.Paid_At || '') < String(a.Accepted_At || a.Paid_At || '') ? -1 : 1; })
      .map(function (q) { return { key: 'Q:' + q.Quote_ID, q: q, due: dueOf(q), hay: [q.Quote_ID, q.Invoice_No, q.Customer_Name, q.Customer_Company, q.Customer_Email, q.Customer_Phone, q.Customer_ID, q.Request_Reference].join(' ').toLowerCase() }; });
  }
  function renderAcceptedDetail(q) {
    var box = document.getElementById('intake-detail'); box.textContent = '';
    function add(tag, text, cls, parent) { var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; (parent || box).appendChild(n); return n; }
    var due = dueOf(q);
    var head = add('div', null, 'project-card-top');
    add('h3', (q.Customer_Company || q.Customer_Name || 'Customer') + ' · ' + q.Quote_ID, null, head);
    add('span', q.Payment_Status === 'Paid' ? 'Accepted · paid' : 'Quote accepted', 'badge submitted', head);
    if (due.alert) add('p', 'Payment ' + due.label.toLowerCase() + '. Send a reminder or record the payment.', 'due-alert-text');
    var ref = String(q.Request_Reference || '').replace(/^'/, '');
    var intakes = ref && window.IntakePrefill ? window.IntakePrefill.intakesFor(ref, state.intakeRequests).filter(function (it) { return it.Link_Status !== 'Deleted'; }) : [];
    var facts = add('div', null, 'intake-facts');
    [['Customer', [q.Customer_Name, q.Customer_ID].filter(Boolean).join(' · ')], ['Company', q.Customer_Company], ['Email', q.Customer_Email], ['WhatsApp', q.Customer_Phone], ['Total', fmt(q.Total)],
      ['Accepted', q.Accepted_At ? intakeWhen(q.Accepted_At) + (q.Accepted_By ? ' by ' + String(q.Accepted_By).replace(/^'/, '') : '') : ''], ['Invoice', q.Invoice_No || ('INV-' + q.Quote_ID)],
      ['Payment', q.Payment_Status === 'Paid' ? 'Paid' + (q.Receipt_No ? ' · ' + q.Receipt_No : '') : due.label], ['From enquiry', ref], ['Fill-up forms', intakes.map(function (it) { return it.Intake_ID + ' (' + it.Link_Status + ')'; }).join(', ')]].forEach(function (f) {
      if (!f[1]) return; var d = add('div', null, null, facts); add('span', f[0], null, d); add('strong', String(f[1]), null, d);
    });
    var lines = []; try { lines = JSON.parse(q.Line_Items_JSON || '[]'); } catch (ignore) {}
    if (lines.length) {
      var sec = add('div', null, 'intake-section'); add('h4', 'What was agreed', null, sec);
      var ul = add('ul', null, 'accepted-lines', sec);
      lines.forEach(function (l) { var li = add('li', (Number(l.quantity) || 1) + ' × ' + (l.description || 'Item') + ' · ' + fmt((Number(l.quantity) || 0) * (Number(l.unitPrice) || 0)), null, ul); if (l.note) add('small', l.note, 'line-note', li); });
    }
    var acts = add('div', null, 'cust-actions');
    function btn(text, cls, fn) { var b = document.createElement('button'); b.type = 'button'; b.className = 'button small ' + cls; b.textContent = text; b.addEventListener('click', fn); acts.appendChild(b); return b; }
    btn(q.Payment_Status === 'Paid' ? 'View receipt' : 'View invoice', 'ghost', function () { viewSavedQuote(q); });
    if (q.Payment_Status !== 'Paid') {
      btn('Record payment', 'primary', function () { showView('payments'); openPayRecord(q); });
      if (q.Payment_Status !== 'Pending Verification') btn('Payment reminder', 'whatsapp', function () { followUpWhatsApp(q, 'reminder'); });
    }
    if (ref) btn('Open enquiry ' + ref, 'ghost', function () { openEnquiry(ref); });
    intakes.forEach(function (it) { btn('Open ' + it.Intake_ID, 'ghost', function () { state.selectedIntake = it.Intake_ID; renderIntake(); }); });
    if (q.Customer_ID) btn('Open customer', 'ghost', function () { state.selectedCustomer = String(q.Customer_ID).replace(/^'/, ''); showView('customers'); renderCustomers(); });
  }
  /** Build quotation from a fill-up form: customer details from the form (or its enquiry), one line per product. */
  function startQuoteFromIntake(r) {
    var a = intakeAnswers(r).answers || {};
    var ref = intakeText(r.Enquiry_Ref);
    var enquiry = ref ? (state.requests || []).filter(function (x) { return String(x.Reference || '') === ref; })[0] : null;
    var products = String(r.Product_Names || r.Products || '').split('|').map(function (x) { return x.trim(); }).filter(Boolean);
    var base = enquiry ? Object.assign({}, enquiry) : {};
    base.Reference = ref;
    base.Name = intakeText(a.q_your_name) || intakeText(r.Customer_Name) || base.Name || '';
    base.Company = intakeText(a.q_business_name) || base.Company || '';
    base.Email = intakeText(a.q_email) || intakeText(r.Customer_Email) || base.Email || '';
    base.Phone_WhatsApp = intakeText(a.q_phone) || intakeText(r.Customer_Phone) || base.Phone_WhatsApp || '';
    base.Customer_ID = intakeText(r.Customer_ID) || base.Customer_ID || '';
    if (!enquiry) { base.Selected_Product = products[0] || 'Custom project'; base.Requested_Features = ''; }
    startQuote(base);
    if (!enquiry && products.length > 1) { products.slice(1).forEach(function (p) { var prod = state.products.filter(function (x) { return x.Product_Name === p; })[0]; var t = prod ? tierList(prod)[0] : null; addLine(p + (t ? ' — ' + t.name : ''), 1, t ? parsePrice(t.price) : 0); }); renderLines(); }
    document.getElementById('quote-context').textContent = 'From fill-up form ' + r.Intake_ID + (ref ? ' · Request ' + ref : '');
  }

  function renderIntakeDetail(r) {
    var box = document.getElementById('intake-detail'); box.textContent = '';
    function add(tag, text, cls, parent) { var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; (parent || box).appendChild(n); return n; }
    if (!r) { add('div', 'Select a request to see the answers.', 'empty'); return; }
    var owner = state.role === 'owner';
    var head = add('div', null, 'project-card-top');
    add('h3', intakeText(intakeBusiness(r) || r.Customer_Name) + ' · ' + r.Intake_ID, null, head);
    add('span', r.Link_Status, 'badge ' + intakeBadgeClass(r.Link_Status), head);
    var facts = add('div', null, 'intake-facts');
    [['Customer', intakeText(r.Customer_Name)], ['From enquiry', intakeText(r.Enquiry_Ref)], ['Replaces', intakeText(r.Previous_ID)], ['Replaced by', ((state.intakeRequests || []).filter(function (x) { return x.Previous_ID === r.Intake_ID; })[0] || {}).Intake_ID || ''], ['Email', intakeText(r.Customer_Email)], ['WhatsApp', intakeText(r.Customer_Phone)], ['For', r.Product_Names], ['Link sent', intakeWhen(r.Created_At) + (r.Created_By ? ' by ' + r.Created_By : '')], ['Valid until', intakeDay(r.Expires_On)], ['Opened', r.Opened_At ? intakeWhen(r.Opened_At) : 'Not yet'], ['Submitted', r.Submitted_At ? intakeWhen(r.Submitted_At) : 'Not yet']].forEach(function (f) {
      if (!f[1]) return; var d = add('div', null, null, facts); add('span', f[0], null, d); add('strong', f[1], null, d);
    });
    var acts = add('div', null, 'cust-actions no-print');
    function btn(text, cls, fn) { var b = document.createElement('button'); b.type = 'button'; b.className = 'button small ' + cls; b.textContent = text; b.addEventListener('click', fn); acts.appendChild(b); return b; }
    if (r.Enquiry_Ref) btn('Open enquiry ' + intakeText(r.Enquiry_Ref), 'ghost', function () { openEnquiry(intakeText(r.Enquiry_Ref)); });
    btn('Print or download as PDF', 'ghost', function () { document.body.classList.add('printing-intake'); window.print(); setTimeout(function () { document.body.classList.remove('printing-intake'); }, 500); });
    var open = r.Link_Status === 'Link sent' || r.Link_Status === 'Expired';
    if (owner && intakeLinks[r.Intake_ID] && r.Link_Status === 'Link sent') btn('Show link', 'ghost', function () { showIntakeLink(r, intakeLinks[r.Intake_ID]); });
    if (owner && open) btn('Make a replacement link', 'ghost', function () { replaceIntakeLink(r); });
    if (owner && r.Link_Status !== 'Deleted' && r.Link_Status !== 'Superseded') btn('Build quotation', 'primary', function () { startQuoteFromIntake(r); });
    if (owner && r.Link_Status === 'Submitted') btn('Send updated form', 'ghost', function () { resendIntake(r); });
    if (owner && r.Link_Status !== 'Deleted' && r.Link_Status !== 'Superseded') btn('Delete', 'ghost danger', function () { deleteIntake(r); });
    if (owner && ['Closed', 'Deleted', 'Superseded'].indexOf(r.Link_Status) === -1) btn('Close request', 'ghost', function () {
      if (!window.confirm('Close ' + r.Intake_ID + '? ' + (r.Link_Status === 'Submitted' ? 'The answers stay here.' : 'The customer link will stop working.'))) return;
      updateIntake(r, { close: true }, 'Request closed.');
    });

    var saved = intakeAnswers(r), answers = saved.answers || {};
    if (saved.layout && saved.layout.length) {
      saved.layout.forEach(function (s) {
        var sec = add('div', null, 'intake-section'); add('h4', s.section, null, sec);
        var dl = add('dl', null, null, sec);
        s.items.forEach(function (it) {
          var v = answers[it.id]; if (v == null || v === '') return;
          add('dt', it.label, null, dl);
          add('dd', Array.isArray(v) ? v.map(intakeText).join(', ') : (v === true ? 'Yes' : intakeText(v)), null, dl);
        });
      });
    } else {
      add('p', r.Link_Status === 'Submitted' ? 'No answers were saved.' : 'Waiting for the customer to fill in the form.', 'muted');
    }

    var notesSec = add('div', null, 'intake-section'); add('h4', 'Internal notes', null, notesSec);
    if (owner) {
      var ta = document.createElement('textarea'); ta.rows = 3; ta.maxLength = 2000; ta.value = intakeText(r.Notes); notesSec.appendChild(ta);
      var row = add('div', null, 'intake-admin-row no-print', notesSec);
      var save = document.createElement('button'); save.type = 'button'; save.className = 'button primary small'; save.textContent = 'Save notes';
      save.addEventListener('click', function () { updateIntake(r, { notes: ta.value.trim() }, 'Notes saved.'); });
      row.appendChild(save);
      if (open) {
        var lab = document.createElement('label'); lab.textContent = 'Valid until';
        var dt = document.createElement('input'); dt.type = 'date'; dt.value = r.Expires_On || ''; dt.min = todayStr(); lab.appendChild(dt); row.appendChild(lab);
        var saveDate = document.createElement('button'); saveDate.type = 'button'; saveDate.className = 'button ghost small'; saveDate.textContent = 'Change expiry';
        saveDate.addEventListener('click', function () { if (dt.value) updateIntake(r, { expiresOn: dt.value }, 'Expiry changed.'); });
        row.appendChild(saveDate);
      }
    } else add('p', intakeText(r.Notes) || 'No notes.', 'muted', notesSec);

    var tlSec = add('div', null, 'intake-section'); add('h4', 'Timeline', null, tlSec);
    var ul = add('ul', null, 'intake-timeline', tlSec);
    intakeTimeline(r).slice().reverse().forEach(function (ev) { var li = add('li', ev.what + ' ', null, ul); add('small', intakeWhen(ev.at) + (ev.who ? ' · ' + ev.who : ''), null, li); });
  }

  function resendIntake(r) {
    var days = window.prompt('Send ' + (intakeText(r.Customer_Name) || 'the customer') + ' a new link with the answers from ' + r.Intake_ID + ' already filled in?\n\nThey change what is needed and send it again. ' + r.Intake_ID + ' is kept but its link stays closed.\n\nValid for how many days?', '14');
    if (days === null) return;
    post('adminIntakeResend', { intakeId: r.Intake_ID, intake: { expiryDays: Number(days) || 14, pageUrl: intakePageUrl() } })
      .then(function (res) {
        showMessage('Updated form ready. The earlier answers are filled in for the customer.', 'success');
        state.selectedIntake = res.intake && res.intake.Intake_ID;
        loadData(); showIntakeLink(res.intake, res.link);
      }).catch(function (err) { showMessage(err.message, 'error'); });
  }
  function deleteIntake(r) {
    var who = intakeText(r.Customer_Name) || 'this customer';
    var msg = 'Delete ' + r.Intake_ID + ' for ' + who + '?\n\n' + (r.Link_Status === 'Submitted' ? 'It disappears from this list and the answers stay in the Intake_Requests tab.' : 'Its link stops working.') +
      (r.Enquiry_Ref ? ' You can then send a fresh fill-up form from request ' + intakeText(r.Enquiry_Ref) + '.' : '');
    if (!window.confirm(msg)) return;
    post('adminIntakeDelete', { intakeId: r.Intake_ID }).then(function () {
      showMessage(r.Intake_ID + ' deleted.' + (r.Enquiry_Ref ? ' Send a fresh form from request ' + intakeText(r.Enquiry_Ref) + ' under Requests.' : ''), 'success');
      state.selectedIntake = '';
      loadData();
    }).catch(function (err) { showMessage(err.message, 'error'); });
  }
  function updateIntake(r, changes, done) {
    post('adminIntakeUpdate', { intakeId: r.Intake_ID, intake: changes })
      .then(function () { showMessage(done, 'success'); loadData(); })
      .catch(function (err) { showMessage(err.message, 'error'); });
  }

  function showIntakeLink(r, link) {
    intakeLinks[r.Intake_ID] = link;
    state.intakeLinkFor = r;
    document.getElementById('intake-link-for').textContent = intakeText(r.Customer_Name) + ' (' + r.Intake_ID + ')';
    document.getElementById('intake-link').value = link;
    document.getElementById('intake-email-btn').hidden = !intakeText(r.Customer_Email);
    document.getElementById('intake-wa').hidden = !normalizeWhatsAppNumber(intakeText(r.Customer_Phone));
    document.getElementById('intake-link-box').hidden = false;
    document.getElementById('intake-link-box').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function replaceIntakeLink(r) {
    var days = window.prompt('Make a new link for ' + r.Intake_ID + '? The old link stops working straight away.\n\nValid for how many days?', '14');
    if (days === null) return;
    post('adminIntakeReplace', { intakeId: r.Intake_ID, intake: { expiryDays: Number(days) || 14, pageUrl: intakePageUrl() } })
      .then(function (res) { showMessage('Replacement link made. The old link no longer works.', 'success'); state.selectedIntake = r.Intake_ID; loadData(); showIntakeLink(res.intake || r, res.link); })
      .catch(function (err) { showMessage(err.message, 'error'); });
  }

  document.getElementById('new-intake').addEventListener('click', function () { openIntakeForm(null); });
  document.getElementById('cancel-intake').addEventListener('click', function () { document.getElementById('intake-form').hidden = true; state.intakeEnquiryRef = ''; });
  document.getElementById('intake-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var products = Array.prototype.filter.call(document.querySelectorAll('#intake-product-options input'), function (x) { return x.checked; }).map(function (x) { return x.value; });
    if (!products.length) { showMessage('Choose at least one product or Custom project.', 'error'); return; }
    var button = document.getElementById('intake-create'); button.disabled = true; button.textContent = 'Creating…';
    var input = {
      customerName: document.getElementById('intake-name').value.trim(),
      customerEmail: document.getElementById('intake-email').value.trim(),
      customerPhone: document.getElementById('intake-phone').value.trim(),
      expiryDays: Number(document.getElementById('intake-days').value) || 14,
      products: products,
      notes: document.getElementById('intake-notes').value.trim(),
      sendEmail: document.getElementById('intake-send-email').checked,
      pageUrl: intakePageUrl(),
      enquiryRef: state.intakeEnquiryRef || '',
      customerId: state.intakeCustomerId || ''
    };
    post('adminIntakeCreate', { intake: input }).then(function (res) {
      document.getElementById('intake-form').hidden = true;
      state.intakeEnquiryRef = '';
      showMessage(res.emailed ? 'Link created and emailed to the customer.' : 'Link created. Copy it or send it from the box below.', 'success');
      state.selectedIntake = res.intake && res.intake.Intake_ID;
      loadData();
      showIntakeLink(res.intake, res.link);
    }).catch(function (err) { showMessage(err.message, 'error'); })
      .then(function () { button.disabled = false; button.textContent = 'Create link'; });
  });
  document.getElementById('intake-copy').addEventListener('click', function () {
    var link = document.getElementById('intake-link').value, r = state.intakeLinkFor;
    var done = function () { showMessage('Link copied.', 'success'); if (r) post('adminIntakeLog', { intakeId: r.Intake_ID, kind: 'copied' }).catch(function () {}); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(link).then(done, function () { window.prompt('Copy this link:', link); });
    else window.prompt('Copy this link:', link);
  });
  document.getElementById('intake-email-btn').addEventListener('click', function () {
    var r = state.intakeLinkFor; if (!r) return;
    if (!window.confirm('Email the form link to ' + intakeText(r.Customer_Email) + '?')) return;
    post('adminIntakeEmail', { intakeId: r.Intake_ID, link: document.getElementById('intake-link').value })
      .then(function () { showMessage('Link emailed to ' + intakeText(r.Customer_Email) + '.', 'success'); loadData(); })
      .catch(function (err) { showMessage(err.message, 'error'); });
  });
  document.getElementById('intake-wa').addEventListener('click', function () {
    var r = state.intakeLinkFor; if (!r) return;
    var phone = normalizeWhatsAppNumber(intakeText(r.Customer_Phone));
    if (!phone) { showMessage('No valid WhatsApp number on this request.', 'error'); return; }
    var first = intakeText(r.Customer_Name).split(/\s+/)[0] || '';
    var text = 'Hi ' + first + ', thank you for your interest in ProEase Labs. Please tell us about your project using this private form:\n' + document.getElementById('intake-link').value;
    window.open('https://wa.me/' + phone + '?text=' + encodeURIComponent(text), '_blank', 'noopener');
    post('adminIntakeLog', { intakeId: r.Intake_ID, kind: 'whatsapp' }).catch(function () {});
  });
  document.getElementById('intake-link-close').addEventListener('click', function () { document.getElementById('intake-link-box').hidden = true; });
  ['intake-status-filter', 'intake-product-filter'].forEach(function (id) { document.getElementById(id).addEventListener('change', renderIntake); });
  document.getElementById('intake-search').addEventListener('input', renderIntake);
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
    state.lines[index][field] = field === 'description' || field === 'note' ? ev.target.value : Number(ev.target.value);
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

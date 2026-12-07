/* Private request inbox and quotation console. All privileged reads/writes are server-authenticated. */
(function () {
  'use strict';
  var config = window.PROEASE_CONFIG || {};
  var state = { token: '', role: '', requests: [], products: [], projects: [], users: [], quotations: [], lines: [], quoteId: '', currency: 'MYR' };
  var loginWrap = document.getElementById('login-wrap');
  var workspace = document.getElementById('admin-workspace');
  var loginForm = document.getElementById('login-form');
  var loginNote = document.getElementById('login-note');
  var message = document.getElementById('app-message');
  var requestList = document.getElementById('request-list');
  var lineBody = document.getElementById('quote-lines');

  function fmt(amount) {
    return ((state.currency === 'MYR' || state.currency === 'RM') ? 'RM ' : state.currency + ' ') + Number(amount || 0).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function showMessage(text, kind) {
    message.textContent = text;
    message.className = 'banner' + (kind ? ' ' + kind : '');
    message.hidden = false;
    window.scrollTo({ top: 0, behavior: 'smooth' });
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
    post('adminData').then(function (data) {
      state.role = data.role || state.role || 'owner';
      sessionStorage.setItem('proease_admin_role', state.role);
      applyRoleUi();
      state.requests = data.requests || [];
      state.products = data.products || [];
      state.projects = data.projects || [];
      state.users = data.users || [];
      state.quotations = data.quotations || [];
      state.currency = (data.company && data.company.currency) || 'MYR';
      document.getElementById('metric-projects').textContent = state.projects.length;
      document.getElementById('metric-open').textContent = state.requests.filter(function (r) { return !/^(won|lost|closed)$/i.test(r.Status || ''); }).length;
      document.getElementById('metric-quotes').textContent = state.role === 'owner' ? state.quotations.length : '—';
      document.getElementById('metric-products').textContent = state.products.length;
      renderRequests();
      renderProjects();
      renderUsers();
      renderCatalog();
      renderQuotes();
      if (message.hidden) showMessage('Data refreshed from the Google Sheet.', 'success');
    }).catch(function (err) {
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
    var projects = state.projects.slice().sort(function (a, b) {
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
  function renderRequests() {
    var owner = state.role === 'owner';
    var query = document.getElementById('request-search').value.trim().toLowerCase();
    var rows = state.requests.filter(function (r) {
      return [r.Reference, r.Name, r.Company, r.Email, r.Phone_WhatsApp, r.Selected_Product, r.Inquiry_Category, r.Requested_Features, r.Status]
        .join(' ').toLowerCase().indexOf(query) !== -1;
    });
    requestList.textContent = '';
    if (!rows.length) { requestList.innerHTML = '<div class="empty">No requests match this search.</div>'; return; }
    rows.forEach(function (r) {
      var card = document.createElement('article');
      card.className = 'request-card' + (r.Reference === document.getElementById('request-reference').value ? ' selected' : '');
      card.style.cursor = owner ? 'pointer' : 'default';
      if (owner) { card.tabIndex = 0; card.setAttribute('role', 'button'); card.setAttribute('aria-label', 'Create quotation for ' + (r.Name || 'request')); }
      var top = document.createElement('div'); top.className = 'request-top';
      var identity = document.createElement('div');
      var title = document.createElement('h3'); title.textContent = r.Name || 'Unnamed request';
      var sub = document.createElement('div'); sub.className = 'request-meta'; sub.textContent = [r.Company, r.Reference].filter(Boolean).join(' · ');
      identity.appendChild(title); identity.appendChild(sub);
      var badge = document.createElement('span'); badge.className = 'badge ' + (/quoted/i.test(r.Status || '') ? 'quoted' : 'new'); badge.textContent = r.Status || 'New';
      top.appendChild(identity); top.appendChild(badge); card.appendChild(top);
      var detail = document.createElement('div'); detail.className = 'request-meta'; detail.textContent = [r.Inquiry_Category, r.Selected_Product, r.Selected_Plan, r.Email || r.Phone_WhatsApp].filter(Boolean).join(' · '); card.appendChild(detail);
      if (r.Requested_Features) { var features = document.createElement('p'); features.className = 'request-features'; features.textContent = 'Requested features: ' + r.Requested_Features.split('|').map(function (v) { return v.trim(); }).filter(Boolean).join(' · '); card.appendChild(features); }
      if (r.Message_Requirements) { var note = document.createElement('p'); note.className = 'request-message'; note.textContent = r.Message_Requirements; card.appendChild(note); }
      if (owner) {
        card.addEventListener('click', function () { startQuote(r); });
        card.addEventListener('keydown', function (ev) { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); startQuote(r); } });
      }
      requestList.appendChild(card);
    });
  }
  function parsePrice(value) {
    var normalized = String(value || '').replace(/,/g, '').replace(/[^0-9.\-]/g, '');
    var price = Number(normalized);
    return isFinite(price) && normalized ? Math.max(0, price) : 0;
  }
  function tierList(product) {
    var result = [];
    for (var i = 1; i <= 6; i++) if (product['Tier' + i + '_Name']) result.push({ index: i, name: product['Tier' + i + '_Name'], price: product['Tier' + i + '_Price'] || '' });
    return result;
  }
  function renderCatalog() {
    var select = document.getElementById('catalog-select');
    select.innerHTML = '<option value="">Choose a product or plan</option>';
    state.products.forEach(function (p, index) {
      var tiers = tierList(p);
      if (!tiers.length) {
        var opt = document.createElement('option'); opt.value = index + ':0'; opt.textContent = p.Product_Name + ' · no listed plan'; select.appendChild(opt);
      } else tiers.forEach(function (tier) {
        var opt = document.createElement('option'); opt.value = index + ':' + tier.index;
        opt.textContent = p.Product_Name + ' · ' + tier.name + (tier.price ? ' · ' + tier.price : ''); select.appendChild(opt);
      });
    });
    document.getElementById('catalog-row').hidden = !state.products.length;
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
  function startQuote(request) {
    document.getElementById('request-reference').value = request.Reference || '';
    document.getElementById('customer-name').value = request.Name || '';
    document.getElementById('customer-company').value = request.Company || '';
    document.getElementById('customer-email').value = request.Email || '';
    document.getElementById('customer-phone').value = request.Phone_WhatsApp || '';
    document.getElementById('quote-context').textContent = 'From request ' + (request.Reference || '—') + (request.Selected_Product ? ' · ' + request.Selected_Product : '');
    state.quoteId = '';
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
        addLine(feature, 1, 0);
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
    ['download-pdf', 'send-email', 'share-whatsapp'].forEach(function (id) { document.getElementById(id).disabled = !enabled; });
  }
  function renderQuotes() {
    var wrap = document.getElementById('quote-list'); wrap.textContent = '';
    if (!state.quotations.length) { wrap.innerHTML = '<div class="empty">No saved quotations yet.</div>'; return; }
    state.quotations.slice(0, 30).forEach(function (q) {
      var row = document.createElement('div'); row.className = 'quote-row';
      var label = document.createElement('span'); label.textContent = [q.Quote_ID, q.Customer_Name, q.Status].filter(Boolean).join(' · ');
      var open = document.createElement('button'); open.type = 'button'; open.textContent = fmt(q.Total); open.addEventListener('click', function () { openQuote(q); });
      row.appendChild(label); row.appendChild(open); wrap.appendChild(row);
    });
  }
  function openQuote(quote) {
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
    document.getElementById('quote-notes').value = quote.Notes || '';
    setQuoteButtons(true); renderLines();
  }
  function fileFromPdf(result) {
    var binary = atob(result.base64), bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new File([bytes], result.filename, { type: result.mimeType || 'application/pdf' });
  }
  function getPdf() { return post('adminQuotePdf', { quoteId: state.quoteId }); }
  function downloadFile(file) {
    var url = URL.createObjectURL(file), a = document.createElement('a');
    a.href = url; a.download = file.name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 5000);
  }
  function sendEmail() {
    if (!document.getElementById('customer-email').value.trim()) { showMessage('Add a customer email address first.', 'error'); return; }
    if (!window.confirm('Email the PDF quotation to ' + document.getElementById('customer-email').value.trim() + '?')) return;
    saveDraft().then(function () { return post('adminQuoteEmail', { quoteId: state.quoteId }); })
      .then(function (result) { showMessage(result.message, 'success'); loadData(); })
      .catch(function (err) { showMessage(err.message, 'error'); });
  }
  function shareWhatsApp() {
    var phone = document.getElementById('customer-phone').value.replace(/[^0-9]/g, '');
    if (!phone) { showMessage('Add the customer’s WhatsApp number first.', 'error'); return; }
    var waTab = window.open('about:blank', '_blank');
    saveDraft().then(function () { return getPdf(); }).then(function (pdfResult) {
      var file = fileFromPdf(pdfResult);
      var text = 'Quotation ' + state.quoteId + ' from ProEase Labs. Total: ' + document.getElementById('grand-total').textContent;
      if (navigator.share && navigator.canShare && navigator.canShare({ files: [file] })) {
        if (waTab) waTab.close();
        return navigator.share({ files: [file], title: 'Quotation ' + state.quoteId, text: text });
      }
      downloadFile(file);
      if (waTab) waTab.location = 'https://wa.me/' + phone + '?text=' + encodeURIComponent(text);
      showMessage('PDF downloaded and WhatsApp opened. Attach the downloaded quotation before sending.', 'success');
    }).catch(function (err) { if (waTab) waTab.close(); if (err.name !== 'AbortError') showMessage(err.message, 'error'); });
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
  document.getElementById('request-search').addEventListener('input', renderRequests);
  document.getElementById('add-line').addEventListener('click', function () { addLine('', 1, 0); });
  document.getElementById('add-catalog').addEventListener('click', function () {
    var parts = document.getElementById('catalog-select').value.split(':');
    var p = state.products[Number(parts[0])], tierIndex = Number(parts[1]);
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
  document.getElementById('send-email').addEventListener('click', sendEmail);
  document.getElementById('share-whatsapp').addEventListener('click', shareWhatsApp);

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

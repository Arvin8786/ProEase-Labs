/* ProEase Labs - Billing view: report, subscriptions, payment schedules, push to product.
   All server text is rendered with textContent. Workers see a read-only list (no actions, no contact details).
   Labs never calls a product from the script: the browser asks the sheet for a short token, calls the product, then reports back. */
(function () {
  'use strict';
  var A = null, Core = window.SetupCore;
  function el(id) { return document.getElementById(id); }
  function h(tag, attrs, kids) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === 'text') n.textContent = attrs[k]; else if (k === 'class') n.className = attrs[k];
      else if (k.indexOf('on') === 0) n.addEventListener(k.slice(2), attrs[k]); else n.setAttribute(k, attrs[k]);
    });
    (kids || []).forEach(function (c) { if (c) n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return n;
  }
  function money(n) { return 'RM ' + Number(n || 0).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function data() { return (A && A.state && A.state.billing) || null; }
  function say(t, kind) { A.message(t, kind || 'success'); }
  function fail(err) { say(String(err && err.message || err), 'error'); }
  function done(r) { if (r && r.message) say(r.message); return A.reload(); }
  function call(action, body) { return A.post(action, body || {}); }
  function productFilter() { var f = el('billing-product'); return f ? f.value : ''; }
  function inFilter(row) { var f = productFilter(); return !f || String(row.Product_Slug || row.product || '') === f; }

  /* Push to the product: token from the sheet, call from the browser, then tell the sheet it is done. */
  function push(sub, what) {
    return call('adminBillingPushToken', { subscriptionId: sub.Subscription_ID, what: what }).then(function (t) {
      var path = what === 'entitlements' ? '/api/labs/company/entitlements' : '/api/labs/company/status';
      return Core.request({ base: t.baseUrl, token: t.token, method: 'POST', path: path, json: t.body });
    }).then(function () { return call('adminBillingPushDone', { subscriptionId: sub.Subscription_ID, what: what }); })
      .then(function () { say('Sent to the product.'); return A.reload(); });
  }

  function card(title, value, sub, bad) { return h('div', { class: 'metric-card' + (bad ? ' warn' : '') }, [h('span', { text: title }), h('strong', { text: String(value) }), sub ? h('small', { text: sub }) : null]); }
  function list(title, rows, fmt) {
    var box = h('div', { class: 'billing-block' }, [h('h3', { text: title })]);
    if (!rows || !rows.length) box.appendChild(h('p', { class: 'muted', text: 'Nothing here.' }));
    (rows || []).forEach(function (r) { box.appendChild(h('div', { class: 'quote-row' }, [h('span', { text: fmt(r) })])); });
    return box;
  }

  function renderReport(root, b) {
    var r = b.report; if (!r) return;
    var c = r.counts || {};
    root.appendChild(h('div', { class: 'metrics' }, [
      card('Monthly recurring (MRR)', money(r.mrr)), card('Active', c.active || 0), card('Past due', c.pastDue || 0, '', (c.pastDue || 0) > 0),
      card('Trial', c.trial || 0), card('Suspended', c.suspended || 0, '', (c.suspended || 0) > 0), card('Paid this month', money(r.paymentsThisMonth && r.paymentsThisMonth.amount), (r.paymentsThisMonth ? r.paymentsThisMonth.count : 0) + ' payments')
    ]));
    root.appendChild(list('Invoices due in the next 14 days', r.invoicesDue14, function (x) { return [x.invoiceNo, x.customer, money(x.total), 'due ' + x.dueDate].join(' · '); }));
    root.appendChild(list('Overdue invoices', r.overdue, function (x) { return [x.invoiceNo, x.customer, money(x.total), 'due ' + x.dueDate].join(' · '); }));
    root.appendChild(list('Upcoming renewals (30 days)', r.renewals, function (x) { return [x.subscriptionId, x.customer, x.date].join(' · '); }));
    root.appendChild(list('Milestone schedule', r.milestonesDue, function (x) { return [x.quoteId, x.label, money(x.amount), x.when, x.status].join(' · '); }));
  }

  function renderSendToday(root, b) {
    var items = (b.report && b.report.sendToday) || [];
    var box = h('div', { class: 'billing-block' }, [h('h3', { text: 'Send today (WhatsApp)' }), h('p', { class: 'muted', text: 'Tap to open WhatsApp with the message ready. Nothing is sent automatically.' })]);
    if (!items.length) box.appendChild(h('p', { class: 'muted', text: 'Nothing to send today.' }));
    items.forEach(function (it) {
      var row = h('div', { class: 'quote-row' }, [h('span', { text: [it.customer, it.invoiceNo, it.label].filter(Boolean).join(' · ') })]);
      var a = h('a', { class: 'button small', text: 'WhatsApp', target: '_blank', rel: 'noopener', href: it.url || '#' });
      a.addEventListener('click', function () { call('adminBillingWhatsAppDone', { quoteId: it.quoteId, step: it.step }).then(function () { return A.reload(); }).catch(fail); });
      row.appendChild(a); box.appendChild(row);
    });
    root.appendChild(box);
  }

  function actionBtn(label, fn, cls) { return h('button', { type: 'button', class: 'button small ' + (cls || 'ghost'), text: label, onclick: function () { fn().catch(fail); } }); }

  function renderSubs(root, b) {
    var subs = (b.subscriptions || []).filter(inFilter);
    var box = h('div', { class: 'billing-block' }, [h('h3', { text: 'Subscriptions' })]);
    if (!subs.length) box.appendChild(h('p', { class: 'muted', text: 'No subscriptions yet. Open a paid project and choose Start subscription.' }));
    subs.forEach(function (s) {
      var line = [s.Subscription_ID, s.Customer_Name, s.Product_Slug, s.Plan_ID, s.Cycle, s.Status, 'next ' + (s.Next_Invoice_Date || '-')].filter(Boolean).join(' · ');
      var row = h('div', { class: 'quote-row' }, [h('span', { text: line })]);
      if (!b.readOnly) {
        var acts = h('div', { class: 'quote-row-actions' });
        if (String(s.Suspend_Flag).toUpperCase() === 'TRUE') {
          acts.appendChild(h('strong', { text: 'Suspend?' }));
          acts.appendChild(actionBtn('Approve suspension', function () { return call('adminSubSuspendApprove', { subscriptionId: s.Subscription_ID }).then(done); }, 'primary'));
          acts.appendChild(actionBtn('Keep active', function () { return call('adminSubSuspendDismiss', { subscriptionId: s.Subscription_ID }).then(done); }));
        }
        String(s.Push_Pending || '').split('|').filter(Boolean).forEach(function (w) { acts.appendChild(actionBtn('Send "' + w + '" to product', function () { return push(s, w); }, 'primary')); });
        if (s.Status !== 'Cancelled') {
          acts.appendChild(actionBtn('Upgrade', function () { var p = window.prompt('Upgrade to which plan ID?', s.Plan_ID); if (!p) return Promise.resolve(); return call('adminSubUpgrade', { subscriptionId: s.Subscription_ID, planId: p }).then(done); }));
          acts.appendChild(actionBtn('Downgrade', function () { var p = window.prompt('Downgrade (next cycle) to which plan ID?', s.Plan_ID); if (!p) return Promise.resolve(); return call('adminSubDowngrade', { subscriptionId: s.Subscription_ID, planId: p }).then(done); }));
          acts.appendChild(actionBtn('Add seats', function () { var n = window.prompt('How many seat packs to add? (one-time invoice)', '1'); if (!n) return Promise.resolve(); return call('adminSubSeats', { subscriptionId: s.Subscription_ID, packs: n }).then(done); }));
          acts.appendChild(actionBtn('Branches', function () { var n = window.prompt('Extra branches (monthly line)?', s.Extra_Branches || '0'); if (n === null) return Promise.resolve(); return call('adminSubBranches', { subscriptionId: s.Subscription_ID, extraBranches: n }).then(done); }));
          acts.appendChild(actionBtn('Cancel', function () { if (!window.confirm('Cancel ' + s.Subscription_ID + '? Future invoices stop. Data is kept.')) return Promise.resolve(); return call('adminSubCancel', { subscriptionId: s.Subscription_ID }).then(done); }));
        } else if (!s.Export_Offered_At) {
          acts.appendChild(actionBtn('Data export offered', function () { return call('adminSubExportOffered', { subscriptionId: s.Subscription_ID }).then(done); }));
        }
        row.appendChild(acts);
      }
      box.appendChild(row);
    });
    root.appendChild(box);
  }

  function field(label, input) { return h('label', {}, [label, input]); }
  function renderStart(root, b) {
    if (b.readOnly) return;
    var box = h('div', { class: 'billing-block' }, [h('h3', { text: 'Start a subscription' }), h('p', { class: 'muted', text: 'Enter the project ID of a Paid project. Details are prefilled from its quotation.' })]);
    var pid = h('input', { placeholder: 'Project ID', maxlength: '80' }), form = h('div', { class: 'project-fields' });
    box.appendChild(h('div', { class: 'project-fields' }, [field('Project ID', pid)]));
    box.appendChild(actionBtn('Prefill', function () {
      return call('adminSubPrefill', { projectId: pid.value.trim() }).then(function (r) { fill(form, r, pid.value.trim()); });
    }));
    box.appendChild(form); root.appendChild(box);
  }
  function fill(form, r, projectId) {
    form.textContent = '';
    var p = r.prefill, plan = h('select'), cycle = h('select', {}, [h('option', { value: 'monthly', text: 'Monthly' }), h('option', { value: 'annual', text: 'Annual' })]);
    r.plans.forEach(function (x) { var o = h('option', { value: x.id, text: x.name + (x.monthlyPrice ? ' · ' + money(x.monthlyPrice) + '/mo' : ' · price not set') }); if (x.id === p.planId) o.selected = true; plan.appendChild(o); });
    var start = h('input', { type: 'date', value: p.startDate }), grace = h('input', { type: 'number', min: '0', value: String(p.graceDays) }), tax = h('input', { type: 'number', min: '0', step: '0.1', value: String(p.taxRate) });
    var dtype = h('select', {}, [h('option', { value: 'percent', text: 'Percent' }), h('option', { value: 'fixed', text: 'Amount' })]); dtype.value = p.discountType;
    var dval = h('input', { type: 'number', min: '0', step: '0.01', value: String(p.discountValue || 0) }), duntil = h('input', { type: 'date', value: p.discountUntil || '' }), trial = h('input', { type: 'checkbox' });
    form.appendChild(h('p', { class: 'muted', text: 'For ' + (p.customerName || 'customer') + ' on ' + r.productName + (r.existing ? ' (already has ' + r.existing + ')' : '') }));
    var fields = h('div', { class: 'project-fields' }, [field('Plan', plan), field('Cycle', cycle), field('Start date', start), field('Grace days', grace), field('Tax rate %', tax), field('Discount type', dtype), field('Discount', dval), field('Discount ends', duntil), field('Start as trial', trial)]);
    form.appendChild(fields);
    form.appendChild(actionBtn('Start subscription', function () {
      return call('adminSubStart', { projectId: projectId, quoteId: p.quoteId, planId: plan.value, cycle: cycle.value, startDate: start.value, graceDays: grace.value, taxRate: tax.value,
        discountType: dtype.value, discountValue: dval.value, discountUntil: duntil.value, trial: trial.checked }).then(done);
    }, 'primary'));
  }

  function renderSchedule(root, b) {
    if (b.readOnly) return;
    var box = h('div', { class: 'billing-block' }, [h('h3', { text: 'Payment schedule (one-off projects)' }), h('p', { class: 'muted', text: 'Enter a quotation ID, then one milestone per line: label | amount or NN% | acceptance, stage:Name or date:YYYY-MM-DD' })]);
    var qid = h('input', { placeholder: 'Quotation ID', maxlength: '60' }), txt = h('textarea', { rows: '5', placeholder: 'Deposit | 30% | acceptance\nFinal | 70% | stage:Ready' });
    box.appendChild(h('div', { class: 'project-fields' }, [field('Quotation', qid), field('Milestones', txt)]));
    box.appendChild(actionBtn('Save schedule', function () {
      var items = txt.value.split('\n').map(function (l) { return l.trim(); }).filter(Boolean).map(function (l) {
        var f = l.split('|').map(function (x) { return x.trim(); }), pct = /%$/.test(f[1] || ''), t = f[2] || 'acceptance', tr = 'acceptance', tv = '';
        if (/^stage:/i.test(t)) { tr = 'stage'; tv = t.slice(6).trim(); } else if (/^date:/i.test(t)) { tr = 'date'; tv = t.slice(5).trim(); }
        return { label: f[0], kind: pct ? 'percent' : 'amount', value: String(f[1] || '').replace('%', ''), trigger: tr, triggerValue: tv };
      });
      return call('adminScheduleSave', { quoteId: qid.value.trim(), milestones: items }).then(done);
    }, 'primary'));
    (b.schedules || []).filter(inFilter).forEach(function (m) { box.appendChild(h('div', { class: 'quote-row' }, [h('span', { text: [m.Quote_ID, m.Label, money(m.Amount), m.Status].join(' · ') })])); });
    root.appendChild(box);
  }

  function renderTimeline(root, b) {
    if (b.readOnly) return;
    var rows = (b.timeline || []).filter(inFilter).slice(0, 40);
    root.appendChild(list('Billing timeline', rows, function (t) { return [String(t.At || '').slice(0, 16), t.Ref_ID, t.What].filter(Boolean).join(' · '); }));
  }

  function render() {
    var root = el('billing-body'); if (!root) return;
    root.textContent = '';
    var b = data();
    if (!b) { root.appendChild(h('div', { class: 'empty', text: 'Billing data loads after you sign in and refresh.' })); return; }
    var slugs = {}; (b.subscriptions || []).forEach(function (s) { slugs[s.Product_Slug] = 1; });
    var f = el('billing-product'), cur = f.value; f.textContent = ''; f.appendChild(h('option', { value: '', text: 'All products' }));
    Object.keys(slugs).forEach(function (k) { f.appendChild(h('option', { value: k, text: k })); }); f.value = cur;
    if (b.readOnly) root.appendChild(h('p', { class: 'muted', text: 'Read-only: only the owner can change billing.' }));
    renderReport(root, b); renderSendToday(root, b); renderSubs(root, b); renderStart(root, b); renderSchedule(root, b); renderTimeline(root, b);
  }

  /* Setup panel health card: seats, subscription, next invoice and problems. Seats come from the product summary already shown there. */
  function healthCard(projectId) {
    var b = data(), sub = b && (b.subscriptions || []).filter(function (s) { return s.Project_ID === projectId && s.Status !== 'Cancelled'; })[0];
    var box = h('div', { class: 'billing-block', id: 'billing-health' }, [h('h3', { text: 'Subscription health' })]);
    if (!sub) { box.appendChild(h('p', { class: 'muted', text: 'No subscription for this project.' })); if (b && !b.readOnly) box.appendChild(h('button', { type: 'button', class: 'button small ghost', text: 'Start subscription', onclick: function () { A.showView('billing'); } })); return box; }
    var problems = [];
    if (sub.Status === 'Past due') problems.push('Overdue'); if (sub.Status === 'Suspended') problems.push('Suspended');
    var e = window.ProEaseSetupSeats && window.ProEaseSetupSeats(projectId), seats = e && e.seatsAllowed != null ? { used: e.seatsUsed, allowed: e.seatsAllowed } : null;
    if (seats && seats.allowed && seats.used >= seats.allowed) problems.push('Seats full (' + seats.used + ' of ' + seats.allowed + ')');
    var flag = window.ProEaseSetupSeatFlag && window.ProEaseSetupSeatFlag(projectId);
    if (flag && flag.over) problems.push('Over seat limit: ' + flag.by + ' over');
    box.appendChild(h('p', { text: [sub.Subscription_ID, sub.Status, 'next invoice ' + (sub.Next_Invoice_Date || '-'), seats ? 'seats ' + seats.used + ' of ' + seats.allowed : ''].filter(Boolean).join(' · ') }));
    box.appendChild(h('p', { class: problems.length ? 'remark-due' : 'muted', text: problems.length ? 'Problems: ' + problems.join(', ') : 'No problems.' }));
    return box;
  }
  function watchSetup() {
    var d = el('setup-detail'); if (!d || !window.MutationObserver) return;
    new MutationObserver(function () {
      if (d.querySelector('#billing-health')) return;
      var id = window.ProEaseSetupSelected && window.ProEaseSetupSelected(); if (!id || !data()) return;
      d.appendChild(healthCard(id));
    }).observe(d, { childList: true });
  }

  document.addEventListener('DOMContentLoaded', function () {
    A = window.ProEaseAdmin; if (!A) return;
    var f = el('billing-product'); if (f) f.addEventListener('change', render);
    var run = el('billing-run'); if (run) run.addEventListener('click', function () { call('adminBillingRun').then(done).catch(fail); });
    watchSetup();
  });
  document.addEventListener('proease:data', function () { if (A) render(); });
})();

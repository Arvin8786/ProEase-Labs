/* ProEase Labs - quotation acceptance, invoice, payment and receipt page.
   All server data is rendered with textContent. The link (q + t) is the only credential. */
(function () {
  'use strict';
  var config = window.PROEASE_CONFIG || {};
  var params = new URLSearchParams(location.search);
  var q = (params.get('q') || '').trim();
  var t = (params.get('t') || '').trim();
  var returnedFromGateway = params.has('billcode') || params.has('status_id');
  var state = { view: null, prevState: '', pollTimer: null, pollCount: 0, busy: false };

  function $(id) { return document.getElementById(id); }
  function show(id, on) { $(id).hidden = !on; }

  function money(n, currency) {
    var c = String(currency || 'MYR').toUpperCase();
    return (c === 'MYR' ? 'RM ' : c + ' ') + Number(n || 0).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function api(action, data) {
    var payload = Object.assign({ action: action, q: q, t: t }, data || {});
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, 30000);
    return fetch(config.API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(payload), signal: ctrl.signal })
      .then(function (res) { if (!res.ok) throw new Error('Network error (' + res.status + ').'); return res.json(); })
      .then(function (r) {
        if (!r || !r.ok) { var e = new Error((r && r.message) || 'Something went wrong. Please try again.'); e.code = r && r.error; throw e; }
        return r;
      })
      .catch(function (err) {
        if (err.name === 'AbortError') throw new Error('The request timed out. Please check your connection and try again.');
        throw err;
      })
      .then(function (r) { clearTimeout(timer); return r; }, function (err) { clearTimeout(timer); throw err; });
  }

  function notice(text, kind) {
    var n = $('notice');
    if (!text) { n.hidden = true; return; }
    n.textContent = text; n.className = 'notice' + (kind ? ' ' + kind : ''); n.hidden = false;
  }

  function download(base64, filename) {
    var bin = atob(base64), bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    var url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
    var a = document.createElement('a');
    a.href = url; a.download = filename || 'document.pdf';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 10000);
  }

  function fetchDocument(action, button, label) {
    var original = button.textContent;
    button.disabled = true; button.textContent = 'Preparing PDF…';
    return api(action).then(function (r) { download(r.base64, r.filename); notice(label + ' downloaded.', 'ok'); })
      .catch(function (err) { notice(err.message, 'err'); })
      .then(function () { button.disabled = false; button.textContent = original; });
  }

  function requestLinks(v) {
    var email = v && v.brand && v.brand.email, phone = String((v && v.brand && v.brand.phone) || '').replace(/\D/g, ''), id = v && v.quote && v.quote.id;
    var subject = 'Please re-issue quotation ' + (id || ''), body = 'Hello, quotation ' + (id || '') + ' has expired. Please send me a new quotation.';
    var em = $('message-email'), wa = $('message-wa');
    em.hidden = !(email && id); if (!em.hidden) em.href = 'mailto:' + email + '?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(body);
    wa.hidden = !(phone && id); if (!wa.hidden) wa.href = 'https://wa.me/' + phone + '?text=' + encodeURIComponent(body);
  }
  function message(title, text, contact) {
    requestLinks(null);
    ['loading', 'quote', 'accept', 'invoice', 'pay', 'pending', 'receipt'].forEach(function (id) { show(id, false); });
    show('steps', false);
    $('message-title').textContent = title; $('message-text').textContent = text;
    show('message-contact', !!contact); show('message', true);
  }

  function setSteps(current) {
    var order = ['accept', 'invoice', 'pay', 'receipt'], idx = order.indexOf(current);
    Array.prototype.forEach.call($('steps').children, function (li) {
      var i = order.indexOf(li.getAttribute('data-step'));
      li.className = i < idx || current === 'done' ? 'done' : (i === idx ? 'now' : '');
    });
    show('steps', true);
  }

  function renderQuote(v) {
    var qt = v.quote;
    $('brand-name').textContent = v.brand.name || 'ProEase Labs';
    document.title = 'Quotation ' + qt.id + ' — ' + (v.brand.name || 'ProEase Labs');
    $('q-id').textContent = qt.id;
    $('q-for').textContent = 'Prepared for ' + qt.customerName + (qt.company ? ' · ' + qt.company : '');
    var body = $('q-lines'); body.textContent = '';
    qt.lines.forEach(function (l) {
      var tr = document.createElement('tr');
      [[l.description, ''], [String(l.quantity), 'num'], [money(l.unitPrice, qt.currency), 'num'], [money(l.amount, qt.currency), 'num']].forEach(function (c) {
        var td = document.createElement('td'); td.textContent = c[0]; if (c[1]) td.className = c[1]; tr.appendChild(td);
      });
      if (l.note) { var small = document.createElement('small'); small.className = 'line-note'; small.textContent = l.note; tr.firstChild.appendChild(document.createElement('br')); tr.firstChild.appendChild(small); }
      body.appendChild(tr);
    });
    $('q-sub').textContent = money(qt.subtotal, qt.currency);
    show('q-disc-row', qt.discountAmount > 0);
    $('q-disc-label').textContent = qt.discountReason ? 'Discount (' + qt.discountReason + ')' : 'Discount';
    $('q-disc').textContent = '− ' + money(qt.discountAmount, qt.currency);
    $('q-total').textContent = money(qt.total, qt.currency);
    $('q-notes').textContent = qt.notes || ''; show('q-notes', !!qt.notes);
    var pill = $('q-status');
    var labels = { open: ['Awaiting your acceptance', 'warn'], accepted: ['Accepted · payment due', ''], pending: ['Payment being verified', 'warn'], paid: ['Paid', 'ok'] };
    var l = labels[v.state] || ['', ''];
    pill.textContent = l[0]; pill.className = 'status-pill ' + l[1];
    $('q-valid').textContent = v.state === 'open' ? 'Valid until ' + qt.expiresOn + '.' : (v.acceptedAt ? 'Accepted on ' + v.acceptedAt + '.' : '');
    show('quote', true);
  }

  function render(v) {
    state.view = v;
    show('loading', false); show('message', false);
    renderQuote(v);
    var qt = v.quote;

    if (v.state === 'expired') { message('This quotation has expired', 'It was valid until ' + qt.expiresOn + '. This link can no longer be used to accept or pay. Please request a new quotation and we will send you an updated one.', false); requestLinks(v); show('message-contact', !v.brand.email && !v.brand.phone); return; }
    if (v.state === 'closed') return message('This quotation is no longer available', 'Please contact us if you have any questions.', true);

    var s = v.state;
    renderExtras(v);
    show('accept', s === 'open');
    var single = v.payable !== false;
    show('invoice', single && (s === 'accepted' || s === 'pending' || s === 'paid'));
    show('pay', single && s === 'accepted');
    show('pending', s === 'pending');
    show('receipt', s === 'paid');
    setSteps(s === 'open' ? 'accept' : (s === 'accepted' ? 'pay' : (s === 'pending' ? 'pay' : 'done')));
    if (s === 'paid') $('steps').children[3].className = 'done';

    if (s === 'accepted' && single) {
      $('pay-amount').textContent = money(qt.total, qt.currency);
      $('how-amount').textContent = money(qt.total, qt.currency);
      $('how-ref').textContent = v.invoiceNo || ('INV-' + qt.id);
      var dn = v.methods.duitnow, fpx = v.methods.toyyibpay;
      show('panel-duitnow', dn.enabled && $('tab-duitnow').getAttribute('aria-selected') === 'true');
      $('tab-duitnow').hidden = !dn.enabled;
      $('tab-fpx').hidden = !fpx.enabled;
      if (!dn.enabled && fpx.enabled) selectTab('fpx');
      if (dn.enabled) {
        var img = $('qr-img');
        if (img.getAttribute('data-src') !== dn.qrUrl) {
          img.setAttribute('data-src', dn.qrUrl);
          img.onerror = function () { img.hidden = true; show('qr-missing', true); };
          img.onload = function () { img.hidden = false; show('qr-missing', false); };
          img.src = dn.qrUrl;
        }
        var line = [dn.payee ? 'Payee: ' + dn.payee : '', dn.id ? 'DuitNow ID: ' + dn.id : ''].filter(Boolean).join(' · ');
        $('payee-line').textContent = line; show('payee-line', !!line);
      }
      if (!dn.enabled && !fpx.enabled) notice('Online payment is not set up yet. Please contact us to arrange payment.', 'err');
    }
    if (s === 'pending') $('pending-ref').textContent = v.payment.reference || '';
    if (s === 'paid') {
      $('receipt-text').textContent = 'Receipt ' + (v.payment.receiptNo || '') + ' · ' + money(qt.total, qt.currency) + ' paid by ' + (v.payment.method || 'bank transfer') + (v.payment.paidAt ? ' on ' + v.payment.paidAt : '') + '.';
      if (state.prevState && state.prevState !== 'paid') { fetchDocument('payReceipt', $('receipt-btn'), 'Receipt'); }
    }
    $('foot').textContent = [v.brand.name, v.brand.email, v.brand.phone].filter(Boolean).join(' · ');
    state.prevState = s;
    schedulePoll(s);
  }

  /** Payment schedule, revision notice and the Request changes form. */
  function renderExtras(v) {
    var list = $('schedule-list'); list.textContent = '';
    (v.schedule || []).forEach(function (m) {
      var li = document.createElement('li');
      li.textContent = [m.label, money(m.amount, v.quote.currency), m.when, m.status + (m.dueOn ? ' · due ' + m.dueOn : '')].filter(Boolean).join(' · ');
      if (m.link) { li.appendChild(document.createTextNode(' ')); var a = document.createElement('a'); a.href = m.link; a.textContent = 'Pay this step'; li.appendChild(a); }
      list.appendChild(li);
    });
    show('schedule', !!(v.schedule && v.schedule.length));
    var rev = v.revision || {};
    if (v.openedEarlier) notice('This quotation was revised. You are looking at the latest version (' + v.quote.id + '); the earlier one can no longer be accepted.', 'ok');
    var can = v.state === 'open' && rev.canRequest !== false;
    show('changes', can || !!rev.negotiating);
    $('changes-form').hidden = !can;
    $('changes-state').textContent = rev.negotiating ? 'Your request was sent. We will email you a revised quotation.' : 'Would you like something changed? Tell us and we will send a revised quotation.';
  }

  function schedulePoll(s) {
    clearTimeout(state.pollTimer);
    var waiting = s === 'pending' || (s === 'accepted' && returnedFromGateway);
    if (!waiting || state.pollCount > 120) return;
    state.pollTimer = setTimeout(function () {
      state.pollCount++;
      api('payRefresh').then(render).catch(function () { schedulePoll(s); });
    }, state.pollCount < 12 ? 5000 : 30000);
  }

  function selectTab(which) {
    var dn = which === 'duitnow';
    $('tab-duitnow').setAttribute('aria-selected', String(dn));
    $('tab-fpx').setAttribute('aria-selected', String(!dn));
    show('panel-duitnow', dn); show('panel-fpx', !dn);
  }

  function withBusy(button, fn) {
    if (state.busy) return;
    state.busy = true; var label = button.textContent; button.disabled = true;
    return Promise.resolve().then(fn).catch(function (err) { notice(err.message, 'err'); })
      .then(function () { state.busy = false; button.disabled = false; if (button.textContent !== label && !button.hidden) button.textContent = label; });
  }

  $('tab-duitnow').addEventListener('click', function () { selectTab('duitnow'); });
  $('tab-fpx').addEventListener('click', function () { selectTab('fpx'); });

  $('changes-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var msg = $('changes-msg').value.trim();
    if (msg.length < 5) { notice('Please tell us what you would like changed.', 'err'); return; }
    withBusy($('changes-btn'), function () {
      return api('payRequestChanges', { message: msg, proposedAmount: $('changes-amount').value.trim(), discountNote: $('changes-note').value.trim() })
        .then(function () { $('changes-msg').value = ''; return api('payView'); })
        .then(function (v) { render(v); notice('Thank you. Your request was sent and we will get back to you.', 'ok'); });
    });
  });

  $('accept-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var name = $('accept-name').value.trim();
    if (name.length < 2) { notice('Please type your full name.', 'err'); $('accept-name').focus(); return; }
    if (!$('accept-agree').checked) { notice('Please tick the box to accept the quotation.', 'err'); return; }
    notice('');
    withBusy($('accept-btn'), function () {
      return api('payAccept', { name: name, agree: true }).then(function (v) {
        render(v);
        notice('Quotation accepted. Your invoice is downloading and has been emailed to you.', 'ok');
        return api('payInvoice').then(function (r) { download(r.base64, r.filename); });
      });
    });
  });

  $('invoice-btn').addEventListener('click', function () { fetchDocument('payInvoice', $('invoice-btn'), 'Invoice'); });
  $('receipt-btn').addEventListener('click', function () { fetchDocument('payReceipt', $('receipt-btn'), 'Receipt'); });

  $('claim-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var ref = $('claim-ref').value.trim();
    if (ref.length < 3) { notice('Enter the transaction reference from your banking app.', 'err'); $('claim-ref').focus(); return; }
    notice('');
    withBusy($('claim-btn'), function () {
      return api('payDuitnowClaim', { reference: ref, payerName: $('claim-payer').value.trim() }).then(function (v) { render(v); window.scrollTo({ top: 0, behavior: 'smooth' }); });
    });
  });

  $('fpx-btn').addEventListener('click', function () {
    notice('');
    withBusy($('fpx-btn'), function () {
      return api('payToyyibCreate').then(function (r) {
        if (r.url && /^https:\/\/(dev\.)?toyyibpay\.com\//.test(r.url)) location.href = r.url;
        else if (r.state) render(r);
        else throw new Error('Online banking could not be started.');
      });
    });
  });

  document.addEventListener('click', function (ev) {
    var b = ev.target.closest && ev.target.closest('[data-copy]');
    if (!b) return;
    var text = $(b.getAttribute('data-copy')).textContent;
    if (navigator.clipboard) navigator.clipboard.writeText(text).then(function () { b.textContent = 'Copied'; setTimeout(function () { b.textContent = 'Copy'; }, 1500); });
  });

  // Boot
  if (!q || !t) { message('This link is incomplete', 'Please open the payment link from your quotation email or message again.', true); return; }
  if (!config.API_URL) { message('Payments are not available', 'The site is not connected yet. Please contact us.', true); return; }
  (returnedFromGateway ? api('payRefresh') : api('payView')).then(render).catch(function (err) {
    if (err.code === 'INVALID_LINK') message('This link is not valid', 'It may have been copied incompletely. Please open the link from your quotation again, or contact us.', true);
    else message('We could not load your quotation', err.message, true);
  });
})();

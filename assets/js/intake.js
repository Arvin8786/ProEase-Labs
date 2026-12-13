/* ProEase Labs - customer intake form.
   The link (i + t) is the only credential. Questions come from the Intake_Questions tab.
   All server text is rendered with textContent. Answers are kept on this device until sent. */
(function () {
  'use strict';

  /* Show_If rules. Same logic as intakeRuleOk_ in apps-script/Intake.gs (tests check both agree).
     Examples: q_staff > 30 | q_country = Other | q_pp_modules contains Payroll | q_website is empty.
     Join several with "and". */
  var Rules = {
    ok: function (rule, answers) {
      rule = String(rule || '').trim();
      if (!rule) return true;
      return rule.split(/\s+and\s+/i).every(function (part) { return Rules.condition(part, answers || {}); });
    },
    condition: function (part, answers) {
      var m = /^\s*([A-Za-z][A-Za-z0-9_]*)\s*(>=|<=|!=|=|>|<|contains\b|is not empty\b|is empty\b)\s*(.*?)\s*$/i.exec(part);
      if (!m) return true;
      var value = answers[m[1].toLowerCase()];
      var op = m[2].toLowerCase(), target = m[3].replace(/^["']|["']$/g, '').trim();
      var empty = value == null || value === '' || value === false || (Array.isArray(value) && !value.length);
      if (op === 'is empty') return empty;
      if (op === 'is not empty') return !empty;
      if (empty) return false;
      var lower = function (v) { return String(v).trim().toLowerCase(); };
      if (op === 'contains') return Array.isArray(value) ? value.some(function (v) { return lower(v) === lower(target); }) : lower(value).indexOf(lower(target)) !== -1;
      if (op === '=' || op === '!=') {
        var same = Array.isArray(value) ? value.some(function (v) { return lower(v) === lower(target); }) : (value === true ? /^(true|yes)$/i.test(target) : lower(value) === lower(target));
        return op === '=' ? same : !same;
      }
      var a = Number(value), b = Number(target);
      if (!isFinite(a) || !isFinite(b) || String(value).trim() === '' || target === '') return false;
      return op === '>' ? a > b : op === '>=' ? a >= b : op === '<' ? a < b : a <= b;
    }
  };
  if (typeof module === 'object' && module.exports) module.exports = Rules;
  if (typeof window !== 'undefined') window.IntakeRules = Rules;
  if (typeof document === 'undefined') return;

  var config = window.PROEASE_CONFIG || {};
  var params = new URLSearchParams(location.search);
  var intakeId = (params.get('i') || '').trim();
  var token = (params.get('t') || '').trim();
  var storeKey = 'proease_intake_' + intakeId;
  var state = { sections: [], answers: {}, index: 0, busy: false, brand: {}, errors: {} };

  function $(id) { return document.getElementById(id); }
  function show(id, on) { $(id).hidden = !on; }
  function el(tag, attrs, text) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === 'className') node.className = attrs[k];
      else if (attrs[k] === true) node.setAttribute(k, '');
      else if (attrs[k] !== false && attrs[k] != null) node.setAttribute(k, attrs[k]);
    });
    if (text != null) node.textContent = text;
    return node;
  }
  function display(v) { return String(v == null ? '' : v).replace(/^'(?=[=+\-@])/, ''); }

  function api(action, data) {
    var payload = Object.assign({ action: action, i: intakeId, t: token }, data || {});
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, 30000);
    return fetch(config.API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(payload), signal: ctrl.signal })
      .then(function (res) { if (!res.ok) throw new Error('Network error (' + res.status + ').'); return res.json(); })
      .then(function (r) {
        clearTimeout(timer);
        if (!r || !r.ok) { var e = new Error((r && r.message) || 'Something went wrong. Please try again.'); e.code = r && r.error; e.data = r || {}; throw e; }
        return r;
      }, function (err) {
        clearTimeout(timer);
        if (err.name === 'AbortError') throw new Error('The request timed out. Please check your connection and try again.');
        throw err;
      });
  }

  function notice(text, kind) {
    var n = $('notice');
    if (!text) { n.hidden = true; return; }
    n.textContent = text; n.className = 'notice' + (kind ? ' ' + kind : ''); n.hidden = false;
  }

  function hideAll() { ['loading', 'message', 'intro', 'intake-form', 'review', 'done', 'progress'].forEach(function (id) { show(id, false); }); }

  function message(title, text, withContact) {
    hideAll();
    $('message-title').textContent = title;
    $('message-text').textContent = text || '';
    var b = state.brand || {};
    var mail = $('message-email'), wa = $('message-wa');
    mail.hidden = !(withContact && b.email);
    if (!mail.hidden) mail.href = 'mailto:' + b.email + '?subject=' + encodeURIComponent('New project form link (' + intakeId + ')');
    wa.hidden = !(withContact && b.whatsapp);
    if (!wa.hidden) wa.href = 'https://wa.me/' + b.whatsapp + '?text=' + encodeURIComponent('Hi, my project form link (' + intakeId + ') has expired. Could you send me a new one?');
    show('message', true);
  }

  /* ---------- answers on this device ---------- */
  function save() { try { localStorage.setItem(storeKey, JSON.stringify({ answers: state.answers, index: state.index })); } catch (ignore) {} }
  function restore() { try { return JSON.parse(localStorage.getItem(storeKey) || 'null'); } catch (ignore) { return null; } }
  function forget() { try { localStorage.removeItem(storeKey); } catch (ignore) {} }

  /* ---------- visibility ---------- */
  function isEmpty(v) { return v == null || v === '' || v === false || (Array.isArray(v) && !v.length); }

  /** Walks every question in order, like the server does, and returns which are shown. */
  function visibility() {
    var shown = {}, seen = {};
    state.sections.forEach(function (s) {
      s.questions.forEach(function (q) {
        if (!Rules.ok(q.showIf, seen)) return;
        shown[q.id] = true;
        if (!isEmpty(state.answers[q.id])) seen[q.id] = state.answers[q.id];
      });
    });
    return shown;
  }
  function visibleSections() {
    var shown = visibility();
    return state.sections.filter(function (s) { return s.questions.some(function (q) { return shown[q.id]; }); });
  }
  function answersToSend() {
    var shown = visibility(), out = {};
    state.sections.forEach(function (s) { s.questions.forEach(function (q) { if (shown[q.id] && !isEmpty(state.answers[q.id])) out[q.id] = state.answers[q.id]; }); });
    return out;
  }

  /* ---------- checks (the server checks again) ---------- */
  function check(q, v) {
    var empty = isEmpty(v);
    if (empty) return q.required ? (q.type === 'checkbox' ? 'Please tick this box to continue.' : 'Please answer this question.') : '';
    var s = String(v).trim();
    if (q.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s)) return 'Enter a valid email address.';
    if (q.type === 'phone' && !/^[+\d][\d\s\-()]{6,24}$/.test(s)) return 'Enter a valid phone number, for example 60123456789.';
    if (q.type === 'link' && !/^https?:\/\/[^\s]+$/i.test(s)) return 'Enter a link that starts with https://';
    if (q.type === 'number' && !isFinite(Number(s.replace(/,/g, '')))) return 'Enter a number.';
    if (q.type === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(s)) return 'Enter a valid date.';
    return '';
  }

  /* ---------- rendering ---------- */
  function fieldFor(q) {
    var wrap = el('div', { className: 'field', 'data-q': q.id });
    var idBase = 'f_' + q.id, value = state.answers[q.id];
    var labelText = q.label;
    function addLabel(target, tag) {
      var lab = el(tag, tag === 'label' ? { for: idBase } : {}, labelText);
      if (q.required) { lab.appendChild(document.createTextNode(' ')); lab.appendChild(el('span', { className: 'req', 'aria-hidden': 'true' }, '*')); }
      target.appendChild(lab);
    }
    function addHelp(target) { if (q.help) target.appendChild(el('p', { className: 'help', id: idBase + '_help' }, q.help)); }
    function update(v) { state.answers[q.id] = v; save(); refreshVisibility(); clearError(wrap); }

    if (q.type === 'radio' || q.type === 'multiselect') {
      var fs = el('fieldset', { 'aria-describedby': q.help ? idBase + '_help' : null });
      addLabel(fs, 'legend');
      addHelp(fs);
      q.options.forEach(function (opt, i) {
        var multi = q.type === 'multiselect';
        var input = el('input', { type: multi ? 'checkbox' : 'radio', name: idBase, id: idBase + '_' + i, value: opt });
        input.checked = multi ? (Array.isArray(value) && value.indexOf(opt) !== -1) : value === opt;
        input.addEventListener('change', function () {
          if (!multi) return update(opt);
          var picked = Array.prototype.filter.call(fs.querySelectorAll('input'), function (x) { return x.checked; }).map(function (x) { return x.value; });
          update(picked);
        });
        var lab = el('label', { className: 'choice', for: idBase + '_' + i });
        lab.appendChild(input); lab.appendChild(el('span', {}, opt));
        fs.appendChild(lab);
      });
      wrap.appendChild(fs);
      return wrap;
    }
    if (q.type === 'checkbox') {
      var box = el('input', { type: 'checkbox', id: idBase, 'aria-describedby': q.help ? idBase + '_help' : null });
      box.checked = value === true;
      box.addEventListener('change', function () { update(box.checked); });
      var lab2 = el('label', { className: 'choice', for: idBase });
      lab2.appendChild(box);
      var span = el('span', {}, q.label);
      if (q.required) { span.appendChild(document.createTextNode(' ')); span.appendChild(el('span', { className: 'req', 'aria-hidden': 'true' }, '*')); }
      lab2.appendChild(span);
      wrap.appendChild(lab2);
      addHelp(wrap);
      return wrap;
    }
    addLabel(wrap, 'label');
    addHelp(wrap);
    var input2;
    if (q.type === 'select') {
      input2 = el('select', { id: idBase });
      input2.appendChild(el('option', { value: '' }, 'Choose one'));
      q.options.forEach(function (opt) { var o = el('option', { value: opt }, opt); if (value === opt) o.selected = true; input2.appendChild(o); });
      input2.addEventListener('change', function () { update(input2.value); });
    } else {
      var attrs = { id: idBase, autocomplete: 'off', maxlength: q.type === 'textarea' ? 4000 : 500 };
      if (q.type === 'textarea') input2 = el('textarea', attrs);
      else {
        var types = { email: 'email', phone: 'tel', link: 'url', date: 'date', number: 'text' };
        attrs.type = types[q.type] || 'text';
        if (q.type === 'number') attrs.inputmode = 'decimal';
        if (q.type === 'email') { attrs.autocomplete = 'email'; attrs.inputmode = 'email'; }
        if (q.type === 'phone') { attrs.autocomplete = 'tel'; attrs.inputmode = 'tel'; }
        if (q.id === 'q_your_name') attrs.autocomplete = 'name';
        if (q.id === 'q_business_name') attrs.autocomplete = 'organization';
        input2 = el('input', attrs);
      }
      input2.value = value == null ? '' : display(value);
      input2.addEventListener('input', function () { update(input2.value); });
    }
    if (q.help) input2.setAttribute('aria-describedby', idBase + '_help');
    if (q.required) input2.setAttribute('aria-required', 'true');
    wrap.appendChild(input2);
    return wrap;
  }

  function clearError(wrap) {
    wrap.classList.remove('has-error');
    var e = wrap.querySelector('.field-error');
    if (e) e.remove();
  }
  function setError(wrap, text) {
    clearError(wrap);
    wrap.classList.add('has-error');
    wrap.appendChild(el('p', { className: 'field-error', role: 'alert' }, text));
  }

  function refreshVisibility() {
    var shown = visibility();
    Array.prototype.forEach.call($('section-body').querySelectorAll('[data-q]'), function (node) { node.hidden = !shown[node.getAttribute('data-q')]; });
    updateProgress();
  }

  function updateProgress() {
    var sections = visibleSections(), total = sections.length + 1;
    var current = $('review').hidden ? Math.min(state.index, sections.length - 1) + 1 : total;
    $('progress-step').textContent = 'Step ' + current + ' of ' + total;
    $('progress-title').textContent = $('review').hidden ? (sections[state.index] ? sections[state.index].title : '') : 'Check and send';
    var pct = Math.round(((current - 1) / total) * 100);
    $('progress-fill').style.width = pct + '%';
    $('progress-bar').setAttribute('aria-valuenow', String(pct));
  }

  function renderSection() {
    var sections = visibleSections();
    if (!sections.length) return;
    if (state.index >= sections.length) state.index = sections.length - 1;
    if (state.index < 0) state.index = 0;
    var section = sections[state.index];
    hideAll(); notice('');
    show('progress', true);
    $('section-title').textContent = section.title;
    var body = $('section-body');
    body.textContent = '';
    section.questions.forEach(function (q) {
      var f = fieldFor(q);
      if (state.errors[q.id]) setError(f, state.errors[q.id]);
      body.appendChild(f);
    });
    refreshVisibility();
    $('back-btn').hidden = state.index === 0;
    $('next-btn').textContent = state.index === sections.length - 1 ? 'Review answers' : 'Next';
    show('intake-form', true);
    save();
    window.scrollTo(0, 0);
    var title = $('section-title'); title.setAttribute('tabindex', '-1'); title.focus({ preventScroll: true });
  }

  function validateCurrent() {
    var sections = visibleSections(), section = sections[state.index], shown = visibility(), first = null;
    section.questions.forEach(function (q) {
      if (!shown[q.id]) return;
      var problem = check(q, state.answers[q.id]);
      var wrap = $('section-body').querySelector('[data-q="' + q.id + '"]');
      if (problem) { if (wrap) setError(wrap, problem); delete state.errors[q.id]; if (!first) first = wrap; }
      else if (wrap) clearError(wrap);
    });
    if (first) { var input = first.querySelector('input,select,textarea'); if (input) input.focus(); return false; }
    return true;
  }

  function renderReview() {
    hideAll(); notice('');
    show('progress', true);
    var shown = visibility(), body = $('review-body');
    body.textContent = '';
    visibleSections().forEach(function (s, idx) {
      var box = el('div', { className: 'review-section' });
      var head = el('div', { className: 'review-head' });
      head.appendChild(el('h3', {}, s.title));
      var edit = el('button', { type: 'button', 'aria-label': 'Edit ' + s.title }, 'Edit');
      edit.addEventListener('click', function () { state.index = idx; renderSection(); });
      head.appendChild(edit);
      box.appendChild(head);
      var dl = el('dl');
      s.questions.forEach(function (q) {
        if (!shown[q.id]) return;
        var v = state.answers[q.id];
        var text = isEmpty(v) ? 'Not answered' : (Array.isArray(v) ? v.join(', ') : (v === true ? 'Yes' : display(v)));
        dl.appendChild(el('dt', {}, q.label));
        dl.appendChild(el('dd', {}, text));
      });
      box.appendChild(dl);
      body.appendChild(box);
    });
    show('review', true);
    updateProgress();
    window.scrollTo(0, 0);
  }

  function submit() {
    if (state.busy) return;
    state.busy = true;
    var btn = $('submit-btn');
    btn.disabled = true; btn.textContent = 'Sending…';
    api('intakeSubmit', { answers: answersToSend(), website: $('hp-website').value })
      .then(function (r) {
        forget();
        hideAll(); notice('');
        $('done-ref').textContent = r.reference || intakeId;
        show('done', true);
        window.scrollTo(0, 0);
      })
      .catch(function (err) {
        if (err.code === 'CLOSED') { forget(); return message('Form closed', err.message); }
        if (err.code === 'EXPIRED') return message('This link has expired', 'Please ask us for a new link. Your answers are still saved on this device.', true);
        if (err.code === 'INVALID_LINK') return message('This link is no longer valid', 'Please use the latest link we sent you.', true);
        if (err.code === 'VALIDATION' && err.data.fields && err.data.fields.length) {
          state.errors = {};
          err.data.fields.forEach(function (f) { state.errors[f.id] = f.message; });
          var sections = visibleSections(), target = 0;
          sections.some(function (s, i) { if (s.questions.some(function (q) { return state.errors[q.id]; })) { target = i; return true; } return false; });
          state.index = target;
          renderSection();
          return notice(err.message, 'err');
        }
        notice(err.message, 'err');
      })
      .then(function () { state.busy = false; btn.disabled = false; btn.textContent = 'Send my answers'; });
  }

  function start(r) {
    state.sections = r.sections || [];
    state.brand = r.brand || {};
    if (state.brand.name) { $('brand-name').textContent = state.brand.name; document.title = 'Tell us about your project — ' + state.brand.name; }
    var saved = restore();
    state.answers = (saved && saved.answers) || {};
    Object.keys(r.prefill || {}).forEach(function (k) { if (isEmpty(state.answers[k]) && r.prefill[k]) state.answers[k] = r.prefill[k]; });
    if (!state.sections.length) return message('This form is not ready yet', 'Please contact us and we will help you directly.', true);
    var info = r.intake || {};
    hideAll();
    $('intro-title').textContent = info.firstName ? 'Hi ' + info.firstName + ', tell us about your project' : 'Tell us about your project';
    $('intro-products').textContent = info.products && info.products.length ? 'For: ' + info.products.join(', ') : '';
    if (info.expiresOn) {
      var d = new Date(info.expiresOn + 'T12:00:00+08:00');
      $('intro-expiry').textContent = 'This link works once and is valid until ' + d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kuala_Lumpur' }) + '.';
    }
    if (info.updating) $('intro-text').textContent = 'We have filled in the answers you sent before. Change anything that needs updating, then send it again.';
    if (saved && saved.index) { $('intro-text').textContent = 'Welcome back. Your answers so far are saved on this device.'; $('start-btn').textContent = 'Continue'; }
    $('start-btn').onclick = function () { state.index = (saved && saved.index) || 0; renderSection(); };
    $('foot').textContent = 'Reference ' + (info.id || intakeId) + '. Please do not share this link.';
    show('intro', true);
  }

  $('intake-form').addEventListener('submit', function (e) {
    e.preventDefault();
    if (!validateCurrent()) { notice('Please check the highlighted answers.', 'err'); return; }
    notice('');
    var sections = visibleSections();
    if (state.index >= sections.length - 1) renderReview();
    else { state.index += 1; renderSection(); }
  });
  $('back-btn').addEventListener('click', function () { state.index -= 1; renderSection(); });
  $('review-back').addEventListener('click', function () { state.index = visibleSections().length - 1; renderSection(); });
  $('submit-btn').addEventListener('click', submit);

  if (!config.API_URL || !/^INT-\d{4}-\d{3,6}$/.test(intakeId) || !/^[a-f0-9]{32,128}$/i.test(token)) {
    message('This link is not valid', 'Please open the full link we sent you, or ask us for a new one.');
    return;
  }
  api('intakeView')
    .then(function (r) {
      state.brand = r.brand || {};
      if (r.state === 'closed') { forget(); return message('Form closed', r.message || 'This form has been submitted and is now closed. Thank you.'); }
      if (r.state === 'expired') return message('This link has expired', 'Please ask us for a new link.', true);
      start(r);
    })
    .catch(function (err) {
      if (err.code === 'INVALID_LINK') return message('This link is not valid', 'Please use the latest link we sent you, or ask us for a new one.');
      if (err.code === 'TRY_LATER') return message('Please try again later', err.message);
      message('We could not load your form', err.message + ' Please refresh the page to try again.');
    });
})();

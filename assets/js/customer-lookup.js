/* ProEase Labs - customer name lookup for the admin console forms.
   search() is pure and tested in Node (tools/test_customers.js). attach() adds a suggestion list
   under a name box: typing shows matching saved customers, picking one fills the form. */
(function (root) {
  'use strict';

  function text(v) { return String(v == null ? '' : v).replace(/^'(?=[=+\-@])/, '').trim(); }
  function digits(v) { return String(v || '').replace(/\D/g, ''); }

  /** Customers tab rows -> plain objects used by the forms. Archived customers are left out. */
  function fromRows(rows) {
    return (rows || []).filter(function (r) { return r && r.Customer_ID && !/^archived$/i.test(String(r.Status || '')); }).map(function (r) {
      return { id: text(r.Customer_ID), name: text(r.Name), company: text(r.Company), email: text(r.Email), phone: text(r.Phone),
        address: text(r.Address), notes: text(r.Notes), type: text(r.Customer_Type) || 'Prospect' };
    });
  }

  /** Best matches first: name starts with, a word in the name starts with, then name, company, email or phone contains. */
  function search(list, query, limit) {
    var q = text(query).toLowerCase(), qd = digits(query);
    if (q.length < 1) return [];
    var hits = [];
    (list || []).forEach(function (c) {
      var name = text(c.name).toLowerCase(), score = -1;
      if (name.indexOf(q) === 0) score = 0;
      else if (name.split(/\s+/).some(function (w) { return w.indexOf(q) === 0; })) score = 1;
      else if (name.indexOf(q) !== -1) score = 2;
      else if (text(c.company).toLowerCase().indexOf(q) !== -1) score = 3;
      else if (text(c.email).toLowerCase().indexOf(q) !== -1) score = 3;
      else if (text(c.id).toLowerCase() === q) score = 3;
      else if (qd.length >= 3 && digits(c.phone).indexOf(qd) !== -1) score = 3;
      if (score > -1) hits.push({ c: c, s: score });
    });
    hits.sort(function (a, b) { return a.s - b.s || text(a.c.name).localeCompare(text(b.c.name)); });
    return hits.slice(0, limit || 8).map(function (h) { return h.c; });
  }

  /**
   * opts.getList() -> customers (fromRows shape). opts.onPick(customer) fills the form.
   * opts.onType() runs when the owner types again after picking (to drop the picked ID).
   */
  function attach(input, opts) {
    if (!input || input.dataset.lookup) return;
    input.dataset.lookup = '1';
    input.setAttribute('autocomplete', 'off');
    var box = document.createElement('ul'); box.className = 'cust-suggest'; box.hidden = true; box.setAttribute('role', 'listbox');
    input.parentNode.insertBefore(box, input.nextSibling);
    var items = [], active = -1;
    function close() { box.hidden = true; box.textContent = ''; items = []; active = -1; }
    function pick(c) { close(); opts.onPick(c); }
    function render() {
      items = search(opts.getList(), input.value, 6);
      box.textContent = '';
      if (!items.length) { box.hidden = true; return; }
      items.forEach(function (c, i) {
        var li = document.createElement('li'); li.setAttribute('role', 'option'); if (i === active) li.className = 'active';
        var b = document.createElement('strong'); b.textContent = c.name;
        var s = document.createElement('span'); s.textContent = [c.id, c.type, c.company, c.phone || c.email].filter(Boolean).join(' · ');
        li.appendChild(b); li.appendChild(s);
        // mousedown so it fires before the box closes on blur
        li.addEventListener('mousedown', function (ev) { ev.preventDefault(); pick(c); });
        box.appendChild(li);
      });
      box.hidden = false;
    }
    input.addEventListener('input', function () { if (opts.onType) opts.onType(); active = -1; render(); });
    input.addEventListener('focus', function () { if (input.value) render(); });
    input.addEventListener('blur', function () { setTimeout(close, 150); });
    input.addEventListener('keydown', function (ev) {
      if (box.hidden || !items.length) return;
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') { ev.preventDefault(); active = (active + (ev.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length; render(); }
      else if (ev.key === 'Enter' && active > -1) { ev.preventDefault(); pick(items[active]); }
      else if (ev.key === 'Escape') close();
    });
  }

  var api = { fromRows: fromRows, search: search, attach: attach };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CustomerLookup = api;
})(typeof window !== 'undefined' ? window : this);

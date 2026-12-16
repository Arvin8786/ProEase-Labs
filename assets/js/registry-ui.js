/* ProEase Labs admin - products across the business (owner and team).
   Draws the "Products at a glance" table from the registry the sheet script sends, filtered by product, and shows the
   BijakLearn tab only when a product in the registry uses the BijakLearn connector. */
(function () {
  'use strict';
  var Conn = window.LabsConnectors, A = null;
  function el(id) { return document.getElementById(id); }
  var COLS = [['openRequests', 'Open requests'], ['quotesOut', 'Quotes out'], ['accepted', 'Accepted'], ['invoiced', 'Invoiced'], ['paid', 'Paid'], ['activeCustomers', 'Active customers'], ['setupInProgress', 'Setup in progress'], ['overdue', 'Overdue']];

  function cell(tag, text, cls) { var c = document.createElement(tag); c.textContent = text; if (cls) c.className = cls; return c; }

  function render() {
    var reg = A && A.state && A.state.registry, table = el('product-overview-table');
    if (!table) return;
    var box = el('product-overview'), note = el('product-overview-note');
    if (!reg || !A.state.role) { box.hidden = true; return; }
    box.hidden = false;
    var filter = el('product-overview-filter'), want = filter.value;
    // Keep the chosen product when the list refreshes.
    filter.textContent = ''; var all = document.createElement('option'); all.value = ''; all.textContent = 'All products'; filter.appendChild(all);
    (reg.overview || []).forEach(function (r) { var o = document.createElement('option'); o.value = r.slug; o.textContent = r.name; filter.appendChild(o); });
    filter.value = (reg.overview || []).some(function (r) { return r.slug === want; }) ? want : '';
    var rows = Conn.overviewRows(reg, filter.value), totals = Conn.overviewTotals(rows);
    var head = table.tHead, body = table.tBodies[0];
    head.textContent = ''; body.textContent = '';
    var hr = head.insertRow(); hr.appendChild(cell('th', 'Product')); COLS.forEach(function (c) { hr.appendChild(cell('th', c[1])); });
    rows.forEach(function (r) {
      var tr = body.insertRow(); tr.appendChild(cell('td', r.name));
      COLS.forEach(function (c) { tr.appendChild(cell('td', String(r[c[0]]), c[0] === 'overdue' && r.overdue > 0 ? 'overdue' : '')); });
    });
    if (rows.length > 1) {
      var tt = body.insertRow(); tt.appendChild(cell('th', 'All shown'));
      COLS.forEach(function (c) { tt.appendChild(cell('td', String(totals[c[0]]))); });
    }
    if (!rows.length) { var e = body.insertRow(); var td = cell('td', 'No products yet. Add rows to the Product_Registry tab.'); td.colSpan = COLS.length + 1; e.appendChild(td); }
    note.textContent = 'Quotations are grouped by their product, then by their project, then by the product chosen on the enquiry. Anything left over is shown as (unassigned).';
    // The BijakLearn tab belongs to products on the BijakLearn connector. Without any, the link is hidden.
    var uses = (reg.products || []).some(function (p) { return p.connector === 'bijaklearn' && p.status !== 'retired'; });
    var link = document.querySelector('[data-view-link="bijak"]');
    if (link) link.hidden = !uses;
  }

  document.addEventListener('DOMContentLoaded', function () {
    A = window.ProEaseAdmin;
    if (!A || !Conn) return;
    el('product-overview-filter').addEventListener('change', render);
  });
  document.addEventListener('proease:data', function () { if (A) render(); });
})();

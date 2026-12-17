/**
 * ProEase Labs: connector interface for the browser (UMD; Node tests load it directly).
 * ------------------------------------------------------------------------------------
 * One small interface, the same for every product:
 *   createAccount, templates, importPreview, importApply, importReport, setEntitlements, setStatus, summary
 * Which of them a product has depends on its registry row (connector + Capabilities). A panel or button that the
 * product's connector does not support is not drawn at all; a product with connector "none" still has the Plan,
 * Stage and Timeline cards, and quoting, invoicing and tracking never depend on a connector.
 *
 * `reg` is the `registry` object the console receives from the sheet script (regAdminData_ in Registry.gs).
 * `call(scope, spec)` is supplied by setup.js: it asks the sheet script for a short-lived token for that scope, then
 * calls the product with it. No secret ever reaches the browser; the token is minted server-side per product.
 */
(function (root) {
  'use strict';

  // The product a project without a Product_Slug belongs to: ProEase+, exactly as before the registry existed.
  var LEGACY = { slug: '', name: 'ProEase+', connector: 'proease-plus', type: 'software_product' };
  // Which capability a panel needs. "plan", "stages" and "timeline" need none.
  var PANEL_CAPS = { company: 'create_account', files: 'import_data', history: 'import_data', exportData: 'export_data', ready: 'set_status', entitlements: 'set_entitlements', counts: 'summary' };
  var OPS = { createAccount: 'create_account', restoreOwner: 'create_account', templates: 'import_data', importPreview: 'import_data', importApply: 'import_data', importReport: 'import_data', exportData: 'export_data', setEntitlements: 'set_entitlements', setStatus: 'set_status', summary: 'summary' };

  function slugOf(project) { return String(project && project.Product_Slug || '').trim(); }
  function productOf(reg, project) {
    var slug = slugOf(project);
    var found = reg && Array.isArray(reg.products) ? reg.products.filter(function (p) { return p.slug === slug; })[0] : null;
    if (found) return found;
    return slug ? { slug: slug, name: slug, connector: 'none', type: 'software_product' } : LEGACY;
  }
  function capsOf(reg, project) {
    var slug = slugOf(project);
    if (reg && reg.capabilities && Array.isArray(reg.capabilities[slug])) return reg.capabilities[slug].slice();
    // No registry data (an older sheet script): behave exactly as before, for ProEase+ only.
    return slug ? [] : ['create_account', 'import_data', 'set_status', 'summary'];
  }
  function can(reg, project, cap) { return capsOf(reg, project).indexOf(cap) !== -1; }
  function panels(reg, project) {
    var out = { plan: true, stages: true, timeline: true }, p = productOf(reg, project);
    Object.keys(PANEL_CAPS).forEach(function (k) { out[k] = can(reg, project, PANEL_CAPS[k]); });
    out.address = !!(reg && reg.connectors && reg.connectors[p.connector] ? reg.connectors[p.connector].mode === 'signed-direct' : p.connector === 'proease-plus');
    out.ownTab = reg && reg.connectors && reg.connectors[p.connector] ? reg.connectors[p.connector].ownTab || '' : '';
    return out;
  }
  function stagesOf(reg, project) {
    var slug = slugOf(project);
    var rows = reg && reg.stages && Array.isArray(reg.stages[slug]) ? reg.stages[slug] : null;
    return rows && rows.length ? rows : null;   // null: the caller uses the original ProEase+ list
  }

  /** The interface object for one project. Calling an operation the product does not support throws a plain error. */
  function connectorFor(reg, project, call) {
    var p = productOf(reg, project), def = reg && reg.connectors && reg.connectors[p.connector] || { routes: {}, caps: [] }, api = { product: p, id: p.connector };
    Object.keys(OPS).forEach(function (op) {
      api[op] = function (spec, mint) {
        var route = def.routes && def.routes[op];
        if (!route || !can(reg, project, OPS[op])) return Promise.reject(Object.assign(new Error(p.name + ' does not support this action.'), { noRetry: true }));
        var s = typeof spec === 'function' ? spec : Object.assign({ path: route.path, method: route.method }, spec || {});
        return call(route.scope, mint || {}, s);
      };
      api[op].supported = !!(def.routes && def.routes[op]) && can(reg, project, OPS[op]);
    });
    return api;
  }

  /** Overview rows for one product (or all), as the console shows them. */
  function overviewRows(reg, slug) {
    var rows = reg && Array.isArray(reg.overview) ? reg.overview : [];
    return slug ? rows.filter(function (r) { return r.slug === slug; }) : rows;
  }
  function overviewTotals(rows) {
    var t = { openRequests: 0, quotesOut: 0, accepted: 0, invoiced: 0, paid: 0, activeCustomers: 0, setupInProgress: 0, overdue: 0 };
    rows.forEach(function (r) { Object.keys(t).forEach(function (k) { t[k] += Number(r[k]) || 0; }); });
    return t;
  }

  var Connectors = { OPS: OPS, PANEL_CAPS: PANEL_CAPS, LEGACY: LEGACY, productOf: productOf, capsOf: capsOf, can: can, panels: panels, stagesOf: stagesOf, connectorFor: connectorFor, overviewRows: overviewRows, overviewTotals: overviewTotals };
  if (typeof module === 'object' && module.exports) module.exports = Connectors; else root.LabsConnectors = Connectors;
})(typeof window !== 'undefined' ? window : globalThis);

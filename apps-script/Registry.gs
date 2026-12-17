/**
 * ProEase Labs: product registry (Phase B0).
 * -----------------------------------------
 * Labs is the business controller for every ProEase project. Nothing here knows one product by name: a product is a
 * row in the admin-only Product_Registry tab, its stages come from Stage_Templates, its plans from Plans, its
 * reminder wording from Message_Templates, and what it can do in the console comes from its connector.
 *
 * Tabs (all created, and any missing column added, by "Set up / repair tabs"; see docs/DATA_MODEL.md):
 *   Product_Registry   one row per product: type, status, links, notes, connector, connector base URL, capabilities
 *   Stage_Templates    stage list per product type, or per product slug (a slug row replaces the type rows)
 *   Plans              plans per product; prices stay blank until you fill them in
 *   Message_Templates  follow-up / reminder wording per product; blank Product_Slug is the default for all
 *
 * Product_Registry is deliberately NOT part of the public Products tab: Products is published to the website, and the
 * connector address and owner notes must stay private.
 *
 * All sheet access goes through the DB facade in Data.gs. Signing secrets are Script Properties only.
 */

var REG_ = {
  TAB_REGISTRY: 'Product_Registry',
  TAB_STAGES: 'Stage_Templates',
  TAB_PLANS: 'Plans',
  TAB_MESSAGES: 'Message_Templates',
  TYPES: ['software_product', 'custom_build', 'service'],
  STATUSES: ['live', 'prototype', 'planned', 'retired'],
  CONNECTORS: ['none', 'proease-plus', 'bijaklearn', 'generic-signed'],
  CAPS: ['create_account', 'import_data', 'export_data', 'set_entitlements', 'set_status', 'summary'],
  UNASSIGNED: '(unassigned)',
  REGISTRY_HEADERS: ['Slug', 'Product_Name', 'Type', 'Status', 'Public_Page', 'App_Link', 'Preview_Link', 'Owner_Notes', 'Connector', 'Connector_Base_URL', 'Capabilities', 'Sort_Order', 'Updated_At'],
  STAGE_HEADERS: ['Applies_To', 'Order', 'Stage', 'Requires_Company', 'Ready_Gate'],
  PLAN_HEADERS: ['Product_Slug', 'Plan_ID', 'Plan_Name', 'Price', 'Billing', 'Seats', 'Entitlements', 'Active', 'Sort_Order',
    // Billing (Phase B). All blank until the owner fills them; nothing here is ever guessed. Seats = seats included.
    'Tier', 'Monthly_Price', 'Annual_Price', 'Setup_Fee', 'Extra_Branch_Monthly', 'Seat_Pack_Size', 'Seat_Pack_Price', 'Billing_Type', 'Branches_Included'],
  BILLING_TYPES: ['subscription', 'one-off'],
  MESSAGE_HEADERS: ['Product_Slug', 'Kind', 'Text'],
  ADMIN_ACTIONS: ['adminProductSave', 'adminProductDelete', 'adminStageTemplateSave', 'adminPlanSave', 'adminMessageSave'],
  // Built-in stage lists. Used to seed Stage_Templates, and as the fallback when a sheet row set is missing or empty.
  DEFAULT_STAGES: {
    software_product: [['Approved', '', ''], ['Kickoff', '', ''], ['Configuring', '', ''], ['Data import', 'TRUE', ''], ['Testing with client', 'TRUE', ''], ['Go-live', 'TRUE', 'TRUE'], ['Handover', 'TRUE', 'TRUE']],
    custom_build: [['Approved', '', ''], ['Discovery', '', ''], ['Design', '', ''], ['Build', '', ''], ['Testing', '', ''], ['Delivery', '', ''], ['Handover', '', '']],
    service: [['Approved', '', ''], ['Scheduled', '', ''], ['In progress', '', ''], ['Completed', '', '']]
  }
};

/* ============================== connectors ============================== */
/**
 * One small interface per connector. `routes` maps the seven operations to the token scope and the call the browser
 * makes; `caps` is what the connector can do at all. A product's effective capabilities are its registry Capabilities
 * (blank = everything the connector supports) intersected with the connector's own list.
 *   signed-direct  the browser calls the product with a short token minted here (see Setup.gs)
 *   server-bridge  Labs calls the product from the script (BijakLearn); it keeps its own admin tab
 *   none           nothing to call: quoting, invoicing and tracking still work
 * The ProEase+ entry follows ProEase_Plus docs/GO_LIVE.md (foundation ce757b4). generic-signed uses the same token pattern and routes.
 */
var REG_CONNECTOR_DEFS_ = {
  'none': { id: 'none', label: 'None (quote, invoice and track only)', mode: 'none', caps: [], routes: {}, ownTab: '' },
  'proease-plus': {
    id: 'proease-plus', label: 'ProEase+', mode: 'signed-direct', secretProp: 'LABS_SIGNING_SECRET', legacySecret: true,
    caps: ['create_account', 'import_data', 'export_data', 'set_entitlements', 'set_status', 'summary'],
    routes: {
      createAccount: { scope: 'labs:company', method: 'POST', path: '/api/labs/company' },
      restoreOwner: { scope: 'labs:restoreOwner', method: 'POST', path: '/api/labs/company/restore-owner' },
      templates: { scope: 'labs:templates', method: 'GET', path: '/api/labs/templates' },
      importPreview: { scope: 'labs:import:preview', method: 'POST', path: '/api/labs/import/preview' },
      importApply: { scope: 'labs:import:apply', method: 'POST', path: '/api/labs/import/apply' },
      importReport: { scope: 'labs:import:report', method: 'POST', path: '/api/labs/import/report' },
      setEntitlements: { scope: 'labs:entitlements', method: 'POST', path: '/api/labs/company/entitlements' },
      setStatus: { scope: 'labs:status', method: 'POST', path: '/api/labs/company/status' },
      exportData: { scope: 'labs:export', method: 'POST', path: '/api/labs/company/export' },
      summary: { scope: 'labs:summary', method: 'GET', path: '/api/labs/company/summary' }
    }, ownTab: ''
  },
  'generic-signed': {
    id: 'generic-signed', label: 'Generic signed connector', mode: 'signed-direct', secretProp: 'LABS_SIGNING_SECRET', legacySecret: false,
    caps: ['create_account', 'import_data', 'export_data', 'set_entitlements', 'set_status', 'summary'],
    routes: {
      createAccount: { scope: 'labs:company', method: 'POST', path: '/api/labs/company' },
      restoreOwner: { scope: 'labs:restoreOwner', method: 'POST', path: '/api/labs/company/restore-owner' },
      templates: { scope: 'labs:templates', method: 'GET', path: '/api/labs/templates' },
      importPreview: { scope: 'labs:import:preview', method: 'POST', path: '/api/labs/import/preview' },
      importApply: { scope: 'labs:import:apply', method: 'POST', path: '/api/labs/import/apply' },
      importReport: { scope: 'labs:import:report', method: 'POST', path: '/api/labs/import/report' },
      setEntitlements: { scope: 'labs:entitlements', method: 'POST', path: '/api/labs/company/entitlements' },
      setStatus: { scope: 'labs:status', method: 'POST', path: '/api/labs/company/status' },
      exportData: { scope: 'labs:export', method: 'POST', path: '/api/labs/company/export' },
      summary: { scope: 'labs:summary', method: 'GET', path: '/api/labs/company/summary' }
    }, ownTab: ''
  },
  'bijaklearn': {
    id: 'bijaklearn', label: 'BijakLearn', mode: 'server-bridge', secretProp: 'LABS_BRIDGE_SECRET', legacySecret: false,
    // The bridge is a general admin call, so the per-operation panels do not apply; it has its own tab.
    caps: [], routes: {}, ownTab: 'bijak'
  }
};
/** Which capability each token scope needs. */
var REG_SCOPE_CAP_ = {
  'labs:company': 'create_account', 'labs:restoreOwner': 'create_account',
  'labs:templates': 'import_data', 'labs:import:preview': 'import_data', 'labs:import:apply': 'import_data', 'labs:import:report': 'import_data',
  'labs:export': 'export_data', 'labs:entitlements': 'set_entitlements', 'labs:status': 'set_status', 'labs:summary': 'summary'
};

function regConnector_(id) { return REG_CONNECTOR_DEFS_[String(id || 'none')] || REG_CONNECTOR_DEFS_['none']; }

/** Script Property that holds this product's signing secret: LABS_SIGNING_SECRET__PROEASE_PLUS for slug proease-plus. */
function regSecretProp_(slug) {
  return 'LABS_SIGNING_SECRET__' + String(slug || '').toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}
/**
 * The signing secret for one product. A product that uses the ProEase+ connector may still fall back to the original
 * single property LABS_SIGNING_SECRET, so installs set up before the registry keep working. Others never fall back.
 */
function regSecret_(product) {
  var props = PropertiesService.getScriptProperties(), slug = product && product.slug || '';
  var own = slug ? String(props.getProperty(regSecretProp_(slug)) || '').trim() : '';
  if (own) return own;
  var conn = regConnector_(product && product.connector);
  return conn.legacySecret || (!slug) ? String(props.getProperty('LABS_SIGNING_SECRET') || '').trim() : '';
}

/* ============================== registry rows ============================== */

function regList_(v) { return String(v == null ? '' : v).split(/[|,;]/).map(function (s) { return s.trim(); }).filter(Boolean); }
function regBool_(v) { return /^(true|yes|1|y)$/i.test(String(v == null ? '' : v).trim()); }

/** Defaults for a product that has a row in the public Products tab but none in Product_Registry yet. */
function regDefaultFor_(p) {
  var slug = slugify_(p.Slug || p.slug || '');
  var status = String(p.Status || '').toLowerCase();
  var guessType = 'software_product';
  var connector = 'none';
  if (/^proease-(plus|erp|hrm)$/.test(slug)) connector = 'proease-plus';
  else if (slug === 'bijaktutor') connector = 'bijaklearn';
  return {
    slug: slug, name: p.Product_Name || slug, type: guessType,
    status: /prototype/.test(status) ? 'prototype' : /retired/.test(status) ? 'retired' : /planned|coming/.test(status) ? 'planned' : 'live',
    publicPage: '', appLink: '', previewLink: p.Preview_URL || '', ownerNotes: '',
    connector: connector, connectorBaseUrl: '', capabilities: [], sortOrder: Number(p.Sort_Order) || 0, fromRegistry: false
  };
}

function regNormaliseRow_(r) {
  var type = String(r.Type || '').trim(), status = String(r.Status || '').trim().toLowerCase(), connector = String(r.Connector || 'none').trim().toLowerCase();
  return {
    slug: slugify_(r.Slug || ''), name: String(r.Product_Name || '').trim(),
    type: REG_.TYPES.indexOf(type) !== -1 ? type : 'software_product',
    status: REG_.STATUSES.indexOf(status) !== -1 ? status : 'live',
    publicPage: String(r.Public_Page || '').trim(), appLink: String(r.App_Link || '').trim(), previewLink: String(r.Preview_Link || '').trim(),
    ownerNotes: String(r.Owner_Notes || ''), connector: REG_CONNECTORS_OK_(connector) ? connector : 'none',
    connectorBaseUrl: String(r.Connector_Base_URL || '').trim(), capabilities: regList_(r.Capabilities).filter(function (c) { return REG_.CAPS.indexOf(c) !== -1; }),
    sortOrder: Number(r.Sort_Order) || 0, fromRegistry: true
  };
}
function REG_CONNECTORS_OK_(id) { return REG_.CONNECTORS.indexOf(id) !== -1; }

/** Every product Labs knows: registry rows first, then Products-tab rows with no registry row (defaults). Sorted. */
function regProducts_() {
  var out = [], seen = {};
  DB.listInOrder(REG_.TAB_REGISTRY, 2000).forEach(function (r) {
    var p = regNormaliseRow_(r);
    if (p.slug && !seen[p.slug]) { out.push(p); seen[p.slug] = true; }
  });
  DB.listInOrder(CONFIG.TAB_PRODUCTS, 2000).forEach(function (r) {
    var p = regDefaultFor_(r);
    if (p.slug && !seen[p.slug]) { out.push(p); seen[p.slug] = true; }
  });
  out.sort(function (a, b) { return (a.sortOrder - b.sortOrder) || a.name.localeCompare(b.name); });
  return out;
}

/** The legacy descriptor: how every setup project that existed before the registry is treated (ProEase+ software product). */
function regLegacyProduct_() {
  return { slug: 'proease-plus', name: 'ProEase+', type: 'software_product', status: 'live', publicPage: '', appLink: '', previewLink: '', ownerNotes: '', connector: 'proease-plus', connectorBaseUrl: '', capabilities: [], sortOrder: 0, fromRegistry: false };
}

/** A product by slug. A blank slug, or one not in any tab, is the legacy ProEase+ product so older projects keep working. */
function regProduct_(slug) {
  var s = slugify_(slug || '');
  if (s) { var found = regProducts_().filter(function (p) { return p.slug === s; })[0]; if (found) return found; }
  var legacy = regLegacyProduct_();
  if (s && s !== legacy.slug) { legacy.slug = s; legacy.name = s; legacy.connector = 'none'; }
  return legacy;
}

/** The product a customer setup project belongs to. */
function regProductOfProject_(project) { return regProduct_(project && project.Product_Slug); }

/** Capabilities the console may use for this product: registry list (blank = all) within the connector's own list. */
function regCaps_(product) {
  var conn = regConnector_(product && product.connector), wanted = product && product.capabilities && product.capabilities.length ? product.capabilities : conn.caps;
  return conn.caps.filter(function (c) { return wanted.indexOf(c) !== -1; });
}
function regCan_(product, cap) { return regCaps_(product).indexOf(cap) !== -1; }

/** Address of a product's connector: registry Connector_Base_URL (https only). Empty when not set. */
function regBaseUrl_(product) {
  var raw = String(product && product.connectorBaseUrl || '').trim();
  return raw ? setupCleanUrl_(raw) : '';
}

/* ============================== stages ============================== */

/** Stage list for a slug as [{name, requiresCompany, readyGate}], from Stage_Templates (slug rows, else type rows, else built-in). */
function regStages_(product) {
  var rows = DB.listInOrder(REG_.TAB_STAGES, 1000);
  function pick(key) {
    return rows.filter(function (r) { return String(r.Applies_To || '').trim().toLowerCase() === key && String(r.Stage || '').trim(); })
      .sort(function (a, b) { return (Number(a.Order) || 0) - (Number(b.Order) || 0); });
  }
  var list = pick(String(product.slug || '').toLowerCase());
  if (!list.length) list = pick(product.type);
  var stages;
  if (list.length) stages = list.map(function (r) { return { name: String(r.Stage).trim(), requiresCompany: regBool_(r.Requires_Company), readyGate: regBool_(r.Ready_Gate) }; });
  else stages = (REG_.DEFAULT_STAGES[product.type] || REG_.DEFAULT_STAGES.software_product).map(function (a) { return { name: a[0], requiresCompany: a[1] === 'TRUE', readyGate: a[2] === 'TRUE' }; });
  // The flags only mean something where the connector can create an account / set ready; otherwise they are ignored.
  var canCompany = regCan_(product, 'create_account'), canReady = regCan_(product, 'set_status');
  return stages.map(function (s) { return { name: s.name, requiresCompany: s.requiresCompany && canCompany, readyGate: s.readyGate && canReady }; });
}
function regStageNames_(product) { return regStages_(product).map(function (s) { return s.name; }); }

/* ============================== plans and wording ============================== */

function regPlans_(slug) {
  var s = slugify_(slug || '');
  return DB.listInOrder(REG_.TAB_PLANS, 2000).filter(function (p) { return slugify_(p.Product_Slug) === s; }).map(function (p) {
    return { slug: s, id: String(p.Plan_ID || '').trim(), name: String(p.Plan_Name || '').trim(), price: String(p.Price || '').trim(), billing: String(p.Billing || '').trim(),
      seats: String(p.Seats || '').trim(), entitlements: regList_(p.Entitlements),
      tier: String(p.Tier || '').trim(), monthlyPrice: String(p.Monthly_Price || '').trim(), annualPrice: String(p.Annual_Price || '').trim(), setupFee: String(p.Setup_Fee || '').trim(),
      branchMonthly: String(p.Extra_Branch_Monthly || '').trim(), packSize: String(p.Seat_Pack_Size || '').trim(), packPrice: String(p.Seat_Pack_Price || '').trim(),
      billingType: String(p.Billing_Type || '').trim().toLowerCase(), branchesIncluded: String(p.Branches_Included || '').trim(), active: String(p.Active || 'TRUE').toUpperCase() !== 'FALSE', sortOrder: Number(p.Sort_Order) || 0 };
  }).filter(function (p) { return p.id; }).sort(function (a, b) { return a.sortOrder - b.sortOrder; });
}

/**
 * Wording for kind 'followup' or 'reminder': this product's row, else the blank-slug default row, else `fallback`
 * (the Company_Profile text, then the built-in text, chosen by the caller).
 */
function regMessage_(slug, kind, fallback) {
  var s = slugify_(slug || ''), rows = DB.listInOrder(REG_.TAB_MESSAGES, 500);
  function find(key) { var r = rows.filter(function (x) { return slugify_(x.Product_Slug) === key && String(x.Kind || '').trim().toLowerCase() === kind && String(x.Text || '').trim(); })[0]; return r ? String(r.Text).trim() : ''; }
  return (s && find(s)) || find('') || fallback || '';
}

/* ============================== set-up / repair ============================== */

/** Creates the four tabs and any missing column. Seeds each EMPTY tab once (never overwrites rows that exist). */
function regSetup_() {
  var reg = DB.ensure(REG_.TAB_REGISTRY, REG_.REGISTRY_HEADERS);
  DB.ensure(REG_.TAB_STAGES, REG_.STAGE_HEADERS);
  DB.ensure(REG_.TAB_PLANS, REG_.PLAN_HEADERS);
  DB.ensure(REG_.TAB_MESSAGES, REG_.MESSAGE_HEADERS);
  if (!DB.list(REG_.TAB_REGISTRY, 1).length) {
    // One-time migration: describe the products already in the catalogue so nothing changes for existing data.
    var company = {}; try { company = getCms_(false).company || {}; } catch (ignore) {}
    DB.listInOrder(CONFIG.TAB_PRODUCTS, 2000).forEach(function (r) {
      var d = regDefaultFor_(r);
      if (!d.slug) return;
      var base = '';
      if (d.connector === 'proease-plus') { try { base = setupCleanUrl_(company.proeaseplus_base_url || ''); } catch (e) { base = ''; } }
      DB.insert(REG_.TAB_REGISTRY, REG_.REGISTRY_HEADERS, { Slug: d.slug, Product_Name: d.name, Type: d.type, Status: d.status, Public_Page: '', App_Link: '', Preview_Link: d.previewLink,
        Owner_Notes: '', Connector: d.connector, Connector_Base_URL: base, Capabilities: '', Sort_Order: d.sortOrder, Updated_At: new Date() });
    });
  }
  if (!DB.list(REG_.TAB_STAGES, 1).length) {
    REG_.TYPES.forEach(function (type) {
      REG_.DEFAULT_STAGES[type].forEach(function (a, i) {
        DB.insert(REG_.TAB_STAGES, REG_.STAGE_HEADERS, { Applies_To: type, Order: i + 1, Stage: a[0], Requires_Company: a[1], Ready_Gate: a[2] });
      });
    });
  }
  if (!DB.list(REG_.TAB_PLANS, 1).length) {
    // Plan names come from the catalogue's tier names; prices stay blank for you to fill in.
    DB.listInOrder(CONFIG.TAB_PRODUCTS, 2000).forEach(function (r) {
      var slug = slugify_(r.Slug || '');
      [1, 2, 3].forEach(function (n) {
        var name = String(r['Tier' + n + '_Name'] || '').trim();
        if (slug && name) DB.insert(REG_.TAB_PLANS, REG_.PLAN_HEADERS, { Product_Slug: slug, Plan_ID: 'tier' + n, Plan_Name: name, Price: '', Billing: String(r['Tier' + n + '_Billing'] || ''), Seats: '', Entitlements: '', Active: 'TRUE', Sort_Order: n * 10 });
      });
    });
  }
  return reg;
}

/* ============================== which product does a record belong to ============================== */

/** Quote -> product slug: its own Product_Slug, else its project, else the enquiry's chosen product, else unassigned. */
function regQuoteSlug_(quote, ctx) {
  var direct = slugify_(quote.Product_Slug || '');
  if (direct) return direct;
  var pid = String(quote.Project_ID || '').trim();
  if (pid && ctx.projectsById[pid] && ctx.projectsById[pid].Product_Slug) return slugify_(ctx.projectsById[pid].Product_Slug);
  var linked = ctx.projectsByQuote[quote.Quote_ID];
  if (linked && linked.Product_Slug) return slugify_(linked.Product_Slug);
  var enq = ctx.enquiriesByRef[quote.Request_Reference];
  if (enq) { var s = regResolveSlug_(enq.Selected_Product, ctx); if (s) return s; }
  return REG_.UNASSIGNED;
}
/** A product name or slug as typed on a form -> slug of a known product, or ''. */
function regResolveSlug_(value, ctx) {
  var v = slugify_(value || '');
  if (!v) return '';
  return ctx.slugByKey[v] || '';
}

/* ============================== overview ============================== */

var REG_OPEN_REQUEST_STATUSES_ = ['', 'New', 'Contacted', 'Demo Scheduled', 'Quoted'];

/**
 * Pure: counts per product from plain arrays. `data` = {products, requests, quotes, projects}; `today` = 'YYYY-MM-DD'.
 * Rows: one per product (plus "(unassigned)" when something has no product), then nothing else. Every number is a count.
 *   openRequests   requests still New / Contacted / Demo Scheduled / Quoted
 *   quotesOut      quotations given to the customer (Sent_At set) and not yet accepted, declined or cancelled
 *   accepted       quotations the customer accepted (includes the ones later invoiced or paid)
 *   invoiced       accepted quotations with an invoice number
 *   paid           quotations paid in full
 *   activeCustomers  different customers with at least one paid quotation
 *   setupInProgress  customer setup projects not yet at the product's last stage (and not marked Ready)
 *   overdue        invoiced, unpaid, past the due date
 */
function regOverviewCompute_(data, today) {
  var products = data.products || [], ctx = { projectsById: {}, projectsByQuote: {}, enquiriesByRef: {}, slugByKey: {} };
  products.forEach(function (p) { ctx.slugByKey[slugify_(p.slug)] = p.slug; if (p.name) ctx.slugByKey[slugify_(p.name)] = p.slug; });
  (data.projects || []).forEach(function (p) { ctx.projectsById[p.Project_ID] = p; if (p.Quote_ID && p.Project_Code) ctx.projectsByQuote[p.Quote_ID] = p; });
  (data.requests || []).forEach(function (r) { ctx.enquiriesByRef[r.Reference] = r; });
  var rows = {};
  function row(slug) {
    if (!rows[slug]) { var p = products.filter(function (x) { return x.slug === slug; })[0]; rows[slug] = { slug: slug, name: p ? p.name : slug, openRequests: 0, quotesOut: 0, accepted: 0, invoiced: 0, paid: 0, activeCustomers: 0, setupInProgress: 0, overdue: 0, _cust: {} }; }
    return rows[slug];
  }
  products.forEach(function (p) { row(p.slug); });
  (data.requests || []).forEach(function (r) {
    if (REG_OPEN_REQUEST_STATUSES_.indexOf(String(r.Status || '').trim()) === -1) return;
    row(regResolveSlug_(r.Selected_Product, ctx) || REG_.UNASSIGNED).openRequests++;
  });
  (data.quotes || []).forEach(function (q) {
    var o = row(regQuoteSlug_(q, ctx)), status = String(q.Status || '');
    var paid = String(q.Payment_Status || '') === 'Paid';
    // Billing invoices (subscriptions, milestones) are not sales quotations: they count only as paid or overdue.
    if (q.Doc_Kind === 'Invoice') {
      if (status === 'Cancelled') return;
      if (paid) { o.paid++; if (q.Customer_ID) o._cust[q.Customer_ID] = true; }
      var dueI = String(q.Due_Date || '').replace(/^'/, '').slice(0, 10);
      if (!paid && dueI && /^\d{4}-\d{2}-\d{2}$/.test(dueI) && dueI < today) o.overdue++;
      return;
    }
    if (status === 'Superseded') return;
    // Out = given to the customer (emailed, or opened in WhatsApp) and not yet accepted, declined or cancelled.
    if (q.Sent_At && !q.Accepted_At && ['Declined', 'Cancelled', 'Expired'].indexOf(status) === -1) o.quotesOut++;
    if (q.Accepted_At) o.accepted++;
    if (q.Invoice_No) o.invoiced++;
    if (paid) { o.paid++; if (q.Customer_ID) o._cust[q.Customer_ID] = true; else o._cust['name:' + (q.Customer_Email || q.Customer_Name || q.Quote_ID)] = true; }
    var due = String(q.Due_Date || '').replace(/^'/, '').slice(0, 10);
    if (q.Invoice_No && !paid && due && /^\d{4}-\d{2}-\d{2}$/.test(due) && due < today) o.overdue++;
  });
  (data.projects || []).forEach(function (p) {
    if (!p.Project_Code) return;
    var prod = products.filter(function (x) { return x.slug === slugify_(p.Product_Slug || ''); })[0] || regLegacyProduct_();
    var names = (data.stagesBySlug && data.stagesBySlug[prod.slug]) || regStageNames_(prod);
    var last = names[names.length - 1];
    var done = String(p.Setup_Status) === SETUP_READY_NAME_ || String(p.Setup_Stage) === last;
    if (!done) row(prod.slug).setupInProgress++;
  });
  var out = Object.keys(rows).map(function (k) { var o = rows[k]; o.activeCustomers = Object.keys(o._cust).length; delete o._cust; return o; });
  out.sort(function (a, b) { return a.slug === REG_.UNASSIGNED ? 1 : b.slug === REG_.UNASSIGNED ? -1 : a.name.localeCompare(b.name); });
  return out.filter(function (o) { return o.slug !== REG_.UNASSIGNED || o.openRequests + o.quotesOut + o.accepted + o.invoiced + o.paid + o.overdue > 0; });
}
var SETUP_READY_NAME_ = 'Ready';

/** Overview from the live sheets, optionally limited to one product slug. */
function regOverview_(slug) {
  var products = regProducts_();
  var rows = regOverviewCompute_({
    products: products, requests: DB.list(CONFIG.TAB_ENQUIRIES, 5000), quotes: DB.list(CONFIG.TAB_QUOTES, 5000),
    projects: DB.list(CONFIG.TAB_PROJECTS, 5000)
  }, ymdKL_(new Date()));
  var want = slugify_(slug || '');
  return want ? rows.filter(function (r) { return r.slug === want; }) : rows;
}

/* ============================== data sent to the console ============================== */

/** Registry data for adminData. Never includes a secret; connector base URLs and notes go to the owner only. */
function regAdminData_(isOwner) {
  var products = regProducts_(), stages = {}, caps = {};
  products.forEach(function (p) {
    stages[p.slug] = regStages_(p); caps[p.slug] = regCaps_(p);
    if (!isOwner) { p.ownerNotes = ''; p.connectorBaseUrl = ''; }
  });
  var legacy = regLegacyProduct_();
  stages[''] = regStages_(legacy); caps[''] = regCaps_(legacy);
  var connectors = {};
  REG_.CONNECTORS.forEach(function (id) { var c = regConnector_(id); connectors[id] = { id: id, label: c.label, mode: c.mode, caps: c.caps, routes: c.routes, ownTab: c.ownTab }; });
  return {
    products: products, stages: stages, capabilities: caps, connectors: connectors, types: REG_.TYPES, statuses: REG_.STATUSES, allCaps: REG_.CAPS,
    plans: isOwner ? DB.listInOrder(REG_.TAB_PLANS, 2000) : [], messages: isOwner ? DB.listInOrder(REG_.TAB_MESSAGES, 500) : [],
    stageRows: isOwner ? DB.listInOrder(REG_.TAB_STAGES, 1000) : [],
    overview: regOverview_('')
  };
}

/* ============================== owner actions ============================== */

function regAdminAction_(body) {
  if (body.sessionRole !== 'owner') throw new Error('Only the owner can do this.');
  if (body.action === 'adminProductSave') return regSaveProduct_(body.product || {});
  if (body.action === 'adminProductDelete') return regRetireProduct_(String(body.slug || ''));
  if (body.action === 'adminStageTemplateSave') return regSaveStages_(body.appliesTo, body.stages);
  if (body.action === 'adminPlanSave') return regSavePlan_(body.plan || {});
  if (body.action === 'adminMessageSave') return regSaveMessage_(body.message || {});
  throw new Error('Unknown action.');
}

function regCleanUrl_(value, label) {
  var url = cleanText_(value, 500);
  if (url && !/^https:\/\/[A-Za-z0-9.\-]+(:\d{1,5})?(\/\S*)?$/.test(url)) throw new Error(label + ' must be a secure https:// link.');
  return url;
}

function regSaveProduct_(input) {
  var slug = slugify_(cleanText_(input.slug, 60)), name = cleanText_(input.name, 140);
  if (!slug) throw new Error('A product needs a short slug (letters, numbers and hyphens).');
  if (!name) throw new Error('A product needs a name.');
  var type = String(input.type || 'software_product'), status = String(input.status || 'live'), connector = String(input.connector || 'none');
  if (REG_.TYPES.indexOf(type) === -1) throw new Error('Type must be one of: ' + REG_.TYPES.join(', ') + '.');
  if (REG_.STATUSES.indexOf(status) === -1) throw new Error('Status must be one of: ' + REG_.STATUSES.join(', ') + '.');
  if (REG_.CONNECTORS.indexOf(connector) === -1) throw new Error('Connector must be one of: ' + REG_.CONNECTORS.join(', ') + '.');
  var caps = (Array.isArray(input.capabilities) ? input.capabilities : regList_(input.capabilities)).map(String);
  caps.forEach(function (c) { if (REG_.CAPS.indexOf(c) === -1) throw new Error('Unknown capability "' + c + '".'); });
  var base = regCleanUrl_(input.connectorBaseUrl, 'The connector address');
  if (base) base = setupCleanUrl_(base);
  if (connector !== 'none' && connector !== 'bijaklearn' && !base) throw new Error('This connector needs its https:// address.');
  var rec = {
    Slug: slug, Product_Name: name, Type: type, Status: status,
    Public_Page: regCleanUrl_(input.publicPage, 'The public page'), App_Link: regCleanUrl_(input.appLink, 'The app link'), Preview_Link: regCleanUrl_(input.previewLink, 'The preview link'),
    Owner_Notes: cleanText_(input.ownerNotes, 1000), Connector: connector, Connector_Base_URL: base, Capabilities: caps.join('|'),
    Sort_Order: String(Math.max(0, Math.floor(Number(input.sortOrder) || 0))), Updated_At: new Date()
  };
  DB.ensure(REG_.TAB_REGISTRY, REG_.REGISTRY_HEADERS);
  if (!DB.update(REG_.TAB_REGISTRY, 'Slug', slug, rec)) DB.insert(REG_.TAB_REGISTRY, REG_.REGISTRY_HEADERS, rec);
  clearCache();
  return { ok: true, product: regProduct_(slug), message: 'Saved ' + name + '.' };
}

/** "Delete" retires the product. Rows that reference the slug keep working and history is never lost. */
function regRetireProduct_(slug) {
  var p = regProduct_(slug);
  if (!p.fromRegistry) throw new Error('That product has no registry row to retire.');
  DB.update(REG_.TAB_REGISTRY, 'Slug', p.slug, { Status: 'retired', Updated_At: new Date() });
  return { ok: true, message: p.name + ' is now retired. Existing quotations and projects are unchanged.' };
}

/** Replace the stage rows for one type or one product slug. stages: [{name, requiresCompany, readyGate}] */
function regSaveStages_(appliesTo, stages) {
  var key = String(appliesTo || '').trim().toLowerCase();
  if (REG_.TYPES.indexOf(key) === -1 && !regProducts_().some(function (p) { return p.slug === key; })) throw new Error('Choose a product type or a product.');
  var list = (Array.isArray(stages) ? stages : []).map(function (s) { return { name: cleanText_(s && s.name, 60), requiresCompany: !!(s && s.requiresCompany), readyGate: !!(s && s.readyGate) }; }).filter(function (s) { return s.name; });
  if (list.length < 2) throw new Error('A stage list needs at least two stages.');
  var seen = {};
  list.forEach(function (s) { if (seen[s.name.toLowerCase()]) throw new Error('Stage "' + s.name + '" appears twice.'); seen[s.name.toLowerCase()] = true; });
  // Old rows for this key are blanked (regStages_ ignores a row with no Stage); then the new set is appended.
  DB.updateWhere(REG_.TAB_STAGES, { Applies_To: key }, { Stage: '', Order: '', Requires_Company: '', Ready_Gate: '' });
  list.forEach(function (s, i) { DB.insert(REG_.TAB_STAGES, REG_.STAGE_HEADERS, { Applies_To: key, Order: i + 1, Stage: s.name, Requires_Company: s.requiresCompany ? 'TRUE' : '', Ready_Gate: s.readyGate ? 'TRUE' : '' }); });
  return { ok: true, message: 'Saved ' + list.length + ' stages for ' + key + '.' };
}

function regSavePlan_(input) {
  var slug = slugify_(cleanText_(input.productSlug, 60)), id = slugify_(cleanText_(input.id, 40)), name = cleanText_(input.name, 100);
  if (!slug || !id || !name) throw new Error('A plan needs a product, an id and a name.');
  var price = cleanText_(input.price, 20);
  if (price && !/^\d+(\.\d{1,2})?$/.test(price)) throw new Error('The price must be a number such as 99 or 99.50, or blank.');
  // Billing columns are only written when the caller sends them, so an older call never blanks a price.
  var extra = {}, money = { monthlyPrice: 'Monthly_Price', annualPrice: 'Annual_Price', setupFee: 'Setup_Fee', branchMonthly: 'Extra_Branch_Monthly', packPrice: 'Seat_Pack_Price' };
  Object.keys(money).forEach(function (k) {
    if (!Object.prototype.hasOwnProperty.call(input, k)) return;
    var v = cleanText_(input[k], 20);
    if (v && !/^\d+(\.\d{1,2})?$/.test(v)) throw new Error('Prices are numbers such as 99 or 99.50, or blank (' + k + ').');
    extra[money[k]] = v;
  });
  if (Object.prototype.hasOwnProperty.call(input, 'packSize')) { var ps = cleanText_(input.packSize, 6); if (ps && !/^[1-9]\d{0,3}$/.test(ps)) throw new Error('The seat pack size is a whole number such as 5.'); extra.Seat_Pack_Size = ps; }
  if (Object.prototype.hasOwnProperty.call(input, 'branchesIncluded')) { var bi = cleanText_(input.branchesIncluded, 6); if (bi && !/^\d{1,4}$/.test(bi)) throw new Error('Branches included is a whole number.'); extra.Branches_Included = bi; }
  if (Object.prototype.hasOwnProperty.call(input, 'tier')) extra.Tier = cleanText_(input.tier, 30);
  if (Object.prototype.hasOwnProperty.call(input, 'billingType')) { var bt = cleanText_(input.billingType, 20).toLowerCase(); if (bt && REG_.BILLING_TYPES.indexOf(bt) === -1) throw new Error('Billing type is subscription or one-off.'); extra.Billing_Type = bt; }
  var rec = { Product_Slug: slug, Plan_ID: id, Plan_Name: name, Price: price, Billing: cleanText_(input.billing, 30), Seats: cleanText_(input.seats, 10),
    Entitlements: (Array.isArray(input.entitlements) ? input.entitlements : regList_(input.entitlements)).map(function (e) { return cleanText_(e, 40); }).filter(Boolean).join('|'),
    Active: input.active === false || String(input.active).toUpperCase() === 'FALSE' ? 'FALSE' : 'TRUE', Sort_Order: String(Math.max(0, Math.floor(Number(input.sortOrder) || 0))) };
  Object.keys(extra).forEach(function (k) { rec[k] = extra[k]; });
  if (!DB.updateWhere(REG_.TAB_PLANS, { Product_Slug: slug, Plan_ID: id }, rec)) DB.insert(REG_.TAB_PLANS, REG_.PLAN_HEADERS, rec);
  return { ok: true, message: 'Saved plan ' + name + '.' };
}

function regSaveMessage_(input) {
  var slug = slugify_(cleanText_(input.productSlug, 60)), kind = String(input.kind || '').toLowerCase(), text = String(input.text == null ? '' : input.text).trim().slice(0, 1500);
  var kinds = ['followup', 'reminder'].concat(typeof BILL_ !== 'undefined' ? BILL_.MESSAGE_KINDS : []);
  if (kinds.indexOf(kind) === -1) throw new Error('Kind must be ' + kinds.join(', ') + '.');
  var rec = { Product_Slug: slug, Kind: kind, Text: text };
  if (!DB.updateWhere(REG_.TAB_MESSAGES, { Product_Slug: slug, Kind: kind }, rec)) DB.insert(REG_.TAB_MESSAGES, REG_.MESSAGE_HEADERS, rec);
  return { ok: true, message: 'Saved the ' + kind + ' wording.' };
}

/* ============================== menu: one signing secret per product ============================== */

/** Menu: ProEase CMS > Product connector: set signing secret. Saved in Script Properties under LABS_SIGNING_SECRET__<SLUG>. */
function configureProductSecret() {
  var ui = SpreadsheetApp.getUi();
  var ask = ui.prompt('Product connector secret', 'Which product? Type its slug exactly as in Product_Registry (for example sample-custom-build).', ui.ButtonSet.OK_CANCEL);
  if (ask.getSelectedButton() !== ui.Button.OK) return;
  var slug = slugify_(ask.getResponseText() || '');
  var product = regProducts_().filter(function (p) { return p.slug === slug; })[0];
  if (!product) { ui.alert('That slug is not in Product_Registry.'); return; }
  if (regConnector_(product.connector).mode !== 'signed-direct') { ui.alert(product.name + ' uses the "' + product.connector + '" connector, which has no per-product signing secret.'); return; }
  var res = ui.prompt('Signing secret for ' + product.name, 'Paste the shared secret (at least ' + SETUP_.MIN_SECRET_LENGTH + ' characters) or leave empty to generate one. It must equal LABS_SIGNING_SECRET on that product\'s server.', ui.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() !== ui.Button.OK) return;
  var value = String(res.getResponseText() || '').trim(), generated = false;
  if (!value) { value = setupRandomSecret_(); generated = true; }
  if (value.length < SETUP_.MIN_SECRET_LENGTH) { ui.alert('That secret is too short. Use at least ' + SETUP_.MIN_SECRET_LENGTH + ' characters.'); return; }
  PropertiesService.getScriptProperties().setProperty(regSecretProp_(slug), value);
  if (generated) ui.alert('New signing secret saved', 'Copy it into the product\'s server now. It will not be shown again:\n\n' + value, ui.ButtonSet.OK);
  else ui.alert('Signing secret saved for ' + product.name + '.');
}

/** Menu: shows, for every product with a signed connector, whether a secret exists and its fingerprint. Never the secret. */
function checkProductSecrets() {
  var lines = [];
  regProducts_().forEach(function (p) {
    if (regConnector_(p.connector).mode !== 'signed-direct') return;
    var s = regSecret_(p);
    lines.push(p.name + ' (' + p.slug + '): ' + (s ? 'secret saved, ' + s.length + ' characters, fingerprint ' + setupFingerprint_(s) : 'NO secret yet'));
  });
  var msg = lines.length ? lines.join('\n') : 'No product uses a signed connector yet.';
  try { SpreadsheetApp.getUi().alert(msg); } catch (ignore) { Logger.log(msg); }
}

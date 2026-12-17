/**
 * ProEase Labs - billing: plans, subscriptions, payment schedules, automatic invoices, reminders, suspend, upgrades.
 * ------------------------------------------------------------------------------------------------------------------
 * Works per product through the registry (Product_Slug, Project_ID, the Plans tab and the connector capabilities);
 * nothing here knows about a particular product. Prices come only from the Plans tab and are blank until the owner
 * fills them; a blank price stops the action with a plain message, it is never guessed.
 *
 * Money and payment reuse the existing flow. Every invoice made here is a row in Quotations that is already accepted
 * (Doc_Kind = 'Invoice', Billing_Ref = the subscription or milestone it belongs to, Billing_Period = the period it
 * covers), so the private payment link, the DuitNow QR, ToyyibPay, the PDF, the receipt and markPaid_ work unchanged.
 * markPaid_ calls billingOnPaid_ (below) once a billing invoice is paid.
 *
 * Nothing is card or bank data. The owner approves every suspend and every reactivation; this script never calls a
 * product. The browser does, with a token minted by billingPushToken_ (same token format as Setup.gs).
 *
 * Tabs (created and extended only by "Set up / repair tabs"; existing rows and columns are never edited):
 *   Subscriptions, Payment_Schedules, Billing_Timeline, Billing_Reminders; Plans gains price columns; Quotations gains
 *   Doc_Kind, Billing_Ref, Billing_Period, Billing_Meta_JSON, Revision, Root_Quote_ID, Superseded_By, Negotiation_JSON.
 */

var BILL_TODAY_OVERRIDE_ = ''; // tests only: pretend today is this yyyy-mm-dd

var BILL_ = {
  TAB_SUBS: 'Subscriptions',
  TAB_SCHEDULE: 'Payment_Schedules',
  TAB_TIMELINE: 'Billing_Timeline',
  TAB_REMINDERS: 'Billing_Reminders',
  STATUSES: ['Trial', 'Active', 'Past due', 'Suspended', 'Cancelled'],
  CYCLES: ['monthly', 'annual'],
  GRACE_DEFAULT: 7,
  LEAD_DAYS_DEFAULT: 7,
  REMINDER_OFFSETS: [-7, 0, 3, 7, 14],
  SUB_HEADERS: ['Subscription_ID', 'Customer_ID', 'Customer_Name', 'Customer_Email', 'Customer_Phone', 'Project_ID', 'Product_Slug', 'Plan_ID', 'Quote_ID',
    'Seats_Included', 'Extra_Seats', 'Extra_Branches', 'Cycle', 'Lines_JSON', 'Discount_Type', 'Discount_Value', 'Discount_Until', 'Start_Date', 'Next_Invoice_Date',
    'Period_No', 'Status', 'Grace_Days', 'Tax_Rate', 'Setup_Fee', 'Setup_Billed', 'Pending_Plan_ID', 'Pending_Change_Date', 'Suspend_Flag', 'Suspend_Approved_By',
    'Suspend_Approved_At', 'Suspend_Dismissed_For', 'Push_Pending', 'Cancelled_At', 'Export_Offered_At', 'Currency', 'Notes', 'Created_At', 'Created_By', 'Updated_At'],
  SCHEDULE_HEADERS: ['Milestone_ID', 'Project_ID', 'Product_Slug', 'Quote_ID', 'Seq', 'Label', 'Amount_Kind', 'Value', 'Amount', 'Trigger', 'Trigger_Value', 'Due_Days',
    'Status', 'Invoice_Quote_ID', 'Invoiced_At', 'Paid_At', 'Created_At'],
  TIMELINE_HEADERS: ['At', 'Ref_Type', 'Ref_ID', 'Product_Slug', 'Project_ID', 'Who', 'What'],
  REMINDER_HEADERS: ['Key', 'Quote_ID', 'Offset', 'Channel', 'At', 'By'],
  // Added to Quotations (additive). Revision columns are used by Revisions.gs.
  QUOTE_COLUMNS: ['Doc_Kind', 'Billing_Ref', 'Billing_Period', 'Billing_Meta_JSON', 'Revision', 'Root_Quote_ID', 'Superseded_By', 'Negotiation_JSON'],
  TRIGGERS: ['acceptance', 'stage', 'date'],
  MESSAGE_KINDS: ['billing_invoice', 'billing_before', 'billing_due', 'billing_overdue'],
  ADMIN_ACTIONS: ['adminSubPrefill', 'adminSubStart', 'adminSubUpdate', 'adminSubUpgrade', 'adminSubDowngrade', 'adminSubSeats', 'adminSubBranches', 'adminSubCancel',
    'adminSubExportOffered', 'adminSubSuspendApprove', 'adminSubSuspendDismiss', 'adminBillingPushToken', 'adminBillingPushDone', 'adminScheduleSave',
    'adminBillingRun', 'adminBillingWhatsAppDone', 'adminBillingReport']
};

var BILL_DEFAULT_MESSAGES_ = {
  billing_invoice: 'Hi {first_name}, your invoice {invoice_no} from {brand} for {total} ({what}) is ready. It is due on {due_date}. You can pay here: {link}\n\nThank you!',
  billing_before: 'Hi {first_name}, a friendly reminder from {brand}: invoice {invoice_no} for {total} is due on {due_date}. You can pay here: {link}\n\nThank you!',
  billing_due: 'Hi {first_name}, invoice {invoice_no} for {total} from {brand} is due today. You can pay here: {link}\n\nThank you!',
  billing_overdue: 'Hi {first_name}, invoice {invoice_no} for {total} from {brand} was due on {due_date} and is now {days_overdue} days overdue. Please pay here: {link}, or tell us if you need help.\n\nThank you!'
};

/* ============================== small helpers ============================== */

function billToday_() { return BILL_TODAY_OVERRIDE_ || ymdKL_(new Date()); }
function billJson_(text, fallback) { try { var v = JSON.parse(String(text || '')); return v == null ? fallback : v; } catch (e) { return fallback; } }
function billYmd_(v) { return normYmd_(v); }
function billDaysBetween_(fromYmd, toYmd) { return Math.round((new Date(toYmd + 'T12:00:00+08:00') - new Date(fromYmd + 'T12:00:00+08:00')) / 86400000); }
function billStep_(cycle) { return cycle === 'annual' ? 12 : 1; }
function billAddMonths_(ymd, n) { return setupAddMonths_(ymd, n); }
function billOwner_(body) { if (!body || body.sessionRole !== 'owner') throw new Error('Only the owner can do this.'); }
function billWho_(body) { return body && body.sessionRole === 'owner' ? 'Owner' : String((body && body.sessionEmail) || 'System'); }
function billNum_(v) { var n = Number(String(v == null ? '' : v).replace(/,/g, '')); return isFinite(n) ? n : 0; }
function billMoneyText_(n, cur) { var c = String(cur || 'MYR').toUpperCase(); return (c === 'MYR' ? 'RM ' : c + ' ') + Number(n || 0).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
function billId_(prefix) { return prefix + '-' + Utilities.formatDate(new Date(), 'Asia/Kuala_Lumpur', 'yyMMdd') + '-' + Math.random().toString(36).slice(2, 7).toUpperCase(); }
function billDateCell_(ymd) { return ymd ? "'" + ymd : ''; }
function billSetting_(key, fallback) { var v = (payCompany_() || {})[key]; return v == null || String(v).trim() === '' ? fallback : v; }
function billLeadDays_() { var n = Math.floor(Number(billSetting_('billing_invoice_lead_days', BILL_.LEAD_DAYS_DEFAULT))); return isFinite(n) && n >= 0 && n <= 60 ? n : BILL_.LEAD_DAYS_DEFAULT; }
function billTaxDefault_() { var n = Number(billSetting_('billing_tax_rate', 0)); return isFinite(n) && n >= 0 && n <= 100 ? n : 0; }

/** One line in the timeline (append only). Never throws. refType: Subscription | Milestone | Quote | Billing. */
function billLog_(refType, refId, what, who, ctx) {
  try {
    var c = ctx || {};
    DB.insert(BILL_.TAB_TIMELINE, BILL_.TIMELINE_HEADERS, { At: new Date().toISOString(), Ref_Type: refType, Ref_ID: refId, Product_Slug: c.product || '', Project_ID: c.project || '', Who: who || 'System', What: String(what).slice(0, 400) });
  } catch (ignore) {}
}

function billSetupTabs_() {
  DB.ensure(BILL_.TAB_SUBS, BILL_.SUB_HEADERS);
  DB.ensure(BILL_.TAB_SCHEDULE, BILL_.SCHEDULE_HEADERS);
  DB.ensure(BILL_.TAB_TIMELINE, BILL_.TIMELINE_HEADERS);
  DB.ensure(BILL_.TAB_REMINDERS, BILL_.REMINDER_HEADERS);
  return 'Billing tabs ready.';
}

function billSubs_() { return DB.listInOrder(BILL_.TAB_SUBS, 5000); }
function billSub_(id) { var s = DB.find(BILL_.TAB_SUBS, 'Subscription_ID', String(id || '')); if (!s) throw new Error('Subscription not found.'); return s; }
function billSubSave_(id, fields) { fields.Updated_At = new Date(); DB.update(BILL_.TAB_SUBS, 'Subscription_ID', id, fields); return DB.find(BILL_.TAB_SUBS, 'Subscription_ID', id); }
function billSubCtx_(s) { return { product: s.Product_Slug, project: s.Project_ID }; }
function billSubLog_(s, what, who) { billLog_('Subscription', s.Subscription_ID, what, who, billSubCtx_(s)); }
function billIsLive_(s) { return ['Trial', 'Active', 'Past due'].indexOf(s.Status) !== -1; }

/* ============================== plans and prices ============================== */

function billPlan_(slug, planId) {
  var plan = regPlans_(slug).filter(function (p) { return p.id === slugify_(String(planId || '')) || p.id === String(planId || ''); })[0];
  if (!plan) throw new Error('That plan is not in the Plans tab for this product.');
  return plan;
}

/** Recurring price lines for one plan, cycle and number of extra branches. Blank prices stop here, they are never invented. */
function billLinesFor_(plan, cycle, extraBranches) {
  var annual = cycle === 'annual', price = annual ? plan.annualPrice : plan.monthlyPrice;
  if (price === '' || !isFinite(Number(price))) throw new Error('Set the ' + (annual ? 'annual' : 'monthly') + ' price for ' + plan.name + ' in the Plans tab first.');
  var lines = [{ description: plan.name + ' plan (' + (annual ? 'annual' : 'monthly') + ')', quantity: 1, unitPrice: cents_(Number(price)), amount: cents_(Number(price)) }];
  var n = Math.max(0, Math.floor(Number(extraBranches) || 0));
  if (n) {
    if (plan.branchMonthly === '' || !isFinite(Number(plan.branchMonthly))) throw new Error('Set the extra branch monthly price for ' + plan.name + ' in the Plans tab first.');
    var unit = cents_(Number(plan.branchMonthly) * (annual ? 12 : 1));
    lines.push({ description: 'Extra branch (' + (annual ? 'annual' : 'monthly') + ')', quantity: n, unitPrice: unit, amount: cents_(unit * n), kind: 'branch' });
  }
  return lines;
}

/**
 * Totals for one invoice. lines: price lines; discount: {type, value} applied when `discountOn`; taxRate in percent.
 * Total = lines - discount + tax. The tax line is added to the lines so the document shows it.
 */
function billTotals_(lines, discountType, discountValue, discountOn, taxRate, taxLabel) {
  var subtotal = cents_(lines.reduce(function (s, l) { return s + billNum_(l.amount); }, 0));
  var disc = 0;
  if (discountOn && billNum_(discountValue) > 0) disc = discountType === 'percent' ? cents_(subtotal * Math.min(100, billNum_(discountValue)) / 100) : Math.min(subtotal, cents_(billNum_(discountValue)));
  var net = cents_(subtotal - disc), rate = billNum_(taxRate), tax = rate > 0 ? cents_(net * rate / 100) : 0;
  var out = lines.slice();
  if (tax > 0) out.push({ description: (taxLabel || 'Tax') + ' (' + rate + '%)', quantity: 1, unitPrice: tax, amount: tax, kind: 'tax' });
  return { lines: out, subtotal: subtotal, discount: disc, net: net, tax: tax, total: cents_(net + tax) };
}

function billDiscountOn_(sub, ymd) {
  if (!(billNum_(sub.Discount_Value) > 0)) return false;
  var until = billYmd_(sub.Discount_Until);
  return !until || ymd <= until;
}

/** Recurring amount per cycle after the discount, before tax (what upgrades are prorated on). */
function billCycleNet_(sub, ymd) {
  var lines = billJson_(sub.Lines_JSON, []);
  return billTotals_(lines, sub.Discount_Type, sub.Discount_Value, billDiscountOn_(sub, ymd), 0).net;
}

/** Plan -> what ProEase+-style products take: tier, seat limit, extra seats, branch limit, plan, modules. Blanks are left out. */
function billEntitlementsBody_(sub, plan) {
  var body = {};
  if (plan.tier) body.tier = plan.tier;
  var seats = Math.floor(billNum_(sub.Seats_Included));
  if (seats > 0) body.seatLimit = seats;
  body.extraSeats = Math.max(0, Math.floor(billNum_(sub.Extra_Seats)));
  var inc = plan.branchesIncluded === '' ? null : Math.floor(billNum_(plan.branchesIncluded));
  if (inc !== null) body.branchLimit = inc + Math.max(0, Math.floor(billNum_(sub.Extra_Branches)));
  var mods = (plan.entitlements || []).map(function (m) { return String(m).toLowerCase(); }).filter(function (m) { return m === 'erp' || m === 'hrm'; });
  if (mods.length) { body.modules = mods; body.plan = mods.length === 2 ? 'both' : mods[0]; }
  return body;
}

/* ============================== subscriptions: start ============================== */

function billProjectRow_(projectId) {
  var p = DB.find(CONFIG.TAB_PROJECTS, 'Project_ID', cleanText_(projectId, 100));
  if (!p) throw new Error('Project not found. Sync and try again.');
  return p;
}

/** The quotation a subscription for this project starts from: the project's own, and it must be Paid. */
function billQuoteForProject_(project, quoteId) {
  var id = cleanText_(quoteId, 60) || project.Quote_ID;
  var q = id ? findQuote_(id) : null;
  if (!q) throw new Error('This project has no quotation. Start a subscription from a paid project.');
  if (String(q.Payment_Status) !== 'Paid') throw new Error('Quotation ' + q.Quote_ID + ' is not paid yet. Start a subscription from a paid project.');
  return q;
}

/** Everything the "Start subscription" form needs, prefilled from the paid quotation. Nothing is saved. */
function billPrefill_(body) {
  billOwner_(body);
  var project = billProjectRow_(body.projectId), quote = billQuoteForProject_(project, body.quoteId);
  var slug = slugify_(project.Product_Slug || quote.Product_Slug || ''), product = regProduct_(slug);
  var plans = regPlans_(product.slug).filter(function (p) { return p.active && (p.billingType === 'subscription' || p.billingType === ''); });
  var lineText = billJson_(quote.Line_Items_JSON, []).map(function (l) { return String(l.description || '').toLowerCase(); }).join(' | ');
  var guess = plans.filter(function (p) { return p.name && lineText.indexOf(p.name.toLowerCase()) !== -1; })[0] || null;
  var existing = billSubs_().filter(function (s) { return s.Project_ID === project.Project_ID && s.Status !== 'Cancelled'; })[0] || null;
  return { ok: true, productSlug: product.slug, productName: product.name, plans: plans, existing: existing ? existing.Subscription_ID : '',
    prefill: { projectId: project.Project_ID, quoteId: quote.Quote_ID, customerName: quote.Customer_Name || '', customerEmail: quote.Customer_Email || '', customerPhone: quote.Customer_Phone || '',
      customerId: quote.Customer_ID || project.Customer_ID || '', currency: quote.Currency || 'MYR', planId: guess ? guess.id : '', cycle: 'monthly', graceDays: BILL_.GRACE_DEFAULT,
      taxRate: billTaxDefault_(), discountType: String(quote.Discount_Type || '') === 'percent' ? 'percent' : 'fixed', discountValue: billNum_(quote.Discount_Amount) > 0 ? billNum_(quote.Discount_Value) : 0,
      discountUntil: '', startDate: billToday_(), trial: false } };
}

function billStart_(body) {
  billOwner_(body);
  var project = billProjectRow_(body.projectId), quote = billQuoteForProject_(project, body.quoteId);
  var slug = slugify_(project.Product_Slug || quote.Product_Slug || ''), product = regProduct_(slug);
  var plan = billPlan_(product.slug, body.planId);
  if (plan.billingType && plan.billingType !== 'subscription') throw new Error(plan.name + ' is a one-off plan, not a subscription. Use a payment schedule instead.');
  var cycle = body.cycle === 'annual' ? 'annual' : 'monthly';
  var lock = LockService.getScriptLock(); lock.waitLock(15000);
  var id = billId_('SUB'), sub;
  try {
    if (billSubs_().some(function (s) { return s.Project_ID === project.Project_ID && s.Status !== 'Cancelled'; })) throw new Error('This project already has a subscription.');
    var lines = billLinesFor_(plan, cycle, body.extraBranches);
    var start = billYmd_(body.startDate) || billToday_();
    var discountType = body.discountType === 'percent' ? 'percent' : 'fixed', discountValue = Math.max(0, billNum_(body.discountValue));
    if (discountType === 'percent' && discountValue > 100) throw new Error('A discount cannot be more than 100%.');
    var until = billYmd_(body.discountUntil);
    if (discountValue > 0 && !until) throw new Error('Give the discount an end date.');
    var tax = body.taxRate === '' || body.taxRate == null ? billTaxDefault_() : billNum_(body.taxRate);
    if (tax < 0 || tax > 100) throw new Error('The tax rate must be between 0 and 100.');
    var grace = body.graceDays === '' || body.graceDays == null ? BILL_.GRACE_DEFAULT : Math.floor(billNum_(body.graceDays));
    if (grace < 0 || grace > 90) throw new Error('Grace days must be between 0 and 90.');
    var setupFee = plan.setupFee === '' ? 0 : billNum_(plan.setupFee);
    var trial = body.trial === true || String(body.trial).toLowerCase() === 'true';
    DB.insert(BILL_.TAB_SUBS, BILL_.SUB_HEADERS, {
      Subscription_ID: id, Customer_ID: quote.Customer_ID || project.Customer_ID || '', Customer_Name: quote.Customer_Name || '', Customer_Email: quote.Customer_Email || '', Customer_Phone: quote.Customer_Phone || '',
      Project_ID: project.Project_ID, Product_Slug: product.slug, Plan_ID: plan.id, Quote_ID: quote.Quote_ID, Seats_Included: plan.seats || '', Extra_Seats: 0,
      Extra_Branches: Math.max(0, Math.floor(Number(body.extraBranches) || 0)), Cycle: cycle, Lines_JSON: JSON.stringify(lines), Discount_Type: discountType, Discount_Value: discountValue,
      Discount_Until: billDateCell_(until), Start_Date: billDateCell_(start), Next_Invoice_Date: billDateCell_(start), Period_No: 0, Status: trial ? 'Trial' : 'Active', Grace_Days: grace, Tax_Rate: tax,
      Setup_Fee: setupFee, Setup_Billed: 'FALSE', Currency: quote.Currency || 'MYR', Notes: cleanText_(body.notes, 500), Created_At: new Date(), Created_By: billWho_(body), Updated_At: new Date()
    });
    sub = billSub_(id);
  } finally { lock.releaseLock(); }
  billSubLog_(sub, 'Subscription started on ' + plan.name + ' (' + cycle + '), first invoice date ' + billYmd_(sub.Start_Date) + (sub.Status === 'Trial' ? ', trial until then' : ''), billWho_(body));
  return { ok: true, subscription: sub, message: 'Subscription ' + id + ' started. The first invoice is made automatically ' + billLeadDays_() + ' days before ' + billYmd_(sub.Start_Date) + ' (or now if that is sooner).' };
}

function billUpdate_(body) {
  billOwner_(body);
  var sub = billSub_(body.subscriptionId), f = {}, notes = [];
  if (sub.Status === 'Cancelled') throw new Error('This subscription is cancelled.');
  if (body.graceDays !== undefined) { var g = Math.floor(billNum_(body.graceDays)); if (g < 0 || g > 90) throw new Error('Grace days must be between 0 and 90.'); f.Grace_Days = g; notes.push('grace ' + g + ' days'); }
  if (body.taxRate !== undefined) { var t = billNum_(body.taxRate); if (t < 0 || t > 100) throw new Error('The tax rate must be between 0 and 100.'); f.Tax_Rate = t; notes.push('tax ' + t + '%'); }
  if (body.notes !== undefined) f.Notes = cleanText_(body.notes, 500);
  if (body.discountValue !== undefined || body.discountType !== undefined || body.discountUntil !== undefined) {
    var dt = body.discountType === 'percent' ? 'percent' : (body.discountType === 'fixed' ? 'fixed' : sub.Discount_Type || 'fixed'), dv = body.discountValue === undefined ? billNum_(sub.Discount_Value) : Math.max(0, billNum_(body.discountValue));
    var du = body.discountUntil === undefined ? billYmd_(sub.Discount_Until) : billYmd_(body.discountUntil);
    if (dt === 'percent' && dv > 100) throw new Error('A discount cannot be more than 100%.');
    if (dv > 0 && !du) throw new Error('Give the discount an end date.');
    f.Discount_Type = dt; f.Discount_Value = dv; f.Discount_Until = billDateCell_(du); notes.push('discount ' + dv + (dt === 'percent' ? '%' : '') + ' until ' + du);
  }
  var after = billSubSave_(sub.Subscription_ID, f);
  if (notes.length) billSubLog_(after, 'Changed: ' + notes.join(', '), billWho_(body));
  return { ok: true, subscription: after, message: 'Saved.' };
}

/* ============================== invoices (rows in Quotations) ============================== */

function billInvoices_() { return DB.list(CONFIG.TAB_QUOTES, 20000).filter(function (q) { return q.Doc_Kind === 'Invoice'; }); }
function billFindInvoice_(ref, period) {
  return billInvoices_().filter(function (q) { return q.Billing_Ref === ref && q.Billing_Period === period && q.Status !== 'Cancelled'; })[0] || null;
}
function billOpenInvoices_(ref) {
  return billInvoices_().filter(function (q) { return q.Billing_Ref === ref && String(q.Payment_Status) !== 'Paid' && q.Status !== 'Cancelled'; });
}

/**
 * Creates one invoice row that behaves like an accepted quotation. Idempotent: the same ref and period never makes a
 * second one (a cancelled invoice does not count, so a voided one can be re-issued).
 * spec: { ref, period, kind, lines[], discountType, discountValue, discountOn, taxRate, due, customer{...}, product, project, currency, meta, what }
 */
function billMakeInvoice_(spec) {
  var lock = LockService.getScriptLock(); lock.waitLock(15000);
  var id, existing;
  try {
    existing = billFindInvoice_(spec.ref, spec.period);
    if (existing) return { quote: existing, created: false };
    var t = billTotals_(spec.lines, spec.discountType, spec.discountValue, spec.discountOn, spec.taxRate);
    if (t.total <= 0) throw new Error('The invoice total is zero.');
    id = makeQuoteId_();
    var c = spec.customer || {}, now = new Date();
    var rec = { Quote_ID: id, Created_At: now, Customer_Name: c.name || '', Customer_Company: c.company || '', Customer_Email: c.email || '', Customer_Phone: c.phone || '', Customer_ID: c.id || '',
      Currency: spec.currency || 'MYR', Line_Items_JSON: JSON.stringify(t.lines), Subtotal: t.subtotal, Discount_Type: spec.discountType === 'percent' ? 'percent' : 'fixed', Discount_Value: billNum_(spec.discountValue),
      Discount_Amount: t.discount, Total: t.total, Validity_Days: 14, Valid_Until: billDateCell_(spec.due), Discount_Reason: t.discount > 0 ? 'Agreed discount' : '', Notes: spec.what || '', Status: 'Accepted',
      Accepted_At: now.toISOString(), Accepted_By: 'Billing (automatic)', Invoice_No: 'INV-' + id, Due_Date: billDateCell_(spec.due), Project_ID: spec.project || '', Product_Slug: spec.product || '',
      Doc_Kind: 'Invoice', Billing_Ref: spec.ref, Billing_Period: spec.period, Billing_Meta_JSON: JSON.stringify(spec.meta || {}) };
    DB.insert(CONFIG.TAB_QUOTES, quoteHeaders_(), rec);
  } finally { lock.releaseLock(); }
  var q = findQuote_(id);
  logPayment_(q, 'Invoice issued', { by: 'Billing' });
  return { quote: q, created: true };
}

/** Due date: the period's own date when it is still ahead, otherwise today plus the usual invoice days. */
function billDueFor_(periodYmd, today) { return periodYmd > today ? periodYmd : addDaysYmd_(today, invoiceDueDays_()); }

function billCustomerOf_(s) { return { id: s.Customer_ID, name: s.Customer_Name, email: s.Customer_Email, phone: s.Customer_Phone, company: '' }; }

function billInvoiceForSubscription_(sub, today) {
  var period = billYmd_(sub.Next_Invoice_Date), lines = billJson_(sub.Lines_JSON, []), first = String(sub.Setup_Billed).toUpperCase() !== 'TRUE' && billNum_(sub.Setup_Fee) > 0;
  if (first) lines = lines.concat([{ description: 'Setup fee', quantity: 1, unitPrice: cents_(billNum_(sub.Setup_Fee)), amount: cents_(billNum_(sub.Setup_Fee)), kind: 'setup' }]);
  var plan = null; try { plan = billPlan_(sub.Product_Slug, sub.Plan_ID); } catch (ignore) {}
  var end = billAddMonths_(period, billStep_(sub.Cycle));
  var r = billMakeInvoice_({ ref: sub.Subscription_ID, period: period, lines: lines, discountType: sub.Discount_Type, discountValue: sub.Discount_Value, discountOn: billDiscountOn_(sub, period), taxRate: sub.Tax_Rate,
    due: billDueFor_(period, today), customer: billCustomerOf_(sub), product: sub.Product_Slug, project: sub.Project_ID, currency: sub.Currency,
    meta: { kind: 'period', subscriptionId: sub.Subscription_ID, setup: first, from: period, to: end }, what: (plan ? plan.name : 'Subscription') + ' ' + sub.Cycle + ', ' + period + ' to ' + end });
  return r;
}

/* ============================== the daily run ============================== */

/**
 * Applies a pending downgrade whose date has been reached (the next period uses the new plan).
 * Returns the (possibly updated) subscription.
 */
function billApplyPendingPlan_(sub, periodYmd) {
  if (!sub.Pending_Plan_ID || !billYmd_(sub.Pending_Change_Date) || billYmd_(sub.Pending_Change_Date) > periodYmd) return sub;
  var plan = billPlan_(sub.Product_Slug, sub.Pending_Plan_ID);
  var lines = billLinesFor_(plan, sub.Cycle, sub.Extra_Branches);
  var push = billPushList_(sub); if (billCanPush_(sub, 'set_entitlements') && push.indexOf('entitlements') === -1) push.push('entitlements');
  var out = billSubSave_(sub.Subscription_ID, { Plan_ID: plan.id, Seats_Included: plan.seats || '', Lines_JSON: JSON.stringify(lines), Pending_Plan_ID: '', Pending_Change_Date: '', Push_Pending: push.join('|') });
  billSubLog_(out, 'Downgrade to ' + plan.name + ' applied for the period starting ' + periodYmd + (billCanPush_(sub, 'set_entitlements') ? '. Push the new plan to the customer.' : '. This product has no entitlements connector, nothing to push.'), 'System');
  return out;
}
function billPushList_(sub) { return String(sub.Push_Pending || '').split('|').filter(Boolean); }
function billCanPush_(sub, cap) { return regCan_(regProduct_(sub.Product_Slug), cap); }

/** The whole daily job. Idempotent: running it twice on one day changes nothing the second time. */
function billingRun_(today) {
  billSetupTabs_();
  var out = { today: today, invoices: [], pastDue: [], suspendFlags: [], milestones: [], emails: 0, errors: [] };
  billSubs_().forEach(function (s) {
    try { billRunSubscription_(s, today, out); } catch (e) { out.errors.push(s.Subscription_ID + ': ' + e.message); billSubLog_(s, 'Could not invoice: ' + e.message, 'System'); }
  });
  try { billIssueMilestones_(today, '', out); } catch (e2) { out.errors.push('milestones: ' + e2.message); }
  billMarkOverdue_(today, out);
  billSendReminders_(today, out);
  if (out.invoices.length || out.pastDue.length || out.suspendFlags.length || out.milestones.length || out.errors.length) {
    payNotifyOwner_('Billing run ' + today, 'Invoices made: ' + out.invoices.length + '\nMilestone invoices: ' + out.milestones.length + '\nNow past due: ' + out.pastDue.length + '\nSuspend? waiting for you: ' + out.suspendFlags.length + (out.errors.length ? '\nProblems:\n' + out.errors.join('\n') : '') + '\n\nOpen the admin console, Billing tab.');
  }
  return out;
}

function billRunSubscription_(s, today, out) {
  if (!billIsLive_(s)) return;
  var period = billYmd_(s.Next_Invoice_Date);
  if (!period || today < addDaysYmd_(period, -billLeadDays_())) return;
  s = billApplyPendingPlan_(s, period);
  var r = billInvoiceForSubscription_(s, today);
  if (!r.created) return;
  if (String(s.Setup_Billed).toUpperCase() !== 'TRUE' && billNum_(s.Setup_Fee) > 0) billSubSave_(s.Subscription_ID, { Setup_Billed: 'TRUE' });
  billSubLog_(s, 'Invoice ' + r.quote.Invoice_No + ' made for ' + period + ' (' + billMoneyText_(billNum_(r.quote.Total), s.Currency) + '), due ' + billYmd_(r.quote.Due_Date), 'System');
  out.invoices.push(r.quote.Quote_ID);
  billEmailInvoice_(r.quote, out, today);
}

function billMarkOverdue_(today, out) {
  billSubs_().forEach(function (s) {
    if (!billIsLive_(s)) return;
    var open = billOpenInvoices_(s.Subscription_ID).filter(function (q) { return billYmd_(q.Due_Date) && billYmd_(q.Due_Date) < today; });
    if (!open.length) return;
    var oldest = open.map(function (q) { return billYmd_(q.Due_Date); }).sort()[0], f = {};
    if (s.Status !== 'Past due') { f.Status = 'Past due'; }
    var grace = s.Grace_Days === '' ? BILL_.GRACE_DEFAULT : Math.floor(billNum_(s.Grace_Days));
    var flagged = String(s.Suspend_Flag).toUpperCase() === 'TRUE';
    // A dismissed "Suspend?" comes back only for a different overdue invoice (a later due date), never for the same one.
    if (!flagged && today > addDaysYmd_(oldest, grace) && billYmd_(s.Suspend_Dismissed_For) !== oldest) f.Suspend_Flag = 'TRUE';
    if (!Object.keys(f).length) return;
    var after = billSubSave_(s.Subscription_ID, f);
    if (f.Status) { billSubLog_(after, 'Past due: invoice due ' + oldest + ' is unpaid', 'System'); out.pastDue.push(s.Subscription_ID); }
    if (f.Suspend_Flag) { billSubLog_(after, 'Suspend? The grace period (' + grace + ' days) has passed. Waiting for the owner; nothing is suspended without approval.', 'System'); out.suspendFlags.push(s.Subscription_ID); }
  });
}

/* ============================== reminders and messages ============================== */

function billMessageText_(quote, kind, daysOverdue) {
  var raw = regMessage_(quote.Product_Slug, kind, BILL_DEFAULT_MESSAGES_[kind]) || BILL_DEFAULT_MESSAGES_[kind];
  var s = paySettings_(), link = quoteLiveLink_(quote), meta = billJson_(quote.Billing_Meta_JSON, {});
  var first = String(quote.Customer_Name || '').trim().split(/\s+/)[0] || 'there';
  var values = { first_name: first, brand: s.brand || 'ProEase Labs', invoice_no: quote.Invoice_No || ('INV-' + quote.Quote_ID), total: payMoney_(quote, amountNumber_(quote.Total)), due_date: formatDate_(new Date(billYmd_(quote.Due_Date) + 'T12:00:00+08:00')),
    link: link, what: String(quote.Notes || 'subscription'), days_overdue: String(Math.max(0, daysOverdue || 0)) };
  var text = raw.replace(/\{(first_name|brand|invoice_no|total|due_date|link|what|days_overdue)\}/g, function (_, k) { return values[k]; });
  if (!link) text = text.replace(/[^.!?\n]*:\s*(?=\n|$)/g, '').replace(/\n{3,}/g, '\n\n');
  return text.trim();
}

function billReminderKind_(offset) { return offset < 0 ? 'billing_before' : (offset === 0 ? 'billing_due' : 'billing_overdue'); }

function billSentKeys_() { var o = {}; DB.list(BILL_.TAB_REMINDERS, 50000).forEach(function (r) { o[r.Key] = true; }); return o; }
function billMarkSent_(quoteId, offset, channel, by) {
  DB.insert(BILL_.TAB_REMINDERS, BILL_.REMINDER_HEADERS, { Key: quoteId + '|' + offset + '|' + channel, Quote_ID: quoteId, Offset: offset, Channel: channel, At: new Date().toISOString(), By: by || 'System' });
}

/** The one reminder step each open invoice is at today: the latest offset whose day has come. null before the first. */
function billReminderStep_(dueYmd, today) {
  var days = billDaysBetween_(dueYmd, today), step = null;
  BILL_.REMINDER_OFFSETS.forEach(function (o) { if (days >= o) step = o; });
  return step;
}

function billEmailOk_(addr) { return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(addr || '')); }

function billSendMail_(quote, subject, text, attachPdf) {
  var opts = { to: quote.Customer_Email, subject: subject, body: text };
  if (attachPdf) { try { opts.attachments = [quotePdf_(quote, 'invoice', { payment: true })]; } catch (ignore) {} }
  MailApp.sendEmail(opts);
}

/** The invoice-issued email counts as the "7 days before" reminder, so the reminder step does not repeat it. */
function billEmailInvoice_(quote, out, today) {
  var due = billYmd_(quote.Due_Date), step = billReminderStep_(due, today);
  if (!billEmailOk_(quote.Customer_Email)) { billLog_('Quote', quote.Quote_ID, 'No email address: use the Send today list.', 'System', { product: quote.Product_Slug, project: quote.Project_ID }); return; }
  try {
    billSendMail_(quote, 'Invoice ' + quote.Invoice_No + ' from ' + paySettings_().brand, billMessageText_(quote, 'billing_invoice', 0), true);
    billMarkSent_(quote.Quote_ID, step === null ? -7 : step, 'email', 'System');
    billLog_('Quote', quote.Quote_ID, 'Invoice emailed to ' + quote.Customer_Email, 'System', { product: quote.Product_Slug, project: quote.Project_ID });
    if (out) out.emails++;
  } catch (e) { billLog_('Quote', quote.Quote_ID, 'Invoice email failed: ' + e.message, 'System', { product: quote.Product_Slug, project: quote.Project_ID }); }
}

function billSendReminders_(today, out) {
  var sent = billSentKeys_();
  billInvoices_().forEach(function (q) {
    if (String(q.Payment_Status) === 'Paid' || q.Status === 'Cancelled' || !billYmd_(q.Due_Date)) return;
    var step = billReminderStep_(billYmd_(q.Due_Date), today);
    if (step === null || sent[q.Quote_ID + '|' + step + '|email'] || !billEmailOk_(q.Customer_Email)) return;
    var overdue = billDaysBetween_(billYmd_(q.Due_Date), today);
    try {
      billSendMail_(q, (step < 0 ? 'Reminder: ' : (step === 0 ? 'Due today: ' : 'Overdue: ')) + 'invoice ' + q.Invoice_No, billMessageText_(q, billReminderKind_(step), overdue), step >= 0);
      billMarkSent_(q.Quote_ID, step, 'email', 'System'); out.emails++;
      billLog_('Quote', q.Quote_ID, 'Reminder emailed (' + (step < 0 ? Math.abs(step) + ' days before due' : (step === 0 ? 'due today' : step + ' days overdue')) + ')', 'System', { product: q.Product_Slug, project: q.Project_ID });
    } catch (e) { billLog_('Quote', q.Quote_ID, 'Reminder email failed: ' + e.message, 'System', { product: q.Product_Slug, project: q.Project_ID }); }
  });
}

/** Digits for wa.me: Malaysian local numbers (01x...) get 60. '' when unusable. */
function billWaNumber_(raw) {
  var d = String(raw || '').replace(/[^0-9]/g, '');
  if (!d) return '';
  if (d.indexOf('00') === 0) d = d.slice(2);
  else if (d.charAt(0) === '0') d = '60' + d.slice(1);
  return d.length >= 9 && d.length <= 15 ? d : '';
}

/** "Send today": open billing invoices at a reminder step that has not been sent on WhatsApp. The owner taps each one. */
function billWhatsAppList_(today) {
  var sent = billSentKeys_(), list = [];
  billInvoices_().forEach(function (q) {
    if (String(q.Payment_Status) === 'Paid' || q.Status === 'Cancelled' || !billYmd_(q.Due_Date)) return;
    var step = billReminderStep_(billYmd_(q.Due_Date), today);
    if (step === null || sent[q.Quote_ID + '|' + step + '|whatsapp']) return;
    var number = billWaNumber_(q.Customer_Phone);
    if (!number) return;
    var overdue = Math.max(0, billDaysBetween_(billYmd_(q.Due_Date), today));
    var text = billMessageText_(q, billReminderKind_(step), overdue);
    list.push({ quoteId: q.Quote_ID, step: step, product: q.Product_Slug, customer: q.Customer_Name, invoiceNo: q.Invoice_No, total: amountNumber_(q.Total), dueDate: billYmd_(q.Due_Date),
      label: step < 0 ? 'Due in ' + Math.abs(step) + ' days' : (step === 0 ? 'Due today' : step + ' days overdue'), text: text, url: 'https://wa.me/' + number + '?text=' + encodeURIComponent(text) });
  });
  return list;
}

function billWhatsAppDone_(body) {
  billOwner_(body);
  var q = findQuote_(String(body.quoteId || '')); if (!q || q.Doc_Kind !== 'Invoice') throw new Error('Invoice not found.');
  var step = Number(body.step); if (BILL_.REMINDER_OFFSETS.indexOf(step) === -1) throw new Error('Unknown reminder step.');
  if (!billSentKeys_()[q.Quote_ID + '|' + step + '|whatsapp']) { billMarkSent_(q.Quote_ID, step, 'whatsapp', billWho_(body)); billLog_('Quote', q.Quote_ID, 'WhatsApp reminder sent by the owner (step ' + step + ')', billWho_(body), { product: q.Product_Slug, project: q.Project_ID }); }
  return { ok: true, message: 'Marked as sent.' };
}

/* ============================== payment received ============================== */

/**
 * Called by markPaid_ for every payment. Only billing invoices (Billing_Ref set) do anything here.
 * Subscription period: moves the next invoice date and returns Past due / Suspended to Active.
 * Upgrade and seat invoices: nothing more (they are charges, not periods), except extra seats rise on payment.
 * Milestone: marks it paid.
 */
function billingOnPaid_(quote, by) {
  if (!quote || quote.Doc_Kind !== 'Invoice' || !quote.Billing_Ref) return;
  var meta = billJson_(quote.Billing_Meta_JSON, {}), who = by || 'Owner';
  if (meta.kind === 'milestone') {
    DB.update(BILL_.TAB_SCHEDULE, 'Milestone_ID', quote.Billing_Ref, { Status: 'Paid', Paid_At: new Date().toISOString() });
    billLog_('Milestone', quote.Billing_Ref, 'Paid: ' + quote.Invoice_No, who, { product: quote.Product_Slug, project: quote.Project_ID });
    return;
  }
  var sub = DB.find(BILL_.TAB_SUBS, 'Subscription_ID', quote.Billing_Ref);
  if (!sub) return;
  var f = {}, notes = [], wasStatus = sub.Status, today = billToday_();
  // Back to Active only when nothing else is still overdue; a seat or upgrade charge does not clear a late period invoice.
  var lateLeft = billOpenInvoices_(sub.Subscription_ID).some(function (q) { return q.Quote_ID !== quote.Quote_ID && billYmd_(q.Due_Date) && billYmd_(q.Due_Date) < today; });
  var restore = !lateLeft && (wasStatus !== 'Trial' || meta.kind === 'period');
  if (meta.kind === 'period') {
    var n = Math.floor(billNum_(sub.Period_No)) + 1;
    f.Period_No = n; f.Next_Invoice_Date = billDateCell_(billAddMonths_(billYmd_(sub.Start_Date), billStep_(sub.Cycle) * n));
    notes.push('next invoice ' + billYmd_(f.Next_Invoice_Date));
  } else if (meta.kind === 'seats') {
    f.Extra_Seats = Math.floor(billNum_(sub.Extra_Seats)) + Math.floor(billNum_(meta.seats));
    notes.push('extra seats now ' + f.Extra_Seats);
    if (billCanPush_(sub, 'set_entitlements')) { var pl = billPushList_(sub); if (pl.indexOf('entitlements') === -1) pl.push('entitlements'); f.Push_Pending = pl.join('|'); }
  }
  if (restore && (wasStatus === 'Trial' || wasStatus === 'Past due')) { f.Status = 'Active'; f.Suspend_Flag = 'FALSE'; notes.push(wasStatus + ' to Active'); }
  if (restore && wasStatus === 'Suspended') {
    f.Status = 'Active'; f.Suspend_Flag = 'FALSE'; notes.push('Suspended to Active (payment confirmed by ' + who + ')');
    if (billCanPush_(sub, 'set_status')) { var p2 = billPushList_(sub).filter(function (x) { return x !== 'suspended'; }); if (p2.indexOf('ready') === -1) p2.push('ready'); f.Push_Pending = p2.join('|'); notes.push('approve "Set ready again" to reopen the customer'); }
  }
  var after = billSubSave_(sub.Subscription_ID, f);
  billSubLog_(after, 'Payment confirmed for ' + quote.Invoice_No + ' (' + billMoneyText_(amountNumber_(quote.Amount_Paid || quote.Total), sub.Currency) + '): ' + notes.join('; '), who);
}

/* ============================== suspend and reactivate (owner approves, the browser pushes) ============================== */

function billSuspendApprove_(body) {
  billOwner_(body);
  var sub = billSub_(body.subscriptionId);
  if (String(sub.Suspend_Flag).toUpperCase() !== 'TRUE') throw new Error('This subscription is not flagged "Suspend?". Nothing to approve.');
  if (sub.Status === 'Suspended' || sub.Status === 'Cancelled') throw new Error('This subscription is already ' + sub.Status.toLowerCase() + '.');
  var f = { Status: 'Suspended', Suspend_Flag: 'FALSE', Suspend_Approved_By: billWho_(body), Suspend_Approved_At: new Date().toISOString() };
  var can = billCanPush_(sub, 'set_status'), pl = billPushList_(sub).filter(function (x) { return x !== 'ready'; });
  if (can && pl.indexOf('suspended') === -1) pl.push('suspended');
  f.Push_Pending = pl.join('|');
  var after = billSubSave_(sub.Subscription_ID, f);
  billSubLog_(after, 'Suspension approved by the owner.' + (can ? ' Push "suspended" to the product.' : ' This product has no status connector: the status is recorded here only.'), billWho_(body));
  return { ok: true, subscription: after, needsPush: can, message: can ? 'Approved. Now push the suspension to the product.' : 'Suspended in Labs (this product has no status connector).' };
}

function billSuspendDismiss_(body) {
  billOwner_(body);
  var sub = billSub_(body.subscriptionId);
  var open = billOpenInvoices_(sub.Subscription_ID).filter(function (q) { return billYmd_(q.Due_Date); }).map(function (q) { return billYmd_(q.Due_Date); }).sort();
  var after = billSubSave_(sub.Subscription_ID, { Suspend_Flag: 'FALSE', Suspend_Dismissed_For: billDateCell_(open[0] || '') });
  billSubLog_(after, 'Suspend? dismissed by the owner. It will come back only if another invoice goes past its grace period.', billWho_(body));
  return { ok: true, subscription: after };
}

/**
 * Token for the product call that follows an approval. what: suspended | ready | entitlements.
 *   suspended     only after the owner approved the suspension (Push_Pending has it)
 *   ready         only for a paid, reactivated subscription (Push_Pending has it)
 *   entitlements  the body is built here from the plan and the subscription; the product must have set_entitlements
 * The browser calls the product with the token and the returned body, then reports back with adminBillingPushDone.
 */
function billPushToken_(body) {
  billOwner_(body);
  var sub = billSub_(body.subscriptionId), what = String(body.what || '');
  var product = regProduct_(sub.Product_Slug), conn = regConnector_(product.connector);
  if (['suspended', 'ready', 'entitlements'].indexOf(what) === -1) throw new Error('Unknown action.');
  var cap = what === 'entitlements' ? 'set_entitlements' : 'set_status', scope = what === 'entitlements' ? 'labs:entitlements' : 'labs:status';
  if (conn.mode !== 'signed-direct' || !regCan_(product, cap)) throw new Error(product.name + ' does not support this action. The change is recorded in Labs only.');
  var project = setupProject_(sub.Project_ID), companyId = String(project.ProEasePlus_Company_ID || '');
  if (!companyId) throw new Error('There is no ' + product.name + ' account for this project yet.');
  if (what !== 'entitlements' && billPushList_(sub).indexOf(what) === -1) throw new Error(what === 'suspended' ? 'Approve the suspension first.' : 'There is no reactivation waiting.');
  var send, claims = { scope: scope, companyId: companyId };
  if (what === 'entitlements') send = billEntitlementsBody_(sub, billPlan_(sub.Product_Slug, sub.Plan_ID));
  else send = { status: what === 'ready' ? 'ready' : 'suspended' };
  var minted = setupMint_(claims, product);
  return { ok: true, token: minted.token, expiresAt: minted.expiresAt, scope: scope, companyId: companyId, baseUrl: setupBaseUrl_(project, product), body: send, what: what };
}

function billPushDone_(body) {
  billOwner_(body);
  var sub = billSub_(body.subscriptionId), what = String(body.what || '');
  var list = billPushList_(sub).filter(function (x) { return x !== what; });
  var ok = body.ok !== false;
  var after = ok ? billSubSave_(sub.Subscription_ID, { Push_Pending: list.join('|') }) : sub;
  billSubLog_(after, ok ? 'Pushed to the product: ' + what + (what === 'ready' ? ' (reactivation approved by the owner)' : '') : 'Push to the product failed (' + what + '): ' + cleanText_(body.error, 160), billWho_(body));
  return { ok: true, subscription: after };
}

/* ============================== upgrade, downgrade, seats, branches, cancel ============================== */

function billLiveOr_(sub) {
  if (sub.Status === 'Cancelled') throw new Error('This subscription is cancelled.');
  if (sub.Status === 'Suspended') throw new Error('This subscription is suspended. Reactivate it first.');
}

function billPeriodStart_(sub) { var n = Math.floor(billNum_(sub.Period_No)); return n >= 1 ? billAddMonths_(billYmd_(sub.Start_Date), billStep_(sub.Cycle) * (n - 1)) : ''; }

/** Days left in the paid period, and the days it has in all. Pure. */
function billProration_(periodStart, nextDate, today) {
  var total = billDaysBetween_(periodStart, nextDate), left = Math.max(0, Math.min(total, billDaysBetween_(today, nextDate)));
  return { days: left, of: total };
}

function billPushQueue_(sub, what) {
  if (!billCanPush_(sub, what === 'entitlements' ? 'set_entitlements' : 'set_status')) return { queued: false, list: billPushList_(sub) };
  var list = billPushList_(sub); if (list.indexOf(what) === -1) list.push(what);
  return { queued: true, list: list };
}

function billUpgrade_(body) {
  billOwner_(body);
  var sub = billSub_(body.subscriptionId); billLiveOr_(sub);
  var today = billToday_(), oldPlan = billPlan_(sub.Product_Slug, sub.Plan_ID), plan = billPlan_(sub.Product_Slug, body.planId);
  if (plan.id === oldPlan.id) throw new Error('That is already the current plan.');
  var oldNet = billCycleNet_(sub, today);
  var newLines = billLinesFor_(plan, sub.Cycle, sub.Extra_Branches);
  var probe = { Lines_JSON: JSON.stringify(newLines), Discount_Type: sub.Discount_Type, Discount_Value: sub.Discount_Value, Discount_Until: sub.Discount_Until };
  var newNet = billCycleNet_(probe, today);
  if (newNet < oldNet) throw new Error('That plan costs less than the current one. Use Downgrade (it starts next cycle).');
  var voided = 0, start = billPeriodStart_(sub), next = billYmd_(sub.Next_Invoice_Date), invoice = null;
  // An invoice for the coming period that is still unpaid was made on the old plan: void it so it is re-issued on the new one.
  billOpenInvoices_(sub.Subscription_ID).forEach(function (q) {
    var m = billJson_(q.Billing_Meta_JSON, {});
    if (m.kind === 'period' && String(q.Payment_Status) !== 'Pending Verification') { updateQuoteFields_(q.Quote_ID, { Status: 'Cancelled' }); voided++; billLog_('Quote', q.Quote_ID, 'Voided: the plan changed before it was paid. A new invoice is made on the new plan.', billWho_(body), billSubCtx_(sub)); }
  });
  var still = billOpenInvoices_(sub.Subscription_ID).filter(function (q) { return billJson_(q.Billing_Meta_JSON, {}).kind === 'period'; });
  if (still.length) throw new Error('A payment is waiting to be verified on ' + still[0].Invoice_No + '. Confirm or reject it, then upgrade.');
  var prorated = 0;
  if (start && next && next > today) {
    var pr = billProration_(start, next, today);
    prorated = cents_((newNet - oldNet) * pr.days / pr.of);
    if (prorated > 0) {
      var line = { description: 'Upgrade to ' + plan.name + ': ' + pr.days + ' of ' + pr.of + ' days (' + today + ' to ' + next + ')', quantity: 1, unitPrice: prorated, amount: prorated, kind: 'upgrade' };
      invoice = billMakeInvoice_({ ref: sub.Subscription_ID, period: 'UPG-' + today + '-' + plan.id, lines: [line], taxRate: sub.Tax_Rate, due: addDaysYmd_(today, invoiceDueDays_()), customer: billCustomerOf_(sub),
        product: sub.Product_Slug, project: sub.Project_ID, currency: sub.Currency, meta: { kind: 'upgrade', planId: plan.id, from: today, to: next }, what: 'Upgrade to ' + plan.name });
    }
  }
  var q2 = billPushQueue_(sub, 'entitlements');
  var after = billSubSave_(sub.Subscription_ID, { Plan_ID: plan.id, Seats_Included: plan.seats || '', Lines_JSON: JSON.stringify(newLines), Pending_Plan_ID: '', Pending_Change_Date: '', Push_Pending: q2.list.join('|') });
  billSubLog_(after, 'Upgraded from ' + oldPlan.name + ' to ' + plan.name + ' at once.' + (invoice ? ' Prorated invoice ' + invoice.quote.Invoice_No + ' for ' + billMoneyText_(prorated, sub.Currency) + '.' : ' No prorated charge.') + (q2.queued ? ' Push the new plan to the customer.' : ' This product has no entitlements connector: nothing to push.'), billWho_(body));
  var out = { ok: true, subscription: after, prorated: prorated, invoiceId: invoice ? invoice.quote.Quote_ID : '', needsPush: q2.queued, message: 'Upgraded to ' + plan.name + '.' + (invoice ? ' A prorated invoice of ' + billMoneyText_(prorated, sub.Currency) + ' was made.' : '') };
  if (voided) billRunSubscription_(after, today, { invoices: [], emails: 0 });
  if (invoice) billEmailInvoice_(invoice.quote, null, today);
  return out;
}

function billDowngrade_(body) {
  billOwner_(body);
  var sub = billSub_(body.subscriptionId); billLiveOr_(sub);
  var plan = billPlan_(sub.Product_Slug, body.planId), cur = billPlan_(sub.Product_Slug, sub.Plan_ID);
  if (plan.id === cur.id) throw new Error('That is already the current plan.');
  billLinesFor_(plan, sub.Cycle, sub.Extra_Branches); // a missing price stops it now, not on the day
  var date = billYmd_(sub.Next_Invoice_Date);
  var after = billSubSave_(sub.Subscription_ID, { Pending_Plan_ID: plan.id, Pending_Change_Date: billDateCell_(date) });
  billSubLog_(after, 'Downgrade to ' + plan.name + ' booked. It starts with the period beginning ' + date + '.', billWho_(body));
  return { ok: true, subscription: after, message: 'Downgrade to ' + plan.name + ' starts on ' + date + '.' };
}

function billSeats_(body) {
  billOwner_(body);
  var sub = billSub_(body.subscriptionId); billLiveOr_(sub);
  var plan = billPlan_(sub.Product_Slug, sub.Plan_ID), packs = Math.floor(Number(body.packs));
  if (!isFinite(packs) || packs < 1 || packs > 100) throw new Error('Choose how many packs of seats (1 to 100).');
  if (plan.packSize === '' || plan.packPrice === '' || !(billNum_(plan.packSize) > 0)) throw new Error('Set the seat pack size and the seat pack price for ' + plan.name + ' in the Plans tab first.');
  var seats = packs * Math.floor(billNum_(plan.packSize)), unit = cents_(billNum_(plan.packPrice));
  var key = 'SEATS-' + billToday_() + '-' + Utilities.getUuid().slice(0, 6);
  var inv = billMakeInvoice_({ ref: sub.Subscription_ID, period: key, lines: [{ description: 'Extra seats: ' + packs + ' pack(s) of ' + billNum_(plan.packSize) + ' (one-time)', quantity: packs, unitPrice: unit, amount: cents_(unit * packs), kind: 'seats' }],
    taxRate: sub.Tax_Rate, due: addDaysYmd_(billToday_(), invoiceDueDays_()), customer: billCustomerOf_(sub), product: sub.Product_Slug, project: sub.Project_ID, currency: sub.Currency, meta: { kind: 'seats', packs: packs, seats: seats }, what: 'Extra seats (one-time)' });
  billSubLog_(sub, 'One-time invoice ' + inv.quote.Invoice_No + ' for ' + packs + ' seat pack(s) (' + seats + ' seats). The seats are added when it is paid.', billWho_(body));
  billEmailInvoice_(inv.quote, null, billToday_());
  return { ok: true, invoiceId: inv.quote.Quote_ID, seats: seats, message: 'Invoice ' + inv.quote.Invoice_No + ' made. ' + seats + ' extra seats are added when it is paid.' };
}

function billBranches_(body) {
  billOwner_(body);
  var sub = billSub_(body.subscriptionId); billLiveOr_(sub);
  var plan = billPlan_(sub.Product_Slug, sub.Plan_ID), n = Math.floor(Number(body.extraBranches));
  if (!isFinite(n) || n < 0 || n > 200) throw new Error('Extra branches must be a whole number from 0 to 200.');
  var lines = billLinesFor_(plan, sub.Cycle, n), q = billPushQueue_(sub, 'entitlements');
  var after = billSubSave_(sub.Subscription_ID, { Extra_Branches: n, Lines_JSON: JSON.stringify(lines), Push_Pending: q.list.join('|') });
  billSubLog_(after, 'Extra branches set to ' + n + ' (a monthly line from the next invoice).' + (q.queued ? ' Push the branch limit to the customer.' : ''), billWho_(body));
  return { ok: true, subscription: after, needsPush: q.queued, message: 'Extra branches: ' + n + '.' };
}

function billCancel_(body) {
  billOwner_(body);
  var sub = billSub_(body.subscriptionId);
  if (sub.Status === 'Cancelled') return { ok: true, subscription: sub, message: 'Already cancelled.' };
  var voided = 0;
  billOpenInvoices_(sub.Subscription_ID).forEach(function (q) {
    if (billJson_(q.Billing_Meta_JSON, {}).kind === 'period' && String(q.Payment_Status) !== 'Pending Verification') { updateQuoteFields_(q.Quote_ID, { Status: 'Cancelled' }); voided++; }
  });
  var after = billSubSave_(sub.Subscription_ID, { Status: 'Cancelled', Cancelled_At: new Date().toISOString(), Suspend_Flag: 'FALSE', Pending_Plan_ID: '', Pending_Change_Date: '' });
  billSubLog_(after, 'Cancelled. No more invoices' + (voided ? ' (' + voided + ' unpaid period invoice voided)' : '') + '. Data is kept. Offer the customer a data export.', billWho_(body));
  payNotifyOwner_('Offer a data export: ' + sub.Subscription_ID, sub.Customer_Name + ' cancelled ' + sub.Subscription_ID + '. Their data is kept. Offer them a data export before you close the account.');
  return { ok: true, subscription: after, message: 'Cancelled. Future invoices stop and the data is kept. Remember to offer a data export.' };
}

function billExportOffered_(body) {
  billOwner_(body);
  var sub = billSub_(body.subscriptionId);
  var after = billSubSave_(sub.Subscription_ID, { Export_Offered_At: new Date().toISOString() });
  billSubLog_(after, 'Data export offered to the customer.', billWho_(body));
  return { ok: true, subscription: after };
}

/* ============================== payment schedules (one-off projects) ============================== */

function billScheduleRows_() { return DB.listInOrder(BILL_.TAB_SCHEDULE, 5000); }
function billScheduleFor_(quoteId) { return billScheduleRows_().filter(function (m) { return m.Quote_ID === quoteId && m.Status !== 'Cancelled'; }).sort(function (a, b) { return Number(a.Seq) - Number(b.Seq); }); }
function billHasSchedule_(quoteId) { return billScheduleFor_(quoteId).length > 0; }

function billTriggerText_(m) {
  if (m.Trigger === 'acceptance') return 'on acceptance';
  if (m.Trigger === 'stage') return 'when the project reaches ' + m.Trigger_Value;
  return 'on ' + billYmd_(m.Trigger_Value);
}

/** Replaces the milestones that are still Planned; issued and paid ones stay. The amounts must add up to the quotation total. */
function billScheduleSave_(body) {
  billOwner_(body);
  var quote = findQuote_(cleanText_(body.quoteId, 60));
  if (!quote) throw new Error('Quotation not found.');
  if (quote.Doc_Kind === 'Invoice') throw new Error('A schedule belongs to a quotation, not to an invoice.');
  if (String(quote.Payment_Status) === 'Paid') throw new Error('This quotation is already paid in full.');
  var base = cents_(amountNumber_(quote.Total));
  var items = Array.isArray(body.milestones) ? body.milestones : [];
  if (items.length < 1 || items.length > 12) throw new Error('A schedule has 1 to 12 milestones.');
  var keep = billScheduleFor_(quote.Quote_ID).filter(function (m) { return m.Status !== 'Planned'; });
  var keptTotal = keep.reduce(function (s, m) { return s + billNum_(m.Amount); }, 0);
  var projectId = cleanText_(body.projectId, 100) || quote.Project_ID || '', project = projectId ? DB.find(CONFIG.TAB_PROJECTS, 'Project_ID', projectId) : null;
  var slug = slugify_((project && project.Product_Slug) || quote.Product_Slug || ''), stageNames = regStageNames_(regProduct_(slug));
  var rows = [], sum = keptTotal;
  items.forEach(function (it, i) {
    var label = cleanText_(it.label, 80), kind = it.kind === 'percent' ? 'percent' : 'amount', value = billNum_(it.value);
    if (!label) throw new Error('Milestone ' + (i + 1) + ' needs a name, for example Deposit.');
    if (!(value > 0)) throw new Error('Milestone "' + label + '" needs an amount or a percentage above zero.');
    if (kind === 'percent' && value > 100) throw new Error('A percentage cannot be more than 100.');
    var amount = kind === 'percent' ? cents_(base * value / 100) : cents_(value);
    var trig = BILL_.TRIGGERS.indexOf(it.trigger) !== -1 ? it.trigger : 'acceptance', tv = '';
    if (trig === 'stage') { tv = cleanText_(it.triggerValue, 60); if (stageNames.indexOf(tv) === -1) throw new Error('"' + tv + '" is not a stage of this product. Choose one of: ' + stageNames.join(', ') + '.'); }
    if (trig === 'date') { tv = billYmd_(it.triggerValue); if (!tv) throw new Error('Milestone "' + label + '" needs a valid date.'); }
    var days = it.dueDays === '' || it.dueDays == null ? invoiceDueDays_() : Math.floor(billNum_(it.dueDays));
    if (days < 0 || days > 365) throw new Error('Due days must be between 0 and 365.');
    sum = cents_(sum + amount);
    rows.push({ Milestone_ID: billId_('MS'), Project_ID: projectId, Product_Slug: slug, Quote_ID: quote.Quote_ID, Seq: keep.length + i + 1, Label: label, Amount_Kind: kind, Value: value, Amount: amount, Trigger: trig,
      Trigger_Value: trig === 'date' ? billDateCell_(tv) : tv, Due_Days: days, Status: 'Planned', Invoice_Quote_ID: '', Invoiced_At: '', Paid_At: '', Created_At: new Date() });
  });
  if (Math.abs(sum - base) > 0.005 && body.allowPartial !== true) throw new Error('The milestones add up to ' + billMoneyText_(sum, quote.Currency) + ' but the quotation total is ' + billMoneyText_(base, quote.Currency) + '. Adjust them so they match.');
  if (sum > base + 0.005) throw new Error('The milestones add up to more than the quotation total.');
  var lock = LockService.getScriptLock(); lock.waitLock(15000);
  try {
    billScheduleFor_(quote.Quote_ID).filter(function (m) { return m.Status === 'Planned'; }).forEach(function (m) { DB.update(BILL_.TAB_SCHEDULE, 'Milestone_ID', m.Milestone_ID, { Status: 'Cancelled' }); });
    rows.forEach(function (r) { DB.insert(BILL_.TAB_SCHEDULE, BILL_.SCHEDULE_HEADERS, r); });
  } finally { lock.releaseLock(); }
  billLog_('Quote', quote.Quote_ID, 'Payment schedule saved: ' + rows.map(function (r) { return r.Label + ' ' + billMoneyText_(r.Amount, quote.Currency) + ' ' + billTriggerText_(r); }).join('; '), billWho_(body), { product: slug, project: projectId });
  var out = { milestones: [] };
  if (quote.Accepted_At) billIssueMilestones_(billToday_(), quote.Quote_ID, out);
  return { ok: true, schedule: billScheduleFor_(quote.Quote_ID), issued: out.milestones.length, message: 'Schedule saved (' + rows.length + ' milestones).' };
}

/** True when the milestone's trigger has been met. */
function billMilestoneDue_(m, quote, project, today) {
  if (m.Status !== 'Planned') return false;
  if (!quote || !quote.Accepted_At) return false; // nothing is invoiced before the customer accepted the quotation
  if (m.Trigger === 'acceptance') return true;
  if (m.Trigger === 'date') return !!billYmd_(m.Trigger_Value) && today >= billYmd_(m.Trigger_Value);
  if (m.Trigger === 'stage') {
    if (!project || !project.Setup_Stage) return false;
    var names = regStageNames_(regProduct_(project.Product_Slug || m.Product_Slug)), at = names.indexOf(project.Setup_Stage), want = names.indexOf(m.Trigger_Value);
    return want !== -1 && at !== -1 && at >= want;
  }
  return false;
}

/** Makes the invoice for every due milestone (one quotation only when quoteId is given). Idempotent per milestone. */
function billIssueMilestones_(today, quoteId, out) {
  var made = 0;
  billScheduleRows_().forEach(function (m) {
    if (m.Status !== 'Planned' || (quoteId && m.Quote_ID !== quoteId)) return;
    var quote = findQuote_(m.Quote_ID);
    // The project is linked to the quotation when setup is approved, which can be after the schedule was written.
    var pid = m.Project_ID || (quote && quote.Project_ID) || '', project = pid ? DB.find(CONFIG.TAB_PROJECTS, 'Project_ID', pid) : null;
    if (!billMilestoneDue_(m, quote, project, today)) return;
    var r = billMakeInvoice_({ ref: m.Milestone_ID, period: 'MS', lines: [{ description: quote.Quote_ID + ': ' + m.Label, quantity: 1, unitPrice: billNum_(m.Amount), amount: billNum_(m.Amount), kind: 'milestone' }], taxRate: 0,
      due: addDaysYmd_(today, Math.floor(billNum_(m.Due_Days))), customer: { id: quote.Customer_ID, name: quote.Customer_Name, email: quote.Customer_Email, phone: quote.Customer_Phone, company: quote.Customer_Company },
      product: m.Product_Slug || quote.Product_Slug || (project && project.Product_Slug) || '', project: pid, currency: quote.Currency, meta: { kind: 'milestone', milestoneId: m.Milestone_ID, quoteId: m.Quote_ID }, what: m.Label });
    DB.update(BILL_.TAB_SCHEDULE, 'Milestone_ID', m.Milestone_ID, { Status: 'Invoiced', Invoice_Quote_ID: r.quote.Quote_ID, Invoiced_At: new Date().toISOString() });
    billLog_('Milestone', m.Milestone_ID, 'Invoice ' + r.quote.Invoice_No + ' made for "' + m.Label + '" (' + billMoneyText_(billNum_(m.Amount), quote.Currency) + ', ' + billTriggerText_(m) + ')', 'System', { product: m.Product_Slug, project: pid });
    if (r.created) { made++; if (out) out.milestones.push(r.quote.Quote_ID); billEmailInvoice_(r.quote, out, today); }
  });
  return made;
}

/** Called after the customer (or the owner) accepts a quotation that has a schedule. */
function billingOnAccepted_(quote) {
  if (!quote || !billHasSchedule_(quote.Quote_ID)) return;
  billLog_('Quote', quote.Quote_ID, 'Accepted. The payment schedule starts.', 'System', { product: quote.Product_Slug, project: quote.Project_ID });
  billIssueMilestones_(billToday_(), quote.Quote_ID, null);
}

/** A project whose quotation has a schedule counts as paid for setup once its first milestone is paid. */
function billScheduleStarted_(quote) {
  return billScheduleFor_(quote.Quote_ID).some(function (m) { return m.Status === 'Paid'; });
}

/** Every milestone of the schedule is paid (so a scheduled project counts as paid in full). */
function billScheduleComplete_(quote) {
  var rows = billScheduleFor_(quote.Quote_ID);
  return rows.length > 0 && rows.every(function (m) { return m.Status === 'Paid'; });
}

/** The schedule as the customer sees it on their quote link (no internal ids). */
function billScheduleView_(quote) {
  return billScheduleFor_(quote.Quote_ID).map(function (m) {
    var inv = m.Invoice_Quote_ID ? findQuote_(m.Invoice_Quote_ID) : null;
    return { label: m.Label, amount: billNum_(m.Amount), when: billTriggerText_(m), status: m.Status, dueOn: inv ? billYmd_(inv.Due_Date) : '', invoiceNo: inv ? inv.Invoice_No : '',
      link: inv && m.Status === 'Invoiced' ? quoteLiveLink_(inv) : '' };
  });
}

/* ============================== report and console data ============================== */

function billMonthlyNet_(s, today) { return cents_(billCycleNet_(s, today) / billStep_(s.Cycle)); }

function billingReport_(slug, today) {
  today = today || billToday_();
  var want = slugify_(slug || ''), match = function (r) { return !want || slugify_(r.Product_Slug || '') === want; };
  var subs = billSubs_().filter(match), invoices = billInvoices_().filter(match), month = today.slice(0, 7);
  var count = function (st) { return subs.filter(function (s) { return s.Status === st; }).length; };
  var mrr = cents_(subs.filter(function (s) { return s.Status === 'Active' || s.Status === 'Past due'; }).reduce(function (t, s) { return t + billMonthlyNet_(s, today); }, 0));
  var open = invoices.filter(function (q) { return String(q.Payment_Status) !== 'Paid' && q.Status !== 'Cancelled'; });
  var in14 = addDaysYmd_(today, 14), in30 = addDaysYmd_(today, 30);
  var paidThisMonth = DB.list(CONFIG.TAB_QUOTES, 20000).filter(function (q) { return match(q) && String(q.Payment_Status) === 'Paid' && String(q.Paid_At || '').slice(0, 10) && normYmd_(q.Paid_At).slice(0, 7) === month; });
  var sched = billScheduleRows_().filter(match).filter(function (m) { return m.Status === 'Planned' || m.Status === 'Invoiced'; });
  var qcache = {};
  var invOf = function (m) { return m.Invoice_Quote_ID ? (qcache[m.Invoice_Quote_ID] = qcache[m.Invoice_Quote_ID] || findQuote_(m.Invoice_Quote_ID)) : null; };
  return {
    ok: true, today: today, product: want,
    mrr: mrr, counts: { active: count('Active'), pastDue: count('Past due'), trial: count('Trial'), suspended: count('Suspended'), cancelled: count('Cancelled'), overdueInvoices: open.filter(function (q) { return billYmd_(q.Due_Date) && billYmd_(q.Due_Date) < today; }).length },
    invoicesDue14: open.filter(function (q) { var d = billYmd_(q.Due_Date); return d && d >= today && d <= in14; }).map(function (q) { return { quoteId: q.Quote_ID, invoiceNo: q.Invoice_No, customer: q.Customer_Name, total: amountNumber_(q.Total), dueDate: billYmd_(q.Due_Date), product: q.Product_Slug }; }),
    overdue: open.filter(function (q) { return billYmd_(q.Due_Date) && billYmd_(q.Due_Date) < today; }).map(function (q) { return { quoteId: q.Quote_ID, invoiceNo: q.Invoice_No, customer: q.Customer_Name, total: amountNumber_(q.Total), dueDate: billYmd_(q.Due_Date), daysOverdue: billDaysBetween_(billYmd_(q.Due_Date), today), product: q.Product_Slug }; }),
    paymentsThisMonth: { count: paidThisMonth.length, amount: cents_(paidThisMonth.reduce(function (t, q) { return t + amountNumber_(q.Amount_Paid || q.Total); }, 0)) },
    renewals: subs.filter(function (s) { return billIsLive_(s) && billYmd_(s.Next_Invoice_Date) && billYmd_(s.Next_Invoice_Date) <= in30; }).map(function (s) { return { subscriptionId: s.Subscription_ID, customer: s.Customer_Name, date: billYmd_(s.Next_Invoice_Date), amount: billCycleNet_(s, billYmd_(s.Next_Invoice_Date)), cycle: s.Cycle, product: s.Product_Slug }; }).sort(function (a, b) { return a.date < b.date ? -1 : 1; }),
    milestonesDue: sched.map(function (m) { var inv = invOf(m); return { milestoneId: m.Milestone_ID, quoteId: m.Quote_ID, label: m.Label, amount: billNum_(m.Amount), when: billTriggerText_(m), status: m.Status, dueDate: inv ? billYmd_(inv.Due_Date) : (m.Trigger === 'date' ? billYmd_(m.Trigger_Value) : ''), product: m.Product_Slug }; }),
    suspendQueue: subs.filter(function (s) { return String(s.Suspend_Flag).toUpperCase() === 'TRUE'; }).map(function (s) { return { subscriptionId: s.Subscription_ID, customer: s.Customer_Name, product: s.Product_Slug }; }),
    exportReminders: subs.filter(function (s) { return s.Status === 'Cancelled' && !s.Export_Offered_At; }).map(function (s) { return { subscriptionId: s.Subscription_ID, customer: s.Customer_Name, product: s.Product_Slug }; }),
    sendToday: billWhatsAppList_(today).filter(match)
  };
}

/** Billing data for the console. Workers get a read-only view without contact details, notes or timelines. */
function billingAdminData_(isOwner) {
  var subs = billSubs_();
  if (!isOwner) {
    return { subscriptions: subs.map(function (s) { return { Subscription_ID: s.Subscription_ID, Customer_Name: s.Customer_Name, Project_ID: s.Project_ID, Product_Slug: s.Product_Slug, Plan_ID: s.Plan_ID, Cycle: s.Cycle,
      Status: s.Status, Next_Invoice_Date: billYmd_(s.Next_Invoice_Date), Extra_Seats: s.Extra_Seats }; }), schedules: [], timeline: [], report: null, readOnly: true };
  }
  return { subscriptions: subs, schedules: billScheduleRows_(), timeline: DB.list(BILL_.TAB_TIMELINE, 300), report: billingReport_('', billToday_()), readOnly: false,
    settings: { taxRate: billTaxDefault_(), leadDays: billLeadDays_(), graceDays: BILL_.GRACE_DEFAULT } };
}

/* ============================== menu, trigger and dispatch ============================== */

/** The function the daily trigger runs. */
function billingDaily() { return billingRun_(billToday_()); }

/** Menu: ProEase CMS > Billing: install the daily trigger. Safe to run again (it replaces its own trigger only). */
function billingInstallTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'billingDaily') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('billingDaily').timeBased().everyDays(1).atHour(7).inTimezone('Asia/Kuala_Lumpur').create();
  billSetupTabs_();
  try { SpreadsheetApp.getUi().alert('The daily billing job is installed. It runs every morning around 7 am (Malaysia time), makes due invoices, sends reminders and flags subscriptions to review.'); } catch (ignore) {}
  return 'installed';
}

function billingRunNow() {
  var r = billingRun_(billToday_());
  try { SpreadsheetApp.getUi().alert('Billing run done. Invoices made: ' + r.invoices.length + ', milestone invoices: ' + r.milestones.length + ', now past due: ' + r.pastDue.length + '.'); } catch (ignore) {}
  return r;
}

function billingAdminAction_(body) {
  billOwner_(body);
  billSetupTabs_();
  switch (body.action) {
    case 'adminSubPrefill': return billPrefill_(body);
    case 'adminSubStart': return billStart_(body);
    case 'adminSubUpdate': return billUpdate_(body);
    case 'adminSubUpgrade': return billUpgrade_(body);
    case 'adminSubDowngrade': return billDowngrade_(body);
    case 'adminSubSeats': return billSeats_(body);
    case 'adminSubBranches': return billBranches_(body);
    case 'adminSubCancel': return billCancel_(body);
    case 'adminSubExportOffered': return billExportOffered_(body);
    case 'adminSubSuspendApprove': return billSuspendApprove_(body);
    case 'adminSubSuspendDismiss': return billSuspendDismiss_(body);
    case 'adminBillingPushToken': return billPushToken_(body);
    case 'adminBillingPushDone': return billPushDone_(body);
    case 'adminScheduleSave': return billScheduleSave_(body);
    case 'adminBillingRun': return { ok: true, run: billingRun_(billToday_()), report: billingReport_('', billToday_()) };
    case 'adminBillingWhatsAppDone': return billWhatsAppDone_(body);
    case 'adminBillingReport': return billingReport_(String(body.product || ''), billToday_());
  }
  throw new Error('Unknown billing action.');
}

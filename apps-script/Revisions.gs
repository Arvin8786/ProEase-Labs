/**
 * ProEase Labs - quote negotiation and revisions.
 * -----------------------------------------------
 * The customer can ask for changes from their quote link; the quote becomes Negotiating and the owner is emailed.
 * The owner issues a new revision (<quote id>-R2, -R3 ...). Older revisions stay in the sheet, read-only, with Status
 * Superseded and Superseded_By pointing at the next one; their links always open the latest revision. Only the latest,
 * unexpired revision can be accepted. The history of each quote is kept in Billing_Timeline (Ref_Type Quote, Ref_ID the
 * first revision's id).
 */
var REV_ = {
  ADMIN_ACTIONS: ['adminQuoteRevise'],
  MAX_REQUESTS: 10
};

function revRoot_(quote) { return String(quote.Root_Quote_ID || quote.Quote_ID); }
function revNumber_(quote) { return Math.max(1, Math.floor(Number(quote.Revision) || 1)); }

/** The newest revision. A quote that was never revised is its own latest. */
function revLatest_(quote) {
  var q = quote, hops = 0;
  while (q && q.Superseded_By && hops++ < 50) { var next = loadQuote_(String(q.Superseded_By)); if (!next) break; q = next; }
  return q || quote;
}

function revLog_(quote, what, who) { billLog_('Quote', revRoot_(quote), what, who, { product: quote.Product_Slug, project: quote.Project_ID }); }

/** What the customer's page may know: the revision number, whether it was reached from an older link, and open requests. */
function revView_(quote) {
  var asked = billJson_(quote.Negotiation_JSON, []);
  return { number: revNumber_(quote), root: revRoot_(quote), negotiating: String(quote.Status) === 'Negotiating', requests: asked.length, canRequest: ['open', 'expired'].indexOf(quoteState_(quote)) !== -1 && asked.length < REV_.MAX_REQUESTS };
}

/** All revisions of a quote, oldest first (owner view). */
function revHistory_(quote) {
  var root = revRoot_(quote);
  return DB.list(CONFIG.TAB_QUOTES, 20000).filter(function (q) { return q.Doc_Kind !== 'Invoice' && revRoot_(q) === root; })
    .sort(function (a, b) { return revNumber_(a) - revNumber_(b); })
    .map(function (q) { return { id: q.Quote_ID, revision: revNumber_(q), status: q.Superseded_By ? 'Superseded' : (q.Status || ''), total: amountNumber_(q.Total), validUntil: normYmd_(q.Valid_Until), supersededBy: q.Superseded_By || '' }; });
}

/** Public: the customer asks for changes. Allowed until they accept; never changes the amounts by itself. */
function revRequestChanges_(quote, body) {
  var state = quoteState_(quote);
  if (['open', 'expired'].indexOf(state) === -1) throw payError_('NOT_OPEN', state === 'paid' || state === 'accepted' || state === 'pending' ? 'This quotation was already accepted.' : 'This quotation is no longer available. Please contact us.');
  var message = cleanText_(body.message, 1000);
  if (message.length < 5) throw payError_('MESSAGE_REQUIRED', 'Please tell us what you would like changed.');
  var proposed = body.proposedAmount === '' || body.proposedAmount == null ? '' : Number(body.proposedAmount);
  if (proposed !== '' && (!isFinite(proposed) || proposed <= 0 || proposed > 1000000000)) throw payError_('BAD_AMOUNT', 'The proposed amount must be a number above zero, or left empty.');
  var note = cleanText_(body.discountNote, 300);
  var lock = LockService.getScriptLock(); lock.waitLock(15000);
  var list;
  try {
    quote = loadQuote_(quote.Quote_ID);
    list = billJson_(quote.Negotiation_JSON, []);
    if (list.length >= REV_.MAX_REQUESTS) throw payError_('TOO_MANY', 'We have your earlier requests. Please wait for our reply or contact us directly.');
    list.push({ at: new Date().toISOString(), by: 'Customer', message: message, proposedAmount: proposed === '' ? '' : cents_(proposed), discountNote: note });
    updateQuoteFields_(quote.Quote_ID, { Negotiation_JSON: JSON.stringify(list), Status: 'Negotiating' });
  } finally { lock.releaseLock(); }
  quote = loadQuote_(quote.Quote_ID);
  revLog_(quote, 'Customer asked for changes' + (proposed === '' ? '' : ' (proposed ' + payMoney_(quote, proposed) + ')') + ': ' + message.slice(0, 200), 'Customer');
  payNotifyOwner_('Customer wants changes: ' + quote.Quote_ID, quote.Customer_Name + ' asked for changes to ' + quote.Quote_ID + ' (' + payMoney_(quote, amountDue_(quote)) + ').\n\nMessage: ' + message + (proposed === '' ? '' : '\nProposed amount: ' + payMoney_(quote, proposed)) + (note ? '\nDiscount note: ' + note : '') + '\n\nOpen the quotation in the admin console and choose "Issue a new revision".');
  var view = payView_(quote); view.message = 'Thank you. We have your request and will send an updated quotation.';
  return view;
}

/**
 * Owner: issue the next revision. body = { quoteId, changes: { lines?, discountType?, discountValue?, discountReason?, notes?, validUntil } }.
 * The valid-until date is required on every revision (the owner sets it). The new revision is a normal draft quotation.
 */
function revRevise_(body) {
  var current = revLatest_(findQuote_(cleanText_(body.quoteId, 60)) || (function () { throw new Error('Quotation not found.'); })());
  if (current.Doc_Kind === 'Invoice') throw new Error('Invoices are not revised.');
  if (current.Accepted_At) throw new Error(current.Quote_ID + ' was already accepted and cannot be revised. Create a new quotation instead.');
  var ch = body.changes || {}, until = normYmd_(ch.validUntil);
  if (!until) throw new Error('Choose the valid-until date for the new revision.');
  if (until < ymdKL_(new Date())) throw new Error('The valid-until date cannot be in the past.');
  var root = revRoot_(current), n = revNumber_(current) + 1, newId = root + '-R' + n;
  if (findQuote_(newId)) throw new Error('Revision ' + newId + ' already exists.');
  var lines = Array.isArray(ch.lines) ? ch.lines : billJson_(current.Line_Items_JSON, []);
  var input = {
    quoteId: newId, requestReference: current.Request_Reference, productSlug: current.Product_Slug, projectId: current.Project_ID, customerId: current.Customer_ID,
    customerName: current.Customer_Name, customerCompany: current.Customer_Company, customerEmail: current.Customer_Email, customerPhone: current.Customer_Phone, currency: current.Currency,
    lines: lines.map(function (l) { return { description: l.description, note: l.note || '', quantity: l.quantity, unitPrice: l.unitPrice }; }),
    discountType: ch.discountType || current.Discount_Type, discountValue: ch.discountValue !== undefined ? ch.discountValue : current.Discount_Value,
    discountReason: ch.discountReason !== undefined ? ch.discountReason : current.Discount_Reason, notes: ch.notes !== undefined ? ch.notes : current.Notes, validUntil: until
  };
  var lock = LockService.getScriptLock(); lock.waitLock(15000);
  var saved;
  try {
    saved = saveQuote_(input);
    updateQuoteFields_(newId, { Revision: n, Root_Quote_ID: root, Negotiation_JSON: current.Negotiation_JSON || '' });
    updateQuoteFields_(current.Quote_ID, { Superseded_By: newId, Status: 'Superseded' });
  } finally { lock.releaseLock(); }
  // A schedule that has not started moves to the new revision (percentages are worked out again on the new total).
  var moved = 0;
  if (typeof billScheduleRows_ === 'function') {
    var rows = billScheduleFor_(current.Quote_ID);
    if (rows.length && rows.every(function (m) { return m.Status === 'Planned'; })) {
      var total = cents_(amountNumber_(saved.quote.Total));
      rows.forEach(function (m) { DB.update(BILL_.TAB_SCHEDULE, 'Milestone_ID', m.Milestone_ID, { Quote_ID: newId, Amount: m.Amount_Kind === 'percent' ? cents_(total * billNum_(m.Value) / 100) : m.Amount }); moved++; });
    }
  }
  var fresh = loadQuote_(newId);
  revLog_(fresh, 'Revision R' + n + ' issued (' + newId + ', total ' + payMoney_(fresh, amountNumber_(fresh.Total)) + ', valid until ' + until + '). R' + (n - 1) + ' is superseded.' + (moved ? ' The payment schedule moved with it; check the amounts.' : ''), billWho_(body));
  return { ok: true, quote: fresh, history: revHistory_(fresh), message: 'Revision ' + newId + ' issued. The old link now shows it.' };
}

function revisionAdminAction_(body) {
  billOwner_(body);
  if (body.action === 'adminQuoteRevise') return revRevise_(body);
  throw new Error('Unknown action.');
}

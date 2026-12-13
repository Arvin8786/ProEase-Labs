/**
 * ProEase Labs - Quotation / Invoice / Receipt PDF template
 * ----------------------------------------------------------
 * One shared, table-based layout (the Apps Script PDF renderer is happiest with
 * tables). Replaces the old quotePdf_ that used to live in Code.gs.
 *
 * Every document carries one friendly button-style link to the customer's private
 * page, where the quotation, invoice and receipt can all be viewed in one place.
 */

var DOC_NAVY_ = '#0b1f3f', DOC_BLUE_ = '#1f6fe0', DOC_CYAN_ = '#0fb5cf', DOC_INK_ = '#1b2b42', DOC_MUTED_ = '#6b7c93', DOC_LINE_ = '#e3e9f1', DOC_GREEN_ = '#0f8a6d';

function quotePdf_(quote, documentType, receiptInfo) {
  var company = getCms_(true).company || {};
  var logo = documentLogoDataUri_(company);
  var brandName = company.brand_name || 'ProEase Labs';
  var type = ['quotation', 'invoice', 'receipt'].indexOf(documentType) > -1 ? documentType : 'quotation';
  var info = receiptInfo || {};
  var lines = [];
  try { lines = JSON.parse(quote.Line_Items_JSON || '[]'); } catch (ignore) {}

  var title = type === 'invoice' ? 'INVOICE' : (type === 'receipt' ? 'RECEIPT' : 'QUOTATION');
  var kicker = type === 'receipt' ? 'PAYMENT CONFIRMATION' : (type === 'invoice' ? 'PAYMENT REQUEST' : 'PROJECT PROPOSAL');
  var issued = (type !== 'quotation' && asDate_(quote.Accepted_At)) || new Date();
  if (type === 'receipt' && info.paymentDate) issued = asDate_(info.paymentDate) || issued;
  var id = type === 'invoice' ? (quote.Invoice_No || 'INV-' + quote.Quote_ID)
    : (type === 'receipt' ? (info.receiptNo || 'RCT-' + quote.Quote_ID + '-' + Utilities.getUuid().slice(0, 6).toUpperCase()) : quote.Quote_ID);
  var currency = String(quote.Currency || 'MYR').toUpperCase();
  var money = function (n) {
    return escHtml_(currency === 'MYR' || currency === 'RM' ? 'RM ' : currency + ' ') + Number(n || 0).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  };
  var validUntil = formatDate_(new Date(quoteExpiry_(quote).getTime() - 3600000));
  // Invoices are due on Due_Date (set on acceptance); older invoices keep the date already printed on them.
  var payBy = typeof invoiceDueYmd_ === 'function' ? formatDate_(new Date(invoiceDueYmd_(quote) + 'T12:00:00+08:00')) : validUntil;
  var total = amountNumber_(quote.Total);
  var paidAmount = Number(info.amount || 0);

  var accent = type === 'receipt' ? DOC_GREEN_ : DOC_BLUE_;
  var heroBg = type === 'receipt' ? DOC_GREEN_ : DOC_NAVY_;

  // ---- accent bar + masthead
  var bar = '<table width="100%" cellspacing="0" cellpadding="0"><tr><td width="68%" style="height:6px;background:' + DOC_NAVY_ + ';font-size:1px;line-height:6px">&nbsp;</td><td width="22%" style="height:6px;background:' + DOC_BLUE_ + ';font-size:1px;line-height:6px">&nbsp;</td><td width="10%" style="height:6px;background:' + DOC_CYAN_ + ';font-size:1px;line-height:6px">&nbsp;</td></tr></table>';
  var contact = [company.contact_email, company.contact_phone].filter(Boolean).map(escHtml_).join('&nbsp;&nbsp;·&nbsp;&nbsp;');
  var logoCell = logo ? '<img src="' + logo + '" width="50" height="50" style="display:block;border-radius:10px;background:' + DOC_NAVY_ + '" alt="">' : '<div style="width:50px;height:50px;line-height:50px;text-align:center;border-radius:10px;background:' + DOC_NAVY_ + ';color:#22d3ee;font-size:19px;font-weight:bold">PE</div>';
  var badgeText, badgeColor, badgeBg;
  if (type === 'receipt') { badgeText = 'PAID IN FULL'; badgeColor = DOC_GREEN_; badgeBg = '#e6f6f1'; }
  else if (type === 'invoice') { badgeText = 'PAYMENT DUE'; badgeColor = '#b45309'; badgeBg = '#fff1db'; }
  else { badgeText = 'AWAITING YOUR APPROVAL'; badgeColor = DOC_BLUE_; badgeBg = '#e8f0fd'; }
  var badge = '<span style="display:inline-block;padding:5px 12px;border-radius:20px;font-size:7.5px;font-weight:bold;letter-spacing:1.1px;color:' + badgeColor + ';background:' + badgeBg + '">' + badgeText + '</span>';
  var masthead =
    '<table width="100%" cellspacing="0" cellpadding="0" style="margin-top:20px"><tr>' +
    '<td style="vertical-align:middle"><table cellspacing="0" cellpadding="0"><tr><td style="vertical-align:middle;padding-right:13px">' + logoCell + '</td>' +
    '<td style="vertical-align:middle"><div style="font-size:19px;font-weight:bold;color:' + DOC_NAVY_ + ';letter-spacing:-0.3px">' + escHtml_(brandName) + '</div>' +
    '<div style="font-size:7.5px;letter-spacing:1.6px;color:' + DOC_CYAN_ + ';margin-top:3px;text-transform:uppercase;font-weight:bold">Practical business software</div>' +
    (contact ? '<div style="font-size:8px;color:' + DOC_MUTED_ + ';margin-top:5px">' + contact + '</div>' : '') + '</td></tr></table></td>' +
    '<td style="text-align:right;vertical-align:middle"><div style="font-size:8px;letter-spacing:1.6px;color:' + DOC_MUTED_ + ';font-weight:bold">' + kicker + '</div>' +
    '<div style="font-size:30px;font-weight:bold;color:' + DOC_NAVY_ + ';letter-spacing:2px;margin:3px 0 4px">' + title + '</div>' +
    '<div style="font-size:10px;font-weight:bold;color:' + accent + ';margin-bottom:7px">No. ' + escHtml_(id) + '</div>' + badge + '</td></tr></table>';

  // ---- customer | details | amount hero
  function metaRow(label, value) {
    return '<tr><td style="padding:4px 0;font-size:8.5px;color:' + DOC_MUTED_ + ';border-bottom:1px solid ' + DOC_LINE_ + '">' + label + '</td><td style="padding:4px 0;font-size:8.5px;font-weight:bold;color:' + DOC_INK_ + ';text-align:right;border-bottom:1px solid ' + DOC_LINE_ + '">' + value + '</td></tr>';
  }
  var meta = metaRow('Issue date', escHtml_(formatDate_(issued)));
  if (type === 'quotation') meta += metaRow('Valid until', escHtml_(validUntil));
  if (type === 'invoice') meta += metaRow('Quotation ref.', escHtml_(quote.Quote_ID)) + metaRow('Pay by', escHtml_(payBy));
  if (type === 'receipt') meta += metaRow('Invoice no.', escHtml_(quote.Invoice_No || 'INV-' + quote.Quote_ID)) + metaRow('Quotation ref.', escHtml_(quote.Quote_ID));
  if (type === 'quotation' && quote.Request_Reference) meta += metaRow('Your request', escHtml_(quote.Request_Reference));
  var heroLabel = type === 'receipt' ? 'AMOUNT PAID' : (type === 'invoice' ? 'AMOUNT DUE' : 'QUOTATION TOTAL');
  var heroValue = type === 'receipt' ? paidAmount : total;
  var heroNote = type === 'receipt' ? escHtml_(info.method || 'Payment') + ' · ' + escHtml_(formatDate_(info.paymentDate || issued)) + (info.reference ? '<br>Ref: ' + escHtml_(info.reference) : '')
    : (type === 'invoice' ? 'Please pay by ' + escHtml_(payBy) : 'Valid until ' + escHtml_(validUntil));
  var summary =
    '<table width="100%" cellspacing="0" cellpadding="0" style="margin-top:22px"><tr>' +
    '<td width="31%" style="vertical-align:top;padding-right:12px"><div style="font-size:7.5px;letter-spacing:1.3px;color:' + DOC_MUTED_ + ';font-weight:bold;margin-bottom:7px">' + (type === 'receipt' ? 'RECEIVED FROM' : 'PREPARED FOR') + '</div>' +
    '<div style="font-size:13px;font-weight:bold;color:' + DOC_INK_ + '">' + escHtml_(quote.Customer_Name || '') + '</div>' +
    '<div style="font-size:9px;line-height:1.7;color:#586b81;margin-top:3px">' + [quote.Customer_Company, quote.Customer_Email, quote.Customer_Phone].filter(Boolean).map(escHtml_).join('<br>') + '</div></td>' +
    '<td width="33%" style="vertical-align:top;padding-right:12px"><table width="100%" cellspacing="0" cellpadding="0">' + meta + '</table></td>' +
    '<td width="36%" style="vertical-align:middle;background:' + heroBg + ';border-radius:12px;padding:14px 16px"><div style="font-size:7.5px;letter-spacing:1.5px;color:#9fe7f3;font-weight:bold">' + heroLabel + '</div>' +
    '<div style="font-size:23px;font-weight:bold;color:#ffffff;margin:4px 0 5px;white-space:nowrap">' + money(heroValue) + '</div>' +
    '<div style="font-size:8.5px;color:#d3e1f2;line-height:1.5">' + heroNote + '</div></td></tr></table>';

  // ---- line items
  var rows = lines.map(function (line, i) {
    var amount = amountNumber_(line.amount == null ? Number(line.quantity || 0) * Number(line.unitPrice || 0) : line.amount);
    return '<tr><td style="padding:11px 8px 11px 4px;font-size:8.5px;color:#9aa8ba;border-bottom:1px solid ' + DOC_LINE_ + ';width:22px">' + (i + 1) + '</td>' +
      '<td style="padding:11px 8px;font-size:10px;color:' + DOC_INK_ + ';border-bottom:1px solid ' + DOC_LINE_ + ';line-height:1.45;font-weight:bold">' + escHtml_(line.description) +
        (line.note ? '<div style="font-size:8.5px;font-weight:normal;color:' + DOC_MUTED_ + ';margin-top:3px;line-height:1.5">' + escHtml_(line.note).replace(/\n/g, '<br>') + '</div>' : '') + '</td>' +
      '<td style="padding:11px 8px;font-size:9.5px;text-align:center;color:#46586f;border-bottom:1px solid ' + DOC_LINE_ + '">' + Number(line.quantity) + '</td>' +
      '<td style="padding:11px 8px;font-size:9.5px;text-align:right;color:#46586f;border-bottom:1px solid ' + DOC_LINE_ + ';white-space:nowrap">' + money(line.unitPrice) + '</td>' +
      '<td style="padding:11px 4px 11px 8px;font-size:10px;text-align:right;font-weight:bold;color:' + DOC_INK_ + ';border-bottom:1px solid ' + DOC_LINE_ + ';white-space:nowrap">' + money(amount) + '</td></tr>';
  }).join('');
  var th = 'padding:9px 8px;font-size:7.5px;letter-spacing:1px;text-transform:uppercase;color:' + DOC_NAVY_ + ';background:#eef3fa;border-top:2px solid ' + DOC_NAVY_ + ';font-weight:bold;';
  var items =
    '<table width="100%" cellspacing="0" cellpadding="0" style="margin-top:24px;border-collapse:collapse"><thead><tr>' +
    '<th style="' + th + 'text-align:left">#</th><th style="' + th + 'text-align:left">Item / service</th><th style="' + th + 'text-align:center">Qty</th><th style="' + th + 'text-align:right">Unit price</th><th style="' + th + 'text-align:right">Amount</th></tr></thead><tbody>' + rows + '</tbody></table>';

  // ---- totals
  function totalRow(label, value, strong) {
    return '<tr><td style="padding:6px 0;font-size:9px;color:' + (strong ? DOC_NAVY_ : DOC_MUTED_) + ';' + (strong ? 'font-weight:bold;' : '') + '">' + label + '</td><td style="padding:6px 0;font-size:' + (strong ? '14' : '9.5') + 'px;text-align:right;color:' + DOC_INK_ + ';' + (strong ? 'font-weight:bold;color:' + accent + ';' : '') + '">' + value + '</td></tr>';
  }
  var discount = amountNumber_(quote.Discount_Amount);
  var totalsInner = totalRow('Subtotal', money(amountNumber_(quote.Subtotal))) + (discount > 0 ? totalRow('Discount' + (quote.Discount_Reason ? ' (' + escHtml_(quote.Discount_Reason) + ')' : ''), '− ' + money(discount)) : '');
  totalsInner += '<tr><td colspan="2" style="border-top:2px solid ' + DOC_NAVY_ + ';padding:0"></td></tr>';
  if (type === 'receipt') totalsInner += totalRow('Invoice total', money(total)) + totalRow('Paid', money(paidAmount)) + totalRow('Balance', money(Math.max(0, total - paidAmount)), true);
  else totalsInner += totalRow(type === 'invoice' ? 'Amount due' : 'Total', money(total), true);
  var totals = '<table width="100%" cellspacing="0" cellpadding="0" style="margin-top:10px"><tr><td></td><td width="42%" style="padding:2px 4px">' + '<table width="100%" cellspacing="0" cellpadding="0">' + totalsInner + '</table></td></tr></table>';

  // ---- next steps (quotation) / notes / payment / link
  var steps = '';
  if (type === 'quotation') {
    function stepCell(n, head, text) {
      return '<td width="33%" style="vertical-align:top;padding:12px 13px;background:#f5f8fc;border:1px solid ' + DOC_LINE_ + '"><div style="font-size:9px;font-weight:bold;color:' + DOC_NAVY_ + '"><span style="display:inline-block;width:16px;height:16px;line-height:16px;text-align:center;border-radius:8px;background:' + DOC_BLUE_ + ';color:#ffffff;font-size:8px;margin-right:6px">' + n + '</span>' + head + '</div><div style="font-size:8.5px;line-height:1.55;color:#5a6e86;margin-top:5px">' + text + '</div></td>';
    }
    steps = '<table width="100%" cellspacing="0" cellpadding="0" style="margin-top:20px"><tr><td colspan="3" style="font-size:7.5px;letter-spacing:1.3px;color:' + DOC_MUTED_ + ';font-weight:bold;padding-bottom:7px">HOW TO PROCEED</td></tr><tr>' +
      stepCell(1, 'Accept', 'Open your private link below and accept the quotation.') + stepCell(2, 'Receive invoice', 'Your invoice is issued instantly with payment options.') + stepCell(3, 'Pay &amp; get receipt', 'Pay by DuitNow QR or online banking. Your receipt follows.') + '</tr></table>';
  }
  var notes = quote.Notes ? '<table width="100%" cellspacing="0" cellpadding="0" style="margin-top:16px"><tr><td style="padding:11px 14px;background:#f5f8fc;border-left:3px solid ' + DOC_CYAN_ + ';font-size:9px;line-height:1.6;color:#4d6077"><div style="font-size:7.5px;letter-spacing:1.2px;font-weight:bold;color:' + DOC_MUTED_ + ';margin-bottom:4px">NOTES</div>' + escHtml_(quote.Notes).replace(/\n/g, '<br>') + '</td></tr></table>' : '';
  var payBlock = type === 'invoice' ? invoicePaymentBlock_(quote) : '';
  var cta = liveLinkBlock_(quote, type);

  var closing = type === 'quotation' ? 'This proposal is valid until ' + escHtml_(validUntil) + '. Accepting it online confirms the scope and total above.'
    : (type === 'invoice' ? 'Please pay by the date shown. Your receipt is issued as soon as payment is confirmed.' : 'Please keep this receipt for your records.');
  var thanks = type === 'receipt' ? 'Thank you for your payment, and for doing business with us.' : 'Thank you for doing business with us.';
  var thankBlock = '<table width="100%" cellspacing="0" cellpadding="0" style="margin-top:24px"><tr><td style="text-align:center;padding:16px 14px;background:' + heroBg + ';border-radius:10px"><div style="font-size:13px;font-weight:bold;color:#ffffff">' + thanks + '</div><div style="font-size:8.5px;color:#b9d3ea;margin-top:4px">We appreciate your trust in ' + escHtml_(brandName) + ' and look forward to serving you again.</div></td></tr></table>';
  var footer = thankBlock +
    '<table width="100%" cellspacing="0" cellpadding="0" style="margin-top:14px"><tr>' +
    '<td style="padding-top:4px;font-size:8px;color:#8593a6;line-height:1.6"><strong style="color:#334b65">' + escHtml_(brandName) + '</strong>' + (company.location ? ' &nbsp;·&nbsp; ' + escHtml_(company.location) : '') + '<br>' + closing + '</td></tr></table>';

  var html = '<!doctype html><html><head><meta charset="utf-8"><style>@page{size:A4;margin:10mm 13mm 12mm}*{box-sizing:border-box}body{margin:0;font-family:Arial,Helvetica,sans-serif;font-size:10px;color:' + DOC_INK_ + ';-webkit-print-color-adjust:exact;print-color-adjust:exact}table{border-collapse:separate}</style></head><body>' +
    bar + masthead + summary + items + totals + steps + payBlock + cta + notes + footer + '</body></html>';
  var prefix = type === 'invoice' ? 'Invoice-' : (type === 'receipt' ? 'Receipt-' : 'Quotation-');
  return HtmlService.createHtmlOutput(html).getAs(MimeType.PDF).setName('ProEase-' + prefix + id + '.pdf');
}

/** One button-style link (no raw URL shown) to the customer's private page. */
function liveLinkBlock_(quote, type) {
  var link = quoteLiveLink_(quote);
  if (!link) return '';
  var label = type === 'receipt' ? 'View your receipt online'
    : (type === 'invoice' ? 'View invoice &amp; pay online' : 'Accept this quotation online');
  return '<table width="100%" cellspacing="0" cellpadding="0" style="margin-top:18px;background:#eef6fd;border:1px solid #cfe2f5;border-radius:10px"><tr>' +
    '<td style="padding:13px 16px;vertical-align:middle"><div style="font-size:10px;font-weight:bold;color:' + DOC_NAVY_ + '">Your quotation, invoice and receipt in one link</div>' +
    '<div style="font-size:8.5px;color:#5a6e86;margin-top:3px">' + (type === 'quotation' ? 'Accept the quotation, get your invoice and pay securely, all from one page.' : 'See the status of every document and download them any time.') + '</div></td>' +
    '<td style="padding:13px 16px;text-align:right;vertical-align:middle;width:215px;white-space:nowrap"><a href="' + escHtml_(link) + '" style="display:inline-block;background:' + DOC_BLUE_ + ';color:#ffffff;text-decoration:none;font-weight:bold;font-size:10px;padding:10px 16px;border-radius:8px;white-space:nowrap">' + label + ' &rarr;</a></td></tr></table>';
}

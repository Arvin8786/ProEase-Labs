/* ProEase Labs - helpers for website/hand-added enquiries (Enquiries_&_Requests rows):
   "Send fill-up form" values, linked intake forms, and the Reply on WhatsApp link.
   Pure functions, no DOM: the admin console uses them and tools/test_intake.js tests them in Node. */
(function (root) {
  'use strict';

  // Sheets may show a leading apostrophe that protects text like "+60..." or "=...".
  function clean(v, max) {
    return String(v == null ? '' : v).replace(/^'(?=[=+\-@])/, '').replace(/[\u0000-\u001F]/g, ' ').trim().slice(0, max || 200);
  }
  function squash(v) { return String(v == null ? '' : v).toLowerCase().replace(/\+/g, 'plus').replace(/[^a-z0-9]+/g, ''); }

  /* choices: [{ slug, name }] as offered in the Send intake form (always includes 'custom').
     Matches the enquiry's Selected_Product to a choice by exact name or slug first, then ignoring
     case, spaces and punctuation ("FL by Muhd Isa" = "flbymuhdisa"). Anything else is Custom project. */
  function productSlugFor(selected, choices) {
    var list = Array.isArray(choices) ? choices : [];
    var raw = clean(selected, 200), lower = raw.toLowerCase(), flat = squash(raw);
    if (!flat || flat === 'customproject' || flat === 'custom') return 'custom';
    var exact = list.filter(function (c) { return String(c.name || '').trim().toLowerCase() === lower || String(c.slug || '').trim().toLowerCase() === lower; })[0];
    if (exact) return String(exact.slug).toLowerCase();
    var loose = list.filter(function (c) { return flat === squash(c.name) || flat === squash(c.slug); })[0];
    return loose ? String(loose.slug).toLowerCase() : 'custom';
  }

  function fromEnquiry(enquiry, choices) {
    var e = enquiry || {};
    var slug = productSlugFor(e.Selected_Product, choices);
    return {
      enquiryRef: clean(e.Reference, 40).toUpperCase(),
      customerName: clean(e.Name, 120),
      customerEmail: clean(e.Email, 160).toLowerCase(),
      customerPhone: clean(e.Phone_WhatsApp, 40),
      products: [slug],
      productMatched: slug !== 'custom' || /^custom/i.test(clean(e.Selected_Product)),
      selectedProduct: clean(e.Selected_Product, 120)
    };
  }

  /* Intake rows (from adminData) that came from this enquiry, newest first. */
  function intakesFor(reference, intakeRows) {
    var ref = clean(reference, 40).toUpperCase();
    if (!ref) return [];
    return (intakeRows || []).filter(function (r) { return clean(r.Enquiry_Ref, 40).toUpperCase() === ref; })
      .sort(function (a, b) { return String(b.Intake_ID).localeCompare(String(a.Intake_ID), 'en', { numeric: true }); });
  }

  /* WhatsApp number in wa.me form: digits only, Malaysian local numbers (01x...) get 60. '' if unusable. */
  function whatsappNumber(value) {
    var digits = String(value || '').replace(/\D/g, '');
    if (digits.indexOf('00') === 0) digits = digits.slice(2);
    else if (digits.indexOf('0') === 0) digits = '60' + digits.slice(1);
    else if (/^1\d{8,9}$/.test(digits)) digits = '60' + digits;
    return /^\d{8,15}$/.test(digits) ? digits : '';
  }

  /* Fallback when Company_Profile has no whatsapp_reply_message (same text as WHATSAPP_REPLY_DEFAULT_ in Code.gs). */
  var WHATSAPP_REPLY_DEFAULT = 'Hi {first_name}, thank you for contacting {brand} (ref {reference}). How can I help you?';

  function whatsappReplyText(enquiry, template, brand) {
    var e = enquiry || {}, name = clean(e.Name, 120);
    var values = { first_name: name.split(/\s+/)[0] || 'there', name: name || 'there', reference: clean(e.Reference, 40), brand: clean(brand, 80) || 'ProEase Labs' };
    var text = clean(template, 1000) || WHATSAPP_REPLY_DEFAULT;
    text = text.replace(/\{(first_name|name|reference|brand)\}/g, function (_, k) { return values[k]; });
    return text.replace(/\s*\(ref \)/, '').replace(/\s{2,}/g, ' ').trim();
  }

  /* wa.me link that opens a chat with the customer and the reply typed in. null when there is no usable number. */
  function whatsappReplyUrl(enquiry, template, brand) {
    var number = whatsappNumber(clean((enquiry || {}).Phone_WhatsApp, 40));
    if (!number) return null;
    return 'https://wa.me/' + number + '?text=' + encodeURIComponent(whatsappReplyText(enquiry, template, brand));
  }

  var api = { productSlugFor: productSlugFor, fromEnquiry: fromEnquiry, intakesFor: intakesFor, whatsappNumber: whatsappNumber, whatsappReplyText: whatsappReplyText, whatsappReplyUrl: whatsappReplyUrl, WHATSAPP_REPLY_DEFAULT: WHATSAPP_REPLY_DEFAULT };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IntakePrefill = api;
})(typeof window !== 'undefined' ? window : this);

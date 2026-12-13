/* ProEase Labs - turn a website enquiry (Enquiries_&_Requests row) into "Send intake form" values.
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

  var api = { productSlugFor: productSlugFor, fromEnquiry: fromEnquiry, intakesFor: intakesFor };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IntakePrefill = api;
})(typeof window !== 'undefined' ? window : this);

/*
 * CMS data layer: the Google Sheet is the only source for public content.
 * If the sheet endpoint is missing or unavailable, render an error state instead of sample data.
 */
(function () {
  var C = window.PROEASE_CONFIG;
  var CACHE_KEY = 'proease_content_v1', CACHE_MAX_MS = 14 * 24 * 3600 * 1000;

  // Keep prohibited competitor names out of every public text field, even if
  // they are accidentally added to the sheet. The sheet remains the source.
  function publicCopy(value) {
    if (typeof value === 'string') {
      return value
        // "an SAP environment" reads better as "an enterprise ERP environment".
        .replace(/\b(an?)\s+(?:S[A]P|Or[a]cle)\b/gi, function (m, art) { return (art.charAt(0) === 'A' ? 'An' : 'an') + ' enterprise ERP'; })
        .replace(/\bS[A]P\b/gi, 'enterprise platforms')
        .replace(/\bOr[a]cle\b/gi, 'enterprise platforms')
        // "SAP or Oracle" would otherwise read "enterprise platforms or enterprise platforms".
        .replace(/enterprise platforms((?:\s*(?:\/|or|and|,)\s*|\s+)enterprise platforms)+/gi, 'enterprise platforms')
        .replace(/\benterprise\s+enterprise (platforms|ERP)/gi, 'enterprise $1')
        // The sheet may already say "an enterprise platforms"; make it read naturally.
        .replace(/\b(an?)\s+enterprise platforms\b/gi, function (m, art) { return (art.charAt(0) === 'A' ? 'An' : 'an') + ' enterprise ERP'; })
        // A label or sentence that started with the name keeps its capital letter.
        .replace(/(^|[.!?:]\s+)enterprise (platforms|ERP)/g, function (m, pre, w) { return pre + 'Enterprise ' + w; });
    }
    if (Array.isArray(value)) return value.map(publicCopy);
    if (value && typeof value === 'object') {
      var out = {};
      Object.keys(value).forEach(function (key) { out[key] = publicCopy(value[key]); });
      return out;
    }
    return value;
  }

  function fetchJson(url, timeoutMs) {
    var ctrl = ('AbortController' in window) ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, timeoutMs || C.FETCH_TIMEOUT_MS) : null;
    return fetch(url, ctrl ? { signal: ctrl.signal } : {}).then(function (r) {
      if (timer) clearTimeout(timer);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }, function (e) { if (timer) clearTimeout(timer); throw e; });
  }

  function valid(d) { return d && d.ok !== false && d.company && Array.isArray(d.products); }

  function apiUrl(bust) {
    var u = C.API_URL;
    if (!u) return '';
    return u + (u.indexOf('?') > -1 ? '&' : '?') + (bust ? 'fresh=1&' : '') + '_=' + Date.now();
  }

  var Data = {
    state: { company: {}, products: [], websiteFeatures: [], inquiryCategories: [], source: 'none' },
    _sig: '',

    apply: function (d, source) {
      Data.state = {
        company: publicCopy(d.company || {}),
        products: publicCopy(d.products || []),
        websiteFeatures: publicCopy(d.websiteFeatures || []),
        inquiryCategories: publicCopy(d.inquiryCategories || []),
        source: source
      };
      Data._sig = JSON.stringify([d.company, d.products, d.websiteFeatures]);
    },

    /** Last good sheet response saved in this browser, so repeat visits paint instantly. */
    loadCached: function () {
      try {
        var raw = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
        if (!raw || !valid(raw.d) || Date.now() - raw.t > CACHE_MAX_MS) return false;
        Data.apply(raw.d, 'cache');
        return true;
      } catch (e) { return false; }
    },
    saveCache: function (d) {
      try { localStorage.setItem(CACHE_KEY, JSON.stringify({ t: Date.now(), d: d })); } catch (e) { /* storage full or blocked */ }
    },

    /** Loads current content from the sheet-backed Apps Script endpoint (uses the server cache; one retry). */
    load: function () {
      if (!C.API_URL) return Promise.reject(new Error('The Google Sheet connection is not configured.'));
      function once() {
        return fetchJson(apiUrl(false)).then(function (d) {
          if (!valid(d)) throw new Error('The Google Sheet returned an invalid content response.');
          Data.apply(d, 'sheet'); Data.saveCache(d);
          return true;
        });
      }
      return once().catch(function () { return new Promise(function (r) { setTimeout(r, 800); }).then(once); });
    },

    refresh: function (onUpdate, bust) {
      if (!C.API_URL) return Promise.resolve(false);
      return fetchJson(apiUrl(bust)).then(function (d) {
        if (!valid(d)) throw new Error('Bad CMS payload');
        Data.saveCache(d);
        var sig = JSON.stringify([d.company, d.products, d.websiteFeatures]);
        if (sig !== Data._sig) {
          Data.apply(d, 'sheet');
          if (onUpdate) onUpdate();
          return true;
        }
        return false;
      }).catch(function (e) {
        if (window.console) console.warn('[ProEase] Google Sheet refresh failed:', e && e.message);
        return false;
      });
    },

    co: function (key, dflt) {
      var v = Data.state.company[key];
      return (v == null || v === '') ? (dflt == null ? '' : dflt) : v;
    },
    suite: function () { return Data.state.products.filter(function (p) { return /suite/i.test(p.Category); }); },
    apps: function () { return Data.state.products.filter(function (p) { return !/suite/i.test(p.Category); }); },
    product: function (slug) {
      return Data.state.products.filter(function (p) { return p.Slug === slug; })[0] || null;
    },
    tiers: function (p) {
      var out = [];
      for (var i = 1; i <= 6; i++) {
        var name = p['Tier' + i + '_Name'];
        if (!name) continue;
        out.push({
          n: i,
          name: name,
          price: p['Tier' + i + '_Price'] || '',
          billing: p['Tier' + i + '_Billing'] || '',
          features: U.list(p['Tier' + i + '_Features']),
          cta: p['Tier' + i + '_CTA'] || 'Enquire',
          url: U.safeUrl(p['Tier' + i + '_Checkout_URL']),
          badge: p['Tier' + i + '_Badge'] || '',
          inquiry: p['Tier' + i + '_Inquiry_Type'] || p.Default_Inquiry_Type || ''
        });
      }
      return out;
    },
    categories: function () {
      return Data.state.inquiryCategories || [];
    },
    websiteFeatures: function () {
      return Data.state.websiteFeatures || [];
    },
    whatsapp: function (text) {
      return U.waLink(Data.co('whatsapp_number'), text || Data.co('whatsapp_default_message'));
    }
  };

  window.Data = Data;
})();

/* ProEase Labs admin – "BijakLearn Junior" tab.
 * Loads the BijakLearn Junior admin console only when the owner opens this tab, and gives it a request function
 * that goes through this site's Apps Script (adminBijakCall). The ProEase Labs owner session is the only key the
 * browser holds; the signed hop to BijakLearn happens on the server (apps-script/BijakLearn.gs). */
(function () {
  'use strict';
  var BUNDLE = './assets/bijak-admin/bijak-admin.js?v=20261213c';
  var host, statusEl, emptyEl, reloadBtn, mounted = null, loading = null, checking = false;

  function admin() { return window.ProEaseAdmin; }
  function el(id) { return document.getElementById(id); }
  function clean(message) { return String(message || 'BijakLearn Junior did not answer.').replace(/^\[LABS_BRIDGE_[A-Z]+\]\s*/, ''); }

  function setStatus(text, tone) {
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.className = 'bijak-status' + (tone ? ' ' + tone : '');
  }
  function showEmpty(title, body, steps) {
    if (!emptyEl) return;
    emptyEl.hidden = false;
    emptyEl.innerHTML = '';
    var h = document.createElement('h3'); h.textContent = title; emptyEl.appendChild(h);
    var p = document.createElement('p'); p.textContent = body; emptyEl.appendChild(p);
    if (steps && steps.length) {
      var ol = document.createElement('ol');
      steps.forEach(function (s) { var li = document.createElement('li'); li.textContent = s; ol.appendChild(li); });
      emptyEl.appendChild(ol);
    }
  }

  function loadBundle() {
    if (window.BijakLabsAdmin) return Promise.resolve(window.BijakLabsAdmin);
    if (loading) return loading;
    loading = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = BUNDLE; s.async = true;
      s.onload = function () { window.BijakLabsAdmin ? resolve(window.BijakLabsAdmin) : reject(new Error('The BijakLearn Junior console did not load.')); };
      s.onerror = function () { loading = null; s.remove(); reject(new Error('The BijakLearn Junior console could not be downloaded. Check your connection and press Reload.')); };
      document.head.appendChild(s);
    });
    return loading;
  }

  function request(method) {
    var args = Array.prototype.slice.call(arguments, 1);
    return admin().post('adminBijakCall', { method: method, args: args })
      .then(function (r) { return r.value; }, function (err) { throw new Error(clean(err && err.message)); });
  }

  function open() {
    if (!host || !admin() || !admin().isOwner() || mounted || checking) return;
    checking = true;
    emptyEl.hidden = true;
    setStatus('Connecting…', 'busy');
    admin().post('adminBijakStatus', {})
      .then(function (r) {
        if (!r.admin) throw new Error('BijakLearn answered, but its owner account (ACCOUNT_ADMIN_GOOGLE_SUB) is not set, so admin actions would be refused.');
        return loadBundle();
      })
      .then(function (lib) {
        mounted = lib.mount(host, { request: request });
        host.hidden = false;
        setStatus('Connected', 'ok');
      })
      .catch(function (err) {
        var msg = clean(err && err.message);
        setStatus('Not connected', 'error');
        var raw = String(err && err.message);
        if (/Unknown admin action|not connected yet|LABS_BRIDGE_OFF|not set up in BijakLearn/i.test(raw)) {
          var steps = [
            'In this Google Sheet: ProEase CMS > BijakLearn Junior: connect. Copy the key it shows.',
            'In BijakLearn Junior\'s Apps Script: Project Settings > Script Properties > add LABS_BRIDGE_SECRET with that key, add LabsBridge.gs, and deploy.',
            'Come back here and press Reload.'
          ];
          if (/Unknown admin action/i.test(raw)) steps.unshift('In this sheet\'s Apps Script: add BijakLearn.gs and the updated Code.gs, then deploy a new version.');
          showEmpty('Connect BijakLearn Junior', 'The BijakLearn Junior console opens here once the two Apps Script projects share a connection key.', steps);
        } else {
          showEmpty('BijakLearn Junior is not reachable', msg + ' Nothing was changed.', null);
        }
      })
      .then(function () { checking = false; });
  }

  function close() {
    if (mounted) { try { mounted.unmount(); } catch (ignore) {} mounted = null; }
    if (host) host.hidden = true;
    setStatus('Not loaded', '');
  }

  document.addEventListener('DOMContentLoaded', function () {
    host = el('bijak-admin-host'); statusEl = el('bijak-status'); emptyEl = el('bijak-empty'); reloadBtn = el('bijak-reload');
    if (reloadBtn) reloadBtn.addEventListener('click', function () { close(); open(); });
  });
  document.addEventListener('proease:view', function (ev) { if (ev.detail && ev.detail.view === 'bijak') open(); });
  document.addEventListener('proease:signout', close);
})();

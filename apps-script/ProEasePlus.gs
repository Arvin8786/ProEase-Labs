/**
 * ProEase Labs <-> ProEase+ (the ERP).
 * Client companies in ProEase+, their superadmins and their master file are set up only from here.
 * The browser holds only the ProEase Labs owner session; this script signs each call to ProEase+ with a shared key
 * (HMAC-SHA256), kept in Script Properties as PROEASE_PLUS_BRIDGE_SECRET and in Render as LABS_BRIDGE_SECRET.
 *
 * Script Properties:
 *   PROEASE_PLUS_BRIDGE_SECRET  made by the menu item "ProEase+: connect" (64 letters and digits)
 *   PROEASE_PLUS_API_URL        optional; the ProEase+ address, for example https://proease-plus.onrender.com
 */

var PLUS_ADMIN_ACTIONS_ = ['adminPlusStatus', 'adminPlusCall'];
var PLUS_DEFAULT_URL_ = 'https://proease-plus.onrender.com';
// Only these ProEase+ methods can be called from the admin console.
var PLUS_METHODS_ = ['listCompanies', 'createCompany', 'addSuperadmin', 'masterTemplate', 'masterPreview', 'masterApply', 'masterStatus'];

function plusAdminAction_(body) {
  if (body.action === 'adminPlusStatus') {
    var health = plusSignedCall_('health', {});
    return { ok: true, connected: true, time: health && health.time || '' };
  }
  var method = String(body.method || '');
  if (PLUS_METHODS_.indexOf(method) === -1) return { ok: false, error: 'PLUS_BAD_METHOD', message: 'That ProEase+ action is not allowed.' };
  var args = body.args && typeof body.args === 'object' && !Array.isArray(body.args) ? body.args : {};
  return { ok: true, value: plusSignedCall_(method, args) };
}

function plusSecret_() {
  return String(PropertiesService.getScriptProperties().getProperty('PROEASE_PLUS_BRIDGE_SECRET') || '').trim().toLowerCase();
}

function plusUrl_() {
  var base = String(PropertiesService.getScriptProperties().getProperty('PROEASE_PLUS_API_URL') || '').trim() || PLUS_DEFAULT_URL_;
  return base.replace(/\/+$/, '').replace(/\/api\/labs\/bridge$/, '') + '/api/labs/bridge';
}

function plusHex_(bytes) {
  return bytes.map(function (b) { var h = ((b + 256) % 256).toString(16); return h.length === 1 ? '0' + h : h; }).join('');
}

function plusSignedCall_(method, args) {
  var secret = plusSecret_();
  if (!/^[0-9a-f]{64}$/.test(secret)) throw new Error('ProEase+ is not connected yet. Use ProEase CMS > ProEase+: connect.');
  var ts = Date.now();
  var nonce = plusHex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, Utilities.getUuid() + Utilities.getUuid())).slice(0, 48);
  var argsJson = JSON.stringify([args || {}]);
  var sig = plusHex_(Utilities.computeHmacSha256Signature(['v1', ts, nonce, method, argsJson].join('\n'), secret));
  var res;
  try {
    res = UrlFetchApp.fetch(plusUrl_(), {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify({ v: 1, ts: ts, nonce: nonce, method: method, argsJson: argsJson, sig: sig }),
      muteHttpExceptions: true,
      followRedirects: false
    });
  } catch (err) {
    throw new Error('ProEase+ did not answer. On the free Render plan it can take up to a minute to wake up, so try again shortly.');
  }
  var code = res.getResponseCode();
  var parsed;
  try { parsed = JSON.parse(res.getContentText()); } catch (e) {
    throw new Error(code === 404 ? 'ProEase+ does not have the ProEase Labs connection yet. Deploy the latest ProEase+ on Render.' : 'ProEase+ did not answer (HTTP ' + code + ').');
  }
  if (!parsed || parsed.ok !== true) throw new Error(String(parsed && parsed.error || 'The ProEase+ request failed (HTTP ' + code + ').'));
  return parsed.value;
}

/** Run from the ProEase CMS menu. Makes the shared key (or shows the current one) for pasting into Render. */
function configureProEasePlusBridge() {
  var ui = SpreadsheetApp.getUi();
  var props = PropertiesService.getScriptProperties();
  var secret = plusSecret_();
  if (/^[0-9a-f]{64}$/.test(secret)) {
    var again = ui.alert('ProEase+ connection', 'A connection key already exists. Make a new one? (The old key stops working; you must paste the new key into Render too.)', ui.ButtonSet.YES_NO);
    if (again !== ui.Button.YES) {
      ui.alert('ProEase+ connection', 'Current key (in Render > proease-plus > Environment it is LABS_BRIDGE_SECRET):\n\n' + secret, ui.ButtonSet.OK);
      return;
    }
  }
  secret = plusHex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, Utilities.getUuid() + Utilities.getUuid() + Date.now()));
  props.setProperty('PROEASE_PLUS_BRIDGE_SECRET', secret);
  ui.alert('ProEase+ connection', 'New key saved here. Now open Render > proease-plus > Environment and add\n\nLABS_BRIDGE_SECRET = ' + secret + '\n\nSave (Render restarts ProEase+), then open the ProEase+ tab in /admin.html. Do not share this key.\n\nIf ProEase+ is not at ' + PLUS_DEFAULT_URL_ + ', also add the Script Property PROEASE_PLUS_API_URL here with its address.', ui.ButtonSet.OK);
}

/** Run from the menu after both sides are set up: checks the signed connection without changing anything. */
function checkProEasePlusBridge() {
  var message;
  try {
    plusSignedCall_('health', {});
    message = 'Connected. ProEase+ accepts signed requests from ProEase Labs.';
  } catch (err) { message = 'Not connected: ' + String(err && err.message || err); }
  try { SpreadsheetApp.getUi().alert(message); } catch (ignore) { Logger.log(message); }
}

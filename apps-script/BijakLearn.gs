/**
 * ProEase Labs – BijakLearn Junior tab
 * ------------------------------------
 * The BijakLearn Junior admin console now lives in this admin, under the "BijakLearn Junior" tab.
 * The browser never talks to BijakLearn directly. Each action goes:
 *   admin.html (owner session) -> this script (adminBijakCall) -> BijakLearn's Apps Script (method labsBridge)
 * and is signed with HMAC-SHA256 using LABS_BRIDGE_SECRET, a Script Property kept in BOTH Apps Script projects.
 * BijakLearn checks the signature, a 5-minute time window, a one-time nonce and its own list of admin methods,
 * then runs the call as the BijakLearn Team owner. Nothing secret is stored in either repository or the browser.
 *
 * Setup: ProEase CMS menu -> "BijakLearn Junior: connect", or run configureBijakBridge() in the editor.
 * Optional Script Property BIJAK_API_URL overrides the BijakLearn web app URL below.
 */

var BIJAK_ADMIN_ACTIONS_ = ['adminBijakCall', 'adminBijakStatus'];
// The public BijakLearn Junior web app URL (it is already public in the app's own code).
var BIJAK_DEFAULT_API_URL_ = 'https://script.google.com/macros/s/AKfycbyPJHxkj9PSkvs1-KYLZoTaF7DXCjt_vKzFJwyWwwBBNcrtjEkYQg5rhzlwrqqDyC1u/exec';

function bijakAdminAction_(body) {
  if (body.action === 'adminBijakStatus') {
    var health = bijakSignedCall_('health', []);
    return { ok: true, connected: true, admin: !!(health && health.admin) };
  }
  var method = String(body.method || '');
  if (!/^[A-Za-z]{2,60}$/.test(method)) return { ok: false, error: 'BIJAK_BAD_METHOD' };
  var args = Array.isArray(body.args) ? body.args : [];
  return { ok: true, value: bijakSignedCall_(method, args) };
}

function bijakSecret_() {
  return String(PropertiesService.getScriptProperties().getProperty('LABS_BRIDGE_SECRET') || '').trim();
}

function bijakHex_(bytes) {
  return bytes.map(function (b) { return ((b + 256) % 256).toString(16); }).map(function (h) { return h.length === 1 ? '0' + h : h; }).join('');
}

function bijakSignedCall_(method, args) {
  var secret = bijakSecret_();
  if (!/^[0-9a-f]{64}$/.test(secret)) throw new Error('BijakLearn Junior is not connected yet. Use ProEase CMS > BijakLearn Junior: connect.');
  var ts = Date.now();
  var nonce = bijakHex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, Utilities.getUuid() + Utilities.getUuid())).slice(0, 48);
  var argsJson = JSON.stringify(args || []);
  var sig = bijakHex_(Utilities.computeHmacSha256Signature(['v1', ts, nonce, method, argsJson].join('\n'), secret));
  var url = String(PropertiesService.getScriptProperties().getProperty('BIJAK_API_URL') || '').trim() || BIJAK_DEFAULT_API_URL_;
  var res = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'text/plain;charset=UTF-8',
    payload: JSON.stringify({ service: 'bijak-account-v1', method: 'labsBridge', args: [{ v: 1, ts: ts, nonce: nonce, method: method, argsJson: argsJson, sig: sig }] }),
    muteHttpExceptions: true,
    followRedirects: true
  });
  var code = res.getResponseCode();
  var parsed;
  try { parsed = JSON.parse(res.getContentText()); } catch (e) { throw new Error('BijakLearn Junior did not answer (HTTP ' + code + ').'); }
  if (!parsed || parsed.ok !== true) throw new Error(String(parsed && parsed.error || 'BijakLearn Junior request failed'));
  return parsed.value;
}

/** Run from the ProEase CMS menu. Creates the shared secret (or shows the current one) for pasting into BijakLearn. */
function configureBijakBridge() {
  var ui = SpreadsheetApp.getUi();
  var props = PropertiesService.getScriptProperties();
  var secret = bijakSecret_();
  if (/^[0-9a-f]{64}$/.test(secret)) {
    var again = ui.alert('BijakLearn Junior connection', 'A connection key already exists. Make a new one? (The old key stops working; you must paste the new key into BijakLearn too.)', ui.ButtonSet.YES_NO);
    if (again !== ui.Button.YES) {
      ui.alert('BijakLearn Junior connection', 'Current key (paste it in BijakLearn\'s Apps Script > Project Settings > Script Properties as LABS_BRIDGE_SECRET):\n\n' + secret, ui.ButtonSet.OK);
      return;
    }
  }
  secret = bijakHex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, Utilities.getUuid() + Utilities.getUuid() + Date.now()));
  props.setProperty('LABS_BRIDGE_SECRET', secret);
  ui.alert('BijakLearn Junior connection', 'New key saved here. Now open BijakLearn\'s Apps Script > Project Settings > Script Properties and add\n\nLABS_BRIDGE_SECRET = ' + secret + '\n\nThen deploy BijakLearn and open the BijakLearn Junior tab in /admin.html. Do not share this key.', ui.ButtonSet.OK);
}

/** Run from the menu after both sides are set up: checks the signed connection without changing anything. */
function checkBijakBridge() {
  var message;
  try {
    var health = bijakSignedCall_('health', []);
    message = health && health.admin ? 'Connected. BijakLearn Junior accepts signed requests from ProEase Labs.' : 'Connected, but BijakLearn has no ACCOUNT_ADMIN_GOOGLE_SUB set, so admin actions will be refused.';
  } catch (err) { message = 'Not connected: ' + String(err && err.message || err); }
  try { SpreadsheetApp.getUi().alert(message); } catch (ignore) { Logger.log(message); }
}

// Node harness for the BijakLearn Junior tab: the owner-only actions and the signed call to BijakLearn's Apps Script.
// Runs apps-script/*.gs against in-memory Google service mocks. BijakLearn is played by a verifier that checks the
// signature exactly the way BijakLearn-Junior-Render/apps-script/LabsBridge.gs does.
// Run: node tools/test_bijak.js
const fs = require('fs'), vm = require('vm'), crypto = require('crypto'), assert = require('assert');
const root = __dirname + '/../apps-script/';
const props = {}, cacheStore = new Map(), fetches = [], rows = {};
const SECRET = crypto.randomBytes(32).toString('hex');
let bijakAnswer = (env) => ({ ok: true, value: env.method === 'health' ? { ok: true, bridge: 1, admin: true } : { method: env.method, args: JSON.parse(env.argsJson) } });

function sheet(name) {
  const s = rows[name] || (rows[name] = []);
  return { getLastRow: () => s.length, getLastColumn: () => Math.max(0, ...s.map(r => r.length)),
    getRange(r, c, nr = 1, nc = 1) { return { getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => { const v = (s[r - 1 + i] || [])[c - 1 + j]; return v === undefined ? '' : v; })), getDisplayValues() { return this.getValues().map(x => x.map(String)); }, setValues() { return this; }, setValue() { return this; } }; },
    getDataRange: () => ({ getDisplayValues: () => s.map(r => r.map(String)), getValues: () => s }), appendRow: r => s.push(r) };
}
const ctx = {
  console, Date, JSON, Math, Number, String, Array, Object, isFinite, isNaN, encodeURIComponent, Error, RegExp, parseInt,
  SpreadsheetApp: { getActiveSpreadsheet: () => ({ getSheetByName: n => (rows[n] ? sheet(n) : null), insertSheet: n => sheet(n) }) },
  LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
  CacheService: { getScriptCache: () => ({ get: k => (cacheStore.has(k) ? cacheStore.get(k) : null), put: (k, v) => cacheStore.set(k, String(v)), remove: k => cacheStore.delete(k), removeAll: ks => ks.forEach(k => cacheStore.delete(k)) }) },
  PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] || null, setProperty: (k, v) => props[k] = v, setProperties: o => Object.assign(props, o) }) },
  ContentService: { createTextOutput: t => ({ text: t, setMimeType() { return this; } }), MimeType: { JSON: 'json' } },
  Logger: { log() {} },
  UrlFetchApp: {
    fetch(url, opts) {
      fetches.push({ url, opts });
      const body = JSON.parse(opts.payload);
      assert.strictEqual(body.service, 'bijak-account-v1'); assert.strictEqual(body.method, 'labsBridge'); assert.strictEqual(body.args.length, 1);
      const env = body.args[0];
      // Same checks as LabsBridge.gs.
      let out;
      if (env.v !== 1 || !Number.isSafeInteger(env.ts) || !/^[0-9a-f]{32,64}$/.test(env.nonce) || typeof env.argsJson !== 'string' || !/^[0-9a-f]{64}$/.test(env.sig)) out = { ok: false, error: '[LABS_BRIDGE_DENIED] Invalid ProEase Labs request.' };
      else if (crypto.createHmac('sha256', SECRET).update(['v1', env.ts, env.nonce, env.method, env.argsJson].join('\n')).digest('hex') !== env.sig) out = { ok: false, error: '[LABS_BRIDGE_DENIED] The ProEase Labs signature did not match.' };
      else if (Math.abs(Date.now() - env.ts) > 300000) out = { ok: false, error: '[LABS_BRIDGE_DENIED] expired' };
      else out = bijakAnswer(env);
      return { getResponseCode: () => 200, getContentText: () => JSON.stringify(out) };
    }
  },
  Utilities: {
    getUuid: () => crypto.randomUUID(), base64Encode: b => Buffer.from(b).toString('base64'),
    base64EncodeWebSafe: b => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
    // Apps Script returns signed bytes (-128..127).
    computeHmacSha256Signature: (v, k) => [...crypto.createHmac('sha256', k).update(v).digest()].map(b => (b > 127 ? b - 256 : b)),
    computeDigest: (a, v) => [...crypto.createHash('sha256').update(String(v)).digest()].map(b => (b > 127 ? b - 256 : b)),
    DigestAlgorithm: { SHA_256: 1, MD5: 2 }, Charset: { UTF_8: 1 }
  }
};
vm.createContext(ctx);
['Seed.gs', 'Data.gs', 'Registry.gs', 'Code.gs', 'Documents.gs', 'Payments.gs', 'BijakLearn.gs'].forEach(f => vm.runInContext(fs.readFileSync(root + f, 'utf8'), ctx, { filename: f }));
const run = c => vm.runInContext(c, ctx);
const post = (obj) => JSON.parse(run('(function(o){return doPost({postData:{contents:JSON.stringify(o)},parameter:{}}).text})')(obj));
let pass = 0; const t = (name, fn) => { try { fn(); pass++; console.log('ok  ' + name); } catch (e) { console.log('FAIL ' + name + '\n   ' + (e && e.stack || e)); process.exitCode = 1; } };

const salt = 'salt-1'; props.ADMIN_PASSWORD_SALT = salt; props.ADMIN_SESSION_VERSION = 'v1';
props.ADMIN_PASSWORD_HASH = run('passwordHash_')('owner-password-123', salt);
const owner = post({ action: 'adminLogin', password: 'owner-password-123' }).token;
const wSalt = 'wsalt';
rows['Internal_Users'] = [run('SEED').userHeaders, ['U1', 'worker@proease.test', 'Wan', 'worker', 'Active', wSalt, run('passwordHash_')('worker-password-123', wSalt), 'FALSE', 'sv1', '', '', '']];
const worker = post({ action: 'workerLogin', email: 'worker@proease.test', password: 'worker-password-123' }).token;

t('owner and worker can sign in for the checks below', () => { assert.ok(owner); assert.ok(worker); });
t('not connected yet: a clear message and no call to BijakLearn', () => {
  const r = post({ action: 'adminBijakStatus', token: owner });
  assert.strictEqual(r.ok, false); assert.match(r.message, /not connected yet/); assert.strictEqual(fetches.length, 0);
});
props.LABS_BRIDGE_SECRET = SECRET;
t('status: signed health check reports connected', () => {
  const r = post({ action: 'adminBijakStatus', token: owner });
  assert.deepStrictEqual([r.ok, r.connected, r.admin], [true, true, true], JSON.stringify(r));
  assert.strictEqual(JSON.parse(fetches[0].opts.payload).args[0].method, 'health');
});
t('owner call: method and arguments reach BijakLearn signed, and the value comes back', () => {
  const r = post({ action: 'adminBijakCall', token: owner, method: 'setModulePolicy', args: ['study-library', { premium: false }] });
  assert.ok(r.ok, JSON.stringify(r));
  assert.deepStrictEqual(r.value, { method: 'setModulePolicy', args: ['study-library', { premium: false }] });
  const f = fetches[fetches.length - 1];
  assert.strictEqual(f.url, run('BIJAK_DEFAULT_API_URL_'));
  assert.strictEqual(f.opts.method, 'post'); assert.strictEqual(f.opts.followRedirects, true);
});
t('the Labs session token, password hash and secret never leave for BijakLearn', () => {
  const sent = fetches.map(f => f.opts.payload).join('\n');
  [owner, SECRET, props.ADMIN_PASSWORD_HASH].forEach(s => assert.ok(!sent.includes(s)));
});
t('every call gets a fresh nonce', () => {
  post({ action: 'adminBijakCall', token: owner, method: 'listEnrolments', args: [] });
  const nonces = fetches.map(f => JSON.parse(f.opts.payload).args[0].nonce);
  assert.strictEqual(new Set(nonces).size, nonces.length);
});
t('BIJAK_API_URL overrides the default address', () => {
  props.BIJAK_API_URL = 'https://script.google.com/macros/s/OTHER/exec';
  post({ action: 'adminBijakCall', token: owner, method: 'listEnrolments', args: [] });
  assert.strictEqual(fetches[fetches.length - 1].url, props.BIJAK_API_URL); delete props.BIJAK_API_URL;
});
t('a worker cannot use the tab: FORBIDDEN, and nothing is sent', () => {
  const n = fetches.length;
  ['adminBijakCall', 'adminBijakStatus'].forEach(action => assert.strictEqual(post({ action, token: worker, method: 'listEnrolments', args: [] }).error, 'FORBIDDEN'));
  assert.strictEqual(fetches.length, n);
});
t('no session or a made-up session: UNAUTHORIZED, and nothing is sent', () => {
  const n = fetches.length;
  assert.strictEqual(post({ action: 'adminBijakCall', method: 'listEnrolments', args: [] }).error, 'UNAUTHORIZED');
  assert.strictEqual(post({ action: 'adminBijakCall', token: 'x'.repeat(40), method: 'listEnrolments', args: [] }).error, 'UNAUTHORIZED');
  assert.strictEqual(fetches.length, n);
});
t('both actions are on the owner-only list', () => { ['adminBijakCall', 'adminBijakStatus'].forEach(a => assert.ok(run('ownerOnlyAction_')(a), a)); });
t('a bad method name is refused before anything is sent', () => {
  const n = fetches.length;
  const r = post({ action: 'adminBijakCall', token: owner, method: 'list Enrolments;', args: [] });
  assert.strictEqual(r.error, 'BIJAK_BAD_METHOD'); assert.strictEqual(fetches.length, n);
});
t('BijakLearn errors come back as the message, unchanged', () => {
  bijakAnswer = () => ({ ok: false, error: 'Not available from ProEase Labs: submitAttempt' });
  const r = post({ action: 'adminBijakCall', token: owner, method: 'submitAttempt', args: [] });
  assert.strictEqual(r.ok, false); assert.strictEqual(r.error, 'ADMIN_ACTION_FAILED'); assert.match(r.message, /Not available from ProEase Labs: submitAttempt/);
});
t('a wrong key is reported as a signature mismatch', () => {
  bijakAnswer = (env) => ({ ok: true, value: env.method });
  props.LABS_BRIDGE_SECRET = crypto.randomBytes(32).toString('hex');
  const r = post({ action: 'adminBijakCall', token: owner, method: 'listEnrolments', args: [] });
  assert.match(r.message, /signature did not match/); props.LABS_BRIDGE_SECRET = SECRET;
});
t('a non-JSON answer (BijakLearn down) gives a plain error', () => {
  const real = ctx.UrlFetchApp.fetch; ctx.UrlFetchApp.fetch = () => ({ getResponseCode: () => 500, getContentText: () => '<html>error</html>' });
  const r = post({ action: 'adminBijakCall', token: owner, method: 'listEnrolments', args: [] });
  ctx.UrlFetchApp.fetch = real; assert.match(r.message, /did not answer \(HTTP 500\)/);
});
console.log(pass + ' passed');

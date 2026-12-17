// A stand-in for the ProEase+ /api/labs/... routes, written from server/labs/{token,routes,provision,previews}.ts and
// docs/GO_LIVE.md in the ProEase_Plus repo (branch foundation). It exists so the Labs tests run against the REAL contract:
//   token       Bearer <payload>.<signature>, payload = base64url JSON { scope, companyId | labsProjectCode, issuedAt, expiresAt, nonce }
//               (epoch ms, nonce 16+ chars, used once, max 10 minutes), signature = base64url HMAC-SHA256 of the payload text
//   routes      POST company, GET templates (?include=files | ?id=), POST import/preview (multipart, previewId), POST import/apply
//               (JSON { previewId, confirm, allOrNothing }), GET import/report, POST company/status, GET company/summary
//   answers     400 / 401 / 403 / 404 / 409 (confirm_required, stale_preview, already_applied) / 413 / 422 (has_errors) with { error, code }
// SIGN-IN, SEATS AND PLAN (real contract, docs/GO_LIVE.md and server/labs/routes.ts at foundation ce757b4):
//   create      body may carry loginCode (4 to 10 letters/numbers, optional: made up when empty), seatLimit, extraSeats; first create is 201
//               { companyId, created, status, ownerStaffId, loginCode, ownerUsername, ownerActivation:{ code, expiresAt, url } };
//               a repeat is 200 { companyId, created:false, status, ownerStaffId, note } and NO link; a taken code is 409
//   restore     POST company/restore-owner, scope labs:restoreOwner, body { staffId? } -> { companyId, ownerStaffId, loginCode, ownerUsername,
//               ownerActivation:{ code, url } }; 404 no owner; 409 no free seat. The old link stops working.
//   entitlements POST company/entitlements, scope labs:entitlements, any of { tier, seatLimit, extraSeats, branchLimit, plan, modules } ->
//               { companyId, entitlements:{ tier, plan, modules, branchLimit, seatLimit, extraSeats, seatsUsed, seatsAllowed } }; 400 on a refused change
//   staff preview carries seats { allowed, used, adds, over }; excess is also a file error, so canApply is false
//   export      POST company/export, scope labs:export, body { templateId } or { all: true } -> 200 { fileName, contentType, base64 } (one file,
//               or a zip for all). Only the company's real rows, never blank rows. 400 for a bad body, 404 for an unknown template.
//               ASSUMED from the Labs brief: ProEase_Plus foundation (dcd2615) has no export route yet. Confirm names against docs/GO_LIVE.md.
//   summary     overSeatLimit (true/false) and overBy (number) join the summary; loginCode at top level, entitlements{...} for seats and plan
// The spreadsheet itself is faked: a "filled template" is a text file whose first line is  TEMPLATE:<id>  followed by a header
// row and data rows (first column is the key). Everything else (status codes, JSON shapes, 30 minute previews that are lost
// on a restart, one-use nonces, project-code binding) follows the real server.
const crypto = require('crypto');

const SCOPES = ['labs:company', 'labs:templates', 'labs:import:preview', 'labs:import:apply', 'labs:import:report', 'labs:status', 'labs:summary', 'labs:entitlements', 'labs:restoreOwner', 'labs:export'];
const PRESETS = ['cafe', 'restaurant', 'hawker', 'grocery', 'supermarket', 'generalRetail', 'generalTrading'];
const TIERS = ['starter', 'small', 'growing', 'chain'];
// Ids, labels and key headers as in src/core/bulk/registry.ts (labsTemplates() leaves out payslipHistory and custom sets).
const TEMPLATES = [
  { id: 'company', label: 'Company details', description: 'Name, registration, tax number, address and contact details (one row).', schemaVersion: 1, keyHeader: 'Row', headers: ['Row', 'Name'] },
  { id: 'locations', label: 'Locations', description: 'Places where stock is kept.', schemaVersion: 1, keyHeader: 'Location code', headers: ['Location code', 'Name'] },
  { id: 'departments', label: 'Departments', description: 'Departments and cost centres.', schemaVersion: 1, keyHeader: 'Department code', headers: ['Department code', 'Name'] },
  { id: 'products', label: 'Products', description: 'Items you sell or stock.', schemaVersion: 1, keyHeader: 'SKU', headers: ['SKU', 'Name', 'Price'] },
  { id: 'contacts', label: 'Contacts (vendors)', description: 'Suppliers and their contact details.', schemaVersion: 1, keyHeader: 'Vendor code', headers: ['Vendor code', 'Name'] },
  { id: 'leaveBalances', label: 'Leave balances', description: 'Days of leave each person has, by staff ID.', schemaVersion: 1, keyHeader: 'Staff ID', headers: ['Staff ID', 'Days'] },
  { id: 'staff', label: 'Staff records', description: 'Update people already in the company, by staff ID.', schemaVersion: 1, keyHeader: 'Staff ID', headers: ['Staff ID', 'Name', 'Email', 'Phone', 'Reports to', 'Job level', 'Deputy'] },
  { id: 'taxes', label: 'Taxes', description: 'Tax codes and rates used on sales and purchases.', schemaVersion: 1, keyHeader: 'Tax code', headers: ['Tax code', 'Name', 'Rate'] },
];
const TTL = 30 * 60 * 1000, MAX_LIFETIME = 10 * 60 * 1000, SKEW = 60 * 1000;
const b64u = b => Buffer.from(b).toString('base64url');
/** A tiny store-only zip (no compression) so tests can read the entries back without a dependency. */
function crc32(buf) { let c, crc = 0xFFFFFFFF; for (let i = 0; i < buf.length; i++) { c = (crc ^ buf[i]) & 0xFF; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xEDB88320 : c >>> 1; crc = (crc >>> 8) ^ c; } return (crc ^ 0xFFFFFFFF) >>> 0; }
function makeZip(files) {
  const parts = [], central = []; let offset = 0;
  files.forEach(f => {
    const name = Buffer.from(f.name), data = Buffer.from(f.data), crc = crc32(data);
    const head = Buffer.alloc(30); head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt32LE(crc, 14); head.writeUInt32LE(data.length, 18); head.writeUInt32LE(data.length, 22); head.writeUInt16LE(name.length, 26);
    parts.push(head, name, data);
    const cd = Buffer.alloc(46); cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt32LE(crc, 16); cd.writeUInt32LE(data.length, 20); cd.writeUInt32LE(data.length, 24); cd.writeUInt16LE(name.length, 28); cd.writeUInt32LE(offset, 42);
    central.push(cd, name); offset += head.length + name.length + data.length;
  });
  const cdBuf = Buffer.concat(central), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cdBuf.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat(parts.concat([cdBuf, end]));
}
/** Reads back the names and texts of a store-only zip made by makeZip. */
function readZip(buf) { const out = []; let p = 0; while (buf.readUInt32LE(p) === 0x04034b50) { const size = buf.readUInt32LE(p + 18), n = buf.readUInt16LE(p + 26); out.push({ name: buf.slice(p + 30, p + 30 + n).toString(), text: buf.slice(p + 30 + n, p + 30 + n + size).toString() }); p += 30 + n + size; } return out; }

function create(opts) {
  const o = Object.assign({ secret: '', now: () => Date.now(), origin: '' }, opts);
  const S = { codes: {}, links: new Set(), companies: {}, byProject: {}, nonces: new Set(), previews: new Map(), data: {}, calls: [], audit: [], failApply: false, regs: new Set(), seq: 0 };
  const stats = () => ({ calls: S.calls.length });

  const reply = (status, body, extra) => ({ status, body, headers: Object.assign({ 'content-type': 'application/json' }, extra || {}) });
  const err = (status, error, code, more) => reply(status, Object.assign({ error }, code ? { code } : {}, more || {}));

  /** One check for every route, in the same order as labsAuth in routes.ts. */
  function auth(headers, scope, mode, query, body) {
    if (o.secret.length < 32) return err(503, 'Labs access is not set up on this server.');
    const m = /^Bearer (.+)$/.exec(headers.authorization || '');
    if (!m) return err(401, 'A signed Labs token is needed.');
    const token = m[1], parts = token.split('.');
    if (token.length > 2048 || parts.length !== 2 || !parts[0] || !parts[1]) return err(401, 'This Labs token is not valid.', 'malformed');
    const want = crypto.createHmac('sha256', o.secret).update(parts[0]).digest(), got = Buffer.from(parts[1], 'base64url');
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return err(401, 'This Labs token is not valid.', 'bad_signature');
    let c; try { c = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')); } catch (e) { return err(401, 'This Labs token is not valid.', 'malformed'); }
    const str = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max;
    if (!c || typeof c !== 'object' || !SCOPES.includes(c.scope) || !Number.isFinite(c.issuedAt) || !Number.isFinite(c.expiresAt) || !str(c.nonce, 100) || c.nonce.length < 16
      || (c.companyId !== undefined && !str(c.companyId, 100)) || (c.labsProjectCode !== undefined && !str(c.labsProjectCode, 60)) || (c.companyId === undefined && c.labsProjectCode === undefined)) return err(401, 'This Labs token is not valid.', 'bad_claims');
    const now = o.now();
    if (c.expiresAt <= now) return err(401, 'This Labs token is not valid.', 'expired');
    if (c.issuedAt > now + SKEW) return err(401, 'This Labs token is not valid.', 'not_yet_valid');
    if (c.expiresAt - c.issuedAt > MAX_LIFETIME) return err(401, 'This Labs token is not valid.', 'too_long_lived');
    if (c.scope !== scope) return err(403, 'This token is not for this action.', 'wrong_scope');
    if (S.nonces.has(c.nonce)) return err(401, 'This Labs token was already used.', 'reused');
    S.nonces.add(c.nonce);
    let projectCode = c.labsProjectCode || '', companyId = c.companyId || null, company = null;
    if (mode !== 'none') {
      if (!companyId && projectCode) companyId = S.byProject[projectCode] || null;
      if (companyId) company = S.companies[companyId] || null;
      if (companyId && !company) companyId = null;
      if (company) { if (projectCode && projectCode !== company.labsProjectCode) return err(403, 'This token is for another company.', 'wrong_company'); projectCode = company.labsProjectCode; }
      const asked = String((query && query.companyId) || (body && body.companyId) || '');
      if (asked && asked !== companyId) return err(403, 'This token is for another company.', 'wrong_company');
      if (mode === 'required' && !company) return err(404, 'No company for this Labs project yet.');
    } else if (c.companyId) return err(403, 'This token is for another company.', 'wrong_company');
    return { claims: c, projectCode, companyId, company };
  }

  function validateCompany(b) {
    const s = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
    const country = b.country === 'SG' || b.country === 'MY' ? b.country : null;
    const addOns = Array.isArray(b.industryAddOns) ? b.industryAddOns.filter(x => typeof x === 'string').slice(0, 6) : [];
    const planned = b.plannedBranches === undefined || b.plannedBranches === null ? 0 : Number(b.plannedBranches);
    const v = { businessName: s(b.businessName, 120), registrationNumber: s(b.registrationNumber, 40), country, industryPreset: s(b.industryPreset, 40), industryAddOns: addOns, sizeTier: s(b.sizeTier, 20) || 'small', plan: b.plan, plannedBranches: planned, loginCode: s(b.loginCode, 40).toUpperCase(), seatLimit: b.seatLimit === undefined ? 1 : Number(b.seatLimit), extraSeats: b.extraSeats === undefined ? 0 : Number(b.extraSeats), ownerName: s(b.ownerName, 120), ownerEmail: s(b.ownerEmail, 200).toLowerCase(), labsProjectCode: s(b.labsProjectCode, 60) };
    const regKey = String(v.registrationNumber).toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!v.businessName) return 'The business name is needed.';
    if (v.loginCode && !/^[A-Z0-9]{4,10}$/.test(v.loginCode)) return 'The login code is 4 to 10 letters or numbers, for example ACME01.';
    if (!Number.isInteger(v.seatLimit) || v.seatLimit < 1 || v.seatLimit > 100000) return 'Seat limit must be a whole number of at least 1 (the owner uses one).';
    if (!Number.isInteger(v.extraSeats) || v.extraSeats < 0 || v.extraSeats > 100000) return 'Extra seats must be a whole number from 0.';
    if (!country) return 'The country must be SG or MY.';
    if (regKey.length < 4 || regKey.length > 20) return 'The registration number should be a UEN (Singapore) or an SSM number (Malaysia).';
    if (!PRESETS.includes(v.industryPreset)) return 'The industry preset is not one ProEase+ knows.';
    if (addOns.some(a => !PRESETS.includes(a))) return 'An extra industry preset is not one ProEase+ knows.';
    if (!TIERS.includes(v.sizeTier)) return 'The size tier is not one ProEase+ knows.';
    if (v.plan !== 'erp' && v.plan !== 'hrm' && v.plan !== 'both') return 'The plan must be erp, hrm or both.';
    if (!Number.isInteger(planned) || planned < 0 || planned > 200) return 'Planned branches must be a whole number from 0 to 200.';
    if (!v.ownerName) return 'The owner name is needed.';
    if (v.ownerEmail && !/^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/.test(v.ownerEmail)) return 'The owner email is not valid (it is optional and only a contact detail).';
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{1,59}$/.test(v.labsProjectCode)) return 'The Labs project code uses letters, numbers, dots, dashes or underscores.';
    v.regKey = country + '-' + regKey;
    return v;
  }

  const seatsAllowed = c => (typeof c.seatLimit === 'number' ? c.seatLimit + (c.extraSeats || 0) : null);
  const entitlementsOf = c => ({ tier: c.sizeTier || null, plan: c.plan, modules: c.modules || (c.plan === 'both' ? ['erp', 'hrm'] : [c.plan]), branchLimit: c.branchLimit || 0, seatLimit: c.seatLimit, extraSeats: c.extraSeats || 0, seatsUsed: c.seatsUsed, seatsAllowed: seatsAllowed(c) });
  // One link per company at a time: a new one voids the old (S.links holds the live ones).
  const newActivation = c => { const code = crypto.randomBytes(9).toString('base64url'); const url = 'https://app.example.com/activate?c=' + c.loginCode + '&u=' + c.ownerUsername + '&t=' + code; S.links.delete(c.liveLink); c.liveLink = url; S.links.add(url); return { code, expiresAt: new Date(o.now() + 14 * 86400000).toISOString(), url }; };
  const freeCode = name => { let base = String(name).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6).padEnd(4, 'X'), c = base; for (let i = 1; S.codes[c]; i++) c = base.slice(0, 8) + i; return c; };
  const templateBytes = t => Buffer.from('TEMPLATE:' + t.id + '\n' + t.headers.join(',') + '\n');
  const listTemplate = (t, files) => Object.assign({ id: t.id, label: t.label, description: t.description, schemaVersion: t.schemaVersion, keyHeader: t.keyHeader, columns: t.headers.map(h => ({ header: h, type: 'text', required: h === t.keyHeader })), fileName: 'proease-' + t.id + '-template.xlsx' }, files ? { fileBase64: templateBytes(t).toString('base64') } : {});

  /** Reads a fake filled template. Returns { template, rows } or throws the real server's wording. */
  function parseFile(name, text) {
    const lines = text.split(/\r?\n/).filter(l => l.trim() !== '');
    const m = /^TEMPLATE:(\w+)$/.exec(lines[0] || '');
    const t = m && TEMPLATES.find(x => x.id === m[1]);
    if (!t) throw new Error('This file is not one of the ProEase+ templates.');
    return { template: t, headers: (lines[1] || '').split(','), rows: lines.slice(2).map(l => l.split(',')) };
  }
  function runPreview(cid, template, parsed, fileName) {
    const data = S.data[cid] && S.data[cid][template.id] || {};
    const fileErrors = [], warnings = [], rows = []; const counts = { add: 0, overwrite: 0, unchanged: 0, errors: 0 };
    if (parsed.headers.join(',') !== template.headers.join(',')) fileErrors.push('The header row does not match this template. Use the blank template without changing the headings.');
    else parsed.rows.forEach((r, i) => {
      const rowNumber = i + 3, key = r[0], errors = [];
      if (!key) errors.push({ column: template.keyHeader, message: 'The key is empty.' });
      if (template.id === 'staff') { if (!/@/.test(r[2] || '')) errors.push({ column: 'Email', message: 'Not an email: ' + (r[2] || '(blank)') }); else if ((r[3] || '').length < 9) warnings.push('Row ' + rowNumber + ': the phone number looks short.'); }
      if (template.id === 'products' && !(Number(r[2]) >= 0)) errors.push({ column: 'Price', message: 'Price must be a number.' });
      if (errors.length) { counts.errors++; rows.push({ row: rowNumber, key: key || '', action: 'error', errors, changes: [] }); return; }
      const before = data[key];
      if (before === undefined) { counts.add++; rows.push({ row: rowNumber, key, action: 'add', errors: [], changes: [] }); }
      else if (before !== r.join(',')) { counts.overwrite++; rows.push({ row: rowNumber, key, action: 'overwrite', errors: [], changes: [{ column: template.headers[1], before: before.split(',')[1], after: r[1] }] }); }
      else counts.unchanged++;
    });
    const out = { fileName, templateId: template.id, label: template.label, fileErrors, warnings, counts, rows, rowsTruncated: false, reportPath: '', _parsed: parsed, _template: template };
    if (template.id === 'staff') {
      const c = S.companies[cid], allowed = seatsAllowed(c), used = c.seatsUsed, over = allowed === null ? 0 : Math.max(0, used + counts.add - allowed);
      if (over > 0) fileErrors.push('Seats: allowed ' + allowed + ', used ' + used + ', this file adds ' + counts.add + ', over by ' + over + '. Ask ProEase to add seats, or send fewer people.');
      out.seats = { allowed, used, adds: counts.add, over };
    }
    return out;
  }
  const totalsOf = e => { const t = { add: 0, overwrite: 0, unchanged: 0, errors: 0, fileErrors: 0 }; e.files.forEach(f => { t.add += f.counts.add; t.overwrite += f.counts.overwrite; t.unchanged += f.counts.unchanged; t.errors += f.counts.errors; t.fileErrors += f.fileErrors.length; }); return t; };
  const publicFile = (f, id) => { const o2 = Object.assign({}, f); delete o2._parsed; delete o2._template; o2.reportPath = '/api/labs/import/report?id=' + id + '&template=' + f.templateId; return o2; };
  const getPreview = id => { const e = S.previews.get(id); if (!e) return null; if (e.expiresAt <= o.now()) { S.previews.delete(id); return null; } return e; };

  /** request = { method, path, query:{}, headers:{}, json?, files?: [{name, text}], fields? } */
  async function handle(req) {
    S.calls.push(req.method + ' ' + req.path);
    const q = req.query || {}, h = {}; Object.keys(req.headers || {}).forEach(k => { h[k.toLowerCase()] = req.headers[k]; });
    if (o.origin && h.origin !== undefined && h.origin !== o.origin) return err(403, 'This origin is not allowed.');
    const P = req.path, M = req.method;
    if (M === 'POST' && P === '/api/labs/company') {
      const a = auth(h, 'labs:company', 'none', q, req.json); if (a.status) return a;
      const v = validateCompany(req.json || {}); if (typeof v === 'string') return err(400, v);
      if (v.labsProjectCode !== a.projectCode) return err(403, 'The token is for a different Labs project.', 'wrong_company');
      if (S.byProject[v.labsProjectCode]) { const id = S.byProject[v.labsProjectCode]; return reply(200, { companyId: id, created: false, status: S.companies[id].status, ownerStaffId: S.companies[id].ownerStaffId, note: 'The company already exists. To give the owner a new link, call labs:restoreOwner.' }); }
      if (v.loginCode && S.codes[v.loginCode]) return err(409, 'That company code is already in use. Choose another.');
      if (S.regs.has(v.regKey)) return err(409, 'A company with this registration number already exists.');
      const id = 'cmp' + (++S.seq) + crypto.randomBytes(3).toString('hex'); S.regs.add(v.regKey);
      const code = v.loginCode || freeCode(v.businessName);
      const c = S.companies[id] = Object.assign({}, v, { id, loginCode: code, status: 'setup', stage: '', expectedDate: null, contactLine: '', ownerStaffId: 'EXE0001', ownerUsername: 'exe0001', ownerStatus: 'invited', seatsUsed: 1, branchLimit: 0, createdAt: new Date(o.now()).toISOString(), history: [] });
      S.byProject[v.labsProjectCode] = id; S.data[id] = {}; S.codes[code] = id;
      return reply(201, { companyId: id, created: true, status: 'setup', ownerStaffId: c.ownerStaffId, loginCode: code, ownerUsername: c.ownerUsername, ownerActivation: Object.assign(newActivation(c), {}) });
    }
    if (M === 'GET' && P === '/api/labs/templates') {
      const a = auth(h, 'labs:templates', 'optional', q); if (a.status) return a;
      if (q.id) { const t = TEMPLATES.find(x => x.id === q.id); if (!t) return err(404, 'That template does not exist.'); return reply(200, templateBytes(t), { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'content-disposition': 'attachment; filename="proease-' + t.id + '-template.xlsx"' }); }
      return reply(200, { country: (a.company && a.company.country) || 'SG', templates: TEMPLATES.map(t => listTemplate(t, q.include === 'files')) });
    }
    if (M === 'POST' && P === '/api/labs/import/preview') {
      const a = auth(h, 'labs:import:preview', 'required', q); if (a.status) return a;
      const files = req.files || [];
      if (!files.length) return err(400, 'Attach at least one filled template (.xlsx).');
      if (files.length > 10) return err(413, 'Send at most 10 files at once.');
      if (files.some(f => f.text.length > 5 * 1024 * 1024)) return err(413, 'A file is larger than 5 MB.');
      const out = [], failures = [], seen = new Set();
      files.forEach(f => { try { const p = parseFile(f.name, f.text); if (seen.has(p.template.id)) { failures.push({ fileName: f.name, error: 'Two files are for ' + p.template.label + '. Send one file for each set.' }); return; } seen.add(p.template.id); out.push(runPreview(a.companyId, p.template, p, f.name)); } catch (e) { failures.push({ fileName: f.name, error: e.message }); } });
      const e = { id: crypto.randomBytes(18).toString('base64url'), companyId: a.companyId, projectCode: a.projectCode, expiresAt: o.now() + TTL, files: out, state: 'previewed' }; S.previews.set(e.id, e);
      const totals = totalsOf(e), canApply = !failures.length && totals.errors === 0 && totals.fileErrors === 0 && totals.add + totals.overwrite > 0;
      return reply(200, { previewId: e.id, expiresAt: new Date(e.expiresAt).toISOString(), saved: false, totals, needsConfirm: totals.overwrite > 0, canApply, files: out.map(f => publicFile(f, e.id)), unreadableFiles: failures });
    }
    if (M === 'POST' && P === '/api/labs/import/apply') {
      const a = auth(h, 'labs:import:apply', 'required', q, req.json); if (a.status) return a;
      const b = req.json || {}, e = typeof b.previewId === 'string' ? getPreview(b.previewId) : null;
      if (!e) return err(404, 'That preview does not exist or has expired (previews last 30 minutes). Preview the files again.', 'no_preview');
      if (e.companyId !== a.companyId) return err(403, 'This preview belongs to another company.', 'wrong_company');
      if (e.state !== 'previewed') return err(409, 'This preview was already applied.', 'already_applied');
      const t = totalsOf(e);
      if (t.overwrite > 0 && b.confirm !== true) return err(409, t.overwrite + ' existing record(s) would be overwritten. Send confirm: true to go ahead.', 'confirm_required', { overwrite: t.overwrite });
      const allOrNothing = b.allOrNothing !== false;
      if (allOrNothing && (t.errors > 0 || t.fileErrors > 0)) return err(422, 'Some rows or files have errors, so nothing was saved. Fix them and preview again.', 'has_errors', t);
      for (const f of e.files) { const now2 = runPreview(e.companyId, f._template, f._parsed, f.fileName); if (now2.counts.add !== f.counts.add || now2.counts.overwrite !== f.counts.overwrite || now2.counts.errors !== f.counts.errors) return err(409, 'The company changed since the preview. Preview the files again.', 'stale_preview'); }
      if (S.failApply) return err(500, 'The import could not be saved. Check the company summary, then preview and try again.');
      const results = [];
      e.files.forEach(f => { const d = (S.data[e.companyId][f.templateId] = S.data[e.companyId][f.templateId] || {}); let written = 0; f._parsed.rows.forEach(r => { if (f.rows.some(x => x.key === r[0] && x.action !== 'error')) { d[r[0]] = r.join(','); written++; } }); results.push({ templateId: f.templateId, label: f.label, status: written ? 'applied' : 'nothing_to_save', written, batchId: e.id + '-' + f.templateId }); S.companies[e.companyId].history.push({ templateId: f.templateId, label: f.label, status: 'applied', at: new Date(o.now()).toISOString(), written, added: f.counts.add, overwritten: f.counts.overwrite, errorRows: 0 }); if (f.templateId === 'staff') { const c = S.companies[e.companyId]; c.seatsUsed = (c.ownerStatus === 'disabled' ? 0 : 1) + Object.keys(d).length; } });
      e.state = 'applied';
      return reply(200, { previewId: e.id, applied: true, results });
    }
    if (M === 'GET' && P === '/api/labs/import/report') {
      const a = auth(h, 'labs:import:report', 'required', q); if (a.status) return a;
      const e = getPreview(String(q.id || '')); if (!e) return err(404, 'That report does not exist. Previews last 30 minutes; saved imports keep their problem list.');
      if (e.companyId !== a.companyId) return err(403, 'This preview belongs to another company.', 'wrong_company');
      const f = e.files.find(x => x.templateId === (q.template || e.files[0].templateId)); if (!f) return err(404, 'No file for that set in this preview.');
      return reply(200, Buffer.from('REPORT ' + f.rows.filter(r => r.action === 'error').map(r => r.row + ':' + r.errors.map(x => x.message).join(';')).join('|')), { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'content-disposition': 'attachment; filename="proease-' + f.templateId + '-preview-report.xlsx"' });
    }
    if (M === 'POST' && P === '/api/labs/company/status') {
      const a = auth(h, 'labs:status', 'required', q, req.json); if (a.status) return a;
      const b = req.json || {}, patch = {};
      if (b.status !== undefined) { if (!['setup', 'ready', 'suspended'].includes(b.status)) return err(400, 'The status must be setup, ready or suspended.'); patch.status = b.status; }
      if (b.stage !== undefined) { if (typeof b.stage !== 'string' || b.stage.length > 300) return err(400, 'The stage text must be 300 characters or fewer.'); patch.stage = b.stage.trim(); }
      if (b.contactLine !== undefined) { if (typeof b.contactLine !== 'string' || b.contactLine.length > 300) return err(400, 'The contact line must be 300 characters or fewer.'); patch.contactLine = b.contactLine.trim(); }
      if (b.expectedDate !== undefined) { if (b.expectedDate !== null && b.expectedDate !== '' && !(typeof b.expectedDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.expectedDate))) return err(400, 'The expected date is written like 2027-02-01.'); patch.expectedDate = b.expectedDate || null; }
      if (!Object.keys(patch).length) return err(400, 'Send a status, a stage text, an expected date or a contact line.');
      const before = a.company.status; Object.assign(a.company, patch);
      return reply(200, { companyId: a.companyId, status: patch.status || before });
    }
    if (M === 'POST' && P === '/api/labs/company/restore-owner') {
      const a = auth(h, 'labs:restoreOwner', 'required', q, req.json); if (a.status) return a;
      const c = a.company, wanted = typeof (req.json || {}).staffId === 'string' ? req.json.staffId.trim().toUpperCase() : '';
      if (c.noOwner || (wanted && wanted !== c.ownerStaffId)) return err(404, 'No owner account found for this company.');
      if (c.ownerStatus === 'disabled') {
        const allowed = seatsAllowed(c);
        if (allowed !== null && c.seatsUsed + 1 > allowed) return err(409, 'All ' + allowed + ' seats are used. Raise the seat limit first (labs:entitlements), then restore the owner.');
        c.ownerStatus = 'invited'; c.seatsUsed += 1;
      }
      const act = newActivation(c); S.audit.push({ at: o.now(), companyId: a.companyId, code: '8526', projectCode: a.projectCode });
      return reply(200, { companyId: a.companyId, ownerStaffId: c.ownerStaffId, loginCode: c.loginCode, ownerUsername: c.ownerUsername, ownerActivation: { code: act.code, url: act.url } });
    }
    if (M === 'POST' && P === '/api/labs/company/export') {
      const a = auth(h, 'labs:export', 'required', q, req.json); if (a.status) return a;
      const b = req.json || {}, d = S.data[a.companyId] || {};
      const fileOf = t => ({ name: t.id + '.csv', data: 'TEMPLATE:' + t.id + '\n' + [t.headers.join(',')].concat(Object.keys(d[t.id] || {}).map(k => d[t.id][k]).filter(r => String(r).replace(/,/g, '').trim() !== '')).join('\n') + '\n' });
      if (b.all === true) {
        const files = TEMPLATES.filter(t => Object.keys(d[t.id] || {}).length).map(fileOf);
        if (!files.length) return err(404, 'This company has no data to export yet.', 'no_data');
        return reply(200, { fileName: 'company-data.zip', contentType: 'application/zip', base64: makeZip(files).toString('base64') });
      }
      if (typeof b.templateId !== 'string' || !b.templateId) return err(400, 'Send { templateId } or { all: true }.');
      const t = TEMPLATES.find(x => x.id === b.templateId); if (!t) return err(404, 'No such template.');
      const f = fileOf(t); return reply(200, { fileName: f.name, contentType: 'text/csv', base64: Buffer.from(f.data).toString('base64') });
    }
    if (M === 'GET' && P === '/api/labs/company/summary') {
      const a = auth(h, 'labs:summary', 'required', q); if (a.status) return a;
      const c = a.company, counts = {}; TEMPLATES.forEach(t => { counts[t.id] = Object.keys((S.data[c.id] || {})[t.id] || {}).length; });
      return reply(200, { companyId: c.id, labsProjectCode: c.labsProjectCode, name: c.businessName, loginCode: c.loginCode, entitlements: entitlementsOf(c), overSeatLimit: seatsAllowed(c) !== null && c.seatsUsed > seatsAllowed(c), overBy: seatsAllowed(c) === null ? 0 : Math.max(0, c.seatsUsed - seatsAllowed(c)), status: c.status, stage: c.stage, expectedDate: c.expectedDate, contactLine: c.contactLine, plan: c.plan, country: c.country, plannedBranches: c.plannedBranches, createdAt: c.createdAt, readyAt: null, counts, history: c.history.slice(-50).reverse() });
    }
    if (M === 'POST' && P === '/api/labs/company/entitlements') {
      const a = auth(h, 'labs:entitlements', 'required', q, req.json); if (a.status) return a;
      const b = req.json || {}, c = a.company, patch = {};
      const int = (v, min, max, label) => { const n = Number(v); if (!Number.isInteger(n) || n < min || n > max) throw new Error(label + ' must be a whole number from ' + min + ' to ' + max + '.'); return n; };
      try {
        if (b.tier !== undefined) { if (!TIERS.includes(b.tier)) throw new Error('The tier must be starter, small, growing or chain.'); patch.sizeTier = b.tier; }
        if (b.seatLimit !== undefined) patch.seatLimit = int(b.seatLimit, 1, 100000, 'Seat limit');
        if (b.extraSeats !== undefined) patch.extraSeats = int(b.extraSeats, 0, 100000, 'Extra seats');
        if (b.branchLimit !== undefined) patch.branchLimit = int(b.branchLimit, 0, 200, 'Branch limit');
        let plan = b.plan, modules = b.modules;
        if (plan !== undefined && !['erp', 'hrm', 'both'].includes(plan)) throw new Error('The plan must be erp, hrm or both.');
        if (modules !== undefined && (!Array.isArray(modules) || !modules.length || modules.some(m => m !== 'erp' && m !== 'hrm'))) throw new Error('Modules must be a list of erp and/or hrm.');
        if (modules && !plan) plan = modules.includes('erp') && modules.includes('hrm') ? 'both' : modules[0];
        if (plan && !modules) modules = plan === 'both' ? ['erp', 'hrm'] : [plan];
        if (plan && modules && (plan === 'both' ? ['erp', 'hrm'] : [plan]).join() !== [...new Set(modules)].sort().join()) throw new Error('The plan and the modules do not match.');
        if (plan) { patch.plan = plan; patch.modules = [...new Set(modules)].sort(); }
        const allowed = Number(patch.seatLimit ?? c.seatLimit) + Number(patch.extraSeats ?? c.extraSeats ?? 0);
        if (allowed < c.seatsUsed) throw new Error(c.seatsUsed + ' seats are in use, so seats allowed cannot go below that. Ask the company to switch accounts off first.');
        if (!Object.keys(patch).length) throw new Error('Send at least one of tier, seatLimit, extraSeats, branchLimit, plan, modules.');
      } catch (e) { return err(400, e.message); }
      Object.assign(c, patch); S.audit.push({ at: o.now(), companyId: a.companyId, code: '8525', projectCode: a.projectCode });
      return reply(200, { companyId: a.companyId, entitlements: entitlementsOf(c) });
    }
    return err(404, 'No such route.');
  }
  /** Drops every preview (what a server restart or the free plan sleeping does) but keeps companies. */
  const restart = () => { S.previews.clear(); };
  return { handle, state: S, restart, stats, TEMPLATES, PRESETS, TIERS };
}

/** A fetch() look-alike over the mock, for browser-logic tests in Node. Understands JSON and FormData bodies. */
function fetchFor(mock, origin) {
  return async function (url, init) {
    init = init || {};
    const u = new URL(url);
    if (u.pathname === '/' || !u.pathname.startsWith('/api/labs')) return { ok: true, status: 200, type: init.mode === 'no-cors' ? 'opaque' : 'basic', headers: { get: () => 'text/html' }, text: async () => '<html></html>' };
    const req = { method: init.method || 'GET', path: u.pathname, query: Object.fromEntries(u.searchParams), headers: Object.assign({}, init.headers || {}, origin ? { Origin: origin } : {}) };
    if (typeof init.body === 'string') req.json = JSON.parse(init.body);
    else if (init.body && typeof init.body.getAll === 'function') { req.files = []; for (const f of init.body.getAll('files')) req.files.push({ name: f.name, text: await f.text() }); req.fields = {}; for (const [k, v] of init.body.entries()) if (typeof v === 'string') req.fields[k] = v; }
    const r = await mock.handle(req);
    const isBuf = Buffer.isBuffer(r.body);
    return { ok: r.status >= 200 && r.status < 300, status: r.status, headers: { get: k => r.headers[String(k).toLowerCase()] || null }, json: async () => (isBuf ? JSON.parse(r.body.toString()) : r.body), text: async () => (isBuf ? r.body.toString() : JSON.stringify(r.body)), blob: async () => new Blob([isBuf ? r.body : JSON.stringify(r.body)]) };
  };
}

module.exports = { create, fetchFor, makeZip, readZip, SCOPES, PRESETS, TIERS, TEMPLATES };

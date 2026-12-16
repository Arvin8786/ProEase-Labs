# ProEase+ contract that Labs relies on

What Labs sends and expects. **ProEase+ is the first connector** (`proease-plus`); its token format, routes and scopes are unchanged by Phase B0.

## Token (unchanged)
`Authorization: Bearer <payload>.<signature>`. Payload: base64url JSON `{scope, companyId | labsProjectCode, issuedAt, expiresAt, nonce}`, epoch milliseconds, 10-minute life, 24-character nonce. Signature: base64url HMAC-SHA256 of the payload text, no padding. Minted by the Apps Script only (the browser and workers cannot mint). Secret: Script Property `LABS_SIGNING_SECRET` (or `LABS_SIGNING_SECRET__PROEASE_PLUS`, which wins if set).

## Routes and scopes (unchanged)
`POST /api/labs/company` `labs:company` · `GET /api/labs/templates` `labs:templates` · `POST /api/labs/import/preview` `labs:import:preview` · `POST /api/labs/import/apply` `labs:import:apply` (body `{previewId, confirm, allOrNothing}`) · `GET /api/labs/import/report` `labs:import:report` · `POST /api/labs/company/status` `labs:status` · `GET /api/labs/company/summary` `labs:summary`.

## Added by the generic-signed connector only
`POST /api/labs/entitlements`, scope `labs:entitlements`, body `{plan, seats?, entitlements[]}`. ProEase+ does not have this route and Labs will not mint that scope for the `proease-plus` connector.

## Sign-in design contract for ProEase+ Phase A (already built on Labs' `feature/owner-activation`; not yet on `main`)
ProEase+ must implement exactly these names and document them in its `docs/GO_LIVE.md`. Tell Labs if any name changes, and why.

1. `POST /api/labs/company` (scope `labs:company`): the body adds `loginCode` (3–20 letters/numbers, unique across companies, chosen by Labs, never changed); `ownerEmail` becomes optional contact information. Reply `{companyId, created, status, ownerStaffId, loginCode, activationLink}`. `activationLink` is an https one-time link that expires, is never stored in clear text and never logged. A repeat create returns 200 with the same company and **no** new link. A taken `loginCode` answers 409 with a plain message.
2. `POST /api/labs/company/restore-owner` (scope `labs:restoreOwner`, company required): body `{reason}` (8–200 characters, no links). Issues a new one-time link, invalidates the previous one, audits the platform-admin action with the reason and the Labs project code. Reply `{activationLink}`.
3. Staff import preview reply adds `{seats: {allowed, used, adds, overBy}}`. Apply is refused by the server: 409, code `seats_exceeded`, with the same numbers.
4. `GET /api/labs/company/summary` adds `seats {allowed, used}`, `tier`, `loginCode`, `status`.
5. Tests on the ProEase+ side: taken loginCode; repeat create without a link; restore invalidates the old link; seats exceeded on apply; no link or code ever in a log or audit detail.

Labs never writes the link, a password or a login code to the sheet, the timeline, logs or browser storage.

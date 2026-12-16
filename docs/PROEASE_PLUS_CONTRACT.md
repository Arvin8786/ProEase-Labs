# ProEase+ contract that Labs relies on

What Labs sends and expects. **ProEase+ is the first connector** (`proease-plus`). This matches the real server (ProEase_Plus branch `foundation`, `docs/GO_LIVE.md` and `server/labs/routes.ts`).

## Token
`Authorization: Bearer <payload>.<signature>`. Payload: base64url JSON `{scope, companyId | labsProjectCode, issuedAt, expiresAt, nonce}`, epoch milliseconds, 10-minute life, nonce of 16+ characters used once (Labs sends 24). Signature: base64url HMAC-SHA256 of the payload text, no padding. Minted by the Apps Script only (the browser and workers cannot mint). Secret: Script Property `LABS_SIGNING_SECRET` (or `LABS_SIGNING_SECRET__PROEASE_PLUS`, which wins if set).

## Routes and scopes
| Route | Scope |
|---|---|
| `POST /api/labs/company` | `labs:company` (token carries `labsProjectCode`) |
| `GET /api/labs/templates` | `labs:templates` |
| `POST /api/labs/import/preview` | `labs:import:preview` |
| `POST /api/labs/import/apply` (body `{previewId, confirm, allOrNothing}`) | `labs:import:apply` |
| `GET /api/labs/import/report` | `labs:import:report` |
| `POST /api/labs/company/status` | `labs:status` |
| `GET /api/labs/company/summary` | `labs:summary` |
| `POST /api/labs/company/entitlements` | `labs:entitlements` |
| `POST /api/labs/company/restore-owner` | `labs:restoreOwner` |

## Create company
Body: the company fields plus optional `loginCode` (4 to 10 letters or numbers; ProEase+ makes one when it is empty; Labs sends it uppercase and refuses 3 or 11 characters before calling), optional `seatLimit` (default 1) and `extraSeats` (default 0), optional `ownerEmail`.
- First create, **201**: `{companyId, created, status, ownerStaffId, loginCode, ownerUsername, ownerActivation: {code, expiresAt?, url}}`. The owner link is `ownerActivation.url`.
- Repeat create, **200**: `{companyId, created:false, status, ownerStaffId, note}` and **no link**. Labs shows the note and points to Restore owner access.
- A taken login code or registration number: **409** with a plain message.

## Restore owner
Body `{staffId?}` (optional). Reply `{companyId, ownerStaffId, loginCode, ownerUsername, ownerActivation: {code, url}}`; the old link stops working. **404** when no owner account exists, **409** when no seat is free (the message says to raise the seat limit first). The typed reason (8 to 200 characters) is **not sent**; it stays in Labs as an audit line only.

## Entitlements ("Push plan to customer")
Body: any of `tier` (starter|small|growing|chain), `seatLimit`, `extraSeats`, `branchLimit`, `plan` (erp|hrm|both), `modules` (list of `erp`/`hrm`, must match the plan). Reply `{companyId, entitlements: {tier, plan, modules, branchLimit, seatLimit, extraSeats, seatsUsed, seatsAllowed}}`. A change that would put the seats in use above the new allowance is refused (the server uses 400; Labs shows whatever 4xx text comes back).

## Staff preview seats
`seats {allowed, used, adds, over}` on the staff file. Seat excess also arrives as a file error, so `canApply` is false; Labs shows the message and blocks Apply.

## Summary
`loginCode` at the top level; `entitlements {tier, plan, modules, branchLimit, seatLimit, extraSeats, seatsUsed, seatsAllowed}` for seats and plan.

## Never stored
Labs keeps the owner link, activation code, login code and owner username in page memory only, shows them once, and never writes them to the sheet, timeline, logs or browser storage.

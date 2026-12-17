# Add a new product in 10 minutes

A product is rows in the sheet. No code, no deploy. The tests prove this with a made-up "Sample custom build" (`tools/test_registry.js`).

**Before you start:** run *ProEase CMS → 1. Set up / repair tabs* once (it creates `Product_Registry`, `Stage_Templates`, `Plans`, `Message_Templates` and the two new Quotations columns). Then everything below is editing rows.

## 1. Pick the type
| Type | Use for | Stages (edit in `Stage_Templates`) |
|---|---|---|
| `software_product` | A product the customer signs in to | Approved, Kickoff, Configuring, Data import, Testing with client, Go-live, Handover |
| `custom_build` | A project you build for one customer | Approved, Discovery, Design, Build, Testing, Delivery, Handover |
| `service` | A job or engagement | Approved, Scheduled, In progress, Completed |

## 2. Add the rows

### A. Any product (2 minutes): `Product_Registry`
| Slug | Product_Name | Type | Status | Public_Page | App_Link | Preview_Link | Owner_Notes | Connector | Connector_Base_URL | Capabilities |
|---|---|---|---|---|---|---|---|---|---|---|
| `sample-custom-build` | Sample custom build | `custom_build` | `planned` | | | | anything private | `none` | | |

(Or use the owner action `adminProductSave`; it checks https links, type, status, connector and capability names for you.)

That alone gives you: the product in the Overview, in the *Approve for setup* list, in the intake product list, and a quotation can be tagged with it.

### B. Customer questions (optional): `Intake_Questions`
Add a row per question. `Applies_To` = the slug, so only forms for this product show it.

| Section | Order | Question_ID | Label | Type | Options | Required | Applies_To | Visible |
|---|---|---|---|---|---|---|---|---|
| Sample custom build | 900 | `q_sample_goal` | What should the build achieve? | `textarea` | | FALSE | `sample-custom-build` | TRUE |

### C. Own stages (optional): `Stage_Templates`
Skip it to use the type's list. To change them for this product only, add rows with `Applies_To` = the slug (a product's own rows replace the type's list completely):

| Applies_To | Order | Stage | Requires_Company | Ready_Gate |
|---|---|---|---|---|
| `sample-custom-build` | 1 | Approved | | |
| `sample-custom-build` | 2 | Craft | | |
| `sample-custom-build` | 3 | Ship | | |

The first stage is where a new project starts; the last is "done" in the Overview.

### D. Plans (optional): `Plans`
`sample-custom-build`, `starter`, `Starter`, *(price blank until decided)*, `monthly`, seats, entitlement names separated by `|`, `TRUE`, `10`.

**Billing columns** (all optional, blank until you decide; Labs never invents a price): `Tier`, `Monthly_Price`, `Annual_Price`, `Setup_Fee`, `Extra_Branch_Monthly`, `Seat_Pack_Size`, `Seat_Pack_Price`, `Billing_Type` (`subscription` or `one-off`), `Branches_Included`. `Seats` is the seats included.

### E. Reminder wording (optional): `Message_Templates`
`sample-custom-build`, `reminder`, "Hi {first_name}, a friendly reminder that {invoice_no} ({total}) is due {due_date}. Pay here: {link}". A blank Product_Slug row is the default for every product.

## 3. Use it
1. *Quotations*: make the quote; the product comes from the request, or choose it when you approve.
2. Customer accepts → invoice; you confirm payment → receipt. (Nothing here depends on a connector.)
3. *Customer setup → Approve for setup*, choose **Product**. The project gets its code and the product's first stage; the quotation is linked by `Project_ID` and `Product_Slug`.
4. Move stages. With connector `none` you only see Plan, Stage and Timeline.
5. *Overview → Products at a glance* shows its counts.

## 4. Connect it to the product's server (only when it has one)

| Connector | When | What you add |
|---|---|---|
| `none` | Quote, invoice and track only | nothing |
| `proease-plus` | ProEase+ (and ERP/HRM) | `Connector_Base_URL` = the server's https address; secret (below) |
| `generic-signed` | Any product that follows the same signed-token routes | `Connector_Base_URL`; secret; optionally narrow `Capabilities` |
| `bijaklearn` | BijakLearn | its own bridge secret (`LABS_BRIDGE_SECRET`); it keeps its own tab |

**Secret, one per product.** *ProEase CMS → Product connector: set signing secret*, type the slug, paste (or leave blank to generate) a secret of 32+ characters. It is stored in the Script Property `LABS_SIGNING_SECRET__<SLUG>` (here `LABS_SIGNING_SECRET__SAMPLE_CUSTOM_BUILD`) and is never in the sheet, the repo or the browser. Put the same value in the product server's `LABS_SIGNING_SECRET`. *Check secrets* shows a fingerprint to compare. (ProEase+ still also works with the original single `LABS_SIGNING_SECRET`.)

**Capabilities** a connector can offer: `create_account`, `import_data`, `set_entitlements`, `set_status`, `summary`. Blank = all it supports. A panel or button for a capability the product does not have is not shown.

## 5. Checklist: building a connector for a new product server

The server needs (generic-signed shape; ProEase+ is the reference):

- [ ] A secret `LABS_SIGNING_SECRET` known only to its server and to Labs' Script Properties.
- [ ] Token check: `Authorization: Bearer <payload>.<signature>`; payload = base64url JSON `{scope, companyId | labsProjectCode, issuedAt, expiresAt, nonce}` in epoch **milliseconds**; signature = base64url HMAC-SHA256 of the payload text, no padding. Reject: bad signature, expired (10-minute life), nonce used before, wrong scope, wrong company/project.
- [ ] Routes, each requiring its scope, only for the operations you want to offer:
  - `POST /api/labs/company` (`labs:company`) → create account; repeat create returns the same account, not a second one
  - `GET /api/labs/templates` (`labs:templates`), `POST /api/labs/import/preview`, `POST /api/labs/import/apply`, `POST /api/labs/import/report` → import
  - `POST /api/labs/company/entitlements` (`labs:entitlements`) body `{tier, seatLimit, extraSeats, branchLimit, plan, modules}` → reply `{companyId, entitlements}`
  - `POST /api/labs/company/status` (`labs:status`) → ready / setup + stage text
  - `GET /api/labs/company/summary` (`labs:summary`) → counts and status
- [ ] CORS allows the Labs admin origin only. Never log tokens, secrets, file contents or one-time links.
- [ ] Add the row in `Product_Registry` with `generic-signed`, the https address and (if it supports only some operations) the `Capabilities` list.
- [ ] Set the secret from the menu; open *Customer setup* for a test project and check each card.
- [ ] If the server has its own admin screen instead (like BijakLearn), build a server-side bridge in the style of `BijakLearn.gs` and add an entry to `REG_CONNECTOR_DEFS_` in `Registry.gs`: that is the one place code is needed, and only for a *new kind* of connector.


## 5. Billing (subscriptions, payment schedules, reminders)

Everything here is per product, from the registry, Plans and capabilities. Nothing is hard-coded to one product.

1. **Fill the price columns** in `Plans` for the product. A subscription cannot start while its price is blank.
2. **Subscriptions** (`Billing_Type` = `subscription`): open the *Billing* tab, enter the Paid project's ID, *Prefill*, check, *Start subscription*.
3. **One-off projects** (custom builds, services): in *Billing → Payment schedule* enter the quotation and one line per milestone (`Deposit | 30% | acceptance`, `Final | 70% | stage:Handover`, `Mid | 500 | date:2027-02-01`). Stage names must be stages of the product. Each milestone makes an invoice with the normal payment link.
4. **Reminder wording**: add `Message_Templates` rows with kind `billing_invoice`, `billing_before`, `billing_due`, `billing_overdue` for the product. Blank `Product_Slug` is the default for all products.
5. **Daily job (once)**: *ProEase CMS → Billing: install the daily job*. It runs every morning about 7 am Malaysia time. It is safe to run again. *Billing: run now* does the same on demand.
6. **Redeploy** the Apps Script web app (*Deploy → Manage deployments → Edit → New version*) after pasting the new `.gs` files (`Billing.gs`, `Revisions.gs` are new), then run *1. Set up / repair tabs*. That only adds the new tabs and columns and edits nothing existing.
7. **Suspend and reactivate** are recorded for every product. Only products whose connector has `set_status` can be told; `set_entitlements` is needed for plan/seat pushes. You tap *Send to product* in the Billing tab, because the sheet script never calls a product itself.

## 6. Capabilities for download and the seat flag

- `export_data`: lets the owner use *Customer setup → Download current data* for this product (one template or everything as a zip). The product must implement `POST /api/labs/company/export` with scope `labs:export`. Leave it out of the product's `Capabilities` list and the section does not appear. A blank list means every capability the connector has, so add an explicit list to a product that cannot export.
- `summary`: the product's summary may carry `overSeatLimit` and `overBy`. When true, Labs shows a red card on the project, a line in the Overview and a problem in the Billing health view. It clears by itself.
- New templates appear from the product's templates route; nothing to add in Labs.

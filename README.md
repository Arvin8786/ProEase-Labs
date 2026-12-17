# ProEase Labs — Unified Parent Portal

Static, build-free commercial showcase site (HTML + CSS + vanilla JS) driven by a Google Sheet.
Contains **no product code**; it renders public commercial content and provides a private central workspace for project links, requests and quotations.

## Go live
1. **Sheet:** open the Google Sheet → *Extensions → Apps Script* → add `Code.gs` and `Seed.gs` → run `setupSheets()`. This creates missing tabs, including `Quotations` and `Project_Links`, and preserves existing rows. Product names, descriptions and prices stay in `Products`; project and administrator links stay in the private project directory.
2. **Deploy:** *Deploy → New deployment → Web app* (Execute as **Me**, access **Anyone**). Copy the `/exec` URL.
3. **Connect:** set that URL as `API_URL` in `assets/js/config.js`. The site loads public content directly from the sheet and shows an error instead of bundling or displaying sample product data when the sheet connection is unavailable.
4. **Admin:** from the sheet menu, choose *ProEase CMS → Set / rotate admin password*. Open `/admin.html` on the published site to manage sub-businesses and project links, worker access, requests, and quotations. Workers receive read-only access to requests and project listings; owners can add, disable, or reset worker accounts. Temporary codes must be changed on first sign-in. Administrator links are available only to the owner; store links, never passwords. Passwords are salted and hashed; admin API calls require a short-lived session token.
5. **Publish:** GitHub → Settings → Pages → deploy from `main` / root.

Replace the placeholder contact details (`whatsapp_number`, `contact_email`, social URLs) in `Company_Profile`.

## Control sheet
`sheets/ProEase_Labs_CMS.xlsx` (built by `tools/build_workbook.py`) is the ready-made workbook: a Start Here guide, website CMS tabs, and a `Project_Links` directory. Upload it to Google Drive and open it as a Google Sheet. Run the **ProEase CMS → Set up / repair tabs** action to add the `Website_Features` catalogue. `Company_Profile` > `featured_product_slug` picks the home page's featured Business Suite product.

## Editing content
- Everything displayed is edited in the sheet. The Apps Script server cache is cleared when the Company_Profile or Products sheet is edited.
- Add a row in `Products` → it appears in the sidebar, home grid, quotation builder catalogue and gets `#/product/<slug>` automatically. No script edits are needed for new products or prices.
- Lists use ` | ` between items and ` :: ` between title and description.
- Pricing: `TierN_Price` and the matching checkout URL/CTA are read from each product row. `Preview_URL` provides a sheet-managed link to an app prototype or portfolio sample. Set `Visible` to FALSE to hide a listing.
- Website build requests use the active rows in `Website_Features`. The owner can add or hide request options and set a default charge in the admin console; those rates prefill quotation lines and remain editable per customer.
- The signed-in admin console keeps project names, status, public/preview pages, linked product slugs, and administrator sign-in links in `Project_Links`. It seeds directory entries from `Products` and keeps a linked product's preview URL and visibility in sync. The public content endpoint never returns the `Admin_URL` column.
- The owner manages assigned worker emails and temporary codes in the console. `Internal_Users` stores only salted password hashes and account metadata; keep the sheet private. Worker access is enforced by the Apps Script server, not just hidden buttons.
- The local bundled fallback is not used to render the website. Product details, prices, checkout links, and prototype links come from the Google Sheet.

## Customer setup (ProEase+ master files)
Labs is where customer setup is run. The **Customer setup** tab (owner only) takes a paid quotation to a customer who can sign in to ProEase+.

**Flow**
1. **Approve for setup** (paid quotations only): gives the project a code `PRJ-YYYY-NNN`, your estimated duration in months and a target date (editable), and starts it at stage *Approved*. Stages: Approved, Kickoff, Configuring, Data import, Testing with client, Go-live, Handover. You move the stage; *Data import* and later need the ProEase+ company, and *Go-live*/*Handover* are only reached with **Ready for customer**.
2. **Create ProEase+ company**: a form with dropdowns (country, industry, extra industries, size, plan) and fields for business name, the **company login code** (suggested from the business name, for example `KEDAIAISYAH`; letters and numbers only, 4 to 10, optional: ProEase+ makes one if empty; a taken code shows its message), SSM or UEN, planned branches (0 to 200) the number of seats (default 1) and the owner's name (the email is optional contact). It is prefilled from the fill-up form where an answer clearly fits (country, registration number, café/restaurant/etc., ERP/HRM scope, outlets) and left blank otherwise. The browser calls `POST /api/labs/company` directly. On the first create ProEase+ returns `ownerActivation` (link, activation code, expiry), the login code and the owner's username. They appear once in a highlighted card in the setup panel with Copy buttons and the warning *shown once, send it to the customer owner securely*. They are held in the page's memory only: never written to the sheet, the timeline, logs, `localStorage`, `sessionStorage` or cookies, and gone when you dismiss the card, reload or sign out. A repeat create answers 200 with a note and no link; use **Restore owner access**. A `201` (created) and a `200` (this project's company already existed) both count as success and store the same company ID (`ProEasePlus_Company_ID`), status *Setup*. The server's own error text is shown for 400, 403 and 409.
3. **Master files**: *Load blank templates* reads `GET /api/labs/templates?include=files`; each blank downloads straight from that answer. The checklist rows are the template ids (company, locations, departments, products, contacts, leaveBalances, staff) with the statuses Not sent, Sent, Received, Previewed, Imported, Checked, dates and a note. Choose **all the filled files at once** and press **Preview**: one multipart request, the server recognises each file by its template and returns a `previewId`, counts per file, row errors and warnings (a problem report `.xlsx` downloads per file). **Apply** sends only `{previewId, confirm, allOrNothing}`, never the files again. It stays locked while there are problems, until warnings are ticked as read, and until an overwrite is explicitly ticked (that tick is the only thing that sends `confirm:true`). *Previewed* and *Imported* are set only from a real preview or apply result. A preview lasts 30 minutes and is lost if the ProEase+ server restarts or sleeps; Apply then answers `no_preview` and the console says to preview again. *Refresh counts from ProEase+* shows how many records each master file now has (`GET /api/labs/company/summary`).
4. **Ready for customer**: tick payment confirmed, master files imported, owner invited. The server re-checks the quotation is Paid and that a file really was imported, the browser calls `POST /api/labs/company/status` with `ready` plus the stage text, target date and a contact line (set in the Plan card) for the customer's setup-in-progress screen, and the project moves to Go-live with a timeline entry. Changing the stage, target date or contact line sends the same update (without a status) so that screen stays current. **Set back to Setup** reverses it. Until then the customer sees the setup-in-progress screen.

**Restore owner access** (owner only, in the ProEase+ company card): type a reason (8 to 200 characters, no links or passwords), confirm, and the signed `labs:restoreOwner` call asks ProEase+ for a fresh one-time link, shown once like the first (404 if there is no owner, 409 with the server's text if no seat is free). ProEase+ does not read the reason; it stays in Labs as an audit line (who, when, why) and is never sent.

**Staff seats in the preview.** When ProEase+ sends seat details with a staff preview, the preview shows *allowed, used, added by this import, over*; an over-seat import comes back as a file error, is flagged in red and **blocks Apply**. The Setup panel also shows seats used of allowed, and **Push plan to customer** (Plan and seats card) sends `tier`, `seatLimit`, `extraSeats`, `branchLimit`, `plan`, `modules` to `POST /api/labs/company/entitlements`.

**What is stored where.** Master files, rows, error text, file names and company details go from the browser to ProEase+ only; the Apps Script never sees them and never writes them to the sheet, Drive or logs. The sheet keeps the project code, stage, target date, company ID, the checklist (status, dates, a short note), the timeline, and the `Setup_Imports` log (counts, outcome, who, when). Do not type customer data in the checklist note.

**LABS_SIGNING_SECRET (one-time step)**
1. Sheet menu **ProEase CMS > ProEase+ setup: set signing secret**. Paste a secret of 32+ characters, or leave it empty to generate one (shown once). It is saved in Script Properties only.
2. Set the same value as the `LABS_SIGNING_SECRET` environment variable on the ProEase+ server (Render > Environment) and redeploy it.
3. **ProEase+ setup: check signing secret** shows a fingerprint (not the secret); the server should show the same one.
4. Set the server address: per project in the Setup tab, or one row `proeaseplus_base_url` in `Company_Profile` (that tab is public, so only put the public app URL there). It must be `https://`.

**Redeploy the Apps Script.** Add `Setup.gs` and the updated `Code.gs` to the project, run *Set up / repair tabs* (adds the new `Project_Links` columns and the `Setup_Imports` tab without touching existing rows), then *Deploy > Manage deployments > Edit > New version*. Also reload the published site (the asset URLs carry a new `?v=`).

**Token contract (what ProEase+ verifies; `server/labs/token.ts` in the ProEase_Plus repo).** Not a JWT. The owner-only action `adminSetupToken` mints `Authorization: Bearer <payload>.<signature>`:
- `payload` = base64url of the JSON `{scope, companyId | labsProjectCode, issuedAt, expiresAt, nonce}`; times are epoch **milliseconds**, `expiresAt - issuedAt` is 10 minutes (the maximum), `nonce` is 24 random characters (the server accepts each nonce once).
- `signature` = base64url of HMAC-SHA256 over the payload text exactly as sent, keyed with `LABS_SIGNING_SECRET`. No `=` padding on either part.
- Scopes: `labs:company`, `labs:templates`, `labs:import:preview`, `labs:import:apply`, `labs:import:report`, `labs:status`, `labs:summary`, `labs:entitlements`, `labs:restoreOwner`.
- The create-company token carries `labsProjectCode` only (no company exists yet); the body's `labsProjectCode` must equal it. Every other token carries the real `companyId`, except the template list before the company exists, which carries the project code (the server allows that for templates).
- One fresh token per call. Workers cannot mint tokens.
- Gates in the sheet script before it signs: a company token only for an approved project with no company yet; the apply token only for the latest recorded preview (by `previewId`), under 30 minutes old, with no errors, and with warnings / overwrite explicitly confirmed; the ready token only with the checklist ticked, a Paid quotation and a file really imported. The status body (stage text, target date, contact line) is built by the sheet script from the project.

On the ProEase+ server set `LABS_SIGNING_SECRET` (32+ characters, otherwise it answers 503) and `LABS_ORIGIN` (the exact origin of the published Labs site, otherwise CORS refuses the call; allowed headers `Authorization, Content-Type`). Limits: 120 requests per IP and 60 per project per minute, 10 files of 5 MB per preview.

**Contract.** Aligned with the real ProEase+ server (`foundation`); see `docs/PROEASE_PLUS_CONTRACT.md`.

**The Render server sleeps.** On Render's free plan the ProEase+ server stops after about 15 minutes without traffic. The first call can take about a minute. The console wakes it first ("Waking the ProEase+ server, this can take about a minute"), gives up after about 100 seconds and offers **Retry** (a fresh token each time). Create, apply and status calls are never repeated automatically.

## Products, connectors and the overview (Phase B0)

Labs is the business controller for every ProEase project. A product is **configuration in the sheet**, not code:

- `Product_Registry` (admin-only) lists each product: type (`software_product`, `custom_build`, `service`), status, links, owner notes, connector (`none`, `proease-plus`, `bijaklearn`, `generic-signed`), connector address (https) and capabilities.
- `Stage_Templates` holds the stage list per type or per product, `Plans` the plans (prices blank until you decide), `Message_Templates` the reminder wording.
- Quotations get `Project_ID` and `Product_Slug`; *Customer setup* has a Product field; the Overview has a **Products at a glance** table (open requests, quotes out, accepted, invoiced, paid, active customers, setup in progress, overdue) with a product filter.
- Panels and buttons a product's connector does not support are hidden. A product with connector `none` still works for quoting, invoicing and tracking.
- One signing secret per product: menu *Product connector: set signing secret* (Script Property `LABS_SIGNING_SECRET__<SLUG>`). ProEase+ keeps working with the original `LABS_SIGNING_SECRET`.
- All sheet access sits in `apps-script/Data.gs` (a `DB` facade); new modules use only that.

**After updating the script:** paste the new `.gs` files (`Data.gs`, `Registry.gs` are new; `Code.gs`, `Setup.gs`, `Intake.gs`, `Payments.gs` changed), run *1. Set up / repair tabs* once, redeploy. Existing rows are untouched; new tabs and the two new Quotations columns are added. Docs: [`docs/DATA_MODEL.md`](docs/DATA_MODEL.md), [`docs/ADD_A_PRODUCT.md`](docs/ADD_A_PRODUCT.md), [`docs/AUDIT_PRODUCT_COUPLING.md`](docs/AUDIT_PRODUCT_COUPLING.md), [`docs/PROEASE_PLUS_CONTRACT.md`](docs/PROEASE_PLUS_CONTRACT.md).

Tests: `for f in tools/test_*.js; do node $f; done` (the registry proof is `tools/test_registry.js`, the browser side `tools/test_connectors.js`).

## Billing, subscriptions and quote negotiation (Phase B)

New tabs (created by *1. Set up / repair tabs*, additive only): `Subscriptions`, `Payment_Schedules`, `Billing_Timeline`, `Billing_Reminders`. `Plans` gains price columns; `Quotations` gains `Doc_Kind`, `Billing_Ref`, `Billing_Period`, `Billing_Meta_JSON`, `Revision`, `Root_Quote_ID`, `Superseded_By`, `Negotiation_JSON`. Every billing invoice is a `Quotations` row, so invoice numbers, PDFs, DuitNow QR, ToyyibPay and receipts work unchanged. No card or bank details are stored.

- **Settings** (`Company_Profile`): `billing_tax_rate` (default 0), `billing_invoice_lead_days` (default 7).
- **Daily job**: menu *ProEase CMS → Billing: install the daily job* (once). Idempotent; reminders at 7 days before, on the due date, and 3, 7, 14 days overdue. WhatsApp is a *Send today* list in the Billing tab; nothing is sent automatically.
- **Suspend** is never automatic: after the grace days the subscription shows *Suspend?* and only the owner approves. Reactivation after payment needs one tap on *Send to product*.
- **Quote negotiation**: the customer page has *Request changes*; the owner issues `QT-xxxx-R2` from the Quotations list. Old links open the latest revision.
- **Redeploy**: paste `Billing.gs` and `Revisions.gs` with the other scripts, deploy a new version, then run the repair action. See `docs/ADD_A_PRODUCT.md`, section 5.

## Download current data and the seat flag (Phase B2)

- **Download current data** (*Customer setup*, products with the `export_data` capability): choose one template or *Everything (zip)*. The browser gets a 10-minute `labs:export` token from the sheet script (owner only, company must exist) and calls the product directly; the file goes to the device and is never stored in the sheet, logs, browser storage or the page.
- **Over seat limit**: when the product's summary says `overSeatLimit`, a red card shows on the project, in the Overview and in the Billing health view, with what to do (add seats via Billing, or ask the company to switch accounts off). It clears when the summary stops saying it. A summary is refreshed automatically after every import.
- Redeploy the Apps Script (new scope and capability), then run the repair action. Nothing in the sheet changes.
- The route names are from the brief and are not yet confirmed against ProEase+ (see `docs/PROEASE_PLUS_CONTRACT.md`).
- `node tools/test_export_ui.js` needs Playwright and skips without it.

## Hosting
The project is a static site with the repository root as its publish directory and no build command. Set the Apps Script URL in `assets/js/config.js` before publishing.

## Notes
- Social previews are read from `index.html` only (crawlers ignore `#/` routes), so every shared link shows the brand card.
- Form posts use `text/plain` JSON to avoid CORS preflight. Spam is filtered by a honeypot field and duplicate guard; sheet formula injection is neutralised.
- The admin console manages sub-businesses and project links, lists website requests, and creates itemised quotations with per-customer quantities, unit charges, discounts, reason tracking, PDF export and email delivery. WhatsApp uses the device share sheet when it supports file sharing; otherwise it downloads the PDF and opens a prefilled chat so the operator can attach the PDF.
- The Company Network / Device Lock described on product pages are **marketing copy** for your ERP/HRM; this portal enforces nothing.

## Branding
Logo and banner artwork live in `assets/img/` (`logo-mark.png`, `logo-full.jpg`, `hero-art.jpg`, `og-image.jpg`, `favicon.png`). Theme colours are the CSS variables at the end of `assets/css/app.css` (navy `--navy-*`, cyan `--cyan`, blue `--blue`).

## Quotation acceptance, invoice, payment and receipt (`payment.html`)

Customer journey, driven by a private link per quotation (`payment.html?q=<Quote_ID>&t=<token>`):

1. Customer opens the link from the quotation email / WhatsApp message and reviews the quote.
2. They type their name and accept. The quotation locks (it can no longer be edited) and an **invoice PDF** downloads and is emailed. The invoice carries your **DuitNow QR**.
3. They pay by **DuitNow QR** (scan the on-screen or PDF QR, then press "I have paid" with their bank reference) or by **FPX via ToyyibPay**.
4. Once payment is verified, a **receipt PDF** is generated, shown on the page and emailed.

Verification, honestly:

- **FPX (ToyyibPay)** is verified automatically. The server asks ToyyibPay whether the bill was paid; the browser redirect and the callback are only triggers, never trusted.
- **DuitNow QR** is a static QR. Banks do not notify us, so the claim goes to *Pending verification*, you get an email, check your bank statement, then press **Confirm payment** on the quotation in the admin console. That issues the receipt.

### One-time setup

1. Add the files in `apps-script/` (`Payments.gs`, `Documents.gs`, updated `Code.gs` and `Seed.gs`) to your Apps Script project. Run **ProEase CMS → Set up / repair tabs** (adds the new Quotations columns).
2. Run **ProEase CMS → Payments setup**. It adds rows to `Company_Profile` and asks for your ToyyibPay secret key and category code (stored in Script Properties, never in the sheet or repo).
3. In `Company_Profile` fill `duitnow_payee` (and optionally `duitnow_id`). Keep `toyyibpay_sandbox` = TRUE and test with a sandbox account at dev.toyyibpay.com before switching it to FALSE and `toyyibpay_enabled` to TRUE.
4. Save your DuitNow QR image as `assets/img/duitnow-qr.png` (PNG or JPG) and commit it. Or put a full URL in `duitnow_qr_url`.
5. **Deploy → Manage deployments → Edit → New version** so the callback and new actions go live. Authorise email again if asked.
6. In the admin console use **Copy payment link**, or just send the quotation: the email and WhatsApp text now include the link.

Run `node tools/test_payments.js` to execute the Apps Script payment logic against mocks.

### Expiry

Each quotation has a fixed **Valid until** date, set in the admin console (changing "Valid for (days)" updates the date and vice versa). The date is printed on the quotation PDF and enforced by the server: the link works until the end of that day (Malaysia time). After that the page shows "expired" with buttons to request a new quotation, and accepting is refused. Re-emailing does not extend it; edit the date instead (only possible before the customer accepts). A quote accepted in time stays payable after the date.


## Linking a product to its live app

In the `Products` tab, put the app's address in the **Preview_URL** column of that product's row (e.g. BijakTutor -> `https://bijaklearn-junior.onrender.com`, ProEase+ -> `https://proease-plus.onrender.com`). The product page then shows an **Open Live App** button (**View Prototype** when the Status is Prototype, **View Sample Website** for portfolio samples). It opens in a new tab. Changes appear within a few minutes; no code change or redeploy is needed.

## Customer intake form (`intake.html`)

A private, one-time form that collects a new customer's project details. You send the link from the admin console; the customer fills it in on their phone, one section at a time; the answers land in the sheet and in **New project requests**.

### New tabs

| Tab | What it holds |
| --- | --- |
| `Intake_Questions` | The questions. Columns: `Section`, `Order`, `Question_ID`, `Label`, `Type`, `Options`, `Required`, `Applies_To`, `Show_If`, `Help_Text`, `Visible`. |
| `Intake_Requests` | One row per link: `Intake_ID` (INT-YYYY-NNN), `Token_Hash`, `Status`, `Created_At`, `Created_By`, `Expires_On`, customer name, email and WhatsApp, `Products`, `Answers_JSON`, `Submitted_At`, `Opened_At`, `Notes`, `Timeline_JSON`, `Enquiry_Ref` (the website request it was sent for, if any), `Previous_ID` (the earlier form an updated form replaces) and `Prefill_JSON` (the earlier answers copied into an updated form; cleared once it is sent back). Missing columns are added automatically on older tabs. |

Editing questions:
- `Type` is one of `text`, `textarea`, `select`, `multiselect`, `radio`, `checkbox`, `number`, `date`, `email`, `phone`, `link`.
- `Options` are separated by ` | `. `Required` is TRUE or FALSE. Set `Visible` to FALSE to hide a question without deleting it. Change `Order` to move it; a section appears where its first question sits.
- `Applies_To` blank means everyone. Otherwise list product slugs (from `Products`, `Project_Links`, or `custom` for Custom project), separated by ` | `.
- `Show_If` shows a question only when an earlier answer matches, for example `q_staff > 30`, `q_country = Other`, `q_country != Malaysia`, `q_pp_modules contains Payroll`, `q_website is empty`. Join rules with `and`. Hidden questions are never required and their answers are not saved.
- `Question_ID` must start with a letter and use only letters, numbers and `_`. Don't rename an ID after forms have been submitted, or old answers lose their label.
- Edits go live within a few seconds (the cache clears on edit, or use **Publish changes now**).

The seeded product sections (ProEase+, BijakLearn, FL by Muhd Isa, Custom project) are starting points: review the wording and options. Check that their `Applies_To` slugs match your `Products` sheet.

### One-time setup

1. Add `apps-script/Intake.gs` to your Apps Script project and replace `Code.gs` with the updated one.
2. Run **ProEase CMS → Set up / repair tabs**. This creates `Intake_Requests` and `Intake_Questions` and seeds the questions only if that tab is empty.
3. Optional: add `intake_page_url` to `Company_Profile` (for example `https://<you>.github.io/ProEase-Labs/intake.html`). Without it, links use `payment_page_url` with `payment.html` swapped for `intake.html`, or the address of the admin page.
4. **Deploy → Manage deployments → Edit → New version** so the new actions go live. Authorise email again if asked.

### How it works

- **Send intake form** (owner only): customer name, email and/or WhatsApp number, one or more products or Custom project, and how many days the link is valid (default 14, up to 90). Then **Copy link**, **Send by email** or **WhatsApp** (opens a chat with a short greeting and the link).
- **Reply on WhatsApp** (owner only): each request card opens WhatsApp (wa.me, no API) to the customer's number with a thank-you message you can edit before sending. Change the wording in `Company_Profile` → `whatsapp_reply_message` (added by **setupSheets**; placeholders `{first_name}`, `{name}`, `{reference}`, `{brand}`). The default lives in `Code.gs` (`WHATSAPP_REPLY_DEFAULT_`) and `assets/js/intake-prefill.js`. A request with no usable number shows a greyed **No WhatsApp number** button.
- **Send fill-up form from a request** (owner only): each website request under **Requests** has its own **Send fill-up form** button. It opens the same form filled in from that request: name, email, WhatsApp and the product (matched to a `Products` slug by name or slug, otherwise **Custom project**). Edit anything before you create the link. The intake row stores the request's `Reference` in `Enquiry_Ref`, the request card shows the linked intake ID and status, and the intake detail has **Open enquiry**. If an open or submitted intake already exists for that request, the console asks before sending another.
- **Add enquiry** (owner only, under **Requests**): log an enquiry that came by phone, WhatsApp, walk-in, email, social media, referral or an event. It is saved to `Enquiries_&_Requests` with a normal `PEL-` reference, `Source_Page` set to `Manual: <how it came in>` and `Status` New, so it gets the same **Send fill-up form** and **Build quotation** buttons. Needs the updated `Code.gs`.
- **Send updated form** (owner only, on a submitted intake): creates a new one-time link with the customer's earlier answers already filled in (the consent tick is asked again), so they only change what is needed. The earlier record is kept with status `Superseded`, its link stays closed and it is hidden from the list unless you filter for it; the new record shows **Replaces** and the old one **Replaced by**. The earlier answers are only returned to the new, unused link and are removed from the row once it is sent back.
- **Delete** (owner only): marks an intake `Deleted` (the row and any answers stay in the sheet), closes its link and hides it from the list and the request card. A fresh form can then be sent from the request; deleted forms are ignored by the "already sent" warning.
- The link is `intake.html?i=<Intake_ID>&t=<token>`. The token is 64 random characters and only a salted hash is stored, so copy the link when it is shown. To send it again later, use **Make a replacement link**: the old link stops working at once, and the timeline records who did it and when.
- The server checks the token on every call. Submitting saves the answers, marks the row Submitted and burns the token in one locked step. After that the link only shows "This form has been submitted and is now closed. Thank you." A second submit is refused. Expired links say so and offer your email and WhatsApp. You get an email for every submission.
- Workers can read requests but cannot send, replace, edit or close them (enforced on the server). The public endpoint returns only what an open link needs and nothing after submission.
- Spam and abuse: hidden honeypot field, double-tap guard, formula-safe answers, and about 10 wrong tokens for one request locks that request's link for 15 minutes.
- **Print or download as PDF** on a request uses your browser's print dialog (choose Save as PDF).

Run `node tools/test_intake.js` to test the intake logic against mocks, and `node tools/test_payments.js` for payments.

## Customers, quotation stages and the Payments tab

### Update the sheet script

1. In Apps Script, replace `Code.gs`, `Payments.gs`, `Documents.gs` and `Intake.gs`, and add a new file `Customers.gs` (paste `apps-script/Customers.gs`).
2. Run **setupSheets** once. It adds `Customer_ID` to `Enquiries_&_Requests`, `Quotations` and `Intake_Requests`, adds `Customer_Type`, `Accepted_Quotes`, `Sources` and `Last_Activity` to `Customers`, adds `Due_Date` to `Quotations`, creates the `Payments` tab (copying in earlier invoices and payments once), adds three `Company_Profile` keys, and gives everyone in your existing records a customer ID. Existing rows are not deleted or moved.
3. **Deploy → Manage deployments → Edit → New version**.

### How it works

- **Customer IDs**: every enquiry (website or added by hand), fill-up form and quotation is matched to a customer by ID, then email, then phone (last 9 digits); name alone only joins people with no contact details. A new person gets the next `CUS-0001` style ID, stamped on the record. Empty details are filled in later; existing ones are never overwritten. **Update from records** on the Customers page does the same for older rows.
- **Customer type**: Enquiry when they have only enquired (or only been sent a fill-up form link), Prospect once they fill in the form or are given a quotation, Customer after one accepted quotation, Repeating customer from the second.
- **Name lookup**: typing a name in the quotation, Add enquiry, Send intake form or Add customer boxes lists matching saved customers; picking one fills their details and links the record to that customer ID.
- **Quotations** shows drafts and sent quotations (filters: Drafts, Sent, Needs a follow-up, Expired, All). Sent means emailed or shared on WhatsApp. Each line can carry a note, shown on the quotation, invoice and payment page. **Mark as accepted** records an acceptance by phone or chat: it issues the invoice number and due date and sends nothing to the customer.
- **New project requests** lists accepted quotations at the top with the invoice, due date, linked enquiry and fill-up forms, and each fill-up form has **Build quotation**.
- **Payments** lists only accepted invoices, payment claims and paid receipts. Invoices that are unpaid and due tomorrow, today or overdue are marked red (default filter **Due soon or overdue**). The due date is set on acceptance: today plus `invoice_due_days` (default 7) in `Company_Profile`. Invoices accepted before this update keep the pay-by date already printed on them. Every invoice and payment event is also logged in the `Payments` tab.
- **Follow-up and reminder messages**: sent quotations show how long they have waited (highlighted after 3 days) with **Follow up on WhatsApp**; unpaid invoices have **Payment reminder**. Both open WhatsApp with a message naming the related quotation, invoice and request numbers. Edit the wording in `Company_Profile` → `whatsapp_followup_message` and `whatsapp_payment_reminder_message` (placeholders `{first_name}`, `{name}`, `{brand}`, `{quote_no}`, `{invoice_no}`, `{documents}`, `{total}`, `{link}`, `{valid_until}`, `{due_date}`).

Run `node tools/test_customers.js` for the customer list, stages, due dates, messages and the Payments tab.

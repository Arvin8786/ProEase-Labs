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


## Sending purchases to BijakTutor / FLbyMuhdIsa (fulfilment)

When a quotation is paid on the ProEase Labs page, the purchase can be written straight into the app that was bought.

1. Add `Fulfilment.gs` to the Apps Script project (with the updated `Code.gs` and `Payments.gs`) and deploy a new version.
2. Run **ProEase CMS > Fulfilment setup**. It creates `Fulfilment_Rules` and `Fulfilment_Log`, with a row each for BijakTutor and FLbyMuhdIsa.
3. In `Fulfilment_Rules`, paste the other app's spreadsheet ID in **Target** (the text between `/d/` and `/edit` in its URL) and set **Enabled** to TRUE. Share that spreadsheet with the Google account that owns the script (Editor).
4. Optional: `Target_Type` = `webhook` posts JSON to an https URL instead (put a token in **Secret**; it is sent as `Authorization: Bearer ...`).

A quotation line is matched by product name (e.g. "BijakTutor — Monthly" -> BijakTutor, plan "Monthly"). Rows go to the `ProEase_Purchases` tab of the target sheet (created automatically with standard columns: Customer_Name, Email, Phone, Product, Plan, Amount, Payment_Ref, Receipt_No, Status...). If the tab already has your own headers, matching columns are filled and the rest left blank. A `ProEase_Ref` column prevents duplicates, so resending is safe. Failures never block payment; check `Fulfilment_Log` and use **Send to app** on the paid row in the admin Payments section to retry.

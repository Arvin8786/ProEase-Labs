# Data model

Everything lives in one Google Sheet. **All reads and writes go through `apps-script/Data.gs`.** New code uses the `DB` facade (`ensure`, `has`, `list`, `listInOrder`, `find`, `insert`, `update`, `updateWhere`); older modules still call the primitives that sit in the same file. To replace the sheet later, rewrite `Data.gs`; screens and the `Registry.gs` module do not change.

Rules that apply to every tab:

- **Additive.** *Set up / repair tabs* creates a missing tab and appends missing columns on the right. It never removes, renames or reorders your columns, and seeds a tab only while it is empty.
- **IDs are stable and unique across products.** `Quote_ID`, `Customer_ID`, `Project_ID`, `Project_Code`, `Intake_ID`, `Invoice_No` and `Receipt_No` are minted once and never reused. Nothing is keyed by product, so a new product cannot collide.
- A product is identified by its **slug** (lower case, letters, numbers, hyphens). Records link to it through `Product_Slug`; to a customer's job through `Project_ID`.
- Secrets are never in the sheet. Signing secrets are Script Properties (`LABS_SIGNING_SECRET__<SLUG>`, `LABS_BRIDGE_SECRET`).

## Lifecycle and links

```
Customers (Customer_ID)
   └─ Project_Links row with Project_Code   (one per product bought; Product_Slug, Quote_ID, Customer_ID)
        ├─ Quotations (Quote_ID; Project_ID, Product_Slug, Customer_ID)  -> invoice -> receipt   (columns on the same row)
        ├─ Setup_Imports (Project_Code)
        └─ later: Subscription (will link by Project_ID + Product_Slug)
Enquiries_&_Requests (Reference) ─ Selected_Product ─> product;  Intake_Requests (Intake_ID, Products, Customer_ID)
Product_Registry (Slug) ─ Stage_Templates (Applies_To) / Plans (Product_Slug) / Message_Templates (Product_Slug)
```

## New in Phase B0 (admin-only, never published to the website)

### Product_Registry — one row per product
| Column | Meaning |
|---|---|
| Slug | Unique key. Same slug as in `Products` if the product is on the public site. |
| Product_Name | Shown in the console, quotes and the overview. |
| Type | `software_product`, `custom_build` or `service`. Chooses the stage list. |
| Status | `live`, `prototype`, `planned`, `retired`. Retired products stay in history and are not offered for new approvals. |
| Public_Page, App_Link, Preview_Link | https links (informational). |
| Owner_Notes | Private notes. Owner only; workers never receive them. |
| Connector | `none`, `proease-plus`, `bijaklearn` or `generic-signed`. |
| Connector_Base_URL | https address the browser calls. Required for the two signed connectors. Owner only. |
| Capabilities | `create_account`, `import_data`, `set_entitlements`, `set_status`, `summary`, separated by `\|`. **Blank = everything the connector supports.** Listing some narrows it; a capability the connector lacks is ignored. |
| Sort_Order, Updated_At | Order in lists; last change. |

First *Set up / repair tabs* with an empty tab seeds one row per `Products` row (ProEase+/ERP/HRM → `proease-plus`, with the address from `proeaseplus_base_url`; `bijaktutor` → `bijaklearn`; the rest `none`). Until then the same defaults are derived on the fly, so nothing waits on the repair.

### Stage_Templates
`Applies_To` (a type **or** a product slug), `Order`, `Stage`, `Requires_Company`, `Ready_Gate`. A product uses its own slug rows if it has any, else its type's rows, else the built-in list. `Requires_Company` = TRUE: the stage waits until the connector has created the account. `Ready_Gate` = TRUE: the stage is reached only through "Ready for customer". Both flags are ignored for a product whose connector cannot create accounts / set status. A row with a blank `Stage` is ignored (that is how the console retires old rows).

Built-in lists: *software_product* Approved, Kickoff, Configuring, Data import, Testing with client, Go-live, Handover. *custom_build* Approved, Discovery, Design, Build, Testing, Delivery, Handover. *service* Approved, Scheduled, In progress, Completed.

### Plans
`Product_Slug`, `Plan_ID`, `Plan_Name`, `Price` (blank until you fill it in), `Billing`, `Seats`, `Entitlements` (`\|`-separated names the product understands), `Active`, `Sort_Order`. Seeded once from the `Tier1..3_Name` columns of `Products`. Prices are configuration, never code.

### Message_Templates
`Product_Slug` (blank = default for all), `Kind` (`followup` or `reminder`), `Text`. Same `{placeholders}` as the Company_Profile messages. Order of use: this product → blank-slug row → `Company_Profile` text → built-in text.

## Existing tabs, with what B0 changed

| Tab | Columns | Change in B0 |
|---|---|---|
| Company_Profile | Key, Value, Notes | none (`proeaseplus_base_url` kept as a fall-back) |
| Products (public) | Visible, Sort_Order, Slug, Product_Name, Category, … Tier1..3_*, Preview_URL | none; still published to the website |
| Project_Links | Project_ID, Project_Name, Project_Type, Status, **Product_Slug**, Public_URL, Preview_URL, Admin_URL, Public_Listing, Sort_Order, Notes, Updated_At + setup columns Project_Code, Customer_ID, Quote_ID, Intake_ID, Setup_Status, Setup_Stage, Setup_Months, Target_Date, Approved_At, Approved_By, ProEasePlus_URL, ProEasePlus_Company_ID, Ready_At, Ready_By, Setup_Checklist_JSON, Setup_Timeline_JSON, Setup_Contact_Line | `Product_Slug` is now also filled on setup projects. Rows without a `Project_Code` are the product directory. |
| Quotations | the 30 columns in `Seed.gs` + Customer_ID, Due_Date | **+ Project_ID, Product_Slug** (appended) |
| Subscriptions, Payment_Schedules, Billing_Timeline, Billing_Reminders | new in Phase B (see `Billing.gs`) | created by repair, additive |
| Quotations | **+ Doc_Kind, Billing_Ref, Billing_Period, Billing_Meta_JSON, Revision, Root_Quote_ID, Superseded_By, Negotiation_JSON** | appended by repair |
| Enquiries_&_Requests | Timestamp, Reference, … Selected_Product, Selected_Plan … Status … + Customer_ID | none |
| Customers | Customer_ID, Name, Company, Email, Phone, Address, Notes, Status, Created_At, Updated_At + Customer_Type, Accepted_Quotes, Sources, Last_Activity | none |
| Intake_Requests / Intake_Questions | see `Intake.gs` (`Applies_To` on a question = product slugs, blank = everyone) | none |
| Payments | Payment_ID, Recorded_At, Event, Quote_ID, Invoice_No, Receipt_No, Customer_ID, Customer_Name, Method, Amount, Reference, Paid_At, Recorded_By | none |
| Setup_Imports | Import_ID, Project_Code, Template, Action, Rows_Add, Rows_Overwrite, Errors, Warnings, Outcome, Confirmed, By, At | none (counts only; never file contents) |
| Website_Features, Internal_Users | see `Seed.gs` | none |

## How a record is assigned to a product (reports)

A quotation belongs to: its own `Product_Slug`; else its project's; else the project linked to it through `Quote_ID`; else the product chosen on its enquiry (`Selected_Product`, by slug or name); else `(unassigned)`. Older quotations therefore group correctly without any edit.

## Overview columns
Open requests (New / Contacted / Demo Scheduled / Quoted), quotes out (given to the customer, not yet accepted), accepted, invoiced, paid, active customers (different customers with a paid quotation), setup in progress (not at the last stage and not Ready), overdue (invoiced, unpaid, `Due_Date` before today).

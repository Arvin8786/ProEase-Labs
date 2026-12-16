# Audit: what was hard-wired to one product (before Phase B0)

Done before the refactor. "Generalised" says what replaced it; the code is in `apps-script/Registry.gs` unless stated.

| Where | What was hard-wired | How it was generalised |
|---|---|---|
| `Setup.gs` `SETUP_.STAGES` | One stage list (Approved … Handover) for every project | `Stage_Templates` tab, by product type or product slug. `SETUP_.STAGES` stays only as the built-in default. |
| `Setup.gs` `setupStageProblem_`, `setup-core.js` `stageProblem` | "Data import and later need the company", "Go-live / Handover only through Ready", spelled out by stage name | Two flags on each stage row (`Requires_Company`, `Ready_Gate`). Both sides read the same rows; a parity test covers them. |
| `Setup.gs` `setupStageAfterBack_`, `setupStatusDone_` | The strings `Go-live` and `Testing with client` | Taken from the first `Ready_Gate` stage and the stage before it. |
| `Setup.gs` `setupMint_`, `LABS_SIGNING_SECRET` | One signing secret for everything | `LABS_SIGNING_SECRET__<SLUG>` per product. The old single property is still used, for the ProEase+ connector only, so nothing has to be re-entered. |
| `Setup.gs` `SETUP_.SCOPES`, `setupToken_` | Every project could mint every `labs:*` scope | A connector declares its capabilities; a scope is refused unless the product's connector and capability list allow it. |
| `Setup.gs` `setupBaseUrl_`, `Project_Links.ProEasePlus_URL`, `Company_Profile.proeaseplus_base_url` | One ProEase+ address | `Product_Registry.Connector_Base_URL` per product (https only). The project field and the old Company_Profile key still work as fall-backs. |
| `Project_Links.ProEasePlus_Company_ID` | A ProEase+ company id | Same column, now "the account id the connector created". Not renamed so existing rows keep working. |
| `Setup.gs` `setupApprove_` | Always started at stage 0 of the ProEase+ list and left `Product_Slug` empty | Takes a product; starts at that product's first stage; writes `Product_Slug` on the project and `Project_ID` + `Product_Slug` on the quotation. Blank product = the old behaviour. |
| `Code.gs` `adminData` | Returned `SETUP_.STAGES` only | Also returns `registry` (products, stages per product, capabilities, connectors, plans, overview). |
| `Code.gs` `BIJAK_ADMIN_ACTIONS_`, menu items | BijakLearn tab and menu wired by name | BijakLearn is the `bijaklearn` connector (server-bridge). The nav link shows only if a product in the registry uses it. |
| `BijakLearn.gs` | URL and secret fixed to BijakLearn | Unchanged in behaviour; now one connector among several. Its secret is `LABS_BRIDGE_SECRET` (its own, not shared). |
| `admin.html` | Static "Customer setup" copy and company card for ProEase+; one BijakLearn nav link | Panels are drawn from capabilities; wording uses the product's name; the Overview gains a per-product table. |
| `setup-core.js` / `setup.js` | `Core.STAGES`, company form, master files, ready card for every project | Panels hidden when the connector lacks the capability (`assets/js/connectors.js`). The company form's field list is still the ProEase+ one (see "Not generalised"). |
| `Intake.gs` seed questions | Sections "ProEase+", "BijakLearn", "FL by Muhd Isa" | These were already sheet data (`Intake_Questions.Applies_To` by slug). Registry products are now offered when you create a form. |
| `Intake.gs` `intakeKnownProducts_` | Only the public Products tab | Also registry products. |
| `Seed.gs` `inquiryCategories` | "ProEase+ Bundle & DB Setup" etc. | Left as public catalogue copy (it is website content, edited in the sheet). |
| `Payments.gs` follow-up / reminder wording | One text from `Company_Profile` | `Message_Templates` per product, then the company text, then the built-in text. |
| Quotations | No link to a product or project | Additive columns `Project_ID`, `Product_Slug`. Older rows are grouped through their enquiry. |
| `Code.gs` `syncProjectDirectory_` | Any row with a `Product_Slug` counted as that product's directory row | Only rows without a `Project_Code` count, so setup projects (which now carry a slug) never hide a catalogue product. |
| `index.html`, `intake-prefill.js` | Marketing copy and a name-to-slug map | Public content. Not part of the controller; left alone. |
| Sheet access | About 100 direct sheet calls across four modules | Primitives moved to `Data.gs` with a `DB` facade. `Registry.gs` uses `DB` only (a test enforces zero direct calls); older modules still call the primitives (a test caps the number at 75 so it can only go down). |

## Not generalised (on purpose)

- The ProEase+ company form (industry presets, size tiers, MY/SG registration). A second product with its own account fields needs its own form; the generic connector sends the same company payload for now.
- The master-file import flow is ProEase+'s (previewId, templates, allOrNothing). A generic product gets it only if its server speaks the same routes.
- The public website (`index.html`, product pages) still reads the public `Products` tab. The registry is admin-only by design.

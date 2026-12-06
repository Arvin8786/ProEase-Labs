#!/usr/bin/env python3
"""Builds ProEase_Labs_CMS.xlsx (Start Here + the 3 CMS tabs, with dropdowns) from tools/build_seed.py. Upload it to Google Drive to get the Google Sheet."""
import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build_seed as S
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.utils import get_column_letter as L

NAVY, CYAN, SOFT, WHITE = "061633", "0891B2", "E6F6FD", "FFFFFF"
F = "Arial"
hdr_font = Font(name=F, bold=True, color=WHITE, size=10)
hdr_fill = PatternFill("solid", fgColor=NAVY)
body = Font(name=F, size=10)
bold = Font(name=F, size=10, bold=True)
wrap = Alignment(wrap_text=True, vertical="top")
thin = Side(style="thin", color="D5DBE6")
box = Border(top=thin, bottom=thin, left=thin, right=thin)
edit_fill = PatternFill("solid", fgColor="FFF9DB")   # cells owners are expected to edit

wb = Workbook()

# ---------------- Start Here ----------------
ws = wb.active; ws.title = "Start Here"
ws.sheet_view.showGridLines = False
ws.column_dimensions["A"].width = 3; ws.column_dimensions["B"].width = 34; ws.column_dimensions["C"].width = 96
def put(r, c, v, font=body, fill=None, al=wrap):
    cell = ws.cell(row=r, column=c, value=v); cell.font = font; cell.alignment = al
    if fill: cell.fill = fill
    return cell
put(2, 2, "ProEase Labs website control sheet", Font(name=F, size=18, bold=True, color=NAVY), al=Alignment(vertical="center"))
put(3, 2, "Everything on the website is controlled from the three tabs in this file. Edit a cell, and the site updates within about 10 minutes (use ProEase CMS > Publish changes now to speed it up).", body)
ws.merge_cells("B3:C3"); ws.row_dimensions[3].height = 32
rows = [
 ("WHAT TO EDIT", None),
 ("Phone and WhatsApp number", "Company_Profile tab, row whatsapp_number. Digits only with the country code, no + and no spaces (example 60123456789). This number powers every WhatsApp button on the site."),
 ("Email address", "Company_Profile tab, row contact_email."),
 ("Social media links", "Company_Profile tab, rows linkedin_url, instagram_url, tiktok_url, youtube_url. Leave one blank to hide that icon."),
 ("Home page headline and intro", "Company_Profile tab, rows hero_headline, hero_subheadline and the two hero button rows."),
 ("Which product is featured on the home page", "Company_Profile tab, row featured_product_slug. Type the Slug of a Business Suite product from the Products tab (example proease-plus). The big card on the home page switches to that product."),
 ("Show, hide or reorder a product", "Products tab, columns Visible (TRUE or FALSE) and Sort_Order (smaller numbers come first). A hidden product disappears from the sidebar, the home page and its own page."),
 ("Product details", "Products tab, one row per product: Tagline, Short_Description, Status, Overview, Why_Switch, Customization, Key_Benefits, How_It_Works and the rest. Each column is one block on that product's page."),
 ("Prices and plans", "Products tab, columns Tier1 to Tier3 (Name, Price, Billing, Features, CTA, Checkout_URL, Badge, Inquiry_Type). Each filled tier becomes a pricing card."),
 ("Direct payment or subscribe link", "Paste your payment link into that tier's Checkout_URL. The tier button then opens the link. Leave it empty and the button opens the enquiry form with the plan pre-filled."),
 ("Add a new product", "Add a new row at the bottom of Products. Give it a unique lowercase Slug (letters, numbers, hyphens). It appears in the sidebar, the home page and gets its own page automatically."),
 ("Enquiries from the website", "Enquiries_&_Requests tab. New leads are added by the website. Use the Status column to track follow-up. Do not rename the headers."),
 ("TEXT FORMAT RULES", None),
 ("Lists", "Separate items with a vertical bar surrounded by spaces:  item one | item two | item three"),
 ("Title and description pairs", "Use two colons surrounded by spaces:  Title :: Description. Several pairs are separated by the vertical bar."),
 ("Yellow cells", "In Company_Profile, the Value column is the one to edit. Do not change the Key column; the website looks rows up by that exact name."),
 ("SETUP (ONE TIME)", None),
 ("1. Add the script", "Extensions > Apps Script. Replace the default code with Code.gs, add a second file named Seed.gs, and save. Both files are in the apps-script folder of the GitHub repository."),
 ("2. Deploy", "Deploy > New deployment > Web app. Execute as: Me. Who has access: Anyone. Copy the Web app URL that ends in /exec."),
 ("3. Connect the website", "Paste that URL as API_URL in assets/js/config.js in the GitHub repository and commit. After that, the website reads this sheet."),
 ("4. Check your work", "Reload this sheet. A ProEase CMS menu appears. Run Check my content for mistakes whenever you change something important."),
]
r = 5
for a, b in rows:
    if b is None:
        put(r, 2, a, Font(name=F, size=10, bold=True, color=WHITE), PatternFill("solid", fgColor=CYAN)); put(r, 3, "", body, PatternFill("solid", fgColor=CYAN))
        ws.row_dimensions[r].height = 20
    else:
        put(r, 2, a, bold); put(r, 3, b, body)
        ws.cell(row=r, column=2).border = Border(bottom=thin); ws.cell(row=r, column=3).border = Border(bottom=thin)
        ws.row_dimensions[r].height = max(22, 15 * (1 + len(b) // 95))
    r += 1

# ---------------- Company_Profile ----------------
cp = wb.create_sheet("Company_Profile")
for i, h in enumerate(["Key", "Value", "Notes"], 1):
    c = cp.cell(row=1, column=i, value=h); c.font = hdr_font; c.fill = hdr_fill; c.alignment = Alignment(vertical="center")
for r, (k, v, n) in enumerate(S.COMPANY, 2):
    a = cp.cell(row=r, column=1, value=k); a.font = bold; a.alignment = wrap; a.border = box
    b = cp.cell(row=r, column=2, value=("'" + v if False else v)); b.font = body; b.alignment = wrap; b.fill = edit_fill; b.border = box
    if k == "whatsapp_number": b.number_format = "@"
    c = cp.cell(row=r, column=3, value=n); c.font = Font(name=F, size=9, italic=True, color="5B6B86"); c.alignment = wrap; c.border = box
cp.column_dimensions["A"].width = 28; cp.column_dimensions["B"].width = 80; cp.column_dimensions["C"].width = 50
cp.freeze_panes = "B2"; cp.row_dimensions[1].height = 22
slugs = ",".join(p["Slug"] for p in S.PRODUCTS if p["Category"] == "Business Suite")
for r, (k, v, n) in enumerate(S.COMPANY, 2):
    if k == "featured_product_slug":
        dv = DataValidation(type="list", formula1='"%s"' % slugs, allow_blank=True, showErrorMessage=True, errorTitle="Pick a Business Suite slug", error="Use one of the Business Suite slugs from the Products tab, or leave blank.")
        cp.add_data_validation(dv); dv.add("B%d" % r)

# ---------------- Products ----------------
pr = wb.create_sheet("Products")
H = S.PRODUCT_HEADERS
for i, h in enumerate(H, 1):
    c = pr.cell(row=1, column=i, value=h); c.font = hdr_font; c.alignment = Alignment(wrap_text=True, vertical="center")
    c.fill = PatternFill("solid", fgColor=CYAN if h.startswith("Tier") else NAVY)
rows = S.product_rows()
for r, row in enumerate(rows, 2):
    for i, h in enumerate(H, 1):
        v = row[h]
        if h in ("Visible",): v = (str(v).upper() == "TRUE")
        elif h == "Sort_Order": v = int(v)
        c = pr.cell(row=r, column=i, value=v); c.font = body; c.alignment = wrap; c.border = box
pr.row_dimensions[1].height = 30
widths = {"Visible": 9, "Sort_Order": 10, "Slug": 22, "Product_Name": 22, "Category": 18, "Sidebar_Pill": 14, "Tagline": 36, "Short_Description": 50, "Status": 16,
          "Monetization_Model": 24, "Icon": 12, "Hero_Image_URL": 24, "Accent_Color": 12, "Value_Highlight": 44, "Overview": 60, "Why_Switch": 60, "Customization": 50,
          "Database_Security": 60, "Bundle_Components": 50, "How_It_Works": 50, "Key_Benefits": 50, "Default_Inquiry_Type": 26, "Primary_CTA_Label": 20, "Pricing_Note": 40}
for i, h in enumerate(H, 1):
    pr.column_dimensions[L(i)].width = widths.get(h, {"Name": 22, "Price": 16, "Billing": 22, "Features": 46, "CTA": 20, "Checkout_URL": 30, "Badge": 14, "Inquiry_Type": 26}.get(h.split("_", 1)[-1], 20))
pr.freeze_panes = "E2"
last = max(60, len(rows) + 40)
def dv(col, items, title):
    i = H.index(col) + 1
    d = DataValidation(type="list", formula1='"%s"' % ",".join(items), allow_blank=True, showErrorMessage=True, errorTitle=title, error="Choose a value from the list.")
    pr.add_data_validation(d); d.add("%s2:%s%d" % (L(i), L(i), last))
dv("Visible", ["TRUE", "FALSE"], "Visible")
dv("Category", ["Business Suite", "Apps & Prototypes"], "Category")
dv("Status", ["Flagship Bundle", "Production Ready", "Prototype", "Coming Soon"], "Status")
dv("Monetization_Model", ["License + Custom DB", "All-in-One Bundle + DB", "Monthly Subscription", "Subscription / One-Time", "Prototype / Custom Rollout"], "Monetization model")
dv("Icon", ["layers", "package", "users", "graduation", "sparkles", "compass", "flask", "box", "mail", "shield", "database", "wrench"], "Icon")
for t in (1, 2, 3):
    dv("Tier%d_Inquiry_Type" % t, S.INQUIRY_CATEGORIES, "Inquiry type")
dv("Default_Inquiry_Type", S.INQUIRY_CATEGORIES, "Inquiry type")

# ---------------- Enquiries ----------------
en = wb.create_sheet("Enquiries_&_Requests")
for i, h in enumerate(S.ENQUIRY_HEADERS, 1):
    c = en.cell(row=1, column=i, value=h); c.font = hdr_font; c.fill = hdr_fill; c.alignment = Alignment(vertical="center")
    en.column_dimensions[L(i)].width = {"Timestamp": 19, "Reference": 16, "Message_Requirements": 50, "Source_Page": 30, "Referrer": 24, "UTM": 18, "User_Agent": 24, "Follow_Up_Notes": 36}.get(h, 20)
en.freeze_panes = "C2"; en.row_dimensions[1].height = 22
d = DataValidation(type="list", formula1='"New,Contacted,Demo Scheduled,Quoted,Won,Lost"', allow_blank=True)
en.add_data_validation(d); d.add("Q2:Q1000")
for i, color in enumerate(["0891B2", "061633", "0F2A5A", "7F96BD"]):
    pass
ws.sheet_properties.tabColor = CYAN; cp.sheet_properties.tabColor = "F59E0B"; pr.sheet_properties.tabColor = "22C55E"; en.sheet_properties.tabColor = "7F96BD"

out = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "sheets", "ProEase_Labs_CMS.xlsx")
wb.save(out); print("saved", out, os.path.getsize(out))

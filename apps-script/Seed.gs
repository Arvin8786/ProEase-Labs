/**
 * Seed.gs - AUTO-GENERATED schema for the sheet-backed CMS.
 * Product data and prices are read from the Google Sheet, never from this file.
 */
var SEED = {
  companyHeaders: ["Key", "Value", "Notes"],
  company: [],
  productHeaders: ["Visible", "Sort_Order", "Slug", "Product_Name", "Category", "Sidebar_Pill", "Tagline", "Short_Description", "Status", "Monetization_Model", "Icon", "Hero_Image_URL", "Accent_Color", "Value_Highlight", "Overview", "Why_Switch", "Customization", "Database_Security", "Bundle_Components", "How_It_Works", "Key_Benefits", "Default_Inquiry_Type", "Primary_CTA_Label", "Pricing_Note", "Tier1_Name", "Tier1_Price", "Tier1_Billing", "Tier1_Features", "Tier1_CTA", "Tier1_Checkout_URL", "Tier1_Badge", "Tier1_Inquiry_Type", "Tier2_Name", "Tier2_Price", "Tier2_Billing", "Tier2_Features", "Tier2_CTA", "Tier2_Checkout_URL", "Tier2_Badge", "Tier2_Inquiry_Type", "Tier3_Name", "Tier3_Price", "Tier3_Billing", "Tier3_Features", "Tier3_CTA", "Tier3_Checkout_URL", "Tier3_Badge", "Tier3_Inquiry_Type", "Preview_URL"],
  products: [],
  projectHeaders: ["Project_ID", "Project_Name", "Project_Type", "Status", "Product_Slug", "Public_URL", "Preview_URL", "Admin_URL", "Public_Listing", "Sort_Order", "Notes", "Updated_At"],
  featureHeaders: ["Feature_ID", "Feature_Name", "Description", "Default_Price", "Active", "Sort_Order", "Updated_At"],
  websiteFeatures: [
    ["product-catalogue", "Product catalogue & product pages", "A browsable catalogue with individual product information.", "", "TRUE", 10, ""],
    ["categories-search", "Product categories, search & filters", "Help customers find products with categories and filters.", "", "TRUE", 20, ""],
    ["shopping-cart", "Shopping cart & order placement", "Let customers add items and submit orders online.", "", "TRUE", 30, ""],
    ["online-checkout", "Online checkout & payment integration", "Connect checkout to supported online payment options.", "", "TRUE", 40, ""],
    ["delivery-options", "Delivery, shipping & pickup options", "Show delivery areas, shipping choices and collection options.", "", "TRUE", 50, ""],
    ["order-management", "Order management & notifications", "Track incoming orders and send status updates.", "", "TRUE", 60, ""],
    ["customer-accounts", "Customer accounts & order history", "Give customers a place to review their orders.", "", "TRUE", 70, ""],
    ["customer-feedback", "Customer reviews & testimonials", "Display customer feedback and testimonials.", "", "TRUE", 80, ""],
    ["video-gallery", "Video gallery & embedded videos", "Display product or business videos on the website.", "", "TRUE", 90, ""],
    ["chat-assistant", "General assistant chatbot", "Add a general-purpose assistant for common visitor questions.", "", "TRUE", 100, ""],
    ["promotions", "Promotions, coupons & campaigns", "Run offers, discount codes and promotional campaigns.", "", "TRUE", 110, ""],
    ["loyalty", "Loyalty or rewards programme", "Reward repeat customers with a configurable programme.", "", "TRUE", 120, ""],
    ["whatsapp-contact", "WhatsApp and contact links", "Make it easy for customers to contact the business.", "", "TRUE", 130, ""],
    ["mobile-design", "Mobile-friendly design", "Optimise the website for mobile screens and touch use.", "", "TRUE", 140, ""],
    ["seo", "Search visibility (SEO)", "Set up key page metadata and search-friendly structure.", "", "TRUE", 150, ""],
    ["analytics", "Analytics & reporting", "Measure key website visits and activity.", "", "TRUE", 160, ""]
  ],
  customerHeaders: ["Customer_ID", "Name", "Company", "Email", "Phone", "Address", "Notes", "Status", "Created_At", "Updated_At"],
  userHeaders: ["User_ID", "Email", "Display_Name", "Role", "Status", "Password_Salt", "Password_Hash", "Must_Change_Password", "Session_Version", "Created_At", "Updated_At", "Last_Login_At"],
  websiteInquiryCategory: "Website & E-commerce Build",
  websiteFeatureOptions: "Product catalogue & product pages | Product categories, search & filters | Shopping cart & order placement | Online checkout & payment integration | Delivery, shipping & pickup options | Order management & notifications | Customer accounts & order history | Customer reviews & testimonials | Video gallery & embedded videos | General assistant chatbot | Promotions, coupons & campaigns | Loyalty or rewards programme | WhatsApp and contact links | Mobile-friendly design | Search visibility (SEO) | Analytics & reporting",
  enquiryHeaders: ["Timestamp", "Reference", "Name", "Company", "Email", "Phone_WhatsApp", "Inquiry_Category", "Selected_Product", "Selected_Plan", "Budget", "Timeline", "Requested_Features", "Message_Requirements", "Source_Page", "Referrer", "UTM", "User_Agent", "Status", "Follow_Up_Notes"],
  quoteHeaders: ["Quote_ID", "Request_Reference", "Created_At", "Customer_Name", "Customer_Company", "Customer_Email", "Customer_Phone", "Currency", "Line_Items_JSON", "Subtotal", "Discount_Type", "Discount_Value", "Discount_Amount", "Total", "Validity_Days", "Discount_Reason", "Notes", "Status", "Sent_At", "Accepted_At", "Accepted_By", "Invoice_No", "Payment_Method", "Payment_Status", "Payment_Ref", "Amount_Paid", "Paid_At", "Receipt_No", "Toyyib_BillCode", "Valid_Until"],
  inquiryCategories: ["Website & E-commerce Build", "Custom Software Build", "ProEase+ Bundle & DB Setup", "License Purchase & DB Setup", "Subscription Inquiry", "One-Time License Purchase", "Prototype Walkthrough", "Demo Request"]
};

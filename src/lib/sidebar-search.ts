export interface SearchableSidebarItem {
  to: string;
  label: string;
  group?: string;
  icon: any;
  keywords?: readonly string[];
}

export const SIDEBAR_FEATURE_KEYWORDS: Record<string, readonly string[]> = {
  "/": ["home", "overview", "arrivals", "departures", "occupancy", "kpi", "today", "summary"],
  "/group-dashboard": ["consolidated", "multi property", "excella", "sunrise", "group", "kpis"],
  "/house-view": ["room grid", "timeline", "check in", "check out", "move room", "assign room", "front desk", "reception", "lane", "availability"],
  "/calendar": ["arrivals", "departures", "monthly", "schedule", "dates"],
  "/rooms": ["room master", "qr", "placard", "floor", "room guide", "categories"],
  "/rates": ["pricing", "tariff", "weekend", "weekday", "override", "bulk rates"],
  "/rates/fabhotels": ["fabhotels", "ota", "contract", "discrepancy", "price adjustment", "seasonal tariff"],
  "/bookings": ["reservations", "invoice", "folio", "guest", "recycle bin", "search", "new booking", "quick booking"],
  "/whatsapp-inbox": ["leads", "enquiries", "quote", "reply template", "chat", "follow up"],
  "/night-audit": ["end of day", "eod", "business date", "close day", "night audit"],
  "/night-audit/critical-tasks": ["pending check in", "pending check out", "eod blockers"],
  "/night-audit/eod-report": ["end of day report", "daily summary", "collections", "revenue"],
  "/night-audit/history": ["past audits", "closed sessions", "audit history"],
  "/dues": ["due collection", "balance", "pending payment", "overdue", "collect"],
  "/cash": ["cashbook", "cash in", "cash out", "petty cash", "expenses", "handover", "cash audit"],
  "/complaints": ["issues", "maintenance", "tickets", "guest complaint", "service recovery"],
  "/customers": ["guests", "profiles", "id documents", "kyc", "phone", "repeat guest"],
  "/staff-management": ["hr", "employees", "attendance", "salary", "payroll", "kiosk", "face scan", "shifts", "pagarbook"],
  "/my-hr": ["my hr", "payslip", "self service", "leave", "attendance", "punch"],
  "/master-data": ["masters", "payment modes", "charge categories", "lead sources", "tags", "expense types"],
  "/operations/service-desk": ["guest requests", "sla", "early check in", "late checkout", "room service", "concierge"],
  "/housekeeping": ["cleaning", "room status", "dirty", "clean", "dnd", "tasks"],
  "/housekeeping/assignments": ["hk assignments", "allocate rooms", "maid", "attendant"],
  "/reporting/housekeeping": ["work history", "hk report", "cleaning log"],
  "/operations/linen-types": ["linen", "bedsheet", "towel", "laundry items"],
  "/operations/hk-issue-types": ["hk issues", "maintenance categories"],
  "/laundry": ["wash", "linen batch", "vendor", "dirty linen"],
  "/operations/inventory": ["stock", "consumables", "amenities", "restock"],
  "/operations/vendors": ["suppliers", "contacts", "kitchen vendors"],
  "/operations/food-orders": ["room service", "dining", "kot", "food", "pos"],
  "/kitchen": ["kds", "kitchen queue", "kot", "cooking", "orders"],
  "/menu": ["menu master", "dishes", "food prices", "import menu", "docx", "pdf"],
  "/utilities/payment-links": ["razorpay", "pay link", "online payment", "send link"],
  "/utilities/gst-calculator": ["tax", "gst", "cgst", "sgst", "igst", "forward", "reverse"],
  "/utilities/counter-upi": ["upi qr", "qr code", "scan pay", "counter payment"],
  "/utilities/quote-estimator": ["stay quote", "estimate", "tariff calculator", "whatsapp quote"],
  "/utilities/fabhotels-mobile-requests": ["fabhotels", "mobile", "phone", "bulk", "request", "email", "pre check in"],
  "/reporting/owner-dashboard": ["owner kpi", "revpar", "adr", "occupancy", "executive"],
  "/reporting/crm-analytics": ["lead conversion", "sources", "funnel", "crm"],
  "/reporting/payments": ["payment reports", "ocr", "unverified", "upi", "receipts", "transactions"],
  "/reporting/laundry": ["laundry report", "wash history"],
  "/reporting/staff": ["staff report", "attendance report", "payroll report"],
  "/reporting/activity": ["audit log", "activity tracking", "who did what", "history"],
  "/operations/copilot-log": ["copilot audit log", "ai prompts", "voice commands", "assistant log"],
  "/finance/tax-summary": ["gst summary", "gstr", "hsn", "sac", "ca export"],
  "/finance/expenses": ["expense ledger", "bills", "vendor payments", "gst input"],
  "/finance/pnl": ["annual p&l", "itr", "profit and loss", "income statement"],
  "/users/management": ["create user", "reset password", "deactivate", "staff login"],
  "/users/roles": ["role permissions", "matrix", "super admin", "owner", "front office"],
  "/users/access": ["per user override", "grant", "deny", "access management"],
  "/settings/general": ["property", "hotel details", "timezone"],
  "/settings/operations": ["check in time", "check out time", "tax rate", "early late rules"],
  "/settings/branding": ["logo", "gstin", "address", "invoice header", "signature", "sunrise launch"],
  "/settings/crm": ["notifications", "abandonment", "google review", "whatsapp"],
  "/settings/documents": ["id retention", "kyc purge", "aadhaar", "passport"],
  "/settings/payment-settings": ["upi id", "vpa", "razorpay", "bank details"],
  "/settings/integrations": ["ota", "makemytrip", "booking.com", "goibibo", "hotelzify", "email sync"],
  "/settings/recycle-bin": ["deleted bookings", "restore", "purge", "retention"],
};

export function filterSidebarSearchItems<T extends SearchableSidebarItem>(
  items: readonly T[],
  query: string,
): T[] {
  const clean = query.trim().toLowerCase();
  if (!clean) return [];
  const tokens = clean.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [];

  const scored: Array<{ item: T; score: number }> = [];
  for (const item of items) {
    const labelLow = item.label.toLowerCase();
    const groupLow = (item.group ?? "").toLowerCase();
    const kw = (item.keywords ?? SIDEBAR_FEATURE_KEYWORDS[item.to] ?? []).join(" ").toLowerCase();
    const haystack = `${labelLow} ${groupLow} ${kw} ${item.to.toLowerCase()}`;
    if (!tokens.every((t) => haystack.includes(t))) continue;

    let score = 3;
    if (labelLow.startsWith(clean)) score = 0;
    else if (labelLow.includes(clean)) score = 1;
    else if (groupLow.includes(clean)) score = 2;
    scored.push({ item, score });
  }

  scored.sort((a, b) => a.score - b.score || a.item.label.localeCompare(b.item.label));
  return scored.map((s) => s.item);
}

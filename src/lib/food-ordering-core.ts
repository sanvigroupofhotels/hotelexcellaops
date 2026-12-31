/**
 * Pure multi-kitchen food ordering, margin calculation, CSV parsing, KOT splitting,
 * Room QR URL generation, and WhatsApp KOT formatting utilities (zero I/O).
 */
import { applyTaxes } from "@/lib/pricing";
import { getPropertyDomainConfig, getPublicFoodMenuUrl } from "@/lib/property-domain";
import { phoneToWaDigits } from "@/lib/phone";

export type KitchenType = "in_house" | "third_party";
export type MenuPricingStatus = "approved" | "pending_review";
export type KotStatus = "new" | "sent_to_kitchen" | "preparing" | "ready" | "delivered" | "cancelled";
export type VendorPayoutMode = "Cash" | "UPI" | "Bank Transfer";

export const MEAL_SECTIONS = [
  "tiffins",
  "lunch_dinner",
  "beverages",
  "snacks",
  "desserts",
] as const;

export type MealSection = (typeof MEAL_SECTIONS)[number];

export const MEAL_SECTION_LABELS: Record<MealSection, string> = {
  tiffins: "Tiffins",
  lunch_dinner: "Lunch & Dinner",
  beverages: "Beverages",
  snacks: "Snacks",
  desserts: "Desserts",
};

export interface KitchenServiceSlot {
  start: string; // HH:mm (24h IST)
  end: string;   // HH:mm (24h IST)
  label?: string;
}

export interface KitchenServiceHours {
  mode: "all_day" | "slots";
  slots?: KitchenServiceSlot[];
  manual_closed?: boolean;
  manual_closed_reason?: string;
  manual_closed_by?: string;
  manual_closed_at?: string;
}

export interface KitchenAvailabilityStatus {
  isOpen: boolean;
  reason: "open" | "global_closed" | "manual_closed" | "inactive" | "outside_slots" | "invalid_schedule";
  currentSlotLabel: string | null;
  nextOpenLabel: string | null;
  closedMessage: string;
}

export const FOOD_SAC_CODE = "996331";
export const DEFAULT_FOOD_GST_PERCENT = 5;
export const DEFAULT_FOOD_GST_RATE = 0.05;
export const FOOD_ORDER_CUTOFF_MINUTES = 22 * 60 + 25; // 10:25 PM IST
export const FOOD_ORDER_REOPEN_MINUTES = 7 * 60; // 7:00 AM IST
export const FOOD_ORDER_TIMEZONE = "Asia/Kolkata";

export function getIstMinutesOfDay(date: Date = new Date()): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: FOOD_ORDER_TIMEZONE,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const hourRaw = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  const hour = Number.isFinite(hourRaw) ? hourRaw % 24 : 0;
  return hour * 60 + (Number.isFinite(minute) ? minute : 0);
}

export function getFoodOrderingWindowStatus(date: Date = new Date()): {
  isOpen: boolean;
  istMinutes: number;
  cutoffLabel: string;
  reopenLabel: string;
  closedMessage: string;
} {
  const istMinutes = getIstMinutesOfDay(date);
  const isOpen =
    istMinutes >= FOOD_ORDER_REOPEN_MINUTES && istMinutes < FOOD_ORDER_CUTOFF_MINUTES;
  const cutoffLabel = "10:25 PM";
  const reopenLabel = "7:00 AM";
  return {
    isOpen,
    istMinutes,
    cutoffLabel,
    reopenLabel,
    closedMessage: `Kitchen ordering is closed from ${cutoffLabel} to ${reopenLabel} IST. Ordering reopens at ${reopenLabel}.`,
  };
}
export const GITHUB_MENU_IMAGE_BASE =
  "https://raw.githubusercontent.com/sanvigroupofhotels/hotel-excella-orderfood/HEAD/images/";

export interface KitchenRow {
  id: string;
  property_id: string;
  name: string;
  kitchen_type: KitchenType;
  whatsapp_phone: string;
  vendor_tax_percent: number;
  vendor_tax_included: boolean;
  default_margin_percent: number;
  active: boolean;
  service_hours?: KitchenServiceHours | null;
  default_meal_section?: MealSection | null;
  created_at?: string;
  updated_at?: string;
}

export interface MenuItemRow {
  id: string;
  property_id: string;
  kitchen_id: string;
  sort_order: number;
  dietary_type: string;
  category: string;
  meal_section?: MealSection | null;
  name: string;
  description: string;
  image_url: string;
  in_stock: boolean;
  vendor_price: number;
  guest_price: number | null;
  pricing_status: MenuPricingStatus;
  created_at?: string;
  updated_at?: string;
}

export function sortMenuItemsByPriceAsc<
  T extends { guest_price?: number | null; name: string },
>(items: ReadonlyArray<T>): T[] {
  return [...items].sort((a, b) => {
    const pa = a.guest_price == null ? Number.POSITIVE_INFINITY : Number(a.guest_price);
    const pb = b.guest_price == null ? Number.POSITIVE_INFINITY : Number(b.guest_price);
    if (pa !== pb) return pa - pb;
    return String(a.name ?? "").localeCompare(String(b.name ?? ""));
  });
}

export function parseHhMmMinutes(hhmm: string): number | null {
  const m = /^(\d{2}):(\d{2})$/.exec((hhmm ?? "").trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isInteger(h) || !Number.isInteger(min) || h < 0 || h > 23 || min < 0 || min > 59) {
    return null;
  }
  return h * 60 + min;
}

export function formatMinutes12h(minutes: number): string {
  const wrapped = ((minutes % 1440) + 1440) % 1440;
  const h24 = Math.floor(wrapped / 60);
  const min = wrapped % 60;
  const period = h24 >= 12 ? "PM" : "AM";
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(min).padStart(2, "0")} ${period}`;
}

export function validateKitchenServiceHours(
  hours: KitchenServiceHours | null | undefined,
): { valid: boolean; error?: string; normalized: KitchenServiceHours | null } {
  if (hours === null || hours === undefined) return { valid: true, normalized: null };
  if (typeof hours !== "object" || Array.isArray(hours)) {
    return { valid: false, error: "Invalid kitchen schedule format.", normalized: null };
  }
  if (hours.manual_closed !== undefined && typeof hours.manual_closed !== "boolean") {
    return { valid: false, error: "Invalid manual_closed flag.", normalized: null };
  }
  const rawReason = (hours as any).manual_closed_reason;
  const rawBy = (hours as any).manual_closed_by;
  const rawAt = (hours as any).manual_closed_at;
  if (
    (rawReason !== undefined && rawReason !== null && typeof rawReason !== "string") ||
    (rawBy !== undefined && rawBy !== null && typeof rawBy !== "string") ||
    (rawAt !== undefined && rawAt !== null && typeof rawAt !== "string")
  ) {
    return { valid: false, error: "Invalid manual closure metadata.", normalized: null };
  }
  const manualClosed = Boolean(hours.manual_closed);
  const manualMeta = manualClosed
    ? {
        manual_closed: true,
        ...(typeof rawReason === "string" && rawReason.trim()
          ? { manual_closed_reason: rawReason.trim() }
          : {}),
        ...(typeof rawBy === "string" && rawBy.trim()
          ? { manual_closed_by: rawBy.trim() }
          : {}),
        ...(typeof rawAt === "string" && rawAt.trim()
          ? { manual_closed_at: rawAt.trim() }
          : {}),
      }
    : {};
  if (hours.mode === "all_day") {
    return {
      valid: true,
      normalized: { mode: "all_day", ...manualMeta },
    };
  }
  if (hours.mode !== "slots") {
    return { valid: false, error: "Invalid kitchen schedule mode.", normalized: null };
  }
  if (!Array.isArray(hours.slots) || hours.slots.length === 0) {
    return { valid: false, error: "Add at least one time slot or choose All Day.", normalized: null };
  }
  const cleaned: KitchenServiceSlot[] = [];
  for (const s of hours.slots) {
    if (!s || typeof s !== "object" || typeof s.start !== "string" || typeof s.end !== "string") {
      return { valid: false, error: "All time slots must be valid objects.", normalized: null };
    }
    const startMin = parseHhMmMinutes(s.start);
    const endMin = parseHhMmMinutes(s.end);
    if (startMin === null || endMin === null) {
      return { valid: false, error: "All time slots must use valid HH:MM times.", normalized: null };
    }
    if (startMin >= endMin) {
      return { valid: false, error: `Slot end time (${s.end}) must be after start time (${s.start}).`, normalized: null };
    }
    cleaned.push({
      start: s.start.trim(),
      end: s.end.trim(),
      ...(typeof s.label === "string" && s.label.trim() ? { label: s.label.trim() } : {}),
    });
  }
  cleaned.sort((a, b) => (parseHhMmMinutes(a.start) ?? 0) - (parseHhMmMinutes(b.start) ?? 0));
  for (let i = 1; i < cleaned.length; i++) {
    const prevEnd = parseHhMmMinutes(cleaned[i - 1].end) ?? 0;
    const currStart = parseHhMmMinutes(cleaned[i].start) ?? 0;
    if (prevEnd > currStart) {
      return {
        valid: false,
        error: `Time slots cannot overlap (${cleaned[i - 1].start}-${cleaned[i - 1].end} and ${cleaned[i].start}-${cleaned[i].end}).`,
        normalized: null,
      };
    }
  }
  return {
    valid: true,
    normalized: {
      mode: "slots",
      slots: cleaned,
      ...manualMeta,
    },
  };
}

export function getKitchenAvailabilityStatus(
  kitchen: Pick<KitchenRow, "name" | "active" | "service_hours">,
  nowDate: Date = new Date(),
): KitchenAvailabilityStatus {
  const globalWin = getFoodOrderingWindowStatus(nowDate);
  const istMinutes = globalWin.istMinutes;
  const hours = kitchen.service_hours ?? null;

  if (!kitchen.active) {
    return {
      isOpen: false,
      reason: "inactive",
      currentSlotLabel: null,
      nextOpenLabel: null,
      closedMessage: "These items are currently unavailable.",
    };
  }

  let normalizedHours: KitchenServiceHours | null = null;
  if (hours !== null && hours !== undefined) {
    const validated = validateKitchenServiceHours(hours);
    if (!validated.valid || !validated.normalized) {
      return {
        isOpen: false,
        reason: "invalid_schedule",
        currentSlotLabel: null,
        nextOpenLabel: null,
        closedMessage: "These items are currently unavailable.",
      };
    }
    normalizedHours = validated.normalized;
  }

  if (normalizedHours?.manual_closed) {
    return {
      isOpen: false,
      reason: "manual_closed",
      currentSlotLabel: null,
      nextOpenLabel: null,
      closedMessage: "These items are temporarily unavailable right now.",
    };
  }

  if (!globalWin.isOpen) {
    const isEveningAfterCutoff = istMinutes >= FOOD_ORDER_CUTOFF_MINUTES;
    const daySuffix = isEveningAfterCutoff ? " tomorrow" : "";
    let nextLabel: string | null = `${globalWin.reopenLabel} IST${daySuffix}`;
    if (normalizedHours?.mode === "slots") {
      const parsed = (normalizedHours.slots ?? [])
        .map((s) => ({ start: parseHhMmMinutes(s.start)!, end: parseHhMmMinutes(s.end)! }))
        .filter((s) => s.end > FOOD_ORDER_REOPEN_MINUTES && s.start < FOOD_ORDER_CUTOFF_MINUTES)
        .sort((a, b) => a.start - b.start);
      if (parsed.length === 0) {
        return {
          isOpen: false,
          reason: "outside_slots",
          currentSlotLabel: null,
          nextOpenLabel: null,
          closedMessage: "These items are currently unavailable.",
        };
      }
      const effectiveStart = Math.max(parsed[0].start, FOOD_ORDER_REOPEN_MINUTES);
      nextLabel = `${formatMinutes12h(effectiveStart)} IST${daySuffix}`;
    }
    return {
      isOpen: false,
      reason: "global_closed",
      currentSlotLabel: null,
      nextOpenLabel: nextLabel,
      closedMessage: globalWin.closedMessage,
    };
  }

  if (!normalizedHours || normalizedHours.mode === "all_day") {
    return {
      isOpen: true,
      reason: "open",
      currentSlotLabel: "Open until 10:25 PM IST",
      nextOpenLabel: null,
      closedMessage: "",
    };
  }

  const parsedSlots = (normalizedHours.slots ?? []).map((s) => ({
    start: parseHhMmMinutes(s.start)!,
    end: parseHhMmMinutes(s.end)!,
    label: s.label?.trim() || null,
  }));

  const activeSlots = parsedSlots.filter((s) => istMinutes >= s.start && istMinutes < s.end);
  if (activeSlots.length > 0) {
    const maxEnd = Math.min(
      Math.max(...activeSlots.map((s) => s.end)),
      FOOD_ORDER_CUTOFF_MINUTES,
    );
    const labelPrefix = activeSlots[0].label ? `${activeSlots[0].label} · ` : "";
    return {
      isOpen: true,
      reason: "open",
      currentSlotLabel: `${labelPrefix}Open until ${formatMinutes12h(maxEnd)} IST`,
      nextOpenLabel: null,
      closedMessage: "",
    };
  }

  // Closed right now inside global window — find next slot today (before cutoff) or tomorrow
  const nextToday = parsedSlots.find(
    (s) => s.start > istMinutes && s.start < FOOD_ORDER_CUTOFF_MINUTES,
  );
  if (nextToday) {
    const nextLabel = `${formatMinutes12h(nextToday.start)} IST`;
    return {
      isOpen: false,
      reason: "outside_slots",
      currentSlotLabel: null,
      nextOpenLabel: nextLabel,
      closedMessage: `Some menu items are currently unavailable — next available at ${nextLabel}.`,
    };
  }

  const validTomorrow = parsedSlots.filter(
    (s) => s.end > FOOD_ORDER_REOPEN_MINUTES && s.start < FOOD_ORDER_CUTOFF_MINUTES,
  );
  if (validTomorrow.length === 0) {
    return {
      isOpen: false,
      reason: "outside_slots",
      currentSlotLabel: null,
      nextOpenLabel: null,
      closedMessage: "These items are currently unavailable.",
    };
  }
  const tomorrowStart = Math.max(validTomorrow[0].start, FOOD_ORDER_REOPEN_MINUTES);
  const tomorrowLabel = `${formatMinutes12h(tomorrowStart)} IST tomorrow`;
  return {
    isOpen: false,
    reason: "outside_slots",
    currentSlotLabel: null,
    nextOpenLabel: tomorrowLabel,
    closedMessage: `Some menu items are currently unavailable — next available at ${tomorrowLabel}.`,
  };
}

export function resolveItemMealSection(
  item: Pick<MenuItemRow, "category" | "meal_section">,
  kitchen?: Pick<KitchenRow, "name" | "default_meal_section"> | null,
): MealSection {
  const explicit = item.meal_section;
  if (explicit && MEAL_SECTIONS.includes(explicit)) return explicit;

  const catNorm = (item.category ?? "").trim().toLowerCase();
  if (/\bbeverage\b|\bbeverages\b|\btea\b|\bcoffee\b|\bjuice\b|\bshake\b|\bdrink\b/.test(catNorm)) {
    return "beverages";
  }
  if (/tiffin|dosa|idli|vada|bonda|pesarattu|upma|pongal|uttapam|puri|poori/.test(catNorm)) {
    return "tiffins";
  }

  const kDefault = kitchen?.default_meal_section;
  if (kDefault && MEAL_SECTIONS.includes(kDefault)) return kDefault;

  if (/kaapi\s*dosa|kafi\s*dosa/i.test(kitchen?.name ?? "")) {
    return "tiffins";
  }

  return "lunch_dinner";
}

export interface FoodOrderRow {
  id: string;
  property_id: string;
  order_reference: string;
  booking_id: string | null;
  room_number: string | null;
  guest_name: string;
  phone: string;
  notes: string | null;
  subtotal: number;
  tax_rate: number;
  taxes: number;
  total: number;
  status: string;
  folio_posted_at: string | null;
  folio_charge_id: string | null;
  /** Walk-in order collected directly at counter (never posted to a room folio). */
  paid_direct?: boolean;
  payment_mode?: string | null;
  cash_tx_id?: string | null;
  delivered_at?: string | null;
  source: string;
  external_order_id?: string | null;
  created_at: string;
  updated_at: string;
}

export interface FoodOrderKotRow {
  id: string;
  order_id: string;
  property_id: string;
  kitchen_id: string;
  kot_reference: string;
  order_reference: string;
  room_number: string | null;
  guest_name: string;
  /** Guest mobile retained on the KOT so kitchens can coordinate delivery (WhatsApp / tel:). */
  guest_phone?: string | null;
  order_notes: string | null;
  status: KotStatus;
  vendor_subtotal: number;
  vendor_tax: number;
  vendor_total: number;
  guest_subtotal: number;
  sent_to_kitchen_at: string | null;
  sent_by_name: string | null;
  ready_at: string | null;
  settlement_id?: string | null;
  guest_notified_preparing_at?: string | null;
  guest_notified_ready_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface VendorSettlementRow {
  id: string;
  property_id: string;
  kitchen_id: string;
  period_from: string | null;
  period_to: string | null;
  kot_count: number;
  gross_guest_sales: number;
  hotel_margin_earned: number;
  vendor_payable_amount: number;
  amount_paid: number;
  cash_tx_id: string | null;
  finance_expense_id?: string | null;
  staff_id: string | null;
  staff_name: string | null;
  payment_reference: string | null;
  notes: string | null;
  created_by?: string | null;
  created_at: string;
}

export interface VendorSettlementSummary {
  kitchen: KitchenRow;
  totalOrders: number;
  totalKots: number;
  unsettledKots: FoodOrderKotRow[];
  inFlightUnsettledCount?: number;
  grossSales: number;
  vendorPayableTotal: number;
  hotelMarginEarned: number;
  totalSettledPaid: number;
  unsettledPayable: number;
  unsettledGrossSales: number;
  unsettledMargin: number;
}

export interface FoodOrderItemRow {
  id: string;
  order_id: string;
  kot_id: string;
  menu_item_id: string | null;
  item_name: string;
  category: string;
  dietary_type: string;
  quantity: number;
  vendor_unit_price: number;
  guest_unit_price: number;
  vendor_line_total: number;
  guest_line_total: number;
  notes: string | null;
}

/** Resolve dish image path: supports full HTTP/app URLs and menu.csv filenames. */
export function resolveMenuImageUrl(raw?: string | null): string {
  const s = (raw ?? "").trim();
  if (!s) return "";
  if (/^(https?:\/\/|\/|data:image\/)/i.test(s)) return s;
  const file = s.replace(/^images\//i, "");
  return `${GITHUB_MENU_IMAGE_BASE}${encodeURIComponent(file)}`;
}

const NON_VEG_NAME_RE =
  /\b(egg|eggs|omelette|omlette|chicken|mutton|fish|prawn|prawns|keema|lamb|beef|pork|crab|shrimp|tandoori\s+joint|kalmi|tangdi|murg)\b/i;

export type MenuDietClassification = "veg" | "non_veg" | "universal";

/**
 * Classify a menu item for guest Veg / Non-Veg filtering:
 * - Explicit Non-Veg / Egg items -> "non_veg"
 * - Explicit Veg items -> "veg"
 * - General / blank items -> inspect dish name for eggs/meat ("non_veg"),
 *   otherwise "universal" (Breads, Beverages, Plain Curd, Green Salad, Water)
 *   so they appear under All, Veg, AND Non-Veg filters cleanly.
 */
export function classifyMenuItemDiet(
  dietaryType?: string | null,
  name?: string | null,
): MenuDietClassification {
  const s = (dietaryType ?? "").trim().toLowerCase();
  if (
    s.includes("non") ||
    s.includes("egg") ||
    s.includes("chicken") ||
    s.includes("mutton") ||
    s.includes("fish") ||
    s.includes("prawn") ||
    s.includes("meat") ||
    s.includes("seafood")
  ) {
    return "non_veg";
  }
  if (s.includes("veg")) {
    return "veg";
  }
  // General or blank dietary_type: guard eggs/meats by dish name
  if (name && NON_VEG_NAME_RE.test(name)) {
    return "non_veg";
  }
  return "universal";
}

/** True when a menu item should be visible under the selected guest diet filter. */
export function matchesDietFilter(
  dietFilter: "all" | "veg" | "non_veg",
  dietaryType?: string | null,
  name?: string | null,
): boolean {
  if (dietFilter === "all") return true;
  const cls = classifyMenuItemDiet(dietaryType, name);
  if (dietFilter === "veg") return cls === "veg" || cls === "universal";
  return cls === "non_veg";
}

/** Compute true vendor cost after vendor GST (when vendor prices exclude tax). */
export function computeVendorLandedCost(
  vendorPrice: number,
  vendorTaxPercent: number,
  vendorTaxIncluded: boolean,
): { base: number; tax: number; fullCost: number } {
  const safePrice = Math.max(0, Number(vendorPrice) || 0);
  const safeTaxPct = Math.max(0, Number(vendorTaxPercent) || 0);
  const rate = safeTaxPct / 100;
  if (vendorTaxIncluded || rate === 0) {
    const base = rate > 0 ? Math.round((safePrice / (1 + rate)) * 100) / 100 : safePrice;
    const tax = Math.max(0, Math.round((safePrice - base) * 100) / 100);
    return { base, tax, fullCost: Math.round(safePrice * 100) / 100 };
  }
  const tax = Math.round(safePrice * rate * 100) / 100;
  return { base: safePrice, tax, fullCost: Math.round((safePrice + tax) * 100) / 100 };
}

/**
 * Calculate Admin margin suggestion cleanly:
 * adds configurable commission % on top of full vendor landed cost, optionally rounding
 * cleanly to nearest ₹5 / ₹10 so guest menu pricing stays crisp.
 */
export function suggestGuestPrice(input: {
  vendorPrice: number;
  vendorTaxPercent?: number;
  vendorTaxIncluded?: boolean;
  marginPercent?: number;
  roundTo?: number;
}): {
  fullVendorCost: number;
  suggestedGuestPrice: number;
  netMarginAmount: number;
  netMarginPercent: number;
} {
  const landed = computeVendorLandedCost(
    input.vendorPrice,
    input.vendorTaxPercent ?? 0,
    input.vendorTaxIncluded ?? true,
  );
  const marginPct = Math.max(0, Number(input.marginPercent ?? 25) || 0);
  const rawSelling = landed.fullCost * (1 + marginPct / 100);
  const step = input.roundTo && input.roundTo > 1 ? input.roundTo : 1;
  const suggestedGuestPrice = Math.max(
    Math.ceil(landed.fullCost),
    Math.ceil(rawSelling / step) * step,
  );
  const netMarginAmount = Math.round((suggestedGuestPrice - landed.fullCost) * 100) / 100;
  const netMarginPercent =
    landed.fullCost > 0
      ? Math.round((netMarginAmount / landed.fullCost) * 1000) / 10
      : 0;
  return {
    fullVendorCost: landed.fullCost,
    suggestedGuestPrice,
    netMarginAmount,
    netMarginPercent,
  };
}

/**
 * Guest F&B checkout totals: menu cards display tax-exclusive prices (`subtotal`),
 * and configurable Food GST (SAC 996331, 5% default) is added at checkout.
 */
export function computeGuestFoodTotals(
  items: ReadonlyArray<{ guest_unit_price: number; quantity: number }>,
  foodTaxRate: number = DEFAULT_FOOD_GST_RATE,
): { subtotal: number; taxRate: number; taxes: number; total: number } {
  const subtotal = items.reduce(
    (s, it) => s + Math.max(0, Number(it.guest_unit_price) || 0) * Math.max(1, Math.floor(Number(it.quantity) || 1)),
    0,
  );
  return applyTaxes(Math.round(subtotal), foodTaxRate, false);
}

/**
 * Split one unified guest food cart into one KOT per kitchen while computing both
 * vendor-only totals (for Kitchen KOTs) and guest totals (for Folio / Order summary).
 */
export function splitOrderByKitchen(
  cartItems: ReadonlyArray<{
    menuItem: MenuItemRow;
    quantity: number;
    notes?: string | null;
  }>,
  kitchensById: ReadonlyMap<string, KitchenRow>,
  foodTaxRate: number = DEFAULT_FOOD_GST_RATE,
) {
  const groups = new Map<
    string,
    {
      kitchen: KitchenRow;
      items: Array<{
        menuItem: MenuItemRow;
        quantity: number;
        vendor_unit_price: number;
        guest_unit_price: number;
        vendor_line_total: number;
        guest_line_total: number;
        notes: string | null;
      }>;
      vendor_subtotal: number;
      vendor_tax: number;
      vendor_total: number;
      guest_subtotal: number;
    }
  >();

  for (const row of cartItems) {
    const qty = Math.max(1, Math.floor(Number(row.quantity) || 1));
    const item = row.menuItem;
    if (item.guest_price == null || item.pricing_status !== "approved") {
      throw new Error(`Item "${item.name}" is awaiting price approval and cannot be ordered yet.`);
    }
    if (!item.in_stock) {
      throw new Error(`Item "${item.name}" is currently out of stock.`);
    }
    const kitchen = kitchensById.get(item.kitchen_id);
    if (!kitchen || !kitchen.active) {
      throw new Error(`Kitchen for "${item.name}" is currently unavailable.`);
    }
    const vendorUnit = Math.max(0, Number(item.vendor_price) || 0);
    const guestUnit = Math.max(0, Number(item.guest_price) || 0);
    const vendorLine = Math.round(vendorUnit * qty * 100) / 100;
    const guestLine = Math.round(guestUnit * qty * 100) / 100;

    let g = groups.get(kitchen.id);
    if (!g) {
      g = {
        kitchen,
        items: [],
        vendor_subtotal: 0,
        vendor_tax: 0,
        vendor_total: 0,
        guest_subtotal: 0,
      };
      groups.set(kitchen.id, g);
    }
    g.items.push({
      menuItem: item,
      quantity: qty,
      vendor_unit_price: vendorUnit,
      guest_unit_price: guestUnit,
      vendor_line_total: vendorLine,
      guest_line_total: guestLine,
      notes: row.notes?.trim() || null,
    });
    g.vendor_subtotal = Math.round((g.vendor_subtotal + vendorLine) * 100) / 100;
    g.guest_subtotal = Math.round((g.guest_subtotal + guestLine) * 100) / 100;
  }

  for (const g of groups.values()) {
    const landed = computeVendorLandedCost(
      g.vendor_subtotal,
      g.kitchen.vendor_tax_percent,
      g.kitchen.vendor_tax_included,
    );
    g.vendor_tax = landed.tax;
    g.vendor_total = landed.fullCost;
  }

  const allGuestItems = Array.from(groups.values()).flatMap((g) => g.items);
  const pricing = computeGuestFoodTotals(allGuestItems, foodTaxRate);
  return {
    kots: Array.from(groups.values()),
    ...pricing,
  };
}

/** RFC-4180 aware single-line CSV row parser. */
function parseCsvRow(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

export interface ParsedMenuCsvRow {
  sort_order: number;
  dietary_type: string;
  category: string;
  name: string;
  description: string;
  price: number;
  vendor_price: number;
  guest_price: number | null;
  image_url: string;
  in_stock: boolean;
}

/**
 * Parse Hotel Excella `menu.csv` format:
 *   Sorter_by_Category,Type,Category,Name,Description,Price,ImageURL
 * Plus optional extended columns: Vendor_Price, Guest_Price, In_Stock.
 */
export function parseMenuCsv(csvText: string): ParsedMenuCsvRow[] {
  const lines = csvText
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0);
  if (lines.length === 0) return [];

  const header = parseCsvRow(lines[0]).map((h) => h.toLowerCase().replace(/[^a-z0-9_]/g, "_"));
  const col = (name: string, ...aliases: string[]) => {
    for (const candidate of [name, ...aliases]) {
      const idx = header.indexOf(candidate);
      if (idx !== -1) return idx;
    }
    return -1;
  };
  const hasHeader = col("name") !== -1 && col("category") !== -1;
  const start = hasHeader ? 1 : 0;

  const idxSort = hasHeader ? col("sorter_by_category", "sort_order") : 0;
  const idxType = hasHeader ? col("type", "dietary_type") : 1;
  const idxCat = hasHeader ? col("category") : 2;
  const idxName = hasHeader ? col("name") : 3;
  const idxDesc = hasHeader ? col("description") : 4;
  const idxPrice = hasHeader ? col("price") : 5;
  const idxImg = hasHeader ? col("imageurl", "image_url") : 6;
  const idxVendor = hasHeader ? col("vendor_price") : -1;
  const idxGuest = hasHeader ? col("guest_price") : -1;
  const idxStock = hasHeader ? col("in_stock") : -1;

  const items: ParsedMenuCsvRow[] = [];
  for (let i = start; i < lines.length; i++) {
    const cells = parseCsvRow(lines[i]);
    const name = (cells[idxName] ?? "").trim();
    const category = (cells[idxCat] ?? "").trim() || "General";
    if (!name) continue;
    const rawPrice = Number(String(cells[idxPrice] ?? "").replace(/[^0-9.]/g, "")) || 0;
    const rawVendor = idxVendor !== -1 ? Number(String(cells[idxVendor] ?? "").replace(/[^0-9.]/g, "")) : NaN;
    const rawGuest = idxGuest !== -1 ? Number(String(cells[idxGuest] ?? "").replace(/[^0-9.]/g, "")) : NaN;
    const stockCell = idxStock !== -1 ? (cells[idxStock] ?? "").toLowerCase() : "";
    const in_stock = stockCell === "false" || stockCell === "0" || stockCell === "no" ? false : true;
    const vendor_price = Number.isFinite(rawVendor) && rawVendor >= 0 ? rawVendor : rawPrice;
    const guest_price = Number.isFinite(rawGuest) && rawGuest > 0 ? rawGuest : rawPrice;

    items.push({
      sort_order: Math.max(1, Math.round(Number(cells[idxSort] ?? 1) || 1)),
      dietary_type: (cells[idxType] ?? "").trim() || "General",
      category,
      name,
      description: (cells[idxDesc] ?? "").trim(),
      price: guest_price || vendor_price,
      vendor_price,
      guest_price: guest_price > 0 ? guest_price : null,
      image_url: (cells[idxImg] ?? "").trim(),
      in_stock,
    });
  }
  return items;
}

function escapeCsvCell(val: unknown): string {
  const s = String(val ?? "");
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function exportMenuCsv(items: ReadonlyArray<MenuItemRow>, includeVendor = true): string {
  const headers = includeVendor
    ? ["Sorter_by_Category", "Type", "Category", "Name", "Description", "Price", "ImageURL", "Vendor_Price", "Guest_Price", "In_Stock"]
    : ["Sorter_by_Category", "Type", "Category", "Name", "Description", "Price", "ImageURL"];
  const rows = items.map((it) => {
    const base = [
      it.sort_order,
      it.dietary_type,
      it.category,
      it.name,
      it.description,
      includeVendor ? (it.guest_price ?? it.vendor_price) : it.vendor_price,
      it.image_url,
    ];
    if (includeVendor) {
      base.push(it.vendor_price, it.guest_price ?? "", it.in_stock ? "true" : "false");
    }
    return base.map(escapeCsvCell).join(",");
  });
  return [headers.join(","), ...rows].join("\n");
}

/**
 * Format WhatsApp KOT dispatched from Reception/Admin to a Kitchen.
 * Strips all monetary values and customer markups so kitchens receive
 * a clean prep ticket only.
 */
export function buildKitchenKotMessage(input: {
  hotelName: string;
  kitchenName: string;
  kitchenType: KitchenType;
  kotReference: string;
  orderReference: string;
  roomNumber?: string | null;
  guestName: string;
  /** Guest mobile for delivery coordination — kitchens may see it; prices stay hidden. */
  guestPhone?: string | null;
  orderTime?: string | null;
  notes?: string | null;
  items: ReadonlyArray<{ quantity: number; item_name: string; vendor_line_total: number; notes?: string | null }>;
  vendorTotal: number;
}): string {
  void input.hotelName;
  void input.kitchenName;
  void input.kitchenType;
  void input.kotReference;
  void input.orderTime;
  void input.vendorTotal;
  const lines = [
    `Order# : ${input.orderReference}`,
    `Guest : ${input.guestName}`,
    ...(input.guestPhone?.trim() ? [`Mobile : ${input.guestPhone.trim()}`] : []),
    `Room # : ${input.roomNumber?.trim() || "Walk-in / Table"}`,
    "",
    "Order:",
    ...input.items.map(
      (it) => `${it.item_name} x ${it.quantity}${it.notes?.trim() ? ` (${it.notes.trim()})` : ""}`,
    ),
  ];
  if (input.notes?.trim()) {
    lines.push("", `Note: ${input.notes.trim()}`);
  }
  return lines.join("\n");
}

export function buildKitchenKotWhatsAppLink(kitchenPhone: string, message: string): string {
  return buildKitchenWhatsAppLink(kitchenPhone, message);
}

export function buildKitchenWhatsAppLink(kitchenPhone: string, message: string): string {
  const digits = phoneToWaDigits(kitchenPhone);
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
}

export function buildKitchenGroupWhatsAppUrl(message: string): string {
  return `https://wa.me/?text=${encodeURIComponent(message)}`;
}

export function validateKitchenWaGroupUrl(raw: string): {
  valid: boolean;
  normalized: string;
  error?: string;
} {
  const trimmed = raw.trim();
  if (!trimmed) return { valid: true, normalized: "" };
  if (!/^https:\/\/chat\.whatsapp\.com\/[A-Za-z0-9_-]{6,}(?:\?.*)?$/i.test(trimmed)) {
    return {
      valid: false,
      normalized: trimmed,
      error: "Enter a valid WhatsApp group invite link starting with https://chat.whatsapp.com/",
    };
  }
  return { valid: true, normalized: trimmed };
}

export function resolveDiningTimelineStep(
  orderStatus?: string | null,
  kotStatuses?: ReadonlyArray<string | null | undefined>,
): 0 | 1 | 2 | 3 {
  const ord = String(orderStatus ?? "").toLowerCase();
  const kots = (kotStatuses ?? []).map((s) => String(s ?? "").toLowerCase()).filter(Boolean);
  if (ord === "delivered" || (kots.length > 0 && kots.every((s) => s === "delivered"))) {
    return 3;
  }
  if (
    ord === "preparing" ||
    ord === "ready" ||
    kots.some((s) => s === "preparing" || s === "ready" || s === "delivered")
  ) {
    return 2;
  }
  if (ord === "sent_to_kitchen" || kots.some((s) => s === "sent_to_kitchen")) {
    return 1;
  }
  return 0;
}

function buildUnifiedFoodOrderWithTotalMessage(input: {
  orderReference: string;
  roomNumber?: string | null;
  guestName: string;
  phone?: string | null;
  items?: ReadonlyArray<{ quantity: number; item_name: string; notes?: string | null }>;
  total: number;
  notes?: string | null;
}): string {
  const lines = [
    `Order #: ${input.orderReference}`,
    `Guest: ${input.guestName}`,
    ...(input.phone?.trim() ? [`Mobile: ${input.phone.trim()}`] : []),
    `Room: ${input.roomNumber?.trim() || "Walk-In"}`,
  ];
  if (input.items && input.items.length > 0) {
    lines.push(
      "",
      "Order:",
      ...input.items.map(
        (it) =>
          `• ${it.item_name} x ${Math.max(1, Number(it.quantity) || 1)}${it.notes?.trim() ? ` (${it.notes.trim()})` : ""}`,
      ),
    );
  }
  lines.push("", `Total: ₹${Math.round(Number(input.total) || 0)}`);
  if (input.notes?.trim()) {
    lines.push("", `Note: ${input.notes.trim()}`);
  }
  return lines.join("\n");
}

/**
 * Simplified customer/reception-to-hotel food order message (order #, guest, mobile, room, items, total).
 */
export function buildGuestToReceptionOrderMessage(input: {
  hotelName: string;
  orderReference: string;
  roomNumber?: string | null;
  guestName: string;
  phone: string;
  items: ReadonlyArray<{
    quantity: number;
    item_name: string;
    guest_unit_price?: number;
    guest_line_total: number;
    notes?: string | null;
  }>;
  subtotal: number;
  taxRate: number;
  taxes: number;
  total: number;
  folioPosted?: boolean;
  notes?: string | null;
}): string {
  void input.hotelName;
  void input.subtotal;
  void input.taxRate;
  void input.taxes;
  void input.folioPosted;
  return buildUnifiedFoodOrderWithTotalMessage(input);
}

/** One-tap internal Excella WhatsApp Staff Group message (with Total, no GST/subtotal clutter). */
export function buildStaffGroupOrderSummaryMessage(input: {
  roomNumber?: string | null;
  guestName: string;
  phone?: string | null;
  items?: ReadonlyArray<{ quantity: number; item_name: string; notes?: string | null }>;
  total: number;
  folioPosted?: boolean;
  orderReference: string;
  notes?: string | null;
}): string {
  void input.folioPosted;
  return buildUnifiedFoodOrderWithTotalMessage(input);
}

export function buildStaffGroupWhatsAppUrl(message: string): string {
  return `https://wa.me/?text=${encodeURIComponent(message)}`;
}

/** Format customer-facing WhatsApp confirmation sent when guest submits an order. */
export function buildGuestFoodWhatsAppMessage(input: {
  hotelName: string;
  orderReference: string;
  roomNumber?: string | null;
  guestName: string;
  phone: string;
  items: ReadonlyArray<{ quantity: number; item_name: string; guest_line_total: number; notes?: string | null }>;
  subtotal: number;
  taxRate: number;
  taxes: number;
  total: number;
  notes?: string | null;
}): string {
  void input.hotelName;
  void input.subtotal;
  void input.taxRate;
  void input.taxes;
  return buildUnifiedFoodOrderWithTotalMessage(input);
}

/** Build printable Room QR URL using property's live foodmenu subdomain. */
export function buildRoomFoodQrUrl(propertyId: string, roomNumber?: string | null): string {
  return getPublicFoodMenuUrl(propertyId, {
    room: roomNumber?.trim() || undefined,
  });
}

/**
 * Format guest-facing WhatsApp status update when order transitions to Preparing or Out for Delivery.
 */
export function buildGuestOrderStatusWhatsAppMessage(input: {
  hotelName: string;
  orderReference: string;
  roomNumber?: string | null;
  guestName: string;
  status: "preparing" | "ready" | "delivered";
  itemSummary?: string | null;
}): string {
  const roomLabel = input.roomNumber?.trim() ? `Room ${input.roomNumber.trim()}` : "your table / reception";
  if (input.status === "preparing") {
    return [
      `Hi ${input.guestName},`,
      `Your food order *#${input.orderReference}* at *${input.hotelName}* (${roomLabel}) is now being *freshly prepared* in our kitchen.`,
      input.itemSummary ? `Items: ${input.itemSummary}` : null,
      "We will notify you once it is on the way to your room.",
    ]
      .filter(Boolean)
      .join("\n");
  }
  if (input.status === "ready") {
    return [
      `Hi ${input.guestName},`,
      `Great news! Your food order *#${input.orderReference}* at *${input.hotelName}* is *ready & out for delivery* to ${roomLabel}.`,
      input.itemSummary ? `Items: ${input.itemSummary}` : null,
      "Enjoy your meal!",
    ]
      .filter(Boolean)
      .join("\n");
  }
  return [
    `Hi ${input.guestName},`,
    `Your food order *#${input.orderReference}* at *${input.hotelName}* has been delivered to ${roomLabel}.`,
    "Please let front desk know if you need anything else!",
  ].join("\n");
}

export function buildGuestOrderStatusWhatsAppLink(guestPhone: string, message: string): string {
  const digits = phoneToWaDigits(guestPhone);
  return digits ? `https://wa.me/${digits}?text=${encodeURIComponent(message)}` : "";
}

export function buildVendorSettlementWhatsAppMessage(input: {
  hotelName: string;
  periodFrom?: string | null;
  periodTo?: string | null;
  kotCount: number;
  amountPaid: number;
  mode: VendorPayoutMode | string;
  paymentReference?: string | null;
}): string {
  const periodLabel =
    input.periodFrom && input.periodTo
      ? input.periodFrom === input.periodTo
        ? input.periodFrom
        : `${input.periodFrom} - ${input.periodTo}`
      : input.periodFrom || input.periodTo || "Current Batch";
  const refLabel = input.paymentReference?.trim() || "Cash Voucher";
  return `${input.hotelName} Vendor Settlement · Period: ${periodLabel} · KOTs: ${input.kotCount} · Amount Paid: ₹${Math.round(Number(input.amountPaid) || 0).toLocaleString("en-IN")} · Mode: ${input.mode} · Ref: ${refLabel}`;
}

export function buildVendorSettlementWhatsAppLink(vendorPhone: string, message: string): string {
  const digits = phoneToWaDigits(vendorPhone);
  return digits ? `https://wa.me/${digits}?text=${encodeURIComponent(message)}` : "";
}

export interface PlannedMenuCsvUpsert {
  updates: Array<{
    id: string;
    patch: {
      sort_order: number;
      dietary_type: string;
      category: string;
      name: string;
      description: string;
      image_url: string;
      in_stock: boolean;
      vendor_price: number;
      guest_price: number | null;
      pricing_status: MenuPricingStatus;
    };
  }>;
  inserts: Array<{
    property_id: string;
    kitchen_id: string;
    sort_order: number;
    dietary_type: string;
    category: string;
    name: string;
    description: string;
    image_url: string;
    in_stock: boolean;
    vendor_price: number;
    guest_price: number | null;
    pricing_status: MenuPricingStatus;
  }>;
}

/**
 * Match parsed CSV rows against existing dishes in a kitchen by `LOWER(TRIM(name))`
 * so re-uploading a menu updates prices/metadata in place instead of creating duplicates.
 */
export function planMenuCsvUpsert(opts: {
  propertyId: string;
  kitchen: Pick<KitchenRow, "id" | "kitchen_type">;
  existingItems: ReadonlyArray<Pick<MenuItemRow, "id" | "name" | "guest_price" | "vendor_price" | "pricing_status">>;
  parsedRows: ReadonlyArray<ParsedMenuCsvRow>;
  isThirdPartyUploader?: boolean;
}): PlannedMenuCsvUpsert {
  const existingByName = new Map<string, Pick<MenuItemRow, "id" | "name" | "guest_price" | "vendor_price" | "pricing_status">>();
  for (const ex of opts.existingItems) {
    const key = ex.name.trim().toLowerCase();
    if (key && !existingByName.has(key)) {
      existingByName.set(key, ex);
    }
  }

  // Deduplicate duplicate dish names inside the same CSV file (last row wins)
  const dedupedRows = new Map<string, ParsedMenuCsvRow>();
  for (const r of opts.parsedRows) {
    const key = r.name.trim().toLowerCase();
    if (!key) continue;
    dedupedRows.set(key, r);
  }

  const isThirdParty = opts.kitchen.kitchen_type === "third_party" || opts.isThirdPartyUploader;
  const updates: PlannedMenuCsvUpsert["updates"] = [];
  const inserts: PlannedMenuCsvUpsert["inserts"] = [];

  for (const [normName, r] of dedupedRows.entries()) {
    const existing = existingByName.get(normName);
    const nextGuestPrice = isThirdParty && opts.isThirdPartyUploader
      ? (existing?.guest_price ?? null)
      : r.guest_price;
    const priceChangedForVendor =
      existing != null && Number(existing.vendor_price) !== Number(r.vendor_price);
    const nextPricingStatus: MenuPricingStatus =
      isThirdParty && (opts.isThirdPartyUploader ? (existing == null || priceChangedForVendor || existing.pricing_status === "pending_review") : r.guest_price == null)
        ? "pending_review"
        : "approved";

    if (existing) {
      updates.push({
        id: existing.id,
        patch: {
          sort_order: r.sort_order,
          dietary_type: r.dietary_type,
          category: r.category,
          name: r.name.trim(),
          description: r.description,
          image_url: r.image_url,
          in_stock: r.in_stock,
          vendor_price: r.vendor_price,
          guest_price: nextGuestPrice,
          pricing_status: nextPricingStatus,
        },
      });
    } else {
      inserts.push({
        property_id: opts.propertyId,
        kitchen_id: opts.kitchen.id,
        sort_order: r.sort_order,
        dietary_type: r.dietary_type,
        category: r.category,
        name: r.name.trim(),
        description: r.description,
        image_url: r.image_url,
        in_stock: r.in_stock,
        vendor_price: r.vendor_price,
        guest_price: isThirdParty && opts.isThirdPartyUploader ? null : r.guest_price,
        pricing_status:
          isThirdParty && (opts.isThirdPartyUploader || r.guest_price == null)
            ? "pending_review"
            : "approved",
      });
    }
  }

  return { updates, inserts };
}

/**
 * Aggregate per-kitchen revenue, hotel margin, and unsettled payables for Third-Party kitchens.
 * Delivered-Only Gate: only `status === "delivered"` KOTs without `settlement_id` are settleable.
 */
export function buildVendorSettlementSummary(
  kitchens: ReadonlyArray<KitchenRow>,
  kots: ReadonlyArray<FoodOrderKotRow>,
  settlements: ReadonlyArray<VendorSettlementRow>,
): VendorSettlementSummary[] {
  const thirdPartyKitchens = kitchens.filter((k) => k.kitchen_type === "third_party");

  return thirdPartyKitchens.map((kitchen) => {
    const activeKots = kots.filter((k) => k.kitchen_id === kitchen.id && k.status !== "cancelled");
    const uniqueOrders = new Set(activeKots.map((k) => k.order_id));
    const unsettledKots = activeKots.filter((k) => !k.settlement_id && k.status === "delivered");
    const inFlightUnsettledCount = activeKots.filter(
      (k) => !k.settlement_id && k.status !== "delivered",
    ).length;
    const kitchenSettlements = settlements.filter((s) => s.kitchen_id === kitchen.id);

    const grossSales = Math.round(
      activeKots.reduce((s, k) => s + (Number(k.guest_subtotal) || 0), 0) * 100,
    ) / 100;
    const vendorPayableTotal = Math.round(
      activeKots.reduce((s, k) => s + (Number(k.vendor_total) || 0), 0) * 100,
    ) / 100;
    const hotelMarginEarned = Math.round((grossSales - vendorPayableTotal) * 100) / 100;

    const unsettledGrossSales = Math.round(
      unsettledKots.reduce((s, k) => s + (Number(k.guest_subtotal) || 0), 0) * 100,
    ) / 100;
    const unsettledPayable = Math.round(
      unsettledKots.reduce((s, k) => s + (Number(k.vendor_total) || 0), 0) * 100,
    ) / 100;
    const unsettledMargin = Math.round((unsettledGrossSales - unsettledPayable) * 100) / 100;

    const totalSettledPaid = Math.round(
      kitchenSettlements.reduce((s, st) => s + (Number(st.amount_paid) || 0), 0) * 100,
    ) / 100;

    return {
      kitchen,
      totalOrders: uniqueOrders.size,
      totalKots: activeKots.length,
      unsettledKots,
      inFlightUnsettledCount,
      grossSales,
      vendorPayableTotal,
      hotelMarginEarned,
      totalSettledPaid,
      unsettledPayable,
      unsettledGrossSales,
      unsettledMargin,
    };
  });
}

export interface KotElapsedSla {
  minutes: number;
  label: string;
  tier: "ok" | "warn" | "critical";
}

/** Elapsed prep/delivery SLA helper (<15m green, 15-30m amber, >30m red). */
export function getKotElapsedSla(createdAtIso: string, nowMs: number = Date.now()): KotElapsedSla {
  const createdMs = new Date(createdAtIso).getTime();
  const mins = Number.isFinite(createdMs) ? Math.max(0, Math.floor((nowMs - createdMs) / 60_000)) : 0;
  const tier: KotElapsedSla["tier"] = mins > 30 ? "critical" : mins >= 15 ? "warn" : "ok";
  return {
    minutes: mins,
    label: mins < 1 ? "Just now" : `${mins}m ago`,
    tier,
  };
}

export const GUEST_CANCEL_WINDOW_SECONDS = 120;

export function getGuestCancelRemainingSeconds(
  createdAtIso: string,
  nowMs: number = Date.now(),
  windowSeconds: number = GUEST_CANCEL_WINDOW_SECONDS,
): number {
  const createdMs = new Date(createdAtIso).getTime();
  if (!Number.isFinite(createdMs)) return 0;
  const elapsedSec = Math.max(0, (nowMs - createdMs) / 1000);
  return Math.max(0, Math.ceil(windowSeconds - elapsedSec));
}

export function isWithinGuestCancelWindow(
  createdAtIso: string,
  nowMs: number = Date.now(),
  windowSeconds: number = GUEST_CANCEL_WINDOW_SECONDS,
): boolean {
  const createdMs = new Date(createdAtIso).getTime();
  if (!Number.isFinite(createdMs)) return false;
  return nowMs - createdMs <= windowSeconds * 1000;
}

/** Derive parent `food_orders.status` from its sibling KOT statuses. */
export function deriveParentOrderStatusFromKots(kotStatuses: ReadonlyArray<string>): string {
  if (kotStatuses.length === 0) return "new";
  const active = kotStatuses.filter((s) => s !== "cancelled");
  if (active.length === 0) return "cancelled";
  if (active.every((s) => s === "delivered")) return "delivered";
  if (active.some((s) => s === "delivered" || s === "ready")) return "ready";
  if (active.some((s) => s === "preparing")) return "preparing";
  if (active.some((s) => s === "sent_to_kitchen")) return "sent_to_kitchen";
  return "new";
}

/**
 * Only auto-post the parent food order to the room folio after a KOT delivery
 * when all non-cancelled sibling KOT tickets for the order are delivered.
 */
export function shouldAutoPostFoodOrderOnKotDelivery(
  kotStatuses: ReadonlyArray<string>,
  order: { booking_id?: string | null; folio_charge_id?: string | null; status?: string | null } | null | undefined,
): boolean {
  if (!order?.booking_id || order.folio_charge_id) return false;
  if (order.status === "paid_direct" || order.status === "cancelled") return false;
  return deriveParentOrderStatusFromKots(kotStatuses) === "delivered";
}

export type FoodCancellationValidationResult =
  | { allowed: true }
  | {
      allowed: false;
      code:
        | "ALREADY_CANCELLED"
        | "ALREADY_DELIVERED"
        | "ALREADY_PREPARING"
        | "WINDOW_CLOSED"
        | "REASON_REQUIRED";
      message: string;
    };

/**
 * Pure cancellation business rule guard shared between client countdown UX,
 * server RPC execution, and automated Vitest verification.
 */
export function validateFoodOrderCancellation(input: {
  orderStatus: string;
  kotStatuses: ReadonlyArray<string>;
  createdAtIso: string;
  isStaffOrAdmin: boolean;
  reason?: string | null;
  nowMs?: number;
}): FoodCancellationValidationResult {
  if (input.orderStatus === "cancelled") {
    return { allowed: false, code: "ALREADY_CANCELLED", message: "This order has already been cancelled." };
  }
  const hasDeliveredKot = input.kotStatuses.some((s) => s === "delivered");
  if (input.orderStatus === "delivered" || hasDeliveredKot) {
    return {
      allowed: false,
      code: "ALREADY_DELIVERED",
      message: "Delivered orders cannot be cancelled.",
    };
  }
  if (input.isStaffOrAdmin) {
    if (!input.reason || input.reason.trim().length < 2) {
      return {
        allowed: false,
        code: "REASON_REQUIRED",
        message: "Please provide a cancellation reason.",
      };
    }
    return { allowed: true };
  }
  if (!isWithinGuestCancelWindow(input.createdAtIso, input.nowMs ?? Date.now())) {
    return {
      allowed: false,
      code: "WINDOW_CLOSED",
      message: "Cancellation window closed (2 mins). Please call Reception for order modifications.",
    };
  }
  const hasStartedPreparing =
    input.kotStatuses.some((s) => s === "preparing" || s === "ready") ||
    input.orderStatus === "preparing" ||
    input.orderStatus === "ready";
  if (hasStartedPreparing) {
    return {
      allowed: false,
      code: "ALREADY_PREPARING",
      message: "The kitchen has already started preparing your food. Please contact Reception at +91 9985908131 for assistance.",
    };
  }
  return { allowed: true };
}

/**
 * Recalculates KOT vendor/guest totals and parent order subtotal/GST/grand total
 * when kitchen staff adjust item quantities or remove out-of-stock dishes.
 */
export function recalculateKotAndOrderTotals(input: {
  kotItems: ReadonlyArray<{ quantity: number; vendor_unit_price: number; guest_unit_price: number }>;
  kitchen: Pick<KitchenRow, "vendor_tax_percent" | "vendor_tax_included">;
  otherOrderGuestSubtotal: number;
  foodTaxRate: number;
}) {
  const vendor_subtotal =
    Math.round(
      input.kotItems.reduce(
        (s, it) => s + Math.max(0, Number(it.vendor_unit_price) || 0) * Math.max(0, Math.floor(Number(it.quantity) || 0)),
        0,
      ) * 100,
    ) / 100;
  const landed = computeVendorLandedCost(
    vendor_subtotal,
    input.kitchen.vendor_tax_percent,
    input.kitchen.vendor_tax_included,
  );
  const guest_subtotal =
    Math.round(
      input.kotItems.reduce(
        (s, it) => s + Math.max(0, Number(it.guest_unit_price) || 0) * Math.max(0, Math.floor(Number(it.quantity) || 0)),
        0,
      ) * 100,
    ) / 100;

  const orderPricing = applyTaxes(
    Math.round(Math.max(0, Number(input.otherOrderGuestSubtotal) || 0) + guest_subtotal),
    input.foodTaxRate,
    false,
  );

  return {
    vendor_subtotal,
    vendor_tax: landed.tax,
    vendor_total: landed.fullCost,
    guest_subtotal,
    orderSubtotal: orderPricing.subtotal,
    orderTaxes: orderPricing.taxes,
    orderTotal: orderPricing.total,
  };
}

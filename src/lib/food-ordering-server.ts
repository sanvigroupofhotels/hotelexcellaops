/**
 * Shared canonical server-side Food Ordering engine used by both TanStack Start RPCs
 * (`/order-food`, Guest Portal) and public REST endpoints (`/api/public/food-menu`, `/api/public/food-orders`).
 * Always runs via `supabaseAdmin` with zero vendor markup or customer privacy leaks.
 */
import { z } from "zod";
import { normalizeOrThrow, phoneToWaDigits } from "@/lib/phone";
import { resolvePropertyBranding } from "@/lib/branding";
import { mergePropertyBranding, type PropertyBrandingRecord } from "@/lib/invoice-data";
import { canAccessFrontdeskData } from "@/lib/access-policy";
import { buildBookingChargeRow } from "@/lib/booking-charge-row";
import { applyTaxes } from "@/lib/pricing";
import {
  DEFAULT_PROPERTY_ID,
  DEFAULT_RECEPTION_PHONE,
  getPropertyDisplayName,
  scopedSettingKey,
} from "@/lib/property-domain";
import { buildKitchenKotPushPayload } from "@/lib/kitchen-alert-prefs";
import {
  buildGuestFoodWhatsAppMessage,
  buildGuestOrderStatusWhatsAppLink,
  buildGuestOrderStatusWhatsAppMessage,
  DEFAULT_FOOD_GST_PERCENT,
  DEFAULT_FOOD_GST_RATE,
  FOOD_SAC_CODE,
  getFoodOrderingWindowStatus,
  getKitchenAvailabilityStatus,
  recalculateKotAndOrderTotals,
  resolveItemMealSection,
  resolveMenuImageUrl,
  sortMenuItemsByPriceAsc,
  splitOrderByKitchen,
  validateFoodOrderCancellation,
  type FoodOrderItemRow,
  type FoodOrderKotRow,
  type FoodOrderRow,
  type KitchenRow,
  type MenuItemRow,
  type VendorSettlementRow,
} from "@/lib/food-ordering-core";

export const createPublicFoodOrderSchema = z.object({
  property_id: z.string().optional().default(DEFAULT_PROPERTY_ID),
  guest_name: z.string().trim().min(2).max(120),
  phone: z.string().trim().min(8).max(20),
  room_number: z.string().trim().max(24).optional().nullable(),
  notes: z.string().trim().max(400).optional().nullable(),
  source: z
    .enum(["order_food", "portal", "qr", "website", "whatsapp", "reception", "copilot"])
    .optional()
    .default("order_food"),
  booking_reference: z.string().trim().max(40).optional().nullable(),
  booking_item_id: z.string().uuid().optional().nullable(),
  walk_in: z.boolean().optional().default(false),
  external_order_id: z.string().trim().max(120).optional().nullable(),
  items: z
    .array(
      z.object({
        menu_item_id: z.string().uuid(),
        quantity: z.number().int().min(1).max(50),
        notes: z.string().trim().max(200).optional().nullable(),
      }),
    )
    .min(1)
    .max(60),
});

export type CreatePublicFoodOrderInput = z.input<typeof createPublicFoodOrderSchema>;

function genOrderRef(prefix?: string | null, propertyId?: string | null): string {
  const rnd = Math.random().toString(36).slice(2, 6).toUpperCase();
  const tag = String(Date.now()).slice(-4);
  const clean = (prefix ?? "").replace(/-+$/, "").trim();
  const propTag = propertyId && propertyId !== DEFAULT_PROPERTY_ID && clean ? `${clean}-` : "HEX-";
  return `FO-${propTag}${tag}${rnd}`;
}

function isMissingColumnError(err: any): boolean {
  if (!err) return false;
  if (String(err.code ?? "") === "42703") return true;
  const msg = String(err.message ?? err.details ?? "").toLowerCase();
  return msg.includes("column") && (msg.includes("does not exist") || msg.includes("could not find"));
}

export function assertOrderKitchensOpen(
  cart: ReadonlyArray<{ menuItem: Pick<MenuItemRow, "kitchen_id" | "name"> }>,
  kitchensById: ReadonlyMap<string, Pick<KitchenRow, "id" | "name" | "active" | "service_hours">>,
  nowDate: Date = new Date(),
): void {
  const checked = new Set<string>();
  for (const line of cart) {
    const kid = line.menuItem.kitchen_id;
    if (checked.has(kid)) continue;
    checked.add(kid);
    const kitchen = kitchensById.get(kid);
    if (!kitchen) {
      throw new Error(`Kitchen for "${line.menuItem.name}" is unavailable for this property.`);
    }
    const status = getKitchenAvailabilityStatus(kitchen, nowDate);
    if (!status.isOpen) {
      throw new Error(status.closedMessage);
    }
  }
}

export async function fetchPublicFoodMenuServer(propertyIdInput?: string | null) {
  const propertyId = (propertyIdInput || "").trim() || DEFAULT_PROPERTY_ID;
  const isSecondary = propertyId !== DEFAULT_PROPERTY_ID;
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

  const settingKeys = isSecondary
    ? [scopedSettingKey("branding", propertyId), scopedSettingKey("ops", propertyId)]
    : ["hotel", "branding", "ops"];

  const loadKitchens = async () => {
    const q1 = await supabaseAdmin
      .from("kitchens" as any)
      .select("id,property_id,name,kitchen_type,active,service_hours,default_meal_section")
      .eq("property_id", propertyId)
      .eq("active", true)
      .order("created_at", { ascending: true });
    if (!q1.error || !isMissingColumnError(q1.error)) return q1.data;
    const q2 = await supabaseAdmin
      .from("kitchens" as any)
      .select("id,property_id,name,kitchen_type,active")
      .eq("property_id", propertyId)
      .eq("active", true)
      .order("created_at", { ascending: true });
    return q2.data;
  };

  const loadItems = async () => {
    const q1 = await supabaseAdmin
      .from("menu_items" as any)
      .select("id,property_id,kitchen_id,sort_order,dietary_type,category,meal_section,name,description,image_url,in_stock,guest_price,pricing_status")
      .eq("property_id", propertyId)
      .eq("in_stock", true)
      .eq("pricing_status", "approved")
      .not("guest_price", "is", null)
      .order("sort_order", { ascending: true })
      .order("category", { ascending: true })
      .order("name", { ascending: true });
    if (!q1.error || !isMissingColumnError(q1.error)) return q1.data;
    const q2 = await supabaseAdmin
      .from("menu_items" as any)
      .select("id,property_id,kitchen_id,sort_order,dietary_type,category,name,description,image_url,in_stock,guest_price,pricing_status")
      .eq("property_id", propertyId)
      .eq("in_stock", true)
      .eq("pricing_status", "approved")
      .not("guest_price", "is", null)
      .order("sort_order", { ascending: true })
      .order("category", { ascending: true })
      .order("name", { ascending: true });
    return q2.data;
  };

  const [{ data: propRow }, { data: settingsRows }, kitchens, items] =
    await Promise.all([
      supabaseAdmin.from("properties" as any).select("*").eq("id", propertyId).maybeSingle(),
      supabaseAdmin.from("app_settings" as any).select("key,value").in("key", settingKeys),
      loadKitchens(),
      loadItems(),
    ]);

  const settings: Record<string, any> = {};
  for (const r of (settingsRows ?? []) as any[]) settings[r.key] = r.value;
  const brandingRaw = settings[scopedSettingKey("branding", propertyId)] ?? settings.branding ?? {};
  const opsRaw = settings[scopedSettingKey("ops", propertyId)] ?? settings.ops ?? {};
  const resolved = mergePropertyBranding(
    resolvePropertyBranding(propertyId, brandingRaw),
    (propRow ?? null) as PropertyBrandingRecord | null,
    propertyId,
    brandingRaw,
  );
  const foodTaxPctRaw = Number(opsRaw.food_tax_rate_percent);
  const foodTaxPercent =
    Number.isFinite(foodTaxPctRaw) && foodTaxPctRaw >= 0 && foodTaxPctRaw <= 100
      ? foodTaxPctRaw
      : DEFAULT_FOOD_GST_PERCENT;

  const now = new Date();
  const publicKitchens = ((kitchens ?? []) as unknown as Array<
    Pick<KitchenRow, "id" | "property_id" | "name" | "kitchen_type" | "active" | "service_hours" | "default_meal_section">
  >).map((k) => ({
    ...k,
    availability: getKitchenAvailabilityStatus(k, now),
  }));
  const kitchenById = new Map(publicKitchens.map((k) => [k.id, k]));

  const catalogItems = sortMenuItemsByPriceAsc(
    ((items ?? []) as unknown as Array<Omit<MenuItemRow, "vendor_price">>)
      .filter((it) => kitchenById.has(it.kitchen_id))
      .map((it) => ({
        ...it,
        resolved_meal_section: resolveItemMealSection(it, kitchenById.get(it.kitchen_id)),
        resolved_image_url: resolveMenuImageUrl(it.image_url),
      })),
  );

  return {
    property: {
      id: propertyId,
      name: resolved.name || getPropertyDisplayName(propertyId),
      phone: resolved.whatsapp_phone || resolved.phone || (isSecondary ? "" : DEFAULT_RECEPTION_PHONE),
      logoUrl: resolved.logo_url || null,
      foodTaxPercent,
      foodTaxRate: foodTaxPercent / 100,
    },
    kitchens: publicKitchens,
    items: catalogItems,
  };
}

export function normalizeLast10Phone(phone?: string | null): string {
  return String(phone ?? "").replace(/\D/g, "").slice(-10);
}

function getHotelTodayYmd(): string {
  // IST (+05:30) calendar date so overnight/midnight arrivals align with hotel front desk
  return new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
}

function appendOrderNote(existing: string | null | undefined, addition: string): string {
  const cleanExisting = (existing ?? "").trim();
  const cleanAddition = addition.trim();
  if (!cleanAddition) return cleanExisting;
  if (!cleanExisting) return cleanAddition;
  if (cleanExisting.includes(cleanAddition)) return cleanExisting;
  return `${cleanExisting} | ${cleanAddition}`;
}

export type FoodOrderMatchMethod =
  | "booking_ref"
  | "room_phone"
  | "room_name_token"
  | "phone_precheckin"
  | "phone_checked_in"
  | "walk_in"
  | "unmatched";

export interface FoodOrderBookingMatchResult {
  bookingId: string | null;
  bookingUserId: string | null;
  bookingStatus: string | null;
  bookingItemId: string | null;
  matchedViaMobilePreCheckin: boolean;
  matchMethod?: FoodOrderMatchMethod;
  notes: string | null;
}

const HONORIFIC_TOKENS = new Set(["mr", "mrs", "ms", "miss", "dr", "shri", "smt", "prof", "sir", "madam"]);

export function extractMeaningfulNameTokens(name: string | null | undefined): string[] {
  return String(name ?? "")
    .toLowerCase()
    .replace(/[^a-z\s]/g, " ")
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 3 && !HONORIFIC_TOKENS.has(t));
}

const COMMON_SURNAME_TOKENS = new Set([
  "kumar", "kumari", "sharma", "singh", "verma", "gupta", "patel", "reddy",
  "nair", "rao", "joshi", "mehta", "jain", "khan", "ali", "das", "devi", "roy",
]);

export function findOverlappingNameToken(
  guestNameA: string | null | undefined,
  guestNameB: string | null | undefined,
): string | null {
  const listA = extractMeaningfulNameTokens(guestNameA);
  const listB = extractMeaningfulNameTokens(guestNameB);
  if (listA.length === 0 || listB.length === 0) return null;
  const setA = new Set(listA);
  const overlapping = listB.filter((t) => setA.has(t));
  if (overlapping.length === 0) return null;
  // Require stronger evidence when both names have multiple tokens so two guests
  // sharing only a common surname (e.g. "Rahul Kumar" vs "Amit Kumar") never match.
  if (listA.length >= 2 && listB.length >= 2 && overlapping.length === 1) {
    const only = overlapping[0];
    if (COMMON_SURNAME_TOKENS.has(only) || (only !== listA[0] && only !== listB[0])) {
      return null;
    }
  }
  return overlapping[0];
}

const NON_MATCHABLE_BOOKING_STATUSES = new Set([
  "Cancelled",
  "No-Show",
  "Checked-Out",
  "Stay Completed",
]);
const PRECHECKIN_ELIGIBLE_STATUSES = new Set([
  "Confirmed",
  "Advance Paid",
  "Full Paid",
  "Pending",
]);

/**
 * 4-tier Smart Room + Mobile Booking Lookup Hierarchy:
 *  0) Explicit booking_reference (Checked-In or overlapping today; rejects Cancelled/Checked-Out/Future)
 *  1) Room currently Checked-In in PMS (flags co-guest note if mobile differs)
 *  2) Pre-check-in Confirmed/Advance Paid/Full Paid/Pending booking overlapping today with matching 10-digit mobile
 *  3) Fallback Checked-In / today pre-check-in booking matching guest mobile
 *  4) Unmatched Walk-In (leaves booking_id = null + flags Direct Collection on Delivery)
 */
export async function resolveFoodOrderBookingMatchServer(
  db: any,
  input: {
    propertyId: string;
    bookingReference?: string | null;
    bookingItemId?: string | null;
    roomNumber?: string | null;
    phone: string;
    guestName: string;
    existingNotes?: string | null;
    walkIn?: boolean;
    todayYmd?: string;
  },
): Promise<FoodOrderBookingMatchResult> {
  const last10 = normalizeLast10Phone(input.phone);
  const todayYmd = input.todayYmd || getHotelTodayYmd();
  let orderNotes = input.existingNotes?.trim() || null;

  if (input.walkIn) {
    return {
      bookingId: null,
      bookingUserId: null,
      bookingStatus: null,
      bookingItemId: null,
      matchedViaMobilePreCheckin: false,
      matchMethod: "walk_in",
      notes: appendOrderNote(orderNotes, "Direct Collection on Delivery (Walk-In)"),
    };
  }

  let matchedBookingId: string | null = null;
  let matchedBookingUserId: string | null = null;
  let matchedBookingStatus: string | null = null;
  let matchedBookingItemId: string | null = input.bookingItemId ?? null;
  let matchedViaMobilePreCheckin = false;
  let matchedRoomRowId: string | null = null;
  let matchMethod: FoodOrderMatchMethod = "unmatched";
  let roomMismatchDetected = false;

  const isActiveTodayWindow = (ciRaw?: string | null, coRaw?: string | null) => {
    const ci = String(ciRaw ?? "").slice(0, 10);
    const co = String(coRaw ?? "").slice(0, 10);
    return (!ci || ci <= todayYmd) && (!co || co >= todayYmd);
  };

  // Tier 1: Explicit booking reference — must be Checked-In or active today (never Cancelled/Checked-Out/far future)
  if (input.bookingReference?.trim()) {
    const cleanRef = input.bookingReference.trim().toUpperCase();
    const { data: bByRef } = await db
      .from("bookings")
      .select("id,user_id,status,check_in,check_out,booking_reference")
      .eq("property_id", input.propertyId)
      .eq("booking_reference", cleanRef)
      .is("deleted_at", null)
      .maybeSingle();
    const refStatus = String(bByRef?.status ?? "");
    const refEligible =
      Boolean(bByRef?.id) &&
      !NON_MATCHABLE_BOOKING_STATUSES.has(refStatus) &&
      (refStatus === "Checked-In" || isActiveTodayWindow(bByRef?.check_in, bByRef?.check_out));
    if (refEligible) {
      matchedBookingId = bByRef.id;
      matchedBookingUserId = bByRef.user_id ?? null;
      matchedBookingStatus = bByRef.status ?? null;
      matchMethod = "booking_ref";
      orderNotes = appendOrderNote(orderNotes, `[Matched: Explicit Booking Ref ${bByRef.booking_reference ?? cleanRef}]`);
    }
  }

  // Tier 2 & 3: Room-based lookup with strict Mobile or Name-Token verification
  if (!matchedBookingId && input.roomNumber?.trim()) {
    const cleanRoom = input.roomNumber.trim();
    const { data: roomRow } = await db
      .from("rooms")
      .select("id")
      .eq("property_id", input.propertyId)
      .ilike("room_number", cleanRoom)
      .maybeSingle();
    matchedRoomRowId = roomRow?.id ?? null;

    if (roomRow?.id) {
      const { data: itemMatch } = await db
        .from("booking_items")
        .select("id,booking_id,primary_occupant_name,primary_phone, bookings!inner(id,booking_reference,user_id,status,phone,guest_name,property_id,deleted_at)")
        .eq("assigned_room_id", roomRow.id)
        .eq("item_status", "Checked-In")
        .eq("bookings.property_id", input.propertyId)
        .is("bookings.deleted_at", null)
        .limit(1)
        .maybeSingle();

      if (itemMatch?.booking_id) {
        const bookedLast10 = normalizeLast10Phone(itemMatch.bookings?.phone);
        const occupantLast10 = normalizeLast10Phone(itemMatch.primary_phone);
        const phoneMatched =
          last10.length === 10 &&
          ((bookedLast10.length === 10 && bookedLast10 === last10) ||
            (occupantLast10.length === 10 && occupantLast10 === last10));

        const matchedToken =
          findOverlappingNameToken(input.guestName, itemMatch.bookings?.guest_name) ??
          findOverlappingNameToken(input.guestName, itemMatch.primary_occupant_name);

        if (phoneMatched) {
          matchedBookingId = itemMatch.booking_id;
          matchedBookingUserId = itemMatch.bookings?.user_id ?? null;
          matchedBookingStatus = itemMatch.bookings?.status ?? "Checked-In";
          matchedBookingItemId = matchedBookingItemId ?? itemMatch.id ?? null;
          matchMethod = "room_phone";
          orderNotes = appendOrderNote(orderNotes, `[Matched: Room ${cleanRoom} + Verified Mobile]`);
        } else if (matchedToken) {
          matchedBookingId = itemMatch.booking_id;
          matchedBookingUserId = itemMatch.bookings?.user_id ?? null;
          matchedBookingStatus = itemMatch.bookings?.status ?? "Checked-In";
          matchedBookingItemId = matchedBookingItemId ?? itemMatch.id ?? null;
          matchMethod = "room_name_token";
          const bkRef = itemMatch.bookings?.booking_reference ?? itemMatch.booking_id;
          orderNotes = appendOrderNote(
            orderNotes,
            `Ordered by ${input.guestName.trim()} (${input.phone}) - Name matched booking ${bkRef} [Matched: Room ${cleanRoom} + Name Token ("${matchedToken}")]`,
          );
        } else {
          // Strict safety fallback: DO NOT attach to mismatched room occupant!
          roomMismatchDetected = true;
          let discrepancyHint = "";
          if (last10.length === 10) {
            const { data: phoneMatchRows } = await db
              .from("bookings")
              .select("id,booking_reference")
              .eq("property_id", input.propertyId)
              .eq("status", "Checked-In")
              .is("deleted_at", null)
              .ilike("phone", `%${last10}`)
              .limit(1);
            const otherBk = (phoneMatchRows ?? [])[0];
            if (otherBk?.booking_reference) {
              discrepancyHint = ` Mobile is registered to booking ${otherBk.booking_reference}.`;
            }
          }
          orderNotes = appendOrderNote(
            orderNotes,
            `⚠️ Unbilled / Unverified Stay (Room-Name Mismatch: Room ${cleanRoom} occupied by different guest).${discrepancyHint} Pending Front Desk verification.`,
          );
        }
      }
    }

    // Pre-check-in verification for today when room is not yet Checked-In (only if no room mismatch occurred)
    if (!matchedBookingId && !roomMismatchDetected && last10.length === 10) {
      if (roomRow?.id) {
        const { data: preItems } = await db
          .from("booking_items")
          .select("id,booking_id, bookings!inner(id,user_id,status,phone,check_in,check_out,property_id,deleted_at)")
          .eq("assigned_room_id", roomRow.id)
          .eq("bookings.property_id", input.propertyId)
          .is("bookings.deleted_at", null);

        const matchedPreItem = ((preItems ?? []) as any[]).find((row) => {
          const bk = row?.bookings;
          if (!bk) return false;
          if (!PRECHECKIN_ELIGIBLE_STATUSES.has(String(bk.status ?? ""))) return false;
          const inWindow = isActiveTodayWindow(bk.check_in, bk.check_out);
          return inWindow && normalizeLast10Phone(bk.phone) === last10;
        });

        if (matchedPreItem?.bookings) {
          matchedBookingId = matchedPreItem.bookings.id ?? matchedPreItem.booking_id;
          matchedBookingUserId = matchedPreItem.bookings.user_id ?? null;
          matchedBookingStatus = matchedPreItem.bookings.status ?? "Confirmed";
          matchedBookingItemId = matchedBookingItemId ?? matchedPreItem.id ?? null;
          matchedViaMobilePreCheckin = true;
          matchMethod = "phone_precheckin";
        }
      }

      if (!matchedBookingId) {
        const { data: confirmedByPhone } = await db
          .from("bookings")
          .select("id,user_id,status,phone,check_in,check_out")
          .eq("property_id", input.propertyId)
          .in("status", [...PRECHECKIN_ELIGIBLE_STATUSES])
          .lte("check_in", todayYmd)
          .gte("check_out", todayYmd)
          .is("deleted_at", null)
          .ilike("phone", `%${last10}`);

        const hit = (confirmedByPhone ?? [])[0] as any;
        if (hit?.id) {
          matchedBookingId = hit.id;
          matchedBookingUserId = hit.user_id ?? null;
          matchedBookingStatus = hit.status ?? "Confirmed";
          matchedViaMobilePreCheckin = true;
          matchMethod = "phone_precheckin";
        }
      }

      if (matchedViaMobilePreCheckin && matchedBookingId) {
        orderNotes = appendOrderNote(orderNotes, "Pre-checkin food order matched via mobile verification");
      }
    }
  }

  // Match 3: Fallback by Phone Only when room was omitted (never override a room mismatch!)
  if (!matchedBookingId && !roomMismatchDetected && !input.roomNumber?.trim() && last10.length === 10) {
    const { data: checkedInByPhone } = await db
      .from("bookings")
      .select("id,user_id,status,phone")
      .eq("property_id", input.propertyId)
      .eq("status", "Checked-In")
      .is("deleted_at", null)
      .ilike("phone", `%${last10}`);

    if (checkedInByPhone?.[0]?.id) {
      matchedBookingId = checkedInByPhone[0].id;
      matchedBookingUserId = checkedInByPhone[0].user_id ?? null;
      matchedBookingStatus = checkedInByPhone[0].status ?? "Checked-In";
      matchMethod = "phone_checked_in";
    } else {
      const { data: confirmedFallback } = await db
        .from("bookings")
        .select("id,user_id,status,phone,check_in,check_out")
        .eq("property_id", input.propertyId)
        .in("status", [...PRECHECKIN_ELIGIBLE_STATUSES])
        .lte("check_in", todayYmd)
        .gte("check_out", todayYmd)
        .is("deleted_at", null)
        .ilike("phone", `%${last10}`);

      if (confirmedFallback?.[0]?.id) {
        matchedBookingId = confirmedFallback[0].id;
        matchedBookingUserId = confirmedFallback[0].user_id ?? null;
        matchedBookingStatus = confirmedFallback[0].status ?? "Confirmed";
        matchedViaMobilePreCheckin = true;
        matchMethod = "phone_precheckin";
        orderNotes = appendOrderNote(orderNotes, "Pre-checkin food order matched via mobile verification");
      }
    }
  }

  // Resolve bookingItemId when a multi-room booking matches by reference + roomNumber
  if (matchedBookingId && !matchedBookingItemId && input.roomNumber?.trim()) {
    try {
      let rId = matchedRoomRowId;
      if (!rId) {
        const { data: roomRow } = await db
          .from("rooms")
          .select("id")
          .eq("property_id", input.propertyId)
          .ilike("room_number", input.roomNumber.trim())
          .maybeSingle();
        rId = roomRow?.id ?? null;
      }
      if (rId) {
        const { data: itemForRoom } = await db
          .from("booking_items")
          .select("id")
          .eq("booking_id", matchedBookingId)
          .eq("assigned_room_id", rId)
          .limit(1)
          .maybeSingle();
        matchedBookingItemId = itemForRoom?.id ?? null;
      }
    } catch {
      // Non-fatal fallback
    }
  }

  // Match 4: Unmatched / Walk-in
  if (!matchedBookingId && !roomMismatchDetected) {
    orderNotes = appendOrderNote(
      orderNotes,
      "Direct Collection on Delivery (Room not checked in / unverified phone)",
    );
  }

  return {
    bookingId: matchedBookingId,
    bookingUserId: matchedBookingUserId,
    bookingStatus: matchedBookingStatus,
    bookingItemId: matchedBookingItemId,
    matchedViaMobilePreCheckin,
    matchMethod,
    notes: orderNotes,
  };
}

/**
 * Fan out a privacy-safe Web Push notification to active kitchen logins
 * assigned strictly to the given kitchen_id. Never throws — push is additive.
 */
async function emitKitchenScopedKotNotifications(
  client: any,
  input: {
    event: "new" | "cancelled";
    propertyId: string;
    kitchenId: string;
    kitchenType: "in_house" | "third_party";
    kotId: string;
    kotReference: string;
    orderReference: string;
    roomNumber?: string | null;
    guestName?: string | null;
    itemsSummary?: string | null;
    notes?: string | null;
    reason?: string | null;
  },
) {
  try {
    const { data: profiles } = await client
      .from("profiles")
      .select("id")
      .eq("assigned_kitchen_id", input.kitchenId);
    const recipients = ((profiles ?? []) as Array<{ id?: string }>)
      .map((p) => p.id)
      .filter((id): id is string => Boolean(id));
    if (recipients.length === 0) return;

    const payload = buildKitchenKotPushPayload({
      event: input.event,
      kotReference: input.kotReference,
      orderReference: input.orderReference,
      roomNumber: input.roomNumber,
      guestName: input.guestName,
      itemsSummary: input.itemsSummary,
      notes: input.notes,
      reason: input.reason,
      kitchenType: input.kitchenType,
    });

    await client.from("notifications").insert(
      recipients.map((userId) => ({
        type: input.event === "cancelled" ? "food_order_cancelled" : "food_order_created",
        title: payload.title,
        body: payload.body,
        entity_type: "food_kot",
        entity_id: input.kotId,
        entity_reference: input.kotReference,
        priority: "high",
        audience_role: "kitchen",
        user_id: userId,
        property_id: input.propertyId,
        status: "unread",
        metadata: {
          kot_id: input.kotId,
          kot_reference: input.kotReference,
          order_reference: input.orderReference,
          kitchen_id: input.kitchenId,
          room_number: input.roomNumber ?? null,
          url: "/kitchen",
        },
      })),
    );
  } catch {
    // Non-fatal: push is additive and never blocks order creation or cancellation.
  }
}

export async function createCanonicalFoodOrderServer(
  rawData: CreatePublicFoodOrderInput,
  opts?: { dbClient?: any; todayYmd?: string; enforceOrderingHours?: boolean; now?: Date },
) {
  if (opts?.enforceOrderingHours) {
    const windowStatus = getFoodOrderingWindowStatus(opts.now);
    if (!windowStatus.isOpen) {
      throw new Error(windowStatus.closedMessage);
    }
  }
  const data = createPublicFoodOrderSchema.parse(rawData);
  const propertyId = data.property_id || DEFAULT_PROPERTY_ID;
  const isSecondary = propertyId !== DEFAULT_PROPERTY_ID;
  const phone = normalizeOrThrow(data.phone);
  const supabaseAdmin =
    opts?.dbClient ?? (await import("@/integrations/supabase/client.server")).supabaseAdmin;

  const opsKey = scopedSettingKey("ops", propertyId);
  const brandKey = scopedSettingKey("branding", propertyId);

  // Idempotency guard for external website retries
  if (data.external_order_id) {
    const { data: existingOrder } = await supabaseAdmin
      .from("food_orders" as any)
      .select("*")
      .eq("property_id", propertyId)
      .eq("external_order_id", data.external_order_id)
      .maybeSingle();
    if (existingOrder) {
      const ord = existingOrder as unknown as FoodOrderRow;
      const [{ data: propRow }, { data: settingsRows }, { data: existingKots }, { data: existingItems }] =
        await Promise.all([
          supabaseAdmin.from("properties" as any).select("*").eq("id", propertyId).maybeSingle(),
          supabaseAdmin
            .from("app_settings" as any)
            .select("key,value")
            .in("key", isSecondary ? [brandKey] : ["branding"]),
          supabaseAdmin.from("food_order_kots" as any).select("*").eq("order_id", ord.id),
          supabaseAdmin.from("food_order_items" as any).select("*").eq("order_id", ord.id),
        ]);
      const brandRaw = ((settingsRows ?? []) as any[]).find((r: any) => r.key === brandKey || r.key === "branding")?.value ?? {};
      const resolvedBranding = mergePropertyBranding(
        resolvePropertyBranding(propertyId, brandRaw),
        (propRow ?? null) as PropertyBrandingRecord | null,
        propertyId,
        brandRaw,
      );
      const receptionWa = phoneToWaDigits(
        resolvedBranding.whatsapp_phone || resolvedBranding.phone || (isSecondary ? "" : DEFAULT_RECEPTION_PHONE),
      );
      const waText = buildGuestFoodWhatsAppMessage({
        hotelName: resolvedBranding.name || getPropertyDisplayName(propertyId),
        orderReference: ord.order_reference,
        roomNumber: ord.room_number,
        guestName: ord.guest_name,
        phone: ord.phone,
        items: ((existingItems ?? []) as unknown as FoodOrderItemRow[]).map((it) => ({
          quantity: it.quantity,
          item_name: it.item_name,
          guest_line_total: it.guest_line_total,
        })),
        subtotal: ord.subtotal,
        taxRate: ord.tax_rate,
        taxes: ord.taxes,
        total: ord.total,
        notes: ord.notes,
      });
      return {
        order: ord,
        kots: (existingKots ?? []) as unknown as FoodOrderKotRow[],
        guestWhatsappUrl: receptionWa ? `https://wa.me/${receptionWa}?text=${encodeURIComponent(waText)}` : null,
        deduplicated: true,
      };
    }
  }

  const itemIds = data.items.map((i) => i.menu_item_id);
  const [{ data: propRow }, { data: settingsRows }, { data: kitchenRows }, { data: menuRows }] =
    await Promise.all([
      supabaseAdmin.from("properties" as any).select("*").eq("id", propertyId).maybeSingle(),
      supabaseAdmin
        .from("app_settings" as any)
        .select("key,value")
        .in("key", isSecondary ? [opsKey, brandKey] : ["ops", "branding"]),
      supabaseAdmin.from("kitchens" as any).select("*").eq("property_id", propertyId),
      supabaseAdmin.from("menu_items" as any).select("*").eq("property_id", propertyId).in("id", itemIds),
    ]);

  const settings: Record<string, any> = {};
  for (const r of (settingsRows ?? []) as any[]) settings[r.key] = r.value;
  const opsRaw = settings[opsKey] ?? settings.ops ?? {};
  const brandRaw = settings[brandKey] ?? settings.branding ?? {};
  const foodTaxPctRaw = Number(opsRaw.food_tax_rate_percent);
  const foodTaxRate =
    Number.isFinite(foodTaxPctRaw) && foodTaxPctRaw >= 0 && foodTaxPctRaw <= 100
      ? foodTaxPctRaw / 100
      : DEFAULT_FOOD_GST_PERCENT / 100;

  const kitchensById = new Map(((kitchenRows ?? []) as unknown as KitchenRow[]).map((k) => [k.id, k]));
  const menuById = new Map(((menuRows ?? []) as unknown as MenuItemRow[]).map((m) => [m.id, m]));

  const cart = data.items.map((req) => {
    const menuItem = menuById.get(req.menu_item_id);
    if (!menuItem) throw new Error("One or more selected menu items could not be found.");
    return { menuItem, quantity: req.quantity, notes: req.notes };
  });

  const split = splitOrderByKitchen(cart, kitchensById, foodTaxRate);

  // Smart Room + Mobile Booking Lookup Hierarchy
  const match = await resolveFoodOrderBookingMatchServer(supabaseAdmin, {
    propertyId,
    bookingReference: data.booking_reference,
    bookingItemId: data.booking_item_id,
    roomNumber: data.room_number,
    phone,
    guestName: data.guest_name,
    existingNotes: data.notes,
    walkIn: Boolean(data.walk_in),
    todayYmd: opts?.todayYmd,
  });
  const matchedBookingId = match.bookingId;
  const matchedBookingUserId = match.bookingUserId;
  const matchedBookingStatus = match.bookingStatus;
  const matchedBookingItemId = match.bookingItemId;

  // Authoritative availability check immediately before order insert
  if (opts?.enforceOrderingHours) {
    assertOrderKitchensOpen(cart, kitchensById, opts.now ?? new Date());
  }

  const orderReference = genOrderRef((propRow as any)?.booking_prefix, propertyId);
  const { data: createdOrder, error: orderErr } = await supabaseAdmin
    .from("food_orders" as any)
    .insert({
      property_id: propertyId,
      order_reference: orderReference,
      booking_id: matchedBookingId,
      folio_charge_id: null,
      room_number: data.room_number?.trim() || null,
      guest_name: data.guest_name.trim(),
      phone,
      notes: match.notes,
      subtotal: split.subtotal,
      tax_rate: split.taxRate,
      taxes: split.taxes,
      total: split.total,
      status: "new",
      source: data.source,
      external_order_id: data.external_order_id || null,
    } as any)
    .select()
    .single();
  if (orderErr) throw new Error(orderErr.message);
  let order = createdOrder as unknown as FoodOrderRow;

  // Immediate Folio Auto-Posting if stay is Checked-In OR Pre-Checkin Eligible (verified mobile)
  if (
    matchedBookingId &&
    (matchedBookingStatus === "Checked-In" ||
      PRECHECKIN_ELIGIBLE_STATUSES.has(String(matchedBookingStatus ?? "")) ||
      match.matchedViaMobilePreCheckin)
  ) {
    order = await autoPostCheckedInOrderToFolioServer(supabaseAdmin, order, {
      bookingId: matchedBookingId,
      bookingUserId: matchedBookingUserId,
      bookingStatus: matchedBookingStatus,
      bookingItemId: matchedBookingItemId,
      matchedViaMobilePreCheckin: match.matchedViaMobilePreCheckin,
    });
  }

  const createdKots: FoodOrderKotRow[] = [];
  for (let idx = 0; idx < split.kots.length; idx++) {
    const k = split.kots[idx];
    const kotRef = split.kots.length > 1 ? `${orderReference}-K${idx + 1}` : orderReference;
    const { data: kotData, error: kotErr } = await supabaseAdmin
      .from("food_order_kots" as any)
      .insert({
        order_id: order.id,
        property_id: propertyId,
        kitchen_id: k.kitchen.id,
        kot_reference: kotRef,
        order_reference: orderReference,
        room_number: order.room_number,
        guest_name: order.guest_name,
        guest_phone: phone,
        order_notes: order.notes,
        status: "new",
        vendor_subtotal: k.vendor_subtotal,
        vendor_tax: k.vendor_tax,
        vendor_total: k.vendor_total,
        guest_subtotal: k.guest_subtotal,
      } as any)
      .select()
      .single();
    if (kotErr) throw new Error(kotErr.message);
    createdKots.push(kotData as unknown as FoodOrderKotRow);

    const { error: itemErr } = await supabaseAdmin.from("food_order_items" as any).insert(
      k.items.map((it) => ({
        order_id: order.id,
        kot_id: (kotData as any).id,
        menu_item_id: it.menuItem.id,
        item_name: it.menuItem.name,
        category: it.menuItem.category,
        dietary_type: it.menuItem.dietary_type,
        quantity: it.quantity,
        vendor_unit_price: it.vendor_unit_price,
        guest_unit_price: it.guest_unit_price,
        vendor_line_total: it.vendor_line_total,
        guest_line_total: it.guest_line_total,
        notes: it.notes,
      })) as any,
    );
    if (itemErr) throw new Error(itemErr.message);

    const kotItemSummary = k.items
      .map((it) => `${it.quantity}× ${it.menuItem.name}`)
      .slice(0, 6)
      .join(", ");
    await emitKitchenScopedKotNotifications(supabaseAdmin, {
      event: "new",
      propertyId,
      kitchenId: k.kitchen.id,
      kitchenType: k.kitchen.kitchen_type === "third_party" ? "third_party" : "in_house",
      kotId: (kotData as any).id,
      kotReference: kotRef,
      orderReference,
      roomNumber: order.room_number,
      guestName: order.guest_name,
      itemsSummary: kotItemSummary,
      notes: order.notes,
    });
  }

  const resolvedBranding = mergePropertyBranding(
    resolvePropertyBranding(propertyId, brandRaw),
    (propRow ?? null) as PropertyBrandingRecord | null,
    propertyId,
    brandRaw,
  );
  const hotelName = resolvedBranding.name || getPropertyDisplayName(propertyId);
  const itemSummary = split.kots
    .flatMap((k) => k.items)
    .map((it) => `${it.quantity}× ${it.menuItem.name}`)
    .slice(0, 6)
    .join(", ");

  await supabaseAdmin
    .from("notifications" as any)
    .insert({
      type: "food_order_created",
      title: `Food Order · ${order.room_number ? `Room ${order.room_number}` : order.guest_name} (#${orderReference})`,
      body: [
        `Guest: ${order.guest_name} (${phone})`,
        `Items: ${itemSummary}`,
        `Total: ₹${Math.round(order.total)} (incl. SAC ${FOOD_SAC_CODE} GST)`,
        order.notes ? `Notes: ${order.notes}` : null,
      ]
        .filter(Boolean)
        .join("\n"),
      entity_type: "food_order",
      entity_id: order.id,
      entity_reference: orderReference,
      priority: "high",
      audience_role: "operations",
      property_id: propertyId,
      status: "unread",
      metadata: {
        order_id: order.id,
        order_reference: orderReference,
        booking_id: matchedBookingId,
        room_number: order.room_number,
        property_id: propertyId,
        total: order.total,
        source: data.source,
        kitchen_ids: split.kots.map((k) => k.kitchen.id),
      },
    } as any)
    .then(({ error }: any) => {
      if (error) console.warn("[food_order notify]", error.message);
    });

  const receptionWa = phoneToWaDigits(
    resolvedBranding.whatsapp_phone || resolvedBranding.phone || (isSecondary ? "" : DEFAULT_RECEPTION_PHONE),
  );
  const flatItems = split.kots.flatMap((k) =>
    k.items.map((it) => ({
      quantity: it.quantity,
      item_name: it.menuItem.name,
      guest_line_total: it.guest_line_total,
    })),
  );
  const waText = buildGuestFoodWhatsAppMessage({
    hotelName,
    orderReference,
    roomNumber: order.room_number,
    guestName: order.guest_name,
    phone,
    items: flatItems,
    subtotal: split.subtotal,
    taxRate: split.taxRate,
    taxes: split.taxes,
    total: split.total,
    notes: order.notes,
  });

  return {
    order,
    kots: createdKots,
    guestWhatsappUrl: receptionWa ? `https://wa.me/${receptionWa}?text=${encodeURIComponent(waText)}` : null,
    deduplicated: false,
  };
}

function isAdminOrOwnerRole(callerRoles: ReadonlyArray<string>): boolean {
  return callerRoles.some((r) => r === "admin" || r === "owner");
}

function assertFoodOrderingPropertyAndKitchenAccess(opts: {
  callerRoles: ReadonlyArray<string>;
  assignedPropertyId?: string | null;
  assignedKitchenId?: string | null;
  targetPropertyId: string;
  targetKitchenId?: string | null;
  actionLabel: string;
}) {
  const isAdminOrOwner = isAdminOrOwnerRole(opts.callerRoles);
  const isFrontdesk = canAccessFrontdeskData(opts.callerRoles);
  const isKitchen = opts.callerRoles.includes("kitchen");
  if (!isFrontdesk && !isKitchen) {
    throw new Error(`Forbidden: Only Kitchen or Operations staff can ${opts.actionLabel}.`);
  }
  if (isAdminOrOwner) return;

  if (isKitchen && !isFrontdesk) {
    if (!opts.assignedKitchenId || (opts.targetKitchenId && opts.assignedKitchenId !== opts.targetKitchenId)) {
      throw new Error(`Forbidden: You can only ${opts.actionLabel} for your assigned kitchen.`);
    }
    if (opts.assignedPropertyId && opts.assignedPropertyId !== opts.targetPropertyId) {
      throw new Error(`Forbidden: Cross-property access denied.`);
    }
    return;
  }

  if (!opts.assignedPropertyId || opts.assignedPropertyId !== opts.targetPropertyId) {
    throw new Error(`Forbidden: Cross-property access denied.`);
  }
}

/**
 * Generates a guest WhatsApp status update URL server-side without returning raw guest mobile numbers.
 * Enforces privacy: third-party kitchen accounts cannot retrieve or dispatch guest WhatsApp links.
 */
export async function generateKotGuestWhatsAppLinkServer(
  opts: {
    kotId: string;
    stage: "preparing" | "ready" | "delivered";
    callerRoles: string[];
    assignedPropertyId?: string | null;
    assignedKitchenId?: string | null;
  },
  db?: any,
) {
  const isFrontdesk = canAccessFrontdeskData(opts.callerRoles);
  const isKitchen = opts.callerRoles.includes("kitchen");
  if (!isFrontdesk && !isKitchen) {
    throw new Error("Forbidden: Only Kitchen or Operations staff can notify guests.");
  }

  const supabaseAdmin = db ?? (await import("@/integrations/supabase/client.server")).supabaseAdmin;
  const { data: kotRow, error: kotErr } = await supabaseAdmin
    .from("food_order_kots" as any)
    .select("*")
    .eq("id", opts.kotId)
    .single();
  if (kotErr || !kotRow) throw new Error("KOT ticket not found.");
  const kot = kotRow as unknown as FoodOrderKotRow;

  assertFoodOrderingPropertyAndKitchenAccess({
    callerRoles: opts.callerRoles,
    assignedPropertyId: opts.assignedPropertyId,
    assignedKitchenId: opts.assignedKitchenId,
    targetPropertyId: kot.property_id,
    targetKitchenId: kot.kitchen_id,
    actionLabel: "notify guests for KOT tickets",
  });

  const [{ data: kitchenRow }, { data: orderRow }, { data: kotItems }, { data: propRow }] =
    await Promise.all([
      supabaseAdmin.from("kitchens" as any).select("id,kitchen_type,name").eq("id", kot.kitchen_id).single(),
      supabaseAdmin.from("food_orders" as any).select("id,phone,guest_name,room_number,order_reference").eq("id", kot.order_id).single(),
      supabaseAdmin.from("food_order_items" as any).select("item_name,quantity").eq("kot_id", kot.id),
      supabaseAdmin.from("properties" as any).select("id,name").eq("id", kot.property_id).maybeSingle(),
    ]);

  const kitchenType = (kitchenRow as any)?.kitchen_type ?? "in_house";
  if (!isFrontdesk && kitchenType !== "in_house") {
    throw new Error("Guest contact details are restricted for third-party kitchens. Front Office dispatches guest updates.");
  }

  const order = orderRow as unknown as Pick<FoodOrderRow, "id" | "phone" | "guest_name" | "room_number" | "order_reference">;
  const hotelName = (propRow as any)?.name || getPropertyDisplayName(kot.property_id);
  const itemSummary = ((kotItems ?? []) as unknown as Array<{ item_name: string; quantity: number }>)
    .map((it) => `${it.quantity}× ${it.item_name}`)
    .slice(0, 5)
    .join(", ");

  const msg = buildGuestOrderStatusWhatsAppMessage({
    hotelName,
    orderReference: order.order_reference,
    roomNumber: order.room_number,
    guestName: order.guest_name,
    status: opts.stage,
    itemSummary,
  });
  const whatsappUrl = buildGuestOrderStatusWhatsAppLink(order.phone, msg);
  if (!whatsappUrl) throw new Error("No valid guest mobile number on file for this order.");

  const nowIso = new Date().toISOString();
  const patch: Record<string, string> = { updated_at: nowIso };
  if (opts.stage === "preparing") patch.guest_notified_preparing_at = nowIso;
  if (opts.stage === "ready") patch.guest_notified_ready_at = nowIso;
  await supabaseAdmin.from("food_order_kots" as any).update(patch).eq("id", kot.id);

  return { whatsappUrl, notifiedAt: nowIso };
}

export const WEBSITE_BRIDGE_CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, apikey, x-website-order-key",
} as const;

import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Matches external website / cron bridge callers using `apikey` or `x-website-order-key`
 * strictly against server-side `WEBSITE_ORDER_API_KEY` (never `SUPABASE_PUBLISHABLE_KEY`).
 */
export function isWebsiteBridgeAuthorized(request: Request, env: Record<string, string | undefined> = process.env): boolean {
  const provided = (request.headers.get("apikey") || request.headers.get("x-website-order-key") || "").trim();
  const expected = (env.WEBSITE_ORDER_API_KEY ?? "").trim();
  if (!provided || !expected) return false;
  const a = createHash("sha256").update(provided).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

/**
 * Shared auto-posting helper for Checked-In stays: inserts a Room Service SAC 996331
 * charge into `booking_charges` and saves `folio_charge_id` + `folio_posted_at` onto `food_orders`.
 */
export async function autoPostCheckedInOrderToFolioServer(
  db: any,
  order: FoodOrderRow,
  match: {
    bookingId: string;
    bookingUserId?: string | null;
    bookingStatus?: string | null;
    bookingItemId?: string | null;
    matchedViaMobilePreCheckin?: boolean;
  },
): Promise<FoodOrderRow> {
  if (order.folio_charge_id) return order;

  let chargeUserId = match.bookingUserId ?? null;
  if (!chargeUserId) {
    const { data: adminRole } = await db
      .from("user_roles")
      .select("user_id")
      .in("role", ["admin", "owner"])
      .limit(1)
      .maybeSingle();
    chargeUserId = adminRole?.user_id ?? null;
  }
  if (!chargeUserId) return order;

  const pct = Math.round((Number(order.tax_rate) || DEFAULT_FOOD_GST_RATE) * 100);
  const roomTag = order.room_number?.trim() ? ` · Room ${order.room_number.trim()}` : "";
  const chargeRow = buildBookingChargeRow(
    {
      booking_id: match.bookingId,
      item_id: match.bookingItemId ?? null,
      category: "Food",
      other_description: `Room Service · #${order.order_reference}`,
      quantity: 1,
      unit_price: Number(order.total),
      sac_code: FOOD_SAC_CODE,
      tax_rate: Number(order.tax_rate) || DEFAULT_FOOD_GST_RATE,
      taxable_amount: Number(order.subtotal),
      tax_amount: Number(order.taxes),
      added_by: "Room Service Engine",
      notes: `SAC ${FOOD_SAC_CODE} · Order #${order.order_reference}${roomTag} · Subtotal ₹${Math.round(order.subtotal)} + Food GST (${pct}%) ₹${Math.round(order.taxes)}`,
    },
    chargeUserId,
  );

  const { data: insertedCharge, error: chargeErr } = await db
    .from("booking_charges")
    .insert(chargeRow)
    .select("id")
    .single();
  if (chargeErr || !insertedCharge?.id) {
    throw new Error(chargeErr?.message || "Failed to post automatic room service folio charge.");
  }

  const nowIso = new Date().toISOString();
  const { data: updatedOrder, error: updErr } = await db
    .from("food_orders")
    .update({
      booking_id: match.bookingId,
      folio_charge_id: insertedCharge.id,
      folio_posted_at: nowIso,
      updated_at: nowIso,
    })
    .eq("id", order.id)
    .select()
    .single();
  if (updErr) {
    // Compensate on failure so we never leave an orphaned booking_charges row
    await db.from("booking_charges").delete().eq("id", insertedCharge.id);
    throw new Error(updErr.message);
  }

  try {
    const isPreCheckinMobileMatch =
      match.matchedViaMobilePreCheckin || match.bookingStatus === "Confirmed";
    const activityNote = isPreCheckinMobileMatch
      ? `Room Service charge ₹${Math.round(order.total)} auto-posted to folio for Room ${order.room_number?.trim() || "—"} (verified via guest mobile).`
      : `Room service order #${order.order_reference} auto-posted to folio (₹${Math.round(order.total)} · SAC ${FOOD_SAC_CODE})`;
    await db
      .from("booking_activities")
      .insert({
        booking_id: match.bookingId,
        actor_name: "Room Service Engine",
        actor_role: "system",
        action: "booking_updated",
        notes: activityNote,
        metadata: {
          food_order_id: order.id,
          charge_id: insertedCharge.id,
          amount: order.total,
          pre_checkin_mobile_match: isPreCheckinMobileMatch,
        },
      });
  } catch {
    // Non-fatal activity log
  }

  return (updatedOrder as FoodOrderRow) ?? {
    ...order,
    booking_id: match.bookingId,
    folio_charge_id: insertedCharge.id,
    folio_posted_at: nowIso,
  };
}

/**
 * Clones active approved menu items from a source property (e.g. Hotel Excella)
 * into a target kitchen at another property (e.g. Hotel The Sunrise Inn), preserving
 * category, description, dietary type, vendor_price, guest_price, and images without duplicates.
 */
export async function cloneMenuFromPropertyServer(
  input: {
    sourcePropertyId?: string;
    targetPropertyId: string;
    targetKitchenId: string;
  },
  db?: any,
): Promise<{ cloned: number; skippedExisting: number }> {
  const client = db ?? (await import("@/integrations/supabase/client.server")).supabaseAdmin;
  const sourcePropertyId = (input.sourcePropertyId || DEFAULT_PROPERTY_ID).trim();
  const targetPropertyId = input.targetPropertyId.trim();
  if (!targetPropertyId) throw new Error("Target property is required.");
  if (sourcePropertyId === targetPropertyId) {
    throw new Error("Source and target properties must be different.");
  }

  const [{ data: sourceItems, error: srcErr }, { data: existingTarget }, { data: targetKitchen }] =
    await Promise.all([
      client
        .from("menu_items")
        .select("sort_order,dietary_type,category,name,description,image_url,in_stock,vendor_price,guest_price,pricing_status")
        .eq("property_id", sourcePropertyId)
        .eq("pricing_status", "approved")
        .not("guest_price", "is", null)
        .order("sort_order", { ascending: true })
        .order("category", { ascending: true }),
      client
        .from("menu_items")
        .select("name")
        .eq("property_id", targetPropertyId)
        .eq("kitchen_id", input.targetKitchenId),
      client
        .from("kitchens")
        .select("id,property_id,kitchen_type")
        .eq("id", input.targetKitchenId)
        .eq("property_id", targetPropertyId)
        .single(),
    ]);

  if (srcErr) throw new Error(srcErr.message);
  if (!targetKitchen) throw new Error("Target kitchen does not belong to the selected property.");

  const srcRows = (sourceItems ?? []) as Array<Partial<MenuItemRow>>;
  if (srcRows.length === 0) {
    throw new Error(`No approved menu items found in ${getPropertyDisplayName(sourcePropertyId)}.`);
  }

  const existingNames = new Set(
    ((existingTarget ?? []) as Array<{ name: string }>).map((r) => r.name.trim().toLowerCase()),
  );
  const toInsert = srcRows
    .filter((r) => r.name && !existingNames.has(r.name.trim().toLowerCase()))
    .map((r) => ({
      property_id: targetPropertyId,
      kitchen_id: input.targetKitchenId,
      sort_order: Math.max(1, Number(r.sort_order) || 1),
      dietary_type: r.dietary_type || "General",
      category: r.category || "General",
      name: r.name!.trim(),
      description: r.description || "",
      image_url: r.image_url || "",
      in_stock: r.in_stock ?? true,
      vendor_price: Math.max(0, Number(r.vendor_price) || 0),
      guest_price: Math.max(0, Number(r.guest_price ?? r.vendor_price) || 0),
      pricing_status: "approved",
    }));

  const chunkSize = 100;
  for (let i = 0; i < toInsert.length; i += chunkSize) {
    const { error: insErr } = await client.from("menu_items").insert(toInsert.slice(i, i + chunkSize));
    if (insErr) throw new Error(insErr.message);
  }

  return {
    cloned: toInsert.length,
    skippedExisting: srcRows.length - toInsert.length,
  };
}

/**
 * Cancels a food order atomically and rolls back any linked `booking_charges` folio charge.
 * Enforces 120-second grace period when called anonymously by a guest; Front Desk / Admin can
 * cancel with a mandatory reason at any time prior to delivery.
 */
export async function cancelFoodOrderServer(
  input: {
    orderId: string;
    orderReference?: string | null;
    reason?: string | null;
    isStaffOrAdmin: boolean;
    callerRoles?: ReadonlyArray<string>;
    assignedPropertyId?: string | null;
    actorName?: string | null;
    nowMs?: number;
  },
  db?: any,
): Promise<{
  order: FoodOrderRow;
  rolledBackChargeId: string | null;
}> {
  const client = db ?? (await import("@/integrations/supabase/client.server")).supabaseAdmin;
  const { data: orderRow, error: oErr } = await client
    .from("food_orders")
    .select("*")
    .eq("id", input.orderId)
    .single();
  if (oErr || !orderRow) throw new Error("Food order not found.");
  const order = orderRow as FoodOrderRow;

  if (input.isStaffOrAdmin) {
    const roles = input.callerRoles ?? [];
    if (!isAdminOrOwnerRole(roles)) {
      if (!input.assignedPropertyId || input.assignedPropertyId !== order.property_id) {
        throw new Error("Forbidden: Cross-property access denied.");
      }
    }
  } else {
    const refMatches =
      Boolean(input.orderReference?.trim()) &&
      input.orderReference!.trim().toUpperCase() === order.order_reference.trim().toUpperCase();
    if (!refMatches) {
      throw new Error("Order reference verification failed.");
    }
  }

  const { data: kotsRows, error: kErr } = await client
    .from("food_order_kots")
    .select("id,status,kitchen_id")
    .eq("order_id", order.id);
  if (kErr) throw new Error(kErr.message);
  const kots = (kotsRows ?? []) as Array<{ id: string; status: string; kitchen_id: string }>;

  const validation = validateFoodOrderCancellation({
    orderStatus: order.status,
    kotStatuses: kots.map((k) => k.status),
    createdAtIso: order.created_at,
    isStaffOrAdmin: input.isStaffOrAdmin,
    reason: input.reason,
    nowMs: input.nowMs,
  });
  if (!validation.allowed) {
    throw new Error(validation.message);
  }

  const rolledBackChargeId = order.folio_charge_id ?? null;
  if (rolledBackChargeId) {
    const { error: delChargeErr } = await client
      .from("booking_charges")
      .delete()
      .eq("id", rolledBackChargeId);
    if (delChargeErr) throw new Error(delChargeErr.message);
  }

  const effectiveReason = input.isStaffOrAdmin
    ? input.reason!.trim()
    : input.reason?.trim() || "Cancelled by guest within 2-minute window";
  const cancelNote = `Cancelled (${input.actorName || (input.isStaffOrAdmin ? "Front Desk" : "Guest")}): ${effectiveReason}`;
  const updatedNotes = [order.notes?.trim(), cancelNote].filter(Boolean).join(" · ");
  const nowIso = new Date(input.nowMs ?? Date.now()).toISOString();

  const { data: updatedOrder, error: updOrderErr } = await client
    .from("food_orders")
    .update({
      status: "cancelled",
      folio_charge_id: null,
      folio_posted_at: null,
      notes: updatedNotes,
      updated_at: nowIso,
    })
    .eq("id", order.id)
    .select()
    .single();
  if (updOrderErr) throw new Error(updOrderErr.message);

  const { error: updKotErr } = await client
    .from("food_order_kots")
    .update({ status: "cancelled", updated_at: nowIso })
    .eq("order_id", order.id);
  if (updKotErr) throw new Error(updKotErr.message);

  if (order.booking_id) {
    try {
      await client
        .from("booking_activities")
        .insert({
          booking_id: order.booking_id,
          actor_name: input.actorName || (input.isStaffOrAdmin ? "Front Desk" : "Guest"),
          actor_role: input.isStaffOrAdmin ? "staff" : "guest",
          action: "booking_updated",
          notes: `Food order #${order.order_reference} cancelled (${effectiveReason})${rolledBackChargeId ? " · Folio charge rolled back" : ""}`,
          metadata: {
            food_order_id: order.id,
            rolled_back_charge_id: rolledBackChargeId,
            reason: effectiveReason,
          },
        });
    } catch {
      // Non-fatal activity log
    }
  }

  try {
    await client
      .from("notifications")
      .insert({
        type: "food_order_cancelled",
        title: `Order Cancelled · ${order.room_number ? `Room ${order.room_number}` : order.guest_name} (#${order.order_reference})`,
        body: `${cancelNote}${rolledBackChargeId ? "\nRoom folio charge was automatically removed." : ""}`,
        entity_type: "food_order",
        entity_id: order.id,
        entity_reference: order.order_reference,
        priority: "high",
        audience_role: "operations",
        property_id: order.property_id,
        status: "unread",
        metadata: {
          order_id: order.id,
          order_reference: order.order_reference,
          rolled_back_charge_id: rolledBackChargeId,
          kitchen_ids: kots.map((k) => k.kitchen_id),
        },
      });
  } catch {
    // Non-fatal notification dispatch
  }

  for (const kot of kots) {
    await emitKitchenScopedKotNotifications(client, {
      event: "cancelled",
      propertyId: order.property_id,
      kitchenId: kot.kitchen_id,
      kitchenType: "third_party",
      kotId: kot.id,
      kotReference: order.order_reference,
      orderReference: order.order_reference,
      roomNumber: order.room_number,
      guestName: order.guest_name,
      reason: effectiveReason,
    });
  }

  return {
    order: (updatedOrder as FoodOrderRow) ?? { ...order, status: "cancelled", folio_charge_id: null, folio_posted_at: null },
    rolledBackChargeId,
  };
}

/**
 * Kitchen-only item quantity adjustment / removal for out-of-stock dishes.
 * Recalculates KOT vendor/guest totals, order subtotal/GST/total, and syncs any linked `booking_charges` row.
 */
export async function adjustKotItemsServer(
  input: {
    kotId: string;
    updates: ReadonlyArray<{ item_id: string; quantity: number }>;
    callerRoles: ReadonlyArray<string>;
    assignedKitchenId?: string | null;
    assignedPropertyId?: string | null;
    actorName?: string | null;
  },
  db?: any,
): Promise<{
  kot: FoodOrderKotRow;
  order: FoodOrderRow;
  updatedChargeId: string | null;
}> {
  const canOperateKitchen = input.callerRoles.some((r) =>
    ["kitchen", "admin", "owner", "fo_staff", "reception"].includes(r),
  );
  if (!canOperateKitchen) {
    throw new Error("Only Kitchen or authorized Operations staff on the Kitchen Console can adjust items.");
  }

  const client = db ?? (await import("@/integrations/supabase/client.server")).supabaseAdmin;
  const { data: kotRow, error: kotErr } = await client
    .from("food_order_kots")
    .select("*")
    .eq("id", input.kotId)
    .single();
  if (kotErr || !kotRow) throw new Error("KOT ticket not found.");
  const kot = kotRow as FoodOrderKotRow;

  assertFoodOrderingPropertyAndKitchenAccess({
    callerRoles: input.callerRoles,
    assignedPropertyId: input.assignedPropertyId,
    assignedKitchenId: input.assignedKitchenId,
    targetPropertyId: kot.property_id,
    targetKitchenId: kot.kitchen_id,
    actionLabel: "adjust KOT items",
  });

  if (kot.status === "delivered" || kot.status === "cancelled") {
    throw new Error(`Cannot adjust items once ticket is ${kot.status}.`);
  }

  const [{ data: kitchenRow }, { data: orderRow }, { data: kotItems }, { data: siblingKots }] =
    await Promise.all([
      client.from("kitchens").select("*").eq("id", kot.kitchen_id).single(),
      client.from("food_orders").select("*").eq("id", kot.order_id).single(),
      client.from("food_order_items").select("*").eq("kot_id", kot.id),
      client.from("food_order_kots").select("id,guest_subtotal,status").eq("order_id", kot.order_id).neq("id", kot.id),
    ]);

  const kitchen = kitchenRow as KitchenRow;
  const order = orderRow as FoodOrderRow;
  const currentItems = (kotItems ?? []) as FoodOrderItemRow[];
  const updateMap = new Map(input.updates.map((u) => [u.item_id, Math.max(0, Math.floor(Number(u.quantity) || 0))]));

  const nextItems: FoodOrderItemRow[] = [];
  const toDeleteIds: string[] = [];
  const toUpdateRows: Array<{ id: string; quantity: number; vendor_line_total: number; guest_line_total: number }> = [];

  for (const item of currentItems) {
    const targetQty = updateMap.has(item.id) ? updateMap.get(item.id)! : item.quantity;
    if (targetQty > item.quantity) {
      throw new Error(
        `Adjusted quantity cannot exceed original ordered quantity (${item.quantity}× ${item.item_name}).`,
      );
    }
    if (targetQty <= 0) {
      toDeleteIds.push(item.id);
      continue;
    }
    const vendorLine = Math.round(Number(item.vendor_unit_price) * targetQty * 100) / 100;
    const guestLine = Math.round(Number(item.guest_unit_price) * targetQty * 100) / 100;
    if (targetQty !== item.quantity) {
      toUpdateRows.push({
        id: item.id,
        quantity: targetQty,
        vendor_line_total: vendorLine,
        guest_line_total: guestLine,
      });
    }
    nextItems.push({
      ...item,
      quantity: targetQty,
      vendor_line_total: vendorLine,
      guest_line_total: guestLine,
    });
  }

  const otherOrderGuestSubtotal = ((siblingKots ?? []) as Array<{ id: string; guest_subtotal: number; status: string }>)
    .filter((k) => k.status !== "cancelled")
    .reduce((s, k) => s + (Number(k.guest_subtotal) || 0), 0);

  if (nextItems.length === 0 && otherOrderGuestSubtotal <= 0) {
    throw new Error("Cannot remove every dish — cancel the order instead so folio charges roll back cleanly.");
  }

  for (const id of toDeleteIds) {
    const { error } = await client.from("food_order_items").delete().eq("id", id);
    if (error) throw new Error(error.message);
  }
  for (const u of toUpdateRows) {
    const { error } = await client
      .from("food_order_items")
      .update({
        quantity: u.quantity,
        vendor_line_total: u.vendor_line_total,
        guest_line_total: u.guest_line_total,
      })
      .eq("id", u.id);
    if (error) throw new Error(error.message);
  }

  const taxRate = Number(order.tax_rate) || applyTaxes(100, DEFAULT_FOOD_GST_PERCENT / 100, false).taxRate;
  const recalc = recalculateKotAndOrderTotals({
    kotItems: nextItems,
    kitchen,
    otherOrderGuestSubtotal,
    foodTaxRate: taxRate,
  });

  const nowIso = new Date().toISOString();
  const nextKotStatus = nextItems.length === 0 ? "cancelled" : kot.status;
  const { data: updatedKot, error: ukErr } = await client
    .from("food_order_kots")
    .update({
      status: nextKotStatus,
      vendor_subtotal: recalc.vendor_subtotal,
      vendor_tax: recalc.vendor_tax,
      vendor_total: recalc.vendor_total,
      guest_subtotal: recalc.guest_subtotal,
      updated_at: nowIso,
    })
    .eq("id", kot.id)
    .select()
    .single();
  if (ukErr) throw new Error(ukErr.message);

  const { data: updatedOrder, error: uoErr } = await client
    .from("food_orders")
    .update({
      subtotal: recalc.orderSubtotal,
      taxes: recalc.orderTaxes,
      total: recalc.orderTotal,
      updated_at: nowIso,
    })
    .eq("id", order.id)
    .select()
    .single();
  if (uoErr) throw new Error(uoErr.message);

  let updatedChargeId: string | null = order.folio_charge_id ?? null;
  if (updatedChargeId) {
    const pct = Math.round(taxRate * 100);
    const roomTag = order.room_number?.trim() ? ` · Room ${order.room_number.trim()}` : "";
    const { error: chUpdErr } = await client
      .from("booking_charges")
      .update({
        unit_price: recalc.orderTotal,
        amount: recalc.orderTotal,
        taxable_amount: recalc.orderSubtotal,
        tax_amount: recalc.orderTaxes,
        notes: `SAC ${FOOD_SAC_CODE} · Order #${order.order_reference}${roomTag} · Subtotal ₹${Math.round(recalc.orderSubtotal)} + Food GST (${pct}%) ₹${Math.round(recalc.orderTaxes)} (Kitchen adjusted by ${input.actorName || "Kitchen"})`,
      })
      .eq("id", updatedChargeId);
    if (chUpdErr) throw new Error(chUpdErr.message);

    if (order.booking_id) {
      try {
        await client
          .from("booking_activities")
          .insert({
            booking_id: order.booking_id,
            actor_name: input.actorName || "Kitchen",
            actor_role: "kitchen",
            action: "booking_updated",
            notes: `Kitchen adjusted order #${order.order_reference} · Folio charge synced to ₹${Math.round(recalc.orderTotal)}`,
            metadata: { food_order_id: order.id, charge_id: updatedChargeId, new_total: recalc.orderTotal },
          });
      } catch {
        // Non-fatal activity log
      }
    }
  }

  return {
    kot: (updatedKot as FoodOrderKotRow) ?? kot,
    order: (updatedOrder as FoodOrderRow) ?? order,
    updatedChargeId,
  };
}

/**
 * Kitchen-driven 100% Out-of-Stock Rejection / Order Cancellation.
 * If this is the sole active KOT on the order, cancels both KOT & parent order,
 * reverses any linked folio charge, and fires a high-priority alert to Reception.
 */
export async function rejectKotOutOfStockServer(
  input: {
    kotId: string;
    reason: string;
    callerRoles: ReadonlyArray<string>;
    assignedKitchenId?: string | null;
    assignedPropertyId?: string | null;
    actorName?: string | null;
  },
  db?: any,
): Promise<{
  kot: FoodOrderKotRow;
  order: FoodOrderRow;
  rolledBackChargeId: string | null;
  cancelledWholeOrder: boolean;
}> {
  const canOperateKitchen = input.callerRoles.some((r) =>
    ["kitchen", "admin", "owner", "fo_staff", "reception"].includes(r),
  );
  if (!canOperateKitchen) {
    throw new Error("Only Kitchen or Operations staff can reject KOT tickets.");
  }
  const cleanReason = input.reason.trim();
  if (cleanReason.length < 2) {
    throw new Error("Please provide a rejection reason (e.g. Items Out of Stock).");
  }

  const client = db ?? (await import("@/integrations/supabase/client.server")).supabaseAdmin;
  const { data: kotRow, error: kotErr } = await client
    .from("food_order_kots")
    .select("*")
    .eq("id", input.kotId)
    .single();
  if (kotErr || !kotRow) throw new Error("KOT ticket not found.");
  const kot = kotRow as FoodOrderKotRow;

  assertFoodOrderingPropertyAndKitchenAccess({
    callerRoles: input.callerRoles,
    assignedPropertyId: input.assignedPropertyId,
    assignedKitchenId: input.assignedKitchenId,
    targetPropertyId: kot.property_id,
    targetKitchenId: kot.kitchen_id,
    actionLabel: "reject KOT tickets",
  });
  if (kot.status === "delivered" || kot.status === "cancelled") {
    throw new Error(`Cannot reject ticket once it is ${kot.status}.`);
  }

  const [{ data: orderRow, error: oErr }, { data: siblingKots }] = await Promise.all([
    client.from("food_orders").select("*").eq("id", kot.order_id).single(),
    client.from("food_order_kots").select("*").eq("order_id", kot.order_id).neq("id", kot.id),
  ]);
  if (oErr || !orderRow) throw new Error("Parent food order not found.");
  const order = orderRow as FoodOrderRow;

  const activeSiblings = ((siblingKots ?? []) as FoodOrderKotRow[]).filter((k) => k.status !== "cancelled");
  const nowIso = new Date().toISOString();
  const actor = input.actorName?.trim() || "Kitchen";

  if (activeSiblings.length === 0) {
    // Single-KOT (or last active KOT) — cancel whole order + reverse folio charge
    const rolledBackChargeId = order.folio_charge_id ?? null;
    if (rolledBackChargeId) {
      const { error: delErr } = await client.from("booking_charges").delete().eq("id", rolledBackChargeId);
      if (delErr) throw new Error(delErr.message);
    }

    const { data: updKot, error: ukErr } = await client
      .from("food_order_kots")
      .update({ status: "cancelled", updated_at: nowIso })
      .eq("id", kot.id)
      .select()
      .single();
    if (ukErr) throw new Error(ukErr.message);

    const rejectNote = `Rejected by Kitchen (${actor}): ${cleanReason}`;
    const updatedNotes = [order.notes?.trim(), rejectNote].filter(Boolean).join(" · ");
    const { data: updOrder, error: uoErr } = await client
      .from("food_orders")
      .update({
        status: "cancelled",
        folio_charge_id: null,
        folio_posted_at: null,
        notes: updatedNotes,
        updated_at: nowIso,
      })
      .eq("id", order.id)
      .select()
      .single();
    if (uoErr) throw new Error(uoErr.message);

    if (order.booking_id) {
      try {
        await client.from("booking_activities").insert({
          booking_id: order.booking_id,
          actor_name: actor,
          actor_role: "kitchen",
          action: "booking_updated",
          notes: `Food Order ${order.order_reference} rejected by Kitchen: ${cleanReason}.${rolledBackChargeId ? " Folio charge reversed." : ""}`,
          metadata: { food_order_id: order.id, kot_id: kot.id, rolled_back_charge_id: rolledBackChargeId },
        });
      } catch {}
    }

    try {
      await client.from("notifications").insert({
        type: "food_order_cancelled",
        title: `Kitchen Rejected · #${order.order_reference}${order.room_number ? ` (Room ${order.room_number})` : ""}`,
        body: `Food Order ${order.order_reference} rejected by Kitchen: ${cleanReason}.${rolledBackChargeId ? " Folio charge reversed." : ""}`,
        entity_type: "food_order",
        entity_id: order.id,
        entity_reference: order.order_reference,
        priority: "high",
        audience_role: "operations",
        property_id: order.property_id,
        status: "unread",
        metadata: {
          order_id: order.id,
          order_reference: order.order_reference,
          kot_id: kot.id,
          rolled_back_charge_id: rolledBackChargeId,
        },
      });
    } catch {}

    return {
      kot: (updKot as FoodOrderKotRow) ?? { ...kot, status: "cancelled" },
      order: (updOrder as FoodOrderRow) ?? { ...order, status: "cancelled", folio_charge_id: null },
      rolledBackChargeId,
      cancelledWholeOrder: true,
    };
  }

  // Multi-KOT order where other kitchens still have active items: cancel this KOT and recalculate parent total
  const otherGuestSubtotal = activeSiblings.reduce((s, k) => s + (Number(k.guest_subtotal) || 0), 0);
  const foodTaxRate = Number(order.tax_rate) || applyTaxes(100, DEFAULT_FOOD_GST_PERCENT / 100, false).taxRate;
  const orderPricing = applyTaxes(Math.round(otherGuestSubtotal), foodTaxRate, false);

  const { data: updKot, error: ukErr } = await client
    .from("food_order_kots")
    .update({ status: "cancelled", vendor_subtotal: 0, vendor_tax: 0, vendor_total: 0, guest_subtotal: 0, updated_at: nowIso })
    .eq("id", kot.id)
    .select()
    .single();
  if (ukErr) throw new Error(ukErr.message);

  const { data: updOrder, error: uoErr } = await client
    .from("food_orders")
    .update({ subtotal: orderPricing.subtotal, taxes: orderPricing.taxes, total: orderPricing.total, updated_at: nowIso })
    .eq("id", order.id)
    .select()
    .single();
  if (uoErr) throw new Error(uoErr.message);

  if (order.folio_charge_id) {
    await client
      .from("booking_charges")
      .update({
        unit_price: orderPricing.total,
        amount: orderPricing.total,
        taxable_amount: orderPricing.subtotal,
        tax_amount: orderPricing.taxes,
        notes: `SAC ${FOOD_SAC_CODE} · Order #${order.order_reference} (Adjusted after kitchen rejection: ${cleanReason})`,
      })
      .eq("id", order.folio_charge_id);
  }

  try {
    await client.from("notifications").insert({
      type: "food_order_cancelled",
      title: `Partial Kitchen Rejection · #${kot.kot_reference}`,
      body: `KOT ${kot.kot_reference} (Order ${order.order_reference}) rejected by Kitchen: ${cleanReason}. Remaining order total synced to ₹${Math.round(orderPricing.total)}.`,
      entity_type: "food_order",
      entity_id: order.id,
      entity_reference: order.order_reference,
      priority: "high",
      audience_role: "operations",
      property_id: order.property_id,
      status: "unread",
      metadata: { order_id: order.id, kot_id: kot.id },
    });
  } catch {}

  return {
    kot: (updKot as FoodOrderKotRow) ?? { ...kot, status: "cancelled" },
    order: (updOrder as FoodOrderRow) ?? order,
    rolledBackChargeId: null,
    cancelledWholeOrder: false,
  };
}

export const VENDOR_EXPENSE_CATEGORY = "Kitchen Purchases";
export const VENDOR_EXPENSE_ITR_HEAD = "Kitchen & F&B Purchases";

export interface SettleVendorWithExpenseInput {
  propertyId: string;
  kitchenId: string;
  kotIds: string[];
  amountPaid: number;
  paymentMode: "UPI" | "Bank Transfer";
  paymentReference: string;
  staffId?: string | null;
  staffName?: string | null;
  notes?: string | null;
  occurredAt?: string | null;
  createdBy?: string | null;
}

/**
 * Atomically creates a `kitchen_vendor_settlements` row, the linked `finance_expenses` row
 * (category "Kitchen Purchases", payment_mode UPI | Bank Transfer, UTR as reference) and
 * locks the delivered KOTs — all inside one SECURITY DEFINER Postgres function
 * (`settle_vendor_with_expense`). Front-desk / reception callers therefore never hit the
 * `is_admin()` finance_expenses RLS (42501), and any failure rolls the whole operation back.
 *
 * `client` may be the caller's authenticated Supabase client (RLS-aware role check happens in SQL)
 * or `supabaseAdmin`.
 */
export async function settleVendorWithExpenseServer(
  client: { rpc: (fn: string, args: Record<string, unknown>) => any },
  input: SettleVendorWithExpenseInput,
): Promise<{ settlement: VendorSettlementRow; financeExpenseId: string; cashTxId: null }> {
  if (input.paymentMode !== "UPI" && input.paymentMode !== "Bank Transfer") {
    throw new Error("Atomic expense settlement supports UPI and Bank Transfer only. Cash uses the Cashbook.");
  }
  if (!input.paymentReference?.trim()) {
    throw new Error(`Enter the UTR / transaction reference for ${input.paymentMode} payouts.`);
  }
  if (!(Number(input.amountPaid) > 0)) throw new Error("Payout amount must be greater than zero.");
  if (!input.kotIds?.length) throw new Error("No unsettled delivered KOTs selected for payout.");

  const { data, error } = await client.rpc("settle_vendor_with_expense", {
    p_property_id: input.propertyId,
    p_kitchen_id: input.kitchenId,
    p_kot_ids: input.kotIds,
    p_amount_paid: Math.round(Number(input.amountPaid) * 100) / 100,
    p_payment_mode: input.paymentMode,
    p_payment_reference: input.paymentReference.trim(),
    p_staff_id: input.staffId ?? null,
    p_staff_name: input.staffName ?? null,
    p_notes: input.notes ?? null,
    p_occurred_at: input.occurredAt?.trim()
      ? input.occurredAt.length === 10
        ? `${input.occurredAt}T12:00:00+05:30`
        : input.occurredAt
      : new Date().toISOString(),
    p_category_name: VENDOR_EXPENSE_CATEGORY,
    p_itr_head: VENDOR_EXPENSE_ITR_HEAD,
    p_created_by: input.createdBy ?? null,
  });
  if (error) throw new Error(error.message || "Vendor settlement failed.");
  const payload = data as { settlement: VendorSettlementRow; finance_expense_id: string };
  return { settlement: payload.settlement, financeExpenseId: payload.finance_expense_id, cashTxId: null };
}

export interface VendorSafeSettlementRow {
  id: string;
  property_id: string;
  kitchen_id: string;
  period_from: string | null;
  period_to: string | null;
  kot_count: number;
  vendor_payable_amount: number;
  amount_paid: number;
  payment_reference: string | null;
  notes: string | null;
  created_at: string;
}

export interface VendorPayoutLedgerResult {
  settlements: VendorSafeSettlementRow[];
  pendingPayoutKotCount: number;
  pendingPayoutAmount: number;
}

/**
 * Vendor-safe payout ledger query for Kitchen / Third-Party Partner logins.
 * Strictly projects only settlement & vendor_total columns (NEVER gross_guest_sales,
 * hotel_margin_earned, or guest selling prices).
 */
export async function getVendorPayoutLedgerServer(
  input: {
    propertyId?: string | null;
    kitchenId?: string | null;
    callerRoles: string[];
    assignedKitchenId?: string | null;
    assignedPropertyId?: string | null;
  },
  db?: any,
): Promise<VendorPayoutLedgerResult> {
  const isAdminOrOwner = isAdminOrOwnerRole(input.callerRoles);
  const isFrontdesk = canAccessFrontdeskData(input.callerRoles);
  const isKitchenRole = input.callerRoles.includes("kitchen");
  if (!isFrontdesk && !isKitchenRole) {
    throw new Error("Forbidden: Only Kitchen or Operations staff can view kitchen payouts.");
  }

  if (!isAdminOrOwner) {
    if (isFrontdesk && !input.assignedPropertyId) {
      throw new Error("Forbidden: Staff account has no assigned property.");
    }
    if (!isFrontdesk && isKitchenRole && !input.assignedKitchenId) {
      throw new Error("Forbidden: Kitchen account has no assigned kitchen.");
    }
    if (
      input.propertyId &&
      input.propertyId !== "all" &&
      input.assignedPropertyId &&
      input.propertyId !== input.assignedPropertyId
    ) {
      throw new Error("Forbidden: Cross-property access denied.");
    }
  }

  const effectiveKitchenId =
    isKitchenRole && !isFrontdesk
      ? input.assignedKitchenId!
      : input.kitchenId || null;
  const effectivePropertyId = !isAdminOrOwner
    ? input.assignedPropertyId ?? (input.propertyId && input.propertyId !== "all" ? input.propertyId : null)
    : input.propertyId && input.propertyId !== "all"
      ? input.propertyId
      : null;

  const client = db ?? (await import("@/integrations/supabase/client.server")).supabaseAdmin;

  let setQ = client
    .from("kitchen_vendor_settlements")
    .select(
      "id,property_id,kitchen_id,period_from,period_to,kot_count,vendor_payable_amount,amount_paid,payment_reference,notes,created_at",
    )
    .order("created_at", { ascending: false })
    .limit(200);
  if (effectivePropertyId) setQ = setQ.eq("property_id", effectivePropertyId);
  if (effectiveKitchenId) setQ = setQ.eq("kitchen_id", effectiveKitchenId);

  let pendQ = client
    .from("food_order_kots")
    .select("id,vendor_total")
    .eq("status", "delivered")
    .is("settlement_id", null);
  if (effectivePropertyId) pendQ = pendQ.eq("property_id", effectivePropertyId);
  if (effectiveKitchenId) pendQ = pendQ.eq("kitchen_id", effectiveKitchenId);

  const [{ data: settlementsData, error: setErr }, { data: pendingData, error: pendErr }] = await Promise.all([
    setQ,
    pendQ,
  ]);
  if (setErr) throw new Error(setErr.message);
  if (pendErr) throw new Error(pendErr.message);

  const settlements = ((settlementsData ?? []) as any[]).map((s) => ({
    id: String(s.id),
    property_id: String(s.property_id),
    kitchen_id: String(s.kitchen_id),
    period_from: s.period_from ?? null,
    period_to: s.period_to ?? null,
    kot_count: Number(s.kot_count ?? 0),
    vendor_payable_amount: Number(s.vendor_payable_amount ?? 0),
    amount_paid: Number(s.amount_paid ?? 0),
    payment_reference: s.payment_reference ?? null,
    notes: s.notes ?? null,
    created_at: String(s.created_at),
  }));

  const pendingRows = (pendingData ?? []) as Array<{ id: string; vendor_total?: number | null }>;
  const pendingPayoutAmount =
    Math.round(pendingRows.reduce((s, r) => s + (Number(r.vendor_total) || 0), 0) * 100) / 100;

  return {
    settlements,
    pendingPayoutKotCount: pendingRows.length,
    pendingPayoutAmount,
  };
}

export interface PublicFoodOrderStatusResult {
  id: string;
  order_reference: string;
  created_at: string;
  status: string;
  kot_statuses: string[];
  timestamps: {
    placed_at: string;
    sent_to_kitchen_at: string | null;
    preparing_started_at: string | null;
    ready_at: string | null;
    delivered_at: string | null;
  };
  items: Array<{
    item_name: string;
    quantity: number;
    guest_line_total: number;
    notes: string | null;
  }>;
  subtotal: number;
  taxes: number;
  total: number;
  room_number: string | null;
  folio_charge_id: string | null;
  cancelled: boolean;
  guestWhatsappUrl: string | null;
}

export const publicFoodOrderStatusSchema = z
  .object({
    property_id: z.string().trim().min(1).default(DEFAULT_PROPERTY_ID),
    query: z.string().trim().min(1).max(80).optional(),
    order_reference: z.string().trim().min(1).max(64).optional(),
    order_id: z.string().uuid().optional(),
    phone: z.string().trim().optional(),
  })
  .refine(
    (d) =>
      Boolean(
        d.order_id ||
          d.query?.trim() ||
          d.order_reference?.trim() ||
          d.phone?.replace(/\D/g, ""),
      ),
    { message: "Enter an Order ID, mobile number, room number, or booking reference." },
  );

/**
 * Narrow, property-scoped public order status lookup for `/order-food`.
 * Supports unified `query` search across Order ID, 10-digit mobile number,
 * room number, or booking reference (returning the latest matching order),
 * as well as legacy `(order_id + order_reference)` and `(order_reference + phone)`.
 * Never exposes vendor costs, margins, or kitchen phone numbers.
 */
export async function fetchPublicFoodOrderStatusServer(
  input: z.infer<typeof publicFoodOrderStatusSchema>,
  db?: any,
): Promise<PublicFoodOrderStatusResult> {
  const propertyId = input.property_id || DEFAULT_PROPERTY_ID;
  const rawQuery = (input.query ?? "").trim();
  const cleanRef = (rawQuery || input.order_reference || "").trim().replace(/^#/, "").toUpperCase();
  const phoneDigits = String(rawQuery || input.phone || "").replace(/\D/g, "").slice(-10);
  const roomCandidate = (rawQuery || "").replace(/^(?:room|rm)\s*#?\s*/i, "").trim();

  const client = db ?? (await import("@/integrations/supabase/client.server")).supabaseAdmin;

  const ORDER_SELECT =
    "id,order_reference,property_id,booking_id,status,created_at,subtotal,taxes,total,tax_rate,room_number,guest_name,phone,notes,folio_charge_id";

  let ord: any = null;

  if (input.order_id || (!rawQuery && input.order_reference)) {
    const refToFind = (input.order_reference ?? "").trim().replace(/^#/, "").toUpperCase();
    let q = client
      .from("food_orders")
      .select(ORDER_SELECT)
      .eq("property_id", propertyId)
      .ilike("order_reference", refToFind)
      .limit(1);

    if (input.order_id) {
      q = q.eq("id", input.order_id);
    }

    const { data, error: ordErr } = await q.maybeSingle();
    if (ordErr) throw new Error(ordErr.message);
    ord = data;

    if (ord && !input.order_id && input.phone) {
      const legacyPhone = String(input.phone).replace(/\D/g, "").slice(-10);
      const orderPhoneDigits = String(ord.phone ?? "").replace(/\D/g, "").slice(-10);
      if (legacyPhone.length >= 10 && orderPhoneDigits !== legacyPhone) {
        throw new Error("Order number and mobile number did not match.");
      }
    }
  } else {
    if (rawQuery.length < 2) {
      throw new Error("Order not found for this hotel.");
    }
    // Unified search: pull recent property-scoped orders and require exact match on
    // Order ID, normalized 10-digit phone, room #, or booking ref (no partial wildcard leaks).
    let listQ = client
      .from("food_orders")
      .select(ORDER_SELECT)
      .eq("property_id", propertyId);
    if (typeof listQ.order === "function") {
      listQ = listQ.order("created_at", { ascending: false });
    }
    if (typeof listQ.limit === "function") {
      listQ = listQ.limit(150);
    }

    const { data: recentOrders, error: listErr } = await listQ;
    if (listErr) throw new Error(listErr.message);

    const rows = ((recentOrders ?? []) as any[]).sort(
      (a, b) => new Date(b.created_at ?? 0).getTime() - new Date(a.created_at ?? 0).getTime(),
    );

    const matchesRow = (r: any) => {
      const rowRef = String(r.order_reference ?? "").trim().toUpperCase();
      const rowPhone = String(r.phone ?? "").replace(/\D/g, "").slice(-10);
      const rowRoom = String(r.room_number ?? "").trim().toUpperCase();
      if (cleanRef && rowRef === cleanRef) return true;
      if (phoneDigits.length === 10 && rowPhone === phoneDigits) return true;
      if (roomCandidate && rowRoom && rowRoom === roomCandidate.toUpperCase()) return true;
      return false;
    };

    const matched = rows.filter(matchesRow);
    ord = matched.find((r) => r.status !== "cancelled") ?? matched[0] ?? null;

    // Also allow exact lookup by Booking Reference (e.g. HEXB-1234 / TSIB-1234)
    if (!ord && cleanRef.length >= 4) {
      let bkQ = client
        .from("bookings")
        .select("id")
        .eq("property_id", propertyId)
        .ilike("booking_reference", cleanRef);
      if (typeof bkQ.limit === "function") bkQ = bkQ.limit(5);
      const { data: bkRows } = await bkQ;
      const bkIds = new Set(((bkRows ?? []) as any[]).map((b) => b.id).filter(Boolean));
      if (bkIds.size > 0) {
        const bkMatched = rows.filter((r) => r.booking_id && bkIds.has(r.booking_id));
        ord = bkMatched.find((r) => r.status !== "cancelled") ?? bkMatched[0] ?? null;
      }
    }
  }

  if (!ord) {
    throw new Error("Order not found for this hotel.");
  }

  const matchedOrderPhone = String(ord.phone ?? "").replace(/\D/g, "").slice(-10);
  const verifiedCaller =
    Boolean(input.order_id) ||
    (phoneDigits.length === 10 && matchedOrderPhone.length === 10 && matchedOrderPhone === phoneDigits);

  const isSecondary = propertyId !== DEFAULT_PROPERTY_ID;
  const brandKey = scopedSettingKey("branding", propertyId);

  const [{ data: kotRows }, { data: itemRows }, { data: propRow }, { data: brandSetting }] =
    await Promise.all([
      client
        .from("food_order_kots")
        .select("status,sent_to_kitchen_at,preparing_started_at,ready_at,delivered_at")
        .eq("food_order_id", ord.id),
      client
        .from("food_order_items")
        .select("item_name,quantity,guest_line_total,notes")
        .eq("food_order_id", ord.id),
      client.from("properties").select("*").eq("id", propertyId).maybeSingle(),
      client
        .from("app_settings")
        .select("value")
        .eq("key", isSecondary ? brandKey : "branding")
        .maybeSingle(),
    ]);

  const kots = (kotRows ?? []) as Array<{
    status?: string | null;
    sent_to_kitchen_at?: string | null;
    preparing_started_at?: string | null;
    ready_at?: string | null;
    delivered_at?: string | null;
  }>;
  const items = (itemRows ?? []) as Array<{
    item_name: string;
    quantity: number;
    guest_line_total: number;
    notes?: string | null;
  }>;

  const brandRaw = (brandSetting as any)?.value ?? {};
  const resolvedBranding = mergePropertyBranding(
    resolvePropertyBranding(propertyId, brandRaw),
    (propRow ?? null) as PropertyBrandingRecord | null,
    propertyId,
    brandRaw,
  );
  const receptionWa = phoneToWaDigits(
    resolvedBranding.whatsapp_phone ||
      resolvedBranding.phone ||
      (isSecondary ? "" : DEFAULT_RECEPTION_PHONE),
  );
  const waText = buildGuestFoodWhatsAppMessage({
    hotelName: resolvedBranding.name || getPropertyDisplayName(propertyId),
    orderReference: ord.order_reference,
    roomNumber: ord.room_number,
    guestName: ord.guest_name,
    phone: ord.phone,
    items: items.map((it) => ({
      quantity: Number(it.quantity) || 1,
      item_name: it.item_name,
      guest_line_total: Number(it.guest_line_total) || 0,
      notes: it.notes ?? null,
    })),
    subtotal: Number(ord.subtotal) || 0,
    taxRate: Number(ord.tax_rate) || 0.05,
    taxes: Number(ord.taxes) || 0,
    total: Number(ord.total) || 0,
    notes: ord.notes,
  });

  const firstTs = (vals: Array<string | null | undefined>) =>
    vals.filter((v): v is string => Boolean(v)).sort()[0] ?? null;

  return {
    id: String(ord.id),
    order_reference: String(ord.order_reference),
    created_at: String(ord.created_at),
    status: String(ord.status),
    kot_statuses: kots.map((k) => String(k.status ?? "new")),
    timestamps: {
      placed_at: String(ord.created_at),
      sent_to_kitchen_at: firstTs(kots.map((k) => k.sent_to_kitchen_at)),
      preparing_started_at: firstTs(kots.map((k) => k.preparing_started_at)),
      ready_at: firstTs(kots.map((k) => k.ready_at)),
      delivered_at: firstTs(kots.map((k) => k.delivered_at)),
    },
    items: items.map((it) => ({
      item_name: String(it.item_name),
      quantity: Number(it.quantity) || 1,
      guest_line_total: Number(it.guest_line_total) || 0,
      notes: it.notes ?? null,
    })),
    subtotal: Number(ord.subtotal) || 0,
    taxes: Number(ord.taxes) || 0,
    total: Number(ord.total) || 0,
    room_number: ord.room_number ?? null,
    folio_charge_id: ord.folio_charge_id ?? null,
    cancelled: String(ord.status) === "cancelled",
    guestWhatsappUrl:
      verifiedCaller && receptionWa
        ? `https://wa.me/${receptionWa}?text=${encodeURIComponent(waText)}`
        : null,
  };
}

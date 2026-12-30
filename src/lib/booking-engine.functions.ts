/**
 * Booking Engine (book.hotelexcella.in) — public server functions.
 *
 * All functions here are unauthenticated and rely on Zod input validation +
 * supabaseAdmin for controlled writes. Reads use admin so we can compose
 * availability across rooms/rates/overrides without RLS friction.
 *
 * Phase 1 MVP: single-room, room-type level inventory, Razorpay + Pay-at-Hotel.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { normalizeOrThrow } from "@/lib/phone";
import { isWeekendISO, loadBookingEngineAvailability, nightsBetween, resolveTaxDecimal } from "@/lib/booking-engine-availability-core";
import { applyTaxes, computePricing } from "@/lib/pricing";
import { buildRoomTypeAvailability, normalizeRoomTypeKey } from "@/lib/room-type-availability-core";
import { buildEngineRoomLines } from "@/lib/whatsapp-booking-timing";
import { planWhatsAppRooms, roomSelectionsSchema } from "@/lib/whatsapp-booking-selection";
import { resolveBranding, resolvePropertyBranding } from "@/lib/branding";
import { mergePropertyBranding, type PropertyBrandingRecord } from "@/lib/invoice-data";
import {
  inheritBookingAttribution,
  mergeAttribution,
  resolveAttributionWindowDays,
  type AttributionPayload,
} from "@/lib/attribution";
import { publicAttributionSchema } from "@/lib/leads.functions";
import {
  DEFAULT_PROPERTY_ID,
  DEFAULT_RECEPTION_PHONE,
  getPropertyDisplayName,
  normalizePropertyId,
  scopedSettingKey,
} from "@/lib/property-domain";
import { getPublicPromoCodes, PROMO_CODES_SETTING_KEY, sanitizePromoRules, validatePromoCode } from "@/lib/promo-codes";

const DRAFT_TTL_MIN = 15;
const SOURCE = "BookingEngine";

function genReference(bookingPrefix?: string | null, propertyId?: string | null): string {
  // BE-YYMMDD-XXXX for default Excella; <booking_prefix>YYMMDD-XXXX (e.g. TSIB-YYMMDD-XXXX) for secondary properties
  const d = new Date();
  const yy = String(d.getFullYear()).slice(2);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const rnd = Math.random().toString(36).slice(2, 6).toUpperCase();
  const cleanPrefix = (bookingPrefix ?? "").trim();
  if (propertyId && propertyId !== DEFAULT_PROPERTY_ID && cleanPrefix) {
    return `${cleanPrefix}${yy}${mm}${dd}-${rnd}`;
  }
  return `BE-${yy}${mm}${dd}-${rnd}`;
}

async function loadPropertyRow(supabaseAdmin: any, propertyId: string): Promise<PropertyBrandingRecord | null> {
  const { data } = await supabaseAdmin
    .from("properties" as any)
    .select("*")
    .eq("id", propertyId)
    .maybeSingle();
  return (data ?? null) as PropertyBrandingRecord | null;
}

function randomToken(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return Array.from(b).map((x) => x.toString(16).padStart(2, "0")).join("");
}

// ----------------------------------------------------------------------------
// getEngineConfig — branding + payment toggles + tax + room types catalog
// ----------------------------------------------------------------------------
export const getEngineConfig = createServerFn({ method: "GET" })
  .inputValidator((input: { property_id?: string } | undefined) =>
    z.object({
      property_id: z.string().optional().default(DEFAULT_PROPERTY_ID),
    }).parse(input ?? {}),
  )
  .handler(async ({ data }) => {
    const propertyId = data.property_id || DEFAULT_PROPERTY_ID;
    const isSecondary = propertyId !== DEFAULT_PROPERTY_ID;
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const settingKeys = isSecondary
      ? [
          scopedSettingKey("branding", propertyId),
          scopedSettingKey("ops", propertyId),
          scopedSettingKey("payment_settings", propertyId),
        ]
      : ["hotel", "branding", "ops", "payment_settings", "tax"];

    const [{ data: settingRows }, propertyRow, { data: rooms }, { data: rates }] = await Promise.all([
      supabaseAdmin.from("app_settings").select("key,value").in("key", settingKeys),
      loadPropertyRow(supabaseAdmin, propertyId),
      supabaseAdmin.from("rooms").select("id,room_type,active").eq("active", true).eq("property_id", propertyId),
      supabaseAdmin.from("room_rates").select("room_type,default_rate,weekday_rate,weekend_rate").eq("property_id", propertyId),
    ]);

    const settings: Record<string, any> = {};
    for (const r of (settingRows ?? []) as any[]) settings[r.key] = r.value ?? {};

    const hotel = isSecondary ? {} : (settings.hotel ?? {});
    const branding = settings[scopedSettingKey("branding", propertyId)] ?? {};
    const ops = settings[scopedSettingKey("ops", propertyId)] ?? {};
    const payment = settings[scopedSettingKey("payment_settings", propertyId)] ?? {};

    const baseBranding = isSecondary
      ? resolvePropertyBranding(propertyId, branding)
      : resolveBranding(branding, hotel);
    const mergedBranding = mergePropertyBranding(baseBranding, propertyRow, propertyId, isSecondary ? branding : undefined);

    const byType: Record<string, { type: string; count: number }> = {};
    for (const r of (rooms ?? []) as any[]) {
      if (!byType[r.room_type]) byType[r.room_type] = { type: r.room_type, count: 0 };
      byType[r.room_type].count++;
    }
    const ratesByType: Record<string, any> = {};
    for (const r of (rates ?? []) as any[]) ratesByType[r.room_type] = r;

    const roomTypes = Object.values(byType).map((t) => ({
      type: t.type,
      total_rooms: t.count,
      default_rate: Number(ratesByType[t.type]?.default_rate ?? 0),
      weekday_rate: Number(ratesByType[t.type]?.weekday_rate ?? ratesByType[t.type]?.default_rate ?? 0),
      weekend_rate: Number(ratesByType[t.type]?.weekend_rate ?? ratesByType[t.type]?.default_rate ?? 0),
    }));

    const hotelName = (propertyRow?.name || mergedBranding.name || getPropertyDisplayName(propertyId)).trim();
    const fallbackPhone = isSecondary ? "" : DEFAULT_RECEPTION_PHONE;
    const hotelPhone = (propertyRow?.phone || mergedBranding.phone || fallbackPhone).trim();
    const hotelWhatsapp = (mergedBranding.whatsapp_phone || hotelPhone).trim();

    return {
      property_id: propertyId,
      hotel: {
        name: hotelName,
        logo_url: mergedBranding.logo_url || "",
        address: (propertyRow?.address || mergedBranding.address || "").trim(),
        phone: hotelPhone,
        whatsapp_phone: hotelWhatsapp,
        email: (propertyRow?.email || mergedBranding.email || "").trim(),
        gstin: (propertyRow?.gstin || mergedBranding.gstin || "").trim(),
      },
      branding: {
        welcome_message: mergedBranding.welcome_message || `Welcome to ${hotelName}`,
        hero_image_url: isSecondary ? "" : (branding.hero_image_url ?? ""),
      },
      ops: {
        check_in_time: ops.check_in_time ?? "13:00",
        check_out_time: ops.check_out_time ?? "11:00",
      },
      payment: {
        allow_full_payment: payment.allow_full_payment !== false,
        allow_part_payment: payment.allow_part_payment !== false,
        allow_pay_at_hotel: payment.allow_pay_at_hotel !== false,
        default_part_percent: Number(payment.default_part_percent ?? 25),
      },
      tax_rate: resolveTaxDecimal(settings, propertyId),
      room_types: roomTypes,
    };
  });

// ----------------------------------------------------------------------------
// getAvailability — for a date range, returns per-type availability + pricing
// ----------------------------------------------------------------------------
export const getAvailability = createServerFn({ method: "POST" })
  .inputValidator((input) =>
    z.object({
      check_in: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      check_out: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      guests: z.number().int().min(1).max(10).default(2),
      property_id: z.string().optional().default(DEFAULT_PROPERTY_ID),
    }).parse(input),
  )
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    return loadBookingEngineAvailability(data, supabaseAdmin);
  });

// Mixed-category WhatsApp drafts use the same availability, allocation and pricing engines.
export const createWhatsAppDraft = createServerFn({ method: "POST" })
  .inputValidator((input) => z.object({
    selections: roomSelectionsSchema,
    check_in: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), check_out: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    adults: z.number().int().min(1).max(60), children: z.number().int().min(0).max(40),
    guest_name: z.string().trim().min(2).max(120), phone: z.string().trim().min(8).max(20),
    early: z.enum(["10-1", "10-13", "8-10", "6-8", "before-6"]).nullable(),
    late: z.enum(["upto-2pm", "2-4pm", "after-4pm"]).nullable(),
    property_id: z.string().optional().default(DEFAULT_PROPERTY_ID),
    promo_code: z.string().trim().max(32).optional().nullable(),
  }).parse(input))
  .handler(async ({ data }) => {
    const propertyId = normalizePropertyId(data.property_id || DEFAULT_PROPERTY_ID);
    const normalizedEarly = data.early === "10-1" ? "10-13" : data.early;
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    if (data.check_in < today || data.check_out <= data.check_in || nightsBetween(data.check_in, data.check_out) > 365) throw new Error("Please choose valid stay dates.");
    const availability = await getAvailability({ data: { check_in: data.check_in, check_out: data.check_out, guests: 2, property_id: propertyId } });
    const plan = planWhatsAppRooms({ ...data, early: normalizedEarly, categories: availability.results });
    const phone = normalizeOrThrow(data.phone);
    const userId = await getSystemUserId();
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    let discountAmount = 0;
    let appliedPromoCode: string | null = null;
    let finalSubtotal = plan.pricing.subtotal;
    let finalTaxes = plan.pricing.taxes;
    if (data.promo_code && data.promo_code.trim()) {
      const { data: promoRow } = await supabaseAdmin
        .from("app_settings" as any)
        .select("value")
        .eq("key", scopedSettingKey(PROMO_CODES_SETTING_KEY, propertyId))
        .maybeSingle();
      const promoCheck = validatePromoCode({
        code: data.promo_code,
        rules: sanitizePromoRules((promoRow as any)?.value),
        grossTotal: plan.pricing.total,
      });
      if (!promoCheck.valid) {
        throw new Error(promoCheck.reason);
      }
      discountAmount = promoCheck.discountAmount;
      appliedPromoCode = promoCheck.code;
      const netPricing = computePricing(plan.items as any, discountAmount, plan.pricing.taxRate, {
        totalOverride: promoCheck.netTotal,
        taxesIncluded: true,
      });
      finalSubtotal = netPricing.subtotal;
      finalTaxes = netPricing.taxes;
    }
    const finalTotal = Math.max(0, plan.pricing.total - discountAmount);

    const { data: customer, error: customerError } = await supabaseAdmin.from("customers").select("id").eq("phone", phone).limit(1).maybeSingle();
    if (customerError) throw customerError;
    let customerId = customer?.id;
    if (!customerId) {
      const { data: created, error } = await supabaseAdmin.from("customers").insert({ user_id: userId, guest_name: data.guest_name, phone, lead_source: "Direct" }).select("id").single();
      if (error) throw error;
      customerId = created.id;
    }
    const reference = genReference(availability.property?.booking_prefix, propertyId);
    const expires = new Date(Date.now() + DRAFT_TTL_MIN * 60000).toISOString();
    const promoNote = appliedPromoCode ? ` [Promo: ${appliedPromoCode} (-₹${discountAmount})]` : "";
    const booking = {
      user_id: userId, customer_id: customerId, property_id: propertyId, booking_reference: reference, guest_name: data.guest_name, phone,
      check_in: data.check_in, check_out: data.check_out, adults: data.adults, children: data.children, guests: data.adults + data.children,
      room_details: plan.summary, subtotal: finalSubtotal, taxes: finalTaxes, tax_rate: plan.pricing.taxRate,
      discount: discountAmount, amount: finalTotal,
      status: "Draft", source_channel: SOURCE, lead_source: "WhatsApp", draft_expires_at: expires,
      special_requests: "Via WhatsApp booking form", notes: `Created from WhatsApp booking form${promoNote}`,
    };
    // One transaction locks inventory, validates every night and writes all room rows.
    const { data: bookingId, error } = await supabaseAdmin.rpc("create_whatsapp_room_draft" as any, { p_booking: booking, p_items: plan.items } as any);
    if (error) throw new Error(error.message);
    const { error: grossError } = await supabaseAdmin
      .from("bookings")
      .update({ total_override: finalTotal, taxes_included: true, property_id: propertyId } as any)
      .eq("id", String(bookingId));
    if (grossError) throw new Error(grossError.message);
    if (propertyId !== DEFAULT_PROPERTY_ID) {
      await supabaseAdmin
        .from("booking_items" as any)
        .update({ property_id: propertyId } as any)
        .eq("booking_id", String(bookingId));
    }
    const linkedLeadId = await linkMatchingEnquiryToDraft(supabaseAdmin, {
      bookingId: String(bookingId),
      propertyId,
      phone,
    });
    await logOnlineDraftAudit(supabaseAdmin, {
      bookingId: String(bookingId),
      bookingReference: reference,
      propertyId,
      guestName: data.guest_name,
      guestPhone: phone,
      amount: finalTotal,
      sourceChannel: SOURCE,
      isWhatsApp: true,
      reused: false,
      leadId: linkedLeadId,
    });
    return { booking_id: String(bookingId), reference, total: finalTotal, discount: discountAmount, promo_code: appliedPromoCode, property_id: propertyId };
  });

export const validateBookingPromoCodeFn = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) =>
    z
      .object({
        property_id: z.string().trim().min(1),
        code: z.string().trim().max(32),
        gross_total: z.number().min(0),
      })
      .parse(input),
  )
  .handler(async ({ data }) => {
    const propertyId = normalizePropertyId(data.property_id);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: promoRow, error } = await supabaseAdmin
      .from("app_settings" as any)
      .select("value")
      .eq("key", scopedSettingKey(PROMO_CODES_SETTING_KEY, propertyId))
      .maybeSingle();
    if (error) throw new Error(error.message);
    return validatePromoCode({
      code: data.code,
      rules: sanitizePromoRules((promoRow as any)?.value),
      grossTotal: data.gross_total,
    });
  });

export const getPublicBookingPromoCodesFn = createServerFn({ method: "POST" })
  .inputValidator((input: unknown) =>
    z.object({ property_id: z.string().trim().min(1) }).parse(input),
  )
  .handler(async ({ data }) => {
    const propertyId = normalizePropertyId(data.property_id);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: promoRow, error } = await supabaseAdmin
      .from("app_settings" as any)
      .select("value")
      .eq("key", scopedSettingKey(PROMO_CODES_SETTING_KEY, propertyId))
      .maybeSingle();
    if (error) throw new Error(error.message);
    return getPublicPromoCodes(sanitizePromoRules((promoRow as any)?.value));
  });

// ----------------------------------------------------------------------------
// Helper: pick a system user_id (the first admin)
// ----------------------------------------------------------------------------
async function getSystemUserId(): Promise<string> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data } = await supabaseAdmin
    .from("user_roles").select("user_id").eq("role", "admin").limit(1).maybeSingle();
  if (!data?.user_id) throw new Error("No admin user available for booking engine attribution");
  return data.user_id;
}

export function assertBookingEngineStayDates(
  checkIn: string,
  checkOut: string,
  todayIso = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10),
): number {
  if (checkOut <= checkIn) throw new Error("Check-out must be after check-in.");
  if (checkIn < todayIso) throw new Error("Check-in date cannot be in the past.");
  const nights = nightsBetween(checkIn, checkOut);
  if (nights > 365) throw new Error("Stay length cannot exceed 365 nights.");
  return nights;
}

// ----------------------------------------------------------------------------
// createDraftBooking — holds inventory for 15 minutes
// ----------------------------------------------------------------------------
export const createDraftBooking = createServerFn({ method: "POST" })
  .inputValidator((input) =>
    z.object({
      room_type: z.string().min(1).max(80),
      check_in: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      check_out: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      guests: z.number().int().min(1).max(10),
      guest_name: z.string().trim().min(2).max(120),
      phone: z.string().trim().regex(/^\+?[1-9]\d{7,15}$/, "Please enter a valid phone number in international format"),
      email: z.string().trim().email().max(255).optional().or(z.literal("")),
      special_requests: z.string().trim().max(2000).optional().or(z.literal("")),
      rooms: z.number().int().min(1).max(20).optional(),
      early_check_in_slot: z.enum(["10-13", "8-10", "6-8", "before-6"]).nullable().optional(),
      late_check_out_slot: z.enum(["upto-2pm", "2-4pm", "after-4pm"]).nullable().optional(),
      property_id: z.string().optional().default(DEFAULT_PROPERTY_ID),
      attribution: publicAttributionSchema,
    }).parse(input),
  )
  .handler(async ({ data }) => {
    const propertyId = data.property_id || DEFAULT_PROPERTY_ID;
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    // WhatsApp requests persist per-room lines through the canonical allocation and pricing engines.
    const holdRooms = async (bookingId: string, subtotal: number, nights: number) => {
      if (data.rooms === undefined && data.early_check_in_slot === undefined && data.late_check_out_slot === undefined) return;
      const { error: deleteError } = await supabaseAdmin.from("booking_items" as any).delete().eq("booking_id", bookingId);
      if (deleteError) throw deleteError;
      const rows = buildEngineRoomLines({
        ...data, rooms: data.rooms ?? 1, rate: subtotal / nights,
        early: data.early_check_in_slot, late: data.late_check_out_slot,
      }).map((item) => ({ ...item, booking_id: bookingId }));
      const { error } = await supabaseAdmin.from("booking_items" as any).insert(rows as any);
      if (error) throw error;
    };

    // Canonicalize phone so Lead.phone == Customer.phone == Booking.phone everywhere.
    const phone = normalizeOrThrow(data.phone);

    // Re-check availability for the chosen type
    const nights = assertBookingEngineStayDates(data.check_in, data.check_out);

    // Resolve type against both forms: "Oak" vs "Oak Room"
    const typeIn = data.room_type;
    const typeStripped = typeIn.replace(/\s+Room$/i, "");
    const typeCandidates = Array.from(new Set([typeIn, typeStripped, `${typeStripped} Room`]));

    // ---------------------------------------------------------------------
    // Draft reuse — if this guest already has a Draft (live OR expired) for
    // the same stay shape, revive it instead of creating a duplicate.
    // Match key: phone + check_in + check_out + room_type. This avoids the
    // "your 15-minute hold has expired" dead end when a guest reopens the
    // engine after stepping away.
    // ---------------------------------------------------------------------
    const { data: existingDraft } = await supabaseAdmin
      .from("bookings")
      .select("id, booking_reference, draft_expires_at, status, attribution")
      .eq("status", "Draft")
      .eq("source_channel", SOURCE)
      .eq("property_id", propertyId)
      .eq("phone", phone)
      .eq("check_in", data.check_in)
      .eq("check_out", data.check_out)
      .in("room_details", typeCandidates)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    const draftTaxKeys = propertyId === DEFAULT_PROPERTY_ID
      ? [scopedSettingKey("ops", propertyId), "tax"]
      : [scopedSettingKey("ops", propertyId)];
    const [{ data: rooms }, { data: ratesAll }, { data: overrides }, { data: bookingRows }, { data: itemRows }, { data: maintRows }, { data: settingRows }, propertyRow] =
      await Promise.all([
        supabaseAdmin.from("rooms").select("id,room_type").eq("active", true).eq("property_id", propertyId).in("room_type", typeCandidates),
        supabaseAdmin.from("room_rates").select("*").eq("property_id", propertyId).in("room_type", typeCandidates),
        supabaseAdmin.from("rate_overrides").select("room_type,date,rate").eq("property_id", propertyId).in("room_type", typeCandidates).gte("date", data.check_in).lt("date", data.check_out),
        supabaseAdmin
          .from("bookings")
          .select("id,room_id,room_details,check_in,check_out,status,draft_expires_at")
          .eq("property_id", propertyId)
          .lt("check_in", data.check_out)
          .gte("check_out", data.check_in),
        supabaseAdmin
          .from("booking_items" as any)
          .select("booking_id, room_type, rooms, check_in, check_out, item_status, bookings!inner(id, status, draft_expires_at, property_id)")
          .eq("property_id", propertyId)
          .eq("bookings.property_id", propertyId)
          .lt("check_in", data.check_out)
          .gte("check_out", data.check_in),
        supabaseAdmin
          .from("room_maintenance")
          .select("room_id,active,start_date,end_date,rooms!inner(room_type, property_id)")
          .eq("active", true)
          .eq("rooms.property_id", propertyId)
          .lt("start_date", data.check_out)
          .gt("end_date", data.check_in),
        supabaseAdmin.from("app_settings").select("key,value").in("key", draftTaxKeys),
        loadPropertyRow(supabaseAdmin, propertyId),
      ]);

    const rates = (ratesAll ?? [])[0] ?? null;
    const roomsRoomType = (rooms ?? [])[0]?.room_type ?? typeStripped;

    const draftTaxMap: Record<string, any> = {};
    for (const row of (settingRows ?? []) as any[]) draftTaxMap[row.key] = row.value ?? {};
    const tax_rate = resolveTaxDecimal(draftTaxMap, propertyId);
    const totalOfType = (rooms ?? []).length;
    if (totalOfType === 0) throw new Error("That room type is no longer available.");

    const reuseId = (existingDraft as any)?.id ?? null;
    const availability = buildRoomTypeAvailability({
      check_in: data.check_in,
      check_out: data.check_out,
      rooms: (rooms ?? []) as any[],
      bookingItems: (itemRows ?? []) as any[],
      legacyBookings: (bookingRows ?? []) as any[],
      maintenanceBlocks: (maintRows ?? []) as any[],
      exclude_booking_id: reuseId,
      includeDraftHolds: true,
    });
    const available = Object.values(availability.byType).find((row) => normalizeRoomTypeKey(row.room_type) === normalizeRoomTypeKey(roomsRoomType))?.available ?? 0;
    if (available < (data.rooms ?? 1)) throw new Error("Sorry, the last room of this type was just booked. Please try different dates or another room.");


    // Price the stay
    const r = (rates ?? {}) as any;
    let subtotal = 0;
    for (let i = 0; i < nights; i++) {
      const d = new Date(data.check_in + "T00:00:00");
      d.setDate(d.getDate() + i);
      const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      const ovr = (overrides ?? []).find((o: any) => o.date === iso);
      let rate: number;
      if (ovr) rate = Number((ovr as any).rate);
      else if (isWeekendISO(iso)) rate = Number(r.weekend_rate ?? r.default_rate ?? 0);
      else rate = Number(r.weekday_rate ?? r.default_rate ?? 0);
      subtotal += rate;
    }
    // Shared pricing engine — no inline tax arithmetic (single source of truth).
    const roomSubtotal = subtotal;
    if (data.rooms !== undefined || data.early_check_in_slot !== undefined || data.late_check_out_slot !== undefined) {
      subtotal = buildEngineRoomLines({ ...data, rooms: data.rooms ?? 1, rate: roomSubtotal / nights, early: data.early_check_in_slot, late: data.late_check_out_slot })
        .reduce((sum, item) => sum + item.subtotal, 0);
    }
    const { taxes, total } = applyTaxes(subtotal, tax_rate);

    if (total <= 0) throw new Error("Pricing unavailable for the selected dates. Please contact the hotel.");

    const systemUserId = await getSystemUserId();

    // Find or create customer (by normalized phone). Lead capture (Step A) may
    // have already created a customer via the leads_link_or_create_customer
    // trigger using the normalized phone, so we MUST query in the same shape.
    let customerId: string | null = null;
    const { data: existingCust } = await supabaseAdmin
      .from("customers").select("id").eq("phone", phone).limit(1).maybeSingle();
    if (existingCust) customerId = (existingCust as any).id;
    else {
      const { data: newCust, error: ce } = await supabaseAdmin
        .from("customers").insert({
          user_id: systemUserId,
          guest_name: data.guest_name,
          phone,
          email: data.email || null,
          lead_source: "Direct",
        } as any).select("id").single();
      if (ce) throw ce;
      customerId = (newCust as any).id;
    }

    const draftExpires = new Date(Date.now() + DRAFT_TTL_MIN * 60_000).toISOString();

    // Revive existing draft — refresh pricing, dates, guest info, expiry.
    const { data: matchingLead } = await supabaseAdmin
      .from("leads")
      .select("attribution")
      .eq("phone", phone)
      .maybeSingle();
    const resolvedDraftAttribution = inheritBookingAttribution(
      mergeAttribution(
        ((existingDraft as any)?.attribution as AttributionPayload | null) ?? null,
        (data.attribution as AttributionPayload | null) ?? null,
        resolveAttributionWindowDays(),
      ),
      ((matchingLead as any)?.attribution as AttributionPayload | null) ?? null,
      resolveAttributionWindowDays(),
    );

    if (existingDraft) {
      const reuseId = (existingDraft as any).id;
      const { data: upd, error: uErr } = await supabaseAdmin
        .from("bookings")
        .update({
          customer_id: customerId,
          guest_name: data.guest_name,
          phone,
          email: data.email || null,
          check_in: data.check_in,
          check_out: data.check_out,
          adults: data.guests,
          guests: data.guests,
          room_details: data.room_type,
          amount: total,
          subtotal,
          taxes,
          tax_rate,
          special_requests: data.special_requests || null,
          draft_expires_at: draftExpires,
          notes: `Resumed from Booking Engine`,
          ...(resolvedDraftAttribution
            ? {
                attribution: resolvedDraftAttribution,
                attribution_captured_at: resolvedDraftAttribution.captured_at ?? new Date().toISOString(),
              }
            : {}),
        } as any)
        .eq("id", reuseId)
        .select("id, booking_reference")
        .single();
      if (uErr) throw uErr;
      await holdRooms((upd as any).id, roomSubtotal, nights);
      const linkedLeadId = await linkMatchingEnquiryToDraft(supabaseAdmin, {
        bookingId: (upd as any).id,
        propertyId,
        phone,
      });
      await logOnlineDraftAudit(supabaseAdmin, {
        bookingId: (upd as any).id,
        bookingReference: (upd as any).booking_reference,
        propertyId,
        guestName: data.guest_name,
        guestPhone: phone,
        amount: total,
        sourceChannel: SOURCE,
        isWhatsApp: false,
        reused: true,
        attribution: resolvedDraftAttribution,
        leadId: linkedLeadId,
      });
      return {
        booking_id: (upd as any).id,
        reference: (upd as any).booking_reference,
        total,
        subtotal,
        taxes,
        tax_rate,
        nights,
        draft_expires_at: draftExpires,
        reused: true,
      };
    }

    const reference = genReference(propertyRow?.booking_prefix, propertyId);

    const { data: ins, error: bErr } = await supabaseAdmin.from("bookings").insert({
      user_id: systemUserId,
      customer_id: customerId,
      property_id: propertyId,
      booking_reference: reference,
      guest_name: data.guest_name,
      phone,

      email: data.email || null,
      check_in: data.check_in,
      check_out: data.check_out,
      adults: data.guests,
      guests: data.guests,
      room_details: data.room_type,
      amount: total,
      subtotal,
      taxes,
      tax_rate,
      status: "Draft",
      source_channel: SOURCE,
      lead_source: "Booking Engine",
      special_requests: data.special_requests || null,
      draft_expires_at: draftExpires,
      pay_at_hotel: false,
      notes: `Created from Booking Engine`,
      ...(resolvedDraftAttribution
        ? {
            attribution: resolvedDraftAttribution,
            attribution_captured_at: resolvedDraftAttribution.captured_at ?? new Date().toISOString(),
          }
        : {}),
    } as any).select("id, booking_reference").single();
    if (bErr) throw bErr;
    await holdRooms((ins as any).id, roomSubtotal, nights);
    const linkedLeadId = await linkMatchingEnquiryToDraft(supabaseAdmin, {
      bookingId: (ins as any).id,
      propertyId,
      phone,
    });
    await logOnlineDraftAudit(supabaseAdmin, {
      bookingId: (ins as any).id,
      bookingReference: (ins as any).booking_reference,
      propertyId,
      guestName: data.guest_name,
      guestPhone: phone,
      amount: total,
      sourceChannel: SOURCE,
      isWhatsApp: false,
      reused: false,
      attribution: resolvedDraftAttribution,
      leadId: linkedLeadId,
    });

    return {
      booking_id: (ins as any).id,
      reference: (ins as any).booking_reference,
      total,
      subtotal,
      taxes,
      tax_rate,
      nights,
      draft_expires_at: draftExpires,
      reused: false,
    };
  });


export function assertBookingEngineOrderAmountPolicy(params: {
  intent: "full" | "part";
  amount: number;
  balance: number;
  allowFullPayment: boolean;
  allowPartPayment: boolean;
  defaultPartPercent: number;
}) {
  const { intent, amount, balance, allowFullPayment, allowPartPayment, defaultPartPercent } = params;
  if (intent === "full") {
    if (!allowFullPayment) throw new Error("Full payment is not enabled.");
    if (amount < balance) throw new Error("Full payment must cover the full balance due.");
    return;
  }
  if (!allowPartPayment) throw new Error("Part payment is not enabled.");
  const minPart = Math.min(balance, Math.max(1, Math.round((balance * defaultPartPercent) / 100)));
  if (amount < minPart) {
    throw new Error(`Minimum part payment is ₹${minPart}.`);
  }
}

// ----------------------------------------------------------------------------
// createBookingEngineOrder — Razorpay order for a draft booking
// ----------------------------------------------------------------------------
export const createBookingEngineOrder = createServerFn({ method: "POST" })
  .inputValidator((input) =>
    z.object({
      booking_id: z.string().uuid(),
      intent: z.enum(["full", "part"]).default("full"),
      amount: z.number().positive().max(10_000_000),
      attribution: publicAttributionSchema,
    }).parse(input),
  )
  .handler(async ({ data }) => {
    const keyId = process.env.RAZORPAY_KEY_ID;
    const keySecret = process.env.RAZORPAY_KEY_SECRET;
    if (!keyId || !keySecret) throw new Error("Payments are not configured. Please choose Pay at Hotel.");

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: b } = await supabaseAdmin
      .from("bookings")
      .select("id,property_id,booking_reference,guest_name,phone,amount,advance_paid,status,draft_expires_at,source_channel,attribution")
      .eq("id", data.booking_id).maybeSingle();
    if (!b) throw new Error("Booking not found");
    if ((b as any).source_channel !== SOURCE) throw new Error("Invalid booking source");
    if ((b as any).status !== "Draft") throw new Error("This booking is no longer in draft state");
    if ((b as any).draft_expires_at && new Date((b as any).draft_expires_at).getTime() < Date.now()) {
      throw new Error("Your booking hold has expired. Please go back and refresh your details to continue with the same booking.");
    }

    const balance = Math.max(0, Number((b as any).amount) - Number((b as any).advance_paid || 0));
    const amount = Math.min(balance, Math.round(data.amount));
    if (amount <= 0) throw new Error("Amount must be greater than zero");
    // Razorpay INR minimum order value is ₹1 (100 paise). Guard before the
    // orders API rejects with BAD_REQUEST_ERROR so guests see a clear message.
    if (amount * 100 < 100) throw new Error("Minimum payable amount is ₹1. Please enter a higher amount.");

    const orderPropId = String((b as any).property_id || DEFAULT_PROPERTY_ID);
    const paymentSettingKey = scopedSettingKey("payment_settings", orderPropId);
    const paymentKeys =
      orderPropId === DEFAULT_PROPERTY_ID ? [paymentSettingKey, "payment_settings"] : [paymentSettingKey];
    const { data: paySettingRows, error: paySettingErr } = await supabaseAdmin
      .from("app_settings")
      .select("key,value")
      .in("key", paymentKeys);
    if (paySettingErr) {
      console.error("booking-engine payment_settings load failed:", paySettingErr);
      throw new Error("Could not load payment settings. Please try again.");
    }
    const paySettingsMap: Record<string, any> = {};
    for (const row of (paySettingRows ?? []) as any[]) paySettingsMap[row.key] = row.value ?? {};
    const paymentCfg = (paySettingsMap[paymentSettingKey] ?? paySettingsMap["payment_settings"] ?? {}) as {
      allow_full_payment?: boolean;
      allow_part_payment?: boolean;
      default_part_percent?: number;
    };
    assertBookingEngineOrderAmountPolicy({
      intent: data.intent,
      amount,
      balance,
      allowFullPayment: paymentCfg.allow_full_payment !== false,
      allowPartPayment: paymentCfg.allow_part_payment !== false,
      defaultPartPercent: Number(paymentCfg.default_part_percent ?? 25),
    });

    const res = await fetch("https://api.razorpay.com/v1/orders", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Basic " + btoa(`${keyId}:${keySecret}`),
      },
      body: JSON.stringify({
        amount: amount * 100,
        currency: "INR",
        receipt: `be_${(b as any).booking_reference}`.slice(0, 40),
        notes: {
          booking_id: (b as any).id,
          booking_reference: (b as any).booking_reference,
          intent: data.intent,
          source: SOURCE,
        },
      }),
    });
    if (!res.ok) {
      console.error("Razorpay order error", await res.text());
      throw new Error("Could not initiate payment. Please try again.");
    }
    const order = await res.json() as { id: string; amount: number; currency: string };

    const mergedOrderAttr = data.attribution
      ? mergeAttribution(
          ((b as any).attribution as AttributionPayload | null) ?? null,
          data.attribution as AttributionPayload,
          resolveAttributionWindowDays(),
        )
      : null;

    const { error: bindErr } = await supabaseAdmin
      .from("bookings")
      .update({
        gateway_order_id: order.id,
        ...(mergedOrderAttr
          ? {
              attribution: mergedOrderAttr,
              attribution_captured_at: mergedOrderAttr.captured_at ?? new Date().toISOString(),
            }
          : {}),
      } as any)
      .eq("id", (b as any).id);
    if (bindErr) {
      console.error("booking-engine gateway_order_id bind failed:", bindErr);
      throw new Error("Could not bind payment order to booking. Please try again.");
    }

    await recordBookingEngineRazorpayOrder(supabaseAdmin, {
      bookingId: (b as any).id,
      bookingReference: (b as any).booking_reference,
      propertyId: orderPropId,
      orderId: order.id,
      amountPaise: order.amount,
      currency: order.currency,
      intent: data.intent,
      receipt: `be_${(b as any).booking_reference}`.slice(0, 40),
    });

    await logOnlinePaymentOrderAudit(supabaseAdmin, {
      bookingId: (b as any).id,
      bookingReference: (b as any).booking_reference,
      propertyId: orderPropId,
      orderId: order.id,
      intent: data.intent,
      amount,
    });

    return {
      keyId,
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      bookingReference: (b as any).booking_reference,
      guestName: (b as any).guest_name,
      phone: (b as any).phone,
    };
  });

export function assertBookingEnginePaymentBinding(params: {
  booking: any;
  payment: { order_id?: string | null; status?: string | null; notes?: Record<string, unknown> | null };
  razorpayOrderId: string;
  razorpayPaymentId: string;
}) {
  const { booking, payment, razorpayOrderId, razorpayPaymentId } = params;
  if (!booking || booking.deleted_at) throw new Error("Booking not found");
  if (payment.order_id !== razorpayOrderId) {
    throw new Error("Order/payment mismatch");
  }
  if (payment.status !== "captured") {
    throw new Error(`Payment not captured (status: ${payment.status ?? "unknown"})`);
  }
  if (!booking.gateway_order_id || booking.gateway_order_id !== razorpayOrderId) {
    throw new Error("Order/booking mismatch");
  }
  const notesBookingId = payment.notes?.booking_id;
  if (notesBookingId && String(notesBookingId) !== booking.id) {
    throw new Error("Order/booking mismatch");
  }
  if (booking.status !== "Draft" && booking.gateway_payment_id !== razorpayPaymentId) {
    throw new Error("This booking is no longer in draft state");
  }
}

// ----------------------------------------------------------------------------
// confirmBookingEnginePayment — verify Razorpay signature, mark booking paid
// ----------------------------------------------------------------------------
export const confirmBookingEnginePayment = createServerFn({ method: "POST" })
  .inputValidator((input) =>
    z.object({
      booking_id: z.string().uuid(),
      razorpay_order_id: z.string().min(4).max(128),
      razorpay_payment_id: z.string().min(4).max(128),
      razorpay_signature: z.string().min(8).max(256),
    }).parse(input),
  )
  .handler(async ({ data }) => {
    const keySecret = process.env.RAZORPAY_KEY_SECRET;
    if (!keySecret) throw new Error("Payments are not configured");

    const { createHmac, timingSafeEqual } = await import("crypto");
    const expected = createHmac("sha256", keySecret)
      .update(`${data.razorpay_order_id}|${data.razorpay_payment_id}`)
      .digest("hex");
    const sig = Buffer.from(data.razorpay_signature);
    const exp = Buffer.from(expected);
    if (sig.length !== exp.length || !timingSafeEqual(sig, exp)) {
      throw new Error("Invalid payment signature");
    }

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // Fetch payment to get exact amount
    const keyId = process.env.RAZORPAY_KEY_ID!;
    const payRes = await fetch(`https://api.razorpay.com/v1/payments/${data.razorpay_payment_id}`, {
      headers: { Authorization: "Basic " + btoa(`${keyId}:${keySecret}`) },
    });
    if (!payRes.ok) throw new Error("Could not verify payment");
    const pay = await payRes.json() as {
      amount: number;
      status: string;
      order_id?: string;
      notes?: Record<string, unknown>;
    };
    const amountInr = Number(pay.amount) / 100;

    const { data: b } = await supabaseAdmin
      .from("bookings")
      .select("id,user_id,customer_id,booking_reference,amount,status,source_channel,property_id,gateway_order_id,gateway_payment_id,deleted_at")
      .eq("id", data.booking_id).maybeSingle();
    assertBookingEnginePaymentBinding({
      booking: b,
      payment: pay,
      razorpayOrderId: data.razorpay_order_id,
      razorpayPaymentId: data.razorpay_payment_id,
    });

    // Production hardening: payment crediting has exactly ONE implementation.
    // The booking engine, the guest portal and the Razorpay webhook all call
    // `completeRazorpayCapture`, so idempotency and the convenience-fee split
    // behave identically on every channel (previously the engine inserted the
    // payment itself and silently skipped the fee split).
    const { completeRazorpayCapture } = await import("@/lib/razorpay-completion.server");
    await completeRazorpayCapture({
      supabaseAdmin,
      bookingId: (b as any).id,
      amountInr,
      razorpayOrderId: data.razorpay_order_id,
      razorpayPaymentId: data.razorpay_payment_id,
      razorpaySignature: data.razorpay_signature,
      collectedBy: "Booking Engine",
    });


    // Promote Draft → derived status (trigger derives Advance Paid / Full Paid)
    // Move out of Draft first so the derive trigger runs.
    await supabaseAdmin.from("bookings").update({
      status: "Pending",
      draft_expires_at: null,
      gateway_payment_id: data.razorpay_payment_id,
      gateway_order_id: data.razorpay_order_id,
    } as any).eq("id", (b as any).id);

    // Issue portal token
    const token = randomToken();
    const expires = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    await supabaseAdmin.from("booking_tokens").insert({
      booking_id: (b as any).id, token, scope: "pay", expires_at: expires, user_id: (b as any).user_id,
    } as any);

    const { data: full } = await supabaseAdmin.from("bookings")
      .select("guest_name,phone,check_in,check_out,amount,special_requests,property_id").eq("id", (b as any).id).maybeSingle();
    const f: any = full ?? {};
    const isWa = String(f.special_requests ?? "").includes("WhatsApp");
    const src = isWa ? "WhatsApp" : "Booking Engine";
    const bookingPropId = String(f.property_id ?? (b as any).property_id ?? "").trim() || "hotel-excella";
    const { error: nErr } = await supabaseAdmin.from("notifications").insert({
      type: "booking_created",
      title: `New Booking · ${src} (${(b as any).booking_reference})`,
      body: [`Guest: ${f.guest_name ?? "—"}`, `Phone: ${f.phone ?? "—"}`, `Check-In: ${f.check_in ?? "—"}`,
        `Check-Out: ${f.check_out ?? "—"}`, f.amount ? `Value: ₹${f.amount}` : null, `Payment: Online payment received`, `Source: ${src}`].filter(Boolean).join("\n"),
      entity_type: "booking", entity_id: (b as any).id, entity_reference: (b as any).booking_reference,
      priority: "normal", audience_role: "operations", property_id: bookingPropId, status: "unread",
      metadata: { booking_id: (b as any).id, property_id: bookingPropId, source: src },
    } as any);
    if (nErr) console.warn("[booking payment notify]", nErr.message);

    await logOnlineBookingAudit(supabaseAdmin, {
      bookingId: (b as any).id,
      bookingReference: (b as any).booking_reference,
      propertyId: bookingPropId,
      guestName: f.guest_name ?? null,
      guestPhone: f.phone ?? null,
      amount: Number(f.amount ?? (b as any).amount ?? 0),
      sourceChannel: (b as any).source_channel ?? SOURCE,
      isWhatsApp: isWa,
      payAtHotel: false,
      fromStatus: (b as any).status ?? "Draft",
      toStatus: "Pending",
    });

    return { reference: (b as any).booking_reference, token };
  });

export async function linkMatchingEnquiryToDraft(
  supabaseAdmin: any,
  p: {
    bookingId: string;
    propertyId: string;
    phone: string;
  },
): Promise<string | null> {
  const propId = String(p.propertyId ?? "").trim();
  const cleanPhone = String(p.phone ?? "").trim();
  if (!propId || propId === "all" || !cleanPhone || !p.bookingId) return null;

  try {
    const cutoffIso = new Date(Date.now() - 14 * 86400_000).toISOString();
    const { data: lead, error: findErr } = await supabaseAdmin
      .from("leads")
      .select("id,property_id,status")
      .eq("property_id", propId)
      .eq("phone", cleanPhone)
      .is("booking_id", null)
      .in("status", ["New", "Interested", "Quoted"])
      .gte("created_at", cutoffIso)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (findErr) {
      console.warn("[linkMatchingEnquiryToDraft] lookup failed:", findErr.message);
      return null;
    }
    if (!lead?.id) return null;

    const { error: bUpdErr } = await supabaseAdmin
      .from("bookings")
      .update({ lead_id: lead.id } as any)
      .eq("id", p.bookingId)
      .eq("property_id", propId)
      .is("lead_id", null);
    if (bUpdErr) {
      console.warn("[linkMatchingEnquiryToDraft] booking link failed:", bUpdErr.message);
    }

    // Link booking_id on the lead without marking it Converted (conversion happens only on payment/Pay-at-Hotel).
    const { error: lUpdErr } = await supabaseAdmin
      .from("leads")
      .update({ booking_id: p.bookingId } as any)
      .eq("id", lead.id)
      .eq("property_id", propId)
      .is("booking_id", null);
    if (lUpdErr) {
      console.warn("[linkMatchingEnquiryToDraft] lead link failed:", lUpdErr.message);
    }

    return String(lead.id);
  } catch (e: any) {
    console.warn("[linkMatchingEnquiryToDraft]", e?.message ?? e);
    return null;
  }
}

export async function recordBookingEngineRazorpayOrder(
  supabaseAdmin: any,
  p: {
    bookingId: string;
    bookingReference: string;
    propertyId: string;
    orderId: string;
    amountPaise: number;
    currency: string;
    intent: "full" | "part";
    receipt: string;
  },
): Promise<void> {
  try {
    const { error } = await supabaseAdmin.from("razorpay_orders").insert({
      booking_id: p.bookingId,
      token: `be_${p.orderId}`,
      intent: p.intent,
      order_id: p.orderId,
      amount_paise: p.amountPaise,
      currency: p.currency || "INR",
      receipt: p.receipt,
      status: "created",
      notes: {
        booking_id: p.bookingId,
        booking_reference: p.bookingReference,
        property_id: p.propertyId,
        source: SOURCE,
      },
    } as any);
    if (error) console.warn("[razorpay_orders booking-engine]", error.message);
  } catch (e: any) {
    console.warn("[razorpay_orders booking-engine]", e?.message ?? e);
  }
}

export async function logOnlineDraftAudit(
  supabaseAdmin: any,
  p: {
    bookingId: string;
    bookingReference: string;
    propertyId: string;
    guestName: string | null;
    guestPhone: string | null;
    amount: number;
    sourceChannel: string;
    isWhatsApp: boolean;
    reused?: boolean;
    attribution?: AttributionPayload | null;
    leadId?: string | null;
  },
): Promise<void> {
  const propId = String(p.propertyId ?? "").trim();
  if (!propId || propId === "all") return;
  const actorName = p.isWhatsApp ? "Guest (WhatsApp Booking)" : "Guest (Booking Engine)";
  const channelLabel = p.isWhatsApp ? "WhatsApp" : "Booking Engine";
  try {
    const { error: baErr } = await supabaseAdmin.from("booking_activities").insert({
      booking_id: p.bookingId,
      actor_name: actorName,
      actor_role: "guest",
      action: "draft_created",
      from_status: null,
      to_status: "Draft",
      notes: p.reused
        ? `Draft hold refreshed via ${channelLabel}`
        : `Draft hold created via ${channelLabel}`,
      metadata: {
        property_id: propId,
        channel: channelLabel,
        source_channel: p.sourceChannel,
        lead_id: p.leadId ?? null,
      },
    } as any);
    if (baErr) console.warn("[booking_activities draft audit]", baErr.message);
  } catch (e: any) {
    console.warn("[booking_activities draft audit]", e?.message ?? e);
  }
  try {
    const { error: alErr } = await supabaseAdmin.from("activity_log").insert({
      action: "draft_created",
      page: p.isWhatsApp ? "WhatsApp Booking" : "Booking Engine",
      source: "guest_portal",
      entity_type: "booking",
      entity_id: p.bookingId,
      entity_reference: p.bookingReference,
      property_key: propId,
      actor_name: actorName,
      actor_role: "guest",
      summary: `Draft Created · ${channelLabel} (${p.bookingReference}) · ${p.guestName || "Guest"}`,
      metadata: {
        property_id: propId,
        channel: channelLabel,
        guest_name: p.guestName,
        guest_phone: p.guestPhone,
        amount: p.amount,
        lead_id: p.leadId ?? null,
        attribution: p.attribution ?? null,
      },
    } as any);
    if (alErr) console.warn("[activity_log draft audit]", alErr.message);
  } catch (e: any) {
    console.warn("[activity_log draft audit]", e?.message ?? e);
  }
}

export async function logOnlinePaymentOrderAudit(
  supabaseAdmin: any,
  p: {
    bookingId: string;
    bookingReference: string;
    propertyId: string;
    orderId: string;
    intent: "full" | "part";
    amount: number;
  },
): Promise<void> {
  const propId = String(p.propertyId ?? "").trim();
  if (!propId || propId === "all") return;
  try {
    const { error: baErr } = await supabaseAdmin.from("booking_activities").insert({
      booking_id: p.bookingId,
      actor_name: "Guest (Booking Engine)",
      actor_role: "guest",
      action: "payment_order_created",
      from_status: "Draft",
      to_status: "Draft",
      notes: `Razorpay order ${p.orderId} created (${p.intent})`,
      metadata: {
        property_id: propId,
        order_id: p.orderId,
        intent: p.intent,
        amount: p.amount,
      },
    } as any);
    if (baErr) console.warn("[booking_activities order audit]", baErr.message);
  } catch (e: any) {
    console.warn("[booking_activities order audit]", e?.message ?? e);
  }
  try {
    const { error: alErr } = await supabaseAdmin.from("activity_log").insert({
      action: "payment_order_created",
      page: "Booking Engine",
      source: "guest_portal",
      entity_type: "booking",
      entity_id: p.bookingId,
      entity_reference: p.bookingReference,
      property_key: propId,
      actor_name: "Guest (Booking Engine)",
      actor_role: "guest",
      summary: `Payment Order Created · ${p.bookingReference} (${p.orderId})`,
      metadata: {
        property_id: propId,
        order_id: p.orderId,
        intent: p.intent,
        amount: p.amount,
      },
    } as any);
    if (alErr) console.warn("[activity_log order audit]", alErr.message);
  } catch (e: any) {
    console.warn("[activity_log order audit]", e?.message ?? e);
  }
}

async function logOnlineBookingAudit(
  supabaseAdmin: any,
  p: {
    bookingId: string;
    bookingReference: string;
    propertyId: string;
    guestName: string | null;
    guestPhone: string | null;
    amount: number;
    sourceChannel: string;
    isWhatsApp: boolean;
    payAtHotel: boolean;
    fromStatus: string | null;
    toStatus: string;
  },
) {
  const actorName = p.isWhatsApp ? "Guest (WhatsApp Booking)" : "Guest (Booking Engine)";
  const channelLabel = p.isWhatsApp ? "WhatsApp" : "Booking Engine";
  try {
    const { error: baErr } = await supabaseAdmin.from("booking_activities").insert({
      booking_id: p.bookingId,
      actor_name: actorName,
      actor_role: "guest",
      action: "booking_created",
      from_status: p.fromStatus,
      to_status: p.toStatus,
      notes: p.isWhatsApp
        ? "Booking placed via WhatsApp booking form"
        : "Online booking confirmed via Booking Engine",
      metadata: {
        channel: channelLabel,
        source_channel: p.sourceChannel,
        pay_at_hotel: p.payAtHotel,
      },
    } as any);
    if (baErr) console.warn("[booking_activities online audit]", baErr.message);
  } catch (e: any) {
    console.warn("[booking_activities online audit]", e?.message ?? e);
  }
  try {
    const { error: alErr } = await supabaseAdmin.from("activity_log").insert({
      action: "booking_created",
      page: p.isWhatsApp ? "WhatsApp Booking" : "Booking Engine",
      source: "guest_portal",
      entity_type: "booking",
      entity_id: p.bookingId,
      entity_reference: p.bookingReference,
      property_key: p.propertyId || "hotel-excella",
      actor_name: actorName,
      actor_role: "guest",
      summary: `New Booking · ${channelLabel} (${p.bookingReference}) · ${p.guestName || "Guest"}`,
      metadata: {
        guest_name: p.guestName,
        guest_phone: p.guestPhone,
        amount: p.amount,
        channel: channelLabel,
        pay_at_hotel: p.payAtHotel,
      },
    } as any);
    if (alErr) console.warn("[activity_log online audit]", alErr.message);
  } catch (e: any) {
    console.warn("[activity_log online audit]", e?.message ?? e);
  }
}

// ----------------------------------------------------------------------------
// confirmPayAtHotel — finalize draft without payment
// ----------------------------------------------------------------------------
export const confirmPayAtHotel = createServerFn({ method: "POST" })
  .inputValidator((input) => z.object({
    booking_id: z.string().uuid(),
    pay_later: z.boolean().optional(),
  }).parse(input))
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: b } = await supabaseAdmin
      .from("bookings")
      .select("id,user_id,customer_id,booking_reference,status,source_channel,property_id,draft_expires_at,amount,subtotal,taxes,notes,guest_name,phone,check_in,check_out,adults,children,room_details,special_requests")
      .eq("id", data.booking_id).maybeSingle();
    if (!b) throw new Error("Booking not found");
    if ((b as any).source_channel !== SOURCE) throw new Error("Invalid booking source");
    if ((b as any).status !== "Draft") throw new Error("This booking is no longer in draft state");
    if ((b as any).draft_expires_at && new Date((b as any).draft_expires_at).getTime() < Date.now()) {
      throw new Error("Your booking hold has expired. Please go back and refresh your details to continue with the same booking.");
    }

    const update: Record<string, any> = {
      status: "Confirmed",
      payment_status: "Pending Payment",
      pay_at_hotel: true,
      draft_expires_at: null,
    };
    // Apply 5% Pay-at-Hotel surcharge on top of the inventory price.
    if (data.pay_later) {
      const baseAmount = Number((b as any).amount) || 0;
      const baseSub = Number((b as any).subtotal) || 0;
      const newAmount = Math.round(baseAmount * 1.05);
      const newSub = Math.round(baseSub * 1.05);
      const newTax = Math.max(0, newAmount - newSub);
      update.amount = newAmount;
      update.subtotal = newSub;
      update.taxes = newTax;
      const note = `Pay-at-Hotel surcharge (5%) applied. Inventory total ₹${baseAmount} → Payable ₹${newAmount}.`;
      update.notes = ((b as any).notes ? (b as any).notes + "\n" : "") + note;
    }

    const isWhatsApp = String(b.special_requests ?? "").includes("WhatsApp");
    if (isWhatsApp) {
      const { data: items, error: itemsError } = await supabaseAdmin.from("booking_items").select("rooms").eq("booking_id", b.id);
      if (itemsError) throw itemsError;
      const { upsertLeadFromBookingEngine } = await import("@/lib/leads.functions");
      await upsertLeadFromBookingEngine({ data: {
        guest_name: b.guest_name, phone: b.phone ?? "", check_in: b.check_in, check_out: b.check_out,
        adults: b.adults, children: b.children, rooms: (items ?? []).reduce((sum, row) => sum + (row.rooms ?? 1), 0),
        room_type_name: b.room_details ?? "", estimated_total: Number(update.amount ?? b.amount), source_channel: "WhatsApp", booking_id: b.id,
      } });
    }
    const { data: promoted, error: promoteError } = await supabaseAdmin.from("bookings").update(update as any).eq("id", b.id).eq("status", "Draft").select("id").maybeSingle();
    if (promoteError) throw promoteError;
    if (!promoted) throw new Error("This booking has already been confirmed.");
    const src = isWhatsApp ? "WhatsApp" : "Booking Engine";
    const bookingPropId = String((b as any).property_id ?? "").trim() || "hotel-excella";
    const { error: notificationError } = await supabaseAdmin.from("notifications").insert({
      type: "booking_created", title: `New Booking · ${src} (${b.booking_reference})`,
      body: `Guest: ${b.guest_name}\nStay: ${b.check_in} to ${b.check_out}\nRooms: ${b.room_details ?? ""}\nValue: ₹${update.amount ?? b.amount}\nPayment: Pay at Hotel (unpaid)\nSource: ${src}`,
      entity_type: "booking", entity_id: b.id, entity_reference: b.booking_reference, priority: "normal", audience_role: "operations", property_id: bookingPropId, status: "unread",
      metadata: { booking_id: b.id, property_id: bookingPropId, source: src },
    });
    if (notificationError) console.warn("[booking confirmation notification]", notificationError.message);

    await logOnlineBookingAudit(supabaseAdmin, {
      bookingId: b.id,
      bookingReference: b.booking_reference,
      propertyId: bookingPropId,
      guestName: b.guest_name ?? null,
      guestPhone: b.phone ?? null,
      amount: Number(update.amount ?? b.amount ?? 0),
      sourceChannel: (b as any).source_channel ?? SOURCE,
      isWhatsApp,
      payAtHotel: true,
      fromStatus: "Draft",
      toStatus: "Confirmed",
    });

    const token = randomToken();
    const expires = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    await supabaseAdmin.from("booking_tokens").insert({
      booking_id: (b as any).id, token, scope: "pay", expires_at: expires, user_id: (b as any).user_id,
    } as any);

    return { reference: (b as any).booking_reference, token };
  });

// ----------------------------------------------------------------------------
// getConfirmation — fetch booking + token by reference for the confirmation page
// ----------------------------------------------------------------------------
export const getConfirmation = createServerFn({ method: "POST" })
  .inputValidator((input) =>
    z.object({ reference: z.string().min(4).max(40) }).parse(input),
  )
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: b } = await supabaseAdmin
      .from("bookings")
      .select("id, property_id, booking_reference, guest_name, phone, email, check_in, check_out, room_details, adults, children, guests, amount, advance_paid, status, pay_at_hotel, source_channel")
      .eq("booking_reference", data.reference)
      .eq("source_channel", SOURCE)
      .maybeSingle();
    if (!b) throw new Error("Booking not found");

    const propertyId = ((b as any).property_id as string | null) || DEFAULT_PROPERTY_ID;
    const [{ data: tok }, propertyRow] = await Promise.all([
      supabaseAdmin
        .from("booking_tokens").select("token").eq("booking_id", (b as any).id)
        .is("revoked_at", null).order("created_at", { ascending: false }).limit(1).maybeSingle(),
      loadPropertyRow(supabaseAdmin, propertyId),
    ]);

    return {
      propertyId,
      propertyName: (propertyRow?.name || getPropertyDisplayName(propertyId)).trim(),
      reference: (b as any).booking_reference,
      guestName: (b as any).guest_name,
      phone: (b as any).phone,
      email: (b as any).email,
      checkIn: (b as any).check_in,
      checkOut: (b as any).check_out,
      roomType: (b as any).room_details,
      guests: (b as any).guests,
      adults: b.adults,
      children: b.children,
      amount: Number((b as any).amount),
      advancePaid: Number((b as any).advance_paid || 0),
      payAtHotel: !!(b as any).pay_at_hotel,
      status: (b as any).status,
      token: (tok as any)?.token ?? null,
    };
  });

// ----------------------------------------------------------------------------
// getDraftPricing — lightweight read of a draft booking's pricing
// Used by Step 4 (Review) to display Pay Now / Pay Later amounts.
// ----------------------------------------------------------------------------
export const getDraftPricing = createServerFn({ method: "POST" })
  .inputValidator((input) => z.object({ booking_id: z.string().uuid() }).parse(input))
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: b } = await supabaseAdmin
      .from("bookings")
      .select("id,amount,subtotal,taxes,booking_reference,status,draft_expires_at,room_details,check_in,check_out,guests,source_channel")
      .eq("id", data.booking_id).maybeSingle();
    if (!b) throw new Error("Booking not found");
    if ((b as any).source_channel !== SOURCE) throw new Error("Invalid booking source");
    return {
      amount: Number((b as any).amount) || 0,
      subtotal: Number((b as any).subtotal) || 0,
      taxes: Number((b as any).taxes) || 0,
      reference: (b as any).booking_reference,
      status: (b as any).status,
      draft_expires_at: (b as any).draft_expires_at,
      room_type: (b as any).room_details,
      check_in: (b as any).check_in,
      check_out: (b as any).check_out,
      guests: (b as any).guests,
    };
  });

// ----------------------------------------------------------------------------
// getDraftBookingForCheckout — rehydrate guest details + stay on back-nav
// Returns ONLY safe-to-show fields for an existing Draft booking so the
// guest never has to re-enter name/phone/email/special_requests.
// ----------------------------------------------------------------------------
export const getDraftBookingForCheckout = createServerFn({ method: "POST" })
  .inputValidator((input) => z.object({ booking_id: z.string().uuid() }).parse(input))
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: b } = await supabaseAdmin
      .from("bookings")
      .select("id,guest_name,phone,email,special_requests,check_in,check_out,guests,adults,room_details,status,source_channel,draft_expires_at,amount")
      .eq("id", data.booking_id).maybeSingle();
    if (!b) throw new Error("Booking not found");
    if ((b as any).source_channel !== SOURCE) throw new Error("Invalid booking source");
    if ((b as any).status !== "Draft") throw new Error("This booking is no longer in draft state");
    return {
      booking_id: (b as any).id,
      guest_name: (b as any).guest_name ?? "",
      phone: (b as any).phone ?? "",
      email: (b as any).email ?? "",
      special_requests: (b as any).special_requests ?? "",
      check_in: (b as any).check_in,
      check_out: (b as any).check_out,
      guests: Number((b as any).guests ?? (b as any).adults ?? 2),
      room_type: (b as any).room_details ?? "",
      amount: Number((b as any).amount ?? 0),
      draft_expires_at: (b as any).draft_expires_at,
    };
  });

// ----------------------------------------------------------------------------
// updateDraftGuestDetails — save edits to name/phone/email/special_requests
// without re-creating the booking. Preserves booking_id and customer link.
// ----------------------------------------------------------------------------
export const updateDraftGuestDetails = createServerFn({ method: "POST" })
  .inputValidator((input) => z.object({
    booking_id: z.string().uuid(),
    guest_name: z.string().trim().min(2).max(120),
    phone: z.string().trim().regex(/^\+?\d{10,14}$/i),
    email: z.string().trim().email().max(255).optional().or(z.literal("")),
    special_requests: z.string().trim().max(2000).optional().or(z.literal("")),
  }).parse(input))
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const phone = normalizeOrThrow(data.phone);
    const { data: b } = await supabaseAdmin
      .from("bookings")
      .select("id,status,source_channel")
      .eq("id", data.booking_id).maybeSingle();
    if (!b) throw new Error("Booking not found");
    if ((b as any).source_channel !== SOURCE) throw new Error("Invalid booking source");
    if ((b as any).status !== "Draft") throw new Error("This booking is no longer editable");
    const { error } = await supabaseAdmin.from("bookings").update({
      guest_name: data.guest_name,
      phone,
      email: data.email || null,
      special_requests: data.special_requests || null,
    } as any).eq("id", data.booking_id);
    if (error) throw error;
    return { ok: true };
  });

// ----------------------------------------------------------------------------
// updateDraftStay — reprice & revalidate inventory after the guest changes
// dates/category/guests on the Review page. SAME booking_id is preserved.
// ----------------------------------------------------------------------------
export const updateDraftStay = createServerFn({ method: "POST" })
  .inputValidator((input) => z.object({
    booking_id: z.string().uuid(),
    check_in: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    check_out: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    guests: z.number().int().min(1).max(10),
    room_type: z.string().min(1).max(80),
  }).parse(input))
  .handler(async ({ data }) => {
    const nights = assertBookingEngineStayDates(data.check_in, data.check_out);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: b } = await supabaseAdmin
      .from("bookings")
      .select("id,property_id,status,source_channel,draft_expires_at,check_in,check_out,adults,guests,room_details,amount,subtotal,taxes,tax_rate")
      .eq("id", data.booking_id).maybeSingle();
    if (!b) throw new Error("Booking not found");
    if ((b as any).source_channel !== SOURCE) throw new Error("Invalid booking source");
    if ((b as any).status !== "Draft") {
      throw new Error("This booking is already confirmed and cannot be modified here. Please contact the hotel to amend your stay.");
    }
    if ((b as any).draft_expires_at && new Date((b as any).draft_expires_at).getTime() < Date.now()) {
      throw new Error("Your booking hold has expired. Please go back and refresh your details to continue with the same booking.");
    }

    const propertyId = ((b as any).property_id as string | null) || DEFAULT_PROPERTY_ID;
    const updTaxKeys = propertyId === DEFAULT_PROPERTY_ID
      ? [scopedSettingKey("ops", propertyId), "tax"]
      : [scopedSettingKey("ops", propertyId)];
    const typeIn = data.room_type;
    const typeStripped = typeIn.replace(/\s+Room$/i, "");
    const typeCandidates = Array.from(new Set([typeIn, typeStripped, `${typeStripped} Room`]));

    // Revalidate inventory & reprice — same logic as createDraftBooking, but
    // exclude THIS booking from the occupied count so the same room slot it
    // already holds is not counted twice.
    const [{ data: rooms }, { data: ratesAll }, { data: overrides }, { data: bookingRows }, { data: itemRows }, { data: maintRows }, { data: settingRows }] =
      await Promise.all([
        supabaseAdmin.from("rooms").select("id,room_type").eq("active", true).eq("property_id", propertyId).in("room_type", typeCandidates),
        supabaseAdmin.from("room_rates").select("*").eq("property_id", propertyId).in("room_type", typeCandidates),
        supabaseAdmin.from("rate_overrides").select("room_type,date,rate").eq("property_id", propertyId).in("room_type", typeCandidates).gte("date", data.check_in).lt("date", data.check_out),
        supabaseAdmin
          .from("bookings")
          .select("id,room_id,room_details,check_in,check_out,status,draft_expires_at")
          .eq("property_id", propertyId)
          .lt("check_in", data.check_out)
          .gte("check_out", data.check_in)
          .neq("id", data.booking_id),
        supabaseAdmin
          .from("booking_items" as any)
          .select("booking_id, room_type, rooms, check_in, check_out, item_status, bookings!inner(id, status, draft_expires_at, property_id)")
          .eq("property_id", propertyId)
          .eq("bookings.property_id", propertyId)
          .lt("check_in", data.check_out)
          .gte("check_out", data.check_in)
          .not("booking_id", "eq", data.booking_id),
        supabaseAdmin
          .from("room_maintenance")
          .select("room_id,active,start_date,end_date,rooms!inner(room_type, property_id)")
          .eq("active", true)
          .eq("rooms.property_id", propertyId)
          .lt("start_date", data.check_out)
          .gt("end_date", data.check_in),
        supabaseAdmin.from("app_settings").select("key,value").in("key", updTaxKeys),
      ]);

    const rates = (ratesAll ?? [])[0] ?? null;
    const roomsRoomType = (rooms ?? [])[0]?.room_type ?? typeStripped;
    const updTaxMap: Record<string, any> = {};
    for (const row of (settingRows ?? []) as any[]) updTaxMap[row.key] = row.value ?? {};
    const tax_rate = resolveTaxDecimal(updTaxMap, propertyId);
    const totalOfType = (rooms ?? []).length;
    if (totalOfType === 0) throw new Error("That room type is no longer available.");

    const availability = buildRoomTypeAvailability({
      check_in: data.check_in,
      check_out: data.check_out,
      rooms: (rooms ?? []) as any[],
      bookingItems: (itemRows ?? []) as any[],
      legacyBookings: (bookingRows ?? []) as any[],
      maintenanceBlocks: (maintRows ?? []) as any[],
      exclude_booking_id: data.booking_id,
      includeDraftHolds: true,
    });
    const available = Object.values(availability.byType).find((row) => normalizeRoomTypeKey(row.room_type) === normalizeRoomTypeKey(roomsRoomType))?.available ?? 0;
    if (available <= 0) {
      throw new Error("Sorry, no rooms of that type are available for these dates. Try different dates or category.");
    }

    const r = (rates ?? {}) as any;
    let subtotal = 0;
    for (let i = 0; i < nights; i++) {
      const d = new Date(data.check_in + "T00:00:00");
      d.setDate(d.getDate() + i);
      const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      const ovr = (overrides ?? []).find((o: any) => o.date === iso);
      let rate: number;
      if (ovr) rate = Number((ovr as any).rate);
      else if (isWeekendISO(iso)) rate = Number(r.weekend_rate ?? r.default_rate ?? 0);
      else rate = Number(r.weekday_rate ?? r.default_rate ?? 0);
      subtotal += rate;
    }
    // Shared pricing engine — no inline tax arithmetic (single source of truth).
    // Read existing booking_items before writing so timing fees and rollback snapshots are preserved.
    const { data: existingItems, error: itemsLookupErr } = await supabaseAdmin
      .from("booking_items" as any)
      .select("id,position,check_in,check_out,room_type,rate,adults,children,extra_adults,subtotal,early_check_in,early_check_in_slot,late_check_out,late_check_out_slot")
      .eq("booking_id", data.booking_id)
      .neq("item_status", "Removed")
      .order("position", { ascending: true });
    if (itemsLookupErr) throw itemsLookupErr;

    const { finalSubtotal, itemUpdates } = buildDraftStaySyncPlan({
      existingItems: (existingItems ?? []) as any[],
      roomsRoomType,
      guests: data.guests,
      check_in: data.check_in,
      check_out: data.check_out,
      nightlyRate: subtotal / nights,
      baseSubtotal: subtotal,
    });

    const { taxes, total } = applyTaxes(finalSubtotal, tax_rate);
    if (total <= 0) throw new Error("Pricing unavailable for the selected dates. Please contact the hotel.");

    // Extend hold by 15 more minutes when the guest is actively editing.
    const newExpiry = new Date(Date.now() + DRAFT_TTL_MIN * 60_000).toISOString();
    const previousBooking = {
      check_in: (b as any).check_in,
      check_out: (b as any).check_out,
      adults: (b as any).adults,
      guests: (b as any).guests,
      room_details: (b as any).room_details,
      amount: (b as any).amount,
      subtotal: (b as any).subtotal,
      taxes: (b as any).taxes,
      tax_rate: (b as any).tax_rate,
      draft_expires_at: (b as any).draft_expires_at,
    };
    const nextBooking = {
      check_in: data.check_in,
      check_out: data.check_out,
      adults: data.guests,
      guests: data.guests,
      room_details: data.room_type,
      amount: total,
      subtotal: finalSubtotal,
      taxes,
      tax_rate,
      draft_expires_at: newExpiry,
    };

    await persistDraftStayUpdate(supabaseAdmin, data.booking_id, previousBooking, nextBooking, itemUpdates);

    return { ok: true, amount: total, subtotal: finalSubtotal, taxes, nights, draft_expires_at: newExpiry };
  });

export function buildDraftStaySyncPlan(opts: {
  existingItems: any[];
  roomsRoomType: string;
  guests: number;
  check_in: string;
  check_out: string;
  nightlyRate: number;
  baseSubtotal: number;
}) {
  const { existingItems, roomsRoomType, guests, check_in, check_out, nightlyRate, baseSubtotal } = opts;
  if (!existingItems || existingItems.length === 0) {
    return { finalSubtotal: baseSubtotal, itemUpdates: [] as Array<{ id: string; previous: any; next: any }> };
  }

  const baseLines = buildEngineRoomLines({
    room_type: roomsRoomType,
    rooms: existingItems.length,
    guests,
    check_in,
    check_out,
    rate: nightlyRate,
  });

  const itemUpdates = existingItems.map((itemRow, idx) => {
    const earlySlot = itemRow.early_check_in ? (itemRow.early_check_in_slot ?? null) : null;
    const lateSlot = itemRow.late_check_out ? (itemRow.late_check_out_slot ?? null) : null;
    const line =
      earlySlot || lateSlot
        ? (buildEngineRoomLines({
            room_type: roomsRoomType,
            rooms: existingItems.length,
            guests,
            check_in,
            check_out,
            rate: nightlyRate,
            early: earlySlot,
            late: lateSlot,
          })[idx] ?? baseLines[idx] ?? baseLines[0])
        : (baseLines[idx] ?? baseLines[0]);

    return {
      id: itemRow.id as string,
      previous: {
        check_in: itemRow.check_in,
        check_out: itemRow.check_out,
        room_type: itemRow.room_type,
        rate: itemRow.rate,
        adults: itemRow.adults,
        children: itemRow.children,
        extra_adults: itemRow.extra_adults,
        subtotal: itemRow.subtotal,
      },
      next: {
        check_in,
        check_out,
        room_type: roomsRoomType,
        rate: nightlyRate,
        adults: line?.adults ?? guests,
        children: line?.children ?? 0,
        extra_adults: line?.extra_adults ?? 0,
        subtotal: line?.subtotal ?? baseSubtotal,
      },
    };
  });

  const finalSubtotal = itemUpdates.reduce((sum, u) => sum + Number(u.next.subtotal || 0), 0);
  return { finalSubtotal, itemUpdates };
}

export async function persistDraftStayUpdate(
  supabaseAdmin: any,
  bookingId: string,
  previousBooking: Record<string, unknown>,
  nextBooking: Record<string, unknown>,
  itemUpdates: Array<{ id: string; previous: Record<string, unknown>; next: Record<string, unknown> }>,
) {
  if (typeof supabaseAdmin?.rpc === "function") {
    const { error: rpcErr } = await supabaseAdmin.rpc("update_draft_stay_atomic", {
      p_booking_id: bookingId,
      p_booking: nextBooking,
      p_items: itemUpdates.map((u) => ({ id: u.id, ...u.next })),
    });
    if (!rpcErr) return;

    const code = String((rpcErr as any)?.code ?? "");
    const msg = String((rpcErr as any)?.message ?? "");
    const isMissingRpc =
      code === "PGRST202" ||
      code === "42883" ||
      msg.includes("update_draft_stay_atomic");
    if (!isMissingRpc) {
      throw rpcErr;
    }
  }

  const { error } = await supabaseAdmin.from("bookings").update(nextBooking as any).eq("id", bookingId);
  if (error) throw error;

  const appliedItems: Array<{ id: string; previous: Record<string, unknown> }> = [];
  for (const item of itemUpdates) {
    const { error: itemSyncErr } = await supabaseAdmin
      .from("booking_items" as any)
      .update(item.next as any)
      .eq("id", item.id);
    if (itemSyncErr) {
      const rollbackErrors: string[] = [];
      for (const prev of appliedItems.reverse()) {
        const { error: rbItemErr } = await supabaseAdmin
          .from("booking_items" as any)
          .update(prev.previous as any)
          .eq("id", prev.id);
        if (rbItemErr) {
          rollbackErrors.push(
            `booking_items(${prev.id}): ${(rbItemErr as any)?.message ?? String(rbItemErr)}`,
          );
        }
      }
      const { error: rbBookingErr } = await supabaseAdmin
        .from("bookings")
        .update(previousBooking as any)
        .eq("id", bookingId);
      if (rbBookingErr) {
        rollbackErrors.push(
          `bookings(${bookingId}): ${(rbBookingErr as any)?.message ?? String(rbBookingErr)}`,
        );
      }
      if (rollbackErrors.length > 0) {
        const origMsg = (itemSyncErr as any)?.message ?? String(itemSyncErr);
        throw new Error(
          `Draft stay update failed (${origMsg}) and rollback failed (${rollbackErrors.join("; ")})`,
        );
      }
      throw itemSyncErr;
    }
    appliedItems.push({ id: item.id, previous: item.previous });
  }
}

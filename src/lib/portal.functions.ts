/**
 * Guest Portal — server functions
 *
 * - issueBookingToken (auth): creates / reuses a public payment link token for a booking
 * - getPortalBooking (public): looks up a booking summary by token (admin-elevated, scoped)
 * - createRazorpayOrder (public): creates a Razorpay order for the chosen payment intent
 * - recordPayAtHotelIntent (public): records a "pay at hotel" intent as a booking activity
 *
 * Razorpay webhook (server route) lives at /api/public/razorpay-webhook
 * and actually inserts booking_payments rows on `payment.captured`.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { formatHotelTime } from "@/lib/time-format";
import { loadInvoiceData, mergePropertyBranding, type PropertyBrandingRecord } from "@/lib/invoice-data";
import { resolveBranding, resolvePropertyBranding } from "@/lib/branding";
import { DEFAULT_PROPERTY_ID, DEFAULT_RECEPTION_PHONE, getPropertyDisplayName, scopedSettingKey } from "@/lib/property-domain";
import { computePricing, discountPercentage, aggregateGuests } from "@/lib/pricing";
import { rowToLineItem } from "@/lib/booking-items-api";

const TOKEN_TTL_DAYS = 30;

async function getPortalPresentationSettings(supabaseAdmin: any, propertyId: string = DEFAULT_PROPERTY_ID) {
  const isSecondary = propertyId !== DEFAULT_PROPERTY_ID;
  const keys = isSecondary
    ? [scopedSettingKey("ops", propertyId), scopedSettingKey("branding", propertyId)]
    : ["ops", "branding", "hotel"];
  const { data } = await supabaseAdmin
    .from("app_settings")
    .select("key,value")
    .in("key", keys);
  const settings = new Map((data ?? []).map((row: any) => [row.key, row.value ?? {}]));
  const ops = (settings.get(scopedSettingKey("ops", propertyId)) ?? {}) as Record<string, unknown>;
  const branding = (settings.get(scopedSettingKey("branding", propertyId)) ?? {}) as Record<string, unknown>;
  const hotel = isSecondary ? {} : ((settings.get("hotel") ?? {}) as Record<string, unknown>);
  const checkInTime = typeof ops.check_in_time === "string" ? ops.check_in_time : "13:00";
  const checkOutTime = typeof ops.check_out_time === "string" ? ops.check_out_time : "11:00";
  const resolved = isSecondary
    ? resolvePropertyBranding(propertyId, branding)
    : resolveBranding(branding, hotel);
  return {
    checkInTime: formatHotelTime(checkInTime),
    checkOutTime: formatHotelTime(checkOutTime),
    resolvedBranding: resolved,
    scopedRawBranding: isSecondary ? branding : null,
    branding: {
      invoice_footer: resolved.invoice_footer,
      signature_url: resolved.signature_url,
      signatory_designation: resolved.signatory_designation,
    },
  };
}

function randomToken(): string {
  // 32 hex chars, sufficient entropy for an unguessable share link
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function ensurePortalToken(supabaseAdmin: any, bookingId: string): Promise<string> {
  const { data: existing } = await supabaseAdmin
    .from("booking_tokens")
    .select("token, expires_at, revoked_at")
    .eq("booking_id", bookingId)
    .is("revoked_at", null)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  const now = Date.now();
  const stillValid =
    existing && !(existing as any).revoked_at &&
    (!(existing as any).expires_at || new Date((existing as any).expires_at).getTime() > now);
  if (stillValid) return (existing as any).token;

  // booking_tokens.user_id is NOT NULL — copy the booking's owner so public
  // lookups (mobile / reference search) can mint a token without an auth session.
  const { data: bRow, error: bErr } = await supabaseAdmin
    .from("bookings")
    .select("user_id")
    .eq("id", bookingId)
    .maybeSingle();
  if (bErr) throw bErr;
  const ownerUserId = (bRow as any)?.user_id ?? null;
  if (!ownerUserId) {
    throw new Error("This booking is missing an owner and cannot be shared via portal. Ask an admin to assign it.");
  }

  const token = randomToken();
  const expires_at = new Date(now + TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const { error } = await supabaseAdmin.from("booking_tokens").insert({
    booking_id: bookingId,
    token,
    scope: "pay",
    expires_at,
    user_id: ownerUserId,
  } as any);
  if (error) throw error;
  return token;
}

// ---------------------------------------------------------------------------
// issueBookingToken (auth)
// ---------------------------------------------------------------------------
export const issueBookingToken = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => z.object({ booking_id: z.string().uuid() }).parse(input))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;

    // Reuse an existing non-revoked, non-expired token if present
    const { data: existing } = await supabase
      .from("booking_tokens" as any)
      .select("token, expires_at, revoked_at")
      .eq("booking_id", data.booking_id)
      .is("revoked_at", null)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    const now = Date.now();
    const stillValid =
      existing && !(existing as any).revoked_at &&
      (!(existing as any).expires_at || new Date((existing as any).expires_at).getTime() > now);
    if (stillValid) return { token: (existing as any).token };

    const token = randomToken();
    const expires_at = new Date(now + TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString();
    const { error } = await supabase.from("booking_tokens" as any).insert({
      booking_id: data.booking_id,
      token,
      scope: "pay",
      expires_at,
      user_id: userId,
    } as any);
    if (error) throw error;
    return { token };
  });

export const PORTAL_LOOKUP_ALLOWED_STATUSES = [
  "Pending",
  "Confirmed",
  "Advance Paid",
  "Full Paid",
  "Checked-In",
  "Draft",
  "Cancelled",
  "Checked-Out",
] as const;

export interface PortalRefundEntry {
  amount: number;
  mode: string;
  reference: string | null;
  timestamp: string;
}

export interface PortalRefundSummary {
  status: "Processed" | "Partially Processed" | "Pending" | "None";
  totalRefunded: number;
  pendingRefundAmount: number;
  entries: PortalRefundEntry[];
}

/**
 * Pure, guest-safe refund summary from `booking_payments` rows.
 * Never exposes internal staff notes, collector IDs, or raw gateway payloads.
 */
export function summarizePortalRefunds(
  paymentRows: Array<{
    amount?: number | null;
    is_refund?: boolean | null;
    payment_mode?: string | null;
    razorpay_method?: string | null;
    razorpay_payment_id?: string | null;
    utr?: string | null;
    occurred_at?: string | null;
    created_at?: string | null;
  }>,
  opts: { isCancelled: boolean; balanceDue: number; advancePaid: number; payable: number },
): PortalRefundSummary {
  const entries: PortalRefundEntry[] = (paymentRows ?? [])
    .filter((p) => Boolean(p?.is_refund) || Number(p?.amount ?? 0) < 0)
    .map((p) => {
      const amount = Math.round(Math.abs(Number(p.amount ?? 0)) * 100) / 100;
      const mode = String(p.payment_mode || p.razorpay_method || "Refund").trim() || "Refund";
      const refRaw = p.utr || p.razorpay_payment_id || null;
      const reference = refRaw ? String(refRaw).trim() : null;
      const timestamp = String(p.occurred_at || p.created_at || "");
      return { amount, mode, reference, timestamp };
    })
    .filter((e) => e.amount > 0);

  const totalRefunded = Math.round(entries.reduce((s, e) => s + e.amount, 0) * 100) / 100;
  const hasOverpayment = opts.balanceDue < 0 || opts.advancePaid > opts.payable;
  const stillOwedRefund = hasOverpayment || (opts.isCancelled && opts.advancePaid > 0);
  const pendingRefundAmount = stillOwedRefund
    ? opts.isCancelled
      ? Math.max(0, Math.round(opts.advancePaid * 100) / 100)
      : Math.round(
          Math.max(Math.max(0, -opts.balanceDue), Math.max(0, opts.advancePaid - opts.payable)) *
            100,
        ) / 100
    : 0;
  const status: PortalRefundSummary["status"] =
    entries.length > 0
      ? stillOwedRefund
        ? "Partially Processed"
        : "Processed"
      : stillOwedRefund
        ? "Pending"
        : "None";

  return { status, totalRefunded, pendingRefundAmount, entries };
}

const PORTAL_LOOKUP_WINDOW_MS = 15 * 60 * 1000;
const PORTAL_LOOKUP_MAX_ATTEMPTS = 10;
const portalLookupAttempts = new Map<string, number[]>();

export function resetPortalLookupRateLimitForTests(): void {
  portalLookupAttempts.clear();
}

export function assertPortalLookupRateLimit(
  clientKey: string,
  nowMs: number = Date.now(),
  maxAttempts: number = PORTAL_LOOKUP_MAX_ATTEMPTS,
): void {
  const key = (clientKey || "anonymous").trim().toLowerCase() || "anonymous";
  const cutoff = nowMs - PORTAL_LOOKUP_WINDOW_MS;
  const recent = (portalLookupAttempts.get(key) ?? []).filter((ts) => ts > cutoff);
  if (recent.length >= maxAttempts) {
    portalLookupAttempts.set(key, recent);
    throw new Error("Too many lookup attempts. Please wait a few minutes and try again.");
  }
  recent.push(nowMs);
  portalLookupAttempts.set(key, recent);
  if (portalLookupAttempts.size > 5000) {
    for (const [k, list] of portalLookupAttempts) {
      if (list.every((ts) => ts <= cutoff)) portalLookupAttempts.delete(k);
    }
  }
}

export async function consumeSharedPortalLookupRateLimit(
  supabaseAdmin: any,
  clientKey: string,
  nowMs: number = Date.now(),
): Promise<void> {
  const key = (clientKey || "anonymous").trim().toLowerCase() || "anonymous";
  if (typeof supabaseAdmin?.rpc === "function") {
    const { data, error } = await supabaseAdmin.rpc("consume_portal_lookup_attempt", {
      p_client_key: key,
      p_window_minutes: 15,
      p_max_attempts: PORTAL_LOOKUP_MAX_ATTEMPTS,
    });
    if (!error) {
      if (data && data.allowed === false) {
        throw new Error("Too many lookup attempts. Please wait a few minutes and try again.");
      }
      return;
    }
    // Only fall back to isolate-local limiter if migration 0103 RPC is not yet deployed (PGRST202).
    if (error.code !== "PGRST202") {
      throw error;
    }
  }
  assertPortalLookupRateLimit(key, nowMs);
}

export async function executeLookupPortalToken(
  supabaseAdmin: any,
  data: { reference?: string; phone?: string; query?: string },
  opts?: { clientKey?: string; nowMs?: number },
) {
  if (opts?.clientKey !== undefined) {
    await consumeSharedPortalLookupRateLimit(supabaseAdmin, opts.clientKey, opts.nowMs);
  }
  const raw = (data.query || data.reference || data.phone || "").trim();
  const NOT_FOUND = "We could not find a booking matching those details.";
  if (!raw) throw new Error("Please enter your booking reference or mobile number.");

  const tokenFromUrl = raw.replace(/^.*\/portal\//i, "").replace(/^.*\/(?=[a-f0-9]{16,})/i, "").split(/[?#]/)[0].trim();
  if (/^[a-f0-9]{16,64}$/i.test(tokenFromUrl)) {
    const { data: tok } = await supabaseAdmin
      .from("booking_tokens")
      .select("token, expires_at, revoked_at")
      .eq("token", tokenFromUrl)
      .maybeSingle();
    if (!tok || (tok as any).revoked_at || ((tok as any).expires_at && new Date((tok as any).expires_at).getTime() < Date.now())) {
      throw new Error(NOT_FOUND);
    }
    return { token: (tok as any).token, matches: [] };
  }

  const phoneDigits = raw.replace(/\D/g, "");
  const looksLikePhone = phoneDigits.length >= 6 && phoneDigits.length >= raw.replace(/[^a-z0-9]/gi, "").length - 2;

  if (looksLikePhone) {
    const last10 = phoneDigits.slice(-10);
    if (last10.length < 10) throw new Error(NOT_FOUND);
    const phoneVariants = [last10, `+91${last10}`, `91${last10}`, `0${last10}`];
    const phoneOrFilter = [...phoneVariants.map((v) => `phone.eq.${v}`), `phone.ilike.%${last10}`].join(",");
    const { data: rows, error } = await supabaseAdmin
      .from("bookings")
      .select("id, booking_reference, guest_name, phone, check_in, check_out, room_details, guests, amount, status, created_at")
      .in("status", [...PORTAL_LOOKUP_ALLOWED_STATUSES])
      .is("deleted_at", null)
      .or(phoneOrFilter)
      .order("check_in", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(30);
    if (error) throw error;
    const matches = (rows ?? []).filter((b: any) => String(b.phone ?? "").replace(/\D/g, "").slice(-10) === last10);
    if (matches.length === 0) throw new Error(NOT_FOUND);
    const withTokens = await Promise.all(matches.map(async (b: any) => ({
      token: await ensurePortalToken(supabaseAdmin, b.id),
      reference: b.booking_reference,
      guestName: b.guest_name,
      checkIn: b.check_in,
      checkOut: b.check_out,
      roomType: b.room_details ?? "",
      guests: Number(b.guests ?? 0),
      amount: Number(b.amount ?? 0),
      status: b.status,
    })));
    if (withTokens.length === 1) return { token: withTokens[0].token, matches: [] };
    return { token: null, matches: withTokens };
  }

  // Exact booking reference (case-insensitive) against allowed statuses
  const refTrim = raw.toUpperCase();
  const { data: b, error } = await supabaseAdmin
    .from("bookings")
    .select("id, status")
    .ilike("booking_reference", refTrim)
    .in("status", [...PORTAL_LOOKUP_ALLOWED_STATUSES])
    .is("deleted_at", null)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  if (!b) throw new Error(NOT_FOUND);
  return { token: await ensurePortalToken(supabaseAdmin, (b as any).id), matches: [] };
}

// ---------------------------------------------------------------------------
// lookupPortalToken (public) — guest self-service "Find my booking"
// Accepts: full URL/token, booking reference, or 10-digit mobile number.
// Broad guest-name search is intentionally disabled for guest privacy.
// ---------------------------------------------------------------------------
export const lookupPortalToken = createServerFn({ method: "POST" })
  .inputValidator((input) =>
    z.object({
      reference: z.string().min(3).max(128).optional().or(z.literal("")),
      phone: z.string().min(6).max(32).optional().or(z.literal("")),
      query: z.string().min(3).max(256).optional().or(z.literal("")),
    }).parse(input),
  )
  .handler(async ({ data }) => {
    const { getRequestHeader } = await import("@tanstack/react-start/server");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const clientIp =
      getRequestHeader("cf-connecting-ip") ||
      getRequestHeader("x-forwarded-for")?.split(",")[0]?.trim() ||
      "anonymous";
    return executeLookupPortalToken(supabaseAdmin, data, { clientKey: clientIp });
  });

// ---------------------------------------------------------------------------
// getPortalBooking (public) — admin-elevated, but ONLY returns guest-safe fields
// ---------------------------------------------------------------------------
export const getPortalBooking = createServerFn({ method: "POST" })
  .inputValidator((input) => z.object({ token: z.string().min(6).max(128) }).parse(input))
  .handler(async ({ data }) => {
    // UAT-030 — accepts token OR booking_reference. See resolvePortalRef.
    const { supabaseAdmin, booking: bookingLite, token: resolvedToken } =
      await resolvePortalRef(data.token);

    // Best-effort last-accessed touch (only when a token row exists).
    await supabaseAdmin
      .from("booking_tokens")
      .update({ last_accessed_at: new Date().toISOString() } as any)
      .eq("token", resolvedToken);

    const { data: b, error: bErr } = await supabaseAdmin
      .from("bookings")
      .select(
        "id, property_id, customer_id, booking_reference, guest_name, phone, email, check_in, check_out, room_details, guests, amount, advance_paid, subtotal, taxes, tax_rate, taxes_included, total_override, part_payment_type, part_payment_value, status, allow_full_payment, allow_part_payment, allow_pay_at_hotel, expected_arrival_at, expected_departure_at, emergency_contact_name, emergency_contact_phone, special_requests",
      )
      .eq("id", (bookingLite as any).id)
      .maybeSingle();
    if (bErr) throw bErr;
    if (!b) throw new Error("Booking not found");

    // Emergency contact lives on the customer record (single source of truth).
    // Fallback to legacy booking-level value if customer not yet linked / not set.
    let ecName = "";
    let ecPhone = "";
    if ((b as any).customer_id) {
      const { data: cust } = await supabaseAdmin
        .from("customers")
        .select("emergency_contact_name, emergency_contact_phone")
        .eq("id", (b as any).customer_id)
        .maybeSingle();
      ecName = (cust as any)?.emergency_contact_name ?? "";
      ecPhone = (cust as any)?.emergency_contact_phone ?? "";
    }
    if (!ecName) ecName = (b as any).emergency_contact_name ?? "";
    if (!ecPhone) ecPhone = (b as any).emergency_contact_phone ?? "";

    // Pull in-house charges (full breakdown incl. SAC 996331 Food GST split) + total
    const { data: chargeRows } = await supabaseAdmin
      .from("booking_charges")
      .select("id, category, other_description, quantity, unit_price, amount, sac_code, tax_rate, taxable_amount, tax_amount, occurred_at")
      .eq("booking_id", (b as any).id)
      .order("occurred_at", { ascending: true });
    const charges = (chargeRows ?? []).map((r: any) => {
      const amt = Number(r.amount ?? 0);
      const taxAmt = Number(r.tax_amount ?? 0);
      const taxableAmt = r.taxable_amount != null ? Number(r.taxable_amount) : Math.max(0, amt - taxAmt);
      return {
        id: r.id,
        category: r.category,
        description: r.other_description ?? "",
        quantity: Number(r.quantity ?? 1),
        unitPrice: Number(r.unit_price ?? 0),
        amount: amt,
        sacCode: r.sac_code ?? null,
        taxRate: Number(r.tax_rate ?? 0),
        taxableAmount: taxableAmt,
        taxAmount: taxAmt,
      };
    });
    const chargesTotal = charges.reduce((s: number, r: any) => s + r.amount, 0);
    const chargesTaxableTotal = charges.reduce((s: number, r: any) => s + (r.taxAmount > 0 ? r.taxableAmount : r.amount), 0);
    const chargeTaxesTotal = charges.reduce((s: number, r: any) => s + r.taxAmount, 0);

    // Assigned room numbers (active segments only — exclude vacated/transferred rooms)
    let roomNumbers: string[] = [];
    try {
      const { data: asgn } = await supabaseAdmin
        .from("booking_room_assignments")
        .select("rooms ( room_number )")
        .eq("booking_id", (b as any).id)
        .is("ended_reason", null);
      roomNumbers = Array.from(
        new Set(
          ((asgn as any[]) ?? [])
            .map((a) => String(a?.rooms?.room_number ?? "").trim())
            .filter(Boolean)
        )
      );
    } catch { /* ignore */ }
    const roomNumber = roomNumbers[0] ?? "";

    // Booking line items — pull the full extras schema so we can itemise
    // Early Check-in / Late Check-out / Extra Adults / Drivers / Pet on the
    // Guest Portal. Mirrors what the shared Pricing Engine computes for the
    // Booking / Quote surfaces (src/lib/pricing.ts) so the portal reads the
    // same numbers the guest was invoiced.
    const { data: itemRows } = await supabaseAdmin
      .from("booking_items")
      .select("*")
      .eq("booking_id", (b as any).id);
    const rows = ((itemRows ?? []) as any[]).filter((row) => row.item_status !== "Removed" && row.item_status !== "Cancelled");

    const stayPricing = computePricing(rows.map(rowToLineItem), 0, Number((b as any).tax_rate) || 0);
    const additionalLineItems = stayPricing.additionalLineItems;
    const roomCharges = stayPricing.mainStayCharges;

    // UAT-045: Aggregate all stay items into a single room summary so
    // multi-type bookings (e.g. "Oak Room × 5, Mapple Room × 1") match
    // what the Booking Detail and Shared Booking Image already show.
    const typeAgg = new Map<string, number>();
    for (const r of rows) {
      const label = String(r.room_type ?? "").trim();
      if (!label) continue;
      const qty = Math.max(1, Number(r.rooms) || 1);
      typeAgg.set(label, (typeAgg.get(label) ?? 0) + qty);
    }
    const roomSummary = typeAgg.size > 0
      ? Array.from(typeAgg.entries()).map(([t, q]) => `${t} × ${q}`).join(", ")
      : ((b as any).room_details ?? "");

    const total = Number((b as any).amount) || 0;
    const subtotal = Number((b as any).subtotal) || 0;
    const taxes = Number((b as any).taxes) || 0;
    const taxRate = Number((b as any).tax_rate) || 0;
    const taxesIncluded = !!(b as any).taxes_included;
    const advance = Number((b as any).advance_paid) || 0;
    const payable = total + chargesTotal;
    const isClosedOrDeleted =
      (b as any).status === "Cancelled" ||
      (b as any).status === "No-Show" ||
      Boolean((b as any).deleted_at);
    const balance = isClosedOrDeleted ? 0 : Math.max(0, payable - advance);
    const additionalStay = additionalLineItems.reduce((s, x) => s + x.value, 0);
    const itemsTotal = rows.reduce((s: number, r: any) => s + Number(r.subtotal || 0), 0);
    const discount = Math.max(0, itemsTotal - subtotal);

    let minPartPayment = 0;
    const ptype = (b as any).part_payment_type as string | null;
    const pval = Number((b as any).part_payment_value) || 0;
    if (ptype === "fixed") minPartPayment = pval;
    else if (ptype === "percent") minPartPayment = Math.round((payable * pval) / 100);

    const propertyId = ((b as any).property_id as string | null) || DEFAULT_PROPERTY_ID;
    const [presentation, propRes, payRes] = await Promise.all([
      getPortalPresentationSettings(supabaseAdmin, propertyId),
      supabaseAdmin
        .from("properties" as any)
        .select("*")
        .eq("id", propertyId)
        .maybeSingle(),
      supabaseAdmin
        .from("booking_payments" as any)
        .select("id, amount, is_refund, payment_mode, razorpay_method, razorpay_payment_id, utr, occurred_at, created_at")
        .eq("booking_id", (b as any).id)
        .order("occurred_at", { ascending: false }),
    ]);
    const refunds = summarizePortalRefunds((payRes?.data ?? []) as any[], {
      isCancelled: (b as any).status === "Cancelled",
      balanceDue: balance,
      advancePaid: advance,
      payable,
    });
    const propRow = (propRes?.data ?? null) as PropertyBrandingRecord | null;
    const mergedIdentity = mergePropertyBranding(
      presentation.resolvedBranding,
      propRow,
      propertyId,
      presentation.scopedRawBranding,
    );
    const fallbackPhone = propertyId === DEFAULT_PROPERTY_ID ? DEFAULT_RECEPTION_PHONE : "";
    const property = {
      id: propertyId,
      name: (propRow?.name || mergedIdentity.name || getPropertyDisplayName(propertyId)).trim(),
      address: (propRow?.address || mergedIdentity.address || "").trim(),
      phone: (propRow?.phone || mergedIdentity.phone || fallbackPhone).trim(),
      whatsappPhone: (mergedIdentity.whatsapp_phone || propRow?.phone || mergedIdentity.phone || fallbackPhone).trim(),
      email: (propRow?.email || mergedIdentity.email || "").trim(),
      gstin: (propRow?.gstin || mergedIdentity.gstin || "").trim(),
      website: (mergedIdentity.website || "").trim(),
      logoUrl: (mergedIdentity.logo_url || "").trim(),
      portalTitle: (mergedIdentity.portal_title || "").trim(),
      welcomeMessage: (mergedIdentity.welcome_message || "").trim(),
    };

    return {
      bookingId: (b as any).id,
      propertyId,
      property,
      reference: (b as any).booking_reference,
      guestName: (b as any).guest_name,
      phone: (b as any).phone ?? "",
      email: (b as any).email ?? "",
      checkIn: (b as any).check_in,
      checkOut: (b as any).check_out,
      roomType: roomSummary,
      roomNumber,
      roomNumbers,
      guests: aggregateGuests(rows, b as any).guests,
      adults: aggregateGuests(rows, b as any).adults,
      children: aggregateGuests(rows, b as any).children,
      breakfastIncluded: false,
      totalAmount: total,
      // Detailed breakdown
      subtotal,
      taxes,
      taxRate,
      taxesIncluded,
      roomCharges,
      additionalStay,
      additionalLineItems,
      discount,
      discountPercent: discountPercentage(discount, itemsTotal),
      chargesTotal,
      chargesTaxableTotal,
      chargeTaxesTotal,
      charges,
      payable,
      advancePaid: advance,
      balanceDue: balance,
      minPartPayment,
      status: (b as any).status,
      allowFullPayment: (b as any).allow_full_payment !== false,
      allowPartPayment: (b as any).allow_part_payment !== false,
      allowPayAtHotel: (b as any).allow_pay_at_hotel !== false,
      defaultPartPercent: ptype === "percent" ? pval : 0,
      expectedArrivalAt: (b as any).expected_arrival_at ?? null,
      expectedDepartureAt: (b as any).expected_departure_at ?? null,
      emergencyContactName: ecName,
      emergencyContactPhone: ecPhone,
      specialRequests: (b as any).special_requests ?? "",
      checkInTime: presentation.checkInTime,
      checkOutTime: presentation.checkOutTime,
      refunds,
    };
  });

// ---------------------------------------------------------------------------
// updateGuestPortalDetails (public) — guest updates their own fields via token
// ---------------------------------------------------------------------------
export const updateGuestPortalDetails = createServerFn({ method: "POST" })
  .inputValidator((input) =>
    z.object({
      token: z.string().min(8).max(128),
      guest_name: z.string().trim().min(1).max(120).optional(),
      phone: z.string().trim().regex(/^\+[1-9]\d{7,14}$/, "Please enter a valid phone number in international format.").optional(),
      email: z.string().trim().email().max(255).optional().or(z.literal("")),
      expected_arrival_at: z.string().datetime().optional().or(z.literal("")),
      expected_departure_at: z.string().datetime().optional().or(z.literal("")),
      emergency_contact_name: z.string().trim().max(120).optional().or(z.literal("")),
      emergency_contact_phone: z.string().trim().regex(/^(\+[1-9]\d{7,14})?$/, "Please enter a valid phone number in international format.").optional().or(z.literal("")),
      special_requests: z.string().trim().max(2000).optional().or(z.literal("")),
    }).parse(input),
  )
  .handler(async ({ data }) => {
    // UAT-030 — resolves token OR booking_reference.
    const { supabaseAdmin, booking: tokBooking } = await resolvePortalRef(data.token);
    const customerId = (tokBooking as any)?.customer_id ?? null;
    const bookingId = (tokBooking as any).id as string;

    const patch: Record<string, any> = {};
    const customerPatch: Record<string, any> = {};
    const changes: string[] = [];
    if (data.guest_name !== undefined) { patch.guest_name = data.guest_name; customerPatch.guest_name = data.guest_name; changes.push("Name"); }
    if (data.phone !== undefined) { patch.phone = data.phone; customerPatch.phone = data.phone; changes.push("Mobile"); }
    if (data.email !== undefined) { patch.email = data.email || null; customerPatch.email = data.email || null; changes.push("Email"); }
    if (data.expected_arrival_at !== undefined) {
      patch.expected_arrival_at = data.expected_arrival_at || null;
      changes.push("Expected Arrival");
    }
    if (data.expected_departure_at !== undefined) {
      patch.expected_departure_at = data.expected_departure_at || null;
      changes.push("Expected Departure");
    }
    if (data.emergency_contact_name !== undefined) {
      // Source of truth is customers; keep booking column in sync for backward compatibility.
      customerPatch.emergency_contact_name = data.emergency_contact_name || null;
      patch.emergency_contact_name = data.emergency_contact_name || null;
      changes.push("Emergency Contact Name");
    }
    if (data.emergency_contact_phone !== undefined) {
      customerPatch.emergency_contact_phone = data.emergency_contact_phone || null;
      patch.emergency_contact_phone = data.emergency_contact_phone || null;
      changes.push("Emergency Contact Mobile");
    }
    if (data.special_requests !== undefined) {
      patch.special_requests = data.special_requests || null;
      changes.push("Special Requests");
    }
    if (Object.keys(patch).length === 0 && Object.keys(customerPatch).length === 0) return { ok: true };

    if (Object.keys(patch).length > 0) {
      const { error: upErr } = await supabaseAdmin
        .from("bookings")
        .update(patch as any)
        .eq("id", bookingId);
      if (upErr) throw upErr;
    }

    // Expected Arrival / Departure from Guest Portal:
    // Decoupled from automatic folio charges — save requested time and route to
    // Front Office Service Desk for 1-click staff approval (Standard / Custom / Waived).
    if (data.expected_arrival_at !== undefined || data.expected_departure_at !== undefined) {
      const { data: bookingMeta } = await supabaseAdmin
        .from("bookings")
        .select("id, property_id, user_id, customer_id, booking_reference, guest_name, room_id")
        .eq("id", bookingId)
        .maybeSingle();

      if (bookingMeta) {
        const propertyId = String((bookingMeta as any).property_id || DEFAULT_PROPERTY_ID);
        const [{ DEFAULT_OPS }, { scopedSettingKey }, expectedTimes, { buildEarlyLateApprovalTicketDescription }, { computeSlaDueAt }, { buildServiceRequestNotificationPayload }] =
          await Promise.all([
            import("@/lib/app-settings-api"),
            import("@/lib/property-domain"),
            import("@/lib/expected-times"),
            import("@/lib/early-late-approval"),
            import("@/lib/guest-service-desk"),
            import("@/lib/notification-engine"),
          ]);

        const [{ data: opsRow }, { data: roomAssign }, { data: directRoom }, { data: itemRows }] = await Promise.all([
          supabaseAdmin
            .from("app_settings" as any)
            .select("value")
            .eq("key", scopedSettingKey("ops", propertyId))
            .maybeSingle(),
          supabaseAdmin
            .from("booking_room_assignments" as any)
            .select("rooms(room_number)")
            .eq("booking_id", bookingId)
            .is("ended_reason", null)
            .limit(1)
            .maybeSingle(),
          (bookingMeta as any).room_id
            ? supabaseAdmin
                .from("rooms" as any)
                .select("room_number")
                .eq("id", (bookingMeta as any).room_id)
                .maybeSingle()
            : Promise.resolve({ data: null }),
          supabaseAdmin
            .from("booking_items" as any)
            .select("rate")
            .eq("booking_id", bookingId)
            .neq("item_status", "Removed")
            .limit(1),
        ]);

        const ops = { ...DEFAULT_OPS, ...((opsRow as any)?.value ?? {}) };
        const fallbackRate = Number((itemRows as any)?.[0]?.rate ?? 0) || 0;
        const assignedRoomField = (roomAssign as any)?.rooms;
        const assignedRoomNumber = Array.isArray(assignedRoomField)
          ? assignedRoomField[0]?.room_number
          : assignedRoomField?.room_number;
        const roomNumber = String(assignedRoomNumber || (directRoom as any)?.room_number || "").trim();
        const guestName = String((bookingMeta as any).guest_name ?? "Guest");
        const bookingReference = String((bookingMeta as any).booking_reference ?? "");

        let ownerUserId: string | null = (bookingMeta as any).user_id ?? null;
        if (!ownerUserId) {
          const { data: adminRole } = await supabaseAdmin
            .from("user_roles")
            .select("user_id")
            .in("role", ["admin", "owner", "fo_staff"])
            .limit(1)
            .maybeSingle();
          ownerUserId = (adminRole as any)?.user_id ?? null;
        }

        const pendingWindows: Array<{
          kind: "early_check_in" | "late_checkout";
          expectedIso: string;
          standardFee: number;
          label: string;
        }> = [];

        if (data.expected_arrival_at) {
          const hhmm = expectedTimes.hhmmFromISO(data.expected_arrival_at);
          const win = expectedTimes.resolveEarlyCheckInWindow(
            hhmm,
            ops.check_in_time || DEFAULT_OPS.check_in_time,
            ops.early_check_in_rates ?? DEFAULT_OPS.early_check_in_rates,
          );
          if (win) {
            pendingWindows.push({
              kind: "early_check_in",
              expectedIso: data.expected_arrival_at,
              standardFee: expectedTimes.windowFee(win, fallbackRate),
              label: `Early Check-in (${expectedTimes.to12h(hhmm)})`,
            });
          }
        }

        if (data.expected_departure_at) {
          const hhmm = expectedTimes.hhmmFromISO(data.expected_departure_at);
          const win = expectedTimes.resolveLateCheckOutWindow(
            hhmm,
            ops.check_out_time || DEFAULT_OPS.check_out_time,
            ops.late_check_out_rates ?? DEFAULT_OPS.late_check_out_rates,
          );
          if (win) {
            pendingWindows.push({
              kind: "late_checkout",
              expectedIso: data.expected_departure_at,
              standardFee: expectedTimes.windowFee(win, fallbackRate),
              label: `Late Check-out (${expectedTimes.to12h(hhmm)})`,
            });
          }
        }

        for (const pw of pendingWindows) {
          if (!ownerUserId) break;
          const ticket = buildEarlyLateApprovalTicketDescription({
            kind: pw.kind,
            bookingId,
            bookingReference,
            guestName,
            roomNumber,
            expectedIso: pw.expectedIso,
            standardFee: pw.standardFee,
          });
          const slaDueAt = computeSlaDueAt(15);
          const baseRow: Record<string, any> = {
            user_id: ownerUserId,
            property_id: propertyId,
            complaint_type: "General",
            booking_id: bookingId,
            customer_id: (bookingMeta as any).customer_id ?? null,
            category: ticket.category,
            priority: "High",
            status: "Open",
            entered_by_name: `${guestName} (Guest Portal)`,
            description: ticket.description,
            issue_type: "Guest Complaint",
            guest_impacted: true,
          };
          let insertedId: string | null = null;
          const insRes = await supabaseAdmin
            .from("complaints" as any)
            .insert({ ...baseRow, sla_minutes: 15, sla_due_at: slaDueAt, request_source: "guest_portal" } as any)
            .select("id")
            .single();
          if (insRes.error && (insRes.error as any).code === "42703") {
            const retry = await supabaseAdmin.from("complaints" as any).insert(baseRow as any).select("id").single();
            if (!retry.error) insertedId = (retry.data as any)?.id ?? null;
          } else if (!insRes.error) {
            insertedId = (insRes.data as any)?.id ?? null;
          }

          try {
            const evt = buildServiceRequestNotificationPayload({
              id: insertedId,
              roomNumber: roomNumber || bookingReference || "Booking",
              label: `${pw.label} Approval`,
              quantity: 1,
              department: "Front Desk",
              slaMinutes: 15,
              slaDueAt,
              requestSource: "guest_portal",
              serviceTable: "complaints",
              propertyId,
            });
            await supabaseAdmin.from("notifications" as any).insert({
              type: evt.type,
              title: evt.title,
              body: evt.body,
              entity_type: evt.entity_type,
              entity_id: evt.entity_id,
              entity_reference: evt.entity_reference,
              priority: evt.priority,
              audience_role: evt.audience_role,
              user_id: evt.user_id,
              property_id: evt.propertyId ?? propertyId,
              metadata: evt.metadata,
            } as any);
          } catch {
            // Non-blocking notification failure
          }
        }
      }
    }


    if (customerId && Object.keys(customerPatch).length > 0) {
      // Don't overwrite customer name/phone/email if they're empty strings (already covered) — patch only sent fields.
      const { error: custErr } = await supabaseAdmin
        .from("customers")
        .update(customerPatch as any)
        .eq("id", customerId);
      if (custErr) throw custErr;
    }

    await supabaseAdmin.from("booking_activities" as any).insert({
      booking_id: bookingId,
      actor_name: "Guest (Portal)",
      actor_role: "guest",
      action: "note",
      notes: `Guest updated: ${changes.join(", ")}`,
      metadata: patch,
    } as any);
    return { ok: true };
  });

// ---------------------------------------------------------------------------
// createRazorpayOrder (public)
//
// - Validates the portal token and computes the true payable balance server-side
//   (never trusts the client amount — clamped to the balance).
// - Reuses an existing OPEN razorpay_orders row for the same booking + intent
//   + amount when present, so a browser refresh / retry doesn't spawn duplicate
//   Razorpay orders. This is Razorpay's recommended one-open-order-per-intent
//   pattern.
// - Persists every order in `razorpay_orders` for reconciliation.
// ---------------------------------------------------------------------------
export function assertPortalOrderAmountPolicy(params: {
  intent: "full" | "part";
  amountPaise: number;
  balancePaise: number;
  payablePaise: number;
  allowFullPayment: boolean;
  allowPartPayment: boolean;
  partPaymentType?: string | null;
  partPaymentValue?: number | null;
}) {
  const {
    intent,
    amountPaise,
    balancePaise,
    payablePaise,
    allowFullPayment,
    allowPartPayment,
    partPaymentType,
    partPaymentValue,
  } = params;
  if (intent === "full") {
    if (!allowFullPayment) throw new Error("Full payment is not enabled for this booking.");
    if (amountPaise < balancePaise) throw new Error("Full payment must cover the full balance due.");
    return;
  }
  if (!allowPartPayment) throw new Error("Part payment is not enabled for this booking.");
  const ptype = partPaymentType ?? "percent";
  const pval = Number(partPaymentValue ?? 25);
  const rawMinPaise =
    ptype === "percent" ? Math.round((payablePaise * pval) / 100) : Math.round(pval * 100);
  const minPartPaise = Math.min(balancePaise, Math.max(100, rawMinPaise));
  if (amountPaise < minPartPaise) {
    throw new Error(`Minimum part payment is ₹${(minPartPaise / 100).toFixed(2)}.`);
  }
}

export const createRazorpayOrder = createServerFn({ method: "POST" })
  .inputValidator((input) =>
    z
      .object({
        token: z.string().min(8).max(128),
        amount: z.number().positive().max(10_000_000),
        intent: z.enum(["full", "part"]),
      })
      .parse(input),
  )
  .handler(async ({ data }) => {
    const keyId = process.env.RAZORPAY_KEY_ID;
    const keySecret = process.env.RAZORPAY_KEY_SECRET;
    if (!keyId || !keySecret) throw new Error("Razorpay is not configured");

    // UAT-030 — resolves token OR booking_reference to the underlying
    // booking. `resolvedToken` is the internal token we key razorpay_orders
    // rows on so webhook reconciliation still works.
    const { supabaseAdmin, booking: bLite, token: resolvedToken } =
      await resolvePortalRef(data.token);
    const { data: b } = await supabaseAdmin
      .from("bookings")
      .select("id, property_id, amount, advance_paid, booking_reference, guest_name, phone, status, deleted_at, allow_full_payment, allow_part_payment, part_payment_type, part_payment_value")
      .eq("id", (bLite as any).id)
      .maybeSingle();
    if (!b) throw new Error("Booking not found");
    const orderPropertyId = ((b as any).property_id as string | null) || DEFAULT_PROPERTY_ID;
    const { data: orderProp } = await supabaseAdmin
      .from("properties" as any)
      .select("name")
      .eq("id", orderPropertyId)
      .maybeSingle();
    const propertyName = ((orderProp as any)?.name as string | undefined)?.trim() || getPropertyDisplayName(orderPropertyId);
    if ((b as any).status === "Cancelled" || (b as any).status === "No-Show" || Boolean((b as any).deleted_at)) {
      throw new Error("This booking is closed. Please contact reception.");
    }

    const { data: chargeRows } = await supabaseAdmin
      .from("booking_charges").select("amount").eq("booking_id", (b as any).id);
    const chargesTotal = (chargeRows ?? []).reduce((s: number, r: any) => s + Number(r.amount || 0), 0);

    const payable = Number((b as any).amount) + chargesTotal;
    const payablePaise = Math.max(0, Math.round(payable * 100));
    // Work in paise from here on. Client amounts like ₹0.25 (25% of ₹1) must
    // survive without being floored to zero. UAT-025.
    const balancePaise = Math.max(0, payablePaise - Math.round(Number((b as any).advance_paid || 0) * 100));
    if (balancePaise <= 0) throw new Error("No balance due on this booking");
    const requestedPaise = Math.round(Number(data.amount) * 100);
    const amountPaise = Math.min(balancePaise, requestedPaise);
    if (amountPaise <= 0) throw new Error("Amount must be greater than zero");
    // Razorpay INR minimum order value is 100 paise (₹1). Anything below is
    // rejected with BAD_REQUEST_ERROR; surface a clear message instead of
    // the generic "Could not initiate payment".
    if (amountPaise < 100) throw new Error("Minimum payable amount is ₹1. Please enter a higher amount.");
    assertPortalOrderAmountPolicy({
      intent: data.intent,
      amountPaise,
      balancePaise,
      payablePaise,
      allowFullPayment: (b as any).allow_full_payment !== false,
      allowPartPayment: (b as any).allow_part_payment !== false,
      partPaymentType: (b as any).part_payment_type ?? "percent",
      partPaymentValue: (b as any).part_payment_value ?? 25,
    });
    const amount = amountPaise / 100;

    // Reuse an existing OPEN order for the same booking + intent + amount.
    const { data: reusable } = await supabaseAdmin
      .from("razorpay_orders")
      .select("order_id, amount_paise, currency, status")
      .eq("booking_id", (b as any).id)
      .eq("intent", data.intent)
      .eq("amount_paise", amountPaise)
      .in("status", ["created", "attempted"])
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    let orderId: string;
    let orderAmount: number;
    let orderCurrency: string;

    if (reusable) {
      orderId = (reusable as any).order_id;
      orderAmount = Number((reusable as any).amount_paise);
      orderCurrency = (reusable as any).currency ?? "INR";
    } else {
      const receipt = `bk_${(b as any).booking_reference || (b as any).id}_${Date.now().toString(36)}`.slice(0, 40);
      const orderNotes = {
        booking_id: (b as any).id,
        booking_reference: (b as any).booking_reference,
        intent: data.intent,
        token: resolvedToken,
      };
      const res = await fetch("https://api.razorpay.com/v1/orders", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Basic " + btoa(`${keyId}:${keySecret}`),
        },
        body: JSON.stringify({
          amount: amountPaise,
          currency: "INR",
          receipt,
          notes: orderNotes,
        }),
      });
      if (!res.ok) {
        const txt = await res.text();
        console.error("Razorpay order error:", res.status, txt);
        throw new Error("Could not initiate payment. Please try again.");
      }
      const order = (await res.json()) as { id: string; amount: number; currency: string };
      orderId = order.id;
      orderAmount = order.amount;
      orderCurrency = order.currency;

      await persistPortalRazorpayOrderBinding({
        supabaseAdmin,
        bookingId: (b as any).id,
        token: resolvedToken,
        intent: data.intent,
        orderId,
        amountPaise,
        currency: orderCurrency,
        receipt,
        notes: orderNotes,
      });
    }

    return {
      keyId,
      orderId,
      amount: orderAmount,
      currency: orderCurrency,
      bookingReference: (b as any).booking_reference,
      guestName: (b as any).guest_name,
      phone: (b as any).phone,
      propertyName,
    };
  });

// ---------------------------------------------------------------------------
// recordPayAtHotelIntent (public) — soft signal only; no money moves
// ---------------------------------------------------------------------------
export const recordPayAtHotelIntent = createServerFn({ method: "POST" })
  .inputValidator((input) => z.object({ token: z.string().min(8).max(128) }).parse(input))
  .handler(async ({ data }) => {
    const { supabaseAdmin, booking } = await resolvePortalRef(data.token);
    await supabaseAdmin.from("booking_activities" as any).insert({
      booking_id: (booking as any).id,
      actor_name: "Guest (Portal)",
      actor_role: "guest",
      action: "note",
      notes: "Guest selected: Pay at Hotel on check-in",
    } as any);
    return { ok: true };
  });

// ---------------------------------------------------------------------------
// confirmRazorpayPayment (public) — client-side confirmation fallback.
//
// Razorpay's checkout.js handler returns razorpay_order_id / payment_id /
// signature. We verify HMAC_SHA256(order_id|payment_id, key_secret) === signature
// and, if valid, insert a booking_payments row.
//
// Idempotency is enforced by a UNIQUE INDEX on booking_payments.razorpay_payment_id.
// A concurrent webhook cannot double-credit — one of the two inserts loses on
// the unique index and returns "already recorded".
//
// This complements the dashboard webhook so payments are never lost if the
// webhook is misconfigured or delayed. Booking confirmation is driven by
// the DB trigger that recomputes advance_paid / derives status.
// ---------------------------------------------------------------------------
export async function persistPortalRazorpayOrderBinding(params: {
  supabaseAdmin: any;
  bookingId: string;
  token: string;
  intent: string;
  orderId: string;
  amountPaise: number;
  currency: string;
  receipt: string;
  notes: Record<string, unknown>;
}) {
  const { supabaseAdmin, bookingId, token, intent, orderId, amountPaise, currency, receipt, notes } = params;
  const { error: insErr } = await supabaseAdmin.from("razorpay_orders").insert({
    booking_id: bookingId,
    token,
    intent,
    order_id: orderId,
    amount_paise: amountPaise,
    currency,
    receipt,
    notes,
  } as any);
  if (!insErr) return;

  const isDuplicate =
    insErr.code === "23505" || String(insErr.message || "").toLowerCase().includes("duplicate");
  if (!isDuplicate) {
    console.error("razorpay_orders insert failed:", insErr);
    throw new Error("Could not record payment order. Please try again.");
  }

  const { data: existingOrder, error: lookupErr } = await supabaseAdmin
    .from("razorpay_orders")
    .select("booking_id")
    .eq("order_id", orderId)
    .maybeSingle();
  if (lookupErr || !existingOrder || (existingOrder as any).booking_id !== bookingId) {
    throw new Error("Order/booking binding conflict");
  }
}

export async function assertPortalOrderBookingBinding(params: {
  supabaseAdmin: any;
  bookingId: string;
  razorpayOrderId: string;
  paymentNotes?: Record<string, unknown> | null;
}) {
  const { supabaseAdmin, bookingId, razorpayOrderId, paymentNotes } = params;
  const { data: orderRow, error: orderErr } = await supabaseAdmin
    .from("razorpay_orders")
    .select("booking_id")
    .eq("order_id", razorpayOrderId)
    .maybeSingle();
  if (orderErr || !orderRow || (orderRow as any).booking_id !== bookingId) {
    throw new Error("Order/booking mismatch");
  }
  const notesBookingId = paymentNotes?.booking_id;
  if (notesBookingId && String(notesBookingId) !== bookingId) {
    throw new Error("Order/booking mismatch");
  }
}

export const confirmRazorpayPayment = createServerFn({ method: "POST" })
  .inputValidator((input) =>
    z.object({
      token: z.string().min(8).max(128),
      razorpay_order_id: z.string().min(4).max(128),
      razorpay_payment_id: z.string().min(4).max(128),
      razorpay_signature: z.string().min(8).max(256),
    }).parse(input),
  )
  .handler(async ({ data }) => {
    const keySecret = process.env.RAZORPAY_KEY_SECRET;
    const keyId = process.env.RAZORPAY_KEY_ID;
    if (!keySecret || !keyId) throw new Error("Razorpay is not configured");

    // Verify checkout signature — timing-safe.
    const { createHmac, timingSafeEqual } = await import("crypto");
    const expected = createHmac("sha256", keySecret)
      .update(`${data.razorpay_order_id}|${data.razorpay_payment_id}`)
      .digest("hex");
    const sig = Buffer.from(data.razorpay_signature);
    const exp = Buffer.from(expected);
    if (sig.length !== exp.length || !timingSafeEqual(sig, exp)) {
      console.error("Razorpay confirm: signature mismatch", {
        order: data.razorpay_order_id, payment: data.razorpay_payment_id,
      });
      throw new Error("Payment signature verification failed");
    }

    // UAT-030 — resolves token OR booking_reference.
    const { supabaseAdmin, booking: tokBk } = await resolvePortalRef(data.token);
    const tok = { booking_id: (tokBk as any).id };

    // Fast-path idempotency: if we've already inserted this razorpay_payment_id,
    // just return. The unique index is still the ultimate guard below.
    const { data: existing } = await supabaseAdmin
      .from("booking_payments")
      .select("id, booking_id")
      .eq("razorpay_payment_id", data.razorpay_payment_id)
      .limit(1)
      .maybeSingle();
    if (existing) {
      if ((existing as any).booking_id !== (tok as any).booking_id) {
        throw new Error("Payment/booking mismatch");
      }
      await supabaseAdmin
        .from("razorpay_orders")
        .update({ status: "paid", captured_at: new Date().toISOString() } as any)
        .eq("order_id", data.razorpay_order_id);
      return { ok: true, alreadyRecorded: true };
    }

    // Fetch payment details from Razorpay to get authoritative amount/method/status.
    const fetchRes = await fetch(
      `https://api.razorpay.com/v1/payments/${encodeURIComponent(data.razorpay_payment_id)}`,
      { headers: { Authorization: "Basic " + btoa(`${keyId}:${keySecret}`) } },
    );
    if (!fetchRes.ok) {
      const txt = await fetchRes.text();
      console.error("Razorpay payment fetch failed", fetchRes.status, txt);
      throw new Error("Could not verify payment with Razorpay");
    }
    const payment = await fetchRes.json() as {
      id: string; amount: number; status: string; method?: string; order_id: string; notes?: Record<string, unknown>;
    };
    if (payment.status !== "captured") {
      throw new Error(`Payment not captured (status: ${payment.status})`);
    }
    if (payment.order_id !== data.razorpay_order_id) {
      throw new Error("Order/payment mismatch");
    }
    await assertPortalOrderBookingBinding({
      supabaseAdmin,
      bookingId: (tok as any).booking_id,
      razorpayOrderId: data.razorpay_order_id,
      paymentNotes: payment.notes ?? null,
    });
    const amountInr = Number(payment.amount) / 100;

    // UAT — Financial Consistency: one shared payment-completion workflow for
    // FULL and PARTIAL payments (records payment, splits the Razorpay
    // convenience fee into a booking charge, recomputes totals via triggers).
    const { completeRazorpayCapture } = await import("./razorpay-completion.server");
    const res = await completeRazorpayCapture({
      supabaseAdmin,
      bookingId: (tok as any).booking_id,
      amountInr,
      razorpayOrderId: data.razorpay_order_id,
      razorpayPaymentId: data.razorpay_payment_id,
      razorpaySignature: data.razorpay_signature,
      method: payment.method ?? null,
    });

    return { ok: true, alreadyRecorded: res.alreadyRecorded };
  });

/**
 * Self-healing Guest Portal reconciliation: checks recent `created`
 * razorpay_orders for this token's booking only and records any payment
 * already captured upstream in Razorpay. Never throws on API failure/timeout.
 */
export const reconcilePortalRazorpayOrders = createServerFn({ method: "POST" })
  .inputValidator((input) =>
    z.object({ token: z.string().min(8).max(128) }).parse(input),
  )
  .handler(async ({ data }) => {
    try {
      const { supabaseAdmin, booking } = await resolvePortalRef(data.token);
      const cutoffIso = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
      const { data: openOrders, error } = await supabaseAdmin
        .from("razorpay_orders")
        .select("order_id")
        .eq("booking_id", (booking as any).id)
        .eq("status", "created")
        .gte("created_at", cutoffIso)
        .order("created_at", { ascending: false })
        .limit(3);

      if (error || !openOrders?.length) {
        return { ok: true, reconciled: false };
      }

      const { reconcileRazorpayOrder } = await import("@/lib/razorpay-reconcile.server");
      let reconciled = false;
      for (const row of openOrders as Array<{ order_id: string }>) {
        const res = await reconcileRazorpayOrder({
          supabaseAdmin,
          orderId: row.order_id,
        });
        if (res.status === "recorded" || res.status === "already_recorded") {
          reconciled = true;
        }
      }
      return { ok: true, reconciled };
    } catch {
      return { ok: false, reconciled: false };
    }
  });



// ===========================================================================
// Guest Portal — Documents, Cancellation, Complaint, Review (Batch B)
// ===========================================================================

const GUEST_DOC_BUCKET = "guest-documents";

/**
 * v1.1 UAT-030 — Portal accepts EITHER a booking-scoped token (32-char hex,
 * legacy shareable link) OR a booking reference (e.g. HEXB-FA5AE5, the
 * clean human-friendly URL).
 *
 * Resolution order:
 *   1. Try booking_tokens.token exact match (legacy behaviour).
 *   2. If not found, treat the input as a booking_reference (uppercased),
 *      look up the booking, and auto-mint/reuse a portal token internally
 *      so downstream operations (order creation, activity logs) still have
 *      a token to key off. The guest never sees the token — the URL stays
 *      as the booking reference throughout.
 *
 * Both paths return the same {supabaseAdmin, booking, token} shape so
 * callers are agnostic. Token in return value is always the resolved
 * internal token (needed by createRazorpayOrder which stores it on
 * razorpay_orders rows).
 */
export async function resolvePortalRef(
  input: string,
  opts?: { purpose?: "default" | "polling" },
): Promise<{
  supabaseAdmin: any; booking: any; token: string;
}> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const raw = String(input || "").trim();
  if (!raw) throw new Error("Missing portal reference");

  // Path 1: token lookup (does not consume brute-force budget when a valid active token is presented).
  const { data: tok } = await supabaseAdmin
    .from("booking_tokens")
    .select("booking_id, revoked_at, expires_at, token")
    .eq("token", raw)
    .maybeSingle();
  if (tok) {
    if ((tok as any).revoked_at) throw new Error("Link has been revoked");
    if ((tok as any).expires_at && new Date((tok as any).expires_at).getTime() < Date.now()) {
      throw new Error("Link has expired");
    }
    const { data: b } = await supabaseAdmin
      .from("bookings")
      .select("id, user_id, customer_id, property_id, check_in, advance_paid, status, booking_reference, guest_name")
      .eq("id", (tok as any).booking_id)
      .is("deleted_at", null)
      .maybeSingle();
    if (!b) throw new Error("Booking not found");
    return { supabaseAdmin, booking: b as any, token: (tok as any).token };
  }

  const { consumeSharedPublicRateLimit } = await import("@/lib/public-rate-limit.server");
  let clientIp = "local";
  try {
    const { getRequestHeader } = await import("@tanstack/react-start/server");
    clientIp =
      getRequestHeader("cf-connecting-ip") ||
      getRequestHeader("x-forwarded-for")?.split(",")[0]?.trim() ||
      "anonymous";
  } catch {
    clientIp = "local";
  }

  const ref = raw.toUpperCase();

  if (opts?.purpose === "polling") {
    // Global per-IP polling cap before any DB query so rotating unknown refs cannot brute-force bookings.
    await consumeSharedPublicRateLimit(supabaseAdmin, {
      namespace: "portal-poll-ip",
      clientKey: clientIp,
      maxAttempts: 360,
      windowMinutes: 15,
    });
    // Per-(IP, reference) polling quota so guests sharing a hotel NAT IP do not exhaust each other's polling.
    await consumeSharedPublicRateLimit(supabaseAdmin, {
      namespace: "portal-poll",
      clientKey: `${clientIp}:${ref}`,
      maxAttempts: 120,
      windowMinutes: 15,
    });
  } else {
    await consumeSharedPublicRateLimit(supabaseAdmin, {
      namespace: "portal-ref",
      clientKey: clientIp,
      maxAttempts: 60,
      windowMinutes: 15,
    });
  }

  // Path 2: booking_reference lookup. References are stored uppercase.
  const { data: b } = await supabaseAdmin
    .from("bookings")
    .select("id, user_id, customer_id, property_id, check_in, advance_paid, status, booking_reference, guest_name")
    .eq("booking_reference", ref)
    .is("deleted_at", null)
    .maybeSingle();

  if (!b) {
    if (opts?.purpose === "polling") {
      await consumeSharedPublicRateLimit(supabaseAdmin, {
        namespace: "portal-ref",
        clientKey: clientIp,
        maxAttempts: 60,
        windowMinutes: 15,
      });
    }
    throw new Error("This booking link is invalid or expired.");
  }
  const mintedToken = await ensurePortalToken(supabaseAdmin, (b as any).id);
  return { supabaseAdmin, booking: b as any, token: mintedToken };
}

// Legacy alias — kept so downstream call-sites don't churn.
async function tokenToBooking(token: string) {
  const { supabaseAdmin, booking } = await resolvePortalRef(token);
  return { supabaseAdmin, booking };
}



// --- listPortalDocuments -----------------------------------------------------
export const listPortalDocuments = createServerFn({ method: "POST" })
  .inputValidator((input) => z.object({ token: z.string().min(8).max(128) }).parse(input))
  .handler(async ({ data }) => {
    const { supabaseAdmin, booking } = await tokenToBooking(data.token);
    const filters: string[] = [`booking_id.eq.${booking.id}`];
    if (booking.customer_id) filters.push(`customer_id.eq.${booking.customer_id}`);
    const { data: rows, error } = await supabaseAdmin
      .from("guest_documents")
      .select("*")
      .or(filters.join(","))
      .is("deleted_at", null)
      .order("uploaded_at", { ascending: false });
    if (error) throw error;
    const seen = new Set<string>();
    return (rows ?? [])
      .filter((r: any) => (seen.has(r.id) ? false : (seen.add(r.id), true)))
      .map((r: any) => ({
        id: r.id,
        booking_id: r.booking_id,
        customer_id: r.customer_id,
        doc_type: r.doc_type,
        front_path: r.front_path ? "__on_file__" : null,
        back_path: null,
        selfie_path: null,
        notes: null,
        source: r.source,
        uploaded_by_name: r.uploaded_by_name,
        uploaded_at: r.uploaded_at,
        verified_at: r.verified_at,
      }));
  });

// --- uploadPortalDocument ----------------------------------------------------
// Files are passed as { name, mime, base64 } chunks. ID photos are small enough.
const FileBlob = z.object({
  name: z.string().min(1).max(200),
  mime: z.string().min(1).max(120),
  base64: z.string().min(8).max(8_000_000), // ~6MB binary cap
}).optional().nullable();

export const uploadPortalDocument = createServerFn({ method: "POST" })
  .inputValidator((input) =>
    z.object({
      token: z.string().min(8).max(128),
      doc_type: z.enum(["Aadhaar", "PAN", "Passport", "Driving License", "Other"]),
      notes: z.string().max(2000).optional().default(""),
      front: FileBlob,
      back: FileBlob,
      selfie: FileBlob,
      uploaded_by_name: z.string().max(200).optional(),
    }).parse(input),
  )
  .handler(async ({ data }) => {
    const { supabaseAdmin, booking } = await tokenToBooking(data.token);
    if (!data.front && !data.back && !data.selfie) {
      throw new Error("Please choose at least one file to upload");
    }
    // Determine if existing doc already has a Front
    const { data: existing } = await supabaseAdmin
      .from("guest_documents")
      .select("front_path")
      .or([
        `booking_id.eq.${booking.id}`,
        ...(booking.customer_id ? [`customer_id.eq.${booking.customer_id}`] : []),
      ].join(","))
      .is("deleted_at", null);
    const hasExistingFront = (existing ?? []).some((r: any) => !!r.front_path);
    if (!data.front && !hasExistingFront) throw new Error("Front side is mandatory");

    if (data.front) {
      const { isFabHotelsChannelBooking } = await import("@/lib/fabhotels-rates");
      if (isFabHotelsChannelBooking(booking as any)) {
        const [
          { verifyGuestIdImageWithAI },
          {
            FABHOTELS_ID_MISMATCH_MESSAGE,
            FABHOTELS_ID_UNREADABLE_MESSAGE,
            matchGuestIdName,
          },
        ] = await Promise.all([
          import("@/lib/guest-id-verification.server"),
          import("@/lib/guest-id-name-match"),
        ]);
        const dataUrl = `data:${data.front.mime || "image/jpeg"};base64,${data.front.base64}`;
        const ocr = await verifyGuestIdImageWithAI(dataUrl);
        const match = matchGuestIdName(String(booking.guest_name ?? ""), ocr.extracted_name, {
          readable: ocr.readable,
          isIdDocument: ocr.is_id_document,
        });
        if (!match.matched) {
          if (match.reason === "unreadable") {
            throw new Error(FABHOTELS_ID_UNREADABLE_MESSAGE);
          }
          throw new Error(
            `${FABHOTELS_ID_MISMATCH_MESSAGE} (Booking: ${booking.guest_name}, ID: ${ocr.extracted_name ?? "Unreadable"})`,
          );
        }
      }
    }

    const insertRes = await supabaseAdmin
      .from("guest_documents")
      .insert({
        booking_id: booking.id,
        customer_id: booking.customer_id ?? null,
        doc_type: data.doc_type,
        notes: data.notes || null,
        uploaded_by: null,
        uploaded_by_name: data.uploaded_by_name || booking.guest_name || "Guest (Portal)",
        source: "Guest Portal",
        user_id: booking.user_id,
      } as any)
      .select()
      .single();
    if (insertRes.error) throw insertRes.error;
    const row = insertRes.data as any;

    const ALLOWED_PORTAL_DOC_TYPES: Record<string, string[]> = {
      "image/jpeg": ["jpg", "jpeg"],
      "image/jpg": ["jpg", "jpeg"],
      "image/png": ["png"],
      "image/webp": ["webp"],
      "application/pdf": ["pdf"],
    };
    const scope = booking.id;
    const patch: Record<string, string> = {};
    const upload = async (kind: "front" | "back" | "selfie", blob: { name: string; mime: string; base64: string } | null | undefined) => {
      if (!blob) return;
      const mime = String(blob.mime || "").toLowerCase().split(";")[0].trim();
      const allowedExts = ALLOWED_PORTAL_DOC_TYPES[mime];
      if (!allowedExts) {
        throw new Error("Unsupported document file type. Please upload JPG, PNG, WebP, or PDF.");
      }
      const extMatch = blob.name.match(/\.([a-z0-9]+)$/i);
      if (extMatch && !allowedExts.includes(extMatch[1].toLowerCase())) {
        throw new Error("File extension does not match document MIME type.");
      }
      const ext = allowedExts[0];
      const bin = Buffer.from(blob.base64, "base64");
      const path = `${scope}/${row.id}/${kind}.${ext}`;
      const { error } = await supabaseAdmin.storage
        .from(GUEST_DOC_BUCKET)
        .upload(path, bin, { upsert: true, cacheControl: "3600", contentType: mime });
      if (error) throw error;
      patch[`${kind}_path`] = path;
    };
    try {
      await upload("front", data.front ?? null);
      await upload("back", data.back ?? null);
      await upload("selfie", data.selfie ?? null);
    } catch (e) {
      await supabaseAdmin.from("guest_documents").delete().eq("id", row.id);
      throw e;
    }
    if (Object.keys(patch).length > 0) {
      const { data: updated, error } = await supabaseAdmin
        .from("guest_documents").update(patch as any).eq("id", row.id).select().single();
      if (error) throw error;
      return updated;
    }
    return row;
  });

// --- cancelPortalBooking -----------------------------------------------------
export const cancelPortalBooking = createServerFn({ method: "POST" })
  .inputValidator((input) => z.object({ token: z.string().min(8).max(128) }).parse(input))
  .handler(async () => {
    // Stage 1: cancellation is deliberately owner/admin-only. Guest tokens
    // cannot establish either role and must not use privileged writes.
    throw new Error("Only an owner or admin can cancel this booking. Please contact reception.");
  });

// --- submitPortalComplaint --------------------------------------------------
export const submitPortalComplaint = createServerFn({ method: "POST" })
  .inputValidator((input) =>
    z.object({
      token: z.string().min(8).max(128),
      category: z.string().min(1).max(120),
      description: z.string().min(3).max(4000),
    }).parse(input),
  )
  .handler(async ({ data }) => {
    const { supabaseAdmin, booking } = await tokenToBooking(data.token);
    const propertyId = booking.property_id ?? "hotel-excella";
    const { data: created, error } = await supabaseAdmin
      .from("complaints" as any)
      .insert({
        user_id: booking.user_id,
        property_id: propertyId,
        complaint_type: "General",
        booking_id: booking.id,
        customer_id: booking.customer_id ?? null,
        category: data.category,
        priority: "Medium",
        status: "Open",
        entered_by_name: `${booking.guest_name || "Guest"} (Portal)`,
        description: data.description,
        issue_type: "Guest Complaint",
        guest_impacted: true,
      } as any)
      .select("id, complaint_number")
      .single();
    if (error) throw error;

    // Best-effort notification so Guest Portal complaints trigger push & email alerts.
    try {
      const ref = (created as any)?.complaint_number || booking.booking_reference || null;
      await supabaseAdmin.from("notifications" as any).insert({
        type: "complaint_created",
        title: `Guest Portal Complaint${ref ? ` · ${ref}` : ""}`,
        body: `${booking.guest_name || "Guest"} (${booking.booking_reference || "Booking"}): ${data.category} — ${data.description.slice(0, 120)}`,
        entity_type: "complaint",
        entity_id: (created as any)?.id ?? null,
        entity_reference: ref,
        priority: "high",
        audience_role: "operations",
        property_id: propertyId,
        status: "unread",
        metadata: {
          source: "guest_portal",
          booking_id: booking.id,
          booking_reference: booking.booking_reference ?? null,
          category: data.category,
        },
      } as any);
    } catch {
      // Never block complaint submission if notification dispatch fails.
    }

    return { ok: true };
  });

// --- listPortalComplaints ---------------------------------------------------
export const listPortalComplaints = createServerFn({ method: "POST" })
  .inputValidator((input) => z.object({ token: z.string().min(8).max(128) }).parse(input))
  .handler(async ({ data }) => {
    const { supabaseAdmin, booking } = await tokenToBooking(data.token);
    const { data: rows, error } = await supabaseAdmin
      .from("complaints" as any)
      .select("id, category, status, description, created_at, complaint_number")
      .eq("booking_id", booking.id)
      .order("created_at", { ascending: false })
      .limit(20);
    if (error) throw error;
    return ((rows ?? []) as unknown) as Array<{
      id: string; category: string; status: string; description: string;
      created_at: string; complaint_number?: string | null;
    }>;
  });

// --- submitPortalReview ------------------------------------------------------
const DEFAULT_EXTERNAL_REVIEW_URL = "https://search.google.com/local/writereview?placeid=ChIJH-C8eTZbOToRDi7ckoJipcQ";

export const submitPortalReview = createServerFn({ method: "POST" })
  .inputValidator((input) =>
    z.object({
      token: z.string().min(8).max(128),
      rating: z.number().int().min(1).max(5),
      comment: z.string().max(4000).optional().default(""),
      feedback_what_went_wrong: z.string().max(4000).optional().default(""),
      feedback_additional_comments: z.string().max(4000).optional().default(""),
    }).parse(input),
  )
  .handler(async ({ data }) => {
    const { supabaseAdmin, booking } = await tokenToBooking(data.token);
    const propertyId = ((booking as any).property_id as string | null) || DEFAULT_PROPERTY_ID;
    // Read property-scoped external review URL setting; never send secondary-property guests to Excella's Google link.
    let externalUrl = propertyId === DEFAULT_PROPERTY_ID ? DEFAULT_EXTERNAL_REVIEW_URL : "";
    try {
      const reviewKey = scopedSettingKey("external_review_url", propertyId);
      const { data: row } = await supabaseAdmin
        .from("app_settings")
        .select("value")
        .eq("key", reviewKey)
        .maybeSingle();
      const v = (row as any)?.value;
      if (typeof v === "string" && v.startsWith("http")) externalUrl = v;
      else if (v && typeof v === "object" && typeof v.url === "string") externalUrl = v.url;
    } catch { /* ignore */ }

    const route = data.rating >= 4 && externalUrl ? "external" : "feedback";
    const { error } = await supabaseAdmin.from("guest_reviews" as any).insert({
      booking_id: booking.id,
      customer_id: booking.customer_id ?? null,
      rating: data.rating,
      comment: data.comment || null,
      feedback_what_went_wrong: data.feedback_what_went_wrong || null,
      feedback_additional_comments: data.feedback_additional_comments || null,
      guest_name: booking.guest_name,
      source: "Guest Portal",
      routed_to_external: route === "external",
      would_recommend: data.rating >= 4,
      is_public: false,
    } as any);
    if (error) throw error;
    // Notification Engine fan-out — direct insert via admin since this
    // runs server-side in a public route (no authenticated user context).
    try {
      const stars = "★".repeat(Math.max(1, Math.min(5, data.rating)));
      await supabaseAdmin.from("notifications" as any).insert({
        type: "review_received",
        title: `New Guest Review · ${stars}`,
        body: [
          `Guest: ${booking.guest_name ?? "—"}`,
          `Rating: ${data.rating}/5`,
          data.comment ? `Comment: ${String(data.comment).slice(0, 240)}` : null,
          route === "external" ? "Guest invited to Google review." : null,
        ].filter(Boolean).join("\n"),
        entity_type: "review",
        entity_id: null,
        entity_reference: String(data.rating),
        priority: data.rating <= 2 ? "high" : "normal",
        audience_role: "operations",
        user_id: null,
        property_id: propertyId,
        status: "unread",
        metadata: { booking_id: booking.id, property_id: propertyId, rating: data.rating },
      });
    } catch (e) { console.warn("[portal] review notification emit failed", e); }
    return { ok: true, route, externalReviewUrl: route === "external" ? externalUrl : null };
  });

// ---------------------------------------------------------------------------
// UAT-033 — Guest Portal Mobile Numbers
// Guests can view all registered numbers (primary shown read-only) and
// add / delete alternate (non-primary) numbers. Primary changes stay in Ops
// so the CRM record can't be silently reassigned from the portal.
// ---------------------------------------------------------------------------

function normalizeInboundPhone(raw: string): string {
  const digits = String(raw || "").replace(/[^\d+]/g, "");
  if (!digits) return "";
  if (digits.startsWith("+")) return digits;
  if (digits.length === 10) return `+91${digits}`;
  if (digits.length === 12 && digits.startsWith("91")) return `+${digits}`;
  return digits.startsWith("+") ? digits : `+${digits}`;
}

export const listPortalPhones = createServerFn({ method: "POST" })
  .inputValidator((input) => z.object({ token: z.string().min(6).max(128) }).parse(input))
  .handler(async ({ data }) => {
    const { supabaseAdmin, booking } = await resolvePortalRef(data.token);
    if (!booking.customer_id) return [] as any[];
    const { data: rows, error } = await supabaseAdmin
      .from("customer_phones")
      .select("id, phone, label, is_primary, created_at")
      .eq("customer_id", booking.customer_id)
      .order("is_primary", { ascending: false })
      .order("created_at", { ascending: true });
    if (error) throw error;
    return (rows ?? []) as any[];
  });

export const addPortalPhone = createServerFn({ method: "POST" })
  .inputValidator((input) => z.object({
    token: z.string().min(6).max(128),
    phone: z.string().min(6).max(20),
    label: z.string().max(60).optional(),
  }).parse(input))
  .handler(async ({ data }) => {
    const { supabaseAdmin, booking } = await resolvePortalRef(data.token);
    if (!booking.customer_id) throw new Error("Customer profile is missing on this booking. Please contact reception.");
    const phone = normalizeInboundPhone(data.phone);
    if (phone.length < 8) throw new Error("Please enter a valid mobile number.");
    // Duplicate across customers is blocked at the DB layer (unique index on phone).
    const { error } = await supabaseAdmin.from("customer_phones").insert({
      customer_id: booking.customer_id,
      user_id: (booking as any).user_id,
      phone,
      label: (data.label || "").trim() || "Alternate",
      is_primary: false,
    } as any);
    if (error) {
      if ((error as any).code === "23505" || /duplicate key/i.test((error as any).message || "")) {
        throw new Error("This mobile number is already linked to an existing customer. Please contact reception.");
      }
      throw error;
    }
    return { ok: true };
  });

export const deletePortalPhone = createServerFn({ method: "POST" })
  .inputValidator((input) => z.object({
    token: z.string().min(6).max(128),
    phone_id: z.string().uuid(),
  }).parse(input))
  .handler(async ({ data }) => {
    const { supabaseAdmin, booking } = await resolvePortalRef(data.token);
    if (!booking.customer_id) throw new Error("Customer profile is missing on this booking.");
    // Guard: only allow deleting NON-PRIMARY rows on the same customer.
    const { data: row } = await supabaseAdmin
      .from("customer_phones")
      .select("id, customer_id, is_primary")
      .eq("id", data.phone_id)
      .maybeSingle();
    if (!row || (row as any).customer_id !== booking.customer_id) {
      throw new Error("Number not found.");
    }
    if ((row as any).is_primary) {
      throw new Error("The Primary number is managed by reception and cannot be removed from the portal.");
    }
    const { error } = await supabaseAdmin.from("customer_phones").delete().eq("id", data.phone_id);
    if (error) throw error;
    return { ok: true };
  });

// ---------------------------------------------------------------------------
// UAT-035 — Guest Portal Invoice
// Returns the exact same shape that InvoiceDialog consumes on Reception
// (booking + items + payments + charges) so both surfaces render the SAME
// invoice through the SAME component. No parallel PDF pipeline.
// ---------------------------------------------------------------------------

export const getPortalInvoice = createServerFn({ method: "POST" })
  .inputValidator((input) => z.object({ token: z.string().min(6).max(128) }).parse(input))
  .handler(async ({ data }) => {
    const { supabaseAdmin, booking: tokBk } = await resolvePortalRef(data.token);
    const bookingId = (tokBk as any).id as string;

    // Token authorization is already resolved; the shared read stays scoped to this booking.
    return loadInvoiceData(supabaseAdmin, bookingId);
  });


/** Guest self-service: save company name / GSTIN to the token's linked customer. */
export const updatePortalInvoiceBilling = createServerFn({ method: "POST" })
  .inputValidator((input) => z.object({
    token: z.string().min(6).max(128),
    company_name: z.string().trim().max(200).optional().default(""),
    gst_number: z.string().trim().toUpperCase().max(15).optional().default(""),
  }).parse(input))
  .handler(async ({ data }) => {
    const { invoiceBillingSchema } = await import("@/lib/invoice-billing");
    const parsed = invoiceBillingSchema.parse({ company_name: data.company_name, gst_number: data.gst_number });
    const { supabaseAdmin, booking } = await resolvePortalRef(data.token);
    if (!booking?.customer_id) throw new Error("Please ask reception to link your guest profile first.");
    const patch = { company_name: parsed.company_name || null, gst_number: parsed.gst_number || null };
    const { error } = await supabaseAdmin.from("customers").update(patch).eq("id", booking.customer_id);
    if (error) throw new Error("Could not save company details");
    return loadInvoiceData(supabaseAdmin, booking.id);
  });

// ---------------------------------------------------------------------------
// Guest Service Desk — Secure Room QR Session & Service Request Routing
// ---------------------------------------------------------------------------

export const resolveRoomPortalSession = createServerFn({ method: "POST" })
  .inputValidator((input) =>
    z.object({
      roomToken: z.string().uuid("Invalid room QR code."),
    }).parse(input),
  )
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { parseRoomGuideNotes } = await import("@/lib/guest-service-desk");

    const { data: roomRow, error } = await supabaseAdmin
      .from("rooms" as any)
      .select("id, property_id, room_number, floor, room_type, active, guide_notes, service_qr_token")
      .eq("service_qr_token", data.roomToken)
      .maybeSingle();

    if (error) throw error;
    if (!roomRow || (roomRow as any).active === false) {
      return { ok: false as const, error: "This room QR code is no longer valid. Please ask Reception for the current room QR." };
    }

    return {
      ok: true as const,
      room: {
        id: (roomRow as any).id as string,
        property_id: (roomRow as any).property_id as string,
        room_number: (roomRow as any).room_number as string,
        floor: Number((roomRow as any).floor ?? 0),
        room_type: String((roomRow as any).room_type ?? "Room"),
        guide_notes: parseRoomGuideNotes((roomRow as any).guide_notes),
      },
      occupied: false,
    };
  });

export const submitRoomServiceRequest = createServerFn({ method: "POST" })
  .inputValidator((input) =>
    z.object({
      roomToken: z.string().uuid("Invalid room QR code."),
      itemKey: z.string().trim().min(1).max(64),
      quantity: z.number().int().min(1).max(10).optional().default(1),
      notes: z.string().trim().max(500).optional(),
      requestSource: z.enum(["guest_qr", "guest_chat", "guest_voice"]).optional().default("guest_qr"),
      priority: z.enum(["normal", "high", "urgent"]).optional().default("normal"),
    }).parse(input),
  )
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { createPropertyScopedServiceTicket } = await import("@/lib/guest-service-desk-server");

    const { data: roomRow, error: rErr } = await supabaseAdmin
      .from("rooms" as any)
      .select("id, property_id, room_number, active")
      .eq("service_qr_token", data.roomToken)
      .maybeSingle();
    if (rErr) throw rErr;
    if (!roomRow || (roomRow as any).active === false) {
      throw new Error("Invalid or expired room QR code. Please ask Reception for the current room QR.");
    }

    const propertyId = String((roomRow as any).property_id);
    const roomNo = String((roomRow as any).room_number);

    // Resolve active Checked-In stay covering the property's business date strictly server-side (never accept bookingId from browser).
    let booking: any = null;
    const { listActiveRoomAssignmentsForBusinessDate } = await import("@/lib/guest-service-desk-server");
    const { assignments } = await listActiveRoomAssignmentsForBusinessDate(supabaseAdmin, {
      roomId: (roomRow as any).id,
      propertyId,
      select: "booking_id, start_date, end_date, ended_reason, bookings!inner(id, user_id, customer_id, status)",
      limit: 10,
    });
    for (const a of assignments) {
      if (a.bookings?.status === "Checked-In") {
        booking = a.bookings;
        break;
      }
    }

    const result = await createPropertyScopedServiceTicket(supabaseAdmin, {
      propertyId,
      roomId: String((roomRow as any).id),
      roomNumber: roomNo,
      booking,
      itemKey: data.itemKey,
      quantity: data.quantity,
      notes: data.notes,
      requestSource: data.requestSource,
      priority: data.priority,
    });

    return {
      ok: result.ok,
      id: result.ok ? result.id : null,
      label: result.ok ? result.label : "",
      department: result.ok ? result.department : "Front Desk",
      slaMinutes: result.ok ? result.slaMinutes : 15,
      slaDueAt: result.ok ? result.slaDueAt : "",
    };
  });

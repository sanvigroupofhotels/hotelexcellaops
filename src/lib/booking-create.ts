/**
 * Single source of truth for "create a new booking" — the exact pipeline that
 * the Detailed Booking Form (`bookings_.new.tsx`) and the Quick Booking Form
 * (`bookings_.quick.tsx`) both call. Wraps existing shared services so neither
 * UI re-implements business logic:
 *
 *   • Customer Lookup / Create   → `customers-api`
 *   • Booking Creation           → `bookings-api.createBooking`
 *                                  (which emits notifications via
 *                                   `notification-engine.emitBookingCreated`)
 *   • Booking Items              → `booking-items-api.addBookingItems`
 *   • Initial Advance Payment    → `booking-payments-api.createBookingPayment`
 *                                  (DB trigger recomputes advance_paid and
 *                                   auto-creates a Cash Book entry on Cash)
 *   • Source Quote close-out     → `quotes-api.setStatus("Confirmed")`
 *   • Past-Due Carry Forward     → v1.1 UAT-024: if the customer has a prior
 *                                  Checked-Out booking with an outstanding
 *                                  balance, auto-attach a "Past Due" charge
 *                                  to the new booking. This turns the
 *                                  customer's ledger into a running tab
 *                                  across stays.
 *   • Housekeeping check-in hook  → v1.1 UAT-007: if the new booking is
 *                                  created directly as Checked-In (walk-in
 *                                  with same-day check-in after another guest
 *                                  already vacated), fire the check-in hook
 *                                  so the operational workflow transitions
 *                                  from Checkout back to Service correctly.
 *   • Activity logging           → handled DB-side by existing triggers on
 *                                  `bookings` / `booking_payments`.
 *
 * Every consumer (current and future Unified Booking Engine) MUST go through
 * this helper rather than re-wiring the steps inline.
 */
import { supabase } from "@/integrations/supabase/client";
import { createCustomer } from "@/lib/customers-api";
import { createBooking, type BookingInput, type BookingRow } from "@/lib/bookings-api";
import { addBookingItems, type BookingItemInput } from "@/lib/booking-items-api";
import { aggregateGuests, computeBookingDatesFromItems } from "@/lib/pricing";
import { summarizeActiveBookingRoomDetails } from "@/lib/booking-pricing-sync";
import { canAccessFrontdeskData } from "@/lib/access-policy";

export interface CreatorLeadContext {
  email?: string | null;
  username?: string | null;
  role?: string | null;
  roles?: string[] | null;
}

export interface SubmitNewBookingInput {
  /** Already-linked customer (existing record). */
  linkedCustomerId?: string | null;
  /** Pre-create a brand new customer record before booking (Force-New flow). */
  forceNew?: boolean;
  /** Optional source quote — if provided, status is flipped to Confirmed on success. */
  fromQuoteId?: string | null;
  /** Optional creator identity for lead-source auto-defaulting. */
  creator?: CreatorLeadContext | null;
  /** Booking row payload — `customer_id` is overwritten by the resolved customer. */
  booking: Omit<BookingInput, "customer_id">;
  /** Items to attach (primary + extras / additional rooms). */
  items: BookingItemInput[];
  /** Optional initial advance — written via the proper booking_payments path. */
  advance?: {
    amount: number;
    payment_mode: string;
    utr?: string | null;
    paid_to?: string | null;
    ocr_image_path?: string | null;
    ocr_extracted_text?: string | null;
    ocr_data?: any;
    ocr_amount_unverified?: boolean;
    ocr_payee_unverified?: boolean;
    ocr_extracted_payee?: string | null;
  };
}

export interface SubmitNewBookingResult {
  booking: BookingRow;
  createdCustomerId: string | null;
  /** UAT-024: amount carried forward from a prior unpaid stay (0 if none). */
  carriedForward?: number;
}

/**
 * Map known executive/owner creators to their default attribution lead source:
 *   - Shobhan (`shobhan.india@gmail.com` / `shobhan.india`) → "Shobhan"
 *   - Dilip   (`killamsetti.kumar@gmail.com` / `dileep`)     → "Dilip"
 */
export function defaultLeadSourceForCreator(
  creator?: CreatorLeadContext | null,
): "Shobhan" | "Dileep" | "Walk-In" | null {
  if (!creator) return null;
  const email = (creator.email ?? "").trim().toLowerCase();
  const username = (creator.username ?? "").trim().toLowerCase();
  if (email === "shobhan.india@gmail.com" || username === "shobhan.india") {
    return "Shobhan";
  }
  if (email === "killamsetti.kumar@gmail.com" || username === "dileep" || username === "dilip") {
    return "Dileep";
  }
  const roleList = [
    ...(creator.role ? [creator.role] : []),
    ...(Array.isArray(creator.roles) ? creator.roles : []),
  ].map((r) => String(r ?? "").trim().toLowerCase());
  if (roleList.some((r) => r === "fo_staff" || r === "reception")) {
    return "Walk-In";
  }
  return null;
}

/**
 * Ensure FabHotels bookings always carry lead_source = "FabHotels" when
 * created from OTA/channel/reference/notes metadata and no explicit non-Direct
 * source was chosen; otherwise apply creator attribution ("Shobhan" / "Dilip")
 * before falling back to "Direct".
 */
export function resolveBookingLeadSource(
  booking: {
    lead_source?: string | null;
    ota_provider?: string | null;
    source?: string | null;
    source_channel?: string | null;
    external_ref?: string | null;
    notes?: string | null;
    internal_notes?: string | null;
  },
  creator?: CreatorLeadContext | null,
): string {
  const explicit = (booking.lead_source ?? "").trim();
  if (explicit && explicit.toLowerCase() !== "direct") return explicit;
  const hay = `${booking.ota_provider ?? ""} ${booking.source ?? ""} ${booking.source_channel ?? ""} ${booking.external_ref ?? ""} ${booking.notes ?? ""} ${booking.internal_notes ?? ""}`.toLowerCase();
  if (hay.includes("fabhotel") || hay.includes("fab hotel") || hay.includes("ota:fab") || /\bfab\b/.test(hay)) {
    return "FabHotels";
  }
  if (hay.includes("hotelzify")) {
    return "Hotelzify";
  }
  const creatorDefault = defaultLeadSourceForCreator(creator);
  if (creatorDefault) return creatorDefault;
  return explicit || "Direct";
}

export async function submitNewBooking(input: SubmitNewBookingInput): Promise<SubmitNewBookingResult> {
  const { data: { user: authUser } } = await supabase.auth.getUser();
  let fetchedRoles: string[] | null = null;
  const getAuthRoles = async (): Promise<string[]> => {
    if (fetchedRoles) return fetchedRoles;
    if (!authUser) return [];
    const { data: roles, error } = await supabase.from("user_roles").select("role").eq("user_id", authUser.id);
    if (error) return [];
    fetchedRoles = (roles ?? []).map((row) => String(row.role ?? ""));
    return fetchedRoles;
  };
  if (input.booking.check_in === input.booking.check_out || input.items.some((item) => item.check_in === item.check_out)) {
    if (!authUser) throw new Error("Only Front Office or administrators can create day-use bookings.");
    const roles = await getAuthRoles();
    if (!canAccessFrontdeskData(roles)) throw new Error("Only Front Office or administrators can create day-use bookings.");
  }
  let effectiveCustomerId: string | null = input.linkedCustomerId ?? null;
  let createdCustomerId: string | null = null;

  const needRolesForCreator =
    !input.creator?.role && (!input.creator?.roles || input.creator.roles.length === 0) && Boolean(authUser);
  const resolvedRoles = input.creator?.roles?.length
    ? input.creator.roles
    : (needRolesForCreator ? await getAuthRoles() : []);

  const creatorCtx: CreatorLeadContext | null = input.creator
    ? {
        ...input.creator,
        roles: resolvedRoles.length ? resolvedRoles : input.creator.roles ?? null,
      }
    : (
      authUser
        ? {
            email: authUser.email ?? null,
            username: (authUser.user_metadata as any)?.username ?? null,
            roles: resolvedRoles,
          }
        : null
    );
  const resolvedLeadSource = resolveBookingLeadSource(input.booking as any, creatorCtx);
  const sourceChannel = (input.booking as any).source_channel ?? "PMS";
  const isCopilotSource = sourceChannel === "Copilot";

  if (!effectiveCustomerId && input.forceNew) {
    const created = await createCustomer({
      guest_name: input.booking.guest_name,
      phone: input.booking.phone ?? null,
      email: input.booking.email ?? null,
      lead_source: resolvedLeadSource,
    });
    effectiveCustomerId = created.id;
    createdCustomerId = created.id;
  }

  const derivedDates = input.items.length > 0
    ? computeBookingDatesFromItems(input.items, { check_in: input.booking.check_in, check_out: input.booking.check_out })
    : { check_in: input.booking.check_in, check_out: input.booking.check_out };
  const derivedRoomDetails = input.items.length > 0
    ? summarizeActiveBookingRoomDetails(input.items as any[])
    : null;
  const depositAmt = Math.max(0, Number(input.booking.security_deposit_amount ?? 0) || 0);
  const depositStatus = input.booking.security_deposit_status ?? (depositAmt > 0 ? "held" : "none");

  const payload: BookingInput = {
    ...input.booking,
    lead_source: resolvedLeadSource,
    source_channel: sourceChannel,
    check_in: derivedDates.check_in,
    check_out: derivedDates.check_out,
    room_details: input.booking.room_details || derivedRoomDetails || null,
    security_deposit_amount: depositAmt,
    security_deposit_status: depositStatus,
    // Booking header always stores the party total across every room line.
    ...(() => {
      const g = aggregateGuests(input.items as any, input.booking as any);
      return { adults: g.adults, children: g.children, guests: g.adults + g.children };
    })(),
    customer_id: effectiveCustomerId,
    source_quote_id: input.fromQuoteId ?? null,
    // booking_payments trigger owns advance_paid — never write it directly here.
    advance_paid: 0,
  };

  const booking = await createBooking(payload, { skipCreatedActivity: true });

  // v1.1 UAT-029 — Booking Creation audit trail. Emit BEFORE items /
  // advance / carry-forward / HK hooks so this is always the first entry
  // in the booking's Activity History. Append-only ⇒ non-editable.
  try {
    const { logBookingActivity } = await import("@/lib/booking-activities-api");
    let roomLabels: string[] = [];
    try {
      const { data: asgn } = await supabase
        .from("booking_room_assignments" as any)
        .select("rooms ( room_number )")
        .eq("booking_id", booking.id);
      roomLabels = ((asgn ?? []) as any[])
        .map((r) => r?.rooms?.room_number)
        .filter(Boolean);
    } catch { /* non-fatal */ }
    await logBookingActivity({
      booking_id: booking.id,
      action: "booking_created" as any,
      from_status: null,
      to_status: booking.status ?? "Pending",
      actor_name: isCopilotSource ? "Copilot" : undefined,
      notes: isCopilotSource
        ? `Booking created by Copilot · ${booking.booking_reference}`
        : `Booking Created · ${booking.booking_reference}`,
      metadata: {
        source: isCopilotSource ? "Copilot" : ((booking as any).source ?? "PMS"),
        source_channel: sourceChannel,
        initial_status: booking.status ?? "Pending",
        rooms: roomLabels,
        check_in: (booking as any).check_in ?? null,
        check_out: (booking as any).check_out ?? null,
        guest_name: (booking as any).guest_name ?? null,
        booking_reference: booking.booking_reference,
      },
    });
  } catch (e) {
    console.warn("booking_created activity log failed", e);
  }

  if (input.items.length > 0) {
    await addBookingItems(booking.id, input.items);
  }

  if (input.advance && input.advance.amount > 0) {
    const { createBookingPayment } = await import("@/lib/booking-payments-api");
    const { data: { user } } = await supabase.auth.getUser();
    const adv: any = input.advance;
    const collectedBy = adv.collected_by?.trim()
      || (user?.user_metadata as any)?.display_name || user?.email || "Front Desk";
    await createBookingPayment({
      booking_id: booking.id,
      customer_id: booking.customer_id,
      property_id: (booking as any).property_id ?? null,
      amount: input.advance.amount,
      payment_mode: input.advance.payment_mode,
      collected_by: collectedBy,
      utr: adv.utr ?? null,
      paid_to: adv.paid_to ?? null,
      notes: adv.notes ?? `Initial advance · ${booking.booking_reference}`,
      ...(adv.ocr_image_path !== undefined ? { ocr_image_path: adv.ocr_image_path } : {}),
      ...(adv.ocr_extracted_text !== undefined ? { ocr_extracted_text: adv.ocr_extracted_text } : {}),
      ...(adv.ocr_data !== undefined ? { ocr_data: adv.ocr_data } : {}),
      ...(adv.ocr_amount_unverified !== undefined ? { ocr_amount_unverified: adv.ocr_amount_unverified } : {}),
      ...(adv.ocr_payee_unverified !== undefined ? { ocr_payee_unverified: adv.ocr_payee_unverified } : {}),
      ...(adv.ocr_extracted_payee !== undefined ? { ocr_extracted_payee: adv.ocr_extracted_payee } : {}),
    });
  }

  if (input.fromQuoteId) {
    try {
      const { setStatus: setQuoteStatus } = await import("@/lib/quotes-api");
      await setQuoteStatus(input.fromQuoteId, "Confirmed");
    } catch {
      // non-fatal — quote close-out is best-effort.
    }
  }

  // v1.1 UAT-024 — Past-Due Carry Forward.
  // Runs after items are attached (so charges show alongside the new stay's
  // totals) but before we return, so the caller sees the definitive booking.
  let carriedForward = 0;
  if (booking.customer_id) {
    try {
      carriedForward = await carryForwardPastDue(booking);
    } catch (e) {
      // Non-blocking — carry-forward is a convenience, not a gate on booking creation.
      console.warn("carryForwardPastDue failed", e);
    }
  }

  // v1.1 UAT-007 — HK check-in hook for direct walk-ins. Rare path: a
  // reception user creates a booking already flagged Checked-In (walk-in).
  // `setBookingStatus` wouldn't have fired because we skipped it; call the
  // hook here so a room previously in Checkout workflow transitions to
  // Service for the new guest.
  if (booking.status === "Checked-In") {
    try {
      const { onBookingCheckedIn } = await import("@/lib/hk-checkout-hook");
      await onBookingCheckedIn(booking.id);
    } catch {
      /* non-blocking — hook logs its own failures */
    }
  }

  return { booking, createdCustomerId, carriedForward };
}

/**
 * UAT-024 — carry the customer's unsettled balance from their most recent
 * Checked-Out booking onto this new booking as a "Past Due" charge.
 *
 * Rules:
 *   • Look at the same customer's most recent booking with status =
 *     Checked-Out or Stay Completed (any force-checkout variant lands here).
 *   • Compute outstanding = (booking.amount + booking_charges - advance_paid).
 *   • If outstanding > 0 AND the new booking does not already have a Past Due
 *     charge, create one on the new booking referencing the prior stay.
 *   • Idempotent: safe to re-run — an existing Past Due row referencing the
 *     same prior booking short-circuits.
 *   • Activity log entries land on both bookings.
 */
async function carryForwardPastDue(newBooking: BookingRow): Promise<number> {
  if (!newBooking.customer_id) return 0;
  const propertyId = (newBooking as any).property_id as string | undefined;
  if (!propertyId || propertyId === "all") return 0;

  // Find the most recent prior booking for this customer at the SAME property that has closed out.
  const { data: priors } = await supabase
    .from("bookings" as any)
    .select("id, booking_reference, amount, advance_paid, check_out, status")
    .eq("customer_id", newBooking.customer_id)
    .eq("property_id", propertyId)
    .is("deleted_at", null)
    .neq("id", newBooking.id)
    .in("status", ["Checked-Out", "Stay Completed"])
    .order("check_out", { ascending: false })
    .limit(1);
  const prior = (priors ?? [])[0] as any;
  if (!prior) return 0;

  // Sum any booking_charges on the prior stay so the carry-forward reflects
  // the full folio total (room + F&B + laundry + past-due itself), not just
  // the base amount.
  const { data: chargeRows } = await supabase
    .from("booking_charges" as any)
    .select("amount")
    .eq("booking_id", prior.id);
  const priorCharges = ((chargeRows ?? []) as any[]).reduce(
    (s, r) => s + Number(r.amount || 0), 0,
  );
  const outstanding = Number(prior.amount ?? 0) + priorCharges - Number(prior.advance_paid ?? 0);
  if (outstanding <= 0.5) return 0; // Sub-rupee dust — treat as settled.

  // Idempotency guard — never stack two Past Due charges for the same prior
  // booking on the same new booking.
  const { data: existing } = await supabase
    .from("booking_charges" as any)
    .select("id")
    .eq("booking_id", newBooking.id)
    .eq("category", "Past Due")
    .ilike("notes", `%${prior.booking_reference}%`)
    .limit(1);
  if ((existing ?? []).length > 0) return 0;

  const { createBookingCharge } = await import("@/lib/booking-charges-api");
  await createBookingCharge({
    booking_id: newBooking.id,
    category: "Past Due",
    quantity: 1,
    unit_price: Math.round(outstanding * 100) / 100,
    notes: `Carried forward from ${prior.booking_reference}`,
    added_by: "System",
  });

  // Cross-link activity on both bookings so future audits can trace the ledger.
  try {
    const { logBookingActivity } = await import("@/lib/booking-activities-api");
    await Promise.all([
      logBookingActivity({
        booking_id: newBooking.id,
        action: "past_due_carried_in" as any,
        from_status: null, to_status: null,
        notes: `Past Due ₹${Math.round(outstanding)} carried forward from ${prior.booking_reference}`,
      }),
      logBookingActivity({
        booking_id: prior.id,
        action: "past_due_carried_out" as any,
        from_status: null, to_status: null,
        notes: `Balance ₹${Math.round(outstanding)} carried forward to ${newBooking.booking_reference}`,
      }),
    ]);
  } catch {
    /* activity log is best-effort */
  }

  return Math.round(outstanding * 100) / 100;
}

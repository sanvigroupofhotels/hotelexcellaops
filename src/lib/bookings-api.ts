import { supabase } from "@/integrations/supabase/client";
import { readWindowPages } from "@/lib/operational-window";
import type { BookingStatus } from "@/lib/mock-data";
import { normalizePhoneNumber, validatePhoneNumber } from "@/lib/phone";
import { assertBookingCancellationAllowed, isRestrictedBookingStatus } from "@/lib/booking-cancellation-access";


export type SecurityDepositStatus = "none" | "held" | "refunded" | "forfeited";

export interface BookingRow {
  expected_arrival_at?: string | null;
  expected_departure_at?: string | null;
  id: string;
  user_id: string;
  property_id: string;
  customer_id: string;
  source_quote_id: string | null;
  booking_reference: string;
  guest_name: string;
  phone: string | null;
  email: string | null;
  check_in: string;
  check_out: string;
  nights: number;
  adults: number;
  children: number;
  guests: number;
  room_details: string | null;
  room_id: string | null;
  amount: number;
  advance_paid: number;
  subtotal: number;
  taxes: number;
  tax_rate: number;
  security_deposit_amount?: number;
  security_deposit_status?: SecurityDepositStatus;
  security_deposit_notes?: string | null;
  security_deposit_refunded_at?: string | null;
  security_deposit_refund_mode?: string | null;
  notes: string | null;
  internal_notes: string | null;
  status: BookingStatus;
  payment_status: string;
  discount: number;
  lead_source: string | null;
  source_channel?: string | null;
  external_ref?: string | null;
  checkout_override_at?: string | null;
  checkout_override_by?: string | null;
  checkout_override_balance?: number | null;
  checkout_override_reason?: string | null;
  allow_full_payment?: boolean;
  allow_part_payment?: boolean;
  allow_pay_at_hotel?: boolean;
  part_payment_type?: "percent" | "fixed" | "none";
  part_payment_value?: number;
  total_override?: number | null;
  taxes_included?: boolean;
  created_at: string;
  updated_at: string;
  deleted_at?: string | null;
  deleted_by?: string | null;
  deletion_reason?: string | null;
}

export const SOFT_DELETE_RETENTION_DAYS = 45;

export const SOFT_DELETE_REASONS = [
  "Duplicate Entry",
  "Test / Demo Booking",
  "Guest Cancelled Outside PMS",
  "Staff Data Entry Error",
  "Other",
] as const;

export type SoftDeleteReason = (typeof SOFT_DELETE_REASONS)[number];

/** Compute whole days remaining before a soft-deleted booking hits the 45-day purge window. */
export function getDaysRemainingBeforePurge(
  deletedAt?: string | null,
  nowMs: number = Date.now(),
  retentionDays: number = SOFT_DELETE_RETENTION_DAYS,
): number {
  if (!deletedAt) return retentionDays;
  const deletedMs = Date.parse(deletedAt);
  if (!Number.isFinite(deletedMs)) return retentionDays;
  const elapsedDays = Math.max(0, Math.floor((nowMs - deletedMs) / 86_400_000));
  return Math.max(0, retentionDays - elapsedDays);
}

/** True when `deletedAt` is strictly older than `retentionDays` * 24h from `nowMs`. */
export function isEligibleForPermanentPurge(
  deletedAt?: string | null,
  nowMs: number = Date.now(),
  retentionDays: number = SOFT_DELETE_RETENTION_DAYS,
): boolean {
  if (!deletedAt) return false;
  const deletedMs = Date.parse(deletedAt);
  if (!Number.isFinite(deletedMs)) return false;
  return deletedMs < nowMs - retentionDays * 86_400_000;
}

export interface BookingInput {
  property_id?: string | null;
  expected_arrival_at?: string | null;
  expected_departure_at?: string | null;
  customer_id?: string | null;
  source_quote_id?: string | null;
  guest_name: string;
  phone?: string | null;
  email?: string | null;
  check_in: string;
  check_out: string;
  adults: number;
  children: number;
  guests: number;
  room_details?: string | null;
  room_id?: string | null;
  amount: number;
  advance_paid?: number;
  discount?: number;
  subtotal?: number;
  taxes?: number;
  tax_rate?: number;
  security_deposit_amount?: number;
  security_deposit_status?: SecurityDepositStatus;
  security_deposit_notes?: string | null;
  security_deposit_refunded_at?: string | null;
  security_deposit_refund_mode?: string | null;
  notes?: string | null;
  internal_notes?: string | null;
  status?: BookingStatus;
  payment_status?: string;
  lead_source?: string | null;
  source_channel?: string | null;
  total_override?: number | null;
  taxes_included?: boolean;
  allow_full_payment?: boolean;
  allow_part_payment?: boolean;
  allow_pay_at_hotel?: boolean;
  part_payment_type?: "percent" | "fixed" | "none";
  part_payment_value?: number;
}

import { isSuperAdminPaymentEmail } from "@/lib/payment-ocr-validation";

export const ZERO_BOOKING_DENIED_ERROR =
  "Only Super Admin (shobhan.india@gmail.com) is authorized to create a ₹0 booking or grant 100% discount.";

export function assertZeroBookingAllowed(
  amount: number,
  discount: number,
  subtotal: number,
  userEmail?: string | null,
  userRole?: string | null,
) {
  if (isSuperAdminPaymentEmail(userEmail, userRole)) return;
  const safeAmount = Number(amount);
  const safeDiscount = Number(discount) || 0;
  const safeSubtotal = Number(subtotal) || 0;
  if (!(safeAmount > 0) || (safeSubtotal > 0 && safeDiscount >= safeSubtotal)) {
    throw new Error(ZERO_BOOKING_DENIED_ERROR);
  }
}

export function validateBookingInput(b: BookingInput, opts?: { userEmail?: string | null; userRole?: string | null }) {
  if (!b.guest_name?.trim()) throw new Error("Guest name is required");
  if (!b.phone?.trim()) throw new Error("Mobile number is required");
  const normPhone = normalizePhoneNumber(b.phone);
  if (!validatePhoneNumber(normPhone))
    throw new Error("Please enter a valid phone number for the selected country.");
  b.phone = normPhone;
  if (!b.check_in || !b.check_out) throw new Error("Stay dates are required");
  if (new Date(b.check_out) < new Date(b.check_in))
    throw new Error("Check-out cannot be before check-in");
  if (b.adults < 1) throw new Error("At least 1 adult is required");
  if (b.amount < 0) throw new Error("Amount cannot be negative");
  if (opts && "userEmail" in opts) {
    const grossBase = Math.max(Number(b.subtotal ?? 0), Number(b.amount ?? 0) + Number(b.discount ?? 0));
    assertZeroBookingAllowed(b.amount, Number(b.discount ?? 0), grossBase, opts.userEmail, opts.userRole);
  } else if (!(b.amount > 0)) {
    throw new Error(ZERO_BOOKING_DENIED_ERROR);
  }
  if ((b.security_deposit_amount ?? 0) < 0) throw new Error("Security deposit cannot be negative");
  if ((b.advance_paid ?? 0) < 0) throw new Error("Advance paid cannot be negative");
  const maxCollectible = b.amount + Math.max(0, Number(b.security_deposit_amount ?? 0));
  if ((b.advance_paid ?? 0) > maxCollectible) throw new Error("Advance paid cannot exceed total payable amount");
}

export async function listBookings(
  propertyIdOrContext?: string | unknown,
  opts: { includeDeleted?: boolean; onlyDeleted?: boolean } = {},
) {
  const raw = typeof propertyIdOrContext === "string" ? propertyIdOrContext.trim() : undefined;
  const propertyId = raw && raw !== "all" ? raw : undefined;
  const rows = await readWindowPages<any>((from, to) => {
    let query = supabase
      .from("bookings" as any)
      .select("*")
      .order(opts.onlyDeleted ? "deleted_at" : "created_at", { ascending: false })
      .order("id")
      .range(from, to);
    if (propertyId) query = query.eq("property_id", propertyId);

    if (opts.onlyDeleted) {
      query = query.not("deleted_at", "is", null);
    } else if (!opts.includeDeleted) {
      query = query.is("deleted_at", null);
    }
    return query;
  });
  return rows as unknown as BookingRow[];
}

export async function listCustomerBookings(customer_id: string) {
  const { data, error } = await supabase
    .from("bookings" as any)
    .select("*")
    .eq("customer_id", customer_id)
    .is("deleted_at", null)
    .order("check_in", { ascending: false });
  if (error) throw error;
  return (data ?? []) as unknown as BookingRow[];
}

export async function getBooking(id: string) {
  const { data, error } = await supabase
    .from("bookings" as any).select("*").eq("id", id).maybeSingle();
  if (error) throw error;
  return data as unknown as BookingRow | null;
}

export async function createBooking(input: BookingInput, opts: { skipCreatedActivity?: boolean } = {}) {
  if (isRestrictedBookingStatus(input.status)) await assertBookingCancellationAllowed();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not signed in");
  validateBookingInput(input, { userEmail: user.email });
  const depositAmount = Math.max(0, Number(input.security_deposit_amount ?? 0) || 0);
  const depositStatus: SecurityDepositStatus =
    input.security_deposit_status ?? (depositAmount > 0 ? "held" : "none");
  const row: any = {
    ...input,
    customer_id: input.customer_id || null, // trigger will link or create
    phone: input.phone ?? null,
    email: input.email ?? null,
    room_details: input.room_details ?? null,
    notes: input.notes ?? null,
    internal_notes: input.internal_notes ?? null,
    status: input.status ?? "Pending",
    payment_status: input.payment_status ?? "None",
    source_channel: input.source_channel ?? "PMS",
    advance_paid: 0,
    security_deposit_amount: depositAmount,
    security_deposit_status: depositStatus,
    security_deposit_notes: input.security_deposit_notes ?? null,
    user_id: user.id,
  };
  if (!row.property_id && typeof window !== "undefined") {
    const { getActivePropertyIdSnapshot } = await import("@/context/property-context");
    row.property_id = getActivePropertyIdSnapshot();
  }
  const { data, error } = await supabase
    .from("bookings" as any).insert(row).select().single();
  if (error) throw error;
  const created = data as unknown as BookingRow;
  // Fallback audit: every direct createBooking caller records booking_created.
  // submitNewBooking opts out because it logs a richer entry itself.
  if (!opts.skipCreatedActivity) {
    try {
      const { logBookingActivity } = await import("@/lib/booking-activities-api");
      const channel = (created as any).source_channel ?? input.source_channel ?? "PMS";
      const isCopilot = channel === "Copilot";
      await logBookingActivity({
        booking_id: created.id,
        action: "booking_created",
        from_status: null,
        to_status: (created as any).status ?? "Pending",
        actor_name: isCopilot ? "Copilot" : undefined,
        notes: isCopilot
          ? `Booking created by Copilot · ${(created as any).booking_reference ?? ""}`.trim()
          : `Booking Created · ${(created as any).booking_reference ?? ""}`.trim(),
        metadata: {
          source: isCopilot ? "Copilot" : ((created as any).source ?? "PMS"),
          source_channel: channel,
          booking_reference: (created as any).booking_reference ?? null,
        },
      });
    } catch (e) { console.warn("booking_created activity log failed", e); }
  }
  // Fan-out via Notification Engine (in-app + push + email).
  // Skip Draft bookings — they're auto-created by abandoned-lead flow and
  // emit their own dedicated notification.
  if ((created.status ?? "") !== "Draft") {
    void import("@/lib/notification-engine").then(({ emitBookingCreated }) =>
      emitBookingCreated({
        id: created.id,
        booking_reference: (created as any).booking_reference ?? null,
        guest_name: (created as any).guest_name ?? null,
        phone: (created as any).phone ?? null,
        check_in: (created as any).check_in ?? null,
        check_out: (created as any).check_out ?? null,
        rooms: (created as any).rooms ?? null,
        estimated_total: (created as any).estimated_total ?? null,
        source: (created as any).source ?? null,
        property_id: (created as any).property_id ?? null,
      }),
    );
  }
  return created;
}

export async function updateBooking(id: string, patch: Partial<BookingInput>) {
  if (isRestrictedBookingStatus(patch.status)) await assertBookingCancellationAllowed();
  if (patch.check_in && patch.check_out && new Date(patch.check_out) < new Date(patch.check_in))
    throw new Error("Check-out cannot be before check-in");
  if (patch.amount !== undefined || patch.total_override === 0) {
    const { data: { user } } = await supabase.auth.getUser();
    const effectiveAmt = patch.amount ?? (patch.total_override === 0 ? 0 : 1);
    const grossBase = Math.max(Number(patch.subtotal ?? 0), Number(effectiveAmt) + Number(patch.discount ?? 0));
    assertZeroBookingAllowed(effectiveAmt, Number(patch.discount ?? 0), grossBase, user?.email);
  }
  const { data, error } = await supabase
    .from("bookings" as any).update(patch as any).eq("id", id).select().single();
  if (error) throw error;
  return data as unknown as BookingRow;
}

export async function setBookingStatus(
  id: string,
  status: BookingStatus,
  opts: { allowOverride?: boolean; overrideReason?: string } = {},
) {
  if (isRestrictedBookingStatus(status)) await assertBookingCancellationAllowed();
  if (status === "Checked-In") {
    const { data: bk, error: bkErr } = await supabase
      .from("bookings" as any)
      .select("lead_source, source_channel, booking_reference")
      .eq("id", id)
      .maybeSingle();
    if (bkErr) throw bkErr;
    const { isFabHotelsChannelBooking } = await import("@/lib/fabhotels-rates");
    const isFab = isFabHotelsChannelBooking(bk as any);
    if (!opts.allowOverride || isFab) {
      const { listGuestDocuments } = await import("@/lib/guest-documents-api");
      const documents = await listGuestDocuments(id);
      if (documents.length === 0) {
        throw new Error(
          isFab
            ? "FabHotels Policy: Guest ID document is mandatory for all FabHotels check-ins. Force Check-In is disabled."
            : "Guest documents are required before check-in.",
        );
      }
    }
  }
  if (status === "Checked-Out") {
    const { assertCheckoutAllowed } = await import("@/lib/checkout-validation");
    await assertCheckoutAllowed(id, opts);
  }
  // Read prior status so we can fire housekeeping side-effects only on real
  // transitions into Checked-Out (idempotent no-ops must not re-fire the hook).
  const { data: prior } = await supabase
    .from("bookings" as any)
    .select("status")
    .eq("id", id)
    .maybeSingle();
  const previousStatus = (prior as any)?.status ?? null;

  const { error } = await supabase.from("bookings" as any).update({ status }).eq("id", id);
  if (error) throw error;

  if (status === "Checked-In" && previousStatus !== "Checked-In") {
    void import("@/lib/conversion-events.functions")
      .then(({ enqueuePmsBookingConversion }) =>
        enqueuePmsBookingConversion({ data: { booking_id: id, kind: "purchase" } }),
      )
      .catch(() => {});
  }

  // Lifecycle fan-out — a booking-level status change must reach every room
  // item, otherwise items stay 'Confirmed' on a departed booking (the BJP
  // Aditya / HEXB-310C65 inconsistency). Shared engine: booking-item-lifecycle.
  try {
    const { fanOutBookingStatusToItems } = await import("@/lib/booking-item-lifecycle");
    await fanOutBookingStatusToItems(id, status, opts);
  } catch {
    /* non-blocking — never fail the status change on item fan-out */
  }

  // Housekeeping fanout — centralized here so every path (booking detail,
  // Night Audit bulk, Critical Tasks, guest portal) triggers the correct
  // side-effect. Non-blocking — hooks own their error logging.
  if ((status === "Checked-Out" || status === "Stay Completed") && previousStatus !== status) {
    // UAT-053: release physical occupancy on the business date so the room is
    // immediately reusable for a same-day arrival and the departed booking's
    // historical segment stays intact (shared segment engine, no rewrites).
    try {
      const { closeOpenSegmentsForBooking } = await import("@/lib/booking-item-operations-api");
      await closeOpenSegmentsForBooking(id);
    } catch {
      /* non-blocking — status change must never fail on segment trimming */
    }
  }

  if (status === "Checked-Out" && previousStatus !== "Checked-Out") {
    try {
      const { onBookingCheckedOut } = await import("@/lib/hk-checkout-hook");
      await onBookingCheckedOut(id);
    } catch {
      /* hook already logs its own failures; never block the status change */
    }
    void import("@/lib/post-stay-followups.functions")
      .then(({ createPostStayFollowupDraftFn }) =>
        createPostStayFollowupDraftFn({ data: { bookingId: id } }),
      )
      .catch(() => {
        /* non-blocking — never fail checkout if draft creation fails */
      });

  } else if (status === "Checked-In" && previousStatus !== "Checked-In") {
    try {
      const { onBookingCheckedIn } = await import("@/lib/hk-checkout-hook");
      await onBookingCheckedIn(id);
    } catch {
      /* non-blocking */
    }
  }
}

export async function setAdvancePaid(_id: string, _advance_paid: number): Promise<never> {
  throw new Error(
    "Direct updates to bookings.advance_paid are disabled. Record a payment or refund via createBookingPayment instead.",
  );
}

export async function softDeleteBooking(params: {
  id: string;
  reason: string;
  notes?: string | null;
}) {
  const trimmedReason = params.reason?.trim();
  if (!trimmedReason) {
    throw new Error("A deletion reason is required to delete a booking.");
  }

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not signed in");

  const fullReason = params.notes?.trim()
    ? `${trimmedReason}: ${params.notes.trim()}`
    : trimmedReason;

  // 1. Fetch booking summary for audit trail
  const { data: b } = await supabase
    .from("bookings" as any)
    .select("booking_reference, guest_name, property_id")
    .eq("id", params.id)
    .maybeSingle();
  const summaryRow = b as { booking_reference?: string | null; guest_name?: string | null; property_id?: string | null } | null;

  // 2. Mark soft-deleted (DB trigger also clears room_id and releases active room holds)
  const { error } = await supabase
    .from("bookings" as any)
    .update({
      deleted_at: new Date().toISOString(),
      deleted_by: user.id,
      deletion_reason: fullReason,
      room_id: null,
    } as any)
    .eq("id", params.id);
  if (error) throw error;

  // 3. Log immutable entry to activity_log
  try {
    const { logActivity } = await import("@/lib/activity-log");
    await logActivity({
      page: "Booking Detail",
      action: "booking_soft_deleted",
      entity_type: "booking",
      entity_id: params.id,
      entity_reference: summaryRow?.booking_reference ?? null,
      summary: `Booking ${summaryRow?.booking_reference || params.id} for ${summaryRow?.guest_name || "Guest"} moved to Recycle Bin (${fullReason})`,
      property_id: summaryRow?.property_id ?? null,
      metadata: {
        booking_reference: summaryRow?.booking_reference ?? null,
        guest_name: summaryRow?.guest_name ?? null,
        reason: fullReason,
        deleted_by: user.id,
        property_id: summaryRow?.property_id ?? null,
      },
    });
  } catch (err) {
    console.error("Failed to log activity for soft delete:", err);
  }
}

export async function restoreBooking(id: string) {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not signed in");

  const { data: b } = await supabase
    .from("bookings" as any)
    .select("booking_reference, guest_name, property_id, deletion_reason")
    .eq("id", id)
    .maybeSingle();
  const summaryRow = b as { booking_reference?: string | null; guest_name?: string | null; property_id?: string | null; deletion_reason?: string | null } | null;

  const { error } = await supabase
    .from("bookings" as any)
    .update({
      deleted_at: null,
      deleted_by: null,
      deletion_reason: null,
    } as any)
    .eq("id", id);
  if (error) throw error;

  try {
    const { logActivity } = await import("@/lib/activity-log");
    await logActivity({
      page: "Recycle Bin",
      action: "booking_restored",
      entity_type: "booking",
      entity_id: id,
      entity_reference: summaryRow?.booking_reference ?? null,
      summary: `Booking ${summaryRow?.booking_reference || id} for ${summaryRow?.guest_name || "Guest"} restored from Recycle Bin`,
      property_id: summaryRow?.property_id ?? null,
      metadata: {
        booking_reference: summaryRow?.booking_reference ?? null,
        guest_name: summaryRow?.guest_name ?? null,
        previous_reason: summaryRow?.deletion_reason ?? null,
        restored_by: user.id,
        property_id: summaryRow?.property_id ?? null,
      },
    });
  } catch (err) {
    console.error("Failed to log activity for restore:", err);
  }
}

/** @deprecated Hard deletion is replaced by 45-day soft-delete via `softDeleteBooking`. */
export async function deleteBooking(id: string) {
  return softDeleteBooking({ id, reason: "Other", notes: "Legacy delete fallback" });
}

/** Collect / hold a refundable security deposit (0% GST) on an existing booking. */
export async function collectSecurityDeposit(input: {
  bookingId: string;
  amount: number;
  paymentMode?: string | null;
  notes?: string | null;
  recordInLedger?: boolean;
}) {
  const depositAmt = Math.round(Math.max(0, Number(input.amount) || 0) * 100) / 100;
  if (!(depositAmt > 0)) {
    throw new Error("Deposit amount must be greater than ₹0.");
  }

  const { data: booking, error: readErr } = await supabase
    .from("bookings" as any)
    .select("id, customer_id, security_deposit_amount, security_deposit_status, security_deposit_notes")
    .eq("id", input.bookingId)
    .maybeSingle();
  if (readErr) throw readErr;
  if (!booking) throw new Error("Booking not found");
  const b = booking as any;

  const mode = (input.paymentMode ?? "").trim() || "Cash";
  const prevStatus = String(b.security_deposit_status ?? "none");
  const prevAmt = Math.max(0, Number(b.security_deposit_amount ?? 0) || 0);
  const nextTotal = prevStatus === "held" ? prevAmt + depositAmt : depositAmt;
  const noteText =
    input.notes?.trim() ||
    b.security_deposit_notes ||
    `Refundable security deposit held (${mode})`;

  const { error } = await supabase
    .from("bookings" as any)
    .update({
      security_deposit_amount: nextTotal,
      security_deposit_status: "held",
      security_deposit_notes: noteText,
      security_deposit_refunded_at: null,
      security_deposit_refund_mode: null,
    } as any)
    .eq("id", input.bookingId);
  if (error) throw error;

  if (input.recordInLedger) {
    const { createBookingPayment } = await import("@/lib/booking-payments-api");
    const { data: { user } } = await supabase.auth.getUser();
    const collectedBy = (user?.user_metadata as any)?.display_name || user?.email || "Front Desk";
    const normalizedMode = /upi|phonepe|gpay|paytm/i.test(mode) ? "UPI" : mode;
    await createBookingPayment({
      booking_id: input.bookingId,
      customer_id: b.customer_id ?? null,
      amount: depositAmt,
      payment_mode: normalizedMode,
      collected_by: collectedBy,
      notes: `Security deposit held (${noteText})`,
      skip_screenshot_check: true,
    });
  }

  try {
    const { logBookingActivity } = await import("@/lib/booking-activities-api");
    await logBookingActivity({
      booking_id: input.bookingId,
      action: "security_deposit_held" as any,
      from_status: prevStatus,
      to_status: "held",
      notes: `Held security deposit ₹${depositAmt.toLocaleString("en-IN")} via ${mode}${input.notes?.trim() ? ` · ${input.notes.trim()}` : ""}`,
    });
  } catch { /* non-blocking */ }

  return { amount: nextTotal, status: "held" as SecurityDepositStatus };
}

/** Refund a held security deposit, timestamping & logging an audit entry. */
export async function refundSecurityDeposit(input: {
  bookingId: string;
  refundMode: string;
  notes?: string | null;
}) {
  const { data: booking, error: readErr } = await supabase
    .from("bookings" as any)
    .select("id, customer_id, amount, advance_paid, security_deposit_amount, security_deposit_status, security_deposit_notes")
    .eq("id", input.bookingId)
    .maybeSingle();
  if (readErr) throw readErr;
  if (!booking) throw new Error("Booking not found");
  const b = booking as any;
  const depositAmt = Math.max(0, Number(b.security_deposit_amount ?? 0));
  if (depositAmt <= 0 || b.security_deposit_status !== "held") {
    throw new Error("No held security deposit available to refund.");
  }

  const { data: chargeRows } = await supabase
    .from("booking_charges" as any)
    .select("amount")
    .eq("booking_id", input.bookingId);
  const chargesTotal = ((chargeRows ?? []) as any[]).reduce((s, r) => s + Number(r.amount || 0), 0);
  const excessPaid = Math.max(0, Number(b.advance_paid ?? 0) - (Number(b.amount ?? 0) + chargesTotal));
  const refundOutflow = Math.min(depositAmt, excessPaid);

  const nowIso = new Date().toISOString();
  const { error } = await supabase
    .from("bookings" as any)
    .update({
      security_deposit_status: "refunded",
      security_deposit_refunded_at: nowIso,
      security_deposit_refund_mode: input.refundMode,
      security_deposit_notes: input.notes?.trim() || b.security_deposit_notes || null,
    } as any)
    .eq("id", input.bookingId);
  if (error) throw error;

  if (refundOutflow > 0) {
    const { createBookingPayment } = await import("@/lib/booking-payments-api");
    const { data: { user } } = await supabase.auth.getUser();
    const collectedBy = (user?.user_metadata as any)?.display_name || user?.email || "Front Desk";
    await createBookingPayment({
      booking_id: input.bookingId,
      customer_id: b.customer_id ?? null,
      amount: refundOutflow,
      payment_mode: input.refundMode,
      collected_by: collectedBy,
      is_refund: true,
      refund_reason: "Refundable security deposit returned",
      notes: input.notes?.trim() || "Security deposit refund",
    });
  }

  try {
    const { logBookingActivity } = await import("@/lib/booking-activities-api");
    await logBookingActivity({
      booking_id: input.bookingId,
      action: "security_deposit_refunded" as any,
      from_status: "held",
      to_status: "refunded",
      notes: `Refunded security deposit ₹${depositAmt.toLocaleString("en-IN")} via ${input.refundMode}${input.notes?.trim() ? ` · ${input.notes.trim()}` : ""}`,
    });
  } catch { /* non-blocking */ }
}

/** Claim incidentals/damage charges from a held security deposit and forfeit or refund remainder. */
export async function claimSecurityDepositIncidentals(input: {
  bookingId: string;
  claimAmount: number;
  description: string;
  refundRemainder?: boolean;
  refundMode?: string;
  notes?: string | null;
}) {
  const { data: booking, error: readErr } = await supabase
    .from("bookings" as any)
    .select("id, customer_id, amount, advance_paid, security_deposit_amount, security_deposit_status, security_deposit_notes")
    .eq("id", input.bookingId)
    .maybeSingle();
  if (readErr) throw readErr;
  if (!booking) throw new Error("Booking not found");
  const b = booking as any;
  const depositAmt = Math.max(0, Number(b.security_deposit_amount ?? 0));
  if (depositAmt <= 0 || b.security_deposit_status !== "held") {
    throw new Error("No held security deposit available to claim.");
  }

  const claimAmt = Math.round(Math.max(0, Number(input.claimAmount) || 0) * 100) / 100;
  if (claimAmt <= 0 || claimAmt > depositAmt) {
    throw new Error(`Claim amount must be between ₹1 and ₹${depositAmt.toLocaleString("en-IN")}.`);
  }

  const { data: chargeRows } = await supabase
    .from("booking_charges" as any)
    .select("amount")
    .eq("booking_id", input.bookingId);
  const priorCharges = ((chargeRows ?? []) as any[]).reduce((s, r) => s + Number(r.amount || 0), 0);
  const excessPaidBeforeClaim = Math.max(0, Number(b.advance_paid ?? 0) - (Number(b.amount ?? 0) + priorCharges));

  const { createBookingCharge } = await import("@/lib/booking-charges-api");
  await createBookingCharge({
    booking_id: input.bookingId,
    category: "Other",
    other_description: input.description.trim() || "Incidentals / Damage claim",
    quantity: 1,
    unit_price: claimAmt,
    notes: `Claimed from security deposit (₹${depositAmt.toLocaleString("en-IN")})`,
  });

  const remainder = Math.max(0, Math.round((depositAmt - claimAmt) * 100) / 100);
  const nextStatus: SecurityDepositStatus = remainder > 0 && input.refundRemainder ? "refunded" : "forfeited";
  const nowIso = new Date().toISOString();
  const refundMode = input.refundMode || "Cash";

  const { error } = await supabase
    .from("bookings" as any)
    .update({
      security_deposit_status: nextStatus,
      security_deposit_refunded_at: nextStatus === "refunded" ? nowIso : null,
      security_deposit_refund_mode: nextStatus === "refunded" ? refundMode : null,
      security_deposit_notes: input.notes?.trim()
        || `${input.description.trim() || "Incidentals"}: ₹${claimAmt.toLocaleString("en-IN")} claimed${remainder > 0 ? ` · ₹${remainder.toLocaleString("en-IN")} ${nextStatus}` : ""}`,
    } as any)
    .eq("id", input.bookingId);
  if (error) throw error;

  if (nextStatus === "refunded" && remainder > 0) {
    const excessAfterClaim = Math.max(0, excessPaidBeforeClaim - claimAmt);
    const refundOutflow = Math.min(remainder, excessAfterClaim);
    if (refundOutflow > 0) {
      const { createBookingPayment } = await import("@/lib/booking-payments-api");
      const { data: { user } } = await supabase.auth.getUser();
      const collectedBy = (user?.user_metadata as any)?.display_name || user?.email || "Front Desk";
      await createBookingPayment({
        booking_id: input.bookingId,
        customer_id: b.customer_id ?? null,
        amount: refundOutflow,
        payment_mode: refundMode,
        collected_by: collectedBy,
        is_refund: true,
        refund_reason: "Balance security deposit returned after incidental claim",
        notes: input.description.trim() || "Deposit remainder refund",
      });
    }
  }

  try {
    const { logBookingActivity } = await import("@/lib/booking-activities-api");
    await logBookingActivity({
      booking_id: input.bookingId,
      action: "security_deposit_claimed" as any,
      from_status: "held",
      to_status: nextStatus,
      notes: `Claimed ₹${claimAmt.toLocaleString("en-IN")} for ${input.description.trim() || "incidentals"}${remainder > 0 ? ` · balance ₹${remainder.toLocaleString("en-IN")} ${nextStatus}` : ""}`,
    });
  } catch { /* non-blocking */ }
}

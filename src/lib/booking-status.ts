/**
 * Single source of truth for booking STATUS transitions.
 *
 * Strictly separate from `updateBookingStay()` which handles ONLY room/date
 * mutations. This helper handles ONLY status transitions:
 *   - Reserved → Checked-In
 *   - Checked-In → Checked-Out
 *   - Cancellations / No-Show
 *   - Reverts (Checked-In→prior, Checked-Out→Checked-In)
 *
 * Status mutations never modify check_in / check_out / room_id.
 * Stay mutations never modify status.
 */

import { supabase } from "@/integrations/supabase/client";
import { setBookingStatus, getBooking } from "@/lib/bookings-api";
import { assertBookingRevertAllowed } from "@/lib/booking-cancellation-access";
import { logBookingActivity } from "@/lib/booking-activities-api";
import type { BookingStatus } from "@/lib/mock-data";
import { logActivity, type ActivityAction, type ActivitySource } from "@/lib/activity-log";

export const TERMINAL_INACTIVE_BOOKING_STATUSES = new Set(["Cancelled", "No-Show"]);

export function isOperationalActiveBookingStatus(status?: string | null): boolean {
  return !TERMINAL_INACTIVE_BOOKING_STATUSES.has(String(status ?? "").trim());
}

export function filterActiveOperationalBookings<T extends { status?: string | null }>(rows: readonly T[]): T[] {
  return rows.filter((row) => isOperationalActiveBookingStatus(row.status));
}

export type TransitionKind =
  | "check_in"
  | "check_out"
  | "cancel"
  | "no_show"
  | "revert_check_in"
  | "revert_check_out";

const ACTION_FOR: Record<TransitionKind, ActivityAction> = {
  check_in: "guest_checked_in",
  check_out: "guest_checked_out",
  cancel: "booking_cancelled",
  no_show: "booking_no_show",
  revert_check_in: "guest_check_in_reverted",
  revert_check_out: "guest_check_out_reverted",
};

const TARGET_STATUS: Partial<Record<TransitionKind, BookingStatus>> = {
  check_in: "Checked-In" as BookingStatus,
  check_out: "Checked-Out" as BookingStatus,
  cancel: "Cancelled" as BookingStatus,
  no_show: "No-Show" as BookingStatus,
};

export interface TransitionInput {
  booking_id: string;
  kind: TransitionKind;
  /** Required for cancel / revert; recommended otherwise. */
  reason?: string | null;
  /** When reverting, the status to roll back to. */
  revert_to_status?: BookingStatus;
  /** Owner/Admin-only bypass for gates such as missing documents. */
  allow_override?: boolean;
  source?: ActivitySource;
  page?: string;
  correlation_id?: string | null;
  metadata?: Record<string, any> | null;
}

export interface TransitionResult {
  booking_id: string;
  from_status: string | null;
  to_status: string;
}

export async function transitionBookingStatus(
  input: TransitionInput,
): Promise<TransitionResult> {
  const { booking_id, kind } = input;
  if (!booking_id) throw new Error("Missing booking id.");

  const current = await getBooking(booking_id);
  if (!current) throw new Error("Booking not found.");
  const from = (current.status as string | null) ?? null;

  let to: BookingStatus;
  if (kind === "revert_check_in") {
    to = (input.revert_to_status ?? "Confirmed") as BookingStatus;
  } else if (kind === "revert_check_out") {
    to = (input.revert_to_status ?? "Checked-In") as BookingStatus;
  } else {
    to = TARGET_STATUS[kind]!;
  }

  let needsItemFanout = false;
  if (to === "Checked-In" || to === "Checked-Out") {
    const { data: pendingItems } = await supabase
      .from("booking_items" as any)
      .select("id, item_status")
      .eq("booking_id", booking_id)
      .not("item_status", "in", `(${to},Removed,Cancelled)`);
    if (pendingItems && pendingItems.length > 0) {
      needsItemFanout = true;
    }
  }

  if (from === to && !needsItemFanout) {
    return { booking_id, from_status: from, to_status: to };
  }

  await setBookingStatus(booking_id, to, { allowOverride: input.allow_override, overrideReason: input.reason ?? undefined });

  await logActivity({
    page: input.page ?? "Bookings",
    action: ACTION_FOR[kind],
    entity_type: "booking",
    entity_id: booking_id,
    entity_reference: (current as any).booking_reference ?? null,
    summary: `${from ?? "—"} → ${to}${input.reason ? ` · ${input.reason}` : ""}`,
    before: { status: from },
    after: { status: to },
    metadata: input.metadata ?? (input.reason ? { reason: input.reason } : null),
    source: input.source ?? "manual",
    correlation_id: input.correlation_id ?? null,
  });

  // Touch updated_at for downstream listeners
  void supabase.from("bookings" as any).update({ updated_at: new Date().toISOString() } as any).eq("id", booking_id);

  // Notify operators on terminal/lifecycle events.
  if (kind === "cancel" || kind === "no_show") {
    void import("@/lib/notification-engine").then(({ emitBookingCancelled }) =>
      emitBookingCancelled({
        id: booking_id,
        booking_reference: (current as any).booking_reference ?? null,
        guest_name: (current as any).guest_name ?? null,
        reason: input.reason ?? (kind === "no_show" ? "No-Show" : null),
        property_id: (current as any).property_id ?? null,
      }),
    );
  }

  return { booking_id, from_status: from, to_status: to };
}

export interface ReactivateBookingInput {
  bookingId: string;
  reason: string;
  staffName?: string | null;
}

export function resolveRestoredBookingStatus(
  advancePaid: number,
  amount: number,
): "Confirmed" | "Advance Paid" | "Full Paid" {
  const paid = Math.max(0, Number(advancePaid) || 0);
  const total = Math.max(0, Number(amount) || 0);
  if (paid > 0 && paid < total) return "Advance Paid";
  if (paid >= total && total > 0) return "Full Paid";
  return "Confirmed";
}

export async function reactivateCancelledBooking(input: ReactivateBookingInput): Promise<{
  bookingId: string;
  fromStatus: "Cancelled" | "No-Show";
  targetStatus: "Confirmed" | "Advance Paid" | "Full Paid";
}> {
  await assertBookingRevertAllowed();

  const cleanReason = String(input.reason ?? "").trim();
  if (!cleanReason) {
    throw new Error("A restoration reason is required.");
  }

  const current = await getBooking(input.bookingId);
  if (!current) throw new Error("Booking not found.");

  const fromStatus = current.status as string;
  if (fromStatus !== "Cancelled" && fromStatus !== "No-Show") {
    throw new Error("Only Cancelled or No-Show bookings can be restored.");
  }

  const targetStatus = resolveRestoredBookingStatus(
    Number((current as any).advance_paid ?? 0),
    Number((current as any).amount ?? 0),
  );
  const nowIso = new Date().toISOString();

  const { error: upErr } = await supabase
    .from("bookings" as any)
    .update({
      status: targetStatus,
      cancel_reason: null,
      cancel_refund_amount: null,
      cancel_refund_mode: null,
      cancel_refund_at: null,
      room_id: null,
      updated_at: nowIso,
    } as any)
    .eq("id", input.bookingId);
  if (upErr) throw upErr;

  const { error: itemErr } = await supabase
    .from("booking_items" as any)
    .update({
      item_status: "Confirmed",
      assigned_room_id: null,
      updated_at: nowIso,
    } as any)
    .eq("booking_id", input.bookingId)
    .in("item_status", ["Cancelled", "No-Show"]);
  if (itemErr) throw itemErr;

  const { error: assignErr } = await supabase
    .from("booking_room_assignments" as any)
    .delete()
    .eq("booking_id", input.bookingId);
  if (assignErr) throw assignErr;

  const actor = input.staffName?.trim() || "Staff";
  await logBookingActivity({
    booking_id: input.bookingId,
    action: "reactivated",
    from_status: fromStatus,
    to_status: targetStatus,
    notes: `Restored from ${fromStatus} to ${targetStatus}. Reason: ${cleanReason} · by ${actor}`,
    metadata: {
      revert_type: fromStatus === "Cancelled" ? "cancellation_reverted" : "no_show_reverted",
      reason: cleanReason,
      staff: actor,
    },
  });

  try {
    const { emitNotification } = await import("@/lib/notification-engine");
    const ref = (current as any).booking_reference ?? input.bookingId;
    const guest = (current as any).guest_name ?? "Guest";
    await emitNotification({
      type: "booking_restored",
      title: `Booking ${ref} Restored (${targetStatus})`,
      body: `${guest} restored from ${fromStatus} as Unassigned. Reason: ${cleanReason}. Please assign available rooms.`,
      entity_type: "booking",
      entity_id: input.bookingId,
      entity_reference: ref,
      priority: "high",
      audience_role: "operations",
      propertyId: (current as any).property_id ?? null,
      metadata: {
        booking_id: input.bookingId,
        booking_reference: ref,
        from_status: fromStatus,
        to_status: targetStatus,
        url: `/bookings/${input.bookingId}`,
        deep_link: `/bookings/${input.bookingId}`,
      },
    });
  } catch {
    // Non-blocking notification failure
  }

  return {
    bookingId: input.bookingId,
    fromStatus: fromStatus as "Cancelled" | "No-Show",
    targetStatus,
  };
}

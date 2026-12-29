import { supabase } from "@/integrations/supabase/client";
import { removeAssignment } from "@/lib/booking-room-assignments-api";
import { getBusinessDate } from "@/lib/night-audit-api";
import { dayUseCheckoutDate } from "@/lib/day-use";
import { effectiveCheckoutDate } from "@/lib/early-checkout";
import { addLocalDay } from "@/lib/room-type-availability-core";

export type BookingItemStatus = "Confirmed" | "Checked-In" | "Checked-Out" | "Cancelled" | "No-Show" | "Removed";

export interface BookingItemActivityRow {
  id: string;
  item_id: string;
  booking_id: string;
  actor_id: string | null;
  actor_name: string | null;
  actor_role: string | null;
  action: string;
  field: string | null;
  old_value: string | null;
  new_value: string | null;
  summary: string | null;
  metadata: any;
  created_at: string;
}

async function getActor() {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not signed in");
  return { id: user.id, name: user.email ?? null };
}

async function logItemActivity(input: {
  item_id: string;
  booking_id: string;
  action: string;
  field?: string | null;
  old_value?: string | null;
  new_value?: string | null;
  summary: string;
  metadata?: any;
}) {
  const actor = await getActor();
  await supabase.from("booking_item_activities" as any).insert({
    item_id: input.item_id,
    booking_id: input.booking_id,
    actor_id: actor.id,
    actor_name: actor.name,
    action: input.action,
    field: input.field ?? null,
    old_value: input.old_value ?? null,
    new_value: input.new_value ?? null,
    summary: input.summary,
    metadata: input.metadata ?? null,
  } as any);
}

async function getItem(itemId: string) {
  const { data, error } = await supabase
    .from("booking_items" as any)
    .select("id, booking_id, assigned_room_id, item_status, check_in, check_out, bookings(property_id)")
    .eq("id", itemId)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("Room item not found");
  return data as any;
}

async function getBookingPropertyId(bookingId: string): Promise<string | undefined> {
  const { data } = await supabase
    .from("bookings" as any)
    .select("property_id")
    .eq("id", bookingId)
    .maybeSingle();
  return ((data as any)?.property_id as string | undefined) || undefined;
}

async function getAssignment(assignmentId: string) {
  const { data, error } = await supabase
    .from("booking_room_assignments" as any)
    .select("id, booking_id, room_id, item_id, start_date, end_date")
    .eq("id", assignmentId)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("Room assignment not found");
  return data as any;
}

/**
 * Close an occupancy segment on the business date.
 *
 * REGRESSION FIX (checked-out room disappeared from House View): a same-day
 * arrival + departure used to DELETE the segment row, which erased the room's
 * only link to the departed booking. With no segment, the item is unassigned
 * AND departed, so the placement engine (correctly) refuses to draw a virtual
 * chip — and the room silently vanished from House View.
 *
 * We now keep the row as a ZERO-NIGHT closed segment (`end_date = start_date`,
 * i.e. an empty `[start, end)` daterange). It is real history, renders as a
 * one-day departed chip, and — because the range is empty — it never blocks
 * the GiST exclusion constraint, the conflict trigger, or a same-day re-sale
 * of the room.
 */
const CHECKOUT_CLOSE_REASONS = new Set(["item_check_out", "booking_check_out"]);

export function resolveSegmentCloseDate(
  assignment: { start_date: string; end_date?: string | null },
  reason: string,
  businessDate: string,
  calendarDate?: string,
): string {
  if (CHECKOUT_CLOSE_REASONS.has(reason)) {
    const rawDate = effectiveCheckoutDate(businessDate, calendarDate);
    const capped =
      assignment.end_date && rawDate > assignment.end_date ? assignment.end_date : rawDate;
    return capped > assignment.start_date ? capped : assignment.start_date;
  }
  return businessDate > assignment.start_date ? businessDate : assignment.start_date;
}

async function closeAssignmentSegment(assignment: any, reason: string, businessDateOverride?: string) {
  const businessDate = businessDateOverride ?? (await getBusinessDate(undefined, await getBookingPropertyId(assignment.booking_id)));
  const effectiveDate = resolveSegmentCloseDate(assignment, reason, businessDate);
  const { error } = await supabase
    .from("booking_room_assignments" as any)
    .update({ end_date: effectiveDate, ended_reason: reason } as any)
    .eq("id", assignment.id);
  if (error) throw error;
}



/**
 * Derive the parent booking status from its items after a per-item lifecycle
 * action. Shared engine — see src/lib/booking-item-lifecycle.ts. Non-blocking:
 * an item action must never fail because the parent could not be re-derived.
 */
async function syncParent(bookingId: string) {
  try {
    const [{ syncBookingStatusFromItems }, { syncBookingRoomDetails }] = await Promise.all([
      import("@/lib/booking-item-lifecycle"),
      import("@/lib/booking-pricing-sync"),
    ]);
    await Promise.all([
      syncBookingStatusFromItems(bookingId),
      syncBookingRoomDetails(bookingId),
    ]);
  } catch {
    /* non-blocking */
  }
}

export async function checkInBookingItem(
  itemId: string,
  opts: { allowOverride?: boolean } = {},
) {
  const initial = await getItem(itemId);
  const { error: linkError } = await supabase.rpc("reconcile_checkin_room_links", { p_booking_id: initial.booking_id });
  if (linkError) throw linkError;
  const item = await getItem(itemId);
  if (!item.assigned_room_id) throw new Error("Assign a room before item check-in.");
  const { data: bk, error: bkErr } = await supabase
    .from("bookings" as any)
    .select("lead_source, source_channel, booking_reference")
    .eq("id", item.booking_id)
    .maybeSingle();
  if (bkErr) throw bkErr;
  const { isFabHotelsChannelBooking } = await import("@/lib/fabhotels-rates");
  const isFab = isFabHotelsChannelBooking(bk as any);
  if (!opts.allowOverride || isFab) {
    const { listGuestDocuments } = await import("@/lib/guest-documents-api");
    const documents = await listGuestDocuments(item.booking_id);
    if (documents.length === 0) {
      throw new Error(
        isFab
          ? "FabHotels Policy: Guest ID document is mandatory for all FabHotels check-ins. Force Check-In is disabled."
          : "Guest documents are required before check-in.",
      );
    }
  }
  const previous = item.item_status ?? "Confirmed";
  const { error } = await supabase
    .from("booking_items" as any)
    .update({ item_status: "Checked-In", checked_in_at: new Date().toISOString() } as any)
    .eq("id", itemId);
  if (error) throw error;
  // Housekeeping parity with booking-level check-in: the arriving room needs
  // its service task regardless of which surface triggered the check-in.
  // Idempotent + non-blocking.
  try {
    const { onBookingCheckedIn } = await import("@/lib/hk-checkout-hook");
    await onBookingCheckedIn(item.booking_id);
  } catch {
    /* non-blocking housekeeping fanout */
  }
  await logItemActivity({
    item_id: itemId,
    booking_id: item.booking_id,
    action: "item_check_in",
    field: "item_status",
    old_value: previous,
    new_value: "Checked-In",
    summary: "Room item checked in",
    metadata: { room_id: item.assigned_room_id },
  });
  await syncParent(item.booking_id);

  void import("@/lib/conversion-events.functions")
    .then(({ enqueuePmsBookingConversion }) =>
      enqueuePmsBookingConversion({ data: { booking_id: item.booking_id, kind: "purchase" } }),
    )
    .catch(() => {});
}

export async function checkOutBookingItem(itemId: string, opts: { allowOverride?: boolean; overrideReason?: string } = {}) {
  const item = await getItem(itemId);
  if (!item.assigned_room_id) throw new Error("No room assigned to check out.");
  // Shared checkout validation — same gate used by booking-level, item-level
  // and (future) bulk checkout. Balance-due blocks unless caller passes an
  // admin override. Overpayment always blocks (refund the excess first).
  const { assertCheckoutAllowed } = await import("@/lib/checkout-validation");
  await assertCheckoutAllowed(item.booking_id, opts);
  const previous = item.item_status ?? "Confirmed";
  const propertyId = (item.bookings?.property_id as string | undefined) ?? (await getBookingPropertyId(item.booking_id));
  const businessDate = await getBusinessDate(undefined, propertyId);
  const checkoutDate = effectiveCheckoutDate(businessDate);
  const occupancyDate = dayUseCheckoutDate(item.check_in, item.check_out, businessDate);
  const { data: activeAssignment, error: activeErr } = await supabase
    .from("booking_room_assignments" as any)
    .select("id, booking_id, room_id, item_id, start_date, end_date")
    .eq("item_id", itemId)
    .eq("room_id", item.assigned_room_id)
    .lte("start_date", occupancyDate)
    .gt("end_date", occupancyDate)
    .order("start_date", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (activeErr) throw activeErr;

  const { error } = await supabase
    .from("booking_items" as any)
    .update({ assigned_room_id: null, item_status: "Checked-Out", checked_out_at: new Date().toISOString() } as any)
    .eq("id", itemId);
  if (error) throw error;
  if (activeAssignment) {
    await closeAssignmentSegment(activeAssignment, "item_check_out", checkoutDate);
  } else {
    // Fallback for un-checked-in or date-shifted rooms: close any remaining open
    // segment for this item so no orphaned open assignment blocks future inventory.
    const { data: openSegs } = await supabase
      .from("booking_room_assignments" as any)
      .select("id, booking_id, room_id, item_id, start_date, end_date")
      .eq("item_id", itemId)
      .is("ended_reason", null);
    for (const seg of (openSegs ?? []) as any[]) {
      await closeAssignmentSegment(seg, "item_check_out", checkoutDate);
    }
  }
  try {
    const { onBookingItemCheckedOut } = await import("@/lib/hk-checkout-hook");
    await onBookingItemCheckedOut(item.booking_id, itemId, item.assigned_room_id);
  } catch {
    /* non-blocking housekeeping fanout */
  }
  await logItemActivity({
    item_id: itemId,
    booking_id: item.booking_id,
    action: "item_check_out",
    field: "item_status",
    old_value: previous,
    new_value: "Checked-Out",
    summary: "Room item checked out",
    metadata: { room_id: item.assigned_room_id },
  });
  await syncParent(item.booking_id);
}

/**
 * UAT-053 — Booking-level checkout closure.
 *
 * Booking-level Check-Out (`setBookingStatus`) used to leave occupancy segments
 * open until the original check-out date. The room then still looked occupied
 * for the rest of the stay window, so a same-day arrival assigned to that room
 * collided with the departed booking on House View (making it appear replaced).
 *
 * This closes every still-open segment of the booking on the business date via
 * the SAME shared segment engine used by item check-out. History is never
 * rewritten: only the open tail is trimmed and stamped with `ended_reason`.
 */
export async function closeOpenSegmentsForBooking(bookingId: string, reason = "booking_check_out") {
  const propertyId = await getBookingPropertyId(bookingId);
  const businessDate = await getBusinessDate(undefined, propertyId);
  const effectiveDate = CHECKOUT_CLOSE_REASONS.has(reason)
    ? effectiveCheckoutDate(businessDate)
    : businessDate;
  const { data, error } = await supabase
    .from("booking_room_assignments" as any)
    .select("id, booking_id, room_id, item_id, start_date, end_date")
    .eq("booking_id", bookingId)
    .is("ended_reason", null);
  if (error) throw error;
  for (const seg of ((data ?? []) as any[])) {
    await closeAssignmentSegment(seg, reason, effectiveDate);
  }
}


/**
 * Revert an item's Check-In. Inverse of `checkInBookingItem`:
 *   • status → Confirmed, `checked_in_at` cleared.
 *   • Existing room assignment segment is preserved (no historical rewrite).
 *   • Activity `item_check_in_reverted` logged.
 * Routed through the same shared orchestration layer so booking-level
 * "Revert All Check-Ins" simply iterates over items.
 */
export async function revertItemCheckIn(itemId: string) {
  const item = await getItem(itemId);
  const previous = item.item_status ?? "Confirmed";
  if (previous !== "Checked-In") throw new Error("Only Checked-In items can be reverted.");
  const { error } = await supabase
    .from("booking_items" as any)
    .update({ item_status: "Confirmed", checked_in_at: null } as any)
    .eq("id", itemId);
  if (error) throw error;
  await logItemActivity({
    item_id: itemId,
    booking_id: item.booking_id,
    action: "item_check_in_reverted",
    field: "item_status",
    old_value: previous,
    new_value: "Confirmed",
    summary: "Item check-in reverted",
    metadata: { room_id: item.assigned_room_id },
  });
  await syncParent(item.booking_id);
}

/**
 * Revert an item's Check-Out. Inverse of `checkOutBookingItem`:
 *   • status → Checked-In, `checked_out_at` cleared.
 *   • Re-opens the most recent segment that was closed by item_check_out
 *     (or previously extends its end_date forward to the booking's check-out)
 *     when it is safe to do so (no overlap conflict).
 *   • Activity `item_check_out_reverted` logged.
 */
export async function revertItemCheckOut(itemId: string) {
  const { data: cur, error: readErr } = await supabase
    .from("booking_items" as any)
    .select("id, booking_id, item_status, assigned_room_id, check_in, check_out")
    .eq("id", itemId)
    .maybeSingle();
  if (readErr) throw readErr;
  if (!cur) throw new Error("Room item not found");
  const item = cur as any;
  if ((item.item_status ?? "") !== "Checked-Out")
    throw new Error("Only Checked-Out items can be reverted.");

  // Find the most recently-closed segment for this item to re-open.
  const { data: segs } = await supabase
    .from("booking_room_assignments" as any)
    .select("id, room_id, start_date, end_date, ended_reason")
    .eq("item_id", itemId)
    .order("end_date", { ascending: false })
    .limit(1);
  const seg = (segs ?? [])[0] as any | undefined;

  let restoredRoomId: string | null = null;
  let conflictRoomLabel: string | null = null;
  const CHECKOUT_REASONS = new Set(["item_check_out", "booking_check_out", null, undefined, ""]);
  if (seg && CHECKOUT_REASONS.has(seg.ended_reason)) {
    // Extend segment back to the booking's original check_out (exclusive).
    const targetEnd = item.check_in === item.check_out ? addLocalDay(item.check_in) : item.check_out as string;
    if (targetEnd > seg.end_date) {
      const { error: upErr } = await supabase
        .from("booking_room_assignments" as any)
        .update({ end_date: targetEnd, ended_reason: null } as any)
        .eq("id", seg.id);
      // Overlap-guarded by GiST exclusion; if it collides, cannot restore.
      if (!upErr) restoredRoomId = seg.room_id;
      else {
        const { data: rm } = await supabase
          .from("rooms" as any)
          .select("room_number")
          .eq("id", seg.room_id)
          .maybeSingle();
        conflictRoomLabel = ((rm as any)?.room_number as string) ?? "the previous room";
      }
    } else {
      restoredRoomId = seg.room_id;
    }
  }

  // Refuse to leave the item in an invalid Checked-In-without-room state.
  // checkOutBookingItem clears assigned_room_id, so if we cannot re-open the
  // prior segment (another booking now occupies the room, or the segment was
  // closed for a different reason like room_removed), the revert is unsafe.
  const finalRoomId = restoredRoomId ?? item.assigned_room_id;
  if (conflictRoomLabel) {
    throw new Error(
      `Room ${conflictRoomLabel} is already occupied by another guest. Please release or reassign that room first so that revert check-out can be completed.`,
    );
  }
  if (!finalRoomId) {
    throw new Error(
      "Cannot revert check-out: the previous room is no longer available. Assign a room to this item instead.",
    );
  }

  const { error } = await supabase
    .from("booking_items" as any)
    .update({
      item_status: "Checked-In",
      checked_out_at: null,
      assigned_room_id: finalRoomId,
    } as any)
    .eq("id", itemId);
  if (error) throw error;

  await logItemActivity({
    item_id: itemId,
    booking_id: item.booking_id,
    action: "item_check_out_reverted",
    field: "item_status",
    old_value: "Checked-Out",
    new_value: "Checked-In",
    summary: restoredRoomId ? "Item check-out reverted (segment re-opened)" : "Item check-out reverted",
    metadata: { room_id: restoredRoomId },
  });
  await syncParent(item.booking_id);
}

export async function removeRoomFromBookingItem(input: { itemId: string; assignmentId: string }) {
  const item = await getItem(input.itemId);
  if (item.item_status === "Checked-In" || item.item_status === "Checked-Out") {
    throw new Error("Cannot unassign a room from a checked-in or checked-out stay. Use Room Move or Check-Out instead.");
  }
  const assignment = await getAssignment(input.assignmentId);
  const propertyId = (item.bookings?.property_id as string | undefined) ?? (await getBookingPropertyId(item.booking_id));
  const businessDate = await getBusinessDate(undefined, propertyId);
  const started = assignment.start_date < businessDate;
  if (started) {
    await closeAssignmentSegment(assignment, "room_removed", businessDate);
  } else {
    await removeAssignment(item.booking_id, input.assignmentId);
  }
  const { error } = await supabase
    .from("booking_items" as any)
    .update({ assigned_room_id: null } as any)
    .eq("id", input.itemId);
  if (error) throw error;
  await logItemActivity({
    item_id: input.itemId,
    booking_id: item.booking_id,
    action: "item_room_removed",
    field: "assigned_room_id",
    old_value: item.assigned_room_id ?? null,
    new_value: null,
    summary: "Room removed from item",
    metadata: { assignment_id: input.assignmentId },
  });
  await syncParent(item.booking_id);
}

export async function listBookingItemActivities(bookingId: string) {
  const { data, error } = await supabase
    .from("booking_item_activities" as any)
    .select("*")
    .eq("booking_id", bookingId)
    .order("created_at", { ascending: false });
  if (error) throw error;
  return (data ?? []) as unknown as BookingItemActivityRow[];
}

/** Timeline scoped to a single operational room (Booking Item). */
export async function listItemActivities(itemId: string) {
  const { data, error } = await supabase
    .from("booking_item_activities" as any)
    .select("*")
    .eq("item_id", itemId)
    .order("created_at", { ascending: false });
  if (error) throw error;
  return (data ?? []) as unknown as BookingItemActivityRow[];
}

/**
 * Milestone 1 — update primary occupant on a Booking Item.
 * Reception frequently records the person actually staying in a room, which
 * may differ from the booking holder (corporate stays, group bookings).
 */
export async function updateBookingItemOccupant(input: {
  itemId: string;
  name: string | null;
  phone: string | null;
}) {
  const { data: current, error: readErr } = await supabase
    .from("booking_items" as any)
    .select("id, booking_id, primary_occupant_name, primary_phone")
    .eq("id", input.itemId)
    .maybeSingle();
  if (readErr) throw readErr;
  if (!current) throw new Error("Room item not found");
  const prev = current as any;

  const name = (input.name ?? "").trim() || null;
  const phone = (input.phone ?? "").trim() || null;
  if (prev.primary_occupant_name === name && prev.primary_phone === phone) return;

  const { error } = await supabase
    .from("booking_items" as any)
    .update({ primary_occupant_name: name, primary_phone: phone } as any)
    .eq("id", input.itemId);
  if (error) throw error;

  await logItemActivity({
    item_id: input.itemId,
    booking_id: prev.booking_id,
    action: "item_occupant_updated",
    field: "primary_occupant",
    old_value: `${prev.primary_occupant_name ?? ""} · ${prev.primary_phone ?? ""}`,
    new_value: `${name ?? ""} · ${phone ?? ""}`,
    summary: name ? `Occupant set to ${name}${phone ? ` (${phone})` : ""}` : "Occupant cleared",
  });
}

/**
 * Milestone 1 — update operational notes on a Booking Item.
 * Room-specific reception instructions (e.g. "no housekeeping before 11am").
 * Distinct from booking-level notes.
 */
export async function updateBookingItemOperationalNotes(input: {
  itemId: string;
  notes: string | null;
}) {
  const { data: current, error: readErr } = await supabase
    .from("booking_items" as any)
    .select("id, booking_id, operational_notes")
    .eq("id", input.itemId)
    .maybeSingle();
  if (readErr) throw readErr;
  if (!current) throw new Error("Room item not found");
  const prev = current as any;
  const next = (input.notes ?? "").trim() || null;
  if (prev.operational_notes === next) return;

  const { error } = await supabase
    .from("booking_items" as any)
    .update({ operational_notes: next } as any)
    .eq("id", input.itemId);
  if (error) throw error;

  await logItemActivity({
    item_id: input.itemId,
    booking_id: prev.booking_id,
    action: "item_notes_updated",
    field: "operational_notes",
    old_value: prev.operational_notes ?? null,
    new_value: next,
    summary: next ? "Operational notes updated" : "Operational notes cleared",
  });
}

/**
 * Move an operational room (Booking Item) to a different physical room.
 *
 * Milestone 0 canonical wrapper. Locates the item's currently active segment
 * and delegates to `splitAssignment` — the single server-side room-move path
 * backing every UI entry point (House View drag, Booking Detail Room
 * Management Grid, Room Assignment dialog).
 *
 * Behaviour guaranteed by the underlying `split_room_assignment` RPC:
 *   • Historical segments (start_date < business_date) are never modified.
 *   • Repeated occupancy (102 → 104 → 102) creates a fresh forward segment;
 *     the GiST exclusion constraint prevents genuine overlaps.
 *   • `booking_items.assigned_room_id` is re-pointed to the new room.
 *   • Per-item activity log written inside `splitAssignment`.
 *   • HK hooks fired for the vacated room.
 */
export async function moveBookingItemRoom(input: {
  itemId: string;
  newRoomId: string;
  effectiveDate?: string | null;
}) {
  const { splitAssignment } = await import("@/lib/booking-room-assignments-api");
  const item = await getItem(input.itemId);
  // Staff guardrail: checked-out rooms can only be changed by owner/admin.
  if (((item as any).item_status ?? "") === "Checked-Out") {
    const { data: isManager } = await supabase.rpc("can_cancel_bookings" as any);
    if (isManager !== true) throw new Error("Cannot change the room of a checked-out stay. Please contact an Admin.");
  }
  const propertyId = (item.bookings?.property_id as string | undefined) ?? (await getBookingPropertyId(item.booking_id));
  const businessDate = await getBusinessDate(undefined, propertyId);

  // Locate the segment currently linked to this item on/after today. Prefer
  // the segment that covers the business date; fall back to the earliest
  // future segment; final fallback is any segment for this item.
  const { data: segments, error } = await supabase
    .from("booking_room_assignments" as any)
    .select("id,start_date,end_date,room_id")
    .eq("item_id", input.itemId)
    .order("start_date", { ascending: true });
  if (error) throw error;
  const list = (segments ?? []) as any[];
  if (list.length === 0) {
    throw new Error("This room has no active segment to move. Assign a room first.");
  }
  const active = list.find(
    (s) => s.start_date <= businessDate && s.end_date > businessDate,
  ) ?? list.find((s) => s.end_date > businessDate) ?? list[list.length - 1];

  if (active.room_id === input.newRoomId) {
    throw new Error("Guest is already in this room.");
  }

  await splitAssignment(item.booking_id, active.id, input.newRoomId, input.effectiveDate ?? null);
}

/**
 * Slice B — Add Room during stay.
 *
 * Creates a completely independent operational room (Booking Item) on an
 * existing booking, effective from a given business date through the
 * booking's check_out. Historical items/segments are never touched; pricing
 * for existing rooms is preserved (only the new item contributes revenue).
 * Optionally assigns a physical room in the same call.
 */
export async function addBookingItemDuringStay(input: {
  bookingId: string;
  room_type: string;
  roomId?: string | null;
  effectiveDate: string;         // YYYY-MM-DD, inclusive — the item's check-in
  /** Optional item check-out. Defaults to the booking's check_out. */
  checkOutDate?: string | null;
  nightlyRate: number;
  occupantName?: string | null;
  occupantPhone?: string | null;
  adults?: number;
  children?: number;
  breakfast_included?: boolean;
}): Promise<{ itemId: string }> {
  const { data: b, error: bErr } = await supabase
    .from("bookings" as any)
    .select("id, check_in, check_out")
    .eq("id", input.bookingId)
    .maybeSingle();
  if (bErr) throw bErr;
  if (!b) throw new Error("Booking not found");
  const bk = b as any;
  if (input.effectiveDate < bk.check_in) throw new Error("Check-in date cannot be before the booking check-in.");

  const checkOut = input.checkOutDate || bk.check_out;
  if (checkOut <= input.effectiveDate) throw new Error("Check-out must be after check-in.");

  // Shared pricing engine — no duplicated math in the dialog or here.
  const { computeBookingItemSubtotal, computeNights } = await import("@/lib/booking-items-api");
  const rate = Number(input.nightlyRate);
  const lineItem = {
    room_type: input.room_type,
    rooms: 1,
    adults: input.adults ?? 1,
    children: input.children ?? 0,
    check_in: input.effectiveDate,
    check_out: checkOut,
    breakfast_included: input.breakfast_included ?? false,
    extra_bed: 0,
    rate,
    early_check_in: false,
    early_check_in_slot: null,
    late_check_out: false,
    late_check_out_slot: null,
    pet_size: "none" as const,
    extra_adults: 0,
    drivers: 0,
  };
  const nights = computeNights(input.effectiveDate, checkOut);
  const subtotal = computeBookingItemSubtotal(lineItem as any);

  const { data: maxRow } = await supabase
    .from("booking_items" as any)
    .select("position")
    .eq("booking_id", input.bookingId)
    .order("position", { ascending: false })
    .limit(1)
    .maybeSingle();
  const position = ((maxRow as any)?.position ?? -1) + 1;

  const { data: inserted, error: insErr } = await supabase
    .from("booking_items" as any)
    .insert({
      booking_id: input.bookingId,
      position,
      room_type: input.room_type,
      rooms: 1,
      adults: input.adults ?? 1,
      children: input.children ?? 0,
      check_in: input.effectiveDate,
      check_out: checkOut,
      breakfast_included: input.breakfast_included ?? false,
      extra_bed: 0,
      rate,
      subtotal,
      early_check_in: false,
      late_check_out: false,
      pet_size: "none",
      extra_adults: 0,
      drivers: 0,
      item_status: "Confirmed",
      added_during_stay: true,
      primary_occupant_name: input.occupantName?.trim() || null,
      primary_phone: input.occupantPhone?.trim() || null,
    } as any)
    .select("id")
    .single();
  if (insErr) throw insErr;
  const itemId = (inserted as any).id as string;

  // Optionally assign a physical room right away.
  if (input.roomId) {
    const { addAssignment } = await import("@/lib/booking-room-assignments-api");
    await addAssignment(input.bookingId, input.roomId, {
      start_date: input.effectiveDate,
      end_date: checkOut,
      item_id: itemId,
    });
  }


  // Recompute booking totals so the new item's revenue is reflected.
  try {
    const { recomputeBookingAmount } = await import("@/lib/booking-pricing-sync");
    await recomputeBookingAmount(input.bookingId);
  } catch { /* non-blocking */ }

  await logItemActivity({
    item_id: itemId,
    booking_id: input.bookingId,
    action: "item_added_during_stay",
    field: "item_status",
    old_value: null,
    new_value: "Confirmed",
    summary: `Room added mid-stay (${input.room_type}, ${nights} night${nights === 1 ? "" : "s"})`,
    metadata: {
      effective_date: input.effectiveDate,
      nightly_rate: rate,
      room_id: input.roomId ?? null,
    },
  });

  return { itemId };
}

/**
 * Slice B — Remove Room from booking (retire operational room).
 *
 * Marks the Booking Item as `Removed`, closes any active occupancy segment
 * on the business date (never rewrites history), fires the HK release hook,
 * and recomputes booking totals so the removed room contributes no revenue
 * for remaining nights. Historical segments and the item row are preserved
 * for audit — the item simply becomes inactive.
 */
export const LAST_ROOM_REMOVAL_MESSAGE =
  "You cannot leave this booking with no rooms. If you want to cancel the booking, please click Cancel Booking.";

export async function removeBookingItem(input: { itemId: string; reason?: string | null }) {
  const item = await getItem(input.itemId);
  if ((item.item_status ?? "") === "Removed") return;

  // Never leave a booking with zero rooms — cancellation is the only way out.
  const { data: siblings } = await supabase
    .from("booking_items" as any)
    .select("id, item_status")
    .eq("booking_id", item.booking_id);
  const liveOthers = ((siblings ?? []) as any[]).filter(
    (s) => s.id !== input.itemId && !["Removed", "Cancelled", "No-Show"].includes(String(s.item_status ?? "")),
  );
  if (liveOthers.length === 0) {
    throw new Error(LAST_ROOM_REMOVAL_MESSAGE);
  }


  const propertyId = (item.bookings?.property_id as string | undefined) ?? (await getBookingPropertyId(item.booking_id));
  const businessDate = await getBusinessDate(undefined, propertyId);

  // Close ALL open segments for this item (past, present, or future) so
  // future physical rooms are immediately freed for re-assignment.
  const { data: openSegs, error: openSegErr } = await supabase
    .from("booking_room_assignments" as any)
    .select("id, booking_id, room_id, start_date, end_date")
    .eq("item_id", input.itemId)
    .is("ended_reason", null);
  if (openSegErr) throw openSegErr;
  let vacatedRoomId: string | null = null;
  for (const seg of ((openSegs ?? []) as any[])) {
    await closeAssignmentSegment(seg, "item_removed", businessDate);
    if (!vacatedRoomId && seg.start_date <= businessDate && seg.end_date > businessDate) {
      vacatedRoomId = seg.room_id;
    }
  }

  const previous = item.item_status ?? "Confirmed";
  const { error } = await supabase
    .from("booking_items" as any)
    .update({
      item_status: "Removed",
      assigned_room_id: null,
      removed_at: new Date().toISOString(),
      removed_reason: (input.reason ?? "").trim() || null,
    } as any)
    .eq("id", input.itemId);
  if (error) throw error;

  // Housekeeping release for the vacated room.
  if (vacatedRoomId) {
    try {
      const { onBookingItemCheckedOut } = await import("@/lib/hk-checkout-hook");
      await onBookingItemCheckedOut(item.booking_id, input.itemId, vacatedRoomId);
    } catch { /* non-blocking */ }
  }

  // Recompute booking totals so the remaining nights of the removed item are
  // dropped from `bookings.amount` / subtotal / taxes.
  try {
    const { recomputeBookingAmount } = await import("@/lib/booking-pricing-sync");
    await recomputeBookingAmount(item.booking_id);
  } catch { /* non-blocking */ }

  await logItemActivity({
    item_id: input.itemId,
    booking_id: item.booking_id,
    action: "item_removed",
    field: "item_status",
    old_value: previous,
    new_value: "Removed",
    summary: input.reason ? `Room removed — ${input.reason}` : "Room removed",
    metadata: { vacated_room_id: vacatedRoomId },
  });
  await syncParent(item.booking_id);
}


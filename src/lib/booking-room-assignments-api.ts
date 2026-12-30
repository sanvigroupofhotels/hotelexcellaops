import { supabase } from "@/integrations/supabase/client";
import { onBookingRoomMoved } from "@/lib/hk-checkout-hook";
import { getBusinessDate } from "@/lib/night-audit-api";
import type { BookingItemRow } from "@/lib/booking-items-api";

/**
 * Booking Room Assignments — segmented occupancy.
 *
 * UAT-047: each row is a date-bounded segment `[start_date, end_date)` of the
 * booking's stay window. Mid-stay room changes close the old segment on the
 * business date and open a new segment on the new room. This preserves
 * historical occupancy across House View, Booking Detail, Housekeeping and
 * reports.
 *
 * `booking_room_assignments` is the SINGLE SOURCE OF TRUTH for room occupancy
 * history. Do not derive occupancy from `bookings.room_id` elsewhere — that
 * column is a compatibility shortcut for the CURRENT room only.
 */
export interface BookingRoomAssignmentRow {
  id: string;
  booking_id: string;
  room_id: string;
  item_id: string | null;
  user_id: string;
  created_at: string;
  updated_at?: string | null;
  start_date: string; // inclusive YYYY-MM-DD
  end_date: string;   // exclusive YYYY-MM-DD
  ended_reason: string | null;
}

const CHECKOUT_ENDED_REASONS = new Set(["item_check_out", "booking_check_out"]);

/**
 * Pick the last room segment a checked-out item actually stayed in.
 * Prefers segments ended by checkout (`item_check_out`, `booking_check_out`)
 * over mid-stay moves (`room_change`), ordered by latest `end_date`, then
 * `updated_at`, then `created_at`. Falls back to the latest segment if none
 * carry a checkout reason, or `null` when there is no segment history.
 */
export function pickLastStayedAssignment<
  T extends {
    room_id?: string | null;
    ended_reason?: string | null;
    end_date?: string | null;
    updated_at?: string | null;
    created_at?: string | null;
  },
>(itemAssignments: ReadonlyArray<T>): T | null {
  const withRoom = (itemAssignments ?? []).filter((a) => Boolean(a?.room_id));
  if (withRoom.length === 0) return null;

  const checkoutSegments = withRoom.filter(
    (a) => a.ended_reason && CHECKOUT_ENDED_REASONS.has(a.ended_reason),
  );
  const pool = checkoutSegments.length > 0 ? checkoutSegments : withRoom;

  const sorted = pool.slice().sort((a, b) => {
    const endCmp = String(b.end_date ?? "").localeCompare(String(a.end_date ?? ""));
    if (endCmp !== 0) return endCmp;
    const updCmp = String(b.updated_at ?? "").localeCompare(String(a.updated_at ?? ""));
    if (updCmp !== 0) return updCmp;
    return String(b.created_at ?? "").localeCompare(String(a.created_at ?? ""));
  });
  return sorted[0] ?? null;
}

/**
 * Resolve View Booking room display for an operational booking item without
 * altering live `hasRoom` action eligibility.
 */
export function resolveItemRoomDisplay<
  TRoom extends { id: string; room_number?: string; room_type?: string },
  TAssign extends {
    id?: string;
    item_id?: string | null;
    room_id?: string | null;
    ended_reason?: string | null;
    end_date?: string | null;
    updated_at?: string | null;
    created_at?: string | null;
  },
>(params: {
  item: any;
  activeAssignment?: TAssign | null;
  assignments: ReadonlyArray<TAssign>;
  rooms: ReadonlyArray<TRoom>;
}): {
  history: TAssign[];
  hasRoom: boolean;
  displayRoom: TRoom | null;
  hasDisplayRoom: boolean;
  isStayedHistoryRoom: boolean;
  showUnassignedWarning: boolean;
} {
  const { item, activeAssignment, assignments, rooms } = params;
  const status = String(item?.item_status ?? "Confirmed");
  const history = assignments.filter(
    (a) => a.item_id === item?.id || (item?.assigned_room_id && a.room_id === item.assigned_room_id),
  );
  const hasRoom = Boolean(activeAssignment?.id);
  const stayedAssignment =
    !activeAssignment && status === "Checked-Out" ? pickLastStayedAssignment(history) : null;
  const displayRoomId =
    activeAssignment?.room_id ?? item?.assigned_room_id ?? stayedAssignment?.room_id ?? null;
  const displayRoom = displayRoomId ? rooms.find((r) => r.id === displayRoomId) ?? null : null;
  const hasDisplayRoom = hasRoom || Boolean(displayRoom);
  const isStayedHistoryRoom = !hasRoom && status === "Checked-Out" && Boolean(displayRoom);
  const showUnassignedWarning =
    !hasRoom && status !== "Checked-Out" && status !== "Cancelled" && status !== "No-Show";

  return {
    history,
    hasRoom,
    displayRoom,
    hasDisplayRoom,
    isStayedHistoryRoom,
    showUnassignedWarning,
  };
}

const SEG_COLS = "id,booking_id,room_id,item_id,user_id,created_at,start_date,end_date,ended_reason";

export async function listAssignments(booking_id: string) {
  const { data, error } = await supabase
    .from("booking_room_assignments" as any)
    .select(SEG_COLS)
    .eq("booking_id", booking_id)
    .order("start_date", { ascending: true })
    .order("created_at", { ascending: true });
  if (error) throw error;
  return (data ?? []) as unknown as BookingRoomAssignmentRow[];
}

/** Segments that cover a specific date (start_date <= date < end_date). */
export async function listAssignmentsCoveringDate(booking_id: string, date: string) {
  const list = await listAssignments(booking_id);
  return list.filter((a) => a.start_date <= date && date < a.end_date);
}

/**
 * Assign a room. Segment defaults to the booking's full stay window.
 * When the booking already has assignments, the new segment starts where
 * the last one ended so multi-room bookings still tile cleanly.
 */
export function resolveAssignmentWindow(opts: {
  start_date: string;
  end_date: string;
  business_date?: string | null;
  priorSegs?: ReadonlyArray<{ end_date: string }>;
}): { start_date: string; end_date: string } {
  let start_date = opts.start_date;
  const end_date = opts.end_date;
  const priors = opts.priorSegs ?? [];

  // Only clamp against prior segments + business_date when re-assigning a room
  // that already had a historical segment on this booking. First-time room
  // assignments on overdue Night Audit arrivals (check_out <= business_date)
  // must keep their booking dates instead of failing with an empty window.
  if (priors.length > 0) {
    let earliest = start_date;
    if (opts.business_date && opts.business_date > earliest) {
      earliest = opts.business_date;
    }
    for (const s of priors) {
      if (s.end_date > earliest) earliest = s.end_date;
    }
    if (earliest > start_date) start_date = earliest;
    if (start_date >= end_date) {
      throw new Error("Cannot assign this room — the remaining stay window is empty after historical occupancy.");
    }
  } else if (start_date >= end_date) {
    throw new Error("Cannot assign this room — stay check-out must be after check-in.");
  }

  return { start_date, end_date };
}

export async function addAssignment(
  booking_id: string,
  room_id: string,
  opts?: { start_date?: string; end_date?: string; item_id?: string | null },
) {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not signed in");
  const { error: linkError } = await supabase.rpc("reconcile_checkin_room_links", { p_booking_id: booking_id });
  if (linkError) throw linkError;

  let start_date = opts?.start_date;
  let end_date = opts?.end_date;
  const { data: b, error: bErr } = await supabase
    .from("bookings" as any)
    .select("check_in,check_out,property_id")
    .eq("id", booking_id)
    .single();
  if (bErr) throw bErr;
  const bookingPropertyId = ((b as any)?.property_id as string | undefined) || undefined;
  if (!start_date || !end_date) {
    const ci = (b as any).check_in as string;
    const co = (b as any).check_out as string;
    // Day-use: give the segment at least one day so it's visible / occupies.
    const effectiveOut = ci === co ? addOneDay(ci) : co;
    start_date = start_date ?? ci;
    end_date = end_date ?? effectiveOut;
  }
  // Bulk callers supply item dates explicitly; day-use still needs a live
  // one-day segment until actual checkout closes it to zero nights.
  if (start_date === end_date) end_date = addOneDay(start_date);

  // Avoid colliding with historical segments of the same (booking, room). If
  // the guest previously occupied this room within the same booking, the new
  // segment must start after the latest prior segment's end (and never before
  // today's business date — segments cannot be back-dated).
  const { data: priorSegs } = await supabase
    .from("booking_room_assignments" as any)
    .select("start_date,end_date")
    .eq("booking_id", booking_id)
    .eq("room_id", room_id);
  let bd: string | null = null;
  try {
    bd = await getBusinessDate(undefined, bookingPropertyId);
  } catch { /* fall through */ }
  const resolvedWindow = resolveAssignmentWindow({
    start_date,
    end_date,
    business_date: bd,
    priorSegs: (priorSegs ?? []) as any[],
  });
  start_date = resolvedWindow.start_date;
  end_date = resolvedWindow.end_date;

  let item_id = opts?.item_id ?? null;
  if (!item_id) {
    const { data: item, error: itemError } = await supabase
      .from("booking_items" as any)
      .select("id")
      .eq("booking_id", booking_id)
      .is("assigned_room_id", null)
      .in("item_status", ["Confirmed", "Checked-In"])
      .order("position", { ascending: true })
      .limit(1)
      .maybeSingle();
    if (itemError) throw itemError;
    item_id = (item as any)?.id ?? null;
  }
  if (!item_id) throw new Error("No unassigned room entry remains. Refresh the booking or use Change Room.");
  const { data: target, error: targetError } = await supabase.from("booking_items" as any)
    .select("assigned_room_id,item_status").eq("id", item_id).eq("booking_id", booking_id).single();
  if (targetError) throw targetError;
  if ((target as any).assigned_room_id) {
    if ((target as any).assigned_room_id === room_id) return;
    throw new Error("This room entry already has a room. Use Change Room instead of assigning another.");
  }
  if (!["Confirmed", "Checked-In"].includes((target as any).item_status)) throw new Error("This room entry is no longer active.");

  const { error } = await supabase.from("booking_room_assignments" as any)
    .insert({ booking_id, room_id, user_id: user.id, start_date, end_date, item_id } as any);
  if (error) throw error;

  if (item_id) {
    const { error: itemUpdateError } = await supabase
      .from("booking_items" as any)
      .update({ assigned_room_id: room_id } as any)
      .eq("id", item_id);
    if (itemUpdateError) throw itemUpdateError;
  }

  await syncLegacyBookingRoom(booking_id);

  // Phase 1 polish: reconcile HK when a room becomes operationally occupied.
  // If the booking is already Checked-In and the new segment covers today,
  // the check-in hook ensures a continue-service task for the added room.
  try {
    const { data: b } = await supabase
      .from("bookings" as any).select("status").eq("id", booking_id).maybeSingle();
    if ((b as any)?.status === "Checked-In") {
      const { onBookingCheckedIn } = await import("@/lib/hk-checkout-hook");
      await onBookingCheckedIn(booking_id);
    }
  } catch { /* non-blocking */ }
}

export async function removeAssignment(booking_id: string, assignment_id: string) {
  // Capture the removed room so we can fire the HK release hook.
  const { data: prev } = await supabase
    .from("booking_room_assignments" as any)
    .select("room_id,item_id").eq("id", assignment_id).maybeSingle();
  const prevRoomId = (prev as any)?.room_id as string | undefined;
  const itemId = (prev as any)?.item_id as string | undefined;

  const { error } = await supabase.from("booking_room_assignments" as any).delete().eq("id", assignment_id);
  if (error) throw error;
  await syncLegacyBookingRoom(booking_id);

  if (itemId) {
    await supabase
      .from("booking_items" as any)
      .update({ assigned_room_id: null } as any)
      .eq("id", itemId);
  }

  if (prevRoomId) {
    try {
      const { data: b } = await supabase
        .from("bookings" as any).select("status").eq("id", booking_id).maybeSingle();
      if ((b as any)?.status === "Checked-In") {
        await onBookingRoomMoved(booking_id, prevRoomId);
      }
    } catch { /* non-blocking */ }
  }
}

/**
 * Mid-stay room change: splits the current segment on the business date and
 * opens a new segment on the new room. Server-side RPC keeps the operation
 * atomic and computes the effective date from `app_settings.business_date`.
 *
 * Milestone 0: this is the SINGLE server-side room-move implementation. Every
 * entry point (House View drag, RoomAssignmentDialog change mode, Room
 * Management Grid, `moveBookingItemRoom`) MUST land here so history, HK
 * fanout, and per-item activity logging behave identically.
 */
export async function splitAssignment(
  booking_id: string,
  old_assignment_id: string,
  new_room_id: string,
  effective_date?: string | null,
) {
  // Capture previous room BEFORE the split so we can fire the HK hook.
  const { data: prev } = await supabase
    .from("booking_room_assignments" as any)
    .select("room_id,start_date,item_id")
    .eq("id", old_assignment_id)
    .maybeSingle();
  const prevRoomId = (prev as any)?.room_id as string | undefined;
  const prevStart = (prev as any)?.start_date as string | undefined;
  const itemId = (prev as any)?.item_id as string | undefined;

  const { error } = await supabase.rpc("split_room_assignment" as any, {
    p_booking_id: booking_id,
    p_old_assignment_id: old_assignment_id,
    p_new_room_id: new_room_id,
    p_effective_date: effective_date ?? null,
  } as any);
  if (error) throw error;

  // Moving back to the room the guest just left: coalesce the adjacent
  // same-room segments so the stay renders as one continuous chip.
  if (itemId) {
    try {
      const { data: segs } = await supabase
        .from("booking_room_assignments" as any)
        .select("id,room_id,start_date,end_date,ended_reason")
        .eq("booking_id", booking_id).eq("item_id", itemId)
        .order("start_date", { ascending: true });
      const list = (segs ?? []) as any[];
      for (let i = 1; i < list.length; i++) {
        const a = list[i - 1], b = list[i];
        if (a.room_id === b.room_id && a.end_date === b.start_date && a.ended_reason === "room_change") {
          await supabase.from("booking_room_assignments" as any).delete().eq("id", b.id);
          await supabase.from("booking_room_assignments" as any)
            .update({ end_date: b.end_date, ended_reason: b.ended_reason ?? null } as any).eq("id", a.id);
          break;
        }
      }
    } catch { /* non-blocking */ }
  }

  if (itemId) {
    await supabase
      .from("booking_items" as any)
      .update({ assigned_room_id: new_room_id } as any)
      .eq("id", itemId);
  }

  // Per-item activity log — every room move produces a timeline entry on the
  // operational room, regardless of which UI initiated it. Non-blocking.
  if (itemId && prevRoomId && prevRoomId !== new_room_id) {
    try {
      const [{ data: fromRoom }, { data: toRoom }, { data: { user } }] = await Promise.all([
        supabase.from("rooms" as any).select("room_number").eq("id", prevRoomId).maybeSingle(),
        supabase.from("rooms" as any).select("room_number").eq("id", new_room_id).maybeSingle(),
        supabase.auth.getUser(),
      ]);
      await supabase.from("booking_item_activities" as any).insert({
        item_id: itemId,
        booking_id,
        actor_id: user?.id ?? null,
        actor_name: user?.email ?? null,
        action: "item_room_move",
        field: "assigned_room_id",
        old_value: prevRoomId,
        new_value: new_room_id,
        summary: `Room moved: ${(fromRoom as any)?.room_number ?? "?"} → ${(toRoom as any)?.room_number ?? "?"}`,
        metadata: { effective_date: effective_date ?? null },
      } as any);

      // Sync room_number on all active (non-delivered, non-cancelled) food orders & KOTs
      // so kitchens never deliver an in-flight meal to the vacated room.
      const oldRoomNum = String((fromRoom as any)?.room_number ?? "").trim();
      const newRoomNum = String((toRoom as any)?.room_number ?? "").trim();
      if (newRoomNum && oldRoomNum !== newRoomNum) {
        try {
          const nowIso = new Date().toISOString();
          const { data: activeOrders } = await supabase
            .from("food_orders" as any)
            .select("id,room_number,status")
            .eq("booking_id", booking_id)
            .not("status", "in", "(delivered,cancelled)");
          const matchingOrderIds = ((activeOrders ?? []) as unknown as Array<{ id: string; room_number?: string | null }>)
            .filter((o) => !oldRoomNum || !o.room_number || String(o.room_number).trim() === oldRoomNum)
            .map((o) => o.id);
          if (matchingOrderIds.length > 0) {
            await supabase
              .from("food_orders" as any)
              .update({ room_number: newRoomNum, updated_at: nowIso } as any)
              .in("id", matchingOrderIds);
            await supabase
              .from("food_order_kots" as any)
              .update({ room_number: newRoomNum, updated_at: nowIso } as any)
              .in("order_id", matchingOrderIds)
              .not("status", "in", "(delivered,cancelled)");
          }
        } catch { /* non-blocking room sync */ }
      }
    } catch { /* non-blocking */ }
  }

  // Fire the HK "room moved" side-effect for any operational move where the
  // guest was physically in the previous room (segment had already started
  // by today). The hook itself is idempotent and non-blocking. We resolve
  // the business date defensively — if the lookup fails we still fire the
  // hook rather than silently skip the operational release (Finding 1).
  if (prevRoomId && prevRoomId !== new_room_id) {
    try {
      let businessDate: string | null = null;
      try {
        const { data: bProp } = await supabase.from("bookings" as any).select("property_id").eq("id", booking_id).maybeSingle();
        businessDate = await getBusinessDate(undefined, ((bProp as any)?.property_id as string | undefined) || undefined);
      } catch { businessDate = null; }
      const started = !prevStart || !businessDate || prevStart <= businessDate;
      if (started) await onBookingRoomMoved(booking_id, prevRoomId);
    } catch { /* non-blocking */ }
  }
}

/** Keep legacy `bookings.room_id` pointed at the segment covering today. */
async function syncLegacyBookingRoom(booking_id: string, propertyId?: string) {
  const list = await listAssignments(booking_id);
  let today: string;
  try {
    let pid = propertyId;
    if (!pid) {
      const { data: b } = await supabase.from("bookings" as any).select("property_id").eq("id", booking_id).maybeSingle();
      pid = ((b as any)?.property_id as string | undefined) || undefined;
    }
    today = await getBusinessDate(undefined, pid);
  } catch {
    const tzFmt = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" });
    today = tzFmt.format(new Date());
  }
  const active = list.find((a) => !a.ended_reason && a.start_date <= today && today < a.end_date)
    ?? list.find((a) => !a.ended_reason)
    ?? list[0];
  await supabase.from("bookings" as any)
    .update({ room_id: active?.room_id ?? null } as any)
    .eq("id", booking_id);
}

function addOneDay(ymd: string) {
  const d = new Date(ymd + "T00:00:00");
  d.setDate(d.getDate() + 1);
  const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, "0"), day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** Required rooms = sum of booking_items.rooms; falls back to 1 when no items. */
export function requiredRoomCount(items: { rooms?: number | null }[]): number {
  if (!items || items.length === 0) return 1;
  const sum = items.reduce((acc, it) => acc + Math.max(1, Number(it.rooms ?? 1)), 0);
  return Math.max(1, sum);
}

/**
 * Drop surplus OPEN occupancy segments after a booking's room mix shrinks.
 *
 * `replaceBookingItems()` deletes and re-creates `booking_items`, which nulls
 * `booking_room_assignments.item_id` (ON DELETE SET NULL). When the edit also
 * reduces the room count (e.g. Oak x2 -> Oak x1), the segment for the removed
 * room stayed open forever and kept that physical room "busy" for the whole
 * stay window — it could no longer be assigned to any other booking, even
 * though the booking itself showed only one room.
 *
 * OCCUPIED rooms are never pruned. A segment is protected when it is linked to
 * a live booking item, when its item has a check-in stamp, or when it has
 * already started relative to the business date on a live in-house booking —
 * deleting such a segment would erase a guest who is physically in the room and
 * offer that room to another booking. Only not-yet-occupied surplus segments
 * are released, newest-first, and each release clears the item pointer and
 * fires the housekeeping hook like `removeAssignment` does.
 */
export async function pruneSurplusAssignments(booking_id: string) {
  const [{ data: items }, segments, { data: booking }] = await Promise.all([
    supabase
      .from("booking_items" as any)
      .select("id,rooms,item_status,checked_in_at,assigned_room_id")
      .eq("booking_id", booking_id),
    listAssignments(booking_id),
    supabase.from("bookings" as any).select("status").eq("id", booking_id).maybeSingle(),
  ]);
  const itemRows = (items ?? []) as any[];
  const liveItemIds = new Set(itemRows.map((i) => i.id as string));
  const required = requiredRoomCount(itemRows);

  // Only OPEN segments compete for the required room slots.
  const open = segments.filter((s) => !s.ended_reason && s.end_date > s.start_date);
  if (open.length <= required) return;

  let businessDate = "";
  try {
    businessDate = (await getBusinessDate()) || "";
  } catch { /* fall through — treat as unknown */ }

  const bookingStatus = (booking as any)?.status as string | undefined;
  const bookingLive = bookingStatus === "Checked-In";
  // Rooms that any item is physically occupying right now.
  const occupiedRoomIds = new Set(
    itemRows
      .filter((i) => i.checked_in_at || i.item_status === "Checked-In")
      .map((i) => i.assigned_room_id as string | null)
      .filter(Boolean) as string[],
  );

  const isProtected = (s: BookingRoomAssignmentRow) => {
    if (s.item_id && liveItemIds.has(s.item_id)) return true;
    if (s.room_id && occupiedRoomIds.has(s.room_id)) return true;
    return false;
  };

  // A segment that has already STARTED on an in-house booking is history — it
  // must never be hard-deleted, but it must not keep blocking the room either.
  // Such surplus segments are CLOSED at the business date (room free from
  // today forward, past occupancy preserved). Not-yet-started segments are
  // pure holds and can be deleted outright.
  const isHistorical = (s: BookingRoomAssignmentRow) =>
    bookingLive && (!businessDate || s.start_date <= businessDate);

  const prunable = open.filter((s) => !isProtected(s));
  const protectedCount = open.length - prunable.length;
  const dropCount = Math.min(prunable.length, open.length - Math.max(required, protectedCount));
  if (dropCount <= 0) return;

  // Release the least-established segments first (latest start, newest row).
  const surplus = prunable
    .slice()
    .sort((a, b) => b.start_date.localeCompare(a.start_date) || b.created_at.localeCompare(a.created_at))
    .slice(0, dropCount);

  const toClose = surplus.filter(isHistorical);
  const toDelete = surplus.filter((s) => !isHistorical(s));

  for (const s of toClose) {
    const closeAt = businessDate && businessDate > s.start_date ? businessDate : s.start_date;
    const { error: closeErr } = await supabase
      .from("booking_room_assignments" as any)
      .update({ end_date: closeAt, ended_reason: "room_removed" } as any)
      .eq("id", s.id);
    if (closeErr) throw closeErr;
  }

  if (toDelete.length > 0) {
    const { error } = await supabase
      .from("booking_room_assignments" as any)
      .delete()
      .in("id", toDelete.map((s) => s.id));
    if (error) throw error;
  }

  for (const s of surplus) {
    if (s.item_id && liveItemIds.has(s.item_id)) continue;
    if (s.item_id) {
      await supabase
        .from("booking_items" as any)
        .update({ assigned_room_id: null } as any)
        .eq("id", s.item_id);
    }
  }

  await syncLegacyBookingRoom(booking_id);

  if (bookingLive) {
    for (const s of surplus) {
      if (!s.room_id) continue;
      try {
        await onBookingRoomMoved(booking_id, s.room_id);
      } catch { /* non-blocking */ }
    }
  }

}

/**
 * Rebalance booking_items so their room_type labels match the desired mix.
 * See original documentation — behaviour unchanged.
 */
export async function rebalanceBookingItemTypes(
  booking_id: string,
  desiredMix: Record<string, number>,
  existingItems: BookingItemRow[],
) {
  const eligible = existingItems.filter(
    (it) => !["Removed", "Cancelled", "Checked-Out"].includes(String(it.item_status ?? "")),
  );
  if (eligible.length === 0) return;
  const slots = eligible
    .slice()
    .sort((a, b) => a.position - b.position)
    .flatMap((it) => {
      const n = Math.max(1, Number(it.rooms ?? 1));
      return Array.from({ length: n }, () => ({ ...it, rooms: 1 }));
    });
  const queue: string[] = [];
  for (const [t, n] of Object.entries(desiredMix)) {
    for (let i = 0; i < n; i++) queue.push(t);
  }
  while (queue.length < slots.length) queue.push(queue[queue.length - 1] ?? slots[0].room_type);
  for (const [idx, s] of slots.entries()) {
    const { error } = await supabase
      .from("booking_items" as any)
      .update({
        position: idx,
        room_type: queue[idx],
        rooms: 1,
        subtotal: Number(s.subtotal) / Math.max(1, Number(s.rooms ?? 1)),
      } as any)
      .eq("id", s.id);
    if (error) throw error;
  }
}

/** Normalize a room type label so "Oak" == "Oak Room" == "oak  room ". */
export function normalizeRoomType(t?: string | null): string {
  return (t || "")
    .toLowerCase()
    .replace(/\s+room\s*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Required count by normalized type, summed across booking_items. */
export function requiredByType(items: { room_type?: string | null; rooms?: number | null }[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const it of items) {
    const t = normalizeRoomType(it.room_type);
    if (!t) continue;
    out[t] = (out[t] ?? 0) + Math.max(1, Number(it.rooms ?? 1));
  }
  return out;
}

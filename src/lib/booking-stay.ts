import { supabase } from "@/integrations/supabase/client";
import { splitAssignment } from "@/lib/booking-room-assignments-api";
import { hasAdministratorAccess } from "@/lib/access-policy";
import { billableStayDays } from "@/lib/day-use";

/**
 * Single source of truth for stay mutations (room change / date change).
 * Used by House View desktop DnD, mobile Move dialog, popup, Booking Details,
 * and Edit Booking. All call sites MUST go through this function.
 *
 * Business rules enforced (in order):
 *  1. Booking must be in a mutable status (rejects Checked-Out / Stay Completed /
 *     Cancelled / No-Show).
 *  2. If not yet Checked-In: new check_in >= today (Asia/Kolkata).
 *  3. If Checked-In: check_in is immutable.
 *  4. check_in <= check_out; equal dates are staff day-use.
 *  5. Room availability + blocks + occupancy overlap (enforced by DB triggers;
 *     this function translates trigger errors into business-friendly messages).
 */

export type StayMutationSource =
  | "manual"
  | "house_view"
  | "guest_portal"
  | "ota"
  | "night_audit"
  | "system"
  | "api";

export interface StayCheckItem {
  room_type?: string | null;
  rooms?: number | null;
  check_in?: string | null;
  check_out?: string | null;
  item_status?: string | null;
}

export interface UpdateBookingStayInput {
  booking_id: string;
  /** Optional new check-in (YYYY-MM-DD) */
  new_check_in?: string;
  /** Optional new check-out (YYYY-MM-DD) */
  new_check_out?: string;
  /** Optional new room id */
  new_room_id?: string;
  /** Optional current room id for the specific House View chip/assignment being moved. */
  old_room_id?: string;
  /** Origin of this mutation. Defaults to 'manual'. Surfaces in activity_log.source. */
  source?: StayMutationSource;
  /** Optional page label for activity_log (defaults to a sensible value per source). */
  page?: string;
  /** Optional correlation id to group this event with sibling events in the same business transaction. */
  correlation_id?: string | null;
  /** Optional current/in-memory line items from caller to avoid stale DB reads */
  items?: StayCheckItem[];
  /** Historical correction: reassign entire stay to new room without mid-stay split. */
  historical_correction?: boolean;
}

export interface UpdateBookingStayResult {
  booking_id: string;
  check_in: string;
  check_out: string;
  room_id: string | null;
  before: { check_in: string; check_out: string; room_id: string | null };
  after: { check_in: string; check_out: string; room_id: string | null };
}

const CLOSED = new Set(["Checked-Out", "Stay Completed", "Cancelled", "No-Show"]);
const NON_ACTIVE_ITEM_STATUSES = new Set(["Removed", "Cancelled", "Checked-Out"]);

/**
 * Enumerate the individual nights covered by [checkIn, checkOut).
 * Day-use stays (checkIn === checkOut) resolve to the single [checkIn] date.
 */
export function enumerateStayNights(checkIn: string, checkOut: string): string[] {
  if (!checkIn || !checkOut || checkIn > checkOut) return [];
  if (checkIn === checkOut) return [checkIn];
  const nights: string[] = [];
  for (let d = checkIn; d < checkOut; d = ymdAddDays(d, 1)) {
    nights.push(d);
    if (nights.length > 366) break;
  }
  return nights;
}

/**
 * Compute per-night room demand and peak simultaneous demand per room type across [checkIn, checkOut),
 * ignoring non-active items (`Removed`, `Cancelled`, `Checked-Out`).
 */
export function computePerNightRoomDemand(
  items: StayCheckItem[],
  checkIn: string,
  checkOut: string,
): {
  nights: string[];
  demandByNight: Record<string, Record<string, number>>;
  peakDemand: Record<string, number>;
} {
  const nights = enumerateStayNights(checkIn, checkOut);
  const activeItems = items.filter(
    (it) => !NON_ACTIVE_ITEM_STATUSES.has(String(it.item_status ?? "")),
  );
  const demandByNight: Record<string, Record<string, number>> = {};

  for (const it of activeItems) {
    const key = String(it.room_type ?? "").trim();
    if (!key) continue;
    const itemIn = String(it.check_in ?? checkIn).slice(0, 10) || checkIn;
    const itemOut = String(it.check_out ?? checkOut).slice(0, 10) || checkOut;
    const count = Math.max(1, Number(it.rooms ?? 1) || 1);
    const itemDayUse = itemIn === itemOut;
    if (!demandByNight[key]) demandByNight[key] = {};
    for (const night of nights) {
      const overlaps = itemDayUse ? itemIn === night : itemIn <= night && night < itemOut;
      if (overlaps) {
        demandByNight[key][night] = (demandByNight[key][night] ?? 0) + count;
      }
    }
  }

  const peakDemand: Record<string, number> = {};
  for (const [key, nightCounts] of Object.entries(demandByNight)) {
    const counts = Object.values(nightCounts);
    if (counts.length > 0) {
      peakDemand[key] = Math.max(0, ...counts);
    }
  }

  return { nights, demandByNight, peakDemand };
}

function todayKolkata(): string {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return fmt.format(new Date()); // YYYY-MM-DD
}

function ymdAddDays(ymd: string, n: number): string {
  const d = new Date(ymd + "T00:00:00");
  d.setDate(d.getDate() + n);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function ymdDiffDays(a: string, b: string): number {
  return Math.round((new Date(a + "T00:00:00").getTime() - new Date(b + "T00:00:00").getTime()) / 86400000);
}

export const SUPER_ADMIN_EMAIL = "shobhan.india@gmail.com";

/** Fresh protected-role lookup, shared by all stay-edit entry points. */
async function callerIsAdmin(): Promise<boolean> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return false;
  const { data, error } = await supabase.from("user_roles").select("role").eq("user_id", user.id);
  if (error) return false;
  return hasAdministratorAccess((data ?? []).map((row) => row.role));
}

/** Translate raw DB / trigger errors into friendly text. Never expose trigger names. */
export function humanizeStayError(raw: unknown): string {
  const msg = String((raw as any)?.message ?? raw ?? "").toLowerCase();
  if (!msg) return "Could not update the booking.";
  if (msg.includes("block") && msg.includes("maintenance")) {
    return "Cannot move booking. Destination room is blocked for maintenance.";
  }
  if (msg.includes("blocked")) {
    return "Cannot move booking. Destination room is blocked for maintenance.";
  }
  if (msg.includes("conflict") || msg.includes("overlap") || msg.includes("already booked") || msg.includes("already assigned")) {
    return "Cannot move booking. Destination room is already occupied for the selected dates.";
  }
  if (msg.includes("assign all rooms")) {
    return "Please assign all rooms before continuing.";
  }
  // Surface our own pre-flight errors as-is
  return String((raw as any)?.message ?? "Could not update the booking.");
}

export async function updateBookingStay(input: UpdateBookingStayInput): Promise<UpdateBookingStayResult> {
  const { booking_id } = input;
  if (!booking_id) throw new Error("Missing booking id.");

  // Load current booking
  const { data: current, error: loadErr } = await supabase
    .from("bookings")
    .select("id, status, room_id, check_in, check_out, booking_reference, total_override, property_id")
    .eq("id", booking_id)
    .maybeSingle();
  if (loadErr) throw loadErr;
  if (!current) throw new Error("Booking not found.");

  const status = String((current as any).status ?? "");
  // Admin (and the designated super admin) bypass date/status restrictions
  // on past bookings. Fresh caller-scoped role check — never a UI flag.
  const isAdmin = await callerIsAdmin();
  if (CLOSED.has(status) && !isAdmin) {
    throw new Error("This booking is closed and can no longer be modified.");
  }

  const oldRoom: string | null = (current as any).room_id ?? null;
  const ymd = (s?: string | null) => (s ? String(s).slice(0, 10) : s);
  // Normalize to YYYY-MM-DD everywhere so a call site that hands us an ISO
  // timestamp or timezone-shifted string cannot spuriously look like a date
  // change against the booking's stored date.
  const oldIn: string = ymd((current as any).check_in) as string;
  const oldOut: string = ymd((current as any).check_out) as string;
  const oldOverride: number | null = (current as any).total_override == null ? null : Number((current as any).total_override);

  const oldInYmd = oldIn;
  const oldOutYmd = oldOut;
  let newIn = ymd(input.new_check_in) ?? oldInYmd;
  const newOut = ymd(input.new_check_out) ?? oldOutYmd;
  const moveFromRoom = input.old_room_id ?? oldRoom;
  const newRoom = input.new_room_id ?? moveFromRoom;

  if (!newIn || !newOut) throw new Error("Missing check-in or check-out date.");
  if (newIn > newOut) {
    throw new Error("Check-out cannot be before check-in.");
  }

  const isCheckedIn = status === "Checked-In";
  const sameRoom = (newRoom ?? null) === (moveFromRoom ?? null);
  const roomChanged = !sameRoom;

  // House View renders split occupancy segments with their segment start date.
  // After the first room move, a later move can legitimately originate from a
  // segment whose start_date is newer than the booking's original check_in. For
  // Checked-In bookings the check-in date is immutable, so a room move must
  // canonicalize any incoming segment start back to the booking start instead
  // of treating it as an attempted date change.
  if (isCheckedIn && roomChanged && newIn !== oldInYmd) {
    newIn = oldInYmd;
  }

  const datesUnchanged = newIn === oldInYmd && newOut === oldOutYmd;

  // UAT-047 final: a room move must never be interpreted as a booking-date
  // modification. Only enforce check-in-date guards when the caller is
  // actually trying to change dates. Room-only moves (including moving a
  // Checked-In guest back to a previously-occupied room) skip these guards
  // entirely and flow through split_room_assignment below.
  if (!datesUnchanged && !isAdmin) {
    if (isCheckedIn && newIn !== oldInYmd) {
      throw new Error("Check-in date cannot be changed after the guest has checked in.");
    }
    if (!isCheckedIn) {
      const today = todayKolkata();
      if (newIn < today) {
        throw new Error("Check-in date cannot be in the past.");
      }
    }
  }

  // No-op short circuit
  if (sameRoom && datesUnchanged) {
    return {
      booking_id,
      check_in: oldInYmd,
      check_out: oldOutYmd,
      room_id: moveFromRoom,
      before: { check_in: oldInYmd, check_out: oldOutYmd, room_id: moveFromRoom },
      after: { check_in: oldInYmd, check_out: oldOutYmd, room_id: moveFromRoom },
    };
  }

  // UAT-050: server-side room-type availability guard. When the stay window
  // changes, verify every room_type on this booking still fits inventory for
  // the new [newIn, newOut). Shared engine — same `getRoomTypeAvailability`
  // used by New Booking + capacity widgets — so there is exactly one source
  // of truth for "can this stay be accommodated?". Excluding this booking
  // folds its own current demand back into `available` so shortening or
  // shifting within already-owned inventory never trips the guard.
  // Admin-only exception: fully past stays (new check-out on/before today)
  // skip this guard; current and future stays are checked for everyone.
  const pastStayAdminEdit = isAdmin && newOut <= todayKolkata();
  if ((newIn !== oldIn || newOut !== oldOut) && !pastStayAdminEdit) {
    const { getRoomTypeAvailability } = await import("@/lib/room-inventory");
    let sourceItems = input.items;
    if (!sourceItems) {
      const { data: bookingItems } = await supabase
        .from("booking_items" as any)
        .select("room_type, rooms, check_in, check_out, item_status")
        .eq("booking_id", booking_id);
      sourceItems = (bookingItems as any[]) ?? [];
    }

    const { demandByNight, peakDemand } = computePerNightRoomDemand(sourceItems, newIn, newOut);
    const propertyId: string | undefined = (current as any).property_id ?? undefined;

    if (Object.keys(peakDemand).length > 0) {
      const avail = await getRoomTypeAvailability({
        check_in: newIn,
        check_out: newOut,
        exclude_booking_id: booking_id,
        property_id: propertyId,
      });
      const norm = (s: string) => s.trim().replace(/\s+room$/i, "").toLowerCase();
      const shortages: string[] = [];

      for (const [label, peakNeed] of Object.entries(peakDemand)) {
        const key = norm(label);
        const row = Object.values(avail.byType).find((r) => norm(r.room_type) === key);
        const windowAvail = row?.available ?? 0;
        if (windowAvail >= peakNeed) continue;

        // If full-window min availability looks short (e.g. a split category only occupied on Night 2
        // while Night 1 is sold out), check each individual night where this room type is needed.
        const occupiedNights = Object.entries(demandByNight[label] ?? {}).filter(([, c]) => c > 0);
        if (occupiedNights.length > 0) {
          let worstDeficit = -1;
          let worstNightNeed = 0;
          let worstNightAvail = 0;
          for (const [night, nightNeed] of occupiedNights) {
            const nightAvailRes = await getRoomTypeAvailability({
              check_in: night,
              check_out: ymdAddDays(night, 1),
              exclude_booking_id: booking_id,
              property_id: propertyId,
            });
            const nightRow = Object.values(nightAvailRes.byType).find((r) => norm(r.room_type) === key);
            const nightAvail = nightRow?.available ?? 0;
            if (nightAvail < nightNeed && nightNeed - nightAvail > worstDeficit) {
              worstDeficit = nightNeed - nightAvail;
              worstNightNeed = nightNeed;
              worstNightAvail = nightAvail;
            }
          }
          if (worstDeficit >= 0) {
            shortages.push(`${label}: need ${worstNightNeed}, ${worstNightAvail} available`);
          }
        } else {
          shortages.push(`${label}: need ${peakNeed}, ${windowAvail} available`);
        }
      }

      if (shortages.length > 0) {
        throw new Error(
          `Unable to update booking. Insufficient inventory for the requested dates — ${shortages.join("; ")}. Please shorten the stay, reduce rooms, or pick another room type.`,
        );
      }
    }
  }


  // Update the booking; DB triggers enforce conflict/block rules.
  const update: Record<string, any> = {};
  if (newIn !== oldIn) update.check_in = newIn;
  if (newOut !== oldOut) update.check_out = newOut;
    if (!sameRoom && (!moveFromRoom || moveFromRoom === oldRoom)) update.room_id = newRoom;

  // Pro-rata override extension: when reception extends/changes nights on a
  // booking that already has an overridden total, scale the override by the
  // ratio of new to old nights so the per-night agreed price is preserved.
  // Example: 2N override ₹4000 → extend to 3N → new override ₹6000.
  // Existing payments, discounts, and the pricing engine itself remain
  // untouched — only `total_override` is recomputed; downstream pricing
  // (subtotal, taxes, balance, portal, PDFs) recomputes from this single field.
  const oldNights = billableStayDays(oldIn, oldOut);
  const newNights = billableStayDays(newIn, newOut);
  if (oldOverride != null && oldNights > 0 && newNights > 0 && newNights !== oldNights) {
    update.total_override = Math.round((oldOverride / oldNights) * newNights);
  }


  let historicalReassignSummary: string | null = null;
  try {
    const { error: bErr } = await supabase
      .from("bookings")
      .update(update as any)
      .eq("id", booking_id);
    if (bErr) throw bErr;

    // Room change → route through split_room_assignment RPC so history is
    // preserved (UAT-047). The RPC operates on the SPECIFIC segment matching
    // moveFromRoom only; sibling rooms on the same booking are untouched.
    // Pre-arrival segments (start_date >= business_date) are replaced in
    // place by the RPC, so this same path is safe for future bookings too.
    if (!sameRoom && moveFromRoom && newRoom) {
      if (input.historical_correction) {
        const [{ data: roomRows }, { error: assignErr }, { error: itemAssignErr }] = await Promise.all([
          supabase.from("rooms").select("id, room_number").in("id", [moveFromRoom, newRoom]),
          supabase
            .from("booking_room_assignments" as any)
            .update({ room_id: newRoom } as any)
            .eq("booking_id", booking_id)
            .eq("room_id", moveFromRoom)
            .is("ended_reason", null),
          supabase
            .from("booking_items" as any)
            .update({ assigned_room_id: newRoom } as any)
            .eq("booking_id", booking_id)
            .eq("assigned_room_id", moveFromRoom),
        ]);
        if (assignErr) throw assignErr;
        if (itemAssignErr) throw itemAssignErr;
        const roomMap = new Map(((roomRows ?? []) as any[]).map((r) => [r.id, r.room_number]));
        const oldRoomNum = roomMap.get(moveFromRoom) ?? moveFromRoom;
        const newRoomNum = roomMap.get(newRoom) ?? newRoom;
        historicalReassignSummary = `Room reassigned (historical correction) from Room ${oldRoomNum} to Room ${newRoomNum}`;
      } else {
        const { data: segRow, error: segLookupErr } = await supabase
          .from("booking_room_assignments" as any)
          .select("id, start_date")
          .eq("booking_id", booking_id)
          .eq("room_id", moveFromRoom)
          .order("start_date", { ascending: false })
          .limit(1)
          .maybeSingle();
        if (segLookupErr) throw segLookupErr;
        if ((segRow as any)?.id) {
          // Route through the shared helper so the HK "room moved" side-effect
          // (mark previous room dirty + ensure checkout task) fires once, for
          // every entry point (Booking Detail, House View drag/drop, mobile
          // Move dialog, Edit Booking, popup).
          await splitAssignment(booking_id, (segRow as any).id, newRoom, null);
        }
      }
    }

    if (newIn !== oldIn || newOut !== oldOut) {
      // Anchor-based item resize: items that shared the booking's old start
      // adopt the new start; items that shared the booking's old end adopt
      // the new end. This correctly handles both whole-booking shifts and
      // pure extensions (where only check_out changes), so per-item night
      // counts stay aligned with the booking's true stay length.
      const { data: items, error: itemsErr } = await supabase
        .from("booking_items" as any)
        .select("id, check_in, check_out")
        .eq("booking_id", booking_id);
      if (itemsErr) throw itemsErr;
      for (const item of (items ?? []) as any[]) {
        const itemIn = item.check_in || oldIn;
        const itemOut = item.check_out || oldOut;
        const patch = {
          check_in: itemIn === oldIn ? newIn : itemIn,
          check_out: itemOut === oldOut ? newOut : itemOut,
        };
        if (patch.check_in === itemIn && patch.check_out === itemOut) continue;
        const { error: itemErr } = await supabase
          .from("booking_items" as any)
          .update(patch)
          .eq("id", item.id);
        if (itemErr) throw itemErr;
      }

      // Anchor-based assignment segment resize. `booking_room_assignments`
      // rows carry their own [start_date, end_date) window (UAT-047). When
      // the booking's stay window shifts or extends, segments anchored to
      // the old start/end must follow — otherwise an extension leaves the
      // trailing days with no assignment coverage, so House View chips
      // render truncated and visually collide with the next-day booking
      // in the same room. Also keeps the popup's check-out in sync since
      // the paired slot's check_out is min(item, segment).
      const { data: segs, error: segsErr } = await supabase
        .from("booking_room_assignments" as any)
        .select("id, start_date, end_date, ended_reason")
        .eq("booking_id", booking_id);
      if (segsErr) throw segsErr;
      for (const seg of (segs ?? []) as any[]) {
        if (seg.ended_reason) continue; // Never stretch closed physical-stay history.
        const segIn = seg.start_date || oldIn;
        const segOut = seg.end_date || oldOut;
        const targetEnd = newIn === newOut ? ymdAddDays(newIn, 1) : newOut;
        const shouldExpandOnExtension = newOut > oldOut && (!seg.end_date || seg.end_date < newOut);
        const patch = {
          start_date: segIn === oldIn ? newIn : segIn,
          end_date:
            shouldExpandOnExtension || segOut === (oldIn === oldOut ? ymdAddDays(oldIn, 1) : oldOut)
              ? targetEnd
              : segOut,
        };
        if (patch.start_date === segIn && patch.end_date === segOut) continue;
        const { error: segErr } = await supabase
          .from("booking_room_assignments" as any)
          .update(patch)
          .eq("id", seg.id);
        if (segErr) throw segErr;
      }
    }
  } catch (e) {
    throw new Error(humanizeStayError(e));
  }

  const after = { check_in: newIn, check_out: newOut, room_id: newRoom ?? null };
  const before = { check_in: oldIn, check_out: oldOut, room_id: moveFromRoom ?? null };

  // Fire-and-forget activity log — never block the move on the log.
  try {
    const source = input.source ?? "manual";
    const defaultPage =
      source === "house_view" ? "House View"
      : source === "ota" ? "OTA Sync"
      : source === "guest_portal" ? "Guest Portal"
      : "Booking";
    const roomChanged = (newRoom ?? null) !== (oldRoom ?? null);
    const datesChanged = newIn !== oldIn || newOut !== oldOut;
    const action = roomChanged && !datesChanged
      ? "booking_moved"
      : (datesChanged && !roomChanged ? "booking_updated" : "booking_moved");
    await supabase.rpc("log_activity" as any, {
      p_page: input.page ?? defaultPage,
      p_action: action,
      p_entity_type: "booking",
      p_entity_id: booking_id,
      p_entity_reference: (current as any).booking_reference ?? null,
      p_summary: historicalReassignSummary ?? `Stay updated`,
      p_before: before as any,
      p_after: after as any,
      p_metadata: null,
      p_source: source,
      p_property_id: (current as any).property_id ?? null,
      p_correlation_id: input.correlation_id ?? null,
    } as any);
  } catch {
    /* swallow */
  }

  // Housekeeping extension / shortening side-effect. Fires whenever the
  // checkout date moves in either direction. `onBookingExtended` ensures a
  // continue-service task exists for today; `onBookingCheckoutShortened`
  // supersedes any now-obsolete service task if the guest no longer stays
  // past today. Covers every entry point: Edit Booking, House View
  // drag/drop, mobile Move dialog, Booking Detail popup, guest portal.
  // Non-blocking — the hooks own their own error logging.
  if (newOut > oldOut) {
    let historicalReassignSummary: string | null = null;
  try {
      const { onBookingExtended } = await import("@/lib/hk-checkout-hook");
      await onBookingExtended(booking_id);
    } catch { /* non-blocking */ }
  } else if (newOut < oldOut) {
    let historicalReassignSummary: string | null = null;
  try {
      const { onBookingCheckoutShortened } = await import("@/lib/hk-checkout-hook");
      await onBookingCheckoutShortened(booking_id);
    } catch { /* non-blocking */ }
  }

  // Pricing sync — recompute stored amount/subtotal/taxes from the freshly
  // resized booking_items. Keeps House View / Move Dialog / Popup / Edit
  // Booking in perfect agreement without any parallel pricing logic.
  if (newIn !== oldIn || newOut !== oldOut) {
    let historicalReassignSummary: string | null = null;
  try {
      const { recomputeBookingAmount } = await import("@/lib/booking-pricing-sync");
      await recomputeBookingAmount(booking_id);
    } catch { /* non-blocking */ }
  }

  return {
    booking_id,
    check_in: newIn,
    check_out: newOut,
    room_id: newRoom ?? null,
    before,
    after,
  };
}

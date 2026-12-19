/**
 * Single source of truth for PHYSICAL room availability.
 *
 * Responsibility
 * ──────────────
 *   "Which specific physical rooms (by room_id) can be assigned for a given
 *    [check_in, check_out)?"
 *
 * Considers, in one round trip:
 *   • overlapping bookings (any room_id on the booking row)
 *   • overlapping `booking_room_assignments` (multi-room / split-stay)
 *   • active `room_maintenance` blocks
 *
 * Consumers (must NOT re-implement this logic inline)
 * ───────────────────────────────────────────────────
 *   • Room Assignment dialog
 *   • Check-In flow
 *   • Room Move dialog (House View + Booking Detail)
 *   • Housekeeping room picker
 *   • Forthcoming Desktop Drag & Drop on House View
 *
 * Related helpers — keep responsibilities separate:
 *   • `room-inventory.ts` → sellable capacity per ROOM TYPE (booking forms)
 *   • `room-counts.ts`    → occupied / sold / room-night COUNTS (KPIs)
 */
import { supabase } from "@/integrations/supabase/client";
import { listBusyRoomIds } from "@/lib/occupancy-source";

export interface AvailableRoomsInput {
  check_in: string; // YYYY-MM-DD
  check_out: string; // YYYY-MM-DD
  exclude_booking_id?: string | null;
  /** Optional: restrict to this room_type / category */
  room_type?: string | null;
  /** Optional: restrict to rooms belonging to a specific property */
  property_id?: string | null;
}

export interface AvailableRoomRow {
  id: string;
  room_number: string;
  room_type: string | null;
  floor: number | null;
}

/**
 * Returns rooms with NO overlapping booking, NO overlapping assignment,
 * and NO active maintenance block for [check_in, check_out).
 * Two stays overlap when: a.check_in < b.check_out AND b.check_in < a.check_out.
 */
export async function listAvailableRoomsForStay(input: AvailableRoomsInput): Promise<AvailableRoomRow[]> {
  const { check_in, check_out, exclude_booking_id, room_type, property_id: rawPropertyId } = input;
  const property_id = rawPropertyId && rawPropertyId !== "all" ? rawPropertyId : undefined;
  if (!check_in || !check_out || check_in > check_out) return [];

  let roomsQ = supabase
    .from("rooms")
    .select("id, room_number, room_type, floor")
    .eq("active", true);
  if (room_type) roomsQ = roomsQ.eq("room_type", room_type);
  if (property_id) roomsQ = roomsQ.eq("property_id", property_id);

  // UAT-047: physical occupancy + maintenance both come from the shared
  // occupancy source (`src/lib/occupancy-source.ts`). No inline segment or
  // maintenance queries live here, and `bookings.room_id` is never read.
  const [{ data: rooms, error: rErr }, busy] = await Promise.all([
    roomsQ,
    listBusyRoomIds({ check_in, check_out, exclude_booking_id: exclude_booking_id ?? null }),
  ]);
  if (rErr) throw rErr;

  return ((rooms ?? []) as any[])
    .filter((r) => !busy.has(r.id))
    .map((r) => ({
      id: r.id,
      room_number: r.room_number,
      room_type: r.room_type ?? null,
      floor: r.floor ?? null,
    }));
}

import { normalizeRoomType } from "@/lib/booking-room-assignments-api";

export interface SmartRoomCandidate {
  id: string;
  room_number: string;
  room_type: string;
  property_id?: string | null;
  active?: boolean;
}

export interface SmartAssignmentSegment {
  room_id: string;
  start_date: string;
  end_date: string;
  ended_reason?: string | null;
}

export function getFreeRoomsForWindow(opts: {
  rooms: ReadonlyArray<SmartRoomCandidate>;
  assignments: ReadonlyArray<SmartAssignmentSegment>;
  blocks: ReadonlyArray<any>;
  isBlocked: (blocks: any[], roomId: string, checkIn: string, checkOut: string) => unknown;
  propertyId?: string | null;
  checkIn: string;
  checkOut: string;
}): SmartRoomCandidate[] {
  const occupied = new Set<string>();
  for (const a of opts.assignments) {
    if (a.ended_reason) continue;
    if (a.start_date < opts.checkOut && opts.checkIn < a.end_date) {
      occupied.add(a.room_id);
    }
  }

  return opts.rooms
    .filter((r) => {
      if (r.active === false) return false;
      if (opts.propertyId && opts.propertyId !== "all" && r.property_id && r.property_id !== opts.propertyId) {
        return false;
      }
      if (occupied.has(r.id)) return false;
      if (opts.isBlocked([...opts.blocks], r.id, opts.checkIn, opts.checkOut)) return false;
      return true;
    })
    .sort((a, b) => a.room_number.localeCompare(b.room_number, undefined, { numeric: true }));
}

export function pickAvailableRoomForStay(opts: {
  freeRooms: ReadonlyArray<SmartRoomCandidate>;
  preferredRoomId?: string | null;
  roomType?: string | null;
}): SmartRoomCandidate | null {
  if (opts.preferredRoomId) {
    const picked = opts.freeRooms.find((r) => r.id === opts.preferredRoomId);
    if (picked) return picked;
  }
  const targetType = normalizeRoomType(opts.roomType);
  if (!targetType) {
    return opts.freeRooms[0] ?? null;
  }
  return opts.freeRooms.find((r) => normalizeRoomType(r.room_type) === targetType) ?? null;
}

export interface SmartCheckInBookingInput {
  id: string;
  booking_reference: string;
  guest_name: string;
  check_in: string;
  check_out: string;
  property_id?: string | null;
}

export interface SmartCheckInSummary {
  checkedIn: Array<{ id: string; booking_reference: string; guest_name: string }>;
  skipped: Array<{ id: string; booking_reference: string; guest_name: string; reason: string }>;
}

export interface SmartCheckInDeps {
  rooms: SmartRoomCandidate[];
  assignments: SmartAssignmentSegment[];
  blocks: any[];
  isBlocked: (blocks: ReadonlyArray<any>, roomId: string, checkIn: string, checkOut: string) => boolean;
  listBookingItems: (bookingId: string) => Promise<Array<{
    id: string;
    room_type?: string | null;
    assigned_room_id?: string | null;
    item_status?: string | null;
    check_in?: string | null;
    check_out?: string | null;
  }>>;
  addAssignment: (
    bookingId: string,
    roomId: string,
    opts?: { item_id?: string | null; start_date?: string; end_date?: string },
  ) => Promise<void>;
  setBookingStatus: (bookingId: string, status: "Checked-In", opts?: { allowOverride?: boolean }) => Promise<void>;
  logActivity: (bookingId: string) => Promise<void>;
}

/**
 * Assigns any unassigned arrival rooms (honoring inline `selectedRoomByBooking`
 * selections first, then auto-matching free rooms in the same property and
 * category) and checks in each booking sequentially, skipping only rows that
 * hit a hard blocker (no free room, missing mandatory ID, etc.).
 */
export async function smartCheckInAllBookings(
  opts: {
    bookings: ReadonlyArray<SmartCheckInBookingInput>;
    selectedRoomByBooking?: Record<string, string>;
    allowOverride?: boolean;
  },
  deps?: Partial<SmartCheckInDeps>,
): Promise<SmartCheckInSummary> {
  const roomsApi = deps?.rooms ? null : await import("@/lib/rooms-api");
  const blocksApi = deps?.blocks ? null : await import("@/lib/blocks-api");
  const itemsApi = deps?.listBookingItems ? null : await import("@/lib/booking-items-api");
  const assignApi = deps?.addAssignment ? null : await import("@/lib/booking-room-assignments-api");
  const bookingsApi = deps?.setBookingStatus ? null : await import("@/lib/bookings-api");
  const actApi = deps?.logActivity ? null : await import("@/lib/booking-activities-api");
  const sbMod = deps?.assignments ? null : await import("@/integrations/supabase/client");

  const rooms: SmartRoomCandidate[] = deps?.rooms ?? ((await roomsApi!.listRooms(true)) as any[]);
  const blocks: any[] = deps?.blocks ?? (await blocksApi!.listActiveBlocks());
  const isBlocked = deps?.isBlocked ?? blocksApi!.isRoomBlockedInRange;
  let assignments: SmartAssignmentSegment[];
  if (deps?.assignments) {
    assignments = [...deps.assignments];
  } else {
    const { data } = await sbMod!.supabase
      .from("booking_room_assignments" as any)
      .select("room_id,start_date,end_date,ended_reason")
      .is("ended_reason", null);
    assignments = ((data ?? []) as any[]).map((a) => ({
      room_id: a.room_id,
      start_date: a.start_date,
      end_date: a.end_date,
      ended_reason: a.ended_reason ?? null,
    }));
  }

  const listItems = deps?.listBookingItems ?? (itemsApi!.listBookingItems as any);
  const assignRoom = deps?.addAssignment ?? assignApi!.addAssignment;
  const setStatus =
    deps?.setBookingStatus ??
    ((id: string, st: "Checked-In", o?: { allowOverride?: boolean }) =>
      bookingsApi!.setBookingStatus(id, st as any, o));
  const logAct =
    deps?.logActivity ??
    ((id: string) =>
      actApi!.logBookingActivity({
        booking_id: id,
        action: "check_in",
        from_status: null,
        to_status: "Checked-In",
        notes: "From Night Audit (Smart Check-In All)",
      }));

  const checkedIn: SmartCheckInSummary["checkedIn"] = [];
  const skipped: SmartCheckInSummary["skipped"] = [];

  for (const b of opts.bookings) {
    try {
      const items = await listItems(b.id);
      const unassignedItems = items.filter(
        (it: any) =>
          !it.assigned_room_id &&
          ["Confirmed", "Pending", "Draft", ""].includes(String(it.item_status ?? "Confirmed")),
      );

      let preferredId: string | null = opts.selectedRoomByBooking?.[b.id] || null;
      for (const item of unassignedItems) {
        const ci = item.check_in || b.check_in;
        const co = item.check_out || b.check_out;
        const freeRooms = getFreeRoomsForWindow({
          rooms,
          assignments,
          blocks,
          isBlocked,
          propertyId: b.property_id ?? null,
          checkIn: ci,
          checkOut: co,
        });
        const picked = pickAvailableRoomForStay({
          freeRooms,
          preferredRoomId: preferredId,
          roomType: item.room_type,
        });
        preferredId = null;

        if (!picked) {
          throw new Error(
            `No free ${item.room_type || "matching"} room available for ${ci} → ${co}`,
          );
        }

        await assignRoom(b.id, picked.id, {
          item_id: item.id,
          start_date: ci,
          end_date: co,
        });
        assignments.push({
          room_id: picked.id,
          start_date: ci,
          end_date: co,
          ended_reason: null,
        });
      }

      await setStatus(b.id, "Checked-In", { allowOverride: opts.allowOverride });
      await logAct(b.id);
      checkedIn.push({ id: b.id, booking_reference: b.booking_reference, guest_name: b.guest_name });
    } catch (err: any) {
      skipped.push({
        id: b.id,
        booking_reference: b.booking_reference,
        guest_name: b.guest_name,
        reason: err?.message ? String(err.message) : "Check-in blocked",
      });
    }
  }

  return { checkedIn, skipped };
}

/**
 * HOUSE VIEW PLACEMENT ENGINE (pure).
 *
 * Turns bookings + booking_items + booking_room_assignments into the visual
 * lanes House View renders. It is a *representation* layer only:
 *
 *  - It never writes. Nothing here creates or implies a room assignment.
 *  - It never invents a second occupancy model. Occupancy always comes from
 *    `booking_room_assignments` segments via `pairStaySlotsToRooms`
 *    (see docs/room-occupancy.md).
 *  - Availability decisions stay in `src/lib/availability.ts`; this module only
 *    decides which lane a chip is drawn in.
 *
 * Same-day turnover (UAT-053): a room can be occupied by booking A until its
 * checkout date and by booking B from that same date onward. Segments are
 * half-open `[start, end)`, so those two do NOT overlap and BOTH chips are
 * rendered on the room row, tagged `_turnoverDeparture` / `_turnoverArrival`.
 * A departed booking is never hidden or replaced by the arriving one.
 *
 * Unassigned arrivals: when no clean lane exists (e.g. every room of the type
 * is occupied overnight and only frees up later today), the slot is returned as
 * a `pendingArrival` with the rooms that are expected to free up through
 * checkout. Reception still has to assign a room — `assigned_room_id` stays
 * NULL.
 */
import {
  pairStaySlotsToRooms,
  segmentOverlapsRange,
  segmentsOverlap,
  slotEndExclusive,
  stayRoomTypesMatch,
  type StayAssignmentLike,
  type StayItemLike,
  type StayRoomLike,
  type StaySlot,
} from "./stay-segments";

/** Statuses where the guest has physically left the room. */
export const DEPARTED_STATUSES = new Set(["Checked-Out", "Stay Completed"]);

const EARLY_CHECK_IN_FRACTION_BY_SLOT: Record<string, number> = {
  "10-13": 0.25,
  "10-1": 0.25,
  "8-10": 0.35,
  "6-8": 0.5,
  "before-6": 0.75,
};

/**
 * Fractional previous-day extension (0..0.75) for Early Check-In visualization
 * on House View so reception sees an upcoming early arrival on the prior day.
 */
export function earlyCheckInFraction(
  slot?: string | null,
  earlyCheckIn?: boolean | null,
): number {
  if (!earlyCheckIn) return 0;
  const f = EARLY_CHECK_IN_FRACTION_BY_SLOT[String(slot ?? "").trim()];
  return f && f > 0 ? f : 0.25;
}

export function isDepartedStatus(status?: string | null) {
  return DEPARTED_STATUSES.has(String(status ?? ""));
}

/**
 * Departure state of a single rendered chip — ITEM level first.
 * A multi-room booking can have one room departed while others are in-house,
 * so the item's own status wins; the parent status is only the fallback.
 */
export function isChipDeparted(
  chip: { status?: string | null; _itemStatus?: string | null; _itemCheckedOutAt?: string | null },
) {
  return isDepartedStatus(chip._itemStatus) || !!chip._itemCheckedOutAt || isDepartedStatus(chip.status);
}

export function nextDay(ymd: string) {
  const d = new Date(ymd + "T00:00:00");
  d.setDate(d.getDate() + 1);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export interface PlacedChip {
  id: string;
  status?: string | null;
  room_id: string;
  check_in: string;
  check_out: string;
  _slotKey?: string;
  _virtual?: boolean;
  _historical?: boolean;
  /** Drawing shortened to avoid overlapping a live booking; data untouched. */
  _displayClamped?: boolean;

  /** Per-item operational status behind this chip (multi-room bookings). */
  _itemStatus?: string | null;
  _itemId?: string | null;
  /** Occupant of this specific room (booking_items.primary_occupant_name). */
  _occupantName?: string | null;
  _adults?: number | null;
  _children?: number | null;
  _itemCheckedOutAt?: string | null;

  /** Closed zero-night segment: visible for its day, frees the room same day. */
  _zeroNight?: boolean;

  _turnoverDeparture?: boolean;
  _turnoverArrival?: boolean;
  [key: string]: any;
}

function toKolkataYMD(isoTimestamp?: string | null): string | null {
  if (!isoTimestamp) return null;
  const d = new Date(isoTimestamp);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

/**
 * Date the room is physically free again, for lane/turnover purposes.
 *
 * Normally this is the segment's exclusive end. A booking that has already
 * departed frees the room on the business date even if a legacy segment row
 * was never closed at checkout — otherwise a same-day arrival would look like
 * a conflict and the departed chip would get hidden.
 */
export function vacateDate(
  chip: Pick<PlacedChip, "check_in" | "check_out" | "status"> & { _itemStatus?: string | null; _itemCheckedOutAt?: string | null; _zeroNight?: boolean },
  businessDate?: string | null,
) {
  // A zero-night closed segment (arrive + depart same day) releases the room
  // on that very date — it stays drawn, but never blocks a turnover arrival.
  if (chip._zeroNight) return chip.check_in;
  const end = slotEndExclusive(chip);
  const checkedOutIstDate = toKolkataYMD(chip._itemCheckedOutAt);
  const refDate =
    businessDate && checkedOutIstDate
      ? businessDate > checkedOutIstDate
        ? businessDate
        : checkedOutIstDate
      : businessDate || checkedOutIstDate;
  if (!refDate || !isChipDeparted(chip)) return end;
  const floor = nextDay(chip.check_in) > chip.check_in ? nextDay(chip.check_in) : end;
  const clamped = refDate > floor ? refDate : floor;
  return clamped < end ? clamped : end;
}

/** Overlap test that respects an early/actual departure. */
export function chipsOverlap(
  a: Pick<PlacedChip, "check_in" | "check_out" | "status"> & { _itemStatus?: string | null; _itemCheckedOutAt?: string | null; _zeroNight?: boolean },
  b: Pick<PlacedChip, "check_in" | "check_out" | "status"> & { _itemStatus?: string | null; _itemCheckedOutAt?: string | null; _zeroNight?: boolean },
  businessDate?: string | null,
) {
  return a.check_in < vacateDate(b, businessDate) && b.check_in < vacateDate(a, businessDate);
}

export interface TurnoverRoom {
  room_id: string;
  room_number: string | null;
  vacate_date: string;
}

export interface PendingArrival {
  key: string;
  booking: any;
  room_type: string | null;
  check_in: string;
  check_out: string;
  /** Rooms of the matching type that free up on the arrival date. */
  turnoverRooms: TurnoverRoom[];
  /** Concise display-only reason why no clean lane was available. */
  tbaReason?: string;
}

export interface PlacementInput {
  bookings: any[];
  itemsByBooking: Map<string, StayItemLike[]>;
  assignmentsByBooking: Map<string, StayAssignmentLike[]>;
  rooms: StayRoomLike[];
  blocks: Array<{ room_id: string; start_date: string; end_date: string; reason?: string | null }>;
  rangeStart: string;
  rangeEndExclusive: string;
  /** bookingId -> fractional late-checkout extension (0..0.75). */
  lateFractionByBooking: Map<string, number>;
  /** `${roomId}|${date}` -> fraction, seeded from paired segments. */
  outgoingLateSeed: Map<string, number>;
  businessDate?: string | null;
}

export interface PlacementResult {
  byRoom: Map<string, PlacedChip[]>;
  outgoingLateByRoomDay: Map<string, number>;
  pendingArrivals: PendingArrival[];
}

/**
 * Resolve the Room label shown in BookingPopover.
 *
 * Operational rule:
 * - Checked-In (and historical completed) stays MUST display their assigned room number (e.g. "Room 301").
 * - Any stay that is NOT checked in (Confirmed, Advance Paid, Full Paid, Pending) MUST display "Unassigned".
 */
export function resolveHouseViewChipRoomLabel(
  chip: {
    room_id?: string | null;
    assigned_room_id?: string | null;
    status?: string | null;
    _itemStatus?: string | null;
    _virtual?: boolean;
  },
  rooms: ReadonlyArray<{ id: string; room_number?: string | number | null }>,
): string {
  const effectiveStatus = chip._itemStatus || chip.status || "";
  const isCheckedInOrCompleted =
    effectiveStatus === "Checked-In" ||
    effectiveStatus === "Checked-Out" ||
    effectiveStatus === "Stay Completed";

  // Only checked-in or completed stays reveal the assigned room number.
  // Until check-in is provided, the room must display as "Unassigned".
  if (!isCheckedInOrCompleted) {
    return "Unassigned";
  }

  const targetRoomId = chip.room_id || chip.assigned_room_id;
  const room = targetRoomId ? rooms.find((r) => r.id === targetRoomId) : null;
  return room?.room_number != null ? `Room ${room.room_number}` : "Unassigned";
}

function stripLegacyRoom<T extends { room_id?: string | null }>(booking: T) {
  return { ...booking, room_id: null };
}

export function placeHouseViewChips(input: PlacementInput): PlacementResult {
  const {
    bookings, itemsByBooking, assignmentsByBooking, rooms, blocks,
    rangeStart, rangeEndExclusive, lateFractionByBooking, outgoingLateSeed, businessDate,
  } = input;

  const byRoom = new Map<string, PlacedChip[]>();
  const outMap = new Map(outgoingLateSeed);
  const pendingArrivals: PendingArrival[] = [];

  const bumpOutgoing = (bookingId: string, roomId: string, slot: StaySlot | PlacedChip) => {
    const f = lateFractionByBooking.get(bookingId) ?? 0;
    if (f <= 0) return;
    const key = `${roomId}|${slotEndExclusive(slot)}`;
    if (f > (outMap.get(key) ?? 0)) outMap.set(key, f);
  };
  const conflictsAt = (roomId: string, slot: StaySlot) =>
    (byRoom.get(roomId) ?? []).some((x) => chipsOverlap(slot as any, x, businessDate));
  const blockedAt = (roomId: string, slot: StaySlot) =>
    blocks.some((x) => x.room_id === roomId && slot.check_in < x.end_date && x.start_date < slotEndExclusive(slot));

  // 1) Assigned occupancy — one chip per paired segment.
  for (const b of bookings) {
    const { paired } = pairStaySlotsToRooms(stripLegacyRoom(b), itemsByBooking, assignmentsByBooking, rooms, {
      businessDate,
      includeItemAssignmentFallback: true,
    });
    for (const { room_id: rid, slot } of paired) {
      if (!segmentOverlapsRange(slot, rangeStart, rangeEndExclusive)) continue;
      const arr = byRoom.get(rid) ?? [];
      arr.push({
        ...b,
        room_id: rid,
        check_in: slot.check_in,
        check_out: slot.check_out,
        _slotKey: slot.key,
        _bookingCheckIn: b.check_in,
        _bookingCheckOut: b.check_out,
        _itemStatus: slot.item_status ?? null,
        _itemCheckedOutAt: slot.checked_out_at ?? null,
        _itemId: slot.item_id ?? null,
        _occupantName: slot.occupant_name ?? null,
        _adults: slot.adults ?? b.adults ?? null,
        _children: slot.children ?? b.children ?? null,
        _zeroNight: !!slot.zero_night,
        // "Historical" = superseded by a room change (dimmed, non-interactive).
        // A checkout closure is NOT historical: it is the room's live departure
        // for the day and must stay visible and clickable.
        _historical: slot.ended_reason === "room_change",
      });
      byRoom.set(rid, arr);
    }
  }

  // 2) Virtual placeholders for unpaired (unassigned) stay slots.
  //
  // Suppression is decided PER BOOKING ITEM (per stay slot), never for a whole
  // booking. A multi-room booking is a collection of independent items:
  //   • Real (paired) segments always render on their room — including for a
  //     fully Checked-Out parent booking. That is the room's occupancy history
  //     and step 1 above never filters on booking status.
  //   • A DEPARTED item's *unassigned* slot gets no virtual placeholder: it
  //     represents no physical occupancy at all, so rendering one would fake
  //     occupancy on a free room, consume a lane and push live arrivals into
  //     Room Pending / TBA (previous UAT regression).
  // An item counts as departed when its own item_status / checked_out_at says
  // so, or when the parent booking has departed (all items are then over).
  const slotDeparted = (b: any, slot: StaySlot) =>
    isDepartedStatus(slot.item_status) || !!slot.checked_out_at || isDepartedStatus(b.status);

  const virtualSlots: Array<{ b: any; slot: StaySlot; assignedRoomIds: string[] }> = [];
  for (const b of bookings) {
    const { paired, unpaired } = pairStaySlotsToRooms(stripLegacyRoom(b), itemsByBooking, assignmentsByBooking, rooms, {
      businessDate,
      includeItemAssignmentFallback: true,
    });
    const assignedRoomIds = paired.map((p) => p.room_id);
    for (const slot of unpaired) {
      if (slotDeparted(b, slot)) continue;
      if (!segmentOverlapsRange(slot, rangeStart, rangeEndExclusive)) continue;
      virtualSlots.push({ b, slot, assignedRoomIds });
    }
  }

  // Group consecutive unassigned slots of the same booking + room category into
  // logical multi-day tracks so a fragmented multi-night stay (e.g. separate
  // 1-night items) stays on the same physical room row across all nights.
  interface VirtualTrack {
    b: any;
    assignedRoomIds: string[];
    roomType: string | null;
    slots: StaySlot[];
    trackStart: string;
    trackEnd: string;
  }

  const slotsByBookingCategory = new Map<string, Array<{ b: any; slot: StaySlot; assignedRoomIds: string[] }>>();
  for (const entry of virtualSlots) {
    const catKey = String(entry.slot.room_type ?? "").trim().toLowerCase();
    const groupKey = `${entry.b.id}::${catKey}`;
    const list = slotsByBookingCategory.get(groupKey) ?? [];
    list.push(entry);
    slotsByBookingCategory.set(groupKey, list);
  }

  const virtualTracks: VirtualTrack[] = [];
  for (const group of slotsByBookingCategory.values()) {
    group.sort(
      (x, y) =>
        String(x.slot.check_in).localeCompare(String(y.slot.check_in)) ||
        String(slotEndExclusive(x.slot)).localeCompare(String(slotEndExclusive(y.slot))),
    );
    const tracksInGroup: VirtualTrack[] = [];
    for (const { b, slot, assignedRoomIds } of group) {
      const slotEnd = slotEndExclusive(slot);
      const chainable = tracksInGroup.find((t) => t.trackEnd === slot.check_in);
      if (chainable) {
        chainable.slots.push(slot);
        if (slotEnd > chainable.trackEnd) chainable.trackEnd = slotEnd;
      } else {
        tracksInGroup.push({
          b,
          assignedRoomIds,
          roomType: slot.room_type ?? null,
          slots: [slot],
          trackStart: slot.check_in,
          trackEnd: slotEnd,
        });
      }
    }
    virtualTracks.push(...tracksInGroup);
  }

  const spanNights = (t: VirtualTrack) =>
    Math.max(1, Math.round((new Date(`${t.trackEnd}T00:00:00Z`).getTime() - new Date(`${t.trackStart}T00:00:00Z`).getTime()) / 86_400_000));

  // Place longer multi-day unassigned tracks first so shorter 1-night stays
  // automatically adjust into remaining gaps without fragmenting multi-night stays.
  virtualTracks.sort((a, b) =>
    spanNights(b) - spanNights(a) ||
    String(a.trackStart).localeCompare(String(b.trackStart)) ||
    String(a.b.created_at ?? a.b.booking_reference ?? a.b.id).localeCompare(
      String(b.b.created_at ?? b.b.booking_reference ?? b.b.id),
    ),
  );

  const pushVirtualChip = (roomId: string, b: any, slot: StaySlot) => {
    const arr = byRoom.get(roomId) ?? [];
    arr.push({
      ...b,
      room_id: roomId,
      check_in: slot.check_in,
      check_out: slot.check_out,
      _slotKey: slot.key,
      _bookingCheckIn: b.check_in,
      _bookingCheckOut: b.check_out,
      _itemStatus: slot.item_status ?? null,
      _itemCheckedOutAt: slot.checked_out_at ?? null,
      _itemId: slot.item_id ?? null,
      _occupantName: slot.occupant_name ?? null,
      _adults: slot.adults ?? b.adults ?? null,
      _children: slot.children ?? b.children ?? null,
      _virtual: true,
    });
    byRoom.set(roomId, arr);
    bumpOutgoing(b.id, roomId, slot);
  };

  const buildTbaReason = (
    candidates: StayRoomLike[],
    assignedRoomIds: string[],
    slot: StaySlot,
    hasIncomingLate: (rid: string, arrivalDate: string) => boolean,
  ): string | undefined => {
    if (candidates.length === 0) return undefined;
    let occupied = 0;
    let virtualHeld = 0;
    let blocked = 0;
    let lateCheckout = 0;
    const blockReasons: string[] = [];

    for (const r of candidates) {
      if (assignedRoomIds.includes(r.id)) continue;
      const overlappingBlocks = blocks.filter(
        (x) => x.room_id === r.id && slot.check_in < x.end_date && x.start_date < slotEndExclusive(slot),
      );
      if (overlappingBlocks.length > 0) {
        blocked++;
        for (const blk of overlappingBlocks) {
          const reason = String(blk.reason ?? "").trim();
          if (reason && !blockReasons.includes(reason)) blockReasons.push(reason);
        }
        continue;
      }
      const overlappingChips = (byRoom.get(r.id) ?? []).filter((x) => chipsOverlap(slot as any, x, businessDate));
      if (overlappingChips.some((x) => !x._virtual)) {
        occupied++;
        continue;
      }
      if (overlappingChips.length > 0) {
        virtualHeld++;
        continue;
      }
      if (hasIncomingLate(r.id, slot.check_in)) {
        lateCheckout++;
      }
    }

    const parts: string[] = [];
    if (occupied > 0) parts.push(`${occupied} occupied`);
    if (blocked > 0) {
      parts.push(
        blockReasons.length > 0
          ? `${blocked} blocked (${blockReasons.slice(0, 2).join(", ")})`
          : `${blocked} blocked`,
      );
    }
    if (virtualHeld > 0) {
      parts.push(`${virtualHeld} held by longer unassigned ${virtualHeld === 1 ? "stay" : "stays"}`);
    }
    if (lateCheckout > 0) parts.push(`${lateCheckout} late checkout`);
    return parts.length > 0 ? parts.join(" · ") : undefined;
  };

  const pushPendingArrival = (
    candidates: StayRoomLike[],
    assignedRoomIds: string[],
    b: any,
    slot: StaySlot,
    hasIncomingLate: (rid: string, arrivalDate: string) => boolean,
  ) => {
    const turnoverRooms: TurnoverRoom[] = [];
    for (const r of candidates) {
      const chips = byRoom.get(r.id) ?? [];
      const vacating = chips.find((c) => vacateDate(c, businessDate) === slot.check_in);
      if (!vacating) continue;
      turnoverRooms.push({
        room_id: r.id,
        room_number: r.room_number ?? null,
        vacate_date: slot.check_in,
      });
    }
    pendingArrivals.push({
      key: slot.key,
      booking: b,
      room_type: slot.room_type ?? null,
      check_in: slot.check_in,
      check_out: slot.check_out,
      turnoverRooms,
      tbaReason: buildTbaReason(candidates, assignedRoomIds, slot, hasIncomingLate),
    });
  };

  for (const track of virtualTracks) {
    const { b, assignedRoomIds, roomType, slots, trackStart, trackEnd } = track;
    const matching = rooms.filter((r) => (roomType ? stayRoomTypesMatch(r.room_type, roomType) : true));
    if (roomType && matching.length === 0) {
      const fullSpanSlot = {
        ...slots[0],
        check_in: trackStart,
        check_out: trackEnd,
      } as StaySlot;
      const tbaReason =
        roomType.trim().toLowerCase() === "unassigned"
          ? "Room category Unassigned — assign room manually"
          : `Unrecognized room type "${roomType}" — assign room manually`;
      pendingArrivals.push({
        key: fullSpanSlot.key,
        booking: b,
        room_type: fullSpanSlot.room_type ?? null,
        check_in: fullSpanSlot.check_in,
        check_out: fullSpanSlot.check_out,
        turnoverRooms: [],
        tbaReason,
      });
      continue;
    }
    const candidates = matching;
    const hasIncomingLate = (rid: string, arrivalDate: string) => (outMap.get(`${rid}|${arrivalDate}`) ?? 0) > 0;

    // First try to place the entire continuous multi-day track on a single room.
    const fullSpanSlot = {
      ...slots[0],
      check_in: trackStart,
      check_out: trackEnd,
    } as StaySlot;

    let placedTrack = false;
    for (const r of candidates) {
      if (assignedRoomIds.includes(r.id)) continue;
      if (conflictsAt(r.id, fullSpanSlot)) continue;
      if (blockedAt(r.id, fullSpanSlot)) continue;
      if (hasIncomingLate(r.id, trackStart)) continue;
      for (const slot of slots) {
        pushVirtualChip(r.id, b, slot);
      }
      placedTrack = true;
      break;
    }

    if (placedTrack) continue;

    // Never split an unassigned multi-day track across different room rows on
    // different dates — surface it as a Room Pending arrival instead.
    pushPendingArrival(candidates, assignedRoomIds, b, fullSpanSlot, hasIncomingLate);
  }

  // Keep the outgoing-late map in sync for paired segments too.
  for (const b of bookings) {
    if ((lateFractionByBooking.get(b.id) ?? 0) <= 0) continue;
    const { paired } = pairStaySlotsToRooms(stripLegacyRoom(b), itemsByBooking, assignmentsByBooking, rooms, {
      businessDate,
      includeItemAssignmentFallback: true,
    });
    for (const { room_id: rid, slot } of paired) bumpOutgoing(b.id, rid, slot);
  }

  // 3) Turnover tagging + display-only de-collision.
  //
  // A departed booking is NEVER removed from its room row: its real segment is
  // the room's occupancy history and must stay attached to that room (UAT-053).
  // Same-day turnover is not an overlap at all (segments are half-open), so
  // both chips simply co-exist on the lane.
  //
  // The only messy case is a legacy segment that was never closed at checkout
  // and therefore still spans days a NEW live booking now owns. We do not
  // delete it and we never mutate stored data — we only shorten what is DRAWN
  // so the two chips sit side by side, flagged `_displayClamped`.
  for (const [rid, arr] of byRoom) {
    for (const chip of arr) {
      if (!isChipDeparted(chip)) continue;
      if (chip._zeroNight) continue; // already a single-day historical chip
      let clampTo: string | null = null;
      for (const other of arr) {
        if (other === chip || isChipDeparted(other)) continue;
        if (!chipsOverlap(chip, other, businessDate)) continue;
        if (other.check_in <= chip.check_in) continue; // nothing left to draw
        if (!clampTo || other.check_in < clampTo) clampTo = other.check_in;
      }
      if (clampTo && clampTo < slotEndExclusive(chip)) {
        chip.check_out = clampTo;
        chip._displayClamped = true;
      }
    }

    for (const chip of arr) {
      for (const other of arr) {
        if (other === chip) continue;
        if (vacateDate(other, businessDate) === chip.check_in) {
          chip._turnoverArrival = true;
          other._turnoverDeparture = true;
        }
      }
    }
    byRoom.set(rid, arr);
  }


  return { byRoom, outgoingLateByRoomDay: outMap, pendingArrivals };
}

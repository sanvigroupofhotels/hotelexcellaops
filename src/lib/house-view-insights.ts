import {
  pairStaySlotsToRooms,
  segmentCoversDate,
  type StayAssignmentLike,
  type StayBookingLike,
  type StayItemLike,
  type StayRoomLike,
} from "@/lib/stay-segments";

export interface InsightsBookingLike extends StayBookingLike {
  status?: string | null;
  booking_reference?: string | null;
  guest_name?: string | null;
  amount?: number | null;
  advance_paid?: number | null;
  adults?: number | null;
  children?: number | null;
  deleted_at?: string | null;
}

export interface InsightsRoomLike extends StayRoomLike {
  room_number?: string | null;
  room_type?: string | null;
  housekeeping_status?: string | null;
  active?: boolean | null;
}

export interface InsightsBlockLike {
  id?: string;
  room_id: string;
  start_date: string;
  end_date: string;
  reason?: string | null;
  active?: boolean | null;
}

export interface CheckoutScheduleRow {
  bookingId: string;
  bookingReference: string;
  guestName: string;
  roomNumber: string;
  status: string;
  balanceDue: number;
}

export interface HousekeepingTurnoverRow {
  roomId: string;
  roomNumber: string;
  housekeepingStatus: string;
  bookingId: string;
  bookingReference: string;
  guestName: string;
}

export interface PendingDueRow {
  bookingId: string;
  bookingReference: string;
  guestName: string;
  roomNumbers: string[];
  checkOut: string;
  balanceDue: number;
  status: string;
}

export interface PendingDueGroup {
  totalAmount: number;
  count: number;
  items: PendingDueRow[];
}

export interface ExtraMattressRow {
  key: string;
  bookingId: string;
  bookingReference: string;
  guestName: string;
  roomNumber: string;
  roomType: string;
  adults: number;
  children: number;
  extraBed: number;
  extraAdults: number;
  stayState: "in_house" | "arriving";
  kind: "confirmed" | "possible";
  estimatedMattresses: number;
  reasonLabel: string;
}

export interface HouseViewInsights {
  targetDate: string;
  totalRooms: number;
  occupied: number;
  reserved: number;
  blocked: number;
  trulyVacant: number;
  inHouseOccupancyPct: number;
  committedOccupancyPct: number;
  arrivals: {
    totalRooms: number;
    totalBookings: number;
    checkedIn: number;
    pending: number;
  };
  departures: {
    totalRooms: number;
    scheduled: number;
    checkedOut: number;
  };
  scheduledForCheckout: CheckoutScheduleRow[];
  roomsForHousekeeping: HousekeepingTurnoverRow[];
  guestsInHouse: {
    adults: number;
    children: number;
    roomNumbers: string[];
    expectedAdults: number;
    expectedChildren: number;
  };
  breakfastCount: {
    adults: number;
    children: number;
    roomNumbers: string[];
  };
  pendingDues: {
    totalDueToday: number;
    checkoutsDueToday: PendingDueGroup;
    continuingInHouse: PendingDueGroup;
    checkInsDueToday: PendingDueGroup;
  };
  extraMattressesToday: {
    totalPossibleRooms: number;
    confirmedRooms: number;
    possibleRooms: number;
    totalEstimatedMattresses: number;
    items: ExtraMattressRow[];
  };
}

const EXCLUDED = new Set(["Cancelled", "No-Show", "Draft"]);
const RESERVED = new Set(["Pending", "Confirmed", "Advance Paid", "Full Paid"]);

function isCheckedIn(status: string): boolean {
  return status === "Checked-In";
}

function isCheckedOut(status: string): boolean {
  return status === "Checked-Out" || status === "Stay Completed";
}

export function computeHouseViewInsights(params: {
  targetDate: string;
  bookings: InsightsBookingLike[];
  itemsByBooking: Map<string, (StayItemLike & { adults?: number | null; children?: number | null; extra_bed?: number | null; extra_adults?: number | null; breakfast_included?: boolean | null; item_status?: string | null })[]>;
  assignmentsByBooking: Map<string, StayAssignmentLike[]>;
  rooms: InsightsRoomLike[];
  blocks: InsightsBlockLike[];
  chargesByBooking: Map<string, number>;
  breakfastByBooking: Map<string, boolean>;
  businessDate?: string | null;
}): HouseViewInsights {
  const {
    targetDate,
    bookings,
    itemsByBooking,
    assignmentsByBooking,
    rooms,
    blocks,
    chargesByBooking,
    breakfastByBooking,
    businessDate,
  } = params;

  const activeRooms = rooms.filter((r) => r.active !== false);
  const totalRooms = activeRooms.length;
  const roomById = new Map(activeRooms.map((r) => [r.id, r]));

  const occupiedRoomIds = new Set<string>();
  const reservedAssignedRoomIds = new Set<string>();
  let reservedUnassignedCount = 0;

  const arrivalBookingIds = new Set<string>();
  let arrivalsCheckedIn = 0;
  let arrivalsPending = 0;

  const scheduledForCheckout: CheckoutScheduleRow[] = [];
  const checkedOutCandidates: HousekeepingTurnoverRow[] = [];
  const seenTurnoverRooms = new Set<string>();

  let adultsInHouse = 0;
  let childrenInHouse = 0;
  let expectedAdults = 0;
  let expectedChildren = 0;
  const inHouseRoomNumbers = new Set<string>();

  let adultsBreakfast = 0;
  let childrenBreakfast = 0;
  const breakfastRoomNumbers = new Set<string>();

  const checkoutsDueItems: PendingDueRow[] = [];
  const continuingDueItems: PendingDueRow[] = [];
  const checkInsDueItems: PendingDueRow[] = [];
  const seenDueBookings = new Set<string>();
  const extraMattressItems: ExtraMattressRow[] = [];

  const formatGuestReasonLabel = (adults: number, children: number, extraBed: number, extraAdults: number): string => {
    const parts: string[] = [];
    if (adults > 0) parts.push(`${adults} ${adults === 1 ? "Adult" : "Adults"}`);
    if (children > 0) parts.push(`${children} ${children === 1 ? "Child" : "Children"}`);
    if (extraBed > 0) parts.push(`Extra Bed × ${extraBed}`);
    else if (extraAdults > 0) parts.push(`Extra Adult × ${extraAdults}`);
    return parts.join(" · ") || "Extra mattress";
  };

  for (const b of bookings) {
    const bookingStatus = String(b.status ?? "");
    if (EXCLUDED.has(bookingStatus) || b.deleted_at) continue;

    const extraCharges = chargesByBooking.get(b.id) ?? 0;
    const balanceDue = Math.max(0, Number(b.amount ?? 0) + extraCharges - Number(b.advance_paid ?? 0));

    const { paired, unpaired, slots } = pairStaySlotsToRooms(
      b,
      itemsByBooking,
      assignmentsByBooking,
      activeRooms,
      { businessDate: businessDate ?? null, includeItemAssignmentFallback: true },
    );

    const slotEntries: Array<{ slot: any; roomId: string | null }> = [
      ...paired.map((p) => ({ slot: p.slot, roomId: p.room_id })),
      ...unpaired.map((s) => ({ slot: s, roomId: null })),
    ];

    const rawItems = itemsByBooking.get(b.id) ?? [];
    const hasItemGuestCounts = rawItems.some((it) => Number(it.adults ?? 0) > 0 || Number(it.children ?? 0) > 0);

    let bookingHasCheckedInToday = false;
    let bookingHasExpectedToday = false;
    let bookingHasBreakfastToday = false;
    let bookingDepartingToday = false;
    let bookingContinuingInHouse = false;
    let bookingArrivingPendingToday = false;
    const bookingRoomsToday = new Set<string>();

    for (const { slot, roomId } of slotEntries) {
      const itemStatus = String(slot?.item_status ?? "").trim();
      if (itemStatus === "Cancelled" || itemStatus === "Removed") continue;
      const slotStatus = itemStatus || bookingStatus;
      if (EXCLUDED.has(slotStatus)) continue;

      const coversToday = segmentCoversDate(slot, targetDate);
      const roomObj = roomId ? roomById.get(roomId) : undefined;
      const roomNo = roomObj?.room_number ? String(roomObj.room_number) : "Unassigned";

      if (coversToday) {
        if (slot.check_out !== targetDate && (isCheckedIn(slotStatus) || RESERVED.has(slotStatus))) {
          const slotAdults = hasItemGuestCounts ? (Number(slot.adults ?? 0) || 0) : 0;
          const slotChildren = hasItemGuestCounts ? (Number(slot.children ?? 0) || 0) : 0;
          const slotExtraBed = Number(slot.extra_bed ?? 0) || 0;
          const slotExtraAdults = Number(slot.extra_adults ?? 0) || 0;
          const triggered =
            (hasItemGuestCounts && (slotAdults > 2 || slotAdults + slotChildren > 2)) ||
            slotExtraBed > 0 ||
            slotExtraAdults > 0;
          if (triggered) {
            const stayState: "in_house" | "arriving" = isCheckedIn(slotStatus) ? "in_house" : "arriving";
            const kind: "confirmed" | "possible" = slotExtraBed > 0 || slotExtraAdults > 0 ? "confirmed" : "possible";
            const estimatedMattresses = Math.max(
              1,
              slotExtraBed,
              slotExtraAdults,
              Math.max(0, slotAdults - 2) + (slotAdults + slotChildren > 2 && slotChildren > 0 ? 1 : 0),
            );
            extraMattressItems.push({
              key: String(slot.key ?? `${b.id}:${roomNo}`),
              bookingId: b.id,
              bookingReference: String(b.booking_reference ?? ""),
              guestName: String(slot.occupant_name || b.guest_name || "Guest"),
              roomNumber: isCheckedIn(slotStatus) ? roomNo : (roomId ? roomNo : "Unassigned"),
              roomType: String(slot.room_type ?? roomObj?.room_type ?? ""),
              adults: slotAdults,
              children: slotChildren,
              extraBed: slotExtraBed,
              extraAdults: slotExtraAdults,
              stayState,
              kind,
              estimatedMattresses,
              reasonLabel: formatGuestReasonLabel(slotAdults, slotChildren, slotExtraBed, slotExtraAdults),
            });
          }
        }
        if (isCheckedIn(slotStatus)) {
          bookingHasCheckedInToday = true;
          if (roomId) {
            occupiedRoomIds.add(roomId);
            reservedAssignedRoomIds.delete(roomId);
            inHouseRoomNumbers.add(roomNo);
            bookingRoomsToday.add(roomNo);
          }
          if (hasItemGuestCounts) {
            adultsInHouse += Number(slot.adults ?? 0) || 0;
            childrenInHouse += Number(slot.children ?? 0) || 0;
          }
          const itemBreakfast = Boolean(slot.breakfast_included) || Boolean(breakfastByBooking.get(b.id));
          if (itemBreakfast) {
            bookingHasBreakfastToday = true;
            if (roomId) breakfastRoomNumbers.add(roomNo);
            if (hasItemGuestCounts) {
              adultsBreakfast += Number(slot.adults ?? 0) || 0;
              childrenBreakfast += Number(slot.children ?? 0) || 0;
            }
          }
        } else if (RESERVED.has(slotStatus)) {
          bookingHasExpectedToday = true;
          if (roomId) {
            if (!occupiedRoomIds.has(roomId)) reservedAssignedRoomIds.add(roomId);
            bookingRoomsToday.add(roomNo);
          } else {
            reservedUnassignedCount += 1;
          }
          if (hasItemGuestCounts) {
            expectedAdults += Number(slot.adults ?? 0) || 0;
            expectedChildren += Number(slot.children ?? 0) || 0;
          }
        }
      }

      // Arrivals on targetDate
      if (slot.check_in === targetDate) {
        arrivalBookingIds.add(b.id);
        if (isCheckedIn(slotStatus) || isCheckedOut(slotStatus)) {
          arrivalsCheckedIn += 1;
        } else {
          arrivalsPending += 1;
          if (RESERVED.has(slotStatus)) {
            bookingArrivingPendingToday = true;
          }
        }
      }

      // Departures on targetDate (includes same-day stay check_in === check_out === targetDate)
      if (slot.check_out === targetDate) {
        if (isCheckedOut(slotStatus)) {
          if (roomId && !seenTurnoverRooms.has(roomId)) {
            seenTurnoverRooms.add(roomId);
            checkedOutCandidates.push({
              roomId,
              roomNumber: roomNo,
              housekeepingStatus: String(roomObj?.housekeeping_status ?? "Pending"),
              bookingId: b.id,
              bookingReference: String(b.booking_reference ?? ""),
              guestName: String(b.guest_name ?? "Guest"),
            });
          }
        } else if (isCheckedIn(slotStatus) || RESERVED.has(slotStatus)) {
          if (isCheckedIn(slotStatus)) {
            bookingDepartingToday = true;
          }
          scheduledForCheckout.push({
            bookingId: b.id,
            bookingReference: String(b.booking_reference ?? ""),
            guestName: String(b.guest_name ?? "Guest"),
            roomNumber: roomNo,
            status: slotStatus,
            balanceDue,
          });
        }
      } else if (slot.check_out > targetDate && isCheckedIn(slotStatus) && coversToday) {
        bookingContinuingInHouse = true;
      }
    }

    // Legacy single-booking fallback when booking_items have no per-item guest counts
    if (!hasItemGuestCounts && slots.length > 0) {
      if (bookingHasCheckedInToday) {
        adultsInHouse += Number(b.adults ?? 0) || 0;
        childrenInHouse += Number(b.children ?? 0) || 0;
        if (bookingHasBreakfastToday || breakfastByBooking.get(b.id)) {
          adultsBreakfast += Number(b.adults ?? 0) || 0;
          childrenBreakfast += Number(b.children ?? 0) || 0;
        }
      } else if (bookingHasExpectedToday) {
        expectedAdults += Number(b.adults ?? 0) || 0;
        expectedChildren += Number(b.children ?? 0) || 0;
      }

      if (
        (bookingHasCheckedInToday || bookingHasExpectedToday) &&
        String(b.check_out ?? "").slice(0, 10) !== targetDate &&
        !extraMattressItems.some((m) => m.bookingId === b.id)
      ) {
        const legAdults = Number(b.adults ?? 0) || 0;
        const legChildren = Number(b.children ?? 0) || 0;
        if (legAdults > 2 || legAdults + legChildren > 2) {
          const stayState: "in_house" | "arriving" = bookingHasCheckedInToday ? "in_house" : "arriving";
          const firstRoom = Array.from(bookingRoomsToday)[0] ?? "Unassigned";
          const estimatedMattresses = Math.max(
            1,
            Math.max(0, legAdults - 2) + (legAdults + legChildren > 2 && legChildren > 0 ? 1 : 0),
          );
          extraMattressItems.push({
            key: `${b.id}:legacy-mattress`,
            bookingId: b.id,
            bookingReference: String(b.booking_reference ?? ""),
            guestName: String(b.guest_name ?? "Guest"),
            roomNumber: bookingHasCheckedInToday ? firstRoom : (firstRoom !== "Unassigned" ? firstRoom : "Unassigned"),
            roomType: String(slots[0]?.room_type ?? ""),
            adults: legAdults,
            children: legChildren,
            extraBed: 0,
            extraAdults: 0,
            stayState,
            kind: "possible",
            estimatedMattresses,
            reasonLabel: formatGuestReasonLabel(legAdults, legChildren, 0, 0),
          });
        }
      }
    }

    if (balanceDue > 0 && !seenDueBookings.has(b.id)) {
      const roomList = Array.from(bookingRoomsToday);
      if (roomList.length === 0) {
        for (const { roomId } of slotEntries) {
          const rn = roomId ? roomById.get(roomId)?.room_number : null;
          if (rn) roomList.push(String(rn));
        }
      }
      if (roomList.length === 0) roomList.push("Unassigned");

      if (bookingDepartingToday) {
        seenDueBookings.add(b.id);
        checkoutsDueItems.push({
          bookingId: b.id,
          bookingReference: String(b.booking_reference ?? ""),
          guestName: String(b.guest_name ?? "Guest"),
          roomNumbers: roomList,
          checkOut: String(b.check_out ?? targetDate).slice(0, 10),
          balanceDue,
          status: bookingStatus,
        });
      } else if (bookingContinuingInHouse) {
        seenDueBookings.add(b.id);
        continuingDueItems.push({
          bookingId: b.id,
          bookingReference: String(b.booking_reference ?? ""),
          guestName: String(b.guest_name ?? "Guest"),
          roomNumbers: roomList,
          checkOut: String(b.check_out ?? targetDate).slice(0, 10),
          balanceDue,
          status: bookingStatus,
        });
      } else if (bookingArrivingPendingToday) {
        seenDueBookings.add(b.id);
        checkInsDueItems.push({
          bookingId: b.id,
          bookingReference: String(b.booking_reference ?? ""),
          guestName: String(b.guest_name ?? "Guest"),
          roomNumbers: ["Unassigned"],
          checkOut: String(b.check_out ?? targetDate).slice(0, 10),
          balanceDue,
          status: bookingStatus,
        });
      }
    }
  }

  // Exclude rooms where a subsequent same-day turnover guest has already checked in
  const roomsForHousekeeping = checkedOutCandidates.filter((c) => !occupiedRoomIds.has(c.roomId));

  // Active maintenance blocks overlapping targetDate, deduplicated against occupied/reserved rooms
  const blockedRoomIds = new Set<string>();
  for (const blk of blocks) {
    if (blk.active === false) continue;
    if (blk.start_date <= targetDate && blk.end_date > targetDate) {
      if (roomById.has(blk.room_id) && !occupiedRoomIds.has(blk.room_id) && !reservedAssignedRoomIds.has(blk.room_id)) {
        blockedRoomIds.add(blk.room_id);
      }
    }
  }

  const occupied = occupiedRoomIds.size;
  const reserved = reservedAssignedRoomIds.size + reservedUnassignedCount;
  const blocked = blockedRoomIds.size;
  const trulyVacant = Math.max(0, totalRooms - occupied - reserved - blocked);
  const committed = Math.min(totalRooms, occupied + reserved);

  const checkoutsTotal = Math.round(checkoutsDueItems.reduce((s, r) => s + r.balanceDue, 0));
  const continuingTotal = Math.round(continuingDueItems.reduce((s, r) => s + r.balanceDue, 0));
  const checkInsTotal = Math.round(checkInsDueItems.reduce((s, r) => s + r.balanceDue, 0));

  extraMattressItems.sort((a, b) => {
    if (a.stayState !== b.stayState) return a.stayState === "in_house" ? -1 : 1;
    if (a.kind !== b.kind) return a.kind === "confirmed" ? -1 : 1;
    const rnCmp = a.roomNumber.localeCompare(b.roomNumber, undefined, { numeric: true });
    if (rnCmp !== 0) return rnCmp;
    return a.guestName.localeCompare(b.guestName);
  });
  const confirmedRooms = extraMattressItems.filter((i) => i.kind === "confirmed").length;
  const possibleRooms = extraMattressItems.filter((i) => i.kind === "possible").length;
  const totalEstimatedMattresses = extraMattressItems.reduce((s, i) => s + i.estimatedMattresses, 0);

  return {
    targetDate,
    totalRooms,
    occupied,
    reserved,
    blocked,
    trulyVacant,
    inHouseOccupancyPct: totalRooms ? Math.round((occupied / totalRooms) * 100) : 0,
    committedOccupancyPct: totalRooms ? Math.round((committed / totalRooms) * 100) : 0,
    arrivals: {
      totalRooms: arrivalsCheckedIn + arrivalsPending,
      totalBookings: arrivalBookingIds.size,
      checkedIn: arrivalsCheckedIn,
      pending: arrivalsPending,
    },
    departures: {
      totalRooms: scheduledForCheckout.length + roomsForHousekeeping.length,
      scheduled: scheduledForCheckout.length,
      checkedOut: roomsForHousekeeping.length,
    },
    scheduledForCheckout,
    roomsForHousekeeping,
    guestsInHouse: {
      adults: adultsInHouse,
      children: childrenInHouse,
      roomNumbers: Array.from(inHouseRoomNumbers),
      expectedAdults,
      expectedChildren,
    },
    breakfastCount: {
      adults: adultsBreakfast,
      children: childrenBreakfast,
      roomNumbers: Array.from(breakfastRoomNumbers),
    },
    pendingDues: {
      totalDueToday: checkoutsTotal + continuingTotal + checkInsTotal,
      checkoutsDueToday: {
        totalAmount: checkoutsTotal,
        count: checkoutsDueItems.length,
        items: checkoutsDueItems,
      },
      continuingInHouse: {
        totalAmount: continuingTotal,
        count: continuingDueItems.length,
        items: continuingDueItems,
      },
      checkInsDueToday: {
        totalAmount: checkInsTotal,
        count: checkInsDueItems.length,
        items: checkInsDueItems,
      },
    },
    extraMattressesToday: {
      totalPossibleRooms: extraMattressItems.length,
      confirmedRooms,
      possibleRooms,
      totalEstimatedMattresses,
      items: extraMattressItems,
    },
  };
}

const HONORIFIC_RE = /^(?:mr|mrs|ms|miss|dr|shri|sri|smt|prof)\.?\s+/i;

export function extractGuestFirstName(fullName?: string | null): string {
  const cleaned = String(fullName ?? "")
    .trim()
    .replace(HONORIFIC_RE, "")
    .trim();
  const first = cleaned.split(/\s+/)[0] ?? "";
  return first || "Guest";
}

export function buildExtraMattressesWhatsAppMessage(params: {
  dateLabel: string;
  propertyName?: string | null;
  items: ReadonlyArray<Pick<ExtraMattressRow, "roomNumber" | "guestName" | "estimatedMattresses" | "kind">>;
  totalEstimatedMattresses?: number;
}): string {
  const headerProp = params.propertyName?.trim() ? ` (${params.propertyName.trim()})` : "";
  const header = `*Extra Mattresses Needed · ${params.dateLabel}*${headerProp}`;
  if (params.items.length === 0) {
    return `${header}\nNone needed today.`;
  }
  const lines = params.items.map((item) => {
    const roomLabel =
      item.roomNumber && item.roomNumber !== "Unassigned"
        ? `Room ${item.roomNumber}`
        : "Unassigned";
    const firstName = extractGuestFirstName(item.guestName);
    const count = item.estimatedMattresses;
    const unit = count === 1 ? "mattress" : "mattresses";
    const tag = item.kind === "confirmed" ? "Confirmed" : "Possible";
    return `• ${roomLabel} — ${firstName}: ${count} ${unit} (${tag})`;
  });
  const total =
    params.totalEstimatedMattresses ??
    params.items.reduce((sum, item) => sum + item.estimatedMattresses, 0);
  const totalUnit = total === 1 ? "mattress" : "mattresses";
  const roomUnit = params.items.length === 1 ? "room" : "rooms";
  return `${header}\n${lines.join("\n")}\nTotal: ${total} ${totalUnit} across ${params.items.length} ${roomUnit}`;
}

import type { LineItem } from "@/components/line-items-editor";
import { allocateGuestsToLines, applyPerRoomGuests } from "@/lib/guest-allocation";
import { summarizeActiveBookingRoomDetails } from "@/lib/booking-pricing-sync";

export interface QuickCategoryOption {
  name: string;
  rate: number;
}

export interface QuickCategorySelection {
  rooms: number;
  extraPerRoom: number;
}

export type QuickCategorySelectionMap = Record<string, QuickCategorySelection>;

export function makeQuickRoomLine(
  room_type: string,
  rooms: number,
  adults: number,
  children: number,
  check_in: string,
  check_out: string,
  rate: number,
): LineItem {
  return {
    room_type,
    rooms,
    adults,
    children,
    check_in,
    check_out,
    breakfast_included: false,
    extra_bed: 0,
    rate,
    early_check_in: false,
    early_check_in_slot: null,
    late_check_out: false,
    late_check_out_slot: null,
    pet_size: "none",
    extra_adults: 0,
    drivers: 0,
  };
}

/**
 * Initialize category selections for the active hotel:
 * defaults the first sellable category to 1 room and all others to 0.
 */
export function initQuickCategorySelections(
  categories: QuickCategoryOption[],
  existing?: QuickCategorySelectionMap,
): QuickCategorySelectionMap {
  const next: QuickCategorySelectionMap = {};
  const hasExistingMatch = Boolean(
    existing && categories.some((c) => Object.prototype.hasOwnProperty.call(existing, c.name)),
  );

  categories.forEach((cat, idx) => {
    const prev = hasExistingMatch ? existing?.[cat.name] : undefined;
    next[cat.name] = prev
      ? {
          rooms: Math.max(0, Math.floor(prev.rooms || 0)),
          extraPerRoom: Math.max(0, Math.floor(prev.extraPerRoom || 0)),
        }
      : { rooms: idx === 0 ? 1 : 0, extraPerRoom: 0 };
  });

  return next;
}

/**
 * Build canonical LineItems from dynamic Quick Booking category steppers + optional multi-date schedule rows.
 */
export function buildQuickBookingCategoryItems(input: {
  categories: QuickCategoryOption[];
  selections: QuickCategorySelectionMap;
  resolvedRates?: Record<string, number>;
  checkIn: string;
  checkOut: string;
  adults: number;
  children: number;
  extraLines?: LineItem[];
}): {
  items: LineItem[];
  activeCategories: Array<{ roomType: string; rooms: number; extraPerRoom: number; rate: number }>;
  usesPerRoomMultiplier: boolean;
} {
  const activeCategories = input.categories
    .map((cat) => {
      const sel = input.selections[cat.name] ?? { rooms: 0, extraPerRoom: 0 };
      const rooms = Math.max(0, Math.floor(sel.rooms || 0));
      const extraPerRoom = Math.max(0, Math.floor(sel.extraPerRoom || 0));
      const rate = input.resolvedRates?.[cat.name] ?? cat.rate;
      return { roomType: cat.name, rooms, extraPerRoom, rate };
    })
    .filter((c) => c.rooms > 0);

  const usesPerRoomMultiplier = activeCategories.some((c) => c.extraPerRoom > 0);

  const base: LineItem[] = activeCategories.map((c) => {
    const line = makeQuickRoomLine(c.roomType, c.rooms, 0, 0, input.checkIn, input.checkOut, c.rate);
    return usesPerRoomMultiplier
      ? applyPerRoomGuests(line, {
          rooms: c.rooms,
          adultsPerRoom: 2 + c.extraPerRoom,
          extraAdultsPerRoom: c.extraPerRoom,
        })
      : line;
  });

  const primaryAllocated = base.length === 0
    ? []
    : usesPerRoomMultiplier
      ? base.map((l, idx) => (idx === 0 ? { ...l, children: Math.max(0, input.children || 0) } : l))
      : allocateGuestsToLines(base, {
          adults: Math.max(1, input.adults || 1),
          children: Math.max(0, input.children || 0),
        });

  return {
    items: [...primaryAllocated, ...(input.extraLines ?? [])],
    activeCategories,
    usesPerRoomMultiplier,
  };
}

/** Format human-readable room summary for `bookings.room_details`. */
export function formatQuickBookingRoomDetails(
  activeCategories: Array<{ roomType: string; rooms: number }>,
  items: LineItem[],
): string {
  return (
    summarizeActiveBookingRoomDetails(items as any[]) ||
    activeCategories
      .filter((c) => c.rooms > 0)
      .map((c) => `${c.roomType.replace(/ Room$/i, "")} × ${c.rooms}`)
      .join(", ")
  );
}

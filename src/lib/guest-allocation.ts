/**
 * Guest Allocation Engine — the single implementation of "how do N adults and
 * M children spread across R rooms".
 *
 * Owns:
 *   • Room-type occupancy configuration (standard / maximum adults + children,
 *     extra-adult / extra-child pricing) — read from `mock-data.ROOM_TARIFFS`
 *     so different room categories can carry different capacities.
 *   • Distribution of booking-level guest counts onto Booking Item lines.
 *   • Per-room expansion of a multi-room line (used by `booking-items-api`
 *     when persisting `booking_items`), including derived Extra Adults /
 *     Extra Children so the shared pricing engine charges them automatically.
 *
 * Consumers: Quick Booking, Detailed Booking, Clone Booking, quote → booking
 * conversion and any future Booking Engine / OTA import. No creation path may
 * re-implement guest distribution — extend this engine instead.
 */
import { ROOM_TARIFFS, EXTRA_ADULT_RATE } from "@/lib/mock-data";
import type { LineItem } from "@/components/line-items-editor";

export interface OccupancyConfig {
  standardAdults: number;
  maxAdults: number;
  standardChildren: number;
  maxChildren: number;
  extraAdultRate: number;
  extraChildRate: number;
}

export const DEFAULT_OCCUPANCY: OccupancyConfig = {
  standardAdults: 2,
  maxAdults: 3,
  standardChildren: 2,
  maxChildren: 2,
  extraAdultRate: EXTRA_ADULT_RATE,
  extraChildRate: 0,
};

/**
 * Occupancy rules per room type.
 *
 * SOURCE OF TRUTH: the room *category* owns occupancy; tariffs own pricing.
 * Today both live on `ROOM_TARIFFS` because the room-type catalogue and the
 * tariff table are the same record in this schema. When a dedicated Room Type
 * Master lands, only this function changes — every consumer reads occupancy
 * through `getOccupancyConfig`, never from a tariff row directly.
 */
export function getOccupancyConfig(roomType: string): OccupancyConfig {
  const tariff = ROOM_TARIFFS.find((r) => r.name === roomType) as
    | (typeof ROOM_TARIFFS)[number] & { occupancy?: Partial<OccupancyConfig> }
    | undefined;
  return { ...DEFAULT_OCCUPANCY, ...(tariff?.occupancy ?? {}) };
}

/** Per-room capacity pair used by the capacity-aware spread. */
export interface RoomCapacity {
  standard: number;
  max: number;
}

/**
 * Spread `total` heads across rooms that may each have DIFFERENT capacities
 * (mixed room types in one booking). Fill every room up to ITS OWN standard
 * round-robin first, then up to ITS OWN max, then keep going round-robin so no
 * guest is silently dropped.
 */
export function spreadHeadsAcross(total: number, caps: RoomCapacity[]): number[] {
  const r = caps.length;
  const alloc = new Array<number>(Math.max(0, r)).fill(0);
  if (r === 0) return alloc;
  let remaining = Math.max(0, Math.floor(total));
  const pass = (capOf: (i: number) => number) => {
    let progressed = true;
    while (remaining > 0 && progressed) {
      progressed = false;
      for (let i = 0; i < r && remaining > 0; i++) {
        if (alloc[i] < capOf(i)) {
          alloc[i] += 1;
          remaining -= 1;
          progressed = true;
        }
      }
    }
  };
  pass((i) => Math.max(0, caps[i].standard));
  pass((i) => Math.max(caps[i].standard, caps[i].max));
  // Over-capacity party — keep distributing so counts always reconcile.
  while (remaining > 0) {
    for (let i = 0; i < r && remaining > 0; i++) {
      alloc[i] += 1;
      remaining -= 1;
    }
  }
  return alloc;
}

/**
 * Uniform-capacity convenience wrapper (single room type).
 *
 *   5 adults / 2 rooms → [3, 2]      6 / 2 → [3, 3]
 *   7 adults / 3 rooms → [3, 2, 2]   5 / 3 → [2, 2, 1]
 */
export function spreadHeads(total: number, rooms: number, standard: number, max: number): number[] {
  const r = Math.max(1, Math.floor(rooms));
  return spreadHeadsAcross(
    total,
    Array.from({ length: r }, () => ({ standard, max })),
  );
}


export interface RoomAllocation {
  adults: number;
  children: number;
  extra_adults: number;
  extra_children: number;
}

/** Allocation for one room-type line covering `rooms` physical rooms. */
export function allocateRooms(input: {
  room_type: string;
  rooms: number;
  adults: number;
  children: number;
  adults_per_room?: number | null;
  extra_adults_per_room?: number | null;
}): RoomAllocation[] {
  const cfg = getOccupancyConfig(input.room_type);
  const rooms = Math.max(1, Math.floor(input.rooms || 1));

  if (input.adults_per_room != null || input.extra_adults_per_room != null) {
    const perRoomAdults = input.adults_per_room != null
      ? Math.max(1, Math.floor(input.adults_per_room))
      : Math.max(1, Math.round((input.adults || rooms * cfg.standardAdults) / rooms));
    const derivedExtra = Math.max(0, perRoomAdults - cfg.standardAdults);
    const perRoomExtra = Math.max(
      derivedExtra,
      input.extra_adults_per_room != null ? Math.max(0, Math.floor(input.extra_adults_per_room)) : 0,
    );
    const children = spreadHeads(input.children, rooms, cfg.standardChildren, cfg.maxChildren);
    return Array.from({ length: rooms }, (_, i) => ({
      adults: perRoomAdults,
      children: children[i] ?? 0,
      extra_adults: perRoomExtra,
      extra_children: Math.max(0, (children[i] ?? 0) - cfg.standardChildren),
    }));
  }

  const adults = spreadHeads(input.adults, rooms, cfg.standardAdults, cfg.maxAdults);
  const children = spreadHeads(input.children, rooms, cfg.standardChildren, cfg.maxChildren);
  return adults.map((a, i) => ({
    adults: a,
    children: children[i] ?? 0,
    extra_adults: Math.max(0, a - cfg.standardAdults),
    extra_children: Math.max(0, (children[i] ?? 0) - cfg.standardChildren),
  }));
}

/**
 * Recompute total `adults` and `extra_adults` from per-room guest counts:
 *   Line Adults = Rooms × Adults Per Room
 *   Line Extra Adults = Rooms × Extra Adults Per Room
 */
export function applyPerRoomGuests(
  line: LineItem,
  opts: { rooms?: number; adultsPerRoom?: number; extraAdultsPerRoom?: number },
): LineItem {
  const cfg = getOccupancyConfig(line.room_type);
  const rooms = Math.max(1, Math.floor(opts.rooms ?? line.rooms ?? 1));
  const explicitExtra = opts.extraAdultsPerRoom != null ? Math.max(0, Math.floor(opts.extraAdultsPerRoom)) : null;
  const adultsPerRoom = opts.adultsPerRoom != null
    ? Math.max(1, Math.floor(opts.adultsPerRoom))
    : explicitExtra != null
      ? Math.max(1, cfg.standardAdults + explicitExtra)
      : (line.adults_per_room != null
        ? Math.max(1, Math.floor(line.adults_per_room))
        : Math.max(1, Math.round((line.adults || cfg.standardAdults) / Math.max(1, line.rooms || 1))));
  const impliedExtraPerRoom = Math.max(0, adultsPerRoom - cfg.standardAdults);
  const extraAdultsPerRoom = explicitExtra != null
    ? explicitExtra
    : opts.adultsPerRoom != null
      ? impliedExtraPerRoom
      : (line.extra_adults_per_room != null
        ? Math.max(impliedExtraPerRoom, Math.floor(line.extra_adults_per_room))
        : impliedExtraPerRoom);

  return {
    ...line,
    rooms,
    adults_per_room: adultsPerRoom,
    extra_adults_per_room: extraAdultsPerRoom,
    adults: rooms * adultsPerRoom,
    extra_adults: rooms * extraAdultsPerRoom,
  };
}

/** Derived Extra Adults for a whole line (sum of its per-room extras). */
export function deriveLineExtraAdults(
  line: Pick<LineItem, "room_type" | "rooms" | "adults" | "adults_per_room" | "extra_adults_per_room">,
): number {
  return allocateRooms({
    room_type: line.room_type,
    rooms: line.rooms ?? 1,
    adults: line.adults ?? 0,
    children: 0,
    adults_per_room: line.adults_per_room,
    extra_adults_per_room: line.extra_adults_per_room,
  }).reduce((s, a) => s + a.extra_adults, 0);
}

/**
 * Normalise a line so its Extra Adults (and Adults when per-room occupancy is set)
 * reflect the occupancy rules:
 *   Line Extra Adults = Rooms × Extra Adults Per Room
 * Manual over-rides above the derived value are preserved so pricing is never understated.
 */
export function normalizeLineGuests(line: LineItem): LineItem {
  const rooms = Math.max(1, Math.floor(line.rooms ?? 1));
  const adults = line.adults_per_room != null
    ? rooms * Math.max(1, Math.floor(line.adults_per_room))
    : (line.adults ?? 0);
  const nextLine = { ...line, rooms, adults };
  const derived = deriveLineExtraAdults(nextLine);
  return { ...nextLine, extra_adults: Math.max(derived, line.extra_adults ?? 0) };
}

/**
 * Expand one line into per-room lines (`rooms: 1` each) with the party spread
 * according to the occupancy rules. Used when persisting `booking_items`.
 */
export function expandLineToRooms(line: LineItem): LineItem[] {
  const rooms = Math.max(1, Math.floor(line.rooms ?? 1));
  const normalized = normalizeLineGuests(line);
  const alloc = allocateRooms({
    room_type: normalized.room_type,
    rooms,
    adults: normalized.adults ?? 0,
    children: normalized.children ?? 0,
    adults_per_room: normalized.adults_per_room,
    extra_adults_per_room: normalized.extra_adults_per_room,
  });
  // Manual extras above the derived total are shared out room-by-room.
  const derivedTotal = alloc.reduce((s, a) => s + a.extra_adults, 0);
  const manualSurplus = Math.max(0, (normalized.extra_adults ?? 0) - derivedTotal);
  const surplus = spreadHeads(manualSurplus, rooms, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
  const drivers = spreadHeads(normalized.drivers ?? 0, rooms, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
  const extraBeds = spreadHeads(normalized.extra_bed ?? 0, rooms, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);

  return alloc.map((a, i) => ({
    ...normalized,
    rooms: 1,
    adults: a.adults,
    adults_per_room: a.adults,
    extra_adults_per_room: a.extra_adults + (surplus[i] ?? 0),
    children: a.children,
    extra_adults: a.extra_adults + (surplus[i] ?? 0),
    drivers: drivers[i] ?? 0,
    extra_bed: extraBeds[i] ?? 0,
  }));
}

/**
 * Distribute booking-level guest counts across selected room-type lines.
 * Each physical room is filled according to ITS OWN room-type occupancy
 * configuration, so mixed room types (e.g. Oak 2/3 + Mapple 2/4) are honoured
 * instead of spreading guests evenly. Lines with `rooms <= 0` are ignored.
 */
export function allocateGuestsToLines(
  lines: LineItem[],
  party: { adults: number; children: number },
): LineItem[] {
  const active = lines.filter((l) => (l.rooms ?? 0) > 0);
  const totalRooms = active.reduce((s, l) => s + (l.rooms ?? 0), 0);
  if (totalRooms === 0) return lines;

  // Allocate per physical room first, then fold rooms back into their line.
  const perRoomType: { line: LineItem; count: number }[] = active.map((l) => ({ line: l, count: l.rooms ?? 0 }));
  const flatRooms: number[] = [];
  perRoomType.forEach((entry, idx) => {
    for (let i = 0; i < entry.count; i++) flatRooms.push(idx);
  });

  // Capacity per physical room, taken from that room's own room-type config.
  const cfgs = perRoomType.map((e) => getOccupancyConfig(e.line.room_type));
  const adultCaps = flatRooms.map((idx) => ({
    standard: cfgs[idx].standardAdults,
    max: cfgs[idx].maxAdults,
  }));
  const childCaps = flatRooms.map((idx) => ({
    standard: cfgs[idx].standardChildren,
    max: cfgs[idx].maxChildren,
  }));
  const adultsPerRoom = spreadHeadsAcross(party.adults, adultCaps);
  const childrenPerRoom = spreadHeadsAcross(party.children, childCaps);

  const sums = perRoomType.map(() => ({ adults: 0, children: 0 }));
  flatRooms.forEach((lineIdx, roomIdx) => {
    sums[lineIdx].adults += adultsPerRoom[roomIdx] ?? 0;
    sums[lineIdx].children += childrenPerRoom[roomIdx] ?? 0;
  });


  const allocated = perRoomType.map((entry, idx) =>
    normalizeLineGuests({
      ...entry.line,
      adults: sums[idx].adults,
      children: sums[idx].children,
      extra_adults: 0,
    }),
  );

  // Preserve original ordering / inactive lines.
  let cursor = 0;
  return lines.map((l) => ((l.rooms ?? 0) > 0 ? allocated[cursor++] : l));
}

// ---------------------------------------------------------------------------
// Allocation preview (no persistence)
// ---------------------------------------------------------------------------

export interface AllocationRequestLine {
  room_type: string;
  rooms: number;
}

export interface AllocationPreviewRoom {
  room_type: string;
  room_index: number;
  adults: number;
  children: number;
  extra_adults: number;
  extra_children: number;
}

export interface AllocationPreviewLine {
  room_type: string;
  rooms: number;
  adults: number;
  children: number;
  extra_adults: number;
  extra_children: number;
  occupancy: OccupancyConfig;
  per_room: AllocationPreviewRoom[];
}

export interface AllocationPreview {
  lines: AllocationPreviewLine[];
  totals: { adults: number; children: number; extra_adults: number; extra_children: number; rooms: number };
  /** True when the party exceeds the combined maximum capacity of the rooms. */
  over_capacity: boolean;
}

/**
 * Pure, side-effect-free allocation preview for an arbitrary booking request.
 * Shared by Quick Booking, Detailed Booking, Booking Engine, OTA imports and
 * the `previewGuestAllocation` server function — no booking is persisted.
 */
export function previewAllocation(input: {
  lines: AllocationRequestLine[];
  adults: number;
  children: number;
}): AllocationPreview {
  const active = input.lines.filter((l) => (l.rooms ?? 0) > 0);
  const cfgs = active.map((l) => getOccupancyConfig(l.room_type));

  const flat: number[] = [];
  active.forEach((l, idx) => {
    for (let i = 0; i < Math.floor(l.rooms); i++) flat.push(idx);
  });

  const adultsPerRoom = spreadHeadsAcross(
    input.adults,
    flat.map((i) => ({ standard: cfgs[i].standardAdults, max: cfgs[i].maxAdults })),
  );
  const childrenPerRoom = spreadHeadsAcross(
    input.children,
    flat.map((i) => ({ standard: cfgs[i].standardChildren, max: cfgs[i].maxChildren })),
  );

  const lines: AllocationPreviewLine[] = active.map((l, idx) => ({
    room_type: l.room_type,
    rooms: Math.floor(l.rooms),
    adults: 0,
    children: 0,
    extra_adults: 0,
    extra_children: 0,
    occupancy: cfgs[idx],
    per_room: [],
  }));

  flat.forEach((lineIdx, roomIdx) => {
    const cfg = cfgs[lineIdx];
    const a = adultsPerRoom[roomIdx] ?? 0;
    const c = childrenPerRoom[roomIdx] ?? 0;
    const room: AllocationPreviewRoom = {
      room_type: active[lineIdx].room_type,
      room_index: lines[lineIdx].per_room.length + 1,
      adults: a,
      children: c,
      extra_adults: Math.max(0, a - cfg.standardAdults),
      extra_children: Math.max(0, c - cfg.standardChildren),
    };
    lines[lineIdx].per_room.push(room);
    lines[lineIdx].adults += a;
    lines[lineIdx].children += c;
    lines[lineIdx].extra_adults += room.extra_adults;
    lines[lineIdx].extra_children += room.extra_children;
  });

  const maxCapacity = flat.reduce((s, i) => s + cfgs[i].maxAdults + cfgs[i].maxChildren, 0);
  return {
    lines,
    totals: {
      rooms: flat.length,
      adults: lines.reduce((s, l) => s + l.adults, 0),
      children: lines.reduce((s, l) => s + l.children, 0),
      extra_adults: lines.reduce((s, l) => s + l.extra_adults, 0),
      extra_children: lines.reduce((s, l) => s + l.extra_children, 0),
    },
    over_capacity: input.adults + input.children > maxCapacity,
  };
}

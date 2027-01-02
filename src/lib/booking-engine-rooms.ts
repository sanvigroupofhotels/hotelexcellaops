/**
 * Client-side static metadata for booking-engine room types.
 * MRP is a fixed marketing price used to show a struck-through reference.
 * Features are shown verbatim on Step 2 and Step 4.
 */
export type RoomMeta = {
  mrp: number;
  tagline: string;
  features: string[];
};

const META: Record<string, RoomMeta> = {
  Oak: {
    mrp: 5500,
    tagline: "Luxury & Comfort",
    features: ["Max 2 Guests", "1 King Bed", "City View", "Free WiFi", "Breakfast Included"],
  },
  Maple: {
    mrp: 6500,
    tagline: "Spacious & Elegant",
    features: ["Max 2 Guests", "1 King Bed", "City View", "Free WiFi", "Breakfast Included"],
  },
};

const DEFAULT: RoomMeta = {
  mrp: 0,
  tagline: "Premium Stay",
  features: ["Free WiFi", "Breakfast Included"],
};

/** Strip trailing " Room" so we can key by base name. */
export function roomKey(type: string): string {
  return type.replace(/\s+Room$/i, "").trim().replace(/^Mapple$/i, "Maple");
}

export function getRoomMeta(type: string): RoomMeta {
  return META[roomKey(type)] ?? DEFAULT;
}

export function allocateRequestedRooms<
  T extends { room_type_key: string; type: string; available: number },
>(
  types: ReadonlyArray<T>,
  requestedRooms: number,
  preferredRoom?: string | null,
): { counts: Record<string, number>; assignedRooms: number; shortfall: number } {
  const targetTotal = Math.min(24, Math.max(0, Math.floor(Number(requestedRooms) || 0)));
  if (targetTotal <= 0 || types.length === 0) {
    return { counts: {}, assignedRooms: 0, shortfall: targetTotal };
  }

  const prefNorm = (preferredRoom ?? "").toLowerCase().replace(/\s+room$/i, "").trim();
  const ordered = [...types];
  if (prefNorm) {
    const idx = ordered.findIndex(
      (t) =>
        t.room_type_key.toLowerCase().replace(/\s+room$/i, "") === prefNorm ||
        t.type.toLowerCase().replace(/\s+room$/i, "") === prefNorm,
    );
    if (idx > 0) {
      const [match] = ordered.splice(idx, 1);
      ordered.unshift(match);
    }
  }

  let remaining = targetTotal;
  const counts: Record<string, number> = {};
  for (const t of ordered) {
    if (remaining <= 0) break;
    const cap = Math.max(0, Math.floor(Number(t.available) || 0));
    const take = Math.min(cap, remaining);
    if (take > 0) {
      counts[t.room_type_key] = take;
      remaining -= take;
    }
  }

  return {
    counts,
    assignedRooms: targetTotal - remaining,
    shortfall: Math.max(0, remaining),
  };
}

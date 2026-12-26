import { useQuery } from "@tanstack/react-query";
import { roomTypes } from "@/lib/mock-data";
import { listRoomRates, type RoomRateRow } from "@/lib/rates-api";
import { listRooms } from "@/lib/rooms-api";
import { useActivePropertyId } from "@/context/property-context";

/**
 * Merge DB `room_rates` rows with distinct `rooms.room_type` values from Room Master,
 * falling back to static defaults only when both are empty.
 */
export function mapRoomRatesToCategories(
  rates?: ReadonlyArray<Pick<RoomRateRow, "room_type" | "default_rate">> | null,
  rooms?: ReadonlyArray<{ room_type?: string | null }> | null,
): { name: string; rate: number }[] {
  const out: { name: string; rate: number }[] = [];
  const seen = new Set<string>();

  for (const r of rates ?? []) {
    const name = String(r.room_type ?? "").trim();
    const key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key);
    out.push({ name, rate: Number(r.default_rate) || 0 });
  }

  for (const rm of rooms ?? []) {
    const name = String(rm.room_type ?? "").trim();
    const key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key);
    out.push({ name, rate: 0 });
  }

  if (out.length === 0) return roomTypes;
  return out;
}

/**
 * Room categories sellable at the active (or specified) hotel, fetched dynamically
 * from both `room_rates` and Room Master (`rooms`).
 */
export function usePropertyRoomTypes(propertyIdOverride?: string | null): { name: string; rate: number }[] {
  const activePropertyId = useActivePropertyId();
  const propertyId = propertyIdOverride || activePropertyId;
  const { data: rates } = useQuery({
    queryKey: ["room-rates", propertyId],
    queryFn: () => listRoomRates(propertyId),
    staleTime: 60_000,
    enabled: Boolean(propertyId),
  });
  const { data: rooms } = useQuery({
    queryKey: ["rooms", propertyId],
    queryFn: () => listRooms(false, propertyId),
    staleTime: 60_000,
    enabled: Boolean(propertyId),
  });
  return mapRoomRatesToCategories(rates, rooms);
}

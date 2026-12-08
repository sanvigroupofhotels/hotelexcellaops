import { useQuery } from "@tanstack/react-query";
import { roomTypes } from "@/lib/mock-data";
import { listRoomRates, type RoomRateRow } from "@/lib/rates-api";
import { useActivePropertyId } from "@/context/property-context";

/** Map DB `room_rates` rows to category descriptors, falling back to defaults only when empty/loading. */
export function mapRoomRatesToCategories(
  rates?: ReadonlyArray<Pick<RoomRateRow, "room_type" | "default_rate">> | null,
): { name: string; rate: number }[] {
  if (!rates?.length) return roomTypes;
  return rates.map((r) => ({ name: r.room_type, rate: Number(r.default_rate) || 0 }));
}

/** Room categories sellable at the active hotel, fetched dynamically from `room_rates`. */
export function usePropertyRoomTypes(): { name: string; rate: number }[] {
  const propertyId = useActivePropertyId();
  const { data: rates } = useQuery({
    queryKey: ["room-rates", propertyId],
    queryFn: () => listRoomRates(propertyId),
    staleTime: 60_000,
    enabled: Boolean(propertyId),
  });
  return mapRoomRatesToCategories(rates);
}

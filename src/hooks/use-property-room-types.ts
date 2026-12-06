import { useQuery } from "@tanstack/react-query";
import { roomTypes } from "@/lib/mock-data";
import { listRoomRates } from "@/lib/rates-api";
import { useActivePropertyId } from "@/context/property-context";

const ORIGINAL_PROPERTY_ID = "hotel-excella";

/** Room categories sellable at the active hotel; the original hotel keeps its legacy catalogue. */
export function usePropertyRoomTypes(): { name: string; rate: number }[] {
  const propertyId = useActivePropertyId();
  const { data: rates } = useQuery({
    queryKey: ["room-rates", propertyId],
    queryFn: () => listRoomRates(propertyId),
    staleTime: 60_000,
    enabled: propertyId !== ORIGINAL_PROPERTY_ID,
  });
  if (propertyId === ORIGINAL_PROPERTY_ID || !rates?.length) return roomTypes;
  return rates.map((r) => ({ name: r.room_type, rate: Number(r.default_rate) || 0 }));
}

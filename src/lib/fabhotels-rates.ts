import { normalizeRoomTypeKey } from "@/lib/room-type-availability-core";
import {
  FABHOTELS_MANUAL_CHECKIN_FROM,
  FABHOTELS_MANUAL_CHECKIN_FROM_EMAIL,
  FABHOTELS_MANUAL_CHECKIN_TO,
  sanitizeHeaderValue,
} from "@/lib/fabhotels-manual-checkin";

export const FABHOTELS_PRICE_ADJUSTMENT_CC = [
  "pratibha.tiwari@fabhotels.com",
  "hotelexcellavizag@gmail.com",
] as const;

export interface FabHotelsRateRule {
  id: string;
  start_date: string;
  end_date: string;
  room_type: string;
  single_rate_incl_gst: number;
  double_rate_incl_gst: number;
  notes?: string | null;
  active?: boolean;
}

export interface FabHotelsDiscrepancyResult {
  hasDiscrepancy: boolean;
  isResolved: boolean;
  bookedRateInclGst: number;
  agreedRateInclGst: number;
  shortfallPerNight: number;
  totalShortfallInclGst: number;
  nights: number;
  rooms: number;
  occupancyLabel: "Single" | "Double";
  roomType: string;
  rule: FabHotelsRateRule | null;
}

export function isFabHotelsChannelBooking(
  booking: {
    lead_source?: string | null;
    source_channel?: string | null;
    ota_provider?: string | null;
    booking_reference?: string | null;
  } | null | undefined,
): boolean {
  if (!booking) return false;
  const hay = `${booking.lead_source ?? ""} ${booking.source_channel ?? ""} ${booking.ota_provider ?? ""} ${booking.booking_reference ?? ""}`.toLowerCase();
  return hay.includes("fabhotel") || hay.includes("ota:fab") || /\bfab\b/.test(hay);
}

function calcStayNights(checkIn?: string | null, checkOut?: string | null): number {
  if (!checkIn || !checkOut) return 1;
  const a = new Date(`${checkIn.slice(0, 10)}T00:00:00Z`).getTime();
  const b = new Date(`${checkOut.slice(0, 10)}T00:00:00Z`).getTime();
  if (Number.isNaN(a) || Number.isNaN(b) || b <= a) return 1;
  return Math.max(1, Math.round((b - a) / 86_400_000));
}

function extractPrimaryRoomType(
  booking: { room_details?: string | null },
  activeItems: ReadonlyArray<{ room_type?: string | null }>,
): string {
  const fromItem = activeItems.find((it) => Boolean(it.room_type?.trim()))?.room_type?.trim();
  if (fromItem) return fromItem;
  const raw = String(booking.room_details ?? "").trim();
  if (!raw) return "";
  return raw.split(/[,+]/)[0]?.replace(/\s*[×x]\s*\d+.*$/i, "").trim() ?? "";
}

export function computeFabHotelsRateDiscrepancy(
  booking: {
    id?: string;
    lead_source?: string | null;
    source_channel?: string | null;
    ota_provider?: string | null;
    booking_reference?: string | null;
    status?: string | null;
    deleted_at?: string | null;
    check_in?: string | null;
    check_out?: string | null;
    adults?: number | null;
    amount?: number | null;
    room_details?: string | null;
  } | null | undefined,
  items: ReadonlyArray<{
    room_type?: string | null;
    rooms?: number | null;
    adults?: number | null;
    item_status?: string | null;
  }> = [],
  rules: ReadonlyArray<FabHotelsRateRule> = [],
  activities: ReadonlyArray<{
    action?: string | null;
    deleted_at?: string | null;
  }> = [],
): FabHotelsDiscrepancyResult {
  const empty: FabHotelsDiscrepancyResult = {
    hasDiscrepancy: false,
    isResolved: false,
    bookedRateInclGst: 0,
    agreedRateInclGst: 0,
    shortfallPerNight: 0,
    totalShortfallInclGst: 0,
    nights: 1,
    rooms: 1,
    occupancyLabel: "Double",
    roomType: "",
    rule: null,
  };

  if (!booking || booking.deleted_at) return empty;
  if (booking.status === "Cancelled" || booking.status === "No-Show") return empty;
  if (!isFabHotelsChannelBooking(booking)) return empty;

  const isResolved = activities.some(
    (a) => a.action === "fabhotels_price_adjustment_resolved" && !a.deleted_at,
  );

  const activeItems = items.filter(
    (it) => !["Cancelled", "Removed", "No-Show"].includes(String(it.item_status ?? "")),
  );
  const nights = calcStayNights(booking.check_in, booking.check_out);
  const roomsCount = Math.max(
    1,
    activeItems.length > 0
      ? activeItems.reduce((sum, it) => sum + Math.max(1, Number(it.rooms) || 1), 0)
      : 1,
  );
  const totalAdults = Math.max(
    1,
    Number(booking.adults) ||
      activeItems.reduce((sum, it) => sum + Math.max(0, Number(it.adults) || 0), 0) ||
      2,
  );
  const perRoomAdults = totalAdults / roomsCount;
  const occupancyLabel: "Single" | "Double" = perRoomAdults <= 1 ? "Single" : "Double";

  const roomType = extractPrimaryRoomType(booking, activeItems);
  const targetKey = normalizeRoomTypeKey(roomType);
  const checkIn = String(booking.check_in ?? "").slice(0, 10);

  const matchedRule =
    rules.find((r) => {
      if (r.active === false) return false;
      if (targetKey && normalizeRoomTypeKey(r.room_type) !== targetKey) return false;
      if (checkIn && r.start_date && r.end_date) {
        return checkIn >= r.start_date && checkIn <= r.end_date;
      }
      return true;
    }) ?? null;

  if (!matchedRule) {
    return { ...empty, isResolved, nights, rooms: roomsCount, occupancyLabel, roomType };
  }

  const agreedRateInclGst = Math.round(
    Number(
      occupancyLabel === "Single"
        ? matchedRule.single_rate_incl_gst
        : matchedRule.double_rate_incl_gst,
    ) || 0,
  );
  if (agreedRateInclGst <= 0) {
    return { ...empty, isResolved, nights, rooms: roomsCount, occupancyLabel, roomType, rule: matchedRule };
  }

  const bookedRateInclGst = Math.round(Number(booking.amount || 0) / (nights * roomsCount));
  if (bookedRateInclGst >= agreedRateInclGst) {
    return {
      hasDiscrepancy: false,
      isResolved,
      bookedRateInclGst,
      agreedRateInclGst,
      shortfallPerNight: 0,
      totalShortfallInclGst: 0,
      nights,
      rooms: roomsCount,
      occupancyLabel,
      roomType,
      rule: matchedRule,
    };
  }

  const shortfallPerNight = Math.round(agreedRateInclGst - bookedRateInclGst);
  const totalShortfallInclGst = Math.round(shortfallPerNight * nights * roomsCount);

  return {
    hasDiscrepancy: !isResolved && totalShortfallInclGst > 0,
    isResolved,
    bookedRateInclGst,
    agreedRateInclGst,
    shortfallPerNight,
    totalShortfallInclGst,
    nights,
    rooms: roomsCount,
    occupancyLabel,
    roomType,
    rule: matchedRule,
  };
}

export function buildFabHotelsPriceAdjustmentEmail(input: {
  externalRef: string;
  guestName: string;
  checkIn: string;
  checkOut: string;
  nights: number;
  roomType: string;
  occupancyLabel: "Single" | "Double";
  bookedRateInclGst: number;
  agreedRateInclGst: number;
  totalShortfallInclGst: number;
  hotelName?: string;
}) {
  const ref = sanitizeHeaderValue(input.externalRef);
  const guest = sanitizeHeaderValue(input.guestName || "Guest");
  const subject = sanitizeHeaderValue(`Adjust price per Contract - ${ref} (${guest})`);
  const hotel = (input.hotelName || "Hotel Excella").trim();
  const fmt = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;

  const text = [
    "Dear team",
    "",
    "Kindly adjust price for below booking as per our contract:",
    "",
    `Booking id - ${ref}`,
    `Guest name - ${guest}`,
    `Stay Dates - ${input.checkIn} to ${input.checkOut} (${input.nights} Night(s))`,
    `Room Type - ${input.roomType || "Room"} (${input.occupancyLabel} Occupancy)`,
    "",
    `Booked Rate (Incl. GST) - ${fmt(input.bookedRateInclGst)}/night`,
    `Agreed / Requested Tariff (Incl. GST) - ${fmt(input.agreedRateInclGst)}/night`,
    `Total Price Difference Due (Incl. GST) - ${fmt(input.totalShortfallInclGst)}`,
    "",
    "Kindly update the tariff on your portal and confirm the price adjustment.",
    "",
    "Regards",
    "Shobhan",
    hotel,
    "Visakhapatnam",
  ].join("\n");

  return {
    from: FABHOTELS_MANUAL_CHECKIN_FROM,
    fromEmail: FABHOTELS_MANUAL_CHECKIN_FROM_EMAIL,
    to: FABHOTELS_MANUAL_CHECKIN_TO,
    cc: [...FABHOTELS_PRICE_ADJUSTMENT_CC],
    subject,
    text,
  };
}

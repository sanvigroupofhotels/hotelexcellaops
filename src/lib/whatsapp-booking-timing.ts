import { describeEarlySlot, describeLateSlot, to12h } from "@/lib/expected-times";
import type { EarlyCheckInSlot, LateCheckOutSlot } from "@/lib/mock-data";
import { expandLineToRooms } from "@/lib/guest-allocation";
import { lineSubtotal, type LineItem } from "@/components/line-items-editor";

export function bookingTimingFields(early?: EarlyCheckInSlot | null, late?: LateCheckOutSlot | null) {
  return {
    early_check_in: !!early, early_check_in_slot: early ?? null,
    late_check_out: !!late, late_check_out_slot: late ?? null,
  };
}

export function shouldShowExactTimePicker(
  kind: "early" | "late",
  slot: EarlyCheckInSlot | LateCheckOutSlot | null | undefined,
): boolean {
  return kind === "early" ? slot === "before-6" : slot === "after-4pm";
}

export function bookingTimingLabels(
  early?: EarlyCheckInSlot | null,
  late?: LateCheckOutSlot | null,
  exactArrival?: string | null,
  exactDeparture?: string | null,
) {
  let checkIn = early ? describeEarlySlot(early).label.replace(/\s*\(.*\)/, "") : "Standard (1:00 PM onwards)";
  if (early === "before-6" && exactArrival?.trim()) {
    const formatted = to12h(exactArrival);
    if (formatted) checkIn = `Before 6:00 AM (${formatted})`;
  }

  let checkOut = late ? describeLateSlot(late).label.replace(/\s*\(.*\)/, "") : "Standard (by 11:00 AM)";
  if (late === "after-4pm" && exactDeparture?.trim()) {
    const formatted = to12h(exactDeparture);
    if (formatted) checkOut = `After 4:00 PM (${formatted})`;
  }

  return { checkIn, checkOut };
}

/** Slot selections are pricing windows, not fabricated exact arrival timestamps. */
export function buildEngineRoomLines(input: {
  room_type: string; rooms: number; guests: number; check_in: string; check_out: string;
  rate: number; early?: EarlyCheckInSlot | null; late?: LateCheckOutSlot | null;
}) {
  const line: LineItem = {
    room_type: input.room_type, rooms: input.rooms, adults: input.guests, children: 0,
    check_in: input.check_in, check_out: input.check_out, rate: input.rate,
    breakfast_included: false, extra_bed: 0, pet_size: "none", extra_adults: 0, drivers: 0,
    ...bookingTimingFields(input.early, input.late),
  };
  return expandLineToRooms(line).map((item, position) => ({ ...item, position, subtotal: lineSubtotal(item) }));
}
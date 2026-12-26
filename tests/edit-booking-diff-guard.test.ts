import { describe, it, expect, vi } from "vitest";

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {},
}));

import {
  buildBookingUpdateDiff,
  haveBookingItemsChanged,
  type BookingItemInput,
  type BookingItemRow,
} from "@/lib/booking-items-api";

function makeRow(overrides: Partial<BookingItemRow> = {}): BookingItemRow {
  return {
    id: "item-1",
    booking_id: "b-1",
    position: 0,
    room_type: "Mapple Room",
    rooms: 1,
    adults: 2,
    children: 0,
    check_in: "2026-12-26",
    check_out: "2026-12-27",
    nights: 1,
    breakfast_included: false,
    extra_bed: 0,
    rate: 3000,
    subtotal: 3000,
    notes: null,
    early_check_in: false,
    early_check_in_slot: null,
    late_check_out: false,
    late_check_out_slot: null,
    early_check_in_override: null,
    late_check_out_override: null,
    pet_size: "none",
    extra_adults: 0,
    drivers: 0,
    item_status: "Confirmed",
    created_at: "2026-12-26T00:00:00Z",
    updated_at: "2026-12-26T00:00:00Z",
    ...overrides,
  };
}

function makeLine(overrides: Partial<BookingItemInput> = {}): BookingItemInput {
  return {
    room_type: "Mapple Room",
    rooms: 1,
    adults: 2,
    children: 0,
    check_in: "2026-12-26",
    check_out: "2026-12-27",
    breakfast_included: false,
    extra_bed: 0,
    rate: 3000,
    early_check_in: false,
    early_check_in_slot: null,
    late_check_out: false,
    late_check_out_slot: null,
    early_check_in_override: null,
    late_check_out_override: null,
    pet_size: "none",
    extra_adults: 0,
    drivers: 0,
    notes: null,
    ...overrides,
  };
}

describe("Edit Booking item-diff guard (haveBookingItemsChanged)", () => {
  it("returns false when line items match active existing items (e.g. only expected_arrival_at changed)", () => {
    const existing = [
      makeRow(),
      makeRow({ id: "item-removed", item_status: "Removed", position: 1 }),
    ];
    expect(haveBookingItemsChanged(existing, [makeLine()])).toBe(false);
  });

  it("returns true when any item field or room count changes", () => {
    const existing = [makeRow()];
    expect(haveBookingItemsChanged(existing, [makeLine({ rate: 3200 })])).toBe(true);
    expect(haveBookingItemsChanged(existing, [makeLine({ early_check_in: true, early_check_in_slot: "10-13" })])).toBe(true);
    expect(haveBookingItemsChanged(existing, [makeLine({ rooms: 2 })])).toBe(true);
    expect(haveBookingItemsChanged(existing, [makeLine({ notes: "Corner room" })])).toBe(true);
  });
});

describe("Edit Booking audit diff (buildBookingUpdateDiff)", () => {
  it("logs expected_arrival_at, expected_departure_at, and room_details changes while ignoring equivalent ISO formats", () => {
    const existing = {
      check_in: "2026-12-26",
      check_out: "2026-12-27",
      guest_name: "Manisha Ramagalla",
      phone: "9999999999",
      email: "m@example.com",
      lead_source: "Direct",
      guests: 2,
      amount: 3360,
      room_details: "Mapple Room × 1",
      expected_arrival_at: null,
      expected_departure_at: "2026-12-27T05:30:00+00:00",
    };
    const changes = buildBookingUpdateDiff(existing, {
      check_in: "2026-12-26",
      check_out: "2026-12-27",
      guest_name: "Manisha Ramagalla",
      phone: "9999999999",
      email: "m@example.com",
      lead_source: "Direct",
      guests: 2,
      amount: 3360,
      room_details: "Mapple Room × 1",
      expected_arrival_at: "2026-12-26T09:00:00.000Z",
      expected_departure_at: "2026-12-27T05:30:00.000Z",
    });
    expect(changes).toEqual({
      expected_arrival_at: { from: null, to: "2026-12-26T09:00:00.000Z" },
    });

    const changes2 = buildBookingUpdateDiff(existing, {
      ...existing,
      expected_arrival_at: null,
      expected_departure_at: "2026-12-27T07:30:00.000Z",
      room_details: "Oak Room × 1",
    });
    expect(changes2).toEqual({
      room_details: { from: "Mapple Room × 1", to: "Oak Room × 1" },
      expected_departure_at: {
        from: "2026-12-27T05:30:00+00:00",
        to: "2026-12-27T07:30:00.000Z",
      },
    });
  });
});

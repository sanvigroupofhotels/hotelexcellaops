import { beforeEach, describe, expect, it, vi } from "vitest";

const isoDay = (offset: number) => {
  const base = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const d = new Date(`${base}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
};
const DAY_1 = isoDay(1);
const DAY_2 = isoDay(2);
const DAY_3 = isoDay(3);

const mocks = vi.hoisted(() => {
  const bookingRow = {
    id: "booking-1",
    status: "Confirmed",
    room_id: null,
    check_in: "",
    check_out: "",
    booking_reference: "HEXB-TEST01",
    total_override: null,
    property_id: "hotel-excella",
  };
  let dbItems: Array<Record<string, any>> = [];
  const availabilityMock = vi.fn();

  const makeBuilder = (table: string) => {
    const chain: any = {
      select: () => chain,
      update: () => chain,
      eq: () => chain,
      order: () => chain,
      limit: () => chain,
      maybeSingle: async () => {
        if (table === "bookings") return { data: bookingRow, error: null };
        return { data: null, error: null };
      },
      then: (resolve: (val: any) => void) => {
        if (table === "user_roles") return resolve({ data: [{ role: "Owner" }], error: null });
        if (table === "booking_items") return resolve({ data: dbItems, error: null });
        if (table === "booking_room_assignments") return resolve({ data: [], error: null });
        return resolve({ data: [], error: null });
      },
    };
    return chain;
  };

  return {
    bookingRow,
    setDbItems: (rows: Array<Record<string, any>>) => {
      dbItems = rows;
    },
    availabilityMock,
    supabase: {
      auth: {
        getUser: async () => ({ data: { user: { id: "user-1" } } }),
      },
      from: (table: string) => makeBuilder(table),
      rpc: async () => ({ data: null, error: null }),
    },
  };
});

vi.mock("@/integrations/supabase/client", () => ({
  supabase: mocks.supabase,
}));

vi.mock("@/lib/room-inventory", () => ({
  getRoomTypeAvailability: mocks.availabilityMock,
}));

vi.mock("@/lib/booking-room-assignments-api", () => ({
  splitAssignment: vi.fn(),
}));

vi.mock("@/lib/booking-pricing-sync", () => ({
  recomputeBookingAmount: vi.fn(),
}));

import { computePerNightRoomDemand, updateBookingStay } from "@/lib/booking-stay";

describe("Per-Night Inventory Demand & updateBookingStay Guard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.bookingRow.check_in = DAY_1;
    mocks.bookingRow.check_out = DAY_2;
    mocks.setDbItems([]);
  });

  it("calculates peak simultaneous demand per night instead of summing across nights", () => {
    const { demandByNight, peakDemand } = computePerNightRoomDemand(
      [
        { room_type: "Oak Room", rooms: 8, check_in: DAY_1, check_out: DAY_2, item_status: "Confirmed" },
        { room_type: "Oak Room", rooms: 6, check_in: DAY_2, check_out: DAY_3, item_status: "Confirmed" },
        { room_type: "Mapple Room", rooms: 4, check_in: DAY_2, check_out: DAY_3, item_status: "Confirmed" },
      ],
      DAY_1,
      DAY_3,
    );

    expect(demandByNight["Oak Room"]).toEqual({
      [DAY_1]: 8,
      [DAY_2]: 6,
    });
    expect(demandByNight["Mapple Room"]).toEqual({
      [DAY_2]: 4,
    });
    expect(peakDemand).toEqual({
      "Oak Room": 8,
      "Mapple Room": 4,
    });
  });

  it("excludes Removed, Cancelled, and Checked-Out items from room demand", () => {
    const { peakDemand } = computePerNightRoomDemand(
      [
        { room_type: "Oak Room", rooms: 5, check_in: DAY_1, check_out: DAY_3, item_status: "Confirmed" },
        { room_type: "Oak Room", rooms: 7, check_in: DAY_1, check_out: DAY_3, item_status: "Removed" },
        { room_type: "Oak Room", rooms: 4, check_in: DAY_1, check_out: DAY_3, item_status: "Cancelled" },
        { room_type: "Mapple Room", rooms: 2, check_in: DAY_1, check_out: DAY_3, item_status: "Checked-Out" },
      ],
      DAY_1,
      DAY_3,
    );

    expect(peakDemand).toEqual({ "Oak Room": 5 });
  });

  it("allows Rama's split-date booking (8 Oak N1 + 6 Oak N2 + 4 Mapple N2) when 12 Oak & 4 Mapple are available", async () => {
    mocks.availabilityMock.mockResolvedValue({
      byType: {
        "Oak Room": { room_type: "Oak", total: 20, booked: 8, blocked: 0, available: 12 },
        "Mapple Room": { room_type: "Mapple", total: 4, booked: 0, blocked: 0, available: 4 },
      },
    });

    const res = await updateBookingStay({
      booking_id: "booking-1",
      new_check_in: DAY_1,
      new_check_out: DAY_3,
      source: "manual",
      page: "Edit Booking",
      items: [
        { room_type: "Oak Room", rooms: 8, check_in: DAY_1, check_out: DAY_2, item_status: "Confirmed" },
        { room_type: "Oak Room", rooms: 6, check_in: DAY_2, check_out: DAY_3, item_status: "Confirmed" },
        { room_type: "Mapple Room", rooms: 4, check_in: DAY_2, check_out: DAY_3, item_status: "Confirmed" },
      ],
    });

    expect(res.check_in).toBe(DAY_1);
    expect(res.check_out).toBe(DAY_3);
    expect(mocks.availabilityMock).toHaveBeenCalledTimes(1);
  });

  it("passes per-night fallback check when Night 1 Mapple is full (0 free) but booking only needs Mapple on Night 2 (4 free)", async () => {
    mocks.availabilityMock.mockImplementation(async ({ check_in }: { check_in: string; check_out: string }) => {
      if (check_in === DAY_2) {
        return {
          byType: {
            "Oak Room": { room_type: "Oak", total: 20, booked: 6, blocked: 0, available: 14 },
            "Mapple Room": { room_type: "Mapple", total: 4, booked: 0, blocked: 0, available: 4 },
          },
        };
      }
      // Window starting DAY_1 sees Mapple full on DAY_1
      return {
        byType: {
          "Oak Room": { room_type: "Oak", total: 20, booked: 8, blocked: 0, available: 12 },
          "Mapple Room": { room_type: "Mapple", total: 4, booked: 4, blocked: 0, available: 0 },
        },
      };
    });

    const res = await updateBookingStay({
      booking_id: "booking-1",
      new_check_in: DAY_1,
      new_check_out: DAY_3,
      items: [
        { room_type: "Oak Room", rooms: 8, check_in: DAY_1, check_out: DAY_2, item_status: "Confirmed" },
        { room_type: "Mapple Room", rooms: 4, check_in: DAY_2, check_out: DAY_3, item_status: "Confirmed" },
      ],
    });

    expect(res.check_out).toBe(DAY_3);
  });

  it("throws a clear shortage error when single-night simultaneous demand exceeds available rooms", async () => {
    mocks.availabilityMock.mockResolvedValue({
      byType: {
        "Oak Room": { room_type: "Oak", total: 20, booked: 8, blocked: 0, available: 12 },
      },
    });

    await expect(
      updateBookingStay({
        booking_id: "booking-1",
        new_check_in: DAY_1,
        new_check_out: DAY_3,
        items: [
          { room_type: "Oak Room", rooms: 15, check_in: DAY_1, check_out: DAY_2, item_status: "Confirmed" },
          { room_type: "Oak Room", rooms: 4, check_in: DAY_2, check_out: DAY_3, item_status: "Confirmed" },
        ],
      }),
    ).rejects.toThrow("Oak Room: need 15, 12 available");
  });

  it("uses caller-supplied items over stale DB rows and ignores Removed/Cancelled DB rows when items omitted", async () => {
    mocks.setDbItems([
      { room_type: "Oak Room", rooms: 14, check_in: DAY_1, check_out: DAY_2, item_status: "Removed" },
      { room_type: "Oak Room", rooms: 8, check_in: DAY_1, check_out: DAY_2, item_status: "Confirmed" },
    ]);
    mocks.availabilityMock.mockResolvedValue({
      byType: {
        "Oak Room": { room_type: "Oak", total: 20, booked: 8, blocked: 0, available: 12 },
      },
    });

    await expect(
      updateBookingStay({
        booking_id: "booking-1",
        new_check_in: DAY_1,
        new_check_out: DAY_3,
      }),
    ).resolves.toMatchObject({ check_out: DAY_3 });
  });
});

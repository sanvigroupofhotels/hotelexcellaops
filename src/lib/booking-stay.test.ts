import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const bookingRow = {
    id: "booking-1",
    status: "Confirmed",
    room_id: null,
    check_in: "2026-12-13",
    check_out: "2026-12-14",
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
    mocks.bookingRow.check_in = "2026-12-13";
    mocks.bookingRow.check_out = "2026-12-14";
    mocks.setDbItems([]);
  });

  it("calculates peak simultaneous demand per night instead of summing across nights", () => {
    const { demandByNight, peakDemand } = computePerNightRoomDemand(
      [
        { room_type: "Oak Room", rooms: 8, check_in: "2026-12-13", check_out: "2026-12-14", item_status: "Confirmed" },
        { room_type: "Oak Room", rooms: 6, check_in: "2026-12-14", check_out: "2026-12-15", item_status: "Confirmed" },
        { room_type: "Mapple Room", rooms: 4, check_in: "2026-12-14", check_out: "2026-12-15", item_status: "Confirmed" },
      ],
      "2026-12-13",
      "2026-12-15",
    );

    expect(demandByNight["Oak Room"]).toEqual({
      "2026-12-13": 8,
      "2026-12-14": 6,
    });
    expect(demandByNight["Mapple Room"]).toEqual({
      "2026-12-14": 4,
    });
    expect(peakDemand).toEqual({
      "Oak Room": 8,
      "Mapple Room": 4,
    });
  });

  it("excludes Removed, Cancelled, and Checked-Out items from room demand", () => {
    const { peakDemand } = computePerNightRoomDemand(
      [
        { room_type: "Oak Room", rooms: 5, check_in: "2026-12-13", check_out: "2026-12-15", item_status: "Confirmed" },
        { room_type: "Oak Room", rooms: 7, check_in: "2026-12-13", check_out: "2026-12-15", item_status: "Removed" },
        { room_type: "Oak Room", rooms: 4, check_in: "2026-12-13", check_out: "2026-12-15", item_status: "Cancelled" },
        { room_type: "Mapple Room", rooms: 2, check_in: "2026-12-13", check_out: "2026-12-15", item_status: "Checked-Out" },
      ],
      "2026-12-13",
      "2026-12-15",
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
      new_check_in: "2026-12-13",
      new_check_out: "2026-12-15",
      source: "manual",
      page: "Edit Booking",
      items: [
        { room_type: "Oak Room", rooms: 8, check_in: "2026-12-13", check_out: "2026-12-14", item_status: "Confirmed" },
        { room_type: "Oak Room", rooms: 6, check_in: "2026-12-14", check_out: "2026-12-15", item_status: "Confirmed" },
        { room_type: "Mapple Room", rooms: 4, check_in: "2026-12-14", check_out: "2026-12-15", item_status: "Confirmed" },
      ],
    });

    expect(res.check_in).toBe("2026-12-13");
    expect(res.check_out).toBe("2026-12-15");
    expect(mocks.availabilityMock).toHaveBeenCalledTimes(1);
  });

  it("passes per-night fallback check when Night 1 Mapple is full (0 free) but booking only needs Mapple on Night 2 (4 free)", async () => {
    mocks.availabilityMock.mockImplementation(async ({ check_in }: { check_in: string; check_out: string }) => {
      if (check_in === "2026-12-14") {
        return {
          byType: {
            "Oak Room": { room_type: "Oak", total: 20, booked: 6, blocked: 0, available: 14 },
            "Mapple Room": { room_type: "Mapple", total: 4, booked: 0, blocked: 0, available: 4 },
          },
        };
      }
      // Window starting Dec 13 sees Mapple full on Dec 13
      return {
        byType: {
          "Oak Room": { room_type: "Oak", total: 20, booked: 8, blocked: 0, available: 12 },
          "Mapple Room": { room_type: "Mapple", total: 4, booked: 4, blocked: 0, available: 0 },
        },
      };
    });

    const res = await updateBookingStay({
      booking_id: "booking-1",
      new_check_in: "2026-12-13",
      new_check_out: "2026-12-15",
      items: [
        { room_type: "Oak Room", rooms: 8, check_in: "2026-12-13", check_out: "2026-12-14", item_status: "Confirmed" },
        { room_type: "Mapple Room", rooms: 4, check_in: "2026-12-14", check_out: "2026-12-15", item_status: "Confirmed" },
      ],
    });

    expect(res.check_out).toBe("2026-12-15");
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
        new_check_in: "2026-12-13",
        new_check_out: "2026-12-15",
        items: [
          { room_type: "Oak Room", rooms: 15, check_in: "2026-12-13", check_out: "2026-12-14", item_status: "Confirmed" },
          { room_type: "Oak Room", rooms: 4, check_in: "2026-12-14", check_out: "2026-12-15", item_status: "Confirmed" },
        ],
      }),
    ).rejects.toThrow("Oak Room: need 15, 12 available");
  });

  it("uses caller-supplied items over stale DB rows and ignores Removed/Cancelled DB rows when items omitted", async () => {
    mocks.setDbItems([
      { room_type: "Oak Room", rooms: 14, check_in: "2026-12-13", check_out: "2026-12-14", item_status: "Removed" },
      { room_type: "Oak Room", rooms: 8, check_in: "2026-12-13", check_out: "2026-12-14", item_status: "Confirmed" },
    ]);
    mocks.availabilityMock.mockResolvedValue({
      byType: {
        "Oak Room": { room_type: "Oak", total: 20, booked: 8, blocked: 0, available: 12 },
      },
    });

    await expect(
      updateBookingStay({
        booking_id: "booking-1",
        new_check_in: "2026-12-13",
        new_check_out: "2026-12-15",
      }),
    ).resolves.toMatchObject({ check_out: "2026-12-15" });
  });
});

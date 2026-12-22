import { beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";

const mocks = vi.hoisted(() => ({
  bookingRow: {
    id: "bk-1",
    guest_name: "Aarav Sharma",
    booking_reference: "HEXB-1001",
    lead_source: "FabHotels",
    source_channel: "ota:fabhotels",
    ota_provider: "FabHotels",
    status: "Confirmed",
    check_in: "2026-12-25",
    check_out: "2026-12-27",
    property_id: "hotel-excella",
  } as any,
  guestDocs: [] as any[],
  bookingItems: [
    {
      id: "item-1",
      booking_id: "bk-1",
      room_type: "Oak Room",
      assigned_room_id: "room-101",
      item_status: "Confirmed",
    },
  ] as any[],
  roomRow: { id: "room-101", room_number: "101" } as any,
  setBookingStatusUpdate: vi.fn(async () => ({ error: null })),
  checkInItemUpdate: vi.fn(async () => ({ error: null })),
  checkInBookingItemSpy: vi.fn(async () => {}),
  checkOutBookingItemSpy: vi.fn(async () => {}),
  setFabHotelsRatesSpy: vi.fn(async () => {}),
  upsertRoomRateSpy: vi.fn(async () => {}),
  bulkApplyOverridesSpy: vi.fn(async () => {}),
  restoreBookingSpy: vi.fn(async () => {}),
  blockRoomSpy: vi.fn(async () => {}),
  setRoomHkSpy: vi.fn(async () => {}),
  logActivitySpy: vi.fn(async () => {}),
  logBookingActivitySpy: vi.fn(async () => {}),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getUser: vi.fn(async () => ({ data: { user: { id: "user-1" } } })),
    },
    rpc: vi.fn(async () => ({ data: null, error: null })),
    from: vi.fn((table: string) => {
      const chain: any = {
        select: vi.fn(() => chain),
        eq: vi.fn(() => chain),
        ilike: vi.fn(() => chain),
        not: vi.fn(() => chain),
        in: vi.fn(() => chain),
        order: vi.fn(() => chain),
        limit: vi.fn(() => chain),
        maybeSingle: vi.fn(async () => {
          if (table === "bookings") return { data: mocks.bookingRow, error: null };
          if (table === "booking_items") return { data: mocks.bookingItems[0], error: null };
          if (table === "rooms") return { data: mocks.roomRow, error: null };
          return { data: null, error: null };
        }),
        update: vi.fn(() => ({
          eq: vi.fn(async () => {
            if (table === "bookings") return mocks.setBookingStatusUpdate();
            if (table === "booking_items") return mocks.checkInItemUpdate();
            return { error: null };
          }),
        })),
      };
      return chain;
    }),
  },
}));

vi.mock("@/lib/guest-documents-api", () => ({
  listGuestDocuments: vi.fn(async () => mocks.guestDocs),
  attachGuestDocumentSide: vi.fn(async () => {}),
}));

vi.mock("@/lib/bookings-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/bookings-api")>();
  return {
    ...actual,
    getBooking: vi.fn(async () => mocks.bookingRow),
    restoreBooking: mocks.restoreBookingSpy,
  };
});

vi.mock("@/lib/booking-items-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/booking-items-api")>();
  return {
    ...actual,
    listBookingItems: vi.fn(async () => mocks.bookingItems),
  };
});

vi.mock("@/lib/booking-item-operations-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/booking-item-operations-api")>();
  return {
    ...actual,
    checkInBookingItem: mocks.checkInBookingItemSpy,
    checkOutBookingItem: mocks.checkOutBookingItemSpy,
  };
});

vi.mock("@/lib/app-settings-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/app-settings-api")>();
  return {
    ...actual,
    getFabHotelsRates: vi.fn(async () => []),
    setFabHotelsRates: mocks.setFabHotelsRatesSpy,
  };
});

vi.mock("@/lib/rates-api", () => ({
  listRoomRates: vi.fn(async () => []),
  upsertRoomRate: mocks.upsertRoomRateSpy,
  bulkApplyOverrides: mocks.bulkApplyOverridesSpy,
}));

vi.mock("@/lib/blocks-api", () => ({
  blockRoom: mocks.blockRoomSpy,
}));

vi.mock("@/lib/hk-status", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/hk-status")>();
  return {
    ...actual,
    setRoomHousekeepingStatus: mocks.setRoomHkSpy,
  };
});

vi.mock("@/lib/activity-log", () => ({
  logActivity: mocks.logActivitySpy,
}));

vi.mock("@/lib/booking-activities-api", () => ({
  logBookingActivity: mocks.logBookingActivitySpy,
}));

vi.mock("@/lib/booking-pricing-sync", () => ({
  refreshAfterBookingMutation: vi.fn(async () => {}),
}));

vi.mock("@/lib/room-availability", () => ({
  listAvailableRoomsForStay: vi.fn(async () => []),
}));

import { setBookingStatus } from "@/lib/bookings-api";
import {
  isCopilotAdminOnlyOpKind,
  parseCopilotOpFromModel,
} from "@/lib/copilot.functions";
import {
  buildFabHotelsRateUpdatePreview,
  buildForceCheckInPreview,
  executeStayOp,
} from "@/lib/copilot-stay-ops";

describe("FabHotels mandatory Guest ID at check-in", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.bookingRow = {
      id: "bk-1",
      guest_name: "Aarav Sharma",
      booking_reference: "HEXB-1001",
      lead_source: "FabHotels",
      source_channel: "ota:fabhotels",
      ota_provider: "FabHotels",
      status: "Confirmed",
      check_in: "2026-12-25",
      check_out: "2026-12-27",
      property_id: "hotel-excella",
    };
    mocks.guestDocs = [];
  });

  it("blocks setBookingStatus Checked-In for FabHotels without guest ID even when allowOverride is true", async () => {
    await expect(
      setBookingStatus("bk-1", "Checked-In", { allowOverride: true }),
    ).rejects.toThrow(/FabHotels Policy/i);
    expect(mocks.setBookingStatusUpdate).not.toHaveBeenCalled();
  });

  it("allows setBookingStatus Checked-In with allowOverride for non-FabHotels Walk-In bookings", async () => {
    mocks.bookingRow.lead_source = "Walk-In";
    mocks.bookingRow.source_channel = "walk_in";
    mocks.bookingRow.ota_provider = null;

    await setBookingStatus("bk-1", "Checked-In", { allowOverride: true });
    expect(mocks.setBookingStatusUpdate).toHaveBeenCalledTimes(1);
  });

  it("blocks buildForceCheckInPreview for FabHotels bookings with missing Guest ID", async () => {
    await expect(
      buildForceCheckInPreview("bk-1", "Owner override"),
    ).rejects.toThrow(/FabHotels Policy/i);
  });

  it("blocks executeStayOp check_in with overrideDocs=true when isFabHotels is true", async () => {
    const qc = new QueryClient();
    await expect(
      executeStayOp(
        {
          kind: "check_in",
          bookingId: "bk-1",
          label: "Aarav · HEXB-1001",
          guest_name: "Aarav",
          items: [{ id: "item-1", room_type: "Oak Room", roomId: "room-101", roomNumber: "101", options: [] }],
          docsPending: true,
          isFabHotels: true,
        },
        { collectedBy: "Owner", overrideDocs: true },
        qc,
      ),
    ).rejects.toThrow(/FabHotels Policy/i);
    expect(mocks.checkInBookingItemSpy).not.toHaveBeenCalled();
  });
});

describe("Copilot Super Admin & Rate capabilities", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("classifies admin-only intents accurately", () => {
    expect(isCopilotAdminOnlyOpKind("fabhotels_rate_update")).toBe(true);
    expect(isCopilotAdminOnlyOpKind("base_rate_update")).toBe(true);
    expect(isCopilotAdminOnlyOpKind("date_rate_override")).toBe(true);
    expect(isCopilotAdminOnlyOpKind("restore_booking")).toBe(true);
    expect(isCopilotAdminOnlyOpKind("room_maintenance")).toBe(true);
    expect(isCopilotAdminOnlyOpKind("force_check_in")).toBe(true);
    expect(isCopilotAdminOnlyOpKind("override_checkout")).toBe(true);

    expect(isCopilotAdminOnlyOpKind("check_in")).toBe(false);
    expect(isCopilotAdminOnlyOpKind("payment")).toBe(false);
    expect(isCopilotAdminOnlyOpKind("food_order")).toBe(false);
  });

  it("parses all 7 Super Admin intents via parseCopilotOpFromModel", () => {
    expect(
      parseCopilotOpFromModel("fabhotels_rate_update", {
        start_date: "2026-12-22",
        end_date: "2027-01-05",
        room_type: "Deluxe",
        single_rate: 3000,
        double_rate: 3500,
        plus_taxes: true,
      }),
    ).toMatchObject({
      kind: "fabhotels_rate_update",
      start_date: "2026-12-22",
      end_date: "2027-01-05",
      single_rate: 3000,
      double_rate: 3500,
      plus_taxes: true,
    });

    expect(
      parseCopilotOpFromModel("base_rate_update", {
        room_type: "Oak Room",
        weekday_rate: 2500,
        weekend_rate: 3000,
      }),
    ).toMatchObject({
      kind: "base_rate_update",
      room_type: "Oak Room",
      weekday_rate: 2500,
      weekend_rate: 3000,
    });

    expect(
      parseCopilotOpFromModel("date_rate_override", {
        room_type: "Mapple Room",
        from_date: "2026-12-31",
        to_date: "2027-01-02",
        rate: 4500,
        note: "New Year surge",
      }),
    ).toMatchObject({
      kind: "date_rate_override",
      from_date: "2026-12-31",
      to_date: "2027-01-02",
      rate: 4500,
    });

    expect(
      parseCopilotOpFromModel("restore_booking", { target: "HEXB-1234" }),
    ).toEqual({ kind: "restore_booking", target: "HEXB-1234" });

    expect(
      parseCopilotOpFromModel("room_maintenance", {
        room_number: "204",
        start_date: "2026-12-24",
        end_date: "2026-12-26",
        reason: "AC repair",
      }),
    ).toMatchObject({
      kind: "room_maintenance",
      room_number: "204",
      reason: "AC repair",
    });

    expect(
      parseCopilotOpFromModel("force_check_in", { target: "201", reason: "ID pending" }),
    ).toEqual({ kind: "force_check_in", target: "201", reason: "ID pending" });

    expect(
      parseCopilotOpFromModel("override_checkout", { target: "Ravi", reason: "Corporate BTC" }),
    ).toEqual({ kind: "override_checkout", target: "Ravi", reason: "Corporate BTC" });
  });

  it("builds FabHotels tariff preview with GST and executes all Super Admin actions", async () => {
    const qc = new QueryClient();

    const fabPreview = await buildFabHotelsRateUpdatePreview(
      {
        start_date: "2026-12-22",
        end_date: "2027-01-05",
        room_type: "Oak Room",
        single_rate: 3000,
        double_rate: 3500,
        plus_taxes: true,
      },
      "hotel-excella",
    );
    expect(fabPreview.kind).toBe("fabhotels_rate_update");
    if (fabPreview.kind === "fabhotels_rate_update") {
      expect(fabPreview.single_rate_incl_gst).toBe(3150);
      expect(fabPreview.double_rate_incl_gst).toBe(3675);
      expect(fabPreview.waUrl).toContain("https://wa.me/?text=");
    }
    await executeStayOp(fabPreview, { collectedBy: "Owner" }, qc);
    expect(mocks.setFabHotelsRatesSpy).toHaveBeenCalledTimes(1);

    await executeStayOp(
      {
        kind: "base_rate_update",
        bookingId: null,
        propertyId: "hotel-excella",
        label: "Base Rates · Oak Room",
        guest_name: "Oak Room",
        room_type: "Oak Room",
        oldDefault: 2200,
        oldWeekday: 2200,
        oldWeekend: 2600,
        newDefault: 2500,
        newWeekday: 2500,
        newWeekend: 3000,
      },
      { collectedBy: "Owner" },
      qc,
    );
    expect(mocks.upsertRoomRateSpy).toHaveBeenCalledWith(
      {
        room_type: "Oak Room",
        default_rate: 2500,
        weekday_rate: 2500,
        weekend_rate: 3000,
      },
      "hotel-excella",
    );

    await executeStayOp(
      {
        kind: "date_rate_override",
        bookingId: null,
        propertyId: "hotel-excella",
        label: "Date Override · Mapple Room",
        guest_name: "2026-12-31 → 2027-01-02",
        room_type: "Mapple Room",
        from_date: "2026-12-31",
        to_date: "2027-01-02",
        nightsCount: 3,
        rate: 4500,
        note: "New Year surge",
      },
      { collectedBy: "Owner" },
      qc,
    );
    expect(mocks.bulkApplyOverridesSpy).toHaveBeenCalledWith({
      property_id: "hotel-excella",
      room_type: "Mapple Room",
      from: "2026-12-31",
      to: "2027-01-02",
      rate: 4500,
      note: "New Year surge",
    });

    await executeStayOp(
      {
        kind: "restore_booking",
        bookingId: "bk-del-1",
        label: "Mohan · HEXB-9999",
        guest_name: "Mohan",
        bookingReference: "HEXB-9999",
        checkIn: "2026-12-28",
        checkOut: "2026-12-30",
        deletedAt: "2026-12-21T10:00:00Z",
        deletionReason: "Mistake",
      },
      { collectedBy: "Owner" },
      qc,
    );
    expect(mocks.restoreBookingSpy).toHaveBeenCalledWith("bk-del-1");

    await executeStayOp(
      {
        kind: "room_maintenance",
        bookingId: null,
        propertyId: "hotel-excella",
        label: "Room 204 · Maintenance",
        guest_name: "2026-12-24 → 2026-12-26",
        roomId: "room-204",
        roomNumber: "204",
        start_date: "2026-12-24",
        end_date: "2026-12-26",
        reason: "AC repair",
      },
      { collectedBy: "Owner", reason: "AC repair" },
      qc,
    );
    expect(mocks.blockRoomSpy).toHaveBeenCalledWith({
      room_id: "room-204",
      start_date: "2026-12-24",
      end_date: "2026-12-26",
      reason: "AC repair",
    });

    await executeStayOp(
      {
        kind: "force_check_in",
        bookingId: "bk-walkin",
        label: "Ravi · HEXB-2002",
        guest_name: "Ravi",
        items: [{ id: "item-w1", room_type: "Oak Room", roomId: "room-102", roomNumber: "102", options: [] }],
        docsPending: true,
        isFabHotels: false,
        reason: "Corporate guest, ID arriving tonight",
      },
      { collectedBy: "Owner", reason: "Corporate guest, ID arriving tonight" },
      qc,
    );
    expect(mocks.checkInBookingItemSpy).toHaveBeenCalledWith("item-w1", { allowOverride: true });

    await executeStayOp(
      {
        kind: "override_checkout",
        bookingId: "bk-co1",
        label: "Ravi · HEXB-2002",
        guest_name: "Ravi",
        itemIds: ["item-w1"],
        rooms: ["102"],
        balance: 1500,
        reason: "Corporate bill to company",
        hardBlocker: null,
      },
      { collectedBy: "Owner", reason: "Corporate bill to company" },
      qc,
    );
    expect(mocks.checkOutBookingItemSpy).toHaveBeenCalledWith("item-w1", {
      allowOverride: true,
      overrideReason: "Corporate bill to company",
    });
  });
});

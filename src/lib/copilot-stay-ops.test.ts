import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => {
  let booking: any = {
    id: "bk-1",
    booking_reference: "TSIB-1001",
    guest_name: "Ravi Kumar",
    phone: "9876543210",
    property_id: "hotel-the-sunrise-inn",
    status: "Checked-In",
    check_in: "2026-12-07",
    check_out: "2026-12-09",
    amount: 5000,
    discount: 0,
    tax_rate: 0.05,
    taxes_included: true,
    advance_paid: 2000,
    security_deposit_amount: 5000,
    security_deposit_status: "held",
    portal_token: "tok-tsib-1",
  };

  let items: any[] = [
    {
      id: "item-1",
      booking_id: "bk-1",
      room_type: "Deluxe Double",
      rooms: 1,
      adults: 2,
      children: 0,
      check_in: "2026-12-07",
      check_out: "2026-12-09",
      rate: 2500,
      item_status: "Checked-In",
      assigned_room_id: "room-201",
      breakfast_included: false,
      extra_bed: 0,
      extra_adults: 0,
      drivers: 0,
      pet_size: "none",
    },
  ];

  const propRooms: any[] = [
    { id: "room-201", room_number: "201", room_type: "Deluxe Double", housekeeping_status: "ready", active: true, property_id: "hotel-the-sunrise-inn" },
    { id: "room-204", room_number: "204", room_type: "Deluxe Double", housekeeping_status: "ready", active: true, property_id: "hotel-the-sunrise-inn" },
    { id: "room-202", room_number: "202", room_type: "Deluxe Single", housekeeping_status: "dirty", active: true, property_id: "hotel-the-sunrise-inn" },
  ];

  const fns = {
    moveBookingItemRoom: vi.fn(),
    addAssignment: vi.fn(),
    updateBookingStay: vi.fn(),
    createBookingCharge: vi.fn(),
    updateBooking: vi.fn(),
    setBookingStatus: vi.fn(),
    refundSecurityDeposit: vi.fn(),
    claimSecurityDepositIncidentals: vi.fn(),
    setRoomHousekeepingStatus: vi.fn(),
    assertBookingCancellationAllowed: vi.fn(),
    logBookingActivity: vi.fn().mockResolvedValue(undefined),
    refreshAfterBookingMutation: vi.fn(),
    createPaymentLink: vi.fn().mockResolvedValue({ short_url: "https://rzp.io/i/test" }),
    getRoomTypeAvailability: vi.fn().mockResolvedValue({
      byType: { "Deluxe Double": { room_type: "Deluxe Double", available: 5, total: 9, booked: 4, blocked: 0 } },
    }),
    listAvailableRoomsForStay: vi.fn().mockResolvedValue([
      { id: "room-204", room_number: "204", room_type: "Deluxe Double" },
    ]),
  };

  const makeFrom = (table: string) => {
    const filters: Record<string, any> = {};
    const chain: any = {
      select: () => chain,
      update: () => chain,
      eq: (col: string, val: any) => { filters[col] = val; return chain; },
      in: () => chain,
      maybeSingle: async () => {
        if (table === "rooms") {
          const match = propRooms.find((r) =>
            (!filters.room_number || r.room_number === filters.room_number) &&
            (!filters.property_id || r.property_id === filters.property_id),
          );
          return { data: match ?? null, error: null };
        }
        return { data: booking, error: null };
      },
      then: (resolve: (v: any) => void) => {
        if (table === "rooms") {
          const filtered = propRooms.filter((r) => !filters.property_id || r.property_id === filters.property_id);
          return resolve({ data: filtered, error: null });
        }
        return resolve({ data: [], error: null });
      },
    };
    return chain;
  };

  return {
    getBooking: () => booking,
    setBooking: (patch: any) => { booking = { ...booking, ...patch }; },
    getItems: () => items,
    fns,
    makeFrom,
  };
});

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (t: string) => state.makeFrom(t),
  },
}));

vi.mock("@/lib/bookings-api", () => ({
  getBooking: async () => state.getBooking(),
  updateBooking: state.fns.updateBooking,
  setBookingStatus: state.fns.setBookingStatus,
  refundSecurityDeposit: state.fns.refundSecurityDeposit,
  claimSecurityDepositIncidentals: state.fns.claimSecurityDepositIncidentals,
}));

vi.mock("@/lib/booking-items-api", () => ({
  listBookingItems: async () => state.getItems(),
  rowToLineItem: (r: any) => ({ ...r }),
}));

vi.mock("@/lib/room-availability", () => ({
  listAvailableRoomsForStay: state.fns.listAvailableRoomsForStay,
}));

vi.mock("@/lib/booking-room-assignments-api", () => ({
  addAssignment: state.fns.addAssignment,
}));

vi.mock("@/lib/booking-item-operations-api", () => ({
  checkInBookingItem: vi.fn(),
  checkOutBookingItem: vi.fn(),
  moveBookingItemRoom: state.fns.moveBookingItemRoom,
}));

vi.mock("@/lib/booking-charges-api", () => ({
  createBookingCharge: state.fns.createBookingCharge,
}));

vi.mock("@/lib/booking-stay", async () => {
  const actual = await vi.importActual<any>("@/lib/booking-stay");
  return {
    ...actual,
    updateBookingStay: state.fns.updateBookingStay,
  };
});

vi.mock("@/lib/room-inventory", () => ({
  getRoomTypeAvailability: state.fns.getRoomTypeAvailability,
}));

vi.mock("@/lib/hk-status", async () => {
  const actual = await vi.importActual<any>("@/lib/hk-status");
  return {
    ...actual,
    setRoomHousekeepingStatus: state.fns.setRoomHousekeepingStatus,
  };
});

vi.mock("@/lib/booking-cancellation-access", () => ({
  assertBookingCancellationAllowed: state.fns.assertBookingCancellationAllowed,
}));

vi.mock("@/lib/booking-activities-api", () => ({
  logBookingActivity: state.fns.logBookingActivity,
}));

vi.mock("@/lib/booking-pricing-sync", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/booking-pricing-sync")>();
  return {
    ...actual,
    refreshAfterBookingMutation: state.fns.refreshAfterBookingMutation,
  };
});

vi.mock("@/lib/payment-links.functions", () => ({
  createPaymentLink: state.fns.createPaymentLink,
}));

import {
  buildCancelPreview,
  buildDepositOpPreview,
  buildDiscountPreview,
  buildExtendStayPreview,
  buildFolioChargePreview,
  buildHousekeepingPreview,
  buildRoomShiftPreview,
  buildWhatsAppSharePreview,
  executeStayOp,
} from "@/lib/copilot-stay-ops";

const dummyQc = { invalidateQueries: vi.fn() } as any;

describe("Copilot multi-property front-office ops (previews & canonical execution)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.setBooking({
      status: "Checked-In",
      amount: 5000,
      discount: 0,
      security_deposit_amount: 5000,
      security_deposit_status: "held",
      property_id: "hotel-the-sunrise-inn",
    });
    state.fns.assertBookingCancellationAllowed.mockResolvedValue(undefined);
  });

  it("1. Room Shift preview & moveBookingItemRoom execution", async () => {
    const pv = await buildRoomShiftPreview("bk-1", {
      targetRoom: "204",
      propertyId: "hotel-the-sunrise-inn",
    });
    expect(pv.kind).toBe("room_shift");
    if (pv.kind !== "room_shift") throw new Error("unexpected kind");
    expect(pv.fromRoomNumber).toBe("201");
    expect(pv.toRoomNumber).toBe("204");
    expect(pv.toRoomClean).toBe(true);

    await executeStayOp(pv, { collectedBy: "Front Desk" }, dummyQc);
    expect(state.fns.moveBookingItemRoom).toHaveBeenCalledWith({
      itemId: "item-1",
      newRoomId: "room-204",
    });
  });

  it("2. Extend Stay preview & updateBookingStay execution", async () => {
    const pv = await buildExtendStayPreview("bk-1", { additionalNights: 2 });
    expect(pv.kind).toBe("extend_stay");
    if (pv.kind !== "extend_stay") throw new Error("unexpected kind");
    expect(pv.oldCheckOut).toBe("2026-12-09");
    expect(pv.newCheckOut).toBe("2026-12-11");
    expect(pv.extraNights).toBe(2);
    expect(pv.newTotal).toBe(10000);

    await executeStayOp(pv, { collectedBy: "Front Desk" }, dummyQc);
    expect(state.fns.updateBookingStay).toHaveBeenCalledWith({
      booking_id: "bk-1",
      new_check_out: "2026-12-11",
      source: "manual",
      page: "copilot",
    });
  });

  it("3. Folio Charge preview & createBookingCharge execution", async () => {
    const pv = await buildFolioChargePreview("bk-1", {
      amount: 450,
      description: "Chicken Biryani Room Service",
      category: "Food",
    });
    expect(pv.kind).toBe("folio_charge");
    await executeStayOp(pv, { collectedBy: "Reception" }, dummyQc);
    expect(state.fns.createBookingCharge).toHaveBeenCalledWith({
      booking_id: "bk-1",
      category: "Food",
      other_description: "Chicken Biryani Room Service",
      quantity: 1,
      unit_price: 450,
      added_by: "Reception",
      notes: "Added via HEOS Copilot",
    });
  });

  it("4. Apply Percentage Discount preview & updateBooking execution", async () => {
    const pv = await buildDiscountPreview("bk-1", { discountPercent: 10 });
    expect(pv.kind).toBe("apply_discount");
    if (pv.kind !== "apply_discount") throw new Error("unexpected kind");
    expect(pv.newDiscount).toBe(500);
    expect(pv.newTotal).toBe(4500);

    await executeStayOp(pv, { collectedBy: "Owner" }, dummyQc);
    expect(state.fns.updateBooking).toHaveBeenCalledWith(
      "bk-1",
      expect.objectContaining({ discount: 500, amount: 4500, total_override: null }),
    );
  });

  it("5. Security Deposit refund & incidental claim operations", async () => {
    const refundPv = await buildDepositOpPreview("bk-1", { action: "refund", mode: "UPI" });
    expect(refundPv.kind).toBe("security_deposit_op");
    await executeStayOp(refundPv, { collectedBy: "Front Desk" }, dummyQc);
    expect(state.fns.refundSecurityDeposit).toHaveBeenCalledWith({
      bookingId: "bk-1",
      refundMode: "UPI",
      notes: "Security deposit refunded",
    });

    const claimPv = await buildDepositOpPreview("bk-1", {
      action: "claim",
      amount: 1500,
      reason: "Broken lamp",
    });
    await executeStayOp(claimPv, { collectedBy: "Front Desk", mode: "Cash" }, dummyQc);
    expect(state.fns.claimSecurityDepositIncidentals).toHaveBeenCalledWith({
      bookingId: "bk-1",
      claimAmount: 1500,
      description: "Broken lamp",
      refundRemainder: true,
      refundMode: "Cash",
      notes: "Processed via HEOS Copilot · Broken lamp",
    });
  });

  it("6. Housekeeping room status preview scoped by property & execution", async () => {
    const pv = await buildHousekeepingPreview("202", "Clean", "hotel-the-sunrise-inn");
    expect(pv.kind).toBe("housekeeping_status");
    if (pv.kind !== "housekeeping_status") throw new Error("unexpected kind");
    expect(pv.oldStatusLabel).toBe("Dirty");
    expect(pv.nextStatus).toBe("ready");

    await executeStayOp(pv, { collectedBy: "HK Lead" }, dummyQc);
    expect(state.fns.setRoomHousekeepingStatus).toHaveBeenCalledWith({
      roomId: "room-202",
      next: "ready",
      reason: "Updated via HEOS Copilot",
      actorName: "HK Lead",
    });
  });

  it("7. Cancel Booking enforces Owner/Admin role check before preview & execution", async () => {
    state.fns.assertBookingCancellationAllowed.mockRejectedValueOnce(new Error("Only an owner or admin can cancel"));
    await expect(buildCancelPreview("bk-1", { reason: "Guest plan changed" })).rejects.toThrow("Only an owner or admin");

    state.fns.assertBookingCancellationAllowed.mockResolvedValue(undefined);
    const pv = await buildCancelPreview("bk-1", { isNoShow: true, reason: "Did not arrive" });
    await executeStayOp(pv, { collectedBy: "Owner", reason: "No arrival" }, dummyQc);
    expect(state.fns.setBookingStatus).toHaveBeenCalledWith("bk-1", "No-Show");
  });

  it("8. WhatsApp Share preview builds Sunrise Inn portal & invoice link", async () => {
    const pv = await buildWhatsAppSharePreview("bk-1", { shareType: "invoice" });
    expect(pv.kind).toBe("whatsapp_share");
    if (pv.kind !== "whatsapp_share") throw new Error("unexpected kind");
    expect(pv.waUrl).toContain("https://wa.me/919876543210");
    expect(pv.messagePreview).toContain("Hotel The Sunrise Inn");
    expect(pv.messagePreview).toContain("TSIB-1001");
  });
});

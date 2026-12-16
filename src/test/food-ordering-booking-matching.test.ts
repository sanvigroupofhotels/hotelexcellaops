import { beforeEach, describe, expect, it, vi } from "vitest";
import { resolveFoodOrderBookingMatchServer } from "@/lib/food-ordering-server";
import { resolveNotificationRoute } from "@/lib/notification-routing";

const deleteChargeMock = vi.fn().mockResolvedValue(undefined);
const createChargeMock = vi.fn().mockResolvedValue({ id: "chg-new-1" });

vi.mock("@/lib/booking-charges-api", () => ({
  createBookingCharge: (...args: any[]) => createChargeMock(...args),
  deleteBookingCharge: (...args: any[]) => deleteChargeMock(...args),
}));

vi.mock("@/lib/booking-activities-api", () => ({
  logBookingActivity: vi.fn().mockResolvedValue(undefined),
}));

const dbUpdates: Array<{ table: string; payload: any }> = [];
let mockFoodOrderRow: any = null;

vi.mock("@/integrations/supabase/client", () => {
  const makeChain = (table: string) => {
    const chain: any = {
      select: () => chain,
      eq: () => chain,
      in: () => chain,
      order: () => chain,
      limit: () => chain,
      single: async () => {
        if (table === "food_orders") {
          return { data: mockFoodOrderRow, error: null };
        }
        return { data: null, error: null };
      },
      maybeSingle: async () => ({ data: null, error: null }),
      update: (payload: any) => {
        dbUpdates.push({ table, payload });
        if (table === "food_orders") {
          mockFoodOrderRow = { ...mockFoodOrderRow, ...payload };
        }
        return {
          eq: () => ({
            select: () => ({
              single: async () => ({ data: mockFoodOrderRow, error: null }),
            }),
            then: (fn: any) => Promise.resolve(fn({ data: mockFoodOrderRow, error: null })),
          }),
        };
      },
      then: (fn: any) => {
        if (table === "bookings") {
          return Promise.resolve(
            fn({
              data: [
                { id: "bk-rama", booking_reference: "HEXB-DEDA7A" },
                { id: "bk-anand", booking_reference: "HEXB-41AA5E" },
              ],
              error: null,
            }),
          );
        }
        return Promise.resolve(fn({ data: [], error: null }));
      },
    };
    return chain;
  };
  return {
    supabase: {
      from: (table: string) => makeChain(table),
    },
  };
});

import { detachFoodOrderFolio, transferFoodOrderFolio } from "@/lib/food-ordering-api";

function makeMatchDb(opts: {
  roomId?: string | null;
  roomBookingItem?: any;
  bookingByRef?: any;
  phoneBookings?: any[];
}) {
  return {
    from: (table: string) => {
      const filters: Record<string, any> = {};
      const chain: any = {
        select: () => chain,
        eq: (k: string, v: any) => {
          filters[k] = v;
          return chain;
        },
        in: () => chain,
        ilike: (k: string, v: any) => {
          filters[`ilike:${k}`] = v;
          return chain;
        },
        lte: () => chain,
        gte: () => chain,
        is: () => chain,
        limit: () => chain,
        maybeSingle: async () => {
          if (table === "rooms") return { data: opts.roomId ? { id: opts.roomId } : null, error: null };
          if (table === "booking_items") return { data: opts.roomBookingItem ?? null, error: null };
          if (table === "bookings") return { data: opts.bookingByRef ?? null, error: null };
          return { data: null, error: null };
        },
        then: (fn: any) => {
          if (table === "bookings" && filters["ilike:phone"]) {
            return Promise.resolve(fn({ data: opts.phoneBookings ?? [], error: null }));
          }
          return Promise.resolve(fn({ data: [], error: null }));
        },
      };
      return chain;
    },
  };
}

describe("Food Order multi-tier verification, notification routing & folio transfer", () => {
  beforeEach(() => {
    deleteChargeMock.mockClear();
    createChargeMock.mockClear();
    dbUpdates.length = 0;
  });

  it("1. rejects Room 205 auto-post when neither mobile nor name matches room occupant (HEXB-DEDA7A vs Anand Thite)", async () => {
    const db = makeMatchDb({
      roomId: "room-205",
      roomBookingItem: {
        id: "item-205",
        booking_id: "bk-rama",
        primary_occupant_name: "Rama Rao",
        primary_phone: "+919885827725",
        bookings: {
          id: "bk-rama",
          booking_reference: "HEXB-DEDA7A",
          user_id: "u-1",
          status: "Checked-In",
          phone: "+919885827725",
          guest_name: "Rama Rao",
        },
      },
      phoneBookings: [{ id: "bk-anand", booking_reference: "HEXB-41AA5E" }],
    });

    const res = await resolveFoodOrderBookingMatchServer(db, {
      propertyId: "hotel-excella",
      roomNumber: "205",
      phone: "+91 9833311075",
      guestName: "Anand Thite",
    });

    expect(res.bookingId).toBeNull();
    expect(res.bookingItemId).toBeNull();
    expect(res.matchMethod).toBe("unmatched");
    expect(res.notes).toContain("Room-Name Mismatch");
    expect(res.notes).toContain("HEXB-41AA5E");
  });

  it("2. matches via room_phone when room occupant phone matches", async () => {
    const db = makeMatchDb({
      roomId: "room-205",
      roomBookingItem: {
        id: "item-205",
        booking_id: "bk-rama",
        bookings: {
          id: "bk-rama",
          booking_reference: "HEXB-DEDA7A",
          user_id: "u-1",
          status: "Checked-In",
          phone: "9885827725",
          guest_name: "Rama Rao",
        },
      },
    });

    const res = await resolveFoodOrderBookingMatchServer(db, {
      propertyId: "hotel-excella",
      roomNumber: "205",
      phone: "+91 98858 27725",
      guestName: "Different Co-Guest",
    });

    expect(res.bookingId).toBe("bk-rama");
    expect(res.matchMethod).toBe("room_phone");
  });

  it("3. matches via room_name_token when phone differs (family/alternate number) but meaningful token overlaps", async () => {
    const db = makeMatchDb({
      roomId: "room-201",
      roomBookingItem: {
        id: "item-201",
        booking_id: "bk-anand",
        bookings: {
          id: "bk-anand",
          booking_reference: "HEXB-41AA5E",
          user_id: "u-2",
          status: "Checked-In",
          phone: "+919999900000",
          guest_name: "Mr. Anand Kumar",
        },
      },
    });

    const res = await resolveFoodOrderBookingMatchServer(db, {
      propertyId: "hotel-excella",
      roomNumber: "201",
      phone: "+91 9833311075",
      guestName: "Anand Thite",
    });

    expect(res.bookingId).toBe("bk-anand");
    expect(res.matchMethod).toBe("room_name_token");
    expect(res.notes).toContain("Name matched booking HEXB-41AA5E");
  });

  it("4. matches via explicit valid booking_ref before room lookup", async () => {
    const db = makeMatchDb({
      bookingByRef: {
        id: "bk-anand",
        booking_reference: "HEXB-41AA5E",
        user_id: "u-2",
        status: "Checked-In",
        check_in: "2026-12-15",
        check_out: "2026-12-17",
      },
    });

    const res = await resolveFoodOrderBookingMatchServer(db, {
      propertyId: "hotel-excella",
      bookingReference: "hexb-41aa5e",
      roomNumber: "205",
      phone: "+91 9833311075",
      guestName: "Anand Thite",
    });

    expect(res.bookingId).toBe("bk-anand");
    expect(res.matchMethod).toBe("booking_ref");
  });

  it("5. routes food_order notifications to /operations/food-orders?order=... even when metadata.booking_id exists", () => {
    const url = resolveNotificationRoute({
      entity_type: "food_order",
      entity_id: "fo-1",
      metadata: {
        booking_id: "bk-rama",
        order_reference: "FO-HEX-101",
      },
    });
    expect(url).toBe("/operations/food-orders?order=FO-HEX-101");
  });

  it("6. transferFoodOrderFolio deletes old charge and posts new charge; detachFoodOrderFolio marks order unbilled", async () => {
    mockFoodOrderRow = {
      id: "fo-1",
      property_id: "hotel-excella",
      order_reference: "FO-HEX-1748TCC2",
      booking_id: "bk-rama",
      folio_charge_id: "chg-old-1",
      room_number: "205",
      status: "placed",
      paid_direct: false,
      subtotal: 570.48,
      taxes: 28.52,
      tax_rate: 0.05,
      total: 599,
      notes: "",
    };

    const transferred = await transferFoodOrderFolio({
      orderId: "fo-1",
      newBookingId: "bk-anand",
      transferredBy: "Suresh",
      reason: "Wrong room entered",
    });

    expect(deleteChargeMock).toHaveBeenCalledWith("chg-old-1");
    expect(createChargeMock).toHaveBeenCalledWith(
      expect.objectContaining({ booking_id: "bk-anand", unit_price: 599 }),
    );
    expect(transferred.chargeId).toBe("chg-new-1");
    expect(transferred.order.booking_id).toBe("bk-anand");
    expect(transferred.order.notes).toContain("Transferred from HEXB-DEDA7A to HEXB-41AA5E by Suresh");

    const detached = await detachFoodOrderFolio({
      orderId: "fo-1",
      detachedBy: "Suresh",
    });
    expect(deleteChargeMock).toHaveBeenCalledWith("chg-new-1");
    expect(detached.booking_id).toBeNull();
    expect(detached.folio_charge_id).toBeNull();
  });
});

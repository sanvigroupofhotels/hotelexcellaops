import { describe, expect, it, vi } from "vitest";
import {
  linkMatchingEnquiryToDraft,
  logOnlineDraftAudit,
  logOnlinePaymentOrderAudit,
  recordBookingEngineRazorpayOrder,
} from "@/lib/booking-engine.functions";

describe("Booking Engine Draft Audit, Razorpay Orders Tracking & Enquiry Linking", () => {
  it("writes draft_created audit entries to booking_activities and activity_log with exact property_id", async () => {
    const baInserts: any[] = [];
    const alInserts: any[] = [];
    const mockAdmin: any = {
      from: (table: string) => ({
        insert: async (row: any) => {
          if (table === "booking_activities") baInserts.push(row);
          if (table === "activity_log") alInserts.push(row);
          return { error: null };
        },
      }),
    };

    await logOnlineDraftAudit(mockAdmin, {
      bookingId: "bk-sunrise-1",
      bookingReference: "TSIB-DRAFT1",
      propertyId: "hotel-the-sunrise-inn",
      guestName: "Anita",
      guestPhone: "+919876543210",
      amount: 3200,
      sourceChannel: "booking_engine",
      isWhatsApp: false,
      reused: false,
      leadId: "lead-1",
    });

    expect(baInserts).toHaveLength(1);
    expect(baInserts[0]).toMatchObject({
      booking_id: "bk-sunrise-1",
      action: "draft_created",
      to_status: "Draft",
      metadata: {
        property_id: "hotel-the-sunrise-inn",
        channel: "Booking Engine",
        lead_id: "lead-1",
      },
    });

    expect(alInserts).toHaveLength(1);
    expect(alInserts[0]).toMatchObject({
      action: "draft_created",
      entity_id: "bk-sunrise-1",
      entity_reference: "TSIB-DRAFT1",
      property_key: "hotel-the-sunrise-inn",
      metadata: {
        property_id: "hotel-the-sunrise-inn",
        guest_name: "Anita",
        guest_phone: "+919876543210",
        amount: 3200,
      },
    });

    // Refuses silently when propertyId is missing or "all"
    baInserts.length = 0;
    alInserts.length = 0;
    await logOnlineDraftAudit(mockAdmin, {
      bookingId: "bk-x",
      bookingReference: "HEX-X",
      propertyId: "all",
      guestName: "X",
      guestPhone: "9999999999",
      amount: 1000,
      sourceChannel: "booking_engine",
      isWhatsApp: false,
    });
    expect(baInserts).toHaveLength(0);
    expect(alInserts).toHaveLength(0);
  });

  it("records razorpay_orders + payment_order_created audit without throwing when DB errors occur", async () => {
    const orderInserts: any[] = [];
    const baInserts: any[] = [];
    const alInserts: any[] = [];
    const okAdmin: any = {
      from: (table: string) => ({
        insert: async (row: any) => {
          if (table === "razorpay_orders") orderInserts.push(row);
          if (table === "booking_activities") baInserts.push(row);
          if (table === "activity_log") alInserts.push(row);
          return { error: null };
        },
      }),
    };

    await recordBookingEngineRazorpayOrder(okAdmin, {
      bookingId: "bk-1",
      bookingReference: "BE-261230-XDZU",
      propertyId: "hotel-excella",
      orderId: "order_TEST123",
      amountPaise: 250000,
      currency: "INR",
      intent: "part",
      receipt: "be_BE-261230-XDZU",
    });
    expect(orderInserts[0]).toMatchObject({
      booking_id: "bk-1",
      token: "be_order_TEST123",
      intent: "part",
      order_id: "order_TEST123",
      amount_paise: 250000,
      status: "created",
    });

    await logOnlinePaymentOrderAudit(okAdmin, {
      bookingId: "bk-1",
      bookingReference: "BE-261230-XDZU",
      propertyId: "hotel-excella",
      orderId: "order_TEST123",
      intent: "part",
      amount: 2500,
    });
    expect(baInserts[0].action).toBe("payment_order_created");
    expect(alInserts[0].action).toBe("payment_order_created");

    // Failing DB must warn and never throw/block order binding
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const failingAdmin: any = {
      from: () => ({
        insert: async () => {
          throw new Error("DB temporary failure");
        },
      }),
    };

    await expect(
      recordBookingEngineRazorpayOrder(failingAdmin, {
        bookingId: "bk-1",
        bookingReference: "BE-261230-XDZU",
        propertyId: "hotel-excella",
        orderId: "order_FAIL",
        amountPaise: 100000,
        currency: "INR",
        intent: "full",
        receipt: "be_BE-261230-XDZU",
      }),
    ).resolves.toBeUndefined();

    await expect(
      logOnlinePaymentOrderAudit(failingAdmin, {
        bookingId: "bk-1",
        bookingReference: "BE-261230-XDZU",
        propertyId: "hotel-excella",
        orderId: "order_FAIL",
        intent: "full",
        amount: 1000,
      }),
    ).resolves.toBeUndefined();

    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("links matching enquiry strictly within the same property_id and never marks lead Converted", async () => {
    const leads = [
      {
        id: "lead-excella",
        property_id: "hotel-excella",
        phone: "+919876543210",
        status: "Interested",
        booking_id: null,
        created_at: new Date().toISOString(),
      },
    ];
    const bookingUpdates: any[] = [];
    const leadUpdates: any[] = [];

    const makeDb = () => ({
      from: (table: string) => {
        const filters: Record<string, any> = {};
        const chain: any = {
          select: () => chain,
          eq: (col: string, val: any) => {
            filters[col] = val;
            return chain;
          },
          is: (col: string, val: any) => {
            filters[`${col}:is`] = val;
            return chain;
          },
          in: (col: string, vals: any[]) => {
            filters[`${col}:in`] = vals;
            return chain;
          },
          gte: () => chain,
          order: () => chain,
          limit: () => chain,
          maybeSingle: async () => {
            if (table !== "leads") return { data: null, error: null };
            const match = leads.find(
              (l) =>
                l.property_id === filters.property_id &&
                l.phone === filters.phone &&
                l.booking_id === null &&
                filters["status:in"]?.includes(l.status),
            );
            return { data: match ?? null, error: null };
          },
          update: (patch: any) => {
            const updChain: any = {
              eq: () => updChain,
              is: async () => {
                if (table === "bookings") bookingUpdates.push(patch);
                if (table === "leads") leadUpdates.push(patch);
                return { error: null };
              },
            };
            return updChain;
          },
        };
        return chain;
      },
    });

    // Cross-property must NOT match
    const crossProp = await linkMatchingEnquiryToDraft(makeDb(), {
      bookingId: "bk-sunrise",
      propertyId: "hotel-the-sunrise-inn",
      phone: "+919876543210",
    });
    expect(crossProp).toBeNull();
    expect(bookingUpdates).toHaveLength(0);
    expect(leadUpdates).toHaveLength(0);

    // Same-property matches and links WITHOUT setting status: "Converted"
    const sameProp = await linkMatchingEnquiryToDraft(makeDb(), {
      bookingId: "bk-excella",
      propertyId: "hotel-excella",
      phone: "+919876543210",
    });
    expect(sameProp).toBe("lead-excella");
    expect(bookingUpdates).toEqual([{ lead_id: "lead-excella" }]);
    expect(leadUpdates).toEqual([{ booking_id: "bk-excella" }]);
    expect(leadUpdates[0].status).toBeUndefined();
  });
});

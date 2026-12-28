import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { assertBookingEnginePaymentBinding } from "@/lib/booking-engine.functions";
import { assertPortalOrderBookingBinding } from "@/lib/portal.functions";

const root = resolve(process.cwd());

describe("Razorpay Order-to-Booking Binding (Anti-Replay)", () => {
  it("rejects cross-booking order replay, uncaptured payments, and non-draft bookings in Booking Engine", () => {
    const validBooking = {
      id: "booking-b-uuid",
      status: "Draft",
      gateway_order_id: "order_booking_b",
      gateway_payment_id: null,
      deleted_at: null,
    };

    // Valid match passes
    expect(() =>
      assertBookingEnginePaymentBinding({
        booking: validBooking,
        payment: { order_id: "order_booking_b", status: "captured", notes: { booking_id: "booking-b-uuid" } },
        razorpayOrderId: "order_booking_b",
        razorpayPaymentId: "pay_b_1",
      }),
    ).not.toThrow();

    // Cross-booking order replay (Booking A's order submitted for Booking B) fails
    expect(() =>
      assertBookingEnginePaymentBinding({
        booking: validBooking,
        payment: { order_id: "order_booking_a", status: "captured", notes: { booking_id: "booking-a-uuid" } },
        razorpayOrderId: "order_booking_a",
        razorpayPaymentId: "pay_a_1",
      }),
    ).toThrow("Order/booking mismatch");

    // Payment order_id != submitted razorpay_order_id fails
    expect(() =>
      assertBookingEnginePaymentBinding({
        booking: validBooking,
        payment: { order_id: "order_other", status: "captured" },
        razorpayOrderId: "order_booking_b",
        razorpayPaymentId: "pay_b_1",
      }),
    ).toThrow("Order/payment mismatch");

    // Failed/created payment fails
    expect(() =>
      assertBookingEnginePaymentBinding({
        booking: validBooking,
        payment: { order_id: "order_booking_b", status: "failed" },
        razorpayOrderId: "order_booking_b",
        razorpayPaymentId: "pay_b_1",
      }),
    ).toThrow("Payment not captured");

    // Deleted booking fails
    expect(() =>
      assertBookingEnginePaymentBinding({
        booking: { ...validBooking, deleted_at: "2026-12-28T00:00:00Z" },
        payment: { order_id: "order_booking_b", status: "captured" },
        razorpayOrderId: "order_booking_b",
        razorpayPaymentId: "pay_b_1",
      }),
    ).toThrow("Booking not found");
  });

  it("rejects cross-booking order replay in Guest Portal confirmRazorpayPayment", async () => {
    const orders = [{ order_id: "order_a", booking_id: "booking-a-uuid" }];
    const mockAdmin: any = {
      from: (table: string) => {
        if (table !== "razorpay_orders") throw new Error(`Unexpected table ${table}`);
        let targetOrderId = "";
        const chain: any = {
          select: () => chain,
          eq: (_col: string, val: string) => {
            targetOrderId = val;
            return chain;
          },
          maybeSingle: async () => ({
            data: orders.find((o) => o.order_id === targetOrderId) ?? null,
            error: null,
          }),
        };
        return chain;
      },
    };

    // Matching booking passes
    await expect(
      assertPortalOrderBookingBinding({
        supabaseAdmin: mockAdmin,
        bookingId: "booking-a-uuid",
        razorpayOrderId: "order_a",
        paymentNotes: { booking_id: "booking-a-uuid" },
      }),
    ).resolves.toBeUndefined();

    // Order belonging to Booking A submitted against Booking B fails
    await expect(
      assertPortalOrderBookingBinding({
        supabaseAdmin: mockAdmin,
        bookingId: "booking-b-uuid",
        razorpayOrderId: "order_a",
        paymentNotes: { booking_id: "booking-a-uuid" },
      }),
    ).rejects.toThrow("Order/booking mismatch");

    // Unknown order fails
    await expect(
      assertPortalOrderBookingBinding({
        supabaseAdmin: mockAdmin,
        bookingId: "booking-b-uuid",
        razorpayOrderId: "order_missing",
      }),
    ).rejects.toThrow("Order/booking mismatch");
  });

  it("wires binding assertions and cross-booking existing-payment guard in both handlers", () => {
    const engineSrc = readFileSync(resolve(root, "src/lib/booking-engine.functions.ts"), "utf8");
    const portalSrc = readFileSync(resolve(root, "src/lib/portal.functions.ts"), "utf8");
    expect(engineSrc).toContain("assertBookingEnginePaymentBinding({");
    expect(portalSrc).toContain("await assertPortalOrderBookingBinding({");
    expect(portalSrc).toContain("Payment/booking mismatch");
  });
});

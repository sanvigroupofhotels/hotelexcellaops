import { beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";

const mocks = vi.hoisted(() => {
  let bookingRow: any = {
    id: "bk-dep-1",
    property_id: "hotel-the-sunrise-inn",
    customer_id: "cust-1",
    booking_reference: "TSIB-202601",
    guest_name: "Ananya Rao",
    phone: "+919848011223",
    amount: 5000,
    advance_paid: 2500,
    security_deposit_amount: 0,
    security_deposit_status: "none",
    security_deposit_notes: null,
  };
  let lastUpdate: any = null;
  const logActivity = vi.fn().mockResolvedValue(undefined);

  const chain: any = {
    select: () => chain,
    update: (patch: any) => {
      lastUpdate = patch;
      bookingRow = { ...bookingRow, ...patch };
      return chain;
    },
    eq: () => chain,
    maybeSingle: async () => ({ data: bookingRow, error: null }),
    then: (resolve: (v: any) => void) => resolve({ data: null, error: null }),
  };

  return {
    getBooking: () => bookingRow,
    setBooking: (patch: any) => { bookingRow = { ...bookingRow, ...patch }; },
    getLastUpdate: () => lastUpdate,
    resetLastUpdate: () => { lastUpdate = null; },
    logActivity,
    supabase: {
      auth: { getUser: async () => ({ data: { user: { id: "u-1", email: "desk@ts.in" } } }) },
      from: () => chain,
    },
  };
});

vi.mock("@/integrations/supabase/client", () => ({
  supabase: mocks.supabase,
}));

vi.mock("@/lib/booking-activities-api", () => ({
  logBookingActivity: mocks.logActivity,
}));

import { collectSecurityDeposit, type BookingRow } from "@/lib/bookings-api";
import { SecurityDepositCard } from "@/components/security-deposit-card";

function wrapWithQuery(node: any) {
  const qc = new QueryClient();
  return createElement(QueryClientProvider, { client: qc }, node);
}

describe("Booking Details — One-Click Security Deposit Collection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.resetLastUpdate();
    mocks.setBooking({
      security_deposit_amount: 0,
      security_deposit_status: "none",
      security_deposit_notes: null,
    });
  });

  it("renders 'None Held' badge and '+ Collect / Hold Deposit' CTA when deposit is ₹0", () => {
    const html = renderToStaticMarkup(
      wrapWithQuery(
        createElement(SecurityDepositCard, {
          booking: mocks.getBooking() as BookingRow,
          onMutated: vi.fn(),
        }),
      ),
    );

    expect(html).toContain("Security Deposit");
    expect(html).toContain("None Held");
    expect(html).toContain("No refundable security deposit held for this booking.");
    expect(html).toContain("+ Collect / Hold Deposit");
  });

  it("persists held security deposit amount, status, notes, and audit entry via collectSecurityDeposit()", async () => {
    const result = await collectSecurityDeposit({
      bookingId: "bk-dep-1",
      amount: 5000,
      paymentMode: "PhonePe / UPI",
      notes: "Refundable deposit for room amenities & food",
    });

    expect(result).toEqual({ amount: 5000, status: "held" });
    expect(mocks.getLastUpdate()).toMatchObject({
      security_deposit_amount: 5000,
      security_deposit_status: "held",
      security_deposit_notes: "Refundable deposit for room amenities & food",
    });
    expect(mocks.logActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        booking_id: "bk-dep-1",
        to_status: "held",
      }),
    );

    const heldHtml = renderToStaticMarkup(
      wrapWithQuery(
        createElement(SecurityDepositCard, {
          booking: mocks.getBooking() as BookingRow,
          onMutated: vi.fn(),
        }),
      ),
    );
    expect(heldHtml).toContain("Refund Deposit (₹5,000)");
    expect(heldHtml).toContain("Deduct for Incidentals");
  });
});

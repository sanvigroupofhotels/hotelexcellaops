import { describe, expect, it, vi, beforeEach } from "vitest";

const createBookingMock = vi.fn();
const addBookingItemsMock = vi.fn();
const createBookingPaymentMock = vi.fn();
const logBookingActivityMock = vi.fn();

vi.mock("@/lib/bookings-api", () => ({
  createBooking: (...args: any[]) => createBookingMock(...args),
}));
vi.mock("@/lib/booking-items-api", () => ({
  addBookingItems: (...args: any[]) => addBookingItemsMock(...args),
}));
vi.mock("@/lib/booking-payments-api", () => ({
  createBookingPayment: (...args: any[]) => createBookingPaymentMock(...args),
}));
vi.mock("@/lib/booking-activities-api", () => ({
  logBookingActivity: (...args: any[]) => logBookingActivityMock(...args),
}));
vi.mock("@/lib/customers-api", () => ({
  createCustomer: vi.fn(),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: { getUser: async () => ({ data: { user: { id: "u-1", email: "desk@hotelexcella.in" } } }) },
    from: () => ({
      select: () => ({
        eq: () => ({
          neq: () => ({
            in: () => ({
              order: () => ({ limit: async () => ({ data: [] }) }),
            }),
          }),
          eq: () => ({ limit: async () => ({ data: [] }) }),
        }),
      }),
    }),
  },
}));

import { submitNewBooking } from "@/lib/booking-create";
import { emptyLine } from "@/components/line-items-editor";
import { applyPerRoomGuests } from "@/lib/guest-allocation";
import { computePricing, DEFAULT_TAX_RATE } from "@/lib/pricing";

describe("submitNewBooking — Multi-Date Group Booking & Refundable Deposit", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    createBookingMock.mockImplementation(async (payload: any) => ({
      id: "bk-rama",
      booking_reference: "HEXB-RAMA01",
      customer_id: "cust-1",
      ...payload,
    }));
    addBookingItemsMock.mockResolvedValue([]);
    createBookingPaymentMock.mockResolvedValue({});
    logBookingActivityMock.mockResolvedValue({});
  });

  it("derives master dates, room summary, non-taxable deposit, and advance payment for Rama's Booking", async () => {
    const leg1 = applyPerRoomGuests(
      { ...emptyLine(), room_type: "Oak Room", rooms: 8, check_in: "2026-12-13", check_out: "2026-12-14", rate: 2500 },
      { rooms: 8, adultsPerRoom: 3 },
    );
    const leg2Oak = applyPerRoomGuests(
      { ...emptyLine(), room_type: "Oak Room", rooms: 6, check_in: "2026-12-14", check_out: "2026-12-15", rate: 2500 },
      { rooms: 6, adultsPerRoom: 3 },
    );
    const leg2Mapple = applyPerRoomGuests(
      { ...emptyLine(), room_type: "Mapple Room", rooms: 4, check_in: "2026-12-14", check_out: "2026-12-15", rate: 3000 },
      { rooms: 4, adultsPerRoom: 3 },
    );

    const items = [leg1, leg2Oak, leg2Mapple];
    const p = computePricing(items, 0, DEFAULT_TAX_RATE, {
      totalOverride: 56000,
      taxesIncluded: true,
      securityDeposit: 10000,
    });

    const res = await submitNewBooking({
      linkedCustomerId: "cust-1",
      booking: {
        guest_name: "Rama",
        phone: "+919876543210",
        check_in: "2026-12-13",
        check_out: "2026-12-14", // deliberately stale input to verify derivation from items!
        adults: 1,
        children: 0,
        guests: 1,
        amount: p.total,
        subtotal: p.subtotal,
        taxes: p.taxes,
        tax_rate: p.taxRate,
        security_deposit_amount: 10000,
      },
      items,
      advance: { amount: 33000, payment_mode: "UPI" },
    });

    expect(createBookingMock).toHaveBeenCalledTimes(1);
    const savedPayload = createBookingMock.mock.calls[0][0];
    expect(savedPayload.check_in).toBe("2026-12-13");
    expect(savedPayload.check_out).toBe("2026-12-15");
    expect(savedPayload.adults).toBe(54); // (8+6+4) * 3
    expect(savedPayload.guests).toBe(54);
    expect(savedPayload.room_details).toBe("Oak Room × 14, Mapple Room × 4");
    expect(savedPayload.amount).toBe(56000);
    expect(savedPayload.subtotal).toBe(53333);
    expect(savedPayload.taxes).toBe(2667);
    expect(savedPayload.security_deposit_amount).toBe(10000);
    expect(savedPayload.security_deposit_status).toBe("held");

    expect(addBookingItemsMock).toHaveBeenCalledWith("bk-rama", items);
    expect(createBookingPaymentMock).toHaveBeenCalledWith(
      expect.objectContaining({
        booking_id: "bk-rama",
        amount: 33000,
        payment_mode: "UPI",
      }),
    );
    expect(res.booking.id).toBe("bk-rama");
  });
});

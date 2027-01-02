import { describe, expect, it } from "vitest";
import { toIstYmd } from "@/lib/cash-report";
import { readWindowPages } from "@/lib/operational-window";
import {
  computeBookingDue,
  countRoomsToCleanToday,
  formatIstDateTime,
  getIstMonthStartYmd,
  isActiveDueBookingStatus,
  isOperationalBookingStatus,
  shiftIstYmd,
  summarizePaymentsByMode,
} from "@/lib/financial-reconciliation";
import type { StayAssignmentLike, StayItemLike } from "@/lib/stay-segments";

describe("Phase 1 — IST date handling", () => {
  it("maps UTC timestamps near IST midnight to the correct Asia/Kolkata calendar date", () => {
    // 18:29:59 UTC == 23:59:59 IST same day
    expect(toIstYmd("2027-01-01T18:29:59.000Z")).toBe("2027-01-01");
    // 18:30:00 UTC == 00:00:00 IST next day
    expect(toIstYmd("2027-01-01T18:30:00.000Z")).toBe("2027-01-02");
    // 18:45:00 UTC == 00:15:00 IST next day
    expect(toIstYmd("2027-01-01T18:45:00.000Z")).toBe("2027-01-02");
  });

  it("formats IST timestamps consistently for CSV export", () => {
    expect(formatIstDateTime("2027-01-01T18:45:05.000Z")).toBe("2027-01-02 00:15:05 IST");
  });

  it("shifts YYYY-MM-DD dates and resolves IST month start without TZ drift", () => {
    expect(shiftIstYmd("2027-01-02", -6)).toBe("2026-12-27");
    expect(shiftIstYmd("2027-03-01", -1)).toBe("2027-02-28");
    expect(getIstMonthStartYmd(new Date("2027-01-31T20:00:00.000Z"))).toBe("2027-02-01");
  });
});

describe("Phase 1 — Pagination (>1,000 rows)", () => {
  it("reads all pages beyond Supabase's 1,000-row cap via readWindowPages", async () => {
    const dataset = Array.from({ length: 1250 }, (_, i) => ({ id: `row-${i + 1}` }));
    const result = await readWindowPages<{ id: string }>(async (from, to) => ({
      data: dataset.slice(from, to + 1),
      error: null,
    }));
    expect(result).toHaveLength(1250);
    expect(result[0]?.id).toBe("row-1");
    expect(result[1249]?.id).toBe("row-1250");
  });
});

describe("Phase 1 — Booking status exclusions & due calculation", () => {
  it("excludes Draft, Cancelled, and No-Show from operational bookings", () => {
    expect(isOperationalBookingStatus("Draft")).toBe(false);
    expect(isOperationalBookingStatus("Cancelled")).toBe(false);
    expect(isOperationalBookingStatus("No-Show")).toBe(false);
    expect(isOperationalBookingStatus("Confirmed")).toBe(true);
    expect(isOperationalBookingStatus("Checked-In")).toBe(true);
    expect(isOperationalBookingStatus("Checked-Out")).toBe(true);
  });

  it("excludes Draft, Cancelled, No-Show, Checked-Out, and Stay Completed from active due collection", () => {
    expect(isActiveDueBookingStatus("Draft")).toBe(false);
    expect(isActiveDueBookingStatus("Cancelled")).toBe(false);
    expect(isActiveDueBookingStatus("No-Show")).toBe(false);
    expect(isActiveDueBookingStatus("Checked-Out")).toBe(false);
    expect(isActiveDueBookingStatus("Stay Completed")).toBe(false);
    expect(isActiveDueBookingStatus("Confirmed")).toBe(true);
    expect(isActiveDueBookingStatus("Checked-In")).toBe(true);
  });

  it("includes booking_charges in computeBookingDue and floors at 0", () => {
    expect(computeBookingDue({ amount: 5000, advance_paid: 2000 }, 850)).toBe(3850);
    expect(computeBookingDue({ amount: 5000, advance_paid: 6000 }, 500)).toBe(0);
  });
});

describe("Phase 1 — Financial & payment mode reconciliation", () => {
  it("reconciles all payment modes (including Razorpay, Bank Transfer, OTA, Other) and refunds to Total Collected", () => {
    const payments = [
      { amount: 2500, payment_mode: "Cash", is_refund: false },
      { amount: 4000, payment_mode: "UPI", is_refund: false },
      { amount: 3000, payment_mode: "Card", is_refund: false },
      { amount: 1800, payment_mode: "OTA", is_refund: false },
      { amount: 1200, payment_mode: "Hotelzify", is_refund: false },
      { amount: 5500, payment_mode: "Razorpay", is_refund: false },
      { amount: 4200, payment_mode: "Bank Transfer", is_refund: false },
      { amount: 600, payment_mode: "Cheque", is_refund: false },
      { amount: 1000, payment_mode: "Cash", is_refund: true },
    ];

    const summary = summarizePaymentsByMode(payments);
    expect(summary.total).toBe(21800);
    expect(summary.refunds).toBe(1000);
    expect(summary.byMode["Cash"]).toBe(1500);
    expect(summary.otaTotal).toBe(3000);
    expect(summary.razorpayTotal).toBe(5500);
    expect(summary.bankTransferTotal).toBe(4200);
    expect(summary.otherTotal).toBe(600);

    const cardSum =
      (summary.byMode["Cash"] || 0) +
      (summary.byMode["UPI"] || 0) +
      (summary.byMode["Card"] || 0) +
      summary.otaTotal +
      summary.razorpayTotal +
      summary.bankTransferTotal +
      summary.otherTotal;

    expect(cardSum).toBe(summary.total);
  });

  it("reconciles booking revenue + charges - payments = outstanding dues across active bookings", () => {
    const bookings = [
      { id: "b1", status: "Checked-In", amount: 8000, advance_paid: 5000 },
      { id: "b2", status: "Confirmed", amount: 4500, advance_paid: 1500 },
      { id: "b3", status: "Stay Completed", amount: 3000, advance_paid: 2500 }, // excluded
      { id: "b4", status: "Draft", amount: 6000, advance_paid: 0 }, // excluded
      { id: "b5", status: "Cancelled", amount: 4000, advance_paid: 1000 }, // excluded
    ];
    const chargesByBooking: Record<string, number> = {
      b1: 1200,
      b2: 300,
      b4: 500, // Draft charge must not enter active dues
    };

    const totalOutstanding = bookings
      .filter((b) => isActiveDueBookingStatus(b.status))
      .reduce((sum, b) => sum + computeBookingDue(b, chargesByBooking[b.id] ?? 0), 0);

    // b1: 8000 + 1200 - 5000 = 4200; b2: 4500 + 300 - 1500 = 3300 -> total 7500
    expect(totalOutstanding).toBe(7500);
  });
});

describe("Phase 1 — Physical rooms to clean", () => {
  it("counts distinct physical rooms checked out today instead of booking count", () => {
    const todayIst = "2027-01-02";
    const bookings = [
      { id: "multi", check_in: "2027-01-01", check_out: todayIst, status: "Checked-Out" },
      { id: "split", check_in: "2027-01-01", check_out: "2027-01-03", status: "Checked-In" },
      { id: "draft", check_in: "2027-01-01", check_out: todayIst, status: "Draft" },
    ];

    const itemsByBooking = new Map<string, StayItemLike[]>([
      [
        "multi",
        [
          { id: "i1", booking_id: "multi", check_in: "2027-01-01", check_out: todayIst, item_status: "Checked-Out", assigned_room_id: "r101" },
          { id: "i2", booking_id: "multi", check_in: "2027-01-01", check_out: todayIst, item_status: "Checked-Out", assigned_room_id: "r102" },
        ],
      ],
      [
        "split",
        [
          { id: "i3", booking_id: "split", check_in: "2027-01-01", check_out: todayIst, item_status: "Checked-Out", assigned_room_id: "r103" },
          { id: "i4", booking_id: "split", check_in: "2027-01-01", check_out: "2027-01-03", item_status: "Checked-In", assigned_room_id: "r104" },
        ],
      ],
    ]);

    const assignmentsByBooking = new Map<string, StayAssignmentLike[]>([
      [
        "multi",
        [
          { id: "a1", booking_id: "multi", item_id: "i1", room_id: "r101", start_date: "2027-01-01", end_date: todayIst },
          { id: "a2", booking_id: "multi", item_id: "i2", room_id: "r102", start_date: "2027-01-01", end_date: todayIst },
        ],
      ],
      [
        "split",
        [
          { id: "a3", booking_id: "split", item_id: "i3", room_id: "r103", start_date: "2027-01-01", end_date: todayIst },
          { id: "a4", booking_id: "split", item_id: "i4", room_id: "r104", start_date: "2027-01-01", end_date: "2027-01-03" },
        ],
      ],
    ]);

    expect(countRoomsToCleanToday(bookings, itemsByBooking, assignmentsByBooking, todayIst)).toBe(3);
  });
});

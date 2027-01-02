import { describe, expect, it } from "vitest";
import { toIstYmd } from "@/lib/cash-report";
import { executeOwnerDashboardKpis } from "@/lib/owner-dashboard.functions";
import { readWindowPages } from "@/lib/operational-window";
import {
  computeBookingDue,
  countRoomsToCleanToday,
  fetchActiveDueCollectionTotal,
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

  it("picks the replacement room ending today after a mid-stay room swap instead of the first historical room", () => {
    const todayIst = "2027-01-03";
    const bookings = [
      { id: "swap-1", check_in: "2027-01-01", check_out: todayIst, status: "Checked-Out" },
      { id: "same-old-room", check_in: "2027-01-01", check_out: "2027-01-02", status: "Checked-Out" },
    ];

    const itemsByBooking = new Map<string, StayItemLike[]>([
      [
        "swap-1",
        [
          {
            id: "i-swap",
            booking_id: "swap-1",
            check_in: "2027-01-01",
            check_out: todayIst,
            item_status: "Checked-Out",
            assigned_room_id: "r102",
          },
        ],
      ],
      [
        "same-old-room",
        [
          {
            id: "i-prev",
            booking_id: "same-old-room",
            check_in: "2027-01-01",
            check_out: "2027-01-02",
            item_status: "Checked-Out",
            assigned_room_id: "r101",
          },
        ],
      ],
    ]);

    // swap-1 moved from r101 (ended yesterday) to r102 (ends today).
    // If countRoomsToCleanToday picked the first assignment (r101), it would return r101 instead of r102.
    // Adding a second booking checking out of r101 today? No: let's verify r102 is counted alongside another checkout in r101!
    const bookingsWithR101Today = [
      ...bookings,
      { id: "other-r101", check_in: "2027-01-02", check_out: todayIst, status: "Checked-Out" },
    ];
    itemsByBooking.set("other-r101", [
      {
        id: "i-r101",
        booking_id: "other-r101",
        check_in: "2027-01-02",
        check_out: todayIst,
        item_status: "Checked-Out",
        assigned_room_id: "r101",
      },
    ]);

    const assignmentsByBooking = new Map<string, StayAssignmentLike[]>([
      [
        "swap-1",
        [
          { id: "a-old", booking_id: "swap-1", item_id: "i-swap", room_id: "r101", start_date: "2027-01-01", end_date: "2027-01-02" },
          { id: "a-new", booking_id: "swap-1", item_id: "i-swap", room_id: "r102", start_date: "2027-01-02", end_date: todayIst },
        ],
      ],
      [
        "other-r101",
        [
          { id: "a-other", booking_id: "other-r101", item_id: "i-r101", room_id: "r101", start_date: "2027-01-02", end_date: todayIst },
        ],
      ],
    ]);

    // Must be 2 distinct rooms (r102 from swap-1 + r101 from other-r101), NOT 1!
    expect(countRoomsToCleanToday(bookingsWithR101Today, itemsByBooking, assignmentsByBooking, todayIst)).toBe(2);
  });
});

describe("Phase 1 — Due Collection outside operational window", () => {
  it("includes older/distant active bookings with charges and excludes deleted, Draft, Cancelled, No-Show, Checked-Out, and Stay Completed", async () => {
    const bookingsTable = [
      // Older active booking outside any 14-day operational window
      { id: "old-active", property_id: "hotel-excella", status: "Confirmed", amount: 10000, advance_paid: 4000, deleted_at: null },
      // Future active booking outside operational window
      { id: "future-active", property_id: "hotel-excella", status: "Checked-In", amount: 5000, advance_paid: 2000, deleted_at: null },
      // Exclusions
      { id: "deleted-bk", property_id: "hotel-excella", status: "Confirmed", amount: 8000, advance_paid: 0, deleted_at: "2026-12-01T00:00:00Z" },
      { id: "draft-bk", property_id: "hotel-excella", status: "Draft", amount: 8000, advance_paid: 0, deleted_at: null },
      { id: "cancelled-bk", property_id: "hotel-excella", status: "Cancelled", amount: 8000, advance_paid: 0, deleted_at: null },
      { id: "noshow-bk", property_id: "hotel-excella", status: "No-Show", amount: 8000, advance_paid: 0, deleted_at: null },
      { id: "checkedout-bk", property_id: "hotel-excella", status: "Checked-Out", amount: 8000, advance_paid: 0, deleted_at: null },
      { id: "completed-bk", property_id: "hotel-excella", status: "Stay Completed", amount: 8000, advance_paid: 0, deleted_at: null },
      // Other property
      { id: "sunrise-bk", property_id: "sunrise-inn", status: "Confirmed", amount: 7000, advance_paid: 0, deleted_at: null },
    ];
    const chargesTable = [
      { id: "c1", booking_id: "old-active", amount: 1500 },
      { id: "c2", booking_id: "future-active", amount: 500 },
      { id: "c3", booking_id: "draft-bk", amount: 900 },
    ];

    const mockClient = {
      from: (table: string) => {
        let rows = table === "bookings" ? [...bookingsTable] : [...chargesTable];
        const chain: any = {
          select: () => chain,
          eq: (col: string, val: any) => {
            rows = rows.filter((r: any) => r[col] === val);
            return chain;
          },
          is: (col: string, val: any) => {
            rows = rows.filter((r: any) => (val === null ? r[col] === null : r[col] === val));
            return chain;
          },
          not: (col: string, op: string, val: string) => {
            if (op === "in") {
              const excluded = val.replace(/[()]/g, "").split(",").map((s) => s.trim());
              rows = rows.filter((r: any) => !excluded.includes(r[col]));
            }
            return chain;
          },
          in: (col: string, vals: any[]) => {
            rows = rows.filter((r: any) => vals.includes(r[col]));
            return chain;
          },
          order: () => chain,
          range: (from: number, to: number) =>
            Promise.resolve({ data: rows.slice(from, to + 1), error: null }),
        };
        return chain;
      },
    };

    const total = await fetchActiveDueCollectionTotal("hotel-excella", mockClient);
    // old-active: 10000 + 1500 - 4000 = 7500; future-active: 5000 + 500 - 2000 = 3500 -> 11000
    expect(total).toBe(11000);
  });

  it("matches Owner Dashboard outstandingDues with Home Dashboard & Payment Reports (excludes Checked-Out, Stay Completed, Draft, Cancelled, No-Show, deleted; includes booking_charges)", async () => {
    const bookingsTable = [
      { id: "b-inhouse", property_id: "hotel-excella", status: "Checked-In", amount: 6000, advance_paid: 2000, deleted_at: null, check_in: "2027-01-01", check_out: "2027-01-03", room_details: "Oak", created_at: "2027-01-01T10:00:00Z", customer_id: "cust-1" },
      { id: "b-confirmed", property_id: "hotel-excella", status: "Confirmed", amount: 4000, advance_paid: 1000, deleted_at: null, check_in: "2027-01-02", check_out: "2027-01-03", room_details: "Maple", created_at: "2027-01-02T10:00:00Z", customer_id: "cust-2" },
      { id: "b-checkedout", property_id: "hotel-excella", status: "Checked-Out", amount: 5000, advance_paid: 0, deleted_at: null, check_in: "2027-01-01", check_out: "2027-01-02", room_details: "Oak", created_at: "2027-01-01T10:00:00Z", customer_id: "cust-3" },
      { id: "b-completed", property_id: "hotel-excella", status: "Stay Completed", amount: 5000, advance_paid: 0, deleted_at: null, check_in: "2027-01-01", check_out: "2027-01-02", room_details: "Oak", created_at: "2027-01-01T10:00:00Z", customer_id: "cust-4" },
      { id: "b-draft", property_id: "hotel-excella", status: "Draft", amount: 5000, advance_paid: 0, deleted_at: null, check_in: "2027-01-02", check_out: "2027-01-03", room_details: "Oak", created_at: "2027-01-02T10:00:00Z", customer_id: "cust-5" },
      { id: "b-cancelled", property_id: "hotel-excella", status: "Cancelled", amount: 5000, advance_paid: 0, deleted_at: null, check_in: "2027-01-02", check_out: "2027-01-03", room_details: "Oak", created_at: "2027-01-02T10:00:00Z", customer_id: "cust-6" },
      { id: "b-noshow", property_id: "hotel-excella", status: "No-Show", amount: 5000, advance_paid: 0, deleted_at: null, check_in: "2027-01-02", check_out: "2027-01-03", room_details: "Oak", created_at: "2027-01-02T10:00:00Z", customer_id: "cust-7" },
      { id: "b-deleted", property_id: "hotel-excella", status: "Confirmed", amount: 5000, advance_paid: 0, deleted_at: "2027-01-01T12:00:00Z", check_in: "2027-01-02", check_out: "2027-01-03", room_details: "Oak", created_at: "2027-01-01T10:00:00Z", customer_id: "cust-8" },
    ];
    const chargesTable = [
      { id: "ch-1", booking_id: "b-inhouse", amount: 750, occurred_at: "2027-01-02T09:00:00Z" },
      { id: "ch-2", booking_id: "b-confirmed", amount: 250, occurred_at: "2027-01-02T09:00:00Z" },
      { id: "ch-3", booking_id: "b-draft", amount: 999, occurred_at: "2027-01-02T09:00:00Z" },
    ];

    const makeBuilder = (table: string) => {
      let rows: any[] =
        table === "user_roles"
          ? [{ user_id: "owner-1", role: "owner" }]
          : table === "bookings"
            ? bookingsTable.map((b) => ({ ...b }))
            : table === "booking_charges"
              ? chargesTable.map((c) => ({
                  ...c,
                  bookings: bookingsTable.find((b) => b.id === c.booking_id) ?? null,
                }))
              : [];

      const getPath = (obj: any, col: string) =>
        col.split(".").reduce((acc, part) => (acc == null ? undefined : acc[part]), obj);

      let rangeBounds: [number, number] | null = null;
      const chain: any = {
        select: () => chain,
        eq: (col: string, val: any) => {
          rows = rows.filter((r) => getPath(r, col) === val);
          return chain;
        },
        is: (col: string, val: any) => {
          rows = rows.filter((r) => (val === null ? getPath(r, col) == null : getPath(r, col) === val));
          return chain;
        },
        not: (col: string, op: string, val: string) => {
          if (op === "in") {
            const excluded = val.replace(/[()]/g, "").split(",").map((s) => s.trim());
            rows = rows.filter((r) => !excluded.includes(String(getPath(r, col) ?? "")));
          }
          return chain;
        },
        in: (col: string, vals: any[]) => {
          rows = rows.filter((r) => vals.includes(getPath(r, col)));
          return chain;
        },
        gte: () => chain,
        lte: () => chain,
        lt: () => chain,
        gt: () => chain,
        or: () => chain,
        order: () => chain,
        maybeSingle: () => Promise.resolve({ data: rows[0] ?? null, error: null }),
        range: (from: number, to: number) => {
          rangeBounds = [from, to];
          return chain;
        },
        then: (resolve: any) => {
          const data = rangeBounds ? rows.slice(rangeBounds[0], rangeBounds[1] + 1) : rows;
          return resolve({ data, error: null });
        },
      };
      return chain;
    };

    const mockSupabase = { from: makeBuilder };
    const result = await executeOwnerDashboardKpis(mockSupabase, "owner-1", {
      range_start: "2027-01-01",
      range_end: "2027-01-02",
      property_id: "hotel-excella",
    });

    // b-inhouse: 6000 + 750 - 2000 = 4750; b-confirmed: 4000 + 250 - 1000 = 3250 -> 8000
    expect(result.kpis.outstanding_dues).toBe(8000);
    // total_revenue = room_revenue (6000 + 4000 + 5000 + 5000 = 20000) + chargeRevenue (750 + 250 = 1000, excluding Draft ch-3) = 21000
    expect(result.kpis.room_revenue).toBe(20000);
    expect(result.kpis.total_revenue).toBe(21000);
    const homeDue = await fetchActiveDueCollectionTotal("hotel-excella", mockSupabase);
    expect(result.kpis.outstanding_dues).toBe(homeDue);
  });
});

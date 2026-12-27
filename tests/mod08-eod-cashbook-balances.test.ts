import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { computeEodCashBookSummary } from "../src/lib/cash-report";

const mockTables: Record<string, any[]> = {
  bookings: [],
  rooms: [],
  booking_items: [],
  booking_room_assignments: [],
  booking_payments: [],
  cash_transactions: [],
};

function makeBuilder(table: string) {
  const filters: Array<(row: any) => boolean> = [];
  const builder: any = {
    select: () => builder,
    eq: (col: string, val: any) => {
      if (col.includes(".")) {
        const [rel, field] = col.split(".");
        filters.push((r) => (r[rel]?.[field] ?? r[field]) === val);
      } else {
        filters.push((r) => r[col] === val);
      }
      return builder;
    },
    lte: (col: string, val: any) => {
      filters.push((r) => r[col] <= val);
      return builder;
    },
    gt: (col: string, val: any) => {
      filters.push((r) => r[col] > val);
      return builder;
    },
    gte: (col: string, val: any) => {
      filters.push((r) => r[col] >= val);
      return builder;
    },
    not: (col: string, op: string, val: string) => {
      if (op === "in") {
        const blocked = val.replace(/[()]/g, "").split(",").map((s) => s.trim());
        filters.push((r) => !blocked.includes(r[col]));
      }
      return builder;
    },
    then: (resolve: (v: { data: any[]; error: null }) => void) => {
      const rows = (mockTables[table] ?? []).filter((r) => filters.every((f) => f(r)));
      resolve({ data: rows, error: null });
    },
  };
  return builder;
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => makeBuilder(table),
  },
}));

describe("MOD-08 EOD CashBook Opening & Closing Balances", () => {
  it("computes opening, collections, expenses, and closing with IST boundary, active filter, and property isolation", () => {
    const tx = [
      // Prior day (2026-12-26 IST) -> +5000 - 1200 = 3800 opening
      { property_id: "p1", kind: "collection" as const, amount: 5000, occurred_at: "2026-12-26T10:00:00+05:30", active: true },
      { property_id: "p1", kind: "expense" as const, amount: 1200, occurred_at: "2026-12-26T18:00:00+05:30", active: true },
      // Inactive prior tx -> excluded
      { property_id: "p1", kind: "collection" as const, amount: 9999, occurred_at: "2026-12-26T12:00:00+05:30", active: false },
      // Other property prior tx -> excluded
      { property_id: "p2", kind: "collection" as const, amount: 7777, occurred_at: "2026-12-26T12:00:00+05:30", active: true },
      // Audited business date (2026-12-27 IST): +2500 - 400
      { property_id: "p1", kind: "collection" as const, amount: 2500, occurred_at: "2026-12-27T09:15:00+05:30", active: true },
      { property_id: "p1", kind: "expense" as const, amount: 400, occurred_at: "2026-12-27T21:00:00+05:30", active: true },
      // Inactive same-day expense -> excluded
      { property_id: "p1", kind: "expense" as const, amount: 300, occurred_at: "2026-12-27T15:00:00+05:30", active: false },
      // Future date (2026-12-28 IST) -> excluded
      { property_id: "p1", kind: "collection" as const, amount: 1500, occurred_at: "2026-12-28T08:00:00+05:30", active: true },
    ];

    const p1Summary = computeEodCashBookSummary(tx, "2026-12-27", "p1");
    expect(p1Summary).toEqual({
      opening_balance: 3800,
      cashbook_collections: 2500,
      cashbook_expenses: 400,
      closing_balance: 5900,
    });

    const p2Summary = computeEodCashBookSummary(tx, "2026-12-27", "p2");
    expect(p2Summary).toEqual({
      opening_balance: 7777,
      cashbook_collections: 0,
      cashbook_expenses: 0,
      closing_balance: 7777,
    });
  });

  it("persists CashBook opening/collections/expenses/closing in snapshotEodTotals separately from booking_payments refunds/channels", async () => {
    mockTables.rooms = [{ id: "r1", property_id: "p1", room_type: "Oak", active: true }];
    mockTables.bookings = [
      { id: "b1", property_id: "p1", amount: 3000, advance_paid: 1000, status: "Checked-In", room_id: "r1", check_in: "2026-12-27", check_out: "2026-12-28" },
    ];
    mockTables.booking_items = [];
    mockTables.booking_room_assignments = [];
    mockTables.booking_payments = [
      { property_id: "p1", amount: 1500, payment_mode: "Cash", is_refund: false, occurred_at: "2026-12-27T11:00:00" },
      { property_id: "p1", amount: 500, payment_mode: "Cash", is_refund: true, occurred_at: "2026-12-27T12:00:00" },
      { property_id: "p1", amount: 2000, payment_mode: "UPI", is_refund: false, occurred_at: "2026-12-27T13:00:00" },
    ];
    mockTables.cash_transactions = [
      { id: "c1", property_id: "p1", kind: "collection", amount: 4000, occurred_at: "2026-12-26T14:00:00+05:30", active: true },
      { id: "c2", property_id: "p1", kind: "expense", amount: 1000, occurred_at: "2026-12-26T16:00:00+05:30", active: true },
      { id: "c3", property_id: "p1", kind: "collection", amount: 1500, occurred_at: "2026-12-27T11:00:00+05:30", active: true },
      { id: "c4", property_id: "p1", kind: "expense", amount: 250, occurred_at: "2026-12-27T17:00:00+05:30", active: true },
      { id: "c5", property_id: "p2", kind: "collection", amount: 9000, occurred_at: "2026-12-26T10:00:00+05:30", active: true },
    ];

    const { snapshotEodTotals } = await import("../src/lib/perform-night-audit");
    const totals = await snapshotEodTotals("2026-12-27", "p1");

    // Booking payment channel figures remain separate (Cash 1500 - 500 refund = 1000, UPI = 2000)
    expect(totals.cash_collected).toBe(1000);
    expect(totals.online_collected).toBe(2000);
    expect(totals.total_collected).toBe(3000);

    // CashBook balance uses cash_transactions only
    expect(totals.opening_balance).toBe(3000);
    expect(totals.cashbook_collections).toBe(1500);
    expect(totals.cashbook_expenses).toBe(250);
    expect(totals.closing_balance).toBe(4250);
  });

  it("renders CashBook Balance in EOD Report and Opening/Closing in Audit History without mutating legacy snapshots", () => {
    const root = process.cwd();
    const eodReportSrc = fs.readFileSync(path.join(root, "src/routes/_authenticated/night-audit.eod-report.tsx"), "utf8");
    expect(eodReportSrc).toContain('Section title="CashBook Balance"');
    expect(eodReportSrc).toContain("Opening Balance");
    expect(eodReportSrc).toContain("Closing Balance");
    expect(eodReportSrc).toContain("openingBalance != null ? inr(openingBalance) : \"—\"");

    const historySrc = fs.readFileSync(path.join(root, "src/routes/_authenticated/night-audit.history.tsx"), "utf8");
    expect(historySrc).toContain(">Opening<");
    expect(historySrc).toContain(">Closing<");
    expect(historySrc).toContain("openingBal != null ? inr(openingBal) : \"—\"");
    expect(historySrc).toContain("closingBal != null ? inr(closingBal) : \"—\"");
  });
});

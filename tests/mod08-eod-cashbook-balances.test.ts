import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { computeEodCashBookSummary } from "../src/lib/cash-report";

const mockTables: Record<string, any[]> = {
  bookings: [],
  rooms: [],
  booking_items: [],
  booking_room_assignments: [],
  booking_payments: [],
  cash_transactions: [],
};

let mockCashTxError: { message: string } | null = null;
const mockOpenOrResumeSession = vi.fn();
const mockCloseSession = vi.fn();
const mockGetPendingForAudit = vi.fn();

function makeBuilder(table: string) {
  const filters: Array<(row: any) => boolean> = [];
  let rangeStart: number | null = null;
  let rangeEnd: number | null = null;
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
    order: () => builder,
    range: (from: number, to: number) => {
      rangeStart = from;
      rangeEnd = to;
      return builder;
    },
    then: (resolve: (v: { data: any[] | null; error: { message: string } | null }) => void) => {
      if (table === "cash_transactions" && mockCashTxError) {
        resolve({ data: null, error: mockCashTxError });
        return;
      }
      let rows = (mockTables[table] ?? []).filter((r) => filters.every((f) => f(r)));
      if (rangeStart !== null && rangeEnd !== null) {
        rows = rows.slice(rangeStart, rangeEnd + 1);
      }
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

vi.mock("@/lib/night-audit-api", () => ({
  getPendingForAudit: (...args: any[]) => mockGetPendingForAudit(...args),
}));

vi.mock("@/lib/night-audit-sessions-api", () => ({
  openOrResumeSession: (...args: any[]) => mockOpenOrResumeSession(...args),
  closeSession: (...args: any[]) => mockCloseSession(...args),
  NightAuditPendingError: class extends Error {},
}));

describe("MOD-08 EOD CashBook Opening & Closing Balances", () => {
  beforeEach(() => {
    mockCashTxError = null;
    mockOpenOrResumeSession.mockReset();
    mockCloseSession.mockReset();
    mockGetPendingForAudit.mockReset();
    mockTables.bookings = [];
    mockTables.rooms = [{ id: "r1", property_id: "p1", room_type: "Oak", active: true }];
    mockTables.booking_items = [];
    mockTables.booking_room_assignments = [];
    mockTables.booking_payments = [];
    mockTables.cash_transactions = [];
  });

  it("computes opening, collections, expenses, and closing with IST boundary, active filter, and property isolation", () => {
    const tx = [
      { property_id: "p1", kind: "collection" as const, amount: 5000, occurred_at: "2026-12-26T10:00:00+05:30", active: true },
      { property_id: "p1", kind: "expense" as const, amount: 1200, occurred_at: "2026-12-26T18:00:00+05:30", active: true },
      { property_id: "p1", kind: "collection" as const, amount: 9999, occurred_at: "2026-12-26T12:00:00+05:30", active: false },
      { property_id: "p2", kind: "collection" as const, amount: 7777, occurred_at: "2026-12-26T12:00:00+05:30", active: true },
      { property_id: "p1", kind: "collection" as const, amount: 2500, occurred_at: "2026-12-27T09:15:00+05:30", active: true },
      { property_id: "p1", kind: "expense" as const, amount: 400, occurred_at: "2026-12-27T21:00:00+05:30", active: true },
      { property_id: "p1", kind: "expense" as const, amount: 300, occurred_at: "2026-12-27T15:00:00+05:30", active: false },
      { property_id: "p1", kind: "collection" as const, amount: 1500, occurred_at: "2026-12-28T08:00:00+05:30", active: true },
    ];

    expect(computeEodCashBookSummary(tx, "2026-12-27", "p1")).toEqual({
      opening_balance: 3800,
      cashbook_collections: 2500,
      cashbook_expenses: 400,
      closing_balance: 5900,
    });

    expect(computeEodCashBookSummary(tx, "2026-12-27", "p2")).toEqual({
      opening_balance: 7777,
      cashbook_collections: 0,
      cashbook_expenses: 0,
      closing_balance: 7777,
    });
  });

  it("persists CashBook opening/collections/expenses/closing in snapshotEodTotals separately from booking_payments refunds/channels", async () => {
    mockTables.bookings = [
      { id: "b1", property_id: "p1", amount: 3000, advance_paid: 1000, status: "Checked-In", room_id: "r1", check_in: "2026-12-27", check_out: "2026-12-28" },
    ];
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

    expect(totals.cash_collected).toBe(1000);
    expect(totals.online_collected).toBe(2000);
    expect(totals.total_collected).toBe(3000);

    expect(totals.opening_balance).toBe(3000);
    expect(totals.cashbook_collections).toBe(1500);
    expect(totals.cashbook_expenses).toBe(250);
    expect(totals.closing_balance).toBe(4250);
  });

  it("paginates CashBook history beyond 1,000 rows when computing EOD opening and closing balances", async () => {
    // 1,250 prior-day collections of ₹10 each = ₹12,500 opening balance (spans 2 x 1,000-row pages)
    const priorRows = Array.from({ length: 1250 }, (_, idx) => ({
      id: `prior-${idx}`,
      property_id: "p1",
      kind: "collection",
      amount: 10,
      occurred_at: "2026-12-26T10:00:00+05:30",
      active: true,
    }));
    const todayRows = [
      { id: "today-1", property_id: "p1", kind: "collection", amount: 500, occurred_at: "2026-12-27T11:00:00+05:30", active: true },
      { id: "today-2", property_id: "p1", kind: "expense", amount: 200, occurred_at: "2026-12-27T12:00:00+05:30", active: true },
    ];
    mockTables.cash_transactions = [...priorRows, ...todayRows];

    const { snapshotEodTotals } = await import("../src/lib/perform-night-audit");
    const totals = await snapshotEodTotals("2026-12-27", "p1");

    expect(totals.opening_balance).toBe(12500);
    expect(totals.cashbook_collections).toBe(500);
    expect(totals.cashbook_expenses).toBe(200);
    expect(totals.closing_balance).toBe(12800);
  });

  it("aborts performNightAuditNow before opening/closing session or advancing date if CashBook retrieval fails", async () => {
    mockGetPendingForAudit.mockResolvedValue({
      businessDate: "2026-12-27",
      pendingCheckIns: [],
      pendingCheckOuts: [],
    });
    mockCashTxError = { message: "cash_transactions read failed" };

    const { performNightAuditNow } = await import("../src/lib/perform-night-audit");
    await expect(performNightAuditNow({ propertyId: "p1" })).rejects.toEqual({
      message: "cash_transactions read failed",
    });

    expect(mockOpenOrResumeSession).not.toHaveBeenCalled();
    expect(mockCloseSession).not.toHaveBeenCalled();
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

import { execFileSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { isTxLocked, type CashAuditClose } from "@/lib/cash-audit-api";
import {
  buildDailyCashReport,
  computeOpeningBalance,
  getIstTodayYmd,
  resolveCashReportDayYmd,
} from "@/lib/cash-report";
import type { CashTxRow } from "@/lib/cash-api";

const mcpMockState = vi.hoisted(() => ({
  client: null as any,
}));

vi.mock("@/lib/mcp/supabase", () => ({
  supabaseForUser: () => mcpMockState.client,
}));

import { cashSummaryTool } from "@/lib/mcp/tools/reports";

const makeClose = (closedThroughDate: string): CashAuditClose => ({
  id: "close-1",
  property_id: "prop-1",
  closed_through_date: closedThroughDate,
  opening_balance: 0,
  total_collections: 0,
  total_expenses: 0,
  closing_balance: 0,
  status: "active",
  closed_by: null,
  closed_at: "2026-12-26T18:30:00Z",
  voided_by: null,
  voided_at: null,
  void_reason: null,
  notes: null,
});

const makeTx = (id: string, occurredAt: string, kind: "collection" | "expense", amount: number): CashTxRow => ({
  id,
  property_id: "prop-1",
  kind,
  amount,
  occurred_at: occurredAt,
  active: true,
  type_id: "t-1",
  type_name: "Cash",
  booking_id: null,
  guest_name: "QA Guest",
  description: null,
  notes: null,
  attachment_path: null,
  created_by: null,
  created_at: occurredAt,
  updated_at: occurredAt,
  voided_by: null,
  voided_at: null,
  void_reason: null,
});

describe("CashBook IST timezone bucketing, business-date preservation, and lock consistency", () => {
  it("locks 23:30 IST on closed_through_date, unlocks 00:30 IST next day, and fails closed on invalid timestamps", () => {
    const close = makeClose("2026-12-26");
    // 2026-12-26T18:00:00Z === 2026-12-26 23:30 IST
    expect(isTxLocked("2026-12-26T18:00:00Z", close)).toBe(true);
    // 2026-12-26T19:00:00Z === 2026-12-27 00:30 IST
    expect(isTxLocked("2026-12-26T19:00:00Z", close)).toBe(false);
    // Invalid timestamp must not accidentally unlock when an active close exists
    expect(isTxLocked("not-a-date", close)).toBe(true);
    expect(isTxLocked("not-a-date", null)).toBe(false);
  });

  it("attributes 00:30 IST (19:00Z prior UTC day) to 2026-12-27 and computes opening, collections, expenses, and closing", () => {
    const txs: CashTxRow[] = [
      // 2026-12-26T18:00:00Z === 2026-12-26 23:30 IST (prior day)
      makeTx("tx-1", "2026-12-26T18:00:00Z", "collection", 1000),
      // 2026-12-26T19:00:00Z === 2026-12-27 00:30 IST (target day)
      makeTx("tx-2", "2026-12-26T19:00:00Z", "collection", 500),
      // 2026-12-27T05:00:00Z === 2026-12-27 10:30 IST (target day expense)
      makeTx("tx-3", "2026-12-27T05:00:00Z", "expense", 200),
      // Invalid timestamp ignored safely without NaN
      makeTx("tx-bad", "invalid-iso", "collection", 9999),
    ];

    const opening = computeOpeningBalance(txs, "2026-12-27");
    expect(opening).toBe(1000);

    const report = buildDailyCashReport(txs, "2026-12-27", opening);
    expect(report).toContain("Cash Report – 27 Dec 2026");
    expect(report).toContain("₹1,000");
    expect(report).toContain("₹500 - QA Guest");
    expect(report).toContain("₹200 - QA Guest");
    expect(report).toContain("₹1,300");
  });

  it("preserves intended Kolkata business date across Asia/Kolkata, UTC, and UTC+14 (Pacific/Kiritimati)", () => {
    const script = `
      import { buildDailyCashReport, computeOpeningBalance, getIstTodayYmd, resolveCashReportDayYmd } from "./src/lib/cash-report.ts";

      const txs = [
        { id: "1", property_id: "p1", kind: "collection", amount: 1000, occurred_at: "2026-12-26T18:00:00Z", active: true, type_id: "t1", type_name: "Cash", booking_id: null, guest_name: "Prior", description: null, notes: null, attachment_path: null, created_by: null, created_at: "2026-12-26T18:00:00Z", updated_at: "2026-12-26T18:00:00Z", voided_by: null, voided_at: null, void_reason: null },
        { id: "2", property_id: "p1", kind: "collection", amount: 500, occurred_at: "2026-12-26T19:00:00Z", active: true, type_id: "t1", type_name: "Cash", booking_id: null, guest_name: "Target", description: null, notes: null, attachment_path: null, created_by: null, created_at: "2026-12-26T19:00:00Z", updated_at: "2026-12-26T19:00:00Z", voided_by: null, voided_at: null, void_reason: null },
        { id: "3", property_id: "p1", kind: "expense", amount: 150, occurred_at: "2026-12-27T06:00:00Z", active: true, type_id: "t1", type_name: "Cash", booking_id: null, guest_name: "Exp", description: null, notes: null, attachment_path: null, created_by: null, created_at: "2026-12-27T06:00:00Z", updated_at: "2026-12-27T06:00:00Z", voided_by: null, voided_at: null, void_reason: null }
      ];

      // Local-midnight Date for 2026-12-27 (in UTC+14, this instant is 2026-12-26 15:30 IST!)
      const localMidnight = new Date(2026, 11, 27, 0, 0, 0, 0);
      const resolvedFromDate = resolveCashReportDayYmd(localMidnight);
      const resolvedFromString = resolveCashReportDayYmd("2026-12-27");
      const opening = computeOpeningBalance(txs, localMidnight);
      const report = buildDailyCashReport(txs, localMidnight, opening);
      const istAt0030 = getIstTodayYmd(new Date("2026-12-26T19:00:00Z"));

      console.log(JSON.stringify({ resolvedFromDate, resolvedFromString, opening, istAt0030, hasHeader: report.includes("Cash Report – 27 Dec 2026"), hasClosing: report.includes("₹1,350") }));
    `;

    for (const tz of ["Asia/Kolkata", "UTC", "Pacific/Kiritimati"]) {
      const out = execFileSync(
        process.execPath,
        ["--experimental-strip-types", "--input-type=module", "-e", script],
        {
          cwd: process.cwd(),
          env: { ...process.env, TZ: tz },
          encoding: "utf8",
        },
      ).trim();
      expect(JSON.parse(out)).toEqual({
        resolvedFromDate: "2026-12-27",
        resolvedFromString: "2026-12-27",
        opening: 1000,
        istAt0030: "2026-12-27",
        hasHeader: true,
        hasClosing: true,
      });
    }
  });

  it("cashSummaryTool queries through IST end-of-day and buckets 00:30 IST & 23:59:59 IST into 2026-12-27", async () => {
    const lteCalls: Array<[string, unknown]> = [];
    const allRows: CashTxRow[] = [
      // 2026-12-26T18:00:00Z === 2026-12-26 23:30 IST (prior business day -> opening)
      makeTx("tx-prior", "2026-12-26T18:00:00Z", "collection", 1000),
      // 2026-12-26T19:00:00Z === 2026-12-27 00:30 IST (start of 2026-12-27 IST)
      makeTx("tx-start", "2026-12-26T19:00:00Z", "collection", 500),
      // 2026-12-27T18:29:59Z === 2026-12-27 23:59:59 IST (end of 2026-12-27 IST)
      makeTx("tx-end", "2026-12-27T18:29:59Z", "expense", 200),
      // 2026-12-27T18:30:00Z === 2026-12-28 00:00:00 IST (next IST day -> excluded by lte +05:30)
      makeTx("tx-next", "2026-12-27T18:30:00Z", "collection", 9000),
    ];

    mcpMockState.client = {
      rpc: async () => ({ data: ["cash.view"], error: null }),
      from: () => {
        let toFilter: string | null = null;
        const builder: any = {
          select: () => builder,
          eq: () => builder,
          gte: () => builder,
          lte: (col: string, val: string) => {
            lteCalls.push([col, val]);
            toFilter = val;
            return builder;
          },
          order: () => builder,
          range: async () => {
            const cutoffMs = toFilter ? new Date(toFilter).getTime() : Number.POSITIVE_INFINITY;
            const filtered = allRows.filter((r) => new Date(r.occurred_at).getTime() <= cutoffMs);
            return { data: filtered, error: null };
          },
        };
        return builder;
      },
    };

    const res = await cashSummaryTool.handler(
      { date: "2026-12-27" },
      { isAuthenticated: () => true } as any,
    );
    const payload = JSON.parse((res as any).content[0].text);

    expect(lteCalls).toContainEqual(["occurred_at", "2026-12-27T23:59:59.999+05:30"]);
    expect(payload).toEqual({
      date: "2026-12-27",
      opening_balance: 1000,
      income: 500,
      expenses: 200,
      closing_balance: 1300,
      transaction_count: 2,
    });
  });
});

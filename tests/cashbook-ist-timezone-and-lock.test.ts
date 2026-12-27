import { describe, expect, it } from "vitest";
import { isTxLocked, type CashAuditClose } from "@/lib/cash-audit-api";
import { buildDailyCashReport, computeOpeningBalance } from "@/lib/cash-report";
import type { CashTxRow } from "@/lib/cash-api";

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

describe("CashBook IST timezone bucketing and lock consistency", () => {
  it("locks evening IST transactions (23:30 IST) on closed_through_date without double-offsetting UTC", () => {
    const close = makeClose("2026-12-26");
    // 2026-12-26T18:00:00Z === 2026-12-26 23:30 IST
    expect(isTxLocked("2026-12-26T18:00:00Z", close)).toBe(true);
    // 2026-12-26T19:00:00Z === 2026-12-27 00:30 IST
    expect(isTxLocked("2026-12-26T19:00:00Z", close)).toBe(false);
  });

  it("attributes 00:30 IST (19:00Z prior UTC day) to the IST calendar day in buildDailyCashReport and computeOpeningBalance", () => {
    const txs: CashTxRow[] = [
      // 2026-12-26T18:00:00Z === 2026-12-26 23:30 IST (prior day)
      makeTx("tx-1", "2026-12-26T18:00:00Z", "collection", 1000),
      // 2026-12-26T19:00:00Z === 2026-12-27 00:30 IST (target day)
      makeTx("tx-2", "2026-12-26T19:00:00Z", "collection", 500),
    ];

    const dec27Ist = new Date("2026-12-27T06:00:00Z"); // 11:30 IST on 2026-12-27
    const opening = computeOpeningBalance(txs, dec27Ist);
    expect(opening).toBe(1000);

    const report = buildDailyCashReport(txs, dec27Ist, opening);
    expect(report).toContain("₹1,000");
    expect(report).toContain("₹500 - QA Guest");
    expect(report).toContain("₹1,500");
  });
});

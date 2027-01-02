import { describe, expect, it } from "vitest";
import { listAllBookingPayments } from "../src/routes/_authenticated/payments-reports";

function createMockSupabase(mainRows: any[], flaggedRows: any[]) {
  const eqCalls: Array<{ col: string; val: any }> = [];
  const ranges: Array<[number, number]> = [];

  const from = () => {
    let isFlaggedQuery = false;
    const chain: any = {
      select: () => chain,
      eq: (col: string, val: any) => {
        eqCalls.push({ col, val });
        return chain;
      },
      is: (col: string) => {
        if (col === "ocr_flag_cleared_at") isFlaggedQuery = true;
        return chain;
      },
      or: () => {
        isFlaggedQuery = true;
        return chain;
      },
      order: () => chain,
      range: (from: number, to: number) => {
        ranges.push([from, to]);
        const src = isFlaggedQuery ? flaggedRows : mainRows;
        return Promise.resolve({ data: src.slice(from, to + 1), error: null });
      },
      then: (resolve: any) =>
        resolve({ data: isFlaggedQuery ? flaggedRows : mainRows, error: null }),
    };
    return chain;
  };

  return { client: { from }, eqCalls, ranges };
}

describe("Payments Reports Flagged Audit Visibility", () => {
  it('handles propertyId="all" without filtering bookings.property_id="all" and merges uncleared flagged payments past row 1000', async () => {
    const recentRow = { id: "p-recent", occurred_at: "2026-12-19T10:00:00Z", amount: 3000 };
    const oldFlaggedRow = {
      id: "p-hexb-969aeb",
      occurred_at: "2024-12-10T09:00:00Z",
      amount: 4500,
      ocr_payee_unverified: true,
      ocr_flag_cleared_at: null,
    };

    const { client, eqCalls, ranges } = createMockSupabase([recentRow], [oldFlaggedRow]);
    const rows = await listAllBookingPayments("all", client);

    expect(eqCalls.some((c) => c.col === "bookings.property_id")).toBe(false);
    expect(ranges.some(([from, to]) => from === 0 && to >= 499)).toBe(true);
    expect(rows.map((r) => r.id)).toEqual(["p-recent", "p-hexb-969aeb"]);
  });

  it("applies bookings.property_id filter when a specific property is selected", async () => {
    const { client, eqCalls } = createMockSupabase([], []);
    await listAllBookingPayments("hotel-excella", client);

    expect(eqCalls).toEqual([
      { col: "bookings.property_id", val: "hotel-excella" },
      { col: "bookings.property_id", val: "hotel-excella" },
    ]);
  });
});

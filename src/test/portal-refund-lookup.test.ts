import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  PORTAL_LOOKUP_ALLOWED_STATUSES,
  executeLookupPortalToken,
  summarizePortalRefunds,
} from "@/lib/portal.functions";

function makeLookupMockDb(bookings: any[]) {
  const ilikeCols: string[] = [];
  let inStatuses: string[] = [];

  const db: any = {
    from: (table: string) => {
      if (table === "booking_tokens") {
        return {
          select: () => ({
            eq: () => ({
              is: () => ({
                order: () => ({
                  limit: () => ({
                    maybeSingle: async () => ({
                      data: { token: "tok_existing_123456", expires_at: null, revoked_at: null },
                      error: null,
                    }),
                  }),
                }),
              }),
            }),
          }),
        };
      }
      if (table === "bookings") {
        const state: { col?: string; val?: string } = {};
        const builder: any = {
          select: () => builder,
          in: (_col: string, vals: string[]) => {
            inStatuses = vals;
            return builder;
          },
          is: () => builder,
          ilike: (col: string, val: string) => {
            ilikeCols.push(col);
            state.col = col;
            state.val = val;
            return builder;
          },
          order: () => builder,
          limit: () => ({
            maybeSingle: async () => {
              const filtered = bookings.filter((b) => {
                if (!inStatuses.includes(b.status)) return false;
                if (state.col === "booking_reference") {
                  return String(b.booking_reference).toUpperCase() === String(state.val).toUpperCase();
                }
                return false;
              });
              return { data: filtered[0] ?? null, error: null };
            },
            then: (res: any) => {
              const filtered = bookings.filter((b) => inStatuses.includes(b.status));
              return Promise.resolve({ data: filtered, error: null }).then(res);
            },
          }),
        };
        return builder;
      }
      return {};
    },
    __ilikeCols: ilikeCols,
  };
  return db;
}

describe("Portal Self-Service Booking & Refund Lookup", () => {
  it("allows active, Cancelled, and Checked-Out stays by reference and phone, and excludes No-Show", async () => {
    expect(PORTAL_LOOKUP_ALLOWED_STATUSES).toContain("Cancelled");
    expect(PORTAL_LOOKUP_ALLOWED_STATUSES).toContain("Checked-Out");
    expect(PORTAL_LOOKUP_ALLOWED_STATUSES).not.toContain("No-Show");

    const db = makeLookupMockDb([
      { id: "b-act", booking_reference: "HEXB-1001", phone: "+919876543210", status: "Confirmed" },
      { id: "b-can", booking_reference: "HEXB-1002", phone: "+919876543211", status: "Cancelled" },
      { id: "b-out", booking_reference: "HEXB-1003", phone: "+919876543212", status: "Checked-Out" },
      { id: "b-ns", booking_reference: "HEXB-1004", phone: "+919876543213", status: "No-Show" },
    ]);

    const resCan = await executeLookupPortalToken(db, { query: "HEXB-1002" });
    expect(resCan.token).toBeTruthy();

    const resOut = await executeLookupPortalToken(db, { query: "9876543212" });
    expect(resOut.token).toBeTruthy();

    await expect(executeLookupPortalToken(db, { query: "HEXB-1004" })).rejects.toThrow(
      /could not find a booking/i,
    );
    await expect(executeLookupPortalToken(db, { query: "9876543213" })).rejects.toThrow(
      /could not find a booking/i,
    );
  });

  it("rejects broad guest-name queries for guest privacy", async () => {
    const db = makeLookupMockDb([
      { id: "b-1", booking_reference: "HEXB-1001", guest_name: "Ravi Kumar", phone: "+919876543210", status: "Confirmed" },
    ]);

    await expect(executeLookupPortalToken(db, { query: "Ravi Kumar" })).rejects.toThrow(
      /could not find a booking/i,
    );
    expect(db.__ilikeCols).not.toContain("guest_name");
  });

  it("summarizes refund status (Processed / Pending / None) without internal staff fields", () => {
    const processed = summarizePortalRefunds(
      [
        {
          amount: 1500,
          is_refund: true,
          payment_mode: "UPI",
          utr: "UTR123456",
          occurred_at: "2026-12-24T10:00:00.000Z",
          notes: "INTERNAL STAFF NOTE",
          collected_by: "staff-uuid",
        } as any,
      ],
      { isCancelled: true, balanceDue: 0, advancePaid: 1500, payable: 1500 },
    );
    expect(processed.status).toBe("Processed");
    expect(processed.totalRefunded).toBe(1500);
    expect(processed.entries).toEqual([
      { amount: 1500, mode: "UPI", reference: "UTR123456", timestamp: "2026-12-24T10:00:00.000Z" },
    ]);
    expect(JSON.stringify(processed)).not.toContain("INTERNAL STAFF NOTE");
    expect(JSON.stringify(processed)).not.toContain("staff-uuid");

    const pending = summarizePortalRefunds([], {
      isCancelled: true,
      balanceDue: 0,
      advancePaid: 2000,
      payable: 2000,
    });
    expect(pending.status).toBe("Pending");

    const none = summarizePortalRefunds([], {
      isCancelled: true,
      balanceDue: 0,
      advancePaid: 0,
      payable: 2000,
    });
    expect(none.status).toBe("None");
    expect(none.remainingRefundable).toBe(0);
  });

  it("handles no refund, partial refund, full refund, remaining refundable balance, overpayment, and normal advance scenarios (DEF-CDX-238)", () => {
    // 1. No refund on cancelled booking with ₹2,000 advance
    const noRefundCancelled = summarizePortalRefunds(
      [{ amount: 2000, is_refund: false, payment_mode: "UPI" }],
      { isCancelled: true, balanceDue: 0, advancePaid: 2000, payable: 2000 },
    );
    expect(noRefundCancelled.status).toBe("Pending");
    expect(noRefundCancelled.totalRefunded).toBe(0);
    expect(noRefundCancelled.remainingRefundable).toBe(2000);

    // 2. Partial refund on cancelled booking (₹1,000 refunded out of ₹2,000 advance -> ₹1,000 still owed)
    const partialRefundCancelled = summarizePortalRefunds(
      [
        { amount: 2000, is_refund: false, payment_mode: "UPI" },
        { amount: 1000, is_refund: true, payment_mode: "UPI", utr: "UTR_PART_1" },
      ],
      { isCancelled: true, balanceDue: 0, advancePaid: 1000, payable: 2000 },
    );
    expect(partialRefundCancelled.status).toBe("Pending");
    expect(partialRefundCancelled.totalRefunded).toBe(1000);
    expect(partialRefundCancelled.remainingRefundable).toBe(1000);
    expect(partialRefundCancelled.entries).toHaveLength(1);

    // 3. Full refund on cancelled booking (two ₹1,000 refunds = ₹2,000 total)
    const fullRefundCancelled = summarizePortalRefunds(
      [
        { amount: 2000, is_refund: false, payment_mode: "UPI" },
        { amount: 1000, is_refund: true, payment_mode: "UPI", utr: "UTR_PART_1" },
        { amount: 1000, is_refund: true, payment_mode: "UPI", utr: "UTR_PART_2" },
      ],
      { isCancelled: true, balanceDue: 0, advancePaid: 0, payable: 2000 },
    );
    expect(fullRefundCancelled.status).toBe("Processed");
    expect(fullRefundCancelled.totalRefunded).toBe(2000);
    expect(fullRefundCancelled.remainingRefundable).toBe(0);
    expect(fullRefundCancelled.entries).toHaveLength(2);

    // 4. Overpayment on active booking: ₹2,000 paid against ₹1,500 payable (₹500 overpaid)
    const overpaidPending = summarizePortalRefunds(
      [{ amount: 2000, is_refund: false, payment_mode: "Card" }],
      { isCancelled: false, balanceDue: 0, advancePaid: 2000, payable: 1500 },
    );
    expect(overpaidPending.status).toBe("Pending");
    expect(overpaidPending.remainingRefundable).toBe(500);

    // 5. Partial overpayment refund: ₹200 refunded out of ₹500 overpayment (₹300 still refundable)
    const overpaidPartial = summarizePortalRefunds(
      [
        { amount: 2000, is_refund: false, payment_mode: "Card" },
        { amount: 200, is_refund: true, payment_mode: "Card", utr: "UTR_OVP_1" },
      ],
      { isCancelled: false, balanceDue: 0, advancePaid: 1800, payable: 1500 },
    );
    expect(overpaidPartial.status).toBe("Pending");
    expect(overpaidPartial.totalRefunded).toBe(200);
    expect(overpaidPartial.remainingRefundable).toBe(300);

    // 6. Full overpayment refund: ₹500 refunded -> netPaid equals ₹1,500 payable
    const overpaidFull = summarizePortalRefunds(
      [
        { amount: 2000, is_refund: false, payment_mode: "Card" },
        { amount: 500, is_refund: true, payment_mode: "Card", utr: "UTR_OVP_FULL" },
      ],
      { isCancelled: false, balanceDue: 0, advancePaid: 1500, payable: 1500 },
    );
    expect(overpaidFull.status).toBe("Processed");
    expect(overpaidFull.totalRefunded).toBe(500);
    expect(overpaidFull.remainingRefundable).toBe(0);

    // 7. Normal advance payment on active booking (₹1,000 paid against ₹2,000 payable)
    const normalAdvance = summarizePortalRefunds(
      [{ amount: 1000, is_refund: false, payment_mode: "UPI" }],
      { isCancelled: false, balanceDue: 1000, advancePaid: 1000, payable: 2000 },
    );
    expect(normalAdvance.status).toBe("None");
    expect(normalAdvance.totalRefunded).toBe(0);
    expect(normalAdvance.remainingRefundable).toBe(0);
  });

  it("hides payment/check-in CTAs on Cancelled/Checked-Out portal views and deduplicates Food Orders actions", () => {
    const portalTokenSrc = readFileSync(resolve(process.cwd(), "src/routes/portal.$token.tsx"), "utf8");
    expect(portalTokenSrc).toContain('data-testid="portal-refund-status"');
    expect(portalTokenSrc).toContain('!isCancelled && b.status !== "Checked-Out"');

    const foodSrc = readFileSync(
      resolve(process.cwd(), "src/routes/_authenticated/operations.food-orders.tsx"),
      "utf8",
    );
    const matches = foodSrc.match(/<FoodOrderNotificationActions\b/g) ?? [];
    expect(matches).toHaveLength(1);
  });
});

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

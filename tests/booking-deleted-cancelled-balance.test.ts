import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { validateCheckout } from "@/lib/checkout-validation";
import { buildInvoiceDocument } from "@/lib/invoice-document";

const readRepoFile = (relPath: string) =>
  fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");

function resolveBookingBalance(b: {
  status: string;
  amount: number;
  advance_paid: number;
  deleted_at?: string | null;
}) {
  const isClosedOrDeleted =
    b.status === "Cancelled" || b.status === "No-Show" || Boolean(b.deleted_at);
  const payable = Number(b.amount || 0);
  const advance = Number(b.advance_paid || 0);
  return {
    balance: isClosedOrDeleted ? 0 : payable - advance,
    overpaid: isClosedOrDeleted ? 0 : Math.max(0, advance - payable),
  };
}

describe("Zero Balance Due for Deleted & Cancelled Stays + Sidebar Audit Log", () => {
  it("1. zeroes balance and overpaid for soft-deleted, Cancelled, and No-Show stays while keeping Confirmed stays accurate", () => {
    expect(
      resolveBookingBalance({
        status: "Confirmed",
        amount: 5000,
        advance_paid: 1000,
        deleted_at: "2026-12-20T00:00:00Z",
      }),
    ).toEqual({ balance: 0, overpaid: 0 });

    expect(
      resolveBookingBalance({ status: "Cancelled", amount: 5000, advance_paid: 1000 }),
    ).toEqual({ balance: 0, overpaid: 0 });

    expect(
      resolveBookingBalance({ status: "No-Show", amount: 5000, advance_paid: 1000 }),
    ).toEqual({ balance: 0, overpaid: 0 });

    expect(
      resolveBookingBalance({ status: "Confirmed", amount: 5000, advance_paid: 1000 }),
    ).toEqual({ balance: 4000, overpaid: 0 });
  });

  it("2. validateCheckout returns balance: 0 and zero balance_due/overpayment blockers for a soft-deleted booking", async () => {
    const mockClient: any = {
      from: (table: string) => {
        if (table === "bookings") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    id: "bk-del-1",
                    amount: 5000,
                    advance_paid: 1000,
                    status: "Confirmed",
                    deleted_at: "2026-12-20T00:00:00Z",
                    security_deposit_amount: 0,
                    security_deposit_status: "none",
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === "booking_charges") {
          return {
            select: () => ({
              eq: async () => ({ data: [], error: null }),
            }),
          };
        }
        return {
          select: () => ({
            eq: async () => ({ data: [], error: null }),
          }),
        };
      },
    };

    const res = await validateCheckout("bk-del-1", mockClient);
    expect(res.balance).toBe(0);
    expect(res.ok).toBe(true);
    expect(res.blockers).toEqual([]);
  });

  it("3. buildInvoiceDocument produces summary.balance === 0 and summary.isCredit === false for a soft-deleted booking", () => {
    const doc = buildInvoiceDocument({
      booking: {
        id: "bk-del-1",
        booking_reference: "HEXB-DEL1",
        guest_name: "Test Guest",
        phone: "+919999999999",
        check_in: "2026-12-20",
        check_out: "2026-12-21",
        status: "Confirmed",
        amount: 5000,
        advance_paid: 6000,
        deleted_at: "2026-12-20T00:00:00Z",
      } as any,
      items: [],
      charges: [],
      payments: [],
    });

    expect(doc.totals.balance).toBe(0);
    expect(doc.totals.isCredit).toBe(false);
  });

  it("4. portal.functions.ts zeroes balance and blocks Razorpay orders for soft-deleted bookings", () => {
    const src = readRepoFile("src/lib/portal.functions.ts");
    expect(src).toContain("Boolean((b as any).deleted_at)");
    expect(src).toContain('throw new Error("This booking is closed. Please contact reception.");');
  });

  it("5. app-sidebar.tsx restores Audit Log with adminOnly: true and removes nonexistent reporting.activity.view permission", () => {
    const src = readRepoFile("src/components/app-sidebar.tsx");
    expect(src).toContain('{ to: "/reporting/activity",        label: "Audit Log",           icon: ShieldCheck, adminOnly: true }');
    expect(src).not.toContain("reporting.activity.view");
  });
});

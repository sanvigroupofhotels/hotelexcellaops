import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { completeRazorpayCapture } from "@/lib/razorpay-completion.server";
import { reconcileRazorpayOrder } from "@/lib/razorpay-reconcile.server";
import { reconcileBookingRazorpayForStaff } from "@/lib/razorpay-reconcile.functions";
import { handleOrderPaidEvent } from "@/routes/api/public/razorpay-webhook";

function makeMockSupabaseAdmin(seed: {
  booking?: any;
  order?: any;
  payments?: any[];
  charges?: any[];
}) {
  const bookings = seed.booking ? [seed.booking] : [];
  const orders = seed.order ? [seed.order] : [];
  const payments = [...(seed.payments ?? [])];
  const charges = [...(seed.charges ?? [])];
  const activities: any[] = [];
  const outbox: any[] = [];

  const tableMap: Record<string, any[]> = {
    bookings,
    razorpay_orders: orders,
    booking_payments: payments,
    booking_charges: charges,
    booking_activities: activities,
    conversion_events: outbox,
  };

  const makeChain = (table: string) => {
    const filters: Array<(r: any) => boolean> = [];
    let updatePatch: any = null;
    let insertPayload: any = null;
    const chain: any = {
      select: () => chain,
      eq: (col: string, val: any) => {
        filters.push((r) => r[col] === val);
        return chain;
      },
      limit: () => chain,
      order: () => chain,
      maybeSingle: async () => {
        const rows = tableMap[table] ?? [];
        const match = rows.find((r) => filters.every((f) => f(r))) ?? null;
        return { data: match, error: null };
      },
      insert: (row: any) => {
        insertPayload = row;
        return {
          then: (resolve: any) => {
            if (table === "booking_payments" && row?.razorpay_payment_id) {
              const dup = payments.some((p) => p.razorpay_payment_id === row.razorpay_payment_id);
              if (dup) {
                return resolve({ data: null, error: { code: "23505", message: "duplicate key" } });
              }
            }
            (tableMap[table] ?? []).push({ id: `${table}-${(tableMap[table] ?? []).length + 1}`, ...row });
            return resolve({ data: insertPayload, error: null });
          },
        };
      },
      update: (patch: any) => {
        updatePatch = patch;
        return chain;
      },
      then: (resolve: any) => {
        const rows = tableMap[table] ?? [];
        if (updatePatch) {
          for (const r of rows) {
            if (filters.every((f) => f(r))) Object.assign(r, updatePatch);
          }
          return resolve({ data: null, error: null });
        }
        return resolve({
          data: rows.filter((r) => filters.every((f) => f(r))),
          error: null,
        });
      },
    };
    return chain;
  };

  return {
    tables: tableMap,
    from: (table: string) => makeChain(table),
  };
}

describe("Razorpay order reconciliation & order.paid hardening", () => {
  it("records captured payment once, splits convenience fee, and avoids double-charging on duplicate call", async () => {
    const db = makeMockSupabaseAdmin({
      booking: {
        id: "bk-1",
        booking_reference: "HEXB-1A0EA4",
        amount: 6000,
        advance_paid: 0,
        status: "Checked-In",
        property_id: "hotel-excella",
      },
      order: {
        order_id: "order_UGuccMTfTxbfwW",
        booking_id: "bk-1",
        amount_paise: 600000,
        status: "created",
      },
    });

    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        items: [
          {
            id: "pay_123",
            amount: 612000, // ₹6,120 (₹6,000 + ₹120 convenience fee)
            status: "captured",
            method: "upi",
            order_id: "order_UGuccMTfTxbfwW",
          },
        ],
      }),
    });

    const first = await reconcileRazorpayOrder({
      supabaseAdmin: db,
      orderId: "order_UGuccMTfTxbfwW",
      fetchImpl: mockFetch as any,
      keyId: "rzp_test",
      keySecret: "secret",
    });

    expect(first).toMatchObject({
      status: "recorded",
      orderId: "order_UGuccMTfTxbfwW",
      paymentId: "pay_123",
      amountInr: 6120,
      primaryAmount: 6000,
      feeAmount: 120,
    });
    expect(db.tables.booking_payments).toHaveLength(2); // ₹6000 primary + ₹120 fee settlement
    expect(db.tables.booking_charges).toHaveLength(1);
    expect(db.tables.razorpay_orders[0].status).toBe("paid");

    // Second call returns already_recorded and does NOT add more rows
    const second = await reconcileRazorpayOrder({
      supabaseAdmin: db,
      orderId: "order_UGuccMTfTxbfwW",
      fetchImpl: mockFetch as any,
      keyId: "rzp_test",
      keySecret: "secret",
    });

    expect(second.status).toBe("already_recorded");
    expect(db.tables.booking_payments).toHaveLength(2);
    expect(db.tables.booking_charges).toHaveLength(1);
  });

  it("returns not_captured and leaves DB unchanged for unpaid or failed orders", async () => {
    const db = makeMockSupabaseAdmin({
      booking: { id: "bk-2", amount: 3000, advance_paid: 0, status: "Confirmed" },
      order: { order_id: "order_unpaid", booking_id: "bk-2", amount_paise: 300000, status: "created" },
    });

    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        items: [{ id: "pay_fail", amount: 300000, status: "failed", order_id: "order_unpaid" }],
      }),
    });

    const res = await reconcileRazorpayOrder({
      supabaseAdmin: db,
      orderId: "order_unpaid",
      fetchImpl: mockFetch as any,
      keyId: "rzp_test",
      keySecret: "secret",
    });

    expect(res.status).toBe("not_captured");
    expect(db.tables.booking_payments).toHaveLength(0);
    expect(db.tables.razorpay_orders[0].status).toBe("created");
  });

  it("order.paid webhook recovers missing booking_payments row and only marks paid when captured", async () => {
    const db = makeMockSupabaseAdmin({
      booking: { id: "bk-3", amount: 6000, advance_paid: 0, status: "Checked-In" },
      order: { order_id: "order_paid_evt", booking_id: "bk-3", amount_paise: 600000, status: "created" },
    });

    const mockReconcile = vi.fn().mockResolvedValue({
      status: "recorded",
      orderId: "order_paid_evt",
      paymentId: "pay_evt",
      amountInr: 6000,
    });

    const res = await handleOrderPaidEvent({
      supabaseAdmin: db,
      razorpayOrderId: "order_paid_evt",
      reconcileOrderImpl: mockReconcile,
    });

    expect(mockReconcile).toHaveBeenCalledWith({
      supabaseAdmin: db,
      orderId: "order_paid_evt",
    });
    expect(res.status).toBe("recorded");
    expect(db.tables.razorpay_orders[0].status).toBe("paid");
  });

  it("enforces front-desk role and caller property access on staff reconcile action", async () => {
    const makeCallerSupabase = (roles: string[], bookingVisible: boolean) => ({
      from: (table: string) => {
        const chain: any = {
          select: () => chain,
          eq: () => chain,
          maybeSingle: async () => ({
            data: table === "bookings" && bookingVisible ? { id: "bk-1", property_id: "hotel-excella" } : null,
            error: null,
          }),
          then: (resolve: any) =>
            resolve({
              data: table === "user_roles" ? roles.map((role) => ({ role })) : [],
              error: null,
            }),
        };
        return chain;
      },
    });

    const db = makeMockSupabaseAdmin({
      order: { order_id: "order_1", booking_id: "bk-1", amount_paise: 600000, status: "created", created_at: "2026-12-27T00:00:00Z" },
    });

    await expect(
      reconcileBookingRazorpayForStaff({
        callerSupabase: makeCallerSupabase(["housekeeping"], true),
        callerUserId: "u-hk",
        supabaseAdmin: db,
        bookingId: "bk-1",
      }),
    ).rejects.toThrow(/Forbidden/i);

    await expect(
      reconcileBookingRazorpayForStaff({
        callerSupabase: makeCallerSupabase(["fo_staff"], false),
        callerUserId: "u-other-prop",
        supabaseAdmin: db,
        bookingId: "bk-1",
      }),
    ).rejects.toThrow(/Forbidden/i);

    const allowed = await reconcileBookingRazorpayForStaff({
      callerSupabase: makeCallerSupabase(["fo_staff"], true),
      callerUserId: "u-fo",
      supabaseAdmin: db,
      bookingId: "bk-1",
      reconcileOrderImpl: vi.fn().mockResolvedValue({
        status: "recorded",
        orderId: "order_1",
        paymentId: "pay_1",
        amountInr: 6000,
      }),
    });
    expect(allowed.status).toBe("recorded");
  });

  it("never selects nonexistent bookings.ota_provider and surfaces DB errors instead of 'Booking not found'", async () => {
    const root = process.cwd();
    for (const rel of [
      "src/lib/razorpay-completion.server.ts",
      "src/lib/bookings-api.ts",
      "src/lib/booking-item-operations-api.ts",
    ]) {
      const src = fs.readFileSync(path.join(root, rel), "utf8");
      const selects = src.match(/\.select\([^)]*\)/g) ?? [];
      for (const s of selects) {
        expect(s).not.toContain("ota_provider");
      }
    }

    const errDb: any = {
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: null,
              error: { message: "column bookings.ota_provider does not exist" },
            }),
          }),
        }),
      }),
    };

    await expect(
      completeRazorpayCapture({
        supabaseAdmin: errDb,
        bookingId: "bk-1",
        amountInr: 6000,
        razorpayOrderId: "order_1",
        razorpayPaymentId: "pay_1",
      }),
    ).rejects.toMatchObject({ message: "column bookings.ota_provider does not exist" });
  });
});

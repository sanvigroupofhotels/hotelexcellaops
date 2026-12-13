import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { buildKitchenKotMessage } from "@/lib/food-ordering-core";
import {
  settleVendorWithExpenseServer,
  VENDOR_EXPENSE_CATEGORY,
  VENDOR_EXPENSE_ITR_HEAD,
} from "@/lib/food-ordering-server";
import { computeMonthlyGstSummary, isPaidDirectFoodOrder } from "@/lib/finance/gst-engine";
import { computeItrPnlReport } from "@/lib/finance/itr-engine";

const REPO_ROOT = path.resolve(__dirname, "../..");

describe("Kitchen Batch 4A: Migration 0066, Atomic UPI/Bank Settlement, Walk-In GST/P&L & Kitchen Shield", () => {
  it("1. Migration 0066 defines KOT status rollup trigger, settle_vendor_with_expense RPC, guest_phone & notifications RLS", () => {
    const sqlPath = path.join(REPO_ROOT, "drizzle/migrations/0066_kitchen_batch4a_status_and_settlement.sql");
    expect(fs.existsSync(sqlPath)).toBe(true);
    const sql = fs.readFileSync(sqlPath, "utf8");

    expect(sql).toContain("trg_sync_food_order_status_from_kots");
    expect(sql).toContain("sync_food_order_status_from_kots");
    expect(sql).toContain("delivered_at");
    expect(sql).toContain("settle_vendor_with_expense");
    expect(sql).toContain("guest_phone");
    expect(sql).toContain("Restrict hotel notifications from kitchen role");

    const journal = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, "drizzle/migrations/meta/_journal.json"), "utf8"),
    );
    const entry66 = journal.entries.find((e: { idx: number; tag: string }) => e.idx === 66);
    expect(entry66).toBeDefined();
    expect(entry66.tag).toBe("0066_kitchen_batch4a_status_and_settlement");
  });

  it("2. settleVendorWithExpenseServer invokes atomic RPC with Kitchen Purchases & UTR reference and validates inputs", async () => {
    const rpcMock = vi.fn().mockResolvedValue({
      data: {
        settlement: { id: "set-4a-1", amount_paid: 840, payment_reference: "UTR-4A-999" },
        finance_expense_id: "exp-4a-1",
      },
      error: null,
    });

    const out = await settleVendorWithExpenseServer(
      { rpc: rpcMock },
      {
        propertyId: "hotel-excella",
        kitchenId: "11111111-1111-4111-8111-111111111111",
        kotIds: ["22222222-2222-4222-8222-222222222222"],
        amountPaid: 840,
        paymentMode: "UPI",
        paymentReference: "UTR-4A-999",
        staffName: "Reception Desk",
        occurredAt: "2026-12-12",
      },
    );

    expect(out.settlement.id).toBe("set-4a-1");
    expect(out.financeExpenseId).toBe("exp-4a-1");
    expect(out.cashTxId).toBeNull();
    expect(rpcMock).toHaveBeenCalledWith(
      "settle_vendor_with_expense",
      expect.objectContaining({
        p_payment_mode: "UPI",
        p_payment_reference: "UTR-4A-999",
        p_category_name: VENDOR_EXPENSE_CATEGORY,
        p_itr_head: VENDOR_EXPENSE_ITR_HEAD,
        p_amount_paid: 840,
      }),
    );

    await expect(
      settleVendorWithExpenseServer(
        { rpc: rpcMock },
        {
          propertyId: "hotel-excella",
          kitchenId: "11111111-1111-4111-8111-111111111111",
          kotIds: ["22222222-2222-4222-8222-222222222222"],
          amountPaid: 840,
          paymentMode: "UPI",
          paymentReference: "   ",
        },
      ),
    ).rejects.toThrow(/UTR/i);
  });

  it("3. Walk-in paid_direct orders skip Cashbook for UPI/Card, block folio posting, and report under SAC 996331 in GST & P&L", () => {
    const apiSrc = fs.readFileSync(path.join(REPO_ROOT, "src/lib/food-ordering-api.ts"), "utf8");
    expect(apiSrc).toContain('if (input.mode === "Cash")');
    expect(apiSrc).toContain('order.status === "paid_direct" || order.paid_direct === true');

    expect(isPaidDirectFoodOrder({ id: "o1", status: "paid_direct", paid_direct: true, folio_charge_id: null })).toBe(true);
    expect(isPaidDirectFoodOrder({ id: "o2", status: "cancelled", paid_direct: true, folio_charge_id: null })).toBe(false);
    expect(isPaidDirectFoodOrder({ id: "o3", status: "delivered", paid_direct: false, folio_charge_id: "chg-1" })).toBe(false);

    // 56th GST Council revision: both 996311 (Room) and 996331 (Food) at 5% GST, distinct SAC buckets
    const gst = computeMonthlyGstSummary({
      periodMonth: "2026-12",
      recognitionBasis: "checkout",
      property: { id: "hotel-excella" },
      bookings: [
        {
          id: "bk-1",
          booking_reference: "HEXB-1",
          property_id: "hotel-excella",
          guest_name: "Room Guest",
          status: "Checked-Out",
          check_in: "2026-12-10",
          check_out: "2026-12-11",
          amount: 2100,
          taxes: 100,
          tax_rate: 0.05,
          discount: 0,
        } as any,
      ],
      foodOrders: [
        {
          id: "fo-walkin-1",
          property_id: "hotel-excella",
          order_reference: "FO-W1",
          status: "paid_direct",
          paid_direct: true,
          subtotal: 1000,
          tax_rate: 0.05,
          taxes: 50,
          total: 1050,
          created_at: "2026-12-11T12:00:00.000Z",
        },
      ],
    });

    const sacRoom = gst.sacSummary.find((s) => s.sacCode === "996311");
    const sacFood = gst.sacSummary.find((s) => s.sacCode === "996331");
    expect(sacRoom?.taxableValue).toBe(2000);
    expect(sacRoom?.taxRatePercent).toBe(5);
    expect(sacFood?.taxableValue).toBe(1000);
    expect(sacFood?.cgst).toBe(25);
    expect(sacFood?.sgst).toBe(25);
    expect(sacFood?.taxRatePercent).toBe(5);
    expect(gst.gstr3b.outputTaxable).toBe(3000);
    expect(gst.gstr3b.outputCgst).toBe(75);
    expect(gst.gstr3b.outputSgst).toBe(75);

    const pnl = computeItrPnlReport({
      properties: [{ id: "hotel-excella", name: "Hotel Excella" }],
      scope: "single",
      propertyId: "hotel-excella",
      fyStartYear: 2026,
      bookings: [],
      foodOrders: [
        {
          id: "fo-walkin-1",
          property_id: "hotel-excella",
          order_reference: "FO-W1",
          status: "paid_direct",
          paid_direct: true,
          subtotal: 1000,
          tax_rate: 0.05,
          taxes: 50,
          total: 1050,
          created_at: "2026-12-11T12:00:00.000Z",
        },
      ],
    });
    expect(pnl.totals.foodAndChargesRevenueNet).toBe(1000);
    expect(pnl.totals.outputGstCollected).toBe(50);
  });

  it("4. Kitchen KOT cards expose guest mobile (tel: + WhatsApp) while keeping prices hidden and NotificationBell shielded", () => {
    const kotMsg = buildKitchenKotMessage({
      hotelName: "Hotel Excella",
      kitchenName: "Food Magic",
      kitchenType: "third_party",
      kotReference: "EXC-F-100-K1",
      orderReference: "EXC-F-100",
      roomNumber: "204",
      guestName: "Suresh",
      guestPhone: "+919876543210",
      items: [{ quantity: 2, item_name: "Veg Biryani", vendor_line_total: 300 }],
      vendorTotal: 315,
    });
    expect(kotMsg).toContain("Guest Mobile: +919876543210");
    expect(kotMsg).not.toContain("₹");

    const kitchenSrc = fs.readFileSync(path.join(REPO_ROOT, "src/routes/_authenticated/kitchen.tsx"), "utf8");
    expect(kitchenSrc).toContain("kot.guest_phone");
    expect(kitchenSrc).toContain("tel:+");
    expect(kitchenSrc).toContain("https://wa.me/");

    const bellSrc = fs.readFileSync(path.join(REPO_ROOT, "src/components/notification-bell.tsx"), "utf8");
    expect(bellSrc).toContain("if (isKitchen) return null;");
  });
});

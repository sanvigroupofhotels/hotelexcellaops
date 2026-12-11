import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildThermalKotReceiptModel } from "@/components/kitchen/kot-thermal-receipt";
import {
  buildGuestOrderStatusWhatsAppLink,
  buildGuestOrderStatusWhatsAppMessage,
  buildVendorSettlementSummary,
  type KitchenRow,
  type VendorSettlementRow,
} from "@/lib/food-ordering-core";
import type { KitchenKotWithItems } from "@/lib/food-ordering-api";
import { isWebsiteBridgeAuthorized } from "@/lib/food-ordering-server";

const REPO_ROOT = path.resolve(__dirname, "..");

const IN_HOUSE_KITCHEN: KitchenRow = {
  id: "11111111-1111-1111-1111-111111111111",
  property_id: "hotel-excella",
  name: "Excella In-House Kitchen",
  kitchen_type: "in_house",
  whatsapp_phone: "919900112233",
  vendor_tax_percent: 0,
  vendor_tax_included: true,
  default_margin_percent: 0,
  active: true,
};

const THIRD_PARTY_KITCHEN: KitchenRow = {
  id: "22222222-2222-2222-2222-222222222222",
  property_id: "hotel-excella",
  name: "Royal Spice Partner Kitchen",
  kitchen_type: "third_party",
  whatsapp_phone: "919876543210",
  vendor_tax_percent: 5,
  vendor_tax_included: false,
  default_margin_percent: 25,
  active: true,
};

function makeKot(overrides: Partial<KitchenKotWithItems> = {}): KitchenKotWithItems {
  return {
    id: "kot-1",
    order_id: "ord-1",
    property_id: "hotel-excella",
    kitchen_id: THIRD_PARTY_KITCHEN.id,
    kot_reference: "FO-HEX-1001-K1",
    order_reference: "FO-HEX-1001",
    room_number: "204",
    guest_name: "Anil Sharma",
    order_notes: "Extra raita",
    status: "preparing",
    vendor_subtotal: 400,
    vendor_tax: 20,
    vendor_total: 420,
    guest_subtotal: 540,
    sent_to_kitchen_at: null,
    sent_by_name: null,
    ready_at: null,
    settlement_id: null,
    created_at: "2026-12-11T08:00:00.000Z",
    updated_at: "2026-12-11T08:00:00.000Z",
    kitchen: THIRD_PARTY_KITCHEN,
    items: [
      {
        id: "it-1",
        order_id: "ord-1",
        kot_id: "kot-1",
        menu_item_id: "m-1",
        item_name: "Chicken Biryani",
        category: "Biryani",
        dietary_type: "Non-Veg",
        quantity: 2,
        vendor_unit_price: 200,
        guest_unit_price: 270,
        vendor_line_total: 400,
        guest_line_total: 540,
        notes: "Less spicy",
      },
    ],
    ...overrides,
  };
}

describe("Phase 2.1 — Thermal 80mm / 58mm KOT Receipt Model", () => {
  it("sizes 80mm and 58mm thermal slips and restricts vendor copy to vendor pricing only", () => {
    const kot = makeKot();
    const vendorSlip80 = buildThermalKotReceiptModel({
      kot,
      hotelName: "Hotel Excella",
      paperWidth: "80mm",
      copyType: "vendor",
    });
    expect(vendorSlip80.contentWidthMm).toBe(72);
    expect(vendorSlip80.showVendorPrices).toBe(true);
    expect(vendorSlip80.showHotelTotals).toBe(false);
    expect(vendorSlip80.vendorTotal).toBe(420);
    expect(vendorSlip80.hotelTotal).toBeNull();
    expect(vendorSlip80.items[0].amount).toBe(400);
    expect(vendorSlip80.orderNotes).toBe("Extra raita");

    const slip58 = buildThermalKotReceiptModel({
      kot: makeKot({ kitchen: IN_HOUSE_KITCHEN, kitchen_id: IN_HOUSE_KITCHEN.id }),
      hotelName: "Hotel Excella",
      paperWidth: "58mm",
      copyType: "vendor",
    });
    expect(slip58.contentWidthMm).toBe(48);
    expect(slip58.showVendorPrices).toBe(false);
    expect(slip58.items[0].amount).toBeNull();

    const hotelCopy = buildThermalKotReceiptModel({
      kot,
      hotelName: "Hotel Excella",
      paperWidth: "80mm",
      copyType: "hotel",
      foodTaxRate: 0.05,
    });
    expect(hotelCopy.showHotelTotals).toBe(true);
    expect(hotelCopy.hotelSubtotal).toBe(540);
    expect(hotelCopy.hotelTax).toBe(27);
    expect(hotelCopy.hotelTotal).toBe(567);
  });
});

describe("Phase 2.2 — Third-Party Vendor Settlement Ledger Aggregation", () => {
  it("aggregates sales, hotel margin, paid totals, and excludes settled/cancelled KOTs", () => {
    const settledKot = makeKot({
      id: "kot-settled",
      order_id: "ord-settled",
      vendor_total: 210,
      guest_subtotal: 270,
      settlement_id: "set-1",
      status: "delivered",
    });
    const unsettledKot = makeKot({
      id: "kot-unsettled",
      order_id: "ord-unsettled",
      vendor_total: 420,
      guest_subtotal: 540,
      settlement_id: null,
      status: "ready",
    });
    const cancelledKot = makeKot({
      id: "kot-cancelled",
      order_id: "ord-cancelled",
      vendor_total: 100,
      guest_subtotal: 150,
      settlement_id: null,
      status: "cancelled",
    });
    const inHouseKot = makeKot({
      id: "kot-inhouse",
      order_id: "ord-inhouse",
      kitchen_id: IN_HOUSE_KITCHEN.id,
      kitchen: IN_HOUSE_KITCHEN,
    });
    const pastSettlement: VendorSettlementRow = {
      id: "set-1",
      property_id: "hotel-excella",
      kitchen_id: THIRD_PARTY_KITCHEN.id,
      period_from: "2026-12-01",
      period_to: "2026-12-05",
      kot_count: 1,
      gross_guest_sales: 270,
      hotel_margin_earned: 60,
      vendor_payable_amount: 210,
      amount_paid: 210,
      cash_tx_id: "tx-1",
      staff_id: "staff-1",
      staff_name: "Ravi",
      payment_reference: "UPI-123",
      notes: null,
      created_at: "2026-12-06T10:00:00.000Z",
    };

    const summaries = buildVendorSettlementSummary(
      [IN_HOUSE_KITCHEN, THIRD_PARTY_KITCHEN],
      [settledKot, unsettledKot, cancelledKot, inHouseKot],
      [pastSettlement],
    );

    expect(summaries).toHaveLength(1); // Only third-party kitchens
    const s = summaries[0];
    expect(s.totalOrders).toBe(2);
    expect(s.totalKots).toBe(2);
    expect(s.grossSales).toBe(810); // 270 + 540
    expect(s.vendorPayableTotal).toBe(630); // 210 + 420
    expect(s.hotelMarginEarned).toBe(180); // 810 - 630
    expect(s.totalSettledPaid).toBe(210);
    expect(s.unsettledKots).toHaveLength(1);
    expect(s.unsettledPayable).toBe(420);
  });
});

describe("Phase 2.3 — Automated Guest WhatsApp Status Updates & Privacy", () => {
  it("formats preparing and out-for-delivery WhatsApp alerts cleanly", () => {
    const prepMsg = buildGuestOrderStatusWhatsAppMessage({
      hotelName: "Hotel Excella",
      orderReference: "FO-HEX-201",
      roomNumber: "204",
      guestName: "Sita",
      status: "preparing",
      itemSummary: "2× Butter Naan, 1× Paneer",
    });
    expect(prepMsg).toContain("freshly prepared");
    expect(prepMsg).toContain("Room 204");

    const readyMsg = buildGuestOrderStatusWhatsAppMessage({
      hotelName: "Hotel Excella",
      orderReference: "FO-HEX-201",
      roomNumber: "204",
      guestName: "Sita",
      status: "ready",
    });
    expect(readyMsg).toContain("ready & out for delivery");

    const url = buildGuestOrderStatusWhatsAppLink("+91 98765 43210", readyMsg);
    expect(url.startsWith("https://wa.me/919876543210?text=")).toBe(true);
  });

  it("enforces third-party kitchen guest phone privacy in /kitchen and server generator", () => {
    const kitchenSrc = readFileSync(path.join(REPO_ROOT, "src/routes/_authenticated/kitchen.tsx"), "utf8");
    const serverSrc = readFileSync(path.join(REPO_ROOT, "src/lib/food-ordering-server.ts"), "utf8");

    expect(kitchenSrc).toContain('kot.kitchen?.kitchen_type === "in_house"');
    expect(serverSrc).toContain('!isFrontdesk && kitchenType !== "in_house"');
  });
});

describe("Phase 2.4 — External Website Bridge Auth & Migration 0052 Invariants", () => {
  it("validates standard apikey header against SUPABASE_PUBLISHABLE_KEY or WEBSITE_ORDER_API_KEY", () => {
    const env = {
      SUPABASE_PUBLISHABLE_KEY: "sb_publishable_abc123",
      WEBSITE_ORDER_API_KEY: "web_secret_xyz",
    };

    expect(
      isWebsiteBridgeAuthorized(
        new Request("https://ops.hotelexcella.in/api/public/food-orders", {
          headers: { apikey: "sb_publishable_abc123" },
        }),
        env,
      ),
    ).toBe(true);

    expect(
      isWebsiteBridgeAuthorized(
        new Request("https://ops.hotelexcella.in/api/public/food-orders", {
          headers: { apikey: "web_secret_xyz" },
        }),
        env,
      ),
    ).toBe(true);

    expect(
      isWebsiteBridgeAuthorized(
        new Request("https://ops.hotelexcella.in/api/public/food-orders", {
          headers: { apikey: "wrong-key" },
        }),
        env,
      ),
    ).toBe(false);

    expect(
      isWebsiteBridgeAuthorized(new Request("https://ops.hotelexcella.in/api/public/food-orders"), env),
    ).toBe(false);
  });

  it("checks migration 0052 ledger, grants, RLS policies, and journal entry", () => {
    const sql = readFileSync(
      path.join(REPO_ROOT, "drizzle/migrations/0052_kitchen_vendor_settlements.sql"),
      "utf8",
    );
    const journal = readFileSync(path.join(REPO_ROOT, "drizzle/migrations/meta/_journal.json"), "utf8");

    expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.kitchen_vendor_settlements");
    expect(sql).toContain("settlement_id uuid");
    expect(sql).toContain("external_order_id text");
    expect(sql).toContain("GRANT SELECT, INSERT, UPDATE, DELETE ON public.kitchen_vendor_settlements TO authenticated");
    expect(sql).toContain("can_access_frontdesk_data()");
    expect(sql).toContain("Kitchen Vendor Payout");
    expect(journal).toContain('"0052_kitchen_vendor_settlements"');
  });
});

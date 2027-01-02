import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  adjustKotItemsServer,
  cancelFoodOrderServer,
  generateKotGuestWhatsAppLinkServer,
  getVendorPayoutLedgerServer,
  rejectKotOutOfStockServer,
} from "@/lib/food-ordering-server";
import { assertPortalOrderAmountPolicy } from "@/lib/portal.functions";
import { assertBookingEngineOrderAmountPolicy } from "@/lib/booking-engine.functions";
import { validateManualPaymentPatch } from "@/lib/booking-payments-api";

function makeFoodMockDb(opts: {
  kotPropertyId: string;
  kotKitchenId: string;
  orderPropertyId: string;
}) {
  const kot = {
    id: "kot-1",
    order_id: "order-1",
    property_id: opts.kotPropertyId,
    kitchen_id: opts.kotKitchenId,
    status: "accepted",
    vendor_total: 200,
    guest_total: 250,
  };
  const order = {
    id: "order-1",
    property_id: opts.orderPropertyId,
    order_reference: "FOOD-101",
    status: "accepted",
    phone: "+919876543210",
    guest_name: "Asha",
    room_number: "101",
    booking_id: null,
  };
  return {
    from: (table: string) => {
      const chain: any = {
        select: () => chain,
        eq: () => chain,
        is: () => chain,
        order: () => chain,
        limit: () => chain,
        update: () => chain,
        single: async () => {
          if (table === "food_order_kots") return { data: kot, error: null };
          if (table === "food_orders") return { data: order, error: null };
          if (table === "kitchens") return { data: { id: opts.kotKitchenId, kitchen_type: "in_house", name: "Main Kitchen" }, error: null };
          return { data: null, error: null };
        },
        maybeSingle: async () => ({ data: { id: opts.kotPropertyId, name: "Property" }, error: null }),
        then: (resolve: any) => {
          if (table === "kitchen_vendor_settlements") return resolve({ data: [], error: null });
          if (table === "food_order_kots") return resolve({ data: [kot], error: null });
          if (table === "food_order_items") return resolve({ data: [{ item_name: "Dosa", quantity: 1 }], error: null });
          return resolve({ data: [], error: null });
        },
      };
      return chain;
    },
  };
}

describe("PR B — Food Ordering Authorization & Payment Policy Enforcement", () => {
  it("blocks housekeeping and cross-property fo_staff in generateKotGuestWhatsAppLinkServer", async () => {
    const db = makeFoodMockDb({
      kotPropertyId: "hotel-the-sunrise-inn",
      kotKitchenId: "kit-sunrise",
      orderPropertyId: "hotel-the-sunrise-inn",
    });

    await expect(
      generateKotGuestWhatsAppLinkServer(
        { kotId: "kot-1", stage: "ready", callerRoles: ["housekeeping"], assignedPropertyId: "hotel-the-sunrise-inn" },
        db,
      ),
    ).rejects.toThrow(/Forbidden/);

    await expect(
      generateKotGuestWhatsAppLinkServer(
        { kotId: "kot-1", stage: "ready", callerRoles: ["fo_staff"], assignedPropertyId: "hotel-excella" },
        db,
      ),
    ).rejects.toThrow(/Cross-property/);
  });

  it("enforces property and kitchen scope in getVendorPayoutLedgerServer, cancelFoodOrderServer, adjustKotItemsServer, and rejectKotOutOfStockServer", async () => {
    const db = makeFoodMockDb({
      kotPropertyId: "hotel-the-sunrise-inn",
      kotKitchenId: "kit-sunrise",
      orderPropertyId: "hotel-the-sunrise-inn",
    });

    // Mixed-role (kitchen + fo_staff) without assignedPropertyId must be denied
    await expect(
      getVendorPayoutLedgerServer(
        { propertyId: "all", callerRoles: ["kitchen", "fo_staff"], assignedPropertyId: null, assignedKitchenId: null },
        db,
      ),
    ).rejects.toThrow(/no assigned property/);

    await expect(
      getVendorPayoutLedgerServer(
        { propertyId: "hotel-the-sunrise-inn", callerRoles: ["fo_staff"], assignedPropertyId: "hotel-excella" },
        db,
      ),
    ).rejects.toThrow(/Cross-property/);

    // Mixed-role (kitchen + fo_staff) without assignedPropertyId must be denied
    await expect(
      getVendorPayoutLedgerServer(
        { propertyId: "all", callerRoles: ["kitchen", "fo_staff"], assignedPropertyId: null, assignedKitchenId: null },
        db,
      ),
    ).rejects.toThrow(/no assigned property/);

    await expect(
      getVendorPayoutLedgerServer(
        { callerRoles: ["kitchen"], assignedKitchenId: null },
        db,
      ),
    ).rejects.toThrow(/no assigned kitchen/);

    await expect(
      cancelFoodOrderServer(
        {
          orderId: "order-1",
          isStaffOrAdmin: true,
          callerRoles: ["fo_staff"],
          assignedPropertyId: "hotel-excella",
          reason: "Guest cancelled",
        },
        db,
      ),
    ).rejects.toThrow(/Cross-property/);

    await expect(
      adjustKotItemsServer(
        {
          kotId: "kot-1",
          updates: [{ item_id: "i1", quantity: 1 }],
          callerRoles: ["fo_staff"],
          assignedPropertyId: "hotel-excella",
        },
        db,
      ),
    ).rejects.toThrow(/Cross-property/);

    await expect(
      rejectKotOutOfStockServer(
        {
          kotId: "kot-1",
          reason: "Out of stock",
          callerRoles: ["kitchen"],
          assignedKitchenId: "kit-other",
        },
        db,
      ),
    ).rejects.toThrow(/assigned kitchen/);
  });

  it("enforces allow_full_payment, allow_part_payment, and minimum part payment in Portal & Booking Engine", () => {
    expect(() =>
      assertPortalOrderAmountPolicy({
        intent: "full",
        amountPaise: 50000,
        balancePaise: 100000,
        payablePaise: 100000,
        allowFullPayment: true,
        allowPartPayment: true,
      }),
    ).toThrow("Full payment must cover the full balance due.");

    expect(() =>
      assertPortalOrderAmountPolicy({
        intent: "part",
        amountPaise: 10000,
        balancePaise: 100000,
        payablePaise: 100000,
        allowFullPayment: true,
        allowPartPayment: true,
        partPaymentType: "percent",
        partPaymentValue: 25,
      }),
    ).toThrow("Minimum part payment is ₹250.00.");

    expect(() =>
      assertPortalOrderAmountPolicy({
        intent: "part",
        amountPaise: 30000,
        balancePaise: 100000,
        payablePaise: 100000,
        allowFullPayment: true,
        allowPartPayment: false,
      }),
    ).toThrow("Part payment is not enabled");

    expect(() =>
      assertBookingEngineOrderAmountPolicy({
        intent: "part",
        amount: 100,
        balance: 2000,
        allowFullPayment: true,
        allowPartPayment: true,
        defaultPartPercent: 25,
      }),
    ).toThrow("Minimum part payment is ₹500.");
  });

  it("validates positive amount, mandatory screenshot, and role-permitted payment modes in validateManualPaymentPatch", () => {
    expect(() =>
      validateManualPaymentPatch({
        amount: 0,
        paymentMode: "Cash",
        collectedBy: "Front Desk",
        isRefund: false,
        primaryUserRole: "fo_staff",
        resolvedUserRoles: ["fo_staff"],
        modeRows: [],
      }),
    ).toThrow("Amount must be greater than zero");

    expect(() =>
      validateManualPaymentPatch({
        amount: 500,
        paymentMode: "Custom Admin Mode",
        collectedBy: "Front Desk",
        isRefund: false,
        primaryUserRole: "fo_staff",
        resolvedUserRoles: ["fo_staff"],
        modeRows: [],
      }),
    ).toThrow(/screenshot \/ receipt is mandatory/);

    // Verify caller cannot pass skip_screenshot_check or is_refund to updateBookingPayment
    const apiSrc = readFileSync(resolve(process.cwd(), "src/lib/booking-payments-api.ts"), "utf8");
    const serverMutSrc = readFileSync(resolve(process.cwd(), "src/lib/payment-mutations.functions.ts"), "utf8");
    expect(apiSrc).not.toContain("skipScreenshotCheck: patch.skip_screenshot_check");
    expect(serverMutSrc).toContain("const effectiveIsRefund = Boolean(existing.is_refund);");
    expect(apiSrc).toContain("is_refund: _isRefund");

    const engineSrc = readFileSync(resolve(process.cwd(), "src/lib/booking-engine.functions.ts"), "utf8");
    expect(engineSrc).toContain("if (paySettingErr)");

    expect(() =>
      validateManualPaymentPatch({
        amount: 500,
        paymentMode: "Custom Admin Mode",
        collectedBy: "Front Desk",
        isRefund: false,
        ocrImagePath: "booking-1/proof.png",
        primaryUserRole: "fo_staff",
        resolvedUserRoles: ["fo_staff"],
        modeRows: [
          {
            id: "m1",
            category: "payment_method",
            label: "Custom Admin Mode",
            value: "Custom Admin Mode",
            active: true,
            allowed_roles: ["admin"],
            allowed_user_emails: [],
          } as any,
        ],
      }),
    ).toThrow(/not permitted/);
  });
});

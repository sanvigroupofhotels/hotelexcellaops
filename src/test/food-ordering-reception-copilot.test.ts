import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildGuestToReceptionOrderMessage,
  buildKitchenKotMessage,
  buildKitchenKotWhatsAppLink,
  buildStaffGroupOrderSummaryMessage,
  FOOD_SAC_CODE,
  type KitchenRow,
  type MenuItemRow,
} from "@/lib/food-ordering-core";
import { computeRoundedGuestPrice } from "@/lib/food-ordering-api";
import { parseCopilotOpFromModel } from "@/lib/copilot.functions";

const { mockBooking, mockRooms, supabaseMock } = vi.hoisted(() => {
  const mockBooking = {
    id: "bk-204",
    booking_reference: "HEXB-204",
    guest_name: "Anil Kumar",
    phone: "+919876543210",
    property_id: "hotel-excella",
    status: "Checked-In",
    amount: 5000,
    discount: 0,
    advance_paid: 0,
  };
  const mockRooms = [{ id: "room-204", room_number: "204" }];

  const supabaseMock = {
    from: vi.fn((table: string) => {
      if (table === "rooms") {
        return {
          select: () => ({
            in: () => ({
              eq: async () => ({ data: mockRooms, error: null }),
            }),
          }),
        };
      }
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: mockBooking, error: null }),
          }),
        }),
      };
    }),
  };

  return { mockBooking, mockRooms, supabaseMock };
});

vi.mock("@/integrations/supabase/client", () => ({
  supabase: supabaseMock,
}));

vi.mock("@/lib/bookings-api", () => ({
  getBooking: vi.fn(async () => mockBooking),
  claimSecurityDepositIncidentals: vi.fn(),
  refundSecurityDeposit: vi.fn(),
  setBookingStatus: vi.fn(),
  updateBooking: vi.fn(),
}));

vi.mock("@/lib/booking-items-api", () => ({
  listBookingItems: vi.fn(async () => [
    {
      id: "it-204",
      booking_id: "bk-204",
      assigned_room_id: "room-204",
      item_status: "Checked-In",
      room_type: "Oak Room",
    },
  ]),
  rowToLineItem: (r: any) => r,
}));

vi.mock("@/lib/booking-pricing-sync", () => ({
  refreshAfterBookingMutation: vi.fn(async () => {}),
}));

import { buildFoodOrderPreview, executeStayOp } from "@/lib/copilot-stay-ops";
import { createCanonicalFoodOrderServer } from "@/lib/food-ordering-server";

const KITCHENS: KitchenRow[] = [
  {
    id: "11111111-1111-4111-8111-111111111111",
    property_id: "hotel-excella",
    name: "Excella Beverages",
    kitchen_type: "in_house",
    whatsapp_phone: "919900112233",
    vendor_tax_percent: 0,
    vendor_tax_included: true,
    default_margin_percent: 0,
    active: true,
  },
  {
    id: "22222222-2222-4222-8222-222222222222",
    property_id: "hotel-excella",
    name: "Food Magic",
    kitchen_type: "third_party",
    whatsapp_phone: "919888777666",
    vendor_tax_percent: 5,
    vendor_tax_included: false,
    default_margin_percent: 25,
    active: true,
  },
];

const MENU_ITEMS: MenuItemRow[] = [
  {
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
    property_id: "hotel-excella",
    kitchen_id: KITCHENS[1].id,
    sort_order: 1,
    dietary_type: "Non-Veg",
    category: "Biryani",
    name: "Chicken Biryani",
    description: "Dum biryani with raita",
    image_url: "",
    in_stock: true,
    vendor_price: 200,
    guest_price: 260,
    pricing_status: "approved",
  },
  {
    id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2",
    property_id: "hotel-excella",
    kitchen_id: KITCHENS[0].id,
    sort_order: 2,
    dietary_type: "Veg",
    category: "Beverages",
    name: "Masala Tea",
    description: "Hot spiced chai",
    image_url: "",
    in_stock: true,
    vendor_price: 30,
    guest_price: 40,
    pricing_status: "approved",
  },
];

describe("Comprehensive Food Ordering Suite — Reception, Copilot, Templates & Margins", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("1. Reception food order creation posts folio charge and splits multi-kitchen zero-price KOTs", async () => {
    const insertedKots: any[] = [];
    const insertedCharges: any[] = [];
    const insertedOrders: any[] = [];

    const db: any = {
      from: (table: string) => {
        const filters: Record<string, any> = {};
        const chain: any = {
          select: () => chain,
          eq: (col: string, val: any) => { filters[col] = val; return chain; },
          in: () => chain,
          is: () => chain,
          lte: () => chain,
          gte: () => chain,
          ilike: () => chain,
          limit: () => chain,
          maybeSingle: async () => {
            if (table === "properties") return { data: { id: "hotel-excella", booking_prefix: "HEXB-", name: "Hotel Excella" }, error: null };
            if (table === "bookings") return { data: mockBooking, error: null };
            if (table === "rooms") return { data: mockRooms[0], error: null };
            if (table === "user_roles") return { data: { user_id: "admin-1" }, error: null };
            return { data: null, error: null };
          },
          then: (res: (v: any) => void) => {
            if (table === "app_settings") return res({ data: [], error: null });
            if (table === "kitchens") return res({ data: KITCHENS, error: null });
            if (table === "menu_items") return res({ data: MENU_ITEMS, error: null });
            return res({ data: [], error: null });
          },
          insert: (payload: any) => {
            if (table === "food_orders") {
              const row = { id: "ord-rec-1", created_at: "2026-12-12T07:00:00Z", ...payload };
              insertedOrders.push(row);
              return { select: () => ({ single: async () => ({ data: row, error: null }) }) };
            }
            if (table === "food_order_kots") {
              const row = { id: `kot-${insertedKots.length + 1}`, ...payload };
              insertedKots.push(row);
              return { select: () => ({ single: async () => ({ data: row, error: null }) }) };
            }
            if (table === "booking_charges") {
              const row = { id: "chg-food-1", ...payload };
              insertedCharges.push(row);
              return { select: () => ({ single: async () => ({ data: row, error: null }) }) };
            }
            return Promise.resolve({ data: payload, error: null });
          },
          update: (patch: any) => ({
            eq: () => ({
              select: () => ({
                single: async () => {
                  Object.assign(insertedOrders[0], patch);
                  return { data: insertedOrders[0], error: null };
                },
              }),
            }),
          }),
        };
        return chain;
      },
    };

    const res = await createCanonicalFoodOrderServer(
      {
        property_id: "hotel-excella",
        guest_name: "Anil Kumar",
        phone: "9876543210",
        room_number: "204",
        booking_reference: "HEXB-204",
        source: "reception",
        items: [
          { menu_item_id: MENU_ITEMS[0].id, quantity: 2 },
          { menu_item_id: MENU_ITEMS[1].id, quantity: 1 },
        ],
      },
      { dbClient: db, todayYmd: "2026-12-12" },
    );

    // Subtotal: (2 * 260) + (1 * 40) = 560, 5% GST = 28, Total = 588
    expect(res.order.source).toBe("reception");
    expect(res.order.subtotal).toBe(560);
    expect(res.order.taxes).toBe(28);
    expect(res.order.total).toBe(588);
    expect(res.order.folio_charge_id).toBe("chg-food-1");
    expect(insertedCharges).toHaveLength(1);
    expect(res.kots).toHaveLength(2); // Split into Food Magic + Excella Beverages KOTs
  });

  it("2. parses Copilot food_order op, builds multi-kitchen preview, and executes folio creation", async () => {
    const parsed = parseCopilotOpFromModel("food_order", {
      room_number: "204",
      items: [
        { name: "chicken biryani", quantity: 2 },
        { name: "tea", quantity: 1 },
      ],
      notes: "Send extra spoons",
    });

    expect(parsed).toEqual({
      kind: "food_order",
      target: "Room 204",
      room_number: "204",
      items: [
        { name: "chicken biryani", quantity: 2 },
        { name: "tea", quantity: 1 },
      ],
      notes: "Send extra spoons",
    });

    const preview = await buildFoodOrderPreview(
      "bk-204",
      {
        roomNumber: "204",
        items: (parsed as any).items,
        notes: "Send extra spoons",
        propertyId: "hotel-excella",
      },
      { kitchens: KITCHENS, menuItems: MENU_ITEMS },
    );

    expect(preview.kind).toBe("food_order");
    if (preview.kind !== "food_order") throw new Error("unexpected kind");
    expect(preview.kotsCount).toBe(2);
    expect(preview.subtotal).toBe(560);
    expect(preview.taxes).toBe(28);
    expect(preview.total).toBe(588);

    const createFoodMock = vi.fn().mockResolvedValue({ order: { id: "ord-cop-1" }, kots: [] });
    const dummyQc = { invalidateQueries: vi.fn() } as any;
    await executeStayOp(
      preview,
      { collectedBy: "Reception", createFoodOrderFn: createFoodMock },
      dummyQc,
    );

    expect(createFoodMock).toHaveBeenCalledWith(
      expect.objectContaining({
        property_id: "hotel-excella",
        room_number: "204",
        booking_reference: "HEXB-204",
        source: "copilot",
        notes: "Send extra spoons",
      }),
    );
  });

  it("3. buildKitchenKotMessage strips all prices and builds clean direct WhatsApp link", () => {
    const msg = buildKitchenKotMessage({
      hotelName: "Hotel Excella",
      kitchenName: "Food Magic",
      kitchenType: "third_party",
      kotReference: "FO-HEX-102-K1",
      orderReference: "FO-HEX-102",
      roomNumber: "204",
      guestName: "Anil Kumar",
      orderTime: "07:30 pm",
      notes: "Extra spicy",
      items: [{ quantity: 2, item_name: "Chicken Biryani", vendor_line_total: 400 }],
      vendorTotal: 420,
    });

    expect(msg).toContain("Order# : FO-HEX-102");
    expect(msg).toContain("Guest : Anil Kumar");
    expect(msg).toContain("Room # : 204");
    expect(msg).toContain("Chicken Biryani x 2");
    expect(msg).toContain("Note: Extra spicy");
    expect(msg).not.toContain("₹");
    expect(msg).not.toContain("400");
    expect(msg).not.toContain("420");

    const waUrl = buildKitchenKotWhatsAppLink("9888777666", msg);
    expect(waUrl.startsWith("https://wa.me/919888777666?text=")).toBe(true);

    const grp = buildStaffGroupOrderSummaryMessage({
      roomNumber: "204",
      guestName: "Anil Kumar",
      phone: "+919876543210",
      items: [{ quantity: 2, item_name: "Chicken Biryani" }],
      total: 588,
      folioPosted: true,
      orderReference: "FO-HEX-102",
    });
    expect(grp).toContain("Order #: FO-HEX-102");
    expect(grp).toContain("Guest: Anil Kumar");
    expect(grp).toContain("Mobile: +919876543210");
    expect(grp).toContain("Room: 204");
    expect(grp).toContain("• Chicken Biryani x 2");
    expect(grp).toContain("Total: ₹588");
  });

  it("4. buildGuestToReceptionOrderMessage uses simplified format without GST/SAC/subtotal boilerplate", () => {
    const msg = buildGuestToReceptionOrderMessage({
      hotelName: "Hotel Excella",
      orderReference: "FO-HEX-204",
      roomNumber: "204",
      guestName: "Anil Kumar",
      phone: "+919876543210",
      items: [
        { quantity: 2, item_name: "Chicken Biryani", guest_unit_price: 220, guest_line_total: 440 },
      ],
      subtotal: 440,
      taxRate: 0.05,
      taxes: 22,
      total: 462,
      folioPosted: true,
    });

    expect(msg).toContain("Order #: FO-HEX-204");
    expect(msg).toContain("Guest: Anil Kumar");
    expect(msg).toContain("Mobile: +919876543210");
    expect(msg).toContain("• Chicken Biryani x 2");
    expect(msg).toContain("Total: ₹462");
    expect(msg).not.toContain(`SAC ${FOOD_SAC_CODE}`);
    expect(msg).not.toContain("Subtotal:");

    const walkinMsg = buildGuestToReceptionOrderMessage({
      hotelName: "Hotel Excella",
      orderReference: "FO-HEX-205",
      roomNumber: null,
      guestName: "Walk-In Guest",
      phone: "+919876543210",
      items: [{ quantity: 1, item_name: "Masala Tea", guest_unit_price: 40, guest_line_total: 40 }],
      subtotal: 40,
      taxRate: 0.05,
      taxes: 2,
      total: 42,
      folioPosted: false,
    });
    expect(walkinMsg).toContain("Room: Walk-In");
    expect(walkinMsg).toContain("⚠️ Collect on Delivery (Unbilled)");
  });

  it("5. margin recalculation rounds cleanly up to the next ₹5 from landed vendor cost", () => {
    // 199 excl 5% tax => landed 208.95; +25% => 261.1875 => ceil to ₹5 = ₹265
    const res = computeRoundedGuestPrice({
      vendorPrice: 199,
      vendorTaxPercent: 5,
      vendorTaxIncluded: false,
      marginPercent: 25,
      roundTo: 5,
    });
    expect(res.suggestedGuestPrice % 5).toBe(0);
    expect(res.suggestedGuestPrice).toBe(265);

    // 100 tax-incl + 25% => 125
    const exact = computeRoundedGuestPrice({
      vendorPrice: 100,
      vendorTaxPercent: 5,
      vendorTaxIncluded: true,
      marginPercent: 25,
      roundTo: 5,
    });
    expect(exact.suggestedGuestPrice).toBe(125);
  });

  it("6. verifies thermal purge, Swiggy guest UI, Reception order button & Folio Link Dialog wiring", () => {
    const root = path.resolve(__dirname, "../..");
    expect(fs.existsSync(path.join(root, "src/components/kitchen/kot-thermal-receipt.tsx"))).toBe(false);

    const opsSrc = fs.readFileSync(
      path.join(root, "src/routes/_authenticated/operations.food-orders.tsx"),
      "utf8",
    );
    expect(opsSrc).not.toContain("KotThermalPrintPortal");
    expect(opsSrc).toContain("+ New Food Order");
    expect(opsSrc).toContain("Share with Staff Group");

    const orderFoodSrc = fs.readFileSync(path.join(root, "src/routes/order-food.tsx"), "utf8");
    expect(orderFoodSrc).toContain("DishCustomizationSheet");
    expect(orderFoodSrc).toContain("DiningMobileCartDock");
    expect(orderFoodSrc).toContain("DiningCheckoutSheet");

    const notifSrc = fs.readFileSync(
      path.join(root, "src/components/food-order-notification-actions.tsx"),
      "utf8",
    );
    expect(notifSrc).toContain("Link Food Order #");
    expect(notifSrc).not.toContain("<select");
  });
});

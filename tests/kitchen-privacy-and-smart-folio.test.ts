import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildKitchenKotMessage } from "@/lib/food-ordering-core";
import { resolveNotificationRoute } from "@/lib/notification-routing";

// ---------------------------------------------------------------------------
// 1. Third-Party Kitchen KOT Privacy (Zero Money Values)
// ---------------------------------------------------------------------------

describe("Third-Party Kitchen KOT WhatsApp Privacy", () => {
  it("1. strips all rupee signs, line totals, and grand totals for third_party kitchens", () => {
    const msg = buildKitchenKotMessage({
      hotelName: "Hotel Excella",
      kitchenName: "Spice Garden Cloud Kitchen",
      kitchenType: "third_party",
      kotReference: "KOT-888-K1",
      orderReference: "FO-HEX-888",
      roomNumber: "204",
      guestName: "Sita Devi",
      notes: "Less oil",
      items: [
        { quantity: 2, item_name: "Chicken Biryani", vendor_line_total: 440, notes: "Medium Spicy" },
        { quantity: 1, item_name: "Butter Naan", vendor_line_total: 65, notes: null },
      ],
      vendorTotal: 530,
    });

    expect(msg).toContain("KOT · KOT-888-K1");
    expect(msg).toContain("Order #FO-HEX-888");
    expect(msg).toContain("Room: 204 · Guest: Sita Devi");
    expect(msg).toContain("• 2 × Chicken Biryani — Medium Spicy");
    expect(msg).toContain("• 1 × Butter Naan");
    expect(msg).toContain("Special Instructions: Less oil");
    expect(msg).toContain("Please confirm prep start.");

    expect(msg).not.toContain("₹");
    expect(msg).not.toContain("440");
    expect(msg).not.toContain("530");
    expect(msg).not.toContain("65");
    expect(msg).not.toContain("Vendor Total");
  });
});

// ---------------------------------------------------------------------------
// 2. Smart Room + Mobile Folio Matching Hierarchy (createCanonicalFoodOrderServer)
// ---------------------------------------------------------------------------

function createFoodOrderDbHarness(opts: {
  rooms?: any[];
  bookings?: any[];
  bookingItems?: any[];
}) {
  const insertedOrders: any[] = [];
  const insertedCharges: any[] = [];
  const insertedActivities: any[] = [];
  const kitchen = {
    id: "k-1",
    property_id: "hotel-excella",
    name: "Excella Kitchen",
    kitchen_type: "in_house",
    whatsapp_phone: "919985908131",
    vendor_tax_percent: 5,
    vendor_tax_included: true,
    default_margin_percent: 25,
    active: true,
  };
  const menuItem = {
    id: "11111111-1111-4111-8111-111111111111",
    property_id: "hotel-excella",
    kitchen_id: "k-1",
    name: "Paneer Tikka",
    category: "Starters",
    dietary_type: "Veg",
    in_stock: true,
    vendor_price: 200,
    guest_price: 250,
    pricing_status: "approved",
  };

  function makeChain(table: string) {
    const filters: Record<string, any> = {};
    const inFilters: Record<string, any[]> = {};
    const lteFilters: Record<string, any> = {};
    const gteFilters: Record<string, any> = {};
    const ilikeFilters: Record<string, string> = {};
    let limitN: number | null = null;

    const executeSelect = () => {
      if (table === "properties") return [{ id: "hotel-excella", booking_prefix: "HEXB-", name: "Hotel Excella" }];
      if (table === "app_settings") return [];
      if (table === "kitchens") return [kitchen];
      if (table === "menu_items") return [menuItem];
      if (table === "user_roles") return [{ user_id: "admin-1", role: "admin" }];
      if (table === "rooms") {
        return (opts.rooms ?? []).filter((r) => {
          if (filters.property_id && r.property_id !== filters.property_id) return false;
          if (ilikeFilters.room_number && r.room_number.toLowerCase() !== ilikeFilters.room_number.toLowerCase()) return false;
          return true;
        });
      }
      if (table === "bookings") {
        return (opts.bookings ?? []).filter((b) => {
          if (filters.property_id && b.property_id !== filters.property_id) return false;
          if (filters.status && b.status !== filters.status) return false;
          if (inFilters.status && !inFilters.status.includes(b.status)) return false;
          if (lteFilters.check_in && String(b.check_in) > String(lteFilters.check_in)) return false;
          if (gteFilters.check_out && String(b.check_out) < String(gteFilters.check_out)) return false;
          if (ilikeFilters.phone) {
            const needle = ilikeFilters.phone.replace(/%/g, "").toLowerCase();
            if (!String(b.phone ?? "").toLowerCase().includes(needle)) return false;
          }
          if (b.deleted_at) return false;
          return true;
        });
      }
      if (table === "booking_items") {
        return (opts.bookingItems ?? [])
          .filter((it) => {
            if (filters.assigned_room_id && it.assigned_room_id !== filters.assigned_room_id) return false;
            if (filters.item_status && it.item_status !== filters.item_status) return false;
            const bk = (opts.bookings ?? []).find((b) => b.id === it.booking_id);
            if (!bk || bk.deleted_at) return false;
            if (filters["bookings.property_id"] && bk.property_id !== filters["bookings.property_id"]) return false;
            return true;
          })
          .map((it) => ({
            ...it,
            bookings: (opts.bookings ?? []).find((b) => b.id === it.booking_id) ?? null,
          }));
      }
      return [];
    };

    const chain: any = {
      select: () => chain,
      eq: (col: string, val: any) => { filters[col] = val; return chain; },
      in: (col: string, vals: any[]) => { inFilters[col] = vals; return chain; },
      is: () => chain,
      lte: (col: string, val: any) => { lteFilters[col] = val; return chain; },
      gte: (col: string, val: any) => { gteFilters[col] = val; return chain; },
      ilike: (col: string, val: string) => { ilikeFilters[col] = val; return chain; },
      limit: (n: number) => { limitN = n; return chain; },
      maybeSingle: async () => {
        const rows = executeSelect();
        return { data: rows[0] ?? null, error: null };
      },
      then: (resolve: (v: any) => void) => {
        const rows = executeSelect();
        return resolve({ data: limitN ? rows.slice(0, limitN) : rows, error: null });
      },
      insert: (payload: any) => {
        if (table === "food_orders") {
          const row = { id: `ord-${insertedOrders.length + 1}`, created_at: new Date().toISOString(), ...payload };
          insertedOrders.push(row);
          return { select: () => ({ single: async () => ({ data: row, error: null }) }) };
        }
        if (table === "food_order_kots") {
          const row = { id: "kot-1", ...payload };
          return { select: () => ({ single: async () => ({ data: row, error: null }) }) };
        }
        if (table === "booking_charges") {
          const row = { id: `chg-${insertedCharges.length + 1}`, ...payload };
          insertedCharges.push(row);
          return { select: () => ({ single: async () => ({ data: row, error: null }) }) };
        }
        if (table === "booking_activities") {
          insertedActivities.push(payload);
        }
        return Promise.resolve({ data: payload, error: null });
      },
      update: (patch: any) => ({
        eq: (_col: string, idVal: any) => ({
          select: () => ({
            single: async () => {
              const target = insertedOrders.find((o) => o.id === idVal) ?? insertedOrders[0];
              if (target) Object.assign(target, patch);
              return { data: target ?? patch, error: null };
            },
          }),
        }),
      }),
    };
    return chain;
  }

  const db = {
    from: (table: string) => makeChain(table),
  };

  return { db, insertedOrders, insertedCharges, insertedActivities };
}

import { createCanonicalFoodOrderServer } from "@/lib/food-ordering-server";

describe("Smart Room + Mobile Folio Auto-Posting Hierarchy", () => {
  it("2. auto-posts folio charge when room is Confirmed (not yet Checked-In) and mobile matches", async () => {
    const harness = createFoodOrderDbHarness({
      rooms: [{ id: "room-204", property_id: "hotel-excella", room_number: "204" }],
      bookings: [
        {
          id: "bk-confirmed",
          booking_reference: "HEXB-C204",
          property_id: "hotel-excella",
          user_id: "staff-1",
          status: "Confirmed",
          phone: "+919876543210",
          check_in: "2026-12-11",
          check_out: "2026-12-12",
          deleted_at: null,
        },
      ],
      bookingItems: [
        {
          id: "item-204",
          booking_id: "bk-confirmed",
          assigned_room_id: "room-204",
          item_status: "Confirmed",
        },
      ],
    });

    const result = await createCanonicalFoodOrderServer(
      {
        property_id: "hotel-excella",
        guest_name: "Anand Rao",
        phone: "9876543210",
        room_number: "204",
        source: "qr",
        items: [{ menu_item_id: "11111111-1111-4111-8111-111111111111", quantity: 2 }],
      },
      { dbClient: harness.db, todayYmd: "2026-12-11" },
    );

    expect(result.order.booking_id).toBe("bk-confirmed");
    expect(result.order.folio_charge_id).toBe("chg-1");
    expect(harness.insertedCharges).toHaveLength(1);
    expect(harness.insertedCharges[0]).toMatchObject({
      booking_id: "bk-confirmed",
      category: "Food",
    });
    expect(harness.insertedActivities[0].notes).toContain("verified via guest mobile");
  });

  it("3. does NOT auto-post when room is unoccupied and phone does not match any booking", async () => {
    const harness = createFoodOrderDbHarness({
      rooms: [{ id: "room-305", property_id: "hotel-excella", room_number: "305" }],
      bookings: [
        {
          id: "bk-other",
          booking_reference: "HEXB-999",
          property_id: "hotel-excella",
          user_id: "staff-1",
          status: "Confirmed",
          phone: "+919111111111",
          check_in: "2026-12-11",
          check_out: "2026-12-12",
          deleted_at: null,
        },
      ],
      bookingItems: [],
    });

    const result = await createCanonicalFoodOrderServer(
      {
        property_id: "hotel-excella",
        guest_name: "Walk-in Visitor",
        phone: "9998887776",
        room_number: "305",
        source: "website",
        items: [{ menu_item_id: "11111111-1111-4111-8111-111111111111", quantity: 1 }],
      },
      { dbClient: harness.db, todayYmd: "2026-12-11" },
    );

    expect(result.order.booking_id).toBeNull();
    expect(result.order.folio_charge_id).toBeNull();
    expect(harness.insertedCharges).toHaveLength(0);
    expect(result.order.notes).toContain("Direct Collection on Delivery (Room not checked in / unverified phone)");
  });
});

// ---------------------------------------------------------------------------
// 3. Vendor Menu Price Change Alert Notification
// ---------------------------------------------------------------------------

const emittedNotifs: any[] = [];
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => ({
      insert: async (row: any) => {
        emittedNotifs.push(row);
        return { error: null };
      },
    }),
  },
}));

import { emitMenuPriceChangedAlert } from "@/lib/notification-engine";

describe("Vendor menu price change alert & Front Desk unbilled order UI", () => {
  beforeEach(() => {
    emittedNotifs.length = 0;
  });

  it("4. emitMenuPriceChangedAlert builds high-priority owner notification with menu review URL", async () => {
    await emitMenuPriceChangedAlert({
      kitchen_id: "kit-3p-1",
      kitchen_name: "Royal Spice Kitchen",
      item_name: "Butter Chicken",
      vendor_price: 260,
      property_id: "hotel-excella",
    });

    expect(emittedNotifs).toHaveLength(1);
    expect(emittedNotifs[0]).toMatchObject({
      type: "menu_price_changed",
      priority: "high",
      audience_role: "owner",
      entity_type: "kitchen",
      entity_id: "kit-3p-1",
      title: "🔔 Menu Price Update · Royal Spice Kitchen",
      metadata: expect.objectContaining({
        kitchen_id: "kit-3p-1",
        url: "/menu?kitchen=kit-3p-1&status=pending",
      }),
    });
    expect(emittedNotifs[0].body).toContain('Butter Chicken');
    expect(emittedNotifs[0].body).toContain("₹260");

    expect(resolveNotificationRoute(emittedNotifs[0])).toBe("/menu?kitchen=kit-3p-1&status=pending");
  });

  it("renders Unbilled warning chip & Link to Room Folio control", () => {
    const repoRoot = path.resolve(__dirname, "..");
    const opsSrc = fs.readFileSync(
      path.join(repoRoot, "src/routes/_authenticated/operations.food-orders.tsx"),
      "utf8",
    );
    expect(opsSrc).toContain("⚠️ Collect on Delivery (Unbilled)");

    const actionsSrc = fs.readFileSync(
      path.join(repoRoot, "src/components/food-order-notification-actions.tsx"),
      "utf8",
    );
    expect(actionsSrc).toContain("Link to Room Folio");
  });
});

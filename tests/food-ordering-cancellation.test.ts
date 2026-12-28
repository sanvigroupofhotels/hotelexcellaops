import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  getGuestCancelRemainingSeconds,
  isWithinGuestCancelWindow,
  validateFoodOrderCancellation,
} from "@/lib/food-ordering-core";
import {
  adjustKotItemsServer,
  autoPostCheckedInOrderToFolioServer,
  cancelFoodOrderServer,
  cloneMenuFromPropertyServer,
} from "@/lib/food-ordering-server";

const REPO_ROOT = path.resolve(__dirname, "..");

/** Lightweight in-memory Supabase-style query builder for testing server workflows atomically. */
function createInMemoryFoodDb(seed: {
  kitchens?: any[];
  menu_items?: any[];
  food_orders?: any[];
  food_order_kots?: any[];
  food_order_items?: any[];
  booking_charges?: any[];
  booking_activities?: any[];
  notifications?: any[];
  user_roles?: any[];
}) {
  const tables: Record<string, any[]> = {
    kitchens: [...(seed.kitchens ?? [])],
    menu_items: [...(seed.menu_items ?? [])],
    food_orders: [...(seed.food_orders ?? [])],
    food_order_kots: [...(seed.food_order_kots ?? [])],
    food_order_items: [...(seed.food_order_items ?? [])],
    booking_charges: [...(seed.booking_charges ?? [])],
    booking_activities: [...(seed.booking_activities ?? [])],
    notifications: [...(seed.notifications ?? [])],
    user_roles: [...(seed.user_roles ?? [{ user_id: "admin-1", role: "admin" }])],
  };
  let seq = 1;

  function makeChain(tableName: string) {
    const state = {
      filters: [] as Array<(r: any) => boolean>,
      mode: "select" as "select" | "insert" | "update" | "delete",
      payload: null as any,
      wantSingle: false,
      wantMaybeSingle: false,
      limitCount: Infinity,
    };

    const exec = async (): Promise<{ data: any; error: any }> => {
      const rows = tables[tableName] ?? [];
      if (state.mode === "insert") {
        const arr = Array.isArray(state.payload) ? state.payload : [state.payload];
        const inserted = arr.map((r) => ({ id: r.id ?? `${tableName}-${seq++}`, ...r }));
        rows.push(...inserted);
        return { data: state.wantSingle ? inserted[0] : inserted, error: null };
      }
      const matched = rows.filter((r) => state.filters.every((fn) => fn(r)));
      if (state.mode === "update") {
        const updated: any[] = [];
        for (const r of matched) {
          Object.assign(r, state.payload);
          updated.push({ ...r });
        }
        return { data: state.wantSingle ? (updated[0] ?? null) : updated, error: null };
      }
      if (state.mode === "delete") {
        tables[tableName] = rows.filter((r) => !state.filters.every((fn) => fn(r)));
        return { data: matched, error: null };
      }
      const sliced = matched.slice(0, state.limitCount);
      if (state.wantSingle) {
        return sliced[0] ? { data: sliced[0], error: null } : { data: null, error: { message: "Not found" } };
      }
      if (state.wantMaybeSingle) {
        return { data: sliced[0] ?? null, error: null };
      }
      return { data: sliced, error: null };
    };

    const builder: any = {
      select() { return builder; },
      insert(val: any) { state.mode = "insert"; state.payload = val; return builder; },
      update(val: any) { state.mode = "update"; state.payload = val; return builder; },
      delete() { state.mode = "delete"; return builder; },
      eq(col: string, val: any) { state.filters.push((r) => r[col] === val); return builder; },
      neq(col: string, val: any) { state.filters.push((r) => r[col] !== val); return builder; },
      in(col: string, vals: any[]) { state.filters.push((r) => vals.includes(r[col])); return builder; },
      is(col: string, val: any) { state.filters.push((r) => (val === null ? r[col] == null : r[col] === val)); return builder; },
      not(col: string, op: string, val: any) {
        if (op === "is" && val === null) state.filters.push((r) => r[col] != null);
        return builder;
      },
      order() { return builder; },
      limit(n: number) { state.limitCount = n; return builder; },
      single() { state.wantSingle = true; return exec(); },
      maybeSingle() { state.wantMaybeSingle = true; return exec(); },
      then(onFulfilled: any, onRejected: any) {
        return exec().then(onFulfilled, onRejected);
      },
    };
    return builder;
  }

  return {
    tables,
    from: (table: string) => makeChain(table),
  };
}

describe("Kitchen Completion — Immediate Folio Auto-Posting", () => {
  it("immediately inserts a SAC 996331 Food charge into booking_charges when matched to a Checked-In booking", async () => {
    const db = createInMemoryFoodDb({
      food_orders: [
        {
          id: "ord-1",
          property_id: "hotel-excella",
          order_reference: "FO-HEX-9001",
          booking_id: "bk-1",
          room_number: "204",
          guest_name: "Rama Rao",
          phone: "+919876543210",
          notes: null,
          subtotal: 500,
          tax_rate: 0.05,
          taxes: 25,
          total: 525,
          status: "new",
          folio_charge_id: null,
          folio_posted_at: null,
          source: "qr",
          created_at: "2026-12-11T09:00:00.000Z",
          updated_at: "2026-12-11T09:00:00.000Z",
        },
      ],
    });

    const updatedOrder = await autoPostCheckedInOrderToFolioServer(db, db.tables.food_orders[0], {
      bookingId: "bk-1",
      bookingUserId: "user-fo-1",
    });

    expect(db.tables.booking_charges).toHaveLength(1);
    const charge = db.tables.booking_charges[0];
    expect(charge.booking_id).toBe("bk-1");
    expect(charge.category).toBe("Food");
    expect(charge.unit_price).toBe(525);
    expect(charge.amount).toBe(525);
    expect(charge.added_by).toBe("Room Service Engine");
    expect(charge.sac_code).toBe("996331");
    expect(updatedOrder.folio_charge_id).toBe(charge.id);
    expect(updatedOrder.folio_posted_at).toBeTruthy();
  });
});

describe("Kitchen Completion — 2-Min Guest Cancellation & Staff Rollback", () => {
  const createdIso = "2026-12-11T09:00:00.000Z";
  const createdMs = new Date(createdIso).getTime();

  it("computes remaining countdown seconds and 120-second window boundaries", () => {
    expect(getGuestCancelRemainingSeconds(createdIso, createdMs + 45_000)).toBe(75);
    expect(isWithinGuestCancelWindow(createdIso, createdMs + 120_000)).toBe(true);
    expect(isWithinGuestCancelWindow(createdIso, createdMs + 121_000)).toBe(false);
    expect(getGuestCancelRemainingSeconds(createdIso, createdMs + 125_000)).toBe(0);
  });

  it("allows guest cancellation within 2 minutes and deletes the linked folio charge + cancels KOTs", async () => {
    const db = createInMemoryFoodDb({
      booking_charges: [{ id: "chg-1", booking_id: "bk-1", category: "Food", unit_price: 525, amount: 525 }],
      food_orders: [
        {
          id: "ord-2",
          property_id: "hotel-excella",
          order_reference: "FO-HEX-9002",
          booking_id: "bk-1",
          room_number: "204",
          guest_name: "Rama Rao",
          phone: "+919876543210",
          notes: null,
          subtotal: 500,
          tax_rate: 0.05,
          taxes: 25,
          total: 525,
          status: "new",
          folio_charge_id: "chg-1",
          folio_posted_at: createdIso,
          source: "qr",
          created_at: createdIso,
          updated_at: createdIso,
        },
      ],
      food_order_kots: [
        { id: "kot-2", order_id: "ord-2", kitchen_id: "k-1", status: "new" },
      ],
    });

    const res = await cancelFoodOrderServer(
      {
        orderId: "ord-2",
        orderReference: "FO-HEX-9002",
        isStaffOrAdmin: false,
        nowMs: createdMs + 60_000, // 60s elapsed <= 120s
      },
      db,
    );

    expect(res.rolledBackChargeId).toBe("chg-1");
    expect(db.tables.booking_charges).toHaveLength(0);
    expect(db.tables.food_orders[0].status).toBe("cancelled");
    expect(db.tables.food_orders[0].folio_charge_id).toBeNull();
    expect(db.tables.food_order_kots[0].status).toBe("cancelled");
  });

  it("rejects guest cancellation after 120 seconds without deleting folio charge", async () => {
    const db = createInMemoryFoodDb({
      booking_charges: [{ id: "chg-2", booking_id: "bk-1", category: "Food", unit_price: 525, amount: 525 }],
      food_orders: [
        {
          id: "ord-3",
          property_id: "hotel-excella",
          order_reference: "FO-HEX-9003",
          booking_id: "bk-1",
          room_number: "204",
          guest_name: "Rama Rao",
          phone: "+919876543210",
          notes: null,
          subtotal: 500,
          tax_rate: 0.05,
          taxes: 25,
          total: 525,
          status: "preparing",
          folio_charge_id: "chg-2",
          folio_posted_at: createdIso,
          source: "order_food",
          created_at: createdIso,
          updated_at: createdIso,
        },
      ],
      food_order_kots: [{ id: "kot-3", order_id: "ord-3", kitchen_id: "k-1", status: "preparing" }],
    });

    await expect(
      cancelFoodOrderServer(
        {
          orderId: "ord-3",
          orderReference: "FO-HEX-9003",
          isStaffOrAdmin: false,
          nowMs: createdMs + 121_000, // 121s elapsed > 120s
        },
        db,
      ),
    ).rejects.toThrow(/Cancellation window closed \(2 mins\)/i);

    expect(db.tables.booking_charges).toHaveLength(1);
    expect(db.tables.food_orders[0].status).toBe("preparing");
    expect(db.tables.food_order_kots[0].status).toBe("preparing");
  });

  it("allows Front Desk / Admin cancellation anytime before delivery with reason and blocks delivered orders", async () => {
    const db = createInMemoryFoodDb({
      booking_charges: [{ id: "chg-3", booking_id: "bk-1", category: "Food", unit_price: 525, amount: 525 }],
      food_orders: [
        {
          id: "ord-4",
          property_id: "hotel-excella",
          order_reference: "FO-HEX-9004",
          booking_id: "bk-1",
          room_number: "102",
          guest_name: "Sita Devi",
          phone: "+919876543210",
          notes: null,
          subtotal: 500,
          tax_rate: 0.05,
          taxes: 25,
          total: 525,
          status: "preparing",
          folio_charge_id: "chg-3",
          folio_posted_at: createdIso,
          source: "portal",
          created_at: createdIso,
          updated_at: createdIso,
        },
      ],
      food_order_kots: [{ id: "kot-4", order_id: "ord-4", kitchen_id: "k-1", status: "ready" }],
    });

    const staffRes = await cancelFoodOrderServer(
      {
        orderId: "ord-4",
        isStaffOrAdmin: true,
        callerRoles: ["admin"],
        reason: "Guest requested via reception",
        actorName: "Front Desk",
        nowMs: createdMs + 1800_000, // 30 mins later
      },
      db,
    );
    expect(staffRes.rolledBackChargeId).toBe("chg-3");
    expect(db.tables.booking_charges).toHaveLength(0);
    expect(db.tables.food_orders[0].status).toBe("cancelled");

    expect(
      validateFoodOrderCancellation({
        orderStatus: "ready",
        kotStatuses: ["delivered"],
        createdAtIso: createdIso,
        isStaffOrAdmin: true,
        reason: "Too late",
      }),
    ).toMatchObject({ allowed: false, code: "ALREADY_DELIVERED" });
  });
});

describe("Kitchen Completion — Role-Scoped Kitchen Adjustments & Sunrise Menu Clone", () => {
  it("allows kitchen role to adjust out-of-stock items, updates totals, and syncs folio booking_charges", async () => {
    const db = createInMemoryFoodDb({
      kitchens: [
        {
          id: "k-1",
          property_id: "hotel-excella",
          name: "In-House Kitchen",
          kitchen_type: "in_house",
          vendor_tax_percent: 0,
          vendor_tax_included: true,
        },
      ],
      booking_charges: [
        { id: "chg-10", booking_id: "bk-1", category: "Food", unit_price: 525, amount: 525 },
      ],
      food_orders: [
        {
          id: "ord-10",
          property_id: "hotel-excella",
          order_reference: "FO-HEX-9010",
          booking_id: "bk-1",
          room_number: "301",
          subtotal: 500,
          tax_rate: 0.05,
          taxes: 25,
          total: 525,
          status: "preparing",
          folio_charge_id: "chg-10",
        },
      ],
      food_order_kots: [
        {
          id: "kot-10",
          order_id: "ord-10",
          kitchen_id: "k-1",
          status: "preparing",
          vendor_subtotal: 500,
          vendor_tax: 0,
          vendor_total: 500,
          guest_subtotal: 500,
        },
      ],
      food_order_items: [
        {
          id: "oi-1",
          order_id: "ord-10",
          kot_id: "kot-10",
          item_name: "Paneer Tikka",
          quantity: 2,
          vendor_unit_price: 200,
          guest_unit_price: 200,
          vendor_line_total: 400,
          guest_line_total: 400,
        },
        {
          id: "oi-2",
          order_id: "ord-10",
          kot_id: "kot-10",
          item_name: "Masala Papad",
          quantity: 1,
          vendor_unit_price: 100,
          guest_unit_price: 100,
          vendor_line_total: 100,
          guest_line_total: 100,
        },
      ],
    });

    // Reject housekeeping role
    await expect(
      adjustKotItemsServer(
        {
          kotId: "kot-10",
          updates: [{ item_id: "oi-1", quantity: 1 }],
          callerRoles: ["housekeeping"],
        },
        db,
      ),
    ).rejects.toThrow(/Only Kitchen/i);

    // Kitchen removes out-of-stock Masala Papad (qty 0) and drops Paneer Tikka from 2 -> 1 (new subtotal = 200, GST 5% = 10, total = 210)
    const adjusted = await adjustKotItemsServer(
      {
        kotId: "kot-10",
        updates: [
          { item_id: "oi-1", quantity: 1 },
          { item_id: "oi-2", quantity: 0 },
        ],
        callerRoles: ["kitchen"],
        assignedKitchenId: "k-1",
        actorName: "Chef Kumar",
      },
      db,
    );

    expect(db.tables.food_order_items).toHaveLength(1);
    expect(adjusted.order.subtotal).toBe(200);
    expect(adjusted.order.taxes).toBe(10);
    expect(adjusted.order.total).toBe(210);
    expect(db.tables.booking_charges[0].unit_price).toBe(210);
    expect(db.tables.booking_charges[0].amount).toBe(210);
  });

  it("clones Excella menu items into Hotel The Sunrise Inn kitchen cleanly without duplicates", async () => {
    const db = createInMemoryFoodDb({
      kitchens: [{ id: "k-sunrise", property_id: "hotel-the-sunrise-inn", kitchen_type: "in_house" }],
      menu_items: [
        {
          id: "m-1",
          property_id: "hotel-excella",
          kitchen_id: "k-excella",
          sort_order: 1,
          dietary_type: "Veg",
          category: "Starters",
          name: "Gobi Manchurian",
          description: "Crispy cauliflower",
          image_url: "gobi.jpg",
          in_stock: true,
          vendor_price: 180,
          guest_price: 200,
          pricing_status: "approved",
        },
        {
          id: "m-2",
          property_id: "hotel-excella",
          kitchen_id: "k-excella",
          sort_order: 2,
          dietary_type: "Veg",
          category: "Breads",
          name: "Butter Naan",
          description: "Tandoor naan",
          image_url: "",
          in_stock: true,
          vendor_price: 75,
          guest_price: 85,
          pricing_status: "approved",
        },
        {
          id: "m-unapproved",
          property_id: "hotel-excella",
          kitchen_id: "k-3p",
          sort_order: 3,
          dietary_type: "Veg",
          category: "Desserts",
          name: "Pending Sweet",
          description: "",
          image_url: "",
          in_stock: true,
          vendor_price: 100,
          guest_price: null,
          pricing_status: "pending_review",
        },
      ],
    });

    const res = await cloneMenuFromPropertyServer(
      {
        sourcePropertyId: "hotel-excella",
        targetPropertyId: "hotel-the-sunrise-inn",
        targetKitchenId: "k-sunrise",
      },
      db,
    );

    expect(res.cloned).toBe(2);
    const sunriseItems = db.tables.menu_items.filter((m) => m.property_id === "hotel-the-sunrise-inn");
    expect(sunriseItems).toHaveLength(2);
    expect(sunriseItems[0].kitchen_id).toBe("k-sunrise");
    expect(sunriseItems[0].guest_price).toBe(200);
  });

  it("verifies UI role isolation & grace period controls across routes", () => {
    const menuSrc = readFileSync(path.join(REPO_ROOT, "src/routes/_authenticated/menu.tsx"), "utf8");
    const orderFoodSrc = readFileSync(path.join(REPO_ROOT, "src/routes/order-food.tsx"), "utf8");
    const opsSrc = readFileSync(path.join(REPO_ROOT, "src/routes/_authenticated/operations.food-orders.tsx"), "utf8");
    const kitchenSrc = readFileSync(path.join(REPO_ROOT, "src/routes/_authenticated/kitchen.tsx"), "utf8");

    expect(menuSrc).toContain("Copy Menu from Hotel Excella");
    const trackingSrc = readFileSync(
      path.join(REPO_ROOT, "src/components/food-ordering/dining-order-tracking.tsx"),
      "utf8",
    );
    expect(trackingSrc).toContain("Grace cancellation window:");
    expect(orderFoodSrc).toContain("getGuestCancelRemainingSeconds");
    expect(opsSrc).toContain("Cancel Food Order");
    expect(opsSrc).not.toContain("adjustKotItemsFn");
    expect(kitchenSrc).toContain("adjustKotItemsFn");
  });
});

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { settleKitchenKots } from "@/lib/food-ordering-api";
import {
  buildVendorSettlementSummary,
  getKotElapsedSla,
  shouldAutoPostFoodOrderOnKotDelivery,
  type FoodOrderKotRow,
  type FoodOrderRow,
  type KitchenRow,
} from "@/lib/food-ordering-core";
import {
  autoPostCheckedInOrderToFolioServer,
  rejectKotOutOfStockServer,
  resolveFoodOrderBookingMatchServer,
} from "@/lib/food-ordering-server";
import { buildInvoiceDocument } from "@/lib/invoice-document";
import { computeMonthlyGstSummary } from "@/lib/finance/gst-engine";

const REPO_ROOT = path.resolve(__dirname, "../..");

const VENDOR_KITCHEN: KitchenRow = {
  id: "kitchen-vendor-1",
  property_id: "hotel-excella",
  name: "Food Magic",
  kitchen_type: "third_party",
  whatsapp_phone: "9888777666",
  vendor_tax_percent: 5,
  vendor_tax_included: false,
  default_margin_percent: 25,
  active: true,
};

function makeKot(overrides: Partial<FoodOrderKotRow>): FoodOrderKotRow {
  return {
    id: overrides.id ?? "kot-1",
    order_id: overrides.order_id ?? "ord-1",
    property_id: overrides.property_id ?? "hotel-excella",
    kitchen_id: overrides.kitchen_id ?? VENDOR_KITCHEN.id,
    kot_reference: overrides.kot_reference ?? "EXC-F-001-K1",
    order_reference: overrides.order_reference ?? "EXC-F-001",
    room_number: "room_number" in overrides ? (overrides.room_number ?? null) : "201",
    guest_name: overrides.guest_name ?? "Rama Krishna",
    order_notes: "order_notes" in overrides ? (overrides.order_notes ?? null) : null,
    status: overrides.status ?? "delivered",
    vendor_subtotal: overrides.vendor_subtotal ?? 400,
    vendor_tax: overrides.vendor_tax ?? 20,
    vendor_total: overrides.vendor_total ?? 420,
    guest_subtotal: overrides.guest_subtotal ?? 600,
    settlement_id: "settlement_id" in overrides ? (overrides.settlement_id ?? null) : null,
    sent_to_kitchen_at: overrides.sent_to_kitchen_at ?? null,
    sent_by_name: null,
    ready_at: overrides.ready_at ?? null,
    guest_notified_preparing_at: null,
    guest_notified_ready_at: null,
    created_at: overrides.created_at ?? "2026-12-10T10:00:00.000Z",
    updated_at: overrides.updated_at ?? "2026-12-10T10:30:00.000Z",
  };
}

function makeInMemoryFoodDb(seed?: {
  kitchens?: any[];
  food_orders?: any[];
  food_order_kots?: any[];
  booking_charges?: any[];
  booking_activities?: any[];
  notifications?: any[];
  bookings?: any[];
  booking_items?: any[];
  rooms?: any[];
  user_roles?: any[];
}) {
  const tables: Record<string, any[]> = {
    kitchens: [...(seed?.kitchens ?? [VENDOR_KITCHEN])],
    food_orders: [...(seed?.food_orders ?? [])],
    food_order_kots: [...(seed?.food_order_kots ?? [])],
    kitchen_vendor_settlements: [],
    booking_charges: [...(seed?.booking_charges ?? [])],
    booking_activities: [...(seed?.booking_activities ?? [])],
    notifications: [...(seed?.notifications ?? [])],
    bookings: [...(seed?.bookings ?? [])],
    booking_items: [...(seed?.booking_items ?? [])],
    rooms: [...(seed?.rooms ?? [])],
    user_roles: [...(seed?.user_roles ?? [{ user_id: "admin-1", role: "admin" }])],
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

    const matchValue = (r: any, col: string) => {
      if (!col.includes(".")) return r[col];
      const [rel, field] = col.split(".");
      if (rel === "bookings" && r.booking_id) {
        const bk = tables.bookings.find((b) => b.id === r.booking_id);
        return bk?.[field];
      }
      return undefined;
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
      let out = matched;
      if (tableName === "booking_items") {
        out = matched.map((r) => ({
          ...r,
          bookings: tables.bookings.find((b) => b.id === r.booking_id) ?? null,
        }));
      }
      const sliced = out.slice(0, state.limitCount);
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
      eq(col: string, val: any) { state.filters.push((r) => matchValue(r, col) === val); return builder; },
      neq(col: string, val: any) { state.filters.push((r) => matchValue(r, col) !== val); return builder; },
      ilike(col: string, pat: string) {
        const needle = pat.replace(/%/g, "").toLowerCase();
        state.filters.push((r) => String(matchValue(r, col) ?? "").toLowerCase().includes(needle));
        return builder;
      },
      lte(col: string, val: any) {
        state.filters.push((r) => String(matchValue(r, col) ?? "") <= String(val));
        return builder;
      },
      gte(col: string, val: any) {
        state.filters.push((r) => String(matchValue(r, col) ?? "") >= String(val));
        return builder;
      },
      in(col: string, vals: any[]) { state.filters.push((r) => vals.includes(matchValue(r, col))); return builder; },
      is(col: string, val: any) {
        state.filters.push((r) => (val === null ? matchValue(r, col) == null : matchValue(r, col) === val));
        return builder;
      },
      not(col: string, op: string, val: any) {
        if (op === "is" && val === null) state.filters.push((r) => matchValue(r, col) != null);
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

  const db: any = { from: (table: string) => makeChain(table) };
  return { db, tables };
}

describe("Kitchen Batch 3: Resilience, Delivered-Only Settlement, SAC 996331 & Multi-Room", () => {
  it("1. Delivered-only settlement gate excludes in-flight KOTs and blocks non-delivered payouts", async () => {
    const deliveredKot = makeKot({ id: "kot-deliv", status: "delivered", vendor_total: 420, guest_subtotal: 600 });
    const readyKot = makeKot({ id: "kot-ready", kot_reference: "EXC-F-002-K1", status: "ready", vendor_total: 315, guest_subtotal: 450 });
    const preparingKot = makeKot({ id: "kot-prep", kot_reference: "EXC-F-003-K1", status: "preparing", vendor_total: 210, guest_subtotal: 300 });

    const summaries = buildVendorSettlementSummary(
      [VENDOR_KITCHEN],
      [deliveredKot, readyKot, preparingKot],
      [],
    );

    expect(summaries).toHaveLength(1);
    expect(summaries[0].unsettledKots.map((k) => k.id)).toEqual(["kot-deliv"]);
    expect(summaries[0].unsettledPayable).toBe(420);
    expect(summaries[0].inFlightUnsettledCount).toBe(2);

    const { db } = makeInMemoryFoodDb({ food_order_kots: [deliveredKot, readyKot] });
    await expect(
      settleKitchenKots(
        {
          propertyId: "hotel-excella",
          kitchen: VENDOR_KITCHEN,
          kots: [deliveredKot, readyKot],
          amountPaid: 735,
          paymentMode: "UPI",
          staffName: "Shobhan",
          paymentReference: "UTR9988",
        },
        { dbClient: db },
      ),
    ).rejects.toThrow(/Only delivered KOTs/i);
  });

  it("2. Selective KOT settlement links only selected KOTs and logs finance_expenses on UPI payout", async () => {
    const k1 = makeKot({ id: "kot-1", kot_reference: "EXC-F-101-K1", status: "delivered", vendor_total: 420, guest_subtotal: 600 });
    const k2 = makeKot({ id: "kot-2", kot_reference: "EXC-F-102-K1", status: "delivered", vendor_total: 210, guest_subtotal: 300 });
    const k3 = makeKot({ id: "kot-3", kot_reference: "EXC-F-103-K1", status: "delivered", vendor_total: 525, guest_subtotal: 750 });

    const { db, tables } = makeInMemoryFoodDb({ food_order_kots: [k1, k2, k3] });
    const createCashTxFn = vi.fn();
    const createFinanceExpenseFn = vi.fn().mockResolvedValue({ id: "fin-exp-1" });

    const res = await settleKitchenKots(
      {
        propertyId: "hotel-excella",
        kitchen: VENDOR_KITCHEN,
        kots: [k1, k2],
        amountPaid: 630,
        paymentMode: "UPI",
        staffName: "Shobhan",
        paymentReference: "UTR-MAGIC-22",
      },
      { dbClient: db, createCashTxFn, createFinanceExpenseFn },
    );

    expect(res.settlement.id).toBeDefined();
    expect(tables.food_order_kots.find((k) => k.id === k1.id)?.settlement_id).toBe(res.settlement.id);
    expect(tables.food_order_kots.find((k) => k.id === k2.id)?.settlement_id).toBe(res.settlement.id);
    expect(tables.food_order_kots.find((k) => k.id === k3.id)?.settlement_id).toBeNull();
    expect(createCashTxFn).not.toHaveBeenCalled();
    expect(createFinanceExpenseFn).toHaveBeenCalledWith(
      expect.objectContaining({
        property_id: "hotel-excella",
        category_name: "Kitchen Purchases",
        itr_head: "Kitchen & F&B Purchases",
        vendor_name: "Food Magic",
        payment_mode: "UPI",
        invoice_number: "UTR-MAGIC-22",
        total_amount: 630,
      }),
    );
  });

  it("3. Food charges attach SAC 996331 + room item_id and separate from Room SAC 996311 in Invoice & GSTR-1", async () => {
    const foodOrder: FoodOrderRow = {
      id: "ord-food-99",
      property_id: "hotel-excella",
      order_reference: "EXC-F-999",
      booking_id: "bk-multi-1",
      room_number: "204",
      guest_name: "Arjun Rao",
      phone: "+919900112233",
      notes: null,
      subtotal: 1000,
      tax_rate: 0.05,
      taxes: 50,
      total: 1050,
      status: "pending",
      folio_posted_at: null,
      folio_charge_id: null,
      source: "portal",
      created_at: "2026-12-10T10:00:00.000Z",
      updated_at: "2026-12-10T10:00:00.000Z",
    };

    const { db, tables } = makeInMemoryFoodDb({
      food_orders: [foodOrder],
    });

    await autoPostCheckedInOrderToFolioServer(db, foodOrder, {
      bookingId: "bk-multi-1",
      bookingItemId: "item-room-204",
    });

    expect(tables.booking_charges).toHaveLength(1);
    const charge = tables.booking_charges[0];
    expect(charge.item_id).toBe("item-room-204");
    expect(charge.sac_code).toBe("996331");
    expect(charge.tax_rate).toBe(0.05);
    expect(charge.taxable_amount).toBe(1000);
    expect(charge.tax_amount).toBe(50);

    const doc = buildInvoiceDocument({
      booking: {
        id: "bk-multi-1",
        booking_reference: "HEXB-991",
        property_id: "hotel-excella",
        guest_name: "Arjun Rao",
        phone: "+919900112233",
        email: null,
        guest_type: "Personal",
        check_in: "2026-12-10",
        check_out: "2026-12-11",
        nights: 1,
        status: "Checked-Out",
        adults: 2,
        children: 0,
        rate_per_night: 3360,
        discount: 0,
        taxes: 360,
        amount: 3360,
        taxes_included: true,
        tax_rate: 0.12,
        cgst: 180,
        sgst: 180,
        advance_paid: 4410,
        room_details: "1 Oak Room",
      } as any,
      items: [
        {
          id: "item-room-204",
          room_type: "Oak Room",
          quantity: 1,
          nights: 1,
          rate: 3360,
          check_in: "2026-12-10",
          check_out: "2026-12-11",
          item_status: "Checked-Out",
        },
      ] as any,
      charges: [charge as any],
      payments: [{ id: "p1", amount: 4410, mode: "UPI", is_refund: false }] as any,
    });

    expect(doc.tableLines.some((t) => t.sac === "996311")).toBe(true);
    expect(doc.tableLines.some((t) => t.sac === "996331")).toBe(true);
    expect(doc.taxLines.some((t) => t.label === "CGST")).toBe(true);
    expect(doc.taxLines.some((t) => t.label.includes("996331"))).toBe(true);
    expect(doc.totals.taxable).toBe(4000); // 3000 room + 1000 food
    expect(doc.totals.taxes).toBe(410); // 360 room (12%) + 50 food (5%)
    expect(doc.totals.total).toBe(4410);
    expect(doc.totals.taxable + doc.totals.taxes).toBe(doc.totals.total);

    const gstReport = computeMonthlyGstSummary({
      periodMonth: "2026-12",
      recognitionBasis: "checkout",
      property: { id: "hotel-excella" },
      bookings: [
        {
          id: "bk-multi-1",
          booking_reference: "HEXB-991",
          property_id: "hotel-excella",
          guest_name: "Arjun Rao",
          status: "Checked-Out",
          check_in: "2026-12-10",
          check_out: "2026-12-11",
          amount: 3360,
          taxes: 360,
          tax_rate: 0.12,
          discount: 0,
        } as any,
      ],
      bookingCharges: [charge as any],
    });

    const roomSac = gstReport.sacSummary.find((s) => s.sacCode === "996311");
    const foodSac = gstReport.sacSummary.find((s) => s.sacCode === "996331");
    expect(roomSac?.taxableValue).toBe(3000);
    expect(foodSac?.taxableValue).toBe(1000);
    expect(foodSac?.cgst).toBe(25);
    expect(foodSac?.sgst).toBe(25);
    expect(foodSac?.taxRatePercent).toBe(5);
  });

  it("4. Smart match guards isolate Walk-Ins, block far-future/cancelled refs, and allow Advance Paid same-day mobile match", async () => {
    const { db } = makeInMemoryFoodDb({
      rooms: [{ id: "room-202", property_id: "hotel-excella", room_number: "202" }],
      bookings: [
        {
          id: "bk-checkedin",
          property_id: "hotel-excella",
          booking_reference: "HEXB-LIVE",
          status: "Checked-In",
          phone: "+919988776655",
          check_in: "2026-12-10",
          check_out: "2026-12-12",
          user_id: null,
          deleted_at: null,
        },
        {
          id: "bk-future",
          property_id: "hotel-excella",
          booking_reference: "HEXB-FUTURE",
          status: "Confirmed",
          phone: "+919111222333",
          check_in: "2026-12-25",
          check_out: "2026-12-27",
          user_id: null,
          deleted_at: null,
        },
        {
          id: "bk-adv",
          property_id: "hotel-excella",
          booking_reference: "HEXB-ADV",
          status: "Advance Paid",
          phone: "+919444555666",
          check_in: "2026-12-10",
          check_out: "2026-12-12",
          user_id: null,
          deleted_at: null,
        },
      ],
      booking_items: [
        { id: "bi-adv", booking_id: "bk-adv", assigned_room_id: "room-202", item_status: "Advance Paid" },
      ],
    });

    const walkInRes = await resolveFoodOrderBookingMatchServer(db, {
      propertyId: "hotel-excella",
      phone: "9988776655",
      guestName: "Local Diner",
      walkIn: true,
      todayYmd: "2026-12-10",
    });
    expect(walkInRes.bookingId).toBeNull();
    expect(walkInRes.notes).toContain("Walk-In");

    const futureRes = await resolveFoodOrderBookingMatchServer(db, {
      propertyId: "hotel-excella",
      bookingReference: "HEXB-FUTURE",
      phone: "9111222333",
      guestName: "Future Guest",
      todayYmd: "2026-12-10",
    });
    expect(futureRes.bookingId).toBeNull();

    const advRes = await resolveFoodOrderBookingMatchServer(db, {
      propertyId: "hotel-excella",
      roomNumber: "202",
      phone: "9444555666",
      guestName: "Adv Guest",
      todayYmd: "2026-12-10",
    });
    expect(advRes.bookingId).toBe("bk-adv");
    expect(advRes.bookingItemId).toBe("bi-adv");
    expect(advRes.matchedViaMobilePreCheckin).toBe(true);
  });

  it("5. rejectKotOutOfStockServer reverses folio charge & notifies Reception; getKotElapsedSla tiers <15m / 15-30m / >30m", async () => {
    const kot = makeKot({ id: "kot-rej-1", order_id: "ord-rej-1", status: "new" });
    const { db, tables } = makeInMemoryFoodDb({
      food_orders: [
        {
          id: "ord-rej-1",
          property_id: "hotel-excella",
          order_reference: "EXC-F-555",
          booking_id: "bk-1",
          room_number: "105",
          guest_name: "Vikram",
          status: "pending",
          subtotal: 300,
          tax_rate: 0.05,
          taxes: 15,
          total: 315,
          folio_charge_id: "chg-food-555",
          notes: null,
        },
      ],
      food_order_kots: [kot],
      booking_charges: [{ id: "chg-food-555", booking_id: "bk-1", category: "Food", amount: 315 }],
    });

    const out = await rejectKotOutOfStockServer(
      {
        kotId: kot.id,
        reason: "Paneer out of stock",
        callerRoles: ["kitchen"],
        assignedKitchenId: VENDOR_KITCHEN.id,
        actorName: "Chef Anand",
      },
      db,
    );

    expect(out.cancelledWholeOrder).toBe(true);
    expect(out.rolledBackChargeId).toBe("chg-food-555");
    expect(out.kot.status).toBe("cancelled");
    expect(out.order.status).toBe("cancelled");
    expect(tables.booking_charges).toHaveLength(0);
    expect(tables.notifications).toHaveLength(1);
    expect(tables.notifications[0].priority).toBe("high");
    expect(tables.notifications[0].body).toContain("Folio charge reversed");

    const now = new Date("2026-12-10T12:00:00.000Z").getTime();
    expect(getKotElapsedSla("2026-12-10T11:52:00.000Z", now).tier).toBe("ok");
    expect(getKotElapsedSla("2026-12-10T11:40:00.000Z", now).tier).toBe("warn");
    expect(getKotElapsedSla("2026-12-10T11:20:00.000Z", now).tier).toBe("critical");
  });

  it("6. Guest /order-food includes localStorage cart, UUID idempotency lock, tap-safe WhatsApp, portal back button & error retry", () => {
    const orderFoodSrc = fs.readFileSync(path.join(REPO_ROOT, "src/routes/order-food.tsx"), "utf8");
    expect(orderFoodSrc).toContain("excella_food_cart_");
    expect(orderFoodSrc).toContain("external_order_id");
    expect(orderFoodSrc).toContain("submitLockRef");
    expect(orderFoodSrc).toContain("DiningErrorState");
    expect(orderFoodSrc).toContain("menuQ.isError");
    expect(orderFoodSrc).not.toContain("window.open(");
  });

  it("7. Auto-posts food order to folio on KOT delivery only when all active sibling KOTs are delivered", () => {
    const order = { booking_id: "bk-1", folio_charge_id: null, status: "ready" };
    expect(shouldAutoPostFoodOrderOnKotDelivery(["delivered", "preparing"], order)).toBe(false);
    expect(shouldAutoPostFoodOrderOnKotDelivery(["delivered", "ready"], order)).toBe(false);
    expect(shouldAutoPostFoodOrderOnKotDelivery(["delivered", "delivered"], order)).toBe(true);
    expect(shouldAutoPostFoodOrderOnKotDelivery(["delivered", "cancelled"], order)).toBe(true);
    expect(shouldAutoPostFoodOrderOnKotDelivery(["delivered"], { ...order, folio_charge_id: "chg-1" })).toBe(false);
    expect(shouldAutoPostFoodOrderOnKotDelivery(["delivered"], { ...order, status: "paid_direct" })).toBe(false);
  });
});

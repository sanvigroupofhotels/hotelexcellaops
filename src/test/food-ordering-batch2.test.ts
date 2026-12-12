import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { recordVendorSettlementPayout } from "@/lib/food-ordering-api";
import {
  buildVendorSettlementWhatsAppLink,
  buildVendorSettlementWhatsAppMessage,
  parseMenuCsv,
  planMenuCsvUpsert,
  type FoodOrderKotRow,
  type KitchenRow,
} from "@/lib/food-ordering-core";

const REPO_ROOT = path.resolve(__dirname, "../..");

const VENDOR_KITCHEN: KitchenRow = {
  id: "33333333-3333-4333-8333-333333333333",
  property_id: "hotel-excella",
  name: "Food Magic",
  kitchen_type: "third_party",
  whatsapp_phone: "9888777666",
  vendor_tax_percent: 5,
  vendor_tax_included: false,
  default_margin_percent: 25,
  active: true,
};

function makeInMemorySettlementDb(seedKots: FoodOrderKotRow[]) {
  const kots = seedKots.map((k) => ({ ...k }));
  const settlements: any[] = [];

  const db: any = {
    from: (table: string) => {
      const filters: Array<(r: any) => boolean> = [];
      let op: "select" | "insert" | "update" | "delete" = "select";
      let payload: any = null;
      let singleMode = false;

      const exec = async () => {
        if (table === "food_order_kots") {
          const matched = kots.filter((r) => filters.every((fn) => fn(r)));
          if (op === "update") {
            const updated: any[] = [];
            for (const row of matched) {
              Object.assign(row, payload);
              updated.push({ ...row });
            }
            return { data: updated, error: null };
          }
          return { data: matched, error: null };
        }
        if (table === "kitchen_vendor_settlements") {
          if (op === "insert") {
            const row = { id: `set-${settlements.length + 1}`, ...payload };
            settlements.push(row);
            return { data: singleMode ? row : [row], error: null };
          }
          if (op === "delete") {
            const remaining = settlements.filter((r) => !filters.every((fn) => fn(r)));
            settlements.splice(0, settlements.length, ...remaining);
            return { data: null, error: null };
          }
          return { data: settlements, error: null };
        }
        return { data: [], error: null };
      };

      const chain: any = {
        select: () => chain,
        insert: (v: any) => { op = "insert"; payload = v; return chain; },
        update: (v: any) => { op = "update"; payload = v; return chain; },
        delete: () => { op = "delete"; return chain; },
        in: (col: string, vals: any[]) => { filters.push((r) => vals.includes(r[col])); return chain; },
        eq: (col: string, val: any) => { filters.push((r) => r[col] === val); return chain; },
        neq: (col: string, val: any) => { filters.push((r) => r[col] !== val); return chain; },
        is: (col: string, val: any) => {
          filters.push((r) => (val === null ? r[col] == null : r[col] === val));
          return chain;
        },
        single: () => { singleMode = true; return exec(); },
        then: (res: (v: any) => void) => exec().then(res),
      };
      return chain;
    },
  };

  return { db, kots, settlements };
}

describe("Batch 2: Vendor Settlement Smart Routing, KDS Audio Chime, CSV Upsert & Stock Control", () => {
  it("1. routes Cash payouts to Cashbook expense while UPI/Bank Transfer bypasses drawer cash", async () => {
    const kotCash: FoodOrderKotRow = {
      id: "kot-cash-1",
      order_id: "ord-1",
      property_id: "hotel-excella",
      kitchen_id: VENDOR_KITCHEN.id,
      kot_reference: "FO-101-K1",
      order_reference: "FO-101",
      room_number: "204",
      guest_name: "Anil Kumar",
      order_notes: null,
      status: "delivered",
      vendor_subtotal: 400,
      vendor_tax: 20,
      vendor_total: 420,
      guest_subtotal: 520,
      sent_to_kitchen_at: null,
      sent_by_name: null,
      ready_at: null,
      settlement_id: null,
      created_at: "2026-12-11T10:00:00.000Z",
      updated_at: "2026-12-11T10:00:00.000Z",
    };

    const { db: cashDb, kots: cashKots, settlements: cashSets } = makeInMemorySettlementDb([kotCash]);
    const createCashMock = vi.fn().mockResolvedValue({ id: "cash-tx-99" });

    const cashRes = await recordVendorSettlementPayout(
      {
        propertyId: "hotel-excella",
        kitchen: VENDOR_KITCHEN,
        kots: [kotCash],
        amountPaid: 420,
        paymentMode: "Cash",
        staffId: "staff-1",
        staffName: "Ramesh",
        occurredAt: "2026-12-11",
      },
      {
        dbClient: cashDb,
        createCashTxFn: createCashMock,
        getActiveAuditCloseFn: vi.fn().mockResolvedValue(null),
        userId: "admin-1",
      },
    );

    expect(createCashMock).toHaveBeenCalledTimes(1);
    expect(createCashMock).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "expense",
        type_name: "Kitchen Vendor Payout",
        amount: 420,
        staff_id: "staff-1",
      }),
    );
    expect(cashRes.cashTxId).toBe("cash-tx-99");
    expect(cashSets[0].cash_tx_id).toBe("cash-tx-99");
    expect(cashKots[0].settlement_id).toBe(cashRes.settlement.id);

    // UPI payout MUST NOT call createCashTx and MUST persist UTR cleanly
    const kotUpi: FoodOrderKotRow = {
      ...kotCash,
      id: "kot-upi-1",
      kot_reference: "FO-102-K1",
      order_reference: "FO-102",
      settlement_id: null,
    };
    const { db: upiDb, kots: upiKots, settlements: upiSets } = makeInMemorySettlementDb([kotUpi]);
    const upiCashMock = vi.fn();

    const upiRes = await recordVendorSettlementPayout(
      {
        propertyId: "hotel-excella",
        kitchen: VENDOR_KITCHEN,
        kots: [kotUpi],
        amountPaid: 420,
        paymentMode: "UPI",
        staffId: null,
        staffName: "UPI",
        paymentReference: "UTR4123456789",
        occurredAt: "2026-12-12",
      },
      {
        dbClient: upiDb,
        createCashTxFn: upiCashMock,
        createFinanceExpenseFn: vi.fn().mockResolvedValue({ id: "fe-1" } as any),
        userId: "admin-1",
      },
    );

    expect(upiCashMock).not.toHaveBeenCalled();
    expect(upiRes.cashTxId).toBeNull();
    expect(upiSets[0].cash_tx_id).toBeNull();
    expect(upiSets[0].payment_reference).toBe("UTR4123456789");
    expect(upiKots[0].settlement_id).toBe(upiRes.settlement.id);
  });

  it("2. blocks double-settlement on already-settled KOTs without duplicating cash expenses", async () => {
    const kot: FoodOrderKotRow = {
      id: "kot-dbl-1",
      order_id: "ord-9",
      property_id: "hotel-excella",
      kitchen_id: VENDOR_KITCHEN.id,
      kot_reference: "FO-109-K1",
      order_reference: "FO-109",
      room_number: "201",
      guest_name: "Sita",
      order_notes: null,
      status: "delivered",
      vendor_subtotal: 500,
      vendor_tax: 25,
      vendor_total: 525,
      guest_subtotal: 650,
      sent_to_kitchen_at: null,
      sent_by_name: null,
      ready_at: null,
      settlement_id: null,
      created_at: "2026-12-12T08:00:00.000Z",
      updated_at: "2026-12-12T08:00:00.000Z",
    };
    const { db } = makeInMemorySettlementDb([kot]);
    const createCashMock = vi.fn().mockResolvedValue({ id: "cash-1" });

    // First payout claims the KOT
    await recordVendorSettlementPayout(
      {
        propertyId: "hotel-excella",
        kitchen: VENDOR_KITCHEN,
        kots: [kot],
        amountPaid: 525,
        paymentMode: "Cash",
        staffId: "staff-1",
        staffName: "Ramesh",
      },
      {
        dbClient: db,
        createCashTxFn: createCashMock,
        getActiveAuditCloseFn: vi.fn().mockResolvedValue(null),
        userId: "admin-1",
      },
    );

    // Second attempt using stale client KOT copy (still sees settlement_id = null locally) MUST fail before touching cash
    await expect(
      recordVendorSettlementPayout(
        {
          propertyId: "hotel-excella",
          kitchen: VENDOR_KITCHEN,
          kots: [kot],
          amountPaid: 525,
          paymentMode: "Cash",
          staffId: "staff-1",
          staffName: "Ramesh",
        },
        {
          dbClient: db,
          createCashTxFn: createCashMock,
          getActiveAuditCloseFn: vi.fn().mockResolvedValue(null),
          userId: "admin-1",
        },
      ),
    ).rejects.toThrow(/already been settled/i);

    expect(createCashMock).toHaveBeenCalledTimes(1);
  });

  it("3. formats 1-tap vendor settlement WhatsApp summary message & link", () => {
    const msg = buildVendorSettlementWhatsAppMessage({
      hotelName: "Hotel Excella",
      periodFrom: "2026-12-01",
      periodTo: "2026-12-12",
      kotCount: 14,
      amountPaid: 6850,
      mode: "UPI",
      paymentReference: "UTR9988776655",
    });
    expect(msg).toBe(
      "Hotel Excella Vendor Settlement · Period: 2026-12-01 - 2026-12-12 · KOTs: 14 · Amount Paid: ₹6,850 · Mode: UPI · Ref: UTR9988776655",
    );
    const link = buildVendorSettlementWhatsAppLink("9888777666", msg);
    expect(link.startsWith("https://wa.me/919888777666?text=")).toBe(true);
  });

  it("4. upserts CSV menu re-uploads by case-insensitive trimmed dish name instead of duplicating rows", () => {
    const csvText = [
      "Sorter_by_Category,Type,Category,Name,Description,Price,ImageURL,Vendor_Price,Guest_Price,In_Stock",
      "1,Non-Veg,Biryani,  chicken biryani ,Updated Hyderabadi Dum,290,img1.jpg,210,290,true",
      "2,Veg,Biryani,Paneer Dum Biryani,New aromatic veg biryani,240,img2.jpg,170,240,true",
      "3,Veg,Biryani,Paneer Dum Biryani,Updated description inside same CSV,245,img2.jpg,175,245,true",
    ].join("\n");

    const parsed = parseMenuCsv(csvText);
    const plan = planMenuCsvUpsert({
      propertyId: "hotel-excella",
      kitchen: VENDOR_KITCHEN,
      existingItems: [
        {
          id: "item-existing-1",
          name: "Chicken Biryani",
          vendor_price: 180,
          guest_price: 260,
          pricing_status: "approved",
        },
      ],
      parsedRows: parsed,
    });

    expect(plan.updates).toHaveLength(1);
    expect(plan.updates[0].id).toBe("item-existing-1");
    expect(plan.updates[0].patch).toMatchObject({
      name: "chicken biryani",
      vendor_price: 210,
      guest_price: 290,
      description: "Updated Hyderabadi Dum",
      category: "Biryani",
      dietary_type: "Non-Veg",
      pricing_status: "approved",
    });

    expect(plan.inserts).toHaveLength(1);
    expect(plan.inserts[0].name).toBe("Paneer Dum Biryani");
    expect(plan.inserts[0].vendor_price).toBe(175);
    expect(plan.inserts[0].guest_price).toBe(245);
  });

  it("5. verifies Web Audio 523/659Hz chime synthesizer, header audio toggle, and KDS quick stock toggles", () => {
    const audioSrc = fs.readFileSync(path.join(REPO_ROOT, "src/lib/kds-audio.ts"), "utf8");
    expect(audioSrc).toContain("[523, 659]");
    expect(audioSrc).toContain("heos-kds-sound-enabled");
    expect(audioSrc).not.toContain("new Audio(");

    const kitchenSrc = fs.readFileSync(path.join(REPO_ROOT, "src/routes/_authenticated/kitchen.tsx"), "utf8");
    expect(kitchenSrc).toContain("useKdsAudio");
    expect(kitchenSrc).toContain("toggleMenuItemStock");

    const opsSrc = fs.readFileSync(path.join(REPO_ROOT, "src/routes/_authenticated/operations.food-orders.tsx"), "utf8");
    expect(opsSrc).toContain("useKdsAudio");
    expect(opsSrc).toContain("toggleMenuItemStock");
    expect(opsSrc).toContain("SettleVendorDialog");
  });
});

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildGuestFoodWhatsAppMessage,
  buildKitchenGroupWhatsAppUrl,
  buildKitchenKotMessage,
  buildStaffGroupOrderSummaryMessage,
  getFoodOrderingWindowStatus,
  resolveDiningTimelineStep,
  validateKitchenWaGroupUrl,
} from "@/lib/food-ordering-core";
import {
  createCanonicalFoodOrderServer,
  fetchPublicFoodOrderStatusServer,
} from "@/lib/food-ordering-server";
import { kitchenWaGroupSettingKey, listKitchenWaGroupUrls } from "@/lib/app-settings-api";

describe("Part A — Food Ordering WhatsApp, Live Tracking & Kitchen Group", () => {
  it("maps live order and KOT statuses to the 4-step DiningOrderTracking timeline", () => {
    expect(resolveDiningTimelineStep("received", ["new"])).toBe(0);
    expect(resolveDiningTimelineStep("sent_to_kitchen", ["sent_to_kitchen"])).toBe(1);
    expect(resolveDiningTimelineStep("preparing", ["preparing"])).toBe(2);
    expect(resolveDiningTimelineStep("ready", ["ready"])).toBe(2);
    expect(resolveDiningTimelineStep("delivered", ["delivered"])).toBe(3);
  });

  it("builds pre-filled WhatsApp group picker URL and validates Kitchen group invite URLs", () => {
    const kotMsg = buildKitchenKotMessage({
      hotelName: "Hotel Excella",
      kitchenName: "Main Kitchen",
      kitchenType: "in_house",
      kotReference: "KOT-1",
      orderReference: "FO-HEX-501",
      roomNumber: "202",
      guestName: "Raviraj",
      guestPhone: "9876543210",
      items: [{ quantity: 2, item_name: "Paneer Butter Masala", vendor_line_total: 320 }],
      vendorTotal: 320,
    });
    expect(kotMsg).not.toContain("₹");
    expect(kotMsg).not.toContain("320");
    expect(buildKitchenGroupWhatsAppUrl(kotMsg).startsWith("https://wa.me/?text=")).toBe(true);

    expect(validateKitchenWaGroupUrl("")).toEqual({ valid: true, normalized: "" });
    expect(validateKitchenWaGroupUrl("https://chat.whatsapp.com/AbCdEf123456")).toEqual({
      valid: true,
      normalized: "https://chat.whatsapp.com/AbCdEf123456",
    });
    expect(validateKitchenWaGroupUrl("https://evil.example.com/group").valid).toBe(false);
  });

  it("keeps Guest, Excella Team, and Kitchen WhatsApp templates aligned and minimal", () => {
    const guestMsg = buildGuestFoodWhatsAppMessage({
      hotelName: "Hotel Excella",
      orderReference: "FO-HEX-700",
      roomNumber: "101",
      guestName: "Anil",
      phone: "9876543210",
      items: [{ quantity: 1, item_name: "Jeera Rice", guest_line_total: 180 }],
      subtotal: 180,
      taxRate: 0.05,
      taxes: 9,
      total: 189,
    });
    expect(guestMsg).toContain("Order #: FO-HEX-700");
    expect(guestMsg).toContain("Total: ₹189");
    expect(guestMsg).not.toContain("Subtotal:");

    const teamMsg = buildStaffGroupOrderSummaryMessage({
      orderReference: "FO-HEX-700",
      roomNumber: "101",
      guestName: "Anil",
      phone: "9876543210",
      items: [{ quantity: 1, item_name: "Jeera Rice" }],
      total: 189,
    });
    expect(teamMsg).toBe(guestMsg);
  });

  it("fetchPublicFoodOrderStatusServer enforces property_id + phone/id match and omits vendor/kitchen secrets", async () => {
    const orders = [
      {
        id: "11111111-1111-4111-8111-111111111111",
        order_reference: "FO-HEX-888",
        property_id: "hotel-excella",
        booking_id: "bk-1",
        status: "preparing",
        created_at: "2026-12-28T06:00:00Z",
        subtotal: 400,
        taxes: 20,
        total: 420,
        tax_rate: 0.05,
        room_number: "104",
        guest_name: "Meera",
        phone: "+919876543210",
        notes: "No onion",
        folio_charge_id: null,
      },
    ];
    const mockDb: any = {
      from: (table: string) => {
        const filters: Array<(r: any) => boolean> = [];
        const chain: any = {
          select: () => chain,
          eq: (c: string, v: any) => {
            filters.push((r) => r[c] === v);
            return chain;
          },
          ilike: (c: string, v: string) => {
            const needle = v.replace(/%/g, "").toLowerCase();
            filters.push((r) => {
              const hay = String(r[c] ?? "").toLowerCase();
              return v.includes("%") ? hay.includes(needle) : hay === needle;
            });
            return chain;
          },
          order: () => chain,
          limit: () => chain,
          maybeSingle: async () => {
            const rowsByTable: Record<string, any[]> = {
              food_orders: orders,
              bookings: [{ id: "bk-1", property_id: "hotel-excella", booking_reference: "HEXB-900" }],
              properties: [{ id: "hotel-excella", name: "Hotel Excella", phone: "919999999999" }],
              app_settings: [],
            };
            const match = (rowsByTable[table] ?? []).find((r) => filters.every((f) => f(r))) ?? null;
            return { data: match, error: null };
          },
          then: (resolve: any) => {
            const rowsByTable: Record<string, any[]> = {
              food_orders: orders.filter((r) => filters.every((f) => f(r))),
              bookings: [{ id: "bk-1", property_id: "hotel-excella", booking_reference: "HEXB-900" }].filter((r) =>
                filters.every((f) => f(r)),
              ),
              food_order_kots: [{ status: "preparing", sent_to_kitchen_at: "2026-12-28T06:01:00Z", preparing_started_at: "2026-12-28T06:02:00Z", ready_at: null, delivered_at: null }],
              food_order_items: [{ item_name: "Dal Tadka", quantity: 2, guest_line_total: 400, notes: null }],
            };
            return resolve({ data: rowsByTable[table] ?? [], error: null });
          },
        };
        return chain;
      },
    };

    // Wrong property rejected
    await expect(
      fetchPublicFoodOrderStatusServer(
        { property_id: "hotel-the-sunrise-inn", order_reference: "FO-HEX-888", phone: "9876543210" },
        mockDb,
      ),
    ).rejects.toThrow(/not found/i);

    // Wrong phone rejected when legacy pair is explicitly provided
    await expect(
      fetchPublicFoodOrderStatusServer(
        { property_id: "hotel-excella", order_reference: "FO-HEX-888", phone: "9999999999" },
        mockDb,
      ),
    ).rejects.toThrow(/did not match/i);

    // Partial prefixes or 1-char queries must NOT match
    for (const prefix of ["FO", "HEX", "1"]) {
      await expect(
        fetchPublicFoodOrderStatusServer(
          { property_id: "hotel-excella", query: prefix },
          mockDb,
        ),
      ).rejects.toThrow(/not found/i);
    }

    // Room-number, order-ref-only, or booking-ref-only lookups return order progress WITHOUT leaking guest PII in guestWhatsappUrl
    for (const q of ["104", "Room 104", "FO-HEX-888", "HEXB-900"]) {
      const found = await fetchPublicFoodOrderStatusServer(
        { property_id: "hotel-excella", query: q },
        mockDb,
      );
      expect(found.order_reference).toBe("FO-HEX-888");
      expect(found.status).toBe("preparing");
      expect(found.guestWhatsappUrl).toBeNull();
      expect((found as any).vendor_total).toBeUndefined();
    }

    // Matching 10-digit phone lookup and saved order_id + order_reference still return guestWhatsappUrl
    const byPhone = await fetchPublicFoodOrderStatusServer(
      { property_id: "hotel-excella", query: "9876543210" },
      mockDb,
    );
    expect(byPhone.order_reference).toBe("FO-HEX-888");
    expect(byPhone.guestWhatsappUrl).toContain("wa.me/");

    const bySavedId = await fetchPublicFoodOrderStatusServer(
      {
        property_id: "hotel-excella",
        order_id: "11111111-1111-4111-8111-111111111111",
        order_reference: "FO-HEX-888",
      },
      mockDb,
    );
    expect(bySavedId.guestWhatsappUrl).toContain("wa.me/");

    // Valid lookup returns safe fields only
    const res = await fetchPublicFoodOrderStatusServer(
      { property_id: "hotel-excella", order_reference: "FO-HEX-888", phone: "9876543210" },
      mockDb,
    );
    expect(res.status).toBe("preparing");
    expect(res.kot_statuses).toEqual(["preparing"]);
    expect(res.items).toEqual([{ item_name: "Dal Tadka", quantity: 2, guest_line_total: 400, notes: null }]);
    expect((res as any).vendor_total).toBeUndefined();
    expect((res as any).whatsapp_phone).toBeUndefined();
    expect((res as any).whatsapp_group_url).toBeUndefined();
  });

  it("resolves per-kitchen WhatsApp group invite links independently and falls back when unset", async () => {
    const k1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const k2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const k3 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

    expect(kitchenWaGroupSettingKey(k1)).toBe(`food_kitchen_wa_group:${k1}`);
    expect(kitchenWaGroupSettingKey(k2)).toBe(`food_kitchen_wa_group:${k2}`);
    expect(kitchenWaGroupSettingKey(k1)).not.toBe(kitchenWaGroupSettingKey(k2));

    expect(await listKitchenWaGroupUrls([])).toEqual({});

    const rows = [
      { key: `food_kitchen_wa_group:${k1}`, value: { url: "https://chat.whatsapp.com/MainKitchen123" } },
      { key: `food_kitchen_wa_group:${k2}`, value: { url: "" } },
      { key: `food_kitchen_wa_group:${k3}`, value: { url: "https://evil.example.com/not-whatsapp" } },
    ];
    let queriedKeys: string[] = [];
    const mockDb: any = {
      from: (table: string) => ({
        select: () => ({
          in: (_col: string, keys: string[]) => {
            queriedKeys = keys;
            if (table !== "app_settings") return Promise.resolve({ data: [], error: null });
            return Promise.resolve({
              data: rows.filter((r) => keys.includes(r.key)),
              error: null,
            });
          },
        }),
      }),
    };

    const map = await listKitchenWaGroupUrls([k1, k2, k3, k1], mockDb);
    expect(queriedKeys).toHaveLength(3);
    expect(map[k1]).toBe("https://chat.whatsapp.com/MainKitchen123");
    expect(map[k2]).toBeUndefined();
    expect(map[k3]).toBeUndefined();
  });

  it("blocks public food orders from 10:25 PM IST until 7:00 AM IST", async () => {
    // 22:24 IST = 16:54 UTC -> open
    expect(getFoodOrderingWindowStatus(new Date("2026-12-28T16:54:00Z")).isOpen).toBe(true);
    // 22:25 IST = 16:55 UTC -> closed
    const closedAtCutoff = getFoodOrderingWindowStatus(new Date("2026-12-28T16:55:00Z"));
    expect(closedAtCutoff.isOpen).toBe(false);
    expect(closedAtCutoff.closedMessage).toContain("10:25 PM");
    // 23:45 IST = 18:15 UTC -> closed
    expect(getFoodOrderingWindowStatus(new Date("2026-12-28T18:15:00Z")).isOpen).toBe(false);
    // 06:59 IST = 01:29 UTC -> closed
    expect(getFoodOrderingWindowStatus(new Date("2026-12-29T01:29:00Z")).isOpen).toBe(false);
    // 07:00 IST = 01:30 UTC -> open
    expect(getFoodOrderingWindowStatus(new Date("2026-12-29T01:30:00Z")).isOpen).toBe(true);

    await expect(
      createCanonicalFoodOrderServer(
        {
          property_id: "hotel-excella",
          guest_name: "Late Guest",
          phone: "9876543210",
          items: [{ menu_item_id: "11111111-1111-4111-8111-111111111111", quantity: 1 }],
        } as any,
        { enforceOrderingHours: true, now: new Date("2026-12-28T16:55:00Z") },
      ),
    ).rejects.toThrow(/10:25 PM/i);

    const root = process.cwd();
    const fnSrc = fs.readFileSync(path.join(root, "src/lib/food-ordering.functions.ts"), "utf8");
    expect(fnSrc).toContain("enforceOrderingHours: true");
    const apiSrc = fs.readFileSync(path.join(root, "src/routes/api/public/food-orders.ts"), "utf8");
    expect(apiSrc).toContain("enforceOrderingHours: true");
  });

  it("collects 1-3 star private dining feedback with issue chips, comment box, and Reception alert", () => {
    const root = process.cwd();
    const trackingSrc = fs.readFileSync(
      path.join(root, "src/components/food-ordering/dining-order-tracking.tsx"),
      "utf8",
    );
    expect(trackingSrc).toContain("DINING_ISSUE_CHIPS");
    expect(trackingSrc).toContain("Send Privately to Front Desk");
    expect(trackingSrc).toContain("submitPublicReviewFeedbackFn");
    expect(trackingSrc).toContain("orderReference: order.order_reference");
    expect(trackingSrc).toContain("Or post directly on Google");

    const reviewFnSrc = fs.readFileSync(
      path.join(root, "src/lib/review-assistant.functions.ts"),
      "utf8",
    );
    expect(reviewFnSrc).toContain("orderReference");
    expect(reviewFnSrc).toContain('"dining"');
  });
});

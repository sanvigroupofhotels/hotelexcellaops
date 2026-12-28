import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { renderNotificationEmailHtml } from "@/routes/api/public/notification-email-dispatch";
import { buildDraftStaySyncPlan, persistDraftStayUpdate } from "@/lib/booking-engine.functions";

const root = resolve(process.cwd());

describe("PR C — P2 Isolation, Validation, Branding & Workflow Fixes", () => {
  it("excludes soft-deleted bookings from MCP occupancyRevenueSummaryTool", () => {
    const src = readFileSync(resolve(root, "src/lib/mcp/tools/reports.ts"), "utf8");
    expect(src).toContain('.from("bookings").select("id,status,check_in,check_out,amount").is("deleted_at", null)');
  });

  it("validates past check-in dates, max stay > 365 nights, and syncs booking_items in updateDraftStay", () => {
    const src = readFileSync(resolve(root, "src/lib/booking-engine.functions.ts"), "utf8");
    expect(src).toContain("assertBookingEngineStayDates");
    expect(src).toContain("Check-in date cannot be in the past.");
    expect(src).toContain("Stay length cannot exceed 365 nights.");
    expect(src).toContain("buildDraftStaySyncPlan");
    expect(src).toContain("persistDraftStayUpdate");
  });

  it("enforces MIME/extension allowlist (rejecting mismatched ext) on uploadPortalDocument and propagates customerPatch errors", () => {
    const src = readFileSync(resolve(root, "src/lib/portal.functions.ts"), "utf8");
    expect(src).toContain("ALLOWED_PORTAL_DOC_TYPES");
    expect(src).toContain("Unsupported document file type.");
    expect(src).toContain("File extension does not match document MIME type.");
    expect(src).toContain("if (custErr) throw custErr;");

    const engineSrc = readFileSync(resolve(root, "src/lib/booking-engine.functions.ts"), "utf8");
    expect(engineSrc).toContain("if (itemsLookupErr) throw itemsLookupErr;");
    expect(engineSrc).toContain("adults: line?.adults ?? guests");
  });

  it("uses property-specific branding in notification emails and prevents un-scoped non-central push broadcasts", () => {
    const sunriseHtml = renderNotificationEmailHtml({
      title: "New Booking",
      body: "Guest booked Room 101",
      url: "https://ops.hotelexcella.in/bookings",
      reference: "TSIB-101",
      type: "booking_created",
      priority: "normal",
      propertyName: "Hotel The Sunrise Inn",
    });
    expect(sunriseHtml).toContain("Hotel The Sunrise Inn · Operations");
    expect(sunriseHtml).toContain("Hotel The Sunrise Inn PMS");
    expect(sunriseHtml).not.toContain("Hotel Excella · Operations");

    const emailSrc = readFileSync(resolve(root, "src/routes/api/public/notification-email-dispatch.ts"), "utf8");
    expect(emailSrc).toContain('.from("properties" as any).select("name")');

    const pushSrc = readFileSync(resolve(root, "src/routes/api/public/push-dispatch.ts"), "utf8");
    expect(pushSrc).toContain('if (!notifPropertyId || notifPropertyId === "all") return false;');

    const wfSrc = readFileSync(resolve(root, ".github/workflows/conversion-outbox-dispatch.yml"), "utf8");
    expect(wfSrc).toContain("vars.CONVERSION_DISPATCH_URL");
  });

  it("preserves early_check_in/late_check_out fees and distributes multi-room guest allocations in buildDraftStaySyncPlan", () => {
    const plan = buildDraftStaySyncPlan({
      existingItems: [
        {
          id: "item-1",
          position: 0,
          check_in: "2026-05-01",
          check_out: "2026-05-02",
          room_type: "Deluxe",
          rate: 2500,
          adults: 2,
          children: 0,
          extra_adults: 0,
          subtotal: 2500,
          early_check_in: true,
          early_check_in_slot: "6-9",
          late_check_out: false,
          late_check_out_slot: null,
        },
        {
          id: "item-2",
          position: 1,
          check_in: "2026-05-01",
          check_out: "2026-05-02",
          room_type: "Deluxe",
          rate: 2500,
          adults: 2,
          children: 0,
          extra_adults: 0,
          subtotal: 2500,
          early_check_in: false,
          early_check_in_slot: null,
          late_check_out: true,
          late_check_out_slot: "1-4pm",
        },
      ],
      roomsRoomType: "Deluxe",
      guests: 5,
      check_in: "2026-05-10",
      check_out: "2026-05-12",
      nightlyRate: 3000,
      baseSubtotal: 6000,
    });

    expect(plan.itemUpdates).toHaveLength(2);
    const totalAdults = plan.itemUpdates.reduce((s, u) => s + u.next.adults, 0);
    const totalChildren = plan.itemUpdates.reduce((s, u) => s + u.next.children, 0);
    expect(totalAdults + totalChildren).toBe(5);
    // Room 1 has extra_adult (3 adults -> 1 extra_adult) + early check-in fee (6-9 slot = 50% of 3000 = 1500),
    // Room 2 has 2 adults + late check-out fee (1-4pm slot = 50% of 3000 = 1500)
    expect(plan.itemUpdates[0].next.extra_adults).toBe(1);
    expect(plan.itemUpdates[0].next.subtotal).toBeGreaterThan(6000);
    expect(plan.itemUpdates[1].next.subtotal).toBeGreaterThan(6000);
    expect(plan.finalSubtotal).toBe(
      plan.itemUpdates[0].next.subtotal + plan.itemUpdates[1].next.subtotal,
    );
  });

  it("rolls back bookings and previously updated booking_items when a child update fails in persistDraftStayUpdate", async () => {
    const bookingState: Record<string, any> = {
      "bk-1": { check_in: "2026-05-01", subtotal: 5000, amount: 5600 },
    };
    const itemState: Record<string, any> = {
      "item-1": { check_in: "2026-05-01", subtotal: 2500 },
      "item-2": { check_in: "2026-05-01", subtotal: 2500 },
    };
    let item2UpdateCalls = 0;
    const mockDb = {
      from: (table: string) => ({
        update: (patch: Record<string, any>) => ({
          eq: async (_col: string, id: string) => {
            if (table === "bookings") {
              bookingState[id] = { ...bookingState[id], ...patch };
              return { error: null };
            }
            if (table === "booking_items") {
              if (id === "item-2") {
                item2UpdateCalls++;
                if (item2UpdateCalls === 1) {
                  return { error: new Error("simulated_item_2_failure") };
                }
              }
              itemState[id] = { ...itemState[id], ...patch };
              return { error: null };
            }
            return { error: null };
          },
        }),
      }),
    };

    await expect(
      persistDraftStayUpdate(
        mockDb,
        "bk-1",
        { check_in: "2026-05-01", subtotal: 5000, amount: 5600 },
        { check_in: "2026-05-10", subtotal: 12000, amount: 13440 },
        [
          {
            id: "item-1",
            previous: { check_in: "2026-05-01", subtotal: 2500 },
            next: { check_in: "2026-05-10", subtotal: 6000 },
          },
          {
            id: "item-2",
            previous: { check_in: "2026-05-01", subtotal: 2500 },
            next: { check_in: "2026-05-10", subtotal: 6000 },
          },
        ],
      ),
    ).rejects.toThrow("simulated_item_2_failure");

    expect(bookingState["bk-1"]).toEqual({ check_in: "2026-05-01", subtotal: 5000, amount: 5600 });
    expect(itemState["item-1"]).toEqual({ check_in: "2026-05-01", subtotal: 2500 });
    expect(itemState["item-2"]).toEqual({ check_in: "2026-05-01", subtotal: 2500 });
  });

  it("uses update_draft_stay_atomic RPC when available and surfaces rollback failures instead of swallowing them", async () => {
    const rpcCalls: Array<{ fn: string; args: any }> = [];
    const rpcDb = {
      rpc: async (fn: string, args: any) => {
        rpcCalls.push({ fn, args });
        return { error: null };
      },
    };
    await persistDraftStayUpdate(
      rpcDb,
      "bk-rpc-1",
      { check_in: "2026-05-01" },
      { check_in: "2026-05-10", subtotal: 6000 },
      [{ id: "item-1", previous: { subtotal: 2500 }, next: { subtotal: 6000 } }],
    );
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0].fn).toBe("update_draft_stay_atomic");
    expect(rpcCalls[0].args.p_booking_id).toBe("bk-rpc-1");
    expect(rpcCalls[0].args.p_items).toEqual([{ id: "item-1", subtotal: 6000 }]);

    // When RPC is absent and both child update and rollback fail, surface both errors
    let item1Count = 0;
    const brokenRollbackDb = {
      from: (table: string) => ({
        update: () => ({
          eq: async (_col: string, id: string) => {
            if (table === "bookings") return { error: null };
            if (table === "booking_items" && id === "item-1") {
              item1Count++;
              return item1Count === 1
                ? { error: null }
                : { error: new Error("rollback_item1_failed") };
            }
            if (table === "booking_items" && id === "item-2") {
              return { error: new Error("child_item2_failed") };
            }
            return { error: null };
          },
        }),
      }),
    };

    await expect(
      persistDraftStayUpdate(
        brokenRollbackDb,
        "bk-rb-fail",
        { check_in: "2026-05-01" },
        { check_in: "2026-05-10" },
        [
          { id: "item-1", previous: { subtotal: 2500 }, next: { subtotal: 6000 } },
          { id: "item-2", previous: { subtotal: 2500 }, next: { subtotal: 6000 } },
        ],
      ),
    ).rejects.toThrow(/child_item2_failed.*rollback_item1_failed/);
  });
});

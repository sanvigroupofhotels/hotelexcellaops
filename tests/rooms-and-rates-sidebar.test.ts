import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const rateStore = vi.hoisted(() => {
  const upserts: Array<{ row: any; opts: any }> = [];
  const listCalls: string[] = [];

  const rowsByProperty: Record<string, any[]> = {
    "hotel-excella": [
      { room_type: "Oak", default_rate: 2500, weekday_rate: null, weekend_rate: null, updated_at: "2026-12-08T00:00:00Z" },
      { room_type: "Mapple", default_rate: 3500, weekday_rate: null, weekend_rate: null, updated_at: "2026-12-08T00:00:00Z" },
      { room_type: "Executive Suite", default_rate: 4500, weekday_rate: 4200, weekend_rate: 4800, updated_at: "2026-12-08T00:00:00Z" },
    ],
    "hotel-the-sunrise-inn": [
      { room_type: "Deluxe Single", default_rate: 2250, weekday_rate: null, weekend_rate: null, updated_at: "2026-12-08T00:00:00Z" },
      { room_type: "Deluxe Double", default_rate: 2500, weekday_rate: null, weekend_rate: null, updated_at: "2026-12-08T00:00:00Z" },
    ],
  };

  const makeFrom = (table: string) => {
    let eqProp = "hotel-excella";
    const chain: any = {
      select: () => chain,
      eq: (col: string, val: any) => {
        if (col === "property_id") eqProp = val;
        return chain;
      },
      order: () => chain,
      upsert: async (row: any, opts: any) => {
        upserts.push({ row, opts });
        return { error: null };
      },
      then: (resolve: (v: any) => void) => {
        if (table === "room_rates") {
          listCalls.push(eqProp);
          return resolve({ data: rowsByProperty[eqProp] ?? [], error: null });
        }
        return resolve({ data: [], error: null });
      },
    };
    return chain;
  };

  return {
    upserts,
    listCalls,
    rowsByProperty,
    supabase: {
      auth: { getUser: async () => ({ data: { user: { id: "admin-1" } } }) },
      from: (t: string) => makeFrom(t),
    },
  };
});

vi.mock("@/integrations/supabase/client", () => ({
  supabase: rateStore.supabase,
}));

vi.mock("@tanstack/react-router", () => ({
  Link: () => null,
  useRouterState: () => "/",
}));

import { listRoomRates, upsertRoomRate } from "@/lib/rates-api";
import { mapRoomRatesToCategories } from "@/hooks/use-property-room-types";
import {
  getVisibleGroupItems,
  isGroupSectionActive,
  roomsRatesChildren,
} from "@/components/app-sidebar";
import { roomTypes } from "@/lib/mock-data";

describe("Rooms & Rates Sidebar + Universal Multi-Property Categories", () => {
  beforeEach(() => {
    rateStore.upserts.length = 0;
    rateStore.listCalls.length = 0;
  });

  it("1. removes Hotel Excella bypass from usePropertyRoomTypes and queries room_rates for every property", async () => {
    const hookSrc = readFileSync(
      resolve(process.cwd(), "src/hooks/use-property-room-types.ts"),
      "utf8",
    );
    expect(hookSrc).not.toContain("ORIGINAL_PROPERTY_ID");
    expect(hookSrc).toContain("enabled: Boolean(propertyId)");

    const excellaRates = await listRoomRates("hotel-excella");
    expect(rateStore.listCalls).toContain("hotel-excella");
    expect(mapRoomRatesToCategories(excellaRates)).toEqual([
      { name: "Oak", rate: 2500 },
      { name: "Mapple", rate: 3500 },
      { name: "Executive Suite", rate: 4500 },
    ]);

    // Empty / loading safely falls back to static defaults
    expect(mapRoomRatesToCategories([])).toEqual(roomTypes);
    expect(mapRoomRatesToCategories(undefined)).toEqual(roomTypes);
  });

  it("2. returns Sunrise Inn categories cleanly without Excella cross-contamination", async () => {
    const sunriseRates = await listRoomRates("hotel-the-sunrise-inn");
    expect(rateStore.listCalls).toContain("hotel-the-sunrise-inn");
    expect(mapRoomRatesToCategories(sunriseRates)).toEqual([
      { name: "Deluxe Single", rate: 2250 },
      { name: "Deluxe Double", rate: 2500 },
    ]);
  });

  it("3. exposes Rooms & Rates (/rooms, /rates) to Admin/Owner and hides it from non-admin staff", () => {
    const adminVisible = getVisibleGroupItems(roomsRatesChildren, {
      isAdmin: true,
      isLoading: false,
      has: () => true,
      hasAny: () => true,
    });
    expect(adminVisible.map((c) => c.to)).toEqual(["/rooms", "/rates", "/rates/fabhotels"]);
    expect(adminVisible.map((c) => c.label)).toEqual(["Room Master", "Rates & Pricing", "FabHotel Rates"]);

    const staffVisible = getVisibleGroupItems(roomsRatesChildren, {
      isAdmin: false,
      isLoading: false,
      has: () => true,
      hasAny: () => true,
    });
    expect(staffVisible).toEqual([]);

    expect(isGroupSectionActive("/rooms", "", roomsRatesChildren)).toBe(true);
    expect(isGroupSectionActive("/rates", "", roomsRatesChildren)).toBe(true);
    expect(isGroupSectionActive("/reporting/payments", "", roomsRatesChildren)).toBe(false);
  });

  it("4. upserts new category rates scoped strictly by (property_id, room_type)", async () => {
    await upsertRoomRate(
      {
        room_type: "Deluxe Triple",
        default_rate: 3100,
        weekday_rate: 2900,
        weekend_rate: 3400,
      },
      "hotel-the-sunrise-inn",
    );

    expect(rateStore.upserts).toHaveLength(1);
    expect(rateStore.upserts[0].row).toMatchObject({
      property_id: "hotel-the-sunrise-inn",
      room_type: "Deluxe Triple",
      default_rate: 3100,
      weekday_rate: 2900,
      weekend_rate: 3400,
    });
    expect(rateStore.upserts[0].opts).toEqual({ onConflict: "property_id,room_type" });
  });

  it("5. includes Add Category / Rate dialog in rates.tsx and removes Oak/Mapple fallback in rooms.tsx", () => {
    const ratesSrc = readFileSync(resolve(process.cwd(), "src/routes/_authenticated/rates.tsx"), "utf8");
    expect(ratesSrc).toContain("Add Category / Rate");
    expect(ratesSrc).toContain("AddCategoryRateDialog");

    const roomsSrc = readFileSync(resolve(process.cwd(), "src/routes/_authenticated/rooms.tsx"), "utf8");
    expect(roomsSrc).not.toContain('["Oak", "Mapple"]');
    expect(roomsSrc).toContain("Custom Category");
  });
});

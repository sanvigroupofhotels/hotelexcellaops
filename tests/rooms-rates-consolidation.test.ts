import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  buildConsolidatedCategories,
  getRenameCategoryImpact,
  renameRoomCategory,
} from "@/lib/rates-api";
import {
  DEFAULT_BLOCK_REASONS,
  resolveBlockReasonOptions,
} from "@/components/block-room-dialog";

const root = process.cwd();

describe("Rooms & Rates Consolidation", () => {
  it("keeps Drizzle 0101 and Supabase 20261227080000 migrations identical and chained", () => {
    const drizzleSql = fs.readFileSync(
      path.join(root, "drizzle/migrations/0101_rename_room_category_rpc.sql"),
      "utf8",
    );
    const supabaseSql = fs.readFileSync(
      path.join(root, "supabase/migrations/20261227080000_rename_room_category_rpc.sql"),
      "utf8",
    );
    expect(drizzleSql).toBe(supabaseSql);
    expect(drizzleSql).toContain("CREATE OR REPLACE FUNCTION public.rename_room_category");
    expect(drizzleSql).toContain("public.is_admin()");
    expect(drizzleSql).toContain("public.has_property_access(v_pid)");
    expect(drizzleSql).toContain("room_category_mappings");
    expect(drizzleSql).toContain("fabhotels_rates:");

    const journal = JSON.parse(
      fs.readFileSync(path.join(root, "drizzle/migrations/meta/_journal.json"), "utf8"),
    );
    const entry = journal.entries.find((e: any) => e.tag === "0101_rename_room_category_rpc");
    expect(entry).toMatchObject({ idx: 101, tag: "0101_rename_room_category_rpc" });

    const prevSnap = JSON.parse(
      fs.readFileSync(path.join(root, "drizzle/migrations/meta/0100_snapshot.json"), "utf8"),
    );
    const currSnap = JSON.parse(
      fs.readFileSync(path.join(root, "drizzle/migrations/meta/0101_snapshot.json"), "utf8"),
    );
    expect(currSnap.prevId).toBe(prevSnap.id);
  });

  it("buildConsolidatedCategories surfaces normal, room-only, and rate-only categories", () => {
    const result = buildConsolidatedCategories(
      [
        { room_type: "Deluxe Double" },
        { room_type: "Deluxe Double" },
        { room_type: "Executive Double Room" },
      ],
      [
        { room_type: "Deluxe Double", default_rate: 2500, weekday_rate: null, weekend_rate: null, updated_at: "" },
        { room_type: "Suite", default_rate: 4500, weekday_rate: null, weekend_rate: null, updated_at: "" },
      ],
    );

    expect(result).toEqual([
      {
        name: "Deluxe Double",
        roomCount: 2,
        hasRate: true,
        rateRow: expect.objectContaining({ room_type: "Deluxe Double", default_rate: 2500 }),
      },
      {
        name: "Executive Double Room",
        roomCount: 1,
        hasRate: false,
        rateRow: null,
      },
      {
        name: "Suite",
        roomCount: 0,
        hasRate: true,
        rateRow: expect.objectContaining({ room_type: "Suite", default_rate: 4500 }),
      },
    ]);
  });

  it("resolveBlockReasonOptions uses display labels, falls back to defaults when empty, and appends Other", () => {
    expect(resolveBlockReasonOptions([])).toEqual([...DEFAULT_BLOCK_REASONS, "Other"]);

    const custom = resolveBlockReasonOptions([
      { label: "Maintenance", active: true },
      { label: "Owner Use", active: true },
      { label: "Old Hidden", active: false },
    ]);
    expect(custom).toEqual(["Maintenance", "Owner Use", "Other"]);
  });

  it("getRenameCategoryImpact counts property-scoped rooms, future overrides, OTA mappings, and FabHotel rules", async () => {
    const mockClient: any = {
      from: (table: string) => {
        const filters: Array<(r: any) => boolean> = [];
        const chain: any = {
          select: () => chain,
          eq: (col: string, val: any) => {
            filters.push((r) => r[col] === val);
            return chain;
          },
          gte: (col: string, val: any) => {
            filters.push((r) => r[col] >= val);
            return chain;
          },
          in: (col: string, vals: any[]) => {
            filters.push((r) => vals.includes(r[col]));
            return chain;
          },
          then: (resolve: any) => {
            const dataByTable: Record<string, any[]> = {
              rooms: [
                { id: "r1", property_id: "hotel-the-sunrise-inn", room_type: "Executive Double Room" },
                { id: "r2", property_id: "hotel-excella", room_type: "Executive Double Room" },
              ],
              rate_overrides: [
                { id: "o1", property_id: "hotel-the-sunrise-inn", room_type: "Executive Double Room", date: "2099-01-01" },
              ],
              integrations: [
                {
                  id: "i1",
                  property_id: "hotel-the-sunrise-inn",
                  config: { property_id: "hotel-the-sunrise-inn", room_category_mappings: { "Exec Dbl": "Executive Double Room" } },
                },
                {
                  id: "i2",
                  property_id: "hotel-excella",
                  config: { property_id: "hotel-excella", room_category_mappings: { "Exec Dbl": "Executive Double Room" } },
                },
              ],
              app_settings: [
                {
                  key: "fabhotels_rates:hotel-the-sunrise-inn",
                  value: { rules: [{ id: "1", room_type: "Executive Double Room" }] },
                },
              ],
            };
            return resolve({
              data: (dataByTable[table] ?? []).filter((r) => filters.every((f) => f(r))),
              error: null,
            });
          },
        };
        return chain;
      },
    };

    const impact = await getRenameCategoryImpact("Executive Double Room", "hotel-the-sunrise-inn", mockClient);
    expect(impact).toEqual({
      roomsCount: 1,
      futureOverridesCount: 1,
      integrationsCount: 1,
      fabhotelsRulesCount: 1,
    });
  });

  it("renameRoomCategory calls atomic RPC and rejects Group View 'all'", async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: {
        rooms_updated: 3,
        rates_updated: 1,
        overrides_updated: 2,
        integrations_updated: 1,
        fabhotels_rules_updated: 1,
      },
      error: null,
    });
    const res = await renameRoomCategory("Oak", "Oak Deluxe", "hotel-excella", { rpc });
    expect(rpc).toHaveBeenCalledWith("rename_room_category", {
      p_property_id: "hotel-excella",
      p_old_name: "Oak",
      p_new_name: "Oak Deluxe",
    });
    expect(res.rooms_updated).toBe(3);

    await expect(renameRoomCategory("Oak", "Oak Deluxe", "all", { rpc })).rejects.toThrow(/specific property/i);
  });

  it("removes Rooms group from Master Data and scopes Master Data sidebar link to master.others", () => {
    const masterDataSrc = fs.readFileSync(
      path.join(root, "src/routes/_authenticated/master-data.tsx"),
      "utf8",
    );
    expect(masterDataSrc).not.toContain('key: "block_reason"');
    expect(masterDataSrc).not.toContain('key: "room_category"');

    const sidebarSrc = fs.readFileSync(
      path.join(root, "src/components/app-sidebar.tsx"),
      "utf8",
    );
    expect(sidebarSrc).toContain('{ to: "/master-data", label: "Master Data", icon: Database, permission: "master.others" }');
  });
});

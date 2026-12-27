import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { renameRoomCategory } from "@/lib/rates-api";
import { DEFAULT_BLOCK_REASONS, resolveBlockReasonOptions } from "@/components/block-room-dialog";
import { getVisibleGroupItems, roomsRatesChildren } from "@/components/app-sidebar";

const REPO_ROOT = path.resolve(__dirname, "..");

describe("Rooms & Rates Consolidation, Rename RPC & Block Reasons", () => {
  it("1. renameRoomCategory validates concrete propertyId, non-empty names, and invokes rename_room_category RPC", async () => {
    const rpc = vi.fn(async () => ({
      data: {
        rooms: 4,
        active_booking_items: 2,
        room_rates: 1,
        rate_overrides: 6,
        integrations_updated: 1,
        fabhotels_rules_updated: 2,
      },
      error: null,
    }));

    await expect(renameRoomCategory("Oak", "Oak Room", "all", { rpc })).rejects.toThrow(/specific property/i);
    await expect(renameRoomCategory("Oak", "Oak", "hotel-excella", { rpc })).rejects.toThrow(/different/i);

    const res = await renameRoomCategory("Oak", "Oak Room", "hotel-excella", { rpc });
    expect(rpc).toHaveBeenCalledWith("rename_room_category", {
      p_property_id: "hotel-excella",
      p_old_name: "Oak",
      p_new_name: "Oak Room",
    });
    expect(res).toEqual({
      rooms: 4,
      active_booking_items: 2,
      room_rates: 1,
      rate_overrides: 6,
      integrations_updated: 1,
      fabhotels_rules_updated: 2,
    });
  });

  it("2. resolveBlockReasonOptions uses active display labels, falls back to defaults, and appends Other", () => {
    expect(resolveBlockReasonOptions([])).toEqual([...DEFAULT_BLOCK_REASONS, "Other"]);

    const custom = resolveBlockReasonOptions([
      { value: "owner_use", label: "Owner Use", active: true },
      { value: "pest_control", label: "Pest Control", active: true },
      { value: "old_reason", label: "Old Reason", active: false },
    ]);
    expect(custom).toEqual(["Owner Use", "Pest Control", "Other"]);
  });

  it("3. Rooms & Rates sidebar items remain visible to both Owner and Super Admin, but hidden from staff", () => {
    const ownerVisible = getVisibleGroupItems(roomsRatesChildren, {
      isAdmin: true,
      isLoading: false,
      has: () => true,
      hasAny: () => true,
      role: "owner",
    });
    expect(ownerVisible.map((i) => i.to)).toEqual(["/rooms", "/rates", "/rates/fabhotels"]);

    const superAdminVisible = getVisibleGroupItems(roomsRatesChildren, {
      isAdmin: true,
      isLoading: false,
      has: () => true,
      hasAny: () => true,
      role: "admin",
    });
    expect(superAdminVisible.map((i) => i.to)).toEqual(["/rooms", "/rates", "/rates/fabhotels"]);

    const staffVisible = getVisibleGroupItems(roomsRatesChildren, {
      isAdmin: false,
      isLoading: false,
      has: () => true,
      hasAny: () => true,
      role: "fo_staff",
    });
    expect(staffVisible).toEqual([]);
  });

  it("4. migration 0101 authorizes owner+admin, updates active booking_items, preserves historical stays, and handles nested FabHotels rules", () => {
    const sql = fs.readFileSync(
      path.join(REPO_ROOT, "drizzle/migrations/0101_rooms_rates_consolidation_and_block_reasons_rls.sql"),
      "utf8",
    );
    expect(sql).toContain("ur.role::text IN ('admin', 'owner')");
    expect(sql).toContain("UPDATE public.booking_items bi");
    expect(sql).toContain("NOT IN ('Checked-Out', 'Cancelled', 'No-Show', 'Removed')");
    expect(sql).toContain("v_fab_val->'rules'");
    expect(sql).toContain("AS RESTRICTIVE");
    expect(sql).toContain("ur.role::text = 'admin'");
  });

  it("5. BlockRoomDialog scopes block_reason query to the room's propertyId", () => {
    const dialogSrc = fs.readFileSync(path.join(REPO_ROOT, "src/components/block-room-dialog.tsx"), "utf8");
    const hvSrc = fs.readFileSync(path.join(REPO_ROOT, "src/routes/_authenticated/house-view.tsx"), "utf8");
    expect(dialogSrc).toContain('useMasterData("block_reason", [...DEFAULT_BLOCK_REASONS], scopedProp)');
    expect(hvSrc).toContain("propertyId={room?.property_id ?? activePropertyId}");
  });
});

import { describe, expect, it, vi } from "vitest";
import { renameRoomCategory } from "@/lib/rates-api";
import { DEFAULT_BLOCK_REASONS, resolveBlockReasonOptions } from "@/components/block-room-dialog";
import { getVisibleGroupItems, roomsRatesChildren } from "@/components/app-sidebar";

describe("Rooms & Rates Consolidation, Rename RPC & Block Reasons", () => {
  it("1. renameRoomCategory validates concrete propertyId, non-empty names, and invokes rename_room_category RPC", async () => {
    const rpc = vi.fn(async () => ({
      data: {
        rooms: 4,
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
});

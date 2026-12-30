import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { mergeBulkCheckInDrafts } from "@/components/bulk-check-in-dialog";

const root = resolve(process.cwd());

describe("BulkCheckInDialog & RoomAssignmentDialog React #185 loop prevention", () => {
  it("returns the exact same drafts reference on repeated renders while queries are pending", () => {
    const items = [
      {
        id: "item-1",
        room_type: "Oak",
        assigned_room_id: null,
        primary_occupant_name: "",
        primary_phone: "",
        operational_notes: "",
      },
      {
        id: "item-2",
        room_type: "Oak",
        assigned_room_id: null,
        primary_occupant_name: "Guest Two",
        primary_phone: "9876543210",
        operational_notes: "",
      },
    ];

    const first = mergeBulkCheckInDrafts(
      {},
      items,
      [],
      "Mr Guest",
      "2026-12-30",
      "2026-12-31",
    );
    expect(Object.keys(first)).toEqual(["item-1", "item-2"]);
    expect(first["item-1"].occupantName).toBe("Mr Guest");
    expect(first["item-2"].occupantName).toBe("Guest Two");

    // Repeated effect runs with unchanged operationalItems must bail out and return `prev`
    const second = mergeBulkCheckInDrafts(
      first,
      items,
      [],
      "Mr Guest",
      "2026-12-30",
      "2026-12-31",
    );
    expect(second).toBe(first);

    // Even once assignments arrive with a new array reference, existing drafts stay stable
    const third = mergeBulkCheckInDrafts(
      second,
      items,
      [{ item_id: "item-1", room_id: "r-101", start_date: "2026-12-30", end_date: "2026-12-31" }],
      "Mr Guest",
      "2026-12-30",
      "2026-12-31",
    );
    expect(third).toBe(first);
  });

  it("uses module-level EMPTY_ARRAY / EMPTY_SET constants instead of inline useQuery defaults", () => {
    for (const rel of [
      "src/components/bulk-check-in-dialog.tsx",
      "src/components/room-assignment-dialog.tsx",
    ]) {
      const src = readFileSync(resolve(root, rel), "utf8");
      expect(src).toContain("const EMPTY_ARRAY: any[] = [];");
      expect(src).toContain("const EMPTY_SET: ReadonlySet<string> = new Set();");
      expect(src).not.toMatch(/data:\s*\w+\s*=\s*\[\]/);
      expect(src).not.toMatch(/data:\s*\w+\s*=\s*new Set/);
    }
  });
});

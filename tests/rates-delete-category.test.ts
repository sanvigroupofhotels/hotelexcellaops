import { describe, expect, it } from "vitest";
import { deleteRoomRate } from "@/lib/rates-api";

function makeMockClient(seed: {
  rooms?: Array<{ id: string; property_id: string; room_type: string }>;
  room_rates?: Array<{ property_id: string; room_type: string }>;
  rate_overrides?: Array<{ property_id: string; room_type: string; date: string }>;
}) {
  const tables: Record<string, any[]> = {
    rooms: [...(seed.rooms ?? [])],
    room_rates: [...(seed.room_rates ?? [])],
    rate_overrides: [...(seed.rate_overrides ?? [])],
  };

  return {
    tables,
    from: (tableName: string) => {
      const filters: Array<(r: any) => boolean> = [];
      let isDelete = false;
      const chain: any = {
        select: () => chain,
        delete: () => {
          isDelete = true;
          return chain;
        },
        eq: (col: string, val: any) => {
          filters.push((r) => r[col] === val);
          return chain;
        },
        then: (resolve: any) => {
          if (isDelete) {
            tables[tableName] = tables[tableName].filter((r) => !filters.every((f) => f(r)));
            return resolve({ data: null, error: null });
          }
          return resolve({
            data: tables[tableName].filter((r) => filters.every((f) => f(r))),
            error: null,
          });
        },
      };
      return chain;
    },
  };
}

describe("deleteRoomRate", () => {
  it("blocks deletion when physical rooms in Room Master still use the category", async () => {
    const client = makeMockClient({
      rooms: [{ id: "r1", property_id: "hotel-excella", room_type: "Oak" }],
      room_rates: [{ property_id: "hotel-excella", room_type: "Oak" }],
    });

    await expect(deleteRoomRate("Oak", "hotel-excella", client)).rejects.toThrow(/Room Master/i);
    expect(client.tables.room_rates).toHaveLength(1);
  });

  it("deletes category rate and its overrides when no physical rooms use it", async () => {
    const client = makeMockClient({
      rooms: [{ id: "r1", property_id: "hotel-excella", room_type: "Oak Room" }],
      room_rates: [
        { property_id: "hotel-excella", room_type: "Oak Room" },
        { property_id: "hotel-excella", room_type: "Oak" },
      ],
      rate_overrides: [
        { property_id: "hotel-excella", room_type: "Oak", date: "2026-12-27" },
        { property_id: "hotel-excella", room_type: "Oak Room", date: "2026-12-27" },
      ],
    });

    await deleteRoomRate("Oak", "hotel-excella", client);
    expect(client.tables.room_rates).toEqual([{ property_id: "hotel-excella", room_type: "Oak Room" }]);
    expect(client.tables.rate_overrides).toEqual([
      { property_id: "hotel-excella", room_type: "Oak Room", date: "2026-12-27" },
    ]);
  });
});

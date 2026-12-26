import { describe, it, expect, vi } from "vitest";

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {},
}));

import { mapRoomRatesToCategories } from "@/hooks/use-property-room-types";
import { roomTypes } from "@/lib/mock-data";

describe("mapRoomRatesToCategories (Room Master + Rates sync)", () => {
  it("merges room_rates with Room Master categories without duplicating case-insensitive matches", () => {
    const result = mapRoomRatesToCategories(
      [{ room_type: "Oak Room", default_rate: 2500 }],
      [
        { room_type: "oak room" },
        { room_type: "Sunrise Deluxe" },
        { room_type: "Sunrise Executive" },
      ],
    );
    expect(result).toEqual([
      { name: "Oak Room", rate: 2500 },
      { name: "Sunrise Deluxe", rate: 0 },
      { name: "Sunrise Executive", rate: 0 },
    ]);
  });

  it("uses Room Master categories when room_rates is empty instead of falling back to defaults", () => {
    const result = mapRoomRatesToCategories(
      [],
      [{ room_type: "Sunrise Deluxe" }, { room_type: "Sunrise Suite" }],
    );
    expect(result).toEqual([
      { name: "Sunrise Deluxe", rate: 0 },
      { name: "Sunrise Suite", rate: 0 },
    ]);
  });

  it("falls back to static roomTypes only when both room_rates and rooms are empty", () => {
    expect(mapRoomRatesToCategories([], [])).toEqual(roomTypes);
    expect(mapRoomRatesToCategories(null, null)).toEqual(roomTypes);
  });
});

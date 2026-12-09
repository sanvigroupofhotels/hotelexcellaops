import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { buildOtaImport, resolveOtaRooms, sanitizeOtaItemForDb } from "@/lib/ota-import-rules";
import { normalizeRoomType } from "@/lib/booking-room-assignments-api";
import { deriveRequiredMix } from "@/components/room-assignment-dialog";

describe("OTA Booking Items Persistence & Check-In Fallback", () => {
  it("resolves FabHotels Deluxe Room to Oak Room", () => {
    const res = resolveOtaRooms("1 Deluxe Room", null);
    expect(res.rooms).toBe(1);
    expect(res.room_type).toBe("Oak Room");
  });

  it("produces synthetic items and sanitizes in-memory allocation fields for database insertion", () => {
    const plan = buildOtaImport(
      {
        room_details: "1 Deluxe Room",
        guests: 2,
        check_in: "2026-12-08",
        check_out: "2026-12-09",
        total_amount: 1734,
        payment_mode: "Prepaid",
      },
      0.05,
    );

    expect(plan.items).toHaveLength(1);
    expect(plan.items[0].room_type).toBe("Oak Room");
    expect(plan.items[0]).toHaveProperty("adults_per_room");
    expect(plan.items[0]).toHaveProperty("extra_adults_per_room");

    const sanitized = plan.items.map(sanitizeOtaItemForDb);
    expect(sanitized[0]).not.toHaveProperty("adults_per_room");
    expect(sanitized[0]).not.toHaveProperty("extra_adults_per_room");
    expect(sanitized[0]).toHaveProperty("room_type", "Oak Room");
    expect(sanitized[0]).toHaveProperty("adults", 2);
    expect(sanitized[0]).toHaveProperty("position", 0);
  });

  it("derives Oak category fallback from booking.room_details when booking_items is empty", () => {
    const categories = ["Mapple", "Oak"];
    const canonicalize = (raw?: string | null) => {
      const n = normalizeRoomType(raw);
      return categories.find((c) => normalizeRoomType(c) === n) ?? (raw || "").trim();
    };

    const singleDeluxe = deriveRequiredMix({
      items: [],
      roomDetails: "1 Deluxe Room",
      canonicalize,
    });
    expect(singleDeluxe).toEqual({ Oak: 1 });

    const twoExec = deriveRequiredMix({
      items: [],
      roomDetails: "2 Executive Room",
      canonicalize,
    });
    expect(twoExec).toEqual({ Mapple: 2 });

    const withItems = deriveRequiredMix({
      items: [{ room_type: "Oak Room", rooms: 3 }],
      roomDetails: "1 Executive Room",
      canonicalize,
    });
    expect(withItems).toEqual({ Oak: 3 });
  });

  it("sanitizes both refresh_unassigned_ota_items and direct inserts in hotelzify-poll.ts and backs migration 0039", () => {
    const pollSrc = readFileSync(resolve(process.cwd(), "src/routes/api/public/hotelzify-poll.ts"), "utf8");
    expect(pollSrc).toContain("syntheticItems.map(sanitizeOtaItemForDb)");
    expect(pollSrc).toContain("...sanitizeOtaItemForDb(item)");

    const sql = readFileSync(resolve(process.cwd(), "drizzle/migrations/0039_repair_missing_ota_booking_items.sql"), "utf8");
    expect(sql).toContain("HEXB-6C3CBD");
    expect(sql).toContain("HEXB-BEC3C5");
    expect(sql).toContain("'Oak Room'");
  });
});

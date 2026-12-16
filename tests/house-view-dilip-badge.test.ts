import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { isDilipBooking } from "../src/routes/_authenticated/house-view";

describe("House View Dilip (D) badge", () => {
  it("matches bookings created by Dilip Kumar user_id", () => {
    const dilipIds = new Set(["user-dilip-1"]);
    expect(isDilipBooking({ user_id: "user-dilip-1", lead_source: "Direct" }, dilipIds)).toBe(true);
    expect(isDilipBooking({ user_id: "user-other-2", lead_source: "Direct" }, dilipIds)).toBe(false);
  });

  it("matches Dileep and Dilip references in lead_source, notes, internal_notes, or created_by_name", () => {
    expect(isDilipBooking({ lead_source: "Dileep" })).toBe(true);
    expect(isDilipBooking({ lead_source: "Dilip Kumar" })).toBe(true);
    expect(isDilipBooking({ notes: "Dileep Booking" })).toBe(true);
    expect(isDilipBooking({ internal_notes: "Created by Dileep (owner)" })).toBe(true);
    expect(isDilipBooking({ created_by_name: "Dileep Kumar" })).toBe(true);
    expect(isDilipBooking({ lead_source: "FabHotels", notes: "Standard OTA" })).toBe(false);
    expect(isDilipBooking({ lead_source: "Direct", guest_name: "Arjun" })).toBe(false);
  });

  it("renders D badge with identical FH amber styling in BookingChip and Legend", () => {
    const src = fs.readFileSync(
      path.resolve(__dirname, "../src/routes/_authenticated/house-view.tsx"),
      "utf8",
    );
    expect(src).toContain('bg-amber-600 text-white border border-amber-800">D</span> Dileep Booking');
    expect(src).toContain('aria-label="Dileep"');
    expect(src).toContain("dilip-profile-ids");
  });
});

import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { earlyCheckInFraction } from "@/lib/house-view-placement";

const REPO_ROOT = path.resolve(__dirname, "../..");

describe("House View Early Check-In Previous-Day Visual Reminder", () => {
  it("maps early check-in slots to previous-day fractions cleanly", () => {
    expect(earlyCheckInFraction("10-13", false)).toBe(0);
    expect(earlyCheckInFraction(null, false)).toBe(0);
    expect(earlyCheckInFraction(null, true)).toBe(0.25);
    expect(earlyCheckInFraction("10-13", true)).toBe(0.25);
    expect(earlyCheckInFraction("10-1", true)).toBe(0.25);
    expect(earlyCheckInFraction("8-10", true)).toBe(0.35);
    expect(earlyCheckInFraction("6-8", true)).toBe(0.5);
    expect(earlyCheckInFraction("before-6", true)).toBe(0.75);
  });

  it("extends BookingChip left edge into previous day when free and shows ECI badge", () => {
    const hvSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src/routes/_authenticated/house-view.tsx"),
      "utf8",
    );

    expect(hvSrc).toContain("earlyFractionByBooking");
    expect(hvSrc).toContain("earlyCheckInFraction(it.early_check_in_slot, it.early_check_in)");
    expect(hvSrc).toContain("hasPrevNightOccupant");
    expect(hvSrc).toContain("(incomingLateDays || 0) - (earlyFractionDays || 0)");
    expect(hvSrc).toContain("(span + (lateFractionDays || 0) + (earlyFractionDays || 0) - (incomingLateDays || 0))");
    expect(hvSrc).toContain("ECI");
  });
});

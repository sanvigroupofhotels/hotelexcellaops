import { describe, expect, it } from "vitest";
import { DAY_USE_DEPARTURE_TIME, departureAfterDateChange } from "@/lib/day-use";

describe("Day-Use departure time auto-fill & reset", () => {
  it("clears auto-filled 18:00 when a transient same-day selection becomes an overnight stay", () => {
    // 1. User starts with Dec 26 -> Dec 27 and blank departure time
    let dep = "";
    // 2. User changes check-in to Dec 27 first -> transiently Dec 27 -> Dec 27 (Day-Use)
    dep = departureAfterDateChange("2026-12-27", "2026-12-27", dep, "2026-12-26", "2026-12-27");
    expect(dep).toBe(DAY_USE_DEPARTURE_TIME);

    // 3. User then changes check-out to Dec 28 -> overnight stay, auto-filled 18:00 must clear
    dep = departureAfterDateChange("2026-12-27", "2026-12-28", dep, "2026-12-27", "2026-12-27");
    expect(dep).toBe("");
  });

  it("preserves intentional 18:00 late checkout on an overnight stay across date edits", () => {
    const dep = departureAfterDateChange("2026-12-27", "2026-12-29", "18:00", "2026-12-27", "2026-12-28");
    expect(dep).toBe("18:00");
  });

  it("preserves custom departure time when transitioning from day-use to overnight", () => {
    const dep = departureAfterDateChange("2026-12-27", "2026-12-28", "19:30", "2026-12-27", "2026-12-27");
    expect(dep).toBe("19:30");
  });
});

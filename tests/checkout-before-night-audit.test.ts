import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { effectiveCheckoutDate } from "@/lib/early-checkout";
import { resolveSegmentCloseDate } from "@/lib/booking-item-operations-api";
import { vacateDate } from "@/lib/house-view-placement";

const REPO_ROOT = process.cwd();

describe("Checkout segment closing date before Night Audit completes", () => {
  it("a) keeps end_date = 2026-12-29 on on-time multi-room item checkout when business_date lags on 2026-12-28", () => {
    const end = resolveSegmentCloseDate(
      { start_date: "2026-12-26", end_date: "2026-12-29" },
      "item_check_out",
      "2026-12-28",
      "2026-12-29",
    );
    expect(end).toBe("2026-12-29");
  });

  it("b) keeps 1-night stay [2026-12-28, 2026-12-29) as 1-night on Dec 29 morning checkout (not collapsed to zero-night)", () => {
    const end = resolveSegmentCloseDate(
      { start_date: "2026-12-28", end_date: "2026-12-29" },
      "item_check_out",
      "2026-12-28",
      "2026-12-29",
    );
    expect(end).toBe("2026-12-29");
    expect(end).not.toBe("2026-12-28");
  });

  it("c) trims genuine early checkout [2026-12-26, 2026-12-31) to 2026-12-29 (not 2026-12-28)", () => {
    const end = resolveSegmentCloseDate(
      { start_date: "2026-12-26", end_date: "2026-12-31" },
      "item_check_out",
      "2026-12-28",
      "2026-12-29",
    );
    expect(end).toBe("2026-12-29");
  });

  it("d) caps overdue checkout [2026-12-25, 2026-12-27) at booked end_date 2026-12-27", () => {
    const end = resolveSegmentCloseDate(
      { start_date: "2026-12-25", end_date: "2026-12-27" },
      "item_check_out",
      "2026-12-28",
      "2026-12-29",
    );
    expect(end).toBe("2026-12-27");
  });

  it("e) closeOpenSegmentsForBooking uses effectiveCheckoutDate and guards with ended_reason IS NULL", () => {
    const end = resolveSegmentCloseDate(
      { start_date: "2026-12-26", end_date: "2026-12-29" },
      "booking_check_out",
      "2026-12-28",
      "2026-12-29",
    );
    expect(end).toBe("2026-12-29");
    expect(effectiveCheckoutDate("2026-12-28", "2026-12-29")).toBe("2026-12-29");
    expect(effectiveCheckoutDate("2026-12-30", "2026-12-29")).toBe("2026-12-30");

    // Non-checkout reasons (room_removed / item_removed) preserve businessDate behavior
    expect(
      resolveSegmentCloseDate(
        { start_date: "2026-12-26", end_date: "2026-12-29" },
        "item_removed",
        "2026-12-28",
        "2026-12-29",
      ),
    ).toBe("2026-12-28");

    const opsSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src/lib/booking-item-operations-api.ts"),
      "utf8",
    );
    const fnStart = opsSrc.indexOf("export async function closeOpenSegmentsForBooking");
    const fnBody = opsSrc.slice(fnStart, fnStart + 650);
    expect(fnBody).toContain('.is("ended_reason", null)');
    expect(fnBody).toContain("effectiveCheckoutDate(businessDate)");
  });

  it("f) vacateDate respects _itemCheckedOutAt IST date when businessDate lags", () => {
    // Checked out at 2026-12-29T03:52:00Z = 09:22 IST on 2026-12-29 while businessDate is 2026-12-28
    expect(
      vacateDate(
        {
          check_in: "2026-12-26",
          check_out: "2026-12-29",
          status: "Checked-In",
          _itemStatus: "Checked-Out",
          _itemCheckedOutAt: "2026-12-29T03:52:00Z",
        },
        "2026-12-28",
      ),
    ).toBe("2026-12-29");

    // Early checkout on 2026-12-29 IST for a stay booked until 2026-12-31 vacates on 2026-12-29
    expect(
      vacateDate(
        {
          check_in: "2026-12-26",
          check_out: "2026-12-31",
          status: "Checked-Out",
          _itemStatus: "Checked-Out",
          _itemCheckedOutAt: "2026-12-29T03:52:00Z",
        },
        "2026-12-28",
      ),
    ).toBe("2026-12-29");
  });
});

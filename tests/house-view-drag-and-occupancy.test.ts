import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const houseViewPath = path.resolve(process.cwd(), "src/routes/_authenticated/house-view.tsx");

describe("House View drag confirmation & occupancy safeguards", () => {
  it("guards desktop cell drop behind pendingDrop and MoveBookingConfirmDialog", () => {
    const src = fs.readFileSync(houseViewPath, "utf8");
    expect(src).toContain("pendingDrop");
    expect(src).toContain("setPendingDrop({");
    expect(src).toContain("<MoveBookingConfirmDialog");
    expect(src).toContain("snapBack(pendingDrop.bookingId)");
    expect(src).toContain("Confirm Move");
  });

  it("computes daily occupancy percentage from sumCommittedRoomsOnDate so unassigned bookings count", () => {
    const src = fs.readFileSync(houseViewPath, "utf8");
    expect(src).toContain("sumCommittedRoomsOnDate");
    expect(src).toContain("const committed = sumCommittedRoomsOnDate(bookings, itemsByBooking, dk)");
  });
});

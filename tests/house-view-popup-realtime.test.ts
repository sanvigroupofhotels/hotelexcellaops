import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("House View popup realtime invalidation", () => {
  it("invalidates per-booking charges and related popup queries on food_orders / booking_charges changes", () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/_authenticated/house-view.tsx"),
      "utf8",
    );

    const match = src.match(
      /useRealtimeInvalidate\(\s*\[([^\]]+)\],\s*\[([^\]]+)\],\s*"house-view-window",\s*activePropertyId,?\s*\)/s,
    );
    expect(match).not.toBeNull();
    const tables = match![1];
    const queryKeys = match![2];

    expect(tables).toContain('"booking_charges"');
    expect(tables).toContain('"food_orders"');
    expect(tables).toContain('"booking_payments"');

    expect(queryKeys).toContain('"bookings"');
    expect(queryKeys).toContain('"booking-charges"');
    expect(queryKeys).toContain('"booking-payments"');
    expect(queryKeys).toContain('"booking-items"');
    expect(queryKeys).toContain('"booking-room-assignments"');
    expect(queryKeys).toContain('"booking-activities"');
  });
});

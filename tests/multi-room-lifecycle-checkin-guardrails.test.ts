import { describe, expect, it, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";

const mockState = vi.hoisted(() => ({
  booking: {
    id: "bk-1",
    booking_reference: "HEXB-3E14C6",
    guest_name: "Ashish Behura",
    status: "Checked-In",
    property_id: "hotel-excella",
  },
  pendingItems: [{ id: "item-103", item_status: "Confirmed" }] as any[],
  setBookingStatus: vi.fn(async () => undefined),
  logActivity: vi.fn(async () => undefined),
}));

vi.mock("@/lib/bookings-api", () => ({
  getBooking: vi.fn(async () => mockState.booking),
  setBookingStatus: mockState.setBookingStatus,
}));

vi.mock("@/lib/activity-log", () => ({
  logActivity: mockState.logActivity,
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => {
      if (table === "booking_items") {
        return {
          select: () => ({
            eq: () => ({
              not: async () => ({ data: mockState.pendingItems, error: null }),
            }),
          }),
        };
      }
      return {
        update: () => ({
          eq: async () => ({ error: null }),
        }),
      };
    },
  },
}));

import { transitionBookingStatus } from "@/lib/booking-status";

describe("Multi-Room Check-In & House View Visual Guardrails", () => {
  beforeEach(() => {
    mockState.setBookingStatus.mockClear();
    mockState.logActivity.mockClear();
    mockState.pendingItems = [{ id: "item-103", item_status: "Confirmed" }];
  });

  it("transitionBookingStatus does NOT early-return when parent is Checked-In if sibling items are still Confirmed", async () => {
    await transitionBookingStatus({
      booking_id: "bk-1",
      kind: "check_in",
      page: "Night Audit",
    });

    expect(mockState.setBookingStatus).toHaveBeenCalledTimes(1);
    expect(mockState.setBookingStatus).toHaveBeenCalledWith(
      "bk-1",
      "Checked-In",
      expect.any(Object),
    );
  });

  it("transitionBookingStatus early-returns when parent is Checked-In and all items are already Checked-In", async () => {
    mockState.pendingItems = [];
    await transitionBookingStatus({
      booking_id: "bk-1",
      kind: "check_in",
    });

    expect(mockState.setBookingStatus).not.toHaveBeenCalled();
  });

  it("House View blockClasses never paints Confirmed items green when parent is Checked-In", () => {
    const hvSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/_authenticated/house-view.tsx"),
      "utf8",
    );
    expect(hvSrc).toContain("const itemStatus = String(b._itemStatus ?? \"\").trim();");
    expect(hvSrc).toContain("const status = itemStatus || b.status;");
    expect(hvSrc).not.toContain('itemStatus === "Checked-In" ? "Checked-In"');
  });

  it("Booking Detail keeps Check-In Remaining Room(s) visible for partially checked-in bookings", () => {
    const detailSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/_authenticated/bookings_.$id.tsx"),
      "utf8",
    );
    expect(detailSrc).toContain("hasUncheckedInRooms");
    expect(detailSrc).toContain("Check-In Remaining Room(s)");
  });

  it("Night Audit Arrivals surfaces partially checked-in bookings with pending rooms", () => {
    const naSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/night-audit-stepper.tsx"),
      "utf8",
    );
    expect(naSrc).toContain("_partialCheckIn");
    expect(naSrc).toContain("rooms checked in");
  });

  it("Copilot checkout gives actionable error for Confirmed rooms and per-item checkout closes orphan segments", () => {
    const copilotSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/lib/copilot-stay-ops.ts"),
      "utf8",
    );
    expect(copilotSrc).toContain("has rooms that were not checked in (still Confirmed)");

    const opsSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/lib/booking-item-operations-api.ts"),
      "utf8",
    );
    expect(opsSrc).toContain('.is("ended_reason", null)');
  });
});

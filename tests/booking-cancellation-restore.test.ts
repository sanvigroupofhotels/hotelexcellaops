import { beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";

const mockState = vi.hoisted(() => ({
  canCancel: true,
  booking: {
    id: "booking-1",
    status: "Cancelled",
    amount: 5000,
    advance_paid: 2000,
    property_id: "hotel-excella",
    booking_reference: "HEXB-9001",
    guest_name: "Ramesh",
  } as any,
  bookingUpdates: [] as any[],
  itemUpdates: [] as any[],
  deletedAssignmentsFor: [] as string[],
  activities: [] as any[],
  notifications: [] as any[],
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: vi.fn(async (fn: string) => {
      if (fn === "can_cancel_bookings") return { data: mockState.canCancel, error: null };
      return { data: null, error: null };
    }),
    from: vi.fn((table: string) => {
      if (table === "bookings") {
        return {
          update: (patch: any) => ({
            eq: async (_col: string, id: string) => {
              mockState.bookingUpdates.push({ id, patch });
              return { error: null };
            },
          }),
        };
      }
      if (table === "booking_items") {
        return {
          update: (patch: any) => ({
            eq: (_col: string, id: string) => ({
              in: async (_statusCol: string, statuses: string[]) => {
                mockState.itemUpdates.push({ id, patch, statuses });
                return { error: null };
              },
            }),
          }),
        };
      }
      if (table === "booking_room_assignments") {
        return {
          delete: () => ({
            eq: async (_col: string, id: string) => {
              mockState.deletedAssignmentsFor.push(id);
              return { error: null };
            },
          }),
        };
      }
      return {};
    }),
  },
}));

vi.mock("@/lib/bookings-api", () => ({
  getBooking: vi.fn(async () => mockState.booking),
  setBookingStatus: vi.fn(async () => {}),
}));

vi.mock("@/lib/booking-activities-api", () => ({
  logBookingActivity: vi.fn(async (entry: any) => {
    mockState.activities.push(entry);
  }),
}));

vi.mock("@/lib/notification-engine", () => ({
  emitNotification: vi.fn(async (evt: any) => {
    mockState.notifications.push(evt);
  }),
}));

import {
  assertBookingRevertAllowed,
  BOOKING_CANCELLATION_DENIED,
} from "@/lib/booking-cancellation-access";
import {
  reactivateCancelledBooking,
  resolveRestoredBookingStatus,
} from "@/lib/booking-status";

describe("Revert Booking Cancellation & No-Show", () => {
  beforeEach(() => {
    mockState.canCancel = true;
    mockState.booking = {
      id: "booking-1",
      status: "Cancelled",
      amount: 5000,
      advance_paid: 2000,
      property_id: "hotel-excella",
      booking_reference: "HEXB-9001",
      guest_name: "Ramesh",
    };
    mockState.bookingUpdates = [];
    mockState.itemUpdates = [];
    mockState.deletedAssignmentsFor = [];
    mockState.activities = [];
    mockState.notifications = [];
  });

  it("computes target status from advance_paid and amount", () => {
    expect(resolveRestoredBookingStatus(2000, 5000)).toBe("Advance Paid");
    expect(resolveRestoredBookingStatus(0, 3500)).toBe("Confirmed");
    expect(resolveRestoredBookingStatus(5000, 5000)).toBe("Full Paid");
    expect(resolveRestoredBookingStatus(6000, 5000)).toBe("Full Paid");
  });

  it("restores Cancelled booking, clears cancellation fields, unassigns rooms, and logs audit + notification", async () => {
    const res = await reactivateCancelledBooking({
      bookingId: "booking-1",
      reason: "Guest re-confirmed arrival",
      staffName: "Shobhan",
    });

    expect(res).toEqual({
      bookingId: "booking-1",
      fromStatus: "Cancelled",
      targetStatus: "Advance Paid",
    });
    expect(mockState.bookingUpdates[0].patch).toMatchObject({
      status: "Advance Paid",
      cancel_reason: null,
      cancel_refund_amount: null,
      cancel_refund_mode: null,
      cancel_refund_at: null,
      room_id: null,
    });
    expect(mockState.itemUpdates[0]).toMatchObject({
      id: "booking-1",
      statuses: ["Cancelled", "No-Show"],
      patch: expect.objectContaining({
        item_status: "Confirmed",
        assigned_room_id: null,
      }),
    });
    expect(mockState.deletedAssignmentsFor).toEqual(["booking-1"]);
    expect(mockState.activities[0]).toMatchObject({
      action: "reactivated",
      from_status: "Cancelled",
      to_status: "Advance Paid",
    });
    expect(mockState.notifications).toHaveLength(1);
    expect(mockState.notifications[0].type).toBe("booking_restored");
  });

  it("restores No-Show booking with zero advance to Confirmed", async () => {
    mockState.booking = { ...mockState.booking, status: "No-Show", advance_paid: 0, amount: 3500 };
    const res = await reactivateCancelledBooking({
      bookingId: "booking-1",
      reason: "Guest arrived late",
      staffName: "Dileep",
    });
    expect(res.fromStatus).toBe("No-Show");
    expect(res.targetStatus).toBe("Confirmed");
    expect(mockState.activities[0].metadata.revert_type).toBe("no_show_reverted");
  });

  it("throws BOOKING_CANCELLATION_DENIED when can_cancel_bookings RPC returns false", async () => {
    mockState.canCancel = false;
    await expect(assertBookingRevertAllowed()).rejects.toThrow(BOOKING_CANCELLATION_DENIED);
    await expect(
      reactivateCancelledBooking({ bookingId: "booking-1", reason: "Mistake" }),
    ).rejects.toThrow(BOOKING_CANCELLATION_DENIED);
  });

  it("wires Revert Cancellation / Revert No-Show button and confirmation modal in Booking Detail", () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/_authenticated/bookings_.$id.tsx"),
      "utf8",
    );
    expect(src).toContain("Revert Cancellation");
    expect(src).toContain("Revert No-Show");
    expect(src).toContain("Restore Booking");
    expect(src).toContain("reactivateCancelledBooking");
  });
});

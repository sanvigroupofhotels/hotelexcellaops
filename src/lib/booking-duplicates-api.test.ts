import { describe, it, expect, vi, beforeEach } from "vitest";

const { fromMock, eqMock, rowsRef } = vi.hoisted(() => ({
  fromMock: vi.fn(),
  eqMock: vi.fn(),
  rowsRef: { current: [] as any[] },
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (...args: any[]) => fromMock(...args),
  },
}));

import {
  phoneKey,
  staysOverlap,
  isActiveForDuplicates,
  checkBookingDuplicates,
} from "./booking-duplicates-api";

describe("duplicate booking rules", () => {
  beforeEach(() => {
    fromMock.mockReset();
    eqMock.mockReset();
    rowsRef.current = [];

    const builder: any = {
      select: () => builder,
      is: () => builder,
      eq: (...args: any[]) => {
        eqMock(...args);
        return builder;
      },
      or: () => builder,
      lt: () => builder,
      gte: () => builder,
      neq: () => builder,
      limit: () => Promise.resolve({ data: rowsRef.current, error: null }),
    };
    fromMock.mockReturnValue(builder);
  });

  it("matches phones on last 10 digits", () => {
    expect(phoneKey("+91 99859-08131")).toBe("9985908131");
    expect(phoneKey("12345")).toBeNull();
  });
  it("treats overlapping dates as duplicates", () => {
    expect(staysOverlap("2026-11-16", "2026-11-18", "2026-11-17", "2026-11-19")).toBe(true);
  });
  it("back-to-back stays are not duplicates", () => {
    expect(staysOverlap("2026-11-16", "2026-11-18", "2026-11-18", "2026-11-20")).toBe(false);
  });
  it("flags same-date guest bookings as overlapping day-use stays", () => {
    expect(staysOverlap("2026-11-25", "2026-11-25", "2026-11-25", "2026-11-25")).toBe(true);
    expect(staysOverlap("2026-11-25", "2026-11-25", "2026-11-25", "2026-11-26")).toBe(true);
    expect(staysOverlap("2026-11-25", "2026-11-25", "2026-11-26", "2026-11-27")).toBe(false);
  });
  it("ignores cancelled and no-show bookings", () => {
    expect(isActiveForDuplicates("Cancelled")).toBe(false);
    expect(isActiveForDuplicates("No-Show")).toBe(false);
    expect(isActiveForDuplicates("Confirmed")).toBe(true);
  });

  it("scopes duplicate lookup strictly to the requested propertyId", async () => {
    rowsRef.current = [
      {
        id: "b-exc",
        booking_reference: "HEXB-111111",
        guest_name: "Mr Madhusudhan",
        phone: "+918143334675",
        check_in: "2026-12-26",
        check_out: "2026-12-27",
        status: "Full Paid",
        booking_room_assignments: [],
      },
    ];
    const res = await checkBookingDuplicates({
      phone: "+918143334675",
      checkIn: "2026-12-26",
      checkOut: "2026-12-27",
      propertyId: "hotel-excella",
    });
    expect(eqMock).toHaveBeenCalledWith("property_id", "hotel-excella");
    expect(res).toHaveLength(1);
  });

  it("never queries across all properties when propertyId is missing or 'all'", async () => {
    expect(
      await checkBookingDuplicates({
        phone: "+918143334675",
        checkIn: "2026-12-26",
        checkOut: "2026-12-27",
        propertyId: "",
      }),
    ).toEqual([]);
    expect(
      await checkBookingDuplicates({
        phone: "+918143334675",
        checkIn: "2026-12-26",
        checkOut: "2026-12-27",
        propertyId: "all",
      }),
    ).toEqual([]);
    expect(fromMock).not.toHaveBeenCalled();
  });
});

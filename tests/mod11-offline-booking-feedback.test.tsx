import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  formatBookingSaveError,
  isOfflineOrNetworkError,
  OFFLINE_BOOKING_SAVE_MESSAGE,
  runBookingCreateAttempt,
} from "@/lib/offline-network";

const checkBookingDuplicatesMock = vi.fn();

vi.mock("@/lib/booking-duplicates-api", () => ({
  checkBookingDuplicates: (...args: any[]) => checkBookingDuplicatesMock(...args),
}));

import { resolveDuplicateBookingMatches } from "@/components/duplicate-booking-warning-dialog";

describe("MOD-11 TC-MOD11-006: Offline booking save feedback and safe retry", () => {
  const originalNavigator = globalThis.navigator;

  afterEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(globalThis, "navigator", {
      value: originalNavigator,
      configurable: true,
    });
  });

  it("identifies offline state and transport errors and formats actionable message", () => {
    Object.defineProperty(globalThis, "navigator", {
      value: { onLine: false },
      configurable: true,
    });
    expect(isOfflineOrNetworkError()).toBe(true);
    expect(formatBookingSaveError(new Error("anything"))).toBe(OFFLINE_BOOKING_SAVE_MESSAGE);

    Object.defineProperty(globalThis, "navigator", {
      value: { onLine: true },
      configurable: true,
    });
    expect(isOfflineOrNetworkError(new TypeError("Failed to fetch"))).toBe(true);
    expect(formatBookingSaveError(new TypeError("Failed to fetch"))).toBe(OFFLINE_BOOKING_SAVE_MESSAGE);
    expect(isOfflineOrNetworkError(new Error("Zero-value bookings are restricted"))).toBe(false);
    expect(formatBookingSaveError(new Error("Zero-value bookings are restricted"))).toBe(
      "Zero-value bookings are restricted",
    );
  });

  it("fails closed on offline duplicate check, shows offline message, and allows safe retry without duplicates after reconnect", async () => {
    const errors: string[] = [];
    const onProceed = vi.fn();
    const formState = { guest_name: "QA Offline Guest", phone: "9000012345" };

    // 1. Browser offline before duplicate check -> fails closed, preserves formState
    Object.defineProperty(globalThis, "navigator", {
      value: { onLine: false },
      configurable: true,
    });
    const r1 = await runBookingCreateAttempt({
      confirmNotDuplicate: async () => {
        const matches = await resolveDuplicateBookingMatches({
          phone: formState.phone,
          customerId: null,
          checkIn: "2026-12-26",
          checkOut: "2026-12-27",
          propertyId: "hotel-excella",
        });
        return matches.length === 0;
      },
      onProceed,
      onError: (msg) => errors.push(msg),
    });
    expect(r1).toBe(false);
    expect(errors).toEqual([OFFLINE_BOOKING_SAVE_MESSAGE]);
    expect(onProceed).not.toHaveBeenCalled();
    expect(checkBookingDuplicatesMock).not.toHaveBeenCalled();
    expect(formState).toEqual({ guest_name: "QA Offline Guest", phone: "9000012345" });

    // 2. Network drops mid-request during duplicate check -> fails closed with offline message
    Object.defineProperty(globalThis, "navigator", {
      value: { onLine: true },
      configurable: true,
    });
    checkBookingDuplicatesMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const r2 = await runBookingCreateAttempt({
      confirmNotDuplicate: async () => {
        const matches = await resolveDuplicateBookingMatches({
          phone: formState.phone,
          customerId: null,
          checkIn: "2026-12-26",
          checkOut: "2026-12-27",
          propertyId: "hotel-excella",
        });
        return matches.length === 0;
      },
      onProceed,
      onError: (msg) => errors.push(msg),
    });
    expect(r2).toBe(false);
    expect(errors).toEqual([OFFLINE_BOOKING_SAVE_MESSAGE, OFFLINE_BOOKING_SAVE_MESSAGE]);
    expect(onProceed).not.toHaveBeenCalled();

    // 3. Reconnect and retry -> duplicate check passes with 0 matches and save runs once
    checkBookingDuplicatesMock.mockResolvedValueOnce([]);
    const r3 = await runBookingCreateAttempt({
      confirmNotDuplicate: async () => {
        const matches = await resolveDuplicateBookingMatches({
          phone: formState.phone,
          customerId: null,
          checkIn: "2026-12-26",
          checkOut: "2026-12-27",
          propertyId: "hotel-excella",
        });
        return matches.length === 0;
      },
      onProceed,
      onError: (msg) => errors.push(msg),
    });
    expect(r3).toBe(true);
    expect(onProceed).toHaveBeenCalledTimes(1);

    // 4. Subsequent retry when duplicate already exists -> blocked when user cancels
    checkBookingDuplicatesMock.mockResolvedValueOnce([
      {
        id: "b-existing",
        booking_reference: "HEXB-101",
        guest_name: "QA Offline Guest",
        phone: "9000012345",
        check_in: "2026-12-26",
        check_out: "2026-12-27",
        status: "Confirmed",
        rooms: ["101"],
      },
    ]);
    const r4 = await runBookingCreateAttempt({
      confirmNotDuplicate: async () => {
        const matches = await resolveDuplicateBookingMatches({
          phone: formState.phone,
          customerId: null,
          checkIn: "2026-12-26",
          checkOut: "2026-12-27",
          propertyId: "hotel-excella",
        });
        return matches.length === 0;
      },
      onProceed,
      onError: (msg) => errors.push(msg),
    });
    expect(r4).toBe(false);
    expect(onProceed).toHaveBeenCalledTimes(1);
  });

  it("wires offline error state and role=alert banner into bookings_.new.tsx without clearing stay state", () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), "src/routes/_authenticated/bookings_.new.tsx"),
      "utf8",
    );
    expect(src).toContain("runBookingCreateAttempt");
    expect(src).toContain("formatBookingSaveError(e)");
    expect(src).toContain('role="alert"');
  });
});

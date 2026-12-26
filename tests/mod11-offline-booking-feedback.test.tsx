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

describe("MOD-11 TC-MOD11-006: Offline booking save feedback and safe retry across all channels", () => {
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

  it("fails closed on offline duplicate check, shows offline message, and allows safe retry without duplicates after reconnect (/bookings/new)", async () => {
    const errors: string[] = [];
    const onProceed = vi.fn();
    const formState = { guest_name: "QA Offline Guest", phone: "9000012345" };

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

  it("handles Quick Booking ensureBookingThen and Create Booking offline without unhandled rejections and preserves all form details", async () => {
    const errors: string[] = [];
    const saveAsync = vi.fn().mockResolvedValue({ id: "qb-1" });
    const openDialog = vi.fn();
    const quickForm = {
      guestName: "QA Quick Guest",
      phone: "9000054321",
      checkIn: "2026-12-26",
      checkOut: "2026-12-27",
      rooms: { "Oak Room": 1 },
      advanceAmount: 500,
      paymentMode: "Cash",
    };

    // Offline before lookup via ensureBookingThen (Add Charges / Add Payment)
    Object.defineProperty(globalThis, "navigator", {
      value: { onLine: false },
      configurable: true,
    });
    await expect(
      runBookingCreateAttempt({
        confirmNotDuplicate: async () => {
          const matches = await resolveDuplicateBookingMatches({
            phone: quickForm.phone,
            customerId: null,
            checkIn: quickForm.checkIn,
            checkOut: quickForm.checkOut,
            propertyId: "hotel-excella",
          });
          return matches.length === 0;
        },
        onError: (msg) => errors.push(msg),
        onProceed: async () => {
          const b = await saveAsync();
          if (b?.id) openDialog(b.id);
        },
      }),
    ).resolves.toBe(false);
    expect(errors).toEqual([OFFLINE_BOOKING_SAVE_MESSAGE]);
    expect(saveAsync).not.toHaveBeenCalled();
    expect(openDialog).not.toHaveBeenCalled();
    expect(quickForm).toEqual({
      guestName: "QA Quick Guest",
      phone: "9000054321",
      checkIn: "2026-12-26",
      checkOut: "2026-12-27",
      rooms: { "Oak Room": 1 },
      advanceAmount: 500,
      paymentMode: "Cash",
    });

    // Network failure mid-lookup during Quick Booking Create
    Object.defineProperty(globalThis, "navigator", {
      value: { onLine: true },
      configurable: true,
    });
    checkBookingDuplicatesMock.mockRejectedValueOnce(new TypeError("net::ERR_INTERNET_DISCONNECTED"));
    await expect(
      runBookingCreateAttempt({
        confirmNotDuplicate: async () => {
          const matches = await resolveDuplicateBookingMatches({
            phone: quickForm.phone,
            customerId: null,
            checkIn: quickForm.checkIn,
            checkOut: quickForm.checkOut,
            propertyId: "hotel-excella",
          });
          return matches.length === 0;
        },
        onError: (msg) => errors.push(msg),
        onProceed: async () => {
          const b = await saveAsync();
          if (b?.id) openDialog(b.id);
        },
      }),
    ).resolves.toBe(false);
    expect(errors).toEqual([OFFLINE_BOOKING_SAVE_MESSAGE, OFFLINE_BOOKING_SAVE_MESSAGE]);
    expect(saveAsync).not.toHaveBeenCalled();

    // Reconnect and retry -> succeeds once and opens dialog
    checkBookingDuplicatesMock.mockResolvedValueOnce([]);
    await expect(
      runBookingCreateAttempt({
        confirmNotDuplicate: async () => {
          const matches = await resolveDuplicateBookingMatches({
            phone: quickForm.phone,
            customerId: null,
            checkIn: quickForm.checkIn,
            checkOut: quickForm.checkOut,
            propertyId: "hotel-excella",
          });
          return matches.length === 0;
        },
        onError: (msg) => errors.push(msg),
        onProceed: async () => {
          const b = await saveAsync();
          if (b?.id) openDialog(b.id);
        },
      }),
    ).resolves.toBe(true);
    expect(saveAsync).toHaveBeenCalledTimes(1);
    expect(openDialog).toHaveBeenCalledWith("qb-1");
  });

  it("wires offline error handling into every useDuplicateBookingGuard caller in src/", () => {
    const srcRoot = path.join(process.cwd(), "src");
    const callers: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name)) {
          const content = fs.readFileSync(full, "utf8");
          if (content.includes("useDuplicateBookingGuard(") && !content.includes("export function useDuplicateBookingGuard(")) {
            callers.push(full);
          }
        }
      }
    };
    walk(srcRoot);

    expect(callers.length).toBeGreaterThanOrEqual(2);
    for (const file of callers) {
      const content = fs.readFileSync(file, "utf8");
      expect(content).toContain("runBookingCreateAttempt");
      expect(content).toContain("formatBookingSaveError(");
      expect(content).toContain('role="alert"');
    }
  });
});

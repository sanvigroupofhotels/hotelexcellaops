import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  ZERO_BOOKING_DENIED_ERROR,
  assertZeroBookingAllowed,
  validateBookingInput,
} from "@/lib/bookings-api";

const baseBooking = {
  guest_name: "Syed Shaboodin",
  phone: "9876543210",
  check_in: "2026-12-16",
  check_out: "2026-12-18",
  adults: 2,
  children: 0,
  guests: 2,
  amount: 8000,
  subtotal: 7619,
  taxes: 381,
  tax_rate: 0.05,
  discount: 0,
  advance_paid: 0,
};

describe("Zero-value booking & 100% discount Super Admin guard", () => {
  it("1. rejects non-super-admin when total_override = 0 / amount <= 0", () => {
    expect(() =>
      assertZeroBookingAllowed(0, 0, 8000, "dileep@hotelexcella.in"),
    ).toThrow(ZERO_BOOKING_DENIED_ERROR);

    expect(() =>
      validateBookingInput({ ...baseBooking, amount: 0, total_override: 0 }, { userEmail: "dileep@hotelexcella.in" }),
    ).toThrow(ZERO_BOOKING_DENIED_ERROR);
  });

  it("2. rejects non-super-admin when discount >= subtotal (100% discount)", () => {
    expect(() =>
      assertZeroBookingAllowed(100, 8000, 8000, "reception@hotelexcella.in"),
    ).toThrow(ZERO_BOOKING_DENIED_ERROR);
  });

  it("3. rejects non-super-admin saving amount <= 0 via validateBookingInput", () => {
    expect(() =>
      validateBookingInput({ ...baseBooking, amount: 0 }, { userEmail: "owner@hotelexcella.in" }),
    ).toThrow(ZERO_BOOKING_DENIED_ERROR);
  });

  it("4. allows Super Admin (shobhan.india@gmail.com) to create/edit ₹0 booking or grant 100% discount", () => {
    expect(() =>
      assertZeroBookingAllowed(0, 8000, 8000, "shobhan.india@gmail.com"),
    ).not.toThrow();

    expect(() =>
      validateBookingInput(
        { ...baseBooking, amount: 0, discount: 8000, total_override: 0 },
        { userEmail: "SHOBHAN.INDIA@GMAIL.COM" },
      ),
    ).not.toThrow();
  });

  it("5. allows normal bookings with amount > 0 and partial discounts for all roles", () => {
    expect(() =>
      validateBookingInput(
        { ...baseBooking, amount: 6400, discount: 1600, subtotal: 8000 },
        { userEmail: "dileep@hotelexcella.in" },
      ),
    ).not.toThrow();
  });

  it("6. wires guard across New, Edit, Quick Booking, Quotes, and Copilot Stay Ops", () => {
    const repoRoot = path.resolve(__dirname, "../..");
    for (const rel of [
      "src/routes/_authenticated/bookings_.new.tsx",
      "src/routes/_authenticated/bookings_.$id_.edit.tsx",
      "src/routes/_authenticated/bookings_.quick.tsx",
      "src/lib/quotes-api.ts",
      "src/lib/copilot-booking.ts",
    ]) {
      const src = fs.readFileSync(path.join(repoRoot, rel), "utf8");
      expect(src).toContain("assertZeroBookingAllowed");
    }
    const stayOps = fs.readFileSync(path.join(repoRoot, "src/lib/copilot-stay-ops.ts"), "utf8");
    expect(stayOps).toContain("Only Super Admin can approve a 100% discount or ₹0 stay.");
  });
});

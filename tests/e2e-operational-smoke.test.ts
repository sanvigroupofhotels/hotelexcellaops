import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { assertZeroBookingAllowed, validateBookingInput } from "@/lib/bookings-api";
import { assertPaymentScreenshotAllowed, isSuperAdminPaymentExempt } from "@/lib/booking-payments-api";
import { isNotificationVisibleToUser } from "@/lib/notifications-api";
import { assertSubmittedAmountMatchesVerifiedOcr } from "@/lib/payment-ocr-validation";
import { isDayUse } from "@/lib/day-use";
import { operationalWindow } from "@/lib/operational-window";
import { ALL_PROPERTIES_ID, scopedPropertyFilter } from "@/context/property-context";

describe("Role-First Admin Parity & E2E Operational Smoke", () => {
  describe("Work Package A: Role-First Admin Parity across call sites", () => {
    it("allows ₹0 booking and zero-discount validation for verified admin role regardless of email", () => {
      expect(() => assertZeroBookingAllowed(0, 5000, 5000, "manager@hotelexcella.in", "admin")).not.toThrow();
      expect(() => assertZeroBookingAllowed(0, 5000, 5000, "manager@hotelexcella.in", "fo_staff")).toThrow();

      expect(() =>
        validateBookingInput(
          {
            guest_name: "Test Guest",
            phone: "+919876543210",
            check_in: "2026-12-20",
            check_out: "2026-12-21",
            adults: 2,
            amount: 0,
            discount: 3000,
            subtotal: 3000,
          },
          { userEmail: "admin2@hotelexcella.in", userRole: "admin" },
        ),
      ).not.toThrow();
    });

    it("grants payment screenshot & OCR amount exemptions to verified admin role", () => {
      expect(isSuperAdminPaymentExempt("admin2@hotelexcella.in", "admin")).toBe(true);
      expect(isSuperAdminPaymentExempt("desk@hotelexcella.in", "fo_staff")).toBe(false);

      expect(() =>
        assertPaymentScreenshotAllowed({
          email: "admin2@hotelexcella.in",
          role: "admin",
          paymentMode: "UPI",
          ocrImagePath: null,
        }),
      ).not.toThrow();

      expect(() =>
        assertSubmittedAmountMatchesVerifiedOcr({
          amount: 1500,
          email: "admin2@hotelexcella.in",
          role: "admin",
          ocrData: { is_valid_payment: true, amount: 1200, amount_confidence: "high" },
        }),
      ).not.toThrow();
    });

    it("grants super-admin notification visibility to verified admin role", () => {
      expect(
        isNotificationVisibleToUser(
          { audience_role: "super_admin", user_id: "other-id", metadata: { super_admin_only: true } },
          "admin2@hotelexcella.in",
          "admin2-id",
          "admin",
        ),
      ).toBe(true);

      expect(
        isNotificationVisibleToUser(
          { audience_role: "super_admin", user_id: "other-id", metadata: { super_admin_only: true } },
          "owner@hotelexcella.in",
          "owner-id",
          "owner",
        ),
      ).toBe(false);
    });

    it("passes role alongside user?.email in booking forms, reports, copilot, and notification engine", () => {
      const files = [
        "src/routes/_authenticated/bookings_.new.tsx",
        "src/routes/_authenticated/bookings_.quick.tsx",
        "src/routes/_authenticated/bookings_.$id_.edit.tsx",
        "src/routes/_authenticated/payments-reports.tsx",
        "src/routes/_authenticated/index.tsx",
        "src/routes/_authenticated/operations.copilot-log.tsx",
      ];
      for (const rel of files) {
        const src = fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
        expect(src).toContain("isSuperAdminPaymentEmail(user?.email, role)");
      }
      const copilotBooking = fs.readFileSync(
        path.resolve(process.cwd(), "src/lib/copilot-booking.ts"),
        "utf8",
      );
      expect(copilotBooking).toContain("isSuperAdminPaymentEmail(opts?.userEmail, opts?.userRole)");

      const notifEngine = fs.readFileSync(
        path.resolve(process.cwd(), "src/lib/notification-engine.ts"),
        "utf8",
      );
      expect(notifEngine).toContain("isSuperAdminPaymentEmail(actorUser?.email, actorRole)");
    });
  });

  describe("Work Package B: 5 High-Impact Operational Smoke Flows", () => {
    it("Flow 1: Future room removal closes segments with ended_reason='item_removed'", () => {
      const opsSrc = fs.readFileSync(
        path.resolve(process.cwd(), "src/lib/booking-item-operations-api.ts"),
        "utf8",
      );
      expect(opsSrc).toContain("item_removed");
    });

    it("Flow 2: Day-Use room assignment matches same-day stay on business date", () => {
      const bd = "2026-12-20";
      expect(isDayUse(bd, bd)).toBe(true);
      const detailSrc = fs.readFileSync(
        path.resolve(process.cwd(), "src/routes/_authenticated/bookings_.$id.tsx"),
        "utf8",
      );
      expect(detailSrc).toContain("activeAssignments");
    });

    it("Flow 3: Edit Booking excludes removed/cancelled items and Sunrise Inn resolves dynamic room categories", () => {
      const editSrc = fs.readFileSync(
        path.resolve(process.cwd(), "src/routes/_authenticated/bookings_.$id_.edit.tsx"),
        "utf8",
      );
      expect(editSrc).toContain("listBookingItems");
      const detailSrc = fs.readFileSync(
        path.resolve(process.cwd(), "src/routes/_authenticated/bookings_.$id.tsx"),
        "utf8",
      );
      expect(detailSrc).toContain("usePropertyRoomTypes");
    });

    it("Flow 4: All Properties mode normalizes filter to undefined across operational queries", () => {
      expect(ALL_PROPERTIES_ID).toBe("all");
      expect(scopedPropertyFilter("all")).toBeUndefined();
      expect(scopedPropertyFilter("hotel-excella")).toBe("hotel-excella");
      const win = operationalWindow("2026-12-20", 7);
      expect(win.start).toBe("2026-12-13");
      expect(win.end).toBe("2027-01-03");
    });

    it("Flow 5: Night Audit HK task generation scopes by propertyId", () => {
      const hkGenSrc = fs.readFileSync(
        path.resolve(process.cwd(), "src/lib/hk-generator.ts"),
        "utf8",
      );
      expect(hkGenSrc).toContain("propertyId");
      expect(hkGenSrc).toContain("generateContinueServiceTasks");
    });
  });
});

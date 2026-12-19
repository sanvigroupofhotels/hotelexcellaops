import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { deduplicateChargeCategories } from "@/hooks/use-charge-categories";
import { isSuperAdminPaymentEmail } from "@/lib/payment-ocr-validation";

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getUser: vi.fn(async () => ({ data: { user: { id: "u1", email: "admin@hotel.com" } } })),
    },
    from: vi.fn(() => ({
      update: () => ({ eq: () => ({ eq: async () => ({ error: null }) }) }),
    })),
  },
}));

describe("Multi-property booking, CashBook, In-House Charge, and Bulk Check-In safeguards", () => {
  it("Quick Booking and New Booking scope room types, duplicate guard, and payload to explicit propertyId", () => {
    const quick = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/_authenticated/bookings_.quick.tsx"),
      "utf8",
    );
    expect(quick).toContain("usePropertyRoomTypes(propertyId)");
    expect(quick).toContain("property_id: propertyId");
    expect(quick).toContain("isAllPropertiesMode");

    const nb = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/_authenticated/bookings_.new.tsx"),
      "utf8",
    );
    expect(nb).toContain("usePropertyRoomTypes(propertyId)");
    expect(nb).toContain("clonePrefill?.propertyId ?? (quote as any)?.property_id ?? propertyId");
    expect(nb).toContain("isAllPropertiesMode");
  });

  it("blocks cash transactions and cash audit closes with property_id === 'all'", async () => {
    const { createCashTx } = await import("@/lib/cash-api");
    await expect(
      createCashTx({
        property_id: "all",
        kind: "collection",
        type_name: "Advance Payment",
        guest_name: "Ramesh",
        guest_mobile: "9876543210",
        staff_id: "staff-1",
        amount: 500,
      } as any),
    ).rejects.toThrow("Please select a specific property");

    const { createCashAuditClose } = await import("@/lib/cash-audit-api");
    await expect(createCashAuditClose("2026-12-19", "all")).rejects.toThrow(
      "Please select a specific property",
    );

    const cashSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/_authenticated/cash.tsx"),
      "utf8",
    );
    expect(cashSrc).toContain("Cash Drawer:");
    expect(cashSrc).toContain("selectedPropertyId");
  });

  it("filters out Removed items in In-House Charges dialog and deduplicates charge categories", () => {
    const chargesSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/in-house-charges-section.tsx"),
      "utf8",
    );
    expect(chargesSrc).toContain('it.item_status !== "Removed"');
    expect(chargesSrc).toContain("items={activeItems}");

    expect(deduplicateChargeCategories(["Food", " Food ", "Food Order", "food", "Laundry"])).toEqual([
      "Food",
      "Food Order",
      "Laundry",
    ]);
  });

  it("disables Bulk Check-In for future arrival dates while preserving Save Assignments Only", () => {
    const bulkSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/bulk-check-in-dialog.tsx"),
      "utf8",
    );
    expect(bulkSrc).toContain("toLocalYMD() < booking.check_in");
    expect(bulkSrc).toContain("Check-In available from");
  });

  it("exempts admin-role callers regardless of email and uses role-first check in createBookingPayment", () => {
    expect(isSuperAdminPaymentEmail("custom-admin@sunrise.in", "admin")).toBe(true);
    expect(isSuperAdminPaymentEmail("shobhan.india@gmail.com", "owner")).toBe(true);
    expect(isSuperAdminPaymentEmail("reception@hotel.in", "fo_staff")).toBe(false);

    const apiSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/lib/booking-payments-api.ts"),
      "utf8",
    );
    expect(apiSrc).toContain("isSuperAdminPaymentEmail(user.email, null)");
  });
});

import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

describe("Reception QA & Multi-Property Safeguards", () => {
  it("guards /operations/vendors and redirects unauthorized users to /house-view", () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/_authenticated/operations.vendors.tsx"),
      "utf8",
    );
    expect(src).toContain('has("operations.vendors")');
    expect(src).toContain('to: "/house-view"');
    expect(src).toContain("You do not have permission to access the Vendor directory.");
  });

  it("queries canonical housekeeping_room_assignments with user_id in Service Desk", () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/_authenticated/operations.service-desk.tsx"),
      "utf8",
    );
    expect(src).toContain('.from("housekeeping_room_assignments"');
    expect(src).toContain('.eq("user_id", user!.id)');
    expect(src).not.toContain("hk_room_assignments");
  });

  it("assigns explicit property_id in Quick Booking and New Booking under All Properties mode", () => {
    const quick = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/_authenticated/bookings_.quick.tsx"),
      "utf8",
    );
    expect(quick).toContain("isAllPropertiesMode");
    expect(quick).toContain("property_id: propertyId");

    const nb = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/_authenticated/bookings_.new.tsx"),
      "utf8",
    );
    expect(nb).toContain("isAllPropertiesMode");
    expect(nb).toContain("clonePrefill?.propertyId ?? (quote as any)?.property_id ?? propertyId");
  });

  it("disables /bookings/new booking creation when total is ₹0 or 100% discount for non-super-admins", () => {
    const nb = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/_authenticated/bookings_.new.tsx"),
      "utf8",
    );
    expect(nb).toContain("isZeroRestricted");
    expect(nb).toContain("Only Super Admin is authorized to create a ₹0 booking or grant 100% discount.");
  });

  it("filters out Removed items in In-House Charges and retains negative sign in CashBook StatCard", () => {
    const charges = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/in-house-charges-section.tsx"),
      "utf8",
    );
    expect(charges).toContain('it.item_status !== "Removed"');

    const cash = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/_authenticated/cash.tsx"),
      "utf8",
    );
    expect(cash).toContain('value < 0 ? `-₹${Math.abs(value).toLocaleString("en-IN")}`');
  });

  it("disables future bulk check-in while keeping Save Assignments Only enabled, disables unpaid Check-Out for non-managers, and makes EOD responsive", () => {
    const bulk = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/bulk-check-in-dialog.tsx"),
      "utf8",
    );
    expect(bulk).toContain("toLocalYMD() < booking.check_in");
    expect(bulk).toContain("Save Assignments Only");

    const bd = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/_authenticated/bookings_.$id.tsx"),
      "utf8",
    );
    expect(bd).toContain("disabled={balance > 0 && !canManage}");
    expect(bd).toContain("opacity-60 cursor-not-allowed");

    const eod = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/_authenticated/night-audit.eod-report.tsx"),
      "utf8",
    );
    expect(eod).toContain("sm:grid-cols-2 lg:grid-cols-3");
    expect(eod).toContain("pb-24");
  });
});

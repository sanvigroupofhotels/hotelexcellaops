import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const read = (rel: string) => readFileSync(path.resolve(root, rel), "utf8");

describe("Batch E — Final Critical Fixes (GU-C2, RC-C1, RC-M1)", () => {
  it("GU-C2: WhatsApp Booking shows price immediately without blocking on async lead capture and scrolls errors into view", () => {
    const src = read("src/routes/whatsapp-booking.tsx");
    expect(src).toContain("const showPrice = canShowWhatsAppPrice(phone, roomsReq);");
    expect(src).not.toContain("capturedPayload === leadPayload");
    expect(src).toContain('document.querySelector(\'[role="alert"]\')?.scrollIntoView');
  });

  it("RC-C1 & RC-M1: Quick Booking blocks non-cash advance without OCR screenshot (except Super Admin) and tracks guest fields in isDirty", () => {
    const src = read("src/routes/_authenticated/bookings_.quick.tsx");
    expect(src).toContain('paymentMode.trim().toLowerCase() !== "cash"');
    expect(src).toContain("isSuperAdminPaymentEmail(user?.email)");
    expect(src).toContain("For non-cash advances (UPI/Card/Bank), save with ₹0 advance and use Add Payment to upload the screenshot.");
    expect(src).toContain("propertyId, guestName, phone, email, checkIn, checkOut");
  });

  it("RC-C1: New Booking blocks non-cash advance without OCR screenshot (except Super Admin) before creating booking", () => {
    const src = read("src/routes/_authenticated/bookings_.new.tsx");
    expect(src).toContain('paymentMethod.trim().toLowerCase() !== "cash"');
    expect(src).toContain("isSuperAdminPaymentEmail(user?.email)");
    expect(src).toContain("For non-cash advances (UPI/Card/Bank), save with ₹0 advance and use Add Payment to upload the screenshot.");
  });
});

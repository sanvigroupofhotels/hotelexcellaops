import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

describe("AddBookingPaymentModal instant UPI auto-selection on screenshot selection", () => {
  it("invokes onFileSelected before compression/OCR in PaymentOcrPicker", () => {
    const picker = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/payment-ocr-picker.tsx"),
      "utf8",
    );
    expect(picker).toContain("onFileSelected?: () => void");
    const callIdx = picker.indexOf("onFileSelected?.()");
    const compressIdx = picker.indexOf("await compressUploadImage(file)");
    expect(callIdx).toBeGreaterThan(-1);
    expect(compressIdx).toBeGreaterThan(callIdx);
  });

  it("auto-switches payment mode to UPI on screenshot selection and resets to Cash when cleared", () => {
    const modal = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/add-booking-payment-modal.tsx"),
      "utf8",
    );
    expect(modal).toContain("onFileSelected={() => {");
    expect(modal).toContain("resolveDefaultCollectionPaymentMode");
    expect(modal).toContain('if (!isEdit && paymentModes.includes("Cash"))');
    expect(modal).toContain('setMode("Cash")');
  });

  it("defaults to Cash regardless of paymentModes ordering", async () => {
    const { resolveDefaultCollectionPaymentMode } = await import(
      "@/components/add-booking-payment-modal"
    );
    expect(resolveDefaultCollectionPaymentMode(["UPI", "Bank", "Cash"])).toBe("Cash");
    expect(resolveDefaultCollectionPaymentMode(["UPI", "Card"])).toBe("UPI");
    expect(resolveDefaultCollectionPaymentMode([])).toBe("");
  });
});

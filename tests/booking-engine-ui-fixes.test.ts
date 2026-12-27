import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();

describe("Booking Engine UI fixes (compact concierge button & desktop date picker)", () => {
  it("renders BookingConciergeWidget with a compact circular icon launcher button", () => {
    const src = fs.readFileSync(
      path.join(root, "src/components/whatsapp-booking/booking-concierge-widget.tsx"),
      "utf8",
    );
    expect(src).toContain("h-11 w-11 items-center justify-center rounded-full");
    expect(src).toContain('aria-label={open ? "Minimize AI Concierge" : "Ask AI Concierge"}');
    expect(src).not.toContain('<span>{open ? "Close Concierge" : "Ask AI Concierge"}</span>');
  });

  it("calls showPicker() on Check-in and Check-out date cards in BookingStepStay for desktop browsers", () => {
    const src = fs.readFileSync(
      path.join(root, "src/components/whatsapp-booking/booking-step-stay.tsx"),
      "utf8",
    );
    expect(src).toContain("showPicker?.()");
    expect(src).toContain("onClick={() => openDatePicker(checkInRef)}");
    expect(src).toContain("onClick={() => openDatePicker(checkOutRef)}");
  });
});

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const read = (rel: string) => readFileSync(path.resolve(root, rel), "utf8");

describe("Batch F — Mobile Input Zoom, Sticky Headers & GST Label Consistency", () => {
  it("GU-C4: order-food inputs and textareas use text-base on mobile to prevent iOS Safari auto-zoom", () => {
    const src = read("src/routes/order-food.tsx");
    expect(src).toContain("pl-8 pr-8 py-2 text-base md:text-xs");
    expect(src).toContain("px-3 py-2 text-base md:text-xs");
    expect(src).toContain("px-3 py-2 text-base md:text-sm");
  });

  it("HK-H1 & RC-M4: mobile sticky headers offset below AppSidebar (top-[61px] z-20)", () => {
    const hk = read("src/routes/_authenticated/housekeeping.tsx");
    const bd = read("src/routes/_authenticated/bookings_.$id.tsx");
    expect(hk).not.toContain("sticky top-0 z-30");
    expect(hk).toContain("sticky top-[61px] md:top-0 z-20");
    expect(bd).not.toContain("md:hidden sticky top-0 z-30");
    expect(bd).toContain("md:hidden sticky top-[61px] z-20");
  });

  it("GU-C5: WhatsApp Booking sticky total uses estimate.pricing.grandTotal consistently", () => {
    const wa = read("src/routes/whatsapp-booking.tsx");
    expect(wa).not.toContain("fmtINR(estimate.pricing.total)");
    expect(wa).toContain("fmtINR(estimate.pricing.grandTotal)");
  });
});

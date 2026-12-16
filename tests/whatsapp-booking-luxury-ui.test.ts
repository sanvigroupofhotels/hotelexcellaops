import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = path.resolve(__dirname, "..");

describe("WhatsApp Booking Luxury UI & Backend Invariants", () => {
  it("preserves all strict PMS backend, SEO, lead capture, and timing invariants", () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, "src/routes/whatsapp-booking.tsx"), "utf8");

    // Multi-property & SEO
    expect(src).toContain("resolvePropertyRequest");
    expect(src).toContain('"@type": "Hotel"');
    expect(src).toContain('"@type": "FAQPage"');
    expect(src).toContain("getPublicBookingUrl(propertyId)");

    // Availability & retry recovery
    expect(src).toContain("availabilityKey(propertyId, checkIn, checkOut)");
    expect(src).toContain("withAvailabilityTimeout");
    expect(src).toContain("Retry checking availability");

    // Lead capture & price gate
    expect(src).toContain("canCaptureWhatsAppLead");
    expect(src).toContain("upsertLeadFromBookingEngine");
    expect(src).toContain("canShowWhatsAppPrice(phone, roomsReq)");

    // Room planning, extra adults, exact timing inputs, tour links & inquiry-only submission
    expect(src).toContain("planWhatsAppRooms");
    expect(src).toContain("allowOverbook: true");
    expect(src).toContain("bookingTimingLabels");
    expect(src).toContain('id="exact-arrival-time"');
    expect(src).toContain('id="exact-departure-time"');
    expect(src).toContain("roomTourUrlForCategory(t.type)");
    expect(src).not.toContain("createWhatsAppDraft");
    expect(src).not.toContain("confirmPayAtHotel");
    expect(src).not.toContain("t.available} available");
    expect(src).toContain("waLink(receptionWa, msg)");
  });

  it("includes synthesized Design 1 + Design 2 hospitality sections", () => {
    const routeSrc = fs.readFileSync(path.join(REPO_ROOT, "src/routes/whatsapp-booking.tsx"), "utf8");
    expect(routeSrc).toContain("Zero middleman fees");
    expect(routeSrc).toContain("4.8 / 5.0 · 250+ Verified Reviews");
    expect(routeSrc).toContain("Upscale Comfort Near Vizag Beach Road");
    expect(routeSrc).toContain("WhyBookDirectSection");
    expect(routeSrc).toContain("RoomsShowcaseSection");
    expect(routeSrc).toContain("AmenitiesGridSection");
    expect(routeSrc).toContain("ExploreVizagSection");
    expect(routeSrc).toContain("CuratedGallerySection");
    expect(routeSrc).toContain("BookingFaqsSection");
    expect(routeSrc).toContain("LuxuryFooter");

    const sectionsSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src/components/whatsapp-booking/luxury-sections.tsx"),
      "utf8",
    );
    expect(sectionsSrc).toContain("Best Rate Guarantee");
    expect(sectionsSrc).toContain("Instant WhatsApp Confirmation");
    expect(sectionsSrc).toContain("Personalized Service");
    expect(sectionsSrc).toContain("RK Beach");
    expect(sectionsSrc).toContain("Tenneti Park");
    expect(sectionsSrc).toContain("Kailasagiri Ropeway");
    expect(sectionsSrc).toContain("Rushikonda Beach");
    expect(sectionsSrc).not.toContain("tryjuice.ai");
    expect(sectionsSrc).toContain("/og-stay-preview.jpg");
    expect(sectionsSrc).toContain("/images/hotel-excella/oak-room.jpg");
    expect(sectionsSrc).toContain("/images/hotel-excella/mapple-room.jpg");
    expect(fs.existsSync(path.join(REPO_ROOT, "public/images/hotel-excella/oak-room.jpg"))).toBe(true);
    expect(fs.existsSync(path.join(REPO_ROOT, "public/images/hotel-excella/mapple-room.jpg"))).toBe(true);
  });
});

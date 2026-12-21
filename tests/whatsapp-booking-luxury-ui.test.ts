import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = path.resolve(__dirname, "..");

describe("WhatsApp Booking Luxury UI & Backend Invariants", () => {
  it("preserves all strict PMS backend, SEO, lead capture, and timing invariants", () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, "src/routes/whatsapp-booking.tsx"), "utf8");
    const staySrc = fs.readFileSync(path.join(REPO_ROOT, "src/components/whatsapp-booking/booking-step-stay.tsx"), "utf8");
    const roomsSrc = fs.readFileSync(path.join(REPO_ROOT, "src/components/whatsapp-booking/booking-step-rooms.tsx"), "utf8");
    const catalogSrc = fs.readFileSync(path.join(REPO_ROOT, "src/lib/booking-engine-catalog.ts"), "utf8");

    // Multi-property & canonical SEO
    expect(src).toContain("resolvePropertyRequest");
    expect(src).toContain("getPublicBookingUrl(propertyId)");

    // Availability & retry recovery
    expect(src).toContain("availabilityKey(propertyId, checkIn, checkOut)");
    expect(src).toContain("withAvailabilityTimeout");
    expect(roomsSrc).toContain("Retry checking availability");

    // Lead capture & price gate
    expect(src).toContain("canCaptureWhatsAppLead");
    expect(src).toContain("upsertLeadFromBookingEngine");
    expect(src).toContain("canShowWhatsAppPrice(phone, roomsReq)");

    // Room planning, extra adults, exact timing inputs, in-app tour modal & hybrid checkout
    expect(src).toContain("planWhatsAppRooms");
    expect(src).toContain("allowOverbook: true");
    expect(src).toContain("bookingTimingLabels");
    expect(staySrc).toContain('id="exact-arrival-time"');
    expect(staySrc).toContain('id="exact-departure-time"');
    expect(catalogSrc).toContain("toGoogleDrivePreviewUrl");
    expect(src).toContain("createWhatsAppDraft");
    expect(src).not.toContain("confirmPayAtHotel");
    expect(src).not.toContain("t.available} available");
    expect(src).toContain("waLink(receptionWa, whatsappPreviewMessage)");
  });

  it("uses focused booking engine layout without duplicating the main marketing website", () => {
    const routeSrc = fs.readFileSync(path.join(REPO_ROOT, "src/routes/whatsapp-booking.tsx"), "utf8");
    expect(routeSrc).toContain("Zero middleman fees");
    expect(routeSrc).toContain("Best Direct Rate Assured");
    expect(routeSrc).toContain("WhyBookDirectSection");
    expect(routeSrc).toContain("BookingFaqsSection");
    expect(routeSrc).toContain("LuxuryFooter");
    expect(routeSrc).not.toContain("ExploreVizagSection");
    expect(routeSrc).not.toContain("CuratedGallerySection");
    expect(routeSrc).not.toContain("RoomsShowcaseSection");

    const sectionsSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src/components/whatsapp-booking/luxury-sections.tsx"),
      "utf8",
    );
    expect(sectionsSrc).toContain("Best Rate Guarantee");
    expect(sectionsSrc).toContain("Instant WhatsApp Confirmation");
    expect(sectionsSrc).toContain("Personalized Service");
    expect(sectionsSrc).not.toContain("tryjuice.ai");
    expect(sectionsSrc).toContain("/og-stay-preview.jpg");
  });
});

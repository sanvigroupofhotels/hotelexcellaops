import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  buildBookingEngineRedirectSearch,
  buildEnquiryRef,
  buildWhatsAppQuoteMessage,
  resolveCategoryPresentation,
  toGoogleDrivePreviewUrl,
} from "../src/lib/booking-engine-catalog";
import { isBookingHost } from "../src/lib/property-domain";

describe("Unified Booking Engine Redesign", () => {
  it("generates property-prefixed Enquiry Reference IDs", () => {
    expect(buildEnquiryRef("HEX", "a4b2")).toBe("HEX-ENQ-A4B2");
    expect(buildEnquiryRef("TSI", "99k1")).toBe("TSI-ENQ-99K1");
    expect(buildEnquiryRef(null)).toMatch(/^HEX-ENQ-[A-Z0-9]{4}$/);
  });

  it("converts Google Drive view URLs to embeddable preview URLs", () => {
    expect(
      toGoogleDrivePreviewUrl("https://drive.google.com/file/d/1tTYxsBzShp8-a2RzuBhp-_MX7L90VDwf/view?usp=drivesdk"),
    ).toBe("https://drive.google.com/file/d/1tTYxsBzShp8-a2RzuBhp-_MX7L90VDwf/preview");
  });

  it("resolves category presentation dynamically without leaking Excella assets to secondary properties", () => {
    const excellaOak = resolveCategoryPresentation("Oak Room", true);
    expect(excellaOak.areaSqFt).toBe("180 sq. ft.");
    expect(excellaOak.bedType).toBe("Queen Bed");
    expect(excellaOak.photos.length).toBeGreaterThan(0);
    expect(excellaOak.tourEmbedUrl).toContain("youtube-nocookie.com/embed/Tq4PM9PP_T4");
    expect(excellaOak.maxGuestsLabel).toContain("2 Children");
    const excellaMaple = resolveCategoryPresentation("Mapple Room", true);
    expect(excellaMaple.maxGuestsLabel).toMatch(/\b(1 Child|2 Children)\b/);

    const sunriseDeluxe = resolveCategoryPresentation("Oak Room", false);
    expect(sunriseDeluxe.photos).toEqual([]);
    expect(sunriseDeluxe.tourEmbedUrl).toBeUndefined();
    expect(sunriseDeluxe.tourExternalUrl).toBeUndefined();
  });

  it("formats WhatsApp quote message with Enquiry Ref and canonical timing windows", () => {
    const msg = buildWhatsAppQuoteMessage({
      hotelName: "Hotel Excella",
      enquiryRef: "HEX-ENQ-A4B2",
      guestName: "Ramesh",
      phoneDigits: "9876543210",
      checkIn: "2026-12-25",
      checkOut: "2026-12-27",
      roomSummary: "Oak Room × 1",
      adults: 2,
      children: 1,
      extraAdults: 0,
      grandTotal: 7000,
      checkInTimingLabel: "Standard (1:00 PM onwards)",
      checkOutTimingLabel: "Standard (by 11:00 AM)",
    });

    expect(msg).toContain("Enquiry Ref: HEX-ENQ-A4B2");
    expect(msg).toContain("Stay: 2026-12-25 to 2026-12-27");
    expect(msg).toContain("Room: Oak Room × 1");
    expect(msg).toContain("₹7,000 (incl. GST)");
    expect(msg).toContain("Check-in: Standard (1:00 PM onwards)");
  });

  it("preserves booking query parameters during legacy /be and /booking-engine redirects", () => {
    expect(
      buildBookingEngineRedirectSearch({
        property: "hotel-the-sunrise-inn",
        check_in: "2026-12-25",
        check_out: "2026-12-26",
        guests: 3,
        room_type: "Oak",
        ignored: null,
      }),
    ).toEqual({
      property: "hotel-the-sunrise-inn",
      check_in: "2026-12-25",
      check_out: "2026-12-26",
      guests: "3",
      room: "Oak",
    });
  });

  it("wires legacy booking routes to redirect to /whatsapp-booking and keeps unified hybrid actions", () => {
    const root = path.resolve(__dirname, "../src/routes");
    for (const file of [
      "be.index.tsx",
      "be.$.tsx",
      "booking-engine.index.tsx",
      "booking-engine.search.tsx",
      "booking-engine.review.tsx",
      "booking-engine.checkout.tsx",
    ]) {
      const src = fs.readFileSync(path.join(root, file), "utf8");
      expect(src).toContain("/whatsapp-booking");
    }

    const wb = fs.readFileSync(path.join(root, "whatsapp-booking.tsx"), "utf8");
    expect(wb).toContain("createWhatsAppDraft");
    expect(wb).toContain("createBookingEngineOrder");
    expect(wb).toContain("confirmBookingEnginePayment");
    expect(wb).toContain("upsertLeadFromBookingEngine");
    // Ensure duplicate website sections are not rendered in the booking engine
    expect(wb).not.toContain("ExploreVizagSection");
    expect(wb).not.toContain("CuratedGallerySection");
    expect(wb).not.toContain("RoomsShowcaseSection");

    expect(isBookingHost("book.hotelexcella.in")).toBe(true);
    expect(isBookingHost("book.thesunriseinn.in")).toBe(true);
    expect(isBookingHost("ops.hotelexcella.in")).toBe(false);
    const authSrc = fs.readFileSync(path.join(root, "_authenticated.tsx"), "utf8");
    expect(authSrc).toContain("isBookingHost(hostname)");
  });

  it("ensures mobile RoomTourDialog video sizing, fallback link, and checkout button wrapping", () => {
    const componentsRoot = path.resolve(__dirname, "../src/components/whatsapp-booking");
    const tourSrc = fs.readFileSync(path.join(componentsRoot, "room-tour-dialog.tsx"), "utf8");
    expect(tourSrc).toContain("aspect-[9/16]");
    expect(tourSrc).toContain("allowFullScreen");
    expect(tourSrc).toContain("Open in Full Screen");
    expect(tourSrc).toContain("tourExternalUrl");

    const checkoutSrc = fs.readFileSync(path.join(componentsRoot, "booking-step-checkout.tsx"), "utf8");
    expect(checkoutSrc).toContain("whitespace-normal");
    expect(checkoutSrc).toContain("break-words");
    expect(checkoutSrc).not.toContain("Need Best Price");
    expect(checkoutSrc).toContain("Have questions or concerns ?");
    expect(checkoutSrc).toContain("Chat with us on WhatsApp");

    const dockSrc = fs.readFileSync(path.join(componentsRoot, "booking-mobile-dock.tsx"), "utf8");
    expect(dockSrc).toContain("whitespace-normal");

    const wbSrc = fs.readFileSync(path.resolve(__dirname, "../src/routes/whatsapp-booking.tsx"), "utf8");
    expect(wbSrc).toContain("overflow-x-hidden");
  });
});

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildFallbackReviewDraft,
  buildPropertyReviewTagUrl,
  DEFAULT_EXCELLA_GOOGLE_REVIEW_URL,
  resolvePropertyGoogleReviewUrl,
} from "@/lib/review-assistant-core";
import { startupRevealAllowed } from "@/lib/startup-reveal";
import { resolveFeedbackRouting } from "@/components/portal/guest-stay-feedback";
import { checkOutThankYouMessage } from "@/lib/booking-messages";

const REPO_ROOT = process.cwd();

describe("NFC/QR Review Assistant & Policy-Safe Feedback Flow", () => {
  it("isolates Google Review URLs by canonical property ID without leaking Excella onto Sunrise Inn", () => {
    expect(resolvePropertyGoogleReviewUrl("hotel-excella", null)).toBe(
      DEFAULT_EXCELLA_GOOGLE_REVIEW_URL,
    );
    expect(resolvePropertyGoogleReviewUrl("hotel-the-sunrise-inn", null)).toBeNull();
    expect(
      resolvePropertyGoogleReviewUrl(
        "hotel-the-sunrise-inn",
        "https://search.google.com/local/writereview?placeid=SUNRISE123",
      ),
    ).toBe("https://search.google.com/local/writereview?placeid=SUNRISE123");
    expect(
      resolveFeedbackRouting(5, { propertyId: "hotel-the-sunrise-inn", configuredReviewUrl: null })
        .googleReviewUrl,
    ).toBeNull();
  });

  it("builds property-scoped NFC and QR review URLs", () => {
    const excellaNfc = buildPropertyReviewTagUrl("hotel-excella", { source: "nfc" });
    const sunriseQr = buildPropertyReviewTagUrl("hotel-the-sunrise-inn", {
      source: "qr",
      room: "204",
    });
    expect(excellaNfc).toContain("/review?property=hotel-excella&source=nfc");
    expect(sunriseQr).toContain("/review?property=hotel-the-sunrise-inn&source=qr&room=204");
  });

  it("generates deterministic fallback drafts in English, Hindi, and Telugu", () => {
    const en = buildFallbackReviewDraft({
      propertyName: "Hotel The Sunrise Inn",
      stars: 5,
      highlights: ["clean_rooms", "courteous_staff"],
      language: "en",
      staffShoutout: "Ramesh",
      variationSeed: 0,
    });
    const hi = buildFallbackReviewDraft({
      propertyName: "Hotel The Sunrise Inn",
      stars: 5,
      highlights: ["clean_rooms"],
      language: "hi",
      variationSeed: 1,
    });
    const te = buildFallbackReviewDraft({
      propertyName: "Hotel The Sunrise Inn",
      stars: 4,
      highlights: ["great_food"],
      language: "te",
      variationSeed: 2,
    });

    expect(en).toContain("Hotel The Sunrise Inn");
    expect(en).toContain("Ramesh");
    expect(en).toContain("spotless");
    expect(hi).toContain("कमरे बहुत साफ");
    expect(te).toContain("భోజనం మరియు అల్పాహారం");
  });

  it("excludes /review from the startup reveal splash", () => {
    expect(startupRevealAllowed("/review")).toBe(false);
    expect(startupRevealAllowed("/review?property=hotel-the-sunrise-inn")).toBe(false);
  });

  it("preserves policy-safe direct Google link on 1-3★ and optional room number on /review", () => {
    const writerSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src/components/portal/assisted-review-writer.tsx"),
      "utf8",
    );
    expect(writerSrc).toContain("Or post directly on Google");
    expect(writerSrc).toContain("Room No. (optional");
    expect(writerSrc).toContain("showRoomNumberInput");

    const serverSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src/lib/review-assistant.functions.ts"),
      "utf8",
    );
    expect(serverSrc).toContain("roomNumber");
    expect(serverSrc).toContain("ai.gateway.lovable.dev/v1/chat/completions");
  });

  it("links checkOutThankYouMessage directly to property-scoped /review with optional room", () => {
    const excellaMsg = checkOutThankYouMessage({
      guest_name: "Asha",
      property_id: "hotel-excella",
      booking_reference: "HEXB-101",
      room_number: "105",
    } as any);
    expect(excellaMsg).toContain("https://guest.hotelexcella.in/review?property=hotel-excella&room=105");

    const sunriseMsg = checkOutThankYouMessage({
      guest_name: "Vikram",
      property_id: "hotel-the-sunrise-inn",
      booking_reference: "TSIB-202",
    } as any);
    expect(sunriseMsg).toContain("https://guest.hotelexcella.in/review?property=hotel-the-sunrise-inn");
    expect(sunriseMsg).toContain("Hotel The Sunrise Inn");

    const assignedRoomMsg = checkOutThankYouMessage(
      {
        guest_name: "Neha",
        property_id: "hotel-excella",
        booking_reference: "HEXB-102",
        room_id: "room-uuid-204",
      } as any,
      { id: "hotel-excella", roomNumber: "204" },
    );
    expect(assignedRoomMsg).toContain("https://guest.hotelexcella.in/review?property=hotel-excella&room=204");

    const bookingDetailSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src/routes/_authenticated/bookings_.$id.tsx"),
      "utf8",
    );
    expect(bookingDetailSrc).toContain("roomNumber: checkoutRoomNumber");
  });

  it("starts with no default highlights or pre-populated draft and passes existingText to AI", () => {
    const writerSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src/components/portal/assisted-review-writer.tsx"),
      "utf8",
    );
    expect(writerSrc).toContain("useState<string[]>([])");
    expect(writerSrc).toContain('useState("")');
    expect(writerSrc).toContain("existingText: currentText || null");
    expect(writerSrc).not.toContain("draftEditedManually");

    const serverSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src/lib/review-assistant.functions.ts"),
      "utf8",
    );
    expect(serverSrc).toContain("existingText");
    expect(serverSrc).toContain("preservedUserText");
    expect(serverSrc).not.toContain("max_tokens: 220");
    expect(serverSrc).toContain("max_tokens: 1024");
  });
});

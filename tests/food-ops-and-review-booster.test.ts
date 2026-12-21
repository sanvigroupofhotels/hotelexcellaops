import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_OPS } from "@/lib/app-settings-api";
import {
  buildWhatsAppReviewRequestUrl,
  GOOGLE_REVIEW_URL,
  isReviewBoosterEligible,
} from "@/components/portal/guest-stay-feedback";

const ROOT = resolve(__dirname, "..");

describe("Kitchen Ops KOT Toggle & Order Lifecycle", () => {
  it("disables KOT dispatch by default in OpsSettings", () => {
    expect(DEFAULT_OPS.enable_kot_dispatch).toBe(false);
  });

  it("exposes the KOT dispatch toggle in settings.operations.tsx", () => {
    const src = readFileSync(resolve(ROOT, "src/routes/_authenticated/settings.operations.tsx"), "utf8");
    expect(src).toContain("enable_kot_dispatch");
    expect(src).toContain("Kitchen Order Tickets (KOT) Dispatch");
  });

  it("supports direct order lifecycle transitions in operations.food-orders.tsx without KOT printing", () => {
    const src = readFileSync(resolve(ROOT, "src/routes/_authenticated/operations.food-orders.tsx"), "utf8");
    expect(src).toContain("updateKotStatus");
    expect(src).toContain("Start Preparing");
    expect(src).toContain("Mark Ready");
    expect(src).toContain("Mark Delivered");
    expect(src).toContain("kotDispatchEnabled");
    expect(src).not.toContain("window.print(");
  });
});

describe("Review Booster Eligibility & Guest Flows", () => {
  it("marks stay eligible only when zero open complaints, settled folio, and checked-in/out", () => {
    expect(isReviewBoosterEligible({ hasOpenComplaints: false, balanceDue: 0, status: "Checked-Out" })).toBe(true);
    expect(isReviewBoosterEligible({ hasOpenComplaints: false, balanceDue: -100, status: "Checked-In" })).toBe(true);
    expect(isReviewBoosterEligible({ hasOpenComplaints: true, balanceDue: 0, status: "Checked-Out" })).toBe(false);
    expect(isReviewBoosterEligible({ hasOpenComplaints: false, balanceDue: 500, status: "Checked-Out" })).toBe(false);
    expect(isReviewBoosterEligible({ hasOpenComplaints: false, balanceDue: 0, status: "Confirmed" })).toBe(false);
  });

  it("builds a valid WhatsApp review request URL with guest name and Google review link", () => {
    const url = buildWhatsAppReviewRequestUrl({
      phone: "9876543210",
      guestName: "Aarav",
      propertyName: "Hotel Excella",
      reviewUrl: GOOGLE_REVIEW_URL,
    });
    expect(url).toContain("https://wa.me/919876543210?text=");
    expect(decodeURIComponent(url!)).toContain("Aarav");
    expect(decodeURIComponent(url!)).toContain(GOOGLE_REVIEW_URL);
    expect(
      buildWhatsAppReviewRequestUrl({ phone: "123", guestName: "A", propertyName: "Hotel Excella", reviewUrl: GOOGLE_REVIEW_URL }),
    ).toBeNull();
  });

  it("wires Review Booster into portal.$token.tsx, dining-order-tracking.tsx, and bookings_.$id.tsx", () => {
    const portalSrc = readFileSync(resolve(ROOT, "src/routes/portal.$token.tsx"), "utf8");
    const trackingSrc = readFileSync(resolve(ROOT, "src/components/food-ordering/dining-order-tracking.tsx"), "utf8");
    const bookingSrc = readFileSync(resolve(ROOT, "src/routes/_authenticated/bookings_.$id.tsx"), "utf8");

    expect(portalSrc).toContain("isReviewBoosterEligible");
    expect(portalSrc).toContain("Review on Google");
    expect(trackingSrc).toContain("resolveFeedbackRouting");
    expect(trackingSrc).toContain("Leave a Google Review");
    expect(bookingSrc).toContain("buildWhatsAppReviewRequestUrl");
    expect(bookingSrc).toContain("Send Google Review Request (WhatsApp)");
  });
});

import { describe, expect, it } from "vitest";
import { GOOGLE_REVIEW_URL, resolveFeedbackRouting } from "@/components/portal/guest-stay-feedback";

describe("Dynamic Property Review Booster & Negative Feedback Interceptor", () => {
  it("uses Excella Google Review URL by default for hotel-excella on 4-5 stars", () => {
    const res = resolveFeedbackRouting(5, { propertyId: "hotel-excella" });
    expect(res.mode).toBe("google_review");
    expect(res.googleReviewUrl).toBe(GOOGLE_REVIEW_URL);
  });

  it("uses configured external review URL when set on a secondary property", () => {
    const res = resolveFeedbackRouting(4, {
      propertyId: "hotel-the-sunrise-inn",
      configuredReviewUrl: "https://search.google.com/local/writereview?placeid=SUNRISE",
    });
    expect(res.mode).toBe("google_review");
    expect(res.googleReviewUrl).toBe("https://search.google.com/local/writereview?placeid=SUNRISE");
  });

  it("falls back to internal appreciation for secondary properties with no review URL configured", () => {
    const res = resolveFeedbackRouting(5, {
      propertyId: "hotel-the-sunrise-inn",
      configuredReviewUrl: null,
    });
    expect(res.mode).toBe("internal_appreciation");
    expect(res.googleReviewUrl).toBeNull();
  });

  it("routes 1-3 stars to urgent private Front Office recovery regardless of property", () => {
    const res = resolveFeedbackRouting(2, {
      propertyId: "hotel-the-sunrise-inn",
      configuredReviewUrl: "https://example.com",
    });
    expect(res.mode).toBe("private_recovery");
    expect(res.priority).toBe("urgent");
    expect(res.googleReviewUrl).toBeNull();
  });
});

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  getRoomFeedbackStorageKey,
  GOOGLE_REVIEW_URL,
  resolveFeedbackRouting,
} from "@/components/portal/guest-stay-feedback";
import { getGuestServiceItem } from "@/lib/guest-service-desk";

describe("In-Room Google Review Booster & Private Feedback Interceptor", () => {
  it("routes 4-5 star taps to the Google Review Place URL", () => {
    for (const stars of [4, 5]) {
      const r = resolveFeedbackRouting(stars);
      expect(r.mode).toBe("google_review");
      expect(r.googleReviewUrl).toBe(
        "https://search.google.com/local/writereview?placeid=ChIJH-C8eTZbOToRDi7ckoJipcQ",
      );
      expect(GOOGLE_REVIEW_URL).toBe(r.googleReviewUrl);
    }
  });

  it("intercepts 1-3 star taps into private urgent service_recovery complaint routing", () => {
    for (const stars of [1, 2, 3]) {
      const r = resolveFeedbackRouting(stars);
      expect(r.mode).toBe("private_recovery");
      expect(r.googleReviewUrl).toBeNull();
      expect(r.priority).toBe("urgent");
    }

    const recoveryItem = getGuestServiceItem("service_recovery");
    expect(recoveryItem?.target).toBe("complaint");
    expect(recoveryItem?.slaMinutes).toBe(15);
  });

  it("persists guest rating per roomToken and mounts inside InRoomServiceDesk", () => {
    expect(getRoomFeedbackStorageKey("abc-123")).toBe("heos_room_rated_abc-123");

    const feedbackSrc = readFileSync(
      resolve(process.cwd(), "src/components/portal/guest-stay-feedback.tsx"),
      "utf8",
    );
    expect(feedbackSrc).toContain('itemKey: "service_recovery"');
    expect(feedbackSrc).toContain('priority: "urgent"');
    expect(feedbackSrc).toContain("<AssistedReviewWriter");
    expect(feedbackSrc).toContain("googleReviewUrl={resolvedGoogleUrl}");

    const assistedWriterSrc = readFileSync(
      resolve(process.cwd(), "src/components/portal/assisted-review-writer.tsx"),
      "utf8",
    );
    expect(assistedWriterSrc).toContain("Or post directly on Google");

    const deskSrc = readFileSync(
      resolve(process.cwd(), "src/components/portal/in-room-service-desk.tsx"),
      "utf8",
    );
    expect(deskSrc).toContain("<GuestStayFeedback");
  });
});

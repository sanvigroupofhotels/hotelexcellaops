import { describe, expect, it } from "vitest";
import {
  claimNewYearGreeting,
  getNewYearGreetingAudience,
  isNewYearGreetingActive,
  newYearGreetingAllowed,
  newYearGreetingKeyForProperty,
  resolveNewYearGreetingProperty,
} from "../src/lib/new-year-greeting";

describe("isNewYearGreetingActive (IST window Jan 1-7, 2027)", () => {
  it("respects exact IST start and end boundaries", () => {
    expect(isNewYearGreetingActive(new Date("2026-12-31T23:59:59+05:30"))).toBe(false);
    expect(isNewYearGreetingActive(new Date("2027-01-01T00:00:00+05:30"))).toBe(true);
    expect(isNewYearGreetingActive(new Date("2027-01-04T12:00:00+05:30"))).toBe(true);
    expect(isNewYearGreetingActive(new Date("2027-01-07T23:59:59+05:30"))).toBe(true);
    expect(isNewYearGreetingActive(new Date("2027-01-08T00:00:00+05:30"))).toBe(false);
  });
});

describe("newYearGreetingAllowed & getNewYearGreetingAudience", () => {
  it("allows guest and staff routes while excluding API/OAuth/review routes", () => {
    for (const allowed of [
      "/",
      "/login",
      "/house-view",
      "/order-food",
      "/booknow",
      "/booking-engine",
      "/whatsapp-booking",
      "/portal/abc-123",
    ]) {
      expect(newYearGreetingAllowed(allowed)).toBe(true);
    }

    for (const excluded of [
      "/api/public/ping",
      "/mcp",
      "/oauth/token",
      "/.well-known/openid-configuration",
      "/.lovable/preview",
      "/auth/callback",
      "/review",
    ]) {
      expect(newYearGreetingAllowed(excluded)).toBe(false);
    }
  });

  it("distinguishes guest-facing routes from staff PMS routes", () => {
    expect(getNewYearGreetingAudience("/order-food")).toBe("guest");
    expect(getNewYearGreetingAudience("/booknow")).toBe("guest");
    expect(getNewYearGreetingAudience("/booking-engine")).toBe("guest");
    expect(getNewYearGreetingAudience("/whatsapp-booking")).toBe("guest");
    expect(getNewYearGreetingAudience("/portal/token-1")).toBe("guest");

    expect(getNewYearGreetingAudience("/")).toBe("staff");
    expect(getNewYearGreetingAudience("/login")).toBe("staff");
    expect(getNewYearGreetingAudience("/menu")).toBe("staff");
  });
});

describe("resolveNewYearGreetingProperty (strict property isolation)", () => {
  it("resolves Hotel Excella vs The Sunrise Inn accurately and keeps neutral portals safe", () => {
    expect(resolveNewYearGreetingProperty("book.hotelexcella.in", "", "/booknow")).toEqual({
      propertyId: "hotel-excella",
      propertyName: "Hotel Excella",
    });

    expect(
      resolveNewYearGreetingProperty(
        "book.hotelexcella.in",
        "?property=hotel-the-sunrise-inn",
        "/booknow",
      ),
    ).toEqual({
      propertyId: "hotel-the-sunrise-inn",
      propertyName: "Hotel The Sunrise Inn",
    });

    expect(resolveNewYearGreetingProperty("localhost", "?property=hotel-the-sunrise-inn", "/login")).toEqual({
      propertyId: "hotel-the-sunrise-inn",
      propertyName: "Hotel The Sunrise Inn",
    });

    // Neutral portal URL without ?property= must not hardcode Hotel Excella
    expect(resolveNewYearGreetingProperty("guest.hotelexcella.in", "", "/portal/tok123")).toEqual({
      propertyId: null,
      propertyName: null,
    });

    // Unknown property fails closed to neutral greeting
    expect(resolveNewYearGreetingProperty("localhost", "?property=unknown-hotel", "/booknow")).toEqual({
      propertyId: null,
      propertyName: null,
    });
  });
});

describe("claimNewYearGreeting & sessionStorage resilience", () => {
  it("shows at most once per session per property/surface and tolerates storage errors", () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    };
    const key = newYearGreetingKeyForProperty("hotel-excella", "guest");
    expect(claimNewYearGreeting(storage, key)).toBe(true);
    expect(claimNewYearGreeting(storage, key)).toBe(false);

    // Different property or audience has its own independent session claim
    const sunriseKey = newYearGreetingKeyForProperty("hotel-the-sunrise-inn", "guest");
    expect(claimNewYearGreeting(storage, sunriseKey)).toBe(true);

    const brokenStorage = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    expect(claimNewYearGreeting(brokenStorage, key)).toBe(true);
    expect(claimNewYearGreeting(null, key)).toBe(true);
  });
});

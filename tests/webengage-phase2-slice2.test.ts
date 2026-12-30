import { describe, expect, it } from "vitest";
import {
  getPublicPromoCodes,
  normalizePromoCode,
  pickFeaturedPromoCode,
  sanitizePromoRules,
  validatePromoCode,
  type PromoCodeRule,
} from "@/lib/promo-codes";
import { buildLifecycleFollowupMessages } from "@/lib/lifecycle-followups";

describe("WebEngage Phase 2 Slice 2 — Direct Promo Codes & Guest Preferences", () => {
  it("sanitizes promo rules and enforces percent caps and deduplication", () => {
    const rules = sanitizePromoRules({
      rules: [
        { code: " direct 5 ", active: true, discountType: "percent", discountValue: 5 },
        { code: "DIRECT5", active: false, discountType: "percent", discountValue: 20 }, // duplicate ignored
        { code: "BIG99", active: true, discountType: "percent", discountValue: 99 }, // capped at 50%
        { code: "FLAT500", active: false, discountType: "fixed", discountValue: 500, minBookingAmount: 3000 },
      ],
    });

    expect(rules).toHaveLength(3);
    expect(rules[0].code).toBe("DIRECT5");
    expect(rules[1].discountValue).toBe(50);
    expect(rules[2].active).toBe(false);
    expect(normalizePromoCode("  welcome back ")).toBe("WELCOMEBACK");
  });

  it("validates active promo codes, minimum spend, and inactive/invalid rejections", () => {
    const rules: PromoCodeRule[] = [
      { code: "DIRECT5", active: true, discountType: "percent", discountValue: 5 },
      { code: "FLAT500", active: true, discountType: "fixed", discountValue: 500, minBookingAmount: 4000 },
      { code: "PAUSED10", active: false, discountType: "percent", discountValue: 10 },
    ];

    const okPercent = validatePromoCode({ code: "direct5", rules, grossTotal: 6000 });
    expect(okPercent.valid).toBe(true);
    if (okPercent.valid) {
      expect(okPercent.discountAmount).toBe(300);
      expect(okPercent.netTotal).toBe(5700);
    }

    const belowMin = validatePromoCode({ code: "FLAT500", rules, grossTotal: 3500 });
    expect(belowMin.valid).toBe(false);

    const okFixed = validatePromoCode({ code: "FLAT500", rules, grossTotal: 4500 });
    expect(okFixed.valid).toBe(true);
    if (okFixed.valid) {
      expect(okFixed.discountAmount).toBe(500);
      expect(okFixed.netTotal).toBe(4000);
    }

    const paused = validatePromoCode({ code: "PAUSED10", rules, grossTotal: 5000 });
    expect(paused.valid).toBe(false);

    expect(pickFeaturedPromoCode(rules)?.code).toBe("DIRECT5");
    expect(pickFeaturedPromoCode([rules[2]])).toBeNull();
  });

  it("defaults promo rules to Private (isPublic=false) and exposes only active Public codes on /booknow", () => {
    const sanitized = sanitizePromoRules([
      { code: "DIRECT5", active: true, isPublic: true, discountType: "percent", discountValue: 5 },
      { code: "VIP10", active: true, discountType: "percent", discountValue: 10 }, // defaults private
      { code: "PAUSED_PUB", active: false, isPublic: true, discountType: "percent", discountValue: 15 },
    ]);
    expect(sanitized[0].isPublic).toBe(true);
    expect(sanitized[1].isPublic).toBe(false);
    expect(getPublicPromoCodes(sanitized).map((r) => r.code)).toEqual(["DIRECT5"]);
  });

  it("personalizes follow-up drafts with preferredRoom and property promo code without cross-property bleed", () => {
    const msg = buildLifecycleFollowupMessages({
      stage: "win_back_90d",
      propertyId: "hotel-the-sunrise-inn",
      guestName: "Anitha",
      preferredRoom: "Executive Room",
      promoCode: { code: "SUNRISE5", active: true, discountType: "percent", discountValue: 5 },
    });

    expect(msg).toContain("The Sunrise Inn");
    expect(msg).toContain("Your preferred Executive Room awaits!");
    expect(msg).toContain("Use direct code SUNRISE5 (5% off)");
    expect(msg).toContain("property=hotel-the-sunrise-inn");
    expect(msg).not.toContain("Hotel Excella");
  });
});

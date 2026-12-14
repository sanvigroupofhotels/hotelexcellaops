import { describe, expect, it } from "vitest";
import { isAuditSuperAdminEmail } from "@/lib/audit-admin-policy";
import { isSuperAdminPaymentEmail } from "@/lib/payment-ocr-validation";
import { pushAudienceMatches } from "@/lib/push-audience";

describe("Batch A — SA-C1 exact Super Admin email matching", () => {
  it("allows only exact shobhan.india@gmail.com (case-insensitive, trimmed)", () => {
    expect(isAuditSuperAdminEmail("shobhan.india@gmail.com")).toBe(true);
    expect(isAuditSuperAdminEmail("  SHOBHAN.INDIA@GMAIL.COM  ")).toBe(true);
    expect(isSuperAdminPaymentEmail("shobhan.india@gmail.com")).toBe(true);
    expect(isSuperAdminPaymentEmail("SHOBHAN.INDIA@GMAIL.COM")).toBe(true);
  });

  it("rejects spoofed emails containing substring 'shoban'", () => {
    for (const email of [
      "attacker+shoban@example.com",
      "shoban.test@gmail.com",
      "shoban.india@hotelexcella.in",
      "fake-shoban@evil.com",
      "",
      null,
      undefined,
    ]) {
      expect(isAuditSuperAdminEmail(email)).toBe(false);
      expect(isSuperAdminPaymentEmail(email)).toBe(false);
    }
  });
});

describe("Batch A — SA-C4 push audience matching", () => {
  it("matches super_admin audience for admin, owner, and super_admin roles", () => {
    expect(pushAudienceMatches("super_admin", ["admin"])).toBe(true);
    expect(pushAudienceMatches("super_admin", ["owner"])).toBe(true);
    expect(pushAudienceMatches("super_admin", ["super_admin"])).toBe(true);
  });

  it("does not match super_admin audience for non-admin staff roles", () => {
    expect(pushAudienceMatches("super_admin", ["fo_staff"])).toBe(false);
    expect(pushAudienceMatches("super_admin", ["housekeeping"])).toBe(false);
    expect(pushAudienceMatches("super_admin", ["kitchen"])).toBe(false);
    expect(pushAudienceMatches("super_admin", [])).toBe(false);
  });

  it("preserves operations and direct role matching", () => {
    expect(pushAudienceMatches("operations", ["fo_staff"])).toBe(true);
    expect(pushAudienceMatches("operations", ["kitchen"])).toBe(false);
    expect(pushAudienceMatches("kitchen", ["kitchen"])).toBe(true);
    expect(pushAudienceMatches(null, [])).toBe(true);
  });
});

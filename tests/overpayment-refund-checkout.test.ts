import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { extractOverpaymentAmount } from "@/components/overpayment-refund-dialog";

const REPO_ROOT = path.resolve(__dirname, "..");

describe("Inline overpayment refund at House View & per-room checkout", () => {
  it("extracts overpayment amount from CheckoutBlocker errors and ignores non-overpayment errors", () => {
    expect(
      extractOverpaymentAmount({
        code: "overpayment",
        balance: -40,
        blockers: [{ code: "overpayment", amount: 40, message: "Overpayment ₹40 — refund the excess before check-out." }],
      }),
    ).toBe(40);

    expect(
      extractOverpaymentAmount({
        code: "overpayment",
        balance: -125,
      }),
    ).toBe(125);

    expect(
      extractOverpaymentAmount(new Error("Overpayment ₹1,250 — refund the excess before check-out.")),
    ).toBe(1250);

    expect(extractOverpaymentAmount(new Error("Balance due ₹500"))).toBeNull();
    expect(extractOverpaymentAmount(null)).toBeNull();
  });

  it("wires OverpaymentRefundDialog into House View and per-room checkout in Booking Detail", () => {
    const hvSrc = fs.readFileSync(path.join(REPO_ROOT, "src/routes/_authenticated/house-view.tsx"), "utf8");
    const bdSrc = fs.readFileSync(path.join(REPO_ROOT, "src/routes/_authenticated/bookings_.$id.tsx"), "utf8");

    expect(hvSrc).toContain("OverpaymentRefundDialog");
    expect(hvSrc).toContain("extractOverpaymentAmount(e)");
    expect(hvSrc).toContain("onRefundedAndContinue");

    expect(bdSrc).toContain("extractOverpaymentAmount(e)");
    expect(bdSrc).toContain('type: "item-checkout"');
  });
});

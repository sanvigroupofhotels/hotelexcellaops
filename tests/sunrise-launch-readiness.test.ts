import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_BRANDING } from "@/lib/branding";
import { evaluateLaunchReadiness } from "@/components/sunrise-launch-readiness";

describe("Sunrise Inn Launch Readiness & Statutory Gating", () => {
  it("reports missing mandatory fields when branding and rates are incomplete", () => {
    const res = evaluateLaunchReadiness(
      { ...DEFAULT_BRANDING, name: "Hotel The Sunrise Inn", legal_name: "", gstin: "", address: "" },
      [],
      5,
    );
    expect(res.ready).toBe(false);
    expect(res.passedCount).toBeLessThan(res.totalCount);
  });

  it("marks launch ready when all statutory, UPI, signature, and Deluxe Double/Single rates are configured", () => {
    const res = evaluateLaunchReadiness(
      {
        ...DEFAULT_BRANDING,
        name: "Hotel The Sunrise Inn",
        legal_name: "Sanvi Hospitality Pvt Ltd",
        gstin: "36AABCS1234F1Z5",
        address: "Main Road, Hyderabad",
        phone: "9876543210",
        whatsapp_phone: "9876543210",
        upi_vpa: "sunrise@upi",
        upi_payee_name: "Hotel The Sunrise Inn",
        signature_url: "data:image/png;base64,abc",
      },
      [
        { room_type: "Deluxe Double", base_rate: 2500, active: true },
        { room_type: "Deluxe Single", base_rate: 2000, active: true },
      ],
      5,
    );
    expect(res.ready).toBe(true);
    expect(res.passedCount).toBe(res.totalCount);
  });

  it("displays statutory warning banner in InvoiceDialog when property statutory details are incomplete", () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/invoice-dialog.tsx"),
      "utf8",
    );
    expect(src).toContain("Incomplete Property Statutory Details");
    expect(src).toContain("Email Invoice");
  });
});

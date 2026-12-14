import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { computeItrPnlReport, computeMonthlyGstSummary } from "@/lib/finance";
import { startupRevealAllowed } from "@/lib/startup-reveal";

const EXCELLA = {
  id: "hotel-excella",
  name: "Hotel Excella",
  legal_name: "Sanvi Group of Hotels",
  gstin: "37AABCS1234F1Z5",
  pan: "AABCS1234F",
  state_code: "37",
  gst_filing_frequency: "monthly",
  gst_recognition_basis: "checkout",
  booking_prefix: "HEXB-",
  invoice_prefix: "INV-",
};

const SUNRISE = {
  id: "hotel-the-sunrise-inn",
  name: "Hotel The Sunrise Inn",
  legal_name: "Sunrise Hospitality",
  gstin: "37AAKCS9999K1Z2",
  pan: "AAKCS9999K",
  state_code: "37",
  gst_filing_frequency: "monthly",
  gst_recognition_basis: "checkout",
  booking_prefix: "TSIB-",
  invoice_prefix: "INV-TSI-",
};

const baseBooking = (over: Record<string, unknown> = {}) => ({
  id: (over.id as string | undefined) ?? crypto.randomUUID(),
  user_id: "u1",
  property_id: "hotel-excella",
  customer_id: "c1",
  source_quote_id: null,
  booking_reference: "HEXB-2001",
  guest_name: "Test Guest",
  phone: "+919876543210",
  email: null,
  check_in: "2026-11-10",
  check_out: "2026-11-12",
  nights: 2,
  adults: 2,
  children: 0,
  guests: 2,
  room_details: "Oak Room",
  room_id: null,
  amount: 5250,
  advance_paid: 5250,
  subtotal: 5000,
  taxes: 250,
  tax_rate: 0.05,
  security_deposit_amount: 0,
  security_deposit_status: "none",
  notes: null,
  internal_notes: null,
  status: "Checked-Out",
  payment_status: "Paid",
  discount: 0,
  lead_source: null,
  created_at: "2026-11-09T10:00:00Z",
  updated_at: "2026-11-12T06:00:00Z",
  deleted_at: null,
  ...over,
});

describe("Batch B — OW-H1 / OW-C4 Finance Tax & Payroll Accuracy", () => {
  it("normalizes integer percentage tax_rate (e.g. 5%) when computing ITR net refunds", () => {
    const report = computeItrPnlReport({
      fyStartYear: 2026,
      propertyIds: ["hotel-excella"],
      properties: [EXCELLA],
      bookings: [
        baseBooking({
          status: "Cancelled",
          tax_rate: 5, // stored as integer % rather than 0.05
          cancel_refund_amount: 1050,
        }) as any,
      ],
    });
    // 1050 / 1.05 = 1000 (NOT 1050 / 6 = 175)
    expect(report.byProperty[0].discountsAndRefunds).toBe(1000);
  });

  it("does not silently assign unmapped payroll rows to hotel-excella", () => {
    const report = computeItrPnlReport({
      fyStartYear: 2026,
      propertyIds: ["hotel-excella", "hotel-the-sunrise-inn"],
      properties: [EXCELLA, SUNRISE],
      bookings: [],
      salaryPayments: [
        {
          id: "sp-1",
          staff_id: "unknown-staff",
          property_id: null,
          month: "2026-11",
          paid_at: "2026-11-30T10:00:00Z",
          paid_amount: 25000,
          net: 25000,
          cash_tx_id: null,
        } as any,
      ],
    });
    expect(report.totals.operatingExpenses).toBe(0);
  });

  it("deducts creditNoteTaxReduction from GSTR-3B outputTotalTax and netCashTaxPayable", () => {
    const summary = computeMonthlyGstSummary({
      property: EXCELLA,
      periodMonth: "2026-11",
      bookings: [
        baseBooking({ id: "b-sale", status: "Checked-Out", amount: 5250, taxes: 250, tax_rate: 0.05 }) as any,
        baseBooking({
          id: "b-cancel",
          status: "Cancelled",
          amount: 1050,
          taxes: 50,
          tax_rate: 0.05,
          cancel_refund_amount: 1050,
        }) as any,
      ],
    });
    expect(summary.gstr3b.creditNoteTaxReduction).toBe(50);
    // Output tax 250 - Credit note tax 50 = 200
    expect(summary.gstr3b.outputTotalTax).toBe(200);
    expect(summary.gstr3b.netCashTaxPayable).toBe(200);
  });
});

describe("Batch B — GU-C3 Startup Splash Exclusion & GU-H1 Portal IST Safety", () => {
  it("excludes /whatsapp-booking and /booking-engine from startup reveal splash", () => {
    expect(startupRevealAllowed("/whatsapp-booking")).toBe(false);
    expect(startupRevealAllowed("/booking-engine")).toBe(false);
    expect(startupRevealAllowed("/portal/abc")).toBe(false);
    expect(startupRevealAllowed("/order-food")).toBe(false);
    expect(startupRevealAllowed("/")).toBe(true);
    expect(startupRevealAllowed("/login")).toBe(true);
  });

  it("formats and saves Guest Portal arrival/departure times in IST (+05:30), not UTC", () => {
    const portalSrc = readFileSync(path.resolve(process.cwd(), "src/routes/portal.$token.tsx"), "utf8");
    expect(portalSrc).toContain('timeZone: "Asia/Kolkata"');
    expect(portalSrc).toContain("+05:30");
    expect(portalSrc).not.toContain('new Date(initial.expectedArrivalAt).toISOString().slice(11, 16)');
    expect(portalSrc).not.toContain('new Date(initial.expectedDepartureAt).toISOString().slice(11, 16)');
  });
});

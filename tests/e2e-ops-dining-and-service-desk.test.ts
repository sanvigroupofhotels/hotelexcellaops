import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_OPS } from "@/lib/app-settings-api";
import { computeGuestFoodTotals, deriveParentOrderStatusFromKots } from "@/lib/food-ordering-core";
import { isReviewBoosterEligible } from "@/components/portal/guest-stay-feedback";
import {
  buildWhatsAppInboxTemplates,
  filterLeadsByQuery,
  normalizeQuoteAdvance,
} from "@/lib/whatsapp-inbox-tools";
import { formatSlaCountdown } from "@/lib/guest-service-desk";
import { buildEarlyLateApprovalTicketDescription, parseEarlyLateApprovalTicket } from "@/lib/early-late-approval";

const ROOT = resolve(__dirname, "..");

describe("E2E Operational Suite: Dining Lifecycle & KOT Isolation", () => {
  it("computes guest food totals, derives order lifecycle statuses, and keeps KOT dispatch disabled by default", () => {
    expect(DEFAULT_OPS.enable_kot_dispatch).toBe(false);

    const totals = computeGuestFoodTotals(
      [
        { guest_unit_price: 240, quantity: 2 },
        { guest_unit_price: 120, quantity: 1 },
      ],
      0.05,
    );
    expect(totals.subtotal).toBe(600);
    expect(totals.taxes).toBe(30);
    expect(totals.total).toBe(630);

    expect(deriveParentOrderStatusFromKots(["preparing"])).toBe("preparing");
    expect(deriveParentOrderStatusFromKots(["ready"])).toBe("ready");
    expect(deriveParentOrderStatusFromKots(["delivered"])).toBe("delivered");

    const opsSrc = readFileSync(resolve(ROOT, "src/routes/_authenticated/operations.food-orders.tsx"), "utf8");
    expect(opsSrc).toContain("kotDispatchEnabled");
    expect(opsSrc).not.toContain("window.print(");
  });

  it("evaluates Review Booster eligibility strictly for settled, complaint-free stays", () => {
    expect(isReviewBoosterEligible({ hasOpenComplaints: false, balanceDue: 0, status: "Checked-In" })).toBe(true);
    expect(isReviewBoosterEligible({ hasOpenComplaints: false, balanceDue: 0, status: "Checked-Out" })).toBe(true);
    expect(isReviewBoosterEligible({ hasOpenComplaints: true, balanceDue: 0, status: "Checked-Out" })).toBe(false);
    expect(isReviewBoosterEligible({ hasOpenComplaints: false, balanceDue: 250, status: "Checked-Out" })).toBe(false);
  });
});

describe("E2E Operational Suite: WhatsApp Booking Inbox & Quoting Engine", () => {
  it("filters enquiries by guest name, phone, or room type", () => {
    const sample = [
      { id: "1", guest_name: "Aarav Sharma", phone: "9876543210", room_type_name: "Oak Room" },
      { id: "2", guest_name: "Priya Nair", phone: "9123456789", room_type_name: "Mapple Room" },
    ];
    expect(filterLeadsByQuery(sample, "aarav")).toHaveLength(1);
    expect(filterLeadsByQuery(sample, "9123")).toHaveLength(1);
    expect(filterLeadsByQuery(sample, "mapple")).toHaveLength(1);
    expect(filterLeadsByQuery(sample, "")).toHaveLength(2);
  });

  it("generates luxury quote with discount, clamped advance, and balance calculation", () => {
    const quote = buildWhatsAppInboxTemplates(
      {
        guest_name: "Rohan",
        check_in: "2026-12-24",
        check_out: "2026-12-26",
        adults: 2,
        rooms: 1,
        room_type_name: "Oak Room",
        estimated_total: 6000,
      },
      5000,
      { advanceAmount: 1000, upiId: "excella@upi" },
    )[0].text;

    expect(quote).toContain("Total Price: ₹6,000 incl. taxes");
    expect(quote).toContain("*Discounted Total  : 5,000*");
    expect(quote).toContain("Advance to Confirm: ₹1,000");
    expect(quote).toContain("Balance at Hotel: ₹4,000");
    expect(quote).toContain("UPI for advance: excella@upi");

    const invalidAdv = normalizeQuoteAdvance(7000, 5000);
    expect(invalidAdv.value).toBeNull();
    expect(invalidAdv.error).toContain("Advance cannot exceed total quote");
  });

  it("wires search bar, 1-tap stage chips, and booking conversion deep-link in whatsapp-inbox.tsx", () => {
    const src = readFileSync(resolve(ROOT, "src/routes/_authenticated/whatsapp-inbox.tsx"), "utf8");
    expect(src).toContain("filterLeadsByQuery");
    expect(src).toContain("Search guest, phone, or room");
    expect(src).toContain("`Live Requests (${liveCount})`");
    expect(src).toContain("`History (${historyCount})`");
    expect(src).toContain("LEAD_STAGES.map");
    expect(src).toContain('to="/bookings/new"');
    expect(src).toContain("fromLeadId: lead.id");
  });
});

describe("E2E Operational Suite: Service Desk SLA Timers & Ops Board", () => {
  it("derives ok, warn, and breached SLA countdown tones accurately", () => {
    const now = new Date("2026-12-22T10:00:00.000Z");
    expect(formatSlaCountdown("2026-12-22T10:15:00.000Z", now)?.tone).toBe("ok");
    expect(formatSlaCountdown("2026-12-22T10:04:00.000Z", now)?.tone).toBe("warn");
    expect(formatSlaCountdown("2026-12-22T09:52:00.000Z", now)?.tone).toBe("breached");
  });

  it("parses early/late approval metadata from service desk tickets", () => {
    const built = buildEarlyLateApprovalTicketDescription({
      kind: "early_check_in",
      bookingId: "b-1",
      bookingReference: "HEXB-101",
      guestName: "Meera",
      roomNumber: "102",
      expectedIso: "2026-12-22T08:30:00+05:30",
      standardFee: 750,
    });
    const parsed = parseEarlyLateApprovalTicket(built.description);
    expect(parsed?.bookingReference).toBe("HEXB-101");
    expect(parsed?.standardFee).toBe(750);
  });

  it("wires KPI ticker, department filter, SLA pills, and 1-tap transitions in operations.service-desk.tsx", () => {
    const src = readFileSync(resolve(ROOT, "src/routes/_authenticated/operations.service-desk.tsx"), "utf8");
    expect(src).toContain("Open Tickets");
    expect(src).toContain("In Progress");
    expect(src).toContain("SLA Breached");
    expect(src).toContain("Resolved Today");
    expect(src).toContain("All Departments");
    expect(src).toContain("Acknowledge &amp; Start");
    expect(src).toContain("Mark Fulfilled");
    expect(src).toContain("Mark Resolved");
  });
});

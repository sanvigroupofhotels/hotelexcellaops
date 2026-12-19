import { describe, expect, it } from "vitest";
import { resolvePropertyEmailSender, sendTransactionalEmail } from "@/lib/email-service";
import { renderBookingConfirmationEmail } from "@/lib/email-templates/booking-confirmation";
import { renderInvoiceShareEmail } from "@/lib/email-templates/invoice-share";
import { renderNightAuditSummaryEmail } from "@/lib/email-templates/night-audit-summary";

describe("Transactional Email Service & Branded Templates", () => {
  it("resolves property-specific sender identities for Excella and Sunrise Inn", () => {
    expect(resolvePropertyEmailSender("hotel-excella").from).toBe(
      "Hotel Excella Reservations <reservations@notify.hotelexcella.in>",
    );
    expect(resolvePropertyEmailSender("hotel-the-sunrise-inn").from).toBe(
      "The Sunrise Inn Reservations <reservations@notify.thesunriseinn.in>",
    );
  });

  it("simulates email dispatch gracefully when RESEND_API_KEY is unset", async () => {
    const prev = process.env.RESEND_API_KEY;
    delete process.env.RESEND_API_KEY;
    try {
      const res = await sendTransactionalEmail({
        to: "guest@example.com",
        subject: "Test Subject",
        html: "<p>Hello</p>",
        propertyId: "hotel-the-sunrise-inn",
      });
      expect(res.success).toBe(true);
      expect(res.simulated).toBe(true);
      expect(res.id.startsWith("sim_")).toBe(true);
      expect(res.from).toContain("reservations@notify.thesunriseinn.in");
    } finally {
      if (prev !== undefined) process.env.RESEND_API_KEY = prev;
    }
  });

  it("renders Booking Confirmation, Invoice Share, and Night Audit Summary HTML templates", () => {
    const conf = renderBookingConfirmationEmail({
      hotelName: "Hotel Excella",
      hotelAddress: "Hyderabad",
      receptionPhone: "+91 9000000000",
      guestName: "Ramesh <VIP>",
      bookingReference: "HEXB-1001",
      roomCategory: "Oak Room",
      checkIn: "2026-12-20",
      checkOut: "2026-12-22",
      nights: 2,
      guestSummary: "2 Adults",
      totalAmount: 6000,
      advancePaid: 2000,
      balanceDue: 4000,
      portalUrl: "https://guest.hotelexcella.in/portal/tok",
    });
    expect(conf.subject).toContain("HEXB-1001");
    expect(conf.html).toContain("Ramesh &lt;VIP&gt;");
    expect(conf.html).toContain("Open Guest Portal");

    const inv = renderInvoiceShareEmail({
      hotelName: "Hotel The Sunrise Inn",
      invoiceTitle: "Tax Invoice",
      invoiceNumber: "TSI-001",
      bookingReference: "TSIB-1001",
      guestName: "Sita",
      checkIn: "2026-12-20",
      checkOut: "2026-12-21",
      subtotal: 2000,
      taxes: 100,
      grandTotal: 2100,
      paidAmount: 2100,
      balanceDue: 0,
    });
    expect(inv.subject).toContain("TSI-001");
    expect(inv.html).toContain("TSIB-1001");

    const audit = renderNightAuditSummaryEmail({
      hotelName: "Hotel Excella",
      businessDate: "2026-12-19",
      occupancyPct: 75,
      occupiedRooms: 18,
      totalRooms: 24,
      totalRevenue: 54000,
      cashCollected: 14000,
      upiCollected: 40000,
      pendingDues: 5000,
      openUrgentTickets: 2,
    });
    expect(audit.subject).toContain("2026-12-19");
    expect(audit.html).toContain("75% (18/24 rooms)");
  });
});

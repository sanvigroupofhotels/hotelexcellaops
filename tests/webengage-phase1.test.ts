import { describe, expect, it } from "vitest";
import { computeGuestSegmentProfiles, buildGuestSegmentExportRows } from "@/lib/guest-segments";
import { buildLifecycleFollowupMessages, buildLifecycleFollowupQueue } from "@/lib/lifecycle-followups";
import { computeCrmAnalytics } from "@/lib/crm-analytics";

describe("WebEngage Phase 1 — Smart Guest Segments", () => {
  const customers: any[] = [
    { id: "c1", customer_reference: "CUST-1", guest_name: "Asha Rao", phone: "+919876543210", email: "asha@example.com" },
    { id: "c2", customer_reference: "CUST-2", guest_name: "Vikram Nair", phone: "+919876500001", email: null },
    { id: "c3", customer_reference: "CUST-3", guest_name: "Meera Iyer", phone: "+919876500002", email: null },
  ];

  const bookings: any[] = [
    // c1: 2 direct stays at Excella, >= 15000 total, advance booker (10d lead)
    { id: "b1", customer_id: "c1", property_id: "hotel-excella", status: "Checked-Out", amount: 9000, lead_source: "Direct", check_in: "2026-08-10", check_out: "2026-08-12", created_at: "2026-07-31T10:00:00Z" },
    { id: "b2", customer_id: "c1", property_id: "hotel-excella", status: "Checked-Out", amount: 7000, lead_source: "Direct", check_in: "2026-09-01", check_out: "2026-09-03", created_at: "2026-08-22T10:00:00Z" },
    // c1 cancelled stay should be excluded
    { id: "b3", customer_id: "c1", property_id: "hotel-excella", status: "Cancelled", amount: 50000, lead_source: "Direct", check_in: "2026-12-25", check_out: "2026-12-27", created_at: "2026-12-24T10:00:00Z" },
    // c2: 1 OTA stay at Excella, last-minute (1d lead), lapsed 90+d
    { id: "b4", customer_id: "c2", property_id: "hotel-excella", status: "Checked-Out", amount: 3000, lead_source: "FabHotels", check_in: "2026-07-01", check_out: "2026-07-02", created_at: "2026-06-30T10:00:00Z" },
    // c3: Sunrise Inn stay only — must NEVER bleed into hotel-excella
    { id: "b5", customer_id: "c3", property_id: "hotel-the-sunrise-inn", status: "Checked-Out", amount: 20000, lead_source: "Direct", check_in: "2026-11-10", check_out: "2026-11-14", created_at: "2026-11-01T10:00:00Z" },
  ];

  it("computes per-property segments and isolates Sunrise Inn stays from Excella", () => {
    const excella = computeGuestSegmentProfiles({
      customers,
      bookings,
      propertyId: "hotel-excella",
      todayYmd: "2026-12-30",
    });

    const p1 = excella.profileByCustomerId.get("c1")!;
    expect(p1.staysCount).toBe(2);
    expect(p1.lifetimeSpend).toBe(16000);
    expect(p1.segments.has("vip")).toBe(true);
    expect(p1.segments.has("repeat_direct")).toBe(true);
    expect(p1.segments.has("lapsed_90d")).toBe(true);
    expect(p1.segments.has("advance_booker")).toBe(true);

    const p2 = excella.profileByCustomerId.get("c2")!;
    expect(p2.segments.has("ota_to_direct")).toBe(true);
    expect(p2.segments.has("last_minute_booker")).toBe(true);
    expect(p2.segments.has("lapsed_90d")).toBe(true);

    const p3Excella = excella.profileByCustomerId.get("c3")!;
    expect(p3Excella.staysCount).toBe(0);
    expect(p3Excella.segments.size).toBe(0);

    const sunrise = computeGuestSegmentProfiles({
      customers,
      bookings,
      propertyId: "hotel-the-sunrise-inn",
      todayYmd: "2026-12-30",
    });
    expect(sunrise.profileByCustomerId.get("c3")!.staysCount).toBe(1);
    expect(sunrise.profileByCustomerId.get("c3")!.segments.has("vip")).toBe(true);
    expect(sunrise.profileByCustomerId.get("c1")!.staysCount).toBe(0);

    const csvRows = buildGuestSegmentExportRows([p1]);
    expect(csvRows[0].PropertyStays).toBe(2);
    expect(csvRows[0].Segments).toContain("High-Value VIP");
  });
});

describe("WebEngage Phase 1 — Lifecycle Follow-Up Queue", () => {
  it("builds property-isolated messages and never mixes Excella and Sunrise Inn", () => {
    const sunriseReview = buildLifecycleFollowupMessages({
      stage: "post_stay_review",
      propertyId: "hotel-the-sunrise-inn",
      guestName: "Kiran",
      reference: "TSIB-1001",
    });
    expect(sunriseReview).toContain("The Sunrise Inn");
    expect(sunriseReview).toContain("property=hotel-the-sunrise-inn");
    expect(sunriseReview).not.toContain("Hotel Excella");

    const queue = buildLifecycleFollowupQueue({
      propertyId: "hotel-the-sunrise-inn",
      leads: [
        { id: "l1", property_id: "hotel-the-sunrise-inn", status: "Abandoned", guest_name: "Ravi", phone: "+919876543210", check_in: "2026-12-31", check_out: "2027-01-01" },
        { id: "l2", property_id: "hotel-excella", status: "Abandoned", guest_name: "Other", phone: "+919876543211" },
      ],
      bookings: [
        { id: "b1", property_id: "hotel-the-sunrise-inn", status: "Confirmed", booking_reference: "TSIB-222", guest_name: "Sita", phone: "+919876543212", check_in: "2026-12-31", check_out: "2027-01-02" },
      ],
      postStayFollowups: [],
      lapsedProfiles: [],
      todayYmd: "2026-12-30",
    });

    expect(queue).toHaveLength(2);
    expect(queue.every((q) => q.propertyId === "hotel-the-sunrise-inn")).toBe(true);
    expect(queue.map((q) => q.stage)).toEqual(["abandoned_enquiry", "pre_arrival"]);
  });
});

describe("WebEngage Phase 1 — Retention & Recovery Analytics", () => {
  it("computes repeat-booking rate, avg stay gap, abandoned recovery %, and OTA-to-direct repeats", () => {
    const summary = computeCrmAnalytics({
      preset: "all",
      todayYmd: "2026-12-30",
      leads: [
        { id: "l1", status: "Abandoned", phone: "+919876543210", created_at: "2026-10-01T10:00:00Z" },
        { id: "l2", status: "Abandoned", phone: "+919876500009", created_at: "2026-10-02T10:00:00Z" },
      ],
      bookings: [
        // Guest 1: OTA first (Oct 1), then Direct (Oct 31 -> 30d gap)
        { id: "b1", customer_id: "c1", phone: "+919876543210", guest_name: "Raju", lead_source: "FabHotels", status: "Checked-Out", amount: 3000, check_in: "2026-10-01", check_out: "2026-10-02", created_at: "2026-10-01T12:00:00Z" },
        { id: "b2", customer_id: "c1", phone: "+919876543210", guest_name: "Raju", lead_source: "Direct", status: "Checked-Out", amount: 3500, check_in: "2026-10-31", check_out: "2026-11-01", created_at: "2026-10-25T10:00:00Z" },
        // Guest 2: single Direct stay
        { id: "b3", customer_id: "c2", phone: "+919876500005", guest_name: "Anu", lead_source: "Direct", status: "Checked-Out", amount: 2500, check_in: "2026-11-05", check_out: "2026-11-06", created_at: "2026-11-04T10:00:00Z" },
      ],
    });

    expect(summary.retention.totalDistinctGuests).toBe(2);
    expect(summary.retention.allTimeRepeatGuestsCount).toBe(1);
    expect(summary.retention.repeatBookingRatePct).toBe(50);
    expect(summary.retention.avgDaysBetweenStays).toBe(30);
    expect(summary.retention.medianDaysBetweenStays).toBe(30);
    expect(summary.retention.abandonedEnquiriesCount).toBe(2);
    expect(summary.retention.abandonedRecoveredCount).toBe(1);
    expect(summary.retention.abandonedRecoveryRatePct).toBe(50);
    expect(summary.retention.otaFirstGuestsCount).toBe(1);
    expect(summary.retention.otaToDirectRepeatCount).toBe(1);
    expect(summary.retention.otaToDirectRepeatPct).toBe(100);
  });
});

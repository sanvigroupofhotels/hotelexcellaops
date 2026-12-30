import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  formatConsentLabel,
  fromConsentState,
  isAutomatedOutreachAllowed,
  isManualOutreachAllowed,
  toConsentState,
} from "@/lib/marketing-consent";
import {
  buildGuestSegmentExportRows,
  computeGuestSegmentProfiles,
  filterSegmentProfilesForManualExport,
} from "@/lib/guest-segments";
import { buildLifecycleFollowupQueue } from "@/lib/lifecycle-followups";

describe("WebEngage Phase 2 Slice 1 — 3-State Marketing Consent", () => {
  it("distinguishes NULL (not asked), TRUE (opted in), and FALSE (opted out)", () => {
    expect(toConsentState(null)).toBe("not_asked");
    expect(toConsentState(undefined)).toBe("not_asked");
    expect(toConsentState(true)).toBe("opted_in");
    expect(toConsentState(false)).toBe("opted_out");

    expect(fromConsentState("not_asked")).toBeNull();
    expect(fromConsentState("opted_in")).toBe(true);
    expect(fromConsentState("opted_out")).toBe(false);

    expect(formatConsentLabel(null)).toBe("Not asked");
    expect(formatConsentLabel(true)).toBe("Opted in");
    expect(formatConsentLabel(false)).toBe("Opted out");

    // Manual Phase II outreach: allows NULL and TRUE, blocks FALSE
    expect(isManualOutreachAllowed(null)).toBe(true);
    expect(isManualOutreachAllowed(true)).toBe(true);
    expect(isManualOutreachAllowed(false)).toBe(false);

    // Phase III automated outreach: strictly requires TRUE
    expect(isAutomatedOutreachAllowed(null)).toBe(false);
    expect(isAutomatedOutreachAllowed(false)).toBe(false);
    expect(isAutomatedOutreachAllowed(true)).toBe(true);
  });

  it("excludes explicitly opted-out guests from Segment CSV exports while retaining NULL and TRUE", () => {
    const customers: any[] = [
      { id: "c1", customer_reference: "C-1", guest_name: "Not Asked", phone: "+919876543210", whatsapp_marketing_opt_in: null, email_marketing_opt_in: null },
      { id: "c2", customer_reference: "C-2", guest_name: "Opted In", phone: "+919876543211", whatsapp_marketing_opt_in: true, email_marketing_opt_in: false },
      { id: "c3", customer_reference: "C-3", guest_name: "Opted Out", phone: "+919876543212", whatsapp_marketing_opt_in: false, email_marketing_opt_in: false },
    ];
    const bookings: any[] = [
      { id: "b1", customer_id: "c1", property_id: "hotel-the-sunrise-inn", status: "Checked-Out", amount: 16000, lead_source: "Direct", check_in: "2026-10-01", check_out: "2026-10-03" },
      { id: "b2", customer_id: "c2", property_id: "hotel-the-sunrise-inn", status: "Checked-Out", amount: 16000, lead_source: "Direct", check_in: "2026-10-01", check_out: "2026-10-03" },
      { id: "b3", customer_id: "c3", property_id: "hotel-the-sunrise-inn", status: "Checked-Out", amount: 16000, lead_source: "Direct", check_in: "2026-10-01", check_out: "2026-10-03" },
    ];

    const summary = computeGuestSegmentProfiles({
      customers,
      bookings,
      propertyId: "hotel-the-sunrise-inn",
      todayYmd: "2026-12-30",
    });

    const { eligible, excludedOptedOutCount } = filterSegmentProfilesForManualExport(summary.profiles);
    expect(excludedOptedOutCount).toBe(1);
    expect(eligible.map((p) => p.customer.id)).toEqual(["c1", "c2"]);

    const csvRows = buildGuestSegmentExportRows(summary.profiles);
    expect(csvRows).toHaveLength(2);
    expect(csvRows[0].WhatsAppConsent).toBe("Not asked");
    expect(csvRows[1].WhatsAppConsent).toBe("Opted in");
    expect(csvRows[1].EmailConsent).toBe("Opted out");
  });

  it("filters opted-out guests and isolates persisted lifecycle events per property", () => {
    const customers: any[] = [
      { id: "c1", customer_reference: "C-1", guest_name: "Allowed Null", phone: "+919876543210", whatsapp_marketing_opt_in: null },
      { id: "c2", customer_reference: "C-2", guest_name: "Opted Out", phone: "+919876543211", whatsapp_marketing_opt_in: false },
    ];

    const queue = buildLifecycleFollowupQueue({
      propertyId: "hotel-the-sunrise-inn",
      customers,
      leads: [
        { id: "l1", customer_id: "c1", property_id: "hotel-the-sunrise-inn", status: "Abandoned", guest_name: "Allowed Null", phone: "+919876543210" },
        { id: "l2", customer_id: "c2", property_id: "hotel-the-sunrise-inn", status: "Abandoned", guest_name: "Opted Out", phone: "+919876543211" },
        { id: "l3", customer_id: "c1", property_id: "hotel-the-sunrise-inn", status: "Abandoned", guest_name: "Already Sent", phone: "+919876543212" },
      ],
      bookings: [],
      postStayFollowups: [],
      persistedEvents: [
        // Matching Sunrise event -> hides l3
        { id: "e1", property_id: "hotel-the-sunrise-inn", stage: "abandoned_enquiry", entity_key: "l3", status: "sent", acted_by: "u1", acted_at: "2026-12-30T10:00:00Z", note: null },
        // Excella event with same entityKey l1 -> must NOT hide Sunrise l1
        { id: "e2", property_id: "hotel-excella", stage: "abandoned_enquiry", entity_key: "l1", status: "dismissed", acted_by: "u1", acted_at: "2026-12-30T10:00:00Z", note: null },
      ],
      lapsedProfiles: [],
      todayYmd: "2026-12-30",
    });

    expect(queue.map((q) => q.entityKey)).toEqual(["l1"]);
  });

  it("enforces strict SQL migration invariants without default opt-in or hotel-excella default", () => {
    const sql = readFileSync(
      resolve(process.cwd(), "supabase/migrations/20261230140000_webengage_phase2_consent_and_followups.sql"),
      "utf8",
    );
    expect(sql).toContain("ADD COLUMN IF NOT EXISTS whatsapp_marketing_opt_in boolean");
    expect(sql).not.toMatch(/whatsapp_marketing_opt_in\s+boolean\s+.*DEFAULT\s+true/i);
    expect(sql).toContain("property_id text NOT NULL");
    expect(sql).not.toContain("hotel-excella");
    expect(sql).toContain("ENABLE ROW LEVEL SECURITY");
    expect(sql).toContain("public.has_property_access(property_id)");
  });
});

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { sendAutomatedLifecycleEmail } from "@/lib/lifecycle-email-automation";
import { sendWabaTemplateMessage } from "@/lib/waba-provider";
import { handleLifecycleAutomationDispatchRequest } from "@/routes/api/public/lifecycle-automation-dispatch";

describe("WebEngage Phase 2 Slice 3 — Automated Lifecycle Emails", () => {
  it("blocks Sunrise Inn automated email when verifiedSenderEmail is unset", async () => {
    const sendEmailImpl = vi.fn();
    const res = await sendAutomatedLifecycleEmail({
      stage: "pre_arrival",
      propertyId: "hotel-the-sunrise-inn",
      recipientEmail: "guest@example.com",
      emailMarketingOptIn: true,
      guestName: "Rama",
      bookingReference: "TSIB-101",
      settings: { enabled: true, preArrivalEnabled: true, postStayReviewEnabled: true, verifiedSenderEmail: "" },
      sendEmailImpl,
    });
    expect(res.sent).toBe(false);
    expect(res.reason).toBe("sender_not_configured_for_property");
    expect(sendEmailImpl).not.toHaveBeenCalled();
  });

  it("blocks opted-out guest (FALSE) and sends when Sunrise has verified sender and consent is NULL or TRUE", async () => {
    const sendEmailImpl = vi.fn().mockResolvedValue({ success: true, simulated: true, id: "m1", from: "Sunrise <res@sunrise.in>" });

    const optedOut = await sendAutomatedLifecycleEmail({
      stage: "post_stay_review",
      propertyId: "hotel-the-sunrise-inn",
      recipientEmail: "guest@example.com",
      emailMarketingOptIn: false,
      guestName: "Rama",
      bookingReference: "TSIB-101",
      settings: { enabled: true, preArrivalEnabled: true, postStayReviewEnabled: true, verifiedSenderEmail: "res@sunrise.in" },
      sendEmailImpl,
    });
    expect(optedOut.sent).toBe(false);
    expect(optedOut.reason).toBe("guest_opted_out_email");

    const ok = await sendAutomatedLifecycleEmail({
      stage: "post_stay_review",
      propertyId: "hotel-the-sunrise-inn",
      recipientEmail: "guest@example.com",
      emailMarketingOptIn: null,
      guestName: "Rama",
      bookingReference: "TSIB-101",
      settings: { enabled: true, preArrivalEnabled: true, postStayReviewEnabled: true, verifiedSenderEmail: "res@sunrise.in" },
      sendEmailImpl,
    });
    expect(ok.sent).toBe(true);
    expect(sendEmailImpl).toHaveBeenCalledTimes(1);
    expect(sendEmailImpl.mock.calls[0][0].text).toContain("property=hotel-the-sunrise-inn");
  });
});

describe("WebEngage Phase 3 — WhatsApp Business API (WABA) & Worker", () => {
  const wabaSettings = {
    enabled: true,
    provider: "aisensy" as const,
    templates: {
      abandoned_enquiry: "abandoned_v1",
      pre_arrival: "pre_arrival_v1",
      post_stay_review: "post_stay_v1",
      win_back_90d: "win_back_v1",
    },
  };

  it("strictly requires explicit whatsappMarketingOptIn === true (never sends to NULL or FALSE)", async () => {
    const fetchMock = vi.fn();

    const nullOptIn = await sendWabaTemplateMessage({
      propertyId: "hotel-excella",
      stage: "pre_arrival",
      recipientPhone: "+919876543210",
      whatsappMarketingOptIn: null,
      templateParams: ["Raju", "Hotel Excella", "HEXB-1"],
      settings: wabaSettings,
      apiKey: "test-key",
      fetchImpl: fetchMock as any,
    });
    expect(nullOptIn.sent).toBe(false);
    expect(nullOptIn.reason).toBe("missing_explicit_whatsapp_opt_in");
    expect(fetchMock).not.toHaveBeenCalled();

    const falseOptIn = await sendWabaTemplateMessage({
      propertyId: "hotel-excella",
      stage: "pre_arrival",
      recipientPhone: "+919876543210",
      whatsappMarketingOptIn: false,
      templateParams: ["Raju", "Hotel Excella", "HEXB-1"],
      settings: wabaSettings,
      apiKey: "test-key",
      fetchImpl: fetchMock as any,
    });
    expect(falseOptIn.sent).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();

    const okFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ submitted_message_id: "waba_123" }),
    });
    const trueOptIn = await sendWabaTemplateMessage({
      propertyId: "hotel-excella",
      stage: "pre_arrival",
      recipientPhone: "+919876543210",
      whatsappMarketingOptIn: true,
      templateParams: ["Raju", "Hotel Excella", "HEXB-1"],
      settings: wabaSettings,
      apiKey: "test-key",
      fetchImpl: okFetch as any,
    });
    expect(trueOptIn.sent).toBe(true);
    expect(trueOptIn.messageId).toBe("waba_123");
    expect(okFetch).toHaveBeenCalledTimes(1);
  });

  it("worker fails closed on invalid secret and when LIFECYCLE_AUTOMATION_ENABLED is false", async () => {
    const badAuth = await handleLifecycleAutomationDispatchRequest(
      new Request("https://ops.hotelexcella.in/api/public/lifecycle-automation-dispatch", {
        method: "POST",
        headers: { "x-dispatch-secret": "wrong" },
      }),
      { expectedSecret: "top-secret", automationEnabled: true },
    );
    expect(badAuth.status).toBe(401);

    const disabled = await handleLifecycleAutomationDispatchRequest(
      new Request("https://ops.hotelexcella.in/api/public/lifecycle-automation-dispatch", {
        method: "POST",
        headers: { "x-dispatch-secret": "top-secret" },
      }),
      { expectedSecret: "top-secret", automationEnabled: false },
    );
    expect(disabled.status).toBe(200);
    const body = await disabled.json();
    expect(body.skipped).toBe(true);
    expect(body.reason).toBe("automation_disabled");
  });

  it("outbound_automation_logs migration enforces property_id NOT NULL, idempotency, and RLS", () => {
    const sql = readFileSync(
      resolve(process.cwd(), "supabase/migrations/20261230160000_webengage_outbound_automation_logs.sql"),
      "utf8",
    );
    expect(sql).toContain("property_id text NOT NULL");
    expect(sql).not.toContain("hotel-excella");
    expect(sql).toContain("UNIQUE (property_id, channel, stage, entity_key)");
    expect(sql).toContain("REVOKE ALL ON TABLE public.outbound_automation_logs FROM anon");
    expect(sql).toContain("public.has_property_access(property_id)");
  });
});

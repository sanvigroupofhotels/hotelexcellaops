/**
 * Trusted Server-Side Lifecycle Automation Worker (Phase 2 Slice 3 Emails + Phase 3 WABA).
 *
 * Route: POST /api/public/lifecycle-automation-dispatch
 * Auth:  `x-dispatch-secret` header matching `LIFECYCLE_DISPATCH_SECRET` or `CONVERSION_DISPATCH_SECRET`
 *        using constant-time comparison.
 * Gate:  Fails closed unless `LIFECYCLE_AUTOMATION_ENABLED === "true"`.
 */
import { createFileRoute } from "@tanstack/react-router";
import { verifyDispatchSecret } from "@/routes/api/public/conversion-outbox-dispatch";
import {
  DEFAULT_EMAIL_AUTOMATION_SETTINGS,
  EMAIL_AUTOMATION_SETTINGS_KEY,
  sanitizeEmailAutomationSettings,
  sendAutomatedLifecycleEmail,
} from "@/lib/lifecycle-email-automation";
import {
  DEFAULT_WABA_SETTINGS,
  sendWabaTemplateMessage,
  sanitizeWabaSettings,
  WABA_SETTINGS_KEY,
  type WabaStageId,
} from "@/lib/waba-provider";
import {
  DEFAULT_PROPERTY_ID,
  getPropertyDisplayName,
  normalizePropertyId,
  scopedSettingKey,
  SUNRISE_INN_PROPERTY_ID,
} from "@/lib/property-domain";

function addDaysYmd(ymd: string, days: number): string {
  const dt = new Date(`${ymd.slice(0, 10)}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

export async function handleLifecycleAutomationDispatchRequest(
  request: Request,
  deps?: {
    expectedSecret?: string;
    automationEnabled?: boolean;
    wabaApiKey?: string;
    supabaseAdmin?: any;
    fetchImpl?: typeof fetch;
    todayYmd?: string;
  },
): Promise<Response> {
  if (request.method.toUpperCase() !== "POST") {
    return new Response(JSON.stringify({ ok: false, error: "method_not_allowed" }), {
      status: 405,
      headers: { "content-type": "application/json", Allow: "POST" },
    });
  }

  const headerSecret = request.headers.get("x-dispatch-secret") ?? "";
  const expected =
    deps?.expectedSecret ??
    process.env.LIFECYCLE_DISPATCH_SECRET ??
    process.env.CONVERSION_DISPATCH_SECRET ??
    "";
  if (!verifyDispatchSecret(headerSecret, expected)) {
    return new Response(JSON.stringify({ ok: false, error: "unauthorized" }), {
      status: 401,
      headers: { "content-type": "application/json" },
    });
  }

  const enabled =
    deps?.automationEnabled ??
    (typeof process !== "undefined" &&
      process.env?.LIFECYCLE_AUTOMATION_ENABLED?.trim().toLowerCase() === "true");
  if (!enabled) {
    return Response.json({
      ok: true,
      skipped: true,
      reason: "automation_disabled",
      emailSent: 0,
      wabaSent: 0,
      failed: 0,
    });
  }

  const body = await request.json().catch(() => ({}));
  const requestedProp = String((body as any)?.property_id ?? "").trim();
  const properties = requestedProp
    ? [normalizePropertyId(requestedProp)]
    : [DEFAULT_PROPERTY_ID, SUNRISE_INN_PROPERTY_ID];

  const today =
    deps?.todayYmd ??
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
  const tomorrow = addDaysYmd(today, 1);
  const threeDaysAgo = addDaysYmd(today, -3);

  const supabaseAdmin =
    deps?.supabaseAdmin ?? (await import("@/integrations/supabase/client.server")).supabaseAdmin;
  const wabaApiKey = deps?.wabaApiKey ?? process.env.WABA_API_KEY ?? "";

  let emailSent = 0;
  let wabaSent = 0;
  let failed = 0;

  for (const pid of properties) {
    const { data: settingsRows } = await supabaseAdmin
      .from("app_settings")
      .select("key, value")
      .in("key", [
        scopedSettingKey(EMAIL_AUTOMATION_SETTINGS_KEY, pid),
        scopedSettingKey(WABA_SETTINGS_KEY, pid),
      ]);

    const settingsMap = new Map<string, any>(
      (settingsRows ?? []).map((r: any) => [String(r.key), r.value]),
    );
    const emailSettings = sanitizeEmailAutomationSettings(
      settingsMap.get(scopedSettingKey(EMAIL_AUTOMATION_SETTINGS_KEY, pid)) ??
        DEFAULT_EMAIL_AUTOMATION_SETTINGS,
    );
    const wabaSettings = sanitizeWabaSettings(
      settingsMap.get(scopedSettingKey(WABA_SETTINGS_KEY, pid)) ?? DEFAULT_WABA_SETTINGS,
    );

    if (!emailSettings.enabled && !wabaSettings.enabled) continue;

    const { data: existingLogs } = await supabaseAdmin
      .from("outbound_automation_logs")
      .select("channel, stage, entity_key")
      .eq("property_id", pid)
      .in("status", ["sent", "queued"]);
    const sentSet = new Set<string>(
      (existingLogs ?? []).map((l: any) => `${l.channel}:${l.stage}:${l.entity_key}`),
    );

    const { data: bookings } = await supabaseAdmin
      .from("bookings")
      .select("id, property_id, booking_reference, customer_id, guest_name, phone, status, check_in, check_out")
      .eq("property_id", pid)
      .is("deleted_at", null)
      .gte("check_out", threeDaysAgo)
      .lte("check_in", tomorrow)
      .limit(200);

    const customerIds = Array.from(
      new Set((bookings ?? []).map((b: any) => b.customer_id).filter(Boolean)),
    );
    const customerMap = new Map<string, any>();
    if (customerIds.length > 0) {
      const { data: custs } = await supabaseAdmin
        .from("customers")
        .select("id, email, phone, whatsapp_marketing_opt_in, email_marketing_opt_in")
        .in("id", customerIds);
      for (const c of custs ?? []) customerMap.set(c.id, c);
    }

    for (const b of bookings ?? []) {
      const cust = b.customer_id ? customerMap.get(b.customer_id) : null;
      const stage: WabaStageId | null =
        ["Confirmed", "Booked", "Pending"].includes(String(b.status)) &&
        b.check_in >= today &&
        b.check_in <= tomorrow
          ? "pre_arrival"
          : ["Checked-Out", "Stay Completed"].includes(String(b.status)) &&
              b.check_out >= threeDaysAgo &&
              b.check_out <= today
            ? "post_stay_review"
            : null;
      if (!stage) continue;

      const entityKey = String(b.id);

      if (emailSettings.enabled && !sentSet.has(`email:${stage}:${entityKey}`)) {
        try {
          const res = await sendAutomatedLifecycleEmail({
            stage,
            propertyId: pid,
            recipientEmail: cust?.email,
            emailMarketingOptIn: cust?.email_marketing_opt_in,
            guestName: b.guest_name,
            bookingReference: b.booking_reference,
            checkIn: b.check_in,
            settings: emailSettings,
          });
          if (res.sent) {
            emailSent += 1;
            await supabaseAdmin.from("outbound_automation_logs").upsert(
              {
                property_id: pid,
                channel: "email",
                stage,
                entity_key: entityKey,
                customer_id: b.customer_id ?? null,
                booking_id: b.id,
                recipient: cust.email,
                status: "sent",
                provider: "resend",
                provider_message_id: res.messageId ?? null,
                sent_at: new Date().toISOString(),
              },
              { onConflict: "property_id,channel,stage,entity_key" },
            );
          }
        } catch (err: any) {
          failed += 1;
          await supabaseAdmin.from("outbound_automation_logs").upsert(
            {
              property_id: pid,
              channel: "email",
              stage,
              entity_key: entityKey,
              customer_id: b.customer_id ?? null,
              booking_id: b.id,
              recipient: String(cust?.email ?? ""),
              status: "failed",
              provider: "resend",
              error_message: String(err?.message ?? "Email send failed").slice(0, 300),
            },
            { onConflict: "property_id,channel,stage,entity_key" },
          );
        }
      }

      if (wabaSettings.enabled && !sentSet.has(`whatsapp_api:${stage}:${entityKey}`)) {
        try {
          const res = await sendWabaTemplateMessage({
            propertyId: pid,
            stage,
            recipientPhone: b.phone ?? cust?.phone ?? "",
            whatsappMarketingOptIn: cust?.whatsapp_marketing_opt_in,
            templateParams: [
              String(b.guest_name ?? "Guest"),
              getPropertyDisplayName(pid),
              String(b.booking_reference ?? ""),
            ],
            settings: wabaSettings,
            apiKey: wabaApiKey,
            fetchImpl: deps?.fetchImpl,
          });
          if (res.sent) {
            wabaSent += 1;
            await supabaseAdmin.from("outbound_automation_logs").upsert(
              {
                property_id: pid,
                channel: "whatsapp_api",
                stage,
                entity_key: entityKey,
                customer_id: b.customer_id ?? null,
                booking_id: b.id,
                recipient: String(b.phone ?? cust?.phone ?? ""),
                status: "sent",
                provider: res.provider,
                provider_message_id: res.messageId ?? null,
                sent_at: new Date().toISOString(),
              },
              { onConflict: "property_id,channel,stage,entity_key" },
            );
          }
        } catch (err: any) {
          failed += 1;
          await supabaseAdmin.from("outbound_automation_logs").upsert(
            {
              property_id: pid,
              channel: "whatsapp_api",
              stage,
              entity_key: entityKey,
              customer_id: b.customer_id ?? null,
              booking_id: b.id,
              recipient: String(b.phone ?? cust?.phone ?? ""),
              status: "failed",
              provider: wabaSettings.provider,
              error_message: String(err?.message ?? "WABA send failed").slice(0, 300),
            },
            { onConflict: "property_id,channel,stage,entity_key" },
          );
        }
      }
    }
  }

  return Response.json({ ok: true, skipped: false, emailSent, wabaSent, failed });
}

export const Route = createFileRoute("/api/public/lifecycle-automation-dispatch")({
  server: {
    handlers: {
      POST: ({ request }) => handleLifecycleAutomationDispatchRequest(request),
    },
  },
});

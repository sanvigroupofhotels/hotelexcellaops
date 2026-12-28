/**
 * Notification Email Dispatcher
 *
 * Fired by the `notifications_dispatch_email_trg` trigger after every new
 * row in `public.notifications`. Sends an email to the operator inbox(es)
 * configured in `app_settings` (`notification_email_recipients` scoped by property).
 *
 * For Hotel Excella (`hotel-excella`), prefers the connected Gmail gateway
 * (`LOVABLE_API_KEY` + `GOOGLE_MAIL_API_KEY`) unless an explicit custom Resend
 * sender is configured via `notification_email_from`. Secondary properties
 * require their own explicit `notification_email_from` and use Resend.
 *
 * Email is ADDITIVE — failures here NEVER block in-app or push delivery.
 */
import { createFileRoute } from "@tanstack/react-router";
import { resolveNotificationRoute } from "@/lib/notification-routing";
import {
  FABHOTELS_MANUAL_CHECKIN_FROM,
  FABHOTELS_MANUAL_CHECKIN_FROM_EMAIL,
} from "@/lib/fabhotels-manual-checkin";
import {
  sendViaGmailGateway,
  type GmailSendResult,
} from "@/lib/fabhotels-manual-checkin-server";
import { DEFAULT_PROPERTY_ID, getPropertyDisplayName, scopedSettingKey } from "@/lib/property-domain";

const RESEND_GATEWAY_URL = "https://connector-gateway.lovable.dev/resend";
const DEFAULT_RESEND_FROM = "Hotel Excella <onboarding@resend.dev>";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const EMAIL_ALWAYS_ALLOWED_TYPES = new Set([
  "food_order_created",
  "food_order_ready",
  "food_order_cancelled",
  "complaint_created",
  "service_request_created",
  "safety_escalation",
  "test",
]);

const EXTERNAL_BOOKING_SOURCES = new Set([
  "booking engine",
  "whatsapp",
  "whatsapp booking",
  "website",
  "ota",
]);

/**
 * Only send operator emails for high-signal alerts:
 *  - Food orders (created / ready / cancelled)
 *  - Guest Portal complaints & urgent safety escalations
 *  - External bookings (Booking Engine, WhatsApp form, Website, OTA Email Sync)
 *  - Settings test alerts (`type === "test"`)
 *
 * Skips internal PMS bookings (reception/owner/admin), payment creations,
 * cancellations, reviews, and other noisy events (which still fire in-app & push).
 */
export function shouldSendNotificationEmail(notif: {
  type?: string | null;
  title?: string | null;
  metadata?: Record<string, any> | null;
}): boolean {
  const type = String(notif?.type ?? "").trim();
  if (EMAIL_ALWAYS_ALLOWED_TYPES.has(type)) return true;

  if (type === "booking_created") {
    const meta = notif?.metadata ?? {};
    if (meta.origin === "pms") return false;
    if (String(notif?.title ?? "").trim() === "New Booking Created") return false;
    if (meta.origin === "external") return true;
    if (meta.integration_id) return true;
    const source = String(meta.source ?? "").trim().toLowerCase();
    return EXTERNAL_BOOKING_SOURCES.has(source);
  }

  return false;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

function utf8ToBytes(input: string): Uint8Array {
  return new TextEncoder().encode(input);
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function encodeBase64UrlUtf8(input: string): string {
  return bytesToBase64(utf8ToBytes(input))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

export function encodeRfc2047Subject(subject: string): string {
  const clean = sanitizeHeaderValue(subject);
  if (/^[\x20-\x7E]*$/.test(clean)) return clean;
  return `=?UTF-8?B?${bytesToBase64(utf8ToBytes(clean))}?=`;
}

export function buildNotificationHtmlMimeMessage(opts: {
  from: string;
  to: string[];
  subject: string;
  html: string;
}): { rawMime: string; rawBase64Url: string } {
  const headers = [
    `From: ${sanitizeHeaderValue(opts.from)}`,
    `To: ${opts.to.map(sanitizeHeaderValue).join(", ")}`,
    `Subject: ${encodeRfc2047Subject(opts.subject)}`,
    "MIME-Version: 1.0",
    "Content-Type: text/html; charset=UTF-8",
    "Content-Transfer-Encoding: 8bit",
  ];
  const rawMime = `${headers.join("\r\n")}\r\n\r\n${opts.html}`;
  return { rawMime, rawBase64Url: encodeBase64UrlUtf8(rawMime) };
}

export function isCustomResendSender(fromValue: string): boolean {
  const trimmed = fromValue.trim();
  if (trimmed.length <= 4) return false;
  const lower = trimmed.toLowerCase();
  if (lower.includes("onboarding@resend.dev")) return false;
  if (lower.includes(FABHOTELS_MANUAL_CHECKIN_FROM_EMAIL.toLowerCase())) return false;
  return true;
}

export function renderNotificationEmailHtml(o: {
  title: string;
  body: string;
  url: string;
  reference: string | null;
  type: string;
  priority: string;
  propertyName?: string | null;
}): string {
  const brandName = o.propertyName?.trim() || "Hotel Excella";
  const bodyHtml = escapeHtml(o.body).replace(/\n/g, "<br />");
  return `<!doctype html><html><body style="margin:0;padding:0;background:#f5f5f5;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#111">
  <div style="max-width:560px;margin:24px auto;background:#fff;border-radius:12px;overflow:hidden;border:1px solid #e5e5e5">
    <div style="padding:16px 24px;background:linear-gradient(90deg,#C9972B,#E4C26A);color:#1a1a1a;font-weight:600;letter-spacing:.3px">${escapeHtml(brandName)} · Operations</div>
    <div style="padding:24px">
      <h1 style="font-size:18px;margin:0 0 8px 0">${escapeHtml(o.title)}</h1>
      <div style="font-size:12px;color:#666;margin-bottom:16px">${escapeHtml(o.type)} · ${escapeHtml(o.priority)}${o.reference ? ` · ${escapeHtml(o.reference)}` : ""}</div>
      <div style="font-size:14px;line-height:1.55">${bodyHtml}</div>
      <div style="margin-top:24px">
        <a href="${escapeHtml(o.url)}" style="display:inline-block;background:#1a1a1a;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;font-size:14px;font-weight:600">Open in PMS</a>
      </div>
    </div>
    <div style="padding:12px 24px;background:#fafafa;color:#999;font-size:11px">This is an operational notification from ${escapeHtml(brandName)} PMS. Manage recipients in Settings → General.</div>
  </div>
</body></html>`;
}

export interface NotificationEmailDispatchDeps {
  supabaseAdmin?: any;
  env?: Record<string, string | undefined>;
  fetchFn?: typeof fetch;
  gmailSendFn?: (
    rawBase64Url: string,
    gatewayKey: string,
    connectionKey: string,
  ) => Promise<GmailSendResult>;
}

export async function handleNotificationEmailDispatch(
  request: Request,
  deps?: NotificationEmailDispatchDeps,
): Promise<Response> {
  try {
    const env = deps?.env ?? process.env;
    const headerSecret = request.headers.get("x-dispatch-secret") ?? "";
    const expected = env.PUSH_DISPATCH_SECRET ?? "";
    if (!expected || !headerSecret) {
      return new Response(JSON.stringify({ ok: false, error: "unauthorized" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      });
    }
    const { createHash, timingSafeEqual } = await import("node:crypto");
    const digest = (v: string) => createHash("sha256").update(v, "utf8").digest();
    if (!timingSafeEqual(digest(headerSecret), digest(expected))) {
      return new Response(JSON.stringify({ ok: false, error: "unauthorized" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      });
    }

    const body = await request.json().catch(() => ({}));
    const rawNotificationId = body?.notification_id;
    if (!rawNotificationId || typeof rawNotificationId !== "string") {
      return Response.json({ ok: false, error: "missing notification_id" }, { status: 400 });
    }
    const notification_id = rawNotificationId.trim();
    if (!UUID_RE.test(notification_id)) {
      return Response.json({ ok: false, error: "invalid notification_id" }, { status: 400 });
    }

    const lovableKey = env.LOVABLE_API_KEY;
    const gmailKey = env.GOOGLE_MAIL_API_KEY;
    const resendKey = env.RESEND_API_KEY;

    const supabaseAdmin =
      deps?.supabaseAdmin ??
      (await import("@/integrations/supabase/client.server")).supabaseAdmin;

    const { data: n, error: nErr } = await supabaseAdmin
      .from("notifications" as any)
      .select(
        "id,type,title,body,entity_type,entity_id,entity_reference,audience_role,metadata,priority,created_at,property_id",
      )
      .eq("id", notification_id)
      .maybeSingle();
    if (nErr || !n) {
      return Response.json({ ok: false, error: nErr?.message ?? "not_found" });
    }
    const notif: any = n;
    if (notif.metadata?.super_admin_only === true || notif.audience_role === "super_admin") {
      return Response.json({ ok: true, skipped: "super_admin_only", sent: 0 });
    }

    const notifPropertyId = String(notif.property_id || notif.metadata?.property_id || "").trim();
    if (!notifPropertyId || notifPropertyId === "all") {
      return Response.json({ ok: true, skipped: "missing_property_id", sent: 0 });
    }

    if (!shouldSendNotificationEmail(notif)) {
      return Response.json({
        ok: true,
        skipped: "email_filtered_by_type",
        type: notif.type ?? null,
        sent: 0,
      });
    }

    const recipientsKey = scopedSettingKey("notification_email_recipients", notifPropertyId);
    const fromKey = scopedSettingKey("notification_email_from", notifPropertyId);
    const brandingKey = scopedSettingKey("branding", notifPropertyId);

    // Property-scoped recipients, sender & saved property identity (no fallback to Hotel Excella for secondary properties)
    const [{ data: recRow }, { data: fromRow }, { data: pdu }, { data: propRow, error: propErr }, { data: brandRow }] =
      await Promise.all([
        supabaseAdmin.from("app_settings" as any).select("value").eq("key", recipientsKey).maybeSingle(),
        supabaseAdmin.from("app_settings" as any).select("value").eq("key", fromKey).maybeSingle(),
        supabaseAdmin.from("app_settings" as any).select("value").eq("key", "push_dispatch_url").maybeSingle(),
        supabaseAdmin.from("properties" as any).select("name").eq("id", notifPropertyId).maybeSingle(),
        supabaseAdmin.from("app_settings" as any).select("value").eq("key", brandingKey).maybeSingle(),
      ]);

    if (propErr) {
      return Response.json(
        { ok: false, error: propErr.message || "property_lookup_failed" },
        { status: 500 },
      );
    }

    let recipients: string[] = [];
    const v = (recRow as any)?.value;
    if (Array.isArray(v)) recipients = v.filter((s) => typeof s === "string" && s.includes("@"));
    else if (typeof v === "string" && v.includes("@")) recipients = [v];
    if (recipients.length === 0) {
      return Response.json({
        ok: true,
        skipped: "no_property_recipients",
        property_id: notifPropertyId,
        sent: 0,
      });
    }

    const fv = (fromRow as any)?.value;
    const configuredFrom = typeof fv === "string" && fv.trim().length > 4 ? fv.trim() : "";
    const isDefaultProperty = notifPropertyId === DEFAULT_PROPERTY_ID;

    if (!isDefaultProperty) {
      const lowerFrom = configuredFrom.toLowerCase();
      if (
        !configuredFrom ||
        lowerFrom.includes(FABHOTELS_MANUAL_CHECKIN_FROM_EMAIL.toLowerCase()) ||
        lowerFrom.includes("onboarding@resend.dev")
      ) {
        return Response.json({
          ok: true,
          skipped: "no_property_sender",
          property_id: notifPropertyId,
          sent: 0,
        });
      }
    }

    const path = resolveNotificationRoute({
      entity_type: notif.entity_type,
      entity_id: notif.entity_id,
      metadata: notif.metadata,
    });
    const dispatchUrl = String((pdu as any)?.value ?? "");
    const origin =
      dispatchUrl.replace(/\/api\/public\/.*$/, "") || "https://hotelexcellaops.lovable.app";
    const fullUrl = `${origin}${path}`;

    const resolvedPropertyName =
      String((propRow as any)?.name ?? "").trim() ||
      String((brandRow as any)?.value?.name ?? "").trim();
    if (!resolvedPropertyName && !isDefaultProperty) {
      return Response.json({
        ok: true,
        skipped: "missing_property_branding",
        property_id: notifPropertyId,
        sent: 0,
      });
    }
    const propertyName = resolvedPropertyName || getPropertyDisplayName(notifPropertyId);
    const html = renderNotificationEmailHtml({
      title: notif.title,
      body: notif.body,
      url: fullUrl,
      reference: notif.entity_reference ?? null,
      type: notif.type,
      priority: notif.priority,
      propertyName,
    });
    const subject = `[${propertyName}] ${notif.title}${notif.entity_reference ? ` · ${notif.entity_reference}` : ""}`;

    // Routing:
    // 1. Secondary properties always use Resend with their explicit configuredFrom.
    // 2. Hotel Excella uses Resend if an explicit custom (non-Gmail, non-onboarding) sender is set and Resend is configured.
    // 3. Otherwise Hotel Excella prefers the connected Gmail gateway when GOOGLE_MAIL_API_KEY + LOVABLE_API_KEY are set.
    const useExplicitResendForExcella =
      isDefaultProperty && isCustomResendSender(configuredFrom) && Boolean(lovableKey && resendKey);

    if (isDefaultProperty && !useExplicitResendForExcella && lovableKey && gmailKey) {
      const gmailFrom =
        !configuredFrom || isCustomResendSender(configuredFrom)
          ? FABHOTELS_MANUAL_CHECKIN_FROM
          : configuredFrom;
      const { rawBase64Url } = buildNotificationHtmlMimeMessage({
        from: gmailFrom,
        to: recipients,
        subject,
        html,
      });
      const sendGmail = deps?.gmailSendFn ?? sendViaGmailGateway;
      const gmailRes = await sendGmail(rawBase64Url, lovableKey, gmailKey);
      return Response.json({
        ok: true,
        sent: recipients.length,
        provider: "gmail",
        recipients,
        id: gmailRes.id,
      });
    }

    if (!lovableKey || !resendKey) {
      return Response.json({ ok: false, error: "resend_not_configured", sent: 0 });
    }

    const resendFrom = isDefaultProperty ? configuredFrom || DEFAULT_RESEND_FROM : configuredFrom;
    const fetchImpl = deps?.fetchFn ?? fetch;
    const res = await fetchImpl(`${RESEND_GATEWAY_URL}/emails`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${lovableKey}`,
        "X-Connection-Api-Key": resendKey,
      },
      body: JSON.stringify({
        from: resendFrom,
        to: recipients,
        subject,
        html,
      }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      return Response.json({
        ok: false,
        error: `resend_${res.status}`,
        detail: json,
        recipients,
      });
    }
    return Response.json({
      ok: true,
      sent: recipients.length,
      provider: "resend",
      recipients,
      id: (json as any)?.id ?? null,
    });
  } catch (e: any) {
    console.error("[notification-email-dispatch] error", e instanceof Error ? e.message : String(e));
    return Response.json({ ok: false, error: e?.message ?? "internal" });
  }
}

export const Route = createFileRoute("/api/public/notification-email-dispatch")({
  server: {
    handlers: {
      POST: async ({ request }) => handleNotificationEmailDispatch(request),
    },
  },
});

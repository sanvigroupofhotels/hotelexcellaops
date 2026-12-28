import { createFileRoute } from "@tanstack/react-router";
import { WEBSITE_BRIDGE_CORS_HEADERS } from "@/lib/food-ordering-server";
import { publicLeadInputSchema, upsertPublicLeadServer } from "@/lib/leads.functions";
import { getPropertyDomainConfig, resolvePropertyFromHost } from "@/lib/property-domain";
import {
  consumeSharedPublicRateLimit,
  extractClientIp,
  PublicRateLimitError,
} from "@/lib/public-rate-limit.server";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...WEBSITE_BRIDGE_CORS_HEADERS },
  });
}

export const Route = createFileRoute("/api/public/website-enquiry")({
  server: {
    handlers: {
      OPTIONS: async () => new Response(null, { status: 204, headers: WEBSITE_BRIDGE_CORS_HEADERS }),
      POST: async ({ request }) => {
        try {
          const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
          await consumeSharedPublicRateLimit(supabaseAdmin, {
            namespace: "website-enquiry",
            clientKey: extractClientIp(request),
            maxAttempts: 20,
            windowMinutes: 15,
          });
        } catch (err: any) {
          if (err instanceof PublicRateLimitError || err?.status === 429) {
            return json({ ok: false, error: err?.message || "Too many requests" }, 429);
          }
          return json({ ok: false, error: "Rate limit check failed" }, 500);
        }

        let rawBody: any;
        try {
          rawBody = await request.json();
        } catch {
          return json({ ok: false, error: "Invalid JSON body" }, 400);
        }

        try {
          const explicitProp = String(rawBody?.property_id ?? rawBody?.property ?? "").trim();
          const host = request.headers.get("origin") || request.headers.get("host") || "";
          const resolvedProp =
            explicitProp && explicitProp !== "all"
              ? explicitProp
              : resolvePropertyFromHost(host);
          if (!resolvedProp) {
            return json({ ok: false, error: "Unable to resolve target property for website enquiry" }, 400);
          }
          const domainCfg = getPropertyDomainConfig(resolvedProp);
          const sourceLabel = domainCfg.websiteUrl.replace(/^https?:\/\//, "") || domainCfg.bookingDomain || domainCfg.name;

          const parsed = publicLeadInputSchema.parse({
            ...rawBody,
            property_id: resolvedProp,
            source_channel: "Website",
            notes: rawBody?.notes
              ? String(rawBody.notes).startsWith("[Website")
                ? String(rawBody.notes)
                : `[Website Enquiry · ${sourceLabel}] ${String(rawBody.notes)}`
              : `[Website Enquiry · ${sourceLabel}] Submitted via Enquire form`,
          });
          const res = await upsertPublicLeadServer(parsed);
          return json({ ok: true, ...res }, 200);
        } catch (err: any) {
          return json({ ok: false, error: err?.message || "Invalid enquiry payload" }, 400);
        }
      },
    },
  },
});

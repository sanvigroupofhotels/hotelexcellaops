import { createFileRoute } from "@tanstack/react-router";
import {
  createCanonicalFoodOrderServer,
  isWebsiteBridgeAuthorized,
  WEBSITE_BRIDGE_CORS_HEADERS,
} from "@/lib/food-ordering-server";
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

export const Route = createFileRoute("/api/public/food-orders")({
  server: {
    handlers: {
      OPTIONS: async () => new Response(null, { status: 204, headers: WEBSITE_BRIDGE_CORS_HEADERS }),
      POST: async ({ request }) => {
        if (!isWebsiteBridgeAuthorized(request)) {
          return json({ ok: false, error: "Unauthorized" }, 401);
        }
        try {
          const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
          await consumeSharedPublicRateLimit(supabaseAdmin, {
            namespace: "food-orders",
            clientKey: extractClientIp(request),
            maxAttempts: 30,
            windowMinutes: 15,
          });
        } catch (err: any) {
          if (err instanceof PublicRateLimitError || err?.status === 429) {
            return json({ ok: false, error: err?.message || "Too many requests" }, 429);
          }
          return json({ ok: false, error: "Rate limit check failed" }, 500);
        }
        let body: any;
        try {
          body = await request.json();
        } catch {
          return json({ ok: false, error: "Invalid JSON body" }, 400);
        }
        try {
          const result = await createCanonicalFoodOrderServer(
            {
              ...body,
              source: body?.source || "website",
            },
            { enforceOrderingHours: true },
          );
          return json(
            {
              ok: true,
              order: result.order,
              kots: result.kots,
              guestWhatsappUrl: result.guestWhatsappUrl,
              deduplicated: result.deduplicated,
            },
            200,
          );
        } catch (err: any) {
          return json({ ok: false, error: err?.message || "Order could not be placed" }, 400);
        }
      },
    },
  },
});

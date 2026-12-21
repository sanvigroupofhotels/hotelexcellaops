import { createFileRoute } from "@tanstack/react-router";
import { WEBSITE_BRIDGE_CORS_HEADERS } from "@/lib/food-ordering-server";
import { handleVoiceInboundWebhook } from "@/lib/voice-inbound-server";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...WEBSITE_BRIDGE_CORS_HEADERS },
  });
}

/**
 * Interim webhook access-control check using a shared `VOICE_WEBHOOK_SECRET`.
 * NOTE: This is NOT production provider authentication. Before connecting a live
 * telephony provider (e.g. Exotel / OpenAI SIP / Verloop), implement the provider's
 * documented HMAC request-signature verification, timestamp validation, and replay protection.
 */
export function verifyVoiceWebhookRequest(
  request: Request,
  _payload: any,
  configuredSecret = process.env.VOICE_WEBHOOK_SECRET,
): boolean {
  const secret = (configuredSecret ?? "").trim();
  if (!secret) {
    return false;
  }
  const headerSecret = request.headers.get("x-voice-webhook-secret")?.trim() ?? "";
  const authHeader = request.headers.get("authorization")?.trim() ?? "";
  const bearer = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
  return headerSecret === secret || bearer === secret;
}

export const Route = createFileRoute("/api/public/voice-inbound")({
  server: {
    handlers: {
      OPTIONS: async () => new Response(null, { status: 204, headers: WEBSITE_BRIDGE_CORS_HEADERS }),
      POST: async ({ request }) => {
        let payload: any;
        try {
          payload = await request.json();
        } catch {
          return json({ ok: false, error: "Invalid JSON body" }, 400);
        }
        if (!verifyVoiceWebhookRequest(request, payload)) {
          return json({ ok: false, error: "unauthorized_webhook" }, 401);
        }
        try {
          const res = await handleVoiceInboundWebhook(payload ?? {});
          return json(res.body, res.status);
        } catch (err: any) {
          return json({ ok: false, action: "hangup", error: err?.message || "Webhook error" }, 500);
        }
      },
    },
  },
});

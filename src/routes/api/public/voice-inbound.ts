import { createFileRoute } from "@tanstack/react-router";
import { WEBSITE_BRIDGE_CORS_HEADERS } from "@/lib/food-ordering-server";
import { handleVoiceInboundWebhook } from "@/lib/voice-inbound-server";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...WEBSITE_BRIDGE_CORS_HEADERS },
  });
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

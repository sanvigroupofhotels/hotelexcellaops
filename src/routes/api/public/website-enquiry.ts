import { createFileRoute } from "@tanstack/react-router";
import { WEBSITE_BRIDGE_CORS_HEADERS } from "@/lib/food-ordering-server";
import { publicLeadInputSchema, upsertPublicLeadServer } from "@/lib/leads.functions";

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
        let rawBody: any;
        try {
          rawBody = await request.json();
        } catch {
          return json({ ok: false, error: "Invalid JSON body" }, 400);
        }

        try {
          const parsed = publicLeadInputSchema.parse({
            ...rawBody,
            source_channel: "Website",
            notes: rawBody?.notes
              ? String(rawBody.notes).startsWith("[Website")
                ? String(rawBody.notes)
                : `[Website Enquiry · hotelexcella.in] ${String(rawBody.notes)}`
              : "[Website Enquiry · hotelexcella.in] Submitted via Enquire form",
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

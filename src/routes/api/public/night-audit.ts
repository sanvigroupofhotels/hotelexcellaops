// Public read-only endpoint to inspect the current Night Audit state.
//
//   POST /api/public/night-audit
//   header: Authorization: Bearer <LOVABLE_CRON_SECRET>
//   (transitional fallback: apikey: <SUPABASE_PUBLISHABLE_KEY> until pg_cron cutover)
//
// IMPORTANT: As of the Reception Command Center redesign, Business Date is
// ONLY advanced through the Night Audit session close flow (see
// `closeSession` in `night-audit-sessions-api.ts`). This endpoint NEVER
// advances the business date — it only reports the current state so an
// external scheduler can alert if a session has been left open.
import { createFileRoute } from "@tanstack/react-router";
import { isNightAuditAuthorized } from "@/lib/night-audit-auth";

function ymd(d: Date) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export const Route = createFileRoute("/api/public/night-audit")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (!(await isNightAuditAuthorized(request))) {
          return new Response("Unauthorized", { status: 401 });
        }
        const [{ supabaseAdmin }, { getBusinessDate }, { PROPERTY_DOMAINS }] = await Promise.all([
          import("@/integrations/supabase/client.server"),
          import("@/lib/night-audit-api"),
          import("@/lib/property-domain"),
        ]);

        const url = new URL(request.url);
        const requestedProp = url.searchParams.get("property_id")?.trim() || null;

        let propertyIds: string[] = [];
        if (requestedProp && requestedProp !== "all") {
          propertyIds = [requestedProp];
        } else {
          const { data: propRows } = await supabaseAdmin
            .from("properties" as any)
            .select("id")
            .order("id");
          propertyIds = ((propRows ?? []) as any[])
            .map((r) => String(r.id ?? "").trim())
            .filter((id) => id && id !== "all");
          if (propertyIds.length === 0) {
            propertyIds = Object.keys(PROPERTY_DOMAINS);
          }
        }

        const today = ymd(new Date());
        const properties = await Promise.all(
          propertyIds.map(async (propertyId) => {
            const businessDate = (await getBusinessDate(supabaseAdmin as any, propertyId)) || today;
            const [{ data: ci }, { data: co }, { data: openSess }] = await Promise.all([
              supabaseAdmin
                .from("bookings" as any)
                .select("id")
                .eq("property_id", propertyId)
                .is("deleted_at", null)
                .lte("check_in", businessDate)
                .not("status", "in", "(Checked-In,Checked-Out,Cancelled,Stay Completed,No-Show)"),
              supabaseAdmin
                .from("bookings" as any)
                .select("id")
                .eq("property_id", propertyId)
                .is("deleted_at", null)
                .lte("check_out", businessDate)
                .eq("status", "Checked-In" as any),
              supabaseAdmin
                .from("night_audit_sessions" as any)
                .select("id,opened_at")
                .eq("property_id", propertyId)
                .eq("business_date", businessDate)
                .eq("status", "open")
                .maybeSingle(),
            ]);
            return {
              property_id: propertyId,
              business_date: businessDate,
              pending_check_ins: (ci ?? []).length,
              pending_check_outs: (co ?? []).length,
              open_session: openSess ?? null,
            };
          }),
        );

        return new Response(JSON.stringify({
          ok: true,
          mode: "read_only",
          properties,
          note: "Business Date advance is owned exclusively by the Night Audit session close flow.",
        }), { status: 200, headers: { "content-type": "application/json" } });
      },
    },
  },
});

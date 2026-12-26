// Public endpoint to purge expired guest documents.
// Retention period is configurable via Settings → Documents Retention
// (app_settings key="documents_retention", { retention_days }). 0 = never delete.
//
// Schedule via pg_cron to hit:
//   POST /api/public/cleanup-guest-documents
//   header: x-cleanup-secret: <CLEANUP_SECRET or RAZORPAY_WEBHOOK_SECRET>
// Public endpoint to purge expired guest documents.
// Auth: anon/publishable key via `apikey` header (canonical pg_cron pattern).
import { createFileRoute } from "@tanstack/react-router";
import { authenticateCronRequest } from "@/integrations/supabase/cron-auth";

export const Route = createFileRoute("/api/public/cleanup-guest-documents")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const authFailure = await authenticateCronRequest(request);
        if (authFailure) return authFailure;
        const [{ supabaseAdmin }, { PROPERTY_DOMAINS, scopedSettingKey }] = await Promise.all([
          import("@/integrations/supabase/client.server"),
          import("@/lib/property-domain"),
        ]);

        const { data: propRows } = await supabaseAdmin.from("properties" as any).select("id").order("id");
        let propertyIds = ((propRows ?? []) as any[]).map((r) => String(r.id ?? "").trim()).filter((id) => id && id !== "all");
        if (propertyIds.length === 0) propertyIds = Object.keys(PROPERTY_DOMAINS);

        const nowIso = new Date().toISOString();
        const perProperty: Array<{ property_id: string; retention_days: number; skipped?: boolean; purged_rows: number; purged_files: number }> = [];

        for (const propertyId of propertyIds) {
          const { data: settingRow } = await supabaseAdmin
            .from("app_settings" as any)
            .select("value")
            .eq("key", scopedSettingKey("documents_retention", propertyId))
            .maybeSingle();
          const retentionDays = Number((settingRow as any)?.value?.retention_days ?? 60);

          if (retentionDays === 0) {
            perProperty.push({ property_id: propertyId, retention_days: 0, skipped: true, purged_rows: 0, purged_files: 0 });
            continue;
          }

          const cutoffIso = new Date(Date.now() - retentionDays * 86_400_000).toISOString();
          const { data: rows, error: listErr } = await supabaseAdmin
            .from("guest_documents" as any)
            .select("id, front_path, back_path, selfie_path, uploaded_at, expires_at, bookings!inner(property_id)")
            .eq("bookings.property_id", propertyId)
            .or(`uploaded_at.lt.${cutoffIso},expires_at.lt.${nowIso}`);
          if (listErr) {
            return new Response(JSON.stringify({ error: listErr.message, property_id: propertyId }), { status: 500 });
          }

          const paths: string[] = [];
          const ids: string[] = [];
          for (const r of (rows ?? []) as any[]) {
            ids.push(r.id);
            if (r.front_path) paths.push(r.front_path);
            if (r.back_path) paths.push(r.back_path);
            if (r.selfie_path) paths.push(r.selfie_path);
          }

          if (paths.length > 0) {
            await supabaseAdmin.storage.from("guest-documents").remove(paths);
          }
          if (ids.length > 0) {
            await supabaseAdmin.from("guest_documents" as any).delete().in("id", ids);
          }
          perProperty.push({ property_id: propertyId, retention_days: retentionDays, purged_rows: ids.length, purged_files: paths.length });
        }

        return new Response(JSON.stringify({
          purged_rows: perProperty.reduce((s, p) => s + p.purged_rows, 0),
          purged_files: perProperty.reduce((s, p) => s + p.purged_files, 0),
          properties: perProperty,
        }), { status: 200, headers: { "content-type": "application/json" } });
      },
    },
  },
});

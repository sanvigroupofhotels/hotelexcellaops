// Public endpoint to permanently purge soft-deleted bookings older than 45 days.
// Auth: anon/publishable key via `apikey` header (canonical pg_cron pattern).
import { createFileRoute } from "@tanstack/react-router";
import { SOFT_DELETE_RETENTION_DAYS } from "@/lib/bookings-api";
import { authenticateCronRequest } from "@/integrations/supabase/cron-auth";

export async function purgeExpiredDeletedBookings(
  supabaseAdmin: any,
  nowMs: number = Date.now(),
  retentionDays?: number,
  propertyId?: string,
) {
  const { DEFAULT_PROPERTY_ID, PROPERTY_DOMAINS, scopedSettingKey } = await import("@/lib/property-domain");
  let propertyIds: string[] = [];
  if (propertyId && propertyId !== "all") {
    propertyIds = [propertyId];
  } else {
    try {
      const { data: propRows } = await supabaseAdmin.from("properties").select("id").order("id");
      propertyIds = ((propRows ?? []) as any[]).map((r) => String(r.id ?? "").trim()).filter((id) => id && id !== "all");
    } catch {
      /* fallback */
    }
    if (propertyIds.length === 0) {
      propertyIds = retentionDays != null ? [DEFAULT_PROPERTY_ID] : Object.keys(PROPERTY_DOMAINS);
    }
  }

  const allPurgedIds: string[] = [];
  let totalSkippedRestored = 0;
  let lastRetention = SOFT_DELETE_RETENTION_DAYS;
  let lastCutoff = "";

  for (const pid of propertyIds) {
    let effectiveRetention = retentionDays;
    if (effectiveRetention == null) {
      const { data: settingRow } = await supabaseAdmin
        .from("app_settings")
        .select("value")
        .eq("key", scopedSettingKey("recycle_bin_retention", pid))
        .maybeSingle();
      const configured = Number((settingRow as any)?.value?.retention_days);
      effectiveRetention = Number.isFinite(configured) && configured >= 1
        ? Math.min(365, Math.round(configured))
        : SOFT_DELETE_RETENTION_DAYS;
    } else {
      effectiveRetention = Math.max(1, Math.min(365, Math.round(effectiveRetention)));
    }

    const cutoffIso = new Date(nowMs - effectiveRetention * 86_400_000).toISOString();
    lastRetention = effectiveRetention;
    lastCutoff = cutoffIso;

    let listQ = supabaseAdmin
      .from("bookings")
      .select("id, booking_reference")
      .not("deleted_at", "is", null)
      .lt("deleted_at", cutoffIso);
    if (propertyIds.length > 1 || propertyId) {
      listQ = listQ.eq("property_id", pid);
    }
    const { data: expiredBookings, error: listErr } = await listQ;
    if (listErr) throw listErr;

    const ids = (expiredBookings ?? []).map((b: any) => b.id);
    if (ids.length > 0) {
      let delQ = supabaseAdmin
        .from("bookings")
        .delete()
        .in("id", ids)
        .not("deleted_at", "is", null)
        .lt("deleted_at", cutoffIso);
      if (propertyIds.length > 1 || propertyId) {
        delQ = delQ.eq("property_id", pid);
      }
      const { data: deletedRows, error: delErr } = await delQ.select("id");
      if (delErr) throw delErr;
      const purgedIds = (deletedRows ?? []).map((r: any) => String(r.id));
      allPurgedIds.push(...purgedIds);
      totalSkippedRestored += Math.max(0, ids.length - purgedIds.length);
    }
  }

  return {
    retention_days: lastRetention,
    cutoff_iso: lastCutoff,
    purged_bookings: allPurgedIds.length,
    skipped_restored: totalSkippedRestored,
    purged_ids: allPurgedIds,
  };
}

export const Route = createFileRoute("/api/public/cleanup-deleted-bookings")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const authFailure = await authenticateCronRequest(request);
        if (authFailure) return authFailure;
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

        try {
          const result = await purgeExpiredDeletedBookings(supabaseAdmin);
          return new Response(JSON.stringify(result), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        } catch (err: any) {
          return new Response(JSON.stringify({ error: err?.message ?? String(err) }), {
            status: 500,
            headers: { "content-type": "application/json" },
          });
        }
      },
    },
  },
});

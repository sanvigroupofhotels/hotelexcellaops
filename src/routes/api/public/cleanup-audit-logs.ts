// Public endpoint to purge aged audit log records older than the configured retention period (default: 1095 days / 3 years).
// Auth: anon/publishable key via `apikey` header (canonical pg_cron pattern) or authenticated cron secret.
import { createFileRoute } from "@tanstack/react-router";
import { DEFAULT_AUDIT_LOG_RETENTION } from "@/lib/app-settings-api";
import { authenticateCronRequest } from "@/integrations/supabase/cron-auth";

export const DEFAULT_AUDIT_LOG_RETENTION_DAYS = DEFAULT_AUDIT_LOG_RETENTION.retention_days;

export async function purgeExpiredAuditLogs(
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

  let totalAl = 0;
  let totalBa = 0;
  let lastRetention = DEFAULT_AUDIT_LOG_RETENTION_DAYS;
  let lastCutoff = "";

  for (const pid of propertyIds) {
    let effectiveRetention = retentionDays;
    if (effectiveRetention == null) {
      const { data: settingRow } = await supabaseAdmin
        .from("app_settings")
        .select("value")
        .eq("key", scopedSettingKey("audit_log_retention", pid))
        .maybeSingle();
      const configured = Number((settingRow as any)?.value?.retention_days);
      effectiveRetention = Number.isFinite(configured) && configured >= 30
        ? Math.min(3650, Math.round(configured))
        : DEFAULT_AUDIT_LOG_RETENTION_DAYS;
    } else {
      effectiveRetention = Math.max(30, Math.min(3650, Math.round(effectiveRetention)));
    }

    const cutoffIso = new Date(nowMs - effectiveRetention * 86_400_000).toISOString();
    lastRetention = effectiveRetention;
    lastCutoff = cutoffIso;

    let alDel = supabaseAdmin.from("activity_log").delete().lt("created_at", cutoffIso);
    if (propertyIds.length > 1 || propertyId) {
      alDel = alDel.eq("property_key", pid);
    }
    const { data: expiredActivityLogs, error: alErr } = await alDel.select("id");
    if (alErr) throw alErr;
    totalAl += (expiredActivityLogs ?? []).length;

    if (propertyIds.length > 1 || propertyId) {
      const { data: propBookings } = await supabaseAdmin
        .from("bookings")
        .select("id")
        .eq("property_id", pid);
      const bIds = (propBookings ?? []).map((b: any) => b.id);
      if (bIds.length > 0) {
        const { data: expiredBookingActivities, error: baErr } = await supabaseAdmin
          .from("booking_activities")
          .delete()
          .in("booking_id", bIds)
          .lt("created_at", cutoffIso)
          .select("id");
        if (baErr) throw baErr;
        totalBa += (expiredBookingActivities ?? []).length;
      }
    } else {
      const { data: expiredBookingActivities, error: baErr } = await supabaseAdmin
        .from("booking_activities")
        .delete()
        .lt("created_at", cutoffIso)
        .select("id");
      if (baErr) throw baErr;
      totalBa += (expiredBookingActivities ?? []).length;
    }
  }

  return {
    success: true,
    retention_days: lastRetention,
    cutoff_date: lastCutoff,
    activity_logs_purged: totalAl,
    booking_activities_purged: totalBa,
  };
}

export const Route = createFileRoute("/api/public/cleanup-audit-logs")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const authFailure = await authenticateCronRequest(request);
        if (authFailure) return authFailure;
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

        try {
          const result = await purgeExpiredAuditLogs(supabaseAdmin);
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

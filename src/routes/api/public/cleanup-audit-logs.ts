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
) {
  let effectiveRetention = retentionDays;
  if (effectiveRetention == null) {
    const { data: settingRow } = await supabaseAdmin
      .from("app_settings")
      .select("value")
      .eq("key", "audit_log_retention")
      .maybeSingle();
    const configured = Number((settingRow as any)?.value?.retention_days);
    effectiveRetention = Number.isFinite(configured) && configured >= 30
      ? Math.min(3650, Math.round(configured))
      : DEFAULT_AUDIT_LOG_RETENTION_DAYS;
  } else {
    effectiveRetention = Math.max(30, Math.min(3650, Math.round(effectiveRetention)));
  }

  const cutoffIso = new Date(nowMs - effectiveRetention * 86_400_000).toISOString();

  const { data: expiredActivityLogs, error: alErr } = await supabaseAdmin
    .from("activity_log")
    .delete()
    .lt("created_at", cutoffIso)
    .select("id");
  if (alErr) throw alErr;

  const { data: expiredBookingActivities, error: baErr } = await supabaseAdmin
    .from("booking_activities")
    .delete()
    .lt("created_at", cutoffIso)
    .select("id");
  if (baErr) throw baErr;

  return {
    success: true,
    retention_days: effectiveRetention,
    cutoff_date: cutoffIso,
    activity_logs_purged: (expiredActivityLogs ?? []).length,
    booking_activities_purged: (expiredBookingActivities ?? []).length,
  };
}

export const Route = createFileRoute("/api/public/cleanup-audit-logs")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const apikey = request.headers.get("apikey");
        const expected = process.env.SUPABASE_PUBLISHABLE_KEY;
        if (!expected || apikey !== expected) {
          const authFailure = await authenticateCronRequest(request);
          if (authFailure) return authFailure;
        }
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

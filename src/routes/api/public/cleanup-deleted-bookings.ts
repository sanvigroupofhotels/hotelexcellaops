// Public endpoint to permanently purge soft-deleted bookings older than 45 days.
// Auth: anon/publishable key via `apikey` header (canonical pg_cron pattern).
import { createFileRoute } from "@tanstack/react-router";
import { SOFT_DELETE_RETENTION_DAYS } from "@/lib/bookings-api";
import { authenticateCronRequest } from "@/integrations/supabase/cron-auth";

export async function purgeExpiredDeletedBookings(
  supabaseAdmin: any,
  nowMs: number = Date.now(),
  retentionDays?: number,
) {
  let effectiveRetention = retentionDays;
  if (effectiveRetention == null) {
    const { data: settingRow } = await supabaseAdmin
      .from("app_settings")
      .select("value")
      .eq("key", "recycle_bin_retention")
      .maybeSingle();
    const configured = Number((settingRow as any)?.value?.retention_days);
    effectiveRetention = Number.isFinite(configured) && configured >= 1
      ? Math.min(365, Math.round(configured))
      : SOFT_DELETE_RETENTION_DAYS;
  } else {
    effectiveRetention = Math.max(1, Math.min(365, Math.round(effectiveRetention)));
  }

  const cutoffIso = new Date(nowMs - effectiveRetention * 86_400_000).toISOString();

  const { data: expiredBookings, error: listErr } = await supabaseAdmin
    .from("bookings")
    .select("id, booking_reference")
    .not("deleted_at", "is", null)
    .lt("deleted_at", cutoffIso);

  if (listErr) throw listErr;

  const ids = (expiredBookings ?? []).map((b: any) => b.id);
  if (ids.length > 0) {
    const { error: delErr } = await supabaseAdmin
      .from("bookings")
      .delete()
      .in("id", ids);
    if (delErr) throw delErr;
  }

  return {
    retention_days: effectiveRetention,
    cutoff_iso: cutoffIso,
    purged_bookings: ids.length,
    purged_ids: ids,
  };
}

export const Route = createFileRoute("/api/public/cleanup-deleted-bookings")({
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

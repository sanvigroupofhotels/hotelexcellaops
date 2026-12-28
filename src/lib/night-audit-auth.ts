import { authenticateCronRequest } from "@/integrations/supabase/cron-auth";

/**
 * Authorize `/api/public/night-audit` and `/api/public/night-audit-run`.
 *
 * Accepts `Authorization: Bearer <LOVABLE_CRON_SECRET>` via `authenticateCronRequest`
 * so the external `heos-night-audit-6am-ist` pg_cron job can be migrated and verified
 * before retiring the transitional `apikey === SUPABASE_PUBLISHABLE_KEY` path.
 */
export async function isNightAuditAuthorized(request: Request): Promise<boolean> {
  if (request.headers.get("authorization") && process.env.LOVABLE_CRON_SECRET) {
    const authErr = await authenticateCronRequest(request);
    if (authErr === null) return true;
  }

  const apikey = request.headers.get("apikey");
  const expected = process.env.SUPABASE_PUBLISHABLE_KEY;
  return Boolean(expected && apikey === expected);
}

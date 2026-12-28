import { authenticateCronRequest } from "@/integrations/supabase/cron-auth";

/**
 * Authorize `/api/public/night-audit` and `/api/public/night-audit-run`.
 *
 * Requires `Authorization: Bearer <LOVABLE_CRON_SECRET>` via `authenticateCronRequest`.
 * Legacy `apikey` publishable-key fallback retired after `heos-night-audit-6am-ist` cutover.
 */
export async function isNightAuditAuthorized(request: Request): Promise<boolean> {
  const authErr = await authenticateCronRequest(request);
  return authErr === null;
}

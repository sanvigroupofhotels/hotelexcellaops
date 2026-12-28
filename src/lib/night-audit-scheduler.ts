/**
 * Automatic Night Audit scheduler.
 *
 * ONE implementation, TWO callers:
 *   • pg_cron → POST /api/public/night-audit-run (08:15 IST daily)
 *   • Reception → the same engine via the Night Audit screens
 *
 * It does NOT re-implement any audit logic. It drives the canonical shared
 * engine (`openOrResumeSession` + `closeSession` from
 * `night-audit-sessions-api.ts`), which owns validation, decision logging,
 * Business Date advancement and housekeeping fan-out.
 *
 * Guarantees:
 *   • Idempotent — a second invocation for the same Business Date is a no-op
 *     (`already_current` / `already_ran`).
 *   • Never advances past today's Asia/Kolkata calendar date.
 *   • Never advances while pending check-ins / check-outs exist — it reports
 *     `blocked` with counts so Reception can be alerted.
 *   • Catches up multiple lagging days (bounded) in one run.
 *   • Every outcome is logged to `night_audit_runs` + the activity log.
 */
import { db } from "@/lib/db";
import { getBusinessDate, getPendingForAudit } from "@/lib/night-audit-api";
import {
  closeSession,
  openOrResumeSession,
  NightAuditPendingError,
} from "@/lib/night-audit-sessions-api";
import { logActivity, newCorrelationId } from "@/lib/activity-log";
import { DEFAULT_PROPERTY_ID, PROPERTY_DOMAINS } from "@/lib/property-domain";

export type ScheduledAuditStatus =
  | "advanced"
  | "already_current"
  | "already_ran"
  | "blocked"
  | "failed";

export interface ScheduledAuditResult {
  ok: boolean;
  propertyId: string;
  status: ScheduledAuditStatus;
  businessDateBefore: string;
  businessDateAfter: string;
  calendarDate: string;
  daysAdvanced: number;
  pendingCheckIns?: number;
  pendingCheckOuts?: number;
  error?: string;
  durationMs: number;
  correlationId: string;
}

/** Today's date in Asia/Kolkata (matches the DB business-date guard). */
export function istToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/** Max business dates a single scheduled run may catch up. */
const MAX_CATCH_UP_DAYS = 7;

export async function runScheduledNightAudit(opts: {
  propertyId?: string | null;
  actorName?: string | null;
  /** Injected for tests. */
  now?: Date;
} = {}): Promise<ScheduledAuditResult> {
  const startedAt = Date.now();
  const correlationId = newCorrelationId();
  const actorName = opts.actorName ?? "Automatic Night Audit";
  const rawProp = opts.propertyId?.trim();
  if (rawProp === "all") {
    throw new Error("runScheduledNightAudit requires a concrete propertyId, not 'all'.");
  }
  const propertyId = rawProp || DEFAULT_PROPERTY_ID;
  const calendarDate = istToday(opts.now);
  const businessDateBefore = await getBusinessDate(db(), propertyId);

  const finish = (
    status: ScheduledAuditStatus,
    extra: Partial<ScheduledAuditResult> & { businessDateAfter: string },
  ): ScheduledAuditResult => ({
    ok: status === "advanced" || status === "already_current" || status === "already_ran",
    propertyId,
    status,
    businessDateBefore,
    calendarDate,
    daysAdvanced: 0,
    durationMs: Date.now() - startedAt,
    correlationId,
    ...extra,
  });

  // Nothing to do — Business Date already matches (or leads) the calendar day.
  if (businessDateBefore >= calendarDate) {
    return finish("already_current", { businessDateAfter: businessDateBefore });
  }

  // Idempotency guard per property: did a closed session already complete this Business Date?
  const { data: priorClosed } = await db()
    .from("night_audit_sessions" as any)
    .select("id")
    .eq("property_id", propertyId)
    .eq("business_date", businessDateBefore)
    .eq("status", "closed")
    .limit(1)
    .maybeSingle();
  if (priorClosed) {
    return finish("already_ran", { businessDateAfter: businessDateBefore });
  }

  let current = businessDateBefore;
  let daysAdvanced = 0;

  try {
    while (current < calendarDate && daysAdvanced < MAX_CATCH_UP_DAYS) {
      const pending = await getPendingForAudit(current, db(), propertyId);
      if (pending.pendingCheckIns.length > 0 || pending.pendingCheckOuts.length > 0) {
        await recordRun({
          propertyId,
          mode: "auto",
          actorName,
          previous: current,
          next: current,
          checkIns: pending.pendingCheckIns.length,
          checkOuts: pending.pendingCheckOuts.length,
          notes: `[${propertyId}] Blocked — ${pending.pendingCheckIns.length} pending check-in(s), ${pending.pendingCheckOuts.length} pending check-out(s)`,
        });
        void logActivity({
          page: "Night Audit",
          action: "night_audit_scheduler_blocked",
          entity_type: "night_audit_session",
          entity_reference: current,
          summary: `[${propertyId}] Automatic night audit blocked on ${current} — pending operational work`,
          metadata: {
            property_id: propertyId,
            pending_check_ins: pending.pendingCheckIns.length,
            pending_check_outs: pending.pendingCheckOuts.length,
            days_advanced: daysAdvanced,
          },
          source: "system",
          correlation_id: correlationId,
        });
        return finish("blocked", {
          businessDateAfter: current,
          daysAdvanced,
          pendingCheckIns: pending.pendingCheckIns.length,
          pendingCheckOuts: pending.pendingCheckOuts.length,
        });
      }

      const session = await openOrResumeSession(actorName, propertyId);
      const { newBusinessDate } = await closeSession({
        sessionId: session.id,
        actorName,
        propertyId,
        totals: { source: "scheduler", correlation_id: correlationId, property_id: propertyId },
      });

      await recordRun({
        propertyId,
        mode: "auto",
        actorName,
        previous: current,
        next: newBusinessDate,
        checkIns: 0,
        checkOuts: 0,
        notes: `[${propertyId}] Automatic night audit · session ${session.id}`,
      });

      current = newBusinessDate;
      daysAdvanced += 1;
    }

    void logActivity({
      page: "Night Audit",
      action: "night_audit_scheduler_completed",
      entity_type: "night_audit_session",
      entity_reference: current,
      summary: `[${propertyId}] Automatic night audit advanced Business Date ${businessDateBefore} → ${current}`,
      before: { business_date: businessDateBefore, property_id: propertyId },
      after: { business_date: current, property_id: propertyId },
      metadata: { property_id: propertyId, days_advanced: daysAdvanced, calendar_date: calendarDate },
      source: "system",
      correlation_id: correlationId,
    });

    return finish("advanced", { businessDateAfter: current, daysAdvanced });
  } catch (e: any) {
    const isPending = e instanceof NightAuditPendingError;
    void logActivity({
      page: "Night Audit",
      action: "night_audit_scheduler_failed",
      entity_type: "night_audit_session",
      entity_reference: current,
      summary: `[${propertyId}] Automatic night audit failed on ${current}: ${e?.message ?? "unknown error"}`,
      metadata: { property_id: propertyId, days_advanced: daysAdvanced, pending: isPending },
      source: "system",
      correlation_id: correlationId,
    });
    return finish(isPending ? "blocked" : "failed", {
      businessDateAfter: current,
      daysAdvanced,
      pendingCheckIns: isPending ? e.pendingCheckIns.length : undefined,
      pendingCheckOuts: isPending ? e.pendingCheckOuts.length : undefined,
      error: e?.message ?? "unknown error",
    });
  }
}

/** Run the scheduled Night Audit independently for every concrete property. */
export async function runScheduledNightAuditForAllProperties(opts: {
  actorName?: string | null;
  now?: Date;
} = {}): Promise<{ ok: boolean; results: ScheduledAuditResult[] }> {
  let propertyIds: string[] = [];
  try {
    const { data, error } = await db().from("properties" as any).select("id").order("id");
    if (!error && Array.isArray(data) && data.length > 0) {
      propertyIds = (data as any[])
        .map((r) => String(r.id ?? "").trim())
        .filter((id) => id && id !== "all");
    }
  } catch {
    /* fallback to configured property domains */
  }
  if (propertyIds.length === 0) {
    propertyIds = Object.keys(PROPERTY_DOMAINS);
  }
  const results: ScheduledAuditResult[] = [];
  for (const propertyId of propertyIds) {
    results.push(await runScheduledNightAudit({ ...opts, propertyId }));
  }
  return {
    ok: results.every((r) => r.ok),
    results,
  };
}

async function recordRun(input: {
  propertyId: string;
  mode: "auto" | "manual";
  actorName: string;
  previous: string;
  next: string;
  checkIns: number;
  checkOuts: number;
  notes: string;
}): Promise<void> {
  try {
    await db()
      .from("night_audit_runs" as any)
      .insert({
        property_id: input.propertyId,
        mode: input.mode,
        actor_name: input.actorName,
        previous_business_date: input.previous,
        new_business_date: input.next,
        pending_check_ins_resolved: input.checkIns,
        pending_check_outs_resolved: input.checkOuts,
        notes: input.notes,
      } as any);
  } catch {
    /* telemetry must never break the audit */
  }
}

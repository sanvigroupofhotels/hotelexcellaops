import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_AUDIT_LOG_RETENTION } from "@/lib/app-settings-api";
import { DEFAULT_AUDIT_LOG_RETENTION_DAYS, purgeExpiredAuditLogs } from "@/routes/api/public/cleanup-audit-logs";

function makeAuditCleanupMockSupabase(configuredDays?: number) {
  const deletedTables: Array<{ table: string; cutoff: string }> = [];
  const makeSelectChain = (rows: Array<{ id: string }>) => ({
    select: () => Promise.resolve({ data: rows, error: null }),
  });

  return {
    deletedTables,
    from(table: string) {
      if (table === "app_settings") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: () =>
                Promise.resolve({
                  data: configuredDays != null ? { value: { retention_days: configuredDays } } : null,
                  error: null,
                }),
            }),
          }),
        };
      }
      return {
        delete: () => ({
          lt: (_col: string, cutoff: string) => {
            deletedTables.push({ table, cutoff });
            if (table === "activity_log") return makeSelectChain([{ id: "al-1" }, { id: "al-2" }]);
            return makeSelectChain([{ id: "ba-1" }]);
          },
        }),
      };
    },
  };
}

describe("Universal Booking Audit Logging, Trigger Migration & 3-Year Retention", () => {
  it("defaults audit log retention to 1095 days (3 years)", () => {
    expect(DEFAULT_AUDIT_LOG_RETENTION.retention_days).toBe(1095);
    expect(DEFAULT_AUDIT_LOG_RETENTION_DAYS).toBe(1095);
  });

  it("purges both activity_log and booking_activities before the configured cutoff", async () => {
    const sb = makeAuditCleanupMockSupabase(730);
    const nowMs = Date.UTC(2026, 11, 10, 0, 0, 0);
    const res = await purgeExpiredAuditLogs(sb, nowMs);

    expect(res.success).toBe(true);
    expect(res.retention_days).toBe(730);
    expect(res.activity_logs_purged).toBe(2);
    expect(res.booking_activities_purged).toBe(1);
    expect(res.cutoff_date).toBe(new Date(nowMs - 730 * 86_400_000).toISOString());
    expect(sb.deletedTables.map((d) => d.table)).toEqual(["activity_log", "booking_activities"]);
  });

  it("clamps invalid or missing retention configuration cleanly within 30..3650 days", async () => {
    const sbDefault = makeAuditCleanupMockSupabase();
    const resDefault = await purgeExpiredAuditLogs(sbDefault, Date.UTC(2026, 11, 10));
    expect(resDefault.retention_days).toBe(1095);

    const sbLow = makeAuditCleanupMockSupabase(5);
    const resLow = await purgeExpiredAuditLogs(sbLow, Date.UTC(2026, 11, 10));
    expect(resLow.retention_days).toBe(1095);

    const resExplicitHigh = await purgeExpiredAuditLogs(sbDefault, Date.UTC(2026, 11, 10), 9999);
    expect(resExplicitHigh.retention_days).toBe(3650);
  });

  it("contains migration 0042 with BE-261202-FB8R backfill, real amount column, and AFTER INSERT trigger", () => {
    const migPath = resolve(process.cwd(), "drizzle/migrations/0042_universal_booking_audit_fallback.sql");
    expect(existsSync(migPath)).toBe(true);
    const sql = readFileSync(migPath, "utf8");
    expect(sql).toContain("CREATE OR REPLACE FUNCTION public.ensure_booking_created_audit()");
    expect(sql).toContain("CREATE TRIGGER trg_ensure_booking_audit");
    expect(sql).toContain("AFTER INSERT ON public.bookings");
    expect(sql).toContain("BE-261202-FB8R");
    expect(sql).toContain("NEW.amount");
    expect(sql).not.toContain("total_amount");

    const journal = readFileSync(resolve(process.cwd(), "drizzle/migrations/meta/_journal.json"), "utf8");
    expect(journal).toContain("0042_universal_booking_audit_fallback");
  });

  it("explicitly logs booking_created into both booking_activities and activity_log across booking engine and OTA sync", () => {
    const beSrc = readFileSync(resolve(process.cwd(), "src/lib/booking-engine.functions.ts"), "utf8");
    expect(beSrc).toContain("logOnlineBookingAudit");
    expect(beSrc).toContain('"booking_activities"');
    expect(beSrc).toContain('"activity_log"');
    expect(beSrc).toContain("Guest (WhatsApp Booking)");
    expect(beSrc).toContain("Guest (Booking Engine)");

    const otaSrc = readFileSync(resolve(process.cwd(), "src/routes/api/public/hotelzify-poll.ts"), "utf8");
    expect(otaSrc).toContain('.from("booking_activities").insert');
    expect(otaSrc).toContain('.from("activity_log").insert');
    expect(otaSrc).toContain('"OTA Email Sync"');
  });

  it("exposes Audit Trail Retention UI inside Settings > Recycle Bin", () => {
    const uiSrc = readFileSync(resolve(process.cwd(), "src/routes/_authenticated/settings.recycle-bin.tsx"), "utf8");
    expect(uiSrc).toContain("Audit Trail Retention");
    expect(uiSrc).toContain("getAuditLogRetention");
    expect(uiSrc).toContain("setAuditLogRetention");
  });
});

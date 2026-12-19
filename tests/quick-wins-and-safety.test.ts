import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { purgeExpiredDeletedBookings } from "@/routes/api/public/cleanup-deleted-bookings";
import {
  filterActiveOperationalBookings,
  isOperationalActiveBookingStatus,
} from "@/lib/booking-status";

describe("Quick Wins & Safety Hardening", () => {
  it("guards Recycle Bin purge against concurrent restore between SELECT and DELETE", async () => {
    const nowMs = Date.UTC(2026, 11, 19, 12, 0, 0);
    const expiredAt = new Date(nowMs - 60 * 86_400_000).toISOString();
    const calls: string[] = [];

    const mockSupabase = {
      from(table: string) {
        if (table === "app_settings") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: { value: { retention_days: 45 } } }),
              }),
            }),
          };
        }
        // bookings table
        return {
          select: () => ({
            not: () => ({
              lt: async () => ({
                data: [
                  { id: "bk-expired", booking_reference: "HEXB-1", deleted_at: expiredAt },
                  { id: "bk-restored", booking_reference: "HEXB-2", deleted_at: expiredAt },
                ],
                error: null,
              }),
            }),
          }),
          delete: () => ({
            in: () => ({
              not: (col: string, op: string, val: unknown) => {
                calls.push(`delete.not(${col},${op},${String(val)})`);
                return {
                  lt: (ltCol: string) => {
                    calls.push(`delete.lt(${ltCol})`);
                    return {
                      select: async () => ({
                        // Simulate bk-restored having deleted_at = null by the time DELETE runs
                        data: [{ id: "bk-expired" }],
                        error: null,
                      }),
                    };
                  },
                };
              },
            }),
          }),
        };
      },
    };

    const res = await purgeExpiredDeletedBookings(mockSupabase, nowMs);
    expect(res.retention_days).toBe(45);
    expect(res.purged_bookings).toBe(1);
    expect(res.skipped_restored).toBe(1);
    expect(res.purged_ids).toEqual(["bk-expired"]);
    expect(calls).toContain("delete.not(deleted_at,is,null)");
    expect(calls).toContain("delete.lt(deleted_at)");
  });

  it("unifies active operational booking filtering and applies it in Calendar", () => {
    expect(isOperationalActiveBookingStatus("Confirmed")).toBe(true);
    expect(isOperationalActiveBookingStatus("Checked-In")).toBe(true);
    expect(isOperationalActiveBookingStatus("Checked-Out")).toBe(true);
    expect(isOperationalActiveBookingStatus("Cancelled")).toBe(false);
    expect(isOperationalActiveBookingStatus("No-Show")).toBe(false);

    const filtered = filterActiveOperationalBookings([
      { id: "1", status: "Confirmed" },
      { id: "2", status: "Cancelled" },
      { id: "3", status: "No-Show" },
      { id: "4", status: "Checked-In" },
    ]);
    expect(filtered.map((r) => r.id)).toEqual(["1", "4"]);

    const calSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/_authenticated/calendar.tsx"),
      "utf8",
    );
    expect(calSrc).toContain("filterActiveOperationalBookings");
  });

  it("provides Activity Log event family filter chips and Copilot Audit KPIs/export", () => {
    const actSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/_authenticated/reporting.activity.tsx"),
      "utf8",
    );
    expect(actSrc).toContain("EVENT_FAMILY_CHIPS");
    expect(actSrc).toContain("hk_");
    expect(actSrc).toContain("laundry_");
    expect(actSrc).toContain("finance_");

    const copilotSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/_authenticated/operations.copilot-log.tsx"),
      "utf8",
    );
    expect(copilotSrc).toContain("computeCopilotAuditKpis");
    expect(copilotSrc).toContain("CopilotAuditDatePreset");
    expect(copilotSrc).toContain("downloadCSV");

    const bookingDetailSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/_authenticated/bookings_.$id.tsx"),
      "utf8",
    );
    expect(bookingDetailSrc).toContain("reactivateCancelledBooking");
  });
});

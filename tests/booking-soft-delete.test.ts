import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const dbMocks = vi.hoisted(() => {
  type Row = {
    id: string;
    booking_reference: string;
    guest_name: string;
    property_id: string;
    room_id?: string | null;
    deleted_at: string | null;
    deleted_by: string | null;
    deletion_reason: string | null;
    created_at: string;
  };

  let rows: Row[] = [];
  let appSettings: Record<string, any> = {};
  const logActivityMock = vi.fn().mockResolvedValue(undefined);
  const authGetUserMock = vi.fn().mockResolvedValue({
    data: { user: { id: "user-admin-1" } },
  });

  function makeQuery(table: string) {
    let filters: Array<(r: any) => boolean> = [];
    let pendingUpdate: Record<string, any> | null = null;
    let pendingDelete = false;
    let singleMode = false;
    let keyFilter: string | null = null;

    const applyFilters = () => rows.filter((r) => filters.every((fn) => fn(r)));

    const execute = () => {
      if (table === "app_settings") {
        const val = keyFilter ? appSettings[keyFilter] : undefined;
        return { data: val ? { value: val } : null, error: null };
      }
      if (table !== "bookings") return { data: [], error: null };
      const matched = applyFilters();

      if (pendingUpdate) {
        const updated = matched.map((r) => {
          Object.assign(r, pendingUpdate);
          return { ...r };
        });
        return { data: singleMode ? (updated[0] ?? null) : updated, error: null };
      }

      if (pendingDelete) {
        const deletedIds = new Set(matched.map((r) => r.id));
        rows = rows.filter((r) => !deletedIds.has(r.id));
        return { data: matched, error: null };
      }

      return { data: singleMode ? (matched[0] ?? null) : matched.map((r) => ({ ...r })), error: null };
    };

    const builder: any = {
      select: () => builder,
      update: (patch: Record<string, any>) => {
        pendingUpdate = patch;
        return builder;
      },
      delete: () => {
        pendingDelete = true;
        return builder;
      },
      order: () => builder,
      range: (from: number, to: number) => {
        const res = execute();
        return Promise.resolve({
          ...res,
          data: Array.isArray(res.data) ? res.data.slice(from, to + 1) : res.data,
        });
      },
      eq: (col: string, val: any) => {
        if (table === "app_settings" && col === "key") keyFilter = val;
        filters.push((r) => r[col] === val);
        return builder;
      },
      in: (col: string, vals: any[]) => {
        filters.push((r) => vals.includes(r[col]));
        return builder;
      },
      is: (col: string, val: any) => {
        filters.push((r) => (val === null ? r[col] === null : r[col] === val));
        return builder;
      },
      not: (col: string, op: string, val: any) => {
        if (op === "is" && val === null) {
          filters.push((r) => r[col] !== null);
        }
        return builder;
      },
      lt: (col: string, val: string) => {
        filters.push((r) => typeof r[col] === "string" && r[col] < val);
        return builder;
      },
      maybeSingle: async () => {
        singleMode = true;
        return execute();
      },
      single: async () => {
        singleMode = true;
        return execute();
      },
      then: (res: (v: any) => void) => res(execute()),
    };
    return builder;
  }

  return {
    reset: (initial: Row[], settings: Record<string, any> = {}) => {
      rows = initial.map((r) => ({ ...r }));
      appSettings = { ...settings };
      logActivityMock.mockClear();
    },
    getRows: () => rows,
    logActivityMock,
    authGetUserMock,
    supabase: {
      from: (table: string) => makeQuery(table),
      auth: { getUser: authGetUserMock },
    },
  };
});

vi.mock("@/integrations/supabase/client", () => ({
  supabase: dbMocks.supabase,
}));

vi.mock("@/lib/activity-log", () => ({
  logActivity: dbMocks.logActivityMock,
}));

import {
  SOFT_DELETE_REASONS,
  SOFT_DELETE_RETENTION_DAYS,
  getDaysRemainingBeforePurge,
  isEligibleForPermanentPurge,
  listBookings,
  restoreBooking,
  softDeleteBooking,
} from "@/lib/bookings-api";
import { purgeExpiredDeletedBookings } from "@/routes/api/public/cleanup-deleted-bookings";

describe("Booking Soft-Delete, Audit Trail & 45-Day Retention", () => {
  beforeEach(() => {
    dbMocks.reset([
      {
        id: "bk-1",
        booking_reference: "HEXB-1001",
        guest_name: "Aarav Mehta",
        property_id: "hotel-excella",
        room_id: "room-101",
        deleted_at: null,
        deleted_by: null,
        deletion_reason: null,
        created_at: "2026-12-01T10:00:00Z",
      },
      {
        id: "bk-2",
        booking_reference: "HEXB-1002",
        guest_name: "Priya Nair",
        property_id: "hotel-excella",
        room_id: null,
        deleted_at: null,
        deleted_by: null,
        deletion_reason: null,
        created_at: "2026-12-02T10:00:00Z",
      },
    ]);
  });

  it("soft-deletes a booking without removing the DB row and logs immutable activity_log audit", async () => {
    await softDeleteBooking({
      id: "bk-1",
      reason: "Duplicate Entry",
      notes: "Duplicate of HEXB-1009",
    });

    const row = dbMocks.getRows().find((r) => r.id === "bk-1");
    expect(row).toBeDefined();
    expect(row?.deleted_at).toBeTruthy();
    expect(row?.deleted_by).toBe("user-admin-1");
    expect(row?.deletion_reason).toBe("Duplicate Entry: Duplicate of HEXB-1009");
    expect(row?.room_id).toBeNull();

    expect(dbMocks.logActivityMock).toHaveBeenCalledTimes(1);
    expect(dbMocks.logActivityMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "booking_soft_deleted",
        entity_type: "booking",
        entity_id: "bk-1",
        entity_reference: "HEXB-1001",
        property_id: "hotel-excella",
        metadata: expect.objectContaining({
          reason: "Duplicate Entry: Duplicate of HEXB-1009",
          deleted_by: "user-admin-1",
        }),
      }),
    );
  });

  it("rejects soft deletion when mandatory reason is empty or whitespace", async () => {
    await expect(softDeleteBooking({ id: "bk-1", reason: "   " })).rejects.toThrow(
      /deletion reason is required/i,
    );
    expect(dbMocks.getRows().find((r) => r.id === "bk-1")?.deleted_at).toBeNull();
    expect(dbMocks.logActivityMock).not.toHaveBeenCalled();
  });

  it("excludes soft-deleted bookings in default listBookings and returns them in onlyDeleted", async () => {
    await softDeleteBooking({ id: "bk-1", reason: SOFT_DELETE_REASONS[1] });

    const active = await listBookings("hotel-excella");
    expect(active.map((b) => b.id)).toEqual(["bk-2"]);

    const recycleBin = await listBookings("hotel-excella", { onlyDeleted: true });
    expect(recycleBin.map((b) => b.id)).toEqual(["bk-1"]);
  });

  it("restores a booking cleanly from Recycle Bin and records booking_restored activity", async () => {
    await softDeleteBooking({ id: "bk-1", reason: "Staff Data Entry Error" });
    expect((await listBookings("hotel-excella")).map((b) => b.id)).toEqual(["bk-2"]);

    await restoreBooking("bk-1");
    const row = dbMocks.getRows().find((r) => r.id === "bk-1");
    expect(row?.deleted_at).toBeNull();
    expect(row?.deleted_by).toBeNull();
    expect(row?.deletion_reason).toBeNull();

    expect((await listBookings("hotel-excella")).map((b) => b.id)).toEqual(["bk-1", "bk-2"]);
    expect(dbMocks.logActivityMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action: "booking_restored",
        entity_id: "bk-1",
        entity_reference: "HEXB-1001",
      }),
    );
  });

  it("calculates 45-day retention countdown and only hard-purges stays deleted > 45 days ago", async () => {
    const nowMs = Date.parse("2026-12-09T12:00:00Z");
    const dayMs = 86_400_000;
    const sevenDaysAgo = new Date(nowMs - 7 * dayMs).toISOString();
    const fortySixDaysAgo = new Date(nowMs - 46 * dayMs).toISOString();
    const fortyFourDaysAgo = new Date(nowMs - 44 * dayMs).toISOString();

    expect(SOFT_DELETE_RETENTION_DAYS).toBe(45);
    expect(getDaysRemainingBeforePurge(sevenDaysAgo, nowMs)).toBe(38);
    expect(getDaysRemainingBeforePurge(fortyFourDaysAgo, nowMs)).toBe(1);
    expect(getDaysRemainingBeforePurge(fortySixDaysAgo, nowMs)).toBe(0);

    expect(isEligibleForPermanentPurge(fortyFourDaysAgo, nowMs)).toBe(false);
    expect(isEligibleForPermanentPurge(fortySixDaysAgo, nowMs)).toBe(true);

    dbMocks.reset([
      {
        id: "bk-keep",
        booking_reference: "HEXB-KEEP",
        guest_name: "Recent Delete",
        property_id: "hotel-excella",
        deleted_at: fortyFourDaysAgo,
        deleted_by: "user-admin-1",
        deletion_reason: "Duplicate Entry",
        created_at: "2026-10-01T10:00:00Z",
      },
      {
        id: "bk-purge",
        booking_reference: "HEXB-PURGE",
        guest_name: "Expired Delete",
        property_id: "hotel-excella",
        deleted_at: fortySixDaysAgo,
        deleted_by: "user-admin-1",
        deletion_reason: "Test / Demo Booking",
        created_at: "2026-10-01T10:00:00Z",
      },
      {
        id: "bk-active",
        booking_reference: "HEXB-ACTIVE",
        guest_name: "Active Stay",
        property_id: "hotel-excella",
        deleted_at: null,
        deleted_by: null,
        deletion_reason: null,
        created_at: "2026-12-01T10:00:00Z",
      },
    ]);

    const res = await purgeExpiredDeletedBookings(dbMocks.supabase, nowMs);
    expect(res.retention_days).toBe(45);
    expect(res.purged_bookings).toBe(1);
    expect(res.purged_ids).toEqual(["bk-purge"]);
    expect(dbMocks.getRows().map((r) => r.id)).toEqual(["bk-keep", "bk-active"]);

    const mig = readFileSync(
      resolve(process.cwd(), "drizzle/migrations/0040_booking_soft_delete_retention.sql"),
      "utf8",
    );
    expect(mig).toContain("handle_booking_soft_delete");
    expect(mig).toContain("booking_deleted");
  });

  it("supports custom configurable retention windows (30d / 90d) and falls back to 45d when unconfigured", async () => {
    const nowMs = Date.parse("2026-12-09T12:00:00Z");
    const dayMs = 86_400_000;
    const thirtyFiveDaysAgo = new Date(nowMs - 35 * dayMs).toISOString();
    const twentyFiveDaysAgo = new Date(nowMs - 25 * dayMs).toISOString();

    expect(getDaysRemainingBeforePurge(twentyFiveDaysAgo, nowMs, 30)).toBe(5);
    expect(getDaysRemainingBeforePurge(twentyFiveDaysAgo, nowMs, 90)).toBe(65);
    expect(isEligibleForPermanentPurge(thirtyFiveDaysAgo, nowMs, 30)).toBe(true);
    expect(isEligibleForPermanentPurge(thirtyFiveDaysAgo, nowMs, 90)).toBe(false);

    // Reads configured 30-day setting from app_settings when retentionDays arg omitted
    dbMocks.reset(
      [
        {
          id: "bk-old-35",
          booking_reference: "HEXB-35",
          guest_name: "Aged 35 Days",
          property_id: "hotel-excella",
          deleted_at: thirtyFiveDaysAgo,
          deleted_by: "user-admin-1",
          deletion_reason: "Duplicate Entry",
          created_at: "2026-10-01T10:00:00Z",
        },
        {
          id: "bk-fresh-25",
          booking_reference: "HEXB-25",
          guest_name: "Aged 25 Days",
          property_id: "hotel-excella",
          deleted_at: twentyFiveDaysAgo,
          deleted_by: "user-admin-1",
          deletion_reason: "Duplicate Entry",
          created_at: "2026-10-01T10:00:00Z",
        },
      ],
      { recycle_bin_retention: { retention_days: 30 } },
    );

    const customRes = await purgeExpiredDeletedBookings(dbMocks.supabase, nowMs);
    expect(customRes.retention_days).toBe(30);
    expect(customRes.purged_ids).toEqual(["bk-old-35"]);
    expect(dbMocks.getRows().map((r) => r.id)).toEqual(["bk-fresh-25"]);

    // Falls back to 45 days when app_settings lacks recycle_bin_retention
    dbMocks.reset(
      [
        {
          id: "bk-35-kept",
          booking_reference: "HEXB-35K",
          guest_name: "Kept Under 45d",
          property_id: "hotel-excella",
          deleted_at: thirtyFiveDaysAgo,
          deleted_by: "user-admin-1",
          deletion_reason: "Duplicate Entry",
          created_at: "2026-10-01T10:00:00Z",
        },
      ],
      {},
    );
    const fallbackRes = await purgeExpiredDeletedBookings(dbMocks.supabase, nowMs);
    expect(fallbackRes.retention_days).toBe(45);
    expect(fallbackRes.purged_bookings).toBe(0);
  });
});

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertSuperAdmin,
  isAuditSuperAdminEmail,
  restoreAuditEntryServer,
  softDeleteAuditEntryServer,
} from "@/lib/audit-admin-policy";

const REPO_ROOT = path.resolve(__dirname, "..");

function createMockAuditDb(initial: { activity_log?: any[]; booking_activities?: any[] }) {
  const tables: Record<string, any[]> = {
    activity_log: [...(initial.activity_log ?? [])],
    booking_activities: [...(initial.booking_activities ?? [])],
  };
  return {
    tables,
    from: (table: string) => ({
      update: (patch: Record<string, any>) => ({
        eq: (col: string, val: string) => ({
          select: () => ({
            single: async () => {
              const row = (tables[table] ?? []).find((r) => r[col] === val);
              if (!row) return { data: null, error: { message: "Not found" } };
              Object.assign(row, patch);
              return { data: { ...row }, error: null };
            },
          }),
        }),
      }),
    }),
  };
}

describe("Super Admin Audit Log Soft-Delete & Recycle Bin Controls", () => {
  it("recognizes only Shobhan Kumar emails and rejects regular admins/owners/staff", () => {
    expect(isAuditSuperAdminEmail("shobhan.india@gmail.com")).toBe(true);
    expect(isAuditSuperAdminEmail("SHOBHAN.INDIA@GMAIL.COM")).toBe(true);
    expect(isAuditSuperAdminEmail("shoban.india@hotelexcella.in")).toBe(false);
    expect(isAuditSuperAdminEmail("attacker+shoban@example.com")).toBe(false);

    expect(isAuditSuperAdminEmail("admin@hotelexcella.in")).toBe(false);
    expect(isAuditSuperAdminEmail("owner@hotelexcella.in")).toBe(false);
    expect(isAuditSuperAdminEmail(null)).toBe(false);

    expect(() => assertSuperAdmin({ id: "u-2", email: "owner@hotelexcella.in" })).toThrow(
      /Forbidden: Super Admin access required/i,
    );
    expect(() => assertSuperAdmin(null)).toThrow(/Forbidden: Super Admin access required/i);
  });

  it("blocks non-super-admin users from calling soft-delete or restore", async () => {
    const db = createMockAuditDb({
      activity_log: [{ id: "a-1", action: "booking_updated", deleted_at: null, deleted_by: null }],
      booking_activities: [{ id: "ba-1", action: "payment_added", deleted_at: null, deleted_by: null }],
    });

    await expect(
      softDeleteAuditEntryServer(
        { target: "activity_log", id: "a-1" },
        { id: "admin-1", email: "admin@hotelexcella.in" },
        db,
      ),
    ).rejects.toThrow(/Forbidden/i);

    await expect(
      restoreAuditEntryServer(
        { target: "booking_activities", id: "ba-1" },
        { id: "owner-1", email: "owner@hotelexcella.in" },
        db,
      ),
    ).rejects.toThrow(/Forbidden/i);

    expect(db.tables.activity_log[0].deleted_at).toBeNull();
    expect(db.tables.booking_activities[0].deleted_at).toBeNull();
  });

  it("allows Super Admin to soft-delete and restore activity_log & booking_activities entries", async () => {
    const db = createMockAuditDb({
      activity_log: [{ id: "a-1", action: "booking_updated", deleted_at: null, deleted_by: null }],
      booking_activities: [{ id: "ba-1", action: "payment_added", deleted_at: null, deleted_by: null }],
    });
    const superAdmin = { id: "super-1", email: "shobhan.india@gmail.com" };

    // Soft-delete activity_log
    const hiddenAct = await softDeleteAuditEntryServer(
      { target: "activity_log", id: "a-1" },
      superAdmin,
      db,
    );
    expect(hiddenAct.deleted_at).toBeTruthy();
    expect(hiddenAct.deleted_by).toBe("super-1");

    // Soft-delete booking_activities
    const hiddenBk = await softDeleteAuditEntryServer(
      { target: "booking_activities", id: "ba-1" },
      superAdmin,
      db,
    );
    expect(hiddenBk.deleted_at).toBeTruthy();
    expect(hiddenBk.deleted_by).toBe("super-1");

    // Restore both entries
    const restoredAct = await restoreAuditEntryServer(
      { target: "activity_log", id: "a-1" },
      superAdmin,
      db,
    );
    expect(restoredAct.deleted_at).toBeNull();
    expect(restoredAct.deleted_by).toBeNull();

    const restoredBk = await restoreAuditEntryServer(
      { target: "booking_activities", id: "ba-1" },
      superAdmin,
      db,
    );
    expect(restoredBk.deleted_at).toBeNull();
    expect(restoredBk.deleted_by).toBeNull();
  });

  it("verifies migration 0055, sidebar isolation, and booking activity filtering", () => {
    const sql = readFileSync(path.join(REPO_ROOT, "drizzle/migrations/0055_audit_log_soft_delete.sql"), "utf8");
    const journal = readFileSync(path.join(REPO_ROOT, "drizzle/migrations/meta/_journal.json"), "utf8");
    const sidebarSrc = readFileSync(path.join(REPO_ROOT, "src/components/app-sidebar.tsx"), "utf8");
    const activityApiSrc = readFileSync(path.join(REPO_ROOT, "src/lib/booking-activities-api.ts"), "utf8");
    const bookingsSrc = readFileSync(path.join(REPO_ROOT, "src/routes/_authenticated/bookings_.$id.tsx"), "utf8");
    const reportingSrc = readFileSync(path.join(REPO_ROOT, "src/routes/_authenticated/reporting.activity.tsx"), "utf8");

    expect(sql).toContain("ALTER TABLE public.activity_log");
    expect(sql).toContain("ALTER TABLE public.booking_activities");
    expect(sql).toContain("idx_activity_log_active");
    expect(sql).toContain("idx_booking_activities_active");
    expect(journal).toContain('"0055_audit_log_soft_delete"');

    expect(sidebarSrc).toContain('to: "/reporting/activity"');
    expect(sidebarSrc).toContain('label: "Audit Log",           icon: ShieldCheck, adminOnly: true');
    expect(activityApiSrc).toContain('.is("deleted_at", null)');
    expect(bookingsSrc).toContain("Hide this activity entry?");
    expect(reportingSrc).toContain("Hidden / Recycle Bin");
  });
});

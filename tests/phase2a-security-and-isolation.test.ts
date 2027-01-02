import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { computeGroupDashboardMetrics } from "@/lib/group-dashboard";
import { hasAdministratorAccess } from "@/lib/access-policy";
import {
  executeDeleteBookingPayment,
  executeUpdateBookingPayment,
} from "@/lib/payment-mutations.functions";

function createPaymentMutationSupabaseMock(opts: {
  roles: string[];
  perms: string[];
  failAuditInsert?: boolean;
}) {
  const deletedIds: string[] = [];
  const updatedPayloads: Array<{ id: string; row: any }> = [];
  const activityInserts: any[] = [];
  const bookingActivityInserts: any[] = [];

  const existingPayment = {
    id: "pay-1",
    booking_id: "bk-1",
    amount: 2000,
    payment_mode: "UPI",
    collected_by: "Ravi",
    occurred_at: "2027-01-02T10:00:00Z",
    notes: "Initial",
    utr: "UTR123",
    paid_to: "Excella UPI",
    is_refund: false,
    ocr_image_path: "bk-1/receipt.jpg",
    ocr_data: null,
  };

  const client = {
    rpc: async (fn: string) => {
      if (fn === "my_permissions") {
        return { data: opts.perms.map((p) => ({ my_permissions: p })), error: null };
      }
      return { data: [], error: null };
    },
    from: (table: string) => {
      let isDelete = false;
      let updatePatch: any = null;
      let targetId: string | null = null;
      const chain: any = {
        select: () => chain,
        eq: (col: string, val: any) => {
          if (col === "id") targetId = val;
          return chain;
        },
        delete: () => {
          isDelete = true;
          return chain;
        },
        update: (row: any) => {
          updatePatch = row;
          return chain;
        },
        insert: (row: any) => {
          if (table === "activity_log") {
            if (opts.failAuditInsert) {
              return Promise.resolve({ data: null, error: { message: "audit_log_write_failed" } });
            }
            activityInserts.push(row);
            return Promise.resolve({ data: row, error: null });
          }
          if (table === "booking_activities") {
            bookingActivityInserts.push(row);
            return Promise.resolve({ data: row, error: null });
          }
          return Promise.resolve({ data: row, error: null });
        },
        maybeSingle: async () => {
          if (table === "booking_payments") return { data: existingPayment, error: null };
          if (table === "bookings") return { data: { id: "bk-1", property_id: "hotel-excella" }, error: null };
          return { data: null, error: null };
        },
        single: async () => {
          if (table === "booking_payments" && updatePatch && targetId) {
            updatedPayloads.push({ id: targetId, row: updatePatch });
            return { data: { ...existingPayment, ...updatePatch }, error: null };
          }
          return { data: null, error: null };
        },
        then: (resolvePromise: any) => {
          if (table === "user_roles") {
            return resolvePromise({ data: opts.roles.map((r) => ({ role: r })), error: null });
          }
          if (table === "master_data") {
            return resolvePromise({ data: [], error: null });
          }
          if (table === "booking_payments" && isDelete && targetId) {
            deletedIds.push(targetId);
            return resolvePromise({ data: null, error: null });
          }
          return resolvePromise({ data: [], error: null });
        },
      };
      return chain;
    },
  };

  return { client, deletedIds, updatedPayloads, activityInserts, bookingActivityInserts };
}

describe("Phase 2A — Trusted Server-Side Payment RBAC & Strict Audit", () => {
  it("blocks fo_staff and missing-permission callers from editing or deleting payments", async () => {
    const foMock = createPaymentMutationSupabaseMock({
      roles: ["fo_staff"],
      perms: ["reporting.payments.view", "reporting.payments.edit"],
    });
    await expect(executeDeleteBookingPayment(foMock.client, "u-fo", "fo@hotel.in", { id: "pay-1" })).rejects.toThrow(/Forbidden/i);
    await expect(executeUpdateBookingPayment(foMock.client, "u-fo", "fo@hotel.in", { id: "pay-1", patch: { amount: 2500 } })).rejects.toThrow(/Forbidden/i);
    expect(foMock.deletedIds).toEqual([]);
    expect(foMock.updatedPayloads).toEqual([]);

    const noPermMock = createPaymentMutationSupabaseMock({
      roles: ["owner"],
      perms: ["reporting.payments.view"],
    });
    await expect(executeDeleteBookingPayment(noPermMock.client, "u-owner", "owner@hotel.in", { id: "pay-1" })).rejects.toThrow(/Forbidden/i);
  });

  it("records full structured before/after diff (including UTR) and fails if audit insert fails", async () => {
    const okMock = createPaymentMutationSupabaseMock({
      roles: ["owner"],
      perms: ["reporting.payments.view", "reporting.payments.edit"],
    });
    await executeUpdateBookingPayment(okMock.client, "u-owner", "owner@hotel.in", {
      id: "pay-1",
      patch: { amount: 2500, utr: "UTR999", paid_to: "Excella Axis" },
    });
    expect(okMock.activityInserts).toHaveLength(1);
    expect(okMock.activityInserts[0].before).toMatchObject({ amount: 2000, utr: "UTR123", paid_to: "Excella UPI" });
    expect(okMock.activityInserts[0].after).toMatchObject({ amount: 2500, utr: "UTR999", paid_to: "Excella Axis" });
    expect(okMock.bookingActivityInserts).toHaveLength(1);

    const failAuditMock = createPaymentMutationSupabaseMock({
      roles: ["admin"],
      perms: ["reporting.payments.view", "reporting.payments.edit"],
      failAuditInsert: true,
    });
    await expect(
      executeDeleteBookingPayment(failAuditMock.client, "u-admin", "admin@hotel.in", { id: "pay-1" }),
    ).rejects.toThrow(/audit log failed/i);
  });

  it("enforces PropertyProvider loading guards, visible error banners, and UI edit/cash hiding across routes", () => {
    const indexSrc = readFileSync(resolve(process.cwd(), "src/routes/_authenticated/index.tsx"), "utf8");
    expect(indexSrc).toContain("isLoading: propertyLoading");
    expect(indexSrc).toContain("enabled: !propertyLoading");
    expect(indexSrc).toContain("cohortError || paymentsError || dueError");
    expect(indexSrc).toContain("isFrontOffice ? [] : [{ label: \"Add Expense\"");
    expect(indexSrc).toContain("{!isFrontOffice && (");

    const prSrc = readFileSync(resolve(process.cwd(), "src/routes/_authenticated/payments-reports.tsx"), "utf8");
    expect(prSrc).toContain("isLoading: propertyLoading");
    expect(prSrc).toContain("enabled: canView && !propertyLoading");
    expect(prSrc).toContain("permissionsLoading || propertyLoading");
    expect(prSrc).toContain("(ep || eb || ec)");
    expect(prSrc).toContain("{canEdit && (");
    expect(prSrc).toContain('has("reporting.payments.edit") && hasAdministratorAccess');

    const bdSrc = readFileSync(resolve(process.cwd(), "src/routes/_authenticated/bookings_.$id.tsx"), "utf8");
    expect(bdSrc).toContain('const canEditPayments = has("reporting.payments.edit") && (isAdmin || isOwner)');
    expect(bdSrc).toContain("{canEditPayments && (");
    expect(bdSrc).toContain("{canEditPayments && editPayment && (");
  });
});

describe("Phase 2A — Dynamic Group Properties (3rd Property & Empty Scope)", () => {
  it("aggregates rooms, bookings, charges, payments, and cash for a 3rd dynamic property into group totals", () => {
    const metrics = computeGroupDashboardMetrics({
      activeDate: "2027-01-02",
      businessDate: "2027-01-02",
      calendarDate: "2027-01-02",
      properties: [
        { id: "hotel-excella", name: "Hotel Excella", code: "HE" },
        { id: "sunrise-inn", name: "The Sunrise Inn", code: "SI" },
        { id: "coastal-bay", name: "Coastal Bay", code: "CB" },
      ],
      rooms: [
        { id: "r1", property_id: "hotel-excella", room_number: "101", room_type: "Oak", active: true },
        { id: "r2", property_id: "coastal-bay", room_number: "201", room_type: "Suite", active: true },
      ],
      bookings: [
        {
          id: "bk-cb-1",
          property_id: "coastal-bay",
          booking_reference: "CB-1001",
          guest_name: "Meera",
          status: "Checked-In",
          check_in: "2027-01-01",
          check_out: "2027-01-03",
          adults: 2,
          children: 0,
          amount: 5000,
          advance_paid: 2000,
        },
      ],
      items: [
        {
          id: "it-cb-1",
          booking_id: "bk-cb-1",
          check_in: "2027-01-01",
          check_out: "2027-01-03",
          item_status: "Checked-In",
          assigned_room_id: "r2",
        },
      ],
      assignments: [
        {
          id: "as-cb-1",
          booking_id: "bk-cb-1",
          item_id: "it-cb-1",
          room_id: "r2",
          start_date: "2027-01-01",
          end_date: "2027-01-03",
        },
      ],
      charges: [{ booking_id: "bk-cb-1", amount: 500 }],
      payments: [
        {
          booking_id: "bk-cb-1",
          amount: 2000,
          payment_mode: "UPI",
          is_refund: false,
          occurred_at: "2027-01-02T09:00:00Z",
          bookings: { property_id: "coastal-bay" },
        },
      ],
      cashTransactions: [
        { property_id: "coastal-bay", kind: "collection", amount: 1000, active: true },
      ],
      trendDates: ["2027-01-02"],
    });

    const cb = metrics.properties.find((p) => p.propertyId === "coastal-bay");
    expect(cb).toBeDefined();
    expect(cb?.occupiedRooms).toBe(1);
    expect(cb?.collections.upi).toBe(2000);
    expect(cb?.outstandingDues).toBe(3500);
    expect(cb?.cashDrawerBalance).toBe(1000);
    expect(metrics.collections.total).toBe(2000);
    expect(metrics.outstandingDues).toBe(3500);
    expect(metrics.trend7d[0]?.totalRooms).toBe(2);
    expect(metrics.trend7d[0]?.occupiedRooms).toBe(1);
    expect(metrics.trend7d[0]?.collections).toBe(2000);
  });

  it("returns empty authorized scope when properties list is empty (never falls back to hardcoded properties)", () => {
    const emptyMetrics = computeGroupDashboardMetrics({
      activeDate: "2027-01-02",
      businessDate: "2027-01-02",
      calendarDate: "2027-01-02",
      properties: [],
      rooms: [{ id: "r1", property_id: "hotel-excella", room_number: "101", room_type: "Oak", active: true }],
      bookings: [],
      items: [],
      assignments: [],
      charges: [],
      payments: [],
      cashTransactions: [],
      trendDates: ["2027-01-02"],
    });
    expect(emptyMetrics.properties).toEqual([]);
    expect(emptyMetrics.occupancy.totalRooms).toBe(0);
  });

  it("distinguishes Admin/Owner multi-property access from fo_staff single-property scope", () => {
    expect(hasAdministratorAccess(["admin"])).toBe(true);
    expect(hasAdministratorAccess(["owner"])).toBe(true);
    expect(hasAdministratorAccess(["fo_staff"])).toBe(false);
    expect(hasAdministratorAccess(["housekeeping"])).toBe(false);

    const serverSrc = readFileSync(resolve(process.cwd(), "src/lib/owner-dashboard.functions.ts"), "utf8");
    const execIdx = serverSrc.indexOf("executeOwnerDashboardKpis");
    const execHead = serverSrc.slice(execIdx, execIdx + 2000);
    expect(execHead).not.toContain('!propertyId || propertyId === "hotel-excella"');
    expect(execHead).toContain("businessDateSettingKey(id)");
  });
});

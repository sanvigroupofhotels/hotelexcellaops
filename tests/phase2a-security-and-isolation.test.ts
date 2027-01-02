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
  failAtomicRpc?: boolean;
}) {
  const rpcCalls: Array<{ fn: string; args: any }> = [];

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
    rpc: async (fn: string, args?: any) => {
      rpcCalls.push({ fn, args });
      if (fn === "my_permissions") {
        return { data: opts.perms.map((p) => ({ my_permissions: p })), error: null };
      }
      if (fn === "update_booking_payment_atomic") {
        if (opts.failAtomicRpc) {
          return { data: null, error: { message: "audit_log_write_failed (rolled back)" } };
        }
        return { data: { ...existingPayment, ...(args?.p_patch ?? {}) }, error: null };
      }
      if (fn === "delete_booking_payment_atomic") {
        if (opts.failAtomicRpc) {
          return { data: null, error: { message: "audit_log_write_failed (rolled back)" } };
        }
        return { data: { deleted: true, id: args?.p_id }, error: null };
      }
      return { data: [], error: null };
    },
    from: (table: string) => {
      const chain: any = {
        select: () => chain,
        eq: () => chain,
        maybeSingle: async () => {
          if (table === "booking_payments") return { data: existingPayment, error: null };
          return { data: null, error: null };
        },
        then: (resolvePromise: any) => {
          if (table === "user_roles") {
            return resolvePromise({ data: opts.roles.map((r) => ({ role: r })), error: null });
          }
          if (table === "master_data") {
            return resolvePromise({ data: [], error: null });
          }
          return resolvePromise({ data: [], error: null });
        },
      };
      return chain;
    },
  };

  return { client, rpcCalls };
}

describe("Phase 2A — Trusted Server-Side Payment RBAC & Strict Audit", () => {
  it("blocks fo_staff and missing-permission callers from editing or deleting payments", async () => {
    const foMock = createPaymentMutationSupabaseMock({
      roles: ["fo_staff"],
      perms: ["reporting.payments.view", "reporting.payments.edit"],
    });
    await expect(executeDeleteBookingPayment(foMock.client, "u-fo", "fo@hotel.in", { id: "pay-1" })).rejects.toThrow(/Forbidden/i);
    await expect(executeUpdateBookingPayment(foMock.client, "u-fo", "fo@hotel.in", { id: "pay-1", patch: { amount: 2500 } })).rejects.toThrow(/Forbidden/i);
    expect(foMock.rpcCalls.filter((c) => c.fn.endsWith("_atomic"))).toEqual([]);

    const noPermMock = createPaymentMutationSupabaseMock({
      roles: ["owner"],
      perms: [],
    });
    await expect(executeDeleteBookingPayment(noPermMock.client, "u-owner", "owner@hotel.in", { id: "pay-1" })).rejects.toThrow(/Forbidden/i);
  });

  it("allows both Admin and Owner to update & delete via atomic RPCs and propagates audit rollback errors", async () => {
    const ownerMock = createPaymentMutationSupabaseMock({
      roles: ["owner"],
      perms: ["reporting.payments.view"],
    });
    await executeUpdateBookingPayment(ownerMock.client, "u-owner", "owner@hotel.in", {
      id: "pay-1",
      patch: { amount: 2500, utr: "UTR999", paid_to: "Excella Axis" },
    });
    await executeDeleteBookingPayment(ownerMock.client, "u-owner", "owner@hotel.in", { id: "pay-1" });
    const updCall = ownerMock.rpcCalls.find((c) => c.fn === "update_booking_payment_atomic");
    expect(updCall?.args).toMatchObject({
      p_id: "pay-1",
      p_actor_email: "owner@hotel.in",
      p_patch: { amount: 2500, utr: "UTR999", paid_to: "Excella Axis" },
    });
    expect(ownerMock.rpcCalls.some((c) => c.fn === "delete_booking_payment_atomic")).toBe(true);

    const adminMock = createPaymentMutationSupabaseMock({
      roles: ["admin"],
      perms: ["reporting.payments.view"],
    });
    await executeUpdateBookingPayment(adminMock.client, "u-admin", "admin@hotel.in", {
      id: "pay-1",
      patch: { amount: 2600 },
    });
    await executeDeleteBookingPayment(adminMock.client, "u-admin", "admin@hotel.in", { id: "pay-1" });
    expect(adminMock.rpcCalls.some((c) => c.fn === "update_booking_payment_atomic")).toBe(true);
    expect(adminMock.rpcCalls.some((c) => c.fn === "delete_booking_payment_atomic")).toBe(true);

    const failAuditMock = createPaymentMutationSupabaseMock({
      roles: ["admin"],
      perms: ["reporting.payments.view"],
      failAtomicRpc: true,
    });
    await expect(
      executeDeleteBookingPayment(failAuditMock.client, "u-admin", "admin@hotel.in", { id: "pay-1" }),
    ).rejects.toThrow(/audit_log_write_failed/i);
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
    expect(prSrc).toContain("canView && hasAdministratorAccess");

    const bdSrc = readFileSync(resolve(process.cwd(), "src/routes/_authenticated/bookings_.$id.tsx"), "utf8");
    expect(bdSrc).toContain('const canEditPayments = has("reporting.payments.view") && (isAdmin || isOwner)');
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

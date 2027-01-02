import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { computeGroupDashboardMetrics } from "@/lib/group-dashboard";
import { hasAdministratorAccess } from "@/lib/access-policy";

const apiMocks = vi.hoisted(() => ({
  user: { id: "user-1", email: "staff@hotelexcella.in" } as any,
  roles: ["fo_staff"] as string[],
  existingPayment: {
    id: "pay-1",
    booking_id: "bk-1",
    amount: 2000,
    payment_mode: "UPI",
    collected_by: "Ravi",
    is_refund: false,
    utr: "UTR123",
    ocr_image_path: "bk-1/receipt.jpg",
    ocr_data: null,
  },
  deletedIds: [] as string[],
  updatedIds: [] as string[],
  logActivity: vi.fn().mockResolvedValue(undefined),
  logBookingActivity: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getUser: vi.fn(async () => ({ data: { user: apiMocks.user }, error: null })),
    },
    from: (table: string) => {
      let isDelete = false;
      let isUpdate = false;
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
        update: () => {
          isUpdate = true;
          return chain;
        },
        maybeSingle: async () => {
          if (table === "booking_payments") return { data: apiMocks.existingPayment, error: null };
          return { data: null, error: null };
        },
        single: async () => {
          if (table === "booking_payments" && isUpdate && targetId) {
            apiMocks.updatedIds.push(targetId);
            return { data: { ...apiMocks.existingPayment, amount: 2500 }, error: null };
          }
          return { data: null, error: null };
        },
        then: (resolvePromise: any) => {
          if (table === "user_roles") {
            return resolvePromise({ data: apiMocks.roles.map((r) => ({ role: r })), error: null });
          }
          if (table === "master_data") {
            return resolvePromise({ data: [], error: null });
          }
          if (table === "booking_payments" && isDelete && targetId) {
            apiMocks.deletedIds.push(targetId);
            return resolvePromise({ data: null, error: null });
          }
          return resolvePromise({ data: [], error: null });
        },
      };
      return chain;
    },
  },
}));

vi.mock("@/lib/activity-log", () => ({
  logActivity: (...args: any[]) => apiMocks.logActivity(...args),
}));

vi.mock("@/lib/booking-activities-api", () => ({
  logBookingActivity: (...args: any[]) => apiMocks.logBookingActivity(...args),
}));

import { deleteBookingPayment, updateBookingPayment } from "@/lib/booking-payments-api";

describe("Phase 2A — Security, Role Gating & Audit Logging", () => {
  beforeEach(() => {
    apiMocks.deletedIds = [];
    apiMocks.updatedIds = [];
    apiMocks.logActivity.mockClear();
    apiMocks.logBookingActivity.mockClear();
  });

  it("blocks fo_staff from deleting or updating payments (negative access test)", async () => {
    apiMocks.roles = ["fo_staff"];
    await expect(deleteBookingPayment("pay-1")).rejects.toThrow(/Forbidden/i);
    await expect(updateBookingPayment("pay-1", { amount: 2500 })).rejects.toThrow(/Forbidden/i);
    expect(apiMocks.deletedIds).toEqual([]);
    expect(apiMocks.updatedIds).toEqual([]);
  });

  it("allows Admin and Owner to delete/update payments and emits audit logs", async () => {
    apiMocks.roles = ["owner"];
    await deleteBookingPayment("pay-1");
    expect(apiMocks.deletedIds).toEqual(["pay-1"]);
    expect(apiMocks.logActivity).toHaveBeenCalledWith(
      expect.objectContaining({ action: "payment_deleted", entity_id: "pay-1" }),
    );
    expect(apiMocks.logBookingActivity).toHaveBeenCalledWith(
      expect.objectContaining({ booking_id: "bk-1", action: "payment_deleted" }),
    );

    apiMocks.roles = ["admin"];
    await updateBookingPayment("pay-1", { amount: 2500 });
    expect(apiMocks.updatedIds).toEqual(["pay-1"]);
    expect(apiMocks.logActivity).toHaveBeenCalledWith(
      expect.objectContaining({ action: "payment_updated", entity_id: "pay-1" }),
    );
  });

  it("enforces PropertyProvider loading guards, visible error banners, and fo_staff Cash/Expense hiding in UI routes", () => {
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
  });
});

describe("Phase 2A — Dynamic Group Properties & Role Access", () => {
  it("supports dynamically loaded properties beyond hardcoded GROUP_PROPERTY_IDS", () => {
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
      bookings: [],
      items: [],
      assignments: [],
      charges: [],
      payments: [],
      cashTransactions: [],
      trendDates: ["2027-01-02"],
    });

    expect(metrics.properties.map((p) => p.propertyId)).toEqual([
      "hotel-excella",
      "sunrise-inn",
      "coastal-bay",
    ]);
    expect(metrics.trend7d[0]?.totalRooms).toBe(2);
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

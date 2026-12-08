import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const mockDb = vi.hoisted(() => {
  const queries: Array<{ table: string; filters: Array<[string, unknown]>; selectArg?: string }> = [];
  let datasets: Record<string, any[]> = {};

  const makeChain = (table: string) => {
    const filters: Array<[string, unknown]> = [];
    let selectArg = "*";
    const chain: any = {
      select: (cols = "*") => { selectArg = cols; return chain; },
      eq: (col: string, val: unknown) => { filters.push([col, val]); return chain; },
      neq: (col: string, val: unknown) => { filters.push([`${col}!`, val]); return chain; },
      gte: () => chain,
      lte: () => chain,
      is: () => chain,
      in: () => chain,
      or: () => chain,
      order: () => chain,
      limit: () => chain,
      maybeSingle: async () => ({ data: null, error: null }),
      then: (res: (v: any) => void) => {
        queries.push({ table, filters: [...filters], selectArg });
        const propFilter = filters.find(([c]) => c === "property_id" || c === "staff.property_id")?.[1];
        const rows = (datasets[table] ?? []).filter((r) => !propFilter || r.property_id === propFilter);
        return Promise.resolve({ data: rows, count: rows.length, error: null }).then(res);
      },
    };
    return chain;
  };

  return {
    queries,
    setDataset: (table: string, rows: any[]) => { datasets[table] = rows; },
    reset: () => { queries.length = 0; datasets = {}; },
    client: {
      from: (table: string) => makeChain(table),
    },
  };
});

vi.mock("@/integrations/supabase/client", () => ({
  supabase: mockDb.client,
}));

import { listNotifications, unreadNotificationCount } from "@/lib/notifications-api";
import { listStaffHr, listAttendance, listSalaryPayments } from "@/lib/staff-hr-api";
import { listInventoryItems as realListInventoryItems } from "@/lib/inventory-items-api";
import { listMovements as realListMovements } from "@/lib/inventory-movements";
import { listChargeCatalog } from "@/lib/charge-catalog-api";
import { listBatches } from "@/lib/laundry-batches-api";
import { listTasks } from "@/lib/tasks-api";
import { businessDateSettingKey, listNightAuditRuns } from "@/lib/night-audit-api";
import { BookingPropertyGuard, resolveBookingPropertyAccess } from "@/components/booking-property-guard";

describe("Comprehensive Multi-Property Isolation & Group Administration", () => {
  beforeEach(() => {
    mockDb.reset();
    mockDb.setDataset("notifications", [
      { id: "n1", property_id: "hotel-excella", status: "unread", title: "Excella Alert" },
      { id: "n2", property_id: "hotel-the-sunrise-inn", status: "unread", title: "Sunrise Alert" },
    ]);
    mockDb.setDataset("staff", [
      { id: "s1", name: "Ramesh", property_id: "hotel-excella", active: true },
      { id: "s2", name: "Suresh", property_id: "hotel-the-sunrise-inn", active: true },
    ]);
    mockDb.setDataset("inventory_items", [
      { id: "i1", name: "Water Bottle", property_id: "hotel-excella", active: true },
      { id: "i2", name: "Water Bottle", property_id: "hotel-the-sunrise-inn", active: true },
    ]);
    mockDb.setDataset("inventory_movements", [
      { id: "m1", item_id: "i1", delta: -2, property_id: "hotel-excella" },
      { id: "m2", item_id: "i2", delta: -1, property_id: "hotel-the-sunrise-inn" },
    ]);
    mockDb.setDataset("charge_catalog", [
      { id: "c1", key: "water_bottle", label: "Water Bottle", property_id: "hotel-excella", active: true },
      { id: "c2", key: "water_bottle", label: "Water Bottle", property_id: "hotel-the-sunrise-inn", active: true },
    ]);
    mockDb.setDataset("laundry_batches", [
      { id: "lb1", batch_number: "LB-HEX", property_id: "hotel-excella" },
      { id: "lb2", batch_number: "LB-TSI", property_id: "hotel-the-sunrise-inn" },
    ]);
    mockDb.setDataset("tasks", [
      { id: "t1", title: "Call Excella Guest", property_id: "hotel-excella" },
      { id: "t2", title: "Call Sunrise Guest", property_id: "hotel-the-sunrise-inn" },
    ]);
    mockDb.setDataset("staff_attendance", [
      { id: "a1", staff_id: "s1", property_id: "hotel-excella" },
      { id: "a2", staff_id: "s2", property_id: "hotel-the-sunrise-inn" },
    ]);
    mockDb.setDataset("salary_payments", [
      { id: "p1", staff_id: "s1", property_id: "hotel-excella" },
      { id: "p2", staff_id: "s2", property_id: "hotel-the-sunrise-inn" },
    ]);
  });

  it("scopes notifications by activePropertyId and returns all properties in Group View ('all')", async () => {
    const sunriseOnly = await listNotifications(50, "hotel-the-sunrise-inn", mockDb.client as any);
    expect(sunriseOnly.map((n) => n.id)).toEqual(["n2"]);
    expect(await unreadNotificationCount("hotel-the-sunrise-inn", mockDb.client as any)).toBe(1);

    const groupAll = await listNotifications(50, "all", mockDb.client as any);
    expect(groupAll.map((n) => n.id)).toEqual(["n1", "n2"]);
    expect(await unreadNotificationCount("all", mockDb.client as any)).toBe(2);
  });

  it("isolates staff, attendance, payroll, inventory, catalog, laundry, tasks, and business dates per property while supporting 'all'", async () => {
    expect((await listStaffHr(false, "hotel-the-sunrise-inn", mockDb.client as any)).map((r) => r.id)).toEqual(["s2"]);
    expect((await listStaffHr(false, "all", mockDb.client as any)).map((r) => r.id)).toEqual(["s1", "s2"]);

    expect((await listAttendance({ from: "2026-12-01", to: "2026-12-31", propertyId: "hotel-the-sunrise-inn" }, mockDb.client as any)).map((r) => r.id)).toEqual(["a2"]);
    expect((await listSalaryPayments({ month: "2026-12", propertyId: "hotel-the-sunrise-inn" }, mockDb.client as any)).map((r) => r.id)).toEqual(["p2"]);

    expect((await realListInventoryItems({ propertyId: "hotel-the-sunrise-inn" }, mockDb.client as any)).map((r) => r.id)).toEqual(["i2"]);
    expect((await realListInventoryItems({ propertyId: "all" }, mockDb.client as any)).map((r) => r.id)).toEqual(["i1", "i2"]);
    expect((await realListMovements({ propertyId: "hotel-the-sunrise-inn" }, mockDb.client as any)).map((r) => r.id)).toEqual(["m2"]);

    expect((await listChargeCatalog({ propertyId: "hotel-the-sunrise-inn" }, mockDb.client as any)).map((r) => r.id)).toEqual(["c2"]);
    expect((await listBatches({ propertyId: "hotel-the-sunrise-inn" }, mockDb.client as any)).map((r) => r.id)).toEqual(["lb2"]);
    expect((await listTasks("hotel-the-sunrise-inn", mockDb.client as any)).map((r) => r.id)).toEqual(["t2"]);

    expect(businessDateSettingKey("hotel-excella")).toBe("business_date");
    expect(businessDateSettingKey("hotel-the-sunrise-inn")).toBe("business_date:hotel-the-sunrise-inn");
    expect(businessDateSettingKey("all")).toBe("business_date");
  });

  it("displays Property Mismatch for Admins in single-hotel mode, unlocks in All Properties mode, and denies cross-property staff", () => {
    const excellaBooking = { id: "bk-1", booking_reference: "HEXB-900", property_id: "hotel-excella" };

    const adminMismatch = resolveBookingPropertyAccess({
      booking: excellaBooking,
      activePropertyId: "hotel-the-sunrise-inn",
      isAdminOrOwner: true,
    });
    expect(adminMismatch.allowed).toBe(false);
    if (adminMismatch.allowed) throw new Error("expected mismatch");
    const html = renderToStaticMarkup(
      createElement(BookingPropertyGuard, {
        access: adminMismatch,
        activePropertyId: "hotel-the-sunrise-inn",
        onSwitchProperty: vi.fn(),
      }),
    );
    expect(html).toContain("Property Mismatch");
    expect(html).toContain("HEXB-900");
    expect(html).toContain("Switch to Hotel Excella and view booking");

    expect(
      resolveBookingPropertyAccess({
        booking: excellaBooking,
        activePropertyId: "all",
        isAdminOrOwner: true,
      }),
    ).toEqual({ allowed: true });

    expect(
      resolveBookingPropertyAccess({
        booking: excellaBooking,
        activePropertyId: "hotel-the-sunrise-inn",
        isAdminOrOwner: false,
      }),
    ).toEqual({ allowed: false, reason: "access_denied" });
  });

  it("keeps legacy night audit history hotel-specific with an explicit admin group view", async () => {
    mockDb.setDataset("night_audit_runs", [
      { id: "audit-excella", property_id: "hotel-excella" },
      { id: "audit-sunrise", property_id: "hotel-the-sunrise-inn" },
    ]);
    expect((await listNightAuditRuns(200, "hotel-the-sunrise-inn", mockDb.client as any)).map(r => r.id)).toEqual(["audit-sunrise"]);
    expect((await listNightAuditRuns(200, "all", mockDb.client as any)).map(r => r.id)).toEqual(["audit-excella", "audit-sunrise"]);
  });

  it("enforces All Properties switcher gating for non-admin staff and validates SQL 0035 table isolation", () => {
    const switcherSrc = readFileSync(resolve(process.cwd(), "src/components/property-switcher.tsx"), "utf8");
    const ctxSrc = readFileSync(resolve(process.cwd(), "src/context/property-context.tsx"), "utf8");
    const nightAuditSrc = readFileSync(resolve(process.cwd(), "src/routes/_authenticated/night-audit.index.tsx"), "utf8");
    const sql35 = readFileSync(resolve(process.cwd(), "drizzle/migrations/0035_comprehensive_multi_property_isolation.sql"), "utf8");

    expect(switcherSrc).toContain("All Properties (Group View)");
    expect(switcherSrc).toContain("if (!canSwitchProperty)");
    expect(ctxSrc).toContain('ALL_PROPERTIES_ID = "all"');
    expect(ctxSrc).toContain("const allowAll = canSwitchProperty && preferredId === ALL_PROPERTIES_ID");
    expect(nightAuditSrc).toContain("Executive Group Night Audit Console");

    for (const table of [
      "public.staff",
      "public.staff_attendance",
      "public.salary_advances",
      "public.salary_payments",
      "public.charge_catalog",
      "public.inventory_items",
      "public.inventory_movements",
      "public.night_audit_sessions",
      "public.tasks",
      "public.activity_log",
    ]) {
      expect(sql35).toContain(table);
    }
    expect(sql35).toContain("business_date:hotel-the-sunrise-inn");
    expect(sql35).toContain("night_audit_sessions_one_open_per_property_date");
  });
});

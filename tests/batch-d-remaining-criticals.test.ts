import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { assertStaffKioskGeofence } from "@/lib/staff-geofence";

const root = process.cwd();
const read = (rel: string) => readFileSync(path.resolve(root, rel), "utf8");

describe("Batch D — Remaining Critical & High-Impact Fixes", () => {
  it("SA-H5: allows manual Admin/Owner attendance fallback even when GPS is outside fence", () => {
    expect(() =>
      assertStaffKioskGeofence({
        geoFenceEnabled: true,
        geoRadiusMeters: 150,
        staffGeofenceRequired: true,
        gps: { lat: 17.7, lng: 83.3, distanceMeters: 5000, verified: false },
        method: "manual",
      }),
    ).not.toThrow();
  });

  it("OW-C2 / SA-C3: owner-dashboard enforces hasAdministratorAccess, supports 'all' Group View & scopes business_date", () => {
    const src = read("src/lib/owner-dashboard.functions.ts");
    expect(src).toContain("if (!hasAdministratorAccess(roles))");
    expect(src).toContain('property_id && property_id !== "all" ? property_id : null');
    expect(src).toContain('business_date:${propertyId}');
  });

  it("OW-H3: listCashTx paginates with .range() instead of silent .limit(500)", () => {
    const src = read("src/lib/cash-api.ts");
    expect(src).not.toContain(".limit(500)");
    expect(src).toContain(".range(from, from + pageSize - 1)");
  });

  it("SA-C2: listMaintenanceBlocks supports rooms.property_id filtering", () => {
    const src = read("src/lib/occupancy-source.ts");
    expect(src).toContain("rooms!inner(room_type, property_id)");
    expect(src).toContain('q = q.eq("rooms.property_id", property_id)');
  });

  it("RC-H1: Topbar quick search routes non-admin staff to /house-view instead of bouncing from /bookings", () => {
    const src = read("src/components/topbar.tsx");
    expect(src).toContain('const target = isAdmin || isOwner ? "/bookings" : "/house-view";');
  });

  it("HK-H4: Housekeeping tasks query auto-refreshes every 30s", () => {
    const src = read("src/routes/_authenticated/housekeeping.tsx");
    expect(src).toContain("refetchInterval: 30_000");
  });

  it("SA-L1: removes dead Help & Support button from UserMenu", () => {
    const src = read("src/components/user-menu.tsx");
    expect(src).not.toContain("Help & Support");
  });
});

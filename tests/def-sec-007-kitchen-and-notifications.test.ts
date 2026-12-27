import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ALLOWED_KITCHEN_PATHS, isKitchenAllowedPath } from "@/lib/access-policy";

const REPO_ROOT = process.cwd();

describe("DEF-SEC-007 — KitchenRouteGuard & Notifications Property Segregation", () => {
  it("restricts KitchenRouteGuard strictly to /kitchen and /menu", () => {
    expect(ALLOWED_KITCHEN_PATHS).toEqual(["/kitchen", "/menu"]);

    expect(isKitchenAllowedPath("/kitchen")).toBe(true);
    expect(isKitchenAllowedPath("/menu")).toBe(true);

    // Other operational/HR/admin routes remain strictly blocked for kitchen
    expect(isKitchenAllowedPath("/my-hr")).toBe(false);
    expect(isKitchenAllowedPath("/staff-management/kiosk")).toBe(false);
    expect(isKitchenAllowedPath("/bookings")).toBe(false);
    expect(isKitchenAllowedPath("/staff-management")).toBe(false);
    expect(isKitchenAllowedPath("/settings")).toBe(false);
    expect(isKitchenAllowedPath("/night-audit")).toBe(false);
    expect(isKitchenAllowedPath("/housekeeping")).toBe(false);
    expect(isKitchenAllowedPath("/cashbook")).toBe(false);
  });

  it("preserves explicit kitchen redirect on /my-hr and uses isKitchenAllowedPath in KitchenRouteGuard", () => {
    const myHrSrc = readFileSync(
      path.join(REPO_ROOT, "src/routes/_authenticated/my-hr.tsx"),
      "utf8",
    );
    expect(myHrSrc).toContain('if (isKitchen) return <Navigate to="/kitchen" />');
    expect(myHrSrc).toContain('<PermissionGate permission="staff.self_service">');

    const authSrc = readFileSync(
      path.join(REPO_ROOT, "src/routes/_authenticated.tsx"),
      "utf8",
    );
    expect(authSrc).toContain("isKitchenAllowedPath(location.pathname)");
  });

  it("enforces non-null property_id and property-scoped restrictive RLS on notifications (migration 0034)", () => {
    const sql0034 = readFileSync(
      path.join(REPO_ROOT, "drizzle/migrations/0034_strict_notification_property_segregation.sql"),
      "utf8",
    );
    expect(sql0034).toContain("ALTER COLUMN property_id SET NOT NULL");
    expect(sql0034).toContain("Restrict notifications to assigned property");
    const policySection = sql0034.slice(sql0034.indexOf('CREATE POLICY "Restrict notifications to assigned property"'));
    expect(policySection).not.toContain("property_id IS NULL");

    const engineSrc = readFileSync(
      path.join(REPO_ROOT, "src/lib/notification-engine.ts"),
      "utf8",
    );
    expect(engineSrc).toContain("resolveNotificationPropertyId");
  });
});

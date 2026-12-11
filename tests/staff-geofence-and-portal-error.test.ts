import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  FRIENDLY_PORTAL_NETWORK_ERROR,
  PORTAL_NOT_FOUND_ERROR,
  sanitizePortalError,
} from "@/lib/portal-error";
import { assertStaffKioskGeofence } from "@/lib/staff-geofence";

describe("Guest Portal Resilient Error Sanitization", () => {
  it("cleans technical network and server strings into friendly guest message", () => {
    expect(sanitizePortalError(new Error("The request was denied."))).toBe(
      FRIENDLY_PORTAL_NETWORK_ERROR,
    );
    expect(sanitizePortalError(new Error("Failed to fetch"))).toBe(
      FRIENDLY_PORTAL_NETWORK_ERROR,
    );
    expect(sanitizePortalError(new TypeError("TypeError: Load failed"))).toBe(
      FRIENDLY_PORTAL_NETWORK_ERROR,
    );
    expect(sanitizePortalError(new Error("500 Internal Server Error"))).toBe(
      FRIENDLY_PORTAL_NETWORK_ERROR,
    );
    expect(sanitizePortalError(new Error("NetworkError when attempting to fetch resource."))).toBe(
      FRIENDLY_PORTAL_NETWORK_ERROR,
    );
    expect(sanitizePortalError("")).toBe(FRIENDLY_PORTAL_NETWORK_ERROR);
  });

  it("keeps 'Booking link not found or expired' only for true 404 / not-found errors", () => {
    expect(sanitizePortalError({ status: 404, message: "Not found" })).toBe(
      PORTAL_NOT_FOUND_ERROR,
    );
    expect(sanitizePortalError(new Error("Booking link not found"))).toBe(
      PORTAL_NOT_FOUND_ERROR,
    );
  });
});

describe("Staff Attendance Kiosk Geofencing Gate", () => {
  it("skips GPS fence check and missing-GPS gate when staff.geofence_required is false", () => {
    expect(() =>
      assertStaffKioskGeofence({
        geoFenceEnabled: true,
        geoRadiusMeters: 150,
        staffGeofenceRequired: false,
        gps: { lat: 17.7, lng: 83.3, distanceMeters: 1200, verified: false },
        method: "kiosk_face",
      }),
    ).not.toThrow();

    expect(() =>
      assertStaffKioskGeofence({
        geoFenceEnabled: true,
        geoRadiusMeters: 150,
        staffGeofenceRequired: false,
        gps: null,
        method: "kiosk_face",
      }),
    ).not.toThrow();
  });

  it("throws when staff.geofence_required is true (or omitted) and punch is outside radius or missing GPS", () => {
    expect(() =>
      assertStaffKioskGeofence({
        geoFenceEnabled: true,
        geoRadiusMeters: 150,
        staffGeofenceRequired: true,
        gps: { lat: 17.7, lng: 83.3, distanceMeters: 420, verified: false },
        method: "kiosk_face",
      }),
    ).toThrow("Outside property geo-fence (420m > 150m allowed)");

    expect(() =>
      assertStaffKioskGeofence({
        geoFenceEnabled: true,
        geoRadiusMeters: 150,
        staffGeofenceRequired: undefined,
        gps: null,
        method: "kiosk_face",
      }),
    ).toThrow("GPS location required for geo-fenced attendance");

    expect(() =>
      assertStaffKioskGeofence({
        geoFenceEnabled: true,
        geoRadiusMeters: 150,
        staffGeofenceRequired: true,
        gps: { lat: 17.7, lng: 83.3, distanceMeters: 45, verified: true },
        method: "kiosk_face",
      }),
    ).not.toThrow();
  });
});

describe("Migration 0062, Portal Fallback & Staff UI Wiring", () => {
  const repoRoot = path.resolve(__dirname, "..");

  it("includes migration 0062 registered at idx 62 in _journal.json", () => {
    const sqlPath = path.join(repoRoot, "drizzle/migrations/0062_staff_geofence_toggle.sql");
    expect(fs.existsSync(sqlPath)).toBe(true);
    const sql = fs.readFileSync(sqlPath, "utf8");
    expect(sql).toContain("geofence_required boolean NOT NULL DEFAULT true");

    const journal = JSON.parse(
      fs.readFileSync(path.join(repoRoot, "drizzle/migrations/meta/_journal.json"), "utf8"),
    );
    expect(journal.entries.find((e: { idx: number }) => e.idx === 62)?.tag).toBe(
      "0062_staff_geofence_toggle",
    );
  });

  it("wires auto-retry, error screen actions, and staff geofence toggle cleanly", () => {
    const portalSrc = fs.readFileSync(path.join(repoRoot, "src/routes/portal.$token.tsx"), "utf8");
    expect(portalSrc).toContain("retry: 2");
    expect(portalSrc).toContain("Unable to Load Booking");
    expect(portalSrc).toContain("Try Again / Reload");
    expect(portalSrc).toContain("tel:+919985908131");
    expect(portalSrc).toContain("https://wa.me/919985908131");

    const masterSrc = fs.readFileSync(
      path.join(repoRoot, "src/routes/_authenticated/staff-management.master.tsx"),
      "utf8",
    );
    expect(masterSrc).toContain("Require Geofencing for Attendance");
    expect(masterSrc).toContain("geofence_required");

    const kioskSrc = fs.readFileSync(
      path.join(repoRoot, "src/routes/_authenticated/staff-management.kiosk.tsx"),
      "utf8",
    );
    expect(kioskSrc).toContain("assertStaffKioskGeofence");
    expect(kioskSrc).toContain("geofence_required");
  });
});

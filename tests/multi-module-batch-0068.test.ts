import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildPitch,
  MAPLE_ROOM_TOUR_URL,
  OAK_ROOM_TOUR_URL,
  roomTourUrlForCategory,
} from "@/lib/whatsapp-pitch";

const REPO_ROOT = path.resolve(__dirname, "..");

describe("Multi-Module Enhancements, Super Admin Universal Bypass & Video Link Fix (0068)", () => {
  it("1. Migration 0068 updates guard_profile_assigned_property, is_admin, has_permission, my_permissions for service_role & shobhan.india@gmail.com", () => {
    const sqlPath = path.join(REPO_ROOT, "drizzle/migrations/0068_super_admin_universal_permissions.sql");
    expect(fs.existsSync(sqlPath)).toBe(true);
    const sql = fs.readFileSync(sqlPath, "utf8");

    expect(sql).toContain("guard_profile_assigned_property()");
    expect(sql).toContain("public.is_admin()");
    expect(sql).toContain("public.has_permission(");
    expect(sql).toContain("public.my_permissions()");
    expect(sql).toContain("service_role");
    expect(sql).toContain("supabase_admin");
    expect(sql).toContain("postgres");
    expect(sql).toContain("shobhan.india@gmail.com");

    const journal = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, "drizzle/migrations/meta/_journal.json"), "utf8"),
    );
    const entry = journal.entries.find((e: { idx: number }) => e.idx === 68);
    expect(entry?.tag).toBe("0068_super_admin_universal_permissions");
  });

  it("2. Oak Room and Maple Room video tour links are distinct and dynamically mapped", () => {
    expect(OAK_ROOM_TOUR_URL).toContain("1tTYxsBzShp8-a2RzuBhp-_MX7L90VDwf");
    expect(MAPLE_ROOM_TOUR_URL).toContain("18KMWmFBZO2KnUArLgPYTsn0WICHBPi1h");
    expect(roomTourUrlForCategory("Oak Room")).toBe(OAK_ROOM_TOUR_URL);
    expect(roomTourUrlForCategory("Maple Room")).toBe(MAPLE_ROOM_TOUR_URL);
    expect(roomTourUrlForCategory("Mapple Room")).toBe(MAPLE_ROOM_TOUR_URL);

    const pitch = buildPitch("shobhan.india@gmail.com", { propertyId: "hotel-excella" });
    expect(pitch).toContain(OAK_ROOM_TOUR_URL);
    expect(pitch).toContain(MAPLE_ROOM_TOUR_URL);

    const catalogSrc = fs.readFileSync(path.join(REPO_ROOT, "src/lib/booking-engine-catalog.ts"), "utf8");
    expect(catalogSrc).toContain("OAK_ROOM_TOUR_URL");
    expect(catalogSrc).toContain("MAPLE_ROOM_TOUR_URL");
  });

  it("3. Face Kiosk mobile full-screen portrait scanner, Portal 3-part balance & Copilot voice append are wired", () => {
    const kioskSrc = fs.readFileSync(path.join(REPO_ROOT, "src/routes/_authenticated/staff-management.kiosk.tsx"), "utf8");
    expect(kioskSrc).toContain("SwitchCamera");
    expect(kioskSrc).toContain("Align Face in Frame");
    expect(kioskSrc).toContain("Anti-Spoofing Active");
    expect(kioskSrc).toContain("fixed inset-0 z-50 bg-black");

    const portalSrc = fs.readFileSync(path.join(REPO_ROOT, "src/routes/portal.$token.tsx"), "utf8");
    expect(portalSrc).toContain("Total Booking");
    expect(portalSrc).toContain("Balance Due");
    expect(portalSrc).toContain("Paid in Full");
    expect(portalSrc).toContain("Total Booking Amount");

    const copilotSrc = fs.readFileSync(path.join(REPO_ROOT, "src/components/copilot/copilot-drawer.tsx"), "utf8");
    expect(copilotSrc).toContain("const baseText = draft.trim()");
    expect(copilotSrc).toContain("`${baseText} ${text}`");
  });

  it("4. House View range/density/FabHotels/notes, Booking Detail layout, Topbar search, Abandoned Lead & mobile Charges verified", () => {
    const hvSrc = fs.readFileSync(path.join(REPO_ROOT, "src/routes/_authenticated/house-view.tsx"), "utf8");
    expect(hvSrc).toContain("RANGE_OPTIONS = [7, 10, 14, 30]");
    expect(hvSrc).toContain("h-[36px]");
    expect(hvSrc).toContain("isFabHotelsBooking");
    expect(hvSrc).toContain("Booking Notes");

    const bdSrc = fs.readFileSync(path.join(REPO_ROOT, "src/routes/_authenticated/bookings_.$id.tsx"), "utf8");
    expect(bdSrc).toContain("headerActions={moreActionsMenu}");
    expect(bdSrc).toContain("Booking Notes");

    const topbarSrc = fs.readFileSync(path.join(REPO_ROOT, "src/components/topbar.tsx"), "utf8");
    expect(topbarSrc).toContain("quickSearch");

    const bookingsSrc = fs.readFileSync(path.join(REPO_ROOT, "src/routes/_authenticated/bookings.tsx"), "utf8");
    expect(bookingsSrc).toContain("validateSearch:");
    expect(bookingsSrc).toContain("Route.useSearch()");

    const inboxSrc = fs.readFileSync(path.join(REPO_ROOT, "src/routes/_authenticated/whatsapp-inbox.tsx"), "utf8");
    expect(inboxSrc).toContain("buildWhatsAppInboxTemplates");
    const inboxToolsSrc = fs.readFileSync(path.join(REPO_ROOT, "src/lib/whatsapp-inbox-tools.ts"), "utf8");
    expect(inboxToolsSrc).toContain("extractLeadExtrasSummary");
    expect(inboxToolsSrc).toContain("Notes:");

    const chargesSrc = fs.readFileSync(path.join(REPO_ROOT, "src/components/in-house-charges-section.tsx"), "utf8");
    expect(chargesSrc).toContain("flex-col sm:flex-row");
    expect(chargesSrc).toContain("SAC {sacCode}");
  });
});

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { defaultLeadSourceForActor, resolveBookingLeadSource } from "@/lib/booking-create";
import { LEAD_SOURCES } from "@/lib/mock-data";

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), "utf8");
}

describe("Track 1: House View occupancy %, Reception Settings, Copilot attribution & Lead Sources", () => {
  it("renders daily occupancy % in House View date headers using countOccupiedRoomsOnDate", () => {
    const src = readRepoFile("src/routes/_authenticated/house-view.tsx");
    expect(src).toContain("const DATE_HEADER_H = 50;");
    expect(src).toContain("const dayOccPct = totalRooms > 0 ? Math.round((dayOcc.size / totalRooms) * 100) : 0;");
    expect(src).toContain("{dayOccPct}%");
  });

  it("allows fo_staff/reception to access /settings/general (push notifications only) while guarding other settings routes", () => {
    const settingsSrc = readRepoFile("src/routes/_authenticated/settings.tsx");
    expect(settingsSrc).toContain('const allowFoStaff = isFoStaff && pathname === "/settings/general";');
    expect(settingsSrc).toContain("if (!isAdmin && !allowFoStaff)");

    const generalSrc = readRepoFile("src/routes/_authenticated/settings.general.tsx");
    expect(generalSrc).toContain("if (!isAdmin) return null;");

    const sidebarSrc = readRepoFile("src/components/app-sidebar.tsx");
    expect(sidebarSrc).toContain('anyOf: ["settings.general", "bookings.view"]');
    expect(sidebarSrc).toContain('label: "CRM & Notifications", icon: Users, adminOnly: true');
    expect(sidebarSrc).toContain('label: "Recycle Bin",         icon: Trash2, adminOnly: true');
  });

  it("attributes Copilot-created bookings as 'Booking created by Copilot'", () => {
    const copilotSrc = readRepoFile("src/lib/copilot-booking.ts");
    expect(copilotSrc).toContain('source_channel: "Copilot"');

    const createSrc = readRepoFile("src/lib/booking-create.ts");
    expect(createSrc).toContain("Booking created by Copilot");

    const detailSrc = readRepoFile("src/routes/_authenticated/bookings_.$id.tsx");
    expect(detailSrc).toContain('return a.metadata?.source === "copilot" || a.metadata?.source_channel === "Copilot"');
    expect(detailSrc).toContain('"Booking created by Copilot"');
  });

  it("auto-defaults lead_source to Shobhan or Dilip by creator and includes them in LEAD_SOURCES", () => {
    expect(LEAD_SOURCES).toContain("Shobhan");
    expect(LEAD_SOURCES).toContain("Dilip");

    expect(defaultLeadSourceForActor({ email: "shobhan.india@gmail.com" })).toBe("Shobhan");
    expect(defaultLeadSourceForActor({ username: "shobhan.india" })).toBe("Shobhan");
    expect(defaultLeadSourceForActor({ email: "killamsetti.kumar@gmail.com" })).toBe("Dilip");
    expect(defaultLeadSourceForActor({ username: "dileep" })).toBe("Dilip");
    expect(defaultLeadSourceForActor({ email: "reception@hotelexcella.in" })).toBe("Direct");

    // Explicit non-Direct and FabHotels still take precedence
    expect(resolveBookingLeadSource({ lead_source: "Hotelzify" }, { email: "shobhan.india@gmail.com" })).toBe("Hotelzify");
    expect(resolveBookingLeadSource({ lead_source: "Direct", ota_provider: "fabhotels" }, { email: "shobhan.india@gmail.com" })).toBe("FabHotels");
    expect(resolveBookingLeadSource({ lead_source: "Direct" }, { email: "shobhan.india@gmail.com" })).toBe("Shobhan");
    expect(resolveBookingLeadSource({ lead_source: null }, { email: "killamsetti.kumar@gmail.com" })).toBe("Dilip");
  });
});

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  computeSlaDueAt,
  formatSlaCountdown,
  getGuestServiceItem,
  GUEST_SERVICE_CATALOG,
  parseRoomGuideNotes,
} from "@/lib/guest-service-desk";

describe("Guest Service Desk Phase 1 (Room QR, Room Guide & Service Catalog)", () => {
  it("parses room guide notes safely from raw JSON", () => {
    const parsed = parseRoomGuideNotes({
      wifi_ssid: " Excella_5G ",
      wifi_password: " pass123 ",
      tv_instructions: "HDMI 2",
      unknown_field: 123,
    });
    expect(parsed.wifi_ssid).toBe("Excella_5G");
    expect(parsed.wifi_password).toBe("pass123");
    expect(parsed.tv_instructions).toBe("HDMI 2");
    expect(parsed.ac_notes).toBe("");
  });

  it("maps service catalog items to canonical departments and SLA targets", () => {
    expect(GUEST_SERVICE_CATALOG.length).toBeGreaterThanOrEqual(6);
    expect(getGuestServiceItem("water_bottles")?.target).toBe("hk_restock");
    expect(getGuestServiceItem("water_bottles")?.slaMinutes).toBe(15);
    expect(getGuestServiceItem("room_cleaning")?.target).toBe("hk_cleaning");
    expect(getGuestServiceItem("ac_issue")?.target).toBe("complaint");
    expect(getGuestServiceItem("unknown_key")).toBeNull();
  });

  it("computes and formats SLA countdown tones accurately", () => {
    const now = new Date("2026-12-17T10:00:00.000Z");
    const due15 = computeSlaDueAt(15, now);
    expect(formatSlaCountdown(due15, now)).toEqual({ label: "15m left", tone: "ok" });
    expect(formatSlaCountdown(due15, new Date("2026-12-17T10:12:00.000Z"))).toEqual({
      label: "3m left",
      tone: "warn",
    });
    expect(formatSlaCountdown(due15, new Date("2026-12-17T10:20:00.000Z"))).toEqual({
      label: "Breached 5m ago",
      tone: "breached",
    });
  });

  it("wires ?roomToken= QR session resolution and service routing into portal.index.tsx and portal.functions.ts", () => {
    const portalIdx = readFileSync(resolve(process.cwd(), "src/routes/portal.index.tsx"), "utf8");
    expect(portalIdx).toContain("validateSearch");
    expect(portalIdx).toContain("roomToken");
    expect(portalIdx).toContain("resolveRoomPortalSession");
    expect(portalIdx).toContain("InRoomServiceDesk");

    const portalFns = readFileSync(resolve(process.cwd(), "src/lib/portal.functions.ts"), "utf8");
    const serviceDeskServer = readFileSync(resolve(process.cwd(), "src/lib/guest-service-desk-server.ts"), "utf8");
    const combined = `${portalFns}\n${serviceDeskServer}`;
    expect(portalFns).toContain("export const resolveRoomPortalSession");
    expect(portalFns).toContain("export const submitRoomServiceRequest");
    expect(combined).toContain("hk_restock_requests");
    expect(combined).toContain("housekeeping_tasks");
    expect(combined).toContain("complaints");
  });
});

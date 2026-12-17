import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { buildServiceRequestNotificationPayload } from "@/lib/notification-engine";
import { resolveNotificationRoute } from "@/lib/notification-routing";
import {
  getServiceDeskSoundEnabled,
  playServiceDeskChime,
  SERVICE_DESK_SOUND_KEY,
  setServiceDeskSoundEnabled,
} from "@/lib/service-desk-audio";

describe("Service Desk Audio Chimes & Push Notification Fan-out", () => {
  it("formats service_request_created and complaint_created payloads with deep_link and table", () => {
    const hkPayload = buildServiceRequestNotificationPayload({
      id: "req-101",
      roomNumber: "204",
      label: "Extra Water Bottles",
      quantity: 2,
      department: "Housekeeping",
      slaMinutes: 15,
      slaDueAt: "2026-12-17T12:15:00.000Z",
      requestSource: "guest_qr",
      serviceTable: "hk_restock_requests",
      propertyId: "hotel-excella",
    });

    expect(hkPayload.type).toBe("service_request_created");
    expect(hkPayload.title).toBe("Room 204: 2 × Extra Water Bottles");
    expect(hkPayload.body).toBe("New Housekeeping request · 15m SLA (guest_qr)");
    expect(hkPayload.entity_type).toBe("service_request");
    expect(hkPayload.entity_id).toBe("req-101");
    expect(hkPayload.audience_role).toBe("housekeeping");
    expect(hkPayload.metadata?.deep_link).toBe("/operations/service-desk?requestId=req-101");
    expect(hkPayload.metadata?.table).toBe("hk_restock_requests");

    expect(
      resolveNotificationRoute({
        entity_type: hkPayload.entity_type,
        entity_id: hkPayload.entity_id,
        metadata: hkPayload.metadata,
      }),
    ).toBe("/operations/service-desk?requestId=req-101");

    const maintPayload = buildServiceRequestNotificationPayload({
      id: "cmp-202",
      roomNumber: "305",
      label: "AC / Cooling Issue",
      quantity: 1,
      department: "Maintenance",
      slaMinutes: 45,
      requestSource: "staff_voice",
      serviceTable: "complaints",
      propertyId: "hotel-excella",
    });
    expect(maintPayload.type).toBe("complaint_created");
    expect(maintPayload.audience_role).toBe("operations");
    expect(maintPayload.metadata?.deep_link).toBe("/operations/service-desk?requestId=cmp-202");
  });

  it("handles sound toggle persistence and graceful AudioContext fallback in non-browser env", () => {
    expect(SERVICE_DESK_SOUND_KEY).toBe("heos_sd_sound_enabled");
    // In Node/Vitest without window.AudioContext, both helpers fail gracefully without throwing
    expect(getServiceDeskSoundEnabled()).toBe(true);
    setServiceDeskSoundEnabled(false);
    expect(playServiceDeskChime("new_ticket")).toBe(false);
    expect(playServiceDeskChime("sla_breach")).toBe(false);

    const audioSrc = readFileSync(resolve(process.cwd(), "src/lib/service-desk-audio.ts"), "utf8");
    expect(audioSrc).toContain("587.33");
    expect(audioSrc).toContain("880");
    expect(audioSrc).toContain("heos_sd_sound_enabled");

    const boardSrc = readFileSync(
      resolve(process.cwd(), "src/routes/_authenticated/operations.service-desk.tsx"),
      "utf8",
    );
    expect(boardSrc).toContain("Sound: {soundEnabled ? \"ON\" : \"OFF\"}");
    expect(boardSrc).toContain("playServiceDeskChime(\"new_ticket\")");
    expect(boardSrc).toContain("playServiceDeskChime(\"sla_breach\")");
    expect(boardSrc).toContain("animate-pulse");
  });
});

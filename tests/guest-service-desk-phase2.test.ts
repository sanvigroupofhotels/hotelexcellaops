import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  answerFromRoomGuide,
  extractRoomNumbersFromText,
  fallbackParseGuestIntent,
  normalizeConciergeQuantity,
  parseConciergeAiJson,
  splitStaffVoiceClauses,
} from "@/lib/guest-concierge.functions";
import {
  formatSlaCountdown,
  getGuestServiceItem,
  parseRoomGuideNotes,
} from "@/lib/guest-service-desk";
import { resolveNotificationRoute } from "@/lib/notification-routing";

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), "utf8");
}

describe("Phase 2 Security: Secure Room QR & PII Isolation", () => {
  it("retires unsafe ?room=201 access and removes Open Full Stay Portal from room QR", () => {
    const portalIdx = readRepoFile("src/routes/portal.index.tsx");
    expect(portalIdx).toContain("Please ask Reception for the current room QR");
    expect(portalIdx).not.toContain("Open Full Stay Portal");

    const portalFns = readRepoFile("src/lib/portal.functions.ts");
    const resolveFn = portalFns.slice(
      portalFns.indexOf("export const resolveRoomPortalSession"),
      portalFns.indexOf("export const submitRoomServiceRequest"),
    );
    expect(resolveFn).toContain("roomToken: z.string().uuid");
    expect(resolveFn).not.toContain("portal_token");
    expect(resolveFn).not.toContain("booking_reference");
    expect(resolveFn).not.toContain("guest_name");
    expect(resolveFn).not.toContain("customer_id");

    const submitFn = portalFns.slice(portalFns.indexOf("export const submitRoomServiceRequest"));
    expect(submitFn).toContain("roomToken: z.string().uuid");
    expect(submitFn).not.toContain("booking_charges");
    expect(submitFn).not.toContain("createBookingCharge");
  });

  it("uses service_qr_token in rooms.tsx with Admin/Owner Regenerate QR", () => {
    const roomsSrc = readRepoFile("src/routes/_authenticated/rooms.tsx");
    expect(roomsSrc).toContain("?roomToken=");
    expect(roomsSrc).toContain("Regenerate QR");
    expect(roomsSrc).toContain("service_qr_token");
  });

  it("blocks third-party kitchen users from StaffVoiceIntake and ServiceDeskBoard", () => {
    const voiceSrc = readRepoFile("src/components/service-desk/staff-voice-intake.tsx");
    expect(voiceSrc).toContain("if (isKitchen) return null;");

    const boardSrc = readRepoFile("src/routes/_authenticated/operations.service-desk.tsx");
    expect(boardSrc).toContain("if (isKitchen)");

    const fnSrc = readRepoFile("src/lib/guest-concierge.functions.ts");
    expect(fnSrc).toContain("You are not authorized to submit staff voice tickets.");
  });
});

describe("Phase 2 Intent Parsing, Multilingual Routing & SLA", () => {
  const sampleGuide = parseRoomGuideNotes({
    wifi_ssid: "Excella_Guest",
    wifi_password: "stay2026",
    tv_instructions: "Press Source twice for HDMI 2",
    ac_notes: "Cool mode 22C",
    hot_water: "Geyser switch near bathroom door",
    checkout_note: "11:00 AM",
  });

  it("parses English, Telugu/Tenglish, and Hindi/Hinglish guest requests", () => {
    const te = fallbackParseGuestIntent("Room ku rendu water bottles kavali", sampleGuide, "te-IN");
    expect(te.intent).toBe("service_request");
    expect(te.itemKey).toBe("water_bottles");
    expect(te.quantity).toBe(2);

    const en = fallbackParseGuestIntent("Two towels please", sampleGuide, "en-IN");
    expect(en.intent).toBe("service_request");
    expect(en.itemKey).toBe("extra_towels");
    expect(en.quantity).toBe(2);

    const hi = fallbackParseGuestIntent("AC cooling nahi ho rahi", sampleGuide, "hi-IN");
    expect(hi.intent).toBe("service_request");
    expect(hi.itemKey).toBe("ac_issue");

    const wifi = fallbackParseGuestIntent("Wi-Fi password what is it?", sampleGuide, "en-IN");
    expect(wifi.intent).toBe("room_guide_question");
    expect(wifi.reply).toContain("stay2026");

    const status = fallbackParseGuestIntent("Where are my towels?", sampleGuide, "en-IN");
    expect(status.intent).toBe("status_query");

    const handoff = fallbackParseGuestIntent("Please ask reception to call me", sampleGuide, "en-IN");
    expect(handoff.intent).toBe("human_handoff");
  });

  it("rejects low-confidence or non-catalog AI outputs and bounds quantity", () => {
    expect(normalizeConciergeQuantity(0)).toBe(1);
    expect(normalizeConciergeQuantity(99)).toBe(10);

    const lowConf = parseConciergeAiJson(
      { intent: "service_request", itemKey: "water_bottles", quantity: 1, confidence: 0.3 },
      sampleGuide,
    );
    expect(lowConf.intent).toBe("unknown");
    expect(lowConf.itemKey).toBeNull();

    const nonCatalog = parseConciergeAiJson(
      { intent: "service_request", itemKey: "free_massage", quantity: 1, confidence: 0.95 },
      sampleGuide,
    );
    expect(nonCatalog.intent).toBe("unknown");

    const emptyGuide = parseRoomGuideNotes({});
    expect(answerFromRoomGuide("What is the Wi-Fi password?", emptyGuide, "+91 9985908131")).toContain("Reception");
  });

  it("splits multi-intent staff voice commands cleanly", () => {
    const clauses = splitStaffVoiceClauses("Room 304 needs two water bottles and the AC is not cooling");
    expect(clauses).toHaveLength(2);
    expect(extractRoomNumbersFromText(clauses[0])).toEqual(["304"]);
    expect(getGuestServiceItem("water_bottles")?.department).toBe("Housekeeping");
    expect(getGuestServiceItem("ac_issue")?.department).toBe("Maintenance");
  });

  it("transitions SLA countdown through ok -> warn -> breached", () => {
    const due = "2026-12-17T12:15:00.000Z";
    expect(formatSlaCountdown(due, new Date("2026-12-17T12:00:00.000Z"))?.tone).toBe("ok");
    expect(formatSlaCountdown(due, new Date("2026-12-17T12:12:00.000Z"))?.tone).toBe("warn");
    expect(formatSlaCountdown(due, new Date("2026-12-17T12:20:00.000Z"))?.tone).toBe("breached");
  });
});

describe("Phase 2 Resilience & Notification Deep-Linking", () => {
  it("routes service desk notifications directly to /operations/service-desk?requestId=<id>", () => {
    expect(
      resolveNotificationRoute({
        entity_type: "service_desk",
        entity_id: "req-123",
        metadata: { service_request_id: "req-123", booking_id: "bk-999" },
      }),
    ).toBe("/operations/service-desk?requestId=req-123");

    expect(
      resolveNotificationRoute({
        entity_type: "housekeeping_request",
        entity_id: "hk-456",
        metadata: {},
      }),
    ).toBe("/operations/service-desk?requestId=hk-456");
  });

  it("guards double-click confirmation and provides typed fallback", () => {
    const deskSrc = readRepoFile("src/components/portal/in-room-service-desk.tsx");
    expect(deskSrc).toContain("confirmingRef.current");
    expect(deskSrc).toContain("Confirm &amp; Send");
    expect(deskSrc).toContain("Quick Room Service");
  });
});

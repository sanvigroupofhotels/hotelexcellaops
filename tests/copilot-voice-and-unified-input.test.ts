import { describe, expect, it } from "vitest";
import { cleanVoiceTranscript } from "@/lib/copilot-voice-cleanup";
import { buildCopilotSystemPrompt } from "@/lib/copilot.functions";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

describe("Copilot Voice Deduplication & Unified Inset Chat Input", () => {
  it("deduplicates repeated words and stutters from speech recognition", () => {
    expect(cleanVoiceTranscript("room room 204")).toBe("Room 204");
    expect(cleanVoiceTranscript("booking for for for tomorrow")).toBe("Booking for tomorrow");
    expect(cleanVoiceTranscript("2500 2500 rupees")).toBe("2500 rupees");
  });

  it("deduplicates repeated two-word names or phrases", () => {
    expect(cleanVoiceTranscript("Mohan Rao Mohan Rao")).toBe("Mohan Rao");
    expect(cleanVoiceTranscript("deluxe double deluxe double")).toBe("Deluxe double");
  });

  it("removes verbal hesitation fillers (uh, um, err, ah)", () => {
    expect(cleanVoiceTranscript("uh create booking for um Suresh")).toBe("Create booking for Suresh");
  });

  it("normalizes spoken AC and non-AC acronyms and whitespace", () => {
    expect(cleanVoiceTranscript("book one a c room for tomorrow")).toBe("Book one AC room for tomorrow");
    expect(cleanVoiceTranscript("non a c room")).toBe("Non-AC room");
  });

  it("includes speech resilience rules in the Copilot system prompt", () => {
    const prompt = buildCopilotSystemPrompt({
      today: "2026-12-10",
      draft: null,
      active: null,
      property_id: "hotel-excella",
      property_name: "Hotel Excella",
      booking_prefix: "HEXB-",
      room_categories: ["Oak Room", "Mapple Room"],
    });

    expect(prompt).toContain("Speech & Voice Input Resilience");
    expect(prompt).toContain("auto-adjust");
  });

  it("verifies copilot-drawer.tsx has unified inset container and borderless textarea", () => {
    const drawerSrc = readFileSync(
      resolve(process.cwd(), "src/components/copilot/copilot-drawer.tsx"),
      "utf8",
    );

    expect(drawerSrc).toContain("border-0 shadow-none focus-visible:ring-0");
    expect(drawerSrc).toContain('aria-label="Attach photo or document"');
    expect(drawerSrc).toContain('aria-label="Send message"');
    expect(drawerSrc).toContain("rounded-2xl border border-border/80");
  });
});

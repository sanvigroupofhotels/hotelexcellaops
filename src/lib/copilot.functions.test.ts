import { describe, expect, it } from "vitest";
import { buildCopilotSystemPrompt, normalizeCopilotRoomType } from "@/lib/copilot.functions";

describe("Copilot dynamic property context & room normalization", () => {
  it("normalizes Excella vs Sunrise Inn categories dynamically", () => {
    const excellaCats = ["Mapple Room", "Oak Room"];
    const sunriseCats = ["Deluxe Double", "Deluxe Single"];

    expect(normalizeCopilotRoomType("deluxe", excellaCats)).toBe("Oak Room");
    expect(normalizeCopilotRoomType("executive", excellaCats)).toBe("Mapple Room");
    expect(normalizeCopilotRoomType(undefined, excellaCats)).toBe("Oak Room");
    expect(normalizeCopilotRoomType("", excellaCats)).toBe("Oak Room");

    expect(normalizeCopilotRoomType("deluxe", sunriseCats)).toBe("Deluxe Double");
    expect(normalizeCopilotRoomType("deluxe single", sunriseCats)).toBe("Deluxe Single");
    expect(normalizeCopilotRoomType(undefined, sunriseCats)).toBe("Deluxe Double");
  });

  it("defaults Excella system prompt to Oak Room even when categories list Mapple first", () => {
    const prompt = buildCopilotSystemPrompt({
      today: "2026-12-09",
      draft: null,
      active: null,
      property_id: "hotel-excella",
      property_name: "Hotel Excella",
      booking_prefix: "HEXB-",
      room_categories: ["Mapple Room", "Oak Room"],
    });
    expect(prompt).toContain('room_type ("Oak Room")');
  });

  it("injects Sunrise Inn property identity, prefix, and categories into system prompt without Excella bleed", () => {
    const prompt = buildCopilotSystemPrompt({
      today: "2026-12-07",
      draft: null,
      active: null,
      property_id: "hotel-the-sunrise-inn",
      property_name: "Hotel The Sunrise Inn",
      booking_prefix: "TSIB-",
      room_categories: ["Deluxe Double", "Deluxe Single"],
    });

    expect(prompt).toContain("Hotel The Sunrise Inn");
    expect(prompt).toContain("hotel-the-sunrise-inn");
    expect(prompt).toContain("Booking reference prefix: TSIB-");
    expect(prompt).toContain("Room categories at this property: Deluxe Double, Deluxe Single.");
    expect(prompt).not.toContain("Oak Room");

    for (const intent of [
      "room_shift",
      "extend_stay",
      "folio_charge",
      "apply_discount",
      "security_deposit_op",
      "housekeeping_status",
      "cancel_booking",
      "whatsapp_share",
    ]) {
      expect(prompt).toContain(`"${intent}"`);
    }
  });

  it("includes breakfast_included in system prompt schema, multilingual cues, and update intent", () => {
    const prompt = buildCopilotSystemPrompt({
      today: "2026-12-20",
      draft: null,
      active: null,
      property_id: "hotel-excella",
      property_name: "Hotel Excella",
      booking_prefix: "HEXB-",
      room_categories: ["Mapple Room", "Oak Room"],
    });
    expect(prompt).toContain("breakfast_included");
    expect(prompt).toContain("CP plan");
    expect(prompt).toContain("Add breakfast to room 201");
    expect(prompt).toContain("breakfast vaddu");
  });
});

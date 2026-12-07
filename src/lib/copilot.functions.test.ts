import { describe, expect, it } from "vitest";
import { buildCopilotSystemPrompt, normalizeCopilotRoomType } from "@/lib/copilot.functions";

describe("Copilot dynamic property context & room normalization", () => {
  it("normalizes Excella vs Sunrise Inn categories dynamically", () => {
    const excellaCats = ["Oak Room", "Mapple Room"];
    const sunriseCats = ["Deluxe Double", "Deluxe Single"];

    expect(normalizeCopilotRoomType("deluxe", excellaCats)).toBe("Oak Room");
    expect(normalizeCopilotRoomType("executive", excellaCats)).toBe("Mapple Room");

    expect(normalizeCopilotRoomType("deluxe", sunriseCats)).toBe("Deluxe Double");
    expect(normalizeCopilotRoomType("deluxe single", sunriseCats)).toBe("Deluxe Single");
    expect(normalizeCopilotRoomType(undefined, sunriseCats)).toBe("Deluxe Double");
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
});

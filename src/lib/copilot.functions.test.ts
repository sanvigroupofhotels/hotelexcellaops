import { describe, expect, it } from "vitest";
import { buildCopilotSystemPrompt, normalizeCopilotRoomType, sanitizeCopilotTimingDefaults } from "@/lib/copilot.functions";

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

  it("defaults overnight 'today to tomorrow' bookings to standard timings without early check-in", () => {
    const prompt = buildCopilotSystemPrompt({
      today: "2026-12-23",
      draft: null,
      active: null,
      property_id: "hotel-excella",
      property_name: "Hotel Excella",
      booking_prefix: "HEXB-",
      room_categories: ["Mapple Room", "Oak Room"],
    });
    expect(prompt).toContain("1:00 PM (13:00) check-in and 11:00 AM (11:00) check-out");
    expect(prompt).toContain("today to tomorrow");

    const sanitized = sanitizeCopilotTimingDefaults(
      {
        guest_name: "Ravi",
        phone: "9876543210",
        check_in: "2026-12-23",
        check_out: "2026-12-24",
        expected_arrival_time: "12:00",
        expected_departure_time: "12:00",
        early_check_in: true,
        early_check_in_slot: "10am_12pm",
        late_check_out: true,
        late_check_out_slot: "11am_2pm",
      },
      [{ role: "user", text: "Book Oak room for Ravi 9876543210 today to tomorrow tariff 2500" }],
    );
    expect(sanitized.early_check_in).toBe(false);
    expect(sanitized.early_check_in_slot).toBeNull();
    expect(sanitized.expected_arrival_time).toBeNull();
    expect(sanitized.late_check_out).toBe(false);
    expect(sanitized.late_check_out_slot).toBeNull();
    expect(sanitized.expected_departure_time).toBeNull();
  });

  it("preserves explicit early check-in or pre-13:00 arrival time and clears early flag for >= 13:00 arrivals", () => {
    const explicitEarly = sanitizeCopilotTimingDefaults(
      {
        guest_name: "Ravi",
        phone: "9876543210",
        check_in: "2026-12-23",
        check_out: "2026-12-24",
        expected_arrival_time: "09:30",
        early_check_in: true,
        early_check_in_slot: "8am_10am",
      },
      [{ role: "user", text: "Book Oak room for Ravi 9876543210 today to tomorrow arriving 9:30 am" }],
    );
    expect(explicitEarly.early_check_in).toBe(true);
    expect(explicitEarly.expected_arrival_time).toBe("09:30");

    const standardArrival = sanitizeCopilotTimingDefaults(
      {
        guest_name: "Ravi",
        phone: "9876543210",
        check_in: "2026-12-23",
        check_out: "2026-12-24",
        expected_arrival_time: "13:00",
        early_check_in: true,
        early_check_in_slot: "10am_12pm",
      },
      [{ role: "user", text: "Book Oak room for Ravi 9876543210 today to tomorrow arriving 1 pm" }],
    );
    expect(standardArrival.early_check_in).toBe(false);
    expect(standardArrival.early_check_in_slot).toBeNull();
  });
});

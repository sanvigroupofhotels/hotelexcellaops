import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ROOM_TARIFFS } from "@/lib/mock-data";
import {
  leadRoomLines,
  parseLeadTimingFromNotes,
  parseTimeToHHMM,
} from "@/lib/whatsapp-inbox-tools";

describe("Dynamic inventory rates & complete lead-to-booking conversion", () => {
  it("eliminates hardcoded 2250/2750 tariffs from mock ROOM_TARIFFS", () => {
    const oak = ROOM_TARIFFS.find((r) => r.name === "Oak Room");
    const mapple = ROOM_TARIFFS.find((r) => r.name === "Mapple Room");
    expect(oak?.withBreakfast).toBe(2500);
    expect(oak?.withoutBreakfast).toBe(2500);
    expect(mapple?.withBreakfast).toBe(3000);
    expect(mapple?.withoutBreakfast).toBe(3000);

    const mockSrc = readFileSync(resolve(process.cwd(), "src/lib/mock-data.ts"), "utf8");
    expect(mockSrc).not.toContain("2250");
    expect(mockSrc).not.toContain("2750");
  });

  it("leaves leadRoomLines rate dynamic (null) when no offer exists, while preserving explicit offers", () => {
    const dynamicLines = leadRoomLines({
      room_type_name: "Oak Room × 2",
      rooms: 2,
      adults: 4,
      children: 0,
      check_in: "2026-12-15",
      check_out: "2026-12-17",
    });
    expect(dynamicLines[0]?.rate).toBeNull();
    expect(dynamicLines[0]?.check_in).toBe("2026-12-15");
    expect(dynamicLines[0]?.check_out).toBe("2026-12-17");

    const negotiatedLines = leadRoomLines({
      room_type_name: "Oak Room",
      rooms: 1,
      adults: 2,
      children: 0,
      check_in: "2026-12-15",
      check_out: "2026-12-16",
      offer_price: 2400,
    });
    expect(negotiatedLines[0]?.rate).toBe(2400);
  });

  it("parses early/late slots and bracketed exact arrival/departure times from lead notes", () => {
    expect(parseTimeToHHMM("4:30 AM")).toBe("04:30");
    expect(parseTimeToHHMM("7:00 PM")).toBe("19:00");
    expect(parseTimeToHHMM("12:15 AM")).toBe("00:15");
    expect(parseTimeToHHMM("12:15 PM")).toBe("12:15");

    expect(
      parseLeadTimingFromNotes(
        "[Hotel Excella] Unsubmitted WhatsApp quote request. Before 6:00 AM (4:30 AM); After 4:00 PM (7:00 PM)",
      ),
    ).toEqual({
      earlySlot: "before-6",
      lateSlot: "after-4pm",
      expectedArrivalTime: "04:30",
      expectedDepartureTime: "19:00",
    });

    expect(
      parseLeadTimingFromNotes("10:00 AM – 1:00 PM; 2:00 PM – 4:00 PM"),
    ).toEqual({
      earlySlot: "10-13",
      lateSlot: "2-4pm",
      expectedArrivalTime: "",
      expectedDepartureTime: "",
    });
  });

  it("wires lead prefill in bookings_.new.tsx with check-in/out dates, timing slots, expected times, and dynamic rates", () => {
    const newBookingSrc = readFileSync(
      resolve(process.cwd(), "src/routes/_authenticated/bookings_.new.tsx"),
      "utf8",
    );
    expect(newBookingSrc).toContain("parseLeadTimingFromNotes");
    expect(newBookingSrc).toContain("expected_arrival_time");
    expect(newBookingSrc).toContain("expected_departure_time");
    expect(newBookingSrc).toContain("early_check_in_slot");
    expect(newBookingSrc).toContain("late_check_out_slot");
    expect(newBookingSrc).toContain("usePropertyRoomTypes");
  });
});

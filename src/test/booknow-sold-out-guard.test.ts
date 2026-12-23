import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { planWhatsAppRooms, type EngineCategory } from "@/lib/whatsapp-booking-selection";

const REPO_ROOT = path.resolve(__dirname, "../..");

const SOLD_OUT_CATEGORY: EngineCategory = {
  type: "Deluxe Room",
  room_type_key: "Deluxe",
  available: 0,
  nights: 1,
  subtotal: 2500,
  tax_rate: 0.05,
  nightly: [{ date: "2026-12-25", rate: 2500 }],
};

describe("Booknow Sold-Out & PMS Availability Guard", () => {
  it("blocks room planning when 0 rooms are available in PMS", () => {
    expect(() =>
      planWhatsAppRooms({
        selections: [{ room_type: "Deluxe", rooms: 1, adults_per_room: 2 }],
        categories: [SOLD_OUT_CATEGORY],
        adults: 2,
        children: 0,
        check_in: "2026-12-25",
        check_out: "2026-12-26",
      }),
    ).toThrow(/Not enough Deluxe rooms available/i);
  });

  it("blocks room planning when requested rooms exceed PMS available rooms", () => {
    expect(() =>
      planWhatsAppRooms({
        selections: [{ room_type: "Deluxe", rooms: 2, adults_per_room: 2 }],
        categories: [{ ...SOLD_OUT_CATEGORY, available: 1 }],
        adults: 4,
        children: 0,
        check_in: "2026-12-25",
        check_out: "2026-12-26",
      }),
    ).toThrow(/Not enough Deluxe rooms available/i);
  });

  it("caps StepperCounter at live available count and displays Sold Out in BookingStepRooms", () => {
    const roomsSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src/components/whatsapp-booking/booking-step-rooms.tsx"),
      "utf8",
    );
    const booknowSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src/routes/booknow.tsx"),
      "utf8",
    );

    expect(roomsSrc).toContain("max={available}");
    expect(roomsSrc).toContain("Sold Out");
    expect(roomsSrc).toContain("No rooms available for these dates");
    expect(booknowSrc).not.toContain("allowOverbook: true");
  });
});

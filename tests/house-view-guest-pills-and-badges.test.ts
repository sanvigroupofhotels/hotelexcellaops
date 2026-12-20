import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { expandStaySlots } from "@/lib/stay-segments";
import { placeHouseViewChips } from "@/lib/house-view-placement";
import {
  defaultLeadSourceForCreator,
  resolveBookingLeadSource,
} from "@/lib/booking-create";

describe("House View Guest Count Pills (3A, 2C), Arrow Removal & Badges", () => {
  it("1. expandStaySlots attaches per-item adults/children and evenly distributes party counts when rooms > 1", () => {
    const slots = expandStaySlots(
      { id: "bk-1", check_in: "2026-12-20", check_out: "2026-12-22" },
      [
        {
          id: "item-1",
          booking_id: "bk-1",
          room_type: "Oak Room",
          rooms: 2,
          adults: 5,
          extra_adults: 1,
          children: 3,
        },
      ],
    );

    expect(slots).toHaveLength(2);
    expect(slots[0].adults).toBe(3);
    expect(slots[1].adults).toBe(2);
    expect(slots[0].children).toBe(2);
    expect(slots[1].children).toBe(1);
  });

  it("2. placeHouseViewChips copies per-slot _adults and _children onto placed chips", () => {
    const res = placeHouseViewChips({
      bookings: [
        {
          id: "bk-2",
          status: "Confirmed",
          check_in: "2026-12-20",
          check_out: "2026-12-22",
          adults: 5,
          children: 2,
        },
      ],
      itemsByBooking: new Map([
        [
          "bk-2",
          [
            {
              id: "it-2",
              booking_id: "bk-2",
              room_type: "Oak Room",
              rooms: 2,
              adults: 5,
              children: 2,
            },
          ],
        ],
      ]),
      assignmentsByBooking: new Map([
        [
          "bk-2",
          [
            {
              id: "a-1",
              booking_id: "bk-2",
              item_id: "it-2",
              room_id: "r-101",
              start_date: "2026-12-20",
              end_date: "2026-12-22",
            },
            {
              id: "a-2",
              booking_id: "bk-2",
              item_id: "it-2",
              room_id: "r-102",
              start_date: "2026-12-20",
              end_date: "2026-12-22",
            },
          ],
        ],
      ]),
      rooms: [
        { id: "r-101", room_type: "Oak Room", room_number: "101" },
        { id: "r-102", room_type: "Oak Room", room_number: "102" },
      ],
      blocks: [],
      rangeStart: "2026-12-19",
      rangeEndExclusive: "2026-12-25",
      lateFractionByBooking: new Map(),
      outgoingLateSeed: new Map(),
    });

    expect(res.byRoom.get("r-101")?.[0]).toMatchObject({ _adults: 3, _children: 1 });
    expect(res.byRoom.get("r-102")?.[0]).toMatchObject({ _adults: 2, _children: 1 });
  });

  it("3. defaultLeadSourceForCreator and resolveBookingLeadSource attribute Shobhan, Dileep, Walk-In, FabHotels, and Hotelzify", () => {
    expect(defaultLeadSourceForCreator({ email: "shobhan.india@gmail.com" })).toBe("Shobhan");
    expect(defaultLeadSourceForCreator({ email: "killamsetti.kumar@gmail.com" })).toBe("Dileep");
    expect(defaultLeadSourceForCreator({ role: "fo_staff" })).toBe("Walk-In");

    expect(resolveBookingLeadSource({ ota_provider: "FabHotels", lead_source: "Direct" })).toBe("FabHotels");
    expect(resolveBookingLeadSource({ notes: "Hotelzify #900611", lead_source: "Direct" })).toBe("Hotelzify");
    expect(resolveBookingLeadSource({ lead_source: "Direct" }, { role: "fo_staff" })).toBe("Walk-In");
  });

  it("4. House View renders guestPill [3A, 2C] and removes turnover arrows ↑ and ↓", () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), "src/routes/_authenticated/house-view.tsx"),
      "utf8",
    );
    expect(src).toContain("const guestPill = partyParts.join(\", \");");
    expect(src).toContain("{guestPill && (");
    expect(src).toContain("3A, 2C");
    expect(src).not.toContain('aria-label="Departing">↑');
    expect(src).not.toContain('aria-label="Arriving">↓');
  });
});
